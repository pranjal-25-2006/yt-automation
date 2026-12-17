import type { Client, ClientInput, SecretName, Settings, SettingsPatch } from './schemas'

export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

export interface KeyTestResult {
  valid: boolean
  message: string
}

export interface AppInfo {
  version: string
  platform: string
  dataDir: string
  keychainAvailable: boolean
}

/** The API exposed to the renderer as window.api. Every call goes through a validated IPC handler. */
export interface RendererApi {
  app: { info(): Promise<Result<AppInfo>> }
  settings: {
    get(): Promise<Result<Settings>>
    update(patch: SettingsPatch): Promise<Result<Settings>>
  }
  secrets: {
    has(name: SecretName): Promise<Result<boolean>>
    set(name: SecretName, value: string): Promise<Result<true>>
    remove(name: SecretName): Promise<Result<true>>
  }
  anthropic: {
    /** Tests a key without saving it, or the saved key when none is given. */
    testKey(key?: string): Promise<Result<KeyTestResult>>
  }
  clients: {
    list(): Promise<Result<Client[]>>
    create(input: ClientInput): Promise<Result<Client>>
    update(id: string, input: ClientInput): Promise<Result<Client>>
    archive(id: string): Promise<Result<true>>
  }
}

export const CHANNELS = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  secretsHas: 'secrets:has',
  secretsSet: 'secrets:set',
  secretsRemove: 'secrets:remove',
  anthropicTest: 'anthropic:test',
  clientsList: 'clients:list',
  clientsCreate: 'clients:create',
  clientsUpdate: 'clients:update',
  clientsArchive: 'clients:archive'
} as const
