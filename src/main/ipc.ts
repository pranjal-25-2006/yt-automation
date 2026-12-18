import { z, ZodError } from 'zod'
import { CHANNELS, type AppInfo, type ClaudePlanStatus, type KeyTestResult, type Result } from '@shared/ipc'
import { anthropicKeySchema, clientInputSchema, secretNameSchema, settingsPatchSchema } from '@shared/schemas'
import {
  approveSchema, briefInputSchema, calendarQuerySchema, competitorInputSchema, contentInputSchema, moveSchema,
  refPatchSchema, refUrlInputSchema, requestChangesSchema, TASK_STATUSES, taskFilterSchema, taskInputSchema
} from '@shared/crm'
import type { ClientsRepo } from './db/repos/clients'
import type { SettingsRepo } from './db/repos/settings'
import type { BriefsRepo } from './db/repos/briefs'
import type { CalendarRepo } from './db/repos/calendar'
import type { CompetitorsRepo } from './db/repos/competitors'
import type { ContentRepo } from './db/repos/content'
import type { RefsRepo } from './db/repos/refs'
import type { TasksRepo } from './db/repos/tasks'
import type { ScriptsRepo } from './db/repos/scripts'
import { monthOf, type UsageRepo } from './db/repos/usage'
import type { ScriptService } from './services/scripts'
import { chooseHookSchema, editScriptSchema, monthSchema, scriptApproveSchema, scriptChangesSchema } from '@shared/ai'
import { isInside, removeStoredFile, storeRefFile } from './services/ref-files'
import type { MediaRepo } from './db/repos/media'
import type { VideosRepo } from './db/repos/videos'
import type { VideoService } from './services/videos'
import type { JobQueue } from './jobs/queue'
import { aspectIdSchema, templateIdSchema, videoCreateSchema, videoFillSchema, videoUpdateSchema, WHISPER_MODELS } from '@shared/templates'
import { KeychainUnavailableError, type Keychain } from './secrets/keychain'
import type { ResearchRepo } from './db/repos/research'
import type { ResearchService } from './services/research'
import { registerSecret, type Logger } from './logger'
import type { PostingService } from './services/posting'
import type { PipelineService } from './services/pipeline'
import type { StyleService } from './services/styles'
import type { AnalyticsService } from './services/analytics'
import type { AnimationService } from './services/animations'
import { fromTemplateSchema, reviseAnimationSchema, saveTemplateSchema, setSlotsSchema, writeAnimationSchema } from '@shared/animation'
import type { WeekService } from './services/week'
import type { DashboardService } from './services/dashboard'
import type { CrashLog } from './crash'
import type { Updater } from './updater'

export interface IpcDeps {
  clients: ClientsRepo
  settings: SettingsRepo
  keychain: Keychain
  logger: Logger
  info: () => Omit<AppInfo, 'keychainAvailable'>
  testKey: (key: string) => Promise<KeyTestResult>
  /** Claude Code status on this laptop. Missing in tests that don't need it. */
  planStatus?: () => Promise<ClaudePlanStatus>
  briefs: BriefsRepo
  refs: RefsRepo
  competitors: CompetitorsRepo
  content: ContentRepo
  tasks: TasksRepo
  calendar: CalendarRepo
  /** App media folder. Reference files are copied in here. */
  mediaDir: string
  /** Shows the OS file picker. Returns chosen paths, empty when cancelled. */
  pickFiles: () => Promise<string[]>
  openPath: (path: string) => Promise<void>
  openUrl: (url: string) => Promise<void>
  scripts: ScriptsRepo
  scriptService: ScriptService
  usage: UsageRepo
  media: MediaRepo
  videos: VideosRepo
  videoService: VideoService
  jobs: Pick<JobQueue, 'get'>
  /** Runs fn in one database transaction (nested calls become savepoints). */
  transaction: <T>(fn: () => T) => T
  showInFolder: (path: string) => void
  research: ResearchRepo
  researchService: ResearchService
  posting: PostingService
  /** Phase 7 pipeline runs. Missing in tests that don't need them. */
  runs?: PipelineService
  /** Phase 7 client styles and the weekly auto run. Missing in tests that don't need them. */
  styles?: StyleService
  /** Phase 7 weekly batch approval. Missing in tests that don't need it. */
  week?: WeekService
  /** Phase 7 client dashboard sync. Missing in tests that don't need it. */
  dashboard?: DashboardService
  /** Phase 8 analytics and monthly reports. Missing in tests that don't need them. */
  analytics?: AnalyticsService
  /** Phase 9 custom animations. Missing in tests that don't need them. */
  animations?: AnimationService
  /** Phase 10 local crash logs. Missing in tests that don't need them. */
  crash?: CrashLog
  /** Phase 10 app updates. Missing in tests that don't need them. */
  updater?: Updater
  /** The data folder's logs folder. */
  logsDir?: string
}

const rendererErrorSchema = z
  .object({
    message: z.string().max(2000),
    stack: z.string().max(10_000).optional(),
    source: z.string().max(300).optional()
  })
  .strict()

type Handler = (...args: unknown[]) => unknown | Promise<unknown>

function fail(err: unknown, logger: Logger, channel: string): { ok: false; error: string } {
  if (err instanceof ZodError) return { ok: false, error: err.issues[0]?.message ?? 'Invalid input' }
  if (err instanceof KeychainUnavailableError) {
    logger.error(channel, err.message, err.cause)
    return { ok: false, error: err.message }
  }
  logger.error(channel, err)
  return { ok: false, error: err instanceof Error ? err.message : 'Something went wrong' }
}

const id = z.string().uuid()

/**
 * Plain handler functions keyed by channel. Every argument from the renderer is
 * validated here. Returns Result objects instead of throwing across IPC.
 */
export function createHandlers(d: IpcDeps): Record<string, Handler> {
  let keychainOk: boolean | undefined
  const runs = () => {
    if (!d.runs) throw new Error('Pipeline runs are not available in this build.')
    return d.runs
  }
  const analytics = () => {
    if (!d.analytics) throw new Error('Analytics is not available in this build.')
    return d.analytics
  }
  const anim = () => {
    if (!d.animations) throw new Error('Custom animations are not available in this build.')
    return d.animations
  }
  const styles = () => {
    if (!d.styles) throw new Error('Client styles are not available in this build.')
    return d.styles
  }
  const week = () => {
    if (!d.week) throw new Error('Weekly approval is not available in this build.')
    return d.week
  }
  const dash = () => {
    if (!d.dashboard) throw new Error('The client dashboard is not available in this build.')
    return d.dashboard
  }
  const crash = () => {
    if (!d.crash) throw new Error('Crash logs are not available in this build.')
    return d.crash
  }
  const updater = () => {
    if (!d.updater) throw new Error('App updates are not available in this build.')
    return d.updater
  }
  // A window stuck in an error loop must not fill the disk: at most 20 reports a minute.
  let reportWindow = 0
  let reportCount = 0
  const h: Record<string, Handler> = {
    [CHANNELS.appCrashes]: () => crash().summary(),
    [CHANNELS.appOpenCrashes]: async () => {
      await d.openPath(crash().dir)
      return true
    },
    [CHANNELS.appOpenLogs]: async () => {
      if (!d.logsDir) throw new Error('The logs folder is not available in this build.')
      await d.openPath(d.logsDir)
      return true
    },
    [CHANNELS.appReportError]: (input) => {
      const e = rendererErrorSchema.parse(input)
      const t = Date.now()
      if (t - reportWindow > 60_000) {
        reportWindow = t
        reportCount = 0
      }
      if (++reportCount > 20) return true
      const err = new Error(e.message)
      err.name = 'WindowError'
      err.stack = e.stack
      crash().write('renderer', err, { source: e.source })
      return true
    },
    [CHANNELS.updatesState]: () => updater().state(),
    [CHANNELS.updatesCheck]: () => updater().check(),
    [CHANNELS.updatesDownload]: () => updater().download(),
    [CHANNELS.updatesInstall]: () => {
      updater().install()
      return true
    },
    [CHANNELS.appInfo]: () => ({ ...d.info(), keychainAvailable: (keychainOk ??= d.keychain.available()) }),
    [CHANNELS.settingsGet]: () => d.settings.get(),
    [CHANNELS.settingsUpdate]: (patch) => d.settings.update(settingsPatchSchema.parse(patch)),

    [CHANNELS.secretsHas]: (name) => d.keychain.has(secretNameSchema.parse(name)),
    [CHANNELS.secretsSet]: (name, value) => {
      const n = secretNameSchema.parse(name)
      const v = n === 'anthropic_api_key' ? anthropicKeySchema.parse(value) : z.string().trim().min(1).max(4000).regex(/^\S+$/, 'Paste the token without spaces').parse(value)
      registerSecret(v)
      d.keychain.set(n, v)
      d.logger.info('secret saved', n)
      return true as const
    },
    [CHANNELS.secretsRemove]: (name) => {
      const n = secretNameSchema.parse(name)
      d.keychain.remove(n)
      d.logger.info('secret removed', n)
      return true as const
    },

    [CHANNELS.anthropicTest]: async (key) => {
      const k = key === undefined || key === null ? d.keychain.get('anthropic_api_key') : anthropicKeySchema.parse(key)
      if (!k) return { valid: false, message: 'No key saved yet.' }
      registerSecret(k)
      const r = await d.testKey(k)
      d.logger.info('anthropic key test', r.valid ? 'valid' : 'invalid')
      return r
    },

    [CHANNELS.anthropicPlanStatus]: async () => {
      if (!d.planStatus) throw new Error('Claude Code check is not available')
      return d.planStatus()
    },

    [CHANNELS.clientsList]: () => d.clients.list(),
    [CHANNELS.clientsCreate]: (input) => {
      const c = d.clients.create(clientInputSchema.parse(input))
      d.logger.info('client created', c.id)
      return c
    },
    [CHANNELS.clientsUpdate]: (cid, input) => d.clients.update(id.parse(cid), clientInputSchema.parse(input)),
    [CHANNELS.clientsArchive]: (cid) => {
      d.clients.archive(id.parse(cid))
      return true as const
    },
    [CHANNELS.clientsGet]: (cid) => {
      const c = d.clients.get(id.parse(cid))
      if (!c) throw new Error('Client not found')
      return c
    },
    [CHANNELS.clientsSummary]: (cid) => d.calendar.summary(id.parse(cid)),

    [CHANNELS.briefsList]: (cid) => d.briefs.list(id.parse(cid)),
    [CHANNELS.briefsCreate]: (input) => d.briefs.create(briefInputSchema.parse(input)),
    [CHANNELS.briefsUpdate]: (bid, input) => d.briefs.update(id.parse(bid), briefInputSchema.parse(input)),
    [CHANNELS.briefsRemove]: (bid) => (d.briefs.remove(id.parse(bid)), true as const),

    [CHANNELS.refsList]: (cid) => d.refs.list(id.parse(cid)),
    [CHANNELS.refsAddUrl]: (input) => d.refs.addUrl(refUrlInputSchema.parse(input)),
    [CHANNELS.refsAddFiles]: async (cid) => {
      const clientId = id.parse(cid)
      if (!d.clients.get(clientId)) throw new Error('Client not found')
      const picked = await d.pickFiles()
      const added = []
      for (const src of picked.slice(0, 50)) {
        const stored = storeRefFile(d.mediaDir, clientId, src)
        added.push(d.refs.addFile(clientId, stored))
      }
      if (added.length) d.logger.info('reference files added', added.length)
      return added
    },
    [CHANNELS.refsUpdate]: (rid, patch) => d.refs.update(id.parse(rid), refPatchSchema.parse(patch)),
    [CHANNELS.refsRemove]: (rid) => {
      const stored = d.refs.remove(id.parse(rid))
      if (stored) removeStoredFile(d.mediaDir, stored)
      return true as const
    },
    [CHANNELS.refsOpen]: async (rid) => {
      const loc = d.refs.location(id.parse(rid))
      if (!loc) throw new Error('Reference not found')
      if (loc.kind === 'url' && loc.url && /^https?:\/\//i.test(loc.url)) await d.openUrl(loc.url)
      else if (loc.kind === 'file' && loc.filePath && isInside(d.mediaDir, loc.filePath)) await d.openPath(loc.filePath)
      else throw new Error('This reference cannot be opened')
      return true as const
    },

    [CHANNELS.competitorsList]: (cid) => d.competitors.list(id.parse(cid)),
    [CHANNELS.competitorsCreate]: (input) => d.competitors.create(competitorInputSchema.parse(input)),
    [CHANNELS.competitorsUpdate]: (xid, input) => d.competitors.update(id.parse(xid), competitorInputSchema.parse(input)),
    [CHANNELS.competitorsRemove]: (xid) => (d.competitors.remove(id.parse(xid)), true as const),

    [CHANNELS.contentList]: (filter) =>
      d.content.list(z.object({ clientId: id.optional() }).strict().default({}).parse(filter ?? undefined)),
    [CHANNELS.contentCreate]: (input) => d.content.create(contentInputSchema.parse(input)),
    [CHANNELS.contentUpdate]: (cid, input) => d.content.update(id.parse(cid), contentInputSchema.parse(input)),
    [CHANNELS.contentMove]: (input) => d.content.move(moveSchema.parse(input)),
    [CHANNELS.contentApprove]: (input) => {
      const a = approveSchema.parse(input)
      // The card's approval and the video version's approval are one step, so an approved card
      // always points at the exact file that was reviewed.
      const item = d.transaction(() => {
        const video = d.videos.inReview(a.id)
        if (!video && d.videos.list(a.id).length > 0) {
          throw new Error('No video version is waiting for review on this card. Render one and send it for review first.')
        }
        const approved = d.content.approve(a)
        if (video) d.videos.recordDecision(video.id, 'approved', a.approvedBy, a.comments)
        return approved
      })
      d.logger.info('content approved', item.id)
      return item
    },
    [CHANNELS.contentRequestChanges]: (input) => {
      const r = requestChangesSchema.parse(input)
      return d.transaction(() => {
        const video = d.videos.inReview(r.id)
        const before = d.content.get(r.id)
        const item = d.content.requestChanges(r)
        if (video && before?.status === 'video_review') d.videos.recordDecision(video.id, 'changes_requested', r.approvedBy, r.comments)
        return item
      })
    },
    [CHANNELS.contentApprovals]: (cid) => d.content.approvals(id.parse(cid)),
    [CHANNELS.contentRemove]: (cid) => (d.content.remove(id.parse(cid)), true as const),

    [CHANNELS.tasksList]: (filter) => d.tasks.list(taskFilterSchema.parse(filter ?? undefined)),
    [CHANNELS.tasksCreate]: (input) => d.tasks.create(taskInputSchema.parse(input)),
    [CHANNELS.tasksUpdate]: (tid, input) => d.tasks.update(id.parse(tid), taskInputSchema.parse(input)),
    [CHANNELS.tasksSetStatus]: (tid, status) => d.tasks.setStatus(id.parse(tid), z.enum(TASK_STATUSES).parse(status)),
    [CHANNELS.tasksRemove]: (tid) => (d.tasks.remove(id.parse(tid)), true as const),

    [CHANNELS.calendarRange]: (q) => d.calendar.range(calendarQuerySchema.parse(q)),

    [CHANNELS.scriptsList]: (cid) => d.scripts.list(id.parse(cid)),
    [CHANNELS.scriptsGenerate]: async (input) => {
      const r = await d.scriptService.generate(input as never)
      d.logger.info('script generated', r.data.id, `v${r.data.version}`)
      return r
    },
    [CHANNELS.scriptsRegenerateSection]: (input) => d.scriptService.regenerateSection(input as never),
    [CHANNELS.scriptsEdit]: (input) => {
      const e = editScriptSchema.parse(input)
      return d.scriptService.edit(e.scriptId, e.body, e.note)
    },
    [CHANNELS.scriptsChooseHook]: (input) => {
      const c = chooseHookSchema.parse(input)
      return d.scriptService.chooseHook(c.scriptId, c.index)
    },
    [CHANNELS.scriptsSendForReview]: (sid) => d.scripts.sendForReview(id.parse(sid)),
    [CHANNELS.scriptsApprove]: (input) => {
      const a = scriptApproveSchema.parse(input)
      const s = d.scripts.approve(a.scriptId, a.approvedBy, a.comments)
      d.logger.info('script approved', s.id)
      return s
    },
    [CHANNELS.scriptsRequestChanges]: (input) => {
      const c = scriptChangesSchema.parse(input)
      return d.scripts.requestChanges(c.scriptId, c.by, c.comments)
    },
    [CHANNELS.scriptsApprovals]: (sid) => d.scripts.approvals(id.parse(sid)),

    [CHANNELS.costsSummary]: (month) => d.usage.summary(monthSchema.parse(month)),
    [CHANNELS.costsBudget]: (cid) => d.usage.budget(id.parse(cid), monthOf(new Date())),

    [CHANNELS.mediaList]: (cid) => d.media.list(id.parse(cid)),
    [CHANNELS.mediaAddFiles]: async (cid, itemId) => {
      const clientId = id.parse(cid)
      const contentItemId = itemId === undefined || itemId === null ? null : id.parse(itemId)
      const paths = await d.pickFiles()
      if (!paths.length) return { added: [], skipped: [] }
      return d.videoService.addFiles(clientId, paths, contentItemId)
    },
    [CHANNELS.mediaRemove]: (aid) => (d.videoService.removeFile(id.parse(aid)), true as const),
    [CHANNELS.mediaUrl]: (aid) => d.videoService.fileUrl(id.parse(aid)),
    [CHANNELS.mediaMakeCaptions]: (input) => {
      const c = z
        .object({ assetId: id, model: z.enum(WHISPER_MODELS), language: z.enum(['auto', 'en', 'hi']) })
        .strict()
        .parse(input)
      return d.videoService.makeCaptions(c.assetId, c.model, c.language)
    },
    [CHANNELS.mediaCaptions]: (aid) => d.media.captions(id.parse(aid)) ?? null,

    [CHANNELS.videosList]: (cid) => d.videos.list(id.parse(cid)),
    [CHANNELS.videosCreate]: (input) => {
      const c = videoCreateSchema.parse(input)
      return d.videoService.create(c.contentItemId, templateIdSchema.parse(c.template), aspectIdSchema.parse(c.aspect), c.props)
    },
    [CHANNELS.videosUpdate]: (input) => {
      const u = videoUpdateSchema.parse(input)
      return d.videoService.update(u.videoId, u.aspect, u.props)
    },
    [CHANNELS.videosFill]: (input) => {
      const f = videoFillSchema.parse(input)
      return d.videoService.fill(f.videoId, f.instruction, f.overrideBudget)
    },
    [CHANNELS.videosRender]: (vid) => d.videoService.render(id.parse(vid)),
    [CHANNELS.videosCancel]: (vid) => d.videoService.cancelRender(id.parse(vid)),
    [CHANNELS.videosPreviewInput]: (vid) => d.videoService.previewInput(id.parse(vid)),
    [CHANNELS.videosFileUrl]: (vid) => d.videoService.renderUrl(id.parse(vid)),
    [CHANNELS.videosSendForReview]: (vid) => d.videos.sendForReview(id.parse(vid)),
    [CHANNELS.videosApprovals]: (vid) => d.videos.approvals(id.parse(vid)),
    [CHANNELS.videosOpen]: async (vid) => {
      await d.openPath(d.videoService.renderedFile(id.parse(vid)))
      return true as const
    },
    [CHANNELS.videosShowInFolder]: (vid) => (d.showInFolder(d.videoService.renderedFile(id.parse(vid))), true as const),

    [CHANNELS.engineStatus]: () => d.videoService.status(),
    [CHANNELS.engineCheckRender]: async () => {
      const r = await d.videoService.checkRender()
      return { seconds: r.seconds, width: r.width, height: r.height, fileName: r.file.split(/[\\/]/).pop() ?? '' }
    },
    [CHANNELS.enginePrepareWhisper]: async (model) => {
      await d.videoService.prepareWhisper(z.enum(WHISPER_MODELS).parse(model))
      return true as const
    },
    [CHANNELS.researchNotes]: (cid) => d.research.notes(id.parse(cid)),
    [CHANNELS.researchMake]: (input) => d.researchService.makeNote(input as never),
    [CHANNELS.researchRename]: (input) => d.researchService.rename(input),
    [CHANNELS.researchRemove]: (nid) => (d.research.removeNote(id.parse(nid)), true as const),
    [CHANNELS.researchToIdea]: (input) => d.researchService.toIdea(input),
    [CHANNELS.researchAds]: (cid) => d.research.ads(id.parse(cid)),
    [CHANNELS.researchSearchAds]: (input) => d.researchService.searchAds(input as never),
    [CHANNELS.researchSetAdIncluded]: (aid, included) => d.research.setIncluded(id.parse(aid), z.boolean().parse(included)),
    [CHANNELS.researchRemoveAd]: (aid) => (d.research.removeAd(id.parse(aid)), true as const),
    [CHANNELS.researchTestMeta]: () => d.researchService.testMeta(),
    [CHANNELS.researchOpenAd]: async (aid) => {
      const ad = d.research.ad(id.parse(aid))
      if (!ad) throw new Error('Ad not found')
      await d.openUrl(ad.libraryUrl)
      return true as const
    },
    [CHANNELS.runsStart]: (input) => runs().start(input as never),
    [CHANNELS.runsList]: (cid) => runs().list(id.parse(cid)),
    [CHANNELS.runsGet]: (rid) => runs().get(id.parse(rid)),
    [CHANNELS.runsResume]: (rid) => runs().resume(id.parse(rid)),
    [CHANNELS.runsCancel]: (rid) => runs().cancel(id.parse(rid)),
    [CHANNELS.stylesGet]: (cid) => styles().get(id.parse(cid)),
    [CHANNELS.stylesUpdate]: (cid, input) => styles().update(id.parse(cid), input as never),
    [CHANNELS.stylesLearn]: (input) => styles().learn(input as never),
    [CHANNELS.stylesSlots]: (cid) => styles().slots(id.parse(cid)),
    [CHANNELS.weekOverview]: (cid) => week().overview(id.parse(cid)),
    [CHANNELS.weekApproveScripts]: (input) => week().approveScripts(input as never),
    [CHANNELS.weekApproveWeek]: (input) => week().approveWeek(input as never),
    [CHANNELS.analyticsOverview]: (input) => analytics().overview(input as never),
    [CHANNELS.analyticsRefresh]: (cid) => analytics().refresh(id.parse(cid)),
    [CHANNELS.analyticsSaveManual]: (input) => analytics().saveManual(input as never),
    [CHANNELS.analyticsPostSnapshots]: (pid) => analytics().postSnapshots(id.parse(pid)),
    [CHANNELS.analyticsStats]: (cid, month) => analytics().stats(id.parse(cid), z.string().parse(month)),
    [CHANNELS.analyticsWriteMonthly]: async (input) => {
      const r = await analytics().writeMonthly(input as never)
      return { data: { report: r.report, moved: r.moved }, meta: r.meta }
    },
    [CHANNELS.analyticsReports]: (cid) => analytics().reports(id.parse(cid)),
    [CHANNELS.analyticsReport]: (cid, month) => analytics().report(id.parse(cid), z.string().parse(month)),
    [CHANNELS.analyticsExportPdf]: (cid, month) => analytics().exportPdf(id.parse(cid), z.string().parse(month)),
    [CHANNELS.animationsWrite]: (input) => anim().write(writeAnimationSchema.parse(input)),
    [CHANNELS.animationsRevise]: (input) => {
      const r = reviseAnimationSchema.parse(input)
      return anim().revise(r.animationId, r.direction, r.override)
    },
    [CHANNELS.animationsSetSlots]: (input) => {
      const s = setSlotsSchema.parse(input)
      return anim().setSlots(s.videoId, s.slots)
    },
    [CHANNELS.animationsGet]: (aid) => anim().get(id.parse(aid)),
    [CHANNELS.animationsForItem]: (cid) => anim().forItem(id.parse(cid)),
    [CHANNELS.animationsTemplates]: (cid) => anim().templates(id.parse(cid)),
    [CHANNELS.animationsSaveTemplate]: (input) => {
      const s = saveTemplateSchema.parse(input)
      return anim().saveTemplate(s.animationId, s.name)
    },
    [CHANNELS.animationsRemoveTemplate]: (aid) => anim().removeTemplate(id.parse(aid)),
    [CHANNELS.animationsFromTemplate]: (input) => {
      const f = fromTemplateSchema.parse(input)
      return anim().fromTemplate(f.templateId, f.contentItemId, f.slots)
    },
    [CHANNELS.dashboardStatus]: () => dash().status(),
    [CHANNELS.dashboardSync]: () => dash().sync(),
    [CHANNELS.dashboardLogins]: (cid) => dash().logins(id.parse(cid)),
    [CHANNELS.dashboardInvite]: (input) => dash().invite(input as never),
    [CHANNELS.dashboardResetPassword]: (lid) => dash().resetPassword(id.parse(lid)),
    [CHANNELS.dashboardRemoveLogin]: (lid) => (dash().removeLogin(id.parse(lid)), true as const),
    [CHANNELS.dashboardBriefs]: (cid) => dash().briefs(id.parse(cid)),
    [CHANNELS.dashboardStartBrief]: (bid) => dash().startBrief(id.parse(bid)),
    [CHANNELS.dashboardDismissBrief]: (bid) => dash().dismissBrief(id.parse(bid)),
    [CHANNELS.dashboardDecisions]: (cid) => dash().decisions(id.parse(cid)),
    [CHANNELS.dashboardVideoApprovals]: (cid) => dash().videoApprovals(id.parse(cid)),

    [CHANNELS.postingConnections]: (cid) => d.posting.connections(id.parse(cid)),
    [CHANNELS.postingConnect]: (input) => d.posting.connect(input),
    [CHANNELS.postingRefreshChannels]: (cid) => d.posting.refreshChannels(id.parse(cid)),
    [CHANNELS.postingRemoveConnection]: (cid) => (d.posting.removeConnection(id.parse(cid)), true as const),
    [CHANNELS.postingSetAccountEnabled]: (aid, enabled) => d.posting.setAccountEnabled(id.parse(aid), z.boolean().parse(enabled)),
    [CHANNELS.postingContext]: (iid) => d.posting.context(id.parse(iid)),
    [CHANNELS.postingSchedule]: (input) => d.posting.schedule(input),
    [CHANNELS.postingRefresh]: (pid) => d.posting.refresh(id.parse(pid)),
    [CHANNELS.postingCancel]: (pid, deleted) => d.posting.cancel(id.parse(pid), z.boolean().optional().parse(deleted ?? undefined) ?? false),
    [CHANNELS.postingMarkPosted]: (pid, url) => d.posting.markPosted(id.parse(pid), z.string().max(500).nullable().optional().parse(url ?? null)),
    [CHANNELS.postingMetrics]: (pid) => d.posting.metrics(id.parse(pid)),
    [CHANNELS.postingShowExport]: (pid) => (d.posting.showExport(id.parse(pid)), true as const),
    [CHANNELS.postingOpenPublished]: async (pid) => {
      const post = d.posting.get(id.parse(pid))
      if (!post?.publishedUrl || !post.publishedUrl.startsWith('https://')) throw new Error('No link for this post')
      await d.openUrl(post.publishedUrl)
      return true as const
    },
    [CHANNELS.postingList]: (cid) => d.posting.listForClient(id.parse(cid)),
    [CHANNELS.jobsGet]: (jid) => {
      const j = d.jobs.get(z.string().min(1).max(100).parse(jid))
      return j ? { id: j.id, type: j.type, status: j.status, error: j.error ?? null } : null
    }
  }

  const wrapped: Record<string, Handler> = {}
  for (const [channel, fn] of Object.entries(h)) {
    wrapped[channel] = async (...args: unknown[]): Promise<Result<unknown>> => {
      try {
        return { ok: true, data: await fn(...args) }
      } catch (err) {
        return fail(err, d.logger, channel)
      }
    }
  }
  return wrapped
}
