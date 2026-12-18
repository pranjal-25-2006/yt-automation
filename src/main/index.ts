import { z } from 'zod'
import { app, BrowserWindow, crashReporter, dialog, ipcMain, session, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { delimiter, join } from 'node:path'
import { openDatabase } from './db/connection'
import { createClientsRepo } from './db/repos/clients'
import { createSettingsRepo } from './db/repos/settings'
import { createBriefsRepo } from './db/repos/briefs'
import { createCalendarRepo } from './db/repos/calendar'
import { createCompetitorsRepo } from './db/repos/competitors'
import { createContentRepo } from './db/repos/content'
import { createRefsRepo } from './db/repos/refs'
import { createTasksRepo } from './db/repos/tasks'
import { createScriptsRepo } from './db/repos/scripts'
import { createUsageRepo } from './db/repos/usage'
import { createClaudeService } from './ai/claude'
import { createClaudeCode } from './ai/claude-code'
import { createScriptService } from './services/scripts'
import { createHandlers } from './ipc'
import { createJobQueue } from './jobs/queue'
import { createLogger, registerSecret } from './logger'
import { resolvePaths } from './paths'
import { createKeychain, osKeychainBackend } from './secrets/keychain'
import { testAnthropicKey } from './services/anthropic-check'
import { createMediaRepo } from './db/repos/media'
import { createVideosRepo } from './db/repos/videos'
import { createVideoService } from './services/videos'
import { createAnimationsRepo } from './db/repos/animations'
import { createAnimationService } from './services/animations'
import { createTypeCheck } from './animation/typecheck'
import { startMediaServer, type MediaServer } from './video/media-server'
import { loadWhisperDeps } from './video/whisper'
import { createResearchRepo } from './db/repos/research'
import { createResearchService } from './services/research'
import { createPostsRepo } from './db/repos/posts'
import { createPostingService } from './services/posting'
import { createPipelineService } from './services/pipeline'
import { createPipelineRepo } from './db/repos/pipeline'
import { createStylesRepo } from './db/repos/styles'
import { createStyleService } from './services/styles'
import { createWeekService } from './services/week'
import { createDashboardRepo } from './db/repos/dashboard'
import { createDashboardService } from './services/dashboard'
import { blobUploader } from './services/blob-upload'
import { createManualProvider } from './posting/manual'
import { createBufferProvider } from './posting/buffer'
import { createZernioProvider } from './posting/zernio'
import { createMetaProvider } from './posting/meta'
import { createAnalyticsRepo } from './db/repos/analytics'
import { createAnalyticsService } from './services/analytics'
import { createCrashLog, installCrashHandlers } from './crash'
import { createUpdater, UPDATE_CHECK_EVERY_MS } from './updater'
import { UPDATES_CHANGED } from '@shared/ipc'

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL

// Optional override of the data folder, used by smoke tests.
if (process.env.YTA_DATA_DIR) app.setPath('userData', process.env.YTA_DATA_DIR)

let win: BrowserWindow | null = null

// Phase 10: crash logs, set up before anything else so early errors are caught too.
const paths = resolvePaths(app.getPath('userData'))
const logger = createLogger(paths.logFile)
const crash = createCrashLog({ dir: paths.crashes, version: app.getVersion(), platform: `${process.platform} ${process.arch}` })
installCrashHandlers({ process, app, crash, logger })
// Native crashes (the app itself, the GPU or a helper) leave a minidump on this computer only.
app.setPath('crashDumps', join(paths.crashes, 'dumps'))
crashReporter.start({ uploadToServer: false, submitURL: '', compress: true })

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: 'yt automation',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })
  w.once('ready-to-show', () => w.show())

  // Never open other sites inside the app. External links go to the browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e, url) => {
    const allowed = isDev ? url.startsWith(process.env.ELECTRON_RENDERER_URL!) : url.startsWith('file://')
    if (!allowed) e.preventDefault()
  })

  if (isDev) void w.loadURL(process.env.ELECTRON_RENDERER_URL!)
  else void w.loadFile(join(__dirname, '../renderer/index.html'))
  return w
}

app.whenReady().then(async () => {
  logger.info('starting', app.getVersion(), process.platform)

  // Block every permission request (camera, mic, notifications...) until a feature needs one.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))

  const db = openDatabase(paths.db)
  const keychain = createKeychain(osKeychainBackend())
  const jobs = createJobQueue(db)
  let afterRender: (videoId: string) => void = () => undefined

  const clients = createClientsRepo(db)
  const settings = createSettingsRepo(db)
  const content = createContentRepo(db)
  const briefs = createBriefsRepo(db)
  const scripts = createScriptsRepo(db)
  const usage = createUsageRepo(db)
  const claudeCode = createClaudeCode()
  const claude = createClaudeService({
    claudeCode,
    usage,
    clients,
    settings,
    logger,
    getKey: () => {
      const k = keychain.get('anthropic_api_key')
      registerSecret(k)
      return k
    }
  })
  const research = createResearchRepo(db)
  const refs = createRefsRepo(db)
  const competitors = createCompetitorsRepo(db)
  const scriptService = createScriptService({ claude, scripts, content, clients, briefs, research })
  const researchService = createResearchService({
    research,
    refs,
    competitors,
    clients,
    content,
    settings,
    claude,
    logger,
    mediaDir: paths.media,
    getMetaToken: () => {
      const t = keychain.get('meta_access_token')
      registerSecret(t)
      return t
    }
  })

  // ---- video engine (Phase 4) ----
  const media = createMediaRepo(db)
  const videos = createVideosRepo(db)
  let mediaServer: Promise<MediaServer> | null = null
  const getMediaServer = () => (mediaServer ??= startMediaServer([paths.media, paths.renders]))
  // Packaged: the templates bundle ships in resources. Dev: built by `npm run bundle:templates`.
  const bundleDir = app.isPackaged ? join(process.resourcesPath, 'remotion-bundle') : join(app.getAppPath(), 'resources', 'remotion-bundle')
  const browserExecutable = process.env.YTA_BROWSER_EXECUTABLE || undefined

  // ---- custom animations (Phase 9) ----
  // Claude's code renders in its own page (animation-bundle) inside a worker with no network.
  const animationBundleDir = app.isPackaged ? join(process.resourcesPath, 'animation-bundle') : join(app.getAppPath(), 'resources', 'animation-bundle')
  const animationService = createAnimationService({
    animations: createAnimationsRepo(db),
    videos,
    content,
    clients,
    scripts,
    claude,
    jobs,
    logger,
    engine: {
      bundleDir,
      toolsDir: paths.tools,
      browserExecutable,
      animationBundleDir,
      workerScript: join(__dirname, 'animation-worker.js')
    },
    typeCheck: createTypeCheck(join(paths.tools, 'animation-check'))
  })

  const videoService = createVideoService({
    videos,
    media,
    content,
    clients,
    scripts,
    claude,
    jobs,
    logger,
    mediaServer: getMediaServer,
    mediaDir: paths.media,
    rendersDir: paths.renders,
    engine: {
      bundleDir,
      toolsDir: paths.tools,
      // Test hook: use a Chrome that is already on disk instead of downloading one.
      browserExecutable
    },
    whisperDeps: loadWhisperDeps,
    onRendered: (videoId) => afterRender(videoId),
    custom: animationService.videoHooks
  })
  videoService.recoverStuck()

  // ---- posting (Phase 6) ----
  const posts = createPostsRepo(db)
  const posting = createPostingService({
    posts,
    content,
    videos,
    scripts,
    clients,
    keychain,
    logger,
    providers: {
      manual: createManualProvider(paths.exports),
      buffer: createBufferProvider(),
      zernio: createZernioProvider(),
      meta: createMetaProvider({ version: () => settings.get().metaGraphVersion })
    },
    transaction: (fn) => db.transaction(fn)(),
    rendersDir: paths.renders,
    exportsDir: paths.exports,
    showInFolder: (p) => shell.showItemInFolder(p)
  })
  const interrupted = posting.recoverInterrupted()
  if (interrupted) logger.warn('posts interrupted by the last close', interrupted)
  // Meta posts go out at their time only while the app is open; provider-held posts are checked after their time.
  const postingTimer = setInterval(() => {
    posting.tick().catch((err) => logger.error('posting tick', err))
  }, 30_000)
  // ---- client pipelines (Phase 7) ----
  const queuedRuns = new Set<string>()
  const pipelineRepo = createPipelineRepo(db)
  const stylesRepo = createStylesRepo(db)
  const runs = createPipelineService({
    pipeline: pipelineRepo,
    clients,
    content,
    scripts,
    videos,
    media,
    research,
    claude,
    scriptService,
    videoService,
    enqueue: (runId) => {
      if (queuedRuns.has(runId)) return
      queuedRuns.add(runId)
      jobs.enqueue('pipeline', { runId })
    },
    style: (clientId) => stylesRepo.get(clientId).summary || undefined,
    logger
  })
  const styles = createStyleService({
    styles: stylesRepo,
    clients,
    content,
    scripts,
    refs,
    research,
    pipeline: pipelineRepo,
    posts,
    claude,
    startRun: (input) => runs.start(input),
    logger
  })
  const week = createWeekService({
    content,
    scripts,
    videos,
    posting,
    styles,
    transaction: (fn) => db.transaction(fn)(),
    logger
  })
  // ---- client dashboard (Phase 7) ----
  const dashboard = createDashboardService({
    repo: createDashboardRepo(db),
    clients,
    content,
    scripts,
    videos,
    week,
    startRun: (input) => runs.start(input),
    settings: () => settings.get(),
    secret: (name) => {
      try {
        const v = keychain.get(name)
        if (v) registerSecret(v)
        return v
      } catch {
        return null
      }
    },
    transaction: (fn) => db.transaction(fn)(),
    fetch: (...a) => fetch(...a),
    upload: blobUploader,
    logger
  })
  const dashboardTimer = setInterval(() => void dashboard.tick(), 2 * 60_000)
  // ---- analytics and reports (Phase 8) ----
  const analytics = createAnalyticsService({
    analytics: createAnalyticsRepo(db),
    clients,
    scripts,
    styles: stylesRepo,
    metrics: (postId) => posting.metrics(postId),
    claude,
    printPdf: (html, fileName) => printReportPdf(html, fileName),
    transaction: (fn) => db.transaction(fn)(),
    logger
  })
  // Each published post is asked about at most once a day; the first pass runs a minute after start.
  const analyticsTick = () => void analytics.tick().catch((err) => logger.error('analytics tick', err))
  const analyticsFirst = setTimeout(analyticsTick, 60_000)
  const analyticsTimer = setInterval(analyticsTick, 60 * 60_000)
  jobs.register('pipeline', async (p) => {
    const { runId } = z.object({ runId: z.string().uuid() }).parse(p)
    queuedRuns.delete(runId)
    // advance() records its own errors on the run, so the queue never retries a run by itself.
    const r = await runs.advance(runId)
    return { status: r.status }
  })
  afterRender = (videoId) => runs.onRendered(videoId)
  runs.recover()
  const runsTimer = setInterval(() => {
    try {
      styles.autoTick()
      runs.tick()
    } catch (err) {
      logger.error('pipeline tick', err)
    }
  }, 60_000)

  // Phase 10: app updates. Looks for a newer version on its own when allowed, but never downloads
  // or installs without a press in Settings.
  autoUpdater.logger = { info: (m: unknown) => logger.info('updater', m), warn: (m: unknown) => logger.warn('updater', m), error: (m: unknown) => logger.error('updater', m), debug: () => undefined }
  const updater = createUpdater({
    load: () => autoUpdater,
    logger,
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    onChange: (s) => {
      if (win && !win.isDestroyed()) win.webContents.send(UPDATES_CHANGED, s)
    }
  })
  const autoCheck = () => {
    if (settings.get().autoCheckUpdates) void updater.check()
  }
  const updateFirst = setTimeout(autoCheck, 30_000)
  const updateTimer = setInterval(autoCheck, UPDATE_CHECK_EVERY_MS)

  // Start the queue only once every job type has its handler.
  jobs.start()

  const handlers = createHandlers({
    clients,
    settings,
    keychain,
    logger,
    info: () => ({ version: app.getVersion(), platform: process.platform, dataDir: paths.root }),
    testKey: (k) => testAnthropicKey(k),
    planStatus: () => claudeCode.status(),
    briefs,
    refs,
    competitors,
    content,
    tasks: createTasksRepo(db),
    calendar: createCalendarRepo(db),
    mediaDir: paths.media,
    pickFiles: async () => {
      // Test hook: YTA_PICK_FILES (paths joined by the OS path delimiter) replaces the dialog.
      if (process.env.YTA_PICK_FILES) return process.env.YTA_PICK_FILES.split(delimiter)
      const r = await dialog.showOpenDialog(win!, {
        title: 'Add files',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Images, video, audio, documents', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'pdf', 'txt', 'docx'] },
          { name: 'All files', extensions: ['*'] }
        ]
      })
      return r.canceled ? [] : r.filePaths
    },
    openPath: async (p) => {
      const err = await shell.openPath(p)
      if (err) throw new Error(err)
    },
    openUrl: (u) => shell.openExternal(u),
    scripts,
    scriptService,
    usage,
    media,
    videos,
    videoService,
    jobs,
    transaction: (fn) => db.transaction(fn)(),
    showInFolder: (p) => shell.showItemInFolder(p),
    research,
    researchService,
    posting,
    runs,
    styles,
    week,
    dashboard,
    analytics,
    animations: animationService,
    crash,
    updater,
    logsDir: paths.logs
  })
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args) => {
      // Only answer our own window.
      if (!win || event.sender.id !== win.webContents.id) return { ok: false, error: 'Unknown sender' }
      return fn(...args)
    })
  }

  win = createWindow()

  // Smoke test hook: load, screenshot, quit. Used only when YTA_SMOKE is set.
  if (process.env.YTA_SMOKE) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const img = await win!.webContents.capturePage()
        const { writeFileSync } = await import('node:fs')
        writeFileSync(process.env.YTA_SMOKE!, img.toPNG())
        logger.info('smoke screenshot written')
        app.quit()
      }, Number(process.env.YTA_SMOKE_DELAY ?? 1500))
    })
  }

  app.on('before-quit', () => {
    clearInterval(postingTimer)
    clearInterval(runsTimer)
    clearInterval(dashboardTimer)
    clearTimeout(analyticsFirst)
    clearInterval(analyticsTimer)
    clearTimeout(updateFirst)
    clearInterval(updateTimer)
    jobs.stop()
    void mediaServer?.then((m) => m.close())
    db.close()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win = createWindow()
  })
})

/**
 * Prints the read-only report page to PDF in a hidden window with scripts off, then asks where to
 * save it. Returns the saved path, or null when the user cancels.
 */
async function printReportPdf(html: string, fileName: string): Promise<string | null> {
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  pdfWin.webContents.on('will-navigate', (e) => e.preventDefault())
  pdfWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await pdfWin.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`)
    const pdf = await pdfWin.webContents.printToPDF({ pageSize: 'A4', printBackground: true })
    // Test hook: YTA_SAVE_PDF_DIR saves without the dialog.
    let target: string | undefined
    if (process.env.YTA_SAVE_PDF_DIR) target = join(process.env.YTA_SAVE_PDF_DIR, fileName)
    else {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Save client report',
        defaultPath: join(app.getPath('documents'), fileName),
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      })
      if (r.canceled || !r.filePath) return null
      target = r.filePath
    }
    const { writeFile } = await import('node:fs/promises')
    await writeFile(target, pdf)
    shell.showItemInFolder(target)
    return target
  } finally {
    pdfWin.destroy()
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
