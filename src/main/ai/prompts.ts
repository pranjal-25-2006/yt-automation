import brandVoice from '../../../prompts/brand-voice.md?raw'
import scriptWriter from '../../../prompts/script-writer.md?raw'
import hookVariants from '../../../prompts/hook-variants.md?raw'
import captionHashtags from '../../../prompts/caption-hashtags.md?raw'
import templateProps from '../../../prompts/template-props.md?raw'
import researchSummary from '../../../prompts/research-summary.md?raw'
import ideaGenerator from '../../../prompts/idea-generator.md?raw'
import styleProfile from '../../../prompts/style-profile.md?raw'
import monthlyReport from '../../../prompts/monthly-report.md?raw'
import customAnimation from '../../../prompts/custom-animation.md?raw'

export interface Prompt {
  name: string
  version: number
  /** The text sent as the system prompt, without the front matter. */
  text: string
}

/** Reads the small front matter block (name, version) at the top of a prompt file. */
export function parsePrompt(raw: string): Prompt {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw)
  if (!m) throw new Error('Prompt file is missing its front matter')
  const meta: Record<string, string> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  const version = Number(meta.version)
  if (!meta.name || !Number.isInteger(version) || version < 1) throw new Error('Prompt front matter needs name and version')
  return { name: meta.name, version, text: m[2]!.trim() }
}

export const PROMPTS = {
  'brand-voice': parsePrompt(brandVoice),
  'script-writer': parsePrompt(scriptWriter),
  'hook-variants': parsePrompt(hookVariants),
  'caption-hashtags': parsePrompt(captionHashtags),
  'template-props': parsePrompt(templateProps),
  'research-summary': parsePrompt(researchSummary),
  'idea-generator': parsePrompt(ideaGenerator),
  'style-profile': parsePrompt(styleProfile),
  'monthly-report': parsePrompt(monthlyReport),
  'custom-animation': parsePrompt(customAnimation)
} as const
export type PromptName = Exclude<keyof typeof PROMPTS, 'brand-voice'>
