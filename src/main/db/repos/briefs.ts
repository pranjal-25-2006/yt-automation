import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { briefInputSchema, type Brief, type BriefInput } from '@shared/crm'
import { nowIso } from '../connection'
import { nul, opt } from './util'

interface Row {
  id: string
  client_id: string
  goal: string
  platform: string
  format: string | null
  deadline: string | null
  key_message: string | null
  cta: string | null
  created_at: string
  updated_at: string
}

const toBrief = (r: Row): Brief => ({
  id: r.id,
  clientId: r.client_id,
  goal: r.goal,
  platform: r.platform as Brief['platform'],
  format: opt(r.format),
  deadline: opt(r.deadline),
  keyMessage: opt(r.key_message),
  cta: opt(r.cta),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

function params(input: BriefInput) {
  const b = briefInputSchema.parse(input)
  return {
    client_id: b.clientId,
    goal: b.goal,
    platform: b.platform,
    format: nul(b.format),
    deadline: nul(b.deadline),
    key_message: nul(b.keyMessage),
    cta: nul(b.cta)
  }
}

export function createBriefsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM briefs WHERE id = ?')
  return {
    list(clientId: string): Brief[] {
      return db
        .prepare<[string], Row>(
          'SELECT * FROM briefs WHERE client_id = ? ORDER BY deadline IS NULL, deadline, created_at DESC'
        )
        .all(clientId)
        .map(toBrief)
    },
    get(id: string): Brief | undefined {
      const r = getStmt.get(id)
      return r ? toBrief(r) : undefined
    },
    create(input: BriefInput): Brief {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO briefs (id, client_id, goal, platform, format, deadline, key_message, cta, created_at, updated_at)
         VALUES (@id, @client_id, @goal, @platform, @format, @deadline, @key_message, @cta, @ts, @ts)`
      ).run({ ...params(input), id, ts })
      return this.get(id)!
    },
    update(id: string, input: BriefInput): Brief {
      const p = params(input)
      const existing = this.get(id)
      if (!existing) throw new Error('Brief not found')
      if (existing.clientId !== p.client_id) throw new Error('A brief cannot move to another client')
      db.prepare(
        `UPDATE briefs SET goal=@goal, platform=@platform, format=@format, deadline=@deadline,
           key_message=@key_message, cta=@cta, updated_at=@ts WHERE id=@id`
      ).run({ ...p, id, ts: nowIso() })
      return this.get(id)!
    },
    remove(id: string): void {
      if (db.prepare('DELETE FROM briefs WHERE id = ?').run(id).changes === 0) throw new Error('Brief not found')
    }
  }
}
export type BriefsRepo = ReturnType<typeof createBriefsRepo>
