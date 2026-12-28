import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLogger, redact, registerSecret } from '../src/main/logger'

describe('log redaction', () => {
  it('masks Anthropic keys, bearer tokens, Meta tokens and key=value secrets', () => {
    const line = redact(
      'key sk-ant-api03-AbCdEf123456_xyz Authorization: Bearer abc.def.ghi123 token EAAGm0PX4ZCpsBA1234567890abcdef api_key=supersecretvalue'
    )
    expect(line).not.toContain('sk-ant-api03')
    expect(line).not.toContain('abc.def.ghi123')
    expect(line).not.toContain('EAAGm0PX4ZCps')
    expect(line).not.toContain('supersecretvalue')
  })

  it('masks registered secrets that match no pattern', () => {
    registerSecret('zernio-plain-token-777')
    expect(redact('sent zernio-plain-token-777 ok')).toBe('sent [REDACTED] ok')
  })

  it('never writes a secret to the log file, even inside objects and errors', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'yta-')), 'logs', 'app.log')
    const log = createLogger(file)
    log.info('config', { apiKey: 'sk-ant-api03-SHOULDNOTAPPEAR' })
    log.error(new Error('failed with sk-ant-api03-ALSOHIDDEN123'))
    const text = readFileSync(file, 'utf8')
    expect(text).not.toMatch(/SHOULDNOTAPPEAR|ALSOHIDDEN/)
    expect(text).toContain('[REDACTED]')
  })

  it('leaves ordinary text alone', () => {
    expect(redact('Rendered reel for Wedding Surat in 42s')).toBe('Rendered reel for Wedding Surat in 42s')
  })

  it('drops the header dump of a failed web request, cookies included, and keeps the reason', () => {
    const line = redact('ERROR updater Error: HttpError: 404 \n"method: GET url: https://example.com/a"\nHeaders: {\n  "server": "x",\n  "set-cookie": [\n    "_gh_sess=abc%3D; path=/"\n  ]\n}\n    at step (a.js:1:2)')
    expect(line).not.toMatch(/set-cookie|_gh_sess|"server"/)
    expect(line).toContain('HttpError: 404')
    expect(line).toContain('at step (a.js:1:2)')
  })
})
