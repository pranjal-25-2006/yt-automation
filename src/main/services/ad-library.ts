import { z } from 'zod'
import type { AdUpsert } from '../db/repos/research'

/**
 * Meta Ad Library API (public ad data), called with the user's own access token.
 * This is the only network lookup the research step makes. It never opens Instagram or
 * Facebook pages and never scrapes anything.
 */

const GRAPH = 'https://graph.facebook.com'

/** Fields asked for. ad_snapshot_url is left out on purpose: it carries the access token. */
export const AD_FIELDS = [
  'id',
  'page_id',
  'page_name',
  'ad_creative_bodies',
  'ad_creative_link_titles',
  'ad_creative_link_descriptions',
  'ad_creative_link_captions',
  'ad_delivery_start_time',
  'ad_delivery_stop_time',
  'publisher_platforms',
  'languages',
  'eu_total_reach'
] as const

const strList = z.array(z.string()).optional().catch(undefined)
const archivedAdSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  page_id: z.union([z.string(), z.number()]).transform(String).optional().catch(undefined),
  page_name: z.string().optional().catch(undefined),
  ad_creative_bodies: strList,
  ad_creative_link_titles: strList,
  ad_creative_link_descriptions: strList,
  ad_creative_link_captions: strList,
  ad_delivery_start_time: z.string().optional().catch(undefined),
  ad_delivery_stop_time: z.string().optional().catch(undefined),
  publisher_platforms: strList,
  languages: strList,
  eu_total_reach: z.number().optional().catch(undefined)
})
const pageSchema = z.object({ data: z.array(z.unknown()).default([]) })
const errorSchema = z.object({
  error: z.object({ message: z.string().default(''), code: z.number().optional(), error_subcode: z.number().optional() })
})

export class AdLibraryError extends Error {}

export interface AdLibraryQuery {
  token: string
  version: string
  countries: string[]
  searchTerms?: string
  pageIds?: string[]
  activeStatus: 'ACTIVE' | 'INACTIVE' | 'ALL'
  limit: number
  fetch?: typeof fetch
}

/** Pulls a Page id out of a number, an Ad Library link (view_all_page_id=...) or a Page link with id=... */
export function pageIdFrom(text: string | undefined | null): string | null {
  if (!text) return null
  const t = text.trim()
  if (/^\d{5,20}$/.test(t)) return t
  try {
    const u = new URL(t)
    for (const key of ['view_all_page_id', 'page_id', 'id']) {
      const v = u.searchParams.get(key)
      if (v && /^\d{5,20}$/.test(v)) return key === 'id' && u.pathname.includes('/ads/library') ? null : v
    }
  } catch {
    /* not a link */
  }
  return null
}

/** The request URL. Exported so tests can check it without a network. */
export function adLibraryUrl(q: Omit<AdLibraryQuery, 'fetch'>): string {
  const p = new URLSearchParams()
  p.set('ad_reached_countries', JSON.stringify(q.countries))
  p.set('ad_active_status', q.activeStatus)
  p.set('ad_type', 'ALL')
  if (q.pageIds?.length) p.set('search_page_ids', JSON.stringify(q.pageIds.slice(0, 10)))
  else if (q.searchTerms) p.set('search_terms', q.searchTerms.slice(0, 100))
  p.set('fields', AD_FIELDS.join(','))
  p.set('limit', String(Math.min(Math.max(q.limit, 1), 50)))
  p.set('access_token', q.token)
  return `${GRAPH}/${q.version}/ads_archive?${p.toString()}`
}

const day = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null)
const clean = (xs: string[] | undefined, max = 1500) =>
  (xs ?? []).map((x) => x.replace(/\s+/g, ' ').trim().slice(0, max)).filter(Boolean).slice(0, 10)

/** Turns one API row into what the repo saves. Unknown or broken rows are dropped. */
export function toUpsert(raw: unknown): AdUpsert | null {
  const r = archivedAdSchema.safeParse(raw)
  if (!r.success) return null
  const a = r.data
  return {
    archiveId: a.id,
    pageId: a.page_id ?? null,
    pageName: a.page_name?.slice(0, 200) ?? null,
    bodies: clean(a.ad_creative_bodies),
    titles: clean(a.ad_creative_link_titles, 300),
    descriptions: clean(a.ad_creative_link_descriptions, 500),
    captions: clean(a.ad_creative_link_captions, 200),
    platforms: clean(a.publisher_platforms, 40).map((p) => p.toLowerCase()),
    languages: clean(a.languages, 10),
    startedAt: day(a.ad_delivery_start_time),
    stoppedAt: day(a.ad_delivery_stop_time),
    euReach: typeof a.eu_total_reach === 'number' && Number.isFinite(a.eu_total_reach) ? Math.round(a.eu_total_reach) : null
  }
}

/** Meta error codes in words the user can act on. Never includes the token. */
export function friendlyMetaError(code: number | undefined, subcode: number | undefined, message: string): string {
  if (code === 190) return 'Meta rejected the access token. It may have expired. Make a new one and save it in Settings > Meta Ad Library.'
  if (code === 4 || code === 17 || code === 32 || code === 613) return 'Meta is limiting how many searches this token can make right now. Wait a few minutes and try again.'
  if (code === 10 || code === 200 || subcode === 2332002 || subcode === 2332004) {
    return 'Meta says this account cannot use the Ad Library API yet. Meta asks you to confirm your identity and agree to its Ad Library API terms first. Then try again.'
  }
  if (code === 100) return `Meta did not accept the search: ${message.replace(/access_token=[^&\s]+/g, 'access_token=…').slice(0, 200)}`
  return `Meta returned an error${code ? ` (${code})` : ''}. Try again in a minute.`
}

/** One page of results (up to 50 ads). */
export async function searchAdLibrary(q: AdLibraryQuery): Promise<AdUpsert[]> {
  const f = q.fetch ?? fetch
  let res: Response
  try {
    res = await f(adLibraryUrl(q), { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new AdLibraryError('Could not reach Meta. Check the internet connection and try again.')
  }
  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new AdLibraryError('Meta sent back something that was not readable. Try again in a minute.')
  }
  const err = errorSchema.safeParse(json)
  if (!res.ok || err.success) {
    const e = err.success ? err.data.error : { message: '', code: undefined, error_subcode: undefined }
    throw new AdLibraryError(friendlyMetaError(e.code, e.error_subcode, e.message))
  }
  const page = pageSchema.safeParse(json)
  if (!page.success) throw new AdLibraryError('Meta sent back results in a shape this app does not know.')
  return page.data.data.map(toUpsert).filter((a): a is AdUpsert => a !== null)
}
