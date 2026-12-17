import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { nowIso } from '../db/connection'

export type JobHandler = (payload: unknown) => Promise<unknown>

export interface JobRow {
  id: string
  type: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  payload: string
  result: string | null
  error: string | null
  attempts: number
}

/**
 * Small persistent job queue for renders and API calls. Jobs live in SQLite, so a
 * crash or restart does not lose them. Runs one job at a time by default, which keeps
 * CPU renders from fighting on an 8 GB laptop.
 */
export function createJobQueue(db: Database.Database, opts: { concurrency?: number; maxAttempts?: number } = {}) {
  const handlers = new Map<string, JobHandler>()
  const concurrency = opts.concurrency ?? 1
  const maxAttempts = opts.maxAttempts ?? 2
  let running = 0
  let stopped = false
  const idle: Array<() => void> = []

  const nextQueued = db.prepare<[], JobRow>(
    `SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1`
  )
  const setStatus = db.prepare(
    `UPDATE jobs SET status=@status, result=@result, error=@error, attempts=@attempts, updated_at=@ts WHERE id=@id`
  )

  // Jobs left 'running' by a crash go back in the queue.
  db.prepare(`UPDATE jobs SET status='queued', updated_at=? WHERE status='running'`).run(nowIso())

  const pump = (): void => {
    if (stopped) return
    while (running < concurrency) {
      const job = nextQueued.get()
      if (!job) break
      const handler = handlers.get(job.type)
      const attempts = job.attempts + 1
      if (!handler) {
        setStatus.run({ id: job.id, status: 'failed', result: null, error: `No handler for ${job.type}`, attempts, ts: nowIso() })
        continue
      }
      setStatus.run({ id: job.id, status: 'running', result: null, error: null, attempts, ts: nowIso() })
      running++
      handler(JSON.parse(job.payload))
        .then((result) => {
          setStatus.run({ id: job.id, status: 'done', result: JSON.stringify(result ?? null), error: null, attempts, ts: nowIso() })
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          const status = attempts < maxAttempts ? 'queued' : 'failed'
          setStatus.run({ id: job.id, status, result: null, error: msg, attempts, ts: nowIso() })
        })
        .finally(() => {
          running--
          pump()
          if (running === 0 && !nextQueued.get()) idle.splice(0).forEach((r) => r())
        })
    }
    if (running === 0 && !nextQueued.get()) idle.splice(0).forEach((r) => r())
  }

  return {
    register(type: string, handler: JobHandler): void {
      handlers.set(type, handler)
    },
    enqueue(type: string, payload: unknown = {}): string {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(`INSERT INTO jobs (id, type, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(
        id,
        type,
        JSON.stringify(payload),
        ts,
        ts
      )
      queueMicrotask(pump)
      return id
    },
    get(id: string): JobRow | undefined {
      return db.prepare<[string], JobRow>('SELECT * FROM jobs WHERE id = ?').get(id)
    },
    cancel(id: string): boolean {
      return db.prepare(`UPDATE jobs SET status='cancelled', updated_at=? WHERE id=? AND status='queued'`).run(nowIso(), id).changes > 0
    },
    start(): void {
      stopped = false
      pump()
    },
    stop(): void {
      stopped = true
    },
    /** Resolves when nothing is queued or running. */
    whenIdle(): Promise<void> {
      return new Promise((resolve) => {
        idle.push(resolve)
        queueMicrotask(pump)
      })
    }
  }
}

export type JobQueue = ReturnType<typeof createJobQueue>
