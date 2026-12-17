import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { competitorInputSchema, type Competitor, type CompetitorInput } from '@shared/crm'
import { nowIso } from '../connection'
import { cleanList, nul, opt, parseList } from './util'

interface Row {
  id: string
  client_id: string
  name: string
  handles: string
  ad_library: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

const toCompetitor = (r: Row): Competitor => ({
  id: r.id,
  clientId: r.client_id,
  name: r.name,
  handles: parseList(r.handles),
  adLibrary: opt(r.ad_library),
  notes: opt(r.notes),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

function params(input: CompetitorInput) {
  const c = competitorInputSchema.parse(input)
  return {
    client_id: c.clientId,
    name: c.name,
    handles: cleanList(c.handles.map((h) => h.replace(/^@+/, ''))),
    ad_library: nul(c.adLibrary),
    notes: nul(c.notes)
  }
}

/** Competitors are notes the user writes. Nothing here fetches or scrapes their accounts. */
export function createCompetitorsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM competitors WHERE id = ?')
  return {
    list(clientId: string): Competitor[] {
      return db
        .prepare<[string], Row>('SELECT * FROM competitors WHERE client_id = ? ORDER BY name COLLATE NOCASE')
        .all(clientId)
        .map(toCompetitor)
    },
    get(id: string): Competitor | undefined {
      const r = getStmt.get(id)
      return r ? toCompetitor(r) : undefined
    },
    create(input: CompetitorInput): Competitor {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO competitors (id, client_id, name, handles, ad_library, notes, created_at, updated_at)
         VALUES (@id, @client_id, @name, @handles, @ad_library, @notes, @ts, @ts)`
      ).run({ ...params(input), id, ts })
      return this.get(id)!
    },
    update(id: string, input: CompetitorInput): Competitor {
      const p = params(input)
      const existing = this.get(id)
      if (!existing) throw new Error('Competitor not found')
      if (existing.clientId !== p.client_id) throw new Error('A competitor cannot move to another client')
      db.prepare(
        `UPDATE competitors SET name=@name, handles=@handles, ad_library=@ad_library, notes=@notes, updated_at=@ts
         WHERE id=@id`
      ).run({ ...p, id, ts: nowIso() })
      return this.get(id)!
    },
    remove(id: string): void {
      if (db.prepare('DELETE FROM competitors WHERE id = ?').run(id).changes === 0) throw new Error('Competitor not found')
    }
  }
}
export type CompetitorsRepo = ReturnType<typeof createCompetitorsRepo>
