import { describe, expect, it } from 'vitest'
import { PlanLimitError, type AskInput, type ClaudeCode } from '../src/main/ai/claude-code'
import { createPipelineRepo } from '../src/main/db/repos/pipeline'
import { createPipelineService, LIMIT_RETRY_MS, usableTemplates } from '../src/main/services/pipeline'
import { createLogger } from '../src/main/logger'
import type { ScriptBody } from '../src/shared/ai'
import type { TemplateId } from '../src/shared/templates'
import { aiStack, memDb } from './helpers'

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
  durationS: 30
})

const ideas = (n: number, template: TemplateId = 'text-explainer') =>
  JSON.stringify({
    ideas: Array.from({ length: n }, (_, i) => ({
      title: `Idea ${i + 1}`,
      hook: `Hook ${i + 1}`,
      angle: 'Brides want quick fittings.',
      template,
      notes: ''
    }))
  })

/** Fake Claude Code: answers in order. A function answer can look at the request. */
function fakePlan(answers: Array<string | Error | ((a: AskInput) => string)>) {
  const asks: AskInput[] = []
  const cc = {
    status: async () => ({ installed: true, loggedIn: true, authMethod: 'claude.ai', usesPlan: true, version: 'x', message: '' }),
    ask: async (input: AskInput) => {
      asks.push(input)
      const a = answers.shift()
      if (a === undefined) throw new Error('unexpected extra ask')
      if (a instanceof Error) throw a
      const text = typeof a === 'function' ? a(input) : a
      return { text, model: 'claude-sonnet-5-5', usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, estimateUsd: 0 }
    }
  } as unknown as ClaudeCode
  return { cc, asks }
}

function setup(answers: Parameters<typeof fakePlan>[0], opts: { now?: () => Date; fillFails?: string } = {}) {
  const db = memDb()
  const plan = fakePlan(answers)
  const s = aiStack(db, { key: null, claudeCode: plan.cc, now: opts.now })
  s.settings.update({ aiBackend: 'claudeCode', approverName: 'Pranjal' })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat' })
  const pipeline = createPipelineRepo(db)
  const queued: string[] = []
  const fills: string[] = []
  const renders: string[] = []
  const service = createPipelineService({
    pipeline,
    clients: s.clients,
    content: s.content,
    scripts: s.scripts,
    videos: s.videos,
    media: s.media,
    research: s.research,
    claude: s.claude,
    scriptService: s.scriptService,
    // The real video service needs the render engine, so a small fake stands in. It keeps the
    // same rules: create a draft version, fill it, then queue a render.
    videoService: {
      create: (cardId, template, aspect, props) => s.videos.create(cardId, template, aspect, props),
      fill: async (videoId) => {
        if (opts.fillFails) throw new Error(opts.fillFails)
        fills.push(videoId)
        return { data: s.videos.mustGet(videoId), meta: { calls: 1, costInr: 0 } } as never
      },
      render: (videoId) => {
        renders.push(videoId)
        return s.videos.setRendering(videoId, `job-${videoId}`)
      }
    },
    enqueue: (id) => queued.push(id),
    logger: createLogger(),
    now: opts.now
  })
  return { db, s, client, pipeline, service, queued, fills, renders, plan }
}

describe('client pipeline runs', () => {
  it('turns one prompt into ideas and scripts, then stops at script review', async () => {
    const t = setup([ideas(2), JSON.stringify(script('A')), JSON.stringify(script('B'))])
    const started = t.service.start({ clientId: t.client.id, prompt: 'Wedding season trial offers', count: 2 })
    expect(started.status).toBe('queued')
    expect(t.queued).toEqual([started.id])

    const run = await t.service.advance(started.id)
    expect(run.items.map((i) => i.title)).toEqual(['Idea 1', 'Idea 2'])
    expect(run.items.every((i) => i.stage === 'script_review' && i.cardStatus === 'script_review')).toBe(true)
    expect(run.status).toBe('waiting_review')
    expect(run.step).toBe('2 waiting for your review')

    // The ideas request carried the prompt, the count and only templates the client can make.
    const ideaAsk = t.plan.asks[0]!
    expect(ideaAsk.user).toContain('Wedding season trial offers')
    const enumOf = (ideaAsk.jsonSchema as any).properties.ideas.items.properties.template.enum
    expect(enumOf).toEqual(usableTemplates(t.s.media, t.client.id))
    expect(enumOf).not.toContain('product-showcase')
    expect((ideaAsk.jsonSchema as any).properties.ideas.minItems).toBe(2)

    // Scripts are in review, never approved by the pipeline.
    for (const it of run.items) {
      const [v] = t.s.scripts.list(it.contentItemId)
      expect(v!.status).toBe('in_review')
    }
    expect(t.fills).toEqual([])
  })

  it('does nothing more until a person approves the scripts', async () => {
    const t = setup([ideas(1), JSON.stringify(script('A'))])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'One explainer', count: 1 })
    await t.service.advance(id)
    t.queued.length = 0
    expect(t.service.tick()).toEqual([])
    const again = await t.service.advance(id)
    expect(again.status).toBe('waiting_review')
    expect(t.plan.asks).toHaveLength(2)
  })

  it('makes and renders the video once the script is approved, then sends it for review', async () => {
    const t = setup([ideas(1), JSON.stringify(script('A'))])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'One explainer', count: 1 })
    const first = await t.service.advance(id)
    const card = first.items[0]!.contentItemId
    const [v1] = t.s.scripts.list(card)
    t.s.scripts.approve(v1!.id, 'Pranjal')
    expect(t.s.content.get(card)!.status).toBe('editing')

    // The minute tick sees work and queues the run.
    t.queued.length = 0
    expect(t.service.tick()).toEqual([id])
    const rendering = await t.service.advance(id)
    expect(t.fills).toHaveLength(1)
    expect(t.renders).toHaveLength(1)
    expect(rendering.items[0]!.stage).toBe('rendering')
    expect(rendering.status).toBe('running')
    const video = t.s.videos.list(card)[0]!
    expect(video.template).toBe('text-explainer')
    expect(video.aspect).toBe('9:16')

    // Render done: the run is told and sends the video for review, but never approves it.
    t.s.videos.setReady(video.id, '/renders/x.mp4', 30, 1000)
    t.queued.length = 0
    t.service.onRendered(video.id)
    expect(t.queued).toEqual([id])
    const review = await t.service.advance(id)
    expect(review.items[0]!.stage).toBe('video_review')
    expect(t.s.content.get(card)!.status).toBe('video_review')
    expect(t.s.videos.list(card)[0]!.status).toBe('ready')
    expect(review.status).toBe('waiting_review')

    // A person approves the card: the run is done.
    t.s.content.approve({ id: card, approvedBy: 'Pranjal' })
    t.s.videos.recordDecision(video.id, 'approved', 'Pranjal')
    t.service.tick()
    expect(t.service.get(id).status).toBe('done')
  })

  it('waits when the Claude plan limit is used up, and picks up again later', async () => {
    let clock = new Date('2026-12-17T10:00:00Z')
    const t = setup([new PlanLimitError('Your Claude plan limit is used up for now.', '7pm'), ideas(1), JSON.stringify(script('A'))], { now: () => clock })
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'One explainer', count: 1 })
    const waiting = await t.service.advance(id)
    expect(waiting.status).toBe('waiting_limit')
    expect(waiting.retryAt).toBe(new Date(clock.getTime() + LIMIT_RETRY_MS).toISOString())
    expect(waiting.items).toEqual([])

    t.queued.length = 0
    expect(t.service.tick()).toEqual([])
    clock = new Date(clock.getTime() + LIMIT_RETRY_MS + 1000)
    expect(t.service.tick()).toEqual([id])
    const after = await t.service.advance(id)
    expect(after.status).toBe('waiting_review')
    expect(after.items).toHaveLength(1)
  })

  it('stops partway when the limit runs out, keeps what was made, and makes nothing twice', async () => {
    const t = setup([ideas(2), JSON.stringify(script('A')), new PlanLimitError('Your Claude plan limit is used up for now.', null), JSON.stringify(script('B'))])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'Two explainers', count: 2 })
    const waiting = await t.service.advance(id)
    expect(waiting.status).toBe('waiting_limit')
    expect(waiting.items.map((i) => i.stage)).toEqual(['script_review', 'needs_script'])
    const done = await t.service.advance(id)
    expect(done.items.map((i) => i.stage)).toEqual(['script_review', 'script_review'])
    expect(t.s.content.list({ clientId: t.client.id })).toHaveLength(2)
    expect(t.s.scripts.list(done.items[0]!.contentItemId)).toHaveLength(1)
  })

  it('notes a card it cannot finish and goes on with the others', async () => {
    const t = setup([ideas(1), JSON.stringify(script('A'))], { fillFails: 'Add a image file to the media library first (Product images).' })
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'One', count: 1 })
    const first = await t.service.advance(id)
    const card = first.items[0]!.contentItemId
    t.s.scripts.approve(t.s.scripts.list(card)[0]!.id, 'Pranjal')
    const r = await t.service.advance(id)
    expect(r.items[0]!.stage).toBe('blocked')
    expect(r.items[0]!.note).toMatch(/media library/)
    expect(r.status).toBe('waiting_review')
    expect(r.step).toBe('1 needs you')
    // Blocked cards don't make the tick spin.
    t.queued.length = 0
    expect(t.service.tick()).toEqual([])
  })

  it('uses the template the user picked for every card', async () => {
    const t = setup([ideas(2, 'testimonial'), JSON.stringify(script('A')), JSON.stringify(script('B'))])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'Two', count: 2, template: 'testimonial' })
    const r = await t.service.advance(id)
    expect(r.items.map((i) => i.template)).toEqual(['testimonial', 'testimonial'])
    expect((t.plan.asks[0]!.jsonSchema as any).properties.ideas.items.properties.template.enum).toEqual(['testimonial'])
  })

  it('fails the run with a plain message when ideas cannot be made', async () => {
    const t = setup(['not json', 'still not json'])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'Something', count: 1 })
    const r = await t.service.advance(id)
    expect(r.status).toBe('failed')
    expect(r.error).toBeTruthy()
    expect(t.s.content.list({ clientId: t.client.id })).toHaveLength(0)
  })

  it('cancels a run and leaves its cards on the board', async () => {
    const t = setup([ideas(1), JSON.stringify(script('A'))])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'One', count: 1 })
    await t.service.advance(id)
    expect(t.service.cancel(id).status).toBe('cancelled')
    expect(t.service.tick()).toEqual([])
    expect(() => t.service.resume(id)).toThrow(/finished/)
    expect(t.s.content.list({ clientId: t.client.id })).toHaveLength(1)
  })

  it('checks the input', () => {
    const t = setup([])
    expect(() => t.service.start({ clientId: t.client.id, prompt: 'x', count: 1 })).toThrow()
    expect(() => t.service.start({ clientId: t.client.id, prompt: 'Fine prompt', count: 11 })).toThrow()
  })

  it('puts runs left running by a close back in the queue', async () => {
    const t = setup([])
    const { id } = t.service.start({ clientId: t.client.id, prompt: 'Fine prompt', count: 1 })
    t.pipeline.setStatus(id, { status: 'running', step: 'Writing' })
    t.queued.length = 0
    t.service.recover()
    expect(t.queued).toEqual([id])
  })
})
