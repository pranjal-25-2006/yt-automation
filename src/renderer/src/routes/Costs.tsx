import { useEffect, useState } from 'react'
import type { CostSummary } from '@shared/ai'
import { api, unwrap } from '../lib/api'
import { stamp } from '../lib/format'

const thisMonth = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: n < 10 ? 2 : 0 })}`
const monthName = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
const STEP_LABEL: Record<string, string> = {
  script: 'Scripts', hooks: 'Hooks', section: 'Section rewrites', caption: 'Captions', research: 'Research',
  template_props: 'Video templates', animation: 'Animations', report: 'Reports', other: 'Other'
}

/** What Claude has cost, per client, per video and per month, against each client's budget. */
export function Costs() {
  const [month, setMonth] = useState(thisMonth())
  const [data, setData] = useState<CostSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setError(null)
    unwrap(api.costs.summary(month)).then(setData, (e: Error) => setError(e.message))
  }, [month])

  const maxMonth = Math.max(1, ...(data?.byMonth.map((m) => m.inr) ?? [0]))
  const over = data?.byClient.filter((c) => c.ratio !== null && c.ratio >= 0.8) ?? []

  return (
    <div className="page">
      <div className="row">
        <h1 className="grow">AI costs</h1>
        <input type="month" className="month-input" aria-label="Month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      </div>
      {error && <div className="notice err">{error}</div>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {over.map((c) => (
            <div key={c.clientId ?? 'none'} className={`notice ${c.ratio! >= 1 ? 'err' : 'warn'}`}>
              {c.clientName} has used {Math.round(c.ratio! * 100)}% of its {inr(c.budgetInr!)} budget in {monthName(month)}
              {c.ratio! >= 1 ? '. New Claude calls for this client need an override.' : '.'}
            </div>
          ))}
          <div className="stat-row">
            <div className="stat"><div className="stat-n">{inr(data.totalInr)}</div><div className="muted tiny">spent in {monthName(month)}</div></div>
            <div className="stat"><div className="stat-n">${data.totalUsd.toFixed(2)}</div><div className="muted tiny">in US dollars</div></div>
            <div className="stat"><div className="stat-n">{data.calls}</div><div className="muted tiny">Claude calls</div></div>
          </div>

          <section className="card stack">
            <h2>Last 6 months</h2>
            <div className="bars">
              {data.byMonth.map((m) => (
                <div key={m.month} className={`bar${m.month === month ? ' current' : ''}`} title={`${monthName(m.month)}: ${inr(m.inr)}`}>
                  <div className="bar-fill" style={{ height: `${Math.max(2, (m.inr / maxMonth) * 100)}%` }} />
                  <span className="tiny">{monthName(m.month)}</span>
                  <span className="tiny muted">{inr(m.inr)}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="grid2">
            <section className="card stack">
              <h2>By client</h2>
              {data.byClient.length === 0 && <p className="muted">No Claude calls this month.</p>}
              {data.byClient.map((c) => (
                <div key={c.clientId ?? 'none'} className="stack budget-line">
                  <div className="row">
                    <span className="grow">{c.clientName}</span>
                    <b>{inr(c.inr)}</b>
                    <span className="muted tiny">{c.budgetInr ? `of ${inr(c.budgetInr)}` : 'no budget'}</span>
                  </div>
                  {c.ratio !== null && (
                    <div className="meter"><div className={`meter-fill${c.ratio >= 1 ? ' over' : c.ratio >= 0.8 ? ' near' : ''}`} style={{ width: `${Math.min(100, c.ratio * 100)}%` }} /></div>
                  )}
                </div>
              ))}
            </section>
            <section className="card stack">
              <h2>By kind of work</h2>
              {data.byStep.length === 0 && <p className="muted">Nothing yet.</p>}
              {data.byStep.map((s) => (
                <div key={s.step} className="row">
                  <span className="grow">{STEP_LABEL[s.step] ?? s.step}</span>
                  <span className="muted tiny">{s.calls} calls</span>
                  <b>{inr(s.inr)}</b>
                </div>
              ))}
            </section>
          </div>

          <section className="card stack">
            <h2>By video</h2>
            {data.byItem.length === 0 ? (
              <p className="muted">No video has Claude costs this month.</p>
            ) : (
              <table className="table">
                <thead><tr><th>Video</th><th>Client</th><th>Calls</th><th>Cost</th></tr></thead>
                <tbody>
                  {data.byItem.map((i) => (
                    <tr key={i.contentItemId}><td>{i.title}</td><td className="muted">{i.clientName}</td><td>{i.calls}</td><td>{inr(i.inr)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card stack">
            <h2>Recent calls</h2>
            {data.recent.length === 0 ? (
              <p className="muted">None yet.</p>
            ) : (
              <table className="table">
                <thead><tr><th>When</th><th>Client</th><th>Work</th><th>Model</th><th>Tokens in / out</th><th>Cost</th></tr></thead>
                <tbody>
                  {data.recent.map((r, i) => (
                    <tr key={i}>
                      <td className="muted">{stamp(r.createdAt)}</td>
                      <td>{r.clientName}</td>
                      <td>{STEP_LABEL[r.step] ?? r.step}{r.override ? <span className="tag warn-tag">over budget</span> : null}</td>
                      <td className="muted tiny">{r.model}</td>
                      <td className="muted">{r.tokensIn.toLocaleString('en-IN')} / {r.tokensOut.toLocaleString('en-IN')}</td>
                      <td>{inr(r.inr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <p className="muted tiny">Costs use the prices in Settings and the rupee rate at the time of each call. Your Anthropic invoice is the final word.</p>
        </>
      )}
    </div>
  )
}
