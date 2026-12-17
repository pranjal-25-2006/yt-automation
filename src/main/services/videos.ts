import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { z, ZodError } from 'zod'
import { TIER_FOR, type AiResult } from '@shared/ai'
import {
  ASSET_SLOTS,
  COMMON_SLOTS,
  CAPTION_PRESETS,
  TEMPLATE_SCHEMAS,
  assetIdsOf,
  kindOfFile,
  sampleProps,
  type AnyTemplateProps,
  type Aspect,
  type AssetKind,
  type EngineStatus,
  type MediaAsset,
  type RenderInput,
  type ResolvedAsset,
  type TemplateId,
  type VideoVersion,
  type WhisperModel
} from '@shared/templates'
import type { ClaudeService } from '../ai/claude'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { MediaRepo } from '../db/repos/media'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { JobQueue } from '../jobs/queue'
import type { Logger } from '../logger'
import { brandProfile, material } from './scripts'
import { isInside } from './ref-files'
import { extractWav, ffmpegVersion, probe } from '../video/ffmpeg'
import type { MediaServer } from '../video/media-server'
import { browserDownloaded, bundleReady, ensureRenderBrowser, renderTemplate, type RenderEngineOptions, type RenderProgress } from '../video/render'
import { ensureWhisper, modelFile, transcribeWav, whisperDirs, type CaptionLanguage, type WhisperDeps } from '../video/whisper'

export const MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024

export interface VideoServiceDeps {
  videos: VideosRepo
  media: MediaRepo
  content: ContentRepo
  clients: ClientsRepo
  scripts: ScriptsRepo
  claude: ClaudeService
  jobs: JobQueue
  logger: Logger
  mediaServer: () => Promise<MediaServer>
  mediaDir: string
  rendersDir: string
  engine: RenderEngineOptions
  whisperDeps: () => Promise<WhisperDeps>
  /** Replaced in tests. */
  render?: typeof renderTemplate
  ffmpegBin?: string
  /** Told when a render ends, done or failed. The pipeline uses it to send videos for review. */
  onRendered?: (videoId: string) => void
  /**
   * Renders a Claude-written animation (mode 'custom'). Comes from the animations service, which
   * checks the code, renders it in the locked-down worker, and asks Claude for fixes when it fails.
   */
  custom?: {
    check(video: VideoVersion): void
    render(video: VideoVersion, output: string, opts: { signal: AbortSignal; onProgress: (p: RenderProgress) => void }): Promise<{ durationS: number | null; sizeBytes: number; width: number | null; height: number | null }>
  }
}

/** The template of a template version. Custom versions have none, so template-only steps stop here. */
function templateOf(video: VideoVersion): TemplateId {
  if (video.mode !== 'template' || !video.template) throw new Error('This version is a custom animation. Edit it in the animation panel.')
  return video.template
}

const safeName = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file'

/** Turns stored props into props that pass the template's schema, with the client's colours filled in. */
export function checkProps(template: TemplateId, props: unknown): AnyTemplateProps {
  return TEMPLATE_SCHEMAS[template].parse(props) as AnyTemplateProps
}

/** First problem with a set of props, in words for the user, or null when they are fine. */
export function propsProblem(template: TemplateId, props: unknown): string | null {
  const r = TEMPLATE_SCHEMAS[template].safeParse(props)
  if (r.success) return null
  const i = r.error.issues[0]
  if (!i) return 'Some settings are not valid'
  const where = i.path.length ? `${i.path.join(' > ')}: ` : ''
  return `${where}${i.message}`
}

// ---- Claude: template props -------------------------------------------------------------

const S = { type: 'string' }
const N = { type: 'number' }
const idOrNull = (ids: string[]) => (ids.length ? { anyOf: [{ type: 'string', enum: ids }, { type: 'null' }] } : { type: 'null' })
const idOf = (ids: string[]) => (ids.length ? { type: 'string', enum: ids } : { type: 'null' })
const obj = (props: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props })

/** JSON schema for Claude's answer. Asset fields can only name files the client has. */
export function propsJsonSchema(template: TemplateId, files: MediaAsset[]): Record<string, unknown> {
  const ids = (kinds: AssetKind[]) => files.filter((f) => kinds.includes(f.kind)).map((f) => f.id)
  const common = {
    logo: idOrNull(ids(['image'])),
    music: idOrNull(ids(['audio'])),
    voiceover: idOrNull(ids(['audio', 'video'])),
    captionsOn: { type: 'boolean' },
    captionPreset: { type: 'string', enum: [...CAPTION_PRESETS] },
    ctaText: S,
    ctaSub: S
  }
  switch (template) {
    case 'talking-head':
      return obj({ ...common, footage: idOf(ids(['video'])), trimStartS: N, lengthS: { anyOf: [N, { type: 'null' }] }, title: S, name: S, role: S })
    case 'product-showcase':
      return obj({ ...common, images: { type: 'array', items: idOf(ids(['image'])) }, productName: S, price: S, features: { type: 'array', items: S }, secondsPerImage: N })
    case 'text-explainer':
      return obj({ ...common, slides: { type: 'array', items: obj({ text: S, sub: S, seconds: N }) }, backgroundImage: idOrNull(ids(['image'])), style: { type: 'string', enum: ['gradient', 'solid'] } })
    case 'before-after':
      return obj({ ...common, before: idOf(ids(['image', 'video'])), after: idOf(ids(['image', 'video'])), beforeLabel: S, afterLabel: S, headline: S, transition: { type: 'string', enum: ['wipe', 'split'] }, holdS: N })
    case 'testimonial':
      return obj({ ...common, quote: S, author: S, role: S, rating: { type: 'integer' }, photo: idOrNull(ids(['image'])), holdS: N })
  }
}

/** Maps Claude's flat answer onto template props: nulls dropped, captions grouped, colours kept from the brand. */
export function fromClaude(answer: Record<string, unknown>, colors: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(answer)) {
    if (v === null || k === 'captionsOn' || k === 'captionPreset') continue
    out[k] = v
  }
  out.captions = { on: answer.captionsOn !== false, preset: answer.captionPreset ?? 'bold-pop' }
  out.colors = colors
  return out
}

/** Brand colours from the client profile: first is the main colour, second the accent. */
export function brandColors(list: string[]): Record<string, string> {
  const c: Record<string, string> = {}
  if (list[0]) c.primary = list[0]
  if (list[1]) c.accent = list[1]
  return c
}

const looseAnswer = z.record(z.string(), z.unknown())

export function createVideoService(d: VideoServiceDeps) {
  const render = d.render ?? renderTemplate
  const controllers = new Map<string, AbortController>()
  let busy: string | null = null

  function cardContext(contentItemId: string) {
    const item = d.content.get(contentItemId)
    if (!item) throw new Error('Content item not found')
    const client = d.clients.get(item.clientId)
    if (!client) throw new Error('Client not found')
    return { item, client }
  }

  /** Checks every file the props point at belongs to this client and is the right kind. */
  function checkAssets(clientId: string, template: TemplateId, props: Record<string, unknown>): void {
    const slots = { ...ASSET_SLOTS[template], ...COMMON_SLOTS }
    for (const [key, slot] of Object.entries(slots)) {
      const v = props[key]
      const list = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]
      for (const idv of list) {
        const a = typeof idv === 'string' ? d.media.get(idv) : undefined
        if (!a || a.clientId !== clientId) throw new Error(`${slot.label}: that file is not in this client's media library`)
        if (!slot.kinds.includes(a.kind)) throw new Error(`${slot.label}: pick a ${slot.kinds.join(' or ')} file, not ${a.kind}`)
      }
    }
  }

  async function resolveInput(video: VideoVersion): Promise<RenderInput> {
    const template = templateOf(video)
    const props = checkProps(template, video.props)
    const clientId = d.videos.clientOf(video.id)!
    checkAssets(clientId, template, props as unknown as Record<string, unknown>)
    const server = await d.mediaServer()
    const assets: Record<string, ResolvedAsset> = {}
    const captions: RenderInput['captions'] = {}
    for (const idv of assetIdsOf(template, props as unknown as Record<string, unknown>)) {
      const a = d.media.get(idv)!
      const path = d.media.filePath(idv)
      if (!path || !existsSync(path)) throw new Error(`The file "${a.name}" is missing from the media folder. Add it again.`)
      assets[idv] = { url: server.urlFor(path), kind: a.kind, durationS: a.durationS, width: a.width, height: a.height }
      const track = d.media.captions(idv)
      if (track?.words.length) captions[idv] = track.words
    }
    return { template, props, assets, captions }
  }

  function outputPath(video: VideoVersion): string {
    const { item } = cardContext(video.contentItemId)
    const dir = join(d.rendersDir, item.clientId, item.id)
    const aspect = video.aspect.replace(':', 'x')
    return join(dir, `v${video.version}-${video.template ?? 'custom'}-${aspect}-${Date.now()}.mp4`)
  }

  async function runRender(videoId: string): Promise<{ file: string }> {
    const video = d.videos.mustGet(videoId)
    if (video.status !== 'rendering') return { file: video.filePath ?? '' }
    const ctl = new AbortController()
    controllers.set(videoId, ctl)
    busy = `Rendering video v${video.version}`
    const weights: Record<RenderProgress['stage'], [number, number]> = { browser: [0, 0.05], frames: [0.05, 0.85], encode: [0.85, 1] }
    let last = 0
    const onProgress = (p: RenderProgress) => {
      const [a, b] = weights[p.stage]
      const v = a + (b - a) * p.fraction
      if (v - last >= 0.01 || v >= 1) {
        last = v
        d.videos.setProgress(videoId, v)
      }
    }
    try {
      const file = outputPath(video)
      let result: { durationS: number | null; sizeBytes: number; width: number | null; height: number | null }
      if (video.mode === 'custom') {
        if (!d.custom) throw new Error('Custom animations are not set up in this build.')
        result = await d.custom.render(video, file, { signal: ctl.signal, onProgress })
      } else {
        const input = await resolveInput(video)
        result = await render(input, video.aspect, file, { ...d.engine, signal: ctl.signal, onProgress })
      }
      const old = video.filePath
      d.videos.setReady(videoId, file, result.durationS, result.sizeBytes)
      if (old && old !== file && isInside(d.rendersDir, old)) rmSync(old, { force: true })
      d.logger.info('video rendered', videoId, `${result.width}x${result.height}`, `${result.durationS?.toFixed(1)}s`)
      return { file }
    } catch (err) {
      const msg = ctl.signal.aborted ? 'Render cancelled' : err instanceof ZodError ? (err.issues[0]?.message ?? 'Invalid settings') : err instanceof Error ? err.message : String(err)
      d.videos.setFailed(videoId, msg)
      d.logger.error('render failed', videoId, msg)
      // Don't retry: a failed render is shown to the user, who can fix the settings and render again.
      return { file: '' }
    } finally {
      controllers.delete(videoId)
      busy = null
      try {
        d.onRendered?.(videoId)
      } catch (err) {
        d.logger.warn('after render', err instanceof Error ? err.message : String(err))
      }
    }
  }

  async function runCaptions(payload: { assetId: string; model: WhisperModel; language: CaptionLanguage }): Promise<unknown> {
    const asset = d.media.get(payload.assetId)
    const path = d.media.filePath(payload.assetId)
    if (!asset || !path) throw new Error('File not found')
    busy = `Making captions for ${asset.name}`
    const wav = join(d.engine.toolsDir, `cap-${randomUUID()}.wav`)
    try {
      const deps = await d.whisperDeps()
      await ensureWhisper(d.engine.toolsDir, payload.model, deps)
      await extractWav(path, wav, { bin: d.ffmpegBin })
      const words = await transcribeWav(d.engine.toolsDir, wav, payload.model, payload.language, deps)
      d.media.saveCaptions(asset.id, payload.language, payload.model, words)
      d.logger.info('captions made', asset.id, words.length, 'words')
      return { words: words.length }
    } finally {
      rmSync(wav, { force: true })
      busy = null
    }
  }

  d.jobs.register('render', (p) => runRender(z.object({ videoId: z.string().uuid() }).parse(p).videoId))
  d.jobs.register('captions', (p) =>
    runCaptions(z.object({ assetId: z.string().uuid(), model: z.enum(['base', 'small']), language: z.enum(['auto', 'en', 'hi']) }).parse(p))
  )

  return {
    // ---- media library ----
    async addFiles(clientId: string, paths: string[], contentItemId?: string | null): Promise<{ added: MediaAsset[]; skipped: string[] }> {
      if (!d.clients.get(clientId)) throw new Error('Client not found')
      const added: MediaAsset[] = []
      const skipped: string[] = []
      for (const src of paths.slice(0, 50)) {
        const name = basename(src)
        const kind = kindOfFile(name)
        if (!kind) {
          skipped.push(`${name} (not a video, image or audio file)`)
          continue
        }
        const st = statSync(src)
        if (!st.isFile()) continue
        if (st.size > MAX_MEDIA_BYTES) {
          skipped.push(`${name} (over 2 GB)`)
          continue
        }
        let info
        try {
          info = await probe(src, d.ffmpegBin)
        } catch {
          skipped.push(`${name} (could not be read)`)
          continue
        }
        if ((kind === 'video' && !info.hasVideo) || (kind === 'audio' && !info.hasAudio)) {
          skipped.push(`${name} (no ${kind} track found)`)
          continue
        }
        const dir = join(d.mediaDir, clientId, 'assets')
        mkdirSync(dir, { recursive: true })
        const dest = join(dir, `${randomUUID()}${extname(name).toLowerCase()}`)
        copyFileSync(src, dest)
        added.push(
          d.media.add({
            clientId,
            contentItemId: contentItemId ?? null,
            kind,
            name: safeName(name),
            filePath: dest,
            sizeBytes: st.size,
            durationS: kind === 'image' ? null : info.durationS,
            width: info.width,
            height: info.height
          })
        )
      }
      if (added.length) d.logger.info('media added', added.length)
      return { added, skipped }
    },
    removeFile(assetId: string): void {
      if (d.media.inUse(assetId)) throw new Error('A video version uses this file. Remove it from the video first.')
      const p = d.media.remove(assetId)
      if (p && isInside(d.mediaDir, p)) rmSync(p, { force: true })
    },
    async fileUrl(assetId: string): Promise<string> {
      const p = d.media.filePath(assetId)
      if (!p) throw new Error('File not found')
      return (await d.mediaServer()).urlFor(p)
    },
    makeCaptions(assetId: string, model: WhisperModel, language: CaptionLanguage): string {
      const a = d.media.get(assetId)
      if (!a) throw new Error('File not found')
      if (a.kind === 'image') throw new Error('Captions need a video or audio file')
      return d.jobs.enqueue('captions', { assetId, model, language })
    },

    // ---- video versions ----
    create(contentItemId: string, template: TemplateId, aspect: Aspect, props: Record<string, unknown>): VideoVersion {
      const { client } = cardContext(contentItemId)
      const withColors = { colors: { ...brandColors(client.brandColors) }, ...props }
      return d.videos.create(contentItemId, template, aspect, withColors)
    },
    update(videoId: string, aspect: Aspect | undefined, props: Record<string, unknown>): VideoVersion {
      templateOf(d.videos.mustGet(videoId))
      return d.videos.update(videoId, { aspect, props })
    },

    /** Asks Claude to fill the template from the approved script and the media library. */
    async fill(videoId: string, instruction?: string, override?: boolean): Promise<AiResult<VideoVersion>> {
      const video = d.videos.mustGet(videoId)
      if (video.status === 'approved') throw new Error('An approved video cannot be changed. Make a new version.')
      const template = templateOf(video)
      const { item, client } = cardContext(video.contentItemId)
      const files = d.media.list(client.id)
      for (const [key, slot] of Object.entries(ASSET_SLOTS[template])) {
        if (slot.required && !files.some((f) => slot.kinds.includes(f.kind))) {
          throw new Error(`Add a ${slot.kinds.join(' or ')} file to the media library first (${slot.label}). ${key === 'images' ? 'One product photo is enough.' : ''}`.trim())
        }
      }
      const scripts = d.scripts.list(item.id)
      const script = scripts.find((s) => s.status === 'approved') ?? scripts[0]
      const r = await d.claude.run({
        step: 'template-props',
        tier: TIER_FOR.templateProps,
        promptName: 'template-props',
        clientId: client.id,
        contentItemId: item.id,
        brandContext: brandProfile(client),
        userContent: material({
          template,
          script: script && { hook: script.body.hook, beats: script.body.beats, cta: script.body.cta, durationS: script.body.durationS },
          language: script?.language ?? client.language,
          content: { title: item.title, hookIdea: item.hook, angle: item.angle },
          files: files.map((f) => ({ id: f.id, kind: f.kind, name: f.name, durationS: f.durationS ?? undefined })),
          current: video.props,
          instruction
        }),
        // Validated twice: the shape here (so a bad answer is retried once), then the template rules below.
        schema: looseAnswer.superRefine((ans, ctx) => {
          const problem = propsProblem(template, fromClaude(ans, {}))
          if (problem) ctx.addIssue({ code: 'custom', message: problem })
        }),
        jsonSchema: propsJsonSchema(template, files),
        override
      })
      const colors = { ...brandColors(client.brandColors), ...((video.props.colors as Record<string, string>) ?? {}) }
      const props = fromClaude(r.data, colors)
      checkProps(template, props)
      checkAssets(client.id, template, props)
      const saved = d.videos.update(videoId, { props })
      return { data: saved, meta: r.meta }
    },

    /** Queues a render. Settings are checked now so mistakes show at once, not after a wait. */
    render(videoId: string): VideoVersion {
      const video = d.videos.mustGet(videoId)
      if (video.mode === 'custom') {
        if (!d.custom) throw new Error('Custom animations are not set up in this build.')
        d.custom.check(video)
      } else {
        const template = templateOf(video)
        const problem = propsProblem(template, video.props)
        if (problem) throw new Error(problem)
        checkAssets(d.videos.clientOf(videoId)!, template, video.props)
      }
      const jobId = d.jobs.enqueue('render', { videoId })
      return d.videos.setRendering(videoId, jobId)
    },
    cancelRender(videoId: string): VideoVersion {
      const v = d.videos.mustGet(videoId)
      if (v.status !== 'rendering') return v
      const ctl = controllers.get(videoId)
      if (ctl) {
        // The running render stops and marks itself failed with "Render cancelled".
        ctl.abort()
        return v
      }
      const jobId = d.videos.jobOf(videoId)
      if (jobId) d.jobs.cancel(jobId)
      return d.videos.setFailed(videoId, 'Render cancelled')
    },
    /** Renders left 'rendering' by a crash are marked failed so the user can start them again. */
    recoverStuck(): void {
      for (const v of d.videos.stuckRendering()) d.videos.setFailed(v.id, 'The app closed during this render. Render it again.')
    },
    /** Path of a version's MP4. Only files inside the renders folder are handed out. */
    renderedFile(videoId: string): string {
      const v = d.videos.mustGet(videoId)
      if (!v.filePath || !existsSync(v.filePath) || !isInside(d.rendersDir, v.filePath)) throw new Error('This version has no rendered file yet.')
      return v.filePath
    },
    async renderUrl(videoId: string): Promise<string> {
      const file = this.renderedFile(videoId)
      return (await d.mediaServer()).urlFor(file)
    },
    async previewInput(videoId: string): Promise<RenderInput> {
      return resolveInput(d.videos.mustGet(videoId))
    },

    // ---- engine ----
    async status(): Promise<EngineStatus> {
      const version = await ffmpegVersion(d.ffmpegBin)
      const dirs = whisperDirs(d.engine.toolsDir)
      const model = (['small', 'base'] as const).find((m) => existsSync(modelFile(d.engine.toolsDir, m))) ?? null
      return {
        ffmpeg: { ok: !!version, version },
        browser: { ok: browserDownloaded(d.engine), detail: browserDownloaded(d.engine) ? 'Ready' : 'Downloads on first render (about 100 MB)' },
        templates: { ok: bundleReady(d.engine.bundleDir), detail: bundleReady(d.engine.bundleDir) ? 'Ready' : 'Missing from this install' },
        whisper: { binary: existsSync(dirs.bin), model, detail: model ? `Model: ${model}` : 'Downloads when you first make captions' },
        busy
      }
    },
    async prepareBrowser(onProgress?: (p: RenderProgress) => void): Promise<void> {
      await ensureRenderBrowser(d.engine, onProgress)
    },
    /**
     * Setup check (onboarding step 5): renders a 3-second sample with no files of the user's,
     * to prove the browser, the templates and ffmpeg all work on this laptop.
     */
    async checkRender(onProgress?: (p: RenderProgress) => void): Promise<{ file: string; seconds: number; width: number | null; height: number | null }> {
      if (busy) throw new Error(`Busy: ${busy}. Try again when it finishes.`)
      busy = 'Rendering the sample video'
      const started = Date.now()
      try {
        const props = checkProps('text-explainer', sampleProps('text-explainer', {}))
        const file = join(d.rendersDir, '_setup-check', 'sample-9x16.mp4')
        const r = await render({ template: 'text-explainer', props, assets: {}, captions: {} }, '9:16', file, { ...d.engine, onProgress })
        return { file, seconds: Math.round((Date.now() - started) / 100) / 10, width: r.width, height: r.height }
      } finally {
        busy = null
      }
    },
    async prepareWhisper(model: WhisperModel): Promise<void> {
      await ensureWhisper(d.engine.toolsDir, model, await d.whisperDeps())
    }
  }
}
export type VideoService = ReturnType<typeof createVideoService>
