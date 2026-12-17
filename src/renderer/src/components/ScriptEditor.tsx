import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BUDGET_BLOCKED,
  DURATIONS,
  type AiResult,
  type Beat,
  type BudgetStatus,
  type ScriptBody,
  type ScriptSection,
  type ScriptVersion
} from '@shared/ai'
import { checkClaims } from '@shared/claims'
import type { Approval, ContentItem } from '@shared/crm'
import { LANGUAGES, type Client, type Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { stamp } from '../lib/format'
import { ErrorNote, Modal } from './Modal'

interface Props {
  item: ContentItem
  client?: Client
  settings: Settings
  onSettings: (s: Settings) => void
  onChanged: () => void
  onClose: () => void
}

const LANG_LABEL = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish' } as const
const SOURCE_LABEL = { generated: 'written by Claude', edited: 'edited', section: 'section rewrite', hook_choice: 'hook picked' } as const
const STATUS_LABEL = { draft: 'Draft', in_review: 'In review', approved: 'Approved', rejected: 'Changes requested' } as const
const EDITABLE_STAGES = ['idea', 'scripting', 'script_review']

type Pending = { label: string; run: (override: boolean) => Promise<Result> }
type Result = AiResult<ScriptVersion>

/** Writes, edits and reviews the script for one card. Every change is saved as a new version. */
export function ScriptEditor({ item, client, settings, onSettings, onChanged, onClose }: Props) {
  const [versions, setVersions] = useState<ScriptVersion[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<ScriptBody | null>(null)
  const [budget, setBudget] = useState<BudgetStatus | null>(null)
  const [history, setHistory] = useState<Approval[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<{ message: string; pending: Pending } | null>(null)
  // Generate form
  const [language, setLanguage] = useState<ScriptVersion['language']>(client?.language ?? settings.defaultLanguage)
  const [duration, setDuration] = useState(30)
  const [direction, setDirection] = useState('')
  const [instruction, setInstruction] = useState('')
  // Review
  const [reviewer, setReviewer] = useState(settings.approverName)
  const [comments, setComments] = useState('')

  const load = useCallback(async (select?: string) => {
    const list = await unwrap(api.scripts.list(item.id))
    setVersions(list)
    const pick = list.find((v) => v.id === select) ?? list[0]
    setSelectedId(pick?.id ?? null)
    setDraft(pick ? structuredClone(pick.body) : null)
    unwrap(api.costs.budget(item.clientId)).then(setBudget, () => {})
  }, [item.id, item.clientId])
  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  const current = versions?.find((v) => v.id === selectedId) ?? null
  useEffect(() => {
    if (current) unwrap(api.scripts.approvals(current.id)).then(setHistory, () => {})
  }, [current])

  const editable = !!current && current.status !== 'approved' && EDITABLE_STAGES.includes(item.status)
  const dirty = !!current && !!draft && JSON.stringify(draft) !== JSON.stringify(current.body)
  const claims = useMemo(() => (draft ? checkClaims(draft) : []), [draft])

  async function ai(p: Pending, override = false) {
    setBusy(p.label)
    setError(null)
    setNote(null)
    setBlocked(null)
    try {
      const r = await p.run(override)
      await load(r.data.id)
      onChanged()
      setNote(`Saved as v${r.data.version}. Cost ₹${r.meta.costInr.toFixed(2)}${r.meta.calls > 1 ? ` (${r.meta.calls} calls)` : ''}.${r.meta.budgetWarning ? ` ${r.meta.budgetWarning}` : ''}`)
    } catch (e) {
      const msg = (e as Error).message
      if (msg.startsWith(BUDGET_BLOCKED)) setBlocked({ message: msg.slice(BUDGET_BLOCKED.length).trim(), pending: p })
      else setError(msg)
    } finally {
      setBusy(null)
    }
  }

  async function plain(label: string, fn: () => Promise<ScriptVersion>) {
    setBusy(label)
    setError(null)
    setNote(null)
    try {
      const v = await fn()
      await load(v.id)
      onChanged()
      return v
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const generate: Pending = {
    label: 'Writing the script…',
    run: (override) =>
      unwrap(api.scripts.generate({ contentItemId: item.id, language, durationS: duration, direction: direction.trim() || undefined, override }))
  }
  const rewrite = (section: ScriptSection): Pending => ({
    label: `Rewriting the ${section === 'cta' ? 'CTA' : section}…`,
    run: (override) =>
      unwrap(api.scripts.regenerateSection({ scriptId: current!.id, section, instruction: instruction.trim() || undefined, override }))
  })

  const setBeat = (i: number, patch: Partial<Beat>) =>
    setDraft((d) => d && { ...d, beats: d.beats.map((b, j) => (j === i ? { ...b, ...patch } : b)) })

  const rememberName = async () => {
    if (reviewer.trim() && reviewer.trim() !== settings.approverName) onSettings(await unwrap(api.settings.update({ approverName: reviewer.trim() })))
  }

  const RewriteBtn = ({ section }: { section: ScriptSection }) =>
    editable ? (
      <button className="btn ghost small" disabled={!!busy || dirty} title={dirty ? 'Save your edits first' : undefined} onClick={() => ai(rewrite(section))}>
        Rewrite
      </button>
    ) : null

  return (
    <Modal title={`Script · ${item.title}`} onClose={onClose} wide>
      <div className="stack script-editor">
        {budget && (budget.level === 'warn' || budget.level === 'blocked') && (
          <div className={`notice ${budget.level === 'blocked' ? 'err' : 'warn'}`}>
            {client?.name ?? 'This client'} has used ₹{budget.spentInr.toFixed(0)} of its ₹{budget.budgetInr} AI budget this month
            {budget.level === 'blocked' ? '. New Claude calls need an override.' : '.'}
          </div>
        )}
        {blocked && (
          <div className="notice err stack">
            <span>{blocked.message} Running this goes over the budget you set.</span>
            <div className="row">
              <button className="btn danger" onClick={() => ai(blocked.pending, true)}>Run anyway</button>
              <button className="btn ghost" onClick={() => setBlocked(null)}>Cancel</button>
            </div>
          </div>
        )}
        {note && <div className="notice ok">{note}</div>}
        <ErrorNote error={error} />
        {busy && <div className="notice">{busy}</div>}

        {versions === null ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            {EDITABLE_STAGES.includes(item.status) && (
              <section className="card stack">
                <h3>{versions.length ? 'Write a fresh version' : 'Write the script'}</h3>
                <div className="row">
                  <label className="field">
                    <span>Language</span>
                    <select value={language} onChange={(e) => setLanguage(e.target.value as ScriptVersion['language'])}>
                      {LANGUAGES.map((l) => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>Length</span>
                    <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
                      {DURATIONS.map((d) => <option key={d} value={d}>{d} seconds</option>)}
                    </select>
                  </label>
                  <label className="field grow">
                    <span>Direction (optional)</span>
                    <input value={direction} maxLength={1000} onChange={(e) => setDirection(e.target.value)} placeholder="e.g. lead with the ₹99 offer, playful tone" />
                  </label>
                </div>
                <div className="row">
                  <button className="btn primary" disabled={!!busy} onClick={() => ai(generate)}>
                    {versions.length ? 'Write new version' : 'Write script with Claude'}
                  </button>
                  <span className="muted tiny">Uses {settings.aiModels.standard}. Cost is logged against {client?.name ?? 'the client'}.</span>
                </div>
              </section>
            )}

            {current && draft && (
              <>
                <div className="row">
                  <select className="inline-select" aria-label="Version" value={current.id} onChange={(e) => load(e.target.value)}>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.version} · {SOURCE_LABEL[v.source]} · {STATUS_LABEL[v.status]} · {stamp(v.createdAt)}
                      </option>
                    ))}
                  </select>
                  <span className={`stage-pill st-${current.status}`}>{STATUS_LABEL[current.status]}</span>
                  <span className="muted tiny">{LANG_LABEL[current.language]} · {current.body.durationS}s{current.changeNote ? ` · ${current.changeNote}` : ''}</span>
                </div>

                {claims.length > 0 && (
                  <div className="notice warn">
                    <b>Check these lines before review.</b> The app never promises followers, views or sales.
                    <ul>{claims.map((c, i) => <li key={i}>{c.where}: “{c.text}” {c.why}</li>)}</ul>
                  </div>
                )}

                {editable && (
                  <label className="field">
                    <span>Instruction for rewrites (optional)</span>
                    <input value={instruction} maxLength={1000} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. more playful, mention free alteration" />
                  </label>
                )}

                <section className="stack">
                  <div className="row"><h3 className="grow">Hook</h3><RewriteBtn section="hooks" /></div>
                  {draft.hookVariants.map((h, i) => (
                    <label key={i} className={`hook-option${draft.hook === h ? ' chosen' : ''}`}>
                      <input type="radio" name="hook" checked={draft.hook === h} disabled={!editable} onChange={() => setDraft({ ...draft, hook: h })} />
                      <input
                        className="grow"
                        value={h}
                        disabled={!editable}
                        aria-label={`Hook option ${i + 1}`}
                        onChange={(e) => {
                          const hv = draft.hookVariants.map((x, j) => (j === i ? e.target.value : x))
                          setDraft({ ...draft, hookVariants: hv, hook: draft.hook === h ? e.target.value : draft.hook })
                        }}
                      />
                    </label>
                  ))}
                </section>

                <section className="stack">
                  <div className="row"><h3 className="grow">Beats</h3><RewriteBtn section="beats" /></div>
                  {draft.beats.map((b, i) => (
                    <div key={i} className="beat">
                      <div className="row">
                        <b className="beat-n">{i + 1}</b>
                        <input className="grow" value={b.onScreenText} disabled={!editable} maxLength={140} aria-label={`Beat ${i + 1} on-screen text`} placeholder="On-screen text" onChange={(e) => setBeat(i, { onScreenText: e.target.value })} />
                        {editable && draft.beats.length > 2 && (
                          <button className="btn ghost small" aria-label={`Remove beat ${i + 1}`} onClick={() => setDraft({ ...draft, beats: draft.beats.filter((_, j) => j !== i) })}>✕</button>
                        )}
                      </div>
                      <textarea rows={2} value={b.voiceover} disabled={!editable} maxLength={600} aria-label={`Beat ${i + 1} voiceover`} placeholder="Voiceover" onChange={(e) => setBeat(i, { voiceover: e.target.value })} />
                      <input value={b.visual} disabled={!editable} maxLength={400} aria-label={`Beat ${i + 1} visual`} placeholder="Visual" className="muted" onChange={(e) => setBeat(i, { visual: e.target.value })} />
                    </div>
                  ))}
                  {editable && draft.beats.length < 12 && (
                    <button className="btn ghost small" onClick={() => setDraft({ ...draft, beats: [...draft.beats, { onScreenText: '', voiceover: '', visual: '' }] })}>Add beat</button>
                  )}
                </section>

                <section className="stack">
                  <div className="row"><h3 className="grow">CTA</h3><RewriteBtn section="cta" /></div>
                  <input value={draft.cta} disabled={!editable} maxLength={300} aria-label="CTA" onChange={(e) => setDraft({ ...draft, cta: e.target.value })} />
                </section>

                <section className="stack">
                  <div className="row"><h3 className="grow">Caption and hashtags</h3><RewriteBtn section="caption" /></div>
                  <textarea rows={4} value={draft.caption} disabled={!editable} maxLength={2200} aria-label="Caption" onChange={(e) => setDraft({ ...draft, caption: e.target.value })} />
                  <input
                    value={draft.hashtags.map((t) => `#${t}`).join(' ')}
                    disabled={!editable}
                    aria-label="Hashtags"
                    onChange={(e) => setDraft({ ...draft, hashtags: e.target.value.split(/[\s,]+/).map((t) => t.replace(/^#+/, '')).filter(Boolean).slice(0, 30) })}
                  />
                </section>

                {editable && (
                  <div className="row">
                    <button
                      className="btn primary"
                      disabled={!!busy || !dirty}
                      onClick={() => plain('Saving…', () => unwrap(api.scripts.edit({ scriptId: current.id, body: draft })))}
                    >
                      Save as new version
                    </button>
                    {dirty && <button className="btn ghost" onClick={() => setDraft(structuredClone(current.body))}>Undo edits</button>}
                  </div>
                )}

                <section className="card stack">
                  <h3>Review</h3>
                  {current.status === 'approved' && <div className="notice ok">This version is approved. The card moved to Editing.</div>}
                  {(current.status === 'draft' || current.status === 'rejected') && EDITABLE_STAGES.includes(item.status) && (
                    <div className="row">
                      <button className="btn" disabled={!!busy || dirty} onClick={() => plain('Sending for review…', () => unwrap(api.scripts.sendForReview(current.id)))}>
                        Send v{current.version} for review
                      </button>
                      {dirty && <span className="muted tiny">Save your edits first.</span>}
                    </div>
                  )}
                  {current.status === 'in_review' && (
                    <>
                      <div className="grid2">
                        <label className="field">
                          <span>Reviewed by</span>
                          <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="Your name" aria-label="Reviewed by" />
                        </label>
                        <label className="field">
                          <span>Comments (needed to request changes)</span>
                          <input value={comments} onChange={(e) => setComments(e.target.value)} aria-label="Review comments" />
                        </label>
                      </div>
                      <div className="row">
                        <button
                          className="btn primary"
                          disabled={!!busy || !reviewer.trim() || dirty}
                          onClick={async () => {
                            await rememberName()
                            await plain('Approving…', () => unwrap(api.scripts.approve({ scriptId: current.id, approvedBy: reviewer, comments: comments.trim() || undefined })))
                            setComments('')
                          }}
                        >
                          Approve script
                        </button>
                        <button
                          className="btn"
                          disabled={!!busy || !reviewer.trim() || !comments.trim()}
                          onClick={async () => {
                            await rememberName()
                            await plain('Sending back…', () => unwrap(api.scripts.requestChanges({ scriptId: current.id, by: reviewer, comments })))
                            setComments('')
                          }}
                        >
                          Request changes
                        </button>
                      </div>
                    </>
                  )}
                  {history.length > 0 && (
                    <ul className="history">
                      {history.map((h) => (
                        <li key={h.id} className={`h-${h.decision}`}>
                          <b>{h.decision === 'approved' ? 'Approved' : 'Changes requested'}</b> by {h.approvedBy} <span className="muted tiny">· {stamp(h.createdAt)}</span>
                          {h.comments && <div className="muted">{h.comments}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
