import { fork } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AnimationRenderInput } from '@shared/animation'
import { finalize, type ProbeResult } from '../video/ffmpeg'
import { ensureRenderBrowser, type RenderEngineOptions, type RenderProgress } from '../video/render'
import type { WorkerJob, WorkerMessage } from './worker'

export interface AnimationEngineOptions extends RenderEngineOptions {
  /** resources/animation-bundle: the locked-down page that runs animation code. */
  animationBundleDir: string
  /** out/main/animation-worker.js */
  workerScript: string
  /** Longest a render may take before the worker is stopped. */
  timeoutMs?: number
}

export function animationBundleReady(dir: string): boolean {
  return existsSync(join(dir, 'index.html'))
}

/**
 * Renders compiled animation code to the phone-safe MP4. Frames are captured by a separate worker
 * process with no outside network; ffmpeg then encodes the final file here.
 */
export async function renderAnimation(
  input: AnimationRenderInput,
  output: string,
  opts: AnimationEngineOptions & { signal?: AbortSignal; onProgress?: (p: RenderProgress) => void }
): Promise<ProbeResult & { sizeBytes: number }> {
  if (!animationBundleReady(opts.animationBundleDir)) throw new Error('The animation page is missing from this install. Reinstall the app.')
  if (!existsSync(opts.workerScript)) throw new Error('The animation worker is missing from this install. Reinstall the app.')
  // The browser download happens here, before the worker (which has no network) starts.
  await ensureRenderBrowser(opts, opts.onProgress)
  const renderDir = dirname(output)
  mkdirSync(renderDir, { recursive: true })
  mkdirSync(opts.toolsDir, { recursive: true })
  const raw = `${output}.frames.mp4`
  try {
    await new Promise<void>((resolve, reject) => {
      const child = fork(opts.workerScript, [], {
        cwd: opts.toolsDir,
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          YTA_ANIMATION_WORKER: '1',
          PATH: process.env.PATH ?? '',
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          ...(process.env.TEMP ? { TEMP: process.env.TEMP, TMP: process.env.TMP ?? process.env.TEMP } : {})
        },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        execPath: process.execPath,
        serialization: 'advanced'
      })
      let settled = false
      let stderr = ''
      child.stderr?.on('data', (b) => (stderr = (stderr + String(b)).slice(-2000)))
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
        if (child.exitCode === null) child.kill()
        if (err) reject(err)
        else resolve()
      }
      const onAbort = () => finish(new Error('Render cancelled'))
      opts.signal?.addEventListener('abort', onAbort)
      const timer = setTimeout(() => finish(new Error('The animation took too long to render and was stopped')), opts.timeoutMs ?? 15 * 60_000)
      child.on('message', (m: WorkerMessage) => {
        if (m.type === 'progress') opts.onProgress?.({ stage: 'frames', fraction: m.fraction })
        else if (m.type === 'done') finish()
        else if (m.type === 'error') finish(new Error(m.message))
      })
      child.on('error', (e) => finish(e))
      child.on('exit', (code) => finish(new Error(`The render worker stopped (code ${code}). ${stderr.trim().split('\n').pop() ?? ''}`.trim())))
      const job: WorkerJob = {
        input,
        bundleDir: opts.animationBundleDir,
        output: raw,
        renderDir,
        browserExecutable: opts.browserExecutable ?? null,
        concurrency: opts.concurrency ?? 2
      }
      child.send(job)
    })
    const total = input.durationInFrames / input.fps
    const out = await finalize(raw, output, {
      signal: opts.signal,
      bin: opts.ffmpegBin,
      onProgress: (s) => opts.onProgress?.({ stage: 'encode', fraction: Math.min(1, s / total) })
    })
    return { ...out, sizeBytes: statSync(output).size }
  } finally {
    rmSync(raw, { force: true })
  }
}
