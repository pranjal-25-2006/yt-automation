import { describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import type { AskInput, ClaudeCode } from '../src/main/ai/claude-code'
import { createAnalyticsRepo } from '../src/main/db/repos/analytics'
import { createLogger } from '../src/main/logger'
import { createMetaProvider } from '../src/main/posting/meta'
import { esc, reportHtml } from '../src/main/report-html'
import { createAnalyticsService } from '../src/main/services/analytics'
import {
  bestTimes,
  computeOverview,
  dailyGains,
  istDate,
  monthLabel,
  normalizeMetrics,
  numbersFor,
  previousMonth,
  shortNumber,
  type AnalyticsPost,
  type MonthlyStats,
  type Snapshot
} from '../src/shared/analytics'
import type { PostMetricsResult } from '../src/shared/posting'
import { aiStack, approvedVideo, memDb } from './helpers'

const NOW = new Date('2026-12-17T06:30:00.000Z') // noon IST

function fakePlan(answers: Array<string | ((a: AskInput) => string)>) {
  const asks: AskInput[] = []
  const cc = {
    status: async () => ({ installed: true, loggedIn: true, authMethod: 'claude.ai', usesPlan: true, version: 'x', message: '' }),
    ask: async (input: AskInput) => {
      asks.push(input)
      const a = answers.shift()
      if (a === undefined) throw new Error('unexpected extra ask')
      return { text: typeof a === 'function' ? a(input) : a, model: 'claude-sonnet-5-5', usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, estimateUsd: 0 }
    }
  } as unknown as ClaudeCode
  return { cc, asks }
}

/** A published card and post, straight in SQL, through the approval record the database insists on. */
function publishedPost(
  db: Database.Database,
  clientId: string,
  o: { title: string; publishedAt: string; provider?: string; platform?: string; providerPostId?: string | null }
): { postId: string; itemId: string } {
  const ts = NOW.toISOString()
  const itemId = crypto.randomUUID()
  const postId = crypto.randomUUID()
  db.prepare(`INSERT INTO content_items (id, client_id, title, status, created_at, updated_at) VALUES (?, ?, ?, 'video_review', ?, ?)`).run(itemId, clientId, o.title, ts, ts)
  db.prepare(`INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at) VALUES (?, 'content_item', ?, 'approved', 'Pranjal', ?, ?)`).run(
    crypto.randomUUID(),
    itemId,
    ts,
    ts
  )
  db.prepare(`UPDATE content_items SET status='approved' WHERE id=?`).run(itemId)
  db.prepare(`UPDATE content_items SET status='published' WHERE id=?`).run(itemId)
  const videoId = approvedVideo(db, itemId)
  db.prepare(
    `INSERT INTO posts (id, content_item_id, video_id, provider, provider_post_id, platform, status, published_at, scheduled_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`
  ).run(postId, itemId, videoId, o.provider ?? 'buffer', o.providerPostId === undefined ? `prov-${postId.slice(0, 6)}` : o.providerPostId, o.platform ?? 'instagram', o.publishedAt, o.publishedAt, ts, ts)
  return { postId, itemId }
}

function setup(answers: Parameters<typeof fakePlan>[0] = [], metrics?: (postId: string) => Promise<PostMetricsResult>) {
  const db = memDb()
  const plan = fakePlan(answers)
  const s = aiStack(db, { key: null, claudeCode: plan.cc, now: () => NOW })
  s.settings.update({ aiBackend: 'claudeCode' })
  const client = s.clients.create({ name: 'Wedding Surat', language: 'hinglish', city: 'Surat' })
  const repo = createAnalyticsRepo(db)
  const printed: Array<{ html: string; fileName: string }> = []
  const service = createAnalyticsService({
    analytics: repo,
    clients: s.clients,
    scripts: s.scripts,
    metrics: metrics ?? (async () => ({ available: false, message: 'none', metrics: [], updatedAt: null })),
    claude: s.claude,
    printPdf: async (html, fileName) => {
      printed.push({ html, fileName })
      return `/tmp/${fileName}`
    },
    transaction: (fn) => db.transaction(fn)(),
    logger: createLogger(),
    now: () => NOW
  })
  return { db, s, client, repo, service, plan, printed }
}

const post = (id: string, publishedAt: string, extra: Partial<AnalyticsPost> = {}): AnalyticsPost => ({
  id,
  contentItemId: `item-${id}`,
  title: `Post ${id}`,
  provider: 'buffer',
  platform: 'instagram',
  publishedAt,
  url: null,
  metricsAt: null,
  metricsError: null,
  ...extra
})

describe('metric names', () => {
  it('maps each provider\'s names to ours and leaves impressions and unknown names out', () => {
    expect(
      normalizeMetrics([
        { name: 'Views', value: 120 },
        { name: 'plays', value: 150 },
        { name: 'Reach', value: 90.4 },
        { name: 'Impressions', value: 999 },
        { name: 'saved', value: 7 },
        { name: 'blue_reels_play_count', value: 140 },
        { name: 'post_impressions_unique', value: 88 },
        { name: 'post_video_followers', value: 3 },
        { name: 'Profile Visits', value: 4 },
        { name: 'mystery', value: 5 },
        { name: 'likes', value: -1 }
      ])
    ).toEqual({ views: 150, reach: 90, saves: 7, follows: 3, profileVisits: 4 })
  })
})

describe('analytics calculations', () => {
  it('totals the range, compares with the period before, and ranks by views then reach', () => {
    const posts = [
      post('a', '2026-12-15T13:30:00.000Z'), // Tue 7 PM IST
      post('b', '2026-12-10T01:30:00.000Z'),
      post('c', '2026-11-30T13:30:00.000Z'), // before the 7 day range
      post('d', '2026-12-16T13:30:00.000Z')
    ]
    const snaps: Snapshot[] = [
      { postId: 'a', date: '2026-12-16', source: 'provider', views: 500, reach: 400, likes: 40, comments: 5 },
      { postId: 'a', date: '2026-12-17', source: 'provider', views: 800, reach: 600, likes: 60, comments: 8, saves: 2 },
      { postId: 'b', date: '2026-12-17', source: 'manual', views: 800, reach: 700, likes: 10 },
      { postId: 'c', date: '2026-12-05', source: 'provider', views: 300, likes: 3 },
      { postId: 'c', date: '2026-12-17', source: 'provider', views: 900 }
    ]
    const o = computeOverview({ clientId: 'x', rangeDays: 7, now: NOW, posts, snapshots: snaps })
    expect(o.from).toBe('2026-12-11')
    expect(o.to).toBe('2026-12-17')
    expect(o.totals).toMatchObject({ posts: 2, views: 800, reach: 600, likes: 60, engagement: 70 })
    expect(o.posts.map((p) => p.id)).toEqual(['a', 'd'])
    // The 7 days before hold post b (Dec 10), which had no numbers yet by then.
    expect(o.previous.posts).toBe(1)
    expect(o.previous.views).toBe(0)

    const o30 = computeOverview({ clientId: 'x', rangeDays: 30, now: NOW, posts, snapshots: snaps })
    expect(o30.posts.map((p) => p.id)).toEqual(['c', 'b', 'a', 'd'])
    expect(o30.posts[0]!.id).toBe('c')
    expect(o30.posts[1]!.id).toBe('b') // same views as a, more reach
  })

  it('counts daily gains from lifetime snapshots', () => {
    const days = dailyGains(
      [
        { postId: 'a', date: '2026-12-15', source: 'provider', views: 100, likes: 10 },
        { postId: 'a', date: '2026-12-16', source: 'provider', views: 250, likes: 12 },
        { postId: 'a', date: '2026-12-17', source: 'provider', likes: 20 },
        { postId: 'b', date: '2026-12-16', source: 'provider', views: 50 }
      ],
      '2026-12-15',
      '2026-12-17'
    )
    expect(days).toEqual([
      { date: '2026-12-15', views: 100, engagement: 10 },
      { date: '2026-12-16', views: 200, engagement: 2 },
      { date: '2026-12-17', views: 0, engagement: 8 }
    ])
  })

  it('suggests a best time only after six posts and two in one slot', () => {
    const mk = (id: string, iso: string, views: number) => numbersFor(post(id, iso), { postId: id, date: '2026-12-17', source: 'provider', views })
    const five = [1, 2, 3, 4, 5].map((i) => mk(`p${i}`, `2026-12-0${i}T13:30:00.000Z`, 100 * i))
    expect(bestTimes(five).best).toBeNull()
    expect(bestTimes(five).note).toMatch(/after 6 posts/)
    const scattered = [...five, mk('p6', '2026-12-06T02:30:00.000Z', 9999)]
    expect(bestTimes(scattered).best).toBeNull()
    expect(bestTimes(scattered).note).toMatch(/two posts/)
    // Dec 1, 8 and 15 are Tuesdays: three 7 PM IST posts make that the best slot.
    const tuesdays = [...scattered, mk('t1', '2026-12-08T13:30:00.000Z', 3000), mk('t2', '2026-12-15T13:30:00.000Z', 5000)]
    expect(bestTimes(tuesdays).best).toEqual({ weekday: 2, hour: 19, posts: 3, avgViews: 2700 })
  })

  it('formats months and numbers the Indian way', () => {
    expect(previousMonth('2026-01')).toBe('2025-12')
    expect(monthLabel('2026-12')).toBe('December 2026')
    expect(shortNumber(950)).toBe('950')
    expect(shortNumber(12_300)).toBe('12.3K')
    expect(shortNumber(250_000)).toBe('2.5L')
    expect(shortNumber(31_000_000)).toBe('3.1Cr')
    expect(istDate(new Date('2026-12-16T19:00:00.000Z'))).toBe('2026-12-17')
  })
})

describe('analytics repo and refresh', () => {
  it('merges a day\'s numbers so a provider never wipes a number typed in by hand', () => {
    const { db, client, repo } = setup()
    const { postId } = publishedPost(db, client.id, { title: 'Lehenga reel', publishedAt: '2026-12-15T13:30:00.000Z' })
    repo.saveSnapshot(postId, '2026-12-17', { follows: 9 }, 'manual')
    const s = repo.saveSnapshot(postId, '2026-12-17', { views: 300, reach: 200 }, 'provider')
    expect(s).toMatchObject({ views: 300, reach: 200, follows: 9, source: 'provider' })
    expect(repo.snapshotsForPost(postId)).toHaveLength(1)
  })

  it('saves today\'s snapshot from the provider, records failures, and skips posts checked today', async () => {
    let calls = 0
    const metrics = async (postId: string): Promise<PostMetricsResult> => {
      calls++
      if (postId === bad) throw new Error('Buffer said: token expired')
      if (postId === empty) return { available: false, message: 'Meta has no numbers for this Reel yet.', metrics: [], updatedAt: null }
      return { available: true, message: '', metrics: [{ name: 'Views', value: 1200 }, { name: 'Likes', value: 80 }], updatedAt: null }
    }
    const { db, client, repo, service } = setup([], metrics)
    const ok = publishedPost(db, client.id, { title: 'Good', publishedAt: '2026-12-15T13:30:00.000Z' }).postId
    const bad = publishedPost(db, client.id, { title: 'Bad', publishedAt: '2026-12-14T13:30:00.000Z' }).postId
    const empty = publishedPost(db, client.id, { title: 'Empty', publishedAt: '2026-12-13T13:30:00.000Z', provider: 'meta' }).postId
    publishedPost(db, client.id, { title: 'By hand', publishedAt: '2026-12-13T13:30:00.000Z', provider: 'manual', providerPostId: null })
    publishedPost(db, client.id, { title: 'Too old', publishedAt: '2026-08-01T13:30:00.000Z' })

    const r = await service.tick()
    expect(r).toMatchObject({ checked: 3, updated: 1, failed: 1 })
    expect(repo.snapshotsForPost(ok)).toEqual([expect.objectContaining({ date: '2026-12-17', views: 1200, likes: 80, source: 'provider' })])
    const o = service.overview({ clientId: client.id, rangeDays: 30 })
    expect(o.problems.map((p) => p.error).sort()).toEqual(['Buffer said: token expired', 'Meta has no numbers for this Reel yet.'])

    // Checked a moment ago: the hourly pass leaves them alone.
    expect(await service.tick()).toMatchObject({ checked: 0 })
    expect(calls).toBe(3)
    // Pressing Refresh asks again.
    expect(await service.refresh(client.id)).toMatchObject({ checked: 3 })
    expect(calls).toBe(6)
  })

  it('takes numbers typed in by hand for any published post, and refuses empty ones', () => {
    const { db, client, service } = setup()
    const { postId } = publishedPost(db, client.id, { title: 'Export', publishedAt: '2026-12-15T13:30:00.000Z', provider: 'manual', providerPostId: null })
    db.prepare("UPDATE posts SET metrics_error = 'Meta has no numbers yet' WHERE id = ?").run(postId)
    expect(service.saveManual({ postId, views: 4200, likes: 120 })).toMatchObject({ views: 4200, likes: 120, source: 'manual', date: '2026-12-17' })
    expect(() => service.saveManual({ postId })).toThrow(/at least one number/)
    expect(() => service.saveManual({ postId: crypto.randomUUID(), views: 1 })).toThrow(/published posts/)
    expect(service.overview({ clientId: client.id, rangeDays: 7 }).totals.views).toBe(4200)
    expect(db.prepare('SELECT metrics_error FROM posts WHERE id = ?').get(postId)).toEqual({ metrics_error: null })
  })
})

describe('monthly "What worked" summary', () => {
  it('writes it with Claude from the month\'s numbers, drops unknown posts and moves cards to Reported', async () => {
    let ids: string[] = []
    const answer = (a: AskInput) => {
      // The material lists the month's posts; Claude only sees those.
      expect(a.user).toContain('November 2026')
      expect(a.user).not.toContain('December post')
      return JSON.stringify({
        headline: 'Views came mostly from the cost explainer.',
        top: [{ postId: ids[0], why: 'The hook asked a price question.' }, { postId: 'made-up', why: 'Not a real post.' }],
        weak: [{ postId: ids[1], why: 'No hook in the first second.' }],
        ideas: Array.from({ length: 5 }, (_, i) => ({ title: `Idea ${i + 1}`, hook: `Hook ${i + 1}`, why: 'Builds on the best post.' }))
      })
    }
    const { db, client, repo, service, plan, s } = setup([answer])
    const a = publishedPost(db, client.id, { title: 'Cost explainer', publishedAt: '2026-11-10T13:30:00.000Z' })
    const b = publishedPost(db, client.id, { title: 'Slideshow', publishedAt: '2026-11-20T08:30:00.000Z' })
    const dec = publishedPost(db, client.id, { title: 'December post', publishedAt: '2026-12-02T13:30:00.000Z' })
    ids = [a.postId, b.postId]

    await expect(service.writeMonthly({ clientId: client.id, month: '2026-10' })).rejects.toThrow(/No posts went out in October 2026/)
    await expect(service.writeMonthly({ clientId: client.id, month: '2026-11' })).rejects.toThrow(/have numbers yet/)

    repo.saveSnapshot(a.postId, '2026-11-30', { views: 9000, reach: 7000, likes: 300 }, 'provider')
    repo.saveSnapshot(b.postId, '2026-11-30', { views: 700 }, 'manual')
    const r = await service.writeMonthly({ clientId: client.id, month: '2026-11' })
    expect(plan.asks).toHaveLength(1)
    expect(r.report.summary.top).toEqual([{ postId: a.postId, why: 'The hook asked a price question.' }])
    expect(r.report.stats.totals).toMatchObject({ posts: 2, views: 9700 })
    expect(r.moved).toBe(2)
    expect(s.content.get(a.itemId)!.status).toBe('reported')
    expect(s.content.get(b.itemId)!.status).toBe('reported')
    expect(s.content.get(dec.itemId)!.status).toBe('published')
    expect(service.reports(client.id).map((x) => x.month)).toEqual(['2026-11'])
    expect(service.report(client.id, '2026-11')!.summary.ideas).toHaveLength(5)
  })

  it('prints a read-only report that escapes what it shows', async () => {
    const { db, client, repo, service, printed } = setup()
    const p = publishedPost(db, client.id, { title: '<script>alert(1)</script> reel', publishedAt: '2026-12-10T13:30:00.000Z' })
    repo.saveSnapshot(p.postId, '2026-12-17', { views: 1500, reach: 1000, likes: 50 }, 'provider')
    const out = await service.exportPdf(client.id, '2026-12')
    expect(out.path).toBe('/tmp/Wedding-Surat-report-2026-12.pdf')
    const html = printed[0]!.html
    expect(html).toContain('Wedding Surat')
    expect(html).toContain('December 2026')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; reel')
    expect(html).not.toContain('<script>')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('1,500')
    expect(esc(`"a" & 'b'`)).toBe('&quot;a&quot; &amp; &#39;b&#39;')
  })

  it('shows the summary and the change against last month in the report page', () => {
    const p = numbersFor(post('p1', '2026-11-10T13:30:00.000Z', { title: 'Cost explainer' }), { postId: 'p1', date: '2026-11-30', source: 'provider', views: 2000, reach: 1500, likes: 100 })
    const totals = { posts: 1, views: 2000, reach: 1500, likes: 100, comments: 0, saves: 0, shares: 0, profileVisits: 0, follows: 0, engagement: 100, engagementRate: 0.067 }
    const stats: MonthlyStats = { month: '2026-11', totals, previous: { ...totals, views: 1000 }, posts: [p] }
    const html = reportHtml({
      client: { name: 'Weave House' },
      month: '2026-11',
      stats,
      summary: { headline: 'A good month.', top: [{ postId: 'p1', why: 'Price hook.' }], weak: [], ideas: Array.from({ length: 5 }, (_, i) => ({ title: `I${i}`, hook: 'H', why: 'W' })) },
      generatedAt: NOW
    })
    expect(html).toContain('A good month.')
    expect(html).toContain('+100% vs last month')
    expect(html).toContain('Price hook.')
    expect(html).not.toContain('What to change')
  })
})

describe('Meta Reel numbers', () => {
  const TOKEN = 'tok_live_0123456789abcdefghijklmnopqrstuvwxyz'
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  it('asks Instagram again without views when Meta refuses it', async () => {
    const urls: string[] = []
    const f = (async (u: string | URL) => {
      const url = String(u)
      urls.push(url)
      if (url.includes('metric=views')) return json({ error: { message: 'views is not available', code: 100 } }, 400)
      return json({ data: [{ name: 'reach', values: [{ value: 400 }] }, { name: 'likes', values: [{ value: 30 }] }, { name: 'saved', values: [{ value: 'x' }] }] })
    }) as typeof fetch
    const p = createMetaProvider({ fetch: f, version: () => 'v26.0' })
    const r = await p.getPostMetrics({ token: TOKEN }, { providerPostId: 'media1', channelId: 'ig1', platform: 'instagram' })
    expect(r).toEqual({ metrics: [{ name: 'reach', value: 400 }, { name: 'likes', value: 30 }], updatedAt: null })
    expect(urls).toHaveLength(2)
    expect(decodeURIComponent(urls[1]!)).toContain('metric=reach,likes,comments,saved,shares')
  })

  it('reads Page Reel numbers with the Page token and adds up reactions', async () => {
    const urls: string[] = []
    const f = (async (u: string | URL) => {
      const url = String(u)
      urls.push(url)
      if (url.includes('/me/accounts')) return json({ data: [{ id: 'page1', access_token: 'PAGE_TOKEN_0123456789abcdef' }] })
      return json({
        data: [
          { name: 'blue_reels_play_count', values: [{ value: 5000 }] },
          { name: 'post_video_likes_by_reaction_type', values: [{ value: { REACTION_LIKE: 40, REACTION_LOVE: 10 } }] },
          { name: 'post_video_social_actions', values: [{ value: { SHARE: 6, COMMENT: 9 } }] }
        ]
      })
    }) as typeof fetch
    const p = createMetaProvider({ fetch: f, version: () => 'v26.0' })
    const r = await p.getPostMetrics({ token: TOKEN }, { providerPostId: 'vid1', channelId: 'page1', platform: 'facebook' })
    expect(normalizeMetrics(r!.metrics)).toEqual({ views: 5000, likes: 50, shares: 6, comments: 9 })
    expect(urls.at(-1)).toContain('PAGE_TOKEN_0123456789abcdef')
  })
})
