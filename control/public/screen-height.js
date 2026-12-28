// How high the screen is, for every size that depends on it (`--screen` in base.css), without the edges a phone keeps for
// itself. On a phone the bars of some browsers come and go while somebody scrolls, and what CSS says about the height goes
// with them, also `svh` and a media query. A picture tied to that grows and shrinks under the finger. So with a finger the
// height is measured before anybody scrolls, and then only again when the width changes: the phone was turned, or the
// window is another one. With a mouse it follows the window.
//
// The same goes for what is laid out differently on a low screen: `.is-low` and `.is-lowest` on <html> instead of a media
// query for the height. A query is fine where the bars make no difference, such as for a phone on its side.
const LOW_PX = 704
const LOWEST_PX = 640
let height = 0
let full = 0

// Pixels. Without a real page to measure, what the window says.
export const screenHeight = () => height || window.innerHeight
// How much higher the window is at this moment than when it was measured, for whoever measures something at its bottom edge.
export const grownBy = () => full ? window.innerHeight - full : 0

export function keepScreenHeight() {
  const root = document.documentElement
  if (!root) return
  const pointer = window.matchMedia?.('(pointer: coarse)')
  const finger = () => pointer ? pointer.matches : navigator.maxTouchPoints > 0
  const probe = document.createElement('div')
  probe.className = 'screen-probe'
  probe.setAttribute('aria-hidden', 'true')
  document.body.append(probe)
  let width = 0
  let scrolled = false
  // The keyboard of some phones takes from the height, too.
  const isTyping = () => /^(?:INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)

  function measure() {
    const same = root.clientWidth === width
    if (finger() && same && (scrolled || isTyping())) return
    if (!same) scrolled = false
    width = root.clientWidth
    full = window.innerHeight
    const now = probe.offsetHeight || full // A browser from before `svh`.
    if (!now) return
    root.classList.toggle('is-low', full <= LOW_PX)
    root.classList.toggle('is-lowest', full <= LOWEST_PX)
    if (now === height) return
    height = now
    root.style.setProperty('--screen', height + 'px')
  }
  measure()
  window.addEventListener?.('resize', measure)
  window.addEventListener?.('touchmove', () => { scrolled = true }, { passive: true })
}
