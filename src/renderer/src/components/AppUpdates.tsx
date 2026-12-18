import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import type { CrashSummary, UpdateState } from '@shared/updates'
import { api, unwrap } from '../lib/api'

/** Keeps the update state current, from the main process's pushes. */
export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    unwrap(api.updates.state()).then(setState).catch(() => undefined)
    return api.updates.onChange(setState)
  }, [])
  return state
}

export function AppUpdates({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const state = useUpdateState()
  const [crashes, setCrashes] = useState<CrashSummary | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    unwrap(api.app.crashes()).then(setCrashes).catch(() => undefined)
  }, [])

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setErr(null)
    try {
      await fn()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const s = state?.status
  return (
    <>
      <section className="card stack">
        <h2>App updates</h2>
        {state ? (
          <p className={s === 'error' ? 'notice err' : s === 'ready' || s === 'available' ? 'notice ok' : 'muted'} data-testid="update-message">
            {state.message}
            {state.checkedAt && s !== 'ready' && s !== 'downloading' && <span className="muted"> Last checked {new Date(state.checkedAt).toLocaleString()}.</span>}
          </p>
        ) : (
          <p className="muted">Loading…</p>
        )}
        {s === 'downloading' && (
          <div className="update-bar" aria-label="Download progress">
            <div style={{ width: `${state?.percent ?? 0}%` }} />
          </div>
        )}
        {err && <div className="notice err">{err}</div>}
        <div className="row">
          <button className="btn ghost" disabled={busy || !s || s === 'off' || s === 'checking' || s === 'downloading' || s === 'ready'} onClick={() => act(() => unwrap(api.updates.check()))}>
            Check for updates
          </button>
          {s === 'available' && (
            <button className="btn primary" disabled={busy} onClick={() => act(() => unwrap(api.updates.download()))}>
              Download version {state?.version}
            </button>
          )}
          {s === 'ready' && (
            <button className="btn primary" disabled={busy} onClick={() => act(() => unwrap(api.updates.install()))}>
              Restart and install
            </button>
          )}
        </div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={settings.autoCheckUpdates}
            onChange={(e) => act(async () => onChange(await unwrap(api.settings.update({ autoCheckUpdates: e.target.checked }))))}
          />
          <span>Look for a newer version when the app opens and every 6 hours. It only downloads and installs when you press.</span>
        </label>
      </section>

      <section className="card stack">
        <h2>Crash logs</h2>
        <p className="muted" data-testid="crash-summary">
          {crashes
            ? crashes.count === 0
              ? 'No crashes recorded.'
              : `${crashes.count} crash log${crashes.count === 1 ? '' : 's'} saved. Newest: ${new Date(crashes.latest!.at).toLocaleString()}${crashes.latest!.summary ? `, ${crashes.latest!.summary}` : ''}.`
            : 'Loading…'}{' '}
          Crash logs stay on this computer. The app never uploads them. Secrets are removed before a log is written.
        </p>
        <div className="row">
          <button className="btn ghost" onClick={() => act(() => unwrap(api.app.openCrashes()))}>
            Open crash logs folder
          </button>
          <button className="btn ghost" onClick={() => act(() => unwrap(api.app.openLogs()))}>
            Open app logs folder
          </button>
        </div>
      </section>
    </>
  )
}
