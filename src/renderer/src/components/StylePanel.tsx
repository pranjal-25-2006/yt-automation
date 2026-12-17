import { useCallback, useEffect, useState } from 'react'
import type { PostingAccount } from '@shared/posting'
import { WEEKDAYS, type ClientStyle, type StyleDestination } from '@shared/runs'
import { TEMPLATE_IDS, TEMPLATE_INFO, type TemplateId } from '@shared/templates'
import { api, unwrap } from '../lib/api'
import { shortDate } from '../lib/format'
import { ErrorNote } from './Modal'

const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`

/**
 * The Style tab: the client's video style ("training"), its posting plan and the weekly auto run.
 * Claude reads the style on every run. The auto run makes next week's videos; nothing is posted
 * until they are approved on the This week tab.
 */
export function StylePanel({ clientId }: { clientId: string }) {
  const [style, setStyle] = useState<ClientStyle | null>(null)
  const [accounts, setAccounts] = useState<PostingAccount[]>([])
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState<'learn' | 'save' | null>(null)

  const load = useCallback(async () => {
    setStyle(await unwrap(api.styles.get(clientId)))
    const conns = await unwrap(api.posting.connections(clientId))
    setAccounts(conns.flatMap((c) => c.accounts).filter((a) => a.enabled))
  }, [clientId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  if (!style) return <ErrorNote error={error} />
  const set = (patch: Partial<ClientStyle>) => {
    setSaved(false)
    setStyle({ ...style, ...patch })
  }

  async function learn() {
    setBusy('learn')
    setError(null)
    try {
      setStyle(await unwrap(api.styles.learn({ clientId, description: description.trim() })))
      setSaved(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    if (!style) return
    setBusy('save')
    setError(null)
    try {
      const { clientId: _c, trainedAt: _t, updatedAt: _u, ...input } = style
      setStyle(await unwrap(api.styles.update(clientId, input)))
      setSaved(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const toggleDay = (d: number) => set({ postDays: style.postDays.includes(d) ? style.postDays.filter((x) => x !== d) : [...style.postDays, d] })
  const destValue = style.destination?.kind === 'account' ? style.destination.accountId : style.destination ? 'manual' : ''
  const setDest = (v: string) => {
    const dest: StyleDestination | null = v === '' ? null : v === 'manual' ? { kind: 'manual' } : { kind: 'account', accountId: v }
    set({ destination: dest })
  }

  return (
    <div className="stack">
      <div className="card stack">
        <h3>Video style</h3>
        <p className="muted tiny">
          Tell Claude what this client's videos should feel like. It reads your words, the saved references and the scripts you approved, and writes a
          style that every run follows. You can edit it after.
        </p>
        <label className="field">
          <span>What should the videos feel like?</span>
          <textarea
            aria-label="What should the videos feel like"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Explainer reels with 2D animation, fast cuts, Hinglish, end with 'Comment ADS'"
          />
        </label>
        <div className="row">
          <span className="muted tiny grow">{style.trainedAt ? `Learned on ${shortDate(style.trainedAt)}` : 'Not learned yet'}</span>
          <button className="btn" disabled={busy !== null} onClick={() => void learn()}>{busy === 'learn' ? 'Learning…' : style.trainedAt ? 'Learn again' : 'Learn style'}</button>
        </div>
        <label className="field">
          <span>Style Claude follows</span>
          <textarea aria-label="Style Claude follows" rows={8} value={style.summary} onChange={(e) => set({ summary: e.target.value })} placeholder="Learn the style above, or write it yourself." />
        </label>
        <div className="row wrap">
          <label className="field">
            <span>Usual template</span>
            <select aria-label="Usual template" value={style.defaultTemplate ?? ''} onChange={(e) => set({ defaultTemplate: (e.target.value || null) as TemplateId | null })}>
              <option value="">Let Claude pick</option>
              {TEMPLATE_IDS.map((t) => (
                <option key={t} value={t}>{TEMPLATE_INFO[t].label}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Usual length (seconds)</span>
            <input aria-label="Usual length in seconds" type="number" min={10} max={90} value={style.durationS} onChange={(e) => set({ durationS: Math.max(10, Math.min(90, Number(e.target.value) || 30)) })} />
          </label>
        </div>
      </div>

      <div className="card stack">
        <h3>Posting plan</h3>
        <div className="row wrap" role="group" aria-label="Posting days">
          {WEEKDAYS.map((name, d) => (
            <label key={name} className="check-row">
              <input type="checkbox" checked={style.postDays.includes(d)} onChange={() => toggleDay(d)} />
              {name}
            </label>
          ))}
        </div>
        <div className="row wrap">
          {style.postTimes.map((t, i) => (
            <label key={i} className="field">
              <span>Time {i + 1} (India)</span>
              <input
                aria-label={`Posting time ${i + 1}`}
                type="time"
                value={t}
                onChange={(e) => set({ postTimes: style.postTimes.map((x, j) => (j === i ? e.target.value : x)) })}
              />
            </label>
          ))}
          {style.postTimes.length < 3 && (
            <button className="btn ghost small" onClick={() => set({ postTimes: [...style.postTimes, '07:00'] })}>Add a time</button>
          )}
          {style.postTimes.length > 1 && (
            <button className="btn ghost small" onClick={() => set({ postTimes: style.postTimes.slice(0, -1) })}>Remove last time</button>
          )}
        </div>
        <label className="field">
          <span>Post to</span>
          <select aria-label="Post to" value={destValue} onChange={(e) => setDest(e.target.value)}>
            <option value="">Choose when approving</option>
            <option value="manual">I post by hand (export the files)</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{`${a.platform} · ${a.displayName ?? a.handle ?? a.channelId} (${a.provider})`}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="card stack">
        <h3>Weekly auto run</h3>
        <p className="muted tiny">
          Once a week the app makes the next week's videos, one per open posting slot, and stops at Script review and Video review as usual. You
          approve the whole week at once on the This week tab. The app has to be open at that time.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={style.autoOn} onChange={(e) => set({ autoOn: e.target.checked })} />
          Make next week's videos automatically
        </label>
        <div className="row wrap">
          <label className="field">
            <span>On</span>
            <select aria-label="Auto run day" value={style.planDay} onChange={(e) => set({ planDay: Number(e.target.value) })}>
              {WEEKDAYS.map((name, d) => (
                <option key={name} value={d}>{name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>At (India)</span>
            <select aria-label="Auto run hour" value={style.planHour} onChange={(e) => set({ planHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{hourLabel(h)}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>What to make each week (optional)</span>
          <textarea
            aria-label="What to make each week"
            rows={2}
            value={style.weeklyPrompt}
            onChange={(e) => set({ weeklyPrompt: e.target.value })}
            placeholder="Next week's posts in the brand's usual style"
          />
        </label>
      </div>

      <div className="row">
        <ErrorNote error={error} />
        <span className="grow" />
        {saved && <span className="muted tiny">Saved</span>}
        <button className="btn primary" disabled={busy !== null} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save style'}</button>
      </div>
    </div>
  )
}
