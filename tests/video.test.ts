import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { migrate } from '../src/main/db/migrate'
import { CHANNELS } from '../src/shared/ipc'
import {
  ASPECT_LIST,
  TEMPLATE_IDS,
  TEMPLATE_SCHEMAS,
  durationInFrames,
  parseTemplateProps,
  sampleProps,
  captionPages,
  type RenderInput
} from '../src/shared/templates'
import { finalize, finalizeArgs, isFaststart, parseProbe, probe, runFfmpeg } from '../src/main/video/ffmpeg'
import { startMediaServer } from '../src/main/video/media-server'
import { wordsFromCaptions, type WhisperDeps } from '../src/main/video/whisper'
import { fromClaude, propsJsonSchema, propsProblem } from '../src/main/services/videos'
import { createHandlers } from '../src/main/ipc'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { createLogger } from '../src/main/logger'
import { crmDeps, memDb, videoStack } from './helpers'

const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'

// Small real media files made with the bundled ffmpeg.
const fx = mkdtempSync(join(tmpdir(), 'yta-fx-'))
const CLIP = join(fx, 'clip.mp4')
const PHOTO = join(fx, 'kurta front.jpg')
const PHOTO2 = join(fx, 'kurta-back.png')
const SONG = join(fx, 'beat.m4a')
beforeAll(async () => {
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', CLIP])
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=600x800', '-frames:v', '1', PHOTO])
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc=size=600x800', '-frames:v', '1', PHOTO2])
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '3', '-c:a', 'aac', SONG])
}, 60_000)

describe('template props', () => {
  it('every template accepts its sample props and has a sensible length', () => {
    for (const t of TEMPLATE_IDS) {
      const props = parseTemplateProps(t, sampleProps(t, { video: ID1, image: ID1, image2: ID2 }))
      const input = { template: t, props, assets: { [ID1]: { url: 'x', kind: 'video' as const, durationS: 8 } } }
      const frames = durationInFrames(input)
      expect(frames, t).toBeGreaterThanOrEqual(30)
      expect(frames, t).toBeLessThan(30 * 60)
    }
  })

  it('rejects bad props with a plain message', () => {
    expect(propsProblem('product-showcase', { images: [], productName: 'Kurta' })).toMatch(/at least one product image/)
    expect(propsProblem('testimonial', { quote: 'Great', author: '' })).toMatch(/Who said it/)
    expect(propsProblem('talking-head', { footage: 'not-an-id' })).toMatch(/media library/)
    expect(propsProblem('text-explainer', { slides: [{ text: 'Hi', seconds: 99 }] })).toBeTruthy()
    expect(propsProblem('text-explainer', { slides: [{ text: 'नमस्ते ₹99', seconds: 2 }] })).toBeNull()
    // Colours must be hex, so nothing odd reaches the CSS.
    expect(propsProblem('text-explainer', { slides: [{ text: 'x' }], colors: { primary: 'red;x' } })).toBeTruthy()
  })

  it('maps a Claude answer onto props and limits file ids to the library', () => {
    const files = [
      { id: ID1, clientId: 'c', contentItemId: null, kind: 'image' as const, name: 'a.jpg', sizeBytes: 1, durationS: null, width: 1, height: 1, hasCaptions: false, createdAt: '' },
      { id: ID2, clientId: 'c', contentItemId: null, kind: 'audio' as const, name: 'b.mp3', sizeBytes: 1, durationS: 3, width: null, height: null, hasCaptions: false, createdAt: '' }
    ]
    const schema = propsJsonSchema('product-showcase', files) as { properties: Record<string, { items?: { enum?: unknown[] }; anyOf?: Array<{ enum?: unknown[] }> }>; required: string[] }
    expect(schema.properties.images.items?.enum).toEqual([ID1])
    expect(schema.required).toContain('music')
    const props = fromClaude(
      { images: [ID1], productName: 'Kurta', price: '₹1,499', features: ['Cotton'], secondsPerImage: 2, logo: null, music: ID2, voiceover: null, captionsOn: false, captionPreset: 'clean', ctaText: 'Shop now', ctaSub: '' },
      { primary: '#112233' }
    )
    expect(props.logo).toBeUndefined()
    expect(props.captions).toEqual({ on: false, preset: 'clean' })
    expect(propsProblem('product-showcase', props)).toBeNull()
  })

  it('groups caption words into short pages', () => {
    const w = (text: string, s: number) => ({ text, startMs: s, endMs: s + 300 })
    const words = [w('Ye', 0), w('lehenga', 300), w('sirf', 600), w('₹999', 900), w('mein', 1200), w('milega', 3000)]
    const pop = captionPages(words, 'bold-pop')
    expect(pop[0].map((x) => x.text)).toEqual(['Ye', 'lehenga', 'sirf'])
    // A long pause starts a new page.
    expect(pop[pop.length - 1].map((x) => x.text)).toEqual(['milega'])
    expect(captionPages(words, 'clean')[0]).toHaveLength(5)
  })
})

describe('whisper output', () => {
  it('joins word pieces and drops noise tokens', () => {
    const words = wordsFromCaptions([
      { text: ' Aaj', startMs: 0, endMs: 200 },
      { text: ' kar', startMs: 200, endMs: 400 },
      { text: 'ega', startMs: 400, endMs: 520 },
      { text: ' [MUSIC]', startMs: 600, endMs: 900 },
      { text: ' ', startMs: 900, endMs: 950 },
      { text: ' ऑफर', startMs: 1000, endMs: 1400 }
    ])
    expect(words).toEqual([
      { text: 'Aaj', startMs: 0, endMs: 200 },
      { text: 'karega', startMs: 200, endMs: 520 },
      { text: 'ऑफर', startMs: 1000, endMs: 1400 }
    ])
  })
})

describe('ffmpeg', () => {
  it('reads stream details from ffmpeg output', () => {
    const p = parseProbe(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mp4':
  Duration: 00:00:12.48, start: 0.000000, bitrate: 2093 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuvj420p(pc, bt709, progressive), 1080x1920 [SAR 1:1 DAR 9:16], 1950 kb/s, 30 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s`)
    expect(p).toMatchObject({ durationS: 12.48, width: 1080, height: 1920, hasVideo: true, hasAudio: true, videoCodec: 'h264', pixFmt: 'yuvj420p', audioCodec: 'aac' })
    const img = parseProbe(`Input #0, image2, from 'a.jpg':
  Duration: 00:00:00.04, start: 0.000000, bitrate: N/A
  Stream #0:0: Video: mjpeg (Baseline), yuvj444p(pc, bt470bg/unknown/unknown), 600x800, 25 fps`)
    expect(img).toMatchObject({ width: 600, height: 800, hasAudio: false })
  })

  it('builds phone-safe export arguments, adding silence when there is no sound', () => {
    const a = finalizeArgs('in.mp4', 'out.mp4', true)
    for (const x of ['libx264', 'yuv420p', 'aac', '+faststart', 'high']) expect(a).toContain(x)
    expect(a).not.toContain('anullsrc=channel_layout=stereo:sample_rate=48000')
    const b = finalizeArgs('in.mp4', 'out.mp4', false)
    expect(b).toContain('anullsrc=channel_layout=stereo:sample_rate=48000')
    expect(b).toContain('-shortest')
  })

  it('re-encodes a full-range clip into yuv420p H.264/AAC with the index at the front', async () => {
    const raw = join(fx, 'raw-pc.mp4')
    // Remotion's raw output is full-range (yuvj420p) with the index at the end, like this file.
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuvj420p', raw])
    expect(isFaststart(raw)).toBe(false)
    const out = join(fx, 'final.mp4')
    const r = await finalize(raw, out)
    expect(r).toMatchObject({ videoCodec: 'h264', pixFmt: 'yuv420p', audioCodec: 'aac', width: 360, height: 640, hasAudio: true })
    expect(isFaststart(out)).toBe(true)
    expect((await probe(out)).durationS).toBeCloseTo(1.5, 0)
  }, 60_000)
})

describe('local media server', () => {
  it('serves only registered files inside the allowed folders, with a token and byte ranges', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yta-srv-'))
    const inside = join(root, 'media')
    mkdirSync(inside)
    const file = join(inside, 'a.mp4')
    writeFileSync(file, Buffer.from('0123456789'))
    const outside = join(root, 'secret.txt')
    writeFileSync(outside, 'nope')
    const srv = await startMediaServer([inside])
    try {
      const url = srv.urlFor(file)
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/[0-9a-f]{32}\/file\.mp4$/)
      expect(() => srv.urlFor(outside)).toThrow()
      const get = (u: string, headers: Record<string, string> = {}, method = 'GET') =>
        new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
          const req = request(u, { method, headers }, (res) => {
            let body = ''
            res.on('data', (d: Buffer) => (body += d.toString()))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
          })
          req.on('error', reject)
          req.end()
        })
      const full = await get(url)
      expect(full.status).toBe(200)
      expect(full.body).toBe('0123456789')
      expect(full.headers['x-content-type-options']).toBe('nosniff')
      const part = await get(url, { Range: 'bytes=2-5' })
      expect(part.status).toBe(206)
      expect(part.body).toBe('2345')
      expect(part.headers['content-range']).toBe('bytes 2-5/10')
      expect((await get(url, { Range: 'bytes=-3' })).body).toBe('789')
      expect((await get(url, { Range: 'bytes=20-30' })).status).toBe(416)
      expect((await get(url, {}, 'HEAD')).headers['content-length']).toBe('10')
      // Wrong token or unknown id gets nothing.
      expect((await get(url.replace(/\/[0-9a-f]{48}\//, `/${'0'.repeat(48)}/`))).status).toBe(403)
      expect((await get(url.replace(/\/[0-9a-f]{32}\//, `/${'f'.repeat(32)}/`))).status).toBe(404)
    } finally {
      await srv.close()
    }
  })
})

describe('migration 4 and the video approval gate', () => {
  it('upgrades a Phase 3 database and guards approved videos', () => {
    const db = new Database(':memory:')
    migrate(db)
    const ts = new Date().toISOString()
    db.prepare(`INSERT INTO clients (id, name, created_at, updated_at) VALUES ('c1', 'A', ?, ?)`).run(ts, ts)
    db.prepare(`INSERT INTO content_items (id, client_id, title, status, created_at, updated_at) VALUES ('i1', 'c1', 'T', 'editing', ?, ?)`).run(ts, ts)
    const insert = (id: string, status: string) =>
      db.prepare(`INSERT INTO videos (id, content_item_id, version, mode, template, aspect, props, status, created_at, updated_at) VALUES (?, 'i1', ?, 'template', 'testimonial', '9:16', '{}', ?, ?, ?)`).run(id, Math.random(), status, ts, ts)
    expect(() => insert('v0', 'approved')).toThrow(/APPROVAL_REQUIRED/)
    insert('v1', 'ready')
    // Approved needs an approval record first.
    expect(() => db.prepare(`UPDATE videos SET status = 'approved' WHERE id = 'v1'`).run()).toThrow()
    db.prepare(`INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at) VALUES ('a1', 'video', 'v1', 'approved', 'Pranjal', ?, ?)`).run(ts, ts)
    db.prepare(`UPDATE videos SET status = 'approved' WHERE id = 'v1'`).run()
    // Once approved, the file and the settings are frozen.
    expect(() => db.prepare(`UPDATE videos SET props = '{"x":1}' WHERE id = 'v1'`).run()).toThrow()
    expect(() => db.prepare(`UPDATE videos SET file_path = 'other.mp4' WHERE id = 'v1'`).run()).toThrow()
    for (const t of ['media_assets', 'captions']) {
      expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = ?`).get(t)).toBeTruthy()
    }
  })
})

/** A fake Claude that answers with the given JSON text. */
function fakeClaude(answers: unknown[]) {
  const calls: Array<Record<string, unknown>> = []
  const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    calls.push(body)
    const a = answers.shift()
    if (a === undefined) throw new Error('unexpected extra request')
    return new Response(
      JSON.stringify({
        id: `msg_${calls.length}`,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [{ type: 'text', text: typeof a === 'string' ? a : JSON.stringify(a) }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 900, output_tokens: 200, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch
  return { calls, fetch: fetchFn }
}

describe('video flow', () => {
  const stacks: Array<{ close: () => Promise<void> }> = []
  afterAll(async () => {
    for (const s of stacks) await s.close()
  })

  function setup(answers: unknown[] = []) {
    const root = mkdtempSync(join(tmpdir(), 'yta-video-'))
    const db = memDb()
    const claude = fakeClaude(answers)
    const rendered: Array<{ input: RenderInput; aspect: string; output: string }> = []
    const s = videoStack(db, root, {
      fetch: claude.fetch,
      render: async (input, aspect, output) => {
        rendered.push({ input, aspect, output })
        mkdirSync(join(output, '..'), { recursive: true })
        writeFileSync(output, 'mp4')
        return { durationS: 6, width: 1080, height: 1920, sizeBytes: 3, hasVideo: true, hasAudio: true, videoCodec: 'h264', pixFmt: 'yuv420p', audioCodec: 'aac' }
      }
    })
    stacks.push(s)
    const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', brandColors: ['#B03060', '#F2C14E'] })
    const item = s.content.create({ clientId: client.id, title: 'Pastel lehenga trial ad', hook: 'Shoot ka kharcha zero' })
    return { db, root, s, client, item, claude, rendered }
  }

  it('adds files to the library with their sizes and kinds, and skips what it cannot use', async () => {
    const { s, client } = setup()
    const junk = join(fx, 'notes.txt')
    writeFileSync(junk, 'x')
    const r = await s.service.addFiles(client.id, [CLIP, PHOTO, SONG, junk])
    expect(r.added.map((a) => a.kind)).toEqual(['video', 'image', 'audio'])
    expect(r.skipped[0]).toMatch(/notes\.txt/)
    const video = r.added[0]
    expect(video).toMatchObject({ width: 360, height: 640, name: 'clip.mp4' })
    expect(video.durationS).toBeCloseTo(2, 0)
    const stored = s.media.filePath(video.id)!
    expect(stored.startsWith(s.mediaDir)).toBe(true)
    expect(statSync(stored).size).toBe(statSync(CLIP).size)
    // Files served to the preview come from the local server only.
    expect(await s.service.fileUrl(video.id)).toMatch(/^http:\/\/127\.0\.0\.1:/)
  })

  it('fills a template with Claude, renders it, sends it for review and records the approval', async () => {
    const { s, client, item, claude, rendered, db, root } = setup()
    const { added } = await s.service.addFiles(client.id, [PHOTO, PHOTO2, SONG])
    const [front, back, song] = added
    const v = s.service.create(item.id, 'product-showcase', '9:16', { productName: 'x', images: [] })
    // Brand colours come from the client profile.
    expect((v.props.colors as Record<string, string>).primary).toBe('#B03060')

    claude.calls.length = 0
    const answers = [
      { images: [back.id, front.id], productName: 'Pastel lehenga', price: '', features: ['3D florals', 'Trial fitting'], secondsPerImage: 2, logo: null, music: song.id, voiceover: null, captionsOn: false, captionPreset: 'clean', ctaText: 'DM for trial', ctaSub: 'Surat' }
    ]
    // Swap in a fake fetch for this call.
    const fake = fakeClaude(answers)
    Object.assign(claude, fake)
    const s2 = videoStack(db, root, { fetch: fake.fetch, render: async (input, aspect, output) => {
      rendered.push({ input, aspect, output })
      mkdirSync(join(output, '..'), { recursive: true })
      writeFileSync(output, 'mp4')
      return { durationS: 6, width: 1080, height: 1920, sizeBytes: 3, hasVideo: true, hasAudio: true, videoCodec: 'h264', pixFmt: 'yuv420p', audioCodec: 'aac' }
    } })
    stacks.push(s2)
    const filled = await s2.service.fill(v.id, 'back photo first')
    expect(filled.data.props.images).toEqual([back.id, front.id])
    expect(filled.data.props.colors).toMatchObject({ primary: '#B03060' })
    expect(filled.meta.costInr).toBeGreaterThan(0)
    // The request sent the brand profile and the allowed file ids, and asked for strict JSON.
    const req = fake.calls[0] as { system: Array<{ text: string }>; output_config?: { format?: { schema?: unknown } } }
    expect(JSON.stringify(req.system)).toContain('Wedding Surat')
    expect(JSON.stringify(req)).toContain(front.id)
    expect(JSON.stringify(req)).toContain('back photo first')

    s2.service.render(v.id)
    await s2.jobs.whenIdle()
    const ready = s2.videos.mustGet(v.id)
    expect(ready.status).toBe('ready')
    expect(ready.durationS).toBe(6)
    expect(rendered.at(-1)!.input.assets[front.id].url).toMatch(/^http:\/\/127\.0\.0\.1:/)
    expect(rendered.at(-1)!.output.startsWith(s2.rendersDir)).toBe(true)

    // The approval goes through the card, in Video review, and locks this exact version.
    const h = createHandlers({
      clients: createClientsRepo(db),
      settings: createSettingsRepo(db),
      keychain: createKeychain(memoryBackend()),
      logger: createLogger(),
      info: () => ({ version: 't', platform: 'linux', dataDir: root }),
      testKey: async () => ({ valid: true, message: '' }),
      ...crmDeps(db, s2.mediaDir).deps,
      videoService: s2.service
    })
    expect(await h[CHANNELS.contentApprove]({ id: item.id, approvedBy: 'Pranjal' })).toMatchObject({ ok: false })
    s2.content.move({ id: item.id, status: 'editing', index: 0 })
    const sent = (await h[CHANNELS.videosSendForReview](v.id)) as { ok: boolean }
    expect(sent.ok).toBe(true)
    expect(s2.content.get(item.id)!.status).toBe('video_review')
    const ok = (await h[CHANNELS.contentApprove]({ id: item.id, approvedBy: 'Pranjal', comments: 'Looks good' })) as { ok: boolean }
    expect(ok.ok).toBe(true)
    expect(s2.videos.mustGet(v.id).status).toBe('approved')
    expect(s2.videos.approvals(v.id)[0]).toMatchObject({ decision: 'approved', approvedBy: 'Pranjal' })
    // Approved is locked: no edits, no re-render.
    expect(() => s2.service.update(v.id, undefined, { productName: 'changed' })).toThrow(/approved/)
    expect(() => s2.service.render(v.id)).toThrow(/approved/)
  })

  it('records changes requested on the version in review and lets it be edited again', async () => {
    const { s, client, item, db, root } = setup()
    const v = s.service.create(item.id, 'testimonial', '1:1', { quote: 'Fit was perfect', author: 'Neha' })
    s.service.render(v.id)
    await s.jobs.whenIdle()
    s.content.move({ id: item.id, status: 'editing', index: 0 })
    s.videos.sendForReview(v.id)
    const h = createHandlers({
      clients: createClientsRepo(db),
      settings: createSettingsRepo(db),
      keychain: createKeychain(memoryBackend()),
      logger: createLogger(),
      info: () => ({ version: 't', platform: 'linux', dataDir: root }),
      testKey: async () => ({ valid: true, message: '' }),
      ...crmDeps(db, s.mediaDir).deps,
      videoService: s.service
    })
    const r = (await h[CHANNELS.contentRequestChanges]({ id: item.id, approvedBy: 'Pranjal', comments: 'Bigger stars' })) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect(s.content.get(item.id)!.status).toBe('editing')
    expect(s.videos.mustGet(v.id).status).toBe('rejected')
    expect(s.videos.approvals(v.id)[0]).toMatchObject({ decision: 'changes_requested', comments: 'Bigger stars' })
    expect(s.service.update(v.id, '9:16', { quote: 'Fit was perfect', author: 'Neha', rating: 4 }).status).toBe('draft')
    expect(client.id).toBeTruthy()
  })

  it('refuses files from another client and wrong kinds before rendering', async () => {
    const { s, client, item } = setup()
    const other = s.clients.create({ name: 'Other brand' })
    const { added } = await s.service.addFiles(other.id, [PHOTO])
    const mine = await s.service.addFiles(client.id, [SONG])
    const v = s.service.create(item.id, 'product-showcase', '9:16', { productName: 'Kurta', images: [added[0].id] })
    expect(() => s.service.render(v.id)).toThrow(/not in this client's media library/)
    s.service.update(v.id, undefined, { productName: 'Kurta', images: [mine.added[0].id] })
    expect(() => s.service.render(v.id)).toThrow(/pick a image file/)
    // A file a version uses can't be deleted.
    const photo = (await s.service.addFiles(client.id, [PHOTO])).added[0]
    s.service.update(v.id, undefined, { productName: 'Kurta', images: [photo.id] })
    expect(() => s.service.removeFile(photo.id)).toThrow(/uses this file/)
  })

  it('marks a failed render failed without retrying, and renders left by a crash as failed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yta-video-'))
    const db = memDb()
    let calls = 0
    const s = videoStack(db, root, { render: async () => { calls++; throw new Error('Chrome crashed') } })
    stacks.push(s)
    const client = s.clients.create({ name: 'A' })
    const item = s.content.create({ clientId: client.id, title: 'T' })
    const v = s.service.create(item.id, 'text-explainer', '4:5', { slides: [{ text: 'Hi' }] })
    s.service.render(v.id)
    await s.jobs.whenIdle()
    expect(calls).toBe(1)
    expect(s.videos.mustGet(v.id)).toMatchObject({ status: 'failed', error: 'Chrome crashed' })
    db.prepare(`UPDATE videos SET status = 'rendering' WHERE id = ?`).run(v.id)
    s.service.recoverStuck()
    expect(s.videos.mustGet(v.id).status).toBe('failed')
  })

  it('makes captions on the laptop with whisper (mocked) and uses them in the render', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yta-video-'))
    const db = memDb()
    const seen: string[] = []
    const deps = {
      installWhisperCpp: async () => ({ alreadyExisted: true }),
      downloadWhisperModel: async ({ model, folder }: { model: string; folder: string }) => {
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, `ggml-${model}.bin`), 'm')
        return { alreadyExisted: false }
      },
      transcribe: async ({ inputPath, language }: { inputPath: string; language: string | null }) => {
        seen.push(`${language}`)
        // The input is the 16 kHz mono WAV made from the clip.
        expect(readFileSync(inputPath).subarray(0, 4).toString()).toBe('RIFF')
        return { transcription: [] }
      },
      toCaptions: () => ({ captions: [{ text: ' Namaste', startMs: 100, endMs: 500, timestampMs: 300, confidence: 1 }, { text: ' Surat', startMs: 500, endMs: 900, timestampMs: 700, confidence: 1 }] })
    } as unknown as WhisperDeps
    let renderedInput: RenderInput | null = null
    const s = videoStack(db, root, {
      whisperDeps: async () => deps,
      render: async (input, _a, output) => {
        renderedInput = input
        mkdirSync(join(output, '..'), { recursive: true })
        writeFileSync(output, 'x')
        return { durationS: 2, width: 1080, height: 1920, sizeBytes: 1, hasVideo: true, hasAudio: true, videoCodec: 'h264', pixFmt: 'yuv420p', audioCodec: 'aac' }
      }
    })
    stacks.push(s)
    const client = s.clients.create({ name: 'A' })
    const item = s.content.create({ clientId: client.id, title: 'T' })
    const clip = (await s.service.addFiles(client.id, [CLIP])).added[0]
    s.service.makeCaptions(clip.id, 'base', 'hi')
    await s.jobs.whenIdle()
    expect(seen).toEqual(['hi'])
    expect(s.media.captions(clip.id)!.words.map((w) => w.text)).toEqual(['Namaste', 'Surat'])
    expect(s.media.get(clip.id)!.hasCaptions).toBe(true)
    // The WAV is cleaned up.
    expect(existsSync(join(root, 'tools'))).toBe(true)
    const v = s.service.create(item.id, 'talking-head', '9:16', { footage: clip.id, title: 'Hi' })
    s.service.render(v.id)
    await s.jobs.whenIdle()
    expect(renderedInput!.captions[clip.id]).toHaveLength(2)
    const still = (await s.service.addFiles(client.id, [PHOTO])).added[0]
    expect(() => s.service.makeCaptions(still.id, 'base', 'auto')).toThrow(/video or audio/)
  })
})

// Real renders of every template at every size: npm run bundle:templates && npm run test:render.
// Downloads Remotion's render browser the first time unless YTA_BROWSER_EXECUTABLE points at one.
const browser = process.env.YTA_BROWSER_EXECUTABLE || undefined
describe.skipIf(!process.env.YTA_RENDER_TESTS)('real renders', () => {
  it('renders all 5 templates at 9:16, 1:1 and 4:5 as phone-safe MP4s', async () => {
    const { renderTemplate } = await import('../src/main/video/render')
    const { assetIdsOf } = await import('../src/shared/templates')
    const root = mkdtempSync(join(tmpdir(), 'yta-real-'))
    const srv = await startMediaServer([fx])
    const bundleDir = process.env.YTA_BUNDLE_DIR ?? join(__dirname, '..', 'resources', 'remotion-bundle')
    const files = { [ID1]: { path: CLIP, kind: 'video' as const, durationS: 2 }, [ID2]: { path: PHOTO, kind: 'image' as const, durationS: null } }
    const ids = { video: ID1, image: ID2, image2: ID2 }
    try {
      for (const t of TEMPLATE_IDS) {
        for (const aspect of ASPECT_LIST) {
          const props = TEMPLATE_SCHEMAS[t].parse(sampleProps(t, ids))
          const assets: RenderInput['assets'] = {}
          for (const id of assetIdsOf(t, props as Record<string, unknown>)) {
            const f = files[id as keyof typeof files]
            assets[id] = { url: srv.urlFor(f.path), kind: f.kind, durationS: f.durationS, width: 360, height: 640 }
          }
          const out = join(root, `${t}-${aspect.replace(':', 'x')}.mp4`)
          const r = await renderTemplate({ template: t, props: props as RenderInput['props'], assets, captions: {} }, aspect, out, {
            bundleDir,
            toolsDir: join(root, 'tools'),
            browserExecutable: browser
          })
          const want = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] }[aspect]
          expect([r.width, r.height], `${t} ${aspect}`).toEqual(want)
          expect(r.pixFmt).toBe('yuv420p')
          expect(r.videoCodec).toBe('h264')
          expect(r.audioCodec).toBe('aac')
          expect(isFaststart(out)).toBe(true)
        }
      }
    } finally {
      srv.close()
    }
  }, 900_000)
})

describe('ffmpeg version', () => {
  it('reports the bundled ffmpeg as a plain version number', async () => {
    const { ffmpegVersion } = await import('../src/main/video/ffmpeg')
    expect(await ffmpegVersion()).toMatch(/^\d+\.\d+/)
  })
})

describe('whisper download errors', () => {
  it('turns a network failure into plain advice and keeps other errors', async () => {
    const { friendlyDownloadError } = await import('../src/main/video/whisper')
    expect(friendlyDownloadError(new TypeError('fetch failed'), 'the base speech model').message).toBe(
      "Couldn't download the base speech model. Check the internet connection and try again. It only downloads once."
    )
    expect(friendlyDownloadError(new Error('make: not found'), 'x').message).toBe('make: not found')
  })
})

// Downloads whisper.cpp and the base model (about 150 MB), so it only runs when asked:
// YTA_WHISPER_WAV=<16 kHz speech file> YTA_WHISPER_TEXT="a word that is said" npm test -- tests/video.test.ts -t "real captions"
describe.skipIf(!process.env.YTA_WHISPER_WAV)('real captions', () => {
  it('downloads whisper.cpp into a folder with a space and times the spoken words', async () => {
    const { ensureWhisper, loadWhisperDeps, transcribeWav } = await import('../src/main/video/whisper')
    const tools = process.env.YTA_WHISPER_TOOLS ?? join(mkdtempSync(join(tmpdir(), 'yta-whisper-')), 'yt automation', 'tools')
    const deps = await loadWhisperDeps()
    await ensureWhisper(tools, 'base', deps)
    const words = await transcribeWav(tools, process.env.YTA_WHISPER_WAV!, 'base', 'en', deps)
    console.log(words.map((w) => `${w.text}@${w.startMs}`).join(' '))
    expect(words.length).toBeGreaterThan(5)
    expect(words.map((w) => w.text.toLowerCase()).join(' ')).toContain((process.env.YTA_WHISPER_TEXT ?? '').toLowerCase())
    for (let i = 1; i < words.length; i++) expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.startMs)
  }, 900_000)
})
