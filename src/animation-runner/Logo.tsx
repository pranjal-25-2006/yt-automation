import React from 'react'
import { Img } from 'remotion'

/**
 * The client's logo, from a data URL handed in as a prop. Draws nothing without one.
 * Remotion's Img waits for the picture to load before the frame is taken; a plain img can be
 * captured blank.
 */
export const Logo: React.FC<{ src: string | null; size?: number; style?: React.CSSProperties }> = ({ src, size = 160, style }) => {
  if (!src || !/^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(src)) return null
  return <Img src={src} alt="" style={{ width: size, height: size, objectFit: 'contain', ...style }} />
}
