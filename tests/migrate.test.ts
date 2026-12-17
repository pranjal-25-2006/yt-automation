import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate } from '../src/main/db/migrate'

const TABLES = [
  'settings', 'clients', 'connected_accounts', 'briefs', 'refs', 'competitors', 'research_notes',
  'content_items', 'scripts', 'videos', 'approvals', 'posts', 'posting_connections', 'analytics_snapshots', 'usage_log', 'tasks', 'jobs', 'library_ads', 'pipeline_runs', 'pipeline_items', 'client_styles',
  'dashboard_logins', 'dashboard_removed', 'client_briefs', 'client_decisions', 'dashboard_uploads', 'monthly_reports'
]

const LATEST = Math.max(...MIGRATIONS.map((m) => m.version))

describe('migrations', () => {
  it('upgrades a Phase 1 database and keeps its approvals', () => {
    const db = new Database(':memory:')
    migrate(db, MIGRATIONS.filter((m) => m.version === 1))
    const ts = '2026-12-17T00:00:00.000Z'
    db.prepare(`INSERT INTO clients (id, name, created_at, updated_at) VALUES ('c1', 'A', ?, ?)`).run(ts, ts)
    db.prepare(`INSERT INTO content_items (id, client_id, title, created_at, updated_at) VALUES ('i1', 'c1', 'x', ?, ?)`).run(ts, ts)
    db.prepare(`INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at)
      VALUES ('a1', 'content_item', 'i1', 'approved', 'P', ?, ?)`).run(ts, ts)
    expect(migrate(db)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    expect(db.prepare('SELECT decision FROM approvals WHERE id = ?').get('a1')).toEqual({ decision: 'approved' })
    // The gate still works after the table rebuild.
    db.prepare(`UPDATE content_items SET status='approved' WHERE id='i1'`).run()
    expect(() => db.prepare(`INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at)
      VALUES ('a2', 'content_item', 'i1', 'nope', 'P', ?, ?)`).run(ts, ts)).toThrow()
  })

  it('creates every table on a fresh database and sets user_version', () => {
    const db = new Database(':memory:')
    expect(migrate(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of TABLES) expect(names).toContain(t)
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST)
  })

  it('is idempotent', () => {
    const db = new Database(':memory:')
    migrate(db)
    expect(migrate(db)).toEqual([])
  })

  it('applies later migrations in order', () => {
    const db = new Database(':memory:')
    migrate(db)
    const applied = migrate(db, [...MIGRATIONS, { version: LATEST + 1, name: 'x', sql: 'ALTER TABLE tasks ADD COLUMN extra TEXT;' }])
    expect(applied).toEqual([LATEST + 1])
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST + 1)
  })

  it('rolls back a failing migration', () => {
    const db = new Database(':memory:')
    migrate(db)
    expect(() => migrate(db, [...MIGRATIONS, { version: LATEST + 1, name: 'bad', sql: 'CREATE TABLE ok (a); SELEC nope;' }])).toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='ok'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version', () => {
    const db = new Database(':memory:')
    db.pragma('user_version = 99')
    expect(() => migrate(db)).toThrow(/Update the app/)
  })
})
