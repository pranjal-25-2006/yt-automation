import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { clientInputSchema, type Client, type ClientInput } from '@shared/schemas'
import { nowIso } from '../connection'

interface ClientRow {
  id: string
  name: string
  industry: string | null
  city: string | null
  language: string
  brand_colors: string
  fonts: string
  logo_path: string | null
  voice_notes: string | null
  dos: string
  donts: string
  target_audience: string | null
  offers: string | null
  monthly_budget_inr: number | null
  archived_at: string | null
  created_at: string
  updated_at: string
}

const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v)

function toClient(r: ClientRow): Client {
  return {
    id: r.id,
    name: r.name,
    industry: opt(r.industry),
    city: opt(r.city),
    language: r.language as Client['language'],
    brandColors: JSON.parse(r.brand_colors),
    fonts: JSON.parse(r.fonts),
    logoPath: opt(r.logo_path),
    voiceNotes: opt(r.voice_notes),
    dos: JSON.parse(r.dos),
    donts: JSON.parse(r.donts),
    targetAudience: opt(r.target_audience),
    offers: opt(r.offers),
    monthlyBudgetInr: opt(r.monthly_budget_inr),
    archivedAt: r.archived_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function toParams(input: ClientInput) {
  const c = clientInputSchema.parse(input)
  return {
    name: c.name,
    industry: c.industry || null,
    city: c.city || null,
    language: c.language,
    brand_colors: JSON.stringify(c.brandColors),
    fonts: JSON.stringify(c.fonts),
    logo_path: c.logoPath || null,
    voice_notes: c.voiceNotes || null,
    dos: JSON.stringify(c.dos.filter(Boolean)),
    donts: JSON.stringify(c.donts.filter(Boolean)),
    target_audience: c.targetAudience || null,
    offers: c.offers || null,
    monthly_budget_inr: c.monthlyBudgetInr ?? null
  }
}

export function createClientsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], ClientRow>('SELECT * FROM clients WHERE id = ?')

  return {
    list(includeArchived = false): Client[] {
      const sql = includeArchived
        ? 'SELECT * FROM clients ORDER BY name COLLATE NOCASE'
        : 'SELECT * FROM clients WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE'
      return db.prepare<[], ClientRow>(sql).all().map(toClient)
    },

    get(id: string): Client | undefined {
      const row = getStmt.get(id)
      return row ? toClient(row) : undefined
    },

    create(input: ClientInput): Client {
      const p = toParams(input)
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO clients (id, name, industry, city, language, brand_colors, fonts, logo_path, voice_notes,
           dos, donts, target_audience, offers, monthly_budget_inr, created_at, updated_at)
         VALUES (@id, @name, @industry, @city, @language, @brand_colors, @fonts, @logo_path, @voice_notes,
           @dos, @donts, @target_audience, @offers, @monthly_budget_inr, @ts, @ts)`
      ).run({ ...p, id, ts })
      return this.get(id)!
    },

    update(id: string, input: ClientInput): Client {
      const p = toParams(input)
      const info = db
        .prepare(
          `UPDATE clients SET name=@name, industry=@industry, city=@city, language=@language,
             brand_colors=@brand_colors, fonts=@fonts, logo_path=@logo_path, voice_notes=@voice_notes,
             dos=@dos, donts=@donts, target_audience=@target_audience, offers=@offers,
             monthly_budget_inr=@monthly_budget_inr, updated_at=@ts
           WHERE id=@id`
        )
        .run({ ...p, id, ts: nowIso() })
      if (info.changes === 0) throw new Error('Client not found')
      return this.get(id)!
    },

    /** Soft delete, so content history and reports keep their client. */
    archive(id: string): void {
      const ts = nowIso()
      const info = db
        .prepare('UPDATE clients SET archived_at=?, updated_at=? WHERE id=? AND archived_at IS NULL')
        .run(ts, ts, id)
      if (info.changes === 0) throw new Error('Client not found')
    },

    count(): number {
      return (db.prepare('SELECT COUNT(*) AS n FROM clients WHERE archived_at IS NULL').get() as { n: number }).n
    }
  }
}

export type ClientsRepo = ReturnType<typeof createClientsRepo>
