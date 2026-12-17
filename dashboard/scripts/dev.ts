// Local dev server: serves public/ and sends /api/* to the same handler Vercel runs.
// Run with: DATABASE_URL=postgres://... SYNC_TOKEN=... npm run dev  (then open http://localhost:3300)
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/app.js'
import { createPgStore } from '../src/store-pg.js'

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL
if (!url) {
  console.error('Set DATABASE_URL to a Postgres database first.')
  process.exit(1)
}
const app = createApp({ store: createPgStore(url), syncToken: process.env.SYNC_TOKEN, secureCookies: false })
const root = fileURLToPath(new URL('../public/', import.meta.url))
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
const port = Number(process.env.PORT ?? 3300)

createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', `http://localhost:${port}`)
  try {
    if (u.pathname.startsWith('/api/')) {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
      const r = await app(
        new Request(u, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks) })
      )
      res.writeHead(r.status, Object.fromEntries(r.headers))
      res.end(Buffer.from(await r.arrayBuffer()))
      return
    }
    const rel = normalize(u.pathname === '/' ? 'index.html' : u.pathname.slice(1))
    if (rel.startsWith('..')) throw new Error('bad path')
    const body = await readFile(join(root, rel))
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not found')
  }
}).listen(port, () => console.log(`Dashboard on http://localhost:${port}`))
