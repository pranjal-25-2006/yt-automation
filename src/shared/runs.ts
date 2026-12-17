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
