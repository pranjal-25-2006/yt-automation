import Anthropic, { APIConnectionError, AuthenticationError, PermissionDeniedError, RateLimitError } from '@anthropic-ai/sdk'
import type { KeyTestResult } from '@shared/ipc'

/**
 * Checks a key by listing models. That endpoint costs nothing, so testing a key
 * never spends the client's credits.
 */
export async function testAnthropicKey(
  apiKey: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<KeyTestResult> {
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
    timeout: opts.timeoutMs ?? 15_000,
    ...(opts.fetch ? { fetch: opts.fetch } : {})
  })
  try {
    const page = await client.models.list({ limit: 1 })
    const first = page.data[0]
    return { valid: true, message: first ? `Key works. Models available, e.g. ${first.display_name}.` : 'Key works.' }
  } catch (err) {
    if (err instanceof AuthenticationError) return { valid: false, message: 'Anthropic rejected this key. Check it and try again.' }
    if (err instanceof PermissionDeniedError)
      return { valid: false, message: 'This key does not have permission. Check the key in the Anthropic Console.' }
    if (err instanceof RateLimitError) return { valid: true, message: 'Key works, but it is rate limited right now.' }
    if (err instanceof APIConnectionError)
      return { valid: false, message: 'Could not reach Anthropic. Check the internet connection and try again.' }
    return { valid: false, message: 'Could not check the key right now. Try again in a minute.' }
  }
}
