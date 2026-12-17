import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildArgs,
  ClaudeCodeError,
  cleanEnv,
  createClaudeCode,
  parseResult,
  PlanLimitError,
  type AskInput,
  type ChildLike,
  type ClaudeCode,
  type SpawnFn
} from '../src/main/ai/claude-code'
import type { ScriptBody } from '../src/shared/ai'
import { aiStack, memDb } from './helpers'

const INPUT: AskInput = {
  model: 'claude-sonnet-5-5',
  effort: 'medium',
  system: 'You write short ads.',
  user: 'Write one.',
  jsonSchema: { type: 'object', properties: { a: { type: 'string' } } }
}

const okResult = (structured: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    structured_output: structured,
    modelUsage: { 'claude-sonnet-5-5': {} },
    usage: { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 },
    total_cost_usd: 0.0123,
    ...extra
  })

interface Spawned {
  cmd: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  stdin: string
  filesSeen: Record<string, string>
}

/** A fake `claude` process. Each queued answer serves one spawn, in order. Nothing is executed. */
function fakeSpawn(answers: Array<{ stdout?: string; stderr?: string; code?: number; error?: string }>) {
  const spawned: Spawned[] = []
  const spawn: SpawnFn = (cmd, args, opts) => {
    const child = new EventEmitter() as EventEmitter & ChildLike
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const stdin = new PassThrough()
    Object.assign(child, { stdout, stderr, stdin, kill: () => true })
    const rec: Spawned = { cmd, args, cwd: String(opts.cwd), env: opts.env as NodeJS.ProcessEnv, stdin: '', filesSeen: {} }
    spawned.push(rec)
    let input = ''
    stdin.on('data', (b: Buffer) => (input += b.toString('utf8')))
    stdin.on('finish', () => {
      rec.stdin = input
      // Note which attached files were present in the temp folder while the run was going.
      const m = input.match(/current folder first: ([^\n]+)\./)
      if (m) for (const name of m[1]!.split(', ')) {
        const p = `${rec.cwd}/${name}`
        rec.filesSeen[name] = existsSync(p) ? readFileSync(p, 'utf8') : '(missing)'
      }
      const a = answers.shift()
      setImmediate(() => {
        if (!a) return child.emit('error', new Error('unexpected extra spawn'))
        if (a.error) return child.emit('error', Object.assign(new Error(a.error), { code: a.error }))
        if (a.stdout) stdout.write(a.stdout)
        if (a.stderr) stderr.write(a.stderr)
        stdout.end()
        stderr.end()
        child.emit('close', a.code ?? 0)
      })
    })
    return child
  }
  return { spawn, spawned }
}

describe('Claude Code runner', () => {
  it('builds a locked-down headless command with JSON output and no tools', () => {
    const args = buildArgs(INPUT, false)
    expect(args.slice(0, 3)).toEqual(['-p', '--output-format', 'json'])
    expect(args[args.indexOf('--json-schema') + 1]).toBe(JSON.stringify(INPUT.jsonSchema))
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('You write short ads.')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).not.toContain('--allowedTools')
    expect(args[args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5')
    expect(args[args.indexOf('--effort') + 1]).toBe('medium')
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
    expect(args).toContain('--no-session-persistence')
    expect(args).toContain('--strict-mcp-config')
    expect(args).toContain('--disable-slash-commands')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk')
    // --bare would skip the plan sign-in, so it must never be used.
    expect(args).not.toContain('--bare')
    // The prompt itself goes over stdin, never in the argument list.
    expect(args).not.toContain('Write one.')
  })

  it('allows only the Read tool when files are attached', () => {
    const args = buildArgs(INPUT, true)
    expect(args[args.indexOf('--tools') + 1]).toBe('Read')
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read')
  })

  it('removes API key variables so the plan is used, and keeps everything else', () => {
    const env = cleanEnv({
      PATH: '/usr/bin',
      HOME: '/home/p',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      ANTHROPIC_AUTH_TOKEN: 't',
      ANTHROPIC_BASE_URL: 'http://x',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1'
    })
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/p' })
  })

  it('reads the structured answer, the model and the token counts', () => {
    const r = parseResult('some log line\n' + okResult({ a: 'hi' }))
    expect(JSON.parse(r.text)).toEqual({ a: 'hi' })
    expect(r.model).toBe('claude-sonnet-5-5')
    expect(r.usage).toEqual({ input: 120, output: 80, cacheRead: 10, cacheWrite: 5 })
    expect(r.estimateUsd).toBeCloseTo(0.0123)
  })

  it('falls back to the plain result text when there is no structured answer', () => {
    const r = parseResult(JSON.stringify({ is_error: false, result: '{"a":"x"}', usage: {} }))
    expect(r.text).toBe('{"a":"x"}')
    expect(r.model).toBe('claude-code')
  })

  it('turns a used-up plan into a PlanLimitError with the reset time', () => {
    const out = JSON.stringify({ is_error: true, result: "You've hit your session limit · resets 7pm (Asia/Calcutta)" })
    try {
      parseResult(out)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(PlanLimitError)
      expect((e as PlanLimitError).resetsAt).toBe('7pm (Asia/Calcutta)')
      expect((e as Error).message).toMatch(/plan limit is used up/)
    }
    expect(() => parseResult(JSON.stringify({ is_error: true, result: 'Overloaded', api_error_status: 429 }))).toThrow(PlanLimitError)
  })

  it('tells the user to sign in when Claude Code is not signed in', () => {
    const out = JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' })
    expect(() => parseResult(out)).toThrow(/not signed in/)
  })

  it('reports unreadable output and other errors plainly', () => {
    expect(() => parseResult('not json at all')).toThrow(ClaudeCodeError)
    expect(() => parseResult(JSON.stringify({ is_error: true, result: 'Model not found' }))).toThrow(/could not finish: Model not found/)
  })

  it('checks the install and the plan sign-in', async () => {
    const f = fakeSpawn([
      { stdout: '2.1.351 (Claude Code)\n' },
      { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }) }
    ])
    const cc = createClaudeCode({ spawn: f.spawn, command: () => '/opt/claude' })
    const s = await cc.status()
    expect(s).toMatchObject({ installed: true, loggedIn: true, usesPlan: true, version: '2.1.351', authMethod: 'claude.ai' })
    expect(f.spawned.map((x) => x.args)).toEqual([['--version'], ['auth', 'status', '--json']])
    expect(f.spawned[0]!.cmd).toBe('/opt/claude')
  })

  it('says when Claude Code is signed in but not with a plan, or not signed in', async () => {
    const api = await createClaudeCode({ spawn: fakeSpawn([{ stdout: '2.1.0' }, { stdout: JSON.stringify({ loggedIn: true, authMethod: 'console' }) }]).spawn }).status()
    expect(api.usesPlan).toBe(false)
    expect(api.message).toMatch(/not with a Claude plan/)
    const none = await createClaudeCode({ spawn: fakeSpawn([{ stdout: '2.1.0' }, { stdout: JSON.stringify({ loggedIn: false, authMethod: 'none' }) }]).spawn }).status()
    expect(none).toMatchObject({ installed: true, loggedIn: false, usesPlan: false })
    expect(none.message).toMatch(/not signed in/)
  })

  it('says when Claude Code is not installed', async () => {
    const s = await createClaudeCode({ spawn: fakeSpawn([{ error: 'ENOENT' }]).spawn }).status()
    expect(s).toMatchObject({ installed: false, usesPlan: false })
    expect(s.message).toMatch(/not installed/)
  })

  it('asks over stdin in an empty temp folder, without API keys, and cleans the folder up', async () => {
    const before = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-pass'
    try {
      const f = fakeSpawn([{ stdout: okResult({ a: 'done' }) }])
      const cc = createClaudeCode({ spawn: f.spawn })
      const r = await cc.ask({ ...INPUT, files: [{ name: 'file-1.pdf', data: Buffer.from('PDFDATA') }] })
      expect(JSON.parse(r.text)).toEqual({ a: 'done' })
      const run = f.spawned[0]!
      expect(run.env.ANTHROPIC_API_KEY).toBeUndefined()
      expect(run.stdin).toContain('Write one.')
      expect(run.stdin).toContain('file-1.pdf')
      expect(run.filesSeen['file-1.pdf']).toBe('PDFDATA')
      expect(run.args[run.args.indexOf('--tools') + 1]).toBe('Read')
      expect(run.cwd).toMatch(/yta-cc-/)
      expect(existsSync(run.cwd)).toBe(false)
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = before
    }
  })

  it('reports a run that ends with no output', async () => {
    const cc = createClaudeCode({ spawn: fakeSpawn([{ stdout: '', stderr: 'boom', code: 1 }]).spawn })
    await expect(cc.ask(INPUT)).rejects.toThrow(/stopped without an answer: boom/)
  })
})

const BODY: ScriptBody = {
  hook: 'Shaadi 10 din mein hai?',
  hookVariants: ['Shaadi 10 din mein hai?', 'Ek fitting, look ready.', 'Pastel lehenga, aap par bhi.'],
  beats: [
    { onScreenText: '10 din', voiceover: 'Ek hi visit.', visual: 'Bride walks in' },
    { onScreenText: '3D florals', voiceover: 'Haath se lage flowers.', visual: 'Close-up' }
  ],
  cta: 'DM karke trial book kijiye.',
  caption: 'Fitting ka tension khatam.',
  hashtags: ['#bridallehenga'],
  durationS: 30
}

function fakeClaudeCode(answers: Array<string | Error>) {
  const asks: AskInput[] = []
  const cc = {
    status: async () => ({ installed: true, loggedIn: true, authMethod: 'claude.ai', usesPlan: true, version: '2.1.351', message: '' }),
    ask: async (input: AskInput) => {
      asks.push(input)
      const a = answers.shift()
      if (a === undefined) throw new Error('unexpected extra ask')
      if (a instanceof Error) throw a
      return { text: a, model: 'claude-sonnet-5-5', usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 }, estimateUsd: 0.01 }
    }
  } as unknown as ClaudeCode
  return { cc, asks }
}

describe('Claude service on the Claude plan', () => {
  function setup(answers: Array<string | Error>, opts: { budget?: number } = {}) {
    const db = memDb()
    const fake = fakeClaudeCode(answers)
    // No API key and a fetch that throws: nothing may reach the API in plan mode.
    const s = aiStack(db, { key: null, claudeCode: fake.cc })
    s.settings.update({ aiBackend: 'claudeCode' })
    const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat', monthlyBudgetInr: opts.budget })
    const item = s.content.create({ clientId: client.id, title: 'Pastel lehenga trial ad' })
    return { db, s, fake, client, item }
  }

  it('makes a script through Claude Code with no API key, and logs it at no cost', async () => {
    const { s, fake, item, db } = setup([JSON.stringify(BODY)])
    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })
    expect(r.data.version).toBe(1)
    expect(fake.asks).toHaveLength(1)
    const ask = fake.asks[0]!
    expect(ask.model).toBe('claude-sonnet-5-5')
    expect(ask.effort).toBe('medium')
    expect(ask.system).toContain('Brand: Wedding Surat')
    expect(ask.user).toContain('Pastel lehenga trial ad')
    expect(ask.jsonSchema).toBeTypeOf('object')
    const rows = db.prepare('SELECT model, cost_usd, cost_inr FROM usage_log').all() as Array<{ model: string; cost_usd: number; cost_inr: number }>
    expect(rows).toEqual([{ model: 'plan:claude-sonnet-5-5', cost_usd: 0, cost_inr: 0 }])
  })

  it('still runs when the client is over its money budget, since plan runs cost nothing per call', async () => {
    const { s, item, client, db } = setup([JSON.stringify(BODY)], { budget: 100 })
    s.usage.log(
      { clientId: client.id, contentItemId: null, step: 'script', model: 'claude-sonnet-5-5', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 5, inrRate: 85, budgetOverride: false },
      new Date()
    )
    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })
    expect(r.data.version).toBe(1)
    expect(r.meta.budgetWarning).toBeUndefined()
    expect((db.prepare('SELECT COUNT(*) AS n FROM usage_log').get() as { n: number }).n).toBe(2)
  })

  it('retries once on a wrong shape, as with the API', async () => {
    const { s, item, fake } = setup([JSON.stringify({ hook: 'x' }), JSON.stringify(BODY)])
    const r = await s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })
    expect(r.meta.calls).toBe(2)
    expect(fake.asks[1]!.user).toContain('did not match the required format')
  })

  it('passes a used-up plan through as PlanLimitError so work can wait', async () => {
    const { s, item } = setup([new PlanLimitError('Your Claude plan limit is used up for now.', '7pm')])
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })).rejects.toBeInstanceOf(PlanLimitError)
    expect(s.scripts.list(item.id)).toEqual([])
  })

  it('shows sign-in problems as a plain message', async () => {
    const { s, item } = setup([new ClaudeCodeError('Claude Code is not signed in. Open a terminal, run "claude", and sign in with your Claude account.')])
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })).rejects.toThrow(/not signed in/)
  })

  it('needs a key again once switched back to the API', async () => {
    const { s, item } = setup([])
    s.settings.update({ aiBackend: 'api' })
    await expect(s.scriptService.generate({ contentItemId: item.id, language: 'hinglish', durationS: 30 })).rejects.toThrow(/API key/)
  })
})
