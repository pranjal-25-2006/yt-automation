import { readFile } from 'node:fs/promises'
import { POST_TIMEZONE, utcToIstOffset } from '@shared/posting'
import { cleanMessage, httpError, readJson, request, type Fetch } from './http'
import { mapStatus, PostingError, type PostingProvider, type ProviderCredential } from './types'

/**
 * Zernio API v2 with the client's own key. Checked against docs.zernio.com in December 2026:
 * - GET  /v2/accounts                       connected social accounts
 * - POST /v2/media/uploads                  start an upload (Idempotency-Key), returns uploadUrl
 * - PUT  {uploadUrl}                        the file itself, no Authorization header
 * - POST /v2/media/uploads/{id}/complete    returns the media url
 * - POST /v2/posts                          schedule (Idempotency-Key), scheduledFor with offset
 * - GET  /v2/posts/{id}                     status per platform
 * - DELETE /v2/posts/{id}                   cancel, any status except published
 * - GET  /v2/metrics/posts?postId=          numbers per post
 * Note: Zernio stores the uploaded video and gives it a public URL on its side.
 */
const BASE = 'https://api.zernio.com/v2'

export interface ZernioOptions {
  fetch?: Fetch
  sleep?: (ms: number) => Promise<void>
}

interface ZernioError {
  error?: { code?: string; message?: string; retryable?: boolean } | string
  message?: string
  code?: string
}

function problem(body: unknown, status: number, what: string): PostingError {
  const b = (body ?? {}) as ZernioError
  const err = typeof b.error === 'object' ? b.error : undefined
  const code = err?.code ?? b.code ?? ''
  const msg = cleanMessage(err?.message ?? (typeof b.error === 'string' ? b.error : undefined) ?? b.message, `error ${status}`)
  if (code === 'reconnect_required') return new PostingError(`Zernio could not ${what}: the social account needs reconnecting in Zernio.`, false, true)
  if (code === 'payment_required') return new PostingError(`Zernio could not ${what}: the Zernio plan needs upgrading for this.`)
  if (code === 'rate_limited') return new PostingError(`Zernio could not ${what}: rate limit hit. Try again in a few minutes.`, true)
  const e = httpError(status, `Zernio could not ${what}: ${msg}.`)
  return err?.retryable ? new PostingError(e.message, true, e.reconnect) : e
}

export function createZernioProvider(o: ZernioOptions = {}): PostingProvider {
  const f = o.fetch ?? fetch
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  async function call<T>(cred: ProviderCredential, path: string, what: string, init: { method?: string; body?: unknown; idem?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${cred.token}` }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (init.idem) headers['Idempotency-Key'] = init.idem
    const res = await request(f, `${BASE}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body)
    })
    const body = await readJson(res)
    if (!res.ok) throw Object.assign(problem(body, res.status, what), { status: res.status })
    return body as T
  }

  type Account = { id?: string; _id?: string; platform?: string; username?: string; displayName?: string; status?: string }

  return {
    id: 'zernio',
    schedulesAhead: true,

    async connect(cred) {
      await call(cred, '/accounts?limit=1', 'read the accounts')
      return { label: 'Zernio', orgId: null }
    },

    async listChannels(cred) {
      const body = await call<{ data?: Account[] }>(cred, '/accounts?limit=100', 'list accounts')
      return (body.data ?? [])
        .map((a) => ({ ...a, id: a.id ?? a._id }))
        .filter((a): a is Account & { id: string } => typeof a.id === 'string')
        .map((a) => ({
          channelId: a.id,
          platform: (a.platform ?? 'unknown').toLowerCase(),
          handle: a.username ?? null,
          displayName: a.displayName ?? a.username ?? null,
          usable: !a.status || a.status === 'connected'
        }))
    },

    async schedulePost(cred, req) {
      const bytes = await readFile(req.filePath)
      const start = await call<{ id?: string; uploadUrl?: string }>(cred, '/media/uploads', 'start the video upload', {
        method: 'POST',
        idem: `${req.postId}-upload`,
        body: { filename: req.fileName, contentType: 'video/mp4', size: bytes.byteLength }
      })
      if (!start.id || !start.uploadUrl) throw new PostingError('Zernio did not give an upload address.')
      const uploadHost = new URL(start.uploadUrl).hostname
      const put = await request(f, start.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'video/mp4' },
        body: bytes,
        timeoutMs: 10 * 60_000,
        signal: req.signal,
        allowHosts: [uploadHost]
      })
      if (!put.ok) throw httpError(put.status, 'Zernio storage did not take the video.')

      let mediaUrl: string | undefined
      for (let i = 0; i < 4 && !mediaUrl; i++) {
        try {
          const done = await call<{ url?: string }>(cred, `/media/uploads/${encodeURIComponent(start.id)}/complete`, 'finish the upload', { method: 'POST' })
          mediaUrl = done.url
          if (!mediaUrl) throw new PostingError('Zernio did not return the video address.')
        } catch (err) {
          // 404 means the stored file is not visible yet. Wait and try again.
          if ((err as { status?: number }).status !== 404 || i === 3) throw err
          await sleep(2000 * (i + 1))
        }
      }

      const platform = req.channel.platform
      const target: Record<string, unknown> = { platform, accountId: req.channel.channelId }
      if (platform === 'instagram') target.platformOptions = { shareToFeed: true }
      const body = await call<{ id?: string; _id?: string; status?: string; post?: { id?: string; _id?: string; status?: string } }>(
        cred,
        '/posts',
        'schedule the post',
        {
          method: 'POST',
          idem: req.postId,
          body: {
            content: req.text,
            mediaItems: [{ type: 'video', url: mediaUrl }],
            platforms: [target],
            scheduledFor: utcToIstOffset(req.scheduledAt),
            timezone: req.timezone || POST_TIMEZONE
          }
        }
      )
      const post = body.post ?? body
      const id = post.id ?? post._id
      if (!id) throw new PostingError('Zernio did not return a post id.')
      return { providerPostId: id, status: 'scheduled', providerStatus: post.status ?? 'scheduled' }
    },

    async getPostStatus(cred, ref) {
      let body: { status?: string; platforms?: Array<Record<string, unknown>>; post?: { status?: string; platforms?: Array<Record<string, unknown>> } }
      try {
        body = await call(cred, `/posts/${encodeURIComponent(ref.providerPostId)}`, 'read the post')
      } catch (err) {
        if ((err as { status?: number }).status === 404) {
          return { status: 'cancelled', providerStatus: 'not found', publishedUrl: null, publishedAt: null, error: 'Zernio no longer has this post.' }
        }
        throw err
      }
      const post = body.post ?? body
      const p = (post.platforms ?? []).find((x) => x.accountId === ref.channelId) ?? post.platforms?.[0] ?? {}
      const raw = (typeof p.status === 'string' ? p.status : post.status) ?? null
      const errVal = p.error as unknown
      const errMsg = typeof errVal === 'string' ? errVal : typeof errVal === 'object' && errVal ? (errVal as { message?: string }).message : undefined
      const url = typeof p.platformPostUrl === 'string' && /^https:\/\//.test(p.platformPostUrl) ? p.platformPostUrl : null
      return {
        status: mapStatus(raw),
        providerStatus: raw,
        publishedUrl: url,
        publishedAt: typeof p.publishedAt === 'string' ? p.publishedAt : null,
        error: errMsg ? cleanMessage(errMsg, 'Zernio could not post it') : null
      }
    },

    async getPostMetrics(cred, ref) {
      const body = await call<{ data?: Array<{ metrics?: Record<string, unknown>; lastSyncedAt?: string }> }>(
        cred,
        `/metrics/posts?postId=${encodeURIComponent(ref.providerPostId)}`,
        'read post numbers'
      )
      const row = body.data?.[0]
      if (!row?.metrics) return null
      return {
        metrics: Object.entries(row.metrics)
          .filter(([, v]) => typeof v === 'number')
          .map(([name, value]) => ({ name, value: value as number })),
        updatedAt: row.lastSyncedAt ?? null
      }
    },

    async cancelPost(cred, ref) {
      await call(cred, `/posts/${encodeURIComponent(ref.providerPostId)}`, 'cancel the post', { method: 'DELETE' })
    }
  }
}
