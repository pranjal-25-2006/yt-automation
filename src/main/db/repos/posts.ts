import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ConnectableProvider, PostingAccount, PostingConnection, PostRecord, PostStatus, ProviderId } from '@shared/posting'
import { nowIso } from '../connection'
import { parseList } from './util'

interface ConnRow {
  id: string
  client_id: string
  provider: ConnectableProvider
  label: string
  org_id: string | null
  keychain_ref: string
  last_error: string | null
  checked_at: string | null
  created_at: string
}

interface AccountRow {
  id: string
  client_id: string
  connection_id: string
  provider: ConnectableProvider
  platform: string | null
  channel_id: string | null
  handle: string | null
  display_name: string | null
  enabled: number
}

interface PostRow {
  id: string
  content_item_id: string
  content_title: string
  client_id: string
  video_id: string | null
  video_version: number | null
  connected_account_id: string | null
  account_handle: string | null
  account_display: string | null
  caption: string | null
  hashtags: string
  scheduled_at: string | null
  provider: ProviderId | null
  provider_post_id: string | null
  status: PostStatus
  platform: string | null
  timezone: string
  scheduled_by: string | null
  provider_status: string | null
  published_url: string | null
  published_at: string | null
  export_path: string | null
  error: string | null
  attempts: number
  checked_at: string | null
  created_at: string
}

const toConn = (r: ConnRow): PostingConnection => ({
  id: r.id,
  clientId: r.client_id,
  provider: r.provider,
  label: r.label,
  orgId: r.org_id,
  lastError: r.last_error,
  checkedAt: r.checked_at,
  createdAt: r.created_at
})

const toAccount = (r: AccountRow): PostingAccount => ({
  id: r.id,
  clientId: r.client_id,
  connectionId: r.connection_id,
  provider: r.provider,
  platform: r.platform ?? 'unknown',
  channelId: r.channel_id ?? '',
  handle: r.handle,
  displayName: r.display_name,
  enabled: r.enabled === 1
})

const toPost = (r: PostRow): PostRecord => ({
  id: r.id,
  contentItemId: r.content_item_id,
  contentTitle: r.content_title,
  clientId: r.client_id,
  videoId: r.video_id,
  videoVersion: r.video_version,
  provider: r.provider ?? 'manual',
  accountId: r.connected_account_id,
  accountLabel:
    r.provider === 'manual' || !r.provider ? 'Export folder' : r.account_display ?? (r.account_handle ? `@${r.account_handle}` : 'Removed account'),
  platform: r.platform,
  caption: r.caption ?? '',
  hashtags: parseList(r.hashtags),
  scheduledAt: r.scheduled_at,
  status: r.status,
  providerStatus: r.provider_status,
  providerPostId: r.provider_post_id,
  publishedUrl: r.published_url,
  publishedAt: r.published_at,
  exportPath: r.export_path,
  error: r.error,
  scheduledBy: r.scheduled_by,
  checkedAt: r.checked_at,
  createdAt: r.created_at
})

const POST_SELECT = `SELECT p.*, ci.title AS content_title, ci.client_id AS client_id, v.version AS video_version,
  a.handle AS account_handle, a.display_name AS account_display
  FROM posts p
  JOIN content_items ci ON ci.id = p.content_item_id
  LEFT JOIN videos v ON v.id = p.video_id
  LEFT JOIN connected_accounts a ON a.id = p.connected_account_id`

export interface NewPost {
  contentItemId: string
  videoId: string
  accountId: string | null
  provider: ProviderId
  platform: string | null
  caption: string
  hashtags: string[]
  scheduledAt: string
  timezone: string
  scheduledBy: string
  providerStatus: string
}

/**
 * Posting connections, their channels and posts. The approval gate lives in the database
 * (migrations 0001 and 0006), so every write here goes through it.
 */
export function createPostsRepo(db: Database.Database) {
  const getConnStmt = db.prepare<[string], ConnRow>('SELECT * FROM posting_connections WHERE id = ?')
  const getAccountStmt = db.prepare<[string], AccountRow>(
    `SELECT a.*, pc.provider AS provider FROM connected_accounts a JOIN posting_connections pc ON pc.id = a.connection_id WHERE a.id = ?`
  )
  const getPostStmt = db.prepare<[string], PostRow>(`${POST_SELECT} WHERE p.id = ?`)

  function mustPost(id: string): PostRecord {
    const r = getPostStmt.get(id)
    if (!r) throw new Error('Post not found')
    return toPost(r)
  }

  return {
    // Connections
    createConnection(c: { id: string; clientId: string; provider: ConnectableProvider; label: string; orgId: string | null; keychainRef: string }): PostingConnection {
      const ts = nowIso()
      db.prepare(
        `INSERT INTO posting_connections (id, client_id, provider, label, org_id, keychain_ref, checked_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(c.id, c.clientId, c.provider, c.label, c.orgId, c.keychainRef, ts, ts, ts)
      return toConn(getConnStmt.get(c.id)!)
    },
    connection(id: string): (PostingConnection & { keychainRef: string }) | undefined {
      const r = getConnStmt.get(id)
      return r ? { ...toConn(r), keychainRef: r.keychain_ref } : undefined
    },
    connections(clientId: string): PostingConnection[] {
      return db.prepare<[string], ConnRow>('SELECT * FROM posting_connections WHERE client_id = ? ORDER BY created_at').all(clientId).map(toConn)
    },
    setConnectionCheck(id: string, error: string | null): void {
      const ts = nowIso()
      db.prepare('UPDATE posting_connections SET last_error = ?, checked_at = ?, updated_at = ? WHERE id = ?').run(error, ts, ts, id)
    },
    removeConnection(id: string): void {
      db.prepare('DELETE FROM posting_connections WHERE id = ?').run(id)
    },
    /** Scheduled posts that still depend on a connection. */
    pendingOnConnection(id: string): number {
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM posts p JOIN connected_accounts a ON a.id = p.connected_account_id
             WHERE a.connection_id = ? AND p.status = 'scheduled'`
          )
          .get(id) as { n: number }
      ).n
    },

    // Channels
    /** Adds new channels, updates known ones, and switches off the ones the provider no longer lists. */
    syncAccounts(
      connectionId: string,
      clientId: string,
      provider: ConnectableProvider,
      channels: Array<{ channelId: string; platform: string; handle: string | null; displayName: string | null; usable: boolean }>
    ): PostingAccount[] {
      const ts = nowIso()
      db.transaction(() => {
        const known = new Map(
          db
            .prepare<[string], { id: string; channel_id: string }>('SELECT id, channel_id FROM connected_accounts WHERE connection_id = ?')
            .all(connectionId)
            .map((r) => [r.channel_id, r.id])
        )
        const seen = new Set<string>()
        for (const ch of channels) {
          seen.add(ch.channelId)
          const existing = known.get(ch.channelId)
          if (existing) {
            db.prepare(
              `UPDATE connected_accounts SET platform = ?, handle = ?, display_name = ?, enabled = CASE WHEN ? = 0 THEN 0 ELSE enabled END, updated_at = ? WHERE id = ?`
            ).run(ch.platform, ch.handle, ch.displayName, ch.usable ? 1 : 0, ts, existing)
          } else {
            db.prepare(
              `INSERT INTO connected_accounts (id, client_id, provider, platform, channel_id, handle, keychain_ref, connection_id, display_name, enabled, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
            ).run(randomUUID(), clientId, provider, ch.platform, ch.channelId, ch.handle, connectionId, ch.displayName, ch.usable ? 1 : 0, ts, ts)
          }
        }
        for (const [channelId, accountId] of known) {
          if (!seen.has(channelId)) db.prepare('UPDATE connected_accounts SET enabled = 0, updated_at = ? WHERE id = ?').run(ts, accountId)
        }
      })()
      return this.accountsOf(connectionId)
    },
    accountsOf(connectionId: string): PostingAccount[] {
      return db
        .prepare<[string], AccountRow>(
          `SELECT a.*, pc.provider AS provider FROM connected_accounts a JOIN posting_connections pc ON pc.id = a.connection_id
           WHERE a.connection_id = ? ORDER BY a.platform, a.display_name`
        )
        .all(connectionId)
        .map(toAccount)
    },
    accounts(clientId: string): PostingAccount[] {
      return db
        .prepare<[string], AccountRow>(
          `SELECT a.*, pc.provider AS provider FROM connected_accounts a JOIN posting_connections pc ON pc.id = a.connection_id
           WHERE a.client_id = ? ORDER BY pc.created_at, a.platform, a.display_name`
        )
        .all(clientId)
        .map(toAccount)
    },
    account(id: string): PostingAccount | undefined {
      const r = getAccountStmt.get(id)
      return r ? toAccount(r) : undefined
    },
    setAccountEnabled(id: string, enabled: boolean): PostingAccount {
      db.prepare('UPDATE connected_accounts SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), id)
      const a = this.account(id)
      if (!a) throw new Error('Account not found')
      return a
    },

    // Posts
    /**
     * Records the explicit schedule click. Inserted straight as 'scheduled', so the database checks
     * the card and the video are approved before anything leaves the laptop.
     */
    insertScheduled(p: NewPost): PostRecord {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO posts (id, content_item_id, video_id, connected_account_id, caption, hashtags, scheduled_at, provider,
           status, platform, timezone, scheduled_by, provider_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?)`
      ).run(
        id, p.contentItemId, p.videoId, p.accountId, p.caption, JSON.stringify(p.hashtags), p.scheduledAt, p.provider,
        p.platform, p.timezone, p.scheduledBy, p.providerStatus, ts, ts
      )
      return mustPost(id)
    },
    get(id: string): PostRecord | undefined {
      const r = getPostStmt.get(id)
      return r ? toPost(r) : undefined
    },
    mustGet: mustPost,
    attempts(id: string): number {
      return (db.prepare('SELECT attempts FROM posts WHERE id = ?').get(id) as { attempts: number } | undefined)?.attempts ?? 0
    },
    listForItem(contentItemId: string): PostRecord[] {
      return db.prepare<[string], PostRow>(`${POST_SELECT} WHERE p.content_item_id = ? ORDER BY p.created_at DESC`).all(contentItemId).map(toPost)
    },
    listForClient(clientId: string): PostRecord[] {
      return db.prepare<[string], PostRow>(`${POST_SELECT} WHERE ci.client_id = ? ORDER BY p.scheduled_at DESC`).all(clientId).map(toPost)
    },
    update(
      id: string,
      patch: Partial<{
        status: PostStatus
        providerStatus: string | null
        providerPostId: string | null
        publishedUrl: string | null
        publishedAt: string | null
        exportPath: string | null
        error: string | null
        checkedAt: string | null
      }>
    ): PostRecord {
      const cols: Record<string, string> = {
        status: 'status',
        providerStatus: 'provider_status',
        providerPostId: 'provider_post_id',
        publishedUrl: 'published_url',
        publishedAt: 'published_at',
        exportPath: 'export_path',
        error: 'error',
        checkedAt: 'checked_at'
      }
      const sets: string[] = []
      const vals: unknown[] = []
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue
        sets.push(`${cols[k]} = ?`)
        vals.push(k === 'error' && typeof v === 'string' ? v.slice(0, 1000) : v)
      }
      if (sets.length) db.prepare(`UPDATE posts SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, nowIso(), id)
      return mustPost(id)
    },
    /**
     * Claims a waiting Meta post for publishing. Returns false when another run already took it,
     * so the same post can never be sent twice.
     */
    claimForPublishing(id: string): boolean {
      const r = db
        .prepare(
          `UPDATE posts SET provider_status = 'publishing', attempts = attempts + 1, updated_at = ?
           WHERE id = ? AND status = 'scheduled' AND provider_status = 'waiting'`
        )
        .run(nowIso(), id)
      return r.changes === 1
    },
    /** Meta posts whose time has come. */
    due(nowIsoStr: string): PostRecord[] {
      return db
        .prepare<[string], PostRow>(
          `${POST_SELECT} WHERE p.provider = 'meta' AND p.status = 'scheduled' AND p.provider_status = 'waiting' AND p.scheduled_at <= ? ORDER BY p.scheduled_at`
        )
        .all(nowIsoStr)
        .map(toPost)
    },
    /** Meta posts that were mid-publish when the app closed. */
    interrupted(): PostRecord[] {
      return db.prepare<[], PostRow>(`${POST_SELECT} WHERE p.status = 'scheduled' AND p.provider_status IN ('publishing','sending')`).all().map(toPost)
    },
    /** Provider-held posts past their time that have not been checked in the last ten minutes. */
    toCheck(nowIsoStr: string, limit = 20): PostRecord[] {
      const tenAgo = new Date(new Date(nowIsoStr).getTime() - 10 * 60_000).toISOString()
      return db
        .prepare<[string, string, number], PostRow>(
          `${POST_SELECT} WHERE p.provider IN ('buffer','zernio') AND p.status = 'scheduled' AND p.provider_post_id IS NOT NULL
             AND p.scheduled_at <= ? AND (p.checked_at IS NULL OR p.checked_at <= ?) ORDER BY p.scheduled_at LIMIT ?`
        )
        .all(nowIsoStr, tenAgo, limit)
        .map(toPost)
    },
    /** True when the card and the exact video are still approved. Checked again right before a Meta publish. */
    stillApproved(postId: string): boolean {
      const r = db
        .prepare(
          `SELECT ci.status AS cs, v.status AS vs FROM posts p JOIN content_items ci ON ci.id = p.content_item_id
           LEFT JOIN videos v ON v.id = p.video_id AND v.content_item_id = p.content_item_id WHERE p.id = ?`
        )
        .get(postId) as { cs: string; vs: string | null } | undefined
      return !!r && ['approved', 'scheduled', 'published', 'reported'].includes(r.cs) && r.vs === 'approved'
    },
    /**
     * Keeps the card's stage in step with its posts: Published once one went out, Scheduled while
     * one is waiting, back to Approved when every post was cancelled. Reported is left alone.
     */
    syncItemStage(contentItemId: string): void {
      const item = db.prepare('SELECT status FROM content_items WHERE id = ?').get(contentItemId) as { status: string } | undefined
      if (!item || !['approved', 'scheduled', 'published'].includes(item.status)) return
      const counts = db
        .prepare(`SELECT status, COUNT(*) AS n FROM posts WHERE content_item_id = ? GROUP BY status`)
        .all(contentItemId) as Array<{ status: string; n: number }>
      const has = (s: string) => counts.some((c) => c.status === s && c.n > 0)
      const next = has('published') ? 'published' : has('scheduled') ? 'scheduled' : 'approved'
      if (next === item.status) return
      const pos = ((db.prepare('SELECT MAX(board_position) AS m FROM content_items WHERE status = ?').get(next) as { m: number | null }).m ?? 0) + 1
      db.prepare('UPDATE content_items SET status = ?, board_position = ?, updated_at = ? WHERE id = ?').run(next, pos, nowIso(), contentItemId)
    }
  }
}
export type PostsRepo = ReturnType<typeof createPostsRepo>
