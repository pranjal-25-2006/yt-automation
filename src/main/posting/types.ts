import type { PostMetric, ProviderId } from '@shared/posting'

/** A provider error the person can act on. retryable means trying again later may work. */
export class PostingError extends Error {
  constructor(message: string, readonly retryable = false, readonly reconnect = false) {
    super(message)
    this.name = 'PostingError'
  }
}

export interface ProviderCredential {
  /** The client's own key or token, read from the keychain just before the call. */
  token: string
  /** Buffer organization id, when the connection has one. */
  orgId?: string | null
}

export interface ConnectResult {
  /** Short name shown for the connection, for example the Buffer organization name. */
  label: string
  orgId: string | null
}

export interface ProviderChannel {
  /** The provider's id for this channel: Buffer channel id, Zernio account id, Instagram or Page id. */
  channelId: string
  platform: string
  handle: string | null
  displayName: string | null
  /** False when the provider says the channel needs reconnecting there. */
  usable: boolean
}

export interface ScheduleRequest {
  /** Stable id, used as the idempotency key so a retry never makes a second post. */
  postId: string
  filePath: string
  fileName: string
  sizeBytes: number
  /** Caption with hashtags, exactly as it will appear. */
  text: string
  /** When to post, ISO UTC. */
  scheduledAt: string
  timezone: string
  channel: { channelId: string; platform: string; handle: string | null }
  /** Display details for the manual export file. */
  meta?: { client: string; title: string; videoVersion: number; destination: string }
  signal?: AbortSignal
}

export interface ScheduleResult {
  providerPostId: string | null
  /** 'scheduled' when the provider holds it for later, 'published' when it went out now. */
  status: 'scheduled' | 'published'
  providerStatus: string | null
  publishedUrl?: string | null
  exportPath?: string | null
}

export interface PostStatusResult {
  status: 'scheduled' | 'published' | 'failed' | 'cancelled'
  providerStatus: string | null
  publishedUrl: string | null
  publishedAt: string | null
  error: string | null
}

export interface MetricsResult {
  metrics: PostMetric[]
  updatedAt: string | null
}

export interface PostRef {
  providerPostId: string
  channelId: string
  platform: string
}

/**
 * The one interface every posting route implements (spec 3.5).
 * schedulesAhead is false for Meta direct publishing: Meta has no documented way to hold a Reel
 * for later, so the app publishes it itself at the time, while the app is open.
 */
export interface PostingProvider {
  readonly id: ProviderId
  readonly schedulesAhead: boolean
  connect(cred: ProviderCredential): Promise<ConnectResult>
  listChannels(cred: ProviderCredential): Promise<ProviderChannel[]>
  schedulePost(cred: ProviderCredential, req: ScheduleRequest): Promise<ScheduleResult>
  getPostStatus(cred: ProviderCredential, ref: PostRef): Promise<PostStatusResult>
  getPostMetrics(cred: ProviderCredential, ref: PostRef): Promise<MetricsResult | null>
  /** Removes a scheduled post at the provider. Missing when the provider's API has no documented way. */
  cancelPost?(cred: ProviderCredential, ref: PostRef): Promise<void>
}

/** Turns a provider status string into ours without assuming the provider's exact spelling. */
export function mapStatus(raw: string | null | undefined): PostStatusResult['status'] {
  const s = (raw ?? '').toLowerCase()
  if (/(sent|published|posted|success)/.test(s)) return 'published'
  if (/(error|fail|expired|rejected)/.test(s)) return 'failed'
  if (/(cancel|deleted)/.test(s)) return 'cancelled'
  return 'scheduled'
}
