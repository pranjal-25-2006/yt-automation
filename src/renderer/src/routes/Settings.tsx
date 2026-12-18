import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { ASPECTS, LANGUAGES, type Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { ModelSettings } from '../components/ModelSettings'
import { VideoEngine } from '../components/VideoEngine'
import { MetaSettings } from '../components/MetaSettings'
import { ClaudeBackend } from '../components/ClaudeBackend'
import { DashboardSettings } from '../components/DashboardSettings'
import { AppUpdates } from '../components/AppUpdates'

export function SettingsPage({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [hasKey, setHasKey] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [rate, setRate] = useState(String(settings.inrPerUsd))
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = () => unwrap(api.secrets.has('anthropic_api_key')).then(setHasKey).catch(() => undefined)
  useEffect(() => {
    unwrap(api.app.info()).then(setInfo).catch(() => undefined)
    void refresh()
  }, [])

  const run = async (fn: () => Promise<string>) => {
    setBusy(true)
    setMsg(null)
    try {
      setMsg({ kind: 'ok', text: await fn() })
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const update = (patch: Partial<Settings>) => run(async () => {
    onChange(await unwrap(api.settings.update(patch)))
    return 'Saved.'
  })

  return (
    <div className="page">
      <h1>Settings</h1>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      <section className="card stack">
        <h2>How the app reaches Claude</h2>
        <ClaudeBackend settings={settings} onChange={onChange} />
      </section>

      <section className="card stack">
        <h2>Anthropic API key</h2>
        <p className="muted">{hasKey ? 'A key is saved in the system keychain.' : 'No key saved.'}</p>
        <div className="row">
          <input
            className="grow"
            type="password"
            autoComplete="off"
            placeholder={hasKey ? 'Paste a new key to replace it' : 'sk-ant-…'}
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
          />
          <button
            className="btn"
            disabled={busy || newKey.trim().length < 20}
            onClick={() =>
              run(async () => {
                const r = await unwrap(api.anthropic.testKey(newKey))
                if (!r.valid) throw new Error(r.message)
                await unwrap(api.secrets.set('anthropic_api_key', newKey))
                setNewKey('')
                await refresh()
                return `${r.message} Saved.`
              })
            }
          >
            Test and save
          </button>
        </div>
        <div className="row">
          <button
            className="btn ghost"
            disabled={busy || !hasKey}
            onClick={() =>
              run(async () => {
                const r = await unwrap(api.anthropic.testKey())
                if (!r.valid) throw new Error(r.message)
                return r.message
              })
            }
          >
            Test saved key
          </button>
          <button
            className="btn ghost danger"
            disabled={busy || !hasKey}
            onClick={() =>
              run(async () => {
                await unwrap(api.secrets.remove('anthropic_api_key'))
                await refresh()
                return 'Key removed from the keychain.'
              })
            }
          >
            Remove key
          </button>
        </div>
      </section>

      <section className="card stack">
        <h2>Defaults</h2>
        <div className="grid2">
          <label className="field">
            <span>Rupees per US dollar (for cost reports)</span>
            <div className="row">
              <input type="number" min={1} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
              <button className="btn" disabled={busy || Number(rate) === settings.inrPerUsd} onClick={() => update({ inrPerUsd: Number(rate) })}>
                Save
              </button>
            </div>
          </label>
          <label className="field">
            <span>Default video size</span>
            <select value={settings.defaultAspect} onChange={(e) => update({ defaultAspect: e.target.value as Settings['defaultAspect'] })}>
              {ASPECTS.map((a) => (
                <option key={a} value={a}>
                  {a === '9:16' ? '9:16 (1080×1920, Reels/Shorts)' : a === '1:1' ? '1:1 (1080×1080)' : '4:5 (1080×1350)'}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Default content language</span>
            <select value={settings.defaultLanguage} onChange={(e) => update({ defaultLanguage: e.target.value as Settings['defaultLanguage'] })}>
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l === 'en' ? 'English' : l === 'hi' ? 'Hindi' : 'Hinglish'}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <ModelSettings settings={settings} busy={busy} onSave={(patch) => update(patch)} />

      <MetaSettings settings={settings} onChange={onChange} />

      <DashboardSettings settings={settings} onChange={onChange} />

      <section className="card stack">
        <h2>Video engine</h2>
        <VideoEngine />
      </section>

      <AppUpdates settings={settings} onChange={onChange} />

      <section className="card stack">
        <h2>About</h2>
        {info ? (
          <p className="muted">
            Version {info.version} · {info.platform} · Keychain {info.keychainAvailable ? 'available' : 'not available'}
            <br />
            Data folder: <code>{info.dataDir}</code>
          </p>
        ) : (
          <p className="muted">Loading…</p>
        )}
        <div className="row">
          <button className="btn ghost" onClick={() => update({ onboardingDone: false, onboardingStep: 0 }).then(() => location.reload())}>
            Run setup again
          </button>
        </div>
      </section>
    </div>
  )
}
