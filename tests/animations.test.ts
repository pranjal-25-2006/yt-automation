import { afterAll, describe, expect, it } from 'vitest'
import net from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { CHANNELS } from '../src/shared/ipc'
import type { AnimationRenderInput } from '../src/shared/animation'
import type { ClaudeCode, AskInput } from '../src/main/ai/claude-code'
import { createAnimationsRepo } from '../src/main/db/repos/animations'
import { createAnimationService } from '../src/main/services/animations'
import { createVideoService } from '../src/main/services/videos'
import { createJobQueue } from '../src/main/jobs/queue'
import { createLogger } from '../src/main/logger'
import { checkAndCompile } from '../src/main/animation/check'
import { createTypeCheck } from '../src/main/animation/typecheck'
import { blockOutsideNetwork, insideFolder, isLoopback } from '../src/main/animation/worker'
import { createHandlers } from '../src/main/ipc'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { aiStack, crmDeps, memDb } from './helpers'

// The worked example in the prompt is also the code a "good" answer sends back here.
const promptText = readFileSync(join(__dirname, '..', 'prompts', 'custom-animation.md'), 'utf8')
const GOOD = /```tsx\n([\s\S]*?)\n```/.exec(promptText)![1]!
const SLOTS = [
  { key: 'hook', label: 'Opening question', text: 'Photoshoot ka kharcha ₹40,000?', maxChars: 40 },
  { key: 'answer', label: 'The answer', text: 'AI se sirf ₹999', maxChars: 28 },
  { key: 'cta', label: 'Call to action', text: 'DM "ADS" karo', maxChars: 24 }
]
const answer = (code: string, title = 'Photoshoot cost vs AI') => JSON.stringify({ title, durationSeconds: 6, slots: SLOTS, code, notes: 'Question, wipe, answer, CTA.' })
// Breaks the safety rule: reaches for the network.
const BAD = GOOD.replace("const frame = useCurrentFrame()", "const frame = useCurrentFrame()\n  fetch('/x')")

function fakePlan(answers: string[]) {
  const asks: AskInput[] = []
  const cc = {
    status: async () => ({ installed: true, loggedIn: true, authMethod: 'claude.ai', usesPlan: true, version: 'x', message: '' }),
    ask: async (input: AskInput) => {
      asks.push(input)
      const a = answers.shift()
      if (a === undefined) throw new Error('unexpected extra ask')
      return { text: a, model: 'claude-opus-5-5', usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, estimateUsd: 0 }
    }
  } as unknown as ClaudeCode
  return { cc, asks }
}

type RenderFn = (input: AnimationRenderInput, output: string) => Promise<void>

const stacks: Array<{ close: () => void }> = []
afterAll(() => stacks.forEach((s) => s.close()))

function setup(answers: string[], opts: { render?: RenderFn } = {}) {
  const db = memDb()
  const root = mkdtempSync(join(tmpdir(), 'yta-anim-svc-'))
  const plan = fakePlan(answers)
  const ai = aiStack(db, { key: null, claudeCode: plan.cc })
  ai.settings.update({ aiBackend: 'claudeCode' })
  const jobs = createJobQueue(db)
  const animations = createAnimationsRepo(db)
  const rendered: Array<{ input: AnimationRenderInput; output: string }> = []
  const typeChecked: string[] = []
  const render = opts.render ?? (async () => undefined)
  const anim = createAnimationService({
    animations,
    videos: ai.videos,
    content: ai.content,
    clients: ai.clients,
    scripts: ai.scripts,
    claude: ai.claude,
    jobs,
    logger: createLogger(),
    engine: { bundleDir: join(root, 'bundle'), toolsDir: join(root, 'tools'), animationBundleDir: join(root, 'anim'), workerScript: join(root, 'w.js') },
    typeCheck: async (code) => {
      typeChecked.push(code)
      return code.includes('TYPEFAIL') ? [{ line: 3, message: "Type 'number' is not assignable to type 'string'." }] : []
    },
    render: async (input, output) => {
      rendered.push({ input, output })
      await render(input, output)
      mkdirSync(join(output, '..'), { recursive: true })
      writeFileSync(output, 'mp4')
      return { durationS: 6, width: 1080, height: 1920, sizeBytes: 3, hasVideo: true, hasAudio: false, videoCodec: 'h264', pixFmt: 'yuv420p', audioCodec: null }
    }
  })
  const videoService = createVideoService({
    videos: ai.videos,
    media: ai.media,
    content: ai.content,
    clients: ai.clients,
    scripts: ai.scripts,
    claude: ai.claude,
    jobs,
    logger: createLogger(),
    mediaServer: async () => { throw new Error('no media server in these tests') },
    mediaDir: join(root, 'media'),
    rendersDir: join(root, 'renders'),
    engine: { bundleDir: join(root, 'bundle'), toolsDir: join(root, 'tools') },
    whisperDeps: async () => { throw new Error('whisper disabled in tests') },
    render: async () => { throw new Error('template rendering disabled in tests') },
    custom: anim.videoHooks
  })
  jobs.start()
  stacks.push({ close: () => jobs.stop() })
  const client = ai.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat', brandColors: ['#B03060', '#F2C14E'] })
  const item = ai.content.create({ clientId: client.id, title: 'Pastel lehenga trial ad' })
  return { db, root, ai, jobs, anim, videoService, plan, rendered, typeChecked, client, item, animations }
}

describe('the prompt example', () => {
  it('passes the safety check and the real type check', async () => {
    const { compiled } = await checkAndCompile(GOOD)
    expect(compiled).toContain('require("yta")')
    const problems = await createTypeCheck(join(tmpdir(), 'yta-anim-check-prompt'))(GOOD)
    expect(problems).toEqual([])
  }, 60_000)

  it('the broken version is refused by the check', async () => {
    await expect(checkAndCompile(BAD)).rejects.toThrow(/fetch/)
  })
})

describe('custom animation service', () => {
  it('writes with the strongest model, checks the code and renders it', async () => {
    const { anim, plan, jobs, ai, rendered, item, typeChecked, db } = setup([answer(GOOD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16', direction: 'pink and gold, fast' })
    expect(plan.asks).toHaveLength(1)
    expect(plan.asks[0]!.model).toBe('claude-opus-5-5')
    expect(plan.asks[0]!.system).toContain('Brand: Wedding Surat')
    expect(plan.asks[0]!.user).toContain('pink and gold, fast')
    expect(plan.asks[0]!.user).toContain('1080')
    expect(r.data.animation).toMatchObject({ fixes: 0, error: null, aspect: '9:16', durationS: 6 })
    expect(r.data.video).toMatchObject({ mode: 'custom', template: null, status: 'rendering' })
    expect(typeChecked).toEqual([GOOD])
    await jobs.whenIdle()
    const v = ai.videos.mustGet(r.data.video.id)
    expect(v.status).toBe('ready')
    const input = rendered[0]!.input
    expect(input).toMatchObject({ width: 1080, height: 1920, fps: 30, durationInFrames: 180, logo: null })
    expect(input.slots).toEqual({ hook: 'Photoshoot ka kharcha ₹40,000?', answer: 'AI se sirf ₹999', cta: 'DM "ADS" karo' })
    expect(input.colors.primary).toBe('#B03060')
    expect(input.compiled).not.toContain('<div')
    // Every call is logged.
    expect(db.prepare("SELECT COUNT(*) AS n FROM usage_log WHERE model = 'plan:claude-opus-5-5'").get()).toEqual({ n: 1 })
  })

  it('sends a refused check back to Claude twice, then shows the error to the user', async () => {
    const { anim, plan, item, animations, ai } = setup([answer(BAD), answer(BAD), answer(BAD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '1:1' })
    expect(plan.asks).toHaveLength(3)
    expect(plan.asks[1]!.user).toContain('fetch')
    expect(plan.asks[1]!.user).toContain('"fix"')
    const rows = animations.forItem(item.id)
    expect(rows.map((a) => a.fixes).sort()).toEqual([0, 1, 2])
    expect(rows.every((a) => !!a.error)).toBe(true)
    expect(r.data.video.status).toBe('failed')
    expect(ai.videos.mustGet(r.data.video.id).error).toMatch(/safety rule[\s\S]*2 automatic fixes/)
  })

  it('stops as soon as a fix passes, and counts the fix', async () => {
    const { anim, plan, item, jobs, ai } = setup([answer(GOOD.replace('size', 'size /*TYPEFAIL*/')), answer(GOOD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '4:5' })
    expect(plan.asks).toHaveLength(2)
    expect(plan.asks[1]!.user).toContain('not assignable')
    expect(r.data.animation.fixes).toBe(1)
    await jobs.whenIdle()
    expect(ai.videos.mustGet(r.data.video.id).status).toBe('ready')
  })

  it('a failed render goes back to Claude, and the version points at the fixed code', async () => {
    let calls = 0
    const { anim, plan, item, jobs, ai } = setup([answer(GOOD), answer(GOOD, 'Photoshoot cost vs AI, fixed')], {
      render: async () => {
        if (calls++ === 0) throw new Error('Cannot read properties of undefined (reading map)')
      }
    })
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    await jobs.whenIdle()
    expect(ai.videos.mustGet(r.data.video.id).status).toBe('ready')
    expect(plan.asks).toHaveLength(2)
    expect(plan.asks[1]!.user).toContain('reading map')
    expect(plan.asks[1]!.user).toContain('"render"')
    const v = ai.videos.mustGet(r.data.video.id)
    const fixed = anim.get(v.props.animationId as string)
    expect(fixed.id).not.toBe(r.data.animation.id)
    expect(fixed.fixes).toBe(1)
    expect(anim.get(r.data.animation.id).error).toMatch(/reading map/)
  })

  it('a render that keeps failing stops after two fixes', async () => {
    const { anim, plan, item, jobs, ai } = setup([answer(GOOD), answer(GOOD), answer(GOOD)], {
      render: async () => {
        throw new Error('Out of memory in the page')
      }
    })
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    await jobs.whenIdle()
    expect(plan.asks).toHaveLength(3)
    const v = ai.videos.mustGet(r.data.video.id)
    expect(v.status).toBe('failed')
    expect(v.error).toMatch(/The render failed\. Claude tried 2 automatic fixes/)
  })

  it('keeps slot text inside its limits', async () => {
    const { anim, item, jobs } = setup([answer(GOOD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    await jobs.whenIdle()
    expect(() => anim.setSlots(r.data.video.id, { cta: 'x'.repeat(25) })).toThrow(/24 characters/)
    expect(() => anim.setSlots(r.data.video.id, { price: '₹999' })).toThrow(/no text slot/)
    const v = anim.setSlots(r.data.video.id, { cta: 'Abhi DM karo' })
    expect(v.status).toBe('draft')
    expect((v.props.slots as Record<string, string>).cta).toBe('Abhi DM karo')
  })

  it('saves a good animation as a template and reuses it with new words, without Claude', async () => {
    const { anim, plan, item, jobs, ai, client, rendered } = setup([answer(GOOD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    await jobs.whenIdle()
    const t = anim.saveTemplate(r.data.animation.id, 'Shoot cost hook')
    expect(t.templateName).toBe('Shoot cost hook')
    expect(anim.templates(client.id).map((x) => x.id)).toEqual([t.id])

    const item2 = ai.content.create({ clientId: client.id, title: 'Bridal blouse ad' })
    const made = anim.fromTemplate(t.id, item2.id, { hook: 'Blouse shoot ka kharcha?' })
    expect(made.animation.fromTemplateId).toBe(t.id)
    expect(made.animation.code).toBe(t.code)
    await jobs.whenIdle()
    expect(ai.videos.mustGet(made.video.id).status).toBe('ready')
    expect(rendered.at(-1)!.input.slots.hook).toBe('Blouse shoot ka kharcha?')
    expect(plan.asks).toHaveLength(1)

    expect(() => anim.fromTemplate(t.id, item2.id, { hook: 'x'.repeat(41) })).toThrow(/40 characters/)
    const other = ai.clients.create({ name: 'Other brand', language: 'en' })
    const otherItem = ai.content.create({ clientId: other.id, title: 'Not theirs' })
    expect(() => anim.fromTemplate(t.id, otherItem.id, {})).toThrow(/another client/)
    expect(() => anim.saveTemplate(made.animation.id, 'shoot COST hook')).toThrow(/already a template/)
  })

  it('refuses to save code that failed or never rendered as a template', async () => {
    const { anim, item, animations } = setup([answer(BAD), answer(BAD), answer(BAD), answer(GOOD)])
    const failed = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    expect(() => anim.saveTemplate(failed.data.animation.id, 'Broken')).toThrow(/Fix this animation/)
    const ok = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    // Still rendering: not proven yet.
    expect(animations.get(ok.data.animation.id)).toBeTruthy()
    expect(() => anim.saveTemplate(ok.data.animation.id, 'Too early')).toThrow(/Render this animation once/)
  })

  it('keeps the code frozen and the approval gate in place', async () => {
    const { anim, item, jobs, ai, db, root } = setup([answer(GOOD)])
    const r = await anim.write({ contentItemId: item.id, aspect: '9:16' })
    await jobs.whenIdle()
    expect(() => db.prepare('UPDATE animations SET code = ? WHERE id = ?').run('x', r.data.animation.id)).toThrow()
    expect(() =>
      db.prepare(`INSERT INTO videos (id, content_item_id, version, mode, template, aspect, props, status, created_at, updated_at) VALUES (?, ?, 9, 'custom', NULL, '9:16', '{}', 'draft', 'x', 'x')`).run(crypto.randomUUID(), item.id)
    ).toThrow()

    const h = handlers(db, root, anim)
    expect(await h[CHANNELS.contentApprove]({ id: item.id, approvedBy: 'Pranjal' })).toMatchObject({ ok: false })
    ai.content.move({ id: item.id, status: 'editing', index: 0 })
    expect(((await h[CHANNELS.videosSendForReview](r.data.video.id)) as { ok: boolean }).ok).toBe(true)
    expect(((await h[CHANNELS.contentApprove]({ id: item.id, approvedBy: 'Pranjal' })) as { ok: boolean }).ok).toBe(true)
    expect(ai.videos.mustGet(r.data.video.id).status).toBe('approved')
    expect(() => anim.setSlots(r.data.video.id, { cta: 'changed' })).toThrow(/approved/)
  })

  it('answers on every animation channel', async () => {
    const { anim, item, jobs, db, root } = setup([answer(GOOD)])
    const h = handlers(db, root, anim)
    const written = (await h[CHANNELS.animationsWrite]({ contentItemId: item.id, aspect: '9:16' })) as { ok: boolean; data: { data: { animation: { id: string }; video: { id: string } } } }
    expect(written.ok).toBe(true)
    await jobs.whenIdle()
    const id = written.data.data.animation.id
    expect(await h[CHANNELS.animationsGet](id)).toMatchObject({ ok: true })
    expect(((await h[CHANNELS.animationsForItem](item.id)) as { data: unknown[] }).data).toHaveLength(1)
    expect(await h[CHANNELS.animationsSaveTemplate]({ animationId: id, name: 'Hook' })).toMatchObject({ ok: true })
    expect(await h[CHANNELS.animationsSetSlots]({ videoId: written.data.data.video.id, slots: { cta: 'DM karo' } })).toMatchObject({ ok: true })
    expect(await h[CHANNELS.animationsTemplates](anim.get(id).clientId)).toMatchObject({ ok: true })
    expect(await h[CHANNELS.animationsFromTemplate]({ templateId: id, contentItemId: item.id, slots: {} })).toMatchObject({ ok: true })
    expect(await h[CHANNELS.animationsRemoveTemplate](id)).toMatchObject({ ok: true })
    expect(await h[CHANNELS.animationsWrite]({ contentItemId: 'nope', aspect: '9:16' })).toMatchObject({ ok: false })
    expect(typeof h[CHANNELS.animationsRevise]).toBe('function')
  })
})

describe('render worker limits', () => {
  it('only treats this computer as loopback', () => {
    for (const h of ['localhost', '127.0.0.1', '::1', '[::1]', '127.4.5.6', undefined]) expect(isLoopback(h), String(h)).toBe(true)
    for (const h of ['10.0.0.1', '192.168.1.5', 'example.com', 'api.anthropic.com', '0.0.0.0', '127.0.0.1.nip.io']) expect(isLoopback(h), h).toBe(false)
  })

  it('refuses connections that leave the computer', async () => {
    const original = net.Socket.prototype.connect
    try {
      blockOutsideNetwork()
      const err = await new Promise<Error>((resolve) => {
        const s = net.connect({ host: '10.255.255.1', port: 80 })
        s.on('error', resolve)
      })
      expect(err.message).toMatch(/Network is switched off/)
    } finally {
      net.Socket.prototype.connect = original
    }
  })

  it('keeps the output inside the render folder', () => {
    expect(insideFolder('/r/card', '/r/card/v1.mp4')).toBe(true)
    expect(insideFolder('/r/card', '/r/card/../other/v1.mp4')).toBe(false)
    expect(insideFolder('/r/card', '/etc/passwd')).toBe(false)
    expect(insideFolder('/r/card', '/r/card')).toBe(false)
  })
})

function handlers(db: Database.Database, root: string, anim: ReturnType<typeof createAnimationService>) {
  const crm = crmDeps(db, join(root, 'media'))
  return createHandlers({
    clients: createClientsRepo(db),
    settings: createSettingsRepo(db),
    keychain: createKeychain(memoryBackend()),
    logger: createLogger(),
    info: () => ({ version: 't', platform: 'linux', dataDir: root }),
    testKey: async () => ({ valid: true, message: '' }),
    ...crm.deps,
    animations: anim
  })
}
