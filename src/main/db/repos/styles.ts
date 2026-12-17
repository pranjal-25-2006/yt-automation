import type Database from 'better-sqlite3'
import { styleDestinationSchema, styleInputSchema, type ClientStyle, type StyleInput } from '@shared/runs'
import type { TemplateId } from '@shared/templates'
import { nowIso } from '../connection'

interface Row {
  client_id: string
  summary: string
  default_template: string | null
  duration_s: number
  post_days: string
  post_times: string
  weekly_prompt: string
  auto_on: number
  plan_day: number
  plan_hour: number
  destination: string | null
  trained_at: string | null
  updated_at: string
}

function json<T>(s: string | null, fallback: T): T {
  if (!s) return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}

const toStyle = (r: Row): ClientStyle => {
  const dest = styleDestinationSchema.safeParse(json(r.destination, null))
  return {
    clientId: r.client_id,
    summary: r.summary,
    defaultTemplate: (r.default_template as TemplateId | null) ?? null,
    durationS: r.duration_s,
    postDays: json<number[]>(r.post_days, []),
    postTimes: json<string[]>(r.post_times, ['19:00']),
    weeklyPrompt: r.weekly_prompt,
    autoOn: r.auto_on === 1,
    planDay: r.plan_day,
    planHour: r.plan_hour,
    destination: dest.success ? dest.data : null,
    trainedAt: r.trained_at,
    updatedAt: r.updated_at
  }
}

/** A client's saved video style. A client with none gets the defaults. */
export function createStylesRepo(db: Database.Database) {
  const getRow = db.prepare<[string], Row>('SELECT * FROM client_styles WHERE client_id = ?')
  return {
    get(clientId: string): ClientStyle {
      const r = getRow.get(clientId)
      if (r) return toStyle(r)
      return { clientId, ...styleInputSchema.parse({}), trainedAt: null, updatedAt: null }
    },
    save(clientId: string, input: StyleInput, opts: { trained?: boolean } = {}): ClientStyle {
      const s = styleInputSchema.parse(input)
      const ts = nowIso()
      const trainedAt = opts.trained ? ts : (getRow.get(clientId)?.trained_at ?? null)
      db.prepare(
        `INSERT INTO client_styles (client_id, summary, default_template, duration_s, post_days, post_times, weekly_prompt,
           auto_on, plan_day, plan_hour, destination, trained_at, updated_at)
         VALUES (@client_id, @summary, @default_template, @duration_s, @post_days, @post_times, @weekly_prompt,
           @auto_on, @plan_day, @plan_hour, @destination, @trained_at, @updated_at)
         ON CONFLICT(client_id) DO UPDATE SET summary=excluded.summary, default_template=excluded.default_template,
           duration_s=excluded.duration_s, post_days=excluded.post_days, post_times=excluded.post_times,
           weekly_prompt=excluded.weekly_prompt, auto_on=excluded.auto_on, plan_day=excluded.plan_day,
           plan_hour=excluded.plan_hour, destination=excluded.destination, trained_at=excluded.trained_at,
           updated_at=excluded.updated_at`
      ).run({
        client_id: clientId,
        summary: s.summary,
        default_template: s.defaultTemplate,
        duration_s: s.durationS,
        post_days: JSON.stringify([...new Set(s.postDays)].sort()),
        post_times: JSON.stringify([...new Set(s.postTimes)].sort()),
        weekly_prompt: s.weeklyPrompt,
        auto_on: s.autoOn ? 1 : 0,
        plan_day: s.planDay,
        plan_hour: s.planHour,
        destination: s.destination ? JSON.stringify(s.destination) : null,
        trained_at: trainedAt,
        updated_at: ts
      })
      return toStyle(getRow.get(clientId)!)
    },
    /** Clients with the weekly auto run switched on. */
    autoOn(): ClientStyle[] {
      return db.prepare<[], Row>('SELECT * FROM client_styles WHERE auto_on = 1').all().map(toStyle)
    }
  }
}
export type StylesRepo = ReturnType<typeof createStylesRepo>
