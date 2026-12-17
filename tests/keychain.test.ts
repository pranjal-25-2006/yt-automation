import { describe, expect, it } from 'vitest'
import { createKeychain, KeychainUnavailableError, memoryBackend, type SecretBackend } from '../src/main/secrets/keychain'

describe('keychain wrapper', () => {
  it('stores, reads and removes allowed secrets under the app service name', () => {
    const backend = memoryBackend()
    const kc = createKeychain(backend)
    expect(kc.has('anthropic_api_key')).toBe(false)
    kc.set('anthropic_api_key', '  sk-ant-abc123456789  ')
    expect(kc.get('anthropic_api_key')).toBe('sk-ant-abc123456789')
    expect([...backend.dump().keys()]).toEqual(['yt-automation/anthropic_api_key'])
    expect(kc.remove('anthropic_api_key')).toBe(true)
    expect(kc.has('anthropic_api_key')).toBe(false)
  })

  it('only accepts known secret names', () => {
    const kc = createKeychain(memoryBackend())
    expect(() => kc.set('../../etc' as never, 'x')).toThrow()
    expect(() => kc.get('random' as never)).toThrow()
  })

  it('refuses empty values', () => {
    expect(() => createKeychain(memoryBackend()).set('buffer_token', '   ')).toThrow('Empty secret')
  })

  it('reports an unavailable OS keychain instead of falling back to disk', () => {
    const broken: SecretBackend = {
      get: () => {
        throw new Error('no dbus')
      },
      set: () => {
        throw new Error('no dbus')
      },
      delete: () => false
    }
    const kc = createKeychain(broken)
    expect(kc.available()).toBe(false)
    expect(() => kc.set('anthropic_api_key', 'sk-ant-abc123456789')).toThrow(KeychainUnavailableError)
    expect(() => kc.get('anthropic_api_key')).toThrow(KeychainUnavailableError)
  })

  it('detects a working keychain and cleans up its probe', () => {
    const backend = memoryBackend()
    expect(createKeychain(backend).available()).toBe(true)
    expect(backend.dump().size).toBe(0)
  })
})
