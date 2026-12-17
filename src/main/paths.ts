import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export interface AppPaths {
  root: string
  db: string
  media: string
  renders: string
  exports: string
  logs: string
  logFile: string
}

/** All on-disk app data lives under one folder. The database stores paths, not files. */
export function resolvePaths(root: string): AppPaths {
  const p = {
    root,
    db: join(root, 'yt-automation.sqlite'),
    media: join(root, 'media'),
    renders: join(root, 'renders'),
    exports: join(root, 'exports'),
    logs: join(root, 'logs'),
    logFile: join(root, 'logs', 'app.log')
  }
  for (const dir of [p.root, p.media, p.renders, p.exports, p.logs]) mkdirSync(dir, { recursive: true })
  return p
}
