import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { BUDGET_BLOCKED, costUsd, DEFAULT_PRICES, type ScriptBody } from '../src/shared/ai'
import { checkClaims } from '../src/shared/claims'
import { MIGRATIONS, migrate } from '../src/main/db/migrate'
import { monthOf } from '../src/main/db/repos/usage'
import { PROMPTS, parsePrompt } from '../src/main/ai/prompts'
import { aiStack, memDb } from './helpers'

const BODY: ScriptBody = {
  hook: 'Shaadi 10 din mein hai aur blouse fit nahi hua?',
  hookVariants: ['Shaadi 10 din mein hai aur blouse fit nahi hua?', 'Ek fitting, look ready.', 'Pastel lehenga, aap par bhi aisa hi.'],
  beats: [
    { onScreenText: '10 din, 1 fitting', voiceover: 'Ek hi visit mein final fitting.', visual: 'Bride walks into store' },
    { onScreenText: '3D florals', voiceover: 'Haath se lage 3D flowers.', visual: 'Close-up of florals' }
  ],
  cta: 'DM karke trial book kijiye.',
  caption: 'Fitting ka tension khatam.',
  hashtags: ['#bridallehenga', 'surat bride'],
  durationS: 30
}

interface Call {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** A fake Anthropic API. Each queued reply answers one request, in order. */
function fakeApi(replies: Array<{ text?: string; status?: number; stop?: string; model?: string; usage?: Record<string, number> }>) {
  const calls: Call[] = []
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v))
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push({ url: String(url), headers, body })
    const r = replies.shift()
    if (!r) throw new Error('unexpected extra request')
    if (r.status && r.status >= 400) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), {
        status: r.status,
        headers: { 'content-type': 'application/json' }
      })
    }
    const msg = {
      id: `msg_${calls.length}`,
      type: 'message',
      role: 'assistant',
      model: r.model ?? body.model,
      content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: r.text ?? '' }],
      stop_reason: r.stop ?? 'end_turn',
      stop_sequence: null,
      usage: r.usage ?? { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }
    }
    return new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { calls, fetch: fetchFn }
}

function setup(replies: Parameters<typeof fakeApi>[0], opts: { budget?: number; key?: string | null } = {}) {
  const db = memDb()
  const api = fakeApi(replies)
  const s = aiStack(db, { fetch: api.fetch, key: opts.key })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat', monthlyBudgetInr: opts.budget })
  const item = s.content.create({ clientId: client.id, title: 'Pastel lehenga trial ad' })
  return { db, api, s, client, item }
}

const usageRows = (db: Database.Database) =>
  db.prepare('SELECT step, model, cost_usd, cost_inr, budget_override FROM usage_log ORDER BY rowid').all() as Array<{
    step: string; model: string; cost_usd: number; cost_inr: number; budget_override: number
  }>

describe('Claude service and script generation', () => {
  it('generates a script, saves it as v1, logs the cost and moves the card to Scripting', async () => {
    const { api, s, item, db } = setup([{ text: JSON.stringify(BODY) }])
    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })
    expect(r.data.version).toBe(1)
    expect(r.data.source).toBe('generated')
    expect(r.data.body.hashtags).toEqual(['bridallehenga', 'surat bride'.replace(' ', '')])
    expect(s.content.get(item.id)!.status).toBe('scripting')

    // Request: brand profile and task prompt cached, JSON schema, effort, fallback for Sonnet.
    const req = api.calls[0]!
    expect(req.url).toContain('/v1/messages')
    expect(req.body.model).toBe('claude-sonnet-5-5')
    const system = req.body.system as Array<{ text: string; cache_control?: unknown }>
    expect(system[1]!.text).toContain('Brand: Wedding Surat')
    expect(system[1]!.cache_control).toEqual({ type: 'ephemeral' })
    expect(system[2]!.cache_control).toEqual({ type: 'ephemeral' })
    expect(req.body.output_config).toMatchObject({ effort: 'medium', format: { type: 'json_schema' } })
    expect(req.body.fallbacks).toBe('default')
    expect(req.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01')
    expect(JSON.stringify(req.body.messages)).toContain('Pastel lehenga trial ad')

    // Cost: 1000 in, 500 out, 2000 cache read on Sonnet 5.5 at ₹85/$.
    const expected = costUsd({ input: 1000, output: 500, cacheRead: 2000, cacheWrite: 0 }, DEFAULT_PRICES['claude-sonnet-5-5']!)
    const [row] = usageRows(db)
    expect(row).toMatchObject({ step: 'script', model: 'claude-sonnet-5-5', budget_override: 0 })
    expect(row!.cost_usd).toBeCloseTo(expected, 8)
    expect(row!.cost_inr).toBeCloseTo(expected * 85, 6)
    expect(r.meta.calls).toBe(1)
    expect(r.meta.budgetWarning).toBeUndefined()
  })

  it('retries once when the answer has the wrong shape, and logs both calls', async () => {
    const bad = { ...BODY, hookVariants: ['only one'] }
    const { s, item, db } = setup([{ text: JSON.stringify(bad) }, { text: JSON.stringify(BODY) }])
    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })
    expect(r.data.version).toBe(1)
    expect(r.meta.calls).toBe(2)
    expect(usageRows(db)).toHaveLength(2)
  })

  it('saves nothing when the answer is wrong twice', async () => {
    const { s, item, db, api } = setup([{ text: 'not json' }, { text: JSON.stringify({ hook: 'x' }) }])
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(/nothing was saved/)
    expect(s.scripts.list(item.id)).toEqual([])
    expect(usageRows(db)).toHaveLength(2)
    expect(JSON.stringify(api.calls[1]!.body.messages)).toContain('did not match the required format')
  })

  it('reports a refusal or a cut-off answer in plain words, and still logs the cost', async () => {
    const { s, item, db } = setup([{ stop: 'refusal' }, { stop: 'max_tokens', text: '{"hook":' }])
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(/declined/)
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(/cut off/)
    expect(usageRows(db)).toHaveLength(2)
  })

  it('asks for a key before calling, and explains a rejected key', async () => {
    const noKey = setup([], { key: null })
    await expect(noKey.s.scriptService.generate({ contentItemId: noKey.item.id, language: 'en', durationS: 30 })).rejects.toThrow(/API key in Settings/)
    expect(noKey.api.calls).toHaveLength(0)

    const badKey = setup([{ status: 401 }])
    await expect(badKey.s.scriptService.generate({ contentItemId: badKey.item.id, language: 'en', durationS: 30 })).rejects.toThrow(/rejected the saved API key/)
  })

  it('needs a price for the chosen model so costs are never untracked', async () => {
    const { s, item, api } = setup([])
    s.settings.update({ aiModels: { fast: 'claude-haiku-5-5', standard: 'claude-new-model', strong: 'claude-opus-5-5' } })
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(/No price is set for claude-new-model/)
    expect(api.calls).toHaveLength(0)
  })

  it('warns at 80% of the budget, blocks at 100%, and lets an override through', async () => {
    const { s, item, client, db, api } = setup([{ text: JSON.stringify(BODY) }, { text: JSON.stringify(BODY) }], { budget: 100 })
    const month = monthOf(new Date())
    s.usage.log({ clientId: client.id, step: 'other', model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 50 / 85, inrRate: 85 })
    expect(s.usage.budget(client.id, month).level).toBe('ok')
    s.usage.log({ clientId: client.id, step: 'other', model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 35 / 85, inrRate: 85 })
    expect(s.usage.budget(client.id, month).level).toBe('warn')

    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })
    expect(r.meta.budgetWarning).toMatch(/Wedding Surat has used \d+% of its ₹100/)

    s.usage.log({ clientId: client.id, step: 'other', model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 30 / 85, inrRate: 85 })
    expect(s.usage.budget(client.id, month).level).toBe('blocked')
    const before = api.calls.length
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(BUDGET_BLOCKED)
    expect(api.calls.length).toBe(before)

    const o = await s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30, override: true })
    expect(o.data.version).toBe(2)
    expect(usageRows(db).at(-1)!.budget_override).toBe(1)
  })

  it('rewrites one section at a time with the right model and keeps the rest', async () => {
    const { s, item, api } = setup([
      { text: JSON.stringify(BODY) },
      { text: JSON.stringify({ caption: 'New caption', hashtags: ['#surat', 'lehenga'] }) },
      { text: JSON.stringify({ beats: [BODY.beats[1], BODY.beats[0], BODY.beats[1]] }) },
      { text: JSON.stringify({ hookVariants: ['A new hook', 'B new hook', 'C new hook'] }) },
      { text: JSON.stringify({ cta: 'Aaj hi visit kijiye.' }) }
    ])
    const v1 = (await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })).data
    const v2 = (await s.scriptService.regenerateSection({ scriptId: v1.id, section: 'caption' })).data
    expect(api.calls[1]!.body.model).toBe('claude-haiku-5-5')
    expect(api.calls[1]!.body.fallbacks).toBeUndefined()
    expect(v2.version).toBe(2)
    expect(v2.body.caption).toBe('New caption')
    expect(v2.body.hashtags).toEqual(['surat', 'lehenga'])
    expect(v2.body.beats).toEqual(v1.body.beats)

    const v3 = (await s.scriptService.regenerateSection({ scriptId: v2.id, section: 'beats', instruction: 'faster pace' })).data
    expect(api.calls[2]!.body.model).toBe('claude-sonnet-5-5')
    expect(JSON.stringify(api.calls[2]!.body.messages)).toContain('faster pace')
    expect(v3.body.beats).toHaveLength(3)
    expect(v3.body.caption).toBe('New caption')
    expect(v3.changeNote).toMatch(/New beats from v2: faster pace/)

    const v4 = (await s.scriptService.regenerateSection({ scriptId: v3.id, section: 'hooks' })).data
    expect(v4.body.hookVariants).toEqual(['A new hook', 'B new hook', 'C new hook'])
    expect(v4.body.hook).toBe('A new hook')

    const v5 = (await s.scriptService.regenerateSection({ scriptId: v4.id, section: 'cta' })).data
    expect(v5.body.cta).toBe('Aaj hi visit kijiye.')
    expect(s.scripts.list(item.id).map((v) => v.version)).toEqual([5, 4, 3, 2, 1])
  })
})

describe('script versions and the approval gate', () => {
  async function withScript() {
    const t = setup([{ text: JSON.stringify(BODY) }])
    const v1 = (await t.s.scriptService.generate({ contentItemId: t.item.id, language: 'hinglish', durationS: 30 })).data
    return { ...t, v1 }
  }

  it('keeps manual edits and hook picks as new versions', async () => {
    const { s, v1 } = await withScript()
    const v2 = s.scriptService.chooseHook(v1.id, 2)
    expect(v2.body.hook).toBe(BODY.hookVariants[2])
    expect(v2.source).toBe('hook_choice')
    const v3 = s.scriptService.edit(v2.id, { ...v2.body, cta: 'Call karo' }, 'Shorter CTA')
    expect(v3).toMatchObject({ version: 3, source: 'edited', changeNote: 'Shorter CTA' })
    expect(s.scripts.mustGet(v1.id).body.cta).toBe(BODY.cta)
  })

  it('approves only after review, records who approved, and moves the card along', async () => {
    const { s, v1, item, db } = await withScript()
    expect(() => s.scripts.approve(v1.id, 'Pranjal')).toThrow(/Send this version for review/)

    s.scripts.sendForReview(v1.id)
    expect(s.content.get(item.id)!.status).toBe('script_review')
    const back = s.scripts.requestChanges(v1.id, 'Client', 'Hook is too long')
    expect(back.status).toBe('rejected')
    expect(s.content.get(item.id)!.status).toBe('scripting')

    const v2 = s.scriptService.edit(v1.id, { ...v1.body, hook: 'Ek fitting, look ready.' })
    s.scripts.sendForReview(v2.id)
    const ok = s.scripts.approve(v2.id, 'Pranjal', 'Good to shoot')
    expect(ok.status).toBe('approved')
    expect(s.content.get(item.id)!.status).toBe('editing')
    expect(s.scripts.approvals(v2.id)).toEqual([expect.objectContaining({ decision: 'approved', approvedBy: 'Pranjal', comments: 'Good to shoot' })])

    // The database itself refuses shortcuts.
    expect(() => db.prepare(`UPDATE scripts SET status = 'approved' WHERE id = ?`).run(v1.id)).toThrow(/APPROVAL_REQUIRED/)
    expect(() => db.prepare(`UPDATE scripts SET body = '{}' WHERE id = ?`).run(v2.id)).toThrow(/cannot be edited/)
    // A card past script review can't get a new script until it is moved back.
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })).rejects.toThrow(/past script review/)
  })
})

describe('costs dashboard', () => {
  it('sums spend by client, video, step and month', async () => {
    const { s, client, item } = setup([{ text: JSON.stringify(BODY) }], { budget: 1000 })
    await s.scriptService.generate({ contentItemId: item.id, language: 'en', durationS: 30 })
    s.usage.log({ clientId: null, step: 'other', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.0001, inrRate: 85 })
    const last = new Date()
    last.setMonth(last.getMonth() - 1, 15)
    s.usage.log({ clientId: client.id, step: 'script', model: 'claude-sonnet-5-5', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1, inrRate: 85 }, last)

    const sum = s.usage.summary(monthOf(new Date()))
    expect(sum.calls).toBe(2)
    expect(sum.byClient.map((c) => c.clientName)).toEqual(['Wedding Surat', 'No client'])
    expect(sum.byClient[0]!.ratio).toBeCloseTo(sum.byClient[0]!.inr / 1000, 3)
    expect(sum.byItem).toEqual([expect.objectContaining({ contentItemId: item.id, title: 'Pastel lehenga trial ad', calls: 1 })])
    expect(sum.byStep.map((x) => x.step).sort()).toEqual(['other', 'script'])
    expect(sum.byMonth).toHaveLength(6)
    expect(sum.byMonth.at(-2)!.inr).toBe(85)
    expect(sum.recent).toHaveLength(2)
  })
})

describe('prompt library', () => {
  it('has versioned prompts, each with input, output schema and two examples', () => {
    for (const [name, p] of Object.entries(PROMPTS)) {
      expect(p.name).toBe(name)
      expect(p.version).toBeGreaterThanOrEqual(1)
      if (name === 'brand-voice') continue
      expect(p.text).toMatch(/## Input/)
      expect(p.text).toMatch(/## Output schema/)
      expect(p.text).toMatch(/Example 1/)
      expect(p.text).toMatch(/Example 2/)
    }
    expect(() => parsePrompt('no front matter')).toThrow()
  })
})

describe('claims check', () => {
  it('flags promised numbers and guarantees, not ordinary lines', () => {
    expect(checkClaims(BODY)).toEqual([])
    const flags = checkClaims({ ...BODY, hook: 'Get 10k followers in a week, guaranteed', cta: 'Double your sales today' })
    expect(flags.map((f) => f.why)).toEqual(
      expect.arrayContaining(['promises a guaranteed result', 'promises a number of followers or views', 'promises a sales or growth multiple'])
    )
    expect(checkClaims({ ...BODY, caption: 'Result ki गारंटी' })).toHaveLength(1)
    expect(checkClaims({ ...BODY, caption: 'Ye reel pakka viral hoga' }).map((f) => f.why)).toContain('promises the video will go viral')
  })
})

describe('migration 3', () => {
  it('upgrades a Phase 2 database with scripts and usage rows in it', () => {
    const db = new Database(':memory:')
    migrate(db, MIGRATIONS.filter((m) => m.version <= 2))
    const ts = '2026-12-01T00:00:00.000Z'
    db.prepare(`INSERT INTO clients (id, name, created_at, updated_at) VALUES ('c1', 'A', ?, ?)`).run(ts, ts)
    db.prepare(`INSERT INTO content_items (id, client_id, title, created_at, updated_at) VALUES ('i1', 'c1', 'x', ?, ?)`).run(ts, ts)
    db.prepare(`INSERT INTO scripts (id, content_item_id, version, language, body, created_at, updated_at) VALUES ('s1', 'i1', 1, 'en', ?, ?, ?)`).run(JSON.stringify(BODY), ts, ts)
    db.prepare(`INSERT INTO usage_log (id, client_id, step, model, cost_usd, cost_inr, inr_rate, created_at, updated_at) VALUES ('u1', 'c1', 'script', 'm', 1, 85, 85, ?, ?)`).run(ts, ts)
    expect(migrate(db)).toEqual([3, 4, 5, 6, 7, 8, 9])
    expect(db.prepare('SELECT source, change_note FROM scripts').get()).toEqual({ source: 'generated', change_note: null })
    expect(db.prepare('SELECT budget_override FROM usage_log').get()).toEqual({ budget_override: 0 })
  })
})

describe('eval grader', () => {
  it('passes a good script and names the problems in a bad one', async () => {
    const { grade } = await import('../evals/grade')
    const briefs = (await import('../evals/briefs.json')).default
    expect(briefs).toHaveLength(20)
    const b = { ...briefs[1]!, durationS: 15 } as Parameters<typeof grade>[0]
    const good = { ...BODY, beats: [...BODY.beats, { onScreenText: 'Trial book karo', voiceover: 'Apni trial fitting aaj hi book kijiye, slots limited hain is hafte.', visual: 'x' }], hashtags: ['a', 'b', 'c'] }
    expect(grade(b, good)).toEqual([])
    const bad = grade({ ...b, language: 'hi', durationS: 90 }, { ...good, hook: 'not an option', cta: 'Double your sales now' })
    expect(bad.join(' | ')).toMatch(/words for 90s.*Devanagari.*not one of the 3.*claim/)
  })
})
