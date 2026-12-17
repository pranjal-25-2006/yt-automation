import { z } from 'zod'

const uuid = z.string().uuid()
const line = (max: number) => z.string().trim().max(max)

// ---------- Meta Ad Library ----------

/** Graph API version for the Ad Library. Kept in Settings so it can move without a release. */
export const DEFAULT_META_GRAPH_VERSION = 'v26.0'
export const metaGraphVersionSchema = z.string().trim().regex(/^v\d{1,2}\.\d$/, 'Use a version like v26.0')

/** Two-letter country codes the ad reached. The API needs at least one. */
export const countryCodeSchema = z
  .string()
  .trim()
  .transform((c) => c.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/, 'Use two-letter country codes like IN or DE'))

/**
 * EU countries. Meta's Ad Library API returns ordinary (commercial) ads only when they reached
 * the EU. Ads that ran only outside the EU come back only if they are about social issues,
 * elections or politics.
 */
export const EU_COUNTRIES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
] as const

export const AD_ACTIVE = ['ACTIVE', 'INACTIVE', 'ALL'] as const

export const adSearchSchema = z
  .object({
    clientId: uuid,
    /** Search this competitor: its Ad Library page id if saved, otherwise its name as keywords. */
    competitorId: uuid.optional(),
    /** Free keywords, used when no competitor is picked. */
    query: line(100).optional(),
    countries: z.array(countryCodeSchema).min(1, 'Pick at least one country').max(10).optional(),
    activeStatus: z.enum(AD_ACTIVE).default('ALL'),
    limit: z.number().int().min(1).max(50).default(25)
  })
  .strict()
  .refine((s) => s.competitorId || (s.query && s.query.length >= 2), 'Pick a competitor or type at least 2 letters to search')
export type AdSearchInput = z.input<typeof adSearchSchema>

/** One ad from the public Ad Library, as saved for a client. No access token is ever stored. */
export interface LibraryAd {
  id: string
  clientId: string
  competitorId: string | null
  archiveId: string
  pageId: string | null
  pageName: string | null
  bodies: string[]
  titles: string[]
  descriptions: string[]
  captions: string[]
  platforms: string[]
  languages: string[]
  startedAt: string | null
  stoppedAt: string | null
  euReach: number | null
  countries: string[]
  /** Included in the next research note. */
  included: boolean
  fetchedAt: string
  /** Public Ad Library link for this ad. */
  libraryUrl: string
}

export interface AdSearchResult {
  ads: LibraryAd[]
  added: number
  updated: number
  /** What was searched, in words, for the result line. */
  searched: string
}

export const libraryUrl = (archiveId: string) => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(archiveId)}`

// ---------- Research notes ----------

const source = line(120).default('')
export const researchNoteDataSchema = z
  .object({
    summary: line(1500).min(1, 'The summary is empty'),
    hooks: z.array(z.object({ text: line(300).min(1), why: line(400), source }).strict()).min(1, 'Need at least 1 hook').max(10),
    formats: z.array(z.object({ name: line(120).min(1), description: line(500), source }).strict()).max(10),
    offers: z.array(z.object({ text: line(300).min(1), source }).strict()).max(10),
    visualStyle: z.array(z.object({ text: line(300).min(1), source }).strict()).max(10),
    gaps: z
      .array(z.object({ idea: line(200).min(1), why: line(500), hook: line(300) }).strict())
      .min(1, 'Need at least 1 gap')
      .max(8)
  })
  .strict()
export type ResearchNoteData = z.infer<typeof researchNoteDataSchema>

export interface ResearchSources {
  refIds: string[]
  competitorIds: string[]
  adIds: string[]
  /** Files that were listed by name only (video, audio, too big, unreadable...). */
  skipped: string[]
}

export interface ResearchNote {
  id: string
  clientId: string
  title: string
  focus: string | null
  /** Readable version, kept for older notes and for copying. */
  body: string
  /** Structured version, null for notes written by hand before Phase 5. */
  data: ResearchNoteData | null
  sources: ResearchSources
  createdAt: string
  updatedAt: string
}

export const makeNoteSchema = z
  .object({
    clientId: uuid,
    refIds: z.array(uuid).max(100).default([]),
    competitorIds: z.array(uuid).max(50).default([]),
    adIds: z.array(uuid).max(200).default([]),
    /** What to look for, in the user's words. */
    focus: line(500).optional(),
    override: z.boolean().default(false)
  })
  .strict()
  .refine((m) => m.refIds.length + m.competitorIds.length + m.adIds.length > 0, 'Pick at least one reference, competitor or ad')
export type MakeNoteInput = z.input<typeof makeNoteSchema>

export const noteRenameSchema = z.object({ noteId: uuid, title: line(120).min(1, 'Add a title') }).strict()
export const noteToIdeaSchema = z.object({ noteId: uuid, gapIndex: z.number().int().min(0).max(7) }).strict()

/** Readable Markdown from the structured note. */
export function noteMarkdown(title: string, d: ResearchNoteData): string {
  const src = (s: string) => (s ? ` _(${s})_` : '')
  const out = [`# ${title}`, '', d.summary, '']
  out.push('## Hooks that keep coming up', ...d.hooks.map((h) => `- "${h.text}": ${h.why}${src(h.source)}`), '')
  if (d.formats.length) out.push('## Formats', ...d.formats.map((f) => `- **${f.name}**: ${f.description}${src(f.source)}`), '')
  if (d.offers.length) out.push('## Offers', ...d.offers.map((o) => `- ${o.text}${src(o.source)}`), '')
  if (d.visualStyle.length) out.push('## Visual style', ...d.visualStyle.map((v) => `- ${v.text}${src(v.source)}`), '')
  out.push('## Gaps the brand can use', ...d.gaps.map((g) => `- **${g.idea}**: ${g.why}${g.hook ? ` Hook: "${g.hook}"` : ''}`))
  return out.join('\n').trim()
}

/** Short form of a note for the script writer, so research shapes scripts without many tokens. */
export function noteForScripts(n: ResearchNote): Record<string, unknown> | undefined {
  if (!n.data) return n.body ? { notes: n.body.slice(0, 3000) } : undefined
  return {
    summary: n.data.summary,
    hooks: n.data.hooks.map((h) => h.text),
    formats: n.data.formats.map((f) => f.name),
    gaps: n.data.gaps.map((g) => g.idea)
  }
}
