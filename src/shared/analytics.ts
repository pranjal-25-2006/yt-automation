import { z } from 'zod'
import type { PostMetric, ProviderId } from './posting'

/** The numbers kept per post per day (spec 3.1 analytics snapshot). All lifetime totals. */
export const METRIC_FIELDS = ['views', 'reach', 'likes', 'comments', 'saves', 'shares', 'profileVisits', 'follows'] as const
export type MetricField = (typeof METRIC_FIELDS)[number]
export type MetricValues = Partial<Record<MetricField, number>>

export const METRIC_LABELS: Record<MetricField, string> = {
  views: 'Views',
  reach: 'Reach',
  likes: 'Likes',
  comments: 'Comments',
  saves: 'Saves',
  shares: 'Shares',
  profileVisits: 'Profile visits',
  follows: 'Follows'
}

export interface Snapshot extends MetricValues {
  postId: string
  /** IST date, YYYY-MM-DD. */
  date: string
  source: 'provider' | 'manual'
}

/**
 * Maps a provider's metric names to ours. Providers name things differently (Buffer, Zernio and
 * Meta each have their own words), so this matches on the cleaned name and ignores anything it
 * doesn't recognise rather than guessing. Impressions are not views and are left out.
 */
const NAME_MAP: Array<[RegExp, MetricField]> = [
  [/^(views|videoviews|plays|videoplays|totalplays|bluereelsplaycount|fbreelstotalplays|reelsplays)$/, 'views'],
  [/^(reach|uniquereach|postimpressionsunique|accountsreached)$/, 'reach'],
  [/^(likes|like|reactions|totallikes)$/, 'likes'],
  [/^(comments|comment|totalcomments)$/, 'comments'],
  [/^(saves|saved|save|bookmarks)$/, 'saves'],
  [/^(shares|share|reposts|retweets)$/, 'shares'],
  [/^(profilevisits|profileviews)$/, 'profileVisits'],
  [/^(follows|newfollowers|postvideofollowers|followsfrompost)$/, 'follows']
]

export function normalizeMetrics(metrics: PostMetric[]): MetricValues {
  const out: MetricValues = {}
  for (const m of metrics) {
    if (typeof m.value !== 'number' || !Number.isFinite(m.value) || m.value < 0) continue
    const key = m.name.toLowerCase().replace(/[^a-z]/g, '')
    const hit = NAME_MAP.find(([re]) => re.test(key))
    if (!hit) continue
    // Keep the larger value when two provider names map to one field (e.g. plays and views).
    out[hit[1]] = Math.max(out[hit[1]] ?? 0, Math.round(m.value))
  }
  return out
}

const count = z.number().int().min(0).max(10_000_000_000).nullable().optional()
export const manualMetricsSchema = z
  .object({
    postId: z.string().uuid(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-18').optional(),
    views: count,
    reach: count,
    likes: count,
    comments: count,
    saves: count,
    shares: count,
    profileVisits: count,
    follows: count
  })
  .refine((v) => METRIC_FIELDS.some((f) => typeof v[f] === 'number'), 'Enter at least one number')
export type ManualMetricsInput = z.input<typeof manualMetricsSchema>

export const RANGES = [7, 30, 90] as const
export type RangeDays = (typeof RANGES)[number]

/** A published post as analytics sees it. */
export interface AnalyticsPost {
  id: string
  contentItemId: string
  title: string
  provider: ProviderId
  platform: string | null
  publishedAt: string
  url: string | null
  metricsAt: string | null
  metricsError: string | null
}

export interface PostNumbers extends AnalyticsPost {
  latest: MetricValues
  latestDate: string | null
  engagement: number
  /** Engagement divided by reach (or by views when reach is missing), 0 to 1. Null with neither. */
  engagementRate: number | null
}

export interface Totals extends Required<MetricValues> {
  posts: number
  engagement: number
  engagementRate: number | null
}

export interface DayPoint {
  date: string
  views: number
  engagement: number
}

export interface TimeSlot {
  weekday: number
  hour: number
  posts: number
  avgViews: number
}

export interface BestTimes {
  /** Average views per weekday (0 is Sunday), IST. */
  byWeekday: Array<{ weekday: number; posts: number; avgViews: number }>
  /** Every weekday and hour slot that has posts, best first. */
  slots: TimeSlot[]
  best: TimeSlot | null
  /** Why there is no answer yet, in plain words. */
  note: string | null
}

export interface AnalyticsOverview {
  clientId: string
  rangeDays: number
  from: string
  to: string
  totals: Totals
  previous: Totals
  days: DayPoint[]
  topPosts: PostNumbers[]
  posts: PostNumbers[]
  bestTimes: BestTimes
  lastRefreshAt: string | null
  /** Posts whose last refresh failed, with the reason. */
  problems: Array<{ postId: string; title: string; error: string }>
}

/** Minimum posts before best times are shown, and per slot before a slot can win. */
export const BEST_TIME_MIN_POSTS = 6
export const BEST_TIME_MIN_PER_SLOT = 2

const IST_MS = 330 * 60_000
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10)
}
function istWeekdayHour(iso: string): { weekday: number; hour: number } {
  const t = new Date(new Date(iso).getTime() + IST_MS)
  return { weekday: t.getUTCDay(), hour: t.getUTCHours() }
}
function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

export function engagementOf(m: MetricValues): number {
  return (m.likes ?? 0) + (m.comments ?? 0) + (m.saves ?? 0) + (m.shares ?? 0)
}
function rate(engagement: number, m: { reach?: number; views?: number }): number | null {
  const base = m.reach || m.views
  return base ? Math.min(1, engagement / base) : null
}

/** Latest snapshot of each post on or before a date. */
function latestBy(snapshots: Snapshot[], upTo?: string): Map<string, Snapshot> {
  const out = new Map<string, Snapshot>()
  for (const s of snapshots) {
    if (upTo && s.date > upTo) continue
    const cur = out.get(s.postId)
    if (!cur || s.date > cur.date) out.set(s.postId, s)
  }
  return out
}

function pick(s: Snapshot | undefined): MetricValues {
  const m: MetricValues = {}
  if (!s) return m
  for (const f of METRIC_FIELDS) if (typeof s[f] === 'number') m[f] = s[f]
  return m
}

export function numbersFor(post: AnalyticsPost, snap: Snapshot | undefined): PostNumbers {
  const latest = pick(snap)
  const engagement = engagementOf(latest)
  return { ...post, latest, latestDate: snap?.date ?? null, engagement, engagementRate: rate(engagement, latest) }
}

export function totalsOf(posts: PostNumbers[]): Totals {
  const t = { posts: posts.length, views: 0, reach: 0, likes: 0, comments: 0, saves: 0, shares: 0, profileVisits: 0, follows: 0, engagement: 0 }
  for (const p of posts) {
    for (const f of METRIC_FIELDS) t[f] += p.latest[f] ?? 0
    t.engagement += p.engagement
  }
  return { ...t, engagementRate: rate(t.engagement, t) }
}

/** Ranks posts: views first, then reach, then engagement. */
export function rankPosts(posts: PostNumbers[]): PostNumbers[] {
  const score = (p: PostNumbers) => [p.latest.views ?? -1, p.latest.reach ?? -1, p.engagement]
  return [...posts].sort((a, b) => {
    const x = score(a)
    const y = score(b)
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i]! - x[i]!
    return a.publishedAt < b.publishedAt ? 1 : -1
  })
}

/**
 * Best posting times from the client's own posts (spec 3.1): average views by IST weekday and hour.
 * Uses every published post that has a views number. A slot needs at least two posts to win, and
 * nothing is suggested before six posts, so one lucky post doesn't decide the schedule.
 */
export function bestTimes(posts: PostNumbers[]): BestTimes {
  const withViews = posts.filter((p) => typeof p.latest.views === 'number')
  const wd = Array.from({ length: 7 }, (_, weekday) => ({ weekday, posts: 0, sum: 0 }))
  const slots = new Map<string, { weekday: number; hour: number; posts: number; sum: number }>()
  for (const p of withViews) {
    const { weekday, hour } = istWeekdayHour(p.publishedAt)
    wd[weekday]!.posts++
    wd[weekday]!.sum += p.latest.views!
    const k = `${weekday}-${hour}`
    const s = slots.get(k) ?? { weekday, hour, posts: 0, sum: 0 }
    s.posts++
    s.sum += p.latest.views!
    slots.set(k, s)
  }
  const list = [...slots.values()]
    .map((s) => ({ weekday: s.weekday, hour: s.hour, posts: s.posts, avgViews: Math.round(s.sum / s.posts) }))
    .sort((a, b) => b.avgViews - a.avgViews || b.posts - a.posts)
  const byWeekday = wd.map((w) => ({ weekday: w.weekday, posts: w.posts, avgViews: w.posts ? Math.round(w.sum / w.posts) : 0 }))
  if (withViews.length < BEST_TIME_MIN_POSTS) {
    return { byWeekday, slots: list, best: null, note: `Best times show after ${BEST_TIME_MIN_POSTS} posts with views. There are ${withViews.length} so far.` }
  }
  const best = list.find((s) => s.posts >= BEST_TIME_MIN_PER_SLOT) ?? null
  return { byWeekday, slots: list, best, note: best ? null : 'No posting time has two posts with views yet, so there is no clear best time.' }
}

/**
 * Views and engagement gained per day. Snapshots hold lifetime totals, so each day gets the rise
 * since the post's previous snapshot; a post's first snapshot counts on its own date.
 */
export function dailyGains(snapshots: Snapshot[], from: string, to: string): DayPoint[] {
  const byPost = new Map<string, Snapshot[]>()
  for (const s of snapshots) {
    const l = byPost.get(s.postId) ?? []
    l.push(s)
    byPost.set(s.postId, l)
  }
  const days = new Map<string, DayPoint>()
  for (let d = from; d <= to; d = addDays(d, 1)) days.set(d, { date: d, views: 0, engagement: 0 })
  for (const list of byPost.values()) {
    list.sort((a, b) => (a.date < b.date ? -1 : 1))
    let prevViews = 0
    let prevEng = 0
    for (const s of list) {
      const v = s.views ?? prevViews
      const e = engagementOf(s) || prevEng
      const day = days.get(s.date)
      if (day) {
        day.views += Math.max(0, v - prevViews)
        day.engagement += Math.max(0, e - prevEng)
      }
      prevViews = Math.max(prevViews, v)
      prevEng = Math.max(prevEng, e)
    }
  }
  return [...days.values()]
}

/** The whole Analytics tab in one pure calculation, so it can be tested without a database. */
export function computeOverview(input: {
  clientId: string
  rangeDays: number
  now: Date
  posts: AnalyticsPost[]
  snapshots: Snapshot[]
}): AnalyticsOverview {
  const to = istDate(input.now)
  const from = addDays(to, -(input.rangeDays - 1))
  const prevTo = addDays(from, -1)
  const prevFrom = addDays(prevTo, -(input.rangeDays - 1))
  const latest = latestBy(input.snapshots)
  const all = input.posts.map((p) => numbersFor(p, latest.get(p.id)))
  const inRange = all.filter((p) => {
    const d = istDate(new Date(p.publishedAt))
    return d >= from && d <= to
  })
  const prevLatest = latestBy(input.snapshots, prevTo)
  const prev = input.posts
    .filter((p) => {
      const d = istDate(new Date(p.publishedAt))
      return d >= prevFrom && d <= prevTo
    })
    .map((p) => numbersFor(p, prevLatest.get(p.id)))
  const refreshed = input.posts.map((p) => p.metricsAt).filter((x): x is string => !!x).sort()
  return {
    clientId: input.clientId,
    rangeDays: input.rangeDays,
    from,
    to,
    totals: totalsOf(inRange),
    previous: totalsOf(prev),
    days: dailyGains(input.snapshots, from, to),
    topPosts: rankPosts(inRange).slice(0, 5),
    posts: rankPosts(inRange),
    bestTimes: bestTimes(all),
    lastRefreshAt: refreshed.at(-1) ?? null,
    problems: input.posts.filter((p) => p.metricsError).map((p) => ({ postId: p.id, title: p.title, error: p.metricsError! }))
  }
}

// ---------- Monthly "What worked" report ----------

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12')

export function monthOf(d: Date): string {
  return istDate(d).slice(0, 7)
}
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}
/** True when an ISO time falls in the month, by IST date. */
export function inMonth(iso: string, month: string): boolean {
  return istDate(new Date(iso)).slice(0, 7) === month
}

const why = z.string().trim().min(3).max(400)
/** What Claude returns for the monthly summary (prompts/monthly-report.md). */
export const monthlySummarySchema = z.object({
  headline: z.string().trim().min(3).max(300),
  top: z.array(z.object({ postId: z.string(), why })).max(3),
  weak: z.array(z.object({ postId: z.string(), why })).max(3),
  ideas: z
    .array(z.object({ title: z.string().trim().min(3).max(120), hook: z.string().trim().min(3).max(200), why }))
    .length(5)
})
export type MonthlySummary = z.infer<typeof monthlySummarySchema>

export const MONTHLY_SUMMARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'top', 'weak', 'ideas'],
  properties: {
    headline: { type: 'string', description: 'One or two sentences on how the month went, from the numbers given' },
    top: {
      type: 'array',
      description: 'Up to 3 best posts, best first, each with why it worked',
      items: { type: 'object', additionalProperties: false, required: ['postId', 'why'], properties: { postId: { type: 'string' }, why: { type: 'string' } } }
    },
    weak: {
      type: 'array',
      description: 'Up to 3 weakest posts, each with a likely reason and what to change',
      items: { type: 'object', additionalProperties: false, required: ['postId', 'why'], properties: { postId: { type: 'string' }, why: { type: 'string' } } }
    },
    ideas: {
      type: 'array',
      description: 'Exactly 5 ideas for next month',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'hook', 'why'],
        properties: { title: { type: 'string' }, hook: { type: 'string' }, why: { type: 'string' } }
      }
    }
  }
} as const

/** The numbers a monthly report was written from, kept with it so the PDF matches the summary. */
export interface MonthlyStats {
  month: string
  totals: Totals
  previous: Totals
  posts: PostNumbers[]
}

export interface MonthlyReport {
  id: string
  clientId: string
  month: string
  summary: MonthlySummary
  stats: MonthlyStats
  createdBy: string | null
  createdAt: string
  updatedAt: string
}

export const writeReportSchema = z.object({
  clientId: z.string().uuid(),
  month: monthSchema,
  override: z.boolean().optional()
})
export type WriteReportInput = z.input<typeof writeReportSchema>

export const overviewSchema = z.object({
  clientId: z.string().uuid(),
  rangeDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30)
})
export type OverviewInput = z.input<typeof overviewSchema>

export interface RefreshResult {
  checked: number
  updated: number
  failed: number
  message: string
}

/** Formats 12345 as 12.3K, for small spaces. */
export function shortNumber(n: number): string {
  if (n >= 10_000_000) return `${(n / 10_000_000).toFixed(1).replace(/\.0$/, '')}Cr`
  if (n >= 100_000) return `${(n / 100_000).toFixed(1).replace(/\.0$/, '')}L`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`
  return String(n)
}

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
export function hourLabel(h: number): string {
  const ampm = h < 12 ? 'AM' : 'PM'
  const hh = h % 12 === 0 ? 12 : h % 12
  return `${hh} ${ampm}`
}
