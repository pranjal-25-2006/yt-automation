import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { createBufferProvider, BUFFER_MAX_UPLOAD } from '../src/main/posting/buffer'
import { createZernioProvider } from '../src/main/posting/zernio'
import { createMetaProvider } from '../src/main/posting/meta'
import { createManualProvider } from '../src/main/posting/manual'
import { checkHost } from '../src/main/posting/http'
import { PostingError, type ScheduleRequest } from '../src/main/posting/types'
import { postingRef } from '../src/main/secrets/keychain'
import { fullCaption, istLabel, istToUtc, utcToIst, utcToIstOffset } from '../src/shared/posting'
import { CHANNELS } from '../src/shared/ipc'
import { createHandlers } from '../src/main/ipc'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { createLogger } from '../src/main/logger'
import { approvedVideo, crmDeps, memDb, postingStack } from './helpers'

// ---------- fake network ----------

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

function fakeFetch(handler: (c: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = []
  const f = (async (url: string | URL, init?: RequestInit) => {
    const c: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers: { ...((init?.headers as Record<string, string>) ?? {}) },
      body: init?.body
    }
    calls.push(c)
    return handler(c, calls.length)
  }) as typeof fetch
  return { f, calls }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const gqlQuery = (c: Call) => (JSON.parse(String(c.body)) as { query: string }).query
const noSleep = async () => {}

const TOKEN = 'tok_live_0123456789abcdefghijklmnopqrstuvwxyz'

function tempVideo(bytes = 2048): { root: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), 'yta-post-'))
  mkdirSync(join(root, 'renders'), { recursive: true })
  const file = join(root, 'renders', 'reel-v1.mp4')
  writeFileSync(file, Buffer.alloc(bytes, 7))
  return { root, file }
}

function req(file: string, channel: ScheduleRequest['channel'], extra: Partial<ScheduleRequest> = {}): ScheduleRequest {
  return {
    postId: '11111111-1111-4111-8111-111111111111',
    filePath: file,
    fileName: 'reel-v1.mp4',
    sizeBytes: 2048,
    text: 'New drop\n\n#saree',
    scheduledAt: '2026-12-20T13:30:00.000Z',
    timezone: 'Asia/Kolkata',
    channel,
    ...extra
  }
}

// ---------- time and caption helpers ----------

describe('IST helpers', () => {
  it('turns an IST date and time into UTC and back', () => {
    expect(istToUtc('2026-12-20', '19:00')).toBe('2026-12-20T13:30:00.000Z')
    expect(istToUtc('2027-01-01', '00:15')).toBe('2026-12-31T18:45:00.000Z')
    expect(utcToIst('2026-12-20T13:30:00.000Z')).toEqual({ date: '2026-12-20', time: '19:00' })
    expect(utcToIstOffset('2026-12-20T13:30:00.000Z')).toBe('2026-12-20T19:00:00+05:30')
    expect(istLabel('2026-12-20T13:30:00.000Z')).toBe('20 Dec 2026, 7:00 PM IST')
    expect(istLabel('2026-12-20T00:30:00.000Z')).toBe('20 Dec 2026, 6:00 AM IST')
  })

  it('rejects dates that do not exist and bad times', () => {
    expect(() => istToUtc('2026-02-31', '10:00')).toThrow(/does not exist/)
    expect(() => istToUtc('2026-12-20', '24:00')).toThrow()
    expect(() => istToUtc('20-12-2026', '10:00')).toThrow()
  })

  it('builds the caption exactly as posted', () => {
    expect(fullCaption('Fresh drop ', ['#saree', 'handloom'])).toBe('Fresh drop\n\n#saree #handloom')
    expect(fullCaption('', ['x'])).toBe('#x')
  })
})

describe('outbound hosts', () => {
  it('only allows https calls to the posting providers', () => {
    expect(() => checkHost('https://api.buffer.com')).not.toThrow()
    expect(() => checkHost('https://graph.facebook.com/v26.0/me')).not.toThrow()
    expect(() => checkHost('http://api.buffer.com')).toThrow()
    expect(() => checkHost('https://evil.example.com/x')).toThrow()
    expect(() => checkHost('https://store.example.com/u', ['store.example.com'])).not.toThrow()
  })
})

// ---------- adapters ----------

describe('Buffer adapter', () => {
  const channel: ScheduleRequest['channel'] = { channelId: 'ch_ig', platform: 'instagram', handle: 'brand' }

  it('connects to the first organization and lists channels', async () => {
    const { f, calls } = fakeFetch((c) => {
      const q = gqlQuery(c)
      if (q.includes('organizations')) return json({ data: { account: { organizations: [{ id: 'org1', name: 'Weave' }] } } })
      return json({ data: { channels: [{ id: 'ch_ig', name: 'brand', displayName: 'Brand', service: 'instagram', isQueuePaused: false }, { id: 'ch_x', service: 'twitter', isQueuePaused: true }] } })
    })
    const p = createBufferProvider({ fetch: f, sleep: noSleep })
    const conn = await p.connect({ token: TOKEN })
    expect(conn).toEqual({ label: 'Buffer · Weave', orgId: 'org1' })
    const chans = await p.listChannels({ token: TOKEN, orgId: 'org1' })
    expect(chans).toEqual([
      { channelId: 'ch_ig', platform: 'instagram', handle: 'brand', displayName: 'Brand', usable: true },
      { channelId: 'ch_x', platform: 'twitter', handle: null, displayName: null, usable: false }
    ])
    expect(calls.every((c) => c.url === 'https://api.buffer.com' && c.headers.Authorization === `Bearer ${TOKEN}`)).toBe(true)
    expect(gqlQuery(calls[1])).toContain('organizationId: "org1"')
  })

  it('uploads with tus, waits for the asset and creates a custom-scheduled post', async () => {
    const { file } = tempVideo()
    let assetChecks = 0
    const { f, calls } = fakeFetch((c) => {
      if (c.url === 'https://uploads.buffer.com/uploads') return json({ id: 'asset1', status: 'processing' }, 201)
      const q = gqlQuery(c)
      if (q.includes('assets(')) {
        assetChecks++
        return json({ data: { assets: { edges: [{ node: { id: 'asset1', status: assetChecks > 1 ? 'ready' : 'processing' } }] } } })
      }
      if (q.includes('createPost')) return json({ data: { createPost: { post: { id: 'post9', text: 'x' } } } })
      return json({}, 500)
    })
    const p = createBufferProvider({ fetch: f, sleep: noSleep })
    const r = await p.schedulePost({ token: TOKEN, orgId: 'org1' }, req(file, channel))
    expect(r).toEqual({ providerPostId: 'post9', status: 'scheduled', providerStatus: 'scheduled' })
    const up = calls[0]
    expect(up.method).toBe('POST')
    expect(up.headers['Tus-Resumable']).toBe('1.0.0')
    expect(up.headers['Content-Type']).toBe('application/offset+octet-stream')
    expect(up.headers['Upload-Length']).toBe('2048')
    expect(up.headers['Upload-Metadata']).toBe(
      `filename ${Buffer.from('reel-v1.mp4').toString('base64')},organizationId ${Buffer.from('org1').toString('base64')}`
    )
    expect(assetChecks).toBe(2)
    const create = gqlQuery(calls.at(-1)!)
    expect(create).toContain('mode: customScheduled')
    expect(create).toContain('dueAt: "2026-12-20T13:30:00.000Z"')
    expect(create).toContain('channelId: "ch_ig"')
    expect(create).toContain('video: { id: "asset1" }')
    // The caption is escaped as a JSON string, so quotes and new lines cannot break the query.
    expect(create).toContain('text: "New drop\\n\\n#saree"')
  })

  it('refuses files over 100 MB before any network call', async () => {
    const { file } = tempVideo()
    const { f, calls } = fakeFetch(() => json({}))
    const p = createBufferProvider({ fetch: f, sleep: noSleep })
    await expect(p.schedulePost({ token: TOKEN, orgId: 'org1' }, req(file, channel, { sizeBytes: BUFFER_MAX_UPLOAD + 1 }))).rejects.toThrow(/100 MB/)
    expect(calls).toHaveLength(0)
  })

  it('marks an unauthorised key for reconnecting and reads post status and numbers', async () => {
    const bad = fakeFetch(() => json({ errors: [{ message: 'Invalid token', extensions: { code: 'UNAUTHENTICATED' } }] }))
    const err = await createBufferProvider({ fetch: bad.f }).connect({ token: TOKEN }).catch((e) => e)
    expect(err).toBeInstanceOf(PostingError)
    expect((err as PostingError).reconnect).toBe(true)

    const { f } = fakeFetch((c) => {
      const q = gqlQuery(c)
      if (q.includes('metrics')) return json({ data: { post: { metrics: [{ name: 'Views', value: 120 }, { name: 'Likes', value: null }], metricsUpdatedAt: '2026-12-21T10:00:00Z' } } })
      return json({ data: { post: { id: 'post9', status: 'sent', sentAt: '2026-12-20T13:30:05Z', externalLink: 'https://instagram.com/p/abc', error: null } } })
    })
    const p = createBufferProvider({ fetch: f })
    const ref = { providerPostId: 'post9', channelId: 'ch_ig', platform: 'instagram' }
    expect(await p.getPostStatus({ token: TOKEN }, ref)).toMatchObject({ status: 'published', publishedUrl: 'https://instagram.com/p/abc' })
    expect(await p.getPostMetrics({ token: TOKEN }, ref)).toEqual({ metrics: [{ name: 'Views', value: 120 }], updatedAt: '2026-12-21T10:00:00Z' })
    expect(p.cancelPost).toBeUndefined()
  })
})

describe('Zernio adapter', () => {
  const channel: ScheduleRequest['channel'] = { channelId: 'acc1', platform: 'instagram', handle: 'brand' }

  it('uploads through the given address, retries completion and posts with an IST offset', async () => {
    const { file } = tempVideo()
    let completes = 0
    const { f, calls } = fakeFetch((c) => {
      if (c.url.endsWith('/media/uploads') && c.method === 'POST') return json({ id: 'up1', uploadUrl: 'https://store.zernio-cdn.example/up1?sig=abc' })
      if (c.url.startsWith('https://store.zernio-cdn.example/')) return new Response(null, { status: 200 })
      if (c.url.endsWith('/complete')) {
        completes++
        return completes === 1 ? json({ error: 'not found' }, 404) : json({ url: 'https://media.zernio.example/up1.mp4' })
      }
      if (c.url.endsWith('/posts')) return json({ post: { _id: 'zp1', status: 'scheduled' } }, 201)
      return json({}, 500)
    })
    const p = createZernioProvider({ fetch: f, sleep: noSleep })
    const r = await p.schedulePost({ token: TOKEN }, req(file, channel))
    expect(r).toEqual({ providerPostId: 'zp1', status: 'scheduled', providerStatus: 'scheduled' })
    expect(calls[0].headers['Idempotency-Key']).toBe('11111111-1111-4111-8111-111111111111-upload')
    const put = calls[1]
    expect(put.method).toBe('PUT')
    expect(put.headers.Authorization).toBeUndefined()
    expect(completes).toBe(2)
    const postCall = calls.at(-1)!
    expect(postCall.headers['Idempotency-Key']).toBe('11111111-1111-4111-8111-111111111111')
    expect(JSON.parse(String(postCall.body))).toEqual({
      content: 'New drop\n\n#saree',
      mediaItems: [{ type: 'video', url: 'https://media.zernio.example/up1.mp4' }],
      platforms: [{ platform: 'instagram', accountId: 'acc1', platformOptions: { shareToFeed: true } }],
      scheduledFor: '2026-12-20T19:00:00+05:30',
      timezone: 'Asia/Kolkata'
    })
  })

  it('maps reconnect errors, reads status per account and cancels with DELETE', async () => {
    const bad = fakeFetch(() => json({ error: 'Account needs reconnecting', code: 'reconnect_required' }, 400))
    const err = (await createZernioProvider({ fetch: bad.f }).connect({ token: TOKEN }).catch((e) => e)) as PostingError
    expect(err.reconnect).toBe(true)

    const { f, calls } = fakeFetch((c) => {
      if (c.method === 'DELETE') return json({ ok: true })
      return json({ post: { status: 'partial', platforms: [{ accountId: 'acc1', status: 'published', platformPostUrl: 'https://instagram.com/reel/x', publishedAt: '2026-12-20T13:30:09Z' }] } })
    })
    const p = createZernioProvider({ fetch: f })
    const ref = { providerPostId: 'zp1', channelId: 'acc1', platform: 'instagram' }
    expect(await p.getPostStatus({ token: TOKEN }, ref)).toMatchObject({ status: 'published', publishedUrl: 'https://instagram.com/reel/x' })
    await p.cancelPost!({ token: TOKEN }, ref)
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://api.zernio.com/v2/posts/zp1' })
  })
})

describe('Meta adapter', () => {
  const version = () => 'v26.0'

  it('lists Pages and their Instagram accounts', async () => {
    const { f } = fakeFetch((c) => {
      if (c.url.includes('/me/accounts')) return json({ data: [{ id: 'page1', name: 'Weave House', access_token: 'PAGE_TOKEN_0123456789abcdef' }] })
      if (c.url.includes('/page1?')) return json({ id: 'page1', instagram_business_account: { id: 'ig1' } })
      if (c.url.includes('/ig1?')) return json({ id: 'ig1', username: 'weavehouse' })
      return json({ error: { message: 'nope' } }, 400)
    })
    const p = createMetaProvider({ fetch: f, version })
    expect(p.schedulesAhead).toBe(false)
    expect(await p.listChannels({ token: TOKEN })).toEqual([
      { channelId: 'page1', platform: 'facebook', handle: null, displayName: 'Weave House', usable: true },
      { channelId: 'ig1', platform: 'instagram', handle: 'weavehouse', displayName: '@weavehouse', usable: true }
    ])
  })

  it('publishes an Instagram Reel: container, rupload, status, media_publish', async () => {
    const { file } = tempVideo()
    let status = 0
    const { f, calls } = fakeFetch((c) => {
      if (c.url.endsWith('/ig1/media')) return json({ id: 'cont1', uri: 'https://rupload.facebook.com/ig-api-upload/v26.0/cont1' })
      if (c.url.startsWith('https://rupload.facebook.com/')) return json({ success: true })
      if (c.url.includes('/cont1?')) return json({ status_code: ++status < 2 ? 'IN_PROGRESS' : 'FINISHED' })
      if (c.url.endsWith('/ig1/media_publish')) return json({ id: 'media77' })
      return json({ error: { message: 'unexpected' } }, 400)
    })
    const p = createMetaProvider({ fetch: f, sleep: noSleep, version, pollMs: 1 })
    const r = await p.schedulePost({ token: TOKEN }, req(file, { channelId: 'ig1', platform: 'instagram', handle: 'weavehouse' }))
    expect(r).toEqual({ providerPostId: 'media77', status: 'published', providerStatus: 'published' })
    const create = new URLSearchParams(String(calls[0].body))
    expect(create.get('media_type')).toBe('REELS')
    expect(create.get('upload_type')).toBe('resumable')
    expect(create.get('caption')).toBe('New drop\n\n#saree')
    const up = calls[1]
    expect(up.headers.Authorization).toBe(`OAuth ${TOKEN}`)
    expect(up.headers.offset).toBe('0')
    expect(up.headers.file_size).toBe('2048')
    expect(new URLSearchParams(String(calls.at(-1)!.body)).get('creation_id')).toBe('cont1')
  })

  it('publishes a Page Reel with the Page token and the upload address Meta returns', async () => {
    const { file } = tempVideo()
    const { f, calls } = fakeFetch((c) => {
      if (c.url.includes('/me/accounts')) return json({ data: [{ id: 'page1', access_token: 'PAGE_TOKEN_0123456789abcdef' }] })
      if (c.url.endsWith('/page1/video_reels')) {
        const phase = new URLSearchParams(String(c.body)).get('upload_phase')
        return phase === 'start' ? json({ video_id: 'vid1', upload_url: 'https://rupload.facebook.com/video-upload/v26.0/vid1' }) : json({ success: true })
      }
      if (c.url.startsWith('https://rupload.facebook.com/')) return json({ success: true })
      return json({ error: { message: 'unexpected' } }, 400)
    })
    const p = createMetaProvider({ fetch: f, version })
    const r = await p.schedulePost({ token: TOKEN }, req(file, { channelId: 'page1', platform: 'facebook', handle: null }))
    expect(r.providerPostId).toBe('vid1')
    expect(calls[2].headers.Authorization).toBe('OAuth PAGE_TOKEN_0123456789abcdef')
    const fin = new URLSearchParams(String(calls[3].body))
    expect(fin.get('upload_phase')).toBe('finish')
    expect(fin.get('video_state')).toBe('PUBLISHED')
    expect(fin.get('access_token')).toBe('PAGE_TOKEN_0123456789abcdef')
  })

  it('does not build a Page Reel upload address when Meta gives none, and maps token errors', async () => {
    const { file } = tempVideo()
    const { f } = fakeFetch((c) => {
      if (c.url.includes('/me/accounts')) return json({ data: [{ id: 'page1', access_token: 'PAGE_TOKEN_0123456789abcdef' }] })
      return json({ video_id: 'vid1' })
    })
    await expect(
      createMetaProvider({ fetch: f, version }).schedulePost({ token: TOKEN }, req(file, { channelId: 'page1', platform: 'facebook', handle: null }))
    ).rejects.toThrow(/upload address/)

    const expired = fakeFetch(() => json({ error: { message: 'Session has expired', code: 190 } }, 400))
    const err = (await createMetaProvider({ fetch: expired.f, version }).connect({ token: TOKEN }).catch((e) => e)) as PostingError
    expect(err.reconnect).toBe(true)
    const perm = fakeFetch(() => json({ error: { message: '(#10) Application does not have permission', code: 10 } }, 400))
    await expect(createMetaProvider({ fetch: perm.f, version }).connect({ token: TOKEN })).rejects.toThrow(/permission is missing/)
  })
})

describe('manual export', () => {
  it('writes the MP4, caption.txt and schedule.txt into a folder', async () => {
    const { root, file } = tempVideo()
    const p = createManualProvider(join(root, 'exports'))
    const r = await p.schedulePost({ token: '' }, req(file, { channelId: 'manual', platform: 'any', handle: null }, {
      meta: { client: 'Weave House', title: 'Diwali reel', videoVersion: 3, destination: 'Post by hand' }
    }))
    expect(r.status).toBe('scheduled')
    expect(r.providerStatus).toBe('exported')
    const dir = r.exportPath!
    expect(dir.startsWith(join(root, 'exports', 'weave-house'))).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(['caption.txt', 'schedule.txt', 'video-v3.mp4'])
    expect(readFileSync(join(dir, 'caption.txt'), 'utf8').trim()).toBe('New drop\n\n#saree')
    const sched = readFileSync(join(dir, 'schedule.txt'), 'utf8')
    expect(sched).toContain('20 Dec 2026, 7:00 PM IST')
    expect(sched).toContain('2026-12-20T19:00:00+05:30')
    expect(readFileSync(join(dir, 'video-v3.mp4')).byteLength).toBe(2048)
  })
})

// ---------- database gate ----------

function approvedCard(db: Database.Database, root: string, s: ReturnType<typeof postingStack>, file?: string, clientId?: string) {
  const client = clientId ? s.clients.get(clientId)! : s.clients.create({ name: 'Weave House' })
  const item = s.content.create({ clientId: client.id, title: 'Diwali reel' })
  s.content.move({ id: item.id, status: 'video_review', index: 0 })
  s.content.approve({ id: item.id, approvedBy: 'Pranjal' })
  const video = approvedVideo(db, item.id, file ?? join(root, 'renders', 'reel-v1.mp4'))
  return { client, item: s.content.get(item.id)!, video }
}

describe('posting gate in the database', () => {
  const ts = '2026-12-17T00:00:00.000Z'
  const insert = (db: Database.Database, itemId: string, videoId: string | null, status = 'scheduled') =>
    db
      .prepare(`INSERT INTO posts (id, content_item_id, video_id, provider, status, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, ?, ?)`)
      .run(crypto.randomUUID(), itemId, videoId, status, ts, ts)

  it('needs an approved video of the same card', () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root)
    const a = approvedCard(db, root, s)
    const b = approvedCard(db, root, s)
    expect(() => insert(db, a.item.id, null)).toThrow(/APPROVAL_REQUIRED/)
    expect(() => insert(db, a.item.id, b.video)).toThrow(/APPROVAL_REQUIRED/)
    expect(() => insert(db, a.item.id, a.video)).not.toThrow()
    // A draft row needs no approval; moving it to scheduled does.
    insert(db, a.item.id, null, 'draft')
    expect(() => db.prepare(`UPDATE posts SET status='scheduled' WHERE video_id IS NULL`).run()).toThrow(/APPROVAL_REQUIRED/)
  })

  it('freezes the video, caption and destination once scheduled', () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root)
    const a = approvedCard(db, root, s)
    insert(db, a.item.id, a.video)
    expect(() => db.prepare(`UPDATE posts SET caption='changed'`).run()).toThrow()
    expect(() => db.prepare(`UPDATE posts SET provider='buffer'`).run()).toThrow()
    expect(() => db.prepare(`UPDATE posts SET status='cancelled'`).run()).not.toThrow()
  })
})

// ---------- service ----------

const NOW = new Date('2026-12-17T06:30:00.000Z') // 17 Dec 2026, 12:00 PM IST
const schedule = (itemId: string, extra: Record<string, unknown> = {}) => ({
  contentItemId: itemId,
  destination: { kind: 'manual' },
  date: '2026-12-20',
  time: '19:00',
  caption: 'Diwali drop',
  hashtags: ['saree'],
  approvedBy: 'Pranjal',
  confirm: true,
  ...extra
})

function bufferFetch() {
  return fakeFetch((c) => {
    if (c.url === 'https://uploads.buffer.com/uploads') return json({ id: 'asset1', status: 'ready' }, 201)
    const q = gqlQuery(c)
    if (q.includes('organizations')) return json({ data: { account: { organizations: [{ id: 'org1', name: 'Weave' }] } } })
    if (q.includes('channels(')) return json({ data: { channels: [{ id: 'ch_ig', name: 'weave', service: 'instagram', isQueuePaused: false }] } })
    if (q.includes('createPost')) return json({ data: { createPost: { post: { id: 'bp1' } } } })
    if (q.includes('post(input')) return json({ data: { post: { id: 'bp1', status: 'sent', sentAt: '2026-12-20T13:30:04Z', externalLink: 'https://instagram.com/p/z', error: null } } })
    return json({}, 500)
  })
}

describe('posting service', () => {
  it('refuses cards that are not approved and needs the confirm click', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { now: () => NOW })
    const client = s.clients.create({ name: 'C' })
    const item = s.content.create({ clientId: client.id, title: 'Draft reel' })
    expect(s.service.context(item.id)).toMatchObject({ canSchedule: false, reason: expect.stringMatching(/Approve the card/) })
    await expect(s.service.schedule(schedule(item.id))).rejects.toThrow(/Only approved content/)
    const a = approvedCard(db, root, s)
    await expect(s.service.schedule({ ...schedule(a.item.id), confirm: false })).rejects.toThrow()
    await expect(s.service.schedule({ ...schedule(a.item.id), approvedBy: '' })).rejects.toThrow()
  })

  it('exports a manual post, moves the card to Scheduled and marks it posted by hand', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { now: () => NOW })
    const a = approvedCard(db, root, s)
    const ctx = s.service.context(a.item.id)
    expect(ctx).toMatchObject({ canSchedule: true, approvedVideo: { id: a.video, version: 1 } })
    const post = await s.service.schedule(schedule(a.item.id))
    expect(post).toMatchObject({ status: 'scheduled', provider: 'manual', providerStatus: 'exported', scheduledAt: '2026-12-20T13:30:00.000Z', scheduledBy: 'Pranjal' })
    expect(readdirSync(post.exportPath!)).toContain('caption.txt')
    expect(s.content.get(a.item.id)!.status).toBe('scheduled')
    s.service.showExport(post.id)
    expect(s.shown).toEqual([post.exportPath])
    expect(() => s.service.markPosted(post.id, 'http://insecure.example')).toThrow()
    const done = s.service.markPosted(post.id, 'https://instagram.com/p/abc')
    expect(done).toMatchObject({ status: 'published', publishedUrl: 'https://instagram.com/p/abc' })
    expect(s.content.get(a.item.id)!.status).toBe('published')
  })

  it('refuses times in the past or too soon for the provider, and files outside the renders folder', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { now: () => NOW })
    const a = approvedCard(db, root, s)
    await expect(s.service.schedule(schedule(a.item.id, { date: '2026-12-17', time: '11:00' }))).rejects.toThrow(/has not passed/)
    await expect(s.service.schedule(schedule(a.item.id, { date: '2028-01-01' }))).rejects.toThrow(/12 months/)
    const outside = join(root, 'elsewhere.mp4')
    writeFileSync(outside, 'x')
    const b = approvedCard(db, root, s, outside)
    expect(s.service.context(b.item.id).canSchedule).toBe(false)
    await expect(s.service.schedule(schedule(b.item.id))).rejects.toThrow(/renders folder/)
  })

  it('connects Buffer with the key in the keychain only, schedules, refreshes and needs a Buffer-side delete to cancel', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const { f, calls } = bufferFetch()
    const s = postingStack(db, root, { buffer: f, now: () => NOW })
    const a = approvedCard(db, root, s)
    const conn = await s.service.connect({ clientId: a.client.id, provider: 'buffer', token: TOKEN })
    expect(conn).toMatchObject({ provider: 'buffer', label: 'Buffer · Weave', orgId: 'org1' })
    expect(conn.accounts).toHaveLength(1)
    expect(s.keychain.getRef(postingRef(conn.id))).toBe(TOKEN)
    // The key is nowhere in the database.
    const everything = JSON.stringify(db.prepare('SELECT * FROM posting_connections').all()) + JSON.stringify(db.prepare('SELECT * FROM connected_accounts').all())
    expect(everything).not.toContain(TOKEN)

    const account = conn.accounts[0]
    await expect(s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: account.id }, date: '2026-12-17', time: '12:02' }))).rejects.toThrow(/5 minutes/)
    const post = await s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: account.id } }))
    expect(post).toMatchObject({ status: 'scheduled', provider: 'buffer', providerPostId: 'bp1', platform: 'instagram' })
    expect(calls.some((c) => c.url === 'https://uploads.buffer.com/uploads')).toBe(true)
    expect(JSON.stringify(db.prepare('SELECT * FROM posts').all())).not.toContain(TOKEN)

    expect(() => s.service.removeConnection(conn.id)).toThrow(/Cancel them first/)
    await expect(s.service.cancel(post.id)).rejects.toThrow(/Delete this post in Buffer first/)

    const refreshed = await s.service.refresh(post.id)
    expect(refreshed).toMatchObject({ status: 'published', publishedUrl: 'https://instagram.com/p/z' })
    expect(s.content.get(a.item.id)!.status).toBe('published')
    s.service.removeConnection(conn.id)
    expect(s.keychain.getRef(postingRef(conn.id))).toBeNull()
  })

  it('cancels a Buffer post once deleted there and puts the card back to Approved', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { buffer: bufferFetch().f, now: () => NOW })
    const a = approvedCard(db, root, s)
    const conn = await s.service.connect({ clientId: a.client.id, provider: 'buffer', token: TOKEN })
    const post = await s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: conn.accounts[0].id } }))
    expect((await s.service.cancel(post.id, true)).status).toBe('cancelled')
    expect(s.content.get(a.item.id)!.status).toBe('approved')
  })

  it('records a provider failure on the post without leaving the card stuck', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const { f } = fakeFetch((c) => {
      if (c.url === 'https://uploads.buffer.com/uploads') return json({ message: 'Asset scope missing' }, 403)
      const q = gqlQuery(c)
      if (q.includes('organizations')) return json({ data: { account: { organizations: [{ id: 'org1' }] } } })
      return json({ data: { channels: [{ id: 'ch_ig', service: 'instagram' }] } })
    })
    const s = postingStack(db, root, { buffer: f, now: () => NOW })
    const a = approvedCard(db, root, s)
    const conn = await s.service.connect({ clientId: a.client.id, provider: 'buffer', token: TOKEN })
    const post = await s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: conn.accounts[0].id } }))
    expect(post.status).toBe('failed')
    expect(post.error).toMatch(/Asset scope missing/)
    expect(s.content.get(a.item.id)!.status).toBe('approved')
  })

  it('refuses an account that belongs to another client or is switched off', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { buffer: bufferFetch().f, now: () => NOW })
    const a = approvedCard(db, root, s)
    const b = approvedCard(db, root, s)
    const conn = await s.service.connect({ clientId: b.client.id, provider: 'buffer', token: TOKEN })
    const acc = conn.accounts[0]
    await expect(s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: acc.id } }))).rejects.toThrow(/another client/)
    s.service.setAccountEnabled(acc.id, false)
    await expect(s.service.schedule(schedule(b.item.id, { destination: { kind: 'account', accountId: acc.id } }))).rejects.toThrow(/switched off/)
  })

  it('holds Meta posts until due, publishes once, and fails ones the app missed', async () => {
    const db = memDb()
    const { root } = tempVideo()
    let clock = NOW
    let publishes = 0
    const { f } = fakeFetch((c) => {
      if (c.url.includes('/me/accounts')) return json({ data: [{ id: 'page1', name: 'Weave', access_token: 'PAGE_TOKEN_0123456789abcdef' }] })
      if (c.url.includes('/page1?')) return json({ id: 'page1', instagram_business_account: { id: 'ig1' } })
      if (c.url.includes('/ig1?')) return json({ username: 'weave' })
      if (c.url.endsWith('/ig1/media')) return json({ id: 'cont1', uri: 'https://rupload.facebook.com/ig-api-upload/v26.0/cont1' })
      if (c.url.startsWith('https://rupload.facebook.com/')) return json({ success: true })
      if (c.url.includes('/cont1?')) return json({ status_code: 'FINISHED' })
      if (c.url.endsWith('/ig1/media_publish')) {
        publishes++
        return json({ id: `media${publishes}` })
      }
      return json({ error: { message: 'unexpected' } }, 400)
    })
    const s = postingStack(db, root, { meta: f, now: () => clock })
    const a = approvedCard(db, root, s)
    const conn = await s.service.connect({ clientId: a.client.id, provider: 'meta', token: TOKEN })
    const ig = conn.accounts.find((x) => x.platform === 'instagram')!
    const post = await s.service.schedule(schedule(a.item.id, { destination: { kind: 'account', accountId: ig.id }, date: '2026-12-17', time: '12:30' }))
    expect(post).toMatchObject({ status: 'scheduled', providerStatus: 'waiting' })
    expect(publishes).toBe(0)

    expect(await s.service.tick()).toMatchObject({ published: 0 })
    clock = new Date('2026-12-17T07:00:30.000Z') // 12:30:30 PM IST
    const [one, two] = await Promise.all([s.service.tick(), s.service.tick()])
    expect(one.published + two.published).toBe(1)
    expect(publishes).toBe(1)
    expect(s.service.get(post.id)).toMatchObject({ status: 'published', providerPostId: 'media1' })
    expect(await s.service.tick()).toMatchObject({ published: 0 })
    expect(publishes).toBe(1)

    // A second card, due while the app was closed for more than six hours.
    const b = approvedCard(db, root, s, undefined, a.client.id)
    const late = await s.service.schedule(schedule(b.item.id, { destination: { kind: 'account', accountId: ig.id }, date: '2026-12-17', time: '13:00' }))
    clock = new Date('2026-12-17T14:00:00.000Z')
    expect(await s.service.tick()).toMatchObject({ failed: 1 })
    expect(s.service.get(late.id)).toMatchObject({ status: 'failed', providerStatus: 'missed' })
    expect(publishes).toBe(1)
    expect(s.content.get(b.item.id)!.status).toBe('approved')
  })

  it('marks posts that were mid-send at shutdown as failed instead of resending', async () => {
    const db = memDb()
    const { root } = tempVideo()
    const s = postingStack(db, root, { now: () => NOW })
    const a = approvedCard(db, root, s)
    const post = await s.service.schedule(schedule(a.item.id))
    db.prepare(`UPDATE posts SET provider_status='sending' WHERE id=?`).run(post.id)
    expect(s.service.recoverInterrupted()).toBe(1)
    expect(s.service.get(post.id)).toMatchObject({ status: 'failed', providerStatus: 'interrupted' })
  })
})

describe('posting IPC', () => {
  it('validates input and returns errors as results', async () => {
    const db = memDb()
    const dir = mkdtempSync(join(tmpdir(), 'yta-ipc6-'))
    const crm = crmDeps(db, join(dir, 'media'))
    const h = createHandlers({
      clients: createClientsRepo(db),
      settings: createSettingsRepo(db),
      keychain: createKeychain(memoryBackend()),
      logger: createLogger(),
      info: () => ({ version: 't', platform: 'linux', dataDir: dir }),
      testKey: async () => ({ valid: true, message: '' }),
      ...crm.deps
    })
    const client = createClientsRepo(db).create({ name: 'Weave House' })
    expect(await h[CHANNELS.postingConnections](client.id)).toEqual({ ok: true, data: [] })
    expect(await h[CHANNELS.postingConnect]({ clientId: client.id, provider: 'buffer', token: 'has spaces in it' })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.postingConnect]({ clientId: client.id, provider: 'buffer', token: TOKEN })).toMatchObject({ ok: false, error: expect.stringMatching(/Could not reach api.buffer.com/) })
    expect(await h[CHANNELS.postingSchedule]({ contentItemId: crypto.randomUUID() })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.postingList](client.id)).toEqual({ ok: true, data: [] })
  })
})
