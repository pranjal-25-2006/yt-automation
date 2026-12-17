import type Database from 'better-sqlite3'
import m0001 from './migrations/0001_init.sql?raw'
import m0002 from './migrations/0002_crm.sql?raw'
import m0003 from './migrations/0003_scripts_ai.sql?raw'
import m0004 from './migrations/0004_video.sql?raw'
import m0005 from './migrations/0005_research.sql?raw'
import m0006 from './migrations/0006_posting.sql?raw'
import m0007 from './migrations/0007_pipeline.sql?raw'
import m0008 from './migrations/0008_analytics.sql?raw'
import m0009 from './migrations/0009_animations.sql?raw'

export interface Migration {
  version: number
  name: string
  sql: string
}

/** Ordered list. Add new files here; never edit a migration that has shipped. */
export const MIGRATIONS: Migration[] = [
  { version: 1, name: '0001_init', sql: m0001 },
  { version: 2, name: '0002_crm', sql: m0002 },
  { version: 3, name: '0003_scripts_ai', sql: m0003 },
  { version: 4, name: '0004_video', sql: m0004 },
  { version: 5, name: '0005_research', sql: m0005 },
  { version: 6, name: '0006_posting', sql: m0006 },
  { version: 7, name: '0007_pipeline', sql: m0007 },
  { version: 8, name: '0008_analytics', sql: m0008 },
  { version: 9, name: '0009_animations', sql: m0009 }
]

/**
 * Applies pending migrations in one transaction each, tracked with PRAGMA user_version.
 * Returns the versions that were applied.
 */
export function migrate(db: Database.Database, migrations: Migration[] = MIGRATIONS): number[] {
  const current = db.pragma('user_version', { simple: true }) as number
  const latest = Math.max(0, ...migrations.map((m) => m.version))
  if (current > latest) {
    throw new Error(
      `Database is version ${current} but this app only knows up to ${latest}. Update the app before opening this data.`
    )
  }
  const applied: number[] = []
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (m.version <= current) continue
    db.transaction(() => {
      db.exec(m.sql)
      db.pragma(`user_version = ${m.version}`)
    })()
    applied.push(m.version)
  }
  return applied
}
