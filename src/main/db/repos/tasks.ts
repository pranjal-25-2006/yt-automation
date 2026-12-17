import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { taskFilterSchema, taskInputSchema, type Task, type TaskFilter, type TaskInput } from '@shared/crm'
import { nowIso } from '../connection'
import { nul, opt } from './util'

interface Row {
  id: string
  title: string
  owner: string | null
  due_date: string | null
  status: Task['status']
  linked_type: Task['linkedType'] | null
  linked_id: string | null
  notes: string | null
  client_id: string | null
  client_name: string | null
  linked_title: string | null
  created_at: string
  updated_at: string
}

const toTask = (r: Row): Task => ({
  id: r.id,
  title: r.title,
  owner: opt(r.owner),
  dueDate: opt(r.due_date),
  status: r.status,
  linkedType: opt(r.linked_type),
  linkedId: opt(r.linked_id),
  notes: opt(r.notes),
  clientId: opt(r.client_id),
  clientName: opt(r.client_name),
  linkedTitle: opt(r.linked_title),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

// Works out which client a task belongs to from whatever it is linked to.
const SELECT = `
  SELECT t.*, c.id AS client_id, c.name AS client_name,
    CASE t.linked_type WHEN 'client' THEN c.name WHEN 'content_item' THEN ci.title WHEN 'brief' THEN b.goal END AS linked_title
  FROM tasks t
  LEFT JOIN content_items ci ON t.linked_type = 'content_item' AND ci.id = t.linked_id
  LEFT JOIN briefs b ON t.linked_type = 'brief' AND b.id = t.linked_id
  LEFT JOIN clients c ON c.id = CASE t.linked_type
    WHEN 'client' THEN t.linked_id WHEN 'content_item' THEN ci.client_id WHEN 'brief' THEN b.client_id END`

const TABLE_FOR = { client: 'clients', content_item: 'content_items', brief: 'briefs' } as const

export function createTasksRepo(db: Database.Database) {
  const getStmt = db.prepare<[string], Row>(`${SELECT} WHERE t.id = ?`)

  function params(input: TaskInput) {
    const t = taskInputSchema.parse(input)
    if (t.linkedType && t.linkedId) {
      const found = db.prepare(`SELECT 1 FROM ${TABLE_FOR[t.linkedType]} WHERE id = ?`).get(t.linkedId)
      if (!found) throw new Error('The linked item no longer exists')
    }
    return {
      title: t.title,
      owner: nul(t.owner),
      due_date: nul(t.dueDate),
      status: t.status,
      linked_type: nul(t.linkedType),
      linked_id: nul(t.linkedId),
      notes: nul(t.notes)
    }
  }

  return {
    list(filter: TaskFilter = {}): Task[] {
      const f = taskFilterSchema.parse(filter)
      const where: string[] = []
      const args: unknown[] = []
      if (f.clientId) (where.push('c.id = ?'), args.push(f.clientId))
      if (f.status) (where.push('t.status = ?'), args.push(f.status))
      if (f.linkedType) (where.push('t.linked_type = ?'), args.push(f.linkedType))
      if (f.linkedId) (where.push('t.linked_id = ?'), args.push(f.linkedId))
      const sql = `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY t.status = 'done', t.due_date IS NULL, t.due_date, t.created_at`
      return db.prepare<unknown[], Row>(sql).all(...args).map(toTask)
    },
    get(id: string): Task | undefined {
      const r = getStmt.get(id)
      return r ? toTask(r) : undefined
    },
    create(input: TaskInput): Task {
      const id = randomUUID()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO tasks (id, title, owner, due_date, status, linked_type, linked_id, notes, created_at, updated_at)
         VALUES (@id, @title, @owner, @due_date, @status, @linked_type, @linked_id, @notes, @ts, @ts)`
      ).run({ ...params(input), id, ts })
      return this.get(id)!
    },
    update(id: string, input: TaskInput): Task {
      const info = db
        .prepare(
          `UPDATE tasks SET title=@title, owner=@owner, due_date=@due_date, status=@status,
             linked_type=@linked_type, linked_id=@linked_id, notes=@notes, updated_at=@ts WHERE id=@id`
        )
        .run({ ...params(input), id, ts: nowIso() })
      if (info.changes === 0) throw new Error('Task not found')
      return this.get(id)!
    },
    setStatus(id: string, status: Task['status']): Task {
      const t = this.get(id)
      if (!t) throw new Error('Task not found')
      return this.update(id, { ...t, status })
    },
    remove(id: string): void {
      if (db.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes === 0) throw new Error('Task not found')
    }
  }
}
export type TasksRepo = ReturnType<typeof createTasksRepo>
