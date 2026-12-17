import { useState } from 'react'
import type { ContentItem } from '@shared/crm'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { ErrorNote, Modal } from './Modal'

interface Props {
  item: ContentItem
  mode: 'approve' | 'changes'
  settings: Settings
  onSettings: (s: Settings) => void
  onDone: (item: ContentItem) => void
  onClose: () => void
}

/**
 * The approval gate. Approving needs a name and an explicit click; nothing in the app
 * approves on its own and no setting skips this.
 */
export function ReviewDialog({ item, mode, settings, onSettings, onDone, onClose }: Props) {
  const [by, setBy] = useState(settings.approverName)
  const [comments, setComments] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const approving = mode === 'approve'

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const done = approving
        ? await unwrap(api.content.approve({ id: item.id, approvedBy: by, comments: comments.trim() || undefined }))
        : await unwrap(api.content.requestChanges({ id: item.id, approvedBy: by, comments }))
      if (by.trim() && by.trim() !== settings.approverName) {
        onSettings(await unwrap(api.settings.update({ approverName: by.trim() })))
      }
      onDone(done)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal title={approving ? 'Approve for posting' : 'Request changes'} onClose={onClose}>
      <div className="stack">
        <p>
          <b>{item.title}</b> <span className="muted">· {item.clientName}</span>
        </p>
        {approving ? (
          <p className="muted">
            Approving lets this card be scheduled once posting is set up. Nothing is posted until it is scheduled on
            purpose.
          </p>
        ) : (
          <p className="muted">The card goes back one stage with your note.</p>
        )}
        <label className="field">
          <span>{approving ? 'Approved by' : 'Reviewed by'}</span>
          <input value={by} onChange={(e) => setBy(e.target.value)} placeholder="Your name" aria-label="Approved by" autoFocus />
        </label>
        <label className="field">
          <span>{approving ? 'Comments (optional)' : 'What needs to change'}</span>
          <textarea rows={3} value={comments} onChange={(e) => setComments(e.target.value)} aria-label="Comments" />
        </label>
        <ErrorNote error={error} />
        <div className="row">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className={approving ? 'btn primary' : 'btn'}
            disabled={busy || !by.trim() || (!approving && !comments.trim())}
            onClick={submit}
          >
            {approving ? 'Approve' : 'Send back'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
