/**
 * Render worker for custom animations. Runs as its own process (Electron as plain Node), never in
 * the app. It opens the locked-down animation page in the headless browser, captures the frames
 * into one file in the card's render folder, and exits.
 *
 * Before anything else it switches off outside network for this process: only connections to
 * this computer (the page server and the browser's control channel) are allowed. The page itself
 * already has no network by its Content-Security-Policy.
 */
import net from 'node:net'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { AnimationRenderInput } from '@shared/animation'

export interface WorkerJob {
  input: AnimationRenderInput
  bundleDir: string
  /** Where the raw frames file goes. Must be inside renderDir. */
  output: string
  renderDir: string
  browserExecutable: string | null
  concurrency: number
}

export type WorkerMessage = { type: 'progress'; fraction: number } | { type: 'done' } | { type: 'error'; message: string }

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/i

export function isLoopback(host: string | undefined | null): boolean {
  return !host || LOOPBACK.test(host.replace(/^\[|\]$/g, ''))
}

/** Refuses every TCP connection that leaves this computer. Pipes and local sockets still work. */
export function blockOutsideNetwork(): void {
  const original = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0] as unknown
    const opts = Array.isArray(first) ? (first[0] as Record<string, unknown>) : first
    let host: string | undefined
    if (opts && typeof opts === 'object') {
      if ((opts as { path?: string }).path) return original.apply(this, args as never)
      host = (opts as { host?: string }).host
    } else if (typeof args[1] === 'string') host = args[1]
    if (!isLoopback(host)) {
      process.nextTick(() => this.destroy(new Error(`Network is switched off while rendering an animation (${host})`)))
      return this
    }
    return original.apply(this, args as never)
  } as typeof original
}

const send = (m: WorkerMessage) => process.send?.(m)

export function insideFolder(folder: string, file: string): boolean {
  const rel = relative(resolve(folder), resolve(file))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

async function run(job: WorkerJob): Promise<void> {
  if (!insideFolder(job.renderDir, job.output) || resolve(dirname(job.output)) !== resolve(job.renderDir)) {
    throw new Error('The render file must go in the card\'s render folder')
  }
  const r = await import('@remotion/renderer')
  const inputProps = job.input as unknown as Record<string, unknown>
  const browserExecutable = job.browserExecutable
  const composition = await r.selectComposition({ serveUrl: job.bundleDir, id: 'custom', inputProps, browserExecutable, logLevel: 'error' })
  await r.renderMedia({
    composition,
    serveUrl: job.bundleDir,
    codec: 'h264',
    pixelFormat: 'yuv420p',
    crf: 16,
    outputLocation: job.output,
    inputProps,
    browserExecutable,
    concurrency: Math.max(1, Math.min(2, job.concurrency)),
    logLevel: 'error',
    // The page can't reach anything anyway; this stops it waiting on assets that never come.
    timeoutInMilliseconds: 60_000,
    onProgress: ({ progress }) => send({ type: 'progress', fraction: progress })
  })
}

// Started as a worker: wait for one job, do it, report, exit.
if (process.send && process.env.YTA_ANIMATION_WORKER === '1') {
  blockOutsideNetwork()
  process.once('message', (job: WorkerJob) => {
    run(job)
      .then(() => send({ type: 'done' }))
      .catch((err: unknown) => send({ type: 'error', message: err instanceof Error ? err.message : String(err) }))
      .finally(() => setTimeout(() => process.exit(0), 50))
  })
}
