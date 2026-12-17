import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHANNELS } from '../src/shared/ipc'
import { openDatabase } from '../src/main/db/connection'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { crmDeps } from './helpers'
import { createHandlers } from '../src/main/ipc'
import { createLogger } from '../src/main/logger'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'

const SECRET = 'sk-ant-api03-REALLYSECRETVALUE_123456'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'yta-ipc-'))
  const db = openDatabase(join(dir, 'test.sqlite'))
  const backend = memoryBackend()
  const logFile = join(dir, 'logs', 'app.log')
  const tested: string[] = []
  const h = createHandlers({
    clients: createClientsRepo(db),
    settings: createSettingsRepo(db),
    keychain: createKeychain(backend),
    logger: createLogger(logFile),
    info: () => ({ version: '0.1.0', platform: 'linux', dataDir: dir }),
    testKey: async (k) => {
      tested.push(k)
      return { valid: true, message: 'Key works.' }
    },
    ...crmDeps(db, join(dir, 'media')).deps
  })
  return { dir, db, backend, h, logFile, tested }
}

describe('IPC handlers', () => {
  it('runs onboarding: test key, save key, create first client, finish', async () => {
    const { h, tested, backend } = setup()
    expect(await h[CHANNELS.anthropicTest](SECRET)).toEqual({ ok: true, data: { valid: true, message: 'Key works.' } })
    expect(tested).toEqual([SECRET])
    expect(await h[CHANNELS.secretsSet]('anthropic_api_key', SECRET)).toEqual({ ok: true, data: true })
    expect(backend.dump().get('yt-automation/anthropic_api_key')).toBe(SECRET)
    expect(await h[CHANNELS.secretsHas]('anthropic_api_key')).toEqual({ ok: true, data: true })
    // Testing with no argument uses the saved key.
    await h[CHANNELS.anthropicTest]()
    expect(tested).toEqual([SECRET, SECRET])

    const created = (await h[CHANNELS.clientsCreate]({ name: 'Wedding Surat', language: 'hinglish' })) as { ok: true; data: { id: string } }
    expect(created.ok).toBe(true)
    const done = (await h[CHANNELS.settingsUpdate]({ onboardingDone: true, onboardingStep: 2 })) as { ok: true; data: { onboardingDone: boolean } }
    expect(done.data.onboardingDone).toBe(true)
    const list = (await h[CHANNELS.clientsList]()) as { ok: true; data: { name: string }[] }
    expect(list.data.map((c) => c.name)).toEqual(['Wedding Surat'])
  })

  it('never writes the API key to the database files or the log', async () => {
    const { h, dir, db, logFile } = setup()
    await h[CHANNELS.anthropicTest](SECRET)
    await h[CHANNELS.secretsSet]('anthropic_api_key', SECRET)
    await h[CHANNELS.clientsCreate]({ name: 'X' })
    db.pragma('wal_checkpoint(TRUNCATE)')
    db.close()
    for (const f of readdirSync(dir).filter((n) => n.startsWith('test.sqlite'))) {
      expect(readFileSync(join(dir, f)).includes(Buffer.from('REALLYSECRETVALUE'))).toBe(false)
    }
    expect(readFileSync(logFile, 'utf8')).not.toContain('REALLYSECRETVALUE')
  })

  it('validates every argument from the renderer', async () => {
    const { h } = setup()
    expect(await h[CHANNELS.secretsSet]('anthropic_api_key', 'openai-key-1234567890abcdef')).toMatchObject({ ok: false, error: expect.stringMatching(/sk-ant/) })
    expect(await h[CHANNELS.secretsSet]('shell_history', 'x')).toMatchObject({ ok: false })
    expect(await h[CHANNELS.clientsCreate]({ name: '' })).toMatchObject({ ok: false, error: 'Name is required' })
    expect(await h[CHANNELS.clientsUpdate]('not-a-uuid', { name: 'x' })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.settingsUpdate]({ evil: true })).toMatchObject({ ok: false })
  })

  it('answers a key test with no saved key without calling Anthropic', async () => {
    const { h, tested } = setup()
    expect(await h[CHANNELS.anthropicTest]()).toEqual({ ok: true, data: { valid: false, message: 'No key saved yet.' } })
    expect(tested).toEqual([])
  })

  it('reports app info including keychain availability', async () => {
    const { h } = setup()
    expect(await h[CHANNELS.appInfo]()).toMatchObject({ ok: true, data: { version: '0.1.0', keychainAvailable: true } })
  })
})
