import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHANNELS } from '../src/shared/ipc'
import { openDatabase } from '../src/main/db/connection'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createHandlers } from '../src/main/ipc'
import { createLogger } from '../src/main/logger'
import { createKeychain, memoryBackend } from '../src/main/secrets/keychain'
import { isInside } from '../src/main/services/ref-files'
import { crmDeps } from './helpers'

type Ok<T> = { ok: true; data: T }

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'yta-crm-'))
  const db = openDatabase(join(dir, 'test.sqlite'))
  const media = join(dir, 'media')
  const crm = crmDeps(db, media)
  const h = createHandlers({
    clients: createClientsRepo(db),
    settings: createSettingsRepo(db),
    keychain: createKeychain(memoryBackend()),
    logger: createLogger(join(dir, 'logs', 'app.log')),
    info: () => ({ version: '0.1.0', platform: 'linux', dataDir: dir }),
    testKey: async () => ({ valid: true, message: 'ok' }),
    ...crm.deps
  })
  return { dir, db, media, h, crm }
}

describe('CRM IPC', () => {
  it('runs the board flow through IPC: create, move, approve, history', async () => {
    const { h } = setup()
    const client = (await h[CHANNELS.clientsCreate]({ name: 'Wedding Surat' })) as Ok<{ id: string }>
    const item = (await h[CHANNELS.contentCreate]({ clientId: client.data.id, title: 'Pastel lehenga reel' })) as Ok<{ id: string }>
    const id = item.data.id
    expect(await h[CHANNELS.contentMove]({ id, status: 'approved', index: 0 })).toMatchObject({ ok: false, error: expect.stringMatching(/Use Approve/) })
    expect(await h[CHANNELS.contentMove]({ id, status: 'video_review', index: 0 })).toMatchObject({ ok: true, data: { status: 'video_review' } })
    expect(await h[CHANNELS.contentApprove]({ id, approvedBy: 'Pranjal' })).toMatchObject({ ok: true, data: { status: 'approved' } })
    expect(await h[CHANNELS.contentApprovals](id)).toMatchObject({ ok: true, data: [{ decision: 'approved', approvedBy: 'Pranjal' }] })
    expect(await h[CHANNELS.clientsSummary](client.data.id)).toMatchObject({ ok: true, data: { stageCounts: { approved: 1 } } })
  })

  it('validates ids and inputs', async () => {
    const { h } = setup()
    expect(await h[CHANNELS.contentApprove]({ id: 'nope', approvedBy: 'x' })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.contentList]({ clientId: 'x', extra: 1 })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.contentList]()).toEqual({ ok: true, data: [] })
    expect(await h[CHANNELS.tasksSetStatus](crypto.randomUUID(), 'archived')).toMatchObject({ ok: false })
    expect(await h[CHANNELS.calendarRange]({ from: '2026-12-01', to: 'soon' })).toMatchObject({ ok: false })
  })

  it('copies picked files into the media folder and opens only stored files and web links', async () => {
    const { h, crm, media, dir } = setup()
    const client = (await h[CHANNELS.clientsCreate]({ name: 'A' })) as Ok<{ id: string }>
    const src = join(dir, 'moodboard final.png')
    writeFileSync(src, 'png bytes')
    crm.toPick.push(src)
    const added = (await h[CHANNELS.refsAddFiles](client.data.id)) as Ok<{ id: string; fileName: string }[]>
    expect(added.data).toHaveLength(1)
    expect(added.data[0].fileName).toBe('moodboard final.png')
    const stored = readdirSync(join(media, client.data.id, 'refs'))
    expect(stored).toHaveLength(1)

    await h[CHANNELS.refsOpen](added.data[0].id)
    expect(crm.opened[0]).toMatch(/^path:/)
    expect(isInside(media, crm.opened[0].slice(5))).toBe(true)

    const link = (await h[CHANNELS.refsAddUrl]({ clientId: client.data.id, url: 'https://example.com/ad' })) as Ok<{ id: string }>
    await h[CHANNELS.refsOpen](link.data.id)
    expect(crm.opened[1]).toBe('url:https://example.com/ad')

    // Deleting the reference deletes the stored copy, never the original.
    await h[CHANNELS.refsRemove](added.data[0].id)
    expect(readdirSync(join(media, client.data.id, 'refs'))).toHaveLength(0)
    expect(existsSync(src)).toBe(true)
  })

  it('will not open a file reference whose path points outside the media folder', async () => {
    const { h, db, crm } = setup()
    const client = (await h[CHANNELS.clientsCreate]({ name: 'A' })) as Ok<{ id: string }>
    // Simulates a tampered row.
    db.prepare(`INSERT INTO refs (id, client_id, kind, file_path, created_at, updated_at) VALUES (?, ?, 'file', '/etc/passwd', 'x', 'x')`)
      .run('123e4567-e89b-12d3-a456-426614174000', client.data.id)
    expect(await h[CHANNELS.refsOpen]('123e4567-e89b-12d3-a456-426614174000')).toMatchObject({ ok: false })
    expect(crm.opened).toEqual([])
    expect(isInside('/a/media', '/a/media/../secret')).toBe(false)
    expect(isInside('/a/media', '/a/media')).toBe(false)
  })

  it('cancelled picker adds nothing', async () => {
    const { h } = setup()
    const client = (await h[CHANNELS.clientsCreate]({ name: 'A' })) as Ok<{ id: string }>
    expect(await h[CHANNELS.refsAddFiles](client.data.id)).toEqual({ ok: true, data: [] })
  })
})

describe('Scripts and costs IPC', () => {
  it('validates input and returns plain errors instead of throwing', async () => {
    const { h } = setup()
    const client = (await h[CHANNELS.clientsCreate]({ name: 'Cafe Bhopal' })) as Ok<{ id: string }>
    const item = (await h[CHANNELS.contentCreate]({ clientId: client.data.id, title: 'Cold coffee reel' })) as Ok<{ id: string }>
    // No key saved in this setup, so nothing is sent anywhere.
    expect(await h[CHANNELS.scriptsGenerate]({ contentItemId: item.data.id, language: 'en', durationS: 30 })).toEqual({
      ok: false,
      error: 'Add your Anthropic API key in Settings first, or switch to your Claude plan.'
    })
    expect(await h[CHANNELS.scriptsGenerate]({ contentItemId: item.data.id, language: 'fr', durationS: 30 })).toMatchObject({ ok: false })
    expect(await h[CHANNELS.scriptsList](item.data.id)).toEqual({ ok: true, data: [] })
    expect(await h[CHANNELS.costsSummary]('2026-13')).toMatchObject({ ok: false, error: expect.stringMatching(/Month/) })
    expect(await h[CHANNELS.costsSummary]('2026-12')).toMatchObject({ ok: true, data: { totalInr: 0, calls: 0 } })
    expect(await h[CHANNELS.costsBudget](client.data.id)).toEqual({ ok: true, data: { budgetInr: null, spentInr: 0, ratio: null, level: 'none' } })
    expect(await h[CHANNELS.scriptsApprove]({ scriptId: item.data.id, approvedBy: '' })).toMatchObject({ ok: false, error: 'Add your name' })
  })
})
