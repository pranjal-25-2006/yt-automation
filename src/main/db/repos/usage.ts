import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { BudgetStatus, CostSummary } from '@shared/ai'
import { nowIso } from '../connection'

export interface UsageEntry {
  clientId: string | null
  contentItemId?: string | null
  step: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  inrRate: number
  budgetOverride?: boolean
}

/** "2026-12" for a date, in local time. */
export function monthOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** Start and end (exclusive) of a local calendar month, as ISO strings. */
export function monthBounds(month: string): { start: string; end: string } {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return { start: new Date(y, m - 1, 1).toISOString(), end: new Date(y, m, 1).toISOString() }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Turns spend against a budget into ok / warn (80%+) / blocked (100%+). */
export function budgetLevel(budgetInr: number | null | undefined, spentInr: number): BudgetStatus {
  if (!budgetInr || budgetInr <= 0) return { budgetInr: null, spentInr: round2(spentInr), ratio: null, level: 'none' }
  const ratio = spentInr / budgetInr
  return {
    budgetInr,
    spentInr: round2(spentInr),
    ratio,
    level: ratio >= 1 ? 'blocked' : ratio >= 0.8 ? 'warn' : 'ok'
  }
}

/** The usage log: one row per Claude call, with its cost in USD and INR. */
export function createUsageRepo(db: Database.Database) {
  const insert = db.prepare(
    `INSERT INTO usage_log (id, client_id, content_item_id, step, model, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, cost_usd, cost_inr, inr_rate, budget_override, created_at, updated_at)
     VALUES (@id, @client_id, @content_item_id, @step, @model, @input, @output, @cache_read, @cache_write,
       @cost_usd, @cost_inr, @inr_rate, @override, @ts, @ts)`
  )

  return {
    log(e: UsageEntry, now: Date = new Date()): { costInr: number } {
      const costInr = e.costUsd * e.inrRate
      const ts = now.toISOString()
      insert.run({
        id: randomUUID(),
        client_id: e.clientId,
        content_item_id: e.contentItemId ?? null,
        step: e.step,
        model: e.model,
        input: e.inputTokens,
        output: e.outputTokens,
        cache_read: e.cacheReadTokens,
        cache_write: e.cacheWriteTokens,
        cost_usd: e.costUsd,
        cost_inr: costInr,
        inr_rate: e.inrRate,
        override: e.budgetOverride ? 1 : 0,
        ts: ts || nowIso()
      })
      return { costInr }
    },

    /** Rupees spent by one client in a local month. */
    monthSpend(clientId: string, month: string): number {
      const { start, end } = monthBounds(month)
      const r = db
        .prepare('SELECT COALESCE(SUM(cost_inr), 0) AS s FROM usage_log WHERE client_id = ? AND created_at >= ? AND created_at < ?')
        .get(clientId, start, end) as { s: number }
      return r.s
    },

    budget(clientId: string, month: string): BudgetStatus {
      const c = db.prepare('SELECT monthly_budget_inr AS b FROM clients WHERE id = ?').get(clientId) as { b: number | null } | undefined
      return budgetLevel(c?.b ?? null, this.monthSpend(clientId, month))
    },

    summary(month: string): CostSummary {
      const { start, end } = monthBounds(month)
      const inMonth = 'u.created_at >= @start AND u.created_at < @end'
      const p = { start, end }
      const totals = db
        .prepare(`SELECT COALESCE(SUM(cost_inr),0) AS inr, COALESCE(SUM(cost_usd),0) AS usd, COUNT(*) AS n FROM usage_log u WHERE ${inMonth}`)
        .get(p) as { inr: number; usd: number; n: number }

      const byClient = (
        db
          .prepare(
            `SELECT u.client_id AS clientId, COALESCE(c.name, 'No client') AS clientName, SUM(u.cost_inr) AS inr,
               COUNT(*) AS calls, c.monthly_budget_inr AS budgetInr
             FROM usage_log u LEFT JOIN clients c ON c.id = u.client_id
             WHERE ${inMonth} GROUP BY u.client_id ORDER BY inr DESC`
          )
          .all(p) as Array<{ clientId: string | null; clientName: string; inr: number; calls: number; budgetInr: number | null }>
      ).map((r) => ({ ...r, inr: round2(r.inr), ratio: r.budgetInr ? r.inr / r.budgetInr : null }))

      const byItem = (
        db
          .prepare(
            `SELECT u.content_item_id AS contentItemId, ci.title AS title, COALESCE(c.name, '') AS clientName,
               SUM(u.cost_inr) AS inr, COUNT(*) AS calls
             FROM usage_log u JOIN content_items ci ON ci.id = u.content_item_id LEFT JOIN clients c ON c.id = ci.client_id
             WHERE ${inMonth} GROUP BY u.content_item_id ORDER BY inr DESC LIMIT 20`
          )
          .all(p) as CostSummary['byItem']
      ).map((r) => ({ ...r, inr: round2(r.inr) }))

      const byStep = (
        db
          .prepare(`SELECT step, SUM(cost_inr) AS inr, COUNT(*) AS calls FROM usage_log u WHERE ${inMonth} GROUP BY step ORDER BY inr DESC`)
          .all(p) as CostSummary['byStep']
      ).map((r) => ({ ...r, inr: round2(r.inr) }))

      // The chosen month and the five before it.
      const [y, m] = month.split('-').map(Number) as [number, number]
      const byMonth: CostSummary['byMonth'] = []
      for (let i = 5; i >= 0; i--) {
        const mm = monthOf(new Date(y, m - 1 - i, 1))
        const b = monthBounds(mm)
        const r = db.prepare('SELECT COALESCE(SUM(cost_inr),0) AS s FROM usage_log WHERE created_at >= ? AND created_at < ?').get(b.start, b.end) as { s: number }
        byMonth.push({ month: mm, inr: round2(r.s) })
      }

      const recent = (
        db
          .prepare(
            `SELECT u.created_at AS createdAt, COALESCE(c.name, 'No client') AS clientName, u.step, u.model,
               u.cost_inr AS inr, u.input_tokens + u.cache_read_tokens + u.cache_write_tokens AS tokensIn,
               u.output_tokens AS tokensOut, u.budget_override AS override
             FROM usage_log u LEFT JOIN clients c ON c.id = u.client_id
             WHERE ${inMonth} ORDER BY u.created_at DESC, u.rowid DESC LIMIT 20`
          )
          .all(p) as Array<Omit<CostSummary['recent'][number], 'override'> & { override: number }>
      ).map((r) => ({ ...r, inr: round2(r.inr), override: r.override === 1 }))

      return { month, totalInr: round2(totals.inr), totalUsd: Math.round(totals.usd * 10000) / 10000, calls: totals.n, byClient, byItem, byStep, byMonth, recent }
    }
  }
}
export type UsageRepo = ReturnType<typeof createUsageRepo>
