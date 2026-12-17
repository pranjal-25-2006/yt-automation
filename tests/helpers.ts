import type Database from 'better-sqlite3'
import { openDatabase } from '../src/main/db/connection'
import { createBriefsRepo } from '../src/main/db/repos/briefs'
import { createCalendarRepo } from '../src/main/db/repos/calendar'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createCompetitorsRepo } from '../src/main/db/repos/competitors'
import { createContentRepo } from '../src/main/db/repos/content'
import { createRefsRepo } from '../src/main/db/repos/refs'
import { createTasksRepo } from '../src/main/db/repos/tasks'
import { createScriptsRepo } from '../src/main/db/repos/scripts'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createUsageRepo } from '../src/main/db/repos/usage'
import { createClaudeService } from '../src/main/ai/claude'
import type { ClaudeCode } from '../src/main/ai/claude-code'
import { createScriptService } from '../src/main/services/scripts'
import { createLogger } from '../src/main/logger'
import { createMediaRepo } from '../src/main/db/repos/media'
import { createVideosRepo } from '../src/main/db/repos/videos'
import { createVideoService, type VideoServiceDeps } from '../src/main/services/videos'
import { createJobQueue } from '../src/main/jobs/queue'
import { startMediaServer, type MediaServer } from '../src/main/video/media-server'
import { join } from 'node:path'
import { createResearchRepo } from '../src/main/db/repos/research'
import { createResearchService } from '../src/main/services/research'
import { createPostsRepo } from '../src/main/db/repos/posts'
import { createPostingService } from '../src/main/services/posting'
import { createManualProvider } from '../src/main/posting/manual'
import { createBufferProvider } from '../src/main/posting/buffer'
import { createZernioProvider } from '../src/main/posting/zernio'
import { createMetaProvider } from '../src/main/posting/meta'
import { createKeychain, memoryBackend, type Keychain } from '../src/main/secrets/keychain'

export const memDb = () => openDatabase(':memory:')

export function repos(db: Database.Database) {
  return {
    clients: createClientsRepo(db),
    briefs: createBriefsRepo(db),
    refs: createRefsRepo(db),
    competitors: createCompetitorsRepo(db),
    content: createContentRepo(db),
    tasks: createTasksRepo(db),
    calendar: createCalendarRepo(db),
    scripts: createScriptsRepo(db),
    usage: createUsageRepo(db),
    settings: createSettingsRepo(db),
    media: createMediaRepo(db),
    videos: createVideosRepo(db),
    research: createResearchRepo(db)
  }
}

/** Claude + script service wired to a fake fetch. No request leaves the machine. */
export function aiStack(
  db: Database.Database,
  opts: { fetch?: typeof fetch; key?: string | null; now?: () => Date; metaFetch?: typeof fetch; metaToken?: string | null; mediaDir?: string; claudeCode?: ClaudeCode } = {}
) {
  const r = repos(db)
  const claude = createClaudeService({
    usage: r.usage,
    clients: r.clients,
    settings: r.settings,
    getKey: () => (opts.key === undefined ? 'sk-ant-test-key-000000' : opts.key),
    logger: createLogger(),
    fetch: opts.fetch ?? (async () => { throw new Error('network disabled in tests') }),
    now: opts.now,
    claudeCode: opts.claudeCode
  })
  const scriptService = createScriptService({ claude, scripts: r.scripts, content: r.content, clients: r.clients, briefs: r.briefs, research: r.research })
  const researchService = createResearchService({
    research: r.research,
    refs: r.refs,
    competitors: r.competitors,
    clients: r.clients,
    content: r.content,
    settings: r.settings,
    claude,
    logger: createLogger(),
    mediaDir: opts.mediaDir ?? '/nonexistent-media',
    getMetaToken: () => (opts.metaToken === undefined ? null : opts.metaToken),
    fetch: opts.metaFetch ?? (async () => { throw new Error('network disabled in tests') }),
    now: opts.now
  })
  return { ...r, claude, scriptService, researchService }
}

/** The Phase 2 IpcDeps, with fakes for the dialog and shell. */
export function crmDeps(db: Database.Database, mediaDir: string) {
  const opened: string[] = []
  const toPick: string[] = []
  const r = repos(db)
  const ai = aiStack(db, { key: null })
  const video = videoStack(db, join(mediaDir, '..'), { key: null })
  const posting = postingStack(db, join(mediaDir, '..'))
  return {
    video,
    posting,
    opened,
    toPick,
    deps: {
      briefs: r.briefs,
      refs: r.refs,
      competitors: r.competitors,
      content: r.content,
      tasks: r.tasks,
      calendar: r.calendar,
      mediaDir,
      pickFiles: async () => toPick.splice(0),
      openPath: async (p: string) => void opened.push(`path:${p}`),
      openUrl: async (u: string) => void opened.push(`url:${u}`),
      scripts: ai.scripts,
      scriptService: ai.scriptService,
      usage: ai.usage,
      media: r.media,
      videos: r.videos,
      videoService: video.service,
      jobs: video.jobs,
      transaction: <T>(fn: () => T): T => db.transaction(fn)(),
      showInFolder: (p: string) => void opened.push(`folder:${p}`),
      research: ai.research,
      researchService: ai.researchService,
      posting: posting.service
    }
  }
}

const noNetwork = async (): Promise<Response> => {
  throw new Error('network disabled in tests')
}

/** Posting service with fake fetches per provider and instant waits. No request leaves the machine. */
export function postingStack(
  db: Database.Database,
  root: string,
  opts: { buffer?: typeof fetch; zernio?: typeof fetch; meta?: typeof fetch; now?: () => Date; keychain?: Keychain } = {}
) {
  const r = repos(db)
  const posts = createPostsRepo(db)
  const keychain = opts.keychain ?? createKeychain(memoryBackend())
  const sleep = async () => {}
  const shown: string[] = []
  const rendersDir = join(root, 'renders')
  const exportsDir = join(root, 'exports')
  const service = createPostingService({
    posts,
    content: r.content,
    videos: r.videos,
    scripts: r.scripts,
    clients: r.clients,
    keychain,
    logger: createLogger(),
    providers: {
      manual: createManualProvider(exportsDir),
      buffer: createBufferProvider({ fetch: opts.buffer ?? noNetwork, sleep }),
      zernio: createZernioProvider({ fetch: opts.zernio ?? noNetwork, sleep }),
      meta: createMetaProvider({ fetch: opts.meta ?? noNetwork, sleep, version: () => 'v26.0', pollMs: 1 })
    },
    transaction: <T>(fn: () => T): T => db.transaction(fn)(),
    rendersDir,
    exportsDir,
    now: opts.now,
    showInFolder: (p) => void shown.push(p)
  })
  return { ...r, posts, keychain, service, rendersDir, exportsDir, shown }
}

/**
 * Video service with a job queue and a real local media server. Rendering and whisper are
 * replaced unless a test passes its own. Call close() at the end.
 */
export function videoStack(
  db: Database.Database,
  root: string,
  opts: { fetch?: typeof fetch; key?: string | null; render?: VideoServiceDeps['render']; whisperDeps?: VideoServiceDeps['whisperDeps']; engine?: Partial<VideoServiceDeps['engine']> } = {}
) {
  const ai = aiStack(db, { fetch: opts.fetch, key: opts.key })
  const jobs = createJobQueue(db)
  let server: Promise<MediaServer> | null = null
  const mediaDir = join(root, 'media')
  const rendersDir = join(root, 'renders')
  const mediaServer = () => (server ??= startMediaServer([mediaDir, rendersDir]))
  const service = createVideoService({
    videos: ai.videos,
    media: ai.media,
    content: ai.content,
    clients: ai.clients,
    scripts: ai.scripts,
    claude: ai.claude,
    jobs,
    logger: createLogger(),
    mediaServer,
    mediaDir,
    rendersDir,
    engine: { bundleDir: join(root, 'bundle'), toolsDir: join(root, 'tools'), ...opts.engine },
    whisperDeps: opts.whisperDeps ?? (async () => { throw new Error('whisper disabled in tests') }),
    render: opts.render ?? (async () => { throw new Error('rendering disabled in tests') })
  })
  jobs.start()
  return {
    ...ai,
    jobs,
    service,
    mediaDir,
    rendersDir,
    mediaServer,
    async close() {
      jobs.stop()
      if (server) (await server).close()
    }
  }
}

/** Adds a rendered video version to a card and records its approval, straight in SQL. Returns the video id. */
export function approvedVideo(db: Database.Database, itemId: string, filePath = '/renders/v1.mp4'): string {
  const ts = new Date().toISOString()
  const id = crypto.randomUUID()
  const version = ((db.prepare('SELECT MAX(version) AS v FROM videos WHERE content_item_id=?').get(itemId) as { v: number | null }).v ?? 0) + 1
  db.prepare(
    `INSERT INTO videos (id, content_item_id, version, mode, file_path, status, duration_s, size_bytes, created_at, updated_at)
     VALUES (?, ?, ?, 'template', ?, 'ready', 6, 1000, ?, ?)`
  ).run(id, itemId, version, filePath, ts, ts)
  db.prepare(
    `INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, created_at, updated_at)
     VALUES (?, 'video', ?, 'approved', 'Pranjal', ?, ?)`
  ).run(crypto.randomUUID(), id, ts, ts)
  db.prepare(`UPDATE videos SET status='approved' WHERE id=?`).run(id)
  return id
}
