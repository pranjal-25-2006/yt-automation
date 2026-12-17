import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CaptionWord, WhisperModel } from '@shared/templates'

/**
 * Speech-to-captions on the laptop's CPU with whisper.cpp (no GPU, no upload). The binary and
 * the model are downloaded once into <data>/tools on first use. 'base' (about 140 MB) is the
 * default; 'small' (about 460 MB) is slower but better with Hindi and Hinglish.
 */

// 1.5.5 is the release Remotion ships a ready Windows build for; on macOS and Linux it is built from source.
export const WHISPER_CPP_VERSION = '1.5.5'

export type CaptionLanguage = 'auto' | 'en' | 'hi'

export interface WhisperDeps {
  installWhisperCpp: typeof import('@remotion/install-whisper-cpp').installWhisperCpp
  downloadWhisperModel: typeof import('@remotion/install-whisper-cpp').downloadWhisperModel
  transcribe: typeof import('@remotion/install-whisper-cpp').transcribe
  toCaptions: typeof import('@remotion/install-whisper-cpp').toCaptions
}

export async function loadWhisperDeps(): Promise<WhisperDeps> {
  const m = await import('@remotion/install-whisper-cpp')
  return { installWhisperCpp: m.installWhisperCpp, downloadWhisperModel: m.downloadWhisperModel, transcribe: m.transcribe, toCaptions: m.toCaptions }
}

export function whisperDirs(toolsDir: string) {
  return { bin: process.env.YTA_WHISPER_DIR ?? join(toolsDir, `whisper-cpp-${WHISPER_CPP_VERSION}`), models: join(toolsDir, 'whisper-models') }
}

export function modelFile(toolsDir: string, model: WhisperModel): string {
  return join(whisperDirs(toolsDir).models, `ggml-${model}.bin`)
}

/** Downloads the whisper.cpp program and the model if they are not there yet. */
export async function ensureWhisper(
  toolsDir: string,
  model: WhisperModel,
  deps: WhisperDeps,
  opts: { signal?: AbortSignal; onProgress?: (note: string, fraction: number) => void } = {}
): Promise<void> {
  const dirs = whisperDirs(toolsDir)
  mkdirSync(dirs.models, { recursive: true })
  opts.onProgress?.('Getting the speech engine', 0)
  try {
    await deps.installWhisperCpp({ version: WHISPER_CPP_VERSION, to: dirs.bin, printOutput: false, signal: opts.signal })
  } catch (e) {
    throw friendlyDownloadError(e, 'the speech engine (whisper.cpp)')
  }
  if (!existsSync(modelFile(toolsDir, model))) {
    try {
      await deps.downloadWhisperModel({
        model,
        folder: dirs.models,
        printOutput: false,
        signal: opts.signal,
        onProgress: (downloaded, total) => opts.onProgress?.(`Downloading the ${model} speech model`, total ? downloaded / total : 0)
      })
    } catch (e) {
      throw friendlyDownloadError(e, `the ${model} speech model`)
    }
  }
}

/** Network failures read as plain advice; anything else keeps its own message. */
export function friendlyDownloadError(e: unknown, what: string): Error {
  const msg = e instanceof Error ? `${e.message} ${(e as { cause?: { code?: string } }).cause?.code ?? ''}` : String(e)
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network|socket/i.test(msg)) {
    return new Error(`Couldn't download ${what}. Check the internet connection and try again. It only downloads once.`)
  }
  return e instanceof Error ? e : new Error(msg)
}

/**
 * Turns whisper.cpp output into caption words. Tokens that start without a space are glued to
 * the word before, so "kar" + "ega" becomes one word. Empty and bracketed tokens are dropped.
 */
export function wordsFromCaptions(captions: Array<{ text: string; startMs: number; endMs: number }>): CaptionWord[] {
  const words: CaptionWord[] = []
  for (const c of captions) {
    const raw = c.text
    const text = raw.trim()
    if (!text || /^\[.*\]$/.test(text) || /^\(.*\)$/.test(text)) continue
    const prev = words[words.length - 1]
    if (prev && !/^\s/.test(raw)) {
      prev.text += text
      prev.endMs = Math.max(prev.endMs, Math.round(c.endMs))
      continue
    }
    words.push({ text, startMs: Math.max(0, Math.round(c.startMs)), endMs: Math.max(Math.round(c.startMs), Math.round(c.endMs)) })
  }
  return words
}

/** Transcribes a 16 kHz WAV into word-timed captions. */
export async function transcribeWav(
  toolsDir: string,
  wav: string,
  model: WhisperModel,
  language: CaptionLanguage,
  deps: WhisperDeps,
  opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {}
): Promise<CaptionWord[]> {
  const dirs = whisperDirs(toolsDir)
  const out = await deps.transcribe({
    inputPath: wav,
    whisperPath: dirs.bin,
    whisperCppVersion: WHISPER_CPP_VERSION,
    model,
    modelFolder: dirs.models,
    tokenLevelTimestamps: true,
    language: language === 'auto' ? null : language,
    printOutput: false,
    signal: opts.signal,
    onProgress: opts.onProgress
  })
  const { captions } = deps.toCaptions({ whisperCppOutput: out })
  return wordsFromCaptions(captions)
}
