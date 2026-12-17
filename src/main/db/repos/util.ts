/** Shared helpers for repos. */
export const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v)
export const nul = <T>(v: T | undefined | ''): T | null => (v === undefined || v === '' ? null : (v as T))
export const parseList = (s: string): string[] => {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}
export const cleanList = (xs: string[]) => JSON.stringify(xs.map((x) => x.trim()).filter(Boolean))
