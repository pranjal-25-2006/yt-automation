import {
  approveScriptsSchema,
  approveWeekSchema,
  type ApproveScriptsInput,
  type ApproveWeekInput,
  type WeekOverview,
  type WeekResult,
  type WeekScript,
  type WeekVideo
} from '@shared/runs'
import type { ContentRepo } from '../db/repos/content'
import type { ScriptsRepo } from '../db/repos/scripts'
import type { VideosRepo } from '../db/repos/videos'
import type { Logger } from '../logger'
import type { PostingService } from './posting'
import type { StyleService } from './styles'

export interface WeekServiceDeps {
  content: ContentRepo
  scripts: ScriptsRepo
  videos: VideosRepo
  posting: Pick<PostingService, 'schedule'>
  styles: Pick<StyleService, 'get' | 'slots'>
  /** Runs fn in one database transaction. */
  transaction: <T>(fn: () => T) => T
  logger: Logger
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * The This week screen: approve a batch of scripts, then approve and schedule a batch of videos
 * into the client's posting slots. Every card still gets its own approval record, the same one a
 * single approval on the board writes, and nothing is scheduled without the confirm click.
 */
export function createWeekService(d: WeekServiceDeps) {
  function suggestion(contentItemId: string) {
    const list = d.scripts.list(contentItemId)
    const s = list.find((x) => x.status === 'approved') ?? list[0]
    return s ? { caption: s.body.caption, hashtags: s.body.hashtags } : { caption: '', hashtags: [] as string[] }
  }

  return {
    overview(clientId: string): WeekOverview {
      const cards = d.content.list({ clientId })
      const scripts: WeekScript[] = []
      const videos: WeekVideo[] = []
      for (const c of cards) {
        if (c.status === 'script_review') {
          const s = d.scripts.list(c.id).find((v) => v.status === 'in_review')
          if (s) {
            scripts.push({
              contentItemId: c.id,
              title: c.title,
              scriptId: s.id,
              version: s.version,
              hook: s.body.hook,
              cta: s.body.cta,
              beats: s.body.beats.length,
              durationS: s.body.durationS,
              caption: s.body.caption
            })
          }
        } else if (c.status === 'video_review') {
          const v = d.videos.inReview(c.id)
          if (v) {
            const sug = suggestion(c.id)
            videos.push({ contentItemId: c.id, title: c.title, videoId: v.id, version: v.version, durationS: v.durationS, caption: sug.caption, hashtags: sug.hashtags })
          }
        }
      }
      return { scripts, videos, slots: d.styles.slots(clientId), destination: d.styles.get(clientId).destination }
    },

    /** Approves each picked script version. One failure doesn't stop the others. */
    approveScripts(input: ApproveScriptsInput): Array<{ scriptId: string; ok: boolean; error: string | null }> {
      const a = approveScriptsSchema.parse(input)
      return a.scriptIds.map((scriptId) => {
        try {
          d.scripts.approve(scriptId, a.approvedBy, 'Approved in the weekly batch')
          return { scriptId, ok: true, error: null }
        } catch (err) {
          return { scriptId, ok: false, error: message(err) }
        }
      })
    },

    /**
     * Approves each picked video, then schedules it in its slot. A card that can't be approved is
     * not scheduled; a card whose scheduling fails stays approved and can be scheduled by hand.
     */
    async approveWeek(input: ApproveWeekInput): Promise<WeekResult[]> {
      const w = approveWeekSchema.parse(input)
      const results: WeekResult[] = []
      for (const it of w.items) {
        const card = d.content.get(it.contentItemId)
        const r: WeekResult = { contentItemId: it.contentItemId, title: card?.title ?? 'Unknown card', approved: false, scheduled: false, error: null }
        results.push(r)
        try {
          if (!card || card.clientId !== w.clientId) throw new Error('This card belongs to another client.')
          if (card.status !== 'video_review') throw new Error('This video is no longer waiting for review.')
          d.transaction(() => {
            const video = d.videos.inReview(card.id)
            if (!video) throw new Error('No video version is waiting for review on this card.')
            d.content.approve({ id: card.id, approvedBy: w.approvedBy, comments: 'Approved in the weekly batch' })
            d.videos.recordDecision(video.id, 'approved', w.approvedBy, 'Approved in the weekly batch')
          })
          r.approved = true
          const sug = suggestion(card.id)
          await d.posting.schedule({
            contentItemId: card.id,
            destination: w.destination,
            date: it.date,
            time: it.time,
            caption: sug.caption,
            hashtags: sug.hashtags,
            approvedBy: w.approvedBy,
            confirm: true
          })
          r.scheduled = true
        } catch (err) {
          r.error = message(err)
          d.logger.warn('weekly approval step failed', it.contentItemId, r.error)
        }
      }
      d.logger.info('weekly approval', w.clientId, `${results.filter((x) => x.scheduled).length}/${results.length} scheduled`)
      return results
    }
  }
}
export type WeekService = ReturnType<typeof createWeekService>
