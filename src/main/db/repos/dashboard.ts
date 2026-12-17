import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type { ClientBrief, ClientBriefStatus, ClientDecision, DashboardLogin } from '@shared/dashboard'
import { nowIso } from '../connection'

interface LoginRow {
  id: string
  client_id: string
  email: string
  name: string
  pending_hash: string | null
  created_at: string
}
interface BriefRow {
  id: string
  client_id: string
  by_name: string
  prompt: string
  count: number
  status: ClientBriefStatus
  run_id: string | null
  reported: string | null
  created_at: string
}
interface DecisionRow {
  draft_id: string
  client_id: string
  content_item_id: string
  kind: 'script' | 'video'
  decision: 'approved' | 'changes'
  decided_by: string
  comment: string | null
  decided_at: string
  outcome: string
}

const login = (r: LoginRow): DashboardLogin => ({ id: r.id, clientId: r.client_id, email: r.email, name: r.name, pending: r.pending_hash !== null, createdAt: r.created_at })
const brief = (r: BriefRow): ClientBrief => ({
  id: r.id,
  clientId: r.client_id,
  byName: r.by_name,
  prompt: r.prompt,
  count: r.count,
  status: r.status,
  runId: r.run_id,
  createdAt: r.created_at
})
const decision = (r: DecisionRow): ClientDecision => ({
  draftId: r.draft_id,
  clientId: r.client_id,
  contentItemId: r.content_item_id,
  kind: r.kind,
  decision: r.decision,
  decidedBy: r.decided_by,
  comment: r.comment,
  decidedAt: r.decided_at,
  outcome: r.outcome
})

/** Local records of the client dashboard: logins, briefs that came in, decisions that came in, uploads. */
export function createDashboardRepo(db: Database.Database) {
  return {
    // ---- logins ----
    logins(clientId?: string): DashboardLogin[] {
      const rows = clientId
        ? db.prepare<[string], LoginRow>('SELECT * FROM dashboard_logins WHERE client_id = ? ORDER BY created_at').all(clientId)
        : db.prepare<[], LoginRow>('SELECT * FROM dashboard_logins ORDER BY created_at').all()
      return rows.map(login)
    },
    addLogin(input: { clientId: string; email: string; name: string; passwordHash: string }): DashboardLogin {
      const exists = db.prepare('SELECT 1 FROM dashboard_logins WHERE email = ?').get(input.email)
      if (exists) throw new Error('That email already has a login.')
      const id = randomUUID()
      db.prepare('INSERT INTO dashboard_logins (id, client_id, email, name, pending_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id, input.clientId, input.email, input.name, input.passwordHash, nowIso()
      )
      return login(db.prepare<[string], LoginRow>('SELECT * FROM dashboard_logins WHERE id = ?').get(id)!)
    },
    resetLogin(id: string, passwordHash: string): DashboardLogin {
      const r = db.prepare('UPDATE dashboard_logins SET pending_hash = ? WHERE id = ?').run(passwordHash, id)
      if (!r.changes) throw new Error('Login not found')
      return login(db.prepare<[string], LoginRow>('SELECT * FROM dashboard_logins WHERE id = ?').get(id)!)
    },
    removeLogin(id: string): void {
      db.transaction(() => {
        const r = db.prepare('DELETE FROM dashboard_logins WHERE id = ?').run(id)
        if (!r.changes) throw new Error('Login not found')
        db.prepare('INSERT OR IGNORE INTO dashboard_removed (id, created_at) VALUES (?, ?)').run(id, nowIso())
      })()
    },
    /** Logins with their pending password hash, for the next sync. */
    loginsForSync(): Array<DashboardLogin & { passwordHash: string | null }> {
      return db
        .prepare<[], LoginRow>('SELECT * FROM dashboard_logins ORDER BY created_at')
        .all()
        .map((r) => ({ ...login(r), passwordHash: r.pending_hash }))
    },
    removedIds(): string[] {
      return db.prepare<[], { id: string }>('SELECT id FROM dashboard_removed').all().map((r) => r.id)
    },
    /** After a good sync: the sent passwords and removals are done. */
    markSynced(sentHashLoginIds: string[], removedIds: string[]): void {
      db.transaction(() => {
        for (const id of sentHashLoginIds) db.prepare('UPDATE dashboard_logins SET pending_hash = NULL WHERE id = ?').run(id)
        for (const id of removedIds) db.prepare('DELETE FROM dashboard_removed WHERE id = ?').run(id)
      })()
    },

    // ---- briefs ----
    briefs(clientId?: string): ClientBrief[] {
      const rows = clientId
        ? db.prepare<[string], BriefRow>('SELECT * FROM client_briefs WHERE client_id = ? ORDER BY created_at DESC LIMIT 100').all(clientId)
        : db.prepare<[], BriefRow>("SELECT * FROM client_briefs WHERE status = 'new' ORDER BY created_at DESC").all()
      return rows.map(brief)
    },
    getBrief(id: string): ClientBrief | undefined {
      const r = db.prepare<[string], BriefRow>('SELECT * FROM client_briefs WHERE id = ?').get(id)
      return r ? brief(r) : undefined
    },
    /** Stores a brief from the dashboard. Returns false if it was already here or its client is gone. */
    addBrief(b: { id: string; clientId: string; byName: string; prompt: string; count: number; createdAt: string }): boolean {
      if (!db.prepare('SELECT 1 FROM clients WHERE id = ?').get(b.clientId)) return false
      const ts = nowIso()
      const r = db
        .prepare(
          `INSERT OR IGNORE INTO client_briefs (id, client_id, by_name, prompt, count, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'new', ?, ?)`
        )
        .run(b.id, b.clientId, b.byName, b.prompt, Math.min(10, Math.max(1, Math.round(b.count))), b.createdAt, ts)
      return r.changes > 0
    },
    setBriefStatus(id: string, status: ClientBriefStatus, runId?: string | null): ClientBrief {
      const r = db.prepare('UPDATE client_briefs SET status = ?, run_id = COALESCE(?, run_id), updated_at = ? WHERE id = ?').run(status, runId ?? null, nowIso(), id)
      if (!r.changes) throw new Error('Brief not found')
      return this.getBrief(id)!
    },
    /** Briefs whose status the dashboard hasn't heard yet, as the dashboard names them. */
    briefUpdates(): Array<{ id: string; status: 'received' | 'started' | 'declined' }> {
      const map = { new: 'received', started: 'started', dismissed: 'declined' } as const
      return db
        .prepare<[], BriefRow>('SELECT * FROM client_briefs')
        .all()
        .filter((r) => r.reported !== map[r.status])
        .map((r) => ({ id: r.id, status: map[r.status] }))
    },
    markBriefsReported(updates: Array<{ id: string; status: string }>): void {
      db.transaction(() => {
        for (const u of updates) db.prepare('UPDATE client_briefs SET reported = ? WHERE id = ?').run(u.status, u.id)
      })()
    },

    // ---- decisions ----
    hasDecision(draftId: string): boolean {
      return Boolean(db.prepare('SELECT 1 FROM client_decisions WHERE draft_id = ?').get(draftId))
    },
    addDecision(x: Omit<ClientDecision, 'outcome'>, outcome: string): boolean {
      const r = db
        .prepare(
          `INSERT OR IGNORE INTO client_decisions (draft_id, client_id, content_item_id, kind, decision, decided_by, comment, decided_at, outcome, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(x.draftId, x.clientId, x.contentItemId, x.kind, x.decision, x.decidedBy, x.comment, x.decidedAt, outcome, nowIso())
      return r.changes > 0
    },
    decisions(clientId: string, limit = 50): ClientDecision[] {
      return db
        .prepare<[string, number], DecisionRow>('SELECT * FROM client_decisions WHERE client_id = ? ORDER BY received_at DESC LIMIT ?')
        .all(clientId, limit)
        .map(decision)
    },
    /** Video versions the client approved on the dashboard, by video id. */
    videoApprovals(clientId: string): Record<string, { by: string; at: string }> {
      const out: Record<string, { by: string; at: string }> = {}
      for (const r of db
        .prepare<[string], DecisionRow>("SELECT * FROM client_decisions WHERE client_id = ? AND kind = 'video' AND decision = 'approved'")
        .all(clientId)) {
        out[r.draft_id] = { by: r.decided_by, at: r.decided_at }
      }
      return out
    },

    // ---- uploads ----
    uploadUrl(videoId: string): string | null {
      return db.prepare<[string], { url: string }>('SELECT url FROM dashboard_uploads WHERE video_id = ?').get(videoId)?.url ?? null
    },
    saveUpload(videoId: string, url: string): void {
      db.prepare('INSERT OR REPLACE INTO dashboard_uploads (video_id, url, uploaded_at) VALUES (?, ?, ?)').run(videoId, url, nowIso())
    }
  }
}
export type DashboardRepo = ReturnType<typeof createDashboardRepo>
