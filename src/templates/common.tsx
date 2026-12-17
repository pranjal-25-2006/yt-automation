import React from 'react'
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig
} from 'remotion'
import type { AnyTemplateProps, CaptionPreset, CaptionWord, RenderInput, ResolvedAsset, TemplateColors } from '../shared/templates'
import { FPS, captionPages } from '../shared/templates'
export { captionPages }
import { FONT_FAMILY } from './fonts'

/** Sizes scale with the frame width (1080 = 1). Safe areas keep text clear of the phone app's buttons. */
export function useLayout() {
  const { width, height } = useVideoConfig()
  const s = width / 1080
  const ratio = height / width
  const tall = ratio > 1.6
  const safeTop = Math.round(height * (tall ? 0.11 : 0.06))
  const safeBottom = Math.round(height * (tall ? 0.2 : 0.09))
  return { width, height, s, tall, safeTop, safeBottom, pad: Math.round(72 * s) }
}

export const base: React.CSSProperties = { fontFamily: FONT_FAMILY }

export function hexA(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

export function Visual({ asset, startS = 0, style, muted = true }: { asset?: ResolvedAsset; startS?: number; style?: React.CSSProperties; muted?: boolean }) {
  const st: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'cover', ...style }
  if (!asset) return <AbsoluteFill style={{ background: '#2a2a31', ...style }} />
  if (asset.kind === 'video') return <OffthreadVideo src={asset.url} trimBefore={Math.round(startS * FPS)} muted={muted} style={st} />
  return <Img src={asset.url} style={st} />
}

export function Background({ colors, style = 'gradient' }: { colors: TemplateColors; style?: 'gradient' | 'solid' }) {
  const frame = useCurrentFrame()
  if (style === 'solid') return <AbsoluteFill style={{ background: colors.background }} />
  const angle = 160 + Math.sin(frame / 90) * 12
  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(${angle}deg, ${colors.background} 0%, ${hexA(colors.primary, 0.55)} 55%, ${colors.background} 100%)`
      }}
    />
  )
}

export function Pop({ children, delay = 0, style }: { children: React.ReactNode; delay?: number; style?: React.CSSProperties }) {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const p = spring({ frame: frame - delay, fps, config: { damping: 14, stiffness: 140 } })
  return (
    <div style={{ opacity: p, transform: `translateY(${(1 - p) * 40}px) scale(${0.92 + 0.08 * p})`, ...style }}>{children}</div>
  )
}

export function LogoBadge({ asset }: { asset?: ResolvedAsset }) {
  const { s, safeTop, pad } = useLayout()
  if (!asset) return null
  return (
    <Img
      src={asset.url}
      style={{ position: 'absolute', top: safeTop, right: pad, height: 96 * s, maxWidth: 260 * s, objectFit: 'contain' }}
    />
  )
}

export function Soundtrack({ input }: { input: RenderInput }) {
  const p = input.props
  const music = p.music ? input.assets[p.music] : undefined
  const vo = p.voiceover ? input.assets[p.voiceover] : undefined
  return (
    <>
      {music && <Audio src={music.url} volume={vo ? Math.min(p.musicVolume, 0.18) : p.musicVolume} loop />}
      {vo && <Audio src={vo.url} />}
    </>
  )
}

/** Brand-styled captions. offsetMs shifts word times (for trimmed footage). */
export function Captions({ words, preset, colors, offsetMs = 0 }: { words: CaptionWord[]; preset: CaptionPreset; colors: TemplateColors; offsetMs?: number }) {
  const frame = useCurrentFrame()
  const { s, height, safeBottom, pad } = useLayout()
  const ms = (frame / FPS) * 1000 + offsetMs
  const pages = React.useMemo(() => captionPages(words, preset), [words, preset])
  const page = pages.find((p, i) => ms >= p[0].startMs && ms < (pages[i + 1]?.[0].startMs ?? p[p.length - 1].endMs + 400))
  if (!page) return null
  const bottom = safeBottom + Math.round(height * 0.04)
  const wrap: React.CSSProperties = {
    ...base,
    position: 'absolute',
    left: pad,
    right: pad,
    bottom,
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: `${10 * s}px ${16 * s}px`,
    textAlign: 'center'
  }
  if (preset === 'bold-pop') {
    return (
      <div style={wrap}>
        {page.map((w, i) => {
          const active = ms >= w.startMs && ms < w.endMs + 80
          const t = Math.min(1, Math.max(0, (ms - w.startMs) / 120))
          return (
            <span
              key={i}
              style={{
                fontSize: 92 * s,
                fontWeight: 800,
                lineHeight: 1.15,
                color: active ? colors.accent : '#FFFFFF',
                transform: `scale(${active ? 1 + 0.1 * (1 - t) + 0.04 : 1})`,
                textShadow: `0 ${6 * s}px ${18 * s}px rgba(0,0,0,0.75), 0 0 ${3 * s}px rgba(0,0,0,0.9)`,
                WebkitTextStroke: `${3 * s}px rgba(0,0,0,0.85)`,
                paintOrder: 'stroke fill'
              }}
            >
              {w.text}
            </span>
          )
        })}
      </div>
    )
  }
  const text = page.map((w) => w.text).join(' ')
  if (preset === 'boxed') {
    return (
      <div style={wrap}>
        <span
          style={{
            background: colors.primary,
            color: colors.text,
            fontSize: 60 * s,
            fontWeight: 700,
            lineHeight: 1.3,
            padding: `${14 * s}px ${28 * s}px`,
            borderRadius: 18 * s,
            boxShadow: `0 ${8 * s}px ${24 * s}px rgba(0,0,0,0.35)`
          }}
        >
          {text}
        </span>
      </div>
    )
  }
  return (
    <div style={wrap}>
      <span style={{ color: '#FFFFFF', fontSize: 58 * s, fontWeight: 700, lineHeight: 1.3, textShadow: `0 ${4 * s}px ${14 * s}px rgba(0,0,0,0.85)` }}>{text}</span>
    </div>
  )
}

/** Captions from the voiceover, when the template has one and captions are on. */
export function VoiceoverCaptions({ input }: { input: RenderInput }) {
  const p = input.props
  if (!p.captions.on || !p.voiceover) return null
  const words = input.captions[p.voiceover]
  if (!words?.length) return null
  return <Captions words={words} preset={p.captions.preset} colors={p.colors} />
}

export function EndCard({ props, logo }: { props: AnyTemplateProps; logo?: ResolvedAsset }) {
  const frame = useCurrentFrame()
  const { s, pad } = useLayout()
  const c = props.colors
  const fade = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: 'clamp' })
  return (
    <AbsoluteFill style={{ ...base, background: c.primary, opacity: fade, justifyContent: 'center', alignItems: 'center', padding: pad }}>
      {logo && (
        <Pop>
          <Img src={logo.url} style={{ height: 170 * s, maxWidth: 520 * s, objectFit: 'contain', marginBottom: 48 * s }} />
        </Pop>
      )}
      <Pop delay={4} style={{ color: c.text, fontSize: 96 * s, fontWeight: 800, textAlign: 'center', lineHeight: 1.12 }}>
        {props.ctaText}
      </Pop>
      {props.ctaSub && (
        <Pop delay={9} style={{ marginTop: 28 * s, color: c.text, opacity: 0.85, fontSize: 52 * s, fontWeight: 600, textAlign: 'center' }}>
          {props.ctaSub}
        </Pop>
      )}
    </AbsoluteFill>
  )
}

/** Wraps a template body with music, voiceover, logo and the end card. */
export function Frame({ input, bodyFrames, children }: { input: RenderInput; bodyFrames: number; children: React.ReactNode }) {
  const p = input.props
  const logo = p.logo ? input.assets[p.logo] : undefined
  return (
    <AbsoluteFill style={{ ...base, background: p.colors.background, color: p.colors.text, overflow: 'hidden' }}>
      <Sequence durationInFrames={bodyFrames} name="Body">
        {children}
        <LogoBadge asset={logo} />
      </Sequence>
      {p.ctaText && p.endCardS > 0 && (
        <Sequence from={bodyFrames} name="End card">
          <EndCard props={p} logo={logo} />
        </Sequence>
      )}
      <Soundtrack input={input} />
    </AbsoluteFill>
  )
}
