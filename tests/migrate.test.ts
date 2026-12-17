import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate } from '../src/main/db/migrate'

const TABLES = [
  'settings', 'clients', 'connected_accounts', 'briefs', 'refs', 'competitors', 'research_notes',
  'content_items', 'scripts', 'videos', 'approvals', 'posts', 'analytics_snapshots', 'usage_log', 'tasks', 'jobs'
]

describe('migrations', () => {
  it('creates every table on a fresh database and sets user_version', () => {
    const db = new Database(':memory:')
    expect(migrate(db)).toEqual([1])
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    for (const t of TABLES) expect(names).toContain(t)
    expect(db.pragma('user_version', { simple: true })).toBe(1)
  })

  it('is idempotent', () => {
    const db = new Database(':memory:')
    migrate(db)
    expect(migrate(db)).toEqual([])
  })

  it('applies later migrations in order', () => {
    const db = new Database(':memory:')
    migrate(db)
    const applied = migrate(db, [...MIGRATIONS, { version: 2, name: 'x', sql: 'ALTER TABLE tasks ADD COLUMN extra TEXT;' }])
    expect(applied).toEqual([2])
    expect(db.pragma('user_version', { simple: true })).toBe(2)
  })

  it('rolls back a failing migration', () => {
    const db = new Database(':memory:')
    migrate(db)
    expect(() => migrate(db, [...MIGRATIONS, { version: 2, name: 'bad', sql: 'CREATE TABLE ok (a); SELEC nope;' }])).toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(1)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='ok'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version', () => {
    const db = new Database(':memory:')
    db.pragma('user_version = 99')
    expect(() => migrate(db)).toThrow(/Update the app/)
  })
})
