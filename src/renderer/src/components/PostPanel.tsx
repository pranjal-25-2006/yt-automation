import { useCallback, useEffect, useState } from 'react'
import type { ContentItem } from '@shared/crm'
import {
  CAPTION_LIMIT,
  POST_STATUS_LABELS,
  PROVIDER_LABELS,
  fullCaption,
  istLabel,
  istToUtc,
  utcToIst,
  type PostMetricsResult,
  type PostRecord,
  type PostingAccount,
  type PostingContext
} from '@shared/posting'
import type { Settings } from '@shared/schemas'
import { api, unwrap } from '../lib/api'
import { ErrorNote, Modal } from './Modal'

interface Props {
  item: ContentItem
  settings: Settings
  onSettings: (s: Settings) => void
  onChanged: () => void
}

const accountName = (a: PostingAccount) =>
  `${PROVIDER_LABELS[a.provider]} · ${a.platform} · ${a.displayName ?? a.handle ?? a.channelId}`

/** Tomorrow at 7 PM IST as the default slot. */
function defaultSlot(): { date: string; time: string } {
  const { date } = utcToIst(new Date(Date.now() + 24 * 3600_000).toISOString())
  return { date, time: '19:00' }
}

const splitTags = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, '').trim())
    .filter(Boolean)

/** The Post section of a card: schedule the approved video, then follow each post. */
export function PostPanel({ item, settings, onSettings, onChanged }: Props) {
  const [ctx, setCtx] = useState<PostingContext | null>(null)
  const [composing, setComposing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    unwrap(api.posting.context(item.id)).then(setCtx, (e) => setError((e as Error).message))
  }, [item.id])
  useEffect(load, [load, item.status])

  const changed = () => {
    load()
    onChanged()
  }

  if (!ctx) return null
  const active = ctx.posts.filter((p) => p.status !== 'cancelled')

  return (
    <section className="stack">
      <h3>Post</h3>
      {ctx.canSchedule && ctx.approvedVideo ? (
        <p className="tiny">
          Ready to schedule video v{ctx.approvedVideo.version}
          {ctx.approvedVideo.fileName ? ` (${ctx.approvedVideo.fileName})` : ''}.
        </p>
      ) : (
        <p className="muted tiny">{ctx.reason}</p>
      )}
      {ctx.canSchedule && (
        <div className="row">
          <button className="btn primary small" onClick={() => setComposing(true)}>
            Schedule post
          </button>
        </div>
      )}
      {active.length > 0 && (
        <ul className="history">
          {active.map((p) => (
            <PostLine key={p.id} post={p} onChanged={changed} onError={setError} />
          ))}
        </ul>
      )}
      <ErrorNote error={error} />
      {composing && (
        <ScheduleDialog
          item={item}
          ctx={ctx}
          settings={settings}
          onSettings={onSettings}
          onClose={() => setComposing(false)}
          onDone={() => {
            setComposing(false)
            changed()
          }}
        />
      )}
    </section>
  )
}

function PostLine({ post, onChanged, onError }: { post: PostRecord; onChanged: () => void; onError: (e: string | null) => void }) {
  const [busy, setBusy] = useState(false)
  const [metrics, setMetrics] = useState<PostMetricsResult | null>(null)
  const [marking, setMarking] = useState(false)
  const [postUrl, setPostUrl] = useState('')

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    onError(null)
    try {
      await fn()
      onChanged()
    } catch (e) {
      onError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const waiting = post.status === 'scheduled'
  const meta = post.provider === 'meta'
  const manual = post.provider === 'manual'

  async function cancel() {
    let deleted = false
    if (post.provider === 'buffer' && post.providerPostId) {
      if (!confirm('The app cannot delete posts in Buffer. Delete it in Buffer first. Have you deleted it there?')) return
      deleted = true
    } else if (!confirm('Cancel this post?')) return
    await run(() => unwrap(api.posting.cancel(post.id, deleted)))
  }

  return (
    <li className={post.status === 'published' ? 'h-approved' : post.status === 'failed' ? 'h-changes_requested' : ''}>
      <b>{POST_STATUS_LABELS[post.status]}</b> · {post.accountLabel}
      <div className="tiny">
        {post.scheduledAt ? istLabel(post.scheduledAt) : ''}
        {post.videoVersion ? ` · video v${post.videoVersion}` : ''}
        {post.scheduledBy ? ` · by ${post.scheduledBy}` : ''}
      </div>
      {waiting && meta && <div className="muted tiny">Meta has no scheduling ahead. Keep the app open at this time and it posts then.</div>}
      {waiting && manual && <div className="muted tiny">Exported. Post it by hand at this time, then mark it as posted.</div>}
      {post.error && <div className="notice err tiny">{post.error}</div>}
      {metrics && (
        <div className="tiny">
          {metrics.available ? metrics.metrics.map((m) => `${m.name}: ${m.value}`).join(' · ') || 'No numbers yet.' : metrics.message}
        </div>
      )}
      {marking && (
        <div className="row wrap">
          <input
            aria-label="Post link"
            placeholder="Post link (optional, https only)"
            value={postUrl}
            onChange={(e) => setPostUrl(e.target.value)}
          />
          <button
            className="btn small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await unwrap(api.posting.markPosted(post.id, postUrl.trim() || null))
                setMarking(false)
              })
            }
          >
            Save as posted
          </button>
          <button className="btn ghost small" disabled={busy} onClick={() => setMarking(false)}>
            Back
          </button>
        </div>
      )}
      <div className="row wrap">
        {!manual && waiting && (
          <button className="btn ghost small" disabled={busy} onClick={() => run(() => unwrap(api.posting.refresh(post.id)))}>
            Check status
          </button>
        )}
        {manual && post.exportPath && (
          <button className="btn ghost small" disabled={busy} onClick={() => run(() => unwrap(api.posting.showExport(post.id)))}>
            Show folder
          </button>
        )}
        {manual && waiting && !marking && (
          <button className="btn ghost small" disabled={busy} onClick={() => setMarking(true)}>
            Mark as posted
          </button>
        )}
        {post.publishedUrl && (
          <button className="btn ghost small" onClick={() => run(() => unwrap(api.posting.openPublished(post.id)))}>
            Open post
          </button>
        )}
        {post.status === 'published' && !manual && (
          <button
            className="btn ghost small"
            disabled={busy}
            onClick={async () => {
              try {
                setMetrics(await unwrap(api.posting.metrics(post.id)))
              } catch (e) {
                onError((e as Error).message)
              }
            }}
          >
            Numbers
          </button>
        )}
        {(waiting || post.status === 'failed') && post.providerStatus !== 'publishing' && (
          <button className="btn ghost small danger" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
    </li>
  )
}

interface DialogProps {
  item: ContentItem
  ctx: PostingContext
  settings: Settings
  onSettings: (s: Settings) => void
  onClose: () => void
  onDone: () => void
}

/**
 * Two steps: fill in the post, then a confirmation that shows exactly what goes out and where.
 * Only the confirm button sends the schedule request.
 */
function ScheduleDialog({ item, ctx, settings, onSettings, onClose, onDone }: DialogProps) {
  const slot = defaultSlot()
  const [destination, setDestination] = useState<string>(ctx.accounts[0]?.id ?? 'manual')
  const [date, setDate] = useState(slot.date)
  const [time, setTime] = useState(slot.time)
  const [caption, setCaption] = useState(ctx.suggestedCaption)
  const [tags, setTags] = useState(ctx.suggestedHashtags.map((t) => `#${t}`).join(' '))
  const [by, setBy] = useState(settings.approverName)
  const [step, setStep] = useState<'edit' | 'confirm'>('edit')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const hashtags = splitTags(tags)
  const text = fullCaption(caption, hashtags)
  const tooLong = text.length > CAPTION_LIMIT
  const account = ctx.accounts.find((a) => a.id === destination)
  const where = account ? accountName(account) : 'Manual export (a folder with the video, caption and time)'
  let whenLabel = ''
  try {
    whenLabel = istLabel(istToUtc(date, time))
  } catch {
    whenLabel = ''
  }

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      await unwrap(
        api.posting.schedule({
          contentItemId: item.id,
          destination: account ? { kind: 'account', accountId: account.id } : { kind: 'manual' },
          date,
          time,
          caption,
          hashtags,
          approvedBy: by,
          confirm: true
        })
      )
      if (by.trim() && by.trim() !== settings.approverName) {
        onSettings(await unwrap(api.settings.update({ approverName: by.trim() })))
      }
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
      setStep('edit')
    }
  }

  return (
    <Modal title={step === 'edit' ? 'Schedule post' : 'Confirm schedule'} onClose={onClose} wide>
      {step === 'edit' ? (
        <div className="stack">
          <p>
            <b>{item.title}</b> <span className="muted">· {item.clientName} · video v{ctx.approvedVideo?.version}</span>
          </p>
          <label className="field">
            <span>Where</span>
            <select value={destination} onChange={(e) => setDestination(e.target.value)} aria-label="Where to post">
              {ctx.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a)}
                </option>
              ))}
              <option value="manual">Manual export</option>
            </select>
          </label>
          {ctx.accounts.length === 0 && (
            <p className="muted tiny">No posting account connected for this client. Connect one on the client's Posting tab, or export a folder.</p>
          )}
          <div className="grid2">
            <label className="field">
              <span>Date (IST)</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
            </label>
            <label className="field">
              <span>Time (IST)</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
            </label>
          </div>
          <label className="field">
            <span>Caption</span>
            <textarea rows={5} value={caption} onChange={(e) => setCaption(e.target.value)} aria-label="Caption" />
          </label>
          <label className="field">
            <span>Hashtags</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} aria-label="Hashtags" placeholder="#saree #handloom" />
          </label>
          <p className={tooLong ? 'notice err tiny' : 'muted tiny'}>
            {text.length} / {CAPTION_LIMIT} characters with hashtags{hashtags.length > 30 ? ' · at most 30 hashtags' : ''}
          </p>
          <label className="field">
            <span>Scheduled by</span>
            <input value={by} onChange={(e) => setBy(e.target.value)} aria-label="Scheduled by" placeholder="Your name" />
          </label>
          <ErrorNote error={error} />
          <div className="row">
            <span className="grow" />
            <button className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" disabled={!by.trim() || tooLong || hashtags.length > 30 || !date || !time} onClick={() => setStep('confirm')}>
              Review
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <p className="muted">Check this once more. Nothing goes out until you press the button below.</p>
          <div className="facts">
            <div>
              <span className="muted tiny">Video</span>
              <div>
                v{ctx.approvedVideo?.version} {ctx.approvedVideo?.fileName ? `· ${ctx.approvedVideo.fileName}` : ''}
              </div>
            </div>
            <div>
              <span className="muted tiny">Where</span>
              <div>{where}</div>
            </div>
            <div>
              <span className="muted tiny">When</span>
              <div>{whenLabel}</div>
            </div>
          </div>
          <div className="pre note-card">{text || '(no caption)'}</div>
          {account?.provider === 'meta' && (
            <div className="notice warn">Meta has no scheduling ahead. The app posts at this time only if it is open then.</div>
          )}
          {account?.provider === 'zernio' && <div className="notice warn">Zernio stores the video at a public link so the networks can fetch it.</div>}
          <ErrorNote error={error} />
          <div className="row">
            <span className="grow" />
            <button className="btn ghost" disabled={busy} onClick={() => setStep('edit')}>
              Back
            </button>
            <button className="btn primary" disabled={busy} onClick={submit}>
              {busy ? 'Scheduling…' : account ? `Schedule on ${PROVIDER_LABELS[account.provider]}` : 'Export folder'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
