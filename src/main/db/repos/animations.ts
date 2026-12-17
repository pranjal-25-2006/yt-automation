import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Animation, AnimationSlot } from '@shared/animation'
import type { Aspect } from '@shared/templates'
import { nowIso } from '../connection'

interface Row {
  id: string
  client_id: string
  content_item_id: string | null
  title: string
  aspect: Aspect
  duration_s: number
  code: string
  slots: string
  notes: string | null
  fixes: number
  error: string | null
  template_name: string | null
  from_template_id: string | null
  created_at: string
  updated_at: string
}

function toAnimation(r: Row): Animation {
  let slots: AnimationSlot[] = []
  try {
    const v = JSON.parse(r.slots)
    if (Array.isArray(v)) slots = v
  } catch {
    slots = []
  }
  return {
    id: r.id,
    clientId: r.client_id,
    contentItemId: r.content_item_id,
    title: r.title,
    aspect: r.aspect,
    durationS: r.duration_s,
    code: r.code,
    slots,
    fixes: r.fixes,
    error: r.error,
    notes: r.notes,
    templateName: r.template_name,
    fromTemplateId: r.from_template_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export interface NewAnimation {
  clientId: string
  contentItemId: string | null
  title: string
  aspect: Aspect
  durationS: number
  code: string
  slots: AnimationSlot[]
  notes?: string | null
  fixes?: number
  error?: string | null
  fromTemplateId?: string | null
}

/**
 * Animation code written by Claude. Rows never change their code: the database refuses it.
 * A fix, a revision or a template fill is a new row, so an approved video always renders the
 * exact code that was approved.
 */
export function createAnimationsRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>('SELECT * FROM animations WHERE id = ?')
  const mustGet = (id: string): Animation => {
    const r = getStmt.get(id)
    if (!r) throw new Error('Animation not found')
    return toAnimation(r)
  }
  return {
    get(id: string): Animation | undefined {
      const r = getStmt.get(id)
      return r ? toAnimation(r) : undefined
    },
    mustGet,
    add(a: NewAnimation): Animation {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO animations (id, client_id, content_item_id, title, aspect, duration_s, code, slots, notes, fixes, error, from_template_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        a.clientId,
        a.contentItemId,
        a.title,
        a.aspect,
        a.durationS,
        a.code,
        JSON.stringify(a.slots),
        a.notes ?? null,
        a.fixes ?? 0,
        a.error ?? null,
        a.fromTemplateId ?? null,
        ts,
        ts
      )
      return mustGet(id)
    },
    setError(id: string, error: string | null): void {
      db.prepare('UPDATE animations SET error = ?, updated_at = ? WHERE id = ?').run(error ? error.slice(0, 4000) : null, nowIso(), id)
    },
    /** Marks a row as a reusable template under a name. The code stays as it is. */
    setTemplateName(id: string, name: string | null): Animation {
      db.prepare('UPDATE animations SET template_name = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), id)
      return mustGet(id)
    },
    /** Saved templates for one client, newest first. */
    templates(clientId: string): Animation[] {
      return db
        .prepare<[string], Row>('SELECT * FROM animations WHERE client_id = ? AND template_name IS NOT NULL ORDER BY created_at DESC')
        .all(clientId)
        .map(toAnimation)
    },
    /** Versions written for one card, newest first. */
    forItem(contentItemId: string): Animation[] {
      return db
        .prepare<[string], Row>('SELECT * FROM animations WHERE content_item_id = ? ORDER BY created_at DESC, rowid DESC')
        .all(contentItemId)
        .map(toAnimation)
    }
  }
}
export type AnimationsRepo = ReturnType<typeof createAnimationsRepo>
