import { TIER_FOR } from '@shared/ai'
import { noteForScripts } from '@shared/research'
import {
  LEARNED_STYLE_JSON_SCHEMA,
  learnStyleSchema,
  learnedStyleSchema,
  istNow,
  styleInputSchema,
  styleText,
  weekSlots,
  type ClientStyle,
  type LearnStyleInput,
  type StartRunInput,
  type StyleInput
} from '@shared/runs'
import { TEMPLATE_IDS, TEMPLATE_INFO } from '@shared/templates'
import type { ClaudeService } from '../ai/claude'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { PipelineRepo } from '../db/repos/pipeline'
import type { PostsRepo } from '../db/repos/posts'
import type { RefsRepo } from '../db/repos/refs'
import type { ResearchRepo } from '../db/repos/research'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { StylesRepo } from '../db/repos/styles'
import type { Logger } from '../logger'
import { brandProfile, material } from './scripts'

export const DEFAULT_WEEKLY_PROMPT = "Next week's posts in the brand's usual style"
/** An auto run counts as this week's if it started less than this long ago. */
const AUTO_GAP_MS = 6 * 86_400_000

export interface StyleServiceDeps {
  styles: StylesRepo
  clients: ClientsRepo
  content: ContentRepo
  scripts: ScriptsRepo
  refs: RefsRepo
  research?: ResearchRepo
  pipeline: PipelineRepo
  posts?: Pick<PostsRepo, 'listForClient'>
  claude: ClaudeService
  /** Starts a pipeline run (the pipeline service's start). */
  startRun: (input: StartRunInput) => { id: string }
  logger: Logger
  now?: () => Date
}

/** "YYYY-MM-DD HH:MM" in IST for every post of the client that holds a slot. */
export function takenSlots(posts: Pick<PostsRepo, 'listForClient'> | undefined, clientId: string): Set<string> {
  const out = new Set<string>()
  for (const p of posts?.listForClient(clientId) ?? []) {
    if (p.status === 'cancelled' || p.status === 'failed' || !p.scheduledAt) continue
    const t = new Date(new Date(p.scheduledAt).getTime() + 330 * 60_000).toISOString()
    out.add(`${t.slice(0, 10)} ${t.slice(11, 16)}`)
  }
  return out
}

export function createStyleService(d: StyleServiceDeps) {
  const now = () => (d.now ? d.now() : new Date())

  function approvedScripts(clientId: string) {
    const out: Array<{ hook: string; caption: string; durationS: number }> = []
    const cards = d.content
      .list({ clientId })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    for (const c of cards) {
      const s = d.scripts.list(c.id).find((v) => v.status === 'approved')
      if (s) out.push({ hook: s.body.hook, caption: s.body.caption.slice(0, 300), durationS: s.body.durationS })
      if (out.length >= 10) break
    }
    return out
  }

  return {
    get(clientId: string): ClientStyle {
      return d.styles.get(clientId)
    },
    update(clientId: string, input: StyleInput): ClientStyle {
      if (!d.clients.get(clientId)) throw new Error('Client not found')
      return d.styles.save(clientId, styleInputSchema.parse(input))
    },
    /** Asks Claude to write the client's style from what the app knows about it. */
    async learn(input: LearnStyleInput): Promise<ClientStyle> {
      const s = learnStyleSchema.parse(input)
      const client = d.clients.get(s.clientId)
      if (!client) throw new Error('Client not found')
      const refs = d.refs
        .list(client.id)
        .slice(0, 20)
        .map((r) => ({ kind: r.kind, tags: r.tags, notes: r.notes, url: r.url }))
      const scripts = approvedScripts(client.id)
      const note = d.research?.latest(client.id)
      const r = await d.claude.run({
        step: 'style',
        tier: TIER_FOR.style,
        promptName: 'style-profile',
        clientId: client.id,
        brandContext: brandProfile(client),
        userContent: material({
          description: s.description,
          references: refs.length ? refs : undefined,
          approvedScripts: scripts.length ? scripts : undefined,
          research: note ? noteForScripts(note) : undefined,
          templates: TEMPLATE_IDS.map((t) => ({ id: t, name: TEMPLATE_INFO[t].label, goodFor: TEMPLATE_INFO[t].blurb }))
        }),
        schema: learnedStyleSchema,
        jsonSchema: LEARNED_STYLE_JSON_SCHEMA as unknown as Record<string, unknown>
      })
      const old = d.styles.get(client.id)
      const learned = r.data
      return d.styles.save(
        client.id,
        { ...old, summary: styleText(learned), defaultTemplate: learned.template, durationS: learned.durationS },
        { trained: true }
      )
    },
    /** The open posting slots of the next 7 days for this client. */
    slots(clientId: string, from: Date = now()) {
      return weekSlots(d.styles.get(clientId), from, takenSlots(d.posts, clientId))
    },
    /**
     * Called every minute. On each client's planning day and hour (IST), starts one run that makes
     * next week's videos, unless an auto run already started in the last 6 days. Returns the run ids.
     */
    autoTick(): string[] {
      const t = now()
      const ist = istNow(t)
      const started: string[] = []
      for (const style of d.styles.autoOn()) {
        if (ist.weekday !== style.planDay || ist.hour < style.planHour) continue
        if (!d.clients.get(style.clientId)) continue
        const recent = d.pipeline
          .list(style.clientId)
          .some((r) => r.source === 'auto' && t.getTime() - new Date(r.createdAt).getTime() < AUTO_GAP_MS)
        if (recent) continue
        const count = Math.min(10, weekSlots(style, t, takenSlots(d.posts, style.clientId)).length)
        if (count === 0) continue
        try {
          const run = d.startRun({
            clientId: style.clientId,
            prompt: style.weeklyPrompt || DEFAULT_WEEKLY_PROMPT,
            count,
            template: style.defaultTemplate ?? undefined,
            durationS: style.durationS,
            source: 'auto'
          })
          started.push(run.id)
          d.logger.info('weekly auto run started', style.clientId, run.id, count)
        } catch (err) {
          d.logger.error('weekly auto run failed to start', style.clientId, err instanceof Error ? err.message : String(err))
        }
      }
      return started
    }
  }
}
export type StyleService = ReturnType<typeof createStyleService>
