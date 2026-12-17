import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  FREE_STAGES,
  POSTING_STAGES,
  approveSchema,
  contentInputSchema,
  moveSchema,
  requestChangesSchema,
  type Approval,
  type ApproveInput,
  type ContentInput,
  type ContentItem,
  type ContentStatus,
  type MoveInput,
  type RequestChangesInput
} from '@shared/crm'
import { PIPELINE_LABELS } from '@shared/pipeline'
import { nowIso } from '../connection'
import { nul, opt } from './util'

interface Row {
  id: string
  client_id: string
  client_name: string
  brief_id: string | null
  title: string
  hook: string | null
  angle: string | null
  format: string | null
  source_type: string | null
  source_id: string | null
  status: ContentStatus
  board_position: number
  notes: string | null
  due_date: string | null
  created_at: string
  updated_at: string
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

const toItem = (r: Row): ContentItem => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  briefId: opt(r.brief_id),
  title: r.title,
  hook: opt(r.hook),
  angle: opt(r.angle),
  format: opt(r.format),
  sourceType: (r.source_type ?? 'manual') as ContentItem['sourceType'],
  sourceId: opt(r.source_id),
  status: r.status,
  boardPosition: r.board_position,
  notes: opt(r.notes),
  dueDate: opt(r.due_date),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

const isFree = (s: string) => (FREE_STAGES as readonly string[]).includes(s)
const isPosting = (s: string) => (POSTING_STAGES as readonly string[]).includes(s)

/** Where "Request changes" sends a card back to. */
const CHANGES_TARGET: Partial<Record<ContentStatus, ContentStatus>> = {
  script_review: 'scripting',
  video_review: 'editing',
  approved: 'editing'
}

const SELECT = `SELECT ci.*, c.name AS client_name FROM content_items ci JOIN clients c ON c.id = ci.client_id`

/**
 * Content items move through the pipeline. Cards move freely between the working stages.
 * "Approved" can only be reached through approve(), which writes an approval record in the
 * same transaction; the database refuses it otherwise. Scheduled, published and reported are
 * set only by the posting step.
 */
export function createContentRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>(`${SELECT} WHERE ci.id = ?`)
  const columnIds = db.prepare<[string, string], { id: string }>(
    'SELECT id FROM content_items WHERE status = ? AND id <> ? ORDER BY board_position, created_at'
  )
  const setPos = db.prepare('UPDATE content_items SET board_position = ? WHERE id = ?')
  const endOf = (status: string) =>
    ((db.prepare('SELECT MAX(board_position) AS m FROM content_items WHERE status = ?').get(status) as { m: number | null }).m ?? 0) + 1

  function mustGet(id: string): ContentItem {
    const r = getStmt.get(id)
    if (!r) throw new Error('Content item not found')
    return toItem(r)
  }

  function checkLinks(clientId: string, briefId: string | undefined) {
    const c = db.prepare('SELECT archived_at FROM clients WHERE id = ?').get(clientId) as { archived_at: string | null } | undefined
    if (!c) throw new Error('Client not found')
    if (c.archived_at) throw new Error('This client is archived')
    if (briefId) {
      const b = db.prepare('SELECT client_id FROM briefs WHERE id = ?').get(briefId) as { client_id: string } | undefined
      if (!b || b.client_id !== clientId) throw new Error('That brief belongs to another client')
    }
  }

  function params(input: ContentInput) {
    const c = contentInputSchema.parse(input)
    checkLinks(c.clientId, c.briefId)
    return {
      client_id: c.clientId,
      brief_id: nul(c.briefId),
      title: c.title,
      hook: nul(c.hook),
      angle: nul(c.angle),
      format: nul(c.format),
      source_type: c.sourceType,
      source_id: nul(c.sourceId),
      notes: nul(c.notes),
      due_date: nul(c.dueDate)
    }
  }

  const insertApproval = db.prepare(
    `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at)
     VALUES (?, 'content_item', ?, ?, ?, ?, ?, ?)`
  )

  return {
    list(filter: { clientId?: string } = {}): ContentItem[] {
      const where = filter.clientId ? 'WHERE ci.client_id = ?' : 'WHERE c.archived_at IS NULL'
      const args = filter.clientId ? [filter.clientId] : []
      return db
        .prepare<unknown[], Row>(`${SELECT} ${where} ORDER BY ci.board_position, ci.created_at`)
        .all(...args)
        .map(toItem)
    },

    get(id: string): ContentItem | undefined {
      const r = getStmt.get(id)
      return r ? toItem(r) : undefined
    },

    create(input: ContentInput): ContentItem {
      const p = params(input)
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO content_items (id, client_id, brief_id, title, hook, angle, format, source_type, source_id,
           status, board_position, notes, due_date, created_at, updated_at)
         VALUES (@id, @client_id, @brief_id, @title, @hook, @angle, @format, @source_type, @source_id,
           'idea', @pos, @notes, @due_date, @ts, @ts)`
      ).run({ ...p, id, ts, pos: endOf('idea') })
      return mustGet(id)
    },

    /** Edits the card's details. Never changes its stage. */
    update(id: string, input: ContentInput): ContentItem {
      const existing = mustGet(id)
      const p = params(input)
      if (p.client_id !== existing.clientId) throw new Error('A content item cannot move to another client')
      db.prepare(
        `UPDATE content_items SET brief_id=@brief_id, title=@title, hook=@hook, angle=@angle, format=@format,
           source_type=@source_type, source_id=@source_id, notes=@notes, due_date=@due_date, updated_at=@ts
         WHERE id=@id`
      ).run({ ...p, id, ts: nowIso() })
      return mustGet(id)
    },

    /** Drag and drop on the board. */
    move(input: MoveInput): ContentItem {
      const m = moveSchema.parse(input)
      const item = mustGet(m.id)
      if (m.status === 'approved' && item.status !== 'approved') {
        throw new Error('Use Approve to move a card to Approved. It records who approved it.')
      }
      if (isPosting(m.status)) throw new Error(`${PIPELINE_LABELS[m.status]} is set by the posting step, not by dragging.`)
      if (isPosting(item.status)) throw new Error(`This card is already ${PIPELINE_LABELS[item.status].toLowerCase()}.`)
      if (!isFree(m.status) && m.status !== 'approved') throw new Error('Unknown stage')

      db.transaction(() => {
        const ids = columnIds.all(m.status, m.id).map((r) => r.id)
        ids.splice(Math.min(m.index, ids.length), 0, m.id)
        ids.forEach((cid, i) => setPos.run(i + 1, cid))
        if (item.status !== m.status) {
          db.prepare('UPDATE content_items SET status = ?, updated_at = ? WHERE id = ?').run(m.status, nowIso(), m.id)
        }
      })()
      return mustGet(m.id)
    },

    /** The approval gate. Only a card in Video review can be approved. */
    approve(input: ApproveInput): ContentItem {
      const a = approveSchema.parse(input)
      const item = mustGet(a.id)
      if (item.status !== 'video_review') {
        throw new Error(`Only cards in Video review can be approved. This one is in ${PIPELINE_LABELS[item.status]}.`)
      }
      const ts = nowIso()
      db.transaction(() => {
        insertApproval.run(randomUUID(), a.id, 'approved', a.approvedBy, nul(a.comments), ts, ts)
        db.prepare(`UPDATE content_items SET status = 'approved', board_position = ?, updated_at = ? WHERE id = ?`).run(
          endOf('approved'), ts, a.id
        )
      })()
      return mustGet(a.id)
    },

    requestChanges(input: RequestChangesInput): ContentItem {
      const r = requestChangesSchema.parse(input)
      const item = mustGet(r.id)
      const target = CHANGES_TARGET[item.status]
      if (!target) throw new Error('Changes can be requested from Script review, Video review or Approved.')
      const ts = nowIso()
      db.transaction(() => {
        insertApproval.run(randomUUID(), r.id, 'changes_requested', r.approvedBy, r.comments, ts, ts)
        db.prepare('UPDATE content_items SET status = ?, board_position = ?, updated_at = ? WHERE id = ?').run(
          target, endOf(target), ts, r.id
        )
      })()
      return mustGet(r.id)
    },

    approvals(id: string): Approval[] {
      return db
        .prepare<[string], ApprovalRow>(
          `SELECT * FROM approvals WHERE entity_type = 'content_item' AND entity_id = ? ORDER BY rowid DESC`
        )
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
    },

    /** Cards can be deleted before approval only, so approved and posted work keeps its record. */
    remove(id: string): void {
      const item = mustGet(id)
      if (!isFree(item.status)) throw new Error('Approved and posted cards cannot be deleted.')
      db.prepare('DELETE FROM content_items WHERE id = ?').run(id)
    }
  }
}
export type ContentRepo = ReturnType<typeof createContentRepo>
