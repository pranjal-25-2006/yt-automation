import { z, ZodError } from 'zod'
import { CHANNELS, type AppInfo, type KeyTestResult, type Result } from '@shared/ipc'
import { anthropicKeySchema, clientInputSchema, secretNameSchema, settingsPatchSchema } from '@shared/schemas'
import type { ClientsRepo } from './db/repos/clients'
import type { SettingsRepo } from './db/repos/settings'
import { KeychainUnavailableError, type Keychain } from './secrets/keychain'
import { registerSecret, type Logger } from './logger'

export interface IpcDeps {
  clients: ClientsRepo
  settings: SettingsRepo
  keychain: Keychain
  logger: Logger
  info: () => Omit<AppInfo, 'keychainAvailable'>
  testKey: (key: string) => Promise<KeyTestResult>
}

type Handler = (...args: unknown[]) => unknown | Promise<unknown>

function fail(err: unknown, logger: Logger, channel: string): { ok: false; error: string } {
  if (err instanceof ZodError) return { ok: false, error: err.issues[0]?.message ?? 'Invalid input' }
  if (err instanceof KeychainUnavailableError) {
    logger.error(channel, err.message, err.cause)
    return { ok: false, error: err.message }
  }
  logger.error(channel, err)
  return { ok: false, error: err instanceof Error ? err.message : 'Something went wrong' }
}

const id = z.string().uuid()

/**
 * Plain handler functions keyed by channel. Every argument from the renderer is
 * validated here. Returns Result objects instead of throwing across IPC.
 */
export function createHandlers(d: IpcDeps): Record<string, Handler> {
  let keychainOk: boolean | undefined
  const h: Record<string, Handler> = {
    [CHANNELS.appInfo]: () => ({ ...d.info(), keychainAvailable: (keychainOk ??= d.keychain.available()) }),
    [CHANNELS.settingsGet]: () => d.settings.get(),
    [CHANNELS.settingsUpdate]: (patch) => d.settings.update(settingsPatchSchema.parse(patch)),

    [CHANNELS.secretsHas]: (name) => d.keychain.has(secretNameSchema.parse(name)),
    [CHANNELS.secretsSet]: (name, value) => {
      const n = secretNameSchema.parse(name)
      const v = n === 'anthropic_api_key' ? anthropicKeySchema.parse(value) : z.string().trim().min(1).max(4000).parse(value)
      registerSecret(v)
      d.keychain.set(n, v)
      d.logger.info('secret saved', n)
      return true as const
    },
    [CHANNELS.secretsRemove]: (name) => {
      const n = secretNameSchema.parse(name)
      d.keychain.remove(n)
      d.logger.info('secret removed', n)
      return true as const
    },

    [CHANNELS.anthropicTest]: async (key) => {
      const k = key === undefined || key === null ? d.keychain.get('anthropic_api_key') : anthropicKeySchema.parse(key)
      if (!k) return { valid: false, message: 'No key saved yet.' }
      registerSecret(k)
      const r = await d.testKey(k)
      d.logger.info('anthropic key test', r.valid ? 'valid' : 'invalid')
      return r
    },

    [CHANNELS.clientsList]: () => d.clients.list(),
    [CHANNELS.clientsCreate]: (input) => {
      const c = d.clients.create(clientInputSchema.parse(input))
      d.logger.info('client created', c.id)
      return c
    },
    [CHANNELS.clientsUpdate]: (cid, input) => d.clients.update(id.parse(cid), clientInputSchema.parse(input)),
    [CHANNELS.clientsArchive]: (cid) => {
      d.clients.archive(id.parse(cid))
      return true as const
    }
  }

  const wrapped: Record<string, Handler> = {}
  for (const [channel, fn] of Object.entries(h)) {
    wrapped[channel] = async (...args: unknown[]): Promise<Result<unknown>> => {
      try {
        return { ok: true, data: await fn(...args) }
      } catch (err) {
        return fail(err, d.logger, channel)
      }
    }
  }
  return wrapped
}
