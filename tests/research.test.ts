import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHANNELS } from '../src/shared/ipc'
import { noteForScripts, noteMarkdown, researchNoteDataSchema, type ResearchNoteData } from '../src/shared/research'
import { settingsSchema } from '../src/shared/schemas'
import { BUDGET_BLOCKED, type ScriptBody } from '../src/shared/ai'
import { AD_FIELDS, adLibraryUrl, friendlyMetaError, pageIdFrom, toUpsert } from '../src/main/services/ad-library'
import { storeRefFile } from '../src/main/services/ref-files'
import { PROMPTS } from '../src/main/ai/prompts'
import { createHandlers } from '../src/main/ipc'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { createLogger } from '../src/main/logger'
import { aiStack, crmDeps, memDb } from './helpers'

const TOKEN = 'EAAtesttoken0123456789abcdefSECRET'

const NOTE: ResearchNoteData = {
  summary: 'Competitors lead with price. Nobody shows the making.',
  hooks: [{ text: 'Diwali sale: sirf ₹1,999 se', why: 'Price plus festival.', source: 'A1' }],
  formats: [{ name: 'Draped model carousel', description: 'Model in 3 sarees.', source: 'A1' }],
  offers: [{ text: 'Free shipping above ₹1,499', source: 'A1' }],
  visualStyle: [{ text: 'Gold and maroon studio light', source: 'R2' }],
  gaps: [
    { idea: 'Loom to drape in 20 seconds', why: 'No one shows craft.', hook: 'Is saree ko banne mein 18 din lagte hain' },
    { idea: 'Explain the price of handloom', why: 'Everyone competes on low price.', hook: '' }
  ]
}

const SCRIPT: ScriptBody = {
  hook: 'Is saree ko banne mein 18 din lagte hain',
  hookVariants: ['Is saree ko banne mein 18 din lagte hain', 'Loom se drape tak', 'Asli handloom pehchaniye'],
  beats: [
    { onScreenText: '18 din', voiceover: 'Har dhaga haath se.', visual: 'Loom close-up' },
    { onScreenText: 'Drape', voiceover: 'Aur phir aapke liye.', visual: 'Model drapes saree' }
  ],
  cta: 'DM for the catalogue',
  caption: 'Handloom, the slow way.',
  hashtags: ['handloom'],
  durationS: 30
}

const AD_ROW = {
  id: '1234567890',
  page_id: '555000111',
  page_name: 'Rival Sarees',
  ad_creative_bodies: ['Diwali sale:   sirf ₹1,999 se\n\nShop now'],
  ad_creative_link_titles: ['Banarasi collection'],
  ad_delivery_start_time: '2026-10-01T00:00:00+0000',
  publisher_platforms: ['FACEBOOK', 'INSTAGRAM'],
  languages: ['hi'],
  eu_total_reach: 12000
}

/** Fake Meta Graph API. Records every URL it is asked for. */
function fakeMeta(replies: Array<{ status?: number; json: unknown }>) {
  const urls: string[] = []
  const fetchFn = (async (url: string | URL | Request) => {
    urls.push(String(url))
    const r = replies.shift()
    if (!r) throw new Error('unexpected extra Meta request')
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { urls, fetch: fetchFn }
}

/** Fake Anthropic API, same shape as in scripts-ai.test.ts. */
function fakeClaude(texts: string[]) {
  const bodies: Array<Record<string, unknown>> = []
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    bodies.push(body)
    const text = texts.shift()
    if (text === undefined) throw new Error('unexpected extra Claude request')
    return new Response(
      JSON.stringify({
        id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: body.model,
        content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 3000, output_tokens: 800, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch
  return { bodies, fetch: fetchFn }
}

function setup(opts: { claude?: string[]; meta?: Array<{ status?: number; json: unknown }>; token?: string | null; budget?: number } = {}) {
  const db = memDb()
  const mediaDir = mkdtempSync(join(tmpdir(), 'yta-research-'))
  const claude = fakeClaude(opts.claude ?? [])
  const meta = fakeMeta(opts.meta ?? [])
  const s = aiStack(db, { fetch: claude.fetch, metaFetch: meta.fetch, metaToken: opts.token === undefined ? TOKEN : opts.token, mediaDir })
  const client = s.clients.create({ name: 'Weave House', language: 'hinglish', city: 'Varanasi', monthlyBudgetInr: opts.budget })
  return { db, s, client, claude, meta, mediaDir }
}

describe('Meta Ad Library helpers', () => {
  it('reads a Page id from a number or an Ad Library link, never from an ad id', () => {
    expect(pageIdFrom('555000111')).toBe('555000111')
    expect(pageIdFrom('https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=555000111&country=IN')).toBe('555000111')
    expect(pageIdFrom('https://www.facebook.com/ads/library/?id=99887766554')).toBeNull()
    expect(pageIdFrom('https://www.instagram.com/rival')).toBeNull()
    expect(pageIdFrom('Rival Sarees')).toBeNull()
    expect(pageIdFrom(undefined)).toBeNull()
  })

  it('builds the request without the snapshot URL field and with JSON country and page lists', () => {
    const u = new URL(adLibraryUrl({ token: TOKEN, version: 'v26.0', countries: ['DE', 'FR'], pageIds: ['1', '2'], searchTerms: 'ignored', activeStatus: 'ALL', limit: 500 }))
    expect(u.host).toBe('graph.facebook.com')
    expect(u.pathname).toBe('/v26.0/ads_archive')
    expect(u.searchParams.get('ad_reached_countries')).toBe('["DE","FR"]')
    expect(u.searchParams.get('search_page_ids')).toBe('["1","2"]')
    expect(u.searchParams.get('search_terms')).toBeNull()
    expect(u.searchParams.get('limit')).toBe('50')
    expect(u.searchParams.get('fields')).not.toContain('ad_snapshot_url')
    expect(AD_FIELDS).not.toContain('ad_snapshot_url')
  })

  it('cleans API rows and drops broken ones', () => {
    const a = toUpsert(AD_ROW)!
    expect(a).toMatchObject({ archiveId: '1234567890', pageName: 'Rival Sarees', startedAt: '2026-10-01', stoppedAt: null, euReach: 12000 })
    expect(a.bodies[0]).toBe('Diwali sale: sirf ₹1,999 se Shop now')
    expect(a.platforms).toEqual(['facebook', 'instagram'])
    expect(toUpsert({ page_name: 'no id' })).toBeNull()
    expect(toUpsert({ id: 42, eu_total_reach: 'lots' })).toMatchObject({ archiveId: '42', euReach: null })
  })

  it('turns Meta error codes into steps the user can take, without the token', () => {
    expect(friendlyMetaError(190, undefined, '')).toMatch(/token/)
    expect(friendlyMetaError(613, undefined, '')).toMatch(/Wait a few minutes/)
    expect(friendlyMetaError(10, 2332002, '')).toMatch(/confirm your identity/)
    expect(friendlyMetaError(100, undefined, `bad param access_token=${TOKEN}`)).not.toContain(TOKEN)
  })
})

describe('Ad Library search', () => {
  it('searches by keywords, saves the ads, refreshes repeats and never stores the token', async () => {
    const page = { data: [AD_ROW, { ...AD_ROW, id: '222', page_name: 'Other' }, { bogus: true }] }
    const { s, client, meta, db } = setup({ meta: [{ json: page }, { json: { data: [{ ...AD_ROW, ad_delivery_stop_time: '2026-11-30T00:00:00+0000' }] } }] })
    const r = await s.researchService.searchAds({ clientId: client.id, query: 'banarasi saree', countries: ['de'] })
    expect(r).toMatchObject({ added: 2, updated: 0, searched: '"banarasi saree" in DE' })
    const u = new URL(meta.urls[0]!)
    expect(u.searchParams.get('search_terms')).toBe('banarasi saree')
    expect(u.searchParams.get('access_token')).toBe(TOKEN)
    expect(u.searchParams.get('ad_reached_countries')).toBe('["DE"]')

    const again = await s.researchService.searchAds({ clientId: client.id, query: 'banarasi saree', countries: ['DE'] })
    expect(again).toMatchObject({ added: 0, updated: 1 })
    const ad = again.ads.find((a) => a.archiveId === '1234567890')!
    expect(ad.stoppedAt).toBe('2026-11-30')
    expect(ad.libraryUrl).toBe('https://www.facebook.com/ads/library/?id=1234567890')

    const dump = JSON.stringify(db.prepare('SELECT * FROM library_ads').all()) + JSON.stringify(db.prepare('SELECT * FROM settings').all())
    expect(dump).not.toContain(TOKEN)
  })

  it('searches a competitor by its saved Page id, or by name when none is saved', async () => {
    const { s, client, meta } = setup({ meta: [{ json: { data: [AD_ROW] } }, { json: { data: [] } }] })
    const withPage = s.competitors.create({ clientId: client.id, name: 'Rival Sarees', adLibrary: 'https://www.facebook.com/ads/library/?view_all_page_id=555000111' })
    const noPage = s.competitors.create({ clientId: client.id, name: 'Kashi Silks' })
    const r1 = await s.researchService.searchAds({ clientId: client.id, competitorId: withPage.id })
    expect(new URL(meta.urls[0]!).searchParams.get('search_page_ids')).toBe('["555000111"]')
    expect(r1.ads[0]!.competitorId).toBe(withPage.id)
    expect(r1.searched).toBe("Rival Sarees's Page in IN")
    const r2 = await s.researchService.searchAds({ clientId: client.id, competitorId: noPage.id })
    expect(new URL(meta.urls[1]!).searchParams.get('search_terms')).toBe('Kashi Silks')
    expect(r2.added).toBe(0)
  })

  it('needs a token and reports Meta errors in plain words', async () => {
    const none = setup({ token: null })
    await expect(none.s.researchService.searchAds({ clientId: none.client.id, query: 'saree' })).rejects.toThrow(/Add your Meta access token/)
    const bad = setup({ meta: [{ status: 400, json: { error: { message: 'Invalid OAuth access token.', code: 190 } } }] })
    await expect(bad.s.researchService.searchAds({ clientId: bad.client.id, query: 'saree' })).rejects.toThrow(/rejected the access token/)
    const other = setup()
    const elsewhere = other.s.clients.create({ name: 'Elsewhere' })
    const comp = other.s.competitors.create({ clientId: elsewhere.id, name: 'Theirs' })
    await expect(other.s.researchService.searchAds({ clientId: other.client.id, competitorId: comp.id })).rejects.toThrow(/not found for this client/)
    await expect(other.s.researchService.searchAds({ clientId: other.client.id, query: 'a' })).rejects.toThrow(/at least 2 letters/)
  })
})

describe('Research notes', () => {
  it('sends links as notes, text and images as content, skips video, and saves a structured note', async () => {
    const { s, client, claude, mediaDir, db } = setup({ claude: [JSON.stringify(NOTE)], meta: [{ json: { data: [AD_ROW] } }] })
    const link = s.refs.addUrl({ clientId: client.id, url: 'https://www.instagram.com/reel/abc', tags: ['liked'], notes: 'Slow fabric close-ups' })
    const src = mkdtempSync(join(tmpdir(), 'yta-src-'))
    writeFileSync(join(src, 'notes.txt'), 'Client wants festive but calm.')
    writeFileSync(join(src, 'moodboard.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    writeFileSync(join(src, 'clip.mp4'), Buffer.from([0, 0, 0, 1]))
    const files = ['notes.txt', 'moodboard.png', 'clip.mp4'].map((f) => s.refs.addFile(client.id, storeRefFile(mediaDir, client.id, join(src, f))))
    const comp = s.competitors.create({ clientId: client.id, name: 'Rival Sarees', notes: 'Always runs price ads' })
    const { ads } = await s.researchService.searchAds({ clientId: client.id, query: 'saree', countries: ['DE'] })

    const r = await s.researchService.makeNote({
      clientId: client.id,
      refIds: [link.id, ...files.map((f) => f.id)],
      competitorIds: [comp.id],
      adIds: ads.map((a) => a.id),
      focus: 'Wedding season hooks'
    })
    expect(r.data.title).toBe('Wedding season hooks')
    expect(r.data.data).toEqual(NOTE)
    expect(r.data.body).toContain('## Gaps the brand can use')
    expect(r.data.sources.refIds).toHaveLength(4)
    expect(r.data.sources.skipped).toEqual([expect.stringMatching(/^R4 clip\.mp4: videos are not sent/)])

    const req = claude.bodies[0]!
    expect(req.model).toBe('claude-sonnet-5-5')
    const content = (req.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
    const image = content.find((b) => b.type === 'image') as { source: { media_type: string } }
    expect(image.source.media_type).toBe('image/png')
    const text = String(content.at(-1)!.text)
    expect(text).toContain('"link": "https://www.instagram.com/reel/abc"')
    expect(text).toContain('Client wants festive but calm.')
    expect(text).toContain('"label": "A1"')
    expect(text).toContain('"label": "C1"')
    expect(text).toContain('Always runs price ads')
    expect(text).not.toContain(mediaDir)
    const system = req.system as Array<{ text: string }>
    expect(system.at(-1)!.text).toContain('Research summary')

    const usage = db.prepare('SELECT step FROM usage_log').all() as Array<{ step: string }>
    expect(usage).toEqual([{ step: 'research' }])
    expect(s.research.notes(client.id)[0]!.id).toBe(r.data.id)
  })

  it('turns a gap into an idea card and feeds the newest note into new scripts', async () => {
    const { s, client, claude } = setup({ claude: [JSON.stringify(NOTE), JSON.stringify(SCRIPT)] })
    const comp = s.competitors.create({ clientId: client.id, name: 'Rival Sarees' })
    const note = (await s.researchService.makeNote({ clientId: client.id, competitorIds: [comp.id] })).data
    expect(note.title).toMatch(/^Research \d{4}-\d{2}-\d{2}$/)
    const card = s.researchService.toIdea({ noteId: note.id, gapIndex: 0 })
    expect(card).toMatchObject({ title: 'Loom to drape in 20 seconds', hook: NOTE.gaps[0]!.hook, sourceType: 'reference', sourceId: note.id, status: 'idea' })
    expect(() => s.researchService.toIdea({ noteId: note.id, gapIndex: 5 })).toThrow(/not in this note/)

    await s.scriptService.generate({ contentItemId: card.id, language: 'hinglish', durationS: 30 })
    const scriptReq = String((claude.bodies[1]!.messages as Array<{ content: string }>)[0]!.content)
    expect(scriptReq).toContain('"research"')
    expect(scriptReq).toContain('Loom to drape in 20 seconds')
  })

  it('refuses empty picks and material from another client, and saves nothing on bad output', async () => {
    const { s, client, db } = setup({ claude: ['{"summary":"x"}', 'not json'] })
    await expect(s.researchService.makeNote({ clientId: client.id })).rejects.toThrow(/at least one/)
    const other = s.clients.create({ name: 'Other' })
    const foreign = s.competitors.create({ clientId: other.id, name: 'Not ours' })
    await expect(s.researchService.makeNote({ clientId: client.id, competitorIds: [foreign.id] })).rejects.toThrow(/does not belong/)
    const mine = s.competitors.create({ clientId: client.id, name: 'Ours' })
    await expect(s.researchService.makeNote({ clientId: client.id, competitorIds: [mine.id] })).rejects.toThrow(/not in the right format twice/)
    expect(s.research.notes(client.id)).toHaveLength(0)
    // Both rejected calls are still logged, so the cost is visible.
    expect((db.prepare('SELECT COUNT(*) n FROM usage_log').get() as { n: number }).n).toBe(2)
  })

  it('stops at the monthly budget unless overridden', async () => {
    const { s, client, db } = setup({ claude: [JSON.stringify(NOTE)], budget: 1 })
    db.prepare(
      `INSERT INTO usage_log (id, client_id, step, model, input_tokens, output_tokens, cost_usd, cost_inr, inr_rate, created_at, updated_at)
       VALUES ('u1', ?, 'script', 'claude-sonnet-5-5', 1, 1, 1, 85, 85, ?, ?)`
    ).run(client.id, new Date().toISOString(), new Date().toISOString())
    const comp = s.competitors.create({ clientId: client.id, name: 'Rival' })
    await expect(s.researchService.makeNote({ clientId: client.id, competitorIds: [comp.id] })).rejects.toThrow(BUDGET_BLOCKED)
    const r = await s.researchService.makeNote({ clientId: client.id, competitorIds: [comp.id], override: true })
    expect(r.meta.budgetWarning).toMatch(/%/)
  })

  it('reads notes written before Phase 5 as plain text', () => {
    const { s, client, db } = setup()
    db.prepare(`INSERT INTO research_notes (id, client_id, body, created_at, updated_at) VALUES ('00000000-0000-4000-8000-000000000001', ?, 'Old note', '2026-01-01', '2026-01-01')`).run(client.id)
    const [n] = s.research.notes(client.id)
    expect(n).toMatchObject({ title: 'Research note', body: 'Old note', data: null, sources: { refIds: [], skipped: [] } })
    expect(noteForScripts(n!)).toEqual({ notes: 'Old note' })
  })
})

describe('Research prompt, schema and settings', () => {
  it('has a versioned prompt file with input, schema and two examples that pass the schema', () => {
    const p = PROMPTS['research-summary']
    expect(p.version).toBe(1)
    expect(p.text).toContain('## Input')
    const examples = [...p.text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!)
    expect(examples).toHaveLength(3) // schema + 2 examples
    for (const ex of examples.slice(1)) expect(researchNoteDataSchema.safeParse(JSON.parse(ex)).success).toBe(true)
  })

  it('renders Markdown and defaults the Meta settings', () => {
    expect(noteMarkdown('T', NOTE)).toMatch(/^# T\n\n/)
    const d = settingsSchema.parse({})
    expect(d.metaGraphVersion).toBe('v26.0')
    expect(d.adLibraryCountries).toEqual(['IN'])
    expect(settingsSchema.shape.adLibraryCountries.safeParse(['india']).success).toBe(false)
  })
})

describe('Research over IPC', () => {
  it('lists notes and ads, opens the public Ad Library link, and checks the Meta token shape', async () => {
    const db = memDb()
    const dir = mkdtempSync(join(tmpdir(), 'yta-ipc5-'))
    const crm = crmDeps(db, join(dir, 'media'))
    const backend = memoryBackend()
    const h = createHandlers({
      clients: createClientsRepo(db),
      settings: createSettingsRepo(db),
      keychain: createKeychain(backend),
      logger: createLogger(),
      info: () => ({ version: 't', platform: 'linux', dataDir: dir }),
      testKey: async () => ({ valid: true, message: '' }),
      ...crm.deps
    })
    const client = crm.deps.content && createClientsRepo(db).create({ name: 'Weave House' })
    expect(await h[CHANNELS.researchNotes](client.id)).toEqual({ ok: true, data: [] })
    const saved = crm.deps.research.upsertAds(client.id, null, ['DE'], [toUpsert(AD_ROW)!])
    const adId = saved.ids[0]!
    expect(await h[CHANNELS.researchOpenAd](adId)).toEqual({ ok: true, data: true })
    expect(crm.opened).toEqual(['url:https://www.facebook.com/ads/library/?id=1234567890'])
    expect(await h[CHANNELS.researchSetAdIncluded](adId, false)).toMatchObject({ ok: true, data: { included: false } })
    expect(await h[CHANNELS.researchMake]({ clientId: client.id, adIds: [adId] })).toMatchObject({ ok: false, error: expect.stringMatching(/API key/) })
    expect(await h[CHANNELS.secretsSet]('meta_access_token', 'has spaces in it')).toMatchObject({ ok: false })
    expect(await h[CHANNELS.secretsSet]('meta_access_token', TOKEN)).toEqual({ ok: true, data: true })
    expect(await h[CHANNELS.researchTestMeta]()).toMatchObject({ ok: false, error: expect.stringMatching(/No Meta access token/) })
    expect(await h[CHANNELS.researchRemoveAd](adId)).toEqual({ ok: true, data: true })
  })
})
