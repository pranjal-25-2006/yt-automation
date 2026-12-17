export type DraftKind = 'script' | 'video'
export type DraftStatus = 'waiting' | 'approved' | 'changes'
export type BriefStatus = 'new' | 'received' | 'started' | 'declined'

export interface DashClient {
  id: string
  name: string
}

export interface DashUser {
  id: string
  clientId: string
  email: string
  name: string
  passwordHash: string
}

/** A script or video waiting for the client's review. The id is the desktop app's version id. */
export interface DraftInput {
  id: string
  clientId: string
  contentItemId: string
  kind: DraftKind
  title: string
  hook: string
  cta: string
  caption: string
  hashtags: string[]
  beats: Array<{ onScreenText: string; voiceover: string }>
  durationS: number | null
  videoUrl: string | null
  /** Planned posting slot in India time, "YYYY-MM-DD HH:MM", if the app picked one. */
  slot: string | null
}

export interface Draft extends DraftInput {
  status: DraftStatus
  decidedBy: string | null
  decidedAt: string | null
  comment: string | null
  updatedAt: string
}

export interface Decision {
  draftId: string
  clientId: string
  contentItemId: string
  kind: DraftKind
  decision: 'approved' | 'changes'
  decidedBy: string
  decidedAt: string
  comment: string | null
}

export interface Brief {
  id: string
  clientId: string
  userName: string
  prompt: string
  count: number
  status: BriefStatus
  note: string | null
  createdAt: string
}

export interface Store {
  init(): Promise<void>
  upsertClients(clients: DashClient[]): Promise<void>
  upsertUser(u: { id: string; clientId: string; email: string; name: string; passwordHash?: string | null }): Promise<void>
  removeUser(id: string): Promise<void>
  userByEmail(email: string): Promise<DashUser | undefined>
  userById(id: string): Promise<DashUser | undefined>
  setPassword(userId: string, hash: string): Promise<void>
  clientName(id: string): Promise<string | undefined>

  createSession(tokenHash: string, userId: string, expiresAt: string): Promise<void>
  sessionUser(tokenHash: string, now: string): Promise<DashUser | undefined>
  deleteSession(tokenHash: string): Promise<void>
  deleteSessionsOf(userId: string): Promise<void>
  recordFailedLogin(email: string, at: string): Promise<void>
  failedLogins(email: string, since: string): Promise<number>
  clearFailedLogins(email: string): Promise<void>

  /** Saves the waiting drafts of these clients; waiting drafts of theirs not in the list are dropped. */
  replaceWaitingDrafts(clientIds: string[], drafts: DraftInput[], now: string): Promise<void>
  listDrafts(clientId: string): Promise<Draft[]>
  decide(draftId: string, clientId: string, by: string, decision: 'approved' | 'changes', comment: string | null, now: string): Promise<Draft | undefined>
  undeliveredDecisions(): Promise<Decision[]>
  markDecisionsDelivered(draftIds: string[]): Promise<void>

  createBrief(b: { id: string; clientId: string; userId: string; userName: string; prompt: string; count: number; createdAt: string }): Promise<Brief>
  listBriefs(clientId: string): Promise<Brief[]>
  newBriefs(): Promise<Brief[]>
  setBriefStatus(id: string, status: BriefStatus, note: string | null): Promise<void>
}
