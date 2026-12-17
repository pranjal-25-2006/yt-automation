import { continueRender, delayRender, registerRoot } from 'remotion'
import { loadFonts } from './fonts'
import { Root } from './Root'

// Bundle entry for rendering. Fonts must be ready before any frame is captured.
const handle = delayRender('Loading fonts')
loadFonts()
  .then(() => continueRender(handle))
  .catch(() => continueRender(handle))

registerRoot(Root)
