import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

// Same format as the desktop app writes: scrypt$N$r$p$salt$hash (base64). The app hashes a new
// login's first password on the laptop, so the password itself never reaches this server.
const N = 16384
const R = 8
const P = 1
const KEYLEN = 32

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, KEYLEN, { N, r: R, p: P })
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [n, r, p] = parts.slice(1, 4).map(Number)
  if (!n || !r || !p || n > 1 << 17 || r > 16 || p > 4) return false
  const salt = Buffer.from(parts[4]!, 'base64')
  const want = Buffer.from(parts[5]!, 'base64')
  if (want.length < 16 || want.length > 64) return false
  const got = scryptSync(password, salt, want.length, { N: n, r, p, maxmem: 256 * 1024 * 1024 })
  return timingSafeEqual(got, want)
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')

/** Compares two secrets without leaking where they differ. */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a))
  const y = Buffer.from(sha256(b))
  return timingSafeEqual(x, y)
}
