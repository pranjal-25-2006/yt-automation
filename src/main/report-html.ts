import {
  METRIC_LABELS,
  WEEKDAY_NAMES,
  hourLabel,
  monthLabel,
  type MonthlyStats,
  type MonthlySummary,
  type PostNumbers,
  type Totals
} from '@shared/analytics'
import type { Client } from '@shared/schemas'

/** Escapes text for HTML. Every value from the database goes through this. */
export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const fmt = (n: number) => n.toLocaleString('en-IN')

function change(cur: number, prev: number, prevPosts: number): string {
  if (!prevPosts || !prev) return ''
  const pct = Math.round(((cur - prev) / prev) * 100)
  const cls = pct >= 0 ? 'up' : 'down'
  return `<span class="${cls}">${pct >= 0 ? '+' : ''}${pct}% vs last month</span>`
}

function when(iso: string): string {
  const t = new Date(new Date(iso).getTime() + 330 * 60_000)
  return `${WEEKDAY_NAMES[t.getUTCDay()]!.slice(0, 3)} ${t.getUTCDate()}, ${hourLabel(t.getUTCHours())}`
}

function tile(label: string, key: 'views' | 'reach' | 'engagement' | 'follows', t: Totals, p: Totals): string {
  return `<div class="tile"><div class="label">${esc(label)}</div><div class="num">${fmt(t[key])}</div>${change(t[key], p[key], p.posts)}</div>`
}

function postRow(p: PostNumbers): string {
  const rate = p.engagementRate === null ? '' : `${(p.engagementRate * 100).toFixed(1)}%`
  return `<tr><td>${esc(p.title)}</td><td>${esc(p.platform ?? p.provider)}</td><td>${esc(when(p.publishedAt))}</td>
    <td class="r">${p.latest.views !== undefined ? fmt(p.latest.views) : '–'}</td>
    <td class="r">${p.latest.reach !== undefined ? fmt(p.latest.reach) : '–'}</td>
    <td class="r">${fmt(p.engagement)}</td><td class="r">${rate}</td></tr>`
}

/**
 * The read-only monthly client report. Pure, so it can be tested; the app prints it to PDF.
 * It shows only saved numbers and the saved summary, and makes no forecasts.
 */
export function reportHtml(input: {
  client: Pick<Client, 'name'>
  month: string
  stats: MonthlyStats
  summary: MonthlySummary | null
  generatedAt: Date
}): string {
  const { client, month, stats, summary } = input
  const byId = new Map(stats.posts.map((p) => [p.id, p]))
  const title = `${client.name} · ${monthLabel(month)}`
  const listed = (items: Array<{ postId: string; why: string }>) =>
    items
      .map((x) => {
        const p = byId.get(x.postId)
        if (!p) return ''
        const views = p.latest.views !== undefined ? `${fmt(p.latest.views)} views` : 'no views reported'
        return `<li><b>${esc(p.title)}</b> <span class="muted">(${esc(views)})</span><br>${esc(x.why)}</li>`
      })
      .join('')
  const generated = input.generatedAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #1c1c1e; margin: 0; padding: 28px 34px; font-size: 12.5px; line-height: 1.45; }
  h1 { font-size: 22px; margin: 0 0 2px; }
  h2 { font-size: 15px; margin: 22px 0 8px; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  .muted { color: #6b6b70; }
  .tiles { display: flex; gap: 10px; margin-top: 16px; }
  .tile { flex: 1; border: 1px solid #ddd; border-radius: 8px; padding: 10px 12px; }
  .tile .label { color: #6b6b70; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
  .tile .num { font-size: 20px; font-weight: 600; margin: 2px 0; }
  .up { color: #1f7a3d; font-size: 11px; } .down { color: #b3261e; font-size: 11px; }
  ul { padding-left: 18px; margin: 0; } li { margin-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid #eee; vertical-align: top; }
  th { font-size: 11px; color: #6b6b70; text-transform: uppercase; } .r { text-align: right; }
  .headline { font-size: 14px; margin-top: 14px; }
  footer { margin-top: 26px; color: #8a8a8e; font-size: 10.5px; }
  tr { page-break-inside: avoid; } li { page-break-inside: avoid; }
</style></head>
<body>
<h1>${esc(client.name)}</h1>
<div class="muted">Monthly content report · ${esc(monthLabel(month))} · ${stats.totals.posts} post${stats.totals.posts === 1 ? '' : 's'}</div>
${summary ? `<p class="headline">${esc(summary.headline)}</p>` : ''}
<div class="tiles">
  ${tile('Views', 'views', stats.totals, stats.previous)}
  ${tile('Reach', 'reach', stats.totals, stats.previous)}
  ${tile('Engagement', 'engagement', stats.totals, stats.previous)}
  ${tile(METRIC_LABELS.follows, 'follows', stats.totals, stats.previous)}
</div>
${
  summary
    ? `<h2>What worked</h2><ul>${listed(summary.top) || '<li class="muted">No standout posts this month.</li>'}</ul>
${summary.weak.length ? `<h2>What to change</h2><ul>${listed(summary.weak)}</ul>` : ''}
<h2>Ideas for next month</h2><ul>${summary.ideas
        .map((i) => `<li><b>${esc(i.title)}</b>: "${esc(i.hook)}"<br><span class="muted">${esc(i.why)}</span></li>`)
        .join('')}</ul>`
    : ''
}
<h2>Every post</h2>
${
  stats.posts.length
    ? `<table><thead><tr><th>Post</th><th>Platform</th><th>Posted (IST)</th><th class="r">Views</th><th class="r">Reach</th><th class="r">Engagement</th><th class="r">Rate</th></tr></thead>
<tbody>${stats.posts.map(postRow).join('')}</tbody></table>`
    : '<p class="muted">No posts went out this month.</p>'
}
<footer>Numbers are as reported by each platform when this report was made, ${esc(generated)}. Engagement is likes, comments, saves and shares added up. A dash means the platform did not report that number.</footer>
</body></html>`
}
