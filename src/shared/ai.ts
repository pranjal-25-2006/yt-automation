import { z } from 'zod'

/** Same values as LANGUAGES in schemas.ts; kept here so the two files don't import each other. */
const languageSchema = z.enum(['en', 'hi', 'hinglish'])

/**
 * Model routing and prices. This is the one place model names live.
 * The user can change both in Settings > Models and prices; these are the defaults.
 */
export const TIERS = ['fast', 'standard', 'strong'] as const
export type Tier = (typeof TIERS)[number]

/** Which tier each kind of work uses. Cheap for formatting, mid for scripts, strongest only for animation code. */
export const TIER_FOR = {
  caption: 'fast',
  metadata: 'fast',
  templateProps: 'fast',
  script: 'standard',
  hooks: 'standard',
  section: 'standard',
  research: 'standard',
  ideas: 'standard',
  style: 'standard',
  report: 'standard',
  animation: 'strong'
} as const satisfies Record<string, Tier>

export const DEFAULT_MODELS: Record<Tier, string> = {
  fast: 'claude-haiku-5-5',
  standard: 'claude-sonnet-5-5',
  strong: 'claude-opus-5-5'
}

/** Effort per tier. Lower effort means fewer tokens. */
export const TIER_EFFORT: Record<Tier, 'low' | 'medium' | 'high'> = { fast: 'low', standard: 'medium', strong: 'high' }

/** Models that accept the server-side refusal fallback. Others just report the refusal. */
export const FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5'])

const usd = z.number().nonnegative().max(1000)
/** USD per million tokens. */
export const modelPriceSchema = z.object({ input: usd, output: usd, cacheRead: usd, cacheWrite: usd }).strict()
export type ModelPrice = z.infer<typeof modelPriceSchema>

/** Anthropic list prices per million tokens, Dec 2026. Update in Settings when they change. */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }
}

export const modelIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9.-]*$/, 'Model names use lowercase letters, numbers, dots and dashes')
export const modelsSchema = z.object({ fast: modelIdSchema, standard: modelIdSchema, strong: modelIdSchema }).strict()
export const pricesSchema = z.record(modelIdSchema, modelPriceSchema).refine((p) => Object.keys(p).length <= 30, 'Too many models')

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** Cost of one call in USD from a price table entry. */
export function costUsd(u: TokenUsage, p: ModelPrice): number {
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000
}

// ---------- Scripts ----------

const line = (max: number) => z.string().trim().max(max)
export const beatSchema = z
  .object({
    onScreenText: line(140),
    voiceover: line(600),
    visual: line(400)
  })
  .strict()
export type Beat = z.infer<typeof beatSchema>

const hashtag = z
  .string()
  .trim()
  .transform((t) => t.replace(/^#+/, '').replace(/\s+/g, ''))
  .pipe(z.string().min(1).max(60))

/** The structured script. Stored as JSON in scripts.body. */
export const scriptBodySchema = z
  .object({
    hook: line(300).min(1, 'The hook is empty'),
    hookVariants: z.array(line(300).min(1)).length(3, 'Need exactly 3 hook options'),
    beats: z.array(beatSchema).min(2, 'Need at least 2 beats').max(12, 'At most 12 beats'),
    cta: line(300).min(1, 'The CTA is empty'),
    caption: line(2200),
    hashtags: z.array(hashtag).max(30),
    durationS: z.number().int().min(5).max(180)
  })
  .strict()
export type ScriptBody = z.infer<typeof scriptBodySchema>

/** Sections that can be regenerated on their own. */
export const SCRIPT_SECTIONS = ['hooks', 'beats', 'cta', 'caption'] as const
export type ScriptSection = (typeof SCRIPT_SECTIONS)[number]

export const SCRIPT_STATUSES = ['draft', 'in_review', 'approved', 'rejected'] as const
export type ScriptStatus = (typeof SCRIPT_STATUSES)[number]
export const SCRIPT_SOURCES = ['generated', 'edited', 'section', 'hook_choice'] as const
export type ScriptSource = (typeof SCRIPT_SOURCES)[number]

export interface ScriptVersion {
  id: string
  contentItemId: string
  version: number
  language: z.infer<typeof languageSchema>
  durationTargetS: number | null
  status: ScriptStatus
  source: ScriptSource
  changeNote: string | null
  body: ScriptBody
  createdAt: string
}

export const DURATIONS = [15, 30, 45, 60, 90] as const
const uuid = z.string().uuid()

export const generateScriptSchema = z
  .object({
    contentItemId: uuid,
    language: languageSchema,
    durationS: z.number().int().min(5).max(180),
    /** Optional extra direction from the user. */
    direction: z.string().trim().max(1000).optional(),
    /** Run even though the client's monthly budget is used up. */
    override: z.boolean().default(false)
  })
  .strict()
export type GenerateScriptInput = z.input<typeof generateScriptSchema>

export const regenerateSectionSchema = z
  .object({
    scriptId: uuid,
    section: z.enum(SCRIPT_SECTIONS),
    instruction: z.string().trim().max(1000).optional(),
    override: z.boolean().default(false)
  })
  .strict()
export type RegenerateSectionInput = z.input<typeof regenerateSectionSchema>

export const editScriptSchema = z
  .object({ scriptId: uuid, body: scriptBodySchema, note: z.string().trim().max(200).optional() })
  .strict()
export type EditScriptInput = z.input<typeof editScriptSchema>

export const chooseHookSchema = z.object({ scriptId: uuid, index: z.number().int().min(0).max(2) }).strict()
export const scriptApproveSchema = z
  .object({ scriptId: uuid, approvedBy: z.string().trim().min(1, 'Add your name').max(80), comments: z.string().trim().max(2000).optional() })
  .strict()
export const scriptChangesSchema = z
  .object({ scriptId: uuid, by: z.string().trim().min(1, 'Add your name').max(80), comments: z.string().trim().min(1, 'Say what to change').max(2000) })
  .strict()

/** What a Claude-backed action returns besides its data. */
export interface AiMeta {
  /** Shown when the client is at 80% or more of its monthly budget. */
  budgetWarning?: string
  costInr: number
  calls: number
}
export interface AiResult<T> {
  data: T
  meta: AiMeta
}

/** Error text prefix the renderer checks to offer the override button. */
export const BUDGET_BLOCKED = 'BUDGET_BLOCKED:'

export interface BudgetStatus {
  budgetInr: number | null
  spentInr: number
  /** spent / budget, null without a budget. */
  ratio: number | null
  level: 'none' | 'ok' | 'warn' | 'blocked'
}

// ---------- Costs dashboard ----------

export const USAGE_STEPS = ['script', 'hooks', 'section', 'caption', 'research', 'template_props', 'animation', 'report', 'other'] as const
export type UsageStep = (typeof USAGE_STEPS)[number]

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must look like 2026-12')

export interface CostSummary {
  month: string
  totalInr: number
  totalUsd: number
  calls: number
  byClient: Array<{ clientId: string | null; clientName: string; inr: number; calls: number; budgetInr: number | null; ratio: number | null }>
  byItem: Array<{ contentItemId: string; title: string; clientName: string; inr: number; calls: number }>
  byStep: Array<{ step: string; inr: number; calls: number }>
  byMonth: Array<{ month: string; inr: number }>
  recent: Array<{ createdAt: string; clientName: string; step: string; model: string; inr: number; tokensIn: number; tokensOut: number; override: boolean }>
}
