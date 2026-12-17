import pg from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp, SESSION_COOKIE } from '../src/app.js'
import { hashPassword, verifyPassword } from '../src/password.js'
import { createPgStore } from '../src/store-pg.js'

// Runs against a real Postgres: TEST_DATABASE_URL=postgres://user:pass@localhost/db npm test
const DB = process.env.TEST_DATABASE_URL
const SYNC = 'sync-token-0123456789abcdefghijklmnopqrstuvwxyz'
const BASE = 'http://localhost/api/'
const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const USER = '33333333-3333-4333-8333-333333333333'
const CARD = '44444444-4444-4444-8444-444444444444'
const SCRIPT = '55555555-5555-4555-8555-555555555555'
const VIDEO = '66666666-6666-4666-8666-666666666666'

describe.skipIf(!DB)('client dashboard API', () => {
  const store = createPgStore(DB ?? 'postgres://x@localhost/x')
  let clock = new Date('2026-12-17T05:00:00Z')
  const app = createApp({ store, syncToken: SYNC, now: () => clock, secureCookies: false })

  const call = (path: string, init: { method?: string; body?: unknown; cookie?: string; token?: string } = {}) =>
    app(
      new Request(BASE + path, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {})
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
      })
    )
  const sync = (body: unknown) => call('sync/push', { body, token: SYNC })
  const draft = (over: Record<string, unknown> = {}) => ({
    id: SCRIPT,
    clientId: CLIENT,
    contentItemId: CARD,
    kind: 'script',
    title: 'Shoot cost',
    hook: 'Ek shoot ka kharcha?',
    cta: 'Comment ADS',
    caption: 'Caption',
    hashtags: ['surat'],
    beats: [{ onScreenText: 'One', voiceover: 'Pehla shot' }],
    durationS: 25,
    videoUrl: null,
    slot: null,
    ...over
  })
  async function login(email = 'owner@brand.in', password = 'first-password-1') {
    const r = await call('login', { body: { email, password } })
    const set = r.headers.get('set-cookie') ?? ''
    return { r, cookie: set.split(';')[0]! }
  }

  beforeEach(async () => {
    const c = new pg.Client({ connectionString: DB })
    await c.connect()
    await c.query('DROP TABLE IF EXISTS briefs, drafts, failed_logins, sessions, users, clients CASCADE')
    await c.end()
    // A fresh store runs the schema again.
    const fresh = createPgStore(DB!)
    await fresh.init()
    await fresh.close()
    clock = new Date('2026-12-17T05:00:00Z')
    await sync({
      clients: [
        { id: CLIENT, name: 'Wedding Surat' },
        { id: OTHER, name: 'Other brand' }
      ],
      users: [{ id: USER, clientId: CLIENT, email: 'Owner@Brand.in', name: 'Asha', passwordHash: hashPassword('first-password-1') }]
    })
  })
  afterAll(async () => {
    await store.close()
  })

  it('hashes passwords the same way the desktop app checks them', () => {
    const h = hashPassword('secret-pass')
    expect(h.startsWith('scrypt$16384$8$1$')).toBe(true)
    expect(verifyPassword('secret-pass', h)).toBe(true)
    expect(verifyPassword('wrong', h)).toBe(false)
    expect(verifyPassword('x', 'plain')).toBe(false)
  })

  it('logs a client in with a session cookie and keeps them out without one', async () => {
    expect((await call('me')).status).toBe(401)
    const bad = await login('owner@brand.in', 'nope')
    expect(bad.r.status).toBe(401)
    const { r, cookie } = await login()
    expect(r.status).toBe(200)
    expect(r.headers.get('set-cookie')).toContain('HttpOnly')
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
    const me = await (await call('me', { cookie })).json()
    expect(me.user).toEqual({ id: USER, name: 'Asha', email: 'owner@brand.in', clientId: CLIENT, clientName: 'Wedding Surat' })

    await call('logout', { method: 'POST', body: {}, cookie })
    expect((await call('me', { cookie })).status).toBe(401)
  })

  it('locks a login after repeated wrong passwords', async () => {
    for (let i = 0; i < 8; i++) await login('owner@brand.in', `wrong-${i}`)
    expect((await login()).r.status).toBe(429)
    clock = new Date(clock.getTime() + 16 * 60_000)
    expect((await login()).r.status).toBe(200)
  })

  it('refuses sync without the right token', async () => {
    expect((await call('sync/pull')).status).toBe(401)
    expect((await call('sync/pull', { token: 'wrong-token' })).status).toBe(401)
    expect((await call('sync/pull', { token: SYNC })).status).toBe(200)
  })

  it('shows the client only its own drafts and records its decisions for the app', async () => {
    await sync({
      clients: [
        { id: CLIENT, name: 'Wedding Surat' },
        { id: OTHER, name: 'Other brand' }
      ],
      drafts: [
        draft(),
        draft({ id: VIDEO, kind: 'video', videoUrl: 'https://blob.example.com/v.mp4', slot: '2026-12-18 19:00' }),
        draft({ id: '77777777-7777-4777-8777-777777777777', clientId: OTHER, title: 'Not yours' })
      ]
    })
    const { cookie } = await login()
    const list = (await (await call('drafts', { cookie })).json()).drafts
    expect(list.map((x: { title: string }) => x.title).sort()).toEqual(['Shoot cost', 'Shoot cost'])
    expect(list.find((x: { kind: string }) => x.kind === 'video').videoUrl).toBe('https://blob.example.com/v.mp4')

    expect((await call(`drafts/77777777-7777-4777-8777-777777777777/decision`, { cookie, body: { decision: 'approved' } })).status).toBe(409)
    expect((await call(`drafts/${SCRIPT}/decision`, { cookie, body: { decision: 'changes' } })).status).toBe(400)
    const ok = await call(`drafts/${SCRIPT}/decision`, { cookie, body: { decision: 'changes', comment: 'Shorter hook please' } })
    expect(ok.status).toBe(200)
    expect((await call(`drafts/${SCRIPT}/decision`, { cookie, body: { decision: 'approved' } })).status).toBe(409)
    await call(`drafts/${VIDEO}/decision`, { cookie, body: { decision: 'approved' } })

    const pulled = await (await call('sync/pull', { token: SYNC })).json()
    expect(pulled.decisions.map((x: { draftId: string; decision: string; decidedBy: string; comment: string | null }) => [x.draftId, x.decision, x.decidedBy, x.comment])).toEqual([
      [SCRIPT, 'changes', 'Asha', 'Shorter hook please'],
      [VIDEO, 'approved', 'Asha', null]
    ])
    await call('sync/ack', { token: SYNC, body: { decisionIds: [SCRIPT, VIDEO] } })
    expect((await (await call('sync/pull', { token: SYNC })).json()).decisions).toEqual([])

    // A later sync without these drafts keeps the decided ones as history, and drops waiting ones.
    await sync({ clients: [{ id: CLIENT, name: 'Wedding Surat' }], drafts: [] })
    const after = (await (await call('drafts', { cookie })).json()).drafts
    expect(after.map((x: { status: string }) => x.status).sort()).toEqual(['approved', 'changes'])
  })

  it('takes briefs from the client and lets the app pick them up', async () => {
    const { cookie } = await login()
    expect((await call('briefs', { cookie, body: { prompt: 'x' } })).status).toBe(400)
    const r = await call('briefs', { cookie, body: { prompt: 'Two reels on our new pastel lehengas, 2D animation style', count: 2 } })
    expect(r.status).toBe(201)
    const { brief } = await r.json()
    const pulled = await (await call('sync/pull', { token: SYNC })).json()
    expect(pulled.briefs).toMatchObject([{ id: brief.id, clientId: CLIENT, userName: 'Asha', count: 2 }])
    await sync({ clients: [{ id: CLIENT, name: 'Wedding Surat' }], briefUpdates: [{ id: brief.id, status: 'received' }] })
    expect((await (await call('sync/pull', { token: SYNC })).json()).briefs).toEqual([])
    const mine = (await (await call('briefs', { cookie })).json()).briefs
    expect(mine[0].status).toBe('received')
  })

  it('lets a client change their password, which logs every session out', async () => {
    const { cookie } = await login()
    expect((await call('password', { cookie, body: { current: 'wrong', next: 'a-new-password-2' } })).status).toBe(400)
    expect((await call('password', { cookie, body: { current: 'first-password-1', next: 'short' } })).status).toBe(400)
    expect((await call('password', { cookie, body: { current: 'first-password-1', next: 'a-new-password-2' } })).status).toBe(200)
    expect((await call('me', { cookie })).status).toBe(401)
    expect((await login()).r.status).toBe(401)
    expect((await login('owner@brand.in', 'a-new-password-2')).r.status).toBe(200)
  })

  it('removes a login when the app removes it', async () => {
    const { cookie } = await login()
    await sync({ clients: [{ id: CLIENT, name: 'Wedding Surat' }], removeUserIds: [USER] })
    expect((await call('me', { cookie })).status).toBe(401)
  })
})
