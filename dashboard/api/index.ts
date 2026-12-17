import { createApp } from '../src/app.js'
import { createPgStore } from '../src/store-pg.js'

// Vercel Function (Node.js runtime, Web Request/Response). vercel.json sends every /api/* path
// here with the rest of the path in ?route=.
const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL
const store = url ? createPgStore(url) : null
const app = store ? createApp({ store, syncToken: process.env.SYNC_TOKEN }) : null

async function handle(request: Request): Promise<Response> {
  if (!app) {
    return new Response(JSON.stringify({ error: 'DATABASE_URL is not set. Add a Postgres database (for example Neon) to this Vercel project.' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    })
  }
  return app(request)
}

export const GET = handle
export const POST = handle
