import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { scriptBodySchema, type ScriptBody, type ScriptSource, type ScriptStatus, type ScriptVersion } from '@shared/ai'
import type { Approval } from '@shared/crm'
import { nowIso } from '../connection'
import { nul, opt } from './util'

interface Row {
  id: string
  content_item_id: string
  version: number
  language: ScriptVersion['language']
  duration_target_s: number | null
  status: ScriptStatus
  source: ScriptSource
  change_note: string | null
  body: string
  created_at: string
}

interface ApprovalRow {
  id: string
  entity_type: Approval['entityType']
  entity_id: string
  decision: Approval['decision']
  approved_by: string
  comments: string | null
  created_at: string
}

function toScript(r: Row): ScriptVersion {
  return {
    id: r.id,
    contentItemId: r.content_item_id,
    version: r.version,
    language: r.language,
    durationTargetS: r.duration_target_s,
    status: r.status,
    source: r.source,
    changeNote: r.change_note,
    body: scriptBodySchema.parse(JSON.parse(r.body)),
    createdAt: r.created_at
  }
}

export interface NewVersion {
  contentItemId: string
  language: ScriptVersion['language']
  durationTargetS: number | null
  body: ScriptBody
  source: ScriptSource
  changeNote?: string
}

/**
 * Script versions for a content card. Nothing is overwritten: every generation, section
 * rewrite, manual edit or hook pick adds a version. A version can only be marked approved
 * through approve(), which writes the approval record first; the database refuses it otherwise.
 */
export function createScriptsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM scripts WHERE id = ?')
  const cardStatus = (id: string) =>
    (db.prepare('SELECT status FROM content_items WHERE id = ?').get(id) as { status: string } | undefined)?.status
  const endOf = (status: string) =>
    ((db.prepare('SELECT MAX(board_position) AS m FROM content_items WHERE status = ?').get(status) as { m: number | null }).m ?? 0) + 1
  const moveCard = (id: string, to: string, ts: string) =>
    db.prepare('UPDATE content_items SET status = ?, board_position = ?, updated_at = ? WHERE id = ?').run(to, endOf(to), ts, id)
  const insertApproval = db.prepare(
    `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at)
     VALUES (?, 'script', ?, ?, ?, ?, ?, ?)`
  )

  function mustGet(id: string): ScriptVersion {
    const r = getStmt.get(id)
    if (!r) throw new Error('Script not found')
    return toScript(r)
  }

  return {
    get(id: string): ScriptVersion | undefined {
      const r = getStmt.get(id)
      return r ? toScript(r) : undefined
    },
    mustGet,

    /** Newest first. */
    list(contentItemId: string): ScriptVersion[] {
      return db
        .prepare<[string], Row>('SELECT * FROM scripts WHERE content_item_id = ? ORDER BY version DESC')
        .all(contentItemId)
        .map(toScript)
    },

    latest(contentItemId: string): ScriptVersion | undefined {
      const r = db.prepare<[string], Row>('SELECT * FROM scripts WHERE content_item_id = ? ORDER BY version DESC LIMIT 1').get(contentItemId)
      return r ? toScript(r) : undefined
    },

    addVersion(v: NewVersion): ScriptVersion {
      const body = scriptBodySchema.parse(v.body)
      if (!cardStatus(v.contentItemId)) throw new Error('Content item not found')
      const id = randomUUID()
      const ts = nowIso()
      db.transaction(() => {
        const next =
          ((db.prepare('SELECT MAX(version) AS v FROM scripts WHERE content_item_id = ?').get(v.contentItemId) as { v: number | null }).v ?? 0) + 1
        db.prepare(
          `INSERT INTO scripts (id, content_item_id, version, language, duration_target_s, status, source, change_note, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`
        ).run(id, v.contentItemId, next, v.language, v.durationTargetS, v.source, nul(v.changeNote), JSON.stringify(body), ts, ts)
      })()
      return mustGet(id)
    },

    /** Puts one version up for review and moves the card to Script review. */
    sendForReview(id: string): ScriptVersion {
      const s = mustGet(id)
      if (s.status === 'approved') throw new Error('This version is already approved.')
      const status = cardStatus(s.contentItemId)
      if (status && !['idea', 'scripting', 'script_review'].includes(status)) {
        throw new Error('The card is past script review. Move it back to Scripting first.')
      }
      const ts = nowIso()
      db.transaction(() => {
        db.prepare(`UPDATE scripts SET status = 'draft', updated_at = ? WHERE content_item_id = ? AND status = 'in_review'`).run(ts, s.contentItemId)
        db.prepare(`UPDATE scripts SET status = 'in_review', updated_at = ? WHERE id = ?`).run(ts, id)
        if (status !== 'script_review') moveCard(s.contentItemId, 'script_review', ts)
      })()
      return mustGet(id)
    },

    /** The script approval gate: records who approved, then marks the version approved and moves the card to Editing. */
    approve(id: string, approvedBy: string, comments?: string): ScriptVersion {
      const s = mustGet(id)
      if (s.status !== 'in_review') throw new Error('Send this version for review before approving it.')
      const ts = nowIso()
      db.transaction(() => {
        insertApproval.run(randomUUID(), id, 'approved', approvedBy, nul(comments), ts, ts)
        db.prepare(`UPDATE scripts SET status = 'approved', updated_at = ? WHERE id = ?`).run(ts, id)
        if (cardStatus(s.contentItemId) === 'script_review') moveCard(s.contentItemId, 'editing', ts)
      })()
      return mustGet(id)
    },

    requestChanges(id: string, by: string, comments: string): ScriptVersion {
      const s = mustGet(id)
      if (s.status !== 'in_review') throw new Error('Only a version in review can get change requests.')
      const ts = nowIso()
      db.transaction(() => {
        insertApproval.run(randomUUID(), id, 'changes_requested', by, comments, ts, ts)
        db.prepare(`UPDATE scripts SET status = 'rejected', updated_at = ? WHERE id = ?`).run(ts, id)
        if (cardStatus(s.contentItemId) === 'script_review') moveCard(s.contentItemId, 'scripting', ts)
      })()
      return mustGet(id)
    },

    approvals(id: string): Approval[] {
      return db
        .prepare<[string], ApprovalRow>(`SELECT * FROM approvals WHERE entity_type = 'script' AND entity_id = ? ORDER BY rowid DESC`)
        .all(id)
        .map((a) => ({
          id: a.id,
          entityType: a.entity_type,
          entityId: a.entity_id,
          decision: a.decision,
          approvedBy: a.approved_by,
          comments: opt(a.comments),
          createdAt: a.created_at
        }))
    }
  }
}
export type ScriptsRepo = ReturnType<typeof createScriptsRepo>
