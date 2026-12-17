import { describe, expect, it } from 'vitest'
import type { AskInput, ClaudeCode } from '../src/main/ai/claude-code'
import { createPipelineRepo } from '../src/main/db/repos/pipeline'
import { createStylesRepo } from '../src/main/db/repos/styles'
import { createLogger } from '../src/main/logger'
import { createPipelineService } from '../src/main/services/pipeline'
import { createStyleService, DEFAULT_WEEKLY_PROMPT, takenSlots } from '../src/main/services/styles'
import { istNow, weekSlots } from '../src/shared/runs'
import type { ScriptBody } from '../src/shared/ai'
import { aiStack, memDb } from './helpers'

function fakePlan(answers: Array<string | ((a: AskInput) => string)>) {
  const asks: AskInput[] = []
  const cc = {
    status: async () => ({ installed: true, loggedIn: true, authMethod: 'claude.ai', usesPlan: true, version: 'x', message: '' }),
    ask: async (input: AskInput) => {
      asks.push(input)
      const a = answers.shift()
      if (a === undefined) throw new Error('unexpected extra ask')
      const text = typeof a === 'function' ? a(input) : a
      return { text, model: 'claude-sonnet-5-5', usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, estimateUsd: 0 }
    }
  } as unknown as ClaudeCode
  return { cc, asks }
}

const learned = {
  tone: 'Quick and cheeky, like a friend with a smart trick.',
  hooks: ['Cost question: "Ek shoot ka kharcha kitna?"'],
  formats: ['Problem then fix explainer'],
  visuals: 'Bold text every beat, fast cuts.',
  avoid: ['Prices the brand never gave'],
  template: 'text-explainer',
  durationS: 25
}

const script = (hook: string): ScriptBody => ({
  hook,
  hookVariants: [hook, `${hook} 2`, `${hook} 3`],
  beats: [
    { onScreenText: 'One', voiceover: 'Pehla shot.', visual: 'Store front' },
    { onScreenText: 'Two', voiceover: 'Doosra shot.', visual: 'Close-up' }
  ],
  cta: 'DM karein.',
  caption: 'Caption.',
  hashtags: ['surat'],
  durationS: 25
})

function setup(answers: Parameters<typeof fakePlan>[0] = [], now?: () => Date) {
  const db = memDb()
  const plan = fakePlan(answers)
  const s = aiStack(db, { key: null, claudeCode: plan.cc, now })
  s.settings.update({ aiBackend: 'claudeCode' })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat' })
  const pipeline = createPipelineRepo(db)
  const stylesRepo = createStylesRepo(db)
  const queued: string[] = []
  const runs = createPipelineService({
    pipeline,
    clients: s.clients,
    content: s.content,
    scripts: s.scripts,
    videos: s.videos,
    media: s.media,
    claude: s.claude,
    scriptService: s.scriptService,
    videoService: {} as never,
    enqueue: (id) => queued.push(id),
    style: (cid) => stylesRepo.get(cid).summary || undefined,
    logger: createLogger(),
    now
  })
  const styles = createStyleService({
    styles: stylesRepo,
    clients: s.clients,
    content: s.content,
    scripts: s.scripts,
    refs: s.refs,
    research: s.research,
    pipeline,
    claude: s.claude,
    startRun: (input) => runs.start(input),
    logger: createLogger(),
    now
  })
  return { db, s, client, pipeline, stylesRepo, runs, styles, queued, plan }
}

describe('client style profile', () => {
  it('gives defaults until a style is saved, then keeps what was saved', () => {
    const t = setup()
    const d = t.styles.get(t.client.id)
    expect(d).toMatchObject({ summary: '', durationS: 30, postTimes: ['19:00'], autoOn: false, planDay: 5, planHour: 10, destination: null, trainedAt: null })
    expect(d.postDays).toHaveLength(7)

    const saved = t.styles.update(t.client.id, {
      summary: 'Fast Hinglish explainers',
      postDays: [5, 1, 1],
      postTimes: ['19:00', '07:00'],
      autoOn: true,
      destination: { kind: 'manual' }
    })
    expect(saved.postDays).toEqual([1, 5])
    expect(saved.postTimes).toEqual(['07:00', '19:00'])
    expect(saved.destination).toEqual({ kind: 'manual' })
    expect(t.stylesRepo.autoOn().map((x) => x.clientId)).toEqual([t.client.id])
    expect(() => t.styles.update(t.client.id, { postTimes: [] })).toThrow()
    expect(() => t.styles.update(t.client.id, { postTimes: ['7pm'] })).toThrow()
  })

  it('learns the style from the description, references and approved scripts', async () => {
    const t = setup([JSON.stringify(learned)])
    t.styles.update(t.client.id, { postDays: [1, 3, 5], postTimes: ['07:00'] })
    t.s.refs.addUrl({ clientId: t.client.id, url: 'https://www.instagram.com/reel/abc', tags: ['explainer'], notes: 'Love the 2D look' })
    const card = t.s.content.create({ clientId: t.client.id, title: 'Shoot cost', format: 'reel' })
    const v = t.s.scripts.addVersion({ contentItemId: card.id, language: 'hinglish', durationTargetS: 25, source: 'edited', body: script('Ek shoot ka kharcha?') })
    t.s.scripts.sendForReview(v.id)
    t.s.scripts.approve(v.id, 'Pranjal')

    const style = await t.styles.learn({ clientId: t.client.id, description: '2D explainer reels, end with comment ADS' })
    expect(style.summary).toContain('Tone: Quick and cheeky')
    expect(style.summary).toContain('Avoid:')
    expect(style.defaultTemplate).toBe('text-explainer')
    expect(style.durationS).toBe(25)
    expect(style.trainedAt).not.toBeNull()
    // Learning keeps the posting plan the person set.
    expect(style.postDays).toEqual([1, 3, 5])
    expect(style.postTimes).toEqual(['07:00'])

    const ask = t.plan.asks[0]!
    expect(ask.user).toContain('2D explainer reels')
    expect(ask.user).toContain('Ek shoot ka kharcha?')
  })

  it('passes the saved style to the script writer on every run', async () => {
    const t = setup([
      JSON.stringify({ ideas: [{ title: 'Idea 1', hook: 'Hook', angle: 'Why', template: 'text-explainer', notes: '' }] }),
      JSON.stringify(script('A'))
    ])
    t.styles.update(t.client.id, { summary: 'Tone: fast and cheeky' })
    const run = t.runs.start({ clientId: t.client.id, prompt: 'One reel about shoot costs', count: 1 })
    await t.runs.advance(run.id)
    expect(t.plan.asks[0]!.user).toContain('Tone: fast and cheeky')
    expect(t.plan.asks[1]!.user).toContain("Follow the brand's video style")
  })
})

describe('posting slots', () => {
  it('lists the next 7 days of slots, skipping ones already taken', () => {
    // Thursday 17 Dec 2026, 10:30 in India.
    const from = new Date('2026-12-17T05:00:00Z')
    expect(istNow(from)).toEqual({ date: '2026-12-17', weekday: 4, hour: 10 })
    const slots = weekSlots({ postDays: [1, 3, 5], postTimes: ['19:00', '07:00'] }, from, new Set(['2026-12-18 07:00']))
    expect(slots).toEqual([
      { date: '2026-12-18', time: '19:00' },
      { date: '2026-12-21', time: '07:00' },
      { date: '2026-12-21', time: '19:00' },
      { date: '2026-12-23', time: '07:00' },
      { date: '2026-12-23', time: '19:00' }
    ])
  })

  it('reads taken slots from scheduled posts in India time', () => {
    const posts = {
      listForClient: () =>
        [
          { status: 'scheduled', scheduledAt: '2026-12-18T13:30:00.000Z' },
          { status: 'cancelled', scheduledAt: '2026-12-19T13:30:00.000Z' }
        ] as never
    }
    expect([...takenSlots(posts, 'c')]).toEqual(['2026-12-18 19:00'])
  })
})

describe('weekly auto run', () => {
  // created_at on a run is the real clock, so the tests plan around the real time.
  const real = () => new Date()

  it('starts one run on the planning day and hour, sized to the open slots', () => {
    const t = setup([], real)
    const ist = istNow(new Date())
    t.styles.update(t.client.id, {
      autoOn: true,
      planDay: ist.weekday,
      planHour: ist.hour,
      postDays: [0, 1, 2, 3, 4, 5, 6],
      postTimes: ['07:00', '19:00'],
      defaultTemplate: 'text-explainer',
      durationS: 25
    })
    const first = t.styles.autoTick()
    expect(first).toHaveLength(1)
    const run = t.pipeline.mustGet(first[0]!)
    expect(run).toMatchObject({ source: 'auto', count: 10, prompt: DEFAULT_WEEKLY_PROMPT, template: 'text-explainer', durationS: 25 })
    expect(t.queued).toEqual(first)

    // Ticking again the same week starts nothing.
    expect(t.styles.autoTick()).toEqual([])
  })

  it('waits for the planning day, skips clients with it off, and runs again a week later', () => {
    const t = setup([], real)
    const ist = istNow(new Date())
    t.styles.update(t.client.id, { autoOn: true, planDay: (ist.weekday + 1) % 7, planHour: 0, postDays: [1], weeklyPrompt: 'Two festive reels' })
    expect(t.styles.autoTick()).toEqual([])

    t.styles.update(t.client.id, { autoOn: false, planDay: ist.weekday, planHour: 0, postDays: [1] })
    expect(t.styles.autoTick()).toEqual([])

    t.styles.update(t.client.id, { autoOn: true, planDay: ist.weekday, planHour: 0, postDays: [1], weeklyPrompt: 'Two festive reels' })
    const [id] = t.styles.autoTick()
    expect(t.pipeline.mustGet(id!)).toMatchObject({ count: 1, prompt: 'Two festive reels' })

    // Last week's auto run doesn't block this week's.
    t.db.prepare('UPDATE pipeline_runs SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 8 * 86_400_000).toISOString(), id)
    expect(t.styles.autoTick()).toHaveLength(1)
  })
})
