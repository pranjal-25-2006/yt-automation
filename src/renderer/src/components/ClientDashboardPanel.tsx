import { useCallback, useEffect, useState } from 'react'
import type { ClientBrief, ClientDecision, DashboardLogin, DashboardStatus } from '@shared/dashboard'
import { api, unwrap } from '../lib/api'
import { stamp } from '../lib/format'
import { ErrorNote } from './Modal'

const BRIEF_LABEL: Record<ClientBrief['status'], string> = { new: 'New', started: 'Run started', dismissed: 'Dismissed' }

/**
 * Under the Run box: briefs this client sent from the dashboard, the client's dashboard logins,
 * and what the client decided there. A brief runs only when someone here presses Run.
 */
export function ClientDashboardPanel({ clientId, onStarted }: { clientId: string; onStarted: () => void }) {
  const [status, setStatus] = useState<DashboardStatus | null>(null)
  const [briefs, setBriefs] = useState<ClientBrief[]>([])
  const [logins, setLogins] = useState<DashboardLogin[]>([])
  const [decisions, setDecisions] = useState<ClientDecision[]>([])
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [shown, setShown] = useState<{ email: string; password: string } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [s, b, l, d] = await Promise.all([
      unwrap(api.dashboard.status()),
      unwrap(api.dashboard.briefs(clientId)),
      unwrap(api.dashboard.logins(clientId)),
      unwrap(api.dashboard.decisions(clientId))
    ])
    setStatus(s)
    setBriefs(b)
    setLogins(l)
    setDecisions(d)
  }, [clientId])

  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
    const t = setInterval(() => void load().catch(() => undefined), 30_000)
    return () => clearInterval(t)
  }, [load])

  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const fresh = briefs.filter((b) => b.status === 'new')
  const older = briefs.filter((b) => b.status !== 'new').slice(0, 5)

  return (
    <section className="card stack">
      <div className="row">
        <h2>Client dashboard</h2>
        <span className="grow" />
        {status?.configured && (
          <button className="btn ghost small" disabled={busy} onClick={() => act(async () => void (await unwrap(api.dashboard.sync())))}>
            Sync now
          </button>
        )}
      </div>
      {!status?.configured && (
        <p className="muted">
          Set up the client dashboard in Settings to let this client log in, approve drafts and send briefs. You can add logins
          now; they go up at the first sync.
        </p>
      )}
      {status?.lastError && <div className="notice warn">Last sync failed: {status.lastError}</div>}
      <ErrorNote error={error} />

      <h3>Briefs from the client</h3>
      {fresh.length === 0 && <p className="muted tiny">No new briefs.</p>}
      {fresh.map((b) => (
        <div key={b.id} className="brief-row stack">
          <div className="row">
            <strong className="grow">{b.byName}</strong>
            <span className="muted tiny">
              {b.count} {b.count === 1 ? 'video' : 'videos'} · {stamp(b.createdAt)}
            </span>
          </div>
          <p className="pre">{b.prompt}</p>
          <div className="row">
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await unwrap(api.dashboard.startBrief(b.id))
                  onStarted()
                })
              }
            >
              Run with my Claude
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => act(async () => void (await unwrap(api.dashboard.dismissBrief(b.id))))}>
              Dismiss
            </button>
          </div>
        </div>
      ))}
      {older.length > 0 && (
        <ul className="plain tiny muted">
          {older.map((b) => (
            <li key={b.id}>
              {BRIEF_LABEL[b.status]}: “{b.prompt.slice(0, 80)}
              {b.prompt.length > 80 ? '…' : ''}” ({b.byName}, {stamp(b.createdAt)})
            </li>
          ))}
        </ul>
      )}

      {decisions.length > 0 && (
        <>
          <h3>Recent client decisions</h3>
          <ul className="plain tiny">
            {decisions.slice(0, 6).map((d) => (
              <li key={d.draftId}>
                <span className={d.decision === 'approved' ? 'ok-text' : 'warn-text'}>{d.decision === 'approved' ? 'Approved' : 'Changes asked'}</span>{' '}
                {d.kind} by {d.decidedBy}, {stamp(d.decidedAt)}
                {d.comment ? `: “${d.comment}”` : ''} <span className="muted">{d.outcome}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Client logins</h3>
      {logins.length === 0 && <p className="muted tiny">No logins yet.</p>}
      {logins.map((l) => (
        <div key={l.id} className="row">
          <span className="grow">
            {l.name} <span className="muted">{l.email}</span>
            {l.pending && <span className="tag warn small-tag">waiting for sync</span>}
          </span>
          <button
            className="btn ghost small"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const r = await unwrap(api.dashboard.resetPassword(l.id))
                setShown({ email: r.login.email, password: r.tempPassword })
              })
            }
          >
            New password
          </button>
          {confirmRemove === l.id ? (
            <button className="btn ghost small danger" disabled={busy} onClick={() => act(async () => void (await unwrap(api.dashboard.removeLogin(l.id))))}>
              Remove {l.email}?
            </button>
          ) : (
            <button className="btn ghost small" disabled={busy} onClick={() => setConfirmRemove(l.id)}>
              Remove
            </button>
          )}
        </div>
      ))}
      <div className="row">
        <input style={{ flex: '1 1 0', minWidth: 0 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Login name" />
        <input style={{ flex: '2 1 0', minWidth: 0 }} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="client@example.com" aria-label="Login email" />
        <button
          className="btn"
          disabled={busy || !email.trim() || !name.trim()}
          onClick={() =>
            act(async () => {
              const r = await unwrap(api.dashboard.invite({ clientId, email: email.trim(), name: name.trim() }))
              setShown({ email: r.login.email, password: r.tempPassword })
              setEmail('')
              setName('')
            })
          }
        >
          Add login
        </button>
      </div>
      {shown && (
        <div className="notice ok stack">
          <span>
            Temporary password for {shown.email}: <code className="select">{shown.password}</code>
          </span>
          <span className="tiny">
            This is shown only once. Send it to the client yourself; they can change it on the dashboard under Account. It works after the
            next sync.
          </span>
          <div className="row">
            <button className="btn ghost small" onClick={() => void navigator.clipboard?.writeText(shown.password)}>
              Copy
            </button>
            <button className="btn ghost small" onClick={() => setShown(null)}>
              Done
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
