import { continueRender, delayRender, registerRoot } from 'remotion'
import { loadFonts } from '../templates/fonts'
import { Root } from './Root'

// Bundle entry for custom animations. Built into resources/animation-bundle with a strict
// Content-Security-Policy (see scripts/bundle-templates.mjs): no network, no outside images.
const handle = delayRender('Loading fonts')
loadFonts()
  .then(() => continueRender(handle))
  .catch(() => continueRender(handle))

registerRoot(Root)
