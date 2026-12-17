import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { put } from '@vercel/blob'

/**
 * Uploads a rendered video to Vercel Blob so the client can preview it on the dashboard. The
 * address gets a random suffix, so it can't be guessed, but anyone who has it can watch the video.
 */
export async function blobUploader(videoId: string, filePath: string, token: string): Promise<string> {
  const size = (await stat(filePath)).size
  if (size > 200 * 1024 * 1024) throw new Error('The video is over 200 MB, too big to preview on the dashboard.')
  const r = await put(`previews/${videoId}.mp4`, createReadStream(filePath), {
    access: 'public',
    token,
    contentType: 'video/mp4',
    addRandomSuffix: true,
    multipart: size > 20 * 1024 * 1024
  })
  return r.url
}
