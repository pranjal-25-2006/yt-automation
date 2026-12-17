import type Database from 'better-sqlite3'
import { settingsPatchSchema, settingsSchema, type Settings, type SettingsPatch } from '@shared/schemas'
import { nowIso } from '../connection'

/**
 * Settings are stored one key per row as JSON. Unknown keys are ignored and
 * missing keys fall back to schema defaults. Secrets never pass through here.
 */
export function createSettingsRepo(db: Database.Database) {
  const all = db.prepare<[], { key: string; value: string }>('SELECT key, value FROM settings')
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  const known = new Set(Object.keys(settingsSchema.shape))

  return {
    get(): Settings {
      const raw: Record<string, unknown> = {}
      for (const { key, value } of all.all()) {
        if (!known.has(key)) continue
        try {
          raw[key] = JSON.parse(value)
        } catch {
          /* corrupt value: fall back to default */
        }
      }
      const parsed = settingsSchema.safeParse(raw)
      if (parsed.success) return parsed.data
      // Drop invalid fields one by one rather than losing everything.
      const clean: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(raw)) {
        const field = settingsSchema.shape[k as keyof Settings]
        if (field.safeParse(v).success) clean[k] = v
      }
      return settingsSchema.parse(clean)
    },

    update(patch: SettingsPatch): Settings {
      const p = settingsPatchSchema.parse(patch)
      const ts = nowIso()
      db.transaction(() => {
        for (const [k, v] of Object.entries(p)) {
          if (v !== undefined) upsert.run(k, JSON.stringify(v), ts)
        }
      })()
      return this.get()
    }
  }
}

export type SettingsRepo = ReturnType<typeof createSettingsRepo>
