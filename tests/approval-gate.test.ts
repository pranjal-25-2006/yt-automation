import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { approvedVideo, memDb } from './helpers'

const ts = '2026-12-17T00:00:00.000Z'
let db: Database.Database
let clientId: string
let itemId: string

const setStatus = (status: string) =>
  db.prepare('UPDATE content_items SET status=? WHERE id=?').run(status, itemId)
const approve = () =>
  db
    .prepare(
      `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at)
       VALUES (?, 'content_item', ?, 'approved', 'Pranjal', ?, ?)`
    )
    .run(randomUUID(), itemId, ts, ts)
const insertPost = (status: string, videoId: string | null = null) =>
  db
    .prepare(`INSERT INTO posts (id, content_item_id, video_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), itemId, videoId, status, ts, ts)

beforeEach(() => {
  db = memDb()
  clientId = randomUUID()
  itemId = randomUUID()
  db.prepare(`INSERT INTO clients (id, name, created_at, updated_at) VALUES (?, 'Test', ?, ?)`).run(clientId, ts, ts)
  db.prepare(`INSERT INTO content_items (id, client_id, title, created_at, updated_at) VALUES (?, ?, 'Reel', ?, ?)`).run(
    itemId, clientId, ts, ts
  )
})

describe('approval gate (database level)', () => {
  it('blocks scheduling a post for an unapproved item', () => {
    setStatus('video_review')
    expect(() => insertPost('scheduled')).toThrow(/APPROVAL_REQUIRED/)
    expect(() => insertPost('published')).toThrow(/APPROVAL_REQUIRED/)
  })

  it('allows drafts for any item', () => {
    expect(() => insertPost('draft')).not.toThrow()
  })

  it('blocks moving a draft post to scheduled before approval', () => {
    insertPost('draft')
    expect(() => db.prepare(`UPDATE posts SET status='scheduled'`).run()).toThrow(/APPROVAL_REQUIRED/)
  })

  it('blocks marking an item approved without an approval record', () => {
    expect(() => setStatus('approved')).toThrow(/APPROVAL_REQUIRED/)
  })

  it('blocks creating an item that is already approved', () => {
    expect(() =>
      db
        .prepare(`INSERT INTO content_items (id, client_id, title, status, created_at, updated_at) VALUES (?, ?, 'x', 'approved', ?, ?)`)
        .run(randomUUID(), clientId, ts, ts)
    ).toThrow(/APPROVAL_REQUIRED/)
  })

  it('allows scheduling once the card and an approved video version are recorded', () => {
    approve()
    setStatus('approved')
    // Card approval alone is not enough: the post must point at an approved video of this card.
    expect(() => insertPost('scheduled')).toThrow(/APPROVAL_REQUIRED/)
    const video = approvedVideo(db, itemId)
    expect(() => insertPost('scheduled', video)).not.toThrow()
  })

  it('does not accept a changes_requested record as approval', () => {
    db.prepare(
      `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at)
       VALUES (?, 'content_item', ?, 'changes_requested', 'Pranjal', ?, ?)`
    ).run(randomUUID(), itemId, ts, ts)
    expect(() => setStatus('approved')).toThrow(/APPROVAL_REQUIRED/)
  })

  it('enforces foreign keys', () => {
    expect(() =>
      db.prepare(`INSERT INTO briefs (id, client_id, created_at, updated_at) VALUES (?, 'missing', ?, ?)`).run(randomUUID(), ts, ts)
    ).toThrow(/FOREIGN KEY/)
  })
})
