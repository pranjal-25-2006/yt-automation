import { z } from 'zod'

/** Posting providers. 'manual' is the export folder used when no provider is connected. */
export const PROVIDERS = ['manual', 'buffer', 'zernio', 'meta'] as const
export type ProviderId = (typeof PROVIDERS)[number]
/** Providers that need a key and a connection. */
export const CONNECTABLE = ['buffer', 'zernio', 'meta'] as const
export type ConnectableProvider = (typeof CONNECTABLE)[number]

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  manual: 'Manual export',
  buffer: 'Buffer',
  zernio: 'Zernio',
  meta: 'Meta (own app)'
}

/** Where each provider's key comes from, shown next to the paste box. */
export const PROVIDER_KEY_HELP: Record<ConnectableProvider, string> = {
  buffer: "Buffer: Settings → API in publish.buffer.com. Make the key on or after 3 Dec 2026 so it can upload videos.",
  zernio: 'Zernio: API keys in your Zernio dashboard. The free plan covers 2 connected accounts.',
  meta: "Meta: a user access token from the client's own approved Meta app with instagram_basic, instagram_content_publish, pages_show_list, pages_read_engagement and pages_manage_posts."
}

export const POST_STATUSES = ['draft', 'scheduled', 'published', 'failed', 'cancelled'] as const
export type PostStatus = (typeof POST_STATUSES)[number]
export const POST_STATUS_LABELS: Record<PostStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Posted',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

/** The app schedules in India Standard Time. IST has no daylight saving, so the offset is fixed. */
export const POST_TIMEZONE = 'Asia/Kolkata'
const IST_OFFSET_MIN = 330

const dateRe = /^\d{4}-\d{2}-\d{2}$/
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/

/** '2026-12-20' + '19:00' in IST -> '2026-12-20T13:30:00.000Z'. */
export function istToUtc(date: string, time: string): string {
  if (!dateRe.test(date) || !timeRe.test(time)) throw new Error('Pick a date and a time')
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const utc = Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MIN * 60_000
  const out = new Date(utc)
  // Rejects dates like 2026-02-31 that Date.UTC quietly rolls over.
  const back = new Date(utc + IST_OFFSET_MIN * 60_000)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) throw new Error('That date does not exist')
  return out.toISOString()
}

/** ISO UTC -> { date, time } in IST. */
export function utcToIst(iso: string): { date: string; time: string } {
  const t = new Date(new Date(iso).getTime() + IST_OFFSET_MIN * 60_000).toISOString()
  return { date: t.slice(0, 10), time: t.slice(11, 16) }
}

/** ISO UTC -> '2026-12-20T19:00:00+05:30', the form providers that take an offset expect. */
export function utcToIstOffset(iso: string): string {
  const { date, time } = utcToIst(iso)
  return `${date}T${time}:00+05:30`
}

/** Human form for screens and the export file: '20 Dec 2026, 7:00 PM IST'. */
export function istLabel(iso: string): string {
  const { date, time } = utcToIst(iso)
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  return `${d} ${month} ${y}, ${h12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'} IST`
}

/** Instagram's caption limit, hashtags included. The strictest of the supported platforms. */
export const CAPTION_LIMIT = 2200

const tag = z
  .string()
  .trim()
  .transform((t) => t.replace(/^#+/, '').replace(/\s+/g, ''))
  .pipe(z.string().min(1).max(60))

/** Caption and hashtags exactly as they will be posted. */
export function fullCaption(caption: string, hashtags: string[]): string {
  const tags = hashtags.map((h) => `#${h.replace(/^#+/, '')}`).join(' ')
  return [caption.trim(), tags].filter(Boolean).join('\n\n')
}

export const connectionInputSchema = z
  .object({
    clientId: z.string().uuid(),
    provider: z.enum(CONNECTABLE),
    token: z.string().trim().min(10, 'That key looks too short').max(4000).regex(/^\S+$/, 'Paste the key without spaces'),
    label: z.string().trim().max(80).optional()
  })
  .strict()
export type ConnectionInput = z.input<typeof connectionInputSchema>

export const destinationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }).strict(),
  z.object({ kind: z.literal('account'), accountId: z.string().uuid() }).strict()
])
export type Destination = z.infer<typeof destinationSchema>

/**
 * The explicit "Schedule post" click. confirm must be true: the renderer only sends it from the
 * confirmation dialog that shows the video, the caption, the account and the time.
 */
export const schedulePostSchema = z
  .object({
    contentItemId: z.string().uuid(),
    destination: destinationSchema,
    date: z.string().regex(dateRe, 'Pick a date'),
    time: z.string().regex(timeRe, 'Pick a time'),
    caption: z.string().trim().max(CAPTION_LIMIT),
    hashtags: z.array(tag).max(30).default([]),
    approvedBy: z.string().trim().min(1, 'Add your name in Settings first, so the post records who scheduled it').max(80),
    confirm: z.literal(true)
  })
  .strict()
  .refine((s) => fullCaption(s.caption, s.hashtags).length <= CAPTION_LIMIT, {
    message: `Caption and hashtags together must fit in ${CAPTION_LIMIT} characters`
  })
export type SchedulePostInput = z.input<typeof schedulePostSchema>

export interface PostingConnection {
  id: string
  clientId: string
  provider: ConnectableProvider
  label: string
  orgId: string | null
  lastError: string | null
  checkedAt: string | null
  createdAt: string
}

export interface PostingAccount {
  id: string
  clientId: string
  connectionId: string
  provider: ConnectableProvider
  platform: string
  channelId: string
  handle: string | null
  displayName: string | null
  enabled: boolean
}

export interface PostRecord {
  id: string
  contentItemId: string
  contentTitle: string
  clientId: string
  videoId: string | null
  videoVersion: number | null
  provider: ProviderId
  accountId: string | null
  accountLabel: string
  platform: string | null
  caption: string
  hashtags: string[]
  scheduledAt: string | null
  status: PostStatus
  providerStatus: string | null
  providerPostId: string | null
  publishedUrl: string | null
  publishedAt: string | null
  exportPath: string | null
  error: string | null
  scheduledBy: string | null
  checkedAt: string | null
  createdAt: string
}

export interface PostMetric {
  name: string
  value: number
}

export interface PostMetricsResult {
  available: boolean
  message: string
  metrics: PostMetric[]
  updatedAt: string | null
}

/** What the post section on a card needs in one call. */
export interface PostingContext {
  canSchedule: boolean
  reason: string | null
  approvedVideo: { id: string; version: number; fileName: string | null; durationS: number | null; sizeBytes: number | null } | null
  suggestedCaption: string
  suggestedHashtags: string[]
  accounts: PostingAccount[]
  posts: PostRecord[]
}
