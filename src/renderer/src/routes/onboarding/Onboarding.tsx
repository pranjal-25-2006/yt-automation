import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../../lib/api'
import { StepApiKey } from './StepApiKey'
import { StepFirstClient } from './StepFirstClient'
import { StepPosting } from './StepPosting'
import { VideoEngine } from '../../components/VideoEngine'

const STEPS = [
  { title: 'Connect Claude', ready: true },
  { title: 'First client', ready: true },
  { title: 'Posting provider', ready: true },
  { title: 'Meta analytics', ready: false },
  { title: 'Sample render', ready: true }
]

export function Onboarding({ settings, onDone }: { settings: Settings; onDone: (s: Settings) => void }) {
  const [step, setStep] = useState(settings.onboardingStep >= 4 ? 4 : Math.min(settings.onboardingStep, 2))
  const [hasKey, setHasKey] = useState(false)
  const [current, setCurrent] = useState(settings)

  useEffect(() => {
    unwrap(api.secrets.has('anthropic_api_key')).then(setHasKey).catch(() => undefined)
  }, [step])

  const go = async (next: number) => {
    const s = await unwrap(api.settings.update({ onboardingStep: next }))
    setStep(next)
    return s
  }

  const finish = async () => {
    const s = await unwrap(api.settings.update({ onboardingStep: 5, onboardingDone: true }))
    onDone(s)
  }

  return (
    <div className="onboarding">
      <header>
        <div className="brand big">
          <span className="logo">▶</span> yt automation
        </div>
        <p className="muted">Set up takes two minutes. Everything stays on this laptop.</p>
      </header>
      <ol className="stepper">
        {STEPS.map((s, i) => {
          const skipped = i === 0 && i < step && !hasKey && current.aiBackend !== 'claudeCode'
          const cls = i === step ? 'current' : i < step && s.ready ? (skipped ? 'later' : 'done') : s.ready ? '' : 'later'
          return (
            <li key={s.title} className={cls}>
              <span className="num">{i < step && s.ready && !skipped ? '✓' : i + 1}</span>
              <span>{s.title}</span>
              {!s.ready && <span className="tag">later</span>}
              {skipped && <span className="tag">skipped</span>}
            </li>
          )
        })}
      </ol>
      <section className="card onboarding-card">
        {step === 0 && <StepApiKey settings={current} onSettings={setCurrent} onNext={() => go(1)} />}
        {step === 1 && <StepFirstClient onBack={() => go(0)} onNext={() => go(2)} />}
        {step === 2 && <StepPosting onBack={() => go(1)} onNext={() => go(4)} />}
        {step === 4 && (
          <div className="stack">
            <h2>Check that videos render on this laptop</h2>
            <p className="muted">This renders a 3-second sample with the built-in templates and ffmpeg. Nothing leaves the laptop.</p>
            <VideoEngine compact />
            <div className="row">
              <button className="btn ghost" onClick={() => go(2)}>Back</button>
              <span className="grow" />
              <button className="btn" onClick={finish}>Finish</button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
