import { useCallback, useEffect, useState } from 'react'
import type { Task, TaskFilter } from '@shared/crm'
import type { Client } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { today } from '../lib/format'
import { TaskRows } from './ClientPage'

export function Tasks() {
  const [clients, setClients] = useState<Client[]>([])
  const [list, setList] = useState<Task[]>([])
  const [clientId, setClientId] = useState('')
  const [show, setShow] = useState<'open' | 'done' | 'all'>('open')
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [owner, setOwner] = useState('')
  const [linkClient, setLinkClient] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    const f: TaskFilter = {}
    if (clientId) f.clientId = clientId
    if (show === 'done') f.status = 'done'
    unwrap(api.tasks.list(f)).then(
      (ts) => setList(show === 'open' ? ts.filter((t) => t.status !== 'done') : ts),
      (e: Error) => setError(e.message)
    )
  }, [clientId, show])
  useEffect(load, [load])
  useEffect(() => void unwrap(api.clients.list()).then(setClients), [])

  const t = today()
  const overdue = list.filter((x) => x.status !== 'done' && x.dueDate && x.dueDate < t).length

  return (
    <div className="page">
      <div className="row">
        <h1>Tasks</h1>
        {overdue > 0 && <span className="tag overdue-tag">{overdue} overdue</span>}
        <span className="grow" />
        <select className="inline-select" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label="Filter tasks by client">
          <option value="">All clients</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="inline-select" value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Show">
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">All</option>
        </select>
      </div>
      <form className="card row" onSubmit={async (e) => {
        e.preventDefault()
        try {
          await unwrap(api.tasks.create({
            title, dueDate: due || undefined, owner: owner.trim() || undefined,
            linkedType: linkClient ? 'client' : undefined, linkedId: linkClient || undefined
          }))
          setTitle(''); setDue(''); setError(null)
          load()
        } catch (err) {
          setError((err as Error).message)
        }
      }}>
        <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task" aria-label="New task title" />
        <select className="inline-select" value={linkClient} onChange={(e) => setLinkClient(e.target.value)} aria-label="Task client">
          <option value="">No client</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input className="owner-in" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Owner" aria-label="Owner" />
        <input type="date" className="date-in" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
        <button className="btn primary" disabled={!title.trim()}>Add</button>
      </form>
      {error && <div className="notice err">{error}</div>}
      {list.length === 0 && <p className="muted">Nothing here.</p>}
      <TaskRows tasks={list} onChanged={load} showClient={!clientId} />
    </div>
  )
}
