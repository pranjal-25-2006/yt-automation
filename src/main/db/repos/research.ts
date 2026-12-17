import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  libraryUrl,
  researchNoteDataSchema,
  type LibraryAd,
  type ResearchNote,
  type ResearchNoteData,
  type ResearchSources
} from '@shared/research'
import { nowIso } from '../connection'
import { parseList } from './util'

interface NoteRow {
  id: string
  client_id: string
  title: string
  focus: string | null
  body: string
  data: string | null
  sources: string
  created_at: string
  updated_at: string
}

interface AdRow {
  id: string
  client_id: string
  competitor_id: string | null
  archive_id: string
  page_id: string | null
  page_name: string | null
  bodies: string
  titles: string
  descriptions: string
  captions: string
  platforms: string
  languages: string
  started_at: string | null
  stopped_at: string | null
  eu_reach: number | null
  countries: string
  included: number
  fetched_at: string
}

function parseData(s: string | null): ResearchNoteData | null {
  if (!s) return null
  try {
    const r = researchNoteDataSchema.safeParse(JSON.parse(s))
    return r.success ? r.data : null
  } catch {
    return null
  }
}

function parseSources(s: string): ResearchSources {
  let raw: Record<string, unknown> = {}
  try {
    const v = JSON.parse(s)
    if (v && typeof v === 'object') raw = v as Record<string, unknown>
  } catch {
    /* keep empty */
  }
  const list = (k: string) => (Array.isArray(raw[k]) ? (raw[k] as unknown[]).filter((x): x is string => typeof x === 'string') : [])
  return { refIds: list('refIds'), competitorIds: list('competitorIds'), adIds: list('adIds'), skipped: list('skipped') }
}

const toNote = (r: NoteRow): ResearchNote => ({
  id: r.id,
  clientId: r.client_id,
  title: r.title,
  focus: r.focus,
  body: r.body,
  data: parseData(r.data),
  sources: parseSources(r.sources),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

const toAd = (r: AdRow): LibraryAd => ({
  id: r.id,
  clientId: r.client_id,
  competitorId: r.competitor_id,
  archiveId: r.archive_id,
  pageId: r.page_id,
  pageName: r.page_name,
  bodies: parseList(r.bodies),
  titles: parseList(r.titles),
  descriptions: parseList(r.descriptions),
  captions: parseList(r.captions),
  platforms: parseList(r.platforms),
  languages: parseList(r.languages),
  startedAt: r.started_at,
  stoppedAt: r.stopped_at,
  euReach: r.eu_reach,
  countries: parseList(r.countries),
  included: r.included === 1,
  fetchedAt: r.fetched_at,
  libraryUrl: libraryUrl(r.archive_id)
})

/** What the Ad Library service hands over to save. */
export interface AdUpsert {
  archiveId: string
  pageId: string | null
  pageName: string | null
  bodies: string[]
  titles: string[]
  descriptions: string[]
  captions: string[]
  platforms: string[]
  languages: string[]
  startedAt: string | null
  stoppedAt: string | null
  euReach: number | null
}

export function createResearchRepo(db: Database.Database) {
  const getNote = db.prepare<[string], NoteRow>('SELECT * FROM research_notes WHERE id = ?')
  const getAd = db.prepare<[string], AdRow>('SELECT * FROM library_ads WHERE id = ?')
  const j = (xs: string[]) => JSON.stringify(xs)

  return {
    // ---- notes ----
    notes(clientId: string): ResearchNote[] {
      return db
        .prepare<[string], NoteRow>('SELECT * FROM research_notes WHERE client_id = ? ORDER BY created_at DESC, rowid DESC')
        .all(clientId)
        .map(toNote)
    },
    note(id: string): ResearchNote | undefined {
      const r = getNote.get(id)
      return r ? toNote(r) : undefined
    },
    /** The newest note for a client. Scripts use it. */
    latest(clientId: string): ResearchNote | undefined {
      const r = db
        .prepare<[string], NoteRow>('SELECT * FROM research_notes WHERE client_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(clientId)
      return r ? toNote(r) : undefined
    },
    addNote(input: { clientId: string; title: string; focus?: string; body: string; data: ResearchNoteData; sources: ResearchSources }): ResearchNote {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO research_notes (id, client_id, title, focus, body, data, sources, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, input.clientId, input.title, input.focus ?? null, input.body, JSON.stringify(input.data), JSON.stringify(input.sources), ts, ts)
      return this.note(id)!
    },
    rename(id: string, title: string): ResearchNote {
      if (db.prepare('UPDATE research_notes SET title = ?, updated_at = ? WHERE id = ?').run(title, nowIso(), id).changes === 0) {
        throw new Error('Research note not found')
      }
      return this.note(id)!
    },
    removeNote(id: string): void {
      if (db.prepare('DELETE FROM research_notes WHERE id = ?').run(id).changes === 0) throw new Error('Research note not found')
    },

    // ---- Ad Library ads ----
    ads(clientId: string): LibraryAd[] {
      return db
        .prepare<[string], AdRow>(
          'SELECT * FROM library_ads WHERE client_id = ? ORDER BY COALESCE(started_at, fetched_at) DESC, rowid DESC'
        )
        .all(clientId)
        .map(toAd)
    },
    ad(id: string): LibraryAd | undefined {
      const r = getAd.get(id)
      return r ? toAd(r) : undefined
    },
    /** Saves ads for a client. An ad seen again is refreshed, keeping whether it is included. */
    upsertAds(clientId: string, competitorId: string | null, countries: string[], ads: AdUpsert[]): { added: number; updated: number; ids: string[] } {
      const find = db.prepare<[string, string], { id: string }>('SELECT id FROM library_ads WHERE client_id = ? AND archive_id = ?')
      const insert = db.prepare(
        `INSERT INTO library_ads (id, client_id, competitor_id, archive_id, page_id, page_name, bodies, titles, descriptions,
           captions, platforms, languages, started_at, stopped_at, eu_reach, countries, included, fetched_at)
         VALUES (@id, @client_id, @competitor_id, @archive_id, @page_id, @page_name, @bodies, @titles, @descriptions,
           @captions, @platforms, @languages, @started_at, @stopped_at, @eu_reach, @countries, 1, @ts)`
      )
      const update = db.prepare(
        `UPDATE library_ads SET competitor_id = COALESCE(@competitor_id, competitor_id), page_id=@page_id, page_name=@page_name,
           bodies=@bodies, titles=@titles, descriptions=@descriptions, captions=@captions, platforms=@platforms,
           languages=@languages, started_at=@started_at, stopped_at=@stopped_at, eu_reach=@eu_reach, countries=@countries,
           fetched_at=@ts WHERE id=@id`
      )
      let added = 0
      let updated = 0
      const ids: string[] = []
      const ts = nowIso()
      db.transaction(() => {
        for (const a of ads) {
          const existing = find.get(clientId, a.archiveId)
          const params = {
            id: existing?.id ?? randomUUID(),
            client_id: clientId,
            competitor_id: competitorId,
            archive_id: a.archiveId,
            page_id: a.pageId,
            page_name: a.pageName,
            bodies: j(a.bodies),
            titles: j(a.titles),
            descriptions: j(a.descriptions),
            captions: j(a.captions),
            platforms: j(a.platforms),
            languages: j(a.languages),
            started_at: a.startedAt,
            stopped_at: a.stoppedAt,
            eu_reach: a.euReach,
            countries: j(countries),
            ts
          }
          if (existing) {
            update.run(params)
            updated++
          } else {
            insert.run(params)
            added++
          }
          ids.push(params.id)
        }
      })()
      return { added, updated, ids }
    },
    setIncluded(id: string, included: boolean): LibraryAd {
      if (db.prepare('UPDATE library_ads SET included = ? WHERE id = ?').run(included ? 1 : 0, id).changes === 0) {
        throw new Error('Ad not found')
      }
      return this.ad(id)!
    },
    removeAd(id: string): void {
      if (db.prepare('DELETE FROM library_ads WHERE id = ?').run(id).changes === 0) throw new Error('Ad not found')
    }
  }
}
export type ResearchRepo = ReturnType<typeof createResearchRepo>
