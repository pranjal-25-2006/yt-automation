import pg from 'pg'
import type { Brief, BriefStatus, DashClient, DashUser, Decision, Draft, DraftInput, Store } from './types.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS failed_logins (
  email text NOT NULL,
  at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS failed_logins_email ON failed_logins (email, at);
CREATE TABLE IF NOT EXISTS drafts (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  content_item_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('script', 'video')),
  title text NOT NULL,
  hook text NOT NULL DEFAULT '',
  cta text NOT NULL DEFAULT '',
  caption text NOT NULL DEFAULT '',
  hashtags jsonb NOT NULL DEFAULT '[]',
  beats jsonb NOT NULL DEFAULT '[]',
  duration_s integer,
  video_url text,
  slot text,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'changes')),
  decided_by text,
  decided_at timestamptz,
  comment text,
  delivered boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS drafts_client ON drafts (client_id, status);
CREATE TABLE IF NOT EXISTS briefs (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id uuid,
  user_name text NOT NULL,
  prompt text NOT NULL,
  count integer NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'received', 'started', 'declined')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS briefs_client ON briefs (client_id, created_at);
`

interface UserRow {
  id: string
  client_id: string
  email: string
  name: string
  password_hash: string
}
const toUser = (r: UserRow): DashUser => ({ id: r.id, clientId: r.client_id, email: r.email, name: r.name, passwordHash: r.password_hash })
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toDraft = (r: any): Draft => ({
  id: r.id,
  clientId: r.client_id,
  contentItemId: r.content_item_id,
  kind: r.kind,
  title: r.title,
  hook: r.hook,
  cta: r.cta,
  caption: r.caption,
  hashtags: r.hashtags,
  beats: r.beats,
  durationS: r.duration_s,
  videoUrl: r.video_url,
  slot: r.slot,
  status: r.status,
  decidedBy: r.decided_by,
  decidedAt: iso(r.decided_at),
  comment: r.comment,
  updatedAt: iso(r.updated_at)!
})
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toBrief = (r: any): Brief => ({
  id: r.id,
  clientId: r.client_id,
  userName: r.user_name,
  prompt: r.prompt,
  count: r.count,
  status: r.status,
  note: r.note,
  createdAt: iso(r.created_at)!
})

/** Postgres store (Neon on Vercel, or any Postgres). One small pool per function instance. */
export function createPgStore(connectionString: string): Store & { close(): Promise<void> } {
  const pool = new pg.Pool({ connectionString, max: 3, ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: true } })
  let ready: Promise<void> | null = null
  const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await pool.query(text, values)).rows as T[]

  return {
    init() {
      return (ready ??= pool.query(SCHEMA).then(() => undefined))
    },
    async close() {
      await pool.end()
    },
    async upsertClients(clients: DashClient[]) {
      for (const c of clients) {
        await q('INSERT INTO clients (id, name) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()', [c.id, c.name])
      }
    },
    async upsertUser(u) {
      if (u.passwordHash) {
        await q(
          `INSERT INTO users (id, client_id, email, name, password_hash) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, password_hash = EXCLUDED.password_hash`,
          [u.id, u.clientId, u.email, u.name, u.passwordHash]
        )
      } else {
        await q('UPDATE users SET email = $2, name = $3 WHERE id = $1', [u.id, u.email, u.name])
      }
    },
    async removeUser(id) {
      await q('DELETE FROM users WHERE id = $1', [id])
    },
    async userByEmail(email) {
      const [r] = await q<UserRow>('SELECT * FROM users WHERE email = $1', [email])
      return r ? toUser(r) : undefined
    },
    async userById(id) {
      const [r] = await q<UserRow>('SELECT * FROM users WHERE id = $1', [id])
      return r ? toUser(r) : undefined
    },
    async setPassword(userId, hash) {
      await q('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, hash])
    },
    async clientName(id) {
      const [r] = await q<{ name: string }>('SELECT name FROM clients WHERE id = $1', [id])
      return r?.name
    },
    async createSession(tokenHash, userId, expiresAt) {
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [tokenHash, userId, expiresAt])
    },
    async sessionUser(tokenHash, now) {
      const [r] = await q<UserRow>('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2', [tokenHash, now])
      return r ? toUser(r) : undefined
    },
    async deleteSession(tokenHash) {
      await q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
    },
    async deleteSessionsOf(userId) {
      await q('DELETE FROM sessions WHERE user_id = $1', [userId])
    },
    async recordFailedLogin(email, at) {
      await q('INSERT INTO failed_logins (email, at) VALUES ($1, $2)', [email, at])
    },
    async failedLogins(email, since) {
      const [r] = await q<{ n: string }>('SELECT count(*) AS n FROM failed_logins WHERE email = $1 AND at > $2', [email, since])
      return Number(r?.n ?? 0)
    },
    async clearFailedLogins(email) {
      await q('DELETE FROM failed_logins WHERE email = $1', [email])
    },
    async replaceWaitingDrafts(clientIds, drafts, now) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const keep = drafts.map((d) => d.id)
        await client.query(`DELETE FROM drafts WHERE status = 'waiting' AND client_id = ANY($1::uuid[]) AND NOT (id = ANY($2::uuid[]))`, [clientIds, keep])
        for (const d of drafts) {
          await client.query(
            `INSERT INTO drafts (id, client_id, content_item_id, kind, title, hook, cta, caption, hashtags, beats, duration_s, video_url, slot, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, hook = EXCLUDED.hook, cta = EXCLUDED.cta, caption = EXCLUDED.caption,
               hashtags = EXCLUDED.hashtags, beats = EXCLUDED.beats, duration_s = EXCLUDED.duration_s,
               video_url = COALESCE(EXCLUDED.video_url, drafts.video_url), slot = EXCLUDED.slot, updated_at = EXCLUDED.updated_at`,
            [d.id, d.clientId, d.contentItemId, d.kind, d.title, d.hook, d.cta, d.caption, JSON.stringify(d.hashtags), JSON.stringify(d.beats), d.durationS, d.videoUrl, d.slot, now]
          )
        }
        // Decided drafts are kept 60 days as the client's history.
        await client.query(`DELETE FROM drafts WHERE status <> 'waiting' AND delivered AND decided_at < $1::timestamptz - interval '60 days'`, [now])
        await client.query('COMMIT')
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      } finally {
        client.release()
      }
    },
    async listDrafts(clientId) {
      const rows = await q(
        `(SELECT * FROM drafts WHERE client_id = $1 AND status = 'waiting' ORDER BY slot NULLS LAST, updated_at)
         UNION ALL
         (SELECT * FROM drafts WHERE client_id = $1 AND status <> 'waiting' ORDER BY decided_at DESC LIMIT 30)`,
        [clientId]
      )
      return rows.map(toDraft)
    },
    async decide(draftId, clientId, by, decision, comment, now) {
      const rows = await q(
        `UPDATE drafts SET status = $3, decided_by = $4, decided_at = $5, comment = $6, delivered = false
         WHERE id = $1 AND client_id = $2 AND status = 'waiting' RETURNING *`,
        [draftId, clientId, decision, by, now, comment]
      )
      return rows[0] ? toDraft(rows[0]) : undefined
    },
    async undeliveredDecisions() {
      const rows = await q(`SELECT * FROM drafts WHERE status <> 'waiting' AND NOT delivered ORDER BY decided_at`)
      return rows.map((r) => {
        const d = toDraft(r)
        return {
          draftId: d.id,
          clientId: d.clientId,
          contentItemId: d.contentItemId,
          kind: d.kind,
          decision: d.status as Decision['decision'],
          decidedBy: d.decidedBy ?? '',
          decidedAt: d.decidedAt ?? '',
          comment: d.comment
        }
      })
    },
    async markDecisionsDelivered(ids) {
      if (ids.length) await q('UPDATE drafts SET delivered = true WHERE id = ANY($1::uuid[])', [ids])
    },
    async createBrief(b) {
      const rows = await q(
        `INSERT INTO briefs (id, client_id, user_id, user_name, prompt, count, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [b.id, b.clientId, b.userId, b.userName, b.prompt, b.count, b.createdAt]
      )
      return toBrief(rows[0])
    },
    async listBriefs(clientId) {
      return (await q('SELECT * FROM briefs WHERE client_id = $1 ORDER BY created_at DESC LIMIT 50', [clientId])).map(toBrief)
    },
    async newBriefs() {
      return (await q(`SELECT * FROM briefs WHERE status = 'new' ORDER BY created_at`)).map(toBrief)
    },
    async setBriefStatus(id, status: BriefStatus, note) {
      await q('UPDATE briefs SET status = $2, note = $3 WHERE id = $1', [id, status, note])
    }
  }
}
