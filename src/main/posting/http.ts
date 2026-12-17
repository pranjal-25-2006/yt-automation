import { PostingError } from './types'

export type Fetch = typeof fetch

/** Every posting host the app may call. Anything else is refused before a request is made. */
export const POSTING_HOSTS = [
  'api.buffer.com',
  'uploads.buffer.com',
  'api.zernio.com',
  'graph.facebook.com',
  'rupload.facebook.com'
] as const

/** Upload URLs Zernio hands back point at its storage, so they are checked separately. */
export function checkHost(url: string, extra: string[] = []): URL {
  const u = new URL(url)
  if (u.protocol !== 'https:') throw new PostingError('Only https addresses are allowed')
  if (![...POSTING_HOSTS, ...extra].includes(u.hostname as (typeof POSTING_HOSTS)[number])) {
    throw new PostingError(`The app does not call ${u.hostname}`)
  }
  return u
}

export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: BodyInit
  timeoutMs?: number
  signal?: AbortSignal
  /** Hosts allowed for this one request on top of POSTING_HOSTS. */
  allowHosts?: string[]
}

/** fetch with a timeout and the host check. Returns the response; the caller reads the body. */
export async function request(f: Fetch, url: string, o: RequestOptions = {}): Promise<Response> {
  checkHost(url, o.allowHosts)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 60_000)
  const onAbort = () => ctl.abort()
  o.signal?.addEventListener('abort', onAbort)
  try {
    return await f(url, { method: o.method ?? 'GET', headers: o.headers, body: o.body, signal: ctl.signal, redirect: 'error' })
  } catch (err) {
    if (o.signal?.aborted) throw new PostingError('Cancelled')
    if (ctl.signal.aborted) throw new PostingError('The provider took too long to answer. Try again.', true)
    throw new PostingError(`Could not reach ${new URL(url).hostname}. Check the internet connection.`, true)
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort', onAbort)
  }
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { _raw: text.slice(0, 300) }
  }
}

/** Keeps provider messages short and free of anything that looks like a token. */
export function cleanMessage(msg: unknown, fallback: string): string {
  if (typeof msg !== 'string' || !msg.trim()) return fallback
  return msg.replace(/[A-Za-z0-9_\-.]{40,}/g, '[hidden]').slice(0, 300)
}

export function httpError(status: number, message: string): PostingError {
  if (status === 401 || status === 403) return new PostingError(`${message} The key may be wrong, expired or missing a permission.`, false, true)
  if (status === 429) return new PostingError(`${message} The provider's rate limit was hit. Try again in a few minutes.`, true)
  if (status >= 500) return new PostingError(`${message} The provider had a problem. Try again later.`, true)
  return new PostingError(message)
}
