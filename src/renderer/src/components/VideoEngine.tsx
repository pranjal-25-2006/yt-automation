import { useCallback, useEffect, useState } from 'react'
import type { CheckRenderResult } from '@shared/ipc'
import { WHISPER_MODELS, type EngineStatus, type WhisperModel } from '@shared/templates'
import { api, unwrap } from '../lib/api'

const Dot = ({ ok }: { ok: boolean }) => <span className={ok ? 'dot ok' : 'dot'} aria-hidden />

/**
 * Status of the local video engine (ffmpeg, templates, render browser, whisper) with the sample
 * render. Used in Settings and as setup step 5.
 */
export function VideoEngine({ compact, onChecked }: { compact?: boolean; onChecked?: (r: CheckRenderResult) => void }) {
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<CheckRenderResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [model, setModel] = useState<WhisperModel>('base')

  const refresh = useCallback(() => unwrap(api.engine.status()).then(setStatus, (e: Error) => setError(e.message)), [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const sample = () =>
    run('Rendering a 3-second sample…', async () => {
      const r = await unwrap(api.engine.checkRender())
      setResult(r)
      onChecked?.(r)
    })

  return (
    <div className="stack">
      {status ? (
        <ul className="engine-list">
          <li><Dot ok={status.ffmpeg.ok} /> <b>ffmpeg</b> <span className="muted">{status.ffmpeg.ok ? `version ${status.ffmpeg.version}` : 'not found in this install'}</span></li>
          <li><Dot ok={status.templates.ok} /> <b>Video templates</b> <span className="muted">{status.templates.detail}</span></li>
          <li><Dot ok={status.browser.ok} /> <b>Render browser</b> <span className="muted">{status.browser.detail}</span></li>
          {!compact && (
            <li>
              <Dot ok={status.whisper.binary && !!status.whisper.model} /> <b>Captions (whisper.cpp)</b>{' '}
              <span className="muted">{status.whisper.binary ? status.whisper.detail : 'Downloads when you first make captions'}</span>
            </li>
          )}
        </ul>
      ) : (
        <p className="muted">Checking…</p>
      )}
      {status?.busy && <p className="muted tiny">Working: {status.busy}</p>}

      <div className="row wrap">
        <button className="btn primary" disabled={!!busy} onClick={sample}>
          {result ? 'Render the sample again' : 'Render a sample video'}
        </button>
        {busy && <span className="muted tiny">{busy}</span>}
      </div>
      <p className="muted tiny">
        The first render downloads a small render browser (about 100 MB) into the app's data folder. After that everything renders offline.
      </p>
      {result && (
        <div className="notice ok">
          Rendering works. A {result.width}×{result.height} sample took {result.seconds} s on this laptop ({result.fileName}).
        </div>
      )}
      {error && <div className="notice err">{error}</div>}

      {!compact && (
        <div className="stack">
          <h3>Captions from speech</h3>
          <p className="muted tiny">
            Captions are made on this laptop with whisper.cpp. "base" is faster and fine for clear speech. "small" is more accurate,
            especially for Hindi, and slower. The model downloads once (base about 150 MB, small about 480 MB).
          </p>
          <div className="row">
            <select className="inline-select" value={model} onChange={(e) => setModel(e.target.value as WhisperModel)} aria-label="Captions model">
              {WHISPER_MODELS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <button className="btn" disabled={!!busy} onClick={() => run(`Downloading whisper.cpp and the ${model} model…`, async () => void (await unwrap(api.engine.prepareWhisper(model))))}>
              Download now
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
