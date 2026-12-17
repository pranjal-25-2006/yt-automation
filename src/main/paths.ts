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
  /** Downloaded engines: the render browser and whisper.cpp with its models. */
  tools: string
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
    logFile: join(root, 'logs', 'app.log'),
    tools: join(root, 'tools')
  }
  for (const dir of [p.root, p.media, p.renders, p.exports, p.logs, p.tools]) mkdirSync(dir, { recursive: true })
  return p
}
