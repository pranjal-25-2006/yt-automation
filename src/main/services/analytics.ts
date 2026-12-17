import { TIER_FOR, type AiMeta } from '@shared/ai'
import {
  MONTHLY_SUMMARY_JSON_SCHEMA,
  WEEKDAY_NAMES,
  computeOverview,
  inMonth,
  istDate,
  manualMetricsSchema,
  monthLabel,
  monthSchema,
  monthlySummarySchema,
  normalizeMetrics,
  numbersFor,
  overviewSchema,
  previousMonth,
  rankPosts,
  totalsOf,
  writeReportSchema,
  type AnalyticsOverview,
  type AnalyticsPost,
  type ManualMetricsInput,
  type MonthlyReport,
  type MonthlyStats,
  type OverviewInput,
  type PostNumbers,
  type RefreshResult,
  type Snapshot,
  type WriteReportInput
} from '@shared/analytics'
import type { PostMetricsResult } from '@shared/posting'
import { z } from 'zod'
import type { ClaudeService } from '../ai/claude'
import type { AnalyticsRepo } from '../db/repos/analytics'
import type { ClientsRepo } from '../db/repos/clients'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { StylesRepo } from '../db/repos/styles'
import type { Logger } from '../logger'
import { reportHtml } from '../report-html'
import { brandProfile, material } from './scripts'

/** Ask the provider again once a post's numbers are this old. */
export const REFRESH_AFTER_MS = 20 * 3_600_000
/** Posts older than this are left alone: their numbers barely move and the providers keep them for a while only. */
export const REFRESH_WITHIN_DAYS = 90
/** At most this many provider calls per pass, so a big backlog spreads over a few hours. */
export const REFRESH_BATCH = 30

export interface AnalyticsServiceDeps {
  analytics: AnalyticsRepo
  clients: ClientsRepo
  scripts?: Pick<ScriptsRepo, 'list'>
  styles?: Pick<StylesRepo, 'get'>
  /** The posting service's metrics(postId). */
  metrics: (postId: string) => Promise<PostMetricsResult>
  claude: ClaudeService
  /** Writes the report HTML to a PDF and returns where it was saved, or null when cancelled. */
  printPdf?: (html: string, fileName: string) => Promise<string | null>
  transaction: <T>(fn: () => T) => T
  logger: Logger
  now?: () => Date
}

const uuid = z.string().uuid()

export function createAnalyticsService(d: AnalyticsServiceDeps) {
  const now = () => (d.now ? d.now() : new Date())
  let ticking = false

  function mustClient(clientId: string) {
    const c = d.clients.get(uuid.parse(clientId))
    if (!c) throw new Error('Client not found')
    return c
  }

  /** Asks the provider for one post's numbers and saves them as today's snapshot. */
  async function refreshOne(post: AnalyticsPost): Promise<'updated' | 'empty' | 'failed'> {
    try {
      const r = await d.metrics(post.id)
      if (!r.available) {
        d.analytics.markChecked(post.id, r.message || 'The provider has no numbers for this post yet.', now().toISOString())
        return 'empty'
      }
      const values = normalizeMetrics(r.metrics)
      if (Object.keys(values).length === 0) {
        d.analytics.markChecked(post.id, 'The provider sent no numbers this app understands yet.', now().toISOString())
        return 'empty'
      }
      d.analytics.saveSnapshot(post.id, istDate(now()), values, 'provider')
      d.analytics.markChecked(post.id, null, now().toISOString())
      return 'updated'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      d.analytics.markChecked(post.id, msg.slice(0, 300), now().toISOString())
      d.logger.warn('analytics refresh failed', post.id, msg)
      return 'failed'
    }
  }

  async function refresh(clientId?: string, force = false): Promise<RefreshResult> {
    const t = now()
    const checkedBefore = force ? new Date(t.getTime() + 1000).toISOString() : new Date(t.getTime() - REFRESH_AFTER_MS).toISOString()
    const publishedAfter = new Date(t.getTime() - REFRESH_WITHIN_DAYS * 86_400_000).toISOString()
    let due = d.analytics.dueForRefresh(checkedBefore, publishedAfter, clientId ? 500 : REFRESH_BATCH)
    if (clientId) due = due.filter((p) => p.clientId === clientId).slice(0, REFRESH_BATCH * 2)
    const out = { checked: 0, updated: 0, failed: 0 }
    for (const p of due) {
      out.checked++
      const r = await refreshOne(p)
      if (r === 'updated') out.updated++
      if (r === 'failed') out.failed++
    }
    const message =
      out.checked === 0
        ? 'No posts need new numbers. Posts that went out through Buffer, Zernio or Meta in the last 90 days get them once a day.'
        : `Asked for ${out.checked} post${out.checked === 1 ? '' : 's'}: ${out.updated} updated${out.failed ? `, ${out.failed} failed` : ''}.`
    return { ...out, message }
  }

  /** Posts of a client published in a month (IST) with their latest numbers. */
  function monthPosts(clientId: string, month: string, snaps: Snapshot[]): PostNumbers[] {
    const latest = new Map<string, Snapshot>()
    for (const s of snaps) {
      const cur = latest.get(s.postId)
      if (!cur || s.date > cur.date) latest.set(s.postId, s)
    }
    return rankPosts(
      d.analytics
        .publishedPosts(clientId)
        .filter((p) => inMonth(p.publishedAt, month))
        .map((p) => numbersFor(p, latest.get(p.id)))
    )
  }

  function statsFor(clientId: string, month: string): MonthlyStats {
    const snaps = d.analytics.snapshotsForClient(clientId)
    const posts = monthPosts(clientId, month, snaps)
    const prev = monthPosts(clientId, previousMonth(month), snaps)
    return { month, totals: totalsOf(posts), previous: totalsOf(prev), posts }
  }

  function scriptBits(contentItemId: string): { hook?: string; caption?: string } {
    const s = d.scripts?.list(contentItemId).find((v) => v.status === 'approved')
    return s ? { hook: s.body.hook, caption: s.body.caption.slice(0, 300) } : {}
  }

  function istWhen(iso: string): { weekday: string; hour: number } {
    const t = new Date(new Date(iso).getTime() + 330 * 60_000)
    return { weekday: WEEKDAY_NAMES[t.getUTCDay()]!, hour: t.getUTCHours() }
  }

  return {
    refresh: (clientId?: string) => refresh(clientId ? uuid.parse(clientId) : undefined, !!clientId),

    /** Run every hour. One pass at a time; posts are asked about at most once a day. */
    async tick(): Promise<RefreshResult | null> {
      if (ticking) return null
      ticking = true
      try {
        return await refresh()
      } finally {
        ticking = false
      }
    },

    overview(input: OverviewInput): AnalyticsOverview {
      const s = overviewSchema.parse(input)
      mustClient(s.clientId)
      return computeOverview({
        clientId: s.clientId,
        rangeDays: s.rangeDays,
        now: now(),
        posts: d.analytics.publishedPosts(s.clientId),
        snapshots: d.analytics.snapshotsForClient(s.clientId)
      })
    },

    /** Numbers typed in by hand, for posts the providers can't report on (manual posts, exports). */
    saveManual(input: ManualMetricsInput): Snapshot {
      const s = manualMetricsSchema.parse(input)
      const post = d.analytics.publishedPost(s.postId)
      if (!post) throw new Error('Only published posts can have numbers.')
      const values: Record<string, number> = {}
      for (const [k, v] of Object.entries(s)) if (typeof v === 'number') values[k] = v
      const snap = d.analytics.saveSnapshot(post.id, s.date ?? istDate(now()), values, 'manual')
      d.analytics.clearError(post.id)
      return snap
    },

    postSnapshots(postId: string): Snapshot[] {
      return d.analytics.snapshotsForPost(uuid.parse(postId))
    },

    stats(clientId: string, month: string): MonthlyStats {
      mustClient(clientId)
      return statsFor(clientId, monthSchema.parse(month))
    },

    /**
     * Writes the month's "What worked" summary with Claude from the saved numbers, keeps it with the
     * client and moves that month's cards from Published to Reported.
     */
    async writeMonthly(input: WriteReportInput): Promise<{ report: MonthlyReport; moved: number; meta: AiMeta }> {
      const s = writeReportSchema.parse(input)
      const client = mustClient(s.clientId)
      const stats = statsFor(client.id, s.month)
      if (stats.posts.length === 0) throw new Error(`No posts went out in ${monthLabel(s.month)} for this client.`)
      if (!stats.posts.some((p) => p.latestDate)) {
        throw new Error('None of this month\'s posts have numbers yet. Press "Refresh numbers" or enter them by hand first.')
      }
      const style = d.styles?.get(client.id)
      const r = await d.claude.run({
        step: 'report',
        tier: TIER_FOR.report,
        promptName: 'monthly-report',
        clientId: client.id,
        brandContext: brandProfile(client),
        userContent: material({
          month: monthLabel(s.month),
          totals: stats.totals,
          previous: stats.previous,
          posts: stats.posts.map((p) => ({
            postId: p.id,
            title: p.title,
            platform: p.platform ?? p.provider,
            ...istWhen(p.publishedAt),
            numbers: p.latest,
            engagementRate: p.engagementRate === null ? null : Math.round(p.engagementRate * 1000) / 10,
            ...scriptBits(p.contentItemId)
          })),
          style: style?.summary || undefined
        }),
        schema: monthlySummarySchema,
        jsonSchema: MONTHLY_SUMMARY_JSON_SCHEMA as unknown as Record<string, unknown>,
        override: s.override
      })
      const ids = new Set(stats.posts.map((p) => p.id))
      const summary = {
        ...r.data,
        top: r.data.top.filter((x) => ids.has(x.postId)),
        weak: r.data.weak.filter((x) => ids.has(x.postId))
      }
      const out = d.transaction(() => {
        const report = d.analytics.saveReport({ clientId: client.id, month: s.month, summary, stats, createdBy: 'claude' })
        const moved = d.analytics.markReported(stats.posts.map((p) => p.contentItemId))
        return { report, moved }
      })
      d.logger.info('monthly report written', client.id, s.month, out.moved)
      return { ...out, meta: r.meta }
    },

    reports(clientId: string): MonthlyReport[] {
      return d.analytics.reports(uuid.parse(clientId))
    },
    report(clientId: string, month: string): MonthlyReport | null {
      return d.analytics.report(uuid.parse(clientId), monthSchema.parse(month)) ?? null
    },

    /** The read-only client report as HTML, the same page the PDF is printed from. */
    reportHtml(clientId: string, month: string): string {
      const client = mustClient(clientId)
      const m = monthSchema.parse(month)
      const saved = d.analytics.report(client.id, m)
      return reportHtml({ client, month: m, stats: saved?.stats ?? statsFor(client.id, m), summary: saved?.summary ?? null, generatedAt: now() })
    },

    async exportPdf(clientId: string, month: string): Promise<{ path: string | null }> {
      if (!d.printPdf) throw new Error('PDF export is not available here.')
      const client = mustClient(clientId)
      const m = monthSchema.parse(month)
      const html = this.reportHtml(client.id, m)
      const safe = client.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client'
      return { path: await d.printPdf(html, `${safe}-report-${m}.pdf`) }
    }
  }
}
export type AnalyticsService = ReturnType<typeof createAnalyticsService>
