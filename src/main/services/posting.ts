import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { z } from 'zod'
import {
  connectionInputSchema,
  fullCaption,
  istLabel,
  istToUtc,
  POST_TIMEZONE,
  PROVIDER_LABELS,
  schedulePostSchema,
  type ConnectableProvider,
  type PostingAccount,
  type PostingConnection,
  type PostingContext,
  type PostMetricsResult,
  type PostRecord,
  type ProviderId
} from '@shared/posting'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { PostsRepo } from '../db/repos/posts'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { Logger } from '../logger'
import { registerSecret } from '../logger'
import { postingRef, type Keychain } from '../secrets/keychain'
import { PostingError, type PostingProvider, type ProviderCredential } from '../posting/types'
import { isInside } from './ref-files'

export interface PostingServiceDeps {
  posts: PostsRepo
  content: ContentRepo
  videos: VideosRepo
  scripts: ScriptsRepo
  clients: ClientsRepo
  keychain: Keychain
  logger: Logger
  providers: Record<ProviderId, PostingProvider>
  transaction: <T>(fn: () => T) => T
  /** Rendered videos live here; only files inside it can be posted. */
  rendersDir: string
  exportsDir: string
  now?: () => Date
  showInFolder?: (path: string) => void
}

/** A Meta post whose time passed while the app was closed is not posted later than this. */
export const MISSED_AFTER_MS = 6 * 60 * 60_000
const MIN_LEAD_MS: Record<ProviderId, number> = { manual: 0, meta: 60_000, buffer: 5 * 60_000, zernio: 5 * 60_000 }
const MAX_AHEAD_MS = 365 * 24 * 60 * 60_000

const uuid = z.string().uuid()

/**
 * Posting: connections, the schedule click, Meta's due-time publishing, status checks and cancels.
 * Only cards in Approved (or already posting) with an approved video can be scheduled, and the
 * database checks that again on every write.
 */
export function createPostingService(d: PostingServiceDeps) {
  const now = d.now ?? (() => new Date())
  let ticking = false

  function credFor(account: PostingAccount): { cred: ProviderCredential; conn: PostingConnection } {
    const conn = d.posts.connection(account.connectionId)
    if (!conn) throw new PostingError('This account has been disconnected. Connect it again.')
    const token = d.keychain.getRef(conn.keychainRef)
    if (!token) throw new PostingError(`The ${PROVIDER_LABELS[conn.provider]} key is missing from the keychain. Connect it again.`, false, true)
    registerSecret(token)
    return { cred: { token, orgId: conn.orgId }, conn }
  }

  function approvedVideo(contentItemId: string) {
    return d.videos.list(contentItemId).find((v) => v.status === 'approved')
  }

  function checkFile(path: string | null): { path: string; size: number } {
    if (!path || !isInside(d.rendersDir, path) || !existsSync(path)) {
      throw new PostingError('The approved video file is missing from the renders folder. Render and approve a new version.')
    }
    return { path, size: statSync(path).size }
  }

  function suggestion(contentItemId: string): { caption: string; hashtags: string[] } {
    const list = d.scripts.list(contentItemId)
    const s = list.find((x) => x.status === 'approved') ?? list[0]
    return s ? { caption: s.body.caption, hashtags: s.body.hashtags } : { caption: '', hashtags: [] }
  }

  function finishFailure(post: PostRecord, err: unknown): PostRecord {
    const msg = err instanceof Error ? err.message : 'Posting failed'
    const out = d.posts.update(post.id, { status: 'failed', providerStatus: 'error', error: msg })
    d.posts.syncItemStage(post.contentItemId)
    d.logger.warn('post failed', post.id, post.provider, msg)
    return out
  }

  async function publishMeta(postId: string): Promise<PostRecord> {
    const post = d.posts.mustGet(postId)
    if (!d.posts.claimForPublishing(postId)) return d.posts.mustGet(postId)
    try {
      if (!d.posts.stillApproved(postId)) throw new PostingError('The card or its video is no longer approved, so it was not posted.')
      const account = post.accountId ? d.posts.account(post.accountId) : undefined
      if (!account) throw new PostingError('The account for this post was removed.')
      const { cred } = credFor(account)
      const video = post.videoId ? d.videos.get(post.videoId) : undefined
      const file = checkFile(video?.filePath ?? null)
      const r = await d.providers.meta.schedulePost(cred, {
        postId,
        filePath: file.path,
        fileName: basename(file.path),
        sizeBytes: file.size,
        text: fullCaption(post.caption, post.hashtags),
        scheduledAt: post.scheduledAt ?? now().toISOString(),
        timezone: POST_TIMEZONE,
        channel: { channelId: account.channelId, platform: account.platform, handle: account.handle }
      })
      const out = d.posts.update(postId, {
        status: 'published',
        providerStatus: r.providerStatus,
        providerPostId: r.providerPostId,
        publishedUrl: r.publishedUrl ?? null,
        publishedAt: now().toISOString(),
        error: null
      })
      d.posts.syncItemStage(post.contentItemId)
      d.logger.info('post published', postId, 'meta', account.platform)
      return out
    } catch (err) {
      return finishFailure(post, err)
    }
  }

  return {
    // Connections
    connections(clientId: string): Array<PostingConnection & { accounts: PostingAccount[] }> {
      return d.posts.connections(uuid.parse(clientId)).map((c) => ({ ...c, accounts: d.posts.accountsOf(c.id) }))
    },

    /** Checks the key with the provider first, then stores it in the keychain and lists the channels. */
    async connect(input: unknown): Promise<PostingConnection & { accounts: PostingAccount[] }> {
      const c = connectionInputSchema.parse(input)
      if (!d.clients.get(c.clientId)) throw new Error('Client not found')
      registerSecret(c.token)
      const provider = d.providers[c.provider]
      const result = await provider.connect({ token: c.token })
      const channels = await provider.listChannels({ token: c.token, orgId: result.orgId })
      const id = randomUUID()
      const ref = postingRef(id)
      d.keychain.setRef(ref, c.token)
      try {
        const conn = d.transaction(() => {
          const created = d.posts.createConnection({ id, clientId: c.clientId, provider: c.provider, label: c.label || result.label, orgId: result.orgId, keychainRef: ref })
          d.posts.syncAccounts(id, c.clientId, c.provider, channels)
          return created
        })
        d.logger.info('posting connected', c.provider, id, `${channels.length} channels`)
        return { ...conn, accounts: d.posts.accountsOf(id) }
      } catch (err) {
        d.keychain.removeRef(ref)
        throw err
      }
    },

    async refreshChannels(connectionId: string): Promise<PostingAccount[]> {
      const conn = d.posts.connection(uuid.parse(connectionId))
      if (!conn) throw new Error('Connection not found')
      const token = d.keychain.getRef(conn.keychainRef)
      if (!token) throw new PostingError('The key is missing from the keychain. Remove this connection and connect again.')
      registerSecret(token)
      try {
        const channels = await d.providers[conn.provider].listChannels({ token, orgId: conn.orgId })
        d.posts.setConnectionCheck(conn.id, null)
        return d.posts.syncAccounts(conn.id, conn.clientId, conn.provider, channels)
      } catch (err) {
        d.posts.setConnectionCheck(conn.id, err instanceof Error ? err.message : 'Check failed')
        throw err
      }
    },

    removeConnection(connectionId: string): void {
      const conn = d.posts.connection(uuid.parse(connectionId))
      if (!conn) return
      const pending = d.posts.pendingOnConnection(conn.id)
      if (pending) throw new Error(`${pending} scheduled post${pending === 1 ? '' : 's'} still use this connection. Cancel them first.`)
      d.posts.removeConnection(conn.id)
      try {
        d.keychain.removeRef(conn.keychainRef)
      } catch (err) {
        d.logger.warn('keychain remove failed', conn.id, err instanceof Error ? err.message : '')
      }
      d.logger.info('posting disconnected', conn.provider, conn.id)
    },

    setAccountEnabled(accountId: string, enabled: boolean): PostingAccount {
      return d.posts.setAccountEnabled(uuid.parse(accountId), z.boolean().parse(enabled))
    },

    // Card
    context(contentItemId: string): PostingContext {
      const item = d.content.get(uuid.parse(contentItemId))
      if (!item) throw new Error('Content item not found')
      const video = approvedVideo(item.id)
      const s = suggestion(item.id)
      let reason: string | null = null
      if (!['approved', 'scheduled', 'published'].includes(item.status)) reason = 'Approve the card first. Only approved content can be scheduled.'
      else if (!video) reason = 'This card has no approved video version. Send a render for review and approve it.'
      else if (!video.filePath || !isInside(d.rendersDir, video.filePath) || !existsSync(video.filePath)) reason = 'The approved video file is missing from the renders folder. Render and approve a new version.'
      return {
        canSchedule: reason === null,
        reason,
        approvedVideo: video
          ? { id: video.id, version: video.version, fileName: video.fileName, durationS: video.durationS, sizeBytes: video.sizeBytes }
          : null,
        suggestedCaption: s.caption,
        suggestedHashtags: s.hashtags,
        accounts: d.posts.accounts(item.clientId).filter((a) => a.enabled),
        posts: d.posts.listForItem(item.id)
      }
    },

    /** The explicit "Schedule post" click from the confirmation dialog. */
    async schedule(input: unknown): Promise<PostRecord> {
      const s = schedulePostSchema.parse(input)
      const item = d.content.get(s.contentItemId)
      if (!item) throw new Error('Content item not found')
      if (!['approved', 'scheduled', 'published'].includes(item.status)) {
        throw new PostingError('Only approved content can be scheduled. Approve the card first.')
      }
      const video = approvedVideo(item.id)
      if (!video) throw new PostingError('This card has no approved video version.')
      const file = checkFile(video.filePath)

      let provider: ProviderId = 'manual'
      let account: PostingAccount | undefined
      if (s.destination.kind === 'account') {
        account = d.posts.account(s.destination.accountId)
        if (!account || account.clientId !== item.clientId) throw new Error('That account belongs to another client')
        if (!account.enabled) throw new PostingError('That account is switched off or needs reconnecting at the provider.')
        provider = account.provider
      }

      const scheduledAt = istToUtc(s.date, s.time)
      const lead = new Date(scheduledAt).getTime() - now().getTime()
      if (lead < MIN_LEAD_MS[provider] - 30_000) {
        throw new PostingError(provider === 'manual' ? 'Pick a time that has not passed.' : `Pick a time at least ${MIN_LEAD_MS[provider] / 60_000} minutes from now.`)
      }
      if (lead > MAX_AHEAD_MS) throw new PostingError('Pick a time within the next 12 months.')

      const p = d.providers[provider]
      // The insert is where the database checks the approval gate, before anything leaves the laptop.
      const post = d.transaction(() => {
        const created = d.posts.insertScheduled({
          contentItemId: item.id,
          videoId: video.id,
          accountId: account?.id ?? null,
          provider,
          platform: account?.platform ?? null,
          caption: s.caption,
          hashtags: s.hashtags,
          scheduledAt,
          timezone: POST_TIMEZONE,
          scheduledBy: s.approvedBy,
          providerStatus: provider === 'meta' ? 'waiting' : 'sending'
        })
        d.posts.syncItemStage(item.id)
        return created
      })
      d.logger.info('post scheduled', post.id, provider, scheduledAt)
      if (provider === 'meta') return post

      try {
        const cred = account ? credFor(account).cred : { token: '' }
        const client = d.clients.get(item.clientId)
        const r = await p.schedulePost(cred, {
          postId: post.id,
          filePath: file.path,
          fileName: basename(file.path),
          sizeBytes: file.size,
          text: fullCaption(s.caption, s.hashtags),
          scheduledAt,
          timezone: POST_TIMEZONE,
          channel: { channelId: account?.channelId ?? 'manual', platform: account?.platform ?? 'any', handle: account?.handle ?? null },
          meta: { client: client?.name ?? 'Client', title: item.title, videoVersion: video.version, destination: account ? `${PROVIDER_LABELS[provider]} · ${account.displayName ?? account.handle ?? account.platform}` : 'Post by hand' }
        })
        const out = d.posts.update(post.id, {
          status: r.status,
          providerStatus: r.providerStatus,
          providerPostId: r.providerPostId,
          exportPath: r.exportPath ?? null,
          publishedUrl: r.publishedUrl ?? null,
          publishedAt: r.status === 'published' ? now().toISOString() : null,
          error: null
        })
        d.posts.syncItemStage(item.id)
        return out
      } catch (err) {
        return finishFailure(post, err)
      }
    },

    /** Publishes Meta posts that are due. Called every 30 seconds while the app is open. */
    async tick(): Promise<{ published: number; failed: number; checked: number }> {
      if (ticking) return { published: 0, failed: 0, checked: 0 }
      ticking = true
      let published = 0
      let failed = 0
      let checked = 0
      try {
        const t = now()
        for (const post of d.posts.due(t.toISOString())) {
          if (t.getTime() - new Date(post.scheduledAt!).getTime() > MISSED_AFTER_MS) {
            d.posts.update(post.id, {
              status: 'failed',
              providerStatus: 'missed',
              error: `The app was closed at ${istLabel(post.scheduledAt!)}, so this was not posted. Schedule it again.`
            })
            d.posts.syncItemStage(post.contentItemId)
            failed++
            continue
          }
          const r = await publishMeta(post.id)
          if (r.status === 'published') published++
          else if (r.status === 'failed') failed++
        }
        for (const post of d.posts.toCheck(t.toISOString())) {
          try {
            await this.refresh(post.id)
            checked++
          } catch {
            /* the post keeps its error; next check in ten minutes */
          }
        }
      } finally {
        ticking = false
      }
      return { published, failed, checked }
    },

    /** At start-up: a post that was mid-send when the app closed is marked failed, never resent blind. */
    recoverInterrupted(): number {
      const list = d.posts.interrupted()
      for (const p of list) {
        d.posts.update(p.id, {
          status: 'failed',
          providerStatus: 'interrupted',
          error: `The app closed while sending this. Check ${p.accountLabel} before you schedule it again, so it is not posted twice.`
        })
        d.posts.syncItemStage(p.contentItemId)
      }
      return list.length
    },

    async refresh(postId: string): Promise<PostRecord> {
      const post = d.posts.mustGet(uuid.parse(postId))
      if (post.provider === 'manual' || !post.providerPostId || !post.accountId) return post
      if (!['scheduled', 'published'].includes(post.status)) return post
      const account = d.posts.account(post.accountId)
      if (!account) return post
      const { cred } = credFor(account)
      const r = await d.providers[post.provider].getPostStatus(cred, { providerPostId: post.providerPostId, channelId: account.channelId, platform: account.platform })
      const ts = now().toISOString()
      // A post that went out stays recorded as posted, whatever the provider says later.
      const status = post.status === 'published' && r.status !== 'failed' ? 'published' : r.status
      const out = d.posts.update(post.id, {
        status,
        providerStatus: r.providerStatus,
        publishedUrl: r.publishedUrl ?? post.publishedUrl,
        publishedAt: r.publishedAt ?? (status === 'published' ? post.publishedAt ?? ts : null),
        error: r.error,
        checkedAt: ts
      })
      d.posts.syncItemStage(post.contentItemId)
      return out
    },

    /**
     * Cancels a post that has not gone out. Buffer has no documented delete call, so a Buffer post
     * is deleted in Buffer and confirmed here with deletedAtProvider.
     */
    async cancel(postId: string, deletedAtProvider = false): Promise<PostRecord> {
      const post = d.posts.mustGet(uuid.parse(postId))
      if (post.status !== 'scheduled' && post.status !== 'failed') throw new Error('Only scheduled or failed posts can be cancelled.')
      if (post.providerStatus === 'publishing') throw new Error('This post is being sent right now.')
      const p = d.providers[post.provider]
      if (post.status === 'scheduled' && post.providerPostId && post.accountId && post.provider !== 'meta') {
        if (p.cancelPost) {
          const account = d.posts.account(post.accountId)
          if (account) {
            const { cred } = credFor(account)
            await p.cancelPost(cred, { providerPostId: post.providerPostId, channelId: account.channelId, platform: account.platform })
          }
        } else if (!deletedAtProvider) {
          throw new PostingError(`Delete this post in ${PROVIDER_LABELS[post.provider]} first, then confirm here. The app cannot delete it there.`)
        }
      }
      const out = d.posts.update(post.id, { status: 'cancelled', providerStatus: 'cancelled' })
      d.posts.syncItemStage(post.contentItemId)
      d.logger.info('post cancelled', post.id, post.provider)
      return out
    },

    /** Manual exports only: the person posted it by hand. */
    markPosted(postId: string, url?: string | null): PostRecord {
      const post = d.posts.mustGet(uuid.parse(postId))
      if (post.provider !== 'manual') throw new Error('Only manual exports are marked as posted by hand.')
      if (post.status !== 'scheduled') throw new Error('Only exported posts that are waiting can be marked as posted.')
      const link = url ? z.string().trim().url().max(500).refine((u) => u.startsWith('https://'), 'Use an https link').parse(url) : null
      const out = d.posts.update(post.id, { status: 'published', providerStatus: 'posted by hand', publishedAt: now().toISOString(), publishedUrl: link })
      d.posts.syncItemStage(post.contentItemId)
      return out
    },

    async metrics(postId: string): Promise<PostMetricsResult> {
      const post = d.posts.mustGet(uuid.parse(postId))
      if (post.status !== 'published' || !post.providerPostId || !post.accountId || post.provider === 'manual') {
        return { available: false, message: 'Numbers come from the provider once a post has gone out through it.', metrics: [], updatedAt: null }
      }
      const account = d.posts.account(post.accountId)
      if (!account) return { available: false, message: 'The account for this post was removed.', metrics: [], updatedAt: null }
      const { cred } = credFor(account)
      const r = await d.providers[post.provider].getPostMetrics(cred, { providerPostId: post.providerPostId, channelId: account.channelId, platform: account.platform })
      if (!r) {
        const why = post.provider === 'meta' ? 'Meta has no numbers for this Reel yet. They can take up to 48 hours.' : `${PROVIDER_LABELS[post.provider]} has no numbers for this post yet. They usually show a day after posting.`
        return { available: false, message: why, metrics: [], updatedAt: null }
      }
      return { available: true, message: '', metrics: r.metrics, updatedAt: r.updatedAt }
    },

    showExport(postId: string): void {
      const post = d.posts.mustGet(uuid.parse(postId))
      if (!post.exportPath || !isInside(d.exportsDir, post.exportPath) || !existsSync(post.exportPath)) throw new Error('The export folder is gone.')
      d.showInFolder?.(post.exportPath)
    },

    get(postId: string): PostRecord | undefined {
      return d.posts.get(uuid.parse(postId))
    },

    listForClient(clientId: string): PostRecord[] {
      return d.posts.listForClient(uuid.parse(clientId))
    }
  }
}
export type PostingService = ReturnType<typeof createPostingService>
export type { ConnectableProvider }
