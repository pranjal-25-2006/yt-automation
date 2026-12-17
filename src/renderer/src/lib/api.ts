import type { Result } from '@shared/ipc'

export const api = window.api

/** Unwraps a Result, throwing its message so components can show it. */
export async function unwrap<T>(p: Promise<Result<T>>): Promise<T> {
  const r = await p
  if (!r.ok) throw new Error(r.error)
  return r.data
}
