import { z } from 'zod'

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
export const settingsSchema = z.object({
  inrPerUsd: z.number().positive().max(1000).default(85),
  defaultAspect: aspectSchema.default('9:16'),
  defaultLanguage: languageSchema.default('en'),
  onboardingStep: z.number().int().min(0).max(5).default(0),
  onboardingDone: z.boolean().default(false)
})
export type Settings = z.infer<typeof settingsSchema>
export const settingsPatchSchema = settingsSchema.partial().strict()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>

/** Names of secrets the app may keep in the OS keychain. Nothing else can be stored. */
export const SECRET_NAMES = ['anthropic_api_key', 'buffer_token', 'zernio_api_key', 'meta_access_token'] as const
export const secretNameSchema = z.enum(SECRET_NAMES)
export type SecretName = z.infer<typeof secretNameSchema>

export const anthropicKeySchema = z
  .string()
  .trim()
  .min(20, 'That key looks too short')
  .max(300)
  .regex(/^sk-ant-[A-Za-z0-9_-]+$/, 'Anthropic keys start with sk-ant-')
