const pad = (n: number) => String(n).padStart(2, '0')

/** Today's date on this laptop as YYYY-MM-DD. */
export const today = () => toDay(new Date())
export const toDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** "18 Dec" or "18 Dec 2027" when not this year. */
export function shortDate(day: string): string {
  const d = new Date(`${day}T00:00:00`)
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString('en-IN', opts)
}

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

export const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** Overdue, today, or upcoming, for colouring due dates. */
export function dueTone(day?: string): '' | 'overdue' | 'today' {
  if (!day) return ''
  const t = today()
  return day < t ? 'overdue' : day === t ? 'today' : ''
}

/** Turns "" into undefined so optional fields validate. */
export const blank = (s: string) => (s.trim() === '' ? undefined : s.trim())
export const splitList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
