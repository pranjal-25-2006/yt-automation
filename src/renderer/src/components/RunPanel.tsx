import { useCallback, useEffect, useState } from 'react'
import { ITEM_STAGE_LABELS, RUN_STATUS_LABELS, type PipelineRun } from '@shared/runs'
import { TEMPLATE_IDS, TEMPLATE_INFO, type TemplateId } from '@shared/templates'
import { api, unwrap } from '../lib/api'
import { shortDate } from '../lib/format'
import { ErrorNote } from './Modal'

const OPEN = new Set(['queued', 'running', 'waiting_review', 'waiting_limit'])
const TONE: Record<string, string> = {
  done: 'ok',
  failed: 'err',
  waiting_limit: 'warn',
  waiting_review: 'warn'
}

/**
 * The Run tab: one prompt in, ideas, scripts and videos out. The run stops at Script review and
 * at Video review; approving happens on the board as before.
 */
export function RunPanel({ clientId, onOpenBoard }: { clientId: string; onOpenBoard: () => void }) {
  const [runs, setRuns] = useState<PipelineRun[]>([])
  const [prompt, setPrompt] = useState('')
  const [count, setCount] = useState(3)
  const [template, setTemplate] = useState<TemplateId | ''>('')
  const [durationS, setDurationS] = useState(30)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [plan, setPlan] = useState<boolean | null>(null)

  const load = useCallback(async () => {
    setRuns(await unwrap(api.runs.list(clientId)))
  }, [clientId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
    unwrap(api.settings.get()).then((s) => setPlan(s.aiBackend === 'claudeCode'), () => setPlan(null))
    // Start from the client's usual template and length.
    unwrap(api.styles.get(clientId)).then(
      (st) => {
        if (st.defaultTemplate) setTemplate(st.defaultTemplate)
        setDurationS(st.durationS)
      },
      () => undefined
    )
  }, [load, clientId])

  // Refresh while something is running, so steps show as they happen.
  const anyOpen = runs.some((r) => r.status === 'queued' || r.status === 'running')
  useEffect(() => {
    if (!anyOpen) return
    const t = setInterval(() => void load().catch(() => undefined), 3000)
    return () => clearInterval(t)
  }, [anyOpen, load])

  async function start() {
    setBusy(true)
    setError(null)
    try {
      await unwrap(api.runs.start({ clientId, prompt: prompt.trim(), count, template: template || undefined, durationS }))
      setPrompt('')
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="stack">
      <div className="card stack">
        <h3>Run the pipeline</h3>
        <p className="muted tiny">
          Write what you want made. The app makes the ideas, writes a script for each and puts them in Script review. Once you approve a script, it
          makes and renders the video and puts it in Video review. Nothing is approved or posted without you.
        </p>
        {plan === false && (
          <p className="muted tiny">
            Runs use your Anthropic API key and count toward this client's AI budget. You can switch to your Claude plan in Settings.
          </p>
        )}
        <label className="field">
          <span>What to make</span>
          <textarea
            aria-label="What to make"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="3 reels for wedding season: trial fittings, pastel lehengas, 10-day delivery"
          />
        </label>
        <div className="row wrap">
          <label className="field">
            <span>How many videos</span>
            <input aria-label="How many videos" type="number" min={1} max={10} value={count} onChange={(e) => setCount(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
          </label>
          <label className="field">
            <span>Template</span>
            <select aria-label="Template" value={template} onChange={(e) => setTemplate(e.target.value as TemplateId | '')}>
              <option value="">Let Claude pick for each idea</option>
              {TEMPLATE_IDS.map((t) => (
                <option key={t} value={t}>{TEMPLATE_INFO[t].label}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Length (seconds)</span>
            <input aria-label="Length in seconds" type="number" min={10} max={90} value={durationS} onChange={(e) => setDurationS(Math.max(10, Math.min(90, Number(e.target.value) || 30)))} />
          </label>
          <span className="grow" />
          <button className="btn primary" disabled={busy || prompt.trim().length < 3} onClick={() => void start()}>Run</button>
        </div>
        <ErrorNote error={error} />
      </div>

      {runs.length === 0 && <p className="muted">No runs yet for this client.</p>}
      {runs.map((r) => (
        <div key={r.id} className="card stack tight">
          <div className="row">
            <strong className="grow ellipsis" title={r.prompt}>{r.prompt}</strong>
            <span className="muted tiny">{shortDate(r.createdAt)}{r.source !== 'manual' ? ` · ${r.source === 'auto' ? 'Weekly auto run' : 'From client'}` : ''}</span>
          </div>
          <div className={`notice ${TONE[r.status] ?? ''}`}>
            {RUN_STATUS_LABELS[r.status]}
            {r.step && r.status !== 'done' ? `: ${r.step}` : ''}
            {r.status === 'waiting_limit' && r.retryAt ? ` It tries again at ${new Date(r.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}
            {r.error ? ` ${r.error}` : ''}
          </div>
          {r.items.length > 0 && (
            <ul className="run-items">
              {r.items.map((it) => (
                <li key={it.contentItemId} className="row">
                  <span className="grow ellipsis" title={it.title}>{it.title}</span>
                  <span className="tag">{TEMPLATE_INFO[it.template].label}</span>
                  <span className={it.stage === 'blocked' || it.stage === 'render_failed' ? 'tag err' : 'tag'}>{ITEM_STAGE_LABELS[it.stage]}</span>
                  {it.note && <span className="muted tiny" title={it.note}>{it.note}</span>}
                </li>
              ))}
            </ul>
          )}
          <div className="row">
            {r.items.some((i) => i.stage === 'script_review' || i.stage === 'video_review') && (
              <button className="btn small" onClick={onOpenBoard}>Review on the board</button>
            )}
            {OPEN.has(r.status) && r.status !== 'running' && (
              <button className="btn ghost small" onClick={() => void act(() => unwrap(api.runs.resume(r.id)))}>Try again now</button>
            )}
            {r.status === 'failed' && (
              <button className="btn ghost small" onClick={() => void act(() => unwrap(api.runs.resume(r.id)))}>Try again</button>
            )}
            {OPEN.has(r.status) && (
              <button className="btn ghost small" onClick={() => void act(() => unwrap(api.runs.cancel(r.id)))}>Stop</button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
