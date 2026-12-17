import React from 'react'
import { AbsoluteFill, Composition } from 'remotion'
import type { AnimationRenderInput } from '../shared/animation'
import { FONT_FAMILY } from '../templates/fonts'
import { loadAnimation } from './load'

const CustomAnimation: React.FC<AnimationRenderInput> = (p) => {
  const Comp = loadAnimation(p.compiled)
  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY, background: p.colors.background, color: p.colors.text }}>
      <Comp slots={p.slots} colors={p.colors} logo={p.logo} />
    </AbsoluteFill>
  )
}

const sample: AnimationRenderInput = {
  compiled: 'exports.default = function(){ return null }',
  slots: {},
  colors: { primary: '#ff5a3c', accent: '#ffd166', background: '#0f1115', text: '#ffffff' },
  logo: null,
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 90
}

/** One composition. Size, length and the compiled code come in as input props. */
export const Root: React.FC = () => (
  <Composition
    id="custom"
    component={CustomAnimation as unknown as React.FC<Record<string, unknown>>}
    fps={30}
    width={1080}
    height={1920}
    durationInFrames={90}
    defaultProps={sample as unknown as Record<string, unknown>}
    calculateMetadata={({ props }) => {
      const p = props as unknown as AnimationRenderInput
      return { durationInFrames: p.durationInFrames, fps: p.fps, width: p.width, height: p.height }
    }}
  />
)
