import { useState } from 'react'
import type { TaskInput } from '@shared/crm'
import { api, unwrap } from '../lib/api'

/** One-line "add a task" row, optionally linked to a client, card or brief. */
export function TaskQuickAdd({ linkedType, linkedId, onAdded }: { linkedType?: TaskInput['linkedType']; linkedId?: string; onAdded: () => void }) {
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className="row"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!title.trim()) return
        try {
          await unwrap(api.tasks.create({ title, dueDate: due || undefined, linkedType, linkedId }))
          setTitle('')
          setDue('')
          setError(null)
          onAdded()
        } catch (err) {
          setError((err as Error).message)
        }
      }}
    >
      <input className="grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task" aria-label="New task" />
      <input type="date" className="date-in" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Task due date" />
      <button className="btn small" disabled={!title.trim()}>Add</button>
      {error && <span className="tiny error-box">{error}</span>}
    </form>
  )
}
