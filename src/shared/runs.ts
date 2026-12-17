import { z } from 'zod'
import { templateIdSchema, type TemplateId } from './templates'

/**
 * Phase 7: one pipeline per client. A prompt goes in; the app makes ideas, then scripts, then
 * videos. It stops at Script review and at Video review: a person approves every script and
 * every video before anything can be scheduled. No setting skips those two stops.
 */

export const RUN_STATUSES = ['queued', 'running', 'waiting_review', 'waiting_limit', 'done', 'failed', 'cancelled'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]
export const RUN_SOURCES = ['manual', 'auto', 'client'] as const
export type RunSource = (typeof RUN_SOURCES)[number]

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'Waiting to start',
  running: 'Working',
  waiting_review: 'Waiting for your review',
  waiting_limit: 'Waiting for your Claude plan limit to reset',
  done: 'Done',
  failed: 'Stopped',
  cancelled: 'Cancelled'
}

export const startRunSchema = z.object({
  clientId: z.string().uuid(),
  prompt: z.string().trim().min(3, 'Write what you want made').max(2000),
  count: z.number().int().min(1).max(10).default(3),
  /** Leave empty to let Claude pick the best template for each idea. */
  template: templateIdSchema.optional(),
  durationS: z.number().int().min(10).max(90).default(30),
  source: z.enum(RUN_SOURCES).default('manual')
})
export type StartRunInput = z.input<typeof startRunSchema>

/** What Claude returns for the ideas step. */
export const ideasSchema = z.object({
  ideas: z
    .array(
      z.object({
        title: z.string().trim().min(3).max(120),
        hook: z.string().trim().min(3).max(200),
        angle: z.string().trim().min(3).max(300),
        template: templateIdSchema,
        notes: z.string().trim().max(500).default('')
      })
    )
    .min(1)
    .max(10)
})
export type Ideas = z.infer<typeof ideasSchema>

export function ideasJsonSchema(templates: readonly TemplateId[], count: number) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['ideas'],
    properties: {
      ideas: {
        type: 'array',
        minItems: count,
        maxItems: count,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'hook', 'angle', 'template', 'notes'],
          properties: {
            title: { type: 'string', description: 'Short card title, up to 10 words' },
            hook: { type: 'string', description: 'The first line said or shown, up to 15 words' },
            angle: { type: 'string', description: 'Why this works for the audience, one sentence' },
            template: { type: 'string', enum: [...templates] },
            notes: { type: 'string', description: 'Anything the script writer should know, or empty' }
          }
        }
      }
    }
  } as const
}

/** Where one card of a run stands, worked out from the card, its scripts and its videos. */
export type ItemStage =
  | 'needs_script'
  | 'script_review'
  | 'script_changes'
  | 'needs_video'
  | 'rendering'
  | 'render_failed'
  | 'needs_review_send'
  | 'video_review'
  | 'approved'
  | 'blocked'

export const ITEM_STAGE_LABELS: Record<ItemStage, string> = {
  needs_script: 'Script next',
  script_review: 'Script waiting for your review',
  script_changes: 'Changes asked on the script',
  needs_video: 'Video next',
  rendering: 'Rendering',
  render_failed: 'Render failed',
  needs_review_send: 'Video ready',
  video_review: 'Video waiting for your review',
  approved: 'Approved',
  blocked: 'Needs you'
}

export interface PipelineItem {
  contentItemId: string
  title: string
  template: TemplateId
  cardStatus: string
  stage: ItemStage
  /** A problem the pipeline could not solve for this card, such as a missing photo. */
  note: string | null
}

export interface PipelineRun {
  id: string
  clientId: string
  prompt: string
  count: number
  template: TemplateId | null
  durationS: number
  source: RunSource
  status: RunStatus
  step: string | null
  error: string | null
  retryAt: string | null
  createdAt: string
  updatedAt: string
  items: PipelineItem[]
}

// ---- client style profile ("training") and the weekly auto run ----

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 19:00')

/** Where approved videos are scheduled from the weekly approval screen. */
export const styleDestinationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }).strict(),
  z.object({ kind: z.literal('account'), accountId: z.string().uuid() }).strict()
])
export type StyleDestination = z.infer<typeof styleDestinationSchema>

export const styleInputSchema = z.object({
  summary: z.string().trim().max(4000).default(''),
  defaultTemplate: templateIdSchema.nullable().default(null),
  durationS: z.number().int().min(10).max(90).default(30),
  /** Days of the week to post on: 0 is Sunday. */
  postDays: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5, 6, 0]),
  postTimes: z.array(time).min(1, 'Add at least one posting time').max(3).default(['19:00']),
  weeklyPrompt: z.string().trim().max(1000).default(''),
  autoOn: z.boolean().default(false),
  planDay: z.number().int().min(0).max(6).default(5),
  planHour: z.number().int().min(0).max(23).default(10),
  destination: styleDestinationSchema.nullable().default(null)
})
export type StyleInput = z.input<typeof styleInputSchema>
export interface ClientStyle extends z.output<typeof styleInputSchema> {
  clientId: string
  trainedAt: string | null
  updatedAt: string | null
}

export const learnStyleSchema = z.object({
  clientId: z.string().uuid(),
  /** In the user's words: what this client's videos should feel like. */
  description: z.string().trim().max(2000).default('')
})
export type LearnStyleInput = z.input<typeof learnStyleSchema>

/** What Claude returns when it learns a client's style. */
export const learnedStyleSchema = z.object({
  tone: z.string().trim().min(3).max(400),
  hooks: z.array(z.string().trim().min(3).max(200)).min(1).max(6),
  formats: z.array(z.string().trim().min(3).max(200)).min(1).max(6),
  visuals: z.string().trim().min(3).max(400),
  avoid: z.array(z.string().trim().min(3).max(200)).max(6),
  template: templateIdSchema,
  durationS: z.number().int().min(10).max(90)
})
export type LearnedStyle = z.infer<typeof learnedStyleSchema>

export const LEARNED_STYLE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tone', 'hooks', 'formats', 'visuals', 'avoid', 'template', 'durationS'],
  properties: {
    tone: { type: 'string', description: 'How the videos sound and feel, one or two sentences' },
    hooks: { type: 'array', items: { type: 'string' }, description: 'Hook patterns that fit this brand, with a short example each' },
    formats: { type: 'array', items: { type: 'string' }, description: 'Video formats to favour' },
    visuals: { type: 'string', description: 'Look and pacing: colours, cuts, text on screen' },
    avoid: { type: 'array', items: { type: 'string' }, description: 'Things to leave out' },
    template: { type: 'string', enum: ['talking-head', 'product-showcase', 'text-explainer', 'before-after', 'testimonial'] },
    durationS: { type: 'integer', description: 'Best length in seconds, 10 to 90' }
  }
} as const

/** The learned style as editable text, the form Claude reads it back in. */
export function styleText(s: LearnedStyle): string {
  const list = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n')
  return [
    `Tone: ${s.tone}`,
    `Hooks that fit:\n${list(s.hooks)}`,
    `Formats:\n${list(s.formats)}`,
    `Look and pacing: ${s.visuals}`,
    s.avoid.length ? `Avoid:\n${list(s.avoid)}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** A date (YYYY-MM-DD) and its weekday in IST. */
function istParts(d: Date): { date: string; weekday: number; hour: number } {
  const t = new Date(d.getTime() + 330 * 60_000)
  return { date: t.toISOString().slice(0, 10), weekday: t.getUTCDay(), hour: t.getUTCHours() }
}
export const istNow = istParts

/**
 * The posting slots in the 7 days after `from` (IST), from the style's days and times, skipping
 * slots already taken. Sorted by time.
 */
export function weekSlots(style: Pick<ClientStyle, 'postDays' | 'postTimes'>, from: Date, taken: Set<string> = new Set()): Array<{ date: string; time: string }> {
  const out: Array<{ date: string; time: string }> = []
  const start = istParts(from)
  const base = Date.UTC(Number(start.date.slice(0, 4)), Number(start.date.slice(5, 7)) - 1, Number(start.date.slice(8, 10)))
  const times = [...style.postTimes].sort()
  for (let i = 1; i <= 7; i++) {
    const day = new Date(base + i * 86_400_000)
    if (!style.postDays.includes(day.getUTCDay())) continue
    const date = day.toISOString().slice(0, 10)
    for (const time of times) if (!taken.has(`${date} ${time}`)) out.push({ date, time })
  }
  return out
}

// ---- weekly batch approval ----

export interface WeekScript {
  contentItemId: string
  title: string
  scriptId: string
  version: number
  hook: string
  cta: string
  beats: number
  durationS: number
  caption: string
}
export interface WeekVideo {
  contentItemId: string
  title: string
  videoId: string
  version: number
  durationS: number | null
  caption: string
  hashtags: string[]
}
export interface WeekOverview {
  scripts: WeekScript[]
  videos: WeekVideo[]
  /** Open posting slots of the next 7 days (IST), in order. */
  slots: Array<{ date: string; time: string }>
  destination: StyleDestination | null
}

export const approveScriptsSchema = z.object({
  scriptIds: z.array(z.string().uuid()).min(1, 'Pick at least one script').max(50),
  approvedBy: z.string().trim().min(1, 'Add your name in Settings first').max(80)
})
export type ApproveScriptsInput = z.input<typeof approveScriptsSchema>

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date')
export const approveWeekSchema = z
  .object({
    clientId: z.string().uuid(),
    items: z
      .array(z.object({ contentItemId: z.string().uuid(), date, time }))
      .min(1, 'Pick at least one video')
      .max(30),
    destination: styleDestinationSchema,
    approvedBy: z.string().trim().min(1, 'Add your name in Settings first').max(80),
    /** The explicit click in the confirmation dialog that lists every post. */
    confirm: z.literal(true)
  })
  .refine((w) => new Set(w.items.map((i) => i.contentItemId)).size === w.items.length, { message: 'A video is listed twice' })
  .refine((w) => new Set(w.items.map((i) => `${i.date} ${i.time}`)).size === w.items.length, { message: 'Two videos share one time slot' })
export type ApproveWeekInput = z.input<typeof approveWeekSchema>

export interface WeekResult {
  contentItemId: string
  title: string
  approved: boolean
  scheduled: boolean
  error: string | null
}
