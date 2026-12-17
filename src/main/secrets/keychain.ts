import { secretNameSchema, type SecretName } from '@shared/schemas'

/** Keychain names for a client's posting keys: one per posting connection. */
export const postingRefSchema = {
  parse(ref: string): string {
    if (!/^posting_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref)) throw new Error('Bad keychain reference')
    return ref
  }
}
export const postingRef = (connectionId: string) => postingRefSchema.parse(`posting_${connectionId}`)

/** Service name under which every secret is stored in the OS keychain. */
export const KEYCHAIN_SERVICE = 'yt-automation'

/** Minimal store the keychain wrapper needs. The real one is the OS keychain. */
export interface SecretBackend {
  get(service: string, account: string): string | null
  set(service: string, account: string, value: string): void
  delete(service: string, account: string): boolean
}

/**
 * OS keychain through @napi-rs/keyring: Windows Credential Manager, macOS Keychain,
 * Secret Service on Linux. Loaded lazily so tests and machines without it still start.
 */
export function osKeychainBackend(): SecretBackend {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Entry } = require('@napi-rs/keyring') as typeof import('@napi-rs/keyring')
  return {
    get: (s, a) => new Entry(s, a).getPassword() ?? null,
    set: (s, a, v) => new Entry(s, a).setPassword(v),
    delete: (s, a) => new Entry(s, a).deletePassword()
  }
}

/** In-memory backend, for tests only. */
export function memoryBackend(): SecretBackend & { dump(): Map<string, string> } {
  const m = new Map<string, string>()
  return {
    get: (s, a) => m.get(`${s}/${a}`) ?? null,
    set: (s, a, v) => void m.set(`${s}/${a}`, v),
    delete: (s, a) => m.delete(`${s}/${a}`),
    dump: () => m
  }
}

export class KeychainUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The system keychain is not available, so keys cannot be stored safely.')
    this.name = 'KeychainUnavailableError'
    this.cause = cause
  }
}

/**
 * The only way the app reads or writes secrets. Names are restricted to SECRET_NAMES,
 * values are never logged, and there is no fallback to files or the database.
 */
export function createKeychain(backend: SecretBackend, service = KEYCHAIN_SERVICE) {
  const wrap = <T>(fn: () => T): T => {
    try {
      return fn()
    } catch (err) {
      throw new KeychainUnavailableError(err)
    }
  }
  return {
    get(name: SecretName): string | null {
      const n = secretNameSchema.parse(name)
      return wrap(() => backend.get(service, n))
    },
    has(name: SecretName): boolean {
      return this.get(name) !== null
    },
    set(name: SecretName, value: string): void {
      const n = secretNameSchema.parse(name)
      const v = value.trim()
      if (!v) throw new Error('Empty secret')
      wrap(() => backend.set(service, n, v))
    },
    remove(name: SecretName): boolean {
      const n = secretNameSchema.parse(name)
      return wrap(() => backend.delete(service, n))
    },
    /** A client's posting key, stored under its connection's reference. */
    getRef(ref: string): string | null {
      const r = postingRefSchema.parse(ref)
      return wrap(() => backend.get(service, r))
    },
    setRef(ref: string, value: string): void {
      const r = postingRefSchema.parse(ref)
      const v = value.trim()
      if (!v) throw new Error('Empty secret')
      wrap(() => backend.set(service, r, v))
    },
    removeRef(ref: string): boolean {
      const r = postingRefSchema.parse(ref)
      return wrap(() => backend.delete(service, r))
    },
    /** True when a write and read round-trip works on this machine. */
    available(): boolean {
      const probe = '__probe__'
      try {
        backend.set(service, probe, 'ok')
        const ok = backend.get(service, probe) === 'ok'
        backend.delete(service, probe)
        return ok
      } catch {
        return false
      }
    }
  }
}

export type Keychain = ReturnType<typeof createKeychain>
