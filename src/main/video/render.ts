import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Aspect, RenderInput } from '@shared/templates'
import { compositionId } from '@shared/templates'
import { finalize, type ProbeResult } from './ffmpeg'

/**
 * Renders a template with Remotion (React frames captured by a headless Chrome on the CPU),
 * then re-encodes the result with ffmpeg into the phone-safe MP4. Remotion is loaded lazily so
 * the app starts fast and tests can run without it.
 */

export interface RenderEngineOptions {
  /** Folder with the pre-built template bundle (resources/remotion-bundle). */
  bundleDir: string
  /** Folder for downloaded tools (the headless browser goes in toolsDir/.remotion). */
  toolsDir: string
  /** Test hook and escape hatch: use this Chrome instead of downloading one. */
  browserExecutable?: string | null
  /** 1 or 2. Two is faster on 4-core laptops; one keeps an 8 GB machine responsive. */
  concurrency?: number
  ffmpegBin?: string
}

export interface RenderProgress {
  stage: 'browser' | 'frames' | 'encode'
  fraction: number
  note?: string
}

type Renderer = typeof import('@remotion/renderer')
let rendererMod: Promise<Renderer> | null = null
const renderer = () => (rendererMod ??= import('@remotion/renderer'))

export function bundleReady(bundleDir: string): boolean {
  return existsSync(join(bundleDir, 'index.html'))
}

/** True when the headless browser is already on disk. */
export function browserDownloaded(opts: Pick<RenderEngineOptions, 'toolsDir' | 'browserExecutable'>): boolean {
  if (opts.browserExecutable) return existsSync(opts.browserExecutable)
  const dir = join(opts.toolsDir, '.remotion')
  try {
    return readdirSync(dir).some((d) => d.startsWith('chrome'))
  } catch {
    return false
  }
}

/** Downloads the headless browser on first use (about 100 MB, once). */
export async function ensureRenderBrowser(opts: RenderEngineOptions, onProgress?: (p: RenderProgress) => void): Promise<void> {
  if (opts.browserExecutable) {
    if (!existsSync(opts.browserExecutable)) throw new Error('The browser set for rendering was not found')
    return
  }
  const r = await renderer()
  // Remotion stores the browser under the working folder, which the app points at toolsDir.
  mkdirSync(opts.toolsDir, { recursive: true })
  if (process.cwd() !== opts.toolsDir) process.chdir(opts.toolsDir)
  await r.ensureBrowser({
    onBrowserDownload: () => {
      onProgress?.({ stage: 'browser', fraction: 0, note: 'Downloading the render browser (first time only)' })
      return {
        version: null,
        onProgress: ({ percent }) => onProgress?.({ stage: 'browser', fraction: percent, note: 'Downloading the render browser (first time only)' })
      }
    }
  })
}

export interface RenderResult extends ProbeResult {
  sizeBytes: number
}

export async function renderTemplate(
  input: RenderInput,
  aspect: Aspect,
  output: string,
  opts: RenderEngineOptions & { signal?: AbortSignal; onProgress?: (p: RenderProgress) => void }
): Promise<RenderResult> {
  if (!bundleReady(opts.bundleDir)) throw new Error('The video templates are missing from this install. Reinstall the app.')
  await ensureRenderBrowser(opts, opts.onProgress)
  const r = await renderer()
  const browserExecutable = opts.browserExecutable ?? null
  const id = compositionId(input.template, aspect)
  const inputProps = input as unknown as Record<string, unknown>
  const composition = await r.selectComposition({ serveUrl: opts.bundleDir, id, inputProps, browserExecutable, logLevel: 'error' })

  mkdirSync(dirname(output), { recursive: true })
  const raw = `${output}.frames.mp4`
  const { cancel, cancelSignal } = r.makeCancelSignal()
  const onAbort = () => cancel()
  opts.signal?.addEventListener('abort', onAbort)
  try {
    await r.renderMedia({
      composition,
      serveUrl: opts.bundleDir,
      codec: 'h264',
      pixelFormat: 'yuv420p',
      crf: 16,
      outputLocation: raw,
      inputProps,
      browserExecutable,
      concurrency: Math.max(1, Math.min(2, opts.concurrency ?? 2)),
      cancelSignal,
      logLevel: 'error',
      onProgress: ({ progress }) => opts.onProgress?.({ stage: 'frames', fraction: progress })
    })
    const total = composition.durationInFrames / composition.fps
    const out = await finalize(raw, output, {
      signal: opts.signal,
      bin: opts.ffmpegBin,
      onProgress: (s) => opts.onProgress?.({ stage: 'encode', fraction: Math.min(1, s / total) })
    })
    return { ...out, sizeBytes: statSync(output).size }
  } finally {
    opts.signal?.removeEventListener('abort', onAbort)
    rmSync(raw, { force: true })
  }
}
