import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { approvedVideo, memDb, repos } from './helpers'

let db: Database.Database
let r: ReturnType<typeof repos>
let clientId: string

const item = (title = 'Lehenga reel') => r.content.create({ clientId, title })
const toReview = (id: string) => r.content.move({ id, status: 'video_review', index: 0 })
const statusOf = (id: string) => r.content.get(id)!.status

beforeEach(() => {
  db = memDb()
  r = repos(db)
  clientId = r.clients.create({ name: 'Wedding Surat' }).id
})

describe('content pipeline', () => {
  it('creates cards in Idea at the bottom of the column', () => {
    const a = item('a')
    const b = item('b')
    expect(a.status).toBe('idea')
    expect(b.boardPosition).toBeGreaterThan(a.boardPosition)
    expect(a.clientName).toBe('Wedding Surat')
  })

  it('moves freely between working stages and reorders within a column', () => {
    const a = item('a')
    const b = item('b')
    const c = item('c')
    r.content.move({ id: c.id, status: 'idea', index: 0 })
    expect(r.content.list({ clientId }).filter((x) => x.status === 'idea').map((x) => x.title)).toEqual(['c', 'a', 'b'])
    r.content.move({ id: a.id, status: 'editing', index: 5 })
    expect(statusOf(a.id)).toBe('editing')
    r.content.move({ id: a.id, status: 'scripting', index: 0 })
    expect(statusOf(a.id)).toBe('scripting')
    expect(statusOf(b.id)).toBe('idea')
  })

  it('refuses dragging into Approved or the posting stages', () => {
    const a = item()
    toReview(a.id)
    expect(() => r.content.move({ id: a.id, status: 'approved', index: 0 })).toThrow(/Use Approve/)
    for (const s of ['scheduled', 'published', 'reported'] as const) {
      expect(() => r.content.move({ id: a.id, status: s, index: 0 })).toThrow(/posting step/)
    }
    expect(statusOf(a.id)).toBe('video_review')
  })

  it('approves only from Video review and records who approved', () => {
    const a = item()
    expect(() => r.content.approve({ id: a.id, approvedBy: 'Pranjal' })).toThrow(/Only cards in Video review/)
    toReview(a.id)
    expect(() => r.content.approve({ id: a.id, approvedBy: '  ' })).toThrow()
    const done = r.content.approve({ id: a.id, approvedBy: 'Pranjal', comments: 'Looks good' })
    expect(done.status).toBe('approved')
    const hist = r.content.approvals(a.id)
    expect(hist).toHaveLength(1)
    expect(hist[0]).toMatchObject({ decision: 'approved', approvedBy: 'Pranjal', comments: 'Looks good' })
  })

  it('request changes sends the card back a stage and needs a comment', () => {
    const a = item()
    r.content.move({ id: a.id, status: 'script_review', index: 0 })
    expect(() => r.content.requestChanges({ id: a.id, approvedBy: 'P', comments: '' })).toThrow(/what needs to change/)
    expect(r.content.requestChanges({ id: a.id, approvedBy: 'P', comments: 'Shorter hook' }).status).toBe('scripting')
    toReview(a.id)
    expect(r.content.requestChanges({ id: a.id, approvedBy: 'P', comments: 'Music too loud' }).status).toBe('editing')
    expect(() => r.content.requestChanges({ id: a.id, approvedBy: 'P', comments: 'x' })).toThrow(/can be requested from/)
  })

  it('voids the approval when an approved card is moved back, so it must be approved again', () => {
    const a = item()
    toReview(a.id)
    r.content.approve({ id: a.id, approvedBy: 'Pranjal' })
    toReview(a.id)
    expect(r.content.approvals(a.id)[0]).toMatchObject({ decision: 'reopened', approvedBy: 'system' })
    // Even raw SQL can't skip the fresh approval now.
    expect(() => db.prepare(`UPDATE content_items SET status='approved' WHERE id=?`).run(a.id)).toThrow(/APPROVAL_REQUIRED/)
    r.content.approve({ id: a.id, approvedBy: 'Pranjal' })
    expect(statusOf(a.id)).toBe('approved')
    expect(r.content.approvals(a.id).map((x) => x.decision)).toEqual(['approved', 'reopened', 'approved'])
  })

  it('request changes on an approved card does not add a second reopen record', () => {
    const a = item()
    toReview(a.id)
    r.content.approve({ id: a.id, approvedBy: 'P' })
    expect(r.content.requestChanges({ id: a.id, approvedBy: 'Client', comments: 'Change colour' }).status).toBe('editing')
    expect(r.content.approvals(a.id).map((x) => x.decision)).toEqual(['changes_requested', 'approved'])
  })

  it('keeps the post gate: no scheduled post until approved', () => {
    const a = item()
    const ts = new Date().toISOString()
    let video: string | null = null
    const post = () =>
      db.prepare(`INSERT INTO posts (id, content_item_id, video_id, status, scheduled_at, created_at, updated_at) VALUES (?, ?, ?, 'scheduled', ?, ?, ?)`)
        .run(crypto.randomUUID(), a.id, video, ts, ts, ts)
    toReview(a.id)
    expect(post).toThrow(/APPROVAL_REQUIRED/)
    r.content.approve({ id: a.id, approvedBy: 'P' })
    expect(post).toThrow(/APPROVAL_REQUIRED/)
    video = approvedVideo(db, a.id)
    expect(post).not.toThrow()
  })

  it('only deletes cards before approval', () => {
    const a = item()
    const b = item()
    r.content.remove(a.id)
    expect(r.content.get(a.id)).toBeUndefined()
    toReview(b.id)
    r.content.approve({ id: b.id, approvedBy: 'P' })
    expect(() => r.content.remove(b.id)).toThrow(/cannot be deleted/)
  })

  it('checks the brief belongs to the same client and blocks archived clients', () => {
    const other = r.clients.create({ name: 'Other' }).id
    const brief = r.briefs.create({ clientId: other, goal: 'Launch' })
    expect(() => r.content.create({ clientId, title: 'x', briefId: brief.id })).toThrow(/another client/)
    r.clients.archive(clientId)
    expect(() => item()).toThrow(/archived/)
  })

  it('edits details without touching the stage', () => {
    const a = item()
    toReview(a.id)
    const u = r.content.update(a.id, { clientId, title: 'New title', hook: 'Shoot costs ₹2 lakh?', dueDate: '2026-12-24' })
    expect(u).toMatchObject({ title: 'New title', status: 'video_review', dueDate: '2026-12-24' })
  })
})
