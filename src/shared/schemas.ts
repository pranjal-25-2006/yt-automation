import { z } from 'zod'
import { DEFAULT_MODELS, DEFAULT_PRICES, modelsSchema, pricesSchema } from './ai'
import { DEFAULT_META_GRAPH_VERSION, countryCodeSchema, metaGraphVersionSchema } from './research'

export const LANGUAGES = ['en', 'hi', 'hinglish'] as const
export const languageSchema = z.enum(LANGUAGES)
export type Language = z.infer<typeof languageSchema>

export const ASPECTS = ['9:16', '1:1', '4:5'] as const
export const aspectSchema = z.enum(ASPECTS)

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A2B3C')
const text = (max: number) => z.string().trim().max(max)

/** What the renderer sends to create or update a client. */
export const clientInputSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  industry: text(120).optional(),
  city: text(120).optional(),
  language: languageSchema.default('en'),
  brandColors: z.array(hex).max(8).default([]),
  fonts: z.array(text(80)).max(4).default([]),
  logoPath: z.string().max(1024).optional(),
  voiceNotes: text(4000).optional(),
  dos: z.array(text(300)).max(30).default([]),
  donts: z.array(text(300)).max(30).default([]),
  targetAudience: text(2000).optional(),
  offers: text(2000).optional(),
  monthlyBudgetInr: z.number().nonnegative().max(10_000_000).optional()
})
export type ClientInput = z.input<typeof clientInputSchema>
export type ClientInputParsed = z.output<typeof clientInputSchema>

export interface Client extends ClientInputParsed {
  id: string
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

/** App settings. Secrets are never part of this object. */
const settingsFields = {
  inrPerUsd: z.number().positive().max(1000),
  defaultAspect: aspectSchema,
  defaultLanguage: languageSchema,
  onboardingStep: z.number().int().min(0).max(5),
  onboardingDone: z.boolean(),
  /** Name recorded on approvals. */
  approverName: z.string().trim().max(80),
  /** Which way the app reaches Claude: an API key, or Claude Code on this laptop with the user's own plan. */
  aiBackend: z.enum(['api', 'claudeCode']),
  /** Model per tier. See shared/ai.ts. */
  aiModels: modelsSchema,
  /** USD per million tokens, per model. */
  aiPrices: pricesSchema,
  /** Meta Graph API version used for Ad Library searches. */
  metaGraphVersion: metaGraphVersionSchema,
  /** Countries searched in the Ad Library unless a search picks others. */
  adLibraryCountries: z.array(countryCodeSchema).min(1).max(10),
  /** Address of the client dashboard (a separate web app), or empty when not used. */
  dashboardUrl: z.union([z.literal(''), z.string().trim().url().max(300).regex(/^https?:\/\//, 'Use an https:// address')]),
  /** Look for a newer app version when the app opens and every 6 hours. Never downloads on its own. */
  autoCheckUpdates: z.boolean()
}
export const settingsSchema = z.object({
  inrPerUsd: settingsFields.inrPerUsd.default(85),
  defaultAspect: settingsFields.defaultAspect.default('9:16'),
  defaultLanguage: settingsFields.defaultLanguage.default('en'),
  onboardingStep: settingsFields.onboardingStep.default(0),
  onboardingDone: settingsFields.onboardingDone.default(false),
  approverName: settingsFields.approverName.default(''),
  aiBackend: settingsFields.aiBackend.default('api'),
  aiModels: settingsFields.aiModels.default(() => ({ ...DEFAULT_MODELS })),
  aiPrices: settingsFields.aiPrices.default(() => structuredClone(DEFAULT_PRICES)),
  metaGraphVersion: settingsFields.metaGraphVersion.default(DEFAULT_META_GRAPH_VERSION),
  adLibraryCountries: settingsFields.adLibraryCountries.default(() => ['IN']),
  dashboardUrl: settingsFields.dashboardUrl.default(''),
  autoCheckUpdates: settingsFields.autoCheckUpdates.default(true)
})
export type Settings = z.infer<typeof settingsSchema>
/**
 * Built from the fields without defaults on purpose: in Zod 4, partial() of a defaulted field
 * still fills the default, which would reset every setting the patch leaves out.
 */
export const settingsPatchSchema = z.object(settingsFields).partial().strict()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>

/** Names of secrets the app may keep in the OS keychain. Nothing else can be stored. */
export const SECRET_NAMES = ['anthropic_api_key', 'buffer_token', 'zernio_api_key', 'meta_access_token', 'dashboard_sync_token', 'blob_token'] as const
export const secretNameSchema = z.enum(SECRET_NAMES)
export type SecretName = z.infer<typeof secretNameSchema>

export const anthropicKeySchema = z
  .string()
  .trim()
  .min(20, 'That key looks too short')
  .max(300)
  .regex(/^sk-ant-[A-Za-z0-9_-]+$/, 'Anthropic keys start with sk-ant-')
