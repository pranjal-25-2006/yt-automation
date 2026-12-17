import { useEffect, useState } from 'react'
import type { Brief, ContentInput, ContentItem } from '@shared/crm'
import type { Client } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { blank } from '../lib/format'
import { ErrorNote } from './Modal'

interface Props {
  clients: Client[]
  initial?: ContentItem
  defaultClientId?: string
  submitLabel: string
  onSubmit: (input: ContentInput) => Promise<void>
  onCancel?: () => void
}

/** Create or edit a content idea. The stage is never set here. */
export function ContentForm({ clients, initial, defaultClientId, submitLabel, onSubmit, onCancel }: Props) {
  const [clientId, setClientId] = useState(initial?.clientId ?? defaultClientId ?? clients[0]?.id ?? '')
  const [briefs, setBriefs] = useState<Brief[]>([])
  const [f, setF] = useState({
    title: initial?.title ?? '',
    hook: initial?.hook ?? '',
    angle: initial?.angle ?? '',
    format: initial?.format ?? '',
    briefId: initial?.briefId ?? '',
    dueDate: initial?.dueDate ?? '',
    notes: initial?.notes ?? ''
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  useEffect(() => {
    if (!clientId) return
    unwrap(api.briefs.list(clientId)).then(setBriefs, () => setBriefs([]))
  }, [clientId])

  if (clients.length === 0) return <p className="muted">Add a client first.</p>

  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setError(null)
        try {
          await onSubmit({
            clientId,
            title: f.title,
            hook: blank(f.hook),
            angle: blank(f.angle),
            format: blank(f.format),
            briefId: blank(f.briefId),
            dueDate: blank(f.dueDate),
            notes: blank(f.notes),
            sourceType: initial?.sourceType ?? 'manual',
            sourceId: initial?.sourceId
          })
        } catch (err) {
          setError((err as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <div className="grid2">
        <label className="field">
          <span>Client</span>
          <select value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={!!initial} aria-label="Client">
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Brief (optional)</span>
          <select value={f.briefId} onChange={set('briefId')} aria-label="Brief">
            <option value="">No brief</option>
            {briefs.map((b) => (
              <option key={b.id} value={b.id}>
                {b.goal}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Title</span>
        <input value={f.title} onChange={set('title')} placeholder="Pastel lehenga, 3D florals" aria-label="Title" autoFocus />
      </label>
      <label className="field">
        <span>Hook</span>
        <input value={f.hook} onChange={set('hook')} placeholder="The first line people hear" aria-label="Hook" />
      </label>
      <div className="grid2">
        <label className="field">
          <span>Format</span>
          <input value={f.format} onChange={set('format')} placeholder="Reel 30s, carousel…" aria-label="Format" />
        </label>
        <label className="field">
          <span>Due date</span>
          <input type="date" value={f.dueDate} onChange={set('dueDate')} aria-label="Due date" />
        </label>
      </div>
      <label className="field">
        <span>Angle</span>
        <textarea rows={2} value={f.angle} onChange={set('angle')} aria-label="Angle" />
      </label>
      <label className="field">
        <span>Notes</span>
        <textarea rows={3} value={f.notes} onChange={set('notes')} aria-label="Notes" />
      </label>
      <ErrorNote error={error} />
      <div className="row">
        <span className="grow" />
        {onCancel && (
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn primary" disabled={busy || !f.title.trim() || !clientId}>
          {submitLabel}
        </button>
      </div>
    </form>
  )
}
