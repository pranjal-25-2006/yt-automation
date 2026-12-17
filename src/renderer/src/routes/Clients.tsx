import { useCallback, useEffect, useState } from 'react'
import type { Client } from '@shared/schemas'
import { ClientForm } from '../components/ClientForm'
import { api, unwrap } from '../lib/api'

const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish' }

export function Clients({ onOpen }: { onOpen: (id: string) => void }) {
  const [clients, setClients] = useState<Client[] | null>(null)
  const [editing, setEditing] = useState<Client | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    unwrap(api.clients.list()).then(setClients, (e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load])

  if (editing) {
    return (
      <div className="page">
        <h1>{editing === 'new' ? 'New client' : `Edit ${editing.name}`}</h1>
        <div className="card">
          <ClientForm
            initial={editing === 'new' ? undefined : editing}
            submitLabel={editing === 'new' ? 'Create client' : 'Save changes'}
            onCancel={() => setEditing(null)}
            onSubmit={async (input) => {
              if (editing === 'new') await unwrap(api.clients.create(input))
              else await unwrap(api.clients.update(editing.id, input))
              setEditing(null)
              load()
            }}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <div className="row">
        <h1>Clients</h1>
        <span className="grow" />
        <button className="btn primary" onClick={() => setEditing('new')}>
          New client
        </button>
      </div>
      {error && <div className="notice err">{error}</div>}
      {clients && clients.length === 0 && <p className="muted">No clients yet.</p>}
      <div className="client-grid">
        {clients?.map((c) => (
          <div key={c.id} className="card client-card">
            <div className="row">
              <span className="swatches">
                {c.brandColors.slice(0, 4).map((col) => (
                  <i key={col} style={{ background: col }} />
                ))}
              </span>
              <h3 className="link" onClick={() => onOpen(c.id)}>{c.name}</h3>
            </div>
            <p className="muted">
              {[c.industry, c.city, LANG[c.language]].filter(Boolean).join(' · ')}
            </p>
            {c.voiceNotes && <p className="clamp">{c.voiceNotes}</p>}
            <div className="row">
              {c.monthlyBudgetInr !== undefined && <span className="tag">₹{c.monthlyBudgetInr.toLocaleString('en-IN')}/mo AI budget</span>}
              <span className="grow" />
              <button className="btn small" onClick={() => onOpen(c.id)}>
                Open
              </button>
              <button className="btn ghost small" onClick={() => setEditing(c)}>
                Edit
              </button>
              <button
                className="btn ghost small"
                onClick={async () => {
                  if (!confirm(`Archive ${c.name}? Their history stays, they just leave this list.`)) return
                  await unwrap(api.clients.archive(c.id))
                  load()
                }}
              >
                Archive
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
