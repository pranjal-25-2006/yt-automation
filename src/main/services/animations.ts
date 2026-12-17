import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { TIER_FOR, type AiMeta, type AiResult } from '@shared/ai'
import {
  ANIMATION_FPS,
  MAX_AUTO_FIXES,
  MAX_SLOT_CHARS,
  animationAnswerSchema,
  animationJsonSchema,
  runtimeColors,
  slotValues,
  type Animation,
  type AnimationAnswer,
  type AnimationRenderInput,
  type AnimationSlot
} from '@shared/animation'
import { ASPECT_SIZES, type Aspect, type VideoVersion } from '@shared/templates'
import type { ClaudeService } from '../ai/claude'
import { AnimationCheckError, checkAndCompile, type CheckProblem } from '../animation/check'
import { renderAnimation, type AnimationEngineOptions } from '../animation/render'
import { ANIMATION_TYPES, type TypeCheck } from '../animation/typecheck'
import type { AnimationsRepo } from '../db/repos/animations'
import type { ClientsRepo } from '../db/repos/clients'
import type { ContentRepo } from '../db/repos/content'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { JobQueue } from '../jobs/queue'
import type { Logger } from '../logger'
import type { RenderProgress } from '../video/render'
import { brandProfile, material } from './scripts'

export interface AnimationServiceDeps {
  animations: AnimationsRepo
  videos: VideosRepo
  content: ContentRepo
  clients: ClientsRepo
  scripts: ScriptsRepo
  claude: ClaudeService
  jobs: JobQueue
  logger: Logger
  engine: AnimationEngineOptions
  typeCheck: TypeCheck
  /** Replaced in tests. */
  compile?: typeof checkAndCompile
  render?: typeof renderAnimation
}

/** What went wrong with one version of the code, in words Claude and the user can both read. */
export class AnimationProblem extends Error {
  constructor(
    message: string,
    readonly stage: 'check' | 'types' | 'render'
  ) {
    super(message)
  }
}

const LOGO_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const MAX_LOGO_BYTES = 2 * 1024 * 1024

/** The client's logo as a data URL for the render page, which can't load files. Null when there is none. */
export function logoDataUrl(path: string | undefined): string | null {
  if (!path) return null
  const type = LOGO_TYPES[extname(path).toLowerCase()]
  if (!type || !existsSync(path)) return null
  const st = statSync(path)
  if (!st.isFile() || st.size > MAX_LOGO_BYTES) return null
  return `data:${type};base64,${readFileSync(path).toString('base64')}`
}

const problemText = (list: CheckProblem[]) => list.map((p) => (p.line ? `Line ${p.line}: ${p.message}` : p.message)).join('\n')

function addMeta(a: AiMeta | null, b: AiMeta): AiMeta {
  if (!a) return b
  return { costInr: a.costInr + b.costInr, calls: a.calls + b.calls, budgetWarning: b.budgetWarning ?? a.budgetWarning }
}

/** Keeps slot text the user typed for keys the new code still has. */
function keepText(slots: AnimationSlot[], typed: Record<string, string> | undefined): Record<string, string> {
  return slotValues(slots, typed)
}

/**
 * Custom animation mode. Claude writes a Remotion composition; the app checks the code (rules,
 * then types), renders it in a worker with no network and no files outside the render folder,
 * and sends any error back to Claude for at most two automatic fixes before showing it.
 */
export function createAnimationService(d: AnimationServiceDeps) {
  const compile = d.compile ?? checkAndCompile
  const render = d.render ?? renderAnimation

  function cardContext(contentItemId: string) {
    const item = d.content.get(contentItemId)
    if (!item) throw new Error('Content item not found')
    const client = d.clients.get(item.clientId)
    if (!client) throw new Error('Client not found')
    return { item, client }
  }

  /** Rule check, then type check. Returns the compiled JavaScript, or throws an AnimationProblem. */
  async function prepare(code: string): Promise<string> {
    let compiled: string
    try {
      compiled = (await compile(code)).compiled
    } catch (err) {
      if (err instanceof AnimationCheckError) throw new AnimationProblem(err.message, 'check')
      throw err
    }
    const types = await d.typeCheck(code)
    if (types.length) throw new AnimationProblem(problemText(types.slice(0, 12)), 'types')
    return compiled
  }

  function scriptFor(contentItemId: string) {
    const scripts = d.scripts.list(contentItemId)
    const s = scripts.find((x) => x.status === 'approved') ?? scripts[0]
    return s && { hook: s.body.hook, beats: s.body.beats, cta: s.body.cta, durationS: s.body.durationS, language: s.language }
  }

  async function ask(
    a: { contentItemId: string; aspect: Aspect; durationSeconds?: number; direction?: string; previous?: Animation; problem?: AnimationProblem; override?: boolean }
  ) {
    const { item, client } = cardContext(a.contentItemId)
    const script = scriptFor(item.id)
    const size = ASPECT_SIZES[a.aspect]
    return d.claude.run({
      step: a.problem ? 'animation-fix' : 'animation',
      tier: TIER_FOR.animation,
      promptName: 'custom-animation',
      clientId: client.id,
      contentItemId: item.id,
      brandContext: brandProfile(client),
      userContent: material({
        task: a.problem ? 'fix' : a.previous ? 'revise' : 'write',
        canvas: { width: size.width, height: size.height, fps: ANIMATION_FPS, aspect: a.aspect },
        durationSeconds: a.durationSeconds ?? a.previous?.durationS ?? script?.durationS,
        script: script && { hook: script.hook, beats: script.beats, cta: script.cta },
        language: script?.language ?? client.language,
        content: { title: item.title, hookIdea: item.hook, angle: item.angle },
        hasLogo: !!client.logoPath,
        direction: a.direction,
        previous: a.previous && { title: a.previous.title, durationSeconds: a.previous.durationS, slots: a.previous.slots, code: a.previous.code },
        error: a.problem && { stage: a.problem.stage, message: a.problem.message.slice(0, 3000) },
        types: ANIMATION_TYPES
      }),
      schema: animationAnswerSchema,
      jsonSchema: animationJsonSchema,
      override: a.override,
      maxTokens: 24_000
    })
  }

  /**
   * Gets working code: asks Claude, checks it, and on a problem sends it back for a fix, up to
   * MAX_AUTO_FIXES times. Always saves the last version so the user can see it, with the error
   * when it never passed.
   */
  async function writeChecked(a: {
    contentItemId: string
    aspect: Aspect
    durationSeconds?: number
    direction?: string
    previous?: Animation
    override?: boolean
  }): Promise<{ animation: Animation; meta: AiMeta; problem: AnimationProblem | null }> {
    const { client } = cardContext(a.contentItemId)
    let meta: AiMeta | null = null
    let answer: AnimationAnswer
    const first = await ask(a)
    meta = addMeta(meta, first.meta)
    answer = first.data
    let fixes = 0
    for (;;) {
      try {
        await prepare(answer.code)
        const animation = d.animations.add({ clientId: client.id, contentItemId: a.contentItemId, title: answer.title, aspect: a.aspect, durationS: answer.durationSeconds, code: answer.code, slots: answer.slots, notes: answer.notes, fixes })
        return { animation, meta, problem: null }
      } catch (err) {
        if (!(err instanceof AnimationProblem)) throw err
        const saved = d.animations.add({ clientId: client.id, contentItemId: a.contentItemId, title: answer.title, aspect: a.aspect, durationS: answer.durationSeconds, code: answer.code, slots: answer.slots, notes: answer.notes, fixes, error: err.message })
        d.logger.warn('animation check failed', saved.id, err.stage, `fix ${fixes}/${MAX_AUTO_FIXES}`)
        if (fixes >= MAX_AUTO_FIXES) return { animation: saved, meta, problem: err }
        fixes++
        const next = await ask({ ...a, previous: saved, problem: err, direction: undefined })
        meta = addMeta(meta, next.meta)
        answer = next.data
      }
    }
  }

  function newVideo(animation: Animation, typed?: Record<string, string>): VideoVersion {
    if (!animation.contentItemId) throw new Error('This animation is not on a card')
    return d.videos.createCustom(animation.contentItemId, animation.aspect, { animationId: animation.id, slots: keepText(animation.slots, typed) })
  }

  function queueRender(video: VideoVersion): VideoVersion {
    const jobId = d.jobs.enqueue('render', { videoId: video.id })
    return d.videos.setRendering(video.id, jobId)
  }

  function animationOf(video: VideoVersion): Animation {
    const id = video.props.animationId
    if (typeof id !== 'string') throw new Error('This version has no animation')
    const a = d.animations.mustGet(id)
    if (d.videos.clientOf(video.id) !== a.clientId) throw new Error('This animation belongs to another client')
    return a
  }

  function inputFor(video: VideoVersion, animation: Animation, compiled: string): AnimationRenderInput {
    const client = d.clients.get(animation.clientId)
    if (!client) throw new Error('Client not found')
    const size = ASPECT_SIZES[animation.aspect]
    const typed = (video.props.slots ?? {}) as Record<string, string>
    return {
      compiled,
      slots: slotValues(animation.slots, typed),
      colors: runtimeColors(client.brandColors),
      logo: logoDataUrl(client.logoPath),
      width: size.width,
      height: size.height,
      fps: ANIMATION_FPS,
      durationInFrames: Math.round(animation.durationS * ANIMATION_FPS)
    }
  }

  /** Render with automatic fixes. Used by the render job in the video service. */
  async function renderVideo(
    video: VideoVersion,
    output: string,
    opts: { signal: AbortSignal; onProgress: (p: RenderProgress) => void }
  ): Promise<{ durationS: number | null; sizeBytes: number; width: number | null; height: number | null }> {
    let current = video
    let animation = animationOf(video)
    for (;;) {
      let problem: AnimationProblem
      try {
        const compiled = await prepare(animation.code)
        const r = await render(inputFor(current, animation, compiled), output, { ...d.engine, signal: opts.signal, onProgress: opts.onProgress })
        if (animation.error) d.animations.setError(animation.id, null)
        return r
      } catch (err) {
        if (opts.signal.aborted) throw err
        problem = err instanceof AnimationProblem ? err : new AnimationProblem(err instanceof Error ? err.message : String(err), 'render')
      }
      d.animations.setError(animation.id, problem.message)
      // Templates and code at its fix limit are shown to the user as they are.
      if (animation.fixes >= MAX_AUTO_FIXES || !animation.contentItemId || animation.fromTemplateId) {
        throw new Error(fixLimitMessage(animation, problem))
      }
      d.logger.warn('animation render failed, asking Claude to fix it', animation.id, problem.stage)
      const fixed = await ask({ contentItemId: animation.contentItemId, aspect: animation.aspect, previous: animation, problem })
      const next = d.animations.add({
        clientId: animation.clientId,
        contentItemId: animation.contentItemId,
        title: fixed.data.title,
        aspect: animation.aspect,
        durationS: fixed.data.durationSeconds,
        code: fixed.data.code,
        slots: fixed.data.slots,
        notes: fixed.data.notes,
        fixes: animation.fixes + 1
      })
      // The version is still rendering, so it can point at the fixed code. Text the user typed stays.
      const typed = (current.props.slots ?? {}) as Record<string, string>
      current = d.videos.setAnimation(current.id, { animationId: next.id, slots: keepText(next.slots, typed) })
      animation = next
    }
  }

  function fixLimitMessage(a: Animation, p: AnimationProblem): string {
    const where = p.stage === 'render' ? 'The render failed' : p.stage === 'types' ? 'The code has type errors' : 'The code broke a safety rule'
    const tried = a.fromTemplateId ? 'Saved templates are not changed automatically.' : `Claude tried ${a.fixes} automatic ${a.fixes === 1 ? 'fix' : 'fixes'}.`
    return `${where}. ${tried} Ask for a change in your own words, or write it again.\n\n${p.message}`.slice(0, 2000)
  }

  return {
    /** Claude writes a new animation for a card, checks it, and queues the render. */
    async write(input: { contentItemId: string; aspect: Aspect; durationSeconds?: number; direction?: string; override?: boolean }): Promise<AiResult<{ animation: Animation; video: VideoVersion }>> {
      const r = await writeChecked(input)
      return { data: finish(r), meta: r.meta }
    },

    /** Claude changes an existing animation as the user asks. Makes a new version; the old one stays. */
    async revise(animationId: string, direction: string, override?: boolean): Promise<AiResult<{ animation: Animation; video: VideoVersion }>> {
      const previous = d.animations.mustGet(animationId)
      if (!previous.contentItemId) throw new Error('This animation is not on a card')
      const r = await writeChecked({ contentItemId: previous.contentItemId, aspect: previous.aspect, previous, direction, override })
      return { data: finish(r), meta: r.meta }
    },

    /** New slot text for a draft, ready or failed version. Approved versions are frozen by the database. */
    setSlots(videoId: string, values: Record<string, string>): VideoVersion {
      const video = d.videos.mustGet(videoId)
      if (video.mode !== 'custom') throw new Error('This version is not a custom animation')
      const animation = animationOf(video)
      for (const s of animation.slots) {
        const v = values[s.key]
        if (v !== undefined && v.length > s.maxChars) throw new Error(`${s.label}: keep it to ${s.maxChars} characters`)
      }
      for (const k of Object.keys(values)) {
        if (!animation.slots.some((s) => s.key === k)) throw new Error(`This animation has no text slot named "${k}"`)
      }
      return d.videos.update(videoId, { props: { animationId: animation.id, slots: slotValues(animation.slots, values) } })
    },

    /** Saves the code of a version that rendered well as a reusable template for this client. */
    saveTemplate(animationId: string, name: string): Animation {
      const a = d.animations.mustGet(animationId)
      if (a.error) throw new Error('Fix this animation before saving it as a template. Its last check or render failed.')
      const rendered = d.videos.list(a.contentItemId ?? '').some((v) => v.props.animationId === a.id && (v.status === 'ready' || v.status === 'approved'))
      if (!rendered) throw new Error('Render this animation once before saving it as a template, so you know it works.')
      if (d.animations.templates(a.clientId).some((t) => t.templateName?.toLowerCase() === name.trim().toLowerCase() && t.id !== a.id)) {
        throw new Error(`There is already a template named "${name.trim()}"`)
      }
      return d.animations.setTemplateName(a.id, name.trim())
    },
    removeTemplate(animationId: string): Animation {
      return d.animations.setTemplateName(animationId, null)
    },
    templates(clientId: string): Animation[] {
      return d.animations.templates(clientId)
    },

    /** A new version on a card from a saved template: same code, new text, no Claude call. */
    fromTemplate(templateId: string, contentItemId: string, slots: Record<string, string>): { animation: Animation; video: VideoVersion } {
      const t = d.animations.mustGet(templateId)
      if (!t.templateName) throw new Error('That animation is not a saved template')
      const { client } = cardContext(contentItemId)
      if (client.id !== t.clientId) throw new Error('That template belongs to another client')
      for (const [k, v] of Object.entries(slots)) {
        const s = t.slots.find((x) => x.key === k)
        if (!s) throw new Error(`The template has no text slot named "${k}"`)
        if (v.length > Math.min(s.maxChars, MAX_SLOT_CHARS)) throw new Error(`${s.label}: keep it to ${s.maxChars} characters`)
      }
      const animation = d.animations.add({
        clientId: t.clientId,
        contentItemId,
        title: t.title,
        aspect: t.aspect,
        durationS: t.durationS,
        code: t.code,
        slots: t.slots.map((s) => ({ ...s, text: slots[s.key] ?? s.text })),
        notes: t.notes,
        fixes: 0,
        fromTemplateId: t.id
      })
      return { animation, video: queueRender(newVideo(animation, slots)) }
    },

    forItem(contentItemId: string): Animation[] {
      return d.animations.forItem(contentItemId)
    },
    get(animationId: string): Animation {
      return d.animations.mustGet(animationId)
    },

    /** Hooks for the video service's render job. */
    videoHooks: {
      check(video: VideoVersion): void {
        animationOf(video)
      },
      render: renderVideo
    }
  }

  /** After writeChecked: a video version that renders the code, or a failed one that shows why. */
  function finish(r: { animation: Animation; problem: AnimationProblem | null }): { animation: Animation; video: VideoVersion } {
    const video = newVideo(r.animation)
    if (r.problem) return { animation: r.animation, video: d.videos.setFailed(video.id, fixLimitMessage(r.animation, r.problem)) }
    return { animation: r.animation, video: queueRender(video) }
  }
}
export type AnimationService = ReturnType<typeof createAnimationService>
