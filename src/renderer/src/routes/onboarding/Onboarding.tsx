import { useEffect, useState } from 'react'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../../lib/api'
import { StepApiKey } from './StepApiKey'
import { StepFirstClient } from './StepFirstClient'

const STEPS = [
  { title: 'Anthropic API key', ready: true },
  { title: 'First client', ready: true },
  { title: 'Posting provider', ready: false },
  { title: 'Meta analytics', ready: false },
  { title: 'Sample render', ready: false }
]

export function Onboarding({ settings, onDone }: { settings: Settings; onDone: (s: Settings) => void }) {
  const [step, setStep] = useState(Math.min(settings.onboardingStep, 1))
  const [hasKey, setHasKey] = useState(false)

  useEffect(() => {
    unwrap(api.secrets.has('anthropic_api_key')).then(setHasKey).catch(() => undefined)
  }, [step])

  const go = async (next: number) => {
    const s = await unwrap(api.settings.update({ onboardingStep: next }))
    setStep(next)
    return s
  }

  const finish = async () => {
    const s = await unwrap(api.settings.update({ onboardingStep: 2, onboardingDone: true }))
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
          const skipped = i === 0 && i < step && !hasKey
          const cls = i === step ? 'current' : i < step ? (skipped ? 'later' : 'done') : s.ready ? '' : 'later'
          return (
            <li key={s.title} className={cls}>
              <span className="num">{i < step && !skipped ? '✓' : i + 1}</span>
              <span>{s.title}</span>
              {!s.ready && <span className="tag">later</span>}
              {skipped && <span className="tag">skipped</span>}
            </li>
          )
        })}
      </ol>
      <section className="card onboarding-card">
        {step === 0 && <StepApiKey onNext={() => go(1)} />}
        {step === 1 && <StepFirstClient onBack={() => go(0)} onNext={finish} />}
      </section>
    </div>
  )
}
