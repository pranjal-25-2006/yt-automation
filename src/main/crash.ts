import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CrashEntry, CrashKind, CrashSummary } from '@shared/updates'
import { redact, type Logger } from './logger'

/**
 * Local crash logs. Every crash or unexpected error becomes one small text file in the data
 * folder's logs/crashes. Nothing is ever uploaded: there is no network code in this file, and the
 * native crash reporter is started with uploads off (see startNativeCrashReporter).
 */

export type { CrashEntry, CrashKind, CrashSummary }

/** Keep the newest files only, so the folder never grows without end. */
export const MAX_CRASH_FILES = 50
const MAX_DETAIL = 20_000

export interface CrashLogDeps {
  dir: string
  version: string
  platform: string
  now?: () => Date
  /** Home folder to hide from paths in stacks. */
  home?: string
}

function describe(detail: unknown): string {
  if (detail instanceof Error) {
    const extra = (detail as Error & { code?: unknown }).code
    return [`${detail.name}: ${detail.message}`, extra ? `code: ${String(extra)}` : '', detail.stack ?? ''].filter(Boolean).join('\n')
  }
  if (typeof detail === 'string') return detail
  try {
    return JSON.stringify(detail, null, 2)
  } catch {
    return String(detail)
  }
}

/** Removes secrets and the user's home folder from text before it is written. */
export function cleanCrashText(text: string, home = homedir()): string {
  let out = redact(text)
  if (home && home.length > 1) {
    out = out.split(home).join('~')
    // Windows stacks can use either slash.
    if (home.includes('\\')) out = out.split(home.replace(/\\/g, '/')).join('~')
  }
  return out.length > MAX_DETAIL ? `${out.slice(0, MAX_DETAIL)}\n… (cut at ${MAX_DETAIL} characters)` : out
}

const NAME_RE = /^crash-(\d{8}T\d{9})-(\d{2})-([a-z-]+)\.txt$/

export function createCrashLog(d: CrashLogDeps) {
  const now = d.now ?? (() => new Date())
  mkdirSync(d.dir, { recursive: true })

  const files = (): string[] => {
    try {
      return readdirSync(d.dir).filter((f) => NAME_RE.test(f)).sort()
    } catch {
      return []
    }
  }

  const prune = () => {
    const all = files()
    for (const f of all.slice(0, Math.max(0, all.length - MAX_CRASH_FILES))) {
      try {
        unlinkSync(join(d.dir, f))
      } catch {
        /* a file we can't remove is not worth crashing over */
      }
    }
  }

  const read = (file: string): CrashEntry | null => {
    const m = NAME_RE.exec(file)
    if (!m) return null
    let at = ''
    let summary = ''
    try {
      const text = readFileSync(join(d.dir, file), 'utf8')
      at = /^Time: (.+)$/m.exec(text)?.[1] ?? statSync(join(d.dir, file)).mtime.toISOString()
      summary = /^Error: (.+)$/m.exec(text)?.[1] ?? ''
    } catch {
      return null
    }
    return { file, kind: m[3] as CrashKind, at, summary: summary.slice(0, 200) }
  }

  return {
    dir: d.dir,

    /** Writes one crash file and returns its path, or null when the disk refuses. */
    write(kind: CrashKind, detail: unknown, context: Record<string, string | number | undefined> = {}): string | null {
      const t = now()
      // Milliseconds plus a two-digit counter, so names sort in the order the crashes happened.
      const stamp = t.toISOString().replace(/[-:.]/g, '').slice(0, 18)
      const taken = new Set(files())
      let i = 0
      let name = ''
      do name = `crash-${stamp}-${String(i++).padStart(2, '0')}-${kind}.txt`
      while (taken.has(name) && i < 100)
      const body = describe(detail)
      const lines = [
        `yt automation crash log (kept on this computer only)`,
        `Time: ${t.toISOString()}`,
        `Kind: ${kind}`,
        `Version: ${d.version}`,
        `Platform: ${d.platform}`,
        ...Object.entries(context)
          .filter(([, v]) => v !== undefined && v !== '')
          .map(([k, v]) => `${k}: ${String(v)}`),
        `Error: ${body.split('\n')[0]}`,
        '',
        body
      ]
      try {
        writeFileSync(join(d.dir, name), cleanCrashText(lines.join('\n'), d.home) + '\n')
        prune()
        return join(d.dir, name)
      } catch {
        return null
      }
    },

    /** Newest first. */
    list(): CrashEntry[] {
      return files()
        .reverse()
        .map(read)
        .filter((e): e is CrashEntry => e !== null)
    },

    summary(): CrashSummary {
      const all = this.list()
      return { dir: d.dir, count: all.length, latest: all[0] ?? null }
    }
  }
}

export type CrashLog = ReturnType<typeof createCrashLog>

/** The parts of Electron the handlers touch, so tests can pass fakes. */
export interface ProcessLike {
  on(event: 'uncaughtException', fn: (err: Error) => void): unknown
  on(event: 'unhandledRejection', fn: (reason: unknown) => void): unknown
}
export interface AppLike {
  on(event: 'render-process-gone', fn: (e: unknown, wc: { reload(): void; isDestroyed(): boolean }, details: { reason: string; exitCode: number }) => void): unknown
  on(event: 'child-process-gone', fn: (e: unknown, details: { type: string; reason: string; exitCode: number; name?: string; serviceName?: string }) => void): unknown
}

/** Reasons that are a normal close, not a crash. */
const CLEAN = new Set(['clean-exit'])

export function installCrashHandlers(d: { process: ProcessLike; app: AppLike; crash: CrashLog; logger: Logger }) {
  d.process.on('uncaughtException', (err) => {
    const file = d.crash.write('main', err)
    d.logger.error('uncaught exception, crash log written', file ?? '(could not write)', err)
  })
  d.process.on('unhandledRejection', (reason) => {
    const file = d.crash.write('rejection', reason)
    d.logger.error('unhandled rejection, crash log written', file ?? '(could not write)', reason)
  })
  d.app.on('render-process-gone', (_e, wc, details) => {
    if (CLEAN.has(details.reason)) return
    const file = d.crash.write('renderer-gone', `The app window stopped (${details.reason}, exit code ${details.exitCode}).`, {
      reason: details.reason,
      exitCode: details.exitCode
    })
    d.logger.error('window process gone', details.reason, file ?? '')
    // Bring the window back rather than leaving a blank screen. Killed means the user or the OS did it.
    if (details.reason !== 'killed' && !wc.isDestroyed()) wc.reload()
  })
  d.app.on('child-process-gone', (_e, details) => {
    if (CLEAN.has(details.reason)) return
    const file = d.crash.write('child-gone', `A helper process stopped (${details.type}, ${details.reason}, exit code ${details.exitCode}).`, {
      type: details.type,
      name: details.name ?? details.serviceName,
      reason: details.reason,
      exitCode: details.exitCode
    })
    d.logger.error('helper process gone', details.type, details.reason, file ?? '')
  })
}
