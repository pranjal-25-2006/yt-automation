import { readFile } from 'node:fs/promises'
import { cleanMessage, httpError, readJson, request, type Fetch } from './http'
import { mapStatus, PostingError, type PostingProvider, type ProviderCredential } from './types'

/**
 * Buffer, through its GraphQL API with the client's own personal API key.
 * Checked against developers.buffer.com in December 2026:
 * - organizations: account { organizations { id name } }
 * - channels: channels(input: { organizationId }) { id name displayName service ... }
 * - videos: tus upload to uploads.buffer.com/uploads (up to 100 MB in one request), then assets(...) until ready
 * - posting: createPost(input: { text, channelId, schedulingType, mode: customScheduled, dueAt, assets })
 * - status: post(input: { id }) { status dueAt sentAt externalLink error { message } }
 * - metrics: post(input: { id }) { metrics { type name value unit } metricsUpdatedAt }, personal keys only
 * Not used: deletePost. Its input fields are not listed in the public reference, so the app does
 * not guess them; a scheduled Buffer post is removed in Buffer itself.
 */
const API = 'https://api.buffer.com'
const UPLOADS = 'https://uploads.buffer.com/uploads'
export const BUFFER_MAX_UPLOAD = 100 * 1024 * 1024

const s = (v: string) => JSON.stringify(v)
const b64 = (v: string) => Buffer.from(v, 'utf8').toString('base64')

export interface BufferOptions {
  fetch?: Fetch
  sleep?: (ms: number) => Promise<void>
  /** Longest wait for Buffer to finish processing an upload. */
  assetTimeoutMs?: number
}

export function createBufferProvider(o: BufferOptions = {}): PostingProvider {
  const f = o.fetch ?? fetch
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  async function gql<T>(cred: ProviderCredential, query: string, what: string): Promise<T> {
    const res = await request(f, API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cred.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query })
    })
    const body = (await readJson(res)) as { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string } }> }
    const first = body.errors?.[0]
    if (!res.ok) throw httpError(res.status, `Buffer could not ${what}: ${cleanMessage(first?.message, `error ${res.status}`)}.`)
    if (first) {
      const code = first.extensions?.code ?? ''
      const auth = /UNAUTH|FORBIDDEN/i.test(code)
      throw new PostingError(`Buffer could not ${what}: ${cleanMessage(first.message, 'unknown error')}.`, /RATE/i.test(code), auth)
    }
    if (!body.data) throw new PostingError(`Buffer could not ${what}: empty answer.`, true)
    return body.data
  }

  function needOrg(cred: ProviderCredential): string {
    if (!cred.orgId) throw new PostingError('This Buffer connection has no organization. Connect it again.', false, true)
    return cred.orgId
  }

  async function waitForAsset(cred: ProviderCredential, orgId: string, assetId: string, signal?: AbortSignal): Promise<void> {
    const limit = o.assetTimeoutMs ?? 10 * 60_000
    let waited = 0
    let delay = 5000
    for (;;) {
      if (signal?.aborted) throw new PostingError('Cancelled')
      const data = await gql<{ assets?: { edges?: Array<{ node?: { id: string; status?: string } }> } }>(
        cred,
        `query { assets(input: { organizationId: ${s(orgId)}, ids: [${s(assetId)}] }) { edges { node { id status type } } } }`,
        'check the uploaded video'
      )
      const status = (data.assets?.edges?.find((e) => e.node?.id === assetId)?.node?.status ?? '').toLowerCase()
      if (status === 'ready') return
      if (/(fail|error)/.test(status)) throw new PostingError('Buffer could not process the video. Check that it is an MP4 under 1 GB.')
      if (waited >= limit) throw new PostingError('Buffer is still processing the video. Try again in a few minutes.', true)
      await sleep(delay)
      waited += delay
      delay = Math.min(delay * 2, 60_000)
    }
  }

  return {
    id: 'buffer',
    schedulesAhead: true,

    async connect(cred) {
      const data = await gql<{ account?: { organizations?: Array<{ id: string; name?: string }> } }>(
        cred,
        'query { account { organizations { id name } } }',
        'read the account'
      )
      const org = data.account?.organizations?.[0]
      if (!org) throw new PostingError('This Buffer account has no organization yet. Make one in Buffer first.')
      return { label: org.name ? `Buffer · ${org.name}` : 'Buffer', orgId: org.id }
    },

    async listChannels(cred) {
      const orgId = needOrg(cred)
      const data = await gql<{
        channels?: Array<{ id: string; name?: string; displayName?: string; service?: string; isQueuePaused?: boolean }>
      }>(cred, `query { channels(input: { organizationId: ${s(orgId)} }) { id name displayName service avatar isQueuePaused } }`, 'list channels')
      return (data.channels ?? []).map((c) => ({
        channelId: c.id,
        platform: (c.service ?? 'unknown').toLowerCase(),
        handle: c.name ?? null,
        displayName: c.displayName ?? c.name ?? null,
        usable: !c.isQueuePaused
      }))
    },

    async schedulePost(cred, req) {
      const orgId = needOrg(cred)
      if (req.sizeBytes > BUFFER_MAX_UPLOAD) {
        throw new PostingError('This video is over 100 MB, the most Buffer takes in one upload from this app. Use manual export, or make a shorter or lighter render.')
      }
      const bytes = await readFile(req.filePath)
      const up = await request(f, UPLOADS, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cred.token}`,
          'Tus-Resumable': '1.0.0',
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Length': String(bytes.byteLength),
          'Upload-Metadata': `filename ${b64(req.fileName)},organizationId ${b64(orgId)}`
        },
        body: bytes,
        timeoutMs: 10 * 60_000,
        signal: req.signal
      })
      const asset = (await readJson(up)) as { id?: string; status?: string; message?: string; error?: string }
      if (!up.ok || !asset.id) {
        throw httpError(up.status, `Buffer did not take the video upload: ${cleanMessage(asset.message ?? asset.error, `error ${up.status}`)}.`)
      }
      if ((asset.status ?? '').toLowerCase() !== 'ready') await waitForAsset(cred, orgId, asset.id, req.signal)

      const data = await gql<{ createPost?: { post?: { id: string }; message?: string } }>(
        cred,
        `mutation { createPost(input: { text: ${s(req.text)}, channelId: ${s(req.channel.channelId)}, schedulingType: automatic, mode: customScheduled, dueAt: ${s(req.scheduledAt)}, assets: [{ video: { id: ${s(asset.id)} } }] }) { ... on PostActionSuccess { post { id text } } ... on MutationError { message } } }`,
        'schedule the post'
      )
      const post = data.createPost?.post
      if (!post?.id) throw new PostingError(`Buffer did not schedule the post: ${cleanMessage(data.createPost?.message, 'no post came back')}.`)
      return { providerPostId: post.id, status: 'scheduled', providerStatus: 'scheduled' }
    },

    async getPostStatus(cred, ref) {
      const data = await gql<{
        post?: { id: string; status?: string; sentAt?: string | null; externalLink?: string | null; error?: { message?: string } | null } | null
      }>(cred, `query { post(input: { id: ${s(ref.providerPostId)} }) { id status dueAt sentAt externalLink error { message } } }`, 'read the post')
      const p = data.post
      if (!p) return { status: 'cancelled', providerStatus: 'not found', publishedUrl: null, publishedAt: null, error: 'Buffer no longer has this post.' }
      const status = p.error?.message ? 'failed' : mapStatus(p.status)
      return {
        status,
        providerStatus: p.status ?? null,
        publishedUrl: p.externalLink && /^https:\/\//.test(p.externalLink) ? p.externalLink : null,
        publishedAt: p.sentAt ?? null,
        error: p.error?.message ? cleanMessage(p.error.message, 'Buffer could not post it') : null
      }
    },

    async getPostMetrics(cred, ref) {
      const data = await gql<{
        post?: { metrics?: Array<{ type?: string; name?: string; value?: number | null }> | null; metricsUpdatedAt?: string | null } | null
      }>(cred, `query { post(input: { id: ${s(ref.providerPostId)} }) { id metrics { type name value unit } metricsUpdatedAt } }`, 'read post numbers')
      const m = data.post?.metrics
      if (!m) return null
      return {
        metrics: m
          .filter((x) => typeof x.value === 'number')
          .map((x) => ({ name: x.name ?? x.type ?? 'metric', value: x.value as number })),
        updatedAt: data.post?.metricsUpdatedAt ?? null
      }
    }
  }
}
