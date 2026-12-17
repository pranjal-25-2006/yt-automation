import { useEffect, useState } from 'react'
import type { DashboardStatus } from '@shared/dashboard'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { stamp } from '../lib/format'

/** Settings card for the client dashboard: its address, the sync token and the video host token. */
export function DashboardSettings({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [url, setUrl] = useState(settings.dashboardUrl)
  const [token, setToken] = useState('')
  const [blob, setBlob] = useState('')
  const [status, setStatus] = useState<DashboardStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null)

  const refresh = () => unwrap(api.dashboard.status()).then(setStatus).catch(() => undefined)
  useEffect(() => void refresh(), [])

  const run = async (fn: () => Promise<{ kind: 'ok' | 'warn'; text: string }>) => {
    setBusy(true)
    setMsg(null)
    try {
      setMsg(await fn())
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const sync = async () => {
    const s = await unwrap(api.dashboard.sync())
    setStatus(s)
    const l = s.last
    return { kind: 'ok' as const, text: l ? `Synced. Sent ${l.drafts} drafts, brought in ${l.decisions} decisions and ${l.briefs} new briefs.` : 'Synced.' }
  }

  return (
    <section className="card stack">
      <h2>Client dashboard</h2>
      <p className="muted">
        A website where your clients log in, approve scripts and videos, and send briefs. You deploy it once on Vercel (see the
        README). This app syncs with it every 2 minutes while it's open. A client's video approval never schedules a post: you
        still confirm every post on the This week tab.
      </p>
      <label className="field">
        <span>Dashboard address</span>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-dashboard.vercel.app" aria-label="Dashboard address" />
      </label>
      <div className="row">
        <input
          className="grow"
          type="password"
          autoComplete="off"
          placeholder={status?.hasToken ? 'Sync token saved. Paste a new one to replace it' : 'Sync token (same as SYNC_TOKEN on Vercel)'}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          aria-label="Sync token"
        />
      </div>
      <div className="row">
        <input
          className="grow"
          type="password"
          autoComplete="off"
          placeholder={status?.hasBlobToken ? 'Video preview token saved. Paste a new one to replace it' : 'Optional: Vercel Blob token, so clients can watch videos'}
          value={blob}
          onChange={(e) => setBlob(e.target.value)}
          aria-label="Vercel Blob token"
        />
      </div>
      <div className="row">
        <button
          className="btn"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const u = url.trim().replace(/\/+$/, '')
              onChange(await unwrap(api.settings.update({ dashboardUrl: u })))
              setUrl(u)
              if (token.trim()) {
                if (token.trim().length < 32) throw new Error('The sync token needs 32 characters or more.')
                await unwrap(api.secrets.set('dashboard_sync_token', token.trim()))
                setToken('')
              }
              if (blob.trim()) {
                await unwrap(api.secrets.set('blob_token', blob.trim()))
                setBlob('')
              }
              if (!u) return { kind: 'ok', text: 'Saved. The dashboard is off.' }
              try {
                const r = await sync()
                return { kind: 'ok', text: `Saved. ${r.text}` }
              } catch (e) {
                return { kind: 'warn', text: `Saved, but the sync failed: ${(e as Error).message}` }
              }
            })
          }
        >
          Save and sync
        </button>
        <button className="btn ghost" disabled={busy || !status?.configured} onClick={() => run(sync)}>
          Sync now
        </button>
        <span className="grow" />
        <button
          className="btn ghost danger"
          disabled={busy || !status?.hasBlobToken}
          onClick={() =>
            run(async () => {
              await unwrap(api.secrets.remove('blob_token'))
              return { kind: 'ok', text: 'Video preview token removed.' }
            })
          }
        >
          Remove video token
        </button>
      </div>
      {status && (
        <p className="muted tiny">
          {status.lastSyncAt ? `Last sync ${stamp(status.lastSyncAt)}.` : status.configured ? 'Not synced yet since the app opened.' : 'Not set up.'}
          {status.lastError ? ` Last error: ${status.lastError}` : ''}
          {status.configured && !status.hasBlobToken ? ' Without a video preview token, clients see scripts and captions but not the videos.' : ''}
        </p>
      )}
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
    </section>
  )
}
