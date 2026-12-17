import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { AssetKind, CaptionWord, MediaAsset } from '@shared/templates'
import { captionWordSchema } from '@shared/templates'
import { z } from 'zod'
import { nowIso } from '../connection'

interface Row {
  id: string
  client_id: string
  content_item_id: string | null
  kind: AssetKind
  name: string
  file_path: string
  size_bytes: number
  duration_s: number | null
  width: number | null
  height: number | null
  created_at: string
  has_captions?: number
}

const toAsset = (r: Row): MediaAsset => ({
  id: r.id,
  clientId: r.client_id,
  contentItemId: r.content_item_id,
  kind: r.kind,
  name: r.name,
  sizeBytes: r.size_bytes,
  durationS: r.duration_s,
  width: r.width,
  height: r.height,
  hasCaptions: !!r.has_captions,
  createdAt: r.created_at
})

export interface NewAsset {
  clientId: string
  contentItemId?: string | null
  kind: AssetKind
  name: string
  filePath: string
  sizeBytes: number
  durationS?: number | null
  width?: number | null
  height?: number | null
}

export interface CaptionTrack {
  id: string
  assetId: string
  language: string
  model: string
  words: CaptionWord[]
  createdAt: string
}

const SELECT = `SELECT m.*, EXISTS (SELECT 1 FROM captions c WHERE c.asset_id = m.id) AS has_captions FROM media_assets m`

/** The media library: files a client owns (footage, images, music, voiceover) and their captions. */
export function createMediaRepo(db: Database.Database) {
  const getRow = db.prepare<[string], Row>(`${SELECT} WHERE m.id = ?`)

  return {
    get(id: string): MediaAsset | undefined {
      const r = getRow.get(id)
      return r ? toAsset(r) : undefined
    },
    /** File path for the main process only. Never sent to the screens. */
    filePath(id: string): string | undefined {
      return (db.prepare('SELECT file_path FROM media_assets WHERE id = ?').get(id) as { file_path: string } | undefined)?.file_path
    },
    list(clientId: string): MediaAsset[] {
      return db.prepare<[string], Row>(`${SELECT} WHERE m.client_id = ? ORDER BY m.created_at DESC, m.rowid DESC`).all(clientId).map(toAsset)
    },
    add(a: NewAsset): MediaAsset {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO media_assets (id, client_id, content_item_id, kind, name, file_path, size_bytes, duration_s, width, height, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, a.clientId, a.contentItemId ?? null, a.kind, a.name, a.filePath, a.sizeBytes, a.durationS ?? null, a.width ?? null, a.height ?? null, ts, ts)
      return this.get(id)!
    },
    rename(id: string, name: string): MediaAsset {
      db.prepare('UPDATE media_assets SET name = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), id)
      const a = this.get(id)
      if (!a) throw new Error('File not found')
      return a
    },
    /** Removes the record and returns the stored path so the caller can delete the copy. */
    remove(id: string): string | undefined {
      const p = this.filePath(id)
      db.prepare('DELETE FROM media_assets WHERE id = ?').run(id)
      return p
    },
    /** True when any video version of this client still points at the asset. */
    inUse(id: string): boolean {
      const rows = db
        .prepare<[string], { props: string | null }>(
          `SELECT v.props FROM videos v JOIN content_items ci ON ci.id = v.content_item_id
           JOIN media_assets m ON m.client_id = ci.client_id WHERE m.id = ?`
        )
        .all(id)
      return rows.some((r) => (r.props ?? '').includes(id))
    },

    saveCaptions(assetId: string, language: string, model: string, words: CaptionWord[]): CaptionTrack {
      const clean = z.array(captionWordSchema).max(20000).parse(words)
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(`INSERT INTO captions (id, asset_id, language, model, words, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        id, assetId, language, model, JSON.stringify(clean), ts, ts
      )
      return this.captions(assetId)!
    },
    /** Newest caption track for a file. */
    captions(assetId: string): CaptionTrack | undefined {
      const r = db
        .prepare<[string], { id: string; asset_id: string; language: string; model: string; words: string; created_at: string }>(
          'SELECT * FROM captions WHERE asset_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
        )
        .get(assetId)
      if (!r) return undefined
      const words = z.array(captionWordSchema).safeParse(JSON.parse(r.words))
      return { id: r.id, assetId: r.asset_id, language: r.language, model: r.model, words: words.success ? words.data : [], createdAt: r.created_at }
    }
  }
}
export type MediaRepo = ReturnType<typeof createMediaRepo>
