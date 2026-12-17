import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import {
  METRIC_FIELDS,
  monthlySummarySchema,
  type AnalyticsPost,
  type MetricValues,
  type MonthlyReport,
  type MonthlyStats,
  type MonthlySummary,
  type Snapshot
} from '@shared/analytics'
import type { ProviderId } from '@shared/posting'
import { nowIso } from '../connection'

const COLS: Record<(typeof METRIC_FIELDS)[number], string> = {
  views: 'views',
  reach: 'reach',
  likes: 'likes',
  comments: 'comments',
  saves: 'saves',
  shares: 'shares',
  profileVisits: 'profile_visits',
  follows: 'follows'
}

interface PostRow {
  id: string
  content_item_id: string
  title: string
  provider: ProviderId
  platform: string | null
  published_at: string | null
  scheduled_at: string | null
  updated_at: string
  published_url: string | null
  metrics_at: string | null
  metrics_error: string | null
  provider_post_id: string | null
  connected_account_id: string | null
}

type SnapRow = Record<string, unknown> & { post_id: string; date: string; source: 'provider' | 'manual' }

const toPost = (r: PostRow): AnalyticsPost => ({
  id: r.id,
  contentItemId: r.content_item_id,
  title: r.title,
  provider: r.provider,
  platform: r.platform,
  // A post marked published always has a time; fall back for rows from before Phase 6 kept one.
  publishedAt: r.published_at ?? r.scheduled_at ?? r.updated_at,
  url: r.published_url,
  metricsAt: r.metrics_at,
  metricsError: r.metrics_error
})

const toSnap = (r: SnapRow): Snapshot => {
  const s: Snapshot = { postId: r.post_id, date: r.date, source: r.source }
  for (const f of METRIC_FIELDS) {
    const v = r[COLS[f]]
    if (typeof v === 'number') s[f] = v
  }
  return s
}

const POSTS_SQL = `
  SELECT p.id, p.content_item_id, c.title, p.provider, p.platform, p.published_at, p.scheduled_at, p.updated_at,
         p.published_url, p.metrics_at, p.metrics_error, p.provider_post_id, p.connected_account_id
  FROM posts p JOIN content_items c ON c.id = p.content_item_id
  WHERE p.status = 'published'`

export function createAnalyticsRepo(db: Database.Database) {
  return {
    /** Every published post of a client. */
    publishedPosts(clientId: string): AnalyticsPost[] {
      return (db.prepare(`${POSTS_SQL} AND c.client_id = ? ORDER BY p.published_at`).all(clientId) as PostRow[]).map(toPost)
    },
    publishedPost(postId: string): (AnalyticsPost & { clientId: string }) | undefined {
      const r = db.prepare(`${POSTS_SQL.replace('SELECT p.id,', 'SELECT c.client_id, p.id,')} AND p.id = ?`).get(postId) as
        | (PostRow & { client_id: string })
        | undefined
      return r ? { ...toPost(r), clientId: r.client_id } : undefined
    },
    /**
     * Posts that went out through a provider and are due a refresh: published in the last
     * `withinDays`, never checked or checked before `checkedBefore`. Oldest check first.
     */
    dueForRefresh(checkedBefore: string, publishedAfter: string, limit: number): Array<AnalyticsPost & { clientId: string }> {
      return (
        db
          .prepare(
            `${POSTS_SQL.replace('SELECT p.id,', 'SELECT c.client_id, p.id,')}
             AND p.provider IN ('buffer','zernio','meta') AND p.provider_post_id IS NOT NULL
             AND COALESCE(p.published_at, p.updated_at) >= ?
             AND (p.metrics_at IS NULL OR p.metrics_at < ?)
             ORDER BY COALESCE(p.metrics_at, '') ASC LIMIT ?`
          )
          .all(publishedAfter, checkedBefore, limit) as Array<PostRow & { client_id: string }>
      ).map((r) => ({ ...toPost(r), clientId: r.client_id }))
    },
    markChecked(postId: string, error: string | null, at: string = nowIso()): void {
      db.prepare('UPDATE posts SET metrics_at = ?, metrics_error = ? WHERE id = ?').run(at, error, postId)
    },
    /** Numbers typed in by hand answer the last provider problem, so its message goes. */
    clearError(postId: string): void {
      db.prepare('UPDATE posts SET metrics_error = NULL WHERE id = ?').run(postId)
    },
    /**
     * Saves the numbers for a post and day. Fields left out keep what that day already had, so a
     * provider that skips one number never wipes a value typed in by hand.
     */
    saveSnapshot(postId: string, date: string, values: MetricValues, source: 'provider' | 'manual'): Snapshot {
      const ts = nowIso()
      const cur = db.prepare('SELECT * FROM analytics_snapshots WHERE post_id = ? AND date = ?').get(postId, date) as SnapRow | undefined
      const merged: Record<string, number | null> = {}
      for (const f of METRIC_FIELDS) {
        const v = values[f]
        merged[COLS[f]] = typeof v === 'number' ? v : ((cur?.[COLS[f]] as number | null | undefined) ?? null)
      }
      if (cur) {
        db.prepare(
          `UPDATE analytics_snapshots SET views=@views, reach=@reach, likes=@likes, comments=@comments, saves=@saves, shares=@shares,
           profile_visits=@profile_visits, follows=@follows, source=@source, updated_at=@ts WHERE post_id=@postId AND date=@date`
        ).run({ ...merged, source, ts, postId, date })
      } else {
        db.prepare(
          `INSERT INTO analytics_snapshots (id, post_id, date, views, reach, likes, comments, saves, shares, profile_visits, follows, source, created_at, updated_at)
           VALUES (@id, @postId, @date, @views, @reach, @likes, @comments, @saves, @shares, @profile_visits, @follows, @source, @ts, @ts)`
        ).run({ ...merged, id: randomUUID(), postId, date, source, ts })
      }
      return toSnap(db.prepare('SELECT * FROM analytics_snapshots WHERE post_id = ? AND date = ?').get(postId, date) as SnapRow)
    },
    snapshotsForClient(clientId: string): Snapshot[] {
      return (
        db
          .prepare(
            `SELECT s.* FROM analytics_snapshots s JOIN posts p ON p.id = s.post_id JOIN content_items c ON c.id = p.content_item_id
             WHERE c.client_id = ? ORDER BY s.date`
          )
          .all(clientId) as SnapRow[]
      ).map(toSnap)
    },
    snapshotsForPost(postId: string): Snapshot[] {
      return (db.prepare('SELECT * FROM analytics_snapshots WHERE post_id = ? ORDER BY date').all(postId) as SnapRow[]).map(toSnap)
    },

    // ---- monthly reports ----
    saveReport(r: { clientId: string; month: string; summary: MonthlySummary; stats: MonthlyStats; createdBy: string | null }): MonthlyReport {
      const ts = nowIso()
      db.prepare(
        `INSERT INTO monthly_reports (id, client_id, month, summary, stats, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(client_id, month) DO UPDATE SET summary = excluded.summary, stats = excluded.stats,
           created_by = excluded.created_by, updated_at = excluded.updated_at`
      ).run(randomUUID(), r.clientId, r.month, JSON.stringify(r.summary), JSON.stringify(r.stats), r.createdBy, ts, ts)
      return this.report(r.clientId, r.month)!
    },
    report(clientId: string, month: string): MonthlyReport | undefined {
      const row = db.prepare('SELECT * FROM monthly_reports WHERE client_id = ? AND month = ?').get(clientId, month) as ReportRow | undefined
      return row ? toReport(row) : undefined
    },
    reports(clientId: string): MonthlyReport[] {
      return (db.prepare('SELECT * FROM monthly_reports WHERE client_id = ? ORDER BY month DESC').all(clientId) as ReportRow[]).map(toReport)
    },
    /** Moves cards whose posts are in a saved report from Published to Reported. Returns how many moved. */
    markReported(contentItemIds: string[]): number {
      let n = 0
      const ts = nowIso()
      const stmt = db.prepare(`UPDATE content_items SET status = 'reported', board_position = ?, updated_at = ? WHERE id = ? AND status = 'published'`)
      for (const id of new Set(contentItemIds)) {
        const pos = ((db.prepare(`SELECT MAX(board_position) AS m FROM content_items WHERE status = 'reported'`).get() as { m: number | null }).m ?? 0) + 1
        n += stmt.run(pos, ts, id).changes
      }
      return n
    }
  }
}

interface ReportRow {
  id: string
  client_id: string
  month: string
  summary: string
  stats: string
  created_by: string | null
  created_at: string
  updated_at: string
}

function toReport(r: ReportRow): MonthlyReport {
  return {
    id: r.id,
    clientId: r.client_id,
    month: r.month,
    summary: monthlySummarySchema.parse(JSON.parse(r.summary)),
    stats: JSON.parse(r.stats) as MonthlyStats,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}
export type AnalyticsRepo = ReturnType<typeof createAnalyticsRepo>
