import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError,
  BadRequestError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError
} from '@anthropic-ai/sdk'
import type { ZodType } from 'zod'
import { BUDGET_BLOCKED, FALLBACK_MODELS, TIER_EFFORT, costUsd, type AiMeta, type Tier } from '@shared/ai'
import type { ClientsRepo } from '../db/repos/clients'
import type { SettingsRepo } from '../db/repos/settings'
import { monthOf, type UsageRepo } from '../db/repos/usage'
import type { Logger } from '../logger'
import { PROMPTS, type PromptName } from './prompts'
import { ClaudeCodeError, PlanLimitError, type ClaudeCode } from './claude-code'

export interface ClaudeDeps {
  usage: UsageRepo
  clients: ClientsRepo
  settings: SettingsRepo
  /** Reads the Anthropic key from the OS keychain. */
  getKey: () => string | null
  logger: Logger
  /** Replaced in tests so no request leaves the machine. */
  fetch?: typeof fetch
  now?: () => Date
  /** Claude Code on this laptop, used when Settings picks the user's own Claude plan. */
  claudeCode?: ClaudeCode
}

export interface RunInput<T> {
  step: string
  tier: Tier
  promptName: PromptName
  clientId: string
  contentItemId?: string
  /** Brand profile text. Cached, so repeated calls for one client cost less. */
  brandContext: string
  /** The per-call material, already wrapped in <client_material> tags. */
  userContent: string
  /** Images and PDFs sent before the text (reference files). Sent again on the retry. */
  attachments?: Attachment[]
  schema: ZodType<T>
  /** JSON schema sent to the API so the reply is valid JSON in the right shape. */
  jsonSchema: Record<string, unknown>
  /** Run even though the client is at or over its monthly budget. */
  override?: boolean
  maxTokens?: number
}

/** A reference image or PDF, already read from disk and base64 encoded. */
export type Attachment =
  | { type: 'image'; mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; data: string; label: string }
  | { type: 'pdf'; data: string; label: string }

function attachmentBlocks(atts: Attachment[]) {
  const blocks: Array<Record<string, unknown>> = []
  for (const a of atts) {
    blocks.push({ type: 'text', text: `Attached file ${a.label}:` })
    if (a.type === 'image') blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } })
    else blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.label })
  }
  return blocks
}

export interface RunOutput<T> {
  data: T
  meta: AiMeta
}

/** Raised for problems the user can act on. The message is shown as is. */
export class AiError extends Error {}

const MAX_TOKENS = 16_000

function friendly(err: unknown, model: string): Error {
  if (err instanceof AiError || err instanceof PlanLimitError) return err
  if (err instanceof ClaudeCodeError) return new AiError(err.message)
  if (err instanceof AuthenticationError) return new AiError('Anthropic rejected the saved API key. Check it in Settings.')
  if (err instanceof PermissionDeniedError) return new AiError('This API key is not allowed to use that model. Check the key in the Anthropic Console.')
  if (err instanceof NotFoundError) return new AiError(`Anthropic does not know the model "${model}". Change it in Settings > Models and prices.`)
  if (err instanceof RateLimitError) return new AiError('Anthropic is rate limiting this key right now. Wait a minute and try again.')
  if (err instanceof APIConnectionTimeoutError) return new AiError('Claude took too long to answer. Try again.')
  if (err instanceof APIConnectionError) return new AiError('Could not reach Anthropic. Check the internet connection and try again.')
  if (err instanceof InternalServerError) return new AiError('Anthropic had a problem on their side. Try again in a minute.')
  if (err instanceof BadRequestError) return new AiError(`Anthropic refused the request: ${err.message.slice(0, 200)}`)
  return err instanceof Error ? err : new Error('Something went wrong talking to Claude')
}

/**
 * The one place the app calls Claude. Every call:
 * - picks the model for its tier from Settings,
 * - checks the client's monthly budget (warn at 80%, block at 100% unless overridden),
 * - caches the brand profile and task prompt,
 * - asks for JSON in a fixed shape and validates it with Zod, retrying once if it is wrong,
 * - logs tokens and cost in USD and INR, including calls whose output was rejected.
 */
export function createClaudeService(d: ClaudeDeps) {
  const now = () => (d.now ? d.now() : new Date())

  async function run<T>(input: RunInput<T>): Promise<RunOutput<T>> {
    const settings = d.settings.get()
    const model = settings.aiModels[input.tier]
    const price = settings.aiPrices[model]
    const viaPlan = settings.aiBackend === 'claudeCode'
    if (!price && !viaPlan) throw new AiError(`No price is set for ${model}. Add it in Settings > Models and prices so costs can be tracked.`)

    const client = d.clients.get(input.clientId)
    if (!client) throw new AiError('Client not found')
    const month = monthOf(now())
    const before = d.usage.budget(input.clientId, month)
    if (before.level === 'blocked' && !input.override && !viaPlan) {
      throw new AiError(
        `${BUDGET_BLOCKED} ${client.name} has used ₹${before.spentInr.toFixed(0)} of its ₹${before.budgetInr} AI budget this month.`
      )
    }

    let api: Anthropic | null = null
    if (viaPlan) {
      if (!d.claudeCode) throw new AiError('Claude Code is not available in this build.')
    } else {
      const key = d.getKey()
      if (!key) throw new AiError('Add your Anthropic API key in Settings first, or switch to your Claude plan.')
      api = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 120_000, ...(d.fetch ? { fetch: d.fetch } : {}) })
    }
    const prompt = PROMPTS[input.promptName]
    const system = [
      { type: 'text' as const, text: PROMPTS['brand-voice'].text },
      { type: 'text' as const, text: `<brand_profile>\n${input.brandContext}\n</brand_profile>`, cache_control: { type: 'ephemeral' as const } },
      { type: 'text' as const, text: prompt.text, cache_control: { type: 'ephemeral' as const } }
    ]
    const useFallback = FALLBACK_MODELS.has(model)

    let totalInr = 0
    let calls = 0

    /** One run through Claude Code with the user's plan. Logged with no ₹ cost: the plan is not billed per call. */
    async function callPlan(userText: string): Promise<string> {
      let res
      try {
        res = await d.claudeCode!.ask({
          model,
          effort: TIER_EFFORT[input.tier],
          system: system.map((b) => b.text).join('\n\n'),
          user: userText,
          jsonSchema: input.jsonSchema,
          files: (input.attachments ?? []).map((a, i) => ({
            name: `file-${i + 1}${a.type === 'pdf' ? '.pdf' : '.' + a.mediaType.split('/')[1].replace('jpeg', 'jpg')}`,
            data: Buffer.from(a.data, 'base64')
          }))
        })
      } catch (err) {
        throw friendly(err, model)
      }
      calls++
      d.usage.log(
        {
          clientId: input.clientId,
          contentItemId: input.contentItemId ?? null,
          step: input.step,
          model: `plan:${res.model}`,
          inputTokens: res.usage.input,
          outputTokens: res.usage.output,
          cacheReadTokens: res.usage.cacheRead,
          cacheWriteTokens: res.usage.cacheWrite,
          costUsd: 0,
          inrRate: settings.inrPerUsd,
          budgetOverride: false
        },
        now()
      )
      d.logger.info('claude plan call', input.step, res.model, `in=${res.usage.input} out=${res.usage.output}`)
      if (!res.text.trim()) throw new AiError('Claude returned an empty answer. Try again.')
      return res.text
    }

    async function call(userText: string): Promise<string> {
      if (viaPlan) return callPlan(userText)
      let msg
      try {
        msg = await api!.beta.messages.create({
          model,
          max_tokens: input.maxTokens ?? MAX_TOKENS,
          system,
          messages: [
            {
              role: 'user',
              content: input.attachments?.length
                ? ([...attachmentBlocks(input.attachments), { type: 'text', text: userText }] as never)
                : userText
            }
          ],
          output_config: { effort: TIER_EFFORT[input.tier], format: { type: 'json_schema', schema: input.jsonSchema } },
          ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {})
        })
      } catch (err) {
        throw friendly(err, model)
      }
      calls++
      // Price by the model that actually answered (a fallback may have stepped in).
      const answered = msg.model
      const p = settings.aiPrices[answered] ?? price!
      const u = msg.usage
      const tokens = {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0
      }
      const { costInr } = d.usage.log(
        {
          clientId: input.clientId,
          contentItemId: input.contentItemId ?? null,
          step: input.step,
          model: answered,
          inputTokens: tokens.input,
          outputTokens: tokens.output,
          cacheReadTokens: tokens.cacheRead,
          cacheWriteTokens: tokens.cacheWrite,
          costUsd: costUsd(tokens, p),
          inrRate: settings.inrPerUsd,
          budgetOverride: before.level === 'blocked'
        },
        now()
      )
      totalInr += costInr
      d.logger.info('claude call', input.step, answered, `in=${tokens.input} out=${tokens.output} cacheRead=${tokens.cacheRead}`)

      if (msg.stop_reason === 'refusal') throw new AiError('Claude declined to write this one. Try rewording the idea or the direction.')
      if (msg.stop_reason === 'max_tokens') throw new AiError('The answer was cut off because it ran too long. Try a shorter duration.')
      const text = msg.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('')
      if (!text.trim()) throw new AiError('Claude returned an empty answer. Try again.')
      return text
    }

    function check(text: string): { ok: true; data: T } | { ok: false; issues: string } {
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch {
        return { ok: false, issues: 'The answer was not valid JSON.' }
      }
      const r = input.schema.safeParse(raw)
      if (r.success) return { ok: true, data: r.data }
      const issues = r.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ')
      return { ok: false, issues }
    }

    const first = check(await call(input.userContent))
    let data: T
    if (first.ok) data = first.data
    else {
      d.logger.warn('claude output invalid, retrying once', input.step, first.issues)
      const retry = check(
        await call(
          `${input.userContent}\n\nYour previous answer did not match the required format: ${first.issues}\nReturn the whole answer again as JSON that fixes these problems.`
        )
      )
      if (!retry.ok) {
        d.logger.warn('claude output invalid after retry', input.step, retry.issues)
        throw new AiError(`Claude's answer was not in the right format twice, so nothing was saved. Try again. (${retry.issues})`)
      }
      data = retry.data
    }

    const after = d.usage.budget(input.clientId, month)
    const meta: AiMeta = { costInr: Math.round(totalInr * 100) / 100, calls }
    if (!viaPlan && (after.level === 'warn' || after.level === 'blocked')) {
      meta.budgetWarning = `${client.name} has used ${Math.round((after.ratio ?? 0) * 100)}% of its ₹${after.budgetInr} AI budget this month.`
    }
    return { data, meta }
  }

  return { run }
}
export type ClaudeService = ReturnType<typeof createClaudeService>
