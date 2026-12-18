import type { UpdateState } from '@shared/updates'
import type { Logger } from './logger'

/**
 * App updates. Wraps electron-updater so the rules live in one tested place:
 * - The app may look for a newer version on its own, but it never downloads one until you press
 *   Download, and never installs one until you press Restart and install.
 * - Only the installed app updates. A dev build or an unpacked folder shows "off".
 * - Nothing about you or your clients is sent: the check is a plain download of the release list.
 */

/** The parts of electron-updater's autoUpdater that this file uses. */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  allowDowngrade: boolean
  on(event: 'checking-for-update', fn: () => void): unknown
  on(event: 'update-available', fn: (info: { version: string }) => void): unknown
  on(event: 'update-not-available', fn: (info: { version: string }) => void): unknown
  on(event: 'download-progress', fn: (p: { percent: number }) => void): unknown
  on(event: 'update-downloaded', fn: (info: { version: string }) => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface UpdaterDeps {
  /** Returns the updater, loaded lazily so tests and dev builds never touch electron-updater. */
  load: () => UpdaterLike
  logger: Logger
  currentVersion: string
  /** False in dev and in tests. Updates only run in the installed app. */
  isPackaged: boolean
  /** Called on every change, to push the state to the window. */
  onChange?: (s: UpdateState) => void
  now?: () => Date
}

const NOT_PUBLISHED = 'No app updates have been published yet.'

/** Turns updater errors into plain words. The full error goes to the local log. */
export function updateErrorMessage(err: unknown): string {
  const text = err instanceof Error ? `${err.message} ${(err as Error & { code?: string }).code ?? ''}` : String(err)
  if (/\b404\b|HttpError: 404|Cannot find latest|No published versions|latest(-mac)?\.yml/i.test(text)) return NOT_PUBLISHED
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::ERR_|getaddrinfo|socket hang up/i.test(text)) return "Couldn't reach the update server. Check the internet connection and try again."
  if (/sha512 checksum mismatch|signature|not signed|code ?sign/i.test(text)) return 'The downloaded update failed its safety check, so it was not installed. The current version keeps working.'
  if (/\b(401|403)\b/.test(text)) return 'The update server refused the request.'
  return 'The update check failed. The current version keeps working. Details are in the app log.'
}

export function createUpdater(d: UpdaterDeps) {
  const now = d.now ?? (() => new Date())
  let state: UpdateState = d.isPackaged
    ? { status: 'idle', currentVersion: d.currentVersion, message: 'Not checked yet.' }
    : { status: 'off', currentVersion: d.currentVersion, message: 'Updates work in the installed app only.' }
  let updater: UpdaterLike | null = null

  const set = (patch: Partial<UpdateState>) => {
    state = { ...state, ...patch }
    d.onChange?.(state)
  }

  const get = (): UpdaterLike => {
    if (updater) return updater
    const u = d.load()
    // The two rules that matter: never download or install on our own.
    u.autoDownload = false
    u.autoInstallOnAppQuit = false
    u.allowPrerelease = false
    u.allowDowngrade = false
    u.on('checking-for-update', () => set({ status: 'checking', message: 'Looking for a newer version…' }))
    u.on('update-available', (info) =>
      set({ status: 'available', version: info.version, percent: undefined, checkedAt: now().toISOString(), message: `Version ${info.version} is available. Press Download when you're ready.` })
    )
    u.on('update-not-available', () =>
      set({ status: 'none', version: undefined, checkedAt: now().toISOString(), message: `You have the latest version (${d.currentVersion}).` })
    )
    u.on('download-progress', (p) => {
      const percent = Math.max(0, Math.min(100, Math.round(p.percent)))
      set({ status: 'downloading', percent, message: `Downloading version ${state.version}: ${percent}%` })
    })
    u.on('update-downloaded', (info) =>
      set({ status: 'ready', version: info.version, percent: 100, message: `Version ${info.version} is downloaded. Press Restart and install when you're ready. Your data stays where it is.` })
    )
    u.on('error', (err) => {
      d.logger.error('update error', err)
      // A failed download keeps the found version, so Download can be pressed again.
      const message = updateErrorMessage(err)
      const back = state.status === 'downloading' && state.version ? 'available' : message === NOT_PUBLISHED ? 'none' : 'error'
      set({ status: back, percent: undefined, checkedAt: now().toISOString(), message })
    })
    updater = u
    return u
  }

  return {
    state: () => state,

    /** Looks for a newer version. Never downloads. */
    async check(): Promise<UpdateState> {
      if (state.status === 'off') return state
      if (state.status === 'checking' || state.status === 'downloading') return state
      // Once downloaded, keep it ready rather than checking again.
      if (state.status === 'ready') return state
      try {
        set({ status: 'checking', message: 'Looking for a newer version…' })
        await get().checkForUpdates()
      } catch (err) {
        d.logger.error('update check failed', err)
        const message = updateErrorMessage(err)
        // The error event may already have set this; an empty release list is not a fault.
        set({ status: message === NOT_PUBLISHED ? 'none' : 'error', checkedAt: now().toISOString(), message })
      }
      // No event came back: this copy can't update itself (for example an unpacked folder).
      if ((state.status as UpdateState['status']) === 'checking')
        set({ status: 'off', message: "This copy of the app can't update itself. Install it with the Windows installer or the macOS dmg to get updates." })
      return state
    },

    /** Downloads the found update. Only after you press Download. */
    async download(): Promise<UpdateState> {
      if (state.status !== 'available') throw new Error('There is no update to download. Check for updates first.')
      try {
        set({ status: 'downloading', percent: 0, message: `Downloading version ${state.version}: 0%` })
        await get().downloadUpdate()
      } catch (err) {
        d.logger.error('update download failed', err)
        set({ status: 'available', percent: undefined, message: updateErrorMessage(err) })
      }
      return state
    },

    /** Quits and installs. Only after you press Restart and install. */
    install(): void {
      if (state.status !== 'ready') throw new Error('The update is not downloaded yet.')
      d.logger.info('installing update', state.version)
      // isSilent false: the Windows installer shows its window. isForceRunAfter true: reopen the app.
      get().quitAndInstall(false, true)
    }
  }
}

export type Updater = ReturnType<typeof createUpdater>

/** How often the app looks for a newer version while it stays open. */
export const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60 * 1000
