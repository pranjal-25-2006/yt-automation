import { useState } from 'react'
import type { ClaudePlanStatus } from '@shared/ipc'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'

const SETUP_URL = 'https://code.claude.com/docs/en/setup'

/** Picks how the app reaches Claude: the user's own Claude plan through Claude Code, or an API key. */
export function ClaudeBackend({ settings, onChange }: { settings: Settings; onChange: (s: Settings) => void }) {
  const [status, setStatus] = useState<ClaudePlanStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const plan = settings.aiBackend === 'claudeCode'

  async function pick(aiBackend: Settings['aiBackend']) {
    setErr(null)
    try {
      onChange(await unwrap(api.settings.update({ aiBackend })))
      if (aiBackend === 'claudeCode') await check()
    } catch (e) {
      setErr((e as Error).message)
    }
  }

  async function check() {
    setBusy(true)
    setErr(null)
    try {
      setStatus(await unwrap(api.anthropic.planStatus()))
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <label className="row">
        <input type="radio" name="ai-backend" checked={plan} onChange={() => void pick('claudeCode')} />
        <span>
          <b>My Claude plan</b> (Claude Code on this laptop). Runs count toward your Pro or Max limits, with no per-call bill.
        </span>
      </label>
      <label className="row">
        <input type="radio" name="ai-backend" checked={!plan} onChange={() => void pick('api')} />
        <span>
          <b>An Anthropic API key</b>. Paid per call, with a ₹ budget per client.
        </span>
      </label>

      {plan && (
        <div className="stack">
          <ol className="tiny muted">
            <li>
              Install Claude Code:{' '}
              <a href={SETUP_URL} target="_blank" rel="noreferrer">
                setup steps
              </a>
              .
            </li>
            <li>Open a terminal, run <code>claude</code>, and sign in with your Claude account.</li>
            <li>Press Check below.</li>
          </ol>
          <div className="row">
            <button className="btn ghost" disabled={busy} onClick={() => void check()}>
              {busy ? 'Checking…' : 'Check Claude Code'}
            </button>
            {status && <span className={status.usesPlan ? 'tiny' : 'tiny muted'}>{status.message}</span>}
          </div>
          <p className="tiny muted">
            Only for your own use on this laptop. Anthropic does not allow other people's requests, such as a client's, to
            run on your plan. When your plan limit is used up, running work waits and carries on after it resets.
          </p>
        </div>
      )}
      {err && <div className="notice err">{err}</div>}
    </div>
  )
}
