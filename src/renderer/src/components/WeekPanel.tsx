import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PostingAccount } from '@shared/posting'
import type { StyleDestination, WeekOverview, WeekResult } from '@shared/runs'
import { api, unwrap } from '../lib/api'
import { ErrorNote, Modal } from './Modal'

const slotKey = (s: { date: string; time: string }) => `${s.date} ${s.time}`
function slotLabel(key: string): string {
  const [date, time] = key.split(' ')
  const d = new Date(`${date}T00:00:00Z`)
  const day = d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  const [h, m] = time!.split(':').map(Number)
  return `${day}, ${h! % 12 === 0 ? 12 : h! % 12}:${String(m).padStart(2, '0')} ${h! < 12 ? 'AM' : 'PM'}`
}

/**
 * The This week tab: approve the week's scripts in one go, then approve the week's videos and
 * schedule each into a posting slot. A confirmation lists every post before anything is scheduled.
 */
export function WeekPanel({ clientId, onOpenBoard }: { clientId: string; onOpenBoard: () => void }) {
  const [data, setData] = useState<WeekOverview | null>(null)
  const [accounts, setAccounts] = useState<PostingAccount[]>([])
  const [approver, setApprover] = useState('')
  const [pickedScripts, setPickedScripts] = useState<Set<string>>(new Set())
  const [pickedVideos, setPickedVideos] = useState<Set<string>>(new Set())
  const [slotOf, setSlotOf] = useState<Record<string, string>>({})
  const [dest, setDest] = useState('')
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [confirming, setConfirming] = useState(false)
  const [results, setResults] = useState<WeekResult[] | null>(null)
  const [scriptNote, setScriptNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [clientOk, setClientOk] = useState<Record<string, { by: string; at: string }>>({})

  const load = useCallback(async () => {
    const o = await unwrap(api.week.overview(clientId))
    setData(o)
    setPickedScripts(new Set(o.scripts.map((s) => s.scriptId)))
    setPickedVideos(new Set(o.videos.map((v) => v.contentItemId)))
    // Fill the open slots in order.
    const next: Record<string, string> = {}
    o.videos.forEach((v, i) => {
      const s = o.slots[i]
      if (s) next[v.contentItemId] = slotKey(s)
    })
    setSlotOf(next)
    setDest(o.destination?.kind === 'account' ? o.destination.accountId : o.destination ? 'manual' : '')
    const ok = await api.dashboard.videoApprovals(clientId)
    setClientOk(ok.ok ? ok.data : {})
    const conns = await unwrap(api.posting.connections(clientId))
    setAccounts(conns.flatMap((c) => c.accounts).filter((a) => a.enabled))
    const settings = await unwrap(api.settings.get())
    setApprover(settings.approverName)
    const u: Record<string, string> = {}
    for (const v of o.videos) {
      const r = await api.videos.fileUrl(v.videoId)
      if (r.ok) u[v.videoId] = r.data
    }
    setUrls(u)
  }, [clientId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  const chosen = useMemo(() => (data ? data.videos.filter((v) => pickedVideos.has(v.contentItemId)) : []), [data, pickedVideos])
  if (!data) return <ErrorNote error={error} />

  const destination: StyleDestination | null = dest === '' ? null : dest === 'manual' ? { kind: 'manual' } : { kind: 'account', accountId: dest }
  const destLabel = () => {
    if (!destination) return ''
    if (destination.kind === 'manual') return 'exported for you to post by hand'
    const a = accounts.find((x) => x.id === destination.accountId)
    return a ? `${a.platform} · ${a.displayName ?? a.handle ?? a.channelId}` : 'the chosen account'
  }
  const slotOptions = [...new Set([...data.slots.map(slotKey), ...Object.values(slotOf)])].sort()
  const used = chosen.map((v) => slotOf[v.contentItemId]).filter(Boolean)
  const clash = new Set(used).size !== used.length
  const missingSlot = chosen.some((v) => !slotOf[v.contentItemId])

  const toggle = (set: Set<string>, id: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    fn(n)
  }

  async function approveScripts() {
    setBusy(true)
    setError(null)
    setScriptNote(null)
    try {
      const r = await unwrap(api.week.approveScripts({ scriptIds: [...pickedScripts], approvedBy: approver }))
      const failed = r.filter((x) => !x.ok)
      setScriptNote(
        `${r.length - failed.length} script${r.length - failed.length === 1 ? '' : 's'} approved. The videos are made next.` +
          (failed.length ? ` ${failed.length} failed: ${failed.map((f) => f.error).join('; ')}` : '')
      )
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function approveWeek() {
    if (!destination) return
    setBusy(true)
    setError(null)
    try {
      const r = await unwrap(
        api.week.approveWeek({
          clientId,
          items: chosen.map((v) => {
            const [date, time] = slotOf[v.contentItemId]!.split(' ')
            return { contentItemId: v.contentItemId, date: date!, time: time! }
          }),
          destination,
          approvedBy: approver,
          confirm: true
        })
      )
      setResults(r)
      setConfirming(false)
      await load()
    } catch (e) {
      setError((e as Error).message)
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      {!approver && <div className="notice warn">Add your name in Settings first. Every approval records who made it.</div>}

      <div className="card stack">
        <div className="row">
          <h3 className="grow">Scripts waiting ({data.scripts.length})</h3>
          {data.scripts.length > 0 && <button className="btn ghost small" onClick={onOpenBoard}>Edit on the board</button>}
        </div>
        {data.scripts.length === 0 && <p className="muted tiny">No scripts are waiting for review.</p>}
        {data.scripts.map((s) => (
          <label key={s.scriptId} className="week-row">
            <input type="checkbox" checked={pickedScripts.has(s.scriptId)} onChange={() => toggle(pickedScripts, s.scriptId, setPickedScripts)} aria-label={`Approve ${s.title}`} />
            <div className="grow stack tight">
              <strong>{s.title}</strong>
              <span className="tiny">Hook: {s.hook}</span>
              <span className="muted tiny">{s.beats} beats · {s.durationS}s · CTA: {s.cta}</span>
            </div>
          </label>
        ))}
        {data.scripts.length > 0 && (
          <div className="row">
            <span className="grow muted tiny">{scriptNote}</span>
            <button className="btn primary" disabled={busy || !approver || pickedScripts.size === 0} onClick={() => void approveScripts()}>
              Approve {pickedScripts.size} script{pickedScripts.size === 1 ? '' : 's'}
            </button>
          </div>
        )}
      </div>

      <div className="card stack">
        <h3>Videos waiting ({data.videos.length})</h3>
        {data.videos.length === 0 && <p className="muted tiny">No videos are waiting for review.</p>}
        {data.videos.length > 0 && (
          <label className="field">
            <span>Post to</span>
            <select aria-label="Post to" value={dest} onChange={(e) => setDest(e.target.value)}>
              <option value="">Choose where these go</option>
              <option value="manual">I post by hand (export the files)</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{`${a.platform} · ${a.displayName ?? a.handle ?? a.channelId} (${a.provider})`}</option>
              ))}
            </select>
          </label>
        )}
        {data.videos.map((v) => (
          <div key={v.contentItemId} className="week-row">
            <input type="checkbox" checked={pickedVideos.has(v.contentItemId)} onChange={() => toggle(pickedVideos, v.contentItemId, setPickedVideos)} aria-label={`Approve ${v.title}`} />
            {urls[v.videoId] ? <video className="week-video" src={urls[v.videoId]} controls preload="metadata" /> : <div className="week-video" />}
            <div className="grow stack tight">
              <strong>
                {v.title}
                {clientOk[v.videoId] && <span className="tag ok small-tag">Client approved ({clientOk[v.videoId]!.by})</span>}
              </strong>
              <span className="muted tiny clamp">{v.caption || 'No caption yet'}</span>
              <label className="field">
                <span>Slot (India time)</span>
                <select aria-label={`Slot for ${v.title}`} value={slotOf[v.contentItemId] ?? ''} onChange={(e) => setSlotOf({ ...slotOf, [v.contentItemId]: e.target.value })}>
                  <option value="">Pick a slot</option>
                  {slotOptions.map((k) => (
                    <option key={k} value={k}>{slotLabel(k)}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        ))}
        {data.videos.length > 0 && data.slots.length < data.videos.length && (
          <p className="muted tiny">There are more videos than open slots next week. Add posting days or times on the Style tab.</p>
        )}
        {clash && <div className="notice warn">Two videos share one slot.</div>}
        {data.videos.length > 0 && (
          <div className="row">
            <span className="grow" />
            <button
              className="btn primary"
              disabled={busy || !approver || chosen.length === 0 || !destination || clash || missingSlot}
              onClick={() => setConfirming(true)}
            >
              Approve and schedule {chosen.length}
            </button>
          </div>
        )}
        <ErrorNote error={error} />
      </div>

      {results && (
        <div className="card stack tight">
          <h3>Result</h3>
          {results.map((r) => (
            <div key={r.contentItemId} className={`notice ${r.scheduled ? 'ok' : r.approved ? 'warn' : 'err'}`}>
              {r.title}: {r.scheduled ? 'approved and scheduled' : r.approved ? `approved, not scheduled. ${r.error ?? ''} Schedule it from the card.` : `not approved. ${r.error ?? ''}`}
            </div>
          ))}
        </div>
      )}

      {confirming && (
        <Modal title="Approve and schedule these posts?" onClose={() => setConfirming(false)}>
          <p className="muted tiny">
            Each video is approved as {approver} and {destination?.kind === 'manual' ? 'exported at its time' : 'scheduled'} to {destLabel()}. The caption
            and hashtags come from each approved script.
          </p>
          <ul className="run-items">
            {chosen.map((v) => (
              <li key={v.contentItemId} className="row">
                <span className="grow ellipsis">{v.title}</span>
                <span className="tag">{slotLabel(slotOf[v.contentItemId]!)}</span>
              </li>
            ))}
          </ul>
          <div className="row">
            <span className="grow" />
            <button className="btn ghost" onClick={() => setConfirming(false)}>Cancel</button>
            <button className="btn primary" disabled={busy} onClick={() => void approveWeek()}>
              {busy ? 'Scheduling…' : `Schedule ${chosen.length} post${chosen.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
