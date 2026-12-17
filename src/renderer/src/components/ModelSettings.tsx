import { useState } from 'react'
import { DEFAULT_MODELS, DEFAULT_PRICES, TIERS, type ModelPrice, type Tier } from '@shared/ai'
import type { Settings } from '@shared/schemas'

const TIER_LABEL: Record<Tier, string> = {
  fast: 'Fast (captions, metadata)',
  standard: 'Standard (scripts, hooks, research)',
  strong: 'Strong (animation code only)'
}
const FIELDS: Array<[keyof ModelPrice, string]> = [
  ['input', 'Input'],
  ['output', 'Output'],
  ['cacheRead', 'Cache read'],
  ['cacheWrite', 'Cache write']
]

/** Which model each tier uses, and the USD-per-million-token prices used for cost tracking. */
export function ModelSettings({ settings, busy, onSave }: { settings: Settings; busy: boolean; onSave: (patch: Partial<Settings>) => void }) {
  const [models, setModels] = useState(settings.aiModels)
  const [prices, setPrices] = useState<Record<string, Record<keyof ModelPrice, string>>>(() =>
    Object.fromEntries(Object.entries(settings.aiPrices).map(([m, p]) => [m, Object.fromEntries(FIELDS.map(([k]) => [k, String(p[k])])) as Record<keyof ModelPrice, string>]))
  )
  const [newModel, setNewModel] = useState('')

  const missing = TIERS.filter((t) => !prices[models[t]])
  const parsed = Object.fromEntries(
    Object.entries(prices).map(([m, p]) => [m, Object.fromEntries(FIELDS.map(([k]) => [k, Number(p[k])])) as ModelPrice])
  )
  const valid = Object.values(parsed).every((p) => FIELDS.every(([k]) => Number.isFinite(p[k]) && p[k] >= 0))

  return (
    <section className="card stack">
      <h2>Models and prices</h2>
      <p className="muted tiny">Each kind of work uses the cheapest model that does it well. Prices are US dollars per million tokens and drive the cost reports and budgets.</p>
      <div className="grid3">
        {TIERS.map((t) => (
          <label key={t} className="field">
            <span>{TIER_LABEL[t]}</span>
            <input value={models[t]} aria-label={`${t} model`} onChange={(e) => setModels({ ...models, [t]: e.target.value.trim() })} />
          </label>
        ))}
      </div>
      <table className="table">
        <thead>
          <tr><th>Model</th>{FIELDS.map(([, l]) => <th key={l}>{l}</th>)}<th /></tr>
        </thead>
        <tbody>
          {Object.entries(prices).map(([m, p]) => (
            <tr key={m}>
              <td className="tiny">{m}</td>
              {FIELDS.map(([k]) => (
                <td key={k}>
                  <input className="num-in" type="number" min={0} step="0.001" aria-label={`${m} ${k} price`} value={p[k]} onChange={(e) => setPrices({ ...prices, [m]: { ...p, [k]: e.target.value } })} />
                </td>
              ))}
              <td>
                {!Object.values(models).includes(m) && (
                  <button className="btn ghost small" aria-label={`Remove ${m}`} onClick={() => setPrices(Object.fromEntries(Object.entries(prices).filter(([x]) => x !== m)))}>✕</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <input value={newModel} placeholder="Add a model, e.g. claude-opus-5" onChange={(e) => setNewModel(e.target.value.trim())} />
        <button
          className="btn ghost"
          disabled={!/^[a-z0-9][a-z0-9.-]{2,79}$/.test(newModel) || !!prices[newModel]}
          onClick={() => {
            setPrices({ ...prices, [newModel]: { input: '0', output: '0', cacheRead: '0', cacheWrite: '0' } })
            setNewModel('')
          }}
        >
          Add price row
        </button>
      </div>
      {missing.length > 0 && <div className="notice warn">Add a price for {missing.map((t) => models[t]).join(', ')} so its costs can be tracked.</div>}
      <div className="row">
        <button className="btn" disabled={busy || missing.length > 0 || !valid} onClick={() => onSave({ aiModels: models, aiPrices: parsed })}>
          Save models and prices
        </button>
        <button
          className="btn ghost"
          disabled={busy}
          onClick={() => {
            setModels({ ...DEFAULT_MODELS })
            setPrices(Object.fromEntries(Object.entries(DEFAULT_PRICES).map(([m, p]) => [m, Object.fromEntries(FIELDS.map(([k]) => [k, String(p[k])])) as Record<keyof ModelPrice, string>])))
          }}
        >
          Reset to defaults
        </button>
      </div>
    </section>
  )
}
