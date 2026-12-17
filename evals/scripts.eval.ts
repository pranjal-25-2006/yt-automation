/**
 * Script evals: runs the real script writer on 20 sample briefs and checks each result.
 * This calls the paid Anthropic API, so it only runs when you ask:
 *
 *   YTA_EVALS=1 ANTHROPIC_API_KEY=sk-ant-... npm run eval
 *
 * Optional: YTA_EVALS_LIMIT=3 runs only the first 3 briefs. A report is written to evals/results/.
 * Nothing here touches your real app data: it uses a throwaway in-memory database.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ScriptBody } from '../src/shared/ai'
import { grade, type EvalBrief } from './grade'
import { aiStack, memDb } from '../tests/helpers'


const enabled = process.env.YTA_EVALS === '1' && !!process.env.ANTHROPIC_API_KEY
const briefs = (JSON.parse(readFileSync(join(__dirname, 'briefs.json'), 'utf8')) as EvalBrief[]).slice(0, Number(process.env.YTA_EVALS_LIMIT) || undefined)

describe.skipIf(!enabled)('script evals (paid API)', () => {
  const results: Array<{ id: string; ok: boolean; problems: string[]; costInr: number; calls: number; body?: ScriptBody; error?: string }> = []

  for (const b of briefs) {
    it(b.id, async () => {
      const db = memDb()
      const s = aiStack(db, { key: process.env.ANTHROPIC_API_KEY!, fetch: globalThis.fetch })
      const client = s.clients.create(b.client)
      const brief = s.briefs.create({ clientId: client.id, ...b.brief })
      const item = s.content.create({ clientId: client.id, briefId: brief.id, title: b.content.title })
      try {
        const r = await s.scriptService.generate({ contentItemId: item.id, language: b.language, durationS: b.durationS, direction: b.direction })
        const problems = grade(b, r.data.body)
        results.push({ id: b.id, ok: problems.length === 0, problems, costInr: r.meta.costInr, calls: r.meta.calls, body: r.data.body })
      } catch (e) {
        results.push({ id: b.id, ok: false, problems: [], costInr: 0, calls: 0, error: (e as Error).message })
        throw e
      }
    }, 180_000)
  }

  it('writes the report', () => {
    const dir = join(__dirname, 'results')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `scripts-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    const passed = results.filter((r) => r.ok).length
    const cost = results.reduce((n, r) => n + r.costInr, 0)
    writeFileSync(file, JSON.stringify({ passed, total: results.length, costInr: Math.round(cost * 100) / 100, results }, null, 2))
    console.log(`Script evals: ${passed}/${results.length} passed every check. Cost ₹${cost.toFixed(2)}. Report: ${file}`)
    expect(results.length).toBe(briefs.length)
  })
})

describe.skipIf(enabled)('script evals', () => {
  it('are skipped unless YTA_EVALS=1 and ANTHROPIC_API_KEY are set (they call the paid API)', () => {
    expect(briefs.length).toBeGreaterThan(0)
  })
})
