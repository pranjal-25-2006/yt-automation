import { z } from 'zod'

/** A client's login to the client dashboard. The password never lives here. */
export interface DashboardLogin {
  id: string
  clientId: string
  email: string
  name: string
  /** True until the next sync has sent this login's new password to the dashboard. */
  pending: boolean
  createdAt: string
}

export const inviteSchema = z.object({
  clientId: z.string().uuid(),
  email: z.string().trim().toLowerCase().email('Enter an email address').max(254),
  name: z.string().trim().min(1, 'Enter a name').max(120)
})
export type InviteInput = z.input<typeof inviteSchema>

/** Shown once, right after inviting or resetting. */
export interface InviteResult {
  login: DashboardLogin
  tempPassword: string
}

export const BRIEF_STATUSES = ['new', 'started', 'dismissed'] as const
export type ClientBriefStatus = (typeof BRIEF_STATUSES)[number]

export interface ClientBrief {
  id: string
  clientId: string
  byName: string
  prompt: string
  count: number
  status: ClientBriefStatus
  runId: string | null
  createdAt: string
}

export interface ClientDecision {
  draftId: string
  clientId: string
  contentItemId: string
  kind: 'script' | 'video'
  decision: 'approved' | 'changes'
  decidedBy: string
  comment: string | null
  decidedAt: string
  /** What the app did with it, in plain words. */
  outcome: string
}

export interface DashboardStatus {
  configured: boolean
  url: string
  hasToken: boolean
  hasBlobToken: boolean
  lastSyncAt: string | null
  lastError: string | null
  /** Counts from the last good sync. */
  last: { drafts: number; decisions: number; briefs: number } | null
}

/** The sync token the dashboard checks. Same rule as the server: 32 characters or more. */
export const syncTokenSchema = z.string().trim().min(32, 'Use 32 characters or more').max(200).regex(/^\S+$/, 'No spaces')
