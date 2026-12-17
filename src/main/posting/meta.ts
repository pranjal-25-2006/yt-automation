import { readFile } from 'node:fs/promises'
import { cleanMessage, readJson, request, type Fetch } from './http'
import { PostingError, type PostingProvider, type ProviderCredential } from './types'

/**
 * Direct Meta Graph API publishing, for clients with their own approved Meta app.
 * Checked against developers.facebook.com in December 2026:
 * - GET  /{v}/me/accounts                                     Pages and their Page tokens (pages_show_list)
 * - GET  /{v}/{page-id}?fields=instagram_business_account     the Instagram professional account on a Page
 * - Instagram Reels: POST /{v}/{ig-id}/media (media_type=REELS, upload_type=resumable),
 *   upload to rupload.facebook.com/ig-api-upload/{v}/{container}, GET status_code until FINISHED,
 *   POST /{v}/{ig-id}/media_publish (instagram_content_publish)
 * - Facebook Page Reels: POST /{v}/{page-id}/video_reels upload_phase=start, upload to rupload,
 *   upload_phase=finish with video_state=PUBLISHED (pages_manage_posts)
 * Not available: Meta documents no way to hold a Reel for a later time through these calls, so
 * schedulesAhead is false and the app publishes at the time itself, while it is open.
 * Metrics (Phase 8), checked December 2026:
 * - Instagram Reels: GET /{v}/{media-id}/insights?metric=views,reach,likes,comments,saved,shares
 *   (instagram_manage_insights). Lifetime values; data can lag up to 48 hours. follows and
 *   profile_visits are not offered for Reels.
 * - Facebook Page Reels: GET /{v}/{video-id}/video_insights with blue_reels_play_count,
 *   post_impressions_unique, post_video_likes_by_reaction_type, post_video_social_actions,
 *   post_video_followers (read_insights, Page token).
 */
const GRAPH = 'https://graph.facebook.com'
const RUPLOAD = 'https://rupload.facebook.com'

export interface MetaOptions {
  fetch?: Fetch
  sleep?: (ms: number) => Promise<void>
  version: () => string
  /** How often and how long to wait for Instagram to process a Reel. Docs: once a minute, up to 5 minutes. */
  pollMs?: number
  pollTries?: number
}

interface GraphError {
  error?: { message?: string; code?: number; error_subcode?: number }
}

function graphProblem(body: unknown, status: number, what: string): PostingError {
  const e = (body as GraphError)?.error
  const msg = cleanMessage(e?.message, `error ${status}`)
  if (e?.code === 190 || status === 401) return new PostingError(`Meta could not ${what}: the access token is invalid or expired. Paste a new one.`, false, true)
  if (e?.code === 10 || e?.code === 200 || status === 403) {
    return new PostingError(`Meta could not ${what}: a permission is missing (${msg}). The client's Meta app needs it approved.`, false, true)
  }
  if (e?.code === 4 || e?.code === 17 || e?.code === 32 || e?.code === 613) return new PostingError(`Meta could not ${what}: rate limit hit. Try again later.`, true)
  return new PostingError(`Meta could not ${what}: ${msg}.`, status >= 500)
}

export function createMetaProvider(o: MetaOptions): PostingProvider {
  const f = o.fetch ?? fetch
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const v = () => o.version()

  async function get<T>(path: string, token: string, what: string, params: Record<string, string> = {}): Promise<T> {
    const q = new URLSearchParams({ ...params, access_token: token })
    const res = await request(f, `${GRAPH}/${v()}/${path}?${q}`)
    const body = await readJson(res)
    if (!res.ok || (body as GraphError).error) throw graphProblem(body, res.status, what)
    return body as T
  }

  async function post<T>(path: string, token: string, what: string, params: Record<string, string>): Promise<T> {
    const res = await request(f, `${GRAPH}/${v()}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...params, access_token: token }).toString()
    })
    const body = await readJson(res)
    if (!res.ok || (body as GraphError).error) throw graphProblem(body, res.status, what)
    return body as T
  }

  async function rupload(url: string, token: string, bytes: Buffer, what: string, signal?: AbortSignal): Promise<void> {
    const res = await request(f, url, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(bytes.byteLength) },
      body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) as unknown as BodyInit,
      timeoutMs: 10 * 60_000,
      signal
    })
    const body = (await readJson(res)) as { success?: boolean } & GraphError
    if (!res.ok || body.error || body.success === false) throw graphProblem(body, res.status, what)
  }

  type Page = { id: string; name?: string; access_token?: string }
  async function pages(token: string): Promise<Page[]> {
    const body = await get<{ data?: Page[] }>('me/accounts', token, 'list Pages')
    return body.data ?? []
  }

  async function pageToken(cred: ProviderCredential, pageId: string): Promise<string> {
    const page = (await pages(cred.token)).find((p) => p.id === pageId)
    if (!page?.access_token) throw new PostingError('This token cannot manage that Page any more. Check the Page access and paste a new token.', false, true)
    return page.access_token
  }

  return {
    id: 'meta',
    schedulesAhead: false,

    async connect(cred) {
      const list = await pages(cred.token)
      return { label: list.length ? `Meta · ${list.length} Page${list.length === 1 ? '' : 's'}` : 'Meta', orgId: null }
    },

    async listChannels(cred) {
      const out: Awaited<ReturnType<PostingProvider['listChannels']>> = []
      for (const p of await pages(cred.token)) {
        out.push({ channelId: p.id, platform: 'facebook', handle: null, displayName: p.name ?? p.id, usable: true })
        const withIg = await get<{ instagram_business_account?: { id?: string } }>(p.id, cred.token, 'read the Page', {
          fields: 'instagram_business_account'
        })
        const igId = withIg.instagram_business_account?.id
        if (!igId) continue
        let username: string | null = null
        try {
          username = (await get<{ username?: string }>(igId, cred.token, 'read the Instagram account', { fields: 'username' })).username ?? null
        } catch {
          username = null
        }
        out.push({ channelId: igId, platform: 'instagram', handle: username, displayName: username ? `@${username}` : `Instagram on ${p.name ?? p.id}`, usable: true })
      }
      return out
    },

    /** Publishes now. The posting service calls this at the scheduled time. */
    async schedulePost(cred, req) {
      const bytes = await readFile(req.filePath)
      if (req.channel.platform === 'instagram') {
        const ig = req.channel.channelId
        const container = await post<{ id?: string; uri?: string }>(`${ig}/media`, cred.token, 'start the Reel', {
          media_type: 'REELS',
          upload_type: 'resumable',
          caption: req.text
        })
        if (!container.id) throw new PostingError('Meta did not return a container id.')
        const uploadUrl =
          container.uri && new URL(container.uri).hostname === 'rupload.facebook.com'
            ? container.uri
            : `${RUPLOAD}/ig-api-upload/${v()}/${container.id}`
        await rupload(uploadUrl, cred.token, bytes, 'upload the Reel', req.signal)
        let status = ''
        for (let i = 0; i < (o.pollTries ?? 6); i++) {
          if (i > 0) await sleep(o.pollMs ?? 60_000)
          status = (await get<{ status_code?: string }>(container.id, cred.token, 'check the Reel', { fields: 'status_code' })).status_code ?? ''
          if (status === 'FINISHED' || status === 'ERROR' || status === 'EXPIRED') break
        }
        if (status === 'ERROR' || status === 'EXPIRED') throw new PostingError(`Instagram could not process the Reel (${status}). Check the video is 9:16, 3 to 90 seconds, H.264 with AAC audio.`)
        if (status !== 'FINISHED') throw new PostingError('Instagram is still processing the Reel after 5 minutes. It was not posted. Try again.', true)
        const done = await post<{ id?: string }>(`${ig}/media_publish`, cred.token, 'publish the Reel', { creation_id: container.id })
        if (!done.id) throw new PostingError('Meta did not confirm the Reel was published. Check Instagram before trying again.')
        return { providerPostId: done.id, status: 'published', providerStatus: 'published' }
      }
      if (req.channel.platform === 'facebook') {
        const page = req.channel.channelId
        const token = await pageToken(cred, page)
        const start = await post<{ video_id?: string; upload_url?: string }>(`${page}/video_reels`, token, 'start the Page Reel', { upload_phase: 'start' })
        if (!start.video_id) throw new PostingError('Meta did not return a video id.')
        // Use the upload address Meta returns; the app does not build one for Page Reels.
        if (!start.upload_url || new URL(start.upload_url).hostname !== 'rupload.facebook.com') {
          throw new PostingError('Meta did not return an upload address for the Page Reel.')
        }
        await rupload(start.upload_url, token, bytes, 'upload the Page Reel', req.signal)
        const fin = await post<{ success?: boolean }>(`${page}/video_reels`, token, 'publish the Page Reel', {
          upload_phase: 'finish',
          video_id: start.video_id,
          video_state: 'PUBLISHED',
          description: req.text
        })
        if (fin.success === false) throw new PostingError('Meta did not accept the Page Reel. Check the Page before trying again.')
        return { providerPostId: start.video_id, status: 'published', providerStatus: 'processing' }
      }
      throw new PostingError(`Direct Meta posting supports Instagram and Facebook Pages, not ${req.channel.platform}.`)
    },

    async getPostStatus(cred, ref) {
      if (ref.platform === 'facebook') {
        const token = await pageToken(cred, ref.channelId)
        const body = await get<{ status?: { video_status?: string } }>(ref.providerPostId, token, 'read the Page Reel', { fields: 'status' })
        const s = body.status?.video_status ?? ''
        const failed = /error|fail/i.test(s)
        return { status: failed ? 'failed' : 'published', providerStatus: s || null, publishedUrl: null, publishedAt: null, error: failed ? 'Facebook could not process the Reel.' : null }
      }
      return { status: 'published', providerStatus: 'published', publishedUrl: null, publishedAt: null, error: null }
    },

    async getPostMetrics(cred, ref) {
      type Insight = { name?: string; values?: Array<{ value?: unknown }> }
      const read = (rows: Insight[] | undefined) =>
        (rows ?? []).map((r) => ({ name: r.name ?? '', value: r.values?.[r.values.length - 1]?.value })).filter((r) => r.name)
      if (ref.platform === 'instagram') {
        let body: { data?: Insight[] }
        try {
          body = await get(`${ref.providerPostId}/insights`, cred.token, 'read the Reel numbers', { metric: 'views,reach,likes,comments,saved,shares' })
        } catch (e) {
          // views is marked "in development" by Meta; ask again without it rather than lose the rest.
          if (!(e instanceof PostingError) || e.reconnect) throw e
          body = await get(`${ref.providerPostId}/insights`, cred.token, 'read the Reel numbers', { metric: 'reach,likes,comments,saved,shares' })
        }
        const metrics = read(body.data)
          .filter((r): r is { name: string; value: number } => typeof r.value === 'number')
          .map((r) => ({ name: r.name, value: r.value }))
        return metrics.length ? { metrics, updatedAt: null } : null
      }
      if (ref.platform === 'facebook') {
        const token = await pageToken(cred, ref.channelId)
        const body = await get<{ data?: Insight[] }>(`${ref.providerPostId}/video_insights`, token, 'read the Page Reel numbers', {
          metric: 'blue_reels_play_count,post_impressions_unique,post_video_likes_by_reaction_type,post_video_social_actions,post_video_followers'
        })
        const sum = (v: unknown) => (v && typeof v === 'object' ? Object.values(v as Record<string, unknown>).reduce<number>((a, x) => a + (typeof x === 'number' ? x : 0), 0) : 0)
        const metrics: Array<{ name: string; value: number }> = []
        for (const r of read(body.data)) {
          if (r.name === 'post_video_likes_by_reaction_type') metrics.push({ name: 'likes', value: sum(r.value) })
          else if (r.name === 'post_video_social_actions' && r.value && typeof r.value === 'object') {
            for (const [k, x] of Object.entries(r.value as Record<string, unknown>)) {
              if (typeof x !== 'number') continue
              if (/share/i.test(k)) metrics.push({ name: 'shares', value: x })
              else if (/comment/i.test(k)) metrics.push({ name: 'comments', value: x })
            }
          } else if (typeof r.value === 'number') metrics.push({ name: r.name, value: r.value })
        }
        return metrics.length ? { metrics, updatedAt: null } : null
      }
      return null
    }
  }
}
