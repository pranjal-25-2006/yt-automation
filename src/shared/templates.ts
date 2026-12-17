import { z } from 'zod'

/**
 * Video templates (Phase 4). Shared by the main process (validation, rendering), the screens
 * (forms, preview) and the Remotion compositions in src/templates. Claude fills these props as
 * JSON; nothing is rendered until the props pass these schemas.
 */

export const FPS = 30

export const ASPECT_SIZES = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 }
} as const
export type Aspect = keyof typeof ASPECT_SIZES
export const ASPECT_LIST = Object.keys(ASPECT_SIZES) as Aspect[]
export const aspectIdSchema = z.enum(['9:16', '1:1', '4:5'])
/** Composition ids can't hold ':' so 9:16 becomes 9x16. */
export const compositionId = (template: TemplateId, aspect: Aspect) => `${template}-${aspect.replace(':', 'x')}`

export const TEMPLATE_IDS = ['talking-head', 'product-showcase', 'text-explainer', 'before-after', 'testimonial'] as const
export const templateIdSchema = z.enum(TEMPLATE_IDS)
export type TemplateId = z.infer<typeof templateIdSchema>

export const CAPTION_PRESETS = ['bold-pop', 'clean', 'boxed'] as const
export const captionPresetSchema = z.enum(CAPTION_PRESETS)
export type CaptionPreset = z.infer<typeof captionPresetSchema>
export const CAPTION_PRESET_LABELS: Record<CaptionPreset, string> = {
  'bold-pop': 'Bold pop (word by word)',
  clean: 'Clean lines',
  boxed: 'Brand box'
}

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A2B3C')
const line = (max: number) => z.string().trim().max(max)
/** An asset is referenced by its id in the app's media library, never by a file path. */
export const assetIdSchema = z.string().uuid('Pick a file from the media library')

export const colorsSchema = z.object({
  primary: hex.default('#E8483B'),
  accent: hex.default('#FFC83D'),
  background: hex.default('#101014'),
  text: hex.default('#FFFFFF')
})
export type TemplateColors = z.infer<typeof colorsSchema>

/** Parts every template shares: brand colours, logo, music, voiceover, captions and the end card. */
const common = {
  colors: colorsSchema.prefault({}),
  logo: assetIdSchema.optional(),
  music: assetIdSchema.optional(),
  musicVolume: z.number().min(0).max(1).default(0.25),
  voiceover: assetIdSchema.optional(),
  captions: z
    .object({ on: z.boolean().default(true), preset: captionPresetSchema.default('bold-pop') })
    .prefault({}),
  ctaText: line(80).default(''),
  ctaSub: line(80).default(''),
  endCardS: z.number().min(0).max(5).default(2)
}

export const talkingHeadSchema = z.object({
  ...common,
  footage: assetIdSchema,
  trimStartS: z.number().min(0).max(3600).default(0),
  /** Seconds of footage to use. Empty means the rest of the clip, up to 180 s. */
  lengthS: z.number().min(1).max(180).optional(),
  title: line(70).default(''),
  name: line(50).default(''),
  role: line(60).default('')
})

export const productShowcaseSchema = z.object({
  ...common,
  images: z.array(assetIdSchema).min(1, 'Add at least one product image').max(8),
  productName: line(60).min(1, 'Name the product'),
  price: line(30).default(''),
  features: z.array(line(60)).max(4).default([]),
  secondsPerImage: z.number().min(1).max(8).default(2.5)
})

export const textExplainerSchema = z.object({
  ...common,
  slides: z
    .array(z.object({ text: line(140).min(1, 'Slides need text'), sub: line(120).default(''), seconds: z.number().min(1).max(10).default(3) }))
    .min(1)
    .max(12),
  backgroundImage: assetIdSchema.optional(),
  style: z.enum(['gradient', 'solid']).default('gradient')
})

export const beforeAfterSchema = z.object({
  ...common,
  before: assetIdSchema,
  after: assetIdSchema,
  beforeLabel: line(30).default('Before'),
  afterLabel: line(30).default('After'),
  headline: line(80).default(''),
  transition: z.enum(['wipe', 'split']).default('wipe'),
  holdS: z.number().min(1).max(8).default(2.5)
})

export const testimonialSchema = z.object({
  ...common,
  quote: line(320).min(1, 'Add the quote'),
  author: line(60).min(1, 'Who said it?'),
  role: line(60).default(''),
  rating: z.number().int().min(0).max(5).default(5),
  photo: assetIdSchema.optional(),
  holdS: z.number().min(3).max(15).default(6)
})

export const TEMPLATE_SCHEMAS = {
  'talking-head': talkingHeadSchema,
  'product-showcase': productShowcaseSchema,
  'text-explainer': textExplainerSchema,
  'before-after': beforeAfterSchema,
  testimonial: testimonialSchema
} as const

export type TemplateProps = {
  'talking-head': z.output<typeof talkingHeadSchema>
  'product-showcase': z.output<typeof productShowcaseSchema>
  'text-explainer': z.output<typeof textExplainerSchema>
  'before-after': z.output<typeof beforeAfterSchema>
  testimonial: z.output<typeof testimonialSchema>
}
export type AnyTemplateProps = TemplateProps[TemplateId]

export const TEMPLATE_INFO: Record<TemplateId, { label: string; blurb: string }> = {
  'talking-head': { label: 'Talking head with captions', blurb: 'Your footage, captions from the speech, title and name card.' },
  'product-showcase': { label: 'Product showcase', blurb: 'Product photos with motion, price, features and a call to action.' },
  'text-explainer': { label: 'Text explainer', blurb: 'Bold on-screen text slides, one idea each, over brand colours.' },
  'before-after': { label: 'Before and after', blurb: 'Two photos or clips with a wipe or split, and labels.' },
  testimonial: { label: 'Testimonial or quote', blurb: 'A customer quote with name, rating and photo.' }
}

/** Kind of file each asset slot takes, so the screens can offer the right files. */
export type AssetKind = 'video' | 'image' | 'audio'
export const ASSET_SLOTS: Record<TemplateId, Record<string, { kinds: AssetKind[]; many?: boolean; required?: boolean; label: string }>> = {
  'talking-head': { footage: { kinds: ['video'], required: true, label: 'Footage' } },
  'product-showcase': { images: { kinds: ['image'], many: true, required: true, label: 'Product images' } },
  'text-explainer': { backgroundImage: { kinds: ['image'], label: 'Background image' } },
  'before-after': { before: { kinds: ['image', 'video'], required: true, label: 'Before' }, after: { kinds: ['image', 'video'], required: true, label: 'After' } },
  testimonial: { photo: { kinds: ['image'], label: 'Customer photo' } }
}
export const COMMON_SLOTS: Record<string, { kinds: AssetKind[]; label: string }> = {
  logo: { kinds: ['image'], label: 'Logo' },
  music: { kinds: ['audio'], label: 'Music' },
  voiceover: { kinds: ['audio', 'video'], label: 'Voiceover' }
}

/** Every asset id the props point at. */
export function assetIdsOf(template: TemplateId, props: Record<string, unknown>): string[] {
  const keys = [...Object.keys(ASSET_SLOTS[template]), ...Object.keys(COMMON_SLOTS)]
  const ids: string[] = []
  for (const k of keys) {
    const v = props[k]
    if (typeof v === 'string') ids.push(v)
    else if (Array.isArray(v)) ids.push(...v.filter((x): x is string => typeof x === 'string'))
  }
  return [...new Set(ids)]
}

export function parseTemplateProps<T extends TemplateId>(template: T, props: unknown): TemplateProps[T] {
  return TEMPLATE_SCHEMAS[template].parse(props) as TemplateProps[T]
}

/** What the compositions get besides the props: resolved files and caption words. */
export interface ResolvedAsset {
  url: string
  kind: AssetKind
  durationS?: number | null
  width?: number | null
  height?: number | null
}
export interface CaptionWord {
  text: string
  startMs: number
  endMs: number
}
export interface RenderInput {
  template: TemplateId
  props: AnyTemplateProps
  assets: Record<string, ResolvedAsset>
  /** Caption words keyed by asset id (footage or voiceover). */
  captions: Record<string, CaptionWord[]>
}

export const captionWordSchema = z.object({ text: z.string().max(200), startMs: z.number().min(0), endMs: z.number().min(0) })

/** Length of the main part of each template, before the end card, in seconds. */
export function bodySeconds(input: Pick<RenderInput, 'template' | 'props' | 'assets'>): number {
  const { template, assets } = input
  switch (template) {
    case 'talking-head': {
      const p = input.props as TemplateProps['talking-head']
      const clip = assets[p.footage]?.durationS ?? 15
      const rest = Math.max(1, clip - p.trimStartS)
      return Math.min(180, p.lengthS ? Math.min(p.lengthS, rest) : rest)
    }
    case 'product-showcase': {
      const p = input.props as TemplateProps['product-showcase']
      return 1.5 + p.images.length * p.secondsPerImage
    }
    case 'text-explainer': {
      const p = input.props as TemplateProps['text-explainer']
      return p.slides.reduce((s, x) => s + x.seconds, 0)
    }
    case 'before-after': {
      const p = input.props as TemplateProps['before-after']
      return p.holdS * 2 + 1.2 + (p.headline ? 1.5 : 0)
    }
    case 'testimonial': {
      const p = input.props as TemplateProps['testimonial']
      return p.holdS
    }
  }
}

export function durationInFrames(input: Pick<RenderInput, 'template' | 'props' | 'assets'>): number {
  const end = input.props.ctaText ? input.props.endCardS : 0
  return Math.max(FPS, Math.round((bodySeconds(input) + end) * FPS))
}

/** Sample props per template, used for the setup check, tests and the starting form. */
export function sampleProps(template: TemplateId, ids: { video?: string; image?: string; image2?: string }): unknown {
  const base = { ctaText: 'DM us to order', ctaSub: 'Link in bio', endCardS: 1.5 }
  switch (template) {
    case 'talking-head':
      return { ...base, footage: ids.video, title: 'Weekend special', name: 'Asha', role: 'Founder' }
    case 'product-showcase':
      return { ...base, images: [ids.image, ids.image2 ?? ids.image], productName: 'Cold coffee', price: '₹99', features: ['Fresh every order', 'Less sugar option'], secondsPerImage: 1.5 }
    case 'text-explainer':
      return { ...base, slides: [{ text: '₹99 में कोल्ड कॉफी', sub: 'Bhopal', seconds: 1.5 }, { text: 'Fresh, har order pe', seconds: 1.5 }] }
    case 'before-after':
      return { ...base, before: ids.image, after: ids.image2 ?? ids.image, headline: 'One photo, full ad', holdS: 1 }
    case 'testimonial':
      return { ...base, quote: 'Trial fitting was quick and the lehenga fit perfectly.', author: 'Neha S.', role: 'Bride, Surat', holdS: 3 }
  }
}

// ---- Video records (the videos table) -------------------------------------------------------

export const VIDEO_STATUSES = ['draft', 'rendering', 'ready', 'failed', 'approved', 'rejected'] as const
export type VideoStatus = (typeof VIDEO_STATUSES)[number]

export interface VideoVersion {
  id: string
  contentItemId: string
  version: number
  /** 'custom' versions are Claude-written animations: template is null and props hold animationId and slot text. */
  mode: 'template' | 'custom'
  template: TemplateId | null
  aspect: Aspect
  props: Record<string, unknown>
  status: VideoStatus
  filePath: string | null
  fileName: string | null
  progress: number | null
  error: string | null
  durationS: number | null
  sizeBytes: number | null
  reviewAt: string | null
  createdAt: string
  updatedAt: string
}

export const videoCreateSchema = z.object({
  contentItemId: z.string().uuid(),
  template: templateIdSchema,
  aspect: aspectIdSchema.default('9:16'),
  props: z.record(z.string(), z.unknown()).default({})
})
export const videoUpdateSchema = z.object({
  videoId: z.string().uuid(),
  aspect: aspectIdSchema.optional(),
  props: z.record(z.string(), z.unknown())
})
export const videoFillSchema = z.object({
  videoId: z.string().uuid(),
  instruction: z.string().trim().max(1000).optional(),
  overrideBudget: z.boolean().default(false)
})

// ---- Media library ---------------------------------------------------------------------------

export interface MediaAsset {
  id: string
  clientId: string
  contentItemId: string | null
  kind: AssetKind
  name: string
  sizeBytes: number
  durationS: number | null
  width: number | null
  height: number | null
  hasCaptions: boolean
  createdAt: string
}

export const MEDIA_EXT: Record<AssetKind, string[]> = {
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv'],
  image: ['jpg', 'jpeg', 'png', 'webp'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus']
}
export function kindOfFile(name: string): AssetKind | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  for (const k of Object.keys(MEDIA_EXT) as AssetKind[]) if (MEDIA_EXT[k].includes(ext)) return k
  return null
}

// ---- Video engine status ---------------------------------------------------------------------

export const WHISPER_MODELS = ['base', 'small'] as const
export type WhisperModel = (typeof WHISPER_MODELS)[number]

export interface EngineStatus {
  ffmpeg: { ok: boolean; version: string | null }
  browser: { ok: boolean; detail: string }
  templates: { ok: boolean; detail: string }
  whisper: { binary: boolean; model: WhisperModel | null; detail: string }
  busy: string | null
}

/** Groups words into short pages that fit on screen. */
export function captionPages(words: CaptionWord[], preset: CaptionPreset): CaptionWord[][] {
  const maxWords = preset === 'bold-pop' ? 3 : 7
  const maxChars = preset === 'bold-pop' ? 22 : 38
  const pages: CaptionWord[][] = []
  let cur: CaptionWord[] = []
  for (const w0 of words) {
    const w = { ...w0, text: w0.text.trim() }
    if (!w.text) continue
    const prev = cur[cur.length - 1]
    const chars = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length
    if (cur.length && (cur.length >= maxWords || chars > maxChars || (prev && w.startMs - prev.endMs > 600))) {
      pages.push(cur)
      cur = []
    }
    cur.push(w)
  }
  if (cur.length) pages.push(cur)
  return pages
}
