import { useCallback, useEffect, useState } from 'react'
import {
  CONNECTABLE,
  POST_STATUS_LABELS,
  PROVIDER_KEY_HELP,
  PROVIDER_LABELS,
  istLabel,
  type ConnectableProvider,
  type PostRecord,
  type PostingAccount,
  type PostingConnection
} from '@shared/posting'
import { api, unwrap } from '../lib/api'
import { ErrorNote } from './Modal'

type Connection = PostingConnection & { accounts: PostingAccount[] }

/**
 * A client's posting setup: paste the client's own key for Buffer, Zernio or their Meta app,
 * pick which channels the app may post to, and see every post for the client.
 * The key goes to the OS keychain; this screen never shows it again.
 */
export function PostingConnections({ clientId, compact }: { clientId: string; compact?: boolean }) {
  const [connections, setConnections] = useState<Connection[]>([])
  const [posts, setPosts] = useState<PostRecord[]>([])
  const [provider, setProvider] = useState<ConnectableProvider>('buffer')
  const [token, setToken] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    unwrap(api.posting.connections(clientId)).then(setConnections, (e) => setError((e as Error).message))
    if (!compact) unwrap(api.posting.list(clientId)).then(setPosts, () => {})
  }, [clientId, compact])
  useEffect(load, [load])

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function connect() {
    await run(async () => {
      await unwrap(api.posting.connect({ clientId, provider, token: token.trim(), label: label.trim() || undefined }))
      setToken('')
      setLabel('')
    })
  }

  return (
    <div className="stack">
      {!compact && (
        <p className="muted tiny">
          Use the client's own account and key. The key is kept in this laptop's keychain and is only sent to that provider.
          Nothing is posted until a card is approved and you confirm a schedule on it.
        </p>
      )}

      {connections.length === 0 && <p className="muted">No posting provider connected. Cards can still be exported as a folder to post by hand.</p>}

      {connections.map((c) => (
        <div key={c.id} className="list-card stack tight">
          <div className="row">
            <b>{PROVIDER_LABELS[c.provider]}</b>
            <span className="muted tiny">· {c.label}</span>
            <span className="grow" />
            <button className="btn ghost small" disabled={busy} onClick={() => run(() => unwrap(api.posting.refreshChannels(c.id)))}>
              Refresh channels
            </button>
            <button
              className="btn ghost small danger"
              disabled={busy}
              onClick={() => {
                if (confirm(`Remove ${PROVIDER_LABELS[c.provider]} (${c.label})? The key is deleted from this laptop.`)) {
                  void run(() => unwrap(api.posting.removeConnection(c.id)))
                }
              }}
            >
              Remove
            </button>
          </div>
          {c.lastError && <div className="notice err tiny">{c.lastError}</div>}
          {c.accounts.length === 0 && <p className="muted tiny">No channels found on this account.</p>}
          {c.accounts.map((a) => (
            <label key={a.id} className="row check-row">
              <input
                type="checkbox"
                checked={a.enabled}
                disabled={busy}
                onChange={() => run(() => unwrap(api.posting.setAccountEnabled(a.id, !a.enabled)))}
              />
              <span className="grow">
                {a.displayName ?? a.handle ?? a.channelId} <span className="muted tiny">· {a.platform}</span>
              </span>
            </label>
          ))}
        </div>
      ))}

      <div className="list-card stack tight">
        <b>Connect a provider</b>
        <div className="grid2">
          <label className="field">
            <span>Provider</span>
            <select value={provider} onChange={(e) => setProvider(e.target.value as ConnectableProvider)} aria-label="Provider">
              {CONNECTABLE.map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Name (optional)</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Connection name" placeholder="Brand Instagram" />
          </label>
        </div>
        <label className="field">
          <span>API key or access token</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            aria-label="API key"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="muted tiny">{PROVIDER_KEY_HELP[provider]}</p>
        <div className="row">
          <button className="btn primary small" disabled={busy || token.trim().length < 10} onClick={connect}>
            {busy ? 'Checking…' : 'Connect'}
          </button>
        </div>
      </div>

      <ErrorNote error={error} />

      {!compact && (
        <div className="stack tight">
          <h3>Posts</h3>
          {posts.length === 0 ? (
            <p className="muted tiny">No posts yet. Schedule one from an approved card.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>When (IST)</th>
                  <th>Card</th>
                  <th>Where</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {posts.map((p) => (
                  <tr key={p.id}>
                    <td>{p.scheduledAt ? istLabel(p.scheduledAt) : '-'}</td>
                    <td>{p.contentTitle}</td>
                    <td>{p.accountLabel}</td>
                    <td>
                      {POST_STATUS_LABELS[p.status]}
                      {p.error ? <div className="muted tiny">{p.error}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}
