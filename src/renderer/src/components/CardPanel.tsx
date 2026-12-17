import { useCallback, useEffect, useState } from 'react'
import { FREE_STAGES, type Approval, type ContentItem, type Task } from '@shared/crm'
import { PIPELINE_LABELS } from '@shared/pipeline'
import type { Client, Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { dueTone, shortDate, stamp } from '../lib/format'
import { ContentForm } from './ContentForm'
import { ErrorNote } from './Modal'
import { ReviewDialog } from './ReviewDialog'
import { ScriptEditor } from './ScriptEditor'
import type { ScriptVersion } from '@shared/ai'
import { TaskQuickAdd } from './TaskQuickAdd'
import { VideoEditor } from './VideoEditor'
import { PostPanel } from './PostPanel'
import { TEMPLATE_INFO, type VideoVersion } from '@shared/templates'

interface Props {
  item: ContentItem
  clients: Client[]
  settings: Settings
  onSettings: (s: Settings) => void
  onChanged: () => void
  onClose: () => void
}

const DECISION: Record<Approval['decision'], string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  reopened: 'Approval voided'
}

/** Side panel for one card: details, stage, review actions, approval history and tasks. */
export function CardPanel({ item: initial, clients, settings, onSettings, onChanged, onClose }: Props) {
  const [item, setItem] = useState(initial)
  const [editing, setEditing] = useState(false)
  const [history, setHistory] = useState<Approval[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [review, setReview] = useState<'approve' | 'changes' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scripts, setScripts] = useState<ScriptVersion[]>([])
  const [scriptOpen, setScriptOpen] = useState(false)
  const [videos, setVideos] = useState<VideoVersion[]>([])
  const [videoOpen, setVideoOpen] = useState(false)

  const load = useCallback(() => {
    unwrap(api.content.approvals(item.id)).then(setHistory, () => {})
    unwrap(api.tasks.list({ linkedType: 'content_item', linkedId: item.id })).then(setTasks, () => {})
    unwrap(api.scripts.list(item.id)).then(setScripts, () => {})
    unwrap(api.videos.list(item.id)).then(setVideos, () => {})
  }, [item.id])
  useEffect(load, [load])
  useEffect(() => setItem(initial), [initial])

  const changed = (next: ContentItem) => {
    setItem(next)
    load()
    onChanged()
  }

  const canApprove = item.status === 'video_review'
  // Script review is done on the script itself once one exists.
  const canRequest = ['video_review', 'approved'].includes(item.status) || (item.status === 'script_review' && scripts.length === 0)
  const latest = scripts[0]
  const approvedScript = scripts.find((v) => v.status === 'approved')
  const latestVideo = videos[0]
  const inReview = videos.find((v) => v.reviewAt && v.status === 'ready')
  const approvedVideo = videos.find((v) => v.status === 'approved')
  const movable = (FREE_STAGES as readonly string[]).includes(item.status) || item.status === 'approved'

  return (
    <aside className="panel" aria-label="Card details">
      <div className="row">
        <span className={`stage-pill s-${item.status}`}>{PIPELINE_LABELS[item.status]}</span>
        <span className="grow" />
        <button className="btn ghost small" onClick={onClose} aria-label="Close panel">
          ✕
        </button>
      </div>

      {editing ? (
        <ContentForm
          clients={clients}
          initial={item}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (input) => {
            changed(await unwrap(api.content.update(item.id, input)))
            setEditing(false)
          }}
        />
      ) : (
        <div className="stack">
          <div>
            <h2>{item.title}</h2>
            <p className="muted tiny">{item.clientName}{item.format ? ` · ${item.format}` : ''}</p>
          </div>
          {item.hook && <p><span className="muted">Hook: </span>{item.hook}</p>}
          {item.angle && <p><span className="muted">Angle: </span>{item.angle}</p>}
          {item.dueDate && <p className={`due ${dueTone(item.dueDate)}`}>Due {shortDate(item.dueDate)}</p>}
          {item.notes && <p className="pre">{item.notes}</p>}
          <div className="row">
            <button className="btn small" onClick={() => setEditing(true)}>Edit details</button>
            {movable && (
              <select
                className="inline-select"
                aria-label="Move to stage"
                value=""
                onChange={async (e) => {
                  setError(null)
                  try {
                    changed(await unwrap(api.content.move({ id: item.id, status: e.target.value as ContentItem['status'], index: 0 })))
                  } catch (err) {
                    setError((err as Error).message)
                  }
                }}
              >
                <option value="">Move to…</option>
                {FREE_STAGES.filter((s) => s !== item.status).map((s) => (
                  <option key={s} value={s}>{PIPELINE_LABELS[s]}</option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}

      <section className="stack">
        <h3>Script</h3>
        {latest ? (
          <p className="tiny">
            v{latest.version} · {{ draft: 'Draft', in_review: 'In review', approved: 'Approved', rejected: 'Changes requested' }[latest.status]}
            {approvedScript && approvedScript.id !== latest.id ? ` · v${approvedScript.version} approved` : ''}
            <br />
            <span className="muted">{latest.body.hook}</span>
          </p>
        ) : (
          <p className="muted tiny">No script yet.</p>
        )}
        <div className="row">
          <button className={latest ? 'btn small' : 'btn primary small'} onClick={() => setScriptOpen(true)}>
            {latest ? 'Open script' : 'Write script'}
          </button>
        </div>
      </section>

      <section className="stack">
        <h3>Video</h3>
        {latestVideo ? (
          <p className="tiny">
            v{latestVideo.version} · {latestVideo.template ? TEMPLATE_INFO[latestVideo.template].label : 'Custom animation'} · {latestVideo.aspect}
            <br />
            <span className="muted">
              {inReview ? `v${inReview.version} is in review` : approvedVideo ? `v${approvedVideo.version} approved` : { draft: 'Draft', rendering: 'Rendering', ready: 'Rendered', failed: 'Render failed', approved: 'Approved', rejected: 'Changes requested' }[latestVideo.status]}
            </span>
          </p>
        ) : (
          <p className="muted tiny">No video yet.</p>
        )}
        <div className="row">
          <button className={latestVideo ? 'btn small' : 'btn primary small'} onClick={() => setVideoOpen(true)}>
            {latestVideo ? 'Open video' : 'Make video'}
          </button>
        </div>
      </section>

      <section className="stack">
        <h3>Review</h3>
        {canApprove && inReview && (
          <p className="tiny">Approving locks video v{inReview.version} ({inReview.fileName}).</p>
        )}
        {item.status === 'approved' && <div className="notice ok">Approved. Schedule it in the Post section below.</div>}
        {item.status === 'script_review' && scripts.length > 0 && <p className="muted tiny">Approve or send back the script from the script window.</p>}
        {!canApprove && !canRequest && item.status !== 'script_review' && item.status !== 'approved' && (
          <p className="muted tiny">Scripts are reviewed in the script window. Videos are approved here from Video review.</p>
        )}
        <div className="row">
          {canApprove && <button className="btn primary" onClick={() => setReview('approve')}>Approve</button>}
          {canRequest && <button className="btn" onClick={() => setReview('changes')}>Request changes</button>}
        </div>
        {history.length > 0 && (
          <ul className="history">
            {history.map((h) => (
              <li key={h.id} className={`h-${h.decision}`}>
                <b>{DECISION[h.decision]}</b> by {h.approvedBy} <span className="muted tiny">· {stamp(h.createdAt)}</span>
                {h.comments && <div className="muted">{h.comments}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {['approved', 'scheduled', 'published', 'reported'].includes(item.status) && (
        <PostPanel item={item} settings={settings} onSettings={onSettings} onChanged={() => { load(); onChanged() }} />
      )}

      <section className="stack">
        <h3>Tasks</h3>
        {tasks.map((t) => (
          <label key={t.id} className="row task-line">
            <input
              type="checkbox"
              checked={t.status === 'done'}
              onChange={async () => {
                await unwrap(api.tasks.setStatus(t.id, t.status === 'done' ? 'todo' : 'done'))
                load()
              }}
            />
            <span className={t.status === 'done' ? 'done-text grow' : 'grow'}>{t.title}</span>
            {t.dueDate && <span className={`due tiny ${dueTone(t.dueDate)}`}>{shortDate(t.dueDate)}</span>}
          </label>
        ))}
        <TaskQuickAdd linkedType="content_item" linkedId={item.id} onAdded={load} />
      </section>

      <ErrorNote error={error} />
      {(FREE_STAGES as readonly string[]).includes(item.status) && (
        <button
          className="btn ghost small danger"
          onClick={async () => {
            if (!confirm(`Delete "${item.title}"? This can't be undone.`)) return
            try {
              await unwrap(api.content.remove(item.id))
              onChanged()
              onClose()
            } catch (err) {
              setError((err as Error).message)
            }
          }}
        >
          Delete card
        </button>
      )}

      {scriptOpen && (
        <ScriptEditor
          item={item}
          client={clients.find((c) => c.id === item.clientId)}
          settings={settings}
          onSettings={onSettings}
          onChanged={() => {
            load()
            onChanged()
          }}
          onClose={() => setScriptOpen(false)}
        />
      )}

      {videoOpen && (
        <VideoEditor
          item={item}
          client={clients.find((c) => c.id === item.clientId)}
          settings={settings}
          onChanged={() => {
            load()
            onChanged()
          }}
          onClose={() => {
            setVideoOpen(false)
            load()
          }}
        />
      )}

      {review && (
        <ReviewDialog
          item={item}
          mode={review}
          settings={settings}
          onSettings={onSettings}
          onClose={() => setReview(null)}
          onDone={(next) => {
            setReview(null)
            changed(next)
          }}
        />
      )}
    </aside>
  )
}
