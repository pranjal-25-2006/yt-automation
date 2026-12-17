import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { splitList } from '../lib/format'

/** Settings card for the Meta Ad Library: the user's own token (kept in the keychain), countries and API version. */
export function MetaSettings({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [hasToken, setHasToken] = useState(false)
  const [token, setToken] = useState('')
  const [countries, setCountries] = useState(settings.adLibraryCountries.join(', '))
  const [version, setVersion] = useState(settings.metaGraphVersion)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null)

  const refresh = () => unwrap(api.secrets.has('meta_access_token')).then(setHasToken).catch(() => undefined)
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
    }
  }

  const test = async () => {
    const r = await unwrap(api.research.testMeta())
    return r.found > 0
      ? { kind: 'ok' as const, text: 'The token works with the Ad Library.' }
      : { kind: 'warn' as const, text: 'Meta accepted the token but the test search found no ads in these countries.' }
  }

  return (
    <section className="card stack">
      <h2>Meta Ad Library</h2>
      <p className="muted">
        Research can search public ads in Meta's Ad Library with your own access token. The token stays in the system keychain.
        {hasToken ? ' A token is saved.' : ' No token saved.'}
      </p>
      <p className="muted tiny">
        Meta only shares ordinary ads that reached the EU. Ads that ran only in India come back only when they are about social
        issues, elections or politics. Meta may ask you to confirm your identity before the API works.
      </p>
      <div className="row">
        <input className="grow" type="password" autoComplete="off" placeholder={hasToken ? 'Paste a new token to replace it' : 'Meta access token'} value={token} onChange={(e) => setToken(e.target.value)} aria-label="Meta access token" />
        <button className="btn" disabled={busy || token.trim().length < 20} onClick={() => run(async () => {
          await unwrap(api.secrets.set('meta_access_token', token.trim()))
          setToken('')
          await refresh()
          try {
            const r = await test()
            return { kind: r.kind, text: `Saved. ${r.text}` }
          } catch (e) {
            return { kind: 'warn', text: `Saved, but the test search failed: ${(e as Error).message}` }
          }
        })}>Save and test</button>
      </div>
      <div className="row">
        <button className="btn ghost" disabled={busy || !hasToken} onClick={() => run(test)}>Test saved token</button>
        <button className="btn ghost danger" disabled={busy || !hasToken} onClick={() => run(async () => {
          await unwrap(api.secrets.remove('meta_access_token'))
          await refresh()
          return { kind: 'ok', text: 'Token removed from the keychain.' }
        })}>Remove token</button>
      </div>
      <div className="grid2">
        <label className="field">
          <span>Countries to search (two-letter codes)</span>
          <input value={countries} onChange={(e) => setCountries(e.target.value)} aria-label="Ad Library countries" placeholder="IN, DE, FR" />
        </label>
        <label className="field">
          <span>Graph API version</span>
          <input value={version} onChange={(e) => setVersion(e.target.value)} aria-label="Graph API version" placeholder="v26.0" />
        </label>
      </div>
      <div className="row">
        <span className="grow" />
        <button className="btn" disabled={busy} onClick={() => run(async () => {
          onChange(await unwrap(api.settings.update({ adLibraryCountries: splitList(countries), metaGraphVersion: version.trim() })))
          return { kind: 'ok', text: 'Saved.' }
        })}>Save</button>
      </div>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
    </section>
  )
}
