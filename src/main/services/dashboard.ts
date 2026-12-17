import { randomBytes, scryptSync } from 'node:crypto'
import { inviteSchema, type DashboardStatus, type InviteInput, type InviteResult } from '@shared/dashboard'
import type { Settings } from '@shared/schemas'
import type { PipelineRun } from '@shared/runs'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { DashboardRepo } from '../db/repos/dashboard'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { Logger } from '../logger'
import type { WeekService } from './week'

/** Same format the dashboard checks: scrypt$N$r$p$salt$hash. The password itself never leaves this laptop. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 })
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`
}

/** A readable temporary password: 14 letters and digits without look-alikes. */
export function tempPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(14)
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

export type Uploader = (videoId: string, filePath: string, token: string) => Promise<string>

export interface DashboardServiceDeps {
  repo: DashboardRepo
  clients: ClientsRepo
  content: ContentRepo
  scripts: ScriptsRepo
  videos: VideosRepo
  week: Pick<WeekService, 'overview'>
  startRun: (input: { clientId: string; prompt: string; count: number; source: 'client' }) => PipelineRun
  settings: () => Settings
  secret: (name: 'dashboard_sync_token' | 'blob_token') => string | null
  transaction: <T>(fn: () => T) => T
  fetch: typeof fetch
  /** Uploads a rendered video for the client to preview and returns its https address. */
  upload?: Uploader
  logger: Logger
  now?: () => Date
}

interface PulledDecision {
  draftId: string
  clientId: string
  contentItemId: string
  kind: 'script' | 'video'
  decision: 'approved' | 'changes'
  decidedBy: string
  decidedAt: string
  comment: string | null
}
interface PulledBrief {
  id: string
  clientId: string
  userName: string
  prompt: string
  count: number
  createdAt: string
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * Keeps the client dashboard in step with this app. Each sync pushes the clients that have
 * logins, their logins and the drafts waiting for review, then pulls the clients' decisions and
 * briefs. A client's script decision goes through the same approval gate as one made here. A
 * client's video approval is only recorded: posts are still scheduled only from This week.
 */
export function createDashboardService(d: DashboardServiceDeps) {
  const now = d.now ?? (() => new Date())
  let lastSyncAt: string | null = null
  let lastError: string | null = null
  let last: DashboardStatus['last'] = null
  let running: Promise<DashboardStatus> | null = null

  function config() {
    const url = d.settings().dashboardUrl.replace(/\/+$/, '')
    const token = d.secret('dashboard_sync_token')
    return { url, token }
  }

  async function call(path: string, init: { method: 'GET' | 'POST'; body?: unknown }, url: string, token: string) {
    const res = await d.fetch(`${url}/api/${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(60_000)
    })
    let data: Record<string, unknown> = {}
    try {
      data = (await res.json()) as Record<string, unknown>
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const why = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`
      throw new Error(res.status === 401 ? 'The dashboard refused the sync token. Check it matches SYNC_TOKEN on Vercel.' : `Dashboard: ${why}`)
    }
    return data
  }

  const by = (name: string) => `${name.slice(0, 60)} (client)`

  /** The drafts waiting for review for one client, as the dashboard stores them. */
  async function draftsFor(clientId: string, blobToken: string | null) {
    const ov = d.week.overview(clientId)
    const out: unknown[] = []
    for (const s of ov.scripts) {
      if (d.repo.hasDecision(s.scriptId)) continue
      const v = d.scripts.get(s.scriptId)
      if (!v) continue
      out.push({
        id: v.id,
        clientId,
        contentItemId: s.contentItemId,
        kind: 'script',
        title: s.title,
        hook: v.body.hook,
        cta: v.body.cta,
        caption: v.body.caption,
        hashtags: v.body.hashtags,
        beats: v.body.beats.map((b) => ({ onScreenText: b.onScreenText, voiceover: b.voiceover })),
        durationS: v.body.durationS,
        videoUrl: null,
        slot: null
      })
    }
    const slots = [...ov.slots]
    for (const vid of ov.videos) {
      const slot = slots.shift()
      if (d.repo.hasDecision(vid.videoId)) continue
      const script = d.scripts.list(vid.contentItemId).find((x) => x.status === 'approved')
      let videoUrl = d.repo.uploadUrl(vid.videoId)
      const file = d.videos.get(vid.videoId)?.filePath
      if (!videoUrl && blobToken && d.upload && file) {
        try {
          videoUrl = await d.upload(vid.videoId, file, blobToken)
          if (!/^https:\/\//.test(videoUrl)) throw new Error('The upload did not return an https address.')
          d.repo.saveUpload(vid.videoId, videoUrl)
        } catch (err) {
          videoUrl = null
          d.logger.warn('dashboard video upload failed', vid.videoId, message(err))
        }
      }
      out.push({
        id: vid.videoId,
        clientId,
        contentItemId: vid.contentItemId,
        kind: 'video',
        title: vid.title,
        hook: script?.body.hook ?? '',
        cta: script?.body.cta ?? '',
        caption: vid.caption,
        hashtags: vid.hashtags,
        beats: script ? script.body.beats.map((b) => ({ onScreenText: b.onScreenText, voiceover: b.voiceover })) : [],
        durationS: vid.durationS ?? null,
        videoUrl,
        slot: slot ? `${slot.date} ${slot.time}` : null
      })
    }
    return out
  }

  /** Applies one decision from the dashboard and says what happened, in plain words. */
  function apply(x: PulledDecision): string {
    const name = by(x.decidedBy)
    if (x.kind === 'script') {
      const s = d.scripts.get(x.draftId)
      if (!s) return 'The script version is gone, so nothing changed.'
      if (s.status !== 'in_review') return 'The script was no longer in review, so nothing changed.'
      if (x.decision === 'approved') {
        d.scripts.approve(s.id, name, x.comment ?? 'Approved on the client dashboard')
        return 'Script approved. The card moved to Editing.'
      }
      d.scripts.requestChanges(s.id, name, x.comment ?? 'Changes asked on the client dashboard')
      return 'Changes asked. The card moved back to Scripting.'
    }
    const card = d.content.get(x.contentItemId)
    const v = card ? d.videos.inReview(card.id) : undefined
    if (!card || card.status !== 'video_review' || !v || v.id !== x.draftId) return 'The video was no longer in review, so nothing changed.'
    if (x.decision === 'approved') return 'Client approved the video. Confirm the post on This week.'
    d.transaction(() => {
      d.content.requestChanges({ id: card.id, approvedBy: name, comments: x.comment ?? 'Changes asked on the client dashboard' })
      d.videos.recordDecision(v.id, 'changes_requested', name, x.comment)
    })
    return 'Changes asked on the video. The card moved back to Editing.'
  }

  async function syncOnce(): Promise<DashboardStatus> {
    const { url, token } = config()
    if (!url || !token) throw new Error('Add the dashboard address and its sync token in Settings first.')
    const blobToken = d.secret('blob_token')
    try {
      // Push: clients with logins, logins, drafts and brief status.
      const logins = d.repo.loginsForSync()
      const removed = d.repo.removedIds()
      const clientIds = [...new Set(logins.map((l) => l.clientId))]
      const clients = clientIds.map((id) => d.clients.get(id)).filter((c) => c !== undefined).map((c) => ({ id: c.id, name: c.name }))
      const drafts: unknown[] = []
      for (const c of clients) drafts.push(...(await draftsFor(c.id, blobToken)))
      const briefUpdates = d.repo.briefUpdates()
      await call(
        'sync/push',
        {
          method: 'POST',
          body: {
            clients,
            users: logins.map((l) => ({ id: l.id, clientId: l.clientId, email: l.email, name: l.name, passwordHash: l.passwordHash ?? undefined })),
            removeUserIds: removed,
            drafts,
            briefUpdates
          }
        },
        url,
        token
      )
      d.repo.markSynced(logins.filter((l) => l.passwordHash).map((l) => l.id), removed)
      d.repo.markBriefsReported(briefUpdates)

      // Pull: decisions and new briefs. Each is stored here before it is acknowledged.
      const pulled = await call('sync/pull', { method: 'GET' }, url, token)
      const decisions = (Array.isArray(pulled.decisions) ? pulled.decisions : []) as PulledDecision[]
      const ack: string[] = []
      let applied = 0
      for (const x of decisions) {
        if (!d.clients.get(x.clientId)) {
          ack.push(x.draftId)
          continue
        }
        if (d.repo.hasDecision(x.draftId)) {
          ack.push(x.draftId)
          continue
        }
        let outcome: string
        try {
          outcome = apply(x)
          applied++
        } catch (err) {
          outcome = `Could not apply: ${message(err)}`
          d.logger.warn('dashboard decision not applied', x.draftId, message(err))
        }
        d.repo.addDecision({ ...x, comment: x.comment ?? null }, outcome)
        ack.push(x.draftId)
      }
      let newBriefs = 0
      for (const b of (Array.isArray(pulled.briefs) ? pulled.briefs : []) as PulledBrief[]) {
        if (d.repo.addBrief({ id: b.id, clientId: b.clientId, byName: b.userName, prompt: b.prompt, count: b.count, createdAt: b.createdAt })) newBriefs++
      }
      if (ack.length) await call('sync/ack', { method: 'POST', body: { decisionIds: ack } }, url, token)

      lastSyncAt = now().toISOString()
      lastError = null
      last = { drafts: drafts.length, decisions: applied, briefs: newBriefs }
      d.logger.info('dashboard sync', `drafts ${drafts.length}, decisions ${applied}, briefs ${newBriefs}`)
      return status()
    } catch (err) {
      lastError = message(err)
      d.logger.warn('dashboard sync failed', lastError)
      throw err
    }
  }

  function status(): DashboardStatus {
    const { url, token } = config()
    return {
      configured: Boolean(url && token),
      url,
      hasToken: Boolean(token),
      hasBlobToken: Boolean(d.secret('blob_token')),
      lastSyncAt,
      lastError,
      last
    }
  }

  return {
    status,
    /** One sync at a time; a second call while one runs waits for it. */
    sync(): Promise<DashboardStatus> {
      if (!running) running = syncOnce().finally(() => (running = null))
      return running
    },
    /** For the timer: syncs only when set up, and never throws. */
    async tick(): Promise<void> {
      if (!status().configured) return
      try {
        await this.sync()
      } catch {
        /* recorded in lastError */
      }
    },
    invite(input: InviteInput): InviteResult {
      const i = inviteSchema.parse(input)
      if (!d.clients.get(i.clientId)) throw new Error('Client not found')
      const pw = tempPassword()
      const login = d.repo.addLogin({ clientId: i.clientId, email: i.email, name: i.name, passwordHash: hashPassword(pw) })
      return { login, tempPassword: pw }
    },
    resetPassword(loginId: string): InviteResult {
      const pw = tempPassword()
      return { login: d.repo.resetLogin(loginId, hashPassword(pw)), tempPassword: pw }
    },
    removeLogin(loginId: string): void {
      d.repo.removeLogin(loginId)
    },
    logins: (clientId: string) => d.repo.logins(clientId),
    briefs: (clientId: string) => d.repo.briefs(clientId),
    decisions: (clientId: string) => d.repo.decisions(clientId),
    videoApprovals: (clientId: string) => d.repo.videoApprovals(clientId),
    /** Starts a pipeline run from a client's brief. Only on a press here. */
    startBrief(briefId: string): PipelineRun {
      const b = d.repo.getBrief(briefId)
      if (!b) throw new Error('Brief not found')
      if (b.status !== 'new') throw new Error('This brief was already handled.')
      const run = d.startRun({ clientId: b.clientId, prompt: b.prompt, count: b.count, source: 'client' })
      d.repo.setBriefStatus(b.id, 'started', run.id)
      return run
    },
    dismissBrief(briefId: string) {
      const b = d.repo.getBrief(briefId)
      if (!b) throw new Error('Brief not found')
      if (b.status !== 'new') throw new Error('This brief was already handled.')
      return d.repo.setBriefStatus(b.id, 'dismissed')
    }
  }
}
export type DashboardService = ReturnType<typeof createDashboardService>
