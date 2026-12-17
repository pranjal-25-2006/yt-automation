import type Database from 'better-sqlite3'
import { openDatabase } from '../src/main/db/connection'
import { createBriefsRepo } from '../src/main/db/repos/briefs'
import { createCalendarRepo } from '../src/main/db/repos/calendar'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createCompetitorsRepo } from '../src/main/db/repos/competitors'
import { createContentRepo } from '../src/main/db/repos/content'
import { createRefsRepo } from '../src/main/db/repos/refs'
import { createTasksRepo } from '../src/main/db/repos/tasks'
import { createScriptsRepo } from '../src/main/db/repos/scripts'
import { createSettingsRepo } from '../src/main/db/repos/settings'
import { createUsageRepo } from '../src/main/db/repos/usage'
import { createClaudeService } from '../src/main/ai/claude'
import { createScriptService } from '../src/main/services/scripts'
import { createLogger } from '../src/main/logger'

export const memDb = () => openDatabase(':memory:')

export function repos(db: Database.Database) {
  return {
    clients: createClientsRepo(db),
    briefs: createBriefsRepo(db),
    refs: createRefsRepo(db),
    competitors: createCompetitorsRepo(db),
    content: createContentRepo(db),
    tasks: createTasksRepo(db),
    calendar: createCalendarRepo(db),
    scripts: createScriptsRepo(db),
    usage: createUsageRepo(db),
    settings: createSettingsRepo(db)
  }
}

/** Claude + script service wired to a fake fetch. No request leaves the machine. */
export function aiStack(db: Database.Database, opts: { fetch?: typeof fetch; key?: string | null; now?: () => Date } = {}) {
  const r = repos(db)
  const claude = createClaudeService({
    usage: r.usage,
    clients: r.clients,
    settings: r.settings,
    getKey: () => (opts.key === undefined ? 'sk-ant-test-key-000000' : opts.key),
    logger: createLogger(),
    fetch: opts.fetch ?? (async () => { throw new Error('network disabled in tests') }),
    now: opts.now
  })
  const scriptService = createScriptService({ claude, scripts: r.scripts, content: r.content, clients: r.clients, briefs: r.briefs })
  return { ...r, claude, scriptService }
}

/** The Phase 2 IpcDeps, with fakes for the dialog and shell. */
export function crmDeps(db: Database.Database, mediaDir: string) {
  const opened: string[] = []
  const toPick: string[] = []
  const r = repos(db)
  const ai = aiStack(db, { key: null })
  return {
    opened,
    toPick,
    deps: {
      briefs: r.briefs,
      refs: r.refs,
      competitors: r.competitors,
      content: r.content,
      tasks: r.tasks,
      calendar: r.calendar,
      mediaDir,
      pickFiles: async () => toPick.splice(0),
      openPath: async (p: string) => void opened.push(`path:${p}`),
      openUrl: async (u: string) => void opened.push(`url:${u}`),
      scripts: ai.scripts,
      scriptService: ai.scriptService,
      usage: ai.usage
    }
  }
}
