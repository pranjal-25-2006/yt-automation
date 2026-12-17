import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type Database from 'better-sqlite3'
import type { Aspect, TemplateId, VideoStatus, VideoVersion } from '@shared/templates'
import type { Approval } from '@shared/crm'
import { nowIso } from '../connection'

interface Row {
  id: string
  content_item_id: string
  version: number
  mode: string
  template: TemplateId | null
  aspect: Aspect
  props: string | null
  file_path: string | null
  status: VideoStatus
  job_id: string | null
  progress: number
  error: string | null
  duration_s: number | null
  size_bytes: number | null
  review_at: string | null
  created_at: string
  updated_at: string
}

function toVideo(r: Row): VideoVersion {
  let props: Record<string, unknown> = {}
  try {
    const p = JSON.parse(r.props ?? '{}')
    if (p && typeof p === 'object' && !Array.isArray(p)) props = p
  } catch {
    props = {}
  }
  return {
    id: r.id,
    contentItemId: r.content_item_id,
    version: r.version,
    mode: r.mode === 'custom' ? 'custom' : 'template',
    template: r.mode === 'custom' ? null : r.template,
    aspect: r.aspect,
    props,
    status: r.status,
    filePath: r.file_path,
    fileName: r.file_path ? basename(r.file_path) : null,
    progress: r.status === 'rendering' ? r.progress : null,
    error: r.error,
    durationS: r.duration_s,
    sizeBytes: r.size_bytes,
    reviewAt: r.review_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

/**
 * Video versions of a content card. Like scripts, nothing is overwritten once approved: the
 * database refuses to approve a video without a 'video' approval record, and freezes approved ones.
 */
export function createVideosRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM videos WHERE id = ?')
  const cardStatus = (id: string) =>
    (db.prepare('SELECT status FROM content_items WHERE id = ?').get(id) as { status: string } | undefined)?.status
  const endOf = (status: string) =>
    ((db.prepare('SELECT MAX(board_position) AS m FROM content_items WHERE status = ?').get(status) as { m: number | null }).m ?? 0) + 1

  function mustGet(id: string): VideoVersion {
    const r = getStmt.get(id)
    if (!r) throw new Error('Video not found')
    return toVideo(r)
  }

  return {
    get(id: string): VideoVersion | undefined {
      const r = getStmt.get(id)
      return r ? toVideo(r) : undefined
    },
    mustGet,
    clientOf(id: string): string | undefined {
      return (
        db
          .prepare('SELECT ci.client_id AS c FROM videos v JOIN content_items ci ON ci.id = v.content_item_id WHERE v.id = ?')
          .get(id) as { c: string } | undefined
      )?.c
    },
    /** Newest first. */
    list(contentItemId: string): VideoVersion[] {
      return db.prepare<[string], Row>('SELECT * FROM videos WHERE content_item_id = ? ORDER BY version DESC').all(contentItemId).map(toVideo)
    },

    create(contentItemId: string, template: TemplateId, aspect: Aspect, props: Record<string, unknown>): VideoVersion {
      if (!cardStatus(contentItemId)) throw new Error('Content item not found')
      const id = randomUUID()
      const ts = nowIso()
      db.transaction(() => {
        const next = ((db.prepare('SELECT MAX(version) AS v FROM videos WHERE content_item_id = ?').get(contentItemId) as { v: number | null }).v ?? 0) + 1
        db.prepare(
          `INSERT INTO videos (id, content_item_id, version, mode, template, aspect, props, status, created_at, updated_at)
           VALUES (?, ?, ?, 'template', ?, ?, ?, 'draft', ?, ?)`
        ).run(id, contentItemId, next, template, aspect, JSON.stringify(props), ts, ts)
      })()
      return mustGet(id)
    },

    /** A new version that renders a Claude-written animation. Props hold animationId and the slot text. */
    createCustom(contentItemId: string, aspect: Aspect, props: { animationId: string; slots: Record<string, string> }): VideoVersion {
      if (!cardStatus(contentItemId)) throw new Error('Content item not found')
      const id = randomUUID()
      const ts = nowIso()
      db.transaction(() => {
        const next = ((db.prepare('SELECT MAX(version) AS v FROM videos WHERE content_item_id = ?').get(contentItemId) as { v: number | null }).v ?? 0) + 1
        db.prepare(
          `INSERT INTO videos (id, content_item_id, version, mode, template, aspect, props, status, created_at, updated_at)
           VALUES (?, ?, ?, 'custom', NULL, ?, ?, 'draft', ?, ?)`
        ).run(id, contentItemId, next, aspect, JSON.stringify(props), ts, ts)
      })()
      return mustGet(id)
    },

    /** Saves edited props. A rendered file stays until the next render replaces it. */
    update(id: string, patch: { aspect?: Aspect; props: Record<string, unknown> }): VideoVersion {
      const v = mustGet(id)
      if (v.status === 'approved') throw new Error('An approved video cannot be changed. Make a new version.')
      if (v.status === 'rendering') throw new Error('Wait for the render to finish, or cancel it, before editing.')
      db.prepare(`UPDATE videos SET props = ?, aspect = ?, status = 'draft', review_at = NULL, updated_at = ? WHERE id = ?`).run(
        JSON.stringify(patch.props),
        patch.aspect ?? v.aspect,
        nowIso(),
        id
      )
      return mustGet(id)
    },

    /** Points a custom version at fixed code while it renders. Never touches an approved version. */
    setAnimation(id: string, props: { animationId: string; slots: Record<string, string> }): VideoVersion {
      const v = mustGet(id)
      if (v.mode !== 'custom') throw new Error('This version is not a custom animation')
      if (v.status === 'approved') throw new Error('An approved video cannot be changed. Make a new version.')
      db.prepare('UPDATE videos SET props = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(props), nowIso(), id)
      return mustGet(id)
    },

    setRendering(id: string, jobId: string): VideoVersion {
      const v = mustGet(id)
      if (v.status === 'approved') throw new Error('An approved video cannot be rendered again. Make a new version.')
      db.prepare(`UPDATE videos SET status = 'rendering', job_id = ?, progress = 0, error = NULL, review_at = NULL, updated_at = ? WHERE id = ?`).run(
        jobId, nowIso(), id
      )
      return mustGet(id)
    },
    setProgress(id: string, progress: number): void {
      db.prepare(`UPDATE videos SET progress = ? WHERE id = ? AND status = 'rendering'`).run(Math.max(0, Math.min(1, progress)), id)
    },
    setReady(id: string, filePath: string, durationS: number | null, sizeBytes: number): VideoVersion {
      db.prepare(
        `UPDATE videos SET status = 'ready', file_path = ?, duration_s = ?, size_bytes = ?, progress = 1, error = NULL, updated_at = ? WHERE id = ?`
      ).run(filePath, durationS, sizeBytes, nowIso(), id)
      return mustGet(id)
    },
    setFailed(id: string, error: string): VideoVersion {
      db.prepare(`UPDATE videos SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status <> 'approved'`).run(error.slice(0, 2000), nowIso(), id)
      return mustGet(id)
    },
    jobOf(id: string): string | null {
      return (db.prepare('SELECT job_id FROM videos WHERE id = ?').get(id) as { job_id: string | null } | undefined)?.job_id ?? null
    },
    /** Renders that were running when the app closed. */
    stuckRendering(): VideoVersion[] {
      return db.prepare<[], Row>(`SELECT * FROM videos WHERE status = 'rendering'`).all().map(toVideo)
    },

    /** Puts a rendered version up for review and moves the card from Editing to Video review. */
    sendForReview(id: string): VideoVersion {
      const v = mustGet(id)
      if (v.status !== 'ready') throw new Error(v.status === 'approved' ? 'This version is already approved.' : 'Render this version before sending it for review.')
      const status = cardStatus(v.contentItemId)
      if (status && !['editing', 'video_review'].includes(status)) {
        throw new Error('Move the card to Editing first. Videos go to review after the script is approved.')
      }
      const ts = nowIso()
      db.transaction(() => {
        db.prepare('UPDATE videos SET review_at = NULL WHERE content_item_id = ?').run(v.contentItemId)
        db.prepare('UPDATE videos SET review_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, id)
        if (status !== 'video_review') {
          db.prepare('UPDATE content_items SET status = ?, board_position = ?, updated_at = ? WHERE id = ?').run('video_review', endOf('video_review'), ts, v.contentItemId)
        }
      })()
      return mustGet(id)
    },
    /** The version that is up for review on a card, if any. */
    inReview(contentItemId: string): VideoVersion | undefined {
      const r = db
        .prepare<[string], Row>(`SELECT * FROM videos WHERE content_item_id = ? AND review_at IS NOT NULL AND status = 'ready' ORDER BY review_at DESC LIMIT 1`)
        .get(contentItemId)
      return r ? toVideo(r) : undefined
    },

    /** Approval records for one version, newest first. */
    approvals(id: string): Approval[] {
      return db
        .prepare<[string], { id: string; entity_type: string; entity_id: string; decision: string; approved_by: string; comments: string | null; created_at: string }>(
          `SELECT * FROM approvals WHERE entity_type = 'video' AND entity_id = ? ORDER BY rowid DESC`
        )
        .all(id)
        .map((a) => ({
          id: a.id,
          entityType: a.entity_type,
          entityId: a.entity_id,
          decision: a.decision,
          approvedBy: a.approved_by,
          comments: a.comments ?? undefined,
          createdAt: a.created_at
        })) as Approval[]
    },

    /**
     * Records the video decision. Called in the same transaction as the card's approval, so an
     * approved card always points at the exact file that was approved.
     */
    recordDecision(id: string, decision: 'approved' | 'changes_requested', by: string, comments?: string | null): VideoVersion {
      const ts = nowIso()
      db.prepare(
        `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at)
         VALUES (?, 'video', ?, ?, ?, ?, ?, ?)`
      ).run(randomUUID(), id, decision, by, comments ?? null, ts, ts)
      if (decision === 'approved') db.prepare(`UPDATE videos SET status = 'approved', updated_at = ? WHERE id = ?`).run(ts, id)
      else db.prepare(`UPDATE videos SET status = 'rejected', review_at = NULL, updated_at = ? WHERE id = ?`).run(ts, id)
      return mustGet(id)
    }
  }
}
export type VideosRepo = ReturnType<typeof createVideosRepo>
