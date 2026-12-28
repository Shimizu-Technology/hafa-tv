// How high the screen is, for every size that depends on it (`--screen` in base.css), without the edges a phone keeps for
// itself. On a phone the bars of some browsers come and go while somebody scrolls, and what CSS says about the height goes
// with them, also `svh`. A picture tied to that grows and shrinks under the finger. So with a finger the height is measured
// before anybody scrolls, and then only again when the width changes: the phone was turned, or the window is another one.
// With a mouse it follows the window.
let height = 0

// Pixels. Without a real page to measure, what the window says.
export const screenHeight = () => height || window.innerHeight

export function keepScreenHeight() {
  const root = document.documentElement
  if (!root) return
  const finger = window.matchMedia?.('(pointer: coarse)')
  const probe = document.createElement('div')
  probe.className = 'screen-probe'
  probe.setAttribute('aria-hidden', 'true')
  document.body.append(probe)
  let width = 0
  let scrolled = false

  function measure() {
    const same = root.clientWidth === width
    if (finger?.matches && same && scrolled) return
    if (!same) scrolled = false
    width = root.clientWidth
    const now = probe.offsetHeight
    if (!now || now === height) return
    height = now
    root.style.setProperty('--screen', height + 'px')
  }
  measure()
  window.addEventListener?.('resize', measure)
  window.addEventListener?.('touchmove', () => { scrolled = true }, { passive: true })
}
