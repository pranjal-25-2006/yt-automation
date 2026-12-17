import { randomUUID } from 'node:crypto'
import { hashPassword, newToken, sameSecret, sha256, verifyPassword } from './password.js'
import type { BriefStatus, DashUser, DraftInput, Store } from './types.js'

export const SESSION_COOKIE = 'yta_session'
const SESSION_DAYS = 30
const MAX_FAILED = 8
const FAILED_WINDOW_MS = 15 * 60_000
const MAX_BODY = 2_000_000

export interface AppDeps {
  store: Store
  /** The secret the desktop app sends to sync. At least 32 characters. */
  syncToken: string | undefined
  now?: () => Date
  /** False only in local tests over http. */
  secureCookies?: boolean
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

function str(v: unknown, name: string, max: number, min = 0): string {
  if (typeof v !== 'string') throw new HttpError(400, `${name} is missing`)
  const s = v.trim()
  if (s.length < min) throw new HttpError(400, min <= 1 ? `${name} is missing` : `${name} is too short`)
  if (s.length > max) throw new HttpError(400, `${name} is too long`)
  return s
}
function uuid(v: unknown, name: string): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, `${name} is not valid`)
  return v.toLowerCase()
}
function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${name} must be ${min} to ${max}`)
  return v
}
const optStr = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const httpsUrl = (v: unknown) => (typeof v === 'string' && /^https:\/\/[^\s]{4,1500}$/.test(v) ? v : null)

async function readJson(req: Request): Promise<Record<string, unknown>> {
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) throw new HttpError(415, 'Send JSON')
  const text = await req.text()
  if (text.length > MAX_BODY) throw new HttpError(413, 'Request too large')
  try {
    const v = JSON.parse(text || '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error()
    return v as Record<string, unknown>
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return undefined
}

function parseDraft(v: unknown, clientIds: Set<string>): DraftInput {
  const d = (v ?? {}) as Record<string, unknown>
  const clientId = uuid(d.clientId, 'clientId')
  if (!clientIds.has(clientId)) throw new HttpError(400, 'A draft belongs to a client not in this sync')
  if (d.kind !== 'script' && d.kind !== 'video') throw new HttpError(400, 'kind is not valid')
  const beats = Array.isArray(d.beats) ? d.beats.slice(0, 12) : []
  const hashtags = Array.isArray(d.hashtags) ? d.hashtags.filter((h): h is string => typeof h === 'string').slice(0, 30).map((h) => h.slice(0, 100)) : []
  return {
    id: uuid(d.id, 'id'),
    clientId,
    contentItemId: uuid(d.contentItemId, 'contentItemId'),
    kind: d.kind,
    title: str(d.title, 'title', 300, 1),
    hook: optStr(d.hook, 300) ?? '',
    cta: optStr(d.cta, 300) ?? '',
    caption: optStr(d.caption, 2200) ?? '',
    hashtags,
    beats: beats.map((b) => {
      const x = (b ?? {}) as Record<string, unknown>
      return { onScreenText: optStr(x.onScreenText, 300) ?? '', voiceover: optStr(x.voiceover, 1000) ?? '' }
    }),
    durationS: typeof d.durationS === 'number' && Number.isFinite(d.durationS) ? Math.round(d.durationS) : null,
    videoUrl: httpsUrl(d.videoUrl),
    slot: typeof d.slot === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d.slot) ? d.slot : null
  }
}

const publicUser = (u: DashUser, clientName: string | undefined) => ({ id: u.id, name: u.name, email: u.email, clientId: u.clientId, clientName: clientName ?? '' })

/**
 * The dashboard's API as one fetch handler: client pages under /api/..., and /api/sync/... for
 * the desktop app. Works the same on Vercel and in tests.
 */
export function createApp(d: AppDeps) {
  const now = () => (d.now ? d.now() : new Date())
  const secure = d.secureCookies ?? true

  function sessionCookie(token: string, maxAge: number) {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
  }

  async function currentUser(req: Request): Promise<DashUser> {
    const token = cookie(req, SESSION_COOKIE)
    if (!token) throw new HttpError(401, 'Please log in')
    const u = await d.store.sessionUser(sha256(token), now().toISOString())
    if (!u) throw new HttpError(401, 'Please log in again')
    return u
  }

  function requireSync(req: Request) {
    if (!d.syncToken || d.syncToken.length < 32) throw new HttpError(503, 'SYNC_TOKEN is not set on the server (32 characters or more).')
    const h = req.headers.get('authorization') ?? ''
    const token = h.startsWith('Bearer ') ? h.slice(7) : ''
    if (!token || !sameSecret(token, d.syncToken)) throw new HttpError(401, 'Wrong sync token')
  }

  async function route(req: Request, path: string): Promise<Response> {
    const m = req.method
    await d.store.init()

    // ---- client logins ----
    if (path === 'login' && m === 'POST') {
      const b = await readJson(req)
      const email = str(b.email, 'Email', 254, 3).toLowerCase()
      const password = str(b.password, 'Password', 200, 1)
      const since = new Date(now().getTime() - FAILED_WINDOW_MS).toISOString()
      if ((await d.store.failedLogins(email, since)) >= MAX_FAILED) throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.')
      const u = await d.store.userByEmail(email)
      if (!u || !verifyPassword(password, u.passwordHash)) {
        await d.store.recordFailedLogin(email, now().toISOString())
        throw new HttpError(401, 'Wrong email or password')
      }
      await d.store.clearFailedLogins(email)
      const token = newToken()
      await d.store.createSession(sha256(token), u.id, new Date(now().getTime() + SESSION_DAYS * 86_400_000).toISOString())
      return json({ user: publicUser(u, await d.store.clientName(u.clientId)) }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86_400) })
    }
    if (path === 'logout' && m === 'POST') {
      const token = cookie(req, SESSION_COOKIE)
      if (token) await d.store.deleteSession(sha256(token))
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) })
    }
    if (path === 'me' && m === 'GET') {
      const u = await currentUser(req)
      return json({ user: publicUser(u, await d.store.clientName(u.clientId)) })
    }
    if (path === 'password' && m === 'POST') {
      const u = await currentUser(req)
      const b = await readJson(req)
      const current = str(b.current, 'Current password', 200, 1)
      const next = str(b.next, 'New password', 200, 10)
      if (!verifyPassword(current, u.passwordHash)) throw new HttpError(400, 'Current password is wrong')
      await d.store.setPassword(u.id, hashPassword(next))
      await d.store.deleteSessionsOf(u.id)
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) })
    }

    // ---- drafts and briefs for the logged-in client ----
    if (path === 'drafts' && m === 'GET') {
      const u = await currentUser(req)
      return json({ drafts: await d.store.listDrafts(u.clientId) })
    }
    const decideMatch = /^drafts\/([0-9a-f-]{36})\/decision$/i.exec(path)
    if (decideMatch && m === 'POST') {
      const u = await currentUser(req)
      const b = await readJson(req)
      if (b.decision !== 'approved' && b.decision !== 'changes') throw new HttpError(400, 'decision must be approved or changes')
      const comment = optStr(b.comment, 2000)
      if (b.decision === 'changes' && !comment) throw new HttpError(400, 'Say what to change')
      const draft = await d.store.decide(uuid(decideMatch[1], 'draft'), u.clientId, u.name, b.decision, comment, now().toISOString())
      if (!draft) throw new HttpError(409, 'This draft was already decided or is no longer waiting')
      return json({ draft })
    }
    if (path === 'briefs' && m === 'GET') {
      const u = await currentUser(req)
      return json({ briefs: await d.store.listBriefs(u.clientId) })
    }
    if (path === 'briefs' && m === 'POST') {
      const u = await currentUser(req)
      const b = await readJson(req)
      const brief = await d.store.createBrief({
        id: randomUUID(),
        clientId: u.clientId,
        userId: u.id,
        userName: u.name,
        prompt: str(b.prompt, 'Your brief', 2000, 3),
        count: int(b.count ?? 1, 'How many videos', 1, 10),
        createdAt: now().toISOString()
      })
      return json({ brief }, 201)
    }

    // ---- desktop app sync ----
    if (path === 'sync/push' && m === 'POST') {
      requireSync(req)
      const b = await readJson(req)
      const clients = (Array.isArray(b.clients) ? b.clients : []).slice(0, 200).map((c) => {
        const x = (c ?? {}) as Record<string, unknown>
        return { id: uuid(x.id, 'client id'), name: str(x.name, 'client name', 200, 1) }
      })
      await d.store.upsertClients(clients)
      const ids = new Set(clients.map((c) => c.id))
      for (const raw of (Array.isArray(b.users) ? b.users : []).slice(0, 500)) {
        const x = (raw ?? {}) as Record<string, unknown>
        const clientId = uuid(x.clientId, 'user client')
        if (!ids.has(clientId)) throw new HttpError(400, 'A login belongs to a client not in this sync')
        const email = str(x.email, 'email', 254, 3).toLowerCase()
        if (!EMAIL.test(email)) throw new HttpError(400, 'email is not valid')
        const passwordHash = typeof x.passwordHash === 'string' && x.passwordHash.startsWith('scrypt$') ? x.passwordHash : null
        await d.store.upsertUser({ id: uuid(x.id, 'user id'), clientId, email, name: str(x.name, 'name', 120, 1), passwordHash })
      }
      for (const rid of (Array.isArray(b.removeUserIds) ? b.removeUserIds : []).slice(0, 500)) await d.store.removeUser(uuid(rid, 'user id'))
      const drafts = (Array.isArray(b.drafts) ? b.drafts : []).slice(0, 500).map((x) => parseDraft(x, ids))
      await d.store.replaceWaitingDrafts([...ids], drafts, now().toISOString())
      for (const raw of (Array.isArray(b.briefUpdates) ? b.briefUpdates : []).slice(0, 200)) {
        const x = (raw ?? {}) as Record<string, unknown>
        const status = x.status as BriefStatus
        if (!['received', 'started', 'declined'].includes(status)) throw new HttpError(400, 'brief status is not valid')
        await d.store.setBriefStatus(uuid(x.id, 'brief id'), status, optStr(x.note, 500))
      }
      return json({ ok: true, clients: clients.length, drafts: drafts.length })
    }
    if (path === 'sync/pull' && m === 'GET') {
      requireSync(req)
      return json({ decisions: await d.store.undeliveredDecisions(), briefs: await d.store.newBriefs() })
    }
    if (path === 'sync/ack' && m === 'POST') {
      requireSync(req)
      const b = await readJson(req)
      const ids = (Array.isArray(b.decisionIds) ? b.decisionIds : []).slice(0, 1000).map((x) => uuid(x, 'decision id'))
      await d.store.markDecisionsDelivered(ids)
      return json({ ok: true })
    }
    if (path === 'health' && m === 'GET') return json({ ok: true, syncConfigured: Boolean(d.syncToken && d.syncToken.length >= 32) })

    throw new HttpError(404, 'Not found')
  }

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const path = (url.searchParams.get('route') ?? url.pathname.replace(/^\/api\/?/, '')).replace(/^\/+|\/+$/g, '')
    try {
      return await route(req, path)
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status)
      console.error('dashboard error', path, err)
      return json({ error: 'Something went wrong' }, 500)
    }
  }
}
