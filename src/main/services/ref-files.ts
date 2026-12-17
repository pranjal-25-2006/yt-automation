import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { basename, join, relative, resolve, isAbsolute } from 'node:path'

export const MAX_REF_BYTES = 500 * 1024 * 1024

/** True when target is inside dir (after resolving ../ and the like). */
export function isInside(dir: string, target: string): boolean {
  const rel = relative(resolve(dir), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

const safeName = (name: string) =>
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file'

/**
 * Copies a file the user picked into the app's media folder, so the reference keeps working
 * if the original moves. Returns the stored path.
 */
export function storeRefFile(mediaDir: string, clientId: string, src: string): string {
  const st = statSync(src)
  if (!st.isFile()) throw new Error('Pick a file, not a folder')
  if (st.size > MAX_REF_BYTES) throw new Error('Files over 500 MB are not kept as references')
  const dir = join(mediaDir, clientId, 'refs')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, `${randomUUID()}-${safeName(basename(src))}`)
  copyFileSync(src, dest)
  return dest
}

/** Deletes a stored copy. Refuses anything outside the media folder. */
export function removeStoredFile(mediaDir: string, path: string): void {
  if (!isInside(mediaDir, path)) return
  if (existsSync(path)) rmSync(path, { force: true })
}
