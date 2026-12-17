import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLogger } from '../src/main/logger'
import { createWeekService } from '../src/main/services/week'
import type { ScriptBody } from '../src/shared/ai'
import { memDb, postingStack } from './helpers'

const body = (hook: string): ScriptBody => ({
  hook,
  hookVariants: [hook, `${hook} 2`, `${hook} 3`],
  beats: [
    { onScreenText: 'One', voiceover: 'Pehla shot.', visual: 'Store front' },
    { onScreenText: 'Two', voiceover: 'Doosra shot.', visual: 'Close-up' }
  ],
  cta: 'DM karein.',
  caption: `Caption for ${hook}`,
  hashtags: ['surat'],
  durationS: 25
})

function setup() {
  const db = memDb()
  const root = mkdtempSync(join(tmpdir(), 'yta-week-'))
  mkdirSync(join(root, 'renders'), { recursive: true })
  // Thursday 17 Dec 2026, 10:30 in India.
  const now = () => new Date('2026-12-17T05:00:00Z')
  const s = postingStack(db, root, { now })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish' })
  const other = s.clients.create({ name: 'Other brand', language: 'en' })
  let style = { destination: { kind: 'manual' as const }, postDays: [1, 3, 5], postTimes: ['19:00'] }
  const week = createWeekService({
    content: s.content,
    scripts: s.scripts,
    videos: s.videos,
    posting: s.service,
    styles: {
      get: () => ({ destination: style.destination }) as never,
      slots: () => [
        { date: '2026-12-18', time: '19:00' },
        { date: '2026-12-21', time: '19:00' },
        { date: '2026-12-23', time: '19:00' }
      ]
    },
    transaction: (fn) => db.transaction(fn)(),
    logger: createLogger()
  })

  /** A card with a script in review. */
  function scriptCard(title: string, clientId = client.id) {
    const card = s.content.create({ clientId, title, format: 'reel' })
    const v = s.scripts.addVersion({ contentItemId: card.id, language: 'hinglish', durationTargetS: 25, source: 'edited', body: body(title) })
    s.scripts.sendForReview(v.id)
    return { card, scriptId: v.id }
  }
  /** A card with an approved script and a rendered video in review. */
  function videoCard(title: string, clientId = client.id) {
    const { card, scriptId } = scriptCard(title, clientId)
    s.scripts.approve(scriptId, 'Pranjal')
    const v = s.videos.create(card.id, 'text-explainer', '9:16', {})
    s.videos.setRendering(v.id, 'job')
    const file = join(root, 'renders', `${card.id}.mp4`)
    writeFileSync(file, Buffer.alloc(2048, 7))
    s.videos.setReady(v.id, file, 25, 2048)
    s.videos.sendForReview(v.id)
    return { card, videoId: v.id }
  }
  return { db, root, s, client, other, week, scriptCard, videoCard, setStyle: (x: typeof style) => (style = x) }
}

describe('weekly batch approval', () => {
  it('lists scripts and videos waiting for review with the open slots', () => {
    const t = setup()
    const a = t.scriptCard('Script A')
    const b = t.videoCard('Video B')
    t.scriptCard('Not this client', t.other.id)
    const o = t.week.overview(t.client.id)
    expect(o.scripts.map((x) => [x.title, x.scriptId, x.beats])).toEqual([['Script A', a.scriptId, 2]])
    expect(o.videos).toMatchObject([{ title: 'Video B', videoId: b.videoId, caption: 'Caption for Video B', hashtags: ['surat'] }])
    expect(o.slots).toHaveLength(3)
    expect(o.destination).toEqual({ kind: 'manual' })
  })

  it('approves a batch of scripts and reports the ones that failed', () => {
    const t = setup()
    const a = t.scriptCard('Script A')
    const b = t.scriptCard('Script B')
    const r = t.week.approveScripts({ scriptIds: [a.scriptId, b.scriptId, '22222222-2222-4222-8222-222222222222'], approvedBy: 'Pranjal' })
    expect(r.map((x) => x.ok)).toEqual([true, true, false])
    expect(t.s.content.get(a.card.id)!.status).toBe('editing')
    expect(t.s.scripts.approvals(a.scriptId).at(-1)).toMatchObject({ decision: 'approved', approvedBy: 'Pranjal' })
    expect(() => t.week.approveScripts({ scriptIds: [], approvedBy: 'Pranjal' })).toThrow()
  })

  it('approves each video with its own record and schedules it in its slot', async () => {
    const t = setup()
    const a = t.videoCard('Video A')
    const b = t.videoCard('Video B')
    const res = await t.week.approveWeek({
      clientId: t.client.id,
      items: [
        { contentItemId: a.card.id, date: '2026-12-18', time: '19:00' },
        { contentItemId: b.card.id, date: '2026-12-21', time: '19:00' }
      ],
      destination: { kind: 'manual' },
      approvedBy: 'Pranjal',
      confirm: true
    })
    expect(res.map((r) => [r.title, r.approved, r.scheduled, r.error])).toEqual([
      ['Video A', true, true, null],
      ['Video B', true, true, null]
    ])
    expect(t.s.videos.get(a.videoId)!.status).toBe('approved')
    expect(t.s.videos.approvals(a.videoId).at(-1)).toMatchObject({ decision: 'approved', approvedBy: 'Pranjal' })
    const posts = t.s.posts.listForClient(t.client.id)
    expect(posts.map((p) => p.scheduledAt).sort()).toEqual(['2026-12-18T13:30:00.000Z', '2026-12-21T13:30:00.000Z'])
    expect(posts.every((p) => p.provider === 'manual' && p.caption === `Caption for ${p.contentTitle}`)).toBe(true)
    expect(readdirSync(join(t.root, 'exports')).length).toBeGreaterThan(0)
  })

  it('needs the confirm click, one slot per video, and refuses cards of other clients', async () => {
    const t = setup()
    const a = t.videoCard('Video A')
    const b = t.videoCard('Video B')
    const x = t.videoCard('Other client video', t.other.id)
    const base = { clientId: t.client.id, destination: { kind: 'manual' as const }, approvedBy: 'Pranjal' }
    await expect(t.week.approveWeek({ ...base, items: [{ contentItemId: a.card.id, date: '2026-12-18', time: '19:00' }] } as never)).rejects.toThrow()
    await expect(
      t.week.approveWeek({
        ...base,
        confirm: true,
        items: [
          { contentItemId: a.card.id, date: '2026-12-18', time: '19:00' },
          { contentItemId: b.card.id, date: '2026-12-18', time: '19:00' }
        ]
      })
    ).rejects.toThrow('Two videos share one time slot')

    const res = await t.week.approveWeek({
      ...base,
      confirm: true,
      items: [
        { contentItemId: x.card.id, date: '2026-12-18', time: '19:00' },
        // A time that has passed: approved, but not scheduled.
        { contentItemId: a.card.id, date: '2026-12-16', time: '19:00' }
      ]
    })
    expect(res[0]).toMatchObject({ approved: false, scheduled: false, error: 'This card belongs to another client.' })
    expect(t.s.content.get(x.card.id)!.status).toBe('video_review')
    expect(res[1]).toMatchObject({ approved: true, scheduled: false })
    expect(res[1]!.error).toContain('has not passed')
    expect(t.s.content.get(a.card.id)!.status).toBe('approved')
  })
})
