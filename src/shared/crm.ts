import { z } from 'zod'
import { PIPELINE } from './pipeline'

const text = (max: number) => z.string().trim().max(max)
const optText = (max: number) => text(max).optional()
/** YYYY-MM-DD, a calendar day in the user's local time. */
export const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
export const uuid = z.string().uuid()

/** Only http(s) links are kept, so nothing else can be opened from the app. */
export const webUrl = z
  .string()
  .trim()
  .max(2048)
  .url('Enter a full link starting with https://')
  .refine((u) => /^https?:\/\//i.test(u), 'Only http and https links are allowed')

// ---------- Briefs ----------
export const PLATFORMS = ['instagram', 'youtube', 'facebook', 'linkedin', 'other'] as const
export const briefInputSchema = z.object({
  clientId: uuid,
  goal: text(500).min(1, 'Goal is required'),
  platform: z.enum(PLATFORMS).default('instagram'),
  format: optText(120),
  deadline: dayString.optional(),
  keyMessage: optText(2000),
  cta: optText(300)
})
export type BriefInput = z.input<typeof briefInputSchema>
export interface Brief extends z.output<typeof briefInputSchema> {
  id: string
  createdAt: string
  updatedAt: string
}

// ---------- References ----------
export const refUrlInputSchema = z.object({
  clientId: uuid,
  url: webUrl,
  tags: z.array(text(40)).max(20).default([]),
  notes: optText(2000)
})
export type RefUrlInput = z.input<typeof refUrlInputSchema>
export const refPatchSchema = z.object({
  tags: z.array(text(40)).max(20).default([]),
  notes: optText(2000)
})
export type RefPatch = z.input<typeof refPatchSchema>
export interface Ref {
  id: string
  clientId: string
  kind: 'url' | 'file'
  url?: string
  /** File name only. The full path stays in the main process. */
  fileName?: string
  tags: string[]
  notes?: string
  createdAt: string
  updatedAt: string
}

// ---------- Competitors ----------
export const competitorInputSchema = z.object({
  clientId: uuid,
  name: text(120).min(1, 'Name is required'),
  handles: z.array(text(80)).max(10).default([]),
  /** A Meta Ad Library page link or page id, used for lookups in Phase 5. */
  adLibrary: optText(500),
  notes: optText(4000)
})
export type CompetitorInput = z.input<typeof competitorInputSchema>
export interface Competitor extends z.output<typeof competitorInputSchema> {
  id: string
  createdAt: string
  updatedAt: string
}

// ---------- Content items ----------
export const contentStatusSchema = z.enum(PIPELINE)
export type ContentStatus = z.infer<typeof contentStatusSchema>
/** Stages a card can be dragged between freely. */
export const FREE_STAGES = ['idea', 'scripting', 'script_review', 'editing', 'video_review'] as const
/** Stages only the posting step (Phase 6) may set. */
export const POSTING_STAGES = ['scheduled', 'published', 'reported'] as const
export const SOURCE_TYPES = ['reference', 'competitor', 'trend', 'manual'] as const

export const contentInputSchema = z.object({
  clientId: uuid,
  briefId: uuid.optional(),
  title: text(200).min(1, 'Title is required'),
  hook: optText(500),
  angle: optText(1000),
  format: optText(120),
  sourceType: z.enum(SOURCE_TYPES).default('manual'),
  sourceId: uuid.optional(),
  notes: optText(4000),
  dueDate: dayString.optional()
})
export type ContentInput = z.input<typeof contentInputSchema>
export interface ContentItem extends Omit<z.output<typeof contentInputSchema>, 'clientId'> {
  id: string
  clientId: string
  clientName: string
  status: ContentStatus
  boardPosition: number
  createdAt: string
  updatedAt: string
}

export const moveSchema = z.object({
  id: uuid,
  status: contentStatusSchema,
  /** Position in the target column, 0 = top. */
  index: z.number().int().min(0).max(100_000)
})
export type MoveInput = z.infer<typeof moveSchema>

export const approveSchema = z.object({
  id: uuid,
  approvedBy: text(80).min(1, 'Type who is approving'),
  comments: optText(2000)
})
export type ApproveInput = z.input<typeof approveSchema>

export const requestChangesSchema = z.object({
  id: uuid,
  approvedBy: text(80).min(1, 'Type who is reviewing'),
  comments: text(2000).min(1, 'Say what needs to change')
})
export type RequestChangesInput = z.input<typeof requestChangesSchema>

export interface Approval {
  id: string
  entityType: 'content_item' | 'script' | 'video'
  entityId: string
  decision: 'approved' | 'changes_requested' | 'reopened'
  approvedBy: string
  comments?: string
  createdAt: string
}

// ---------- Tasks ----------
export const TASK_STATUSES = ['todo', 'doing', 'done'] as const
export const LINKED_TYPES = ['client', 'content_item', 'brief'] as const
export const taskInputSchema = z
  .object({
    title: text(200).min(1, 'Title is required'),
    owner: optText(80),
    dueDate: dayString.optional(),
    status: z.enum(TASK_STATUSES).default('todo'),
    linkedType: z.enum(LINKED_TYPES).optional(),
    linkedId: uuid.optional(),
    notes: optText(4000)
  })
  .refine((t) => !!t.linkedType === !!t.linkedId, 'A link needs both its type and id')
export type TaskInput = z.input<typeof taskInputSchema>
export interface Task extends z.output<typeof taskInputSchema> {
  id: string
  /** The client this task belongs to, worked out from its link. */
  clientId?: string
  clientName?: string
  linkedTitle?: string
  createdAt: string
  updatedAt: string
}
export const taskFilterSchema = z
  .object({
    clientId: uuid.optional(),
    status: z.enum(TASK_STATUSES).optional(),
    linkedType: z.enum(LINKED_TYPES).optional(),
    linkedId: uuid.optional()
  })
  .default({})
export type TaskFilter = z.input<typeof taskFilterSchema>

// ---------- Calendar ----------
export const calendarQuerySchema = z
  .object({ from: dayString, to: dayString, clientId: uuid.optional() })
  .refine((q) => q.from <= q.to, 'Start date must be before end date')
export type CalendarQuery = z.input<typeof calendarQuerySchema>
export type CalendarKind = 'post' | 'brief_deadline' | 'task_due' | 'content_due'
export interface CalendarEvent {
  /** YYYY-MM-DD */
  date: string
  /** ISO time for posts, absent for all-day items. */
  time?: string
  kind: CalendarKind
  title: string
  clientId?: string
  clientName?: string
  refId: string
  status?: string
}

export interface ClientSummary {
  stageCounts: Partial<Record<ContentStatus, number>>
  openTasks: number
  briefs: number
  refs: number
  competitors: number
}
