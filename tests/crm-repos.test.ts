import { beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { approvedVideo, memDb, repos } from './helpers'

let db: Database.Database
let r: ReturnType<typeof repos>
let clientId: string

beforeEach(() => {
  db = memDb()
  r = repos(db)
  clientId = r.clients.create({ name: 'Wedding Surat', language: 'hinglish' }).id
})

describe('briefs', () => {
  it('creates, sorts by deadline, updates and deletes', () => {
    r.briefs.create({ clientId, goal: 'No deadline' })
    const b = r.briefs.create({ clientId, goal: 'Diwali launch', platform: 'instagram', deadline: '2026-12-20', cta: 'DM to order' })
    expect(r.briefs.list(clientId).map((x) => x.goal)).toEqual(['Diwali launch', 'No deadline'])
    const u = r.briefs.update(b.id, { clientId, goal: 'Wedding season', deadline: '2026-12-22' })
    expect(u).toMatchObject({ goal: 'Wedding season', deadline: '2026-12-22', cta: undefined })
    r.briefs.remove(b.id)
    expect(r.briefs.list(clientId)).toHaveLength(1)
  })
  it('rejects bad dates and moving to another client', () => {
    expect(() => r.briefs.create({ clientId, goal: 'x', deadline: '20/12/2026' })).toThrow()
    const b = r.briefs.create({ clientId, goal: 'x' })
    const other = r.clients.create({ name: 'O' }).id
    expect(() => r.briefs.update(b.id, { clientId: other, goal: 'x' })).toThrow(/another client/)
  })
})

describe('references', () => {
  it('keeps only http(s) links', () => {
    expect(r.refs.addUrl({ clientId, url: 'https://www.instagram.com/reel/abc/', tags: ['hook', ' '] }).tags).toEqual(['hook'])
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'not a link']) {
      expect(() => r.refs.addUrl({ clientId, url: bad })).toThrow()
    }
  })
  it('hides the stored path from the renderer object', () => {
    const f = r.refs.addFile(clientId, '/data/media/c/refs/123e4567-e89b-12d3-a456-426614174000-moodboard.png', { notes: 'Colours' })
    expect(f.fileName).toBe('moodboard.png')
    expect(JSON.stringify(f)).not.toContain('/data/media')
    expect(r.refs.location(f.id)?.filePath).toContain('/data/media')
    expect(r.refs.remove(f.id)).toContain('moodboard.png')
  })
})

describe('competitors', () => {
  it('stores handles without @ and needs a name', () => {
    const c = r.competitors.create({ clientId, name: 'Kalki', handles: ['@kalkifashion', ''], adLibrary: '123456' })
    expect(c.handles).toEqual(['kalkifashion'])
    expect(() => r.competitors.create({ clientId, name: '' })).toThrow(/Name is required/)
    r.competitors.update(c.id, { clientId, name: 'Kalki Fashion', notes: 'Runs lots of carousel ads' })
    expect(r.competitors.list(clientId)[0]).toMatchObject({ name: 'Kalki Fashion', handles: [] })
  })
})

describe('tasks', () => {
  it('links to a client, content item or brief and works out the client', () => {
    const item = r.content.create({ clientId, title: 'Reel 1' })
    const brief = r.briefs.create({ clientId, goal: 'Launch' })
    r.tasks.create({ title: 'Call client', linkedType: 'client', linkedId: clientId, dueDate: '2026-12-19' })
    r.tasks.create({ title: 'Get photos', linkedType: 'content_item', linkedId: item.id })
    r.tasks.create({ title: 'Confirm budget', linkedType: 'brief', linkedId: brief.id })
    r.tasks.create({ title: 'Personal errand' })
    const mine = r.tasks.list({ clientId })
    expect(mine.map((t) => t.title).sort()).toEqual(['Call client', 'Confirm budget', 'Get photos'])
    expect(mine.find((t) => t.title === 'Get photos')).toMatchObject({ clientName: 'Wedding Surat', linkedTitle: 'Reel 1' })
    expect(r.tasks.list()).toHaveLength(4)
  })
  it('sorts open tasks by due date with done last', () => {
    const a = r.tasks.create({ title: 'later', dueDate: '2026-12-30' })
    r.tasks.create({ title: 'soon', dueDate: '2026-12-18' })
    r.tasks.create({ title: 'undated' })
    r.tasks.setStatus(a.id, 'done')
    expect(r.tasks.list().map((t) => t.title)).toEqual(['soon', 'undated', 'later'])
    expect(r.tasks.list({ status: 'done' }).map((t) => t.title)).toEqual(['later'])
  })
  it('refuses links to missing items and half links', () => {
    expect(() => r.tasks.create({ title: 'x', linkedType: 'brief', linkedId: crypto.randomUUID() })).toThrow(/no longer exists/)
    expect(() => r.tasks.create({ title: 'x', linkedType: 'brief' })).toThrow(/both/)
  })
  it('keeps a task but drops its link when the linked card is deleted', () => {
    const item = r.content.create({ clientId, title: 'Reel 1' })
    const t = r.tasks.create({ title: 'Get photos', linkedType: 'content_item', linkedId: item.id })
    r.content.remove(item.id)
    expect(r.tasks.get(t.id)).toMatchObject({ title: 'Get photos', linkedType: undefined, linkedId: undefined })
  })
})

describe('calendar', () => {
  it('collects briefs, content, tasks and posts in range for one client or all', () => {
    const other = r.clients.create({ name: 'Other' }).id
    r.briefs.create({ clientId, goal: 'Launch', deadline: '2026-12-20' })
    r.briefs.create({ clientId: other, goal: 'Other launch', deadline: '2026-12-21' })
    r.briefs.create({ clientId, goal: 'Out of range', deadline: '2027-01-05' })
    const item = r.content.create({ clientId, title: 'Reel 1', dueDate: '2026-12-18' })
    r.tasks.create({ title: 'Call', linkedType: 'client', linkedId: clientId, dueDate: '2026-12-19' })
    r.tasks.create({ title: 'Unlinked', dueDate: '2026-12-19' })
    r.content.move({ id: item.id, status: 'video_review', index: 0 })
    r.content.approve({ id: item.id, approvedBy: 'P' })
    const at = new Date(2026, 11, 22, 19, 0).toISOString() // 7 PM local
    db.prepare(`INSERT INTO posts (id, content_item_id, video_id, status, scheduled_at, created_at, updated_at) VALUES ('p1', ?, ?, 'scheduled', ?, ?, ?)`)
      .run(item.id, approvedVideo(db, item.id), at, at, at)

    const all = r.calendar.range({ from: '2026-12-01', to: '2026-12-31' })
    expect(all.map((e) => `${e.date} ${e.kind} ${e.title}`)).toEqual([
      '2026-12-18 content_due Reel 1',
      '2026-12-19 task_due Call',
      '2026-12-19 task_due Unlinked',
      '2026-12-20 brief_deadline Launch',
      '2026-12-21 brief_deadline Other launch',
      '2026-12-22 post Reel 1'
    ])
    const one = r.calendar.range({ from: '2026-12-01', to: '2026-12-31', clientId })
    expect(one.map((e) => e.title)).not.toContain('Other launch')
    expect(one.map((e) => e.title)).not.toContain('Unlinked')
    expect(() => r.calendar.range({ from: '2026-12-31', to: '2026-12-01' })).toThrow()
  })
  it('hides archived clients from the all-clients view', () => {
    r.briefs.create({ clientId, goal: 'Launch', deadline: '2026-12-20' })
    r.clients.archive(clientId)
    expect(r.calendar.range({ from: '2026-12-01', to: '2026-12-31' })).toEqual([])
  })
  it('summarises a client', () => {
    const a = r.content.create({ clientId, title: 'a' })
    r.content.create({ clientId, title: 'b' })
    r.content.move({ id: a.id, status: 'editing', index: 0 })
    r.tasks.create({ title: 't', linkedType: 'content_item', linkedId: a.id })
    r.competitors.create({ clientId, name: 'Kalki' })
    expect(r.calendar.summary(clientId)).toEqual({
      stageCounts: { idea: 1, editing: 1 }, openTasks: 1, briefs: 0, refs: 0, competitors: 1
    })
  })
})
