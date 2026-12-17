import { randomBytes } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'
import { isInside } from '../services/ref-files'

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg'
}

export interface MediaServer {
  /** URL that serves one file. Throws for a file outside the allowed folders. */
  urlFor(path: string): string
  port: number
  close(): Promise<void>
}

/**
 * Serves the app's own media and renders to the preview player and the renderer's headless
 * browser, on 127.0.0.1 only. Every URL carries a random per-run token, and only files inside
 * the allowed folders are served. Range requests let video seek.
 */
export async function startMediaServer(allowedDirs: string[]): Promise<MediaServer> {
  const token = randomBytes(24).toString('hex')
  const ids = new Map<string, string>()
  const byPath = new Map<string, string>()

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const deny = (code: number) => {
      res.writeHead(code, { 'Content-Type': 'text/plain' })
      res.end(code === 404 ? 'Not found' : 'Forbidden')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405)
    const m = /^\/([0-9a-f]{48})\/([0-9a-f]{32})(?:\/[^/]*)?$/.exec((req.url ?? '').split('?')[0])
    if (!m || m[1] !== token) return deny(403)
    const file = ids.get(m[2])
    if (!file || !allowedDirs.some((d) => isInside(d, file))) return deny(404)
    let size: number
    try {
      const st = statSync(file)
      if (!st.isFile()) return deny(404)
      size = st.size
    } catch {
      return deny(404)
    }
    const head: Record<string, string | number> = {
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
    const range = req.headers.range
    if (range) {
      const r = /^bytes=(\d*)-(\d*)$/.exec(range)
      let start = r && r[1] ? Number(r[1]) : NaN
      let end = r && r[2] ? Number(r[2]) : size - 1
      if (r && !r[1] && r[2]) {
        start = Math.max(0, size - Number(r[2]))
        end = size - 1
      }
      if (!r || Number.isNaN(start) || start >= size || end < start) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` })
        return void res.end()
      }
      end = Math.min(end, size - 1)
      res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 })
      if (req.method === 'HEAD') return void res.end()
      createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res)
      return
    }
    res.writeHead(200, { ...head, 'Content-Length': size })
    if (req.method === 'HEAD') return void res.end()
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  }

  const server = createServer(handle)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port

  return {
    port,
    urlFor(path: string): string {
      if (!allowedDirs.some((d) => isInside(d, path))) throw new Error('This file is outside the app folders')
      let id = byPath.get(path)
      if (!id) {
        id = randomBytes(16).toString('hex')
        byPath.set(path, id)
        ids.set(id, path)
      }
      // The file name at the end only helps tools that look at extensions.
      return `http://127.0.0.1:${port}/${token}/${id}/file${extname(path).toLowerCase()}`
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
