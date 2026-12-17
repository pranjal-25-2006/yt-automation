import type { ScriptBody } from './ai'

/**
 * Flags lines that promise results the app must never promise: follower, view or sales
 * numbers, guarantees, "go viral". The editor shows these as warnings before review.
 * It is a safety net, not a filter: the person decides.
 */
const RULES: Array<{ re: RegExp; why: string }> = [
  { re: /\bguarantee[ds]?\b|\bguaranteed\b|गारंटी|\bpakka\b/i, why: 'promises a guaranteed result' },
  { re: /\b\d[\d,.]*\s*(k|lakh|million|m)?\s*(followers|subscribers|views|likes)\b/i, why: 'promises a number of followers or views' },
  { re: /\b(double|triple|10x|2x|3x)\s+(your\s+)?(sales|revenue|followers|income|business)\b/i, why: 'promises a sales or growth multiple' },
  { re: /\b(go|goes|going)\s+viral\b|\bviral\s+(guaranteed|pakka)\b|\bviral\s+(ho\s*(ga|gi|jayega|jaega|jayegi)|hoga|hogi)\b/i, why: 'promises the video will go viral' },
  { re: /\b(sales|revenue|orders|income)\s+(will\s+)?(increase|grow|jump)\s+by\s+\d/i, why: 'promises a sales number' },
  { re: /\b(100|hundred)\s*%\s*(results?|success|sure)\b/i, why: 'promises certain results' }
]

export interface ClaimFlag {
  where: string
  text: string
  why: string
}

export function checkClaims(body: ScriptBody): ClaimFlag[] {
  const parts: Array<[string, string]> = [
    ['Hook', body.hook],
    ...body.hookVariants.map((h, i) => [`Hook option ${i + 1}`, h] as [string, string]),
    ...body.beats.flatMap((b, i) => [
      [`Beat ${i + 1} on-screen text`, b.onScreenText],
      [`Beat ${i + 1} voiceover`, b.voiceover]
    ] as Array<[string, string]>),
    ['CTA', body.cta],
    ['Caption', body.caption]
  ]
  const out: ClaimFlag[] = []
  for (const [where, text] of parts) {
    for (const r of RULES) {
      const m = r.re.exec(text)
      if (m) out.push({ where, text: m[0], why: r.why })
    }
  }
  return out
}
