/** Where an app update stands. The app never downloads or installs an update until you press. */
export type UpdateStatus = 'off' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  /** The newer version, once one is found. */
  version?: string
  /** 0 to 100 while downloading. */
  percent?: number
  /** Plain words for the Settings screen. */
  message: string
  checkedAt?: string
}

export type CrashKind = 'main' | 'rejection' | 'renderer' | 'renderer-gone' | 'child-gone'

export interface CrashEntry {
  file: string
  kind: CrashKind
  at: string
  /** First line of the report, for the Settings list. */
  summary: string
}

export interface CrashSummary {
  dir: string
  count: number
  latest: CrashEntry | null
}
