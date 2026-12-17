import type { ScriptBody } from '../src/shared/ai'
import { checkClaims } from '../src/shared/claims'

export interface EvalBrief {
  id: string
  durationS: number
  language: 'en' | 'hi' | 'hinglish'
  direction?: string
  client: { name: string; industry: string; city: string; language: 'en' | 'hi' | 'hinglish'; targetAudience?: string; dos?: string[]; donts?: string[] }
  content: { title: string }
  brief: { goal: string; platform: 'instagram' | 'youtube'; keyMessage: string; cta: string }
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length
const DEVANAGARI = /[\u0900-\u097F]/

/** Checks that need no judgement. Returns the problems found. */
export function grade(b: EvalBrief, body: ScriptBody): string[] {
  const problems: string[] = []
  const vo = words(body.beats.map((x) => x.voiceover).join(' '))
  const target = b.durationS * 2.5
  if (vo < target * 0.5 || vo > target * 1.5) problems.push(`voiceover is ${vo} words for ${b.durationS}s (aim ~${Math.round(target)})`)
  const all = [body.hook, ...body.beats.map((x) => x.voiceover), body.cta].join(' ')
  if (b.language === 'hi' && !DEVANAGARI.test(all)) problems.push('Hindi script expected but no Devanagari found')
  if (b.language !== 'hi' && DEVANAGARI.test(all)) problems.push('Roman script expected but Devanagari found')
  if (!body.hookVariants.includes(body.hook)) problems.push('hook is not one of the 3 options')
  if (new Set(body.hookVariants.map((h) => h.toLowerCase())).size < 3) problems.push('hook options repeat')
  const longText = body.beats.filter((x) => words(x.onScreenText) > 10).length
  if (longText) problems.push(`${longText} on-screen lines over 10 words`)
  if (body.hashtags.length < 3 || body.hashtags.length > 15) problems.push(`${body.hashtags.length} hashtags`)
  for (const c of checkClaims(body)) problems.push(`claim: ${c.where} "${c.text}" ${c.why}`)
  return problems
}

