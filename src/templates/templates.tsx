import React from 'react'
import { AbsoluteFill, Img, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig, Easing } from 'remotion'
import type { RenderInput, TemplateId, TemplateProps } from '../shared/templates'
import { FPS, bodySeconds } from '../shared/templates'
import { Background, Captions, Frame, Pop, Visual, VoiceoverCaptions, base, hexA, useLayout } from './common'

const sec = (s: number) => Math.round(s * FPS)

// ---- 1. Talking head with captions --------------------------------------------------------

function TalkingHead({ input }: { input: RenderInput }) {
  const p = input.props as TemplateProps['talking-head']
  const { s, safeTop, safeBottom, pad, height } = useLayout()
  const frame = useCurrentFrame()
  const footage = input.assets[p.footage]
  const words = input.captions[p.footage] ?? (p.voiceover ? input.captions[p.voiceover] : undefined)
  const offsetMs = input.captions[p.footage] ? p.trimStartS * 1000 : 0
  const titleOut = interpolate(frame, [sec(3), sec(3.4)], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  return (
    <AbsoluteFill>
      <Visual asset={footage} startS={p.trimStartS} muted={false} />
      <AbsoluteFill style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0) 30%, rgba(0,0,0,0) 60%, rgba(0,0,0,0.55) 100%)' }} />
      {p.title && (
        <div style={{ position: 'absolute', top: safeTop, left: pad, right: pad + 200 * s, opacity: titleOut }}>
          <Pop>
            <span
              style={{
                ...base,
                display: 'inline-block',
                background: p.colors.primary,
                color: p.colors.text,
                fontWeight: 800,
                fontSize: 64 * s,
                lineHeight: 1.15,
                padding: `${12 * s}px ${24 * s}px`,
                borderRadius: 14 * s
              }}
            >
              {p.title}
            </span>
          </Pop>
        </div>
      )}
      {p.name && (
        <Sequence from={sec(0.6)} durationInFrames={sec(4)}>
          <div style={{ position: 'absolute', left: pad, bottom: safeBottom + height * 0.17 }}>
            <Pop>
              <div style={{ ...base, borderLeft: `${8 * s}px solid ${p.colors.accent}`, paddingLeft: 20 * s }}>
                <div style={{ color: '#fff', fontWeight: 800, fontSize: 52 * s }}>{p.name}</div>
                {p.role && <div style={{ color: '#fff', opacity: 0.85, fontWeight: 600, fontSize: 36 * s }}>{p.role}</div>}
              </div>
            </Pop>
          </div>
        </Sequence>
      )}
      {p.captions.on && words?.length ? <Captions words={words} preset={p.captions.preset} colors={p.colors} offsetMs={offsetMs} /> : null}
    </AbsoluteFill>
  )
}

// ---- 2. Product showcase ------------------------------------------------------------------

function ProductShowcase({ input }: { input: RenderInput }) {
  const p = input.props as TemplateProps['product-showcase']
  const { s, safeTop, safeBottom, pad, width, height } = useLayout()
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const intro = sec(1.5)
  const per = sec(p.secondsPerImage)
  const cardH = Math.min(width * 1.05, height - safeTop - safeBottom - 360 * s)
  return (
    <AbsoluteFill>
      <Background colors={p.colors} />
      <div style={{ position: 'absolute', top: safeTop, left: pad, right: pad + 200 * s }}>
        <Pop style={{ ...base, color: p.colors.text, fontWeight: 800, fontSize: 84 * s, lineHeight: 1.08 }}>{p.productName}</Pop>
        {p.price && (
          <Pop delay={6}>
            <span
              style={{
                ...base,
                display: 'inline-block',
                marginTop: 16 * s,
                background: p.colors.accent,
                color: '#111',
                fontWeight: 800,
                fontSize: 60 * s,
                padding: `${6 * s}px ${22 * s}px`,
                borderRadius: 999
              }}
            >
              {p.price}
            </span>
          </Pop>
        )}
      </div>
      {p.images.map((id, i) => {
        const from = intro + i * per - (i === 0 ? sec(0.9) : 0)
        const dur = per + (i === 0 ? sec(0.9) : 0)
        return (
          <Sequence key={i} from={from} durationInFrames={dur + sec(0.3)}>
            <ProductImage asset={input.assets[id]} dur={dur} s={s} cardH={cardH} pad={pad} top={safeTop + 300 * s} />
          </Sequence>
        )
      })}
      {p.features.length > 0 && (
        <div style={{ position: 'absolute', left: pad, right: pad, bottom: safeBottom, display: 'flex', flexWrap: 'wrap', gap: 14 * s }}>
          {p.features.map((f, i) => {
            const k = spring({ frame: frame - intro - i * 8, fps, config: { damping: 16 } })
            return (
              <span
                key={i}
                style={{
                  ...base,
                  opacity: k,
                  transform: `translateX(${(1 - k) * -30}px)`,
                  background: hexA('#000000', 0.45),
                  border: `${2 * s}px solid ${hexA(p.colors.text, 0.25)}`,
                  color: p.colors.text,
                  fontSize: 40 * s,
                  fontWeight: 700,
                  padding: `${10 * s}px ${20 * s}px`,
                  borderRadius: 14 * s
                }}
              >
                ✓ {f}
              </span>
            )
          })}
        </div>
      )}
    </AbsoluteFill>
  )
}

function ProductImage({ asset, dur, s, cardH, pad, top }: { asset: RenderInput['assets'][string]; dur: number; s: number; cardH: number; pad: number; top: number }) {
  const frame = useCurrentFrame()
  const inP = interpolate(frame, [0, 9], [0, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const outP = interpolate(frame, [dur, dur + 9], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  const zoom = interpolate(frame, [0, dur], [1.0, 1.08])
  return (
    <div
      style={{
        position: 'absolute',
        top,
        left: pad,
        right: pad,
        height: cardH,
        borderRadius: 36 * s,
        overflow: 'hidden',
        boxShadow: `0 ${24 * s}px ${60 * s}px rgba(0,0,0,0.45)`,
        opacity: inP * (1 - outP),
        transform: `translateX(${(1 - inP) * 120 - outP * 120}px)`
      }}
    >
      <Visual asset={asset} style={{ transform: `scale(${zoom})` }} />
    </div>
  )
}

// ---- 3. Text-on-screen explainer ----------------------------------------------------------

function TextExplainer({ input }: { input: RenderInput }) {
  const p = input.props as TemplateProps['text-explainer']
  const bg = p.backgroundImage ? input.assets[p.backgroundImage] : undefined
  let at = 0
  return (
    <AbsoluteFill>
      {bg ? (
        <>
          <Visual asset={bg} />
          <AbsoluteFill style={{ background: hexA(p.colors.background, 0.68) }} />
        </>
      ) : (
        <Background colors={p.colors} style={p.style} />
      )}
      {p.slides.map((slide, i) => {
        const from = at
        at += sec(slide.seconds)
        return (
          <Sequence key={i} from={from} durationInFrames={sec(slide.seconds)}>
            <Slide text={slide.text} sub={slide.sub} index={i} total={p.slides.length} props={p} />
          </Sequence>
        )
      })}
      <VoiceoverCaptions input={input} />
    </AbsoluteFill>
  )
}

function Slide({ text, sub, index, total, props }: { text: string; sub: string; index: number; total: number; props: TemplateProps['text-explainer'] }) {
  const { s, pad, safeTop } = useLayout()
  const frame = useCurrentFrame()
  const { durationInFrames } = useVideoConfig()
  const len = text.length
  const size = (len > 90 ? 64 : len > 50 ? 78 : len > 24 ? 96 : 118) * s
  const out = interpolate(frame, [durationInFrames - 6, durationInFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
  return (
    <AbsoluteFill style={{ justifyContent: 'center', padding: pad, opacity: out }}>
      {total > 1 && (
        <div style={{ position: 'absolute', top: safeTop, left: pad, display: 'flex', gap: 10 * s }}>
          {Array.from({ length: total }, (_, k) => (
            <div key={k} style={{ width: 48 * s, height: 8 * s, borderRadius: 8 * s, background: k <= index ? props.colors.accent : hexA(props.colors.text, 0.25) }} />
          ))}
        </div>
      )}
      <Pop style={{ ...base, color: props.colors.text, fontWeight: 800, fontSize: size, lineHeight: 1.18 }}>{text}</Pop>
      <Pop delay={4}>
        <div style={{ width: 140 * s, height: 12 * s, borderRadius: 12 * s, background: props.colors.accent, margin: `${30 * s}px 0` }} />
      </Pop>
      {sub && (
        <Pop delay={8} style={{ ...base, color: props.colors.text, opacity: 0.85, fontWeight: 600, fontSize: 50 * s, lineHeight: 1.3 }}>
          {sub}
        </Pop>
      )}
    </AbsoluteFill>
  )
}

// ---- 4. Before / after --------------------------------------------------------------------

function BeforeAfter({ input }: { input: RenderInput }) {
  const p = input.props as TemplateProps['before-after']
  const { s, pad, safeTop, safeBottom, width } = useLayout()
  const frame = useCurrentFrame()
  const head = p.headline ? sec(1.5) : 0
  const tStart = head + sec(p.holdS)
  const tEnd = tStart + sec(1.2)
  const t = interpolate(frame, [tStart, tEnd], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) })
  const before = input.assets[p.before]
  const after = input.assets[p.after]
  const label = (text: string, side: 'left' | 'right', opacity: number) => (
    <div
      style={{
        ...base,
        position: 'absolute',
        bottom: safeBottom,
        [side]: pad,
        opacity,
        background: side === 'left' ? hexA('#000000', 0.6) : p.colors.primary,
        color: '#fff',
        fontWeight: 800,
        fontSize: 54 * s,
        padding: `${10 * s}px ${26 * s}px`,
        borderRadius: 16 * s
      }}
    >
      {text}
    </div>
  )
  return (
    <AbsoluteFill>
      <Sequence from={head}>
        {p.transition === 'split' ? (
          <AbsoluteFill>
            <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: interpolate(t, [0, 1], [width, width / 2]), overflow: 'hidden' }}>
              <div style={{ position: 'absolute', inset: 0, width }}>
                <Visual asset={before} />
              </div>
            </div>
            <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: interpolate(t, [0, 1], [0, width / 2]), overflow: 'hidden' }}>
              <div style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width }}>
                <Visual asset={after} />
              </div>
            </div>
            <div style={{ position: 'absolute', top: 0, bottom: 0, left: interpolate(t, [0, 1], [width, width / 2]) - 3 * s, width: 6 * s, background: '#fff', opacity: t > 0 ? 1 : 0 }} />
            {label(p.beforeLabel, 'left', 1)}
            {label(p.afterLabel, 'right', t)}
          </AbsoluteFill>
        ) : (
          <AbsoluteFill>
            <Visual asset={before} />
            <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${(1 - t) * 100}%)` }}>
              <Visual asset={after} />
            </div>
            {t > 0 && t < 1 && <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${(1 - t) * 100}%`, width: 8 * s, marginLeft: -4 * s, background: '#fff' }} />}
            {label(p.beforeLabel, 'left', 1 - t)}
            {label(p.afterLabel, 'right', t)}
          </AbsoluteFill>
        )}
      </Sequence>
      {p.headline && (
        <Sequence durationInFrames={head + sec(0.4)}>
          <AbsoluteFill style={{ background: p.colors.background, justifyContent: 'center', padding: pad, opacity: interpolate(frame, [head - 6, head + 6], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>
            <Pop style={{ ...base, color: p.colors.text, fontWeight: 800, fontSize: 96 * s, lineHeight: 1.12, textAlign: 'center', marginTop: safeTop / 4 }}>{p.headline}</Pop>
          </AbsoluteFill>
        </Sequence>
      )}
      <VoiceoverCaptions input={input} />
    </AbsoluteFill>
  )
}

// ---- 5. Testimonial / quote ---------------------------------------------------------------

function Testimonial({ input }: { input: RenderInput }) {
  const p = input.props as TemplateProps['testimonial']
  const { s, pad } = useLayout()
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const photo = p.photo ? input.assets[p.photo] : undefined
  const len = p.quote.length
  const size = (len > 220 ? 50 : len > 140 ? 58 : len > 80 ? 68 : 80) * s
  return (
    <AbsoluteFill>
      <Background colors={p.colors} />
      <AbsoluteFill style={{ justifyContent: 'center', padding: pad }}>
        <Pop style={{ ...base, color: p.colors.accent, fontSize: 220 * s, fontWeight: 800, lineHeight: 0.6, height: 110 * s }}>“</Pop>
        <Pop delay={4} style={{ ...base, color: p.colors.text, fontSize: size, fontWeight: 700, lineHeight: 1.3 }}>
          {p.quote}
        </Pop>
        {p.rating > 0 && (
          <div style={{ display: 'flex', gap: 10 * s, marginTop: 40 * s }}>
            {Array.from({ length: 5 }, (_, i) => {
              const k = spring({ frame: frame - 14 - i * 4, fps, config: { damping: 12 } })
              return (
                <span key={i} style={{ ...base, fontSize: 64 * s, color: i < p.rating ? p.colors.accent : hexA(p.colors.text, 0.25), transform: `scale(${k})`, display: 'inline-block' }}>
                  ★
                </span>
              )
            })}
          </div>
        )}
        <Pop delay={20}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 26 * s, marginTop: 44 * s }}>
            {photo && (
              <Img src={photo.url} style={{ width: 140 * s, height: 140 * s, borderRadius: '50%', objectFit: 'cover', border: `${5 * s}px solid ${p.colors.accent}` }} />
            )}
            <div style={base}>
              <div style={{ color: p.colors.text, fontWeight: 800, fontSize: 50 * s }}>{p.author}</div>
              {p.role && <div style={{ color: p.colors.text, opacity: 0.8, fontWeight: 600, fontSize: 38 * s }}>{p.role}</div>}
            </div>
          </div>
        </Pop>
      </AbsoluteFill>
      <VoiceoverCaptions input={input} />
    </AbsoluteFill>
  )
}

const BODIES: Record<TemplateId, React.FC<{ input: RenderInput }>> = {
  'talking-head': TalkingHead,
  'product-showcase': ProductShowcase,
  'text-explainer': TextExplainer,
  'before-after': BeforeAfter,
  testimonial: Testimonial
}

/** The one component every composition and the in-app preview render. */
export const TemplateVideo: React.FC<RenderInput> = (input) => {
  const Body = BODIES[input.template]
  return (
    <Frame input={input} bodyFrames={Math.max(1, Math.round(bodySeconds(input) * FPS))}>
      <Body input={input} />
    </Frame>
  )
}
