import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { istLabel, utcToIst, utcToIstOffset } from '@shared/posting'
import { PostingError, type PostingProvider } from './types'

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'post'

/**
 * Manual export: no account, no network. Writes a folder with the MP4, the caption as
 * caption.txt and the time as schedule.txt, for posting by hand or through any other tool.
 */
export function createManualProvider(exportsDir: string): PostingProvider {
  return {
    id: 'manual',
    schedulesAhead: true,
    async connect() {
      return { label: 'Manual export', orgId: null }
    },
    async listChannels() {
      return [{ channelId: 'manual', platform: 'any', handle: null, displayName: 'Export folder', usable: true }]
    },
    async schedulePost(_cred, req) {
      if (!existsSync(req.filePath)) throw new PostingError('The approved video file is missing. Render and approve a new version.')
      const { date, time } = utcToIst(req.scheduledAt)
      const client = slug(req.meta?.client ?? 'client')
      const folder = join(exportsDir, client, `${date}_${time.replace(':', '')}_${slug(req.meta?.title ?? 'post')}_${req.postId.slice(0, 8)}`)
      mkdirSync(folder, { recursive: true })
      copyFileSync(req.filePath, join(folder, `video-v${req.meta?.videoVersion ?? 1}.mp4`))
      writeFileSync(join(folder, 'caption.txt'), `${req.text}\n`, 'utf8')
      writeFileSync(
        join(folder, 'schedule.txt'),
        [
          `Post at: ${istLabel(req.scheduledAt)}`,
          `ISO time: ${utcToIstOffset(req.scheduledAt)}`,
          `UTC: ${req.scheduledAt}`,
          req.meta ? `Client: ${req.meta.client}` : '',
          req.meta ? `Card: ${req.meta.title}` : '',
          req.meta ? `Video version: v${req.meta.videoVersion}` : '',
          req.meta ? `Where: ${req.meta.destination}` : '',
          '',
          'This post was approved in yt automation. Post it by hand, then press "Mark as posted" in the app.'
        ]
          .filter((l, i, a) => l !== '' || a[i - 1] !== '')
          .join('\n') + '\n',
        'utf8'
      )
      return { providerPostId: null, status: 'scheduled', providerStatus: 'exported', exportPath: folder }
    },
    async getPostStatus() {
      return { status: 'scheduled', providerStatus: 'exported', publishedUrl: null, publishedAt: null, error: null }
    },
    async getPostMetrics() {
      return null
    }
  }
}
