import { useEffect, useMemo, useState } from 'react'
import type { CalendarEvent } from '@shared/crm'
import type { Client } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { timeOf, toDay, today } from '../lib/format'

const KIND: Record<CalendarEvent['kind'], string> = {
  post: 'Post',
  brief_deadline: 'Brief due',
  content_due: 'Content due',
  task_due: 'Task'
}
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Month grid of posts, brief deadlines, content due dates and tasks. Weeks start on Monday. */
export function Calendar({ onOpenClient }: { onOpenClient: (id: string) => void }) {
  const [month, setMonth] = useState(() => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  const [clients, setClients] = useState<Client[]>([])
  const [clientId, setClientId] = useState('')
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [error, setError] = useState<string | null>(null)

  const days = useMemo(() => {
    const first = new Date(month)
    const offset = (first.getDay() + 6) % 7
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - offset)
    return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
  }, [month])

  useEffect(() => void unwrap(api.clients.list()).then(setClients), [])
  useEffect(() => {
    unwrap(api.calendar.range({ from: toDay(days[0]), to: toDay(days[41]), clientId: clientId || undefined })).then(
      setEvents,
      (e: Error) => setError(e.message)
    )
  }, [days, clientId])

  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>()
    for (const e of events) m.set(e.date, [...(m.get(e.date) ?? []), e])
    return m
  }, [events])

  const t = today()
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <div className="page wide-page">
      <div className="row">
        <h1>{month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</h1>
        <button className="btn small" onClick={() => shift(-1)} aria-label="Previous month">←</button>
        <button className="btn small" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>Today</button>
        <button className="btn small" onClick={() => shift(1)} aria-label="Next month">→</button>
        <span className="grow" />
        <div className="legend tiny">
          {Object.entries(KIND).map(([k, v]) => <span key={k} className={`ev ev-${k}`}>{v}</span>)}
        </div>
        <select className="inline-select" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label="Calendar client">
          <option value="">All clients</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {error && <div className="notice err">{error}</div>}
      <div className="cal">
        {WEEKDAYS.map((w) => <div key={w} className="cal-head">{w}</div>)}
        {days.map((d) => {
          const key = toDay(d)
          const list = byDay.get(key) ?? []
          return (
            <div key={key} className={`cal-day ${d.getMonth() !== month.getMonth() ? 'other' : ''} ${key === t ? 'today' : ''}`} data-day={key}>
              <div className="cal-num">{d.getDate()}</div>
              {list.slice(0, 4).map((e) => (
                <button
                  key={`${e.kind}-${e.refId}`}
                  className={`ev ev-${e.kind} ${e.status === 'done' ? 'ev-done' : ''}`}
                  title={`${KIND[e.kind]}: ${e.title}${e.clientName ? ` · ${e.clientName}` : ''}`}
                  onClick={() => e.clientId && onOpenClient(e.clientId)}
                >
                  {e.time ? `${timeOf(e.time)} ` : ''}{e.title}
                </button>
              ))}
              {list.length > 4 && <div className="muted tiny">+{list.length - 4} more</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
