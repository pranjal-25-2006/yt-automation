import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { scryptSync, timingSafeEqual } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLogger } from '../src/main/logger'
import { createWeekService } from '../src/main/services/week'
import { createDashboardRepo } from '../src/main/db/repos/dashboard'
import { createDashboardService, hashPassword } from '../src/main/services/dashboard'
import type { ScriptBody } from '../src/shared/ai'
import { memDb, postingStack } from './helpers'

const TOKEN = 'x'.repeat(40)
const URL_ = 'https://dash.example.com'

const body = (hook: string): ScriptBody => ({
  hook,
  hookVariants: [hook, `${hook} 2`, `${hook} 3`],
  beats: [
    { onScreenText: 'One', voiceover: 'Pehla shot.', visual: 'Store front' },
    { onScreenText: 'Two', voiceover: 'Doosra shot.', visual: 'Close-up' }
  ],
  cta: 'DM karein.',
  caption: `Caption for ${hook}`,
  hashtags: ['surat'],
  durationS: 25
})

/** Checks a hash the way the dashboard does. */
function verify(password: string, stored: string) {
  const [, n, r, p, salt, hash] = stored.split('$')
  const want = Buffer.from(hash!, 'base64')
  const got = scryptSync(password, Buffer.from(salt!, 'base64'), want.length, { N: Number(n), r: Number(r), p: Number(p) })
  return timingSafeEqual(got, want)
}

/** A stand-in for the dashboard's sync API that records what the app sent. */
function fakeDashboard() {
  const pushes: Array<Record<string, any>> = []
  const acks: string[][] = []
  const state = { decisions: [] as any[], briefs: [] as any[], token: TOKEN }
  const fetchFn = (async (input: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).authorization
    if (auth !== `Bearer ${state.token}`) return new Response(JSON.stringify({ error: 'Wrong sync token' }), { status: 401 })
    const path = input.replace(`${URL_}/api/`, '')
    if (path === 'sync/push') {
      pushes.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true })
    }
    if (path === 'sync/pull') return Response.json({ decisions: state.decisions, briefs: state.briefs })
    if (path === 'sync/ack') {
      const ids = JSON.parse(String(init.body)).decisionIds as string[]
      acks.push(ids)
      state.decisions = state.decisions.filter((x) => !ids.includes(x.draftId))
      return Response.json({ ok: true })
    }
    return new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  return { pushes, acks, state, fetch: fetchFn }
}

function setup(opts: { url?: string; token?: string | null; blob?: string | null } = {}) {
  const db = memDb()
  const root = mkdtempSync(join(tmpdir(), 'yta-dash-'))
  mkdirSync(join(root, 'renders'), { recursive: true })
  const now = () => new Date('2026-12-17T05:00:00Z')
  const s = postingStack(db, root, { now })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish' })
  const other = s.clients.create({ name: 'No logins', language: 'en' })
  const week = createWeekService({
    content: s.content,
    scripts: s.scripts,
    videos: s.videos,
    posting: s.service,
    styles: {
      get: () => ({ destination: { kind: 'manual' } }) as never,
      slots: () => [
        { date: '2026-12-18', time: '19:00' },
        { date: '2026-12-21', time: '19:00' }
      ]
    },
    transaction: (fn) => db.transaction(fn)(),
    logger: createLogger()
  })
  const fake = fakeDashboard()
  const uploads: string[] = []
  const started: any[] = []
  const repo = createDashboardRepo(db)
  const dash = createDashboardService({
    repo,
    clients: s.clients,
    content: s.content,
    scripts: s.scripts,
    videos: s.videos,
    week,
    startRun: (input) => {
      started.push(input)
      return { id: '99999999-9999-4999-8999-999999999999', ...input } as never
    },
    settings: () => ({ dashboardUrl: opts.url ?? URL_ }) as never,
    secret: (name) => (name === 'dashboard_sync_token' ? (opts.token === undefined ? TOKEN : opts.token) : opts.blob === undefined ? 'blob-token' : opts.blob),
    transaction: (fn) => db.transaction(fn)(),
    fetch: fake.fetch,
    upload: async (videoId) => {
      uploads.push(videoId)
      return `https://blob.example.com/previews/${videoId}-abc.mp4`
    },
    logger: createLogger(),
    now
  })

  function scriptCard(title: string, clientId = client.id) {
    const card = s.content.create({ clientId, title, format: 'reel' })
    const v = s.scripts.addVersion({ contentItemId: card.id, language: 'hinglish', durationTargetS: 25, source: 'edited', body: body(title) })
    s.scripts.sendForReview(v.id)
    return { card, scriptId: v.id }
  }
  function videoCard(title: string, clientId = client.id) {
    const { card, scriptId } = scriptCard(title, clientId)
    s.scripts.approve(scriptId, 'Pranjal')
    const v = s.videos.create(card.id, 'text-explainer', '9:16', {})
    s.videos.setRendering(v.id, 'job')
    const file = join(root, 'renders', `${card.id}.mp4`)
    writeFileSync(file, Buffer.alloc(2048, 7))
    s.videos.setReady(v.id, file, 25, 2048)
    s.videos.sendForReview(v.id)
    return { card, videoId: v.id }
  }
  const decision = (x: { draftId: string; contentItemId: string; kind: 'script' | 'video'; decision: 'approved' | 'changes'; comment?: string | null }) => ({
    clientId: client.id,
    decidedBy: 'Riya',
    decidedAt: '2026-12-17T06:00:00.000Z',
    comment: null,
    ...x
  })
  return { db, s, client, other, dash, repo, fake, uploads, started, scriptCard, videoCard, decision }
}

describe('client dashboard sync', () => {
  it('invites a login with a one-time password and sends only its hash, once', async () => {
    const t = setup()
    const r = t.dash.invite({ clientId: t.client.id, email: ' Riya@Example.com ', name: 'Riya' })
    expect(r.login).toMatchObject({ email: 'riya@example.com', pending: true })
    expect(r.tempPassword).toMatch(/^[A-Za-z0-9]{14}$/)
    expect(() => t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Again' })).toThrow(/already has a login/)

    await t.dash.sync()
    const users = t.fake.pushes[0]!.users
    expect(users).toHaveLength(1)
    expect(JSON.stringify(t.fake.pushes[0])).not.toContain(r.tempPassword)
    expect(verify(r.tempPassword, users[0].passwordHash)).toBe(true)
    expect(t.dash.logins(t.client.id)[0]!.pending).toBe(false)

    await t.dash.sync()
    expect(t.fake.pushes[1]!.users[0].passwordHash).toBeUndefined()
    expect(hashPassword('a')).toMatch(/^scrypt\$16384\$8\$1\$/)
  })

  it('pushes only clients with logins, their drafts with slots, and uploads each video once', async () => {
    const t = setup()
    t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    const a = t.scriptCard('Script A')
    const b = t.videoCard('Video B')
    t.scriptCard('Other client script', t.other.id)
    const st = await t.dash.sync()
    const push = t.fake.pushes[0]!
    expect(push.clients).toEqual([{ id: t.client.id, name: 'Wedding Surat' }])
    expect(push.drafts.map((d: any) => [d.kind, d.id, d.title])).toEqual([
      ['script', a.scriptId, 'Script A'],
      ['video', b.videoId, 'Video B']
    ])
    expect(push.drafts[0]).toMatchObject({ hook: 'Script A', beats: [{ onScreenText: 'One', voiceover: 'Pehla shot.' }, { onScreenText: 'Two', voiceover: 'Doosra shot.' }] })
    expect(push.drafts[1]).toMatchObject({ slot: '2026-12-18 19:00', videoUrl: `https://blob.example.com/previews/${b.videoId}-abc.mp4`, caption: 'Caption for Video B' })
    expect(st).toMatchObject({ configured: true, lastError: null, last: { drafts: 2 } })

    await t.dash.sync()
    expect(t.uploads).toEqual([b.videoId])
    expect(t.fake.pushes[1]!.drafts[1].videoUrl).toContain(b.videoId)
  })

  it('works without a video host: videos go up with no preview', async () => {
    const t = setup({ blob: null })
    t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    t.videoCard('Video B')
    await t.dash.sync()
    expect(t.uploads).toEqual([])
    expect(t.fake.pushes[0]!.drafts[0].videoUrl).toBeNull()
  })

  it('applies script decisions through the approval gate and only records a video approval', async () => {
    const t = setup()
    t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    const a = t.scriptCard('Approve me')
    const b = t.scriptCard('Change me')
    const c = t.videoCard('Video ok')
    const v = t.videoCard('Video change')
    t.fake.state.decisions = [
      t.decision({ draftId: a.scriptId, contentItemId: a.card.id, kind: 'script', decision: 'approved' }),
      t.decision({ draftId: b.scriptId, contentItemId: b.card.id, kind: 'script', decision: 'changes', comment: 'Shorter hook' }),
      t.decision({ draftId: c.videoId, contentItemId: c.card.id, kind: 'video', decision: 'approved' }),
      t.decision({ draftId: v.videoId, contentItemId: v.card.id, kind: 'video', decision: 'changes', comment: 'Brighter colours' })
    ]
    await t.dash.sync()

    expect(t.s.scripts.get(a.scriptId)!.status).toBe('approved')
    expect(t.s.scripts.approvals(a.scriptId)[0]).toMatchObject({ decision: 'approved', approvedBy: 'Riya (client)' })
    expect(t.s.content.get(a.card.id)!.status).toBe('editing')
    expect(t.s.scripts.get(b.scriptId)!.status).toBe('rejected')
    expect(t.s.scripts.approvals(b.scriptId)[0]).toMatchObject({ decision: 'changes_requested', comments: 'Shorter hook' })
    expect(t.s.content.get(b.card.id)!.status).toBe('scripting')
    // A client's video approval never approves or schedules the card.
    expect(t.s.content.get(c.card.id)!.status).toBe('video_review')
    expect(t.s.videos.get(c.videoId)!.status).not.toBe('approved')
    expect(Object.keys(t.dash.videoApprovals(t.client.id))).toEqual([c.videoId])
    expect(t.s.content.get(v.card.id)!.status).toBe('editing')
    expect(t.s.videos.get(v.videoId)!.status).toBe('rejected')

    expect(t.fake.acks).toHaveLength(1)
    expect(t.fake.acks[0]!.sort()).toEqual([a.scriptId, b.scriptId, c.videoId, v.videoId].sort())
    const outcomes = Object.fromEntries(t.dash.decisions(t.client.id).map((d) => [d.draftId, d.outcome]))
    expect(outcomes[c.videoId]).toMatch(/Confirm the post on This week/)

    // The client-approved video is not sent back as waiting.
    await t.dash.sync()
    expect(t.fake.pushes[1]!.drafts.map((d: any) => d.id)).not.toContain(c.videoId)
  })

  it('records a decision it cannot apply and still acknowledges it', async () => {
    const t = setup()
    t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    const a = t.scriptCard('Approved here first')
    t.s.scripts.approve(a.scriptId, 'Pranjal')
    t.fake.state.decisions = [t.decision({ draftId: a.scriptId, contentItemId: a.card.id, kind: 'script', decision: 'changes', comment: 'x' })]
    await t.dash.sync()
    expect(t.s.scripts.get(a.scriptId)!.status).toBe('approved')
    expect(t.dash.decisions(t.client.id)[0]!.outcome).toMatch(/no longer in review/)
    expect(t.fake.acks[0]).toEqual([a.scriptId])
  })

  it('brings briefs in, runs one only on a press, and reports the status back', async () => {
    const t = setup()
    t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    const ids = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
    t.fake.state.briefs = ids.map((id, i) => ({ id, clientId: t.client.id, userName: 'Riya', prompt: `Brief ${i}`, count: 2, createdAt: '2026-12-17T06:00:00.000Z' }))
    const st = await t.dash.sync()
    expect(st.last).toMatchObject({ briefs: 2 })
    expect(t.started).toEqual([])
    expect(t.dash.briefs(t.client.id).map((b) => b.status)).toEqual(['new', 'new'])

    t.dash.startBrief(ids[0]!)
    expect(t.started).toEqual([{ clientId: t.client.id, prompt: 'Brief 0', count: 2, source: 'client' }])
    expect(() => t.dash.startBrief(ids[0]!)).toThrow(/already handled/)
    t.dash.dismissBrief(ids[1]!)

    await t.dash.sync()
    const ups = Object.fromEntries(t.fake.pushes[1]!.briefUpdates.map((u: any) => [u.id, u.status]))
    expect(ups).toEqual({ [ids[0]!]: 'started', [ids[1]!]: 'declined' })
    await t.dash.sync()
    expect(t.fake.pushes[2]!.briefUpdates).toEqual([])
  })

  it('removes a login on the dashboard at the next sync', async () => {
    const t = setup()
    const r = t.dash.invite({ clientId: t.client.id, email: 'riya@example.com', name: 'Riya' })
    t.dash.invite({ clientId: t.client.id, email: 'owner@example.com', name: 'Owner' })
    await t.dash.sync()
    t.dash.removeLogin(r.login.id)
    await t.dash.sync()
    expect(t.fake.pushes[1]!.removeUserIds).toEqual([r.login.id])
    expect(t.fake.pushes[1]!.users.map((u: any) => u.email)).toEqual(['owner@example.com'])
    await t.dash.sync()
    expect(t.fake.pushes[2]!.removeUserIds).toEqual([])
  })

  it('says plainly when it is not set up or the token is wrong', async () => {
    await expect(setup({ url: '' }).dash.sync()).rejects.toThrow(/dashboard address/)
    const t = setup({ token: 'y'.repeat(40) })
    await expect(t.dash.sync()).rejects.toThrow(/refused the sync token/)
    expect(t.dash.status()).toMatchObject({ configured: true, lastError: expect.stringMatching(/sync token/), lastSyncAt: null })
    await t.dash.tick() // never throws
  })
})
