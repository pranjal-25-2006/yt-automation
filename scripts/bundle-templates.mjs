// Pre-bundles the Remotion video templates (src/templates) into resources/remotion-bundle and the
// custom animation runner (src/animation-runner) into resources/animation-bundle, so the packaged
// app renders without webpack at run time. Run: npm run bundle:templates [templatesOut] [animationOut]
import { bundle } from '@remotion/bundler'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The animation page runs code Claude wrote, so it gets a strict policy: scripts only from the bundle
 * (plus the inline config scripts Remotion writes, by hash), no network of any kind, images only
 * from data URLs, no frames, forms or plugins. 'unsafe-eval' is there for one call: turning the
 * checked, compiled animation into a component (src/animation-runner/load.ts).
 */
export function lockDown(html) {
  const hashes = []
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    if (m[1].trim()) hashes.push(`'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`)
  }
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'unsafe-eval' ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src data: blob:",
    "media-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; ')
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`
  if (!/<head[^>]*>/.test(html)) throw new Error('No <head> in the bundle page')
  return html.replace(/<head[^>]*>/, (h) => `${h}${meta}`)
}

async function build(entry, out, label, after) {
  mkdirSync(dirname(out), { recursive: true })
  const tmp = `${out}.tmp-${Date.now()}`
  const started = Date.now()
  const dir = await bundle({
    entryPoint: entry,
    outDir: tmp,
    enableCaching: false,
    onProgress: (p) => {
      if (p % 25 === 0) process.stdout.write(`${label}: bundling ${p}%\n`)
    }
  })
  if (after) after(dir)
  // Swap in the new bundle (only a generated bundle folder is replaced).
  if (existsSync(join(out, 'yta-bundle.json'))) rmSync(out, { recursive: true, force: true })
  renameSync(dir, out)
  writeFileSync(join(out, 'yta-bundle.json'), JSON.stringify({ builtAt: new Date().toISOString() }, null, 2))
  console.log(`${label} bundled to ${out} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const templatesOut = process.argv[2] ? resolve(process.argv[2]) : join(root, 'resources', 'remotion-bundle')
  const animationOut = process.argv[3] ? resolve(process.argv[3]) : join(root, 'resources', 'animation-bundle')
  await build(join(root, 'src', 'templates', 'index.ts'), templatesOut, 'Templates')
  await build(join(root, 'src', 'animation-runner', 'index.ts'), animationOut, 'Animation runner', (dir) => {
    const page = join(dir, 'index.html')
    writeFileSync(page, lockDown(readFileSync(page, 'utf8')))
  })
}
