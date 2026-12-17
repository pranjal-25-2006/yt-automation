import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import {
  adSearchSchema,
  makeNoteSchema,
  noteMarkdown,
  noteRenameSchema,
  noteToIdeaSchema,
  researchNoteDataSchema,
  type AdSearchInput,
  type AdSearchResult,
  type MakeNoteInput,
  type ResearchNote
} from '@shared/research'
import { TIER_FOR, type AiResult } from '@shared/ai'
import type { ContentItem } from '@shared/crm'
import type { ClaudeService, Attachment } from '../ai/claude'
import type { ClientsRepo } from '../db/repos/clients'
import type { CompetitorsRepo } from '../db/repos/competitors'
import type { ContentRepo } from '../db/repos/content'
import type { RefsRepo } from '../db/repos/refs'
import type { ResearchRepo } from '../db/repos/research'
import type { SettingsRepo } from '../db/repos/settings'
import type { Logger } from '../logger'
import { AdLibraryError, pageIdFrom, searchAdLibrary } from './ad-library'
import { isInside } from './ref-files'
import { brandProfile, material } from './scripts'

/** Limits that keep one research call to a sensible size and cost. */
export const LIMITS = {
  images: 8,
  imageBytes: 5 * 1024 * 1024,
  pdfs: 3,
  pdfBytes: 10 * 1024 * 1024,
  textChars: 20_000,
  totalTextChars: 60_000,
  ads: 80,
  adBodyChars: 700
}

const IMAGE_TYPES: Record<string, Extract<Attachment, { type: 'image' }>['mediaType']> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.json', '.srt', '.vtt'])

const str = { type: 'string' }
const arr = (props: Record<string, unknown>) => ({
  type: 'array',
  items: { type: 'object', additionalProperties: false, required: Object.keys(props), properties: props }
})
export const NOTE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'hooks', 'formats', 'offers', 'visualStyle', 'gaps'],
  properties: {
    summary: str,
    hooks: arr({ text: str, why: str, source: str }),
    formats: arr({ name: str, description: str, source: str }),
    offers: arr({ text: str, source: str }),
    visualStyle: arr({ text: str, source: str }),
    gaps: arr({ idea: str, why: str, hook: str })
  }
}

export interface ResearchServiceDeps {
  research: ResearchRepo
  refs: RefsRepo
  competitors: CompetitorsRepo
  clients: ClientsRepo
  content: ContentRepo
  settings: SettingsRepo
  claude: ClaudeService
  logger: Logger
  /** App media folder. Reference files are only read from inside it. */
  mediaDir: string
  /** Reads the Meta token from the OS keychain. */
  getMetaToken: () => string | null
  /** Replaced in tests. */
  fetch?: typeof fetch
  now?: () => Date
}

/** A file reference read for Claude, or the reason it was only listed by name. */
export function readRefFile(path: string, label: string, budget: { images: number; pdfs: number; text: number }):
  | { kind: 'attachment'; attachment: Attachment }
  | { kind: 'text'; text: string }
  | { kind: 'skipped'; reason: string } {
  const ext = extname(path).toLowerCase()
  let size: number
  try {
    size = statSync(path).size
  } catch {
    return { kind: 'skipped', reason: 'file is missing' }
  }
  const image = IMAGE_TYPES[ext]
  if (image) {
    if (budget.images <= 0) return { kind: 'skipped', reason: `only ${LIMITS.images} images are sent per note` }
    if (size > LIMITS.imageBytes) return { kind: 'skipped', reason: 'image is over 5 MB' }
    budget.images--
    return { kind: 'attachment', attachment: { type: 'image', mediaType: image, data: readFileSync(path).toString('base64'), label } }
  }
  if (ext === '.pdf') {
    if (budget.pdfs <= 0) return { kind: 'skipped', reason: `only ${LIMITS.pdfs} PDFs are sent per note` }
    if (size > LIMITS.pdfBytes) return { kind: 'skipped', reason: 'PDF is over 10 MB' }
    budget.pdfs--
    return { kind: 'attachment', attachment: { type: 'pdf', data: readFileSync(path).toString('base64'), label } }
  }
  if (TEXT_EXT.has(ext)) {
    if (budget.text <= 0) return { kind: 'skipped', reason: 'too much text in one note' }
    const take = Math.min(LIMITS.textChars, budget.text)
    const text = readFileSync(path, 'utf8').slice(0, take)
    budget.text -= text.length
    return { kind: 'text', text }
  }
  if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) return { kind: 'skipped', reason: 'videos are not sent; add notes about it instead' }
  if (['.mp3', '.wav', '.m4a', '.aac'].includes(ext)) return { kind: 'skipped', reason: 'audio is not sent; add notes about it instead' }
  return { kind: 'skipped', reason: 'this file type is not read' }
}

const storedName = (p: string) => basename(p).replace(/^[0-9a-f-]{36}-/, '')

export function createResearchService(d: ResearchServiceDeps) {
  const now = () => (d.now ? d.now() : new Date())

  function client(clientId: string) {
    const c = d.clients.get(clientId)
    if (!c) throw new Error('Client not found')
    return c
  }

  return {
    /** Searches the public Meta Ad Library and saves what comes back for the client. */
    async searchAds(input: AdSearchInput): Promise<AdSearchResult> {
      const s = adSearchSchema.parse(input)
      client(s.clientId)
      const settings = d.settings.get()
      const countries = s.countries ?? settings.adLibraryCountries
      const token = d.getMetaToken()
      if (!token) throw new AdLibraryError('Add your Meta access token in Settings > Meta Ad Library first.')

      let pageIds: string[] | undefined
      let terms: string | undefined
      let competitorId: string | null = null
      let searched: string
      if (s.competitorId) {
        const comp = d.competitors.get(s.competitorId)
        if (!comp || comp.clientId !== s.clientId) throw new Error('Competitor not found for this client')
        competitorId = comp.id
        const pid = pageIdFrom(comp.adLibrary)
        if (pid) {
          pageIds = [pid]
          searched = `${comp.name}'s Page`
        } else {
          terms = comp.name
          searched = `"${comp.name}" as keywords`
        }
      } else {
        terms = s.query!
        searched = `"${s.query}"`
      }

      const found = await searchAdLibrary({
        token,
        version: settings.metaGraphVersion,
        countries,
        searchTerms: terms,
        pageIds,
        activeStatus: s.activeStatus,
        limit: s.limit,
        fetch: d.fetch
      })
      const r = d.research.upsertAds(s.clientId, competitorId, countries, found)
      d.logger.info('ad library search', `results=${found.length}`, `added=${r.added}`)
      return { ads: d.research.ads(s.clientId), added: r.added, updated: r.updated, searched: `${searched} in ${countries.join(', ')}` }
    },

    /** Sends the picked material to Claude and saves the structured note. */
    async makeNote(input: MakeNoteInput): Promise<AiResult<ResearchNote>> {
      const m = makeNoteSchema.parse(input)
      const c = client(m.clientId)

      const budget = { images: LIMITS.images, pdfs: LIMITS.pdfs, text: LIMITS.totalTextChars }
      const attachments: Attachment[] = []
      const skipped: string[] = []
      const references: Array<Record<string, unknown>> = []
      const refIds: string[] = []
      m.refIds.forEach((rid) => {
        const ref = d.refs.get(rid)
        if (!ref || ref.clientId !== c.id) throw new Error('A picked reference does not belong to this client')
        const label = `R${refIds.length + 1}`
        refIds.push(rid)
        const base: Record<string, unknown> = { label, tags: ref.tags.length ? ref.tags : undefined, notes: ref.notes }
        if (ref.kind === 'url') {
          references.push({ ...base, link: ref.url })
          return
        }
        const loc = d.refs.location(rid)
        const name = ref.fileName ?? 'file'
        if (!loc?.filePath || !isInside(d.mediaDir, loc.filePath)) {
          skipped.push(`${label} ${name}: file is missing`)
          references.push({ ...base, file: name, read: false })
          return
        }
        const got = readRefFile(loc.filePath, `${label} (${storedName(loc.filePath)})`, budget)
        if (got.kind === 'attachment') {
          attachments.push(got.attachment)
          references.push({ ...base, file: name, attached: true })
        } else if (got.kind === 'text') {
          references.push({ ...base, file: name, text: got.text })
        } else {
          skipped.push(`${label} ${name}: ${got.reason}`)
          references.push({ ...base, file: name, read: false })
        }
      })

      const competitorIds: string[] = []
      const competitors = m.competitorIds.map((cid) => {
        const comp = d.competitors.get(cid)
        if (!comp || comp.clientId !== c.id) throw new Error('A picked competitor does not belong to this client')
        competitorIds.push(cid)
        return { label: `C${competitorIds.length}`, name: comp.name, handles: comp.handles.length ? comp.handles : undefined, notes: comp.notes }
      })

      const adIds: string[] = []
      const today = now().toISOString().slice(0, 10)
      const ads = m.adIds.slice(0, LIMITS.ads).map((aid) => {
        const ad = d.research.ad(aid)
        if (!ad || ad.clientId !== c.id) throw new Error('A picked ad does not belong to this client')
        adIds.push(aid)
        const competitor = ad.competitorId ? d.competitors.get(ad.competitorId)?.name : undefined
        return {
          label: `A${adIds.length}`,
          page: ad.pageName ?? undefined,
          competitor,
          text: ad.bodies.slice(0, 3).map((b) => b.slice(0, LIMITS.adBodyChars)),
          linkTitles: ad.titles.length ? ad.titles.slice(0, 3) : undefined,
          linkDescriptions: ad.descriptions.length ? ad.descriptions.slice(0, 2) : undefined,
          started: ad.startedAt ?? undefined,
          stopped: ad.stoppedAt ?? 'still running',
          platforms: ad.platforms.length ? ad.platforms : undefined,
          euReach: ad.euReach ?? undefined
        }
      })
      if (m.adIds.length > LIMITS.ads) skipped.push(`${m.adIds.length - LIMITS.ads} more ads: only ${LIMITS.ads} are sent per note`)

      const r = await d.claude.run({
        step: 'research',
        tier: TIER_FOR.research,
        promptName: 'research-summary',
        clientId: c.id,
        brandContext: brandProfile(c),
        userContent: material({
          focus: m.focus,
          today,
          references: references.length ? references : undefined,
          competitors: competitors.length ? competitors : undefined,
          ads: ads.length ? ads : undefined,
          skipped: skipped.length ? skipped : undefined
        }),
        attachments,
        schema: researchNoteDataSchema,
        jsonSchema: NOTE_JSON_SCHEMA,
        override: m.override
      })

      const title = m.focus ? m.focus.slice(0, 100) : `Research ${today}`
      const note = d.research.addNote({
        clientId: c.id,
        title,
        focus: m.focus,
        body: noteMarkdown(title, r.data),
        data: r.data,
        sources: { refIds, competitorIds, adIds, skipped }
      })
      d.logger.info('research note saved', note.id, `refs=${refIds.length} competitors=${competitorIds.length} ads=${adIds.length} files=${attachments.length}`)
      return { data: note, meta: r.meta }
    },

    /** One tiny search to check the saved token. Nothing is saved. */
    async testMeta(): Promise<{ ok: true; found: number }> {
      const token = d.getMetaToken()
      if (!token) throw new AdLibraryError('No Meta access token is saved yet.')
      const settings = d.settings.get()
      const found = await searchAdLibrary({
        token,
        version: settings.metaGraphVersion,
        countries: settings.adLibraryCountries,
        searchTerms: 'sale',
        activeStatus: 'ALL',
        limit: 1,
        fetch: d.fetch
      })
      return { ok: true, found: found.length }
    },

    rename(input: unknown): ResearchNote {
      const r = noteRenameSchema.parse(input)
      return d.research.rename(r.noteId, r.title)
    },

    /** Puts one of the note's gaps on the board as an idea card. */
    toIdea(input: unknown): ContentItem {
      const t = noteToIdeaSchema.parse(input)
      const note = d.research.note(t.noteId)
      if (!note) throw new Error('Research note not found')
      const gap = note.data?.gaps[t.gapIndex]
      if (!gap) throw new Error('That idea is not in this note')
      return d.content.create({
        clientId: note.clientId,
        title: gap.idea.slice(0, 200),
        hook: gap.hook || undefined,
        angle: gap.why || undefined,
        sourceType: 'reference',
        sourceId: note.id,
        notes: `From research note "${note.title}" (${note.createdAt.slice(0, 10)}).`
      })
    }
  }
}
export type ResearchService = ReturnType<typeof createResearchService>
