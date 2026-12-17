import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { RunSource, RunStatus } from '@shared/runs'
import type { TemplateId } from '@shared/templates'
import { nowIso } from '../connection'

interface RunRow {
  id: string
  client_id: string
  prompt: string
  count: number
  template: string | null
  duration_s: number
  source: RunSource
  status: RunStatus
  step: string | null
  error: string | null
  retry_at: string | null
  created_at: string
  updated_at: string
}

export interface RunRecord {
  id: string
  clientId: string
  prompt: string
  count: number
  template: TemplateId | null
  durationS: number
  source: RunSource
  status: RunStatus
  step: string | null
  error: string | null
  retryAt: string | null
  createdAt: string
  updatedAt: string
}

export interface RunItemRecord {
  runId: string
  contentItemId: string
  template: TemplateId
  position: number
  note: string | null
}

const toRun = (r: RunRow): RunRecord => ({
  id: r.id,
  clientId: r.client_id,
  prompt: r.prompt,
  count: r.count,
  template: (r.template as TemplateId | null) ?? null,
  durationS: r.duration_s,
  source: r.source,
  status: r.status,
  step: r.step,
  error: r.error,
  retryAt: r.retry_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

/** Runs that still have work or wait on something. */
export const OPEN_STATUSES: RunStatus[] = ['queued', 'running', 'waiting_review', 'waiting_limit']

export function createPipelineRepo(db: Database.Database) {
  const get = (id: string): RunRecord | undefined => {
    const r = db.prepare<[string], RunRow>('SELECT * FROM pipeline_runs WHERE id = ?').get(id)
    return r ? toRun(r) : undefined
  }
  return {
    create(input: { clientId: string; prompt: string; count: number; template: TemplateId | null; durationS: number; source: RunSource }): RunRecord {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO pipeline_runs (id, client_id, prompt, count, template, duration_s, source, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`
      ).run(id, input.clientId, input.prompt, input.count, input.template, input.durationS, input.source, ts, ts)
      return get(id)!
    },
    get,
    mustGet(id: string): RunRecord {
      const r = get(id)
      if (!r) throw new Error('Pipeline run not found')
      return r
    },
    list(clientId: string, limit = 20): RunRecord[] {
      return db
        .prepare<[string, number], RunRow>('SELECT * FROM pipeline_runs WHERE client_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(clientId, limit)
        .map(toRun)
    },
    open(): RunRecord[] {
      return db
        .prepare<[], RunRow>(`SELECT * FROM pipeline_runs WHERE status IN (${OPEN_STATUSES.map(() => '?').join(',')}) ORDER BY created_at`)
        .all(...(OPEN_STATUSES as unknown as []))
        .map(toRun)
    },
    setStatus(id: string, patch: { status: RunStatus; step?: string | null; error?: string | null; retryAt?: string | null }): RunRecord {
      db.prepare('UPDATE pipeline_runs SET status = ?, step = ?, error = ?, retry_at = ?, updated_at = ? WHERE id = ?').run(
        patch.status,
        patch.step ?? null,
        patch.error ?? null,
        patch.retryAt ?? null,
        nowIso(),
        id
      )
      return get(id)!
    },
    setStep(id: string, step: string): void {
      db.prepare('UPDATE pipeline_runs SET step = ?, updated_at = ? WHERE id = ?').run(step, nowIso(), id)
    },
    addItem(runId: string, contentItemId: string, template: TemplateId, position: number): void {
      db.prepare('INSERT INTO pipeline_items (run_id, content_item_id, template, position) VALUES (?, ?, ?, ?)').run(runId, contentItemId, template, position)
    },
    items(runId: string): RunItemRecord[] {
      return (
        db.prepare('SELECT * FROM pipeline_items WHERE run_id = ? ORDER BY position').all(runId) as Array<{
          run_id: string
          content_item_id: string
          template: string
          position: number
          note: string | null
        }>
      ).map((r) => ({ runId: r.run_id, contentItemId: r.content_item_id, template: r.template as TemplateId, position: r.position, note: r.note }))
    },
    setNote(runId: string, contentItemId: string, note: string | null): void {
      db.prepare('UPDATE pipeline_items SET note = ? WHERE run_id = ? AND content_item_id = ?').run(note, runId, contentItemId)
    },
    /** The open run a card belongs to, if any. */
    runOfCard(contentItemId: string): string | undefined {
      const r = db
        .prepare(
          `SELECT r.id FROM pipeline_items i JOIN pipeline_runs r ON r.id = i.run_id
           WHERE i.content_item_id = ? ORDER BY r.created_at DESC LIMIT 1`
        )
        .get(contentItemId) as { id: string } | undefined
      return r?.id
    }
  }
}
export type PipelineRepo = ReturnType<typeof createPipelineRepo>
