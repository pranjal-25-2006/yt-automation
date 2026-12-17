import { z } from 'zod'
import {
  TIER_FOR,
  scriptBodySchema,
  type AiResult,
  type ScriptBody,
  type ScriptSection,
  type ScriptVersion,
  type GenerateScriptInput,
  type RegenerateSectionInput
} from '@shared/ai'
import { generateScriptSchema, regenerateSectionSchema } from '@shared/ai'
import type { Client } from '@shared/schemas'
import type { BriefsRepo } from '../db/repos/briefs'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { ClaudeService } from '../ai/claude'
import type { ResearchRepo } from '../db/repos/research'
import { noteForScripts } from '@shared/research'

const LANGUAGE_NAMES = { en: 'English', hi: 'Hindi (Devanagari script)', hinglish: 'Hinglish (Hindi in Roman script mixed with English)' }

// JSON schemas sent to the API. Lengths and counts are checked by Zod afterwards.
const str = { type: 'string' }
const strArr = { type: 'array', items: str }
const beatJson = {
  type: 'object',
  additionalProperties: false,
  required: ['onScreenText', 'voiceover', 'visual'],
  properties: { onScreenText: str, voiceover: str, visual: str }
}
const obj = (props: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(props),
  properties: props
})
export const JSON_SCHEMAS = {
  full: obj({ hook: str, hookVariants: strArr, beats: { type: 'array', items: beatJson }, cta: str, caption: str, hashtags: strArr, durationS: { type: 'integer' } }),
  hooks: obj({ hookVariants: strArr }),
  beats: obj({ beats: { type: 'array', items: beatJson } }),
  cta: obj({ cta: str }),
  caption: obj({ caption: str, hashtags: strArr })
}

const shape = scriptBodySchema.shape
const SECTION_ZOD = {
  hooks: z.object({ hookVariants: shape.hookVariants }).strict(),
  beats: z.object({ beats: shape.beats }).strict(),
  cta: z.object({ cta: shape.cta }).strict(),
  caption: z.object({ caption: shape.caption, hashtags: shape.hashtags }).strict()
} as const

/** The brand profile Claude sees. Same text for every call for a client, so it caches. */
export function brandProfile(c: Client): string {
  const lines = [
    `Brand: ${c.name}`,
    c.industry && `Industry: ${c.industry}`,
    c.city && `City: ${c.city}`,
    `Main language: ${LANGUAGE_NAMES[c.language]}`,
    c.targetAudience && `Target audience: ${c.targetAudience}`,
    c.offers && `Offers and products: ${c.offers}`,
    c.voiceNotes && `Voice: ${c.voiceNotes}`,
    c.dos.length ? `Do: ${c.dos.join('; ')}` : '',
    c.donts.length ? `Don't: ${c.donts.join('; ')}` : ''
  ]
  return lines.filter(Boolean).join('\n')
}

/** Material goes in as JSON inside tags. "</" is escaped so the text can't close the tag. */
export function material(fields: Record<string, unknown>): string {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== ''))
  return `<client_material>\n${JSON.stringify(clean, null, 2).replace(/<\//g, '<\\/')}\n</client_material>`
}

export interface ScriptServiceDeps {
  claude: ClaudeService
  scripts: ScriptsRepo
  content: ContentRepo
  clients: ClientsRepo
  briefs: BriefsRepo
  /** When given, the client's newest research note goes into every new script. */
  research?: ResearchRepo
}

/** Script writing on top of the Claude service. Every result is saved as a new version. */
export function createScriptService(d: ScriptServiceDeps) {
  function context(contentItemId: string) {
    const item = d.content.get(contentItemId)
    if (!item) throw new Error('Content item not found')
    if (!['idea', 'scripting', 'script_review'].includes(item.status)) {
      throw new Error('This card is past script review. Move it back to Scripting to rewrite the script.')
    }
    const client = d.clients.get(item.clientId)
    if (!client) throw new Error('Client not found')
    const brief = item.briefId ? d.briefs.get(item.briefId) : undefined
    return { item, client, brief }
  }

  return {
    async generate(input: GenerateScriptInput): Promise<AiResult<ScriptVersion>> {
      const g = generateScriptSchema.parse(input)
      const { item, client, brief } = context(g.contentItemId)
      const r = await d.claude.run({
        step: 'script',
        tier: TIER_FOR.script,
        promptName: 'script-writer',
        clientId: client.id,
        contentItemId: item.id,
        brandContext: brandProfile(client),
        userContent: material({
          mode: 'full',
          content: { title: item.title, hookIdea: item.hook, angle: item.angle, format: item.format, notes: item.notes },
          brief: brief && { goal: brief.goal, platform: brief.platform, format: brief.format, keyMessage: brief.keyMessage, cta: brief.cta },
          research: (() => {
            const note = d.research?.latest(client.id)
            return note ? noteForScripts(note) : undefined
          })(),
          language: g.language,
          duration_seconds: g.durationS,
          direction: g.direction
        }),
        schema: scriptBodySchema,
        jsonSchema: JSON_SCHEMAS.full,
        override: g.override
      })
      const body: ScriptBody = { ...r.data, durationS: g.durationS }
      const saved = d.scripts.addVersion({
        contentItemId: item.id,
        language: g.language,
        durationTargetS: g.durationS,
        body,
        source: 'generated',
        changeNote: g.direction ? `Generated: ${g.direction.slice(0, 150)}` : 'Generated'
      })
      if (item.status === 'idea') d.content.move({ id: item.id, status: 'scripting', index: 100_000 })
      return { data: saved, meta: r.meta }
    },

    async regenerateSection(input: RegenerateSectionInput): Promise<AiResult<ScriptVersion>> {
      const s = regenerateSectionSchema.parse(input)
      const current = d.scripts.mustGet(s.scriptId)
      const { item, client } = context(current.contentItemId)
      const section: ScriptSection = s.section
      const common = {
        clientId: client.id,
        contentItemId: item.id,
        brandContext: brandProfile(client),
        override: s.override
      }
      const base = { current_script: current.body, language: current.language, instruction: s.instruction }
      let body: ScriptBody
      let meta
      if (section === 'hooks') {
        const r = await d.claude.run({ ...common, step: 'hooks', tier: TIER_FOR.hooks, promptName: 'hook-variants', userContent: material(base), schema: SECTION_ZOD.hooks, jsonSchema: JSON_SCHEMAS.hooks })
        body = { ...current.body, hookVariants: r.data.hookVariants, hook: r.data.hookVariants[0]! }
        meta = r.meta
      } else if (section === 'caption') {
        const r = await d.claude.run({ ...common, step: 'caption', tier: TIER_FOR.caption, promptName: 'caption-hashtags', userContent: material(base), schema: SECTION_ZOD.caption, jsonSchema: JSON_SCHEMAS.caption })
        body = { ...current.body, ...r.data }
        meta = r.meta
      } else {
        const userContent = material({ ...base, mode: 'section', section, duration_seconds: current.body.durationS, direction: s.instruction })
        if (section === 'beats') {
          const r = await d.claude.run({ ...common, step: 'section', tier: TIER_FOR.section, promptName: 'script-writer', userContent, schema: SECTION_ZOD.beats, jsonSchema: JSON_SCHEMAS.beats })
          body = { ...current.body, beats: r.data.beats }
          meta = r.meta
        } else {
          const r = await d.claude.run({ ...common, step: 'section', tier: TIER_FOR.section, promptName: 'script-writer', userContent, schema: SECTION_ZOD.cta, jsonSchema: JSON_SCHEMAS.cta })
          body = { ...current.body, cta: r.data.cta }
          meta = r.meta
        }
      }
      const label = { hooks: 'hooks', beats: 'beats', cta: 'CTA', caption: 'caption and hashtags' }[section]
      const saved = d.scripts.addVersion({
        contentItemId: item.id,
        language: current.language,
        durationTargetS: current.durationTargetS,
        body,
        source: 'section',
        changeNote: `New ${label} from v${current.version}${s.instruction ? `: ${s.instruction.slice(0, 120)}` : ''}`
      })
      return { data: saved, meta }
    },

    /** A manual edit. Saved as a new version; the old one stays in history. */
    edit(scriptId: string, body: ScriptBody, note?: string): ScriptVersion {
      const current = d.scripts.mustGet(scriptId)
      context(current.contentItemId)
      return d.scripts.addVersion({
        contentItemId: current.contentItemId,
        language: current.language,
        durationTargetS: current.durationTargetS,
        body,
        source: 'edited',
        changeNote: note || `Edited from v${current.version}`
      })
    },

    chooseHook(scriptId: string, index: number): ScriptVersion {
      const current = d.scripts.mustGet(scriptId)
      context(current.contentItemId)
      const hook = current.body.hookVariants[index]
      if (!hook) throw new Error('No hook at that position')
      if (hook === current.body.hook) return current
      return d.scripts.addVersion({
        contentItemId: current.contentItemId,
        language: current.language,
        durationTargetS: current.durationTargetS,
        body: { ...current.body, hook },
        source: 'hook_choice',
        changeNote: `Picked hook option ${index + 1} from v${current.version}`
      })
    }
  }
}
export type ScriptService = ReturnType<typeof createScriptService>
