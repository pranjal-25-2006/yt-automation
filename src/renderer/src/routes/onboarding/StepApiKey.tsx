import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { api, unwrap } from '../../lib/api'

export function StepApiKey({ onNext }: { onNext: () => void }) {
  const [key, setKey] = useState('')
  const [saved, setSaved] = useState(false)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  useEffect(() => {
    unwrap(api.app.info()).then(setInfo).catch(() => undefined)
    unwrap(api.secrets.has('anthropic_api_key')).then(setSaved).catch(() => undefined)
  }, [])

  const testAndSave = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await unwrap(api.anthropic.testKey(key))
      if (!r.valid) {
        setMsg({ kind: 'err', text: r.message })
        return
      }
      await unwrap(api.secrets.set('anthropic_api_key', key))
      setKey('')
      setSaved(true)
      setMsg({ kind: 'ok', text: `${r.message} Saved to your system keychain.` })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <h2>Connect your Anthropic account</h2>
      <p className="muted">
        Scripts and research run on your own Anthropic API key, so the AI cost goes on your account. Get a key from the
        Anthropic Console under API keys. Testing it is free.
      </p>
      {info && !info.keychainAvailable && (
        <div className="notice err">
          This computer's keychain is not available, so the key cannot be stored safely. On Linux, install and unlock a
          Secret Service keyring (for example GNOME Keyring).
        </div>
      )}
      <label className="field">
        <span>API key</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={saved ? 'A key is saved. Paste a new one to replace it.' : 'sk-ant-…'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
      <div className="row">
        <button className="btn" disabled={busy || key.trim().length < 20} onClick={testAndSave}>
          {busy ? 'Testing…' : 'Test and save key'}
        </button>
        <span className="grow" />
        {!saved && (
          <button className="btn ghost" disabled={busy} onClick={onNext}>
            Skip for now
          </button>
        )}
        <button className="btn primary" disabled={!saved || busy} onClick={onNext}>
          Continue
        </button>
      </div>
      <p className="tiny muted">The key is kept in the system keychain only. It is never written to the database, a file or the logs.</p>
    </div>
  )
}
