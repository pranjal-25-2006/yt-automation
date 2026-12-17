import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crossSpawn from 'cross-spawn'

/**
 * Runs Claude through the Claude Code CLI on this laptop (`claude -p`), signed in with the
 * user's own Claude plan. Anthropic allows this for the user's own use on their own computer.
 * The app never sees or stores the plan's sign-in: Claude Code keeps it.
 *
 * Every run:
 * - starts in an empty temp folder, so no project settings, hooks or CLAUDE.md load,
 * - turns tools off (Read only, inside that folder, when files are attached),
 * - removes API key variables from the environment, so the plan is used and not a key,
 * - asks for JSON in a fixed shape with --json-schema.
 */

export interface ChildLike {
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  stdin: NodeJS.WritableStream | null
  on(event: 'close', cb: (code: number | null) => void): this
  on(event: 'error', cb: (err: Error) => void): this
  kill(signal?: NodeJS.Signals): boolean
}
export type SpawnFn = (cmd: string, args: string[], opts: SpawnOptions) => ChildLike

export interface ClaudeCodeDeps {
  /** Path to the claude executable. Default: "claude" from PATH. */
  command?: () => string
  /** Replaced in tests so nothing runs. */
  spawn?: SpawnFn
  timeoutMs?: number
  platform?: NodeJS.Platform
}

export interface ClaudeCodeStatus {
  installed: boolean
  loggedIn: boolean
  /** 'claude.ai' when signed in with a plan, 'console' or 'api_key' otherwise. */
  authMethod: string | null
  usesPlan: boolean
  version: string | null
  message: string
}

export interface AskInput {
  model: string
  effort: 'low' | 'medium' | 'high'
  system: string
  user: string
  jsonSchema: Record<string, unknown>
  /** Files written into the temp folder and readable with the Read tool. */
  files?: Array<{ name: string; data: Buffer }>
}

export interface AskResult {
  /** The structured answer as JSON text, or the plain result when none came back. */
  text: string
  model: string
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Claude Code's own estimate in USD. Plan use is not billed per call. */
  estimateUsd: number
}

/** Plan limit reached. The pipeline waits and tries again later. */
export class PlanLimitError extends Error {
  constructor(
    message: string,
    public resetsAt: string | null
  ) {
    super(message)
  }
}
/** Something the user can fix (not installed, not signed in). */
export class ClaudeCodeError extends Error {}

const STRIP_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const k of STRIP_ENV) delete out[k]
  return out
}

export function buildArgs(input: AskInput, withFiles: boolean): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(input.jsonSchema),
    '--system-prompt',
    input.system,
    '--tools',
    withFiles ? 'Read' : '',
    ...(withFiles ? ['--allowedTools', 'Read'] : []),
    '--model',
    input.model,
    '--effort',
    input.effort,
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--permission-mode',
    'dontAsk'
  ]
}

const LIMIT_RE = /(usage limit|rate limit|limit reached|hit your .*limit|out of usage|session limit|weekly limit)/i

/** Turns the CLI's JSON result into an answer or an error the user can act on. */
export function parseResult(stdout: string): AskResult {
  let r: Record<string, any>
  try {
    const lines = stdout.trim().split('\n')
    r = JSON.parse(lines[lines.length - 1])
  } catch {
    throw new ClaudeCodeError('Claude Code gave an answer the app could not read. Update Claude Code and try again.')
  }
  const resultText = typeof r.result === 'string' ? r.result : ''
  if (r.is_error) {
    if (LIMIT_RE.test(resultText) || r.api_error_status === 429) {
      const m = resultText.match(/resets? (?:at )?([^·.\n]+)/i)
      throw new PlanLimitError(`Your Claude plan limit is used up for now.${m ? ` It resets ${m[1].trim()}.` : ''}`, m ? m[1].trim() : null)
    }
    if (/auth|sign(ed)? in|log ?in/i.test(resultText))
      throw new ClaudeCodeError('Claude Code is not signed in. Open a terminal, run "claude", and sign in with your Claude account.')
    throw new ClaudeCodeError(`Claude Code could not finish: ${resultText.slice(0, 200) || 'unknown error'}`)
  }
  const models = r.modelUsage && typeof r.modelUsage === 'object' ? Object.keys(r.modelUsage) : []
  const u = r.usage ?? {}
  return {
    text: r.structured_output !== undefined && r.structured_output !== null ? JSON.stringify(r.structured_output) : resultText,
    model: models[0] ?? 'claude-code',
    usage: {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0
    },
    estimateUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : 0
  }
}

export function createClaudeCode(d: ClaudeCodeDeps = {}) {
  const platform = d.platform ?? process.platform
  const doSpawn: SpawnFn =
    d.spawn ?? ((cmd, args, opts) => (platform === 'win32' ? crossSpawn(cmd, args, opts) : nodeSpawn(cmd, args, opts)) as unknown as ChildLike)
  const command = () => d.command?.() || 'claude'

  function exec(args: string[], opts: { cwd: string; stdin?: string; timeoutMs: number }): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      let child: ChildLike
      try {
        child = doSpawn(command(), args, { cwd: opts.cwd, env: cleanEnv(process.env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (e) {
        reject(e)
        return
      }
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new ClaudeCodeError('Claude Code took too long to answer. Try again.'))
      }, opts.timeoutMs)
      child.stdout?.on('data', (b: Buffer) => (stdout += b.toString('utf8')))
      child.stderr?.on('data', (b: Buffer) => (stderr += b.toString('utf8')))
      child.on('error', (err: Error & { code?: string }) => {
        clearTimeout(timer)
        if (err.code === 'ENOENT') reject(new ClaudeCodeError('Claude Code is not installed on this laptop. Install it, then sign in with your Claude account.'))
        else reject(err)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code, stdout, stderr })
      })
      if (opts.stdin !== undefined) child.stdin?.end(opts.stdin)
      else child.stdin?.end()
    })
  }

  async function status(): Promise<ClaudeCodeStatus> {
    const dir = tmpdir()
    let version: string | null = null
    try {
      const v = await exec(['--version'], { cwd: dir, timeoutMs: 20_000 })
      version = v.stdout.trim().split(/\s/)[0] || null
    } catch (e) {
      if (e instanceof ClaudeCodeError && /not installed/.test(e.message))
        return { installed: false, loggedIn: false, authMethod: null, usesPlan: false, version: null, message: e.message }
      throw e
    }
    const s = await exec(['auth', 'status', '--json'], { cwd: dir, timeoutMs: 20_000 })
    let parsed: { loggedIn?: boolean; authMethod?: string } = {}
    try {
      parsed = JSON.parse(s.stdout)
    } catch {
      /* older versions print text */
    }
    const loggedIn = parsed.loggedIn === true
    const authMethod = parsed.authMethod ?? null
    const usesPlan = loggedIn && authMethod === 'claude.ai'
    const message = !loggedIn
      ? 'Claude Code is installed but not signed in. Open a terminal, run "claude", and sign in with your Claude account.'
      : usesPlan
        ? 'Signed in with your Claude plan. Runs count toward your plan limits.'
        : 'Claude Code is signed in, but not with a Claude plan, so runs are billed to that account.'
    return { installed: true, loggedIn, authMethod, usesPlan, version, message }
  }

  async function ask(input: AskInput): Promise<AskResult> {
    const dir = mkdtempSync(join(tmpdir(), 'yta-cc-'))
    try {
      const files = input.files ?? []
      for (const f of files) writeFileSync(join(dir, f.name), f.data)
      const user = files.length
        ? `Read these files in the current folder first: ${files.map((f) => f.name).join(', ')}.\n\n${input.user}`
        : input.user
      const res = await exec(buildArgs(input, files.length > 0), { cwd: dir, stdin: user, timeoutMs: d.timeoutMs ?? 300_000 })
      if (!res.stdout.trim()) {
        throw new ClaudeCodeError(`Claude Code stopped without an answer${res.stderr ? `: ${res.stderr.trim().slice(0, 200)}` : '.'}`)
      }
      return parseResult(res.stdout)
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  return { status, ask }
}
export type ClaudeCode = ReturnType<typeof createClaudeCode>
