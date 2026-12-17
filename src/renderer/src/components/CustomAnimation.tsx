import { useEffect, useState } from 'react'
import { BUDGET_BLOCKED } from '@shared/ai'
import { MAX_ANIMATION_SECONDS, MAX_AUTO_FIXES, MIN_ANIMATION_SECONDS, type Animation } from '@shared/animation'
import type { ContentItem } from '@shared/crm'
import type { Aspect, VideoVersion } from '@shared/templates'
import { api, unwrap } from '../lib/api'

const ASPECTS: Array<{ a: Aspect; label: string }> = [
  { a: '9:16', label: '9:16 Reel' },
  { a: '1:1', label: '1:1 Square' },
  { a: '4:5', label: '4:5 Feed' }
]

interface Shared {
  item: ContentItem
  busy: string | null
  act: <T>(label: string, fn: () => Promise<T>) => Promise<T | undefined>
  setNote: (n: string | null) => void
}

const costLine = (meta: { costInr: number; calls: number; budgetWarning?: string }) =>
  `Cost ₹${meta.costInr.toFixed(2)} over ${meta.calls} ${meta.calls === 1 ? 'call' : 'calls'}.${meta.budgetWarning ? ` ${meta.budgetWarning}` : ''}`

/** On the "New version" screen: ask Claude for a new animation, or fill a saved template. */
export function NewCustomAnimation({ item, busy, act, setNote, defaultAspect, onCreated }: Shared & { defaultAspect: Aspect; onCreated: (videoId: string) => Promise<void> }) {
  const [aspect, setAspect] = useState<Aspect>(defaultAspect)
  const [seconds, setSeconds] = useState<string>('')
  const [direction, setDirection] = useState('')
  const [blocked, setBlocked] = useState<string | null>(null)
  const [templates, setTemplates] = useState<Animation[]>([])
  const [chosen, setChosen] = useState<Animation | null>(null)
  const [text, setText] = useState<Record<string, string>>({})

  useEffect(() => {
    unwrap(api.animations.templates(item.clientId)).then(setTemplates, () => {})
  }, [item.clientId])

  const write = (override = false) =>
    act('Claude is writing the animation code. This uses your strongest model and can take a minute or two…', async () => {
      setBlocked(null)
      try {
        const n = Number(seconds)
        const r = await unwrap(
          api.animations.write({
            contentItemId: item.id,
            aspect,
            durationSeconds: seconds && Number.isFinite(n) ? Math.min(MAX_ANIMATION_SECONDS, Math.max(MIN_ANIMATION_SECONDS, n)) : undefined,
            direction: direction.trim() || undefined,
            override
          })
        )
        await onCreated(r.data.video.id)
        setNote(r.data.video.status === 'failed' ? `Claude's code did not pass the checks. ${costLine(r.meta)}` : `Code checked and rendering. ${costLine(r.meta)}`)
      } catch (e) {
        const msg = (e as Error).message
        if (msg.startsWith(BUDGET_BLOCKED)) setBlocked(msg.slice(BUDGET_BLOCKED.length).trim())
        else throw e
      }
    })

  const useTemplate = () =>
    act('Rendering from the template…', async () => {
      if (!chosen) return
      const r = await unwrap(api.animations.fromTemplate({ templateId: chosen.id, contentItemId: item.id, slots: text }))
      await onCreated(r.video.id)
      setNote(`Rendering "${chosen.templateName}" with your text. No Claude call.`)
    })

  return (
    <div className="stack custom-new">
      <h3>Custom animation</h3>
      <p className="muted tiny">
        Claude writes a new animation in code from the approved script. The app checks the code, renders it in a locked worker with no internet, and asks Claude to fix it (up to {MAX_AUTO_FIXES} times) if it fails.
      </p>
      <div className="row wrap">
        <div className="seg" role="group" aria-label="Animation size">
          {ASPECTS.map((x) => (
            <button key={x.a} className={x.a === aspect ? 'on' : ''} onClick={() => setAspect(x.a)}>
              {x.label}
            </button>
          ))}
        </div>
        <label className="field inline">
          <span>Length (s, empty = script length)</span>
          <input type="number" min={MIN_ANIMATION_SECONDS} max={MAX_ANIMATION_SECONDS} step={1} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
        </label>
      </div>
      <textarea
        rows={3}
        maxLength={1000}
        placeholder="What should it look like? e.g. price drops from ₹40,000 to ₹999 like a falling counter, confetti at the end"
        value={direction}
        onChange={(e) => setDirection(e.target.value)}
      />
      <div className="row">
        <button className="btn primary" disabled={!!busy} onClick={() => write()}>
          Write with Claude
        </button>
      </div>
      {blocked && (
        <div className="notice err row">
          <span className="grow">{blocked} Running this goes over the budget you set.</span>
          <button className="btn danger" onClick={() => write(true)}>
            Run anyway
          </button>
        </div>
      )}

      <h3>Saved animation templates</h3>
      {!templates.length && <p className="muted tiny">None yet. Save a custom animation that rendered well, then reuse it here with new text and no Claude call.</p>}
      {templates.length > 0 && (
        <div className="stack">
          <select
            value={chosen?.id ?? ''}
            onChange={(e) => {
              const t = templates.find((x) => x.id === e.target.value) ?? null
              setChosen(t)
              setText(Object.fromEntries((t?.slots ?? []).map((s) => [s.key, s.text])))
            }}
          >
            <option value="">Pick a template…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.templateName} · {t.aspect} · {t.durationS} s
              </option>
            ))}
          </select>
          {chosen && (
            <>
              {chosen.slots.map((s) => (
                <label key={s.key} className="field">
                  <span>
                    {s.label} ({(text[s.key] ?? '').length}/{s.maxChars})
                  </span>
                  <input maxLength={s.maxChars} value={text[s.key] ?? ''} onChange={(e) => setText((t) => ({ ...t, [s.key]: e.target.value }))} />
                </label>
              ))}
              <div className="row">
                <button className="btn" disabled={!!busy} onClick={useTemplate}>
                  Render with this text
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The form column for a custom version: slot text, changes in words, save as template, the code. */
export function CustomAnimationPanel({ item, busy, act, setNote, video, onChanged }: Shared & { video: VideoVersion; onChanged: (videoId?: string) => Promise<void> }) {
  const [animation, setAnimation] = useState<Animation | null>(null)
  const [text, setText] = useState<Record<string, string>>({})
  const [direction, setDirection] = useState('')
  const [blocked, setBlocked] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [showCode, setShowCode] = useState(false)
  const animationId = typeof video.props.animationId === 'string' ? video.props.animationId : null
  const typed = (video.props.slots ?? {}) as Record<string, string>
  const editable = video.status !== 'approved' && video.status !== 'rendering'

  useEffect(() => {
    if (!animationId) return
    unwrap(api.animations.get(animationId)).then((a) => {
      setAnimation(a)
      setText(Object.fromEntries(a.slots.map((s) => [s.key, typed[s.key] ?? s.text])))
      setName(a.templateName ?? '')
    }, () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationId, video.updatedAt])

  if (!animation) return <p className="muted tiny">Loading the animation…</p>
  const dirty = animation.slots.some((s) => (text[s.key] ?? '') !== (typed[s.key] ?? s.text))

  const saveText = () =>
    act('Saving the text…', async () => {
      const v = await unwrap(api.animations.setSlots({ videoId: video.id, slots: text }))
      await onChanged(v.id)
      setNote('Text saved. Render again to see it.')
    })

  const revise = (override = false) =>
    act('Claude is changing the animation…', async () => {
      setBlocked(null)
      try {
        const r = await unwrap(api.animations.revise({ animationId: animation.id, direction: direction.trim(), override }))
        setDirection('')
        await onChanged(r.data.video.id)
        setNote(`New version v${r.data.video.version}. ${costLine(r.meta)}`)
      } catch (e) {
        const msg = (e as Error).message
        if (msg.startsWith(BUDGET_BLOCKED)) setBlocked(msg.slice(BUDGET_BLOCKED.length).trim())
        else throw e
      }
    })

  const saveTemplate = () =>
    act('Saving the template…', async () => {
      const a = await unwrap(api.animations.saveTemplate({ animationId: animation.id, name: name.trim() }))
      setAnimation(a)
      setNote(`Saved as "${a.templateName}". Use it from New version with new text.`)
    })

  const rendered = video.status === 'ready' || video.status === 'approved' || video.status === 'rejected'

  return (
    <div className="stack">
      <div className="row wrap">
        <h3>
          v{video.version} · Custom animation · {animation.title}
        </h3>
        <span className="grow" />
        <span className="tag">
          {animation.aspect} · {animation.durationS} s
        </span>
      </div>
      {animation.notes && <p className="tiny">{animation.notes}</p>}
      {animation.fixes > 0 && <p className="muted tiny">Claude fixed this code automatically {animation.fixes === 1 ? 'once' : `${animation.fixes} times`} before it passed.</p>}
      {animation.fromTemplateId && <p className="muted tiny">Made from a saved template, with no Claude call.</p>}
      {!editable && (
        <div className="notice warn">{video.status === 'approved' ? 'This version is approved and locked. Make a new version to change it.' : 'Rendering. Editing opens again when it finishes.'}</div>
      )}

      <h3>On-screen text</h3>
      {animation.slots.map((s) => (
        <label key={s.key} className="field">
          <span>
            {s.label} ({(text[s.key] ?? '').length}/{s.maxChars})
          </span>
          <input maxLength={s.maxChars} disabled={!editable} value={text[s.key] ?? ''} onChange={(e) => setText((t) => ({ ...t, [s.key]: e.target.value }))} />
        </label>
      ))}
      {editable && (
        <div className="row">
          <button className="btn" disabled={!!busy || !dirty} onClick={saveText}>
            Save text
          </button>
        </div>
      )}

      {video.status !== 'rendering' && (
        <>
          <h3>Change it</h3>
          <div className="row">
            <input
              className="grow"
              maxLength={1000}
              placeholder="e.g. slower, bigger price, add a ticking counter"
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            />
            <button className="btn" disabled={!!busy || !direction.trim()} onClick={() => revise()}>
              Ask Claude
            </button>
          </div>
          <p className="muted tiny">Makes a new version with new code. This one stays as it is.</p>
          {blocked && (
            <div className="notice err row">
              <span className="grow">{blocked} Running this goes over the budget you set.</span>
              <button className="btn danger" onClick={() => revise(true)}>
                Run anyway
              </button>
            </div>
          )}
        </>
      )}

      {rendered && !animation.error && (
        <>
          <h3>Reuse it</h3>
          <div className="row">
            <input className="grow" maxLength={60} placeholder="Template name, e.g. Price drop" value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn" disabled={!!busy || !name.trim()} onClick={saveTemplate}>
              {animation.templateName ? 'Rename template' : 'Save as template'}
            </button>
          </div>
        </>
      )}

      <button className="btn ghost small" onClick={() => setShowCode((s) => !s)}>
        {showCode ? 'Hide the code' : 'Show the code'}
      </button>
      {showCode && <pre className="code-view">{animation.code}</pre>}
      <p className="muted tiny">
        For {item.title}. The code can't reach the internet or your files: it runs only in the render worker.
      </p>
    </div>
  )
}
