import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type Database from 'better-sqlite3'
import { refPatchSchema, refUrlInputSchema, uuid, type Ref, type RefPatch, type RefUrlInput } from '@shared/crm'
import { nowIso } from '../connection'
import { cleanList, nul, opt, parseList } from './util'

interface Row {
  id: string
  client_id: string
  kind: 'url' | 'file'
  url: string | null
  file_path: string | null
  tags: string
  notes: string | null
  created_at: string
  updated_at: string
}

/** The renderer only ever sees the file name, never the full path. */
const toRef = (r: Row): Ref => ({
  id: r.id,
  clientId: r.client_id,
  kind: r.kind,
  url: opt(r.url),
  fileName: r.file_path ? basename(r.file_path).replace(/^[0-9a-f-]{36}-/, '') : undefined,
  tags: parseList(r.tags),
  notes: opt(r.notes),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export function createRefsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM refs WHERE id = ?')
  const insert = db.prepare(
    `INSERT INTO refs (id, client_id, kind, url, file_path, tags, notes, created_at, updated_at)
     VALUES (@id, @client_id, @kind, @url, @file_path, @tags, @notes, @ts, @ts)`
  )
  return {
    list(clientId: string): Ref[] {
      return db
        .prepare<[string], Row>('SELECT * FROM refs WHERE client_id = ? ORDER BY created_at DESC')
        .all(clientId)
        .map(toRef)
    },
    get(id: string): Ref | undefined {
      const r = getStmt.get(id)
      return r ? toRef(r) : undefined
    },
    /** Main-process only: where a file reference is stored on disk. */
    location(id: string): { kind: 'url' | 'file'; url?: string; filePath?: string } | undefined {
      const r = getStmt.get(id)
      return r ? { kind: r.kind, url: opt(r.url), filePath: opt(r.file_path) } : undefined
    },
    addUrl(input: RefUrlInput): Ref {
      const r = refUrlInputSchema.parse(input)
      const id = randomUUID()
      insert.run({
        id, client_id: r.clientId, kind: 'url', url: r.url, file_path: null,
        tags: cleanList(r.tags), notes: nul(r.notes), ts: nowIso()
      })
      return this.get(id)!
    },
    /** storedPath must already be a copy inside the app's media folder. */
    addFile(clientId: string, storedPath: string, patch: RefPatch = {}): Ref {
      const p = refPatchSchema.parse(patch)
      const id = randomUUID()
      insert.run({
        id, client_id: uuid.parse(clientId), kind: 'file', url: null, file_path: storedPath,
        tags: cleanList(p.tags), notes: nul(p.notes), ts: nowIso()
      })
      return this.get(id)!
    },
    update(id: string, patch: RefPatch): Ref {
      const p = refPatchSchema.parse(patch)
      const info = db
        .prepare('UPDATE refs SET tags=?, notes=?, updated_at=? WHERE id=?')
        .run(cleanList(p.tags), nul(p.notes), nowIso(), id)
      if (info.changes === 0) throw new Error('Reference not found')
      return this.get(id)!
    },
    /** Returns the stored file path, if any, so the caller can delete the copy. */
    remove(id: string): string | undefined {
      const r = getStmt.get(id)
      if (!r) throw new Error('Reference not found')
      db.prepare('DELETE FROM refs WHERE id = ?').run(id)
      return opt(r.file_path)
    }
  }
}
export type RefsRepo = ReturnType<typeof createRefsRepo>
