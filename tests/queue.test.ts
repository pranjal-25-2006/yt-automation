import { describe, expect, it } from 'vitest'
import { createJobQueue } from '../src/main/jobs/queue'
import { memDb } from './helpers'

describe('job queue', () => {
  it('runs jobs in order, one at a time, and stores results', async () => {
    const q = createJobQueue(memDb())
    const order: number[] = []
    let active = 0
    let maxActive = 0
    q.register('render', async (p) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 5))
      order.push((p as { n: number }).n)
      active--
      return { ok: (p as { n: number }).n }
    })
    q.start()
    const ids = [1, 2, 3].map((n) => q.enqueue('render', { n }))
    await q.whenIdle()
    expect(order).toEqual([1, 2, 3])
    expect(maxActive).toBe(1)
    expect(q.get(ids[2])).toMatchObject({ status: 'done', result: '{"ok":3}', attempts: 1 })
  })

  it('retries a failing job once, then marks it failed', async () => {
    const q = createJobQueue(memDb(), { maxAttempts: 2 })
    let calls = 0
    q.register('api', async () => {
      calls++
      throw new Error('boom')
    })
    q.start()
    const id = q.enqueue('api')
    await q.whenIdle()
    expect(calls).toBe(2)
    expect(q.get(id)).toMatchObject({ status: 'failed', error: 'boom', attempts: 2 })
  })

  it('fails jobs with no handler and requeues jobs left running by a crash', async () => {
    const db = memDb()
    const q1 = createJobQueue(db)
    const lost = q1.enqueue('unknown')
    db.prepare(`UPDATE jobs SET status='running' WHERE id=?`).run(lost)
    const q2 = createJobQueue(db)
    expect(q2.get(lost)?.status).toBe('queued')
    q2.start()
    await q2.whenIdle()
    expect(q2.get(lost)).toMatchObject({ status: 'failed', error: 'No handler for unknown' })
  })

  it('cancels queued jobs', () => {
    const q = createJobQueue(memDb())
    const id = q.enqueue('render')
    expect(q.cancel(id)).toBe(true)
    expect(q.get(id)?.status).toBe('cancelled')
  })
})
