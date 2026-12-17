import { useCallback, useEffect, useMemo, useState } from 'react'
import { BUDGET_BLOCKED } from '@shared/ai'
import {
  METRIC_FIELDS,
  METRIC_LABELS,
  RANGES,
  WEEKDAY_NAMES,
  hourLabel,
  istDate,
  monthLabel,
  monthOf,
  previousMonth,
  shortNumber,
  type AnalyticsOverview,
  type DayPoint,
  type MetricField,
  type MonthlyReport,
  type MonthlyStats,
  type PostNumbers,
  type RangeDays,
  type Totals
} from '@shared/analytics'
import { api, unwrap } from '../lib/api'
import { shortDate } from '../lib/format'
import { ErrorNote, Modal } from './Modal'

const when = (iso: string) => {
  const t = new Date(new Date(iso).getTime() + 330 * 60_000)
  return `${WEEKDAY_NAMES[t.getUTCDay()]!.slice(0, 3)} ${t.getUTCDate()} ${t.toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' })}, ${hourLabel(t.getUTCHours())}`
}
const dayOf = (iso: string) => shortDate(istDate(new Date(iso)))
const pct = (r: number | null) => (r === null ? '–' : `${(r * 100).toFixed(1)}%`)

function Change({ cur, prev, prevPosts }: { cur: number; prev: number; prevPosts: number }) {
  if (!prevPosts || !prev) return <span className="muted tiny">No earlier posts to compare</span>
  const p = Math.round(((cur - prev) / prev) * 100)
  return <span className={`tiny ${p >= 0 ? 'ok-text' : 'error-box'}`}>{p >= 0 ? '+' : ''}{p}% vs the period before</span>
}

function Tiles({ totals, previous }: { totals: Totals; previous: Totals }) {
  const items: Array<{ label: string; key: 'views' | 'reach' | 'engagement' | 'follows' }> = [
    { label: 'Views', key: 'views' },
    { label: 'Reach', key: 'reach' },
    { label: 'Engagement', key: 'engagement' },
    { label: 'Follows', key: 'follows' }
  ]
  return (
    <div className="stat-row analytics-tiles">
      <div className="stat">
        <div className="muted tiny">Posts</div>
        <div className="stat-n">{totals.posts}</div>
        <span className="muted tiny">Engagement rate {pct(totals.engagementRate)}</span>
      </div>
      {items.map((i) => (
        <div key={i.key} className="stat">
          <div className="muted tiny">{i.label}</div>
          <div className="stat-n" title={totals[i.key].toLocaleString('en-IN')}>{shortNumber(totals[i.key])}</div>
          <Change cur={totals[i.key]} prev={previous[i.key]} prevPosts={previous.posts} />
        </div>
      ))}
    </div>
  )
}

/** Views gained per day, from the daily snapshots. Plain SVG in the app's colours. */
function DayChart({ days }: { days: DayPoint[] }) {
  const max = Math.max(1, ...days.map((d) => d.views))
  const w = 720
  const h = 150
  const bw = w / Math.max(1, days.length)
  if (!days.some((d) => d.views > 0)) {
    return <p className="muted tiny">No daily gains yet. They show from the second day a post has numbers, since each day is compared with the one before.</p>
  }
  return (
    <svg className="day-chart" viewBox={`0 0 ${w} ${h + 18}`} role="img" aria-label="Views gained per day">
      {days.map((d, i) => {
        const bh = Math.round((d.views / max) * h)
        return (
          <g key={d.date}>
            <title>{`${shortDate(d.date)}: ${d.views.toLocaleString('en-IN')} views, ${d.engagement.toLocaleString('en-IN')} engagement`}</title>
            <rect x={i * bw + 1} y={h - bh} width={Math.max(1, bw - 2)} height={Math.max(bh, d.views > 0 ? 1 : 0)} rx={2} fill="var(--accent-2)" />
          </g>
        )
      })}
      <line x1={0} y1={h} x2={w} y2={h} stroke="var(--line)" />
      <text x={0} y={h + 14} fill="var(--muted)" fontSize={11}>{shortDate(days[0]!.date)}</text>
      <text x={w} y={h + 14} fill="var(--muted)" fontSize={11} textAnchor="end">{shortDate(days.at(-1)!.date)}</text>
      <text x={w} y={12} fill="var(--muted)" fontSize={11} textAnchor="end">{shortNumber(max)} a day at most</text>
    </svg>
  )
}

function PostLine({ p, rank, onEnter }: { p: PostNumbers; rank?: number; onEnter: (p: PostNumbers) => void }) {
  return (
    <div className="week-row analytics-post">
      {rank !== undefined && <span className="rank">{rank}</span>}
      <div className="grow stack tight" style={{ minWidth: 0 }}>
        <div className="row" style={{ minWidth: 0 }}>
          <b className="clamp" style={{ WebkitLineClamp: 1 }}>{p.title}</b>
          <span className="tag small-tag">{p.platform ?? p.provider}</span>
        </div>
        <span className="muted tiny">
          {when(p.publishedAt)}
          {p.latestDate ? ` · numbers from ${shortDate(p.latestDate)}` : ' · no numbers yet'}
          {p.metricsError ? ` · ${p.metricsError}` : ''}
        </span>
      </div>
      <div className="analytics-nums">
        <span><b>{p.latest.views !== undefined ? shortNumber(p.latest.views) : '–'}</b> views</span>
        <span><b>{p.latest.reach !== undefined ? shortNumber(p.latest.reach) : '–'}</b> reach</span>
        <span><b>{shortNumber(p.engagement)}</b> eng. ({pct(p.engagementRate)})</span>
      </div>
      <button className="btn ghost small" onClick={() => onEnter(p)}>Enter numbers</button>
    </div>
  )
}

/** A form for numbers typed in by hand, for posts the providers can't report on. */
function ManualNumbers({ post, onClose, onSaved }: { post: PostNumbers; onClose: () => void; onSaved: () => void }) {
  const [vals, setVals] = useState<Record<MetricField, string>>(
    () => Object.fromEntries(METRIC_FIELDS.map((f) => [f, post.latest[f] !== undefined ? String(post.latest[f]) : ''])) as Record<MetricField, string>
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      const input: Record<string, unknown> = { postId: post.id }
      for (const f of METRIC_FIELDS) {
        const v = vals[f].replace(/[,\s]/g, '')
        if (v === '') continue
        if (!/^\d+$/.test(v)) throw new Error(`${METRIC_LABELS[f]} must be a whole number.`)
        input[f] = Number(v)
      }
      await unwrap(api.analytics.saveManual(input as never))
      onSaved()
      onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Numbers · ${post.title}`} onClose={onClose}>
      <div className="stack">
        <p className="muted tiny">Type the lifetime numbers the platform shows today. Empty boxes keep what was saved before. They are saved as today's numbers.</p>
        <div className="grid2">
          {METRIC_FIELDS.map((f) => (
            <label key={f} className="field">
              <span>{METRIC_LABELS[f]}</span>
              <input inputMode="numeric" value={vals[f]} onChange={(e) => setVals({ ...vals, [f]: e.target.value })} />
            </label>
          ))}
        </div>
        <ErrorNote error={error} />
        <div className="row">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>Save numbers</button>
        </div>
      </div>
    </Modal>
  )
}

function BestTimesCard({ o }: { o: AnalyticsOverview }) {
  const bt = o.bestTimes
  const max = Math.max(1, ...bt.byWeekday.map((d) => d.avgViews))
  return (
    <div className="card stack">
      <h3>Best times to post</h3>
      <p className="muted tiny">From this client's own posts, all time, India time. Average views per post.</p>
      {bt.best ? (
        <p>
          <b>{WEEKDAY_NAMES[bt.best.weekday]} around {hourLabel(bt.best.hour)}</b>: {shortNumber(bt.best.avgViews)} views a post on average, over {bt.best.posts} posts.
        </p>
      ) : (
        <p className="muted">{bt.note}</p>
      )}
      {bt.byWeekday.some((d) => d.posts > 0) && (
        <div className="weekday-bars">
          {bt.byWeekday.map((d) => (
            <div key={d.weekday} className="weekday-bar" title={`${WEEKDAY_NAMES[d.weekday]}: ${d.posts} posts, ${d.avgViews.toLocaleString('en-IN')} views on average`}>
              <div className="bar-track"><div className="bar-fill" style={{ height: `${Math.round((d.avgViews / max) * 100)}%` }} /></div>
              <span className="tiny muted">{WEEKDAY_NAMES[d.weekday]!.slice(0, 3)}</span>
              <span className="tiny">{d.posts ? shortNumber(d.avgViews) : '–'}</span>
            </div>
          ))}
        </div>
      )}
      {bt.best && bt.note && <p className="muted tiny">{bt.note}</p>}
    </div>
  )
}

function monthOptions(): string[] {
  const out: string[] = []
  let m = monthOf(new Date())
  for (let i = 0; i < 12; i++) {
    out.push(m)
    m = previousMonth(m)
  }
  return out
}

/** The monthly "What worked" summary and the read-only client report PDF. */
function MonthlyReportCard({ clientId, onWritten }: { clientId: string; onWritten: () => void }) {
  const months = useMemo(monthOptions, [])
  const [month, setMonth] = useState(months[1] ?? months[0]!)
  const [report, setReport] = useState<MonthlyReport | null>(null)
  const [stats, setStats] = useState<MonthlyStats | null>(null)
  const [busy, setBusy] = useState<'write' | 'pdf' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<string | null>(null)

  const load = useCallback(async () => {
    setNote(null)
    setReport(await unwrap(api.analytics.report(clientId, month)))
    setStats(await unwrap(api.analytics.stats(clientId, month)))
  }, [clientId, month])
  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  async function write(override = false) {
    setBusy('write')
    setError(null)
    setBlocked(null)
    setNote(null)
    try {
      const r = await unwrap(api.analytics.writeMonthly({ clientId, month, override }))
      setReport(r.data.report)
      setStats(r.data.report.stats)
      setNote(
        `Summary saved. Cost ₹${r.meta.costInr.toFixed(2)}.${r.data.moved ? ` ${r.data.moved} card${r.data.moved === 1 ? '' : 's'} moved to Reported.` : ''}${r.meta.budgetWarning ? ` ${r.meta.budgetWarning}` : ''}`
      )
      onWritten()
    } catch (e) {
      const msg = (e as Error).message
      if (msg.startsWith(BUDGET_BLOCKED)) setBlocked(msg.slice(BUDGET_BLOCKED.length).trim())
      else setError(msg)
    } finally {
      setBusy(null)
    }
  }

  async function pdf() {
    setBusy('pdf')
    setError(null)
    setNote(null)
    try {
      const r = await unwrap(api.analytics.exportPdf(clientId, month))
      if (r.path) setNote(`Report saved to ${r.path}`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const byId = new Map((report?.stats.posts ?? stats?.posts ?? []).map((p) => [p.id, p]))
  const withNumbers = stats?.posts.filter((p) => p.latestDate).length ?? 0
  return (
    <div className="card stack">
      <div className="row wrap">
        <h3>Monthly report</h3>
        <span className="grow" />
        <select className="month-input" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </div>
      <p className="muted tiny">
        Claude reads the month's saved numbers and writes what worked, what to change and 5 ideas for next month. The summary stays with this client, and that
        month's cards move from Published to Reported. The PDF is a read-only report you can send the client.
      </p>
      {stats && (
        <p className="tiny">
          {stats.posts.length} post{stats.posts.length === 1 ? '' : 's'} went out in {monthLabel(month)}, {withNumbers} with numbers.
        </p>
      )}
      {blocked && (
        <div className="notice err stack">
          <span>{blocked} Running this goes over the budget you set.</span>
          <div className="row">
            <button className="btn danger" onClick={() => write(true)}>Run anyway</button>
            <button className="btn ghost" onClick={() => setBlocked(null)}>Cancel</button>
          </div>
        </div>
      )}
      {note && <div className="notice ok">{note}</div>}
      <ErrorNote error={error} />
      <div className="row wrap">
        <button className="btn primary" disabled={!!busy || !withNumbers} title={!withNumbers ? 'This month has no posts with numbers yet' : undefined} onClick={() => write()}>
          {busy === 'write' ? 'Claude is writing…' : report ? 'Write it again with Claude' : 'Write summary with Claude'}
        </button>
        <button className="btn" disabled={!!busy || !stats?.posts.length} onClick={pdf}>
          {busy === 'pdf' ? 'Making the PDF…' : 'Export PDF'}
        </button>
        {report && <span className="muted tiny">Written {dayOf(report.updatedAt)}</span>}
      </div>
      {report && (
        <div className="stack report-view">
          <p><b>{report.summary.headline}</b></p>
          {report.summary.top.length > 0 && (
            <div className="stack tight">
              <span className="muted tiny">What worked</span>
              {report.summary.top.map((t) => (
                <p key={t.postId}><b>{byId.get(t.postId)?.title ?? 'Post'}</b>: {t.why}</p>
              ))}
            </div>
          )}
          {report.summary.weak.length > 0 && (
            <div className="stack tight">
              <span className="muted tiny">What to change</span>
              {report.summary.weak.map((t) => (
                <p key={t.postId}><b>{byId.get(t.postId)?.title ?? 'Post'}</b>: {t.why}</p>
              ))}
            </div>
          )}
          <div className="stack tight">
            <span className="muted tiny">Ideas for next month</span>
            {report.summary.ideas.map((i) => (
              <p key={i.title}><b>{i.title}</b>: "{i.hook}" <span className="muted">{i.why}</span></p>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The Analytics tab: the client's own numbers from Buffer, Zernio or Meta (or typed in), saved once a
 * day. Shows totals against the period before, daily gains, top posts, best times and the monthly report.
 */
export function AnalyticsPanel({ clientId }: { clientId: string }) {
  const [range, setRange] = useState<RangeDays>(30)
  const [o, setO] = useState<AnalyticsOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [entering, setEntering] = useState<PostNumbers | null>(null)

  const load = useCallback(async () => {
    setO(await unwrap(api.analytics.overview({ clientId, rangeDays: range })))
  }, [clientId, range])
  useEffect(() => {
    load().catch((e: Error) => setError(e.message))
  }, [load])

  async function refresh() {
    setRefreshing(true)
    setError(null)
    setNote(null)
    try {
      const r = await unwrap(api.analytics.refresh(clientId))
      setNote(r.message)
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setRefreshing(false)
    }
  }

  if (!o) return <ErrorNote error={error} />
  return (
    <div className="stack">
      <div className="row wrap">
        <div className="seg" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{r} days</button>
          ))}
        </div>
        <span className="muted tiny">{shortDate(o.from)} to {shortDate(o.to)}, posts published in this range</span>
        <span className="grow" />
        <span className="muted tiny">{o.lastRefreshAt ? `Last checked ${dayOf(o.lastRefreshAt)}` : 'Not checked yet'}</span>
        <button className="btn" disabled={refreshing} onClick={refresh}>{refreshing ? 'Asking…' : 'Refresh numbers'}</button>
      </div>
      {note && <div className="notice ok">{note}</div>}
      <ErrorNote error={error} />
      {o.problems.length > 0 && (
        <div className="notice warn">
          {o.problems.length} post{o.problems.length === 1 ? '' : 's'} had no numbers on the last check. The reason shows under each post below.
        </div>
      )}

      <Tiles totals={o.totals} previous={o.previous} />

      <div className="card stack">
        <h3>Views gained per day</h3>
        <DayChart days={o.days} />
      </div>

      <div className="grid2 analytics-grid">
        <div className="card stack">
          <h3>Top posts</h3>
          {o.topPosts.length === 0 ? (
            <p className="muted">No posts were published in the last {o.rangeDays} days.</p>
          ) : (
            o.topPosts.map((p, i) => <PostLine key={p.id} p={p} rank={i + 1} onEnter={setEntering} />)
          )}
        </div>
        <BestTimesCard o={o} />
      </div>

      {o.posts.length > o.topPosts.length && (
        <div className="card stack">
          <h3>Every post in this range</h3>
          {o.posts.slice(o.topPosts.length).map((p) => <PostLine key={p.id} p={p} onEnter={setEntering} />)}
        </div>
      )}

      <MonthlyReportCard clientId={clientId} onWritten={() => void load()} />

      <p className="muted tiny">
        Numbers come from Buffer, Zernio or Meta with this client's own connection, once a day for posts from the last 90 days. Meta can take up to 48 hours.
        Posts made by export, or numbers a provider doesn't give, can be typed in with Enter numbers.
      </p>
      {entering && <ManualNumbers post={entering} onClose={() => setEntering(null)} onSaved={() => void load()} />}
    </div>
  )
}
