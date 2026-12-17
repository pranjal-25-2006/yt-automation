import { z } from 'zod'
import { aspectIdSchema, type Aspect } from './templates'

/**
 * Custom animation mode (Phase 9). Claude writes a new Remotion composition (TSX) from the
 * approved script. The code never runs in the app itself: it is checked here and in the main
 * process, compiled, and rendered by a separate worker inside a locked-down page.
 *
 * Every word on screen comes from "slots" (text the code reads from props), so a good animation
 * can be saved as a template and filled with new words later without calling Claude again.
 */

export const ANIMATION_FPS = 30
export const MAX_ANIMATION_SECONDS = 60
export const MIN_ANIMATION_SECONDS = 3
export const MAX_CODE_CHARS = 40_000
export const MAX_SLOTS = 16
export const MAX_SLOT_CHARS = 300
/** Automatic fixes after a failed check or render, then the error goes to the user (spec 3.4 B). */
export const MAX_AUTO_FIXES = 2

/** The only names the code may import from 'remotion'. No media, files, network or render control. */
export const ALLOWED_REMOTION = [
  'AbsoluteFill',
  'Sequence',
  'Series',
  'Loop',
  'Freeze',
  'useCurrentFrame',
  'useVideoConfig',
  'interpolate',
  'interpolateColors',
  'spring',
  'measureSpring',
  'Easing',
  'random'
] as const

/** The only names the code may import from 'react'. */
export const ALLOWED_REACT = ['default', 'useMemo', 'Fragment'] as const

/** HTML and SVG tags the code may draw. No links, frames, scripts, styles, images or forms. */
export const ALLOWED_TAGS = [
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'b', 'i', 'u', 'small', 'br', 'ul', 'ol', 'li', 'section',
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'linearGradient',
  'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'filter', 'feGaussianBlur', 'feOffset', 'feBlend', 'feMerge',
  'feMergeNode', 'feColorMatrix', 'feDropShadow'
] as const

/** Props that load or run something. Logos come in as a data URL through props, not by name. */
export const BANNED_ATTRIBUTES = [
  'dangerouslySetInnerHTML', 'href', 'xlinkHref', 'src', 'srcSet', 'action', 'formAction', 'ref', 'srcDoc', 'data', 'poster', 'background'
] as const

/**
 * Globals the code may not name. They are also shadowed (set to undefined) when the code runs,
 * so a slip past the check still finds nothing.
 */
export const SHADOWED_GLOBALS = [
  'window', 'self', 'globalThis', 'document', 'top', 'parent', 'frames', 'opener', 'navigator', 'location', 'history',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'ServiceWorker', 'importScripts',
  'Function', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask',
  'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'cookieStore', 'Image', 'Audio', 'Option', 'FontFace',
  'Blob', 'File', 'FileReader', 'URL', 'Request', 'Response', 'Headers', 'Reflect', 'Proxy', 'WebAssembly',
  'postMessage', 'open', 'close', 'alert', 'confirm', 'prompt', 'print', 'Notification', 'BroadcastChannel',
  'MessageChannel', 'crypto', 'performance', 'process', 'Buffer', 'global', 'remotion_inputProps', 'ReactDOM'
] as const

/** The only names the code may import from 'yta': a safe way to show the client's logo. */
export const ALLOWED_YTA = ['Logo'] as const

/** Text that may not appear in any string in the code: links, CSS urls, script tricks. */
export const BANNED_IN_STRINGS = ['://', 'javascript:', 'url(', 'proxy', 'constructor', '__proto__', 'prototype', '@import', 'expression('] as const

/** Names that are refused anywhere: as a variable, a property or inside a string. */
export const BANNED_WORDS = [
  'eval', 'constructor', '__proto__', 'prototype', 'prepareStackTrace', 'captureStackTrace', 'defineProperty',
  'setPrototypeOf', 'getPrototypeOf', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc', 'proxy',
  'delayRender', 'continueRender', 'staticFile', '__defineGetter__', '__lookupGetter__', 'require', 'module', 'exports'
] as const

export const slotKeySchema = z.string().regex(/^[a-z][a-zA-Z0-9]{0,30}$/, 'Slot keys are short camelCase words')

export const animationSlotSchema = z.object({
  key: slotKeySchema,
  label: z.string().trim().min(1).max(60),
  text: z.string().max(MAX_SLOT_CHARS),
  maxChars: z.number().int().min(1).max(MAX_SLOT_CHARS)
})
export type AnimationSlot = z.infer<typeof animationSlotSchema>

/** What Claude sends back. Checked here first, then by the code check in the main process. */
export const animationAnswerSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    durationSeconds: z.number().min(MIN_ANIMATION_SECONDS).max(MAX_ANIMATION_SECONDS),
    slots: z.array(animationSlotSchema).min(1).max(MAX_SLOTS),
    code: z.string().min(50).max(MAX_CODE_CHARS),
    notes: z.string().max(400)
  })
  .superRefine((a, ctx) => {
    const keys = new Set<string>()
    for (const s of a.slots) {
      if (keys.has(s.key)) ctx.addIssue({ code: 'custom', message: `Slot "${s.key}" is listed twice` })
      keys.add(s.key)
      if (s.text.length > s.maxChars) ctx.addIssue({ code: 'custom', message: `Slot "${s.key}" is longer than its maxChars` })
    }
  })
export type AnimationAnswer = z.infer<typeof animationAnswerSchema>

export const animationJsonSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'durationSeconds', 'slots', 'code', 'notes'],
  properties: {
    title: { type: 'string' },
    durationSeconds: { type: 'number' },
    slots: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'label', 'text', 'maxChars'],
        properties: { key: { type: 'string' }, label: { type: 'string' }, text: { type: 'string' }, maxChars: { type: 'integer' } }
      }
    },
    code: { type: 'string' },
    notes: { type: 'string' }
  }
}

export interface Animation {
  id: string
  clientId: string
  contentItemId: string | null
  title: string
  aspect: Aspect
  durationS: number
  code: string
  slots: AnimationSlot[]
  /** Automatic fixes Claude made to reach this code (0 to MAX_AUTO_FIXES). */
  fixes: number
  /** Why the checks refused this code, when they did. */
  error: string | null
  notes: string | null
  /** Set when the user saved it as a reusable template. */
  templateName: string | null
  /** The template this one was filled from, if any. */
  fromTemplateId: string | null
  createdAt: string
  updatedAt: string
}

/** Values the code reads at render time. Never code: plain words and colours. */
export interface AnimationRuntimeProps {
  slots: Record<string, string>
  colors: { primary: string; accent: string; background: string; text: string }
  /** The client's logo as a data URL, or null. The page can't load files or links. */
  logo: string | null
}

/** Everything the render worker needs. The code here is the compiled JavaScript, not the TSX. */
export interface AnimationRenderInput extends AnimationRuntimeProps {
  compiled: string
  width: number
  height: number
  fps: number
  durationInFrames: number
}

export const writeAnimationSchema = z.object({
  contentItemId: z.string().uuid(),
  aspect: aspectIdSchema,
  durationSeconds: z.number().min(MIN_ANIMATION_SECONDS).max(MAX_ANIMATION_SECONDS).optional(),
  direction: z.string().trim().max(1000).optional(),
  override: z.boolean().optional()
})
export type WriteAnimationInput = z.infer<typeof writeAnimationSchema>

export type ReviseAnimationInput = { animationId: string; direction: string; override?: boolean }
export const reviseAnimationSchema = z.object({
  animationId: z.string().uuid(),
  direction: z.string().trim().min(1).max(1000),
  override: z.boolean().optional()
})

export const fromTemplateSchema = z.object({
  templateId: z.string().uuid(),
  contentItemId: z.string().uuid(),
  slots: z.record(z.string(), z.string().max(MAX_SLOT_CHARS)).default({})
})
export type FromTemplateInput = z.input<typeof fromTemplateSchema>

export const setSlotsSchema = z.object({
  videoId: z.string().uuid(),
  slots: z.record(z.string(), z.string().max(MAX_SLOT_CHARS))
})

export const saveTemplateSchema = z.object({
  animationId: z.string().uuid(),
  name: z.string().trim().min(1).max(60)
})

/** Default colours when the brand profile has fewer than two. */
export function runtimeColors(brand: string[]): AnimationRuntimeProps['colors'] {
  const hex = (s: string | undefined, d: string) => (s && /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : d)
  return { primary: hex(brand[0], '#ff5a3c'), accent: hex(brand[1], '#ffd166'), background: '#0f1115', text: '#ffffff' }
}

/** Slot values for rendering, trimmed to each slot's limit. */
export function slotValues(slots: AnimationSlot[], values?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of slots) out[s.key] = (values?.[s.key] ?? s.text).slice(0, s.maxChars)
  return out
}
