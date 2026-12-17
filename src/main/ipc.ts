import { z, ZodError } from 'zod'
import { CHANNELS, type AppInfo, type KeyTestResult, type Result } from '@shared/ipc'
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
import { KeychainUnavailableError, type Keychain } from './secrets/keychain'
import { registerSecret, type Logger } from './logger'

export interface IpcDeps {
  clients: ClientsRepo
  settings: SettingsRepo
  keychain: Keychain
  logger: Logger
  info: () => Omit<AppInfo, 'keychainAvailable'>
  testKey: (key: string) => Promise<KeyTestResult>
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
}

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
  const h: Record<string, Handler> = {
    [CHANNELS.appInfo]: () => ({ ...d.info(), keychainAvailable: (keychainOk ??= d.keychain.available()) }),
    [CHANNELS.settingsGet]: () => d.settings.get(),
    [CHANNELS.settingsUpdate]: (patch) => d.settings.update(settingsPatchSchema.parse(patch)),

    [CHANNELS.secretsHas]: (name) => d.keychain.has(secretNameSchema.parse(name)),
    [CHANNELS.secretsSet]: (name, value) => {
      const n = secretNameSchema.parse(name)
      const v = n === 'anthropic_api_key' ? anthropicKeySchema.parse(value) : z.string().trim().min(1).max(4000).parse(value)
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
      const item = d.content.approve(a)
      d.logger.info('content approved', item.id)
      return item
    },
    [CHANNELS.contentRequestChanges]: (input) => d.content.requestChanges(requestChangesSchema.parse(input)),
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
    [CHANNELS.costsBudget]: (cid) => d.usage.budget(id.parse(cid), monthOf(new Date()))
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
