// The phone's part of Color Splash: the whole panel is one pad in the crab's own paint, and a thumb leaves a
// trail on it, so something happens at once, before the TV answers.
//
// The pad stays from the first screen to the last, so a small child never has to let go between rounds.

import './screen.js' // For its pictures only.

const { PAINTS, paintOf, drawCrab } = window.HafaSplashArt
const DROP = 30
const FADE_MS = 1_200
const HINT_MS = 2_500

let root, ctx, parts, slot, view, face, drops, loop, hint, stops

function el(tag, className, text) {
  return ctx.el(tag, className, text)
}

function build() {
  slot = view.slot
  const pad = el('div', 'splash-pad')
  const trail = document.createElement('canvas')
  trail.className = 'splash-trail'
  trail.setAttribute('aria-hidden', 'true')
  const crab = document.createElement('canvas')
  crab.width = crab.height = 240
  crab.className = 'splash-me'
  crab.setAttribute('role', 'img')
  crab.setAttribute('aria-label', `Your crab: ${PAINTS[slot].name}`)
  const words = el('p', 'splash-words', '')
  words.setAttribute('aria-live', 'polite')
  const card = el('div', 'splash-card')
  const share = el('p', 'splash-big', '')
  const points = el('p', 'splash-got', '')
  card.append(share, points)
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Steering pad. Slide your thumb and your crab goes that way.')
  pad.style.backgroundColor = PAINTS[slot].deep
  pad.style.setProperty('--live-knob', PAINTS[slot].colour)
  pad.append(trail, crab, words, card)
  root.replaceChildren(pad)
  parts = { pad, trail, crab, words, card, share, points, brush: null }
  ctx.input.pad(pad)
  follow(pad, trail)
  drawMe()
}

function drawMe() {
  const c = parts.crab.getContext('2d')
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, 240, 240)
  c.translate(120, 122)
  c.scale(1.9, 1.9)
  drawCrab(c, slot, face?.complete && face.naturalWidth ? face : null, 0)
}

// Paint under the thumb, here on the phone.
function follow(pad, trail) {
  drops = []
  let box
  function fit() {
    box = pad.getBoundingClientRect()
    if (trail.width === Math.round(box.width) && trail.height === Math.round(box.height)) return
    trail.width = Math.round(box.width)
    trail.height = Math.round(box.height)
    parts.brush = paintOf(trail.getContext('2d'), slot)
    loop ??= requestAnimationFrame(paint)
  }
  const onDown = ev => {
    box = pad.getBoundingClientRect()
    drops.push({ x: ev.clientX - box.left, y: ev.clientY - box.top, at: performance.now(), size: DROP * 1.7 })
    say()
    clearTimeout(hint)
    loop ??= requestAnimationFrame(paint)
  }
  const onMove = ev => {
    if (!held() || view.step === 'fill' || view.step === 'count') return
    drops.push({ x: ev.clientX - box.left, y: ev.clientY - box.top, at: performance.now(), size: DROP })
    if (drops.length > 80) drops.shift()
    loop ??= requestAnimationFrame(paint)
  }
  const onUp = () => {
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
  }
  pad.addEventListener('pointerdown', onDown)
  pad.addEventListener('pointermove', onMove)
  pad.addEventListener('pointerup', onUp)
  pad.addEventListener('pointercancel', onUp)
  const size = new ResizeObserver(fit)
  size.observe(pad)
  stops.push(() => size.disconnect())
  fit()
}

function paint() {
  const c = parts.trail.getContext('2d')
  const { width, height } = parts.trail
  const now = performance.now()
  c.clearRect(0, 0, width, height)
  c.fillStyle = parts.brush
  // A pool of it at the bottom.
  const top = height - Math.min(90, height * 0.16)
  c.beginPath()
  c.moveTo(0, top)
  c.bezierCurveTo(width * 0.25, top - 26, width * 0.4, top + 30, width * 0.62, top + 4)
  c.bezierCurveTo(width * 0.78, top - 14, width * 0.9, top - 10, width, top + 6)
  c.lineTo(width, height)
  c.lineTo(0, height)
  c.fill()
  while (drops.length > 0 && now - drops[0].at > FADE_MS) drops.shift()
  for (const { x, y, at, size } of drops) {
    c.beginPath()
    c.arc(x, y, size * (1 - ((now - at) / FADE_MS) ** 2), 0, Math.PI * 2)
    c.fill()
  }
  loop = drops.length > 0 ? requestAnimationFrame(paint) : null
}

const held = () => parts.pad.classList.contains('is-held')

function say() {
  const words = {
    ready: 'This is your crab!',
    play: held() ? '' : ctx.keys ? 'Press an arrow key!' : 'Slide your thumb!',
    fill: ctx.far ? 'Look at the picture!' : 'Look at the TV!',
    count: view.first ? 'You painted the most!' : 'You painted',
  }[view.step]
  if (parts.words.textContent !== words) parts.words.textContent = words
}

function pointsLine() {
  if (view.best !== null) return `Your best: ${view.best}%`
  const points = `+${view.points} ${view.points === 1 ? 'point' : 'points'}`
  return view.double ? `${points}, double!` : points
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    face = null
    loop = null
    stops = []
  },
  update(next) {
    const before = view?.step
    view = next
    if (!parts || slot !== view.slot) build()
    if (!face) {
      face = ctx.art(view.you.avatar)
      face.onload = () => { if (parts) drawMe() }
    }
    const { pad, card, share, points } = parts
    pad.classList.remove('is-ready', 'is-play', 'is-fill', 'is-count')
    pad.classList.add(`is-${view.step}`)
    card.hidden = view.step !== 'count'
    if (view.step === 'count') {
      share.textContent = `${view.share}%`
      points.textContent = pointsLine()
      if (before !== 'count' && view.first) ctx.buzz(40)
    }
    say()
  },
  unmount() {
    clearTimeout(hint)
    cancelAnimationFrame(loop)
    for (const stop of stops) stop()
    view = null
    parts = null
  },
}
