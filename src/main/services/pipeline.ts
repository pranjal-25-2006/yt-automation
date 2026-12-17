import { TIER_FOR } from '@shared/ai'
import { noteForScripts } from '@shared/research'
import {
  ideasJsonSchema,
  ideasSchema,
  startRunSchema,
  type ItemStage,
  type PipelineItem,
  type PipelineRun,
  type StartRunInput
} from '@shared/runs'
import { ASSET_SLOTS, TEMPLATE_IDS, TEMPLATE_INFO, type TemplateId } from '@shared/templates'
import { PlanLimitError } from '../ai/claude-code'
import type { ClaudeService } from '../ai/claude'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { MediaRepo } from '../db/repos/media'
import type { PipelineRepo, RunItemRecord, RunRecord } from '../db/repos/pipeline'
import type { ResearchRepo } from '../db/repos/research'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { Logger } from '../logger'
import { brandProfile, material, type ScriptService } from './scripts'
import type { VideoService } from './videos'

/** How long a run waits before trying again after the Claude plan limit is reached. */
export const LIMIT_RETRY_MS = 30 * 60_000

export interface PipelineServiceDeps {
  pipeline: PipelineRepo
  clients: ClientsRepo
  content: ContentRepo
  scripts: ScriptsRepo
  videos: VideosRepo
  media: MediaRepo
  research?: ResearchRepo
  claude: ClaudeService
  scriptService: ScriptService
  videoService: Pick<VideoService, 'create' | 'fill' | 'render'>
  /** Runs the run's work in the background. Tests run it inline. */
  enqueue: (runId: string) => void
  /** The client's saved video style, as text for Claude. */
  style?: (clientId: string) => string | undefined
  logger: Logger
  now?: () => Date
}

/** Templates whose required media this client already has in the library. */
export function usableTemplates(media: MediaRepo, clientId: string): TemplateId[] {
  const files = media.list(clientId)
  return TEMPLATE_IDS.filter((t) =>
    Object.values(ASSET_SLOTS[t]).every((slot) => !slot.required || files.some((f) => slot.kinds.includes(f.kind)))
  )
}

export function createPipelineService(d: PipelineServiceDeps) {
  const now = () => (d.now ? d.now() : new Date())
  const busy = new Set<string>()

  function stageOf(item: RunItemRecord): { stage: ItemStage; cardStatus: string; title: string } | null {
    const card = d.content.get(item.contentItemId)
    if (!card) return null
    const s = card.status
    let stage: ItemStage
    if (s === 'idea' || s === 'scripting') {
      stage = d.scripts.list(card.id).length === 0 ? 'needs_script' : 'script_changes'
    } else if (s === 'script_review') {
      stage = 'script_review'
    } else if (s === 'editing') {
      const v = d.videos.list(card.id)[0]
      if (!v || v.status === 'draft') stage = 'needs_video'
      else if (v.status === 'rendering') stage = 'rendering'
      else if (v.status === 'ready') stage = 'needs_review_send'
      else if (v.status === 'failed') stage = 'render_failed'
      else stage = 'needs_video'
    } else if (s === 'video_review') {
      stage = 'video_review'
    } else {
      stage = 'approved'
    }
    if (item.note && (stage === 'needs_script' || stage === 'needs_video')) stage = 'blocked'
    return { stage, cardStatus: s, title: card.title }
  }

  function view(run: RunRecord): PipelineRun {
    const items: PipelineItem[] = []
    for (const it of d.pipeline.items(run.id)) {
      const st = stageOf(it)
      if (!st) continue
      items.push({ contentItemId: it.contentItemId, title: st.title, template: it.template, cardStatus: st.cardStatus, stage: st.stage, note: it.note })
    }
    return { ...run, items }
  }

  /** True when the run can make progress without a person: there is AI or render work to start. */
  function hasWork(run: RunRecord): boolean {
    if (run.status === 'cancelled' || run.status === 'done' || run.status === 'failed') return false
    if (run.status === 'waiting_limit') return !run.retryAt || run.retryAt <= now().toISOString()
    const items = d.pipeline.items(run.id)
    if (items.length === 0) return true
    return items.some((it) => {
      const st = stageOf(it)
      return st !== null && (st.stage === 'needs_script' || st.stage === 'needs_video' || st.stage === 'needs_review_send')
    })
  }

  /** Works out the run's status from its cards once the work it could do is done. */
  function settle(run: RunRecord): RunRecord {
    const stages = d.pipeline
      .items(run.id)
      .map(stageOf)
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .map((x) => x.stage)
    if (stages.length === 0) return d.pipeline.setStatus(run.id, { status: 'failed', error: 'All cards of this run were deleted.' })
    if (stages.every((s) => s === 'approved')) return d.pipeline.setStatus(run.id, { status: 'done', step: 'Every video is approved' })
    if (stages.some((s) => s === 'rendering')) return d.pipeline.setStatus(run.id, { status: 'running', step: 'Rendering videos' })
    const review = stages.filter((s) => s === 'script_review' || s === 'video_review').length
    const blocked = stages.filter((s) => s === 'blocked' || s === 'script_changes' || s === 'render_failed').length
    const parts = [review ? `${review} waiting for your review` : '', blocked ? `${blocked} need${blocked === 1 ? 's' : ''} you` : ''].filter(Boolean)
    return d.pipeline.setStatus(run.id, { status: 'waiting_review', step: parts.join(', ') || 'Waiting for you' })
  }

  async function makeIdeas(run: RunRecord): Promise<void> {
    const client = d.clients.get(run.clientId)
    if (!client) throw new Error('Client not found')
    d.pipeline.setStep(run.id, `Making ${run.count} idea${run.count === 1 ? '' : 's'}`)
    const usable = usableTemplates(d.media, client.id)
    const templates: TemplateId[] = run.template ? [run.template] : usable
    const recent = d.content
      .list({ clientId: client.id })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 30)
      .map((c) => c.title)
    const note = d.research?.latest(client.id)
    const r = await d.claude.run({
      step: 'ideas',
      tier: TIER_FOR.ideas,
      promptName: 'idea-generator',
      clientId: client.id,
      brandContext: brandProfile(client),
      userContent: material({
        request: run.prompt,
        count: run.count,
        style: d.style?.(client.id),
        templates: templates.map((t) => ({ id: t, name: TEMPLATE_INFO[t].label, goodFor: TEMPLATE_INFO[t].blurb, ready: usable.includes(t) })),
        template: run.template ?? undefined,
        recent: recent.length ? recent : undefined,
        research: note ? noteForScripts(note) : undefined,
        today: now().toISOString().slice(0, 10)
      }),
      schema: ideasSchema,
      jsonSchema: ideasJsonSchema(templates, run.count) as unknown as Record<string, unknown>
    })
    r.data.ideas.slice(0, run.count).forEach((idea, i) => {
      const card = d.content.create({
        clientId: client.id,
        title: idea.title,
        hook: idea.hook,
        angle: idea.angle,
        format: 'reel',
        notes: [idea.notes, `From pipeline: ${run.prompt.slice(0, 300)}`].filter(Boolean).join('\n\n')
      })
      const template = run.template ?? (templates.includes(idea.template) ? idea.template : templates[0]!)
      d.pipeline.addItem(run.id, card.id, template, i)
    })
  }

  async function scriptFor(run: RunRecord, item: RunItemRecord): Promise<void> {
    const client = d.clients.get(run.clientId)!
    const style = d.style?.(client.id)?.trim()
    const direction = style ? `Follow the brand's video style:\n${style}`.slice(0, 1000) : undefined
    const r = await d.scriptService.generate({ contentItemId: item.contentItemId, language: client.language, durationS: run.durationS, direction })
    d.scripts.sendForReview(r.data.id)
  }

  async function videoFor(item: RunItemRecord): Promise<void> {
    let v = d.videos.list(item.contentItemId)[0]
    if (!v || v.status !== 'draft') v = d.videoService.create(item.contentItemId, item.template, '9:16', {})
    await d.videoService.fill(v.id)
    d.videoService.render(v.id)
  }

  /**
   * Does every step the run can do without a person, then settles its status. Safe to call again
   * at any time: each step looks at where the card is, so nothing is made twice.
   */
  async function advance(runId: string): Promise<PipelineRun> {
    let run = d.pipeline.mustGet(runId)
    if (run.status === 'cancelled' || run.status === 'done') return view(run)
    if (busy.has(runId)) return view(run)
    busy.add(runId)
    try {
      run = d.pipeline.setStatus(run.id, { status: 'running', step: 'Starting' })
      if (d.pipeline.items(run.id).length === 0) await makeIdeas(run)

      const items = d.pipeline.items(run.id)
      for (const [i, item] of items.entries()) {
        if (d.pipeline.mustGet(run.id).status === 'cancelled') return view(d.pipeline.mustGet(run.id))
        const st = stageOf(item)
        if (!st) continue
        const label = `card ${i + 1} of ${items.length}`
        try {
          if (st.stage === 'needs_script') {
            d.pipeline.setStep(run.id, `Writing the script for ${label}`)
            await scriptFor(run, item)
          } else if (st.stage === 'needs_video') {
            d.pipeline.setStep(run.id, `Making the video for ${label}`)
            await videoFor(item)
          } else if (st.stage === 'needs_review_send') {
            const v = d.videos.list(item.contentItemId)[0]!
            d.videos.sendForReview(v.id)
          } else continue
          if (item.note) d.pipeline.setNote(run.id, item.contentItemId, null)
        } catch (err) {
          if (err instanceof PlanLimitError) throw err
          const msg = err instanceof Error ? err.message : String(err)
          d.logger.warn('pipeline step failed', run.id, item.contentItemId, msg)
          d.pipeline.setNote(run.id, item.contentItemId, msg.slice(0, 500))
        }
      }
      return view(settle(d.pipeline.mustGet(run.id)))
    } catch (err) {
      if (err instanceof PlanLimitError) {
        const retryAt = new Date(now().getTime() + LIMIT_RETRY_MS).toISOString()
        d.logger.info('pipeline waiting for plan limit', run.id, err.resetsAt ?? '')
        return view(d.pipeline.setStatus(run.id, { status: 'waiting_limit', step: err.message, retryAt }))
      }
      const msg = err instanceof Error ? err.message : String(err)
      d.logger.error('pipeline run failed', run.id, msg)
      return view(d.pipeline.setStatus(run.id, { status: 'failed', error: msg.slice(0, 1000) }))
    } finally {
      busy.delete(runId)
    }
  }

  return {
    start(input: StartRunInput): PipelineRun {
      const s = startRunSchema.parse(input)
      if (!d.clients.get(s.clientId)) throw new Error('Client not found')
      const run = d.pipeline.create({ clientId: s.clientId, prompt: s.prompt, count: s.count, template: s.template ?? null, durationS: s.durationS, source: s.source })
      d.enqueue(run.id)
      return view(run)
    },
    advance,
    get(runId: string): PipelineRun {
      return view(d.pipeline.mustGet(runId))
    },
    list(clientId: string): PipelineRun[] {
      return d.pipeline.list(clientId).map(view)
    },
    /** Picks the run back up, for example after scripts were approved or a photo was added. */
    resume(runId: string): PipelineRun {
      const run = d.pipeline.mustGet(runId)
      if (run.status === 'cancelled' || run.status === 'done') throw new Error('This run is finished. Start a new one.')
      for (const it of d.pipeline.items(run.id)) if (it.note) d.pipeline.setNote(run.id, it.contentItemId, null)
      d.pipeline.setStatus(run.id, { status: 'queued', step: 'Waiting to start' })
      d.enqueue(run.id)
      return view(d.pipeline.mustGet(run.id))
    },
    /** Stops the run. Cards already made stay on the board. */
    cancel(runId: string): PipelineRun {
      d.pipeline.mustGet(runId)
      return view(d.pipeline.setStatus(runId, { status: 'cancelled', step: 'Cancelled' }))
    },
    /** A render finished: let its run send the video for review. */
    onRendered(videoId: string): void {
      const v = d.videos.get(videoId)
      if (!v) return
      const runId = d.pipeline.runOfCard(v.contentItemId)
      const run = runId ? d.pipeline.get(runId) : undefined
      if (run && hasWork(run)) d.enqueue(run.id)
    },
    /** Called every minute: queues open runs that can move on (scripts approved, plan limit reset). */
    tick(): string[] {
      const queued: string[] = []
      for (const run of d.pipeline.open()) {
        if (busy.has(run.id) || run.status === 'queued' || run.status === 'running') continue
        if (hasWork(run)) {
          d.enqueue(run.id)
          queued.push(run.id)
        } else if (run.status === 'waiting_review') {
          settle(run)
        }
      }
      return queued
    },
    /** Runs left 'running' by a crash or close go back in the queue. */
    recover(): void {
      for (const run of d.pipeline.open()) if (run.status === 'running' || run.status === 'queued') d.enqueue(run.id)
    }
  }
}
export type PipelineService = ReturnType<typeof createPipelineService>
