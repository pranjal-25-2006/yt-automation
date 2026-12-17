import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react'
import { FREE_STAGES, POSTING_STAGES, type ContentItem, type ContentStatus } from '@shared/crm'
import { PIPELINE_LABELS } from '@shared/pipeline'
import type { Client, Settings } from '@shared/schemas'
import { CardPanel } from '../components/CardPanel'
import { ContentForm } from '../components/ContentForm'
import { Modal } from '../components/Modal'
import { ReviewDialog } from '../components/ReviewDialog'
import { api, unwrap } from '../lib/api'
import { dueTone, shortDate } from '../lib/format'

interface Props {
  settings: Settings
  onSettings: (s: Settings) => void
  clientId?: string
  onClientFilter: (id?: string) => void
}

const BOARD: ContentStatus[] = [...FREE_STAGES, 'approved']

/** Kanban board for the whole pipeline. Drag cards between working stages; approval is a deliberate step. */
export function Pipeline({ settings, onSettings, clientId, onClientFilter }: Props) {
  const [clients, setClients] = useState<Client[]>([])
  const [items, setItems] = useState<ContentItem[] | null>(null)
  const [open, setOpen] = useState<ContentItem | null>(null)
  const [adding, setAdding] = useState(false)
  const [approveItem, setApproveItem] = useState<ContentItem | null>(null)
  const [drag, setDrag] = useState<{ id: string; over?: ContentStatus } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    unwrap(api.content.list(clientId ? { clientId } : {})).then(setItems, (e: Error) => setError(e.message))
  }, [clientId])
  useEffect(load, [load])
  useEffect(() => {
    unwrap(api.clients.list()).then(setClients, () => {})
  }, [])

  const byStage = useMemo(() => {
    const m = new Map<ContentStatus, ContentItem[]>()
    for (const s of [...BOARD, ...POSTING_STAGES]) m.set(s, [])
    for (const i of items ?? []) m.get(i.status)?.push(i)
    return m
  }, [items])

  // Keep the open panel in step with reloads.
  useEffect(() => {
    if (open && items) {
      const fresh = items.find((i) => i.id === open.id)
      if (fresh && fresh.updatedAt !== open.updatedAt) setOpen(fresh)
    }
  }, [items, open])

  function dropIndex(e: DragEvent<HTMLDivElement>): number {
    const cards = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-card]')).filter((c) => c.dataset.card !== drag?.id)
    const y = e.clientY
    const i = cards.findIndex((c) => {
      const r = c.getBoundingClientRect()
      return y < r.top + r.height / 2
    })
    return i === -1 ? cards.length : i
  }

  async function onDrop(e: DragEvent<HTMLDivElement>, status: ContentStatus) {
    e.preventDefault()
    const id = drag?.id ?? e.dataTransfer.getData('text/plain')
    setDrag(null)
    const item = items?.find((i) => i.id === id)
    if (!item) return
    setError(null)
    if (status === 'approved' && item.status !== 'approved') {
      if (item.status === 'video_review') setApproveItem(item)
      else setError('Only cards in Video review can be approved.')
      return
    }
    try {
      await unwrap(api.content.move({ id, status, index: dropIndex(e) }))
      load()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="board-page">
      <div className="row board-head">
        <h1>Pipeline</h1>
        <select className="inline-select" value={clientId ?? ''} onChange={(e) => onClientFilter(e.target.value || undefined)} aria-label="Filter by client">
          <option value="">All clients</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <span className="grow" />
        <span className="tag" title="Scheduling and posting arrive in Phase 6, only for approved cards.">
          Posting: {POSTING_STAGES.map((st) => `${byStage.get(st)!.length} ${PIPELINE_LABELS[st].toLowerCase()}`).join(' · ')}
        </span>
        <button className="btn primary" onClick={() => setAdding(true)} disabled={clients.length === 0}>New idea</button>
      </div>
      {error && <div className="notice err board-note">{error}</div>}
      {items && items.length === 0 && (
        <p className="muted board-note">{clients.length ? 'No cards yet. Add your first idea.' : 'Add a client first, then add ideas here.'}</p>
      )}

      <div className="board">
        {BOARD.map((status) => (
          <div
            key={status}
            className={`col ${drag?.over === status ? 'over' : ''} ${status === 'approved' ? 'col-approved' : ''}`}
            data-col={status}
            onDragOver={(e) => {
              e.preventDefault()
              if (drag && drag.over !== status) setDrag({ ...drag, over: status })
            }}
            onDrop={(e) => onDrop(e, status)}
          >
            <div className="col-head">
              <span>{PIPELINE_LABELS[status]}</span>
              <span className="count">{byStage.get(status)!.length}</span>
            </div>
            {status === 'approved' && <p className="col-hint">Drop from Video review to approve</p>}
            {byStage.get(status)!.map((i) => (
              <div
                key={i.id}
                data-card={i.id}
                className={`kcard ${open?.id === i.id ? 'selected' : ''}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', i.id)
                  e.dataTransfer.effectAllowed = 'move'
                  setDrag({ id: i.id })
                }}
                onDragEnd={() => setDrag(null)}
                onClick={() => setOpen(i)}
              >
                <div className="kcard-title">{i.title}</div>
                {!clientId && <div className="muted tiny">{i.clientName}</div>}
                <div className="row tiny">
                  {i.format && <span className="tag">{i.format}</span>}
                  <span className="grow" />
                  {i.dueDate && <span className={`due ${dueTone(i.dueDate)}`}>{shortDate(i.dueDate)}</span>}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>

      {open && (
        <CardPanel
          item={open}
          clients={clients}
          settings={settings}
          onSettings={onSettings}
          onChanged={load}
          onClose={() => setOpen(null)}
        />
      )}
      {adding && (
        <Modal title="New idea" onClose={() => setAdding(false)} wide>
          <ContentForm
            clients={clients}
            defaultClientId={clientId}
            submitLabel="Add to Idea"
            onCancel={() => setAdding(false)}
            onSubmit={async (input) => {
              await unwrap(api.content.create(input))
              setAdding(false)
              load()
            }}
          />
        </Modal>
      )}
      {approveItem && (
        <ReviewDialog
          item={approveItem}
          mode="approve"
          settings={settings}
          onSettings={onSettings}
          onClose={() => setApproveItem(null)}
          onDone={() => {
            setApproveItem(null)
            load()
          }}
        />
      )}
    </div>
  )
}
