import latin400 from './fonts/noto-sans-latin-400-normal.woff2'
import latin700 from './fonts/noto-sans-latin-700-normal.woff2'
import latin800 from './fonts/noto-sans-latin-800-normal.woff2'
import deva400 from './fonts/noto-sans-devanagari-400-normal.woff2'
import deva700 from './fonts/noto-sans-devanagari-700-normal.woff2'
import deva800 from './fonts/noto-sans-devanagari-800-normal.woff2'

/**
 * Noto Sans and Noto Sans Devanagari ship with the app (SIL OFL, see fonts/OFL.txt), so English,
 * Hindi and Hinglish captions render the same offline on every laptop. Both scripts share one
 * family name; the browser picks the right file by character.
 */
export const FONT_FAMILY = "'YTA Noto', 'Noto Sans', 'Noto Sans Devanagari', sans-serif"

const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const DEVANAGARI = 'U+0900-097F,U+1CD0-1CF4,U+1CF7-1CF9,U+200C-200D,U+20A8,U+20B9,U+20F0,U+25CC,U+A830-A839,U+A8E0-A8FF'

const FACES: Array<[string, string, string]> = [
  [latin400, '400', LATIN],
  [latin700, '700', LATIN],
  [latin800, '800', LATIN],
  [deva400, '400', DEVANAGARI],
  [deva700, '700', DEVANAGARI],
  [deva800, '800', DEVANAGARI]
]

let loading: Promise<void> | null = null

export function loadFonts(): Promise<void> {
  if (loading) return loading
  loading = Promise.all(
    FACES.map(([url, weight, unicodeRange]) => {
      const face = new FontFace('YTA Noto', `url(${url}) format('woff2')`, { weight, unicodeRange, display: 'block' })
      document.fonts.add(face)
      return face.load()
    })
  ).then(() => undefined)
  return loading
}
