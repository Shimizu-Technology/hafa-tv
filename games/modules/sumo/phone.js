// The phone's part of Crab Sumo: a pad for one thumb and one big button. The crab at the top leans with the
// thumb and jumps with the button, so something happens at once, before the TV answers.
//
// The pad stays from the first screen to the last, so nobody has to let go between rounds.
// "Bump!" is the word on the island and on a float: there it sends a wave.

import './screen.js' // For its pictures only.

const { COLOURS, makeCrab } = window.HafaSumoArt
const HINT_MS = 2_500
const LEAN = 60

let root, ctx, parts, slot, view, art, hint, goAt, fullAt

function build() {
  slot = view.slot
  const look = COLOURS[slot]
  const pad = ctx.el('div', 'sumo-pad')
  const crab = document.createElement('canvas')
  crab.width = crab.height = 320
  crab.className = 'sumo-me'
  crab.setAttribute('role', 'img')
  crab.setAttribute('aria-label', `Your crab: ${look.name}`)
  const words = ctx.el('p', 'sumo-words', '')
  words.setAttribute('aria-live', 'polite')
  const points = ctx.el('p', 'sumo-got', '')
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Steering pad. Slide your thumb and your crab goes that way.')
  pad.style.backgroundColor = look.deep
  pad.style.setProperty('--live-knob', look.colour)
  pad.append(crab, words, points)
  const button = ctx.el('button', 'sumo-bump')
  button.type = 'button'
  const refill = ctx.el('span', 'sumo-refill')
  refill.setAttribute('aria-hidden', 'true')
  button.append(refill, ctx.el('span', 'sumo-label', 'Bump!'))
  root.replaceChildren(pad, button)
  parts = { pad, crab, words, points, button, refill, fills: [] }
  ctx.input.pad(pad, { button })
  lean(pad, crab)
  button.addEventListener('pointerdown', bumped)
  button.addEventListener('click', ev => { if (ev.detail === 0) bumped() })
  drawMe()
}

const loaded = img => img?.complete && img.naturalWidth > 0

function drawMe() {
  if (!parts || !loaded(art.shape) || !loaded(art.lines)) return
  const c = parts.crab.getContext('2d')
  c.clearRect(0, 0, 320, 320)
  c.drawImage(makeCrab(art, slot, loaded(art.face) ? art.face : null, 320), 0, 0)
}

// The crab goes with the thumb a little.
function lean(pad, crab) {
  let from = null
  const to = (x, y) => { crab.style.transform = ctx.reducedMotion ? '' : `translate(${x * 16}px, ${y * 12}px) rotate(${x * 9}deg)` }
  pad.addEventListener('pointerdown', ev => {
    from = { x: ev.clientX, y: ev.clientY }
    clearTimeout(hint)
    say()
  })
  pad.addEventListener('pointermove', ev => {
    if (!from || !held()) return
    const [x, y] = [ev.clientX - from.x, ev.clientY - from.y]
    const far = Math.max(LEAN, Math.hypot(x, y))
    to(x / far, y / far)
  })
  const up = () => {
    from = null
    to(0, 0)
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
  }
  pad.addEventListener('pointerup', up)
  pad.addEventListener('pointercancel', up)
}

// The button is full when the crab can go: after 3, 2, 1, and then `againMs` after each press. The crab remembers a
// press that's up to `earlyMs` too early, so then the button fills up once more as soon as it's full.
function bumped() {
  if (view.step !== 'play') return
  const now = performance.now()
  const left = Math.max(0, fullAt - now)
  const early = left > view.earlyMs
  if (early && now >= goAt) return
  if (!ctx.reducedMotion) parts.crab.animate([{ scale: 1 }, { scale: '1.12 0.8' }, { scale: 1.22 }, { scale: 1 }], { duration: 320, easing: 'ease-out' })
  if (!early) fill(left, view.againMs) // In the countdown it only hops.
}

function fill(delay, duration) {
  fullAt = performance.now() + delay + duration
  parts.fills.push(parts.refill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { delay, duration, easing: 'linear' }))
}

const held = () => parts.pad.classList.contains('is-held')

function say() {
  const words = {
    ready: 'This is your crab!',
    wait: 'Waiting for the others',
    play: view.off ? 'Make a wave!' : held() ? 'Fell in? Make a wave!' : 'Slide your thumb!',
    count: view.points === null ? 'Look at the TV!'
      : view.last ? (view.shared ? 'You share it!' : 'You stayed on!')
        : view.bumps > 0 ? `You bumped ${view.bumps} off!` : 'You got wet!',
  }[view.step]
  if (parts.words.textContent !== words) parts.words.textContent = words
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    view = null
    goAt = fullAt = 0
    art = { shape: ctx.art('art/idle.svg'), lines: ctx.art('art/idle-lines.svg'), face: null }
    art.shape.onload = art.lines.onload = drawMe
  },
  update(next) {
    const before = view
    view = next
    if (!art.face) {
      art.face = ctx.art(view.you.avatar)
      art.face.onload = drawMe
    }
    if (!parts || slot !== view.slot) build()
    if (view.step === 'play' && before?.stageNumber !== view.stageNumber) {
      for (const old of parts.fills.splice(0)) old.cancel()
      fill(0, view.goMs)
      goAt = fullAt
    }
    root.classList.remove('is-ready', 'is-wait', 'is-play', 'is-count')
    root.classList.add(`is-${view.step}`)
    const counted = view.step === 'count' && view.points > 0
    parts.points.textContent = counted ? `+${view.points} ${view.points === 1 ? 'point' : 'points'}` : ''
    if (counted && view.last && before?.step === 'play') ctx.buzz(40)
    say()
  },
  unmount() {
    clearTimeout(hint)
    parts = null
  },
}
