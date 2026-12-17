import { describe, expect, it } from 'vitest'
import { testAnthropicKey } from '../src/main/services/anthropic-check'

const KEY = 'sk-ant-test-1234567890abcdef'

const fakeFetch = (status: number, body: unknown, seen?: Request[]): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen?.push(new Request(input, init))
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

describe('Anthropic key test', () => {
  it('accepts a working key using the free models endpoint', async () => {
    const seen: Request[] = []
    const r = await testAnthropicKey(
      KEY,
      { fetch: fakeFetch(200, { data: [{ id: 'm', display_name: 'Claude Test', type: 'model', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'm', last_id: 'm' }, seen) }
    )
    expect(r.valid).toBe(true)
    expect(r.message).toContain('Claude Test')
    expect(seen).toHaveLength(1)
    expect(seen[0].method).toBe('GET')
    expect(new URL(seen[0].url).pathname).toBe('/v1/models')
    const auth = seen[0].headers.get('x-api-key') ?? seen[0].headers.get('authorization')
    expect(auth).toContain(KEY)
  })

  it('rejects a bad key', async () => {
    const r = await testAnthropicKey(KEY, { fetch: fakeFetch(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) })
    expect(r).toEqual({ valid: false, message: expect.stringContaining('rejected') })
  })

  it('reports a missing permission', async () => {
    const r = await testAnthropicKey(KEY, { fetch: fakeFetch(403, { type: 'error', error: { type: 'permission_error', message: 'no' } }) })
    expect(r.valid).toBe(false)
    expect(r.message).toMatch(/permission/)
  })

  it('reports a network failure without blaming the key', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const r = await testAnthropicKey(KEY, { fetch: failing })
    expect(r.valid).toBe(false)
    expect(r.message).toMatch(/reach Anthropic/)
  })
})
