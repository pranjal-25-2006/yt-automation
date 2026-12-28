import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g, // Anthropic keys
  /\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, // auth headers
  /\b(?:x-api-key|api[_-]?key|access[_-]?token|authorization|password|secret)["']?\s*[:=]\s*["']?[^\s"',}]{6,}/gi,
  /\bEAA[A-Za-z0-9]{20,}/g // Meta access tokens
]

/** The response headers electron-updater adds to a failed request. Long, and they hold cookies. */
const HEADER_DUMP = /\n?Headers: \{\n[\s\S]*?\n\}/g

const known = new Set<string>()

/** Register a secret value at runtime so it is masked even if it matches no pattern. */
export function registerSecret(value: string | null | undefined): void {
  if (value && value.length >= 6) known.add(value)
}

export function redact(input: string): string {
  let out = input.replace(HEADER_DUMP, '')
  for (const s of known) out = out.split(s).join('[REDACTED]')
  for (const re of PATTERNS) out = out.replace(re, '[REDACTED]')
  return out
}

type Level = 'info' | 'warn' | 'error'

function serialize(arg: unknown): string {
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`
  if (typeof arg === 'string') return arg
  try {
    return JSON.stringify(arg)
  } catch {
    return String(arg)
  }
}

/** Local-only logger. Writes redacted lines to a file; never sends logs anywhere. */
export function createLogger(file?: string) {
  if (file) mkdirSync(dirname(file), { recursive: true })
  const write = (level: Level, args: unknown[]) => {
    const line = redact(`${new Date().toISOString()} ${level.toUpperCase()} ${args.map(serialize).join(' ')}`)
    if (file) {
      try {
        appendFileSync(file, line + '\n')
      } catch {
        /* logging must never crash the app */
      }
    }
    if (process.env.NODE_ENV !== 'test') (level === 'error' ? console.error : console.log)(line)
  }
  return {
    info: (...a: unknown[]) => write('info', a),
    warn: (...a: unknown[]) => write('warn', a),
    error: (...a: unknown[]) => write('error', a)
  }
}

export type Logger = ReturnType<typeof createLogger>
