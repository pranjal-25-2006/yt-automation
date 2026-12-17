import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { sep } from 'node:path'

/**
 * ffmpeg from ffmpeg-static. In a packaged app the binary sits in app.asar.unpacked, because
 * a file inside the asar archive cannot be executed. YTA_FFMPEG overrides it for tests.
 */
export function ffmpegPath(): string {
  if (process.env.YTA_FFMPEG) return process.env.YTA_FFMPEG
  const req = createRequire(__filename)
  const p = req('ffmpeg-static') as string | null
  if (!p) throw new Error('ffmpeg is not available for this system')
  return p.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
}

export interface RunResult {
  code: number
  stderr: string
}

/** Runs ffmpeg with an argument list (never a shell string). Rejects on a non-zero exit. */
export function runFfmpeg(args: string[], opts: { signal?: AbortSignal; onProgress?: (seconds: number) => void; bin?: string } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.bin ?? ffmpegPath(), ['-hide_banner', ...args], { windowsHide: true, signal: opts.signal })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString()
      stderr = (stderr + s).slice(-20000)
      if (opts.onProgress) {
        const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s)
        if (m) opts.onProgress(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]))
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve({ code, stderr })
      else reject(new Error(`ffmpeg failed (${code}): ${stderr.split('\n').filter(Boolean).slice(-3).join(' | ')}`))
    })
  })
}

export interface ProbeResult {
  durationS: number | null
  width: number | null
  height: number | null
  hasVideo: boolean
  hasAudio: boolean
  videoCodec: string | null
  pixFmt: string | null
  audioCodec: string | null
}

/** Parses what `ffmpeg -i` prints about a file. Kept separate so tests can feed it text. */
export function parseProbe(text: string): ProbeResult {
  const r: ProbeResult = { durationS: null, width: null, height: null, hasVideo: false, hasAudio: false, videoCodec: null, pixFmt: null, audioCodec: null }
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  if (d) r.durationS = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])
  for (const line of text.split('\n')) {
    const v = /Stream #\S+.*Video:\s*([a-z0-9_]+)[^,]*,\s*([a-z0-9_]+)?[^,]*(?:\([^)]*\))?.*?\b(\d{2,5})x(\d{2,5})\b/i.exec(line)
    if (v && !r.hasVideo && !/attached pic/.test(line)) {
      r.hasVideo = true
      r.videoCodec = v[1]
      r.pixFmt = /\b(yuvj?4\d\dp\d*(?:le|be)?|rgba?|gray|bgra|pal8|nv12)\b/.exec(line)?.[1] ?? null
      r.width = Number(v[3])
      r.height = Number(v[4])
    }
    const a = /Stream #\S+.*Audio:\s*([a-z0-9_]+)/i.exec(line)
    if (a && !r.hasAudio) {
      r.hasAudio = true
      r.audioCodec = a[1]
    }
  }
  return r
}

/** Reads duration, size and streams of a media file. */
export async function probe(file: string, bin?: string): Promise<ProbeResult> {
  // `ffmpeg -i file` with no output exits 1 but prints the stream details we need.
  const text = await new Promise<string>((resolve, reject) => {
    const child = spawn(bin ?? ffmpegPath(), ['-hide_banner', '-i', file], { windowsHide: true })
    let err = ''
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.on('error', reject)
    child.on('close', () => resolve(err))
  })
  if (/No such file|Invalid data found/i.test(text)) throw new Error('This file could not be read as media')
  return parseProbe(text)
}

/**
 * True when the MP4 index (moov) comes before the media data (mdat), so phones and Instagram
 * can start playing before the whole file downloads ("+faststart").
 */
export function isFaststart(file: string): boolean {
  const fd = openSync(file, 'r')
  try {
    const size = statSync(file).size
    let pos = 0
    const head = Buffer.alloc(16)
    while (pos + 8 <= size) {
      readSync(fd, head, 0, 16, pos)
      let len = head.readUInt32BE(0)
      const type = head.toString('latin1', 4, 8)
      if (type === 'moov') return true
      if (type === 'mdat') return false
      if (len === 1) len = Number(head.readBigUInt64BE(8))
      else if (len === 0) return false
      if (len < 8) return false
      pos += len
    }
    return false
  } finally {
    closeSync(fd)
  }
}

/** Arguments for the final phone-safe encode: H.264 High, yuv420p, AAC 48 kHz, +faststart. */
export function finalizeArgs(input: string, output: string, hasAudio: boolean): string[] {
  const args = ['-y', '-i', input]
  if (!hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
  args.push('-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0')
  args.push(
    '-c:v', 'libx264', '-profile:v', 'high', '-level:v', '4.1', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
    '-r', '30', '-g', '60', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart'
  )
  if (!hasAudio) args.push('-shortest')
  args.push(output)
  return args
}

/** Re-encodes a render into the final phone-safe MP4 and checks the result. */
export async function finalize(input: string, output: string, opts: { signal?: AbortSignal; onProgress?: (s: number) => void; bin?: string } = {}): Promise<ProbeResult> {
  const src = await probe(input, opts.bin)
  await runFfmpeg(finalizeArgs(input, output, src.hasAudio), opts)
  const out = await probe(output, opts.bin)
  if (!existsSync(output) || !out.hasVideo || !out.hasAudio) throw new Error('The export is missing its video or sound track')
  if (out.pixFmt !== 'yuv420p') throw new Error(`The export came out as ${out.pixFmt}, not yuv420p`)
  if (!isFaststart(output)) throw new Error('The export is not set up for quick start on phones')
  return out
}

/** 16 kHz mono WAV, the format whisper.cpp reads. */
export function extractWav(input: string, output: string, opts: { signal?: AbortSignal; bin?: string } = {}): Promise<RunResult> {
  return runFfmpeg(['-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output], opts)
}

/** ffmpeg's version number (e.g. 7.0.2), or null when ffmpeg cannot run. */
export async function ffmpegVersion(bin?: string): Promise<string | null> {
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const child = spawn(bin ?? ffmpegPath(), ['-version'], { windowsHide: true })
      let out = ''
      child.stdout.on('data', (d: Buffer) => (out += d.toString()))
      child.on('error', reject)
      child.on('close', () => resolve(out))
    })
    const first = text.split('\n')[0]?.trim() ?? ''
    const m = /ffmpeg version (\S+)/.exec(first)
    return m ? m[1].replace(/-static$/, '') : first || null
  } catch {
    return null
  }
}
