import type Database from 'better-sqlite3'
import { openDatabase } from '../src/main/db/connection'
import { createBriefsRepo } from '../src/main/db/repos/briefs'
import { createCalendarRepo } from '../src/main/db/repos/calendar'
import { createClientsRepo } from '../src/main/db/repos/clients'
import { createCompetitorsRepo } from '../src/main/db/repos/competitors'
import { createContentRepo } from '../src/main/db/repos/content'
import { createRefsRepo } from '../src/main/db/repos/refs'
import { createTasksRepo } from '../src/main/db/repos/tasks'

export const memDb = () => openDatabase(':memory:')

export function repos(db: Database.Database) {
  return {
    clients: createClientsRepo(db),
    briefs: createBriefsRepo(db),
    refs: createRefsRepo(db),
    competitors: createCompetitorsRepo(db),
    content: createContentRepo(db),
    tasks: createTasksRepo(db),
    calendar: createCalendarRepo(db)
  }
}

/** The Phase 2 IpcDeps, with fakes for the dialog and shell. */
export function crmDeps(db: Database.Database, mediaDir: string) {
  const opened: string[] = []
  const toPick: string[] = []
  const r = repos(db)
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
      openUrl: async (u: string) => void opened.push(`url:${u}`)
    }
  }
}
