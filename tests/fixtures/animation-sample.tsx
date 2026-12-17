import React from 'react'
import { AbsoluteFill, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion'
import { Logo } from 'yta'

const Line: React.FC<{ text: string; color: string; delay: number; size: number }> = ({ text, color, delay, size }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const s = spring({ frame: frame - delay, fps, config: { damping: 14 } })
  return (
    <div style={{ fontSize: size, fontWeight: 800, color, transform: `translateY(${(1 - s) * 80}px)`, opacity: s, lineHeight: 1.1 }}>
      {text}
    </div>
  )
}

export default function Animation({ slots, colors, logo }: AnimationProps) {
  const frame = useCurrentFrame()
  const { width, height, durationInFrames } = useVideoConfig()
  const bar = interpolate(frame, [0, durationInFrames], [0, width], { extrapolateRight: 'clamp' })
  return (
    <AbsoluteFill style={{ background: colors.background, padding: 90, justifyContent: 'center' }}>
      <svg width={width} height={height} style={{ position: 'absolute', left: 0, top: 0 }}>
        <circle cx={width * 0.8} cy={height * 0.2} r={180 + frame} fill={colors.primary} opacity={0.25} />
        <rect x={0} y={height - 24} width={bar} height={24} fill={colors.accent} />
      </svg>
      <Sequence from={0} durationInFrames={75} layout="none">
        <Line text={slots.hook} color={colors.text} delay={0} size={96} />
      </Sequence>
      <Sequence from={75} layout="none">
        <Line text={slots.point} color={colors.accent} delay={0} size={80} />
        <Line text={slots.cta} color={colors.text} delay={20} size={60} />
        <div style={{ marginTop: 60 }}>
          <Logo src={logo} size={180} />
        </div>
      </Sequence>
    </AbsoluteFill>
  )
}
