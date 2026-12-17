import type Database from 'better-sqlite3'
import { calendarQuerySchema, type CalendarEvent, type CalendarQuery, type ClientSummary } from '@shared/crm'
import { PIPELINE } from '@shared/pipeline'

/** Converts a stored UTC ISO time to the local calendar day (the app runs on the user's laptop). */
const localDay = (iso: string) => {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function createCalendarRepo(db: Database.Database) {
  return {
    /**
     * Everything with a date between from and to (inclusive): scheduled posts, brief deadlines,
     * task due dates and content due dates. Archived clients are left out.
     */
    range(query: CalendarQuery): CalendarEvent[] {
      const q = calendarQuerySchema.parse(query)
      const cf = q.clientId ? 'AND c.id = @clientId' : 'AND c.archived_at IS NULL'
      const args = { from: q.from, to: q.to, clientId: q.clientId ?? null }
      const events: CalendarEvent[] = []

      // Posts are stored as UTC instants. Widen by a day each side, then filter on the local day.
      const wideFrom = new Date(`${q.from}T00:00:00`).getTime() - 86_400_000
      const wideTo = new Date(`${q.to}T23:59:59`).getTime() + 86_400_000
      const posts = db
        .prepare(
          `SELECT p.id, p.scheduled_at, p.status, ci.title, c.id AS client_id, c.name AS client_name
           FROM posts p JOIN content_items ci ON ci.id = p.content_item_id JOIN clients c ON c.id = ci.client_id
           WHERE p.scheduled_at IS NOT NULL AND p.status <> 'cancelled'
             AND p.scheduled_at >= @wf AND p.scheduled_at <= @wt ${cf}`
        )
        .all({ ...args, wf: new Date(wideFrom).toISOString(), wt: new Date(wideTo).toISOString() }) as {
        id: string; scheduled_at: string; status: string; title: string; client_id: string; client_name: string
      }[]
      for (const p of posts) {
        const date = localDay(p.scheduled_at)
        if (date < q.from || date > q.to) continue
        events.push({ date, time: p.scheduled_at, kind: 'post', title: p.title, clientId: p.client_id, clientName: p.client_name, refId: p.id, status: p.status })
      }

      const briefs = db
        .prepare(
          `SELECT b.id, b.deadline, b.goal, c.id AS client_id, c.name AS client_name FROM briefs b JOIN clients c ON c.id = b.client_id
           WHERE b.deadline BETWEEN @from AND @to ${cf}`
        )
        .all(args) as { id: string; deadline: string; goal: string; client_id: string; client_name: string }[]
      for (const b of briefs) {
        events.push({ date: b.deadline, kind: 'brief_deadline', title: b.goal, clientId: b.client_id, clientName: b.client_name, refId: b.id })
      }

      const items = db
        .prepare(
          `SELECT ci.id, ci.due_date, ci.title, ci.status, c.id AS client_id, c.name AS client_name
           FROM content_items ci JOIN clients c ON c.id = ci.client_id
           WHERE ci.due_date BETWEEN @from AND @to ${cf}`
        )
        .all(args) as { id: string; due_date: string; title: string; status: string; client_id: string; client_name: string }[]
      for (const i of items) {
        events.push({ date: i.due_date, kind: 'content_due', title: i.title, clientId: i.client_id, clientName: i.client_name, refId: i.id, status: i.status })
      }

      const tasks = db
        .prepare(
          `SELECT t.id, t.due_date, t.title, t.status, c.id AS client_id, c.name AS client_name FROM tasks t
           LEFT JOIN content_items ci ON t.linked_type = 'content_item' AND ci.id = t.linked_id
           LEFT JOIN briefs b ON t.linked_type = 'brief' AND b.id = t.linked_id
           LEFT JOIN clients c ON c.id = CASE t.linked_type
             WHEN 'client' THEN t.linked_id WHEN 'content_item' THEN ci.client_id WHEN 'brief' THEN b.client_id END
           WHERE t.due_date BETWEEN @from AND @to
             ${q.clientId ? 'AND c.id = @clientId' : 'AND (c.id IS NULL OR c.archived_at IS NULL)'}`
        )
        .all(args) as { id: string; due_date: string; title: string; status: string; client_id: string | null; client_name: string | null }[]
      for (const t of tasks) {
        events.push({
          date: t.due_date, kind: 'task_due', title: t.title, refId: t.id, status: t.status,
          clientId: t.client_id ?? undefined, clientName: t.client_name ?? undefined
        })
      }

      const order = { post: 0, brief_deadline: 1, content_due: 2, task_due: 3 }
      return events.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || order[a.kind] - order[b.kind])
    },

    summary(clientId: string): ClientSummary {
      const stageCounts: ClientSummary['stageCounts'] = {}
      for (const r of db
        .prepare('SELECT status, COUNT(*) AS n FROM content_items WHERE client_id = ? GROUP BY status')
        .all(clientId) as { status: (typeof PIPELINE)[number]; n: number }[]) {
        stageCounts[r.status] = r.n
      }
      const n = (sql: string) => (db.prepare(sql).get(clientId, clientId, clientId) as { n: number }).n
      const one = (sql: string) => (db.prepare(sql).get(clientId) as { n: number }).n
      return {
        stageCounts,
        openTasks: n(
          `SELECT COUNT(*) AS n FROM tasks t WHERE t.status <> 'done' AND (
             (t.linked_type = 'client' AND t.linked_id = ?) OR
             (t.linked_type = 'content_item' AND t.linked_id IN (SELECT id FROM content_items WHERE client_id = ?)) OR
             (t.linked_type = 'brief' AND t.linked_id IN (SELECT id FROM briefs WHERE client_id = ?)))`
        ),
        briefs: one('SELECT COUNT(*) AS n FROM briefs WHERE client_id = ?'),
        refs: one('SELECT COUNT(*) AS n FROM refs WHERE client_id = ?'),
        competitors: one('SELECT COUNT(*) AS n FROM competitors WHERE client_id = ?')
      }
    }
  }
}
export type CalendarRepo = ReturnType<typeof createCalendarRepo>
