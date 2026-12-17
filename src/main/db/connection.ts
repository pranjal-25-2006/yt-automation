import Database from 'better-sqlite3'
import { migrate } from './migrate'

/** Opens (and migrates) the app database. Pass ':memory:' in tests. */
export function openDatabase(file: string): Database.Database {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  migrate(db)
  return db
}

export const nowIso = (): string => new Date().toISOString()
