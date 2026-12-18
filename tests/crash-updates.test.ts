import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { cleanCrashText, createCrashLog, installCrashHandlers, MAX_CRASH_FILES } from '../src/main/crash'
import { createUpdater, updateErrorMessage, type UpdaterLike } from '../src/main/updater'
import { createLogger, registerSecret } from '../src/main/logger'
import { createHandlers } from '../src/main/ipc'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { CHANNELS } from '../src/shared/ipc'
import { crmDeps, memDb } from './helpers'

// js-yaml comes with electron-builder; it has no type declarations here.
const parseYaml = (createRequire(__filename)('js-yaml') as { load: (s: string) => unknown }).load
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))

function clock(start = '2026-12-17T10:00:00.000Z') {
  let t = new Date(start).getTime()
  return () => new Date((t += 1000))
}

describe('crash logs', () => {
  it('writes one redacted file with the version, platform and stack, and lists it', () => {
    const dir = tmp('yta-crash-')
    const log = createCrashLog({ dir, version: '1.0.0', platform: 'win32 x64', now: clock(), home: '/home/pranjal' })
    registerSecret('my-registered-secret-value')
    const err = new Error('boom with sk-ant-api03-ABCDEFGHIJKLMNOP and my-registered-secret-value')
    err.stack = `Error: boom\n    at run (/home/pranjal/app/out/main/index.js:10:5)`
    const file = log.write('main', err)!
    expect(file).toBeTruthy()
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('kept on this computer only')
    expect(text).toContain('Version: 1.0.0')
    expect(text).toContain('Platform: win32 x64')
    expect(text).toContain('Kind: main')
    expect(text).toContain('at run (~/app/out/main/index.js:10:5)')
    expect(text).not.toContain('sk-ant-api03')
    expect(text).not.toContain('my-registered-secret-value')
    expect(text).not.toContain('/home/pranjal')
    const s = log.summary()
    expect(s.count).toBe(1)
    expect(s.latest?.kind).toBe('main')
    expect(s.latest?.summary).toContain('Error: boom with [REDACTED]')
  })

  it('hides a Windows home folder written with either slash and cuts very long text', () => {
    const home = 'C:\\Users\\Pranjal'
    const out = cleanCrashText('at C:\\Users\\Pranjal\\x.js and C:/Users/Pranjal/y.js ' + 'a'.repeat(30_000), home)
    expect(out).toContain('at ~\\x.js and ~/y.js')
    expect(out).toContain('cut at 20000 characters')
    expect(out.length).toBeLessThan(20_100)
  })

  it('keeps only the newest files and never overwrites two crashes in the same second', () => {
    const dir = tmp('yta-crash-prune-')
    const fixed = () => new Date('2026-12-17T10:00:00.000Z')
    const log = createCrashLog({ dir, version: '1', platform: 'x', now: fixed })
    const a = log.write('main', new Error('one'))
    const b = log.write('main', new Error('two'))
    expect(a).not.toBe(b)
    expect(readdirSync(dir)).toHaveLength(2)
    // The second crash in the same moment is listed as the newest.
    expect(log.list()[0]!.summary).toBe('Error: two')

    const dir2 = tmp('yta-crash-prune2-')
    const log2 = createCrashLog({ dir: dir2, version: '1', platform: 'x', now: clock() })
    for (let i = 0; i < MAX_CRASH_FILES + 7; i++) log2.write('rejection', `reason ${i}`)
    const files = readdirSync(dir2)
    expect(files).toHaveLength(MAX_CRASH_FILES)
    // The oldest seven are gone, the newest is first in the list.
    expect(log2.list()[0]!.summary).toBe(`reason ${MAX_CRASH_FILES + 6}`)
    expect(log2.list().some((e) => e.summary === 'reason 0')).toBe(false)
  })

  it('ignores stray files in the folder', () => {
    const dir = tmp('yta-crash-stray-')
    writeFileSync(join(dir, 'notes.txt'), 'hello')
    const log = createCrashLog({ dir, version: '1', platform: 'x' })
    expect(log.summary().count).toBe(0)
  })

  it('records uncaught errors, rejections, window crashes and helper crashes, and reloads a crashed window', () => {
    const dir = tmp('yta-crash-handlers-')
    const crash = createCrashLog({ dir, version: '1', platform: 'x', now: clock() })
    const proc = new EventEmitter()
    const app = new EventEmitter()
    installCrashHandlers({ process: proc as never, app: app as never, crash, logger: createLogger() })

    proc.emit('uncaughtException', new Error('main broke'))
    proc.emit('unhandledRejection', 'promise broke')
    let reloads = 0
    const wc = { reload: () => reloads++, isDestroyed: () => false }
    app.emit('render-process-gone', {}, wc, { reason: 'crashed', exitCode: 1 })
    app.emit('render-process-gone', {}, wc, { reason: 'killed', exitCode: 9 })
    app.emit('render-process-gone', {}, wc, { reason: 'clean-exit', exitCode: 0 })
    app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 3 })
    app.emit('child-process-gone', {}, { type: 'Utility', reason: 'clean-exit', exitCode: 0 })

    const kinds = crash.list().map((e) => e.kind).sort()
    expect(kinds).toEqual(['child-gone', 'main', 'rejection', 'renderer-gone', 'renderer-gone'])
    // A crash reloads the window; a kill by the user or the OS does not.
    expect(reloads).toBe(1)
    const gpu = crash.list().find((e) => e.kind === 'child-gone')!
    expect(readFileSync(join(dir, gpu.file), 'utf8')).toContain('type: GPU')
  })

  it('has no network code', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'crash.ts'), 'utf8')
    expect(src).not.toMatch(/\bfetch\(|https?:\/\/|node:https?|node:net|electron-updater/)
  })
})

class FakeUpdater extends EventEmitter implements UpdaterLike {
  autoDownload = true
  autoInstallOnAppQuit = true
  allowPrerelease = true
  allowDowngrade = true
  calls: string[] = []
  next: 'available' | 'none' | 'error' | 'throw' = 'available'
  downloadFails = false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override on(event: string, fn: (...a: any[]) => void): this {
    return super.on(event, fn)
  }
  async checkForUpdates() {
    this.calls.push('check')
    this.emit('checking-for-update')
    if (this.next === 'available') this.emit('update-available', { version: '1.1.0' })
    if (this.next === 'none') this.emit('update-not-available', { version: '1.0.0' })
    if (this.next === 'error') this.emit('error', new Error('HttpError: 404 Not Found latest.yml'))
    if (this.next === 'throw') throw new Error('getaddrinfo ENOTFOUND github.com')
    return null
  }
  async downloadUpdate() {
    this.calls.push('download')
    this.emit('download-progress', { percent: 42.4 })
    if (this.downloadFails) {
      this.emit('error', new Error('sha512 checksum mismatch'))
      return null
    }
    this.emit('update-downloaded', { version: '1.1.0' })
    return null
  }
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
    this.calls.push(`install:${isSilent}:${isForceRunAfter}`)
  }
}

function updater(opts: { packaged?: boolean } = {}) {
  const fake = new FakeUpdater()
  const pushes: string[] = []
  let loaded = 0
  const u = createUpdater({
    load: () => {
      loaded++
      return fake
    },
    logger: createLogger(),
    currentVersion: '1.0.0',
    isPackaged: opts.packaged ?? true,
    onChange: (s) => pushes.push(s.status)
  })
  return { u, fake, pushes, loaded: () => loaded }
}

describe('app updates', () => {
  it('is off outside the installed app and never loads the updater', async () => {
    const { u, loaded } = updater({ packaged: false })
    expect(u.state().status).toBe('off')
    expect((await u.check()).status).toBe('off')
    expect(loaded()).toBe(0)
    await expect(u.download()).rejects.toThrow('no update to download')
    expect(() => u.install()).toThrow('not downloaded')
  })

  it('turns off automatic download and install the moment it loads', async () => {
    const { u, fake } = updater()
    fake.next = 'none'
    await u.check()
    expect(fake.autoDownload).toBe(false)
    expect(fake.autoInstallOnAppQuit).toBe(false)
    expect(fake.allowPrerelease).toBe(false)
    expect(fake.allowDowngrade).toBe(false)
    expect(u.state().status).toBe('none')
    expect(u.state().message).toContain('latest version (1.0.0)')
  })

  it('finds an update but waits for Download, then waits for Restart and install', async () => {
    const { u, fake, pushes } = updater()
    const found = await u.check()
    expect(found.status).toBe('available')
    expect(found.version).toBe('1.1.0')
    expect(fake.calls).toEqual(['check'])
    // Checking again while one is found does not download it.
    await u.check()
    expect(fake.calls).not.toContain('download')
    expect(() => u.install()).toThrow('not downloaded')

    const done = await u.download()
    expect(done.status).toBe('ready')
    expect(done.percent).toBe(100)
    expect(pushes).toContain('downloading')
    expect(fake.calls).not.toContain(expect.stringMatching(/^install/))
    // Once ready, a check does nothing.
    await u.check()
    expect(fake.calls.filter((c) => c === 'check')).toHaveLength(2)

    u.install()
    expect(fake.calls.at(-1)).toBe('install:false:true')
  })

  it('keeps the found version when a download fails its check, so it can be tried again', async () => {
    const { u, fake } = updater()
    await u.check()
    fake.downloadFails = true
    const s = await u.download()
    expect(s.status).toBe('available')
    expect(s.message).toContain('failed its safety check')
    expect(() => u.install()).toThrow()
  })

  it('says so when this copy cannot update itself', async () => {
    const { u, fake } = updater()
    fake.checkForUpdates = async () => null
    const s = await u.check()
    expect(s.status).toBe('off')
    expect(s.message).toContain("can't update itself")
  })

  it('explains errors in plain words', async () => {
    const a = updater()
    a.fake.next = 'error'
    const none = await a.u.check()
    expect(none.message).toBe('No app updates have been published yet.')
    expect(none.status).toBe('none')
    const b = updater()
    b.fake.next = 'throw'
    const s = await b.u.check()
    expect(s.status).toBe('error')
    expect(s.message).toContain("Couldn't reach the update server")
    expect(updateErrorMessage(new Error('HttpError: 403'))).toBe('The update server refused the request.')
    expect(updateErrorMessage(new Error('weird'))).toContain('current version keeps working')
  })
})

describe('crash and update IPC', () => {
  function handlers(over: Record<string, unknown> = {}) {
    const db = memDb()
    const root = tmp('yta-ipc-p10-')
    const crm = crmDeps(db, join(root, 'media'))
    const crash = createCrashLog({ dir: join(root, 'logs', 'crashes'), version: '1', platform: 'x', now: clock() })
    const up = updater()
    const h = createHandlers({
      clients: createClientsRepo(db),
      settings: createSettingsRepo(db),
      keychain: createKeychain(memoryBackend()),
      logger: createLogger(),
      info: () => ({ version: '1', platform: 'linux', dataDir: root }),
      testKey: async () => ({ valid: true, message: '' }),
      ...crm.deps,
      crash,
      updater: up.u,
      logsDir: join(root, 'logs'),
      ...over
    })
    return { h, crash, crm, up, root }
  }

  it('saves window errors as crash logs, validates them and limits a flood', async () => {
    const { h, crash } = handlers()
    expect(await h[CHANNELS.appReportError]!({ message: 'x is undefined', stack: 'at App (app.js:1:1)', source: 'app.js:1' })).toEqual({ ok: true, data: true })
    expect(crash.summary().count).toBe(1)
    expect(crash.summary().latest?.kind).toBe('renderer')
    expect((await h[CHANNELS.appReportError]!({ message: 'a'.repeat(3000) })) as { ok: boolean }).toMatchObject({ ok: false })
    expect((await h[CHANNELS.appReportError]!({ message: 'x', extra: 1 })) as { ok: boolean }).toMatchObject({ ok: false })
    for (let i = 0; i < 40; i++) await h[CHANNELS.appReportError]!({ message: `loop ${i}` })
    expect(crash.summary().count).toBe(20)
  })

  it('opens the crash and log folders and reports the crash summary', async () => {
    const { h, crm, root } = handlers()
    await h[CHANNELS.appOpenCrashes]!()
    await h[CHANNELS.appOpenLogs]!()
    expect(crm.opened).toEqual([`path:${join(root, 'logs', 'crashes')}`, `path:${join(root, 'logs')}`])
    expect(await h[CHANNELS.appCrashes]!()).toMatchObject({ ok: true, data: { count: 0, latest: null } })
  })

  it('runs check, download and install only through their own channels', async () => {
    const { h, up } = handlers()
    expect(await h[CHANNELS.updatesState]!()).toMatchObject({ ok: true, data: { status: 'idle' } })
    expect(await h[CHANNELS.updatesInstall]!()).toMatchObject({ ok: false })
    expect(await h[CHANNELS.updatesDownload]!()).toMatchObject({ ok: false })
    expect(await h[CHANNELS.updatesCheck]!()).toMatchObject({ ok: true, data: { status: 'available' } })
    expect(up.fake.calls).toEqual(['check'])
    expect(await h[CHANNELS.updatesDownload]!()).toMatchObject({ ok: true, data: { status: 'ready' } })
    expect(await h[CHANNELS.updatesInstall]!()).toEqual({ ok: true, data: true })
    expect(up.fake.calls.at(-1)).toBe('install:false:true')
  })

  it('has the automatic check on by default, and it can be turned off', () => {
    const db = memDb()
    const s = createSettingsRepo(db)
    expect(s.get().autoCheckUpdates).toBe(true)
    expect(s.update({ autoCheckUpdates: false }).autoCheckUpdates).toBe(false)
  })
})

describe('packaging config', () => {
  const cfg = parseYaml(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8')) as any

  it('builds a Windows installer and a macOS dmg plus the zip the updater needs', () => {
    expect(cfg.win.target[0].target).toBe('nsis')
    expect(cfg.nsis.oneClick).toBe(false)
    expect(cfg.nsis.deleteAppDataOnUninstall).toBe(false)
    const mac = cfg.mac.target.map((t: { target: string }) => t.target)
    expect(mac).toEqual(['dmg', 'zip'])
    expect(cfg.mac.hardenedRuntime).toBe(true)
    expect(existsSync(join(__dirname, '..', cfg.mac.entitlements))).toBe(true)
    expect(existsSync(join(__dirname, '..', 'build', 'icon.png'))).toBe(true)
  })

  it('reads updates from the public releases repo, never the private source repo', () => {
    expect(cfg.publish).toMatchObject({ provider: 'github', owner: 'pranjal-25-2006', repo: 'yt-automation-releases' })
    expect(cfg.publish.private).toBeUndefined()
    expect(cfg.publish.token).toBeUndefined()
  })

  it('normal builds never upload; only the release scripts do', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'))
    expect(pkg.scripts['dist:win']).toContain('--publish never')
    expect(pkg.scripts['dist:mac']).toContain('--publish never')
    expect(pkg.scripts['release:win']).toContain('--publish always')
    expect(pkg.dependencies['electron-updater']).toBeTruthy()
  })
})
