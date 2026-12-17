// Pre-bundles the Remotion video templates (src/templates) into resources/remotion-bundle,
// so the packaged app renders without webpack at run time. Run: npm run bundle:templates
import { bundle } from '@remotion/bundler'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = process.argv[2] ? resolve(process.argv[2]) : join(root, 'resources', 'remotion-bundle')
mkdirSync(dirname(out), { recursive: true })
const tmp = `${out}.tmp-${Date.now()}`

const started = Date.now()
const dir = await bundle({
  entryPoint: join(root, 'src', 'templates', 'index.ts'),
  outDir: tmp,
  enableCaching: false,
  onProgress: (p) => {
    if (p % 25 === 0) process.stdout.write(`bundling ${p}%\n`)
  }
})
// Swap in the new bundle (only the generated bundle folder is replaced).
if (existsSync(join(out, 'yta-bundle.json'))) rmSync(out, { recursive: true, force: true })
renameSync(dir, out)
writeFileSync(join(out, 'yta-bundle.json'), JSON.stringify({ builtAt: new Date().toISOString() }, null, 2))
console.log(`Templates bundled to ${out} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
