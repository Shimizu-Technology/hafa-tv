// The phone's part of Island Mini Golf. A thumb goes down anywhere and pulls back, an arrow grows out of the ball the
// other way, and letting go is the putt. Back near where it began, letting go does nothing.
//
// It has a pad of its own, because the shared one says nothing about where a thumb was when it let go. Here the last
// place goes out together with a press (`fire`), and the thumb is lifted a little later. A new pull changes nothing about it.
//
// The five steps of "Your thumb" aren't for it ("thumb": "none"): they make the way short, up to 94 points at Calm, and
// a putt wants it long. With the same shaking thumb a pull of 130 points aims twice as well as Normal does.

import './screen.js' // For its pictures only.

const { COLOURS, makeBall, drawArrow, strengthColour } = window.HafaGolfArt
const PULL = 130 // Points for a full pull,
const PULL_SHARE = 0.36 // but never more than this much of the pad: a thumb on a small phone must get there.
const DEAD = 14 // Points. Anywhere on the pad a thumb that only trembles is no putt.
const LEAST_ROOM = 20
const EDGE = 3 // A finger can't go nearer to the edge of the screen than this.
const LIFT_MS = 450
const WATCH_MS = 2_500

let result // [strokes, place, 1 for a hole in one], once the ball is in.
let told // Before that, once this ball was putted: [0, 1 when it rolled back down, how many of the next putts are free].
let root, ctx, view, slot, parts, face, ball, flying
let finger, pull, putts, liftAt, watching, painting, stops

const playing = () => view?.step === 'play'

function build() {
  slot = view.slot
  const look = COLOURS[slot]
  ball = makeBall(slot, 288)
  const pad = ctx.el('div', 'golf-pad live-pad')
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', `Your ball is ${look.name}. Put your thumb down, pull back and let go.`)
  pad.style.backgroundColor = look.deep
  const canvas = document.createElement('canvas')
  canvas.className = 'golf-picture'
  canvas.setAttribute('aria-hidden', 'true')
  const top = ctx.el('p', 'golf-hole', '')
  const words = ctx.el('p', 'golf-words', '')
  words.setAttribute('aria-live', 'polite')
  const points = ctx.el('p', 'golf-points', '')
  // The ball flies in a box that ends with the pad. The ring round a thumb may be larger than the pad.
  const sky = ctx.el('div', 'golf-sky')
  sky.append(canvas)
  const ring = document.createElement('canvas')
  ring.className = 'golf-ring'
  ring.setAttribute('aria-hidden', 'true')
  const cheer = ctx.el('p', 'golf-cheer', '')
  pad.append(sky, ring, top, words, points, cheer)
  root.replaceChildren(pad)
  parts = { pad, canvas, ring, top, words, points, cheer }
  listen(pad)
  paint()
}

const full = () => Math.min(PULL, parts.pad.clientHeight * PULL_SHARE)
// How far a full pull is from here in the direction (right, down): near an edge only as far as there's room.
function roomFor(right, down) {
  const until = (at, size, way) => (way > 0 ? (size - EDGE - at) / way : way < 0 ? (at - EDGE) / -way : Infinity)
  return Math.max(LEAST_ROOM, Math.min(full(), until(finger.x, innerWidth, right), until(finger.y, innerHeight, down)))
}

function listen(pad) {
  const on = (target, types, run, options) => {
    for (const type of types.split(' ')) {
      target.addEventListener(type, run, options)
      stops.push(() => target.removeEventListener(type, run, options))
    }
  }
  on(pad, 'pointerdown', ev => {
    if (!playing() || (ev.pointerType === 'mouse' && ev.button !== 0) || (finger && !ev.isPrimary)) return
    try { pad.setPointerCapture(ev.pointerId) } catch {}
    finger = { id: ev.pointerId, x: ev.clientX, y: ev.clientY }
    clearTimeout(watching)
    watching = null
    pull = { x: 0, y: 0, power: 0, right: 0, down: 0 }
    land()
    ctx.buzz(10)
    if (result) wave()
    show()
  })
  on(pad, 'pointermove', ev => {
    if (finger?.id === ev.pointerId && !result) follow(ev)
  })
  on(pad, 'pointerup', ev => {
    if (finger?.id !== ev.pointerId) return
    if (result) return cancel()
    follow(ev)
    letGo()
  })
  // A call, another app, a lost touch: no putt.
  on(pad, 'pointercancel lostpointercapture', ev => { if (finger?.id === ev.pointerId) cancel() })
  on(window, 'blur pagehide', cancel)
  on(document, 'visibilitychange', () => { if (document.hidden) cancel() })
  on(window, 'resize orientationchange', () => { cancel(); show() })
  on(pad, 'touchstart gesturestart', ev => { if (ev.cancelable) ev.preventDefault() }, { passive: false })
}

function follow(ev) {
  const [dx, dy] = [ev.clientX - finger.x, ev.clientY - finger.y]
  const far = Math.hypot(dx, dy)
  const room = far === 0 ? 1 : roomFor(dx / far, dy / far)
  const { nothing } = view
  const power = far < DEAD ? far / DEAD * nothing * 0.9 : Math.min(1, nothing + (1 - nothing) * (far - DEAD) / (room - DEAD))
  const before = pull.power >= view.nothing
  pull = { x: far > 0 ? dx / far * power : 0, y: far > 0 ? dy / far * power : 0, power, right: dx * Math.min(1, room / (far || 1)), down: dy * Math.min(1, room / (far || 1)) }
  const real = power >= view.nothing
  if (real) {
    clearTimeout(liftAt)
    liftAt = null
  }
  if (real || before) ctx.input.steer(pull.x, pull.y)
  if (real !== before) say()
  show()
}

// Whoever is in waves to the others: their animal jumps at the hole on the TV.
function wave() {
  ctx.input.press(true)
  ctx.input.press(false)
  if (!ctx.reducedMotion) parts.canvas.animate([{ transform: 'none' }, { transform: 'translateY(-18px)' }, { transform: 'none' }], { duration: 260 })
}

function letGo() {
  const real = pull.power >= view.nothing
  finger = null
  if (!real) return cancel()
  putts += 1
  ctx.input.fire()
  liftAt = setTimeout(() => {
    liftAt = null
    ctx.input.lift()
  }, LIFT_MS)
  ctx.buzz(18)
  const { x, y, power } = pull
  pull = null
  if (told) told = [0, 0, told[2]]
  watching = setTimeout(() => {
    watching = null
    show()
  }, WATCH_MS)
  if (!ctx.reducedMotion) fly(-x / power, -y / power)
  show()
}

function cancel() {
  land()
  finger = null
  pull = null
  if (!liftAt) ctx.input.lift()
  if (parts) show()
}

// The ball leaves the phone, the way it goes on the TV, and a moment later it's there again.
function fly(x, y) {
  const far = Math.max(parts.pad.clientWidth, parts.pad.clientHeight)
  land()
  flying = parts.canvas.animate([
    { transform: 'translate(0, 0)', opacity: 1, easing: 'cubic-bezier(0.3, 0, 0.8, 0.6)' },
    { transform: `translate(${x * far}px, ${y * far}px)`, opacity: 1, offset: 0.3 },
    { transform: 'translate(0, 0)', opacity: 0, offset: 0.31 },
    { transform: 'translate(0, 0)', opacity: 0, offset: 0.75 },
    { transform: 'translate(0, 0)', opacity: 1 },
  ], { duration: 1200 })
}

// Its ball is back at once: whoever pulls again wants to see it.
function land() {
  flying?.cancel()
  flying = null
}

function show() {
  say()
  painting ??= requestAnimationFrame(paint)
}

function paint() {
  painting = null
  if (!parts) return
  const { canvas, pad } = parts
  const [wide, high] = [pad.clientWidth, pad.clientHeight]
  const sharp = Math.min(3, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(wide * sharp) || canvas.height !== Math.round(high * sharp)) {
    canvas.width = Math.round(wide * sharp)
    canvas.height = Math.round(high * sharp)
  }
  const c = canvas.getContext('2d')
  c.setTransform(sharp, 0, 0, sharp, 0, 0)
  c.clearRect(0, 0, wide, high)
  const small = high < 330
  const size = small ? 74 : 96
  const x = wide / 2
  const y = playing() && !result ? high * 0.5 : high * 0.3
  drawRing(sharp)
  if (finger && pull?.power >= view.nothing && !result) {
    drawArrow(c, x, y, Math.atan2(-pull.y, -pull.x), pull.power, strengthColour(pull.power), Math.min(2.6, Math.min(wide, high) * 0.46 / 153))
  }
  c.drawImage(ball, x - size / 2, y - size / 2, size, size)
  if (face?.complete && face.naturalWidth > 0 && !(finger && pull?.power >= view.nothing)) c.drawImage(face, x + size * 0.28, y - size * 0.86, size * 0.72, size * 0.72)
}

// The rubber band, from where the thumb went down, and the ring it's full at. On the whole screen, so it's never cut off.
function drawRing(sharp) {
  const { ring } = parts
  const on = Boolean(finger && pull && !result)
  ring.hidden = !on
  if (!on) return
  const box = parts.pad.getBoundingClientRect()
  Object.assign(ring.style, { left: `${-box.left}px`, top: `${-box.top}px`, width: `${innerWidth}px`, height: `${innerHeight}px` })
  const [wide, high] = [Math.round(innerWidth * sharp), Math.round(innerHeight * sharp)]
  if (ring.width !== wide || ring.height !== high) [ring.width, ring.height] = [wide, high]
  const c = ring.getContext('2d')
  c.setTransform(sharp, 0, 0, sharp, 0, 0)
  c.clearRect(0, 0, innerWidth, innerHeight)
  const { x, y } = finger
  c.lineCap = 'round'
  c.strokeStyle = 'rgba(255, 255, 255, 0.3)'
  c.lineWidth = 3
  c.beginPath()
  for (let i = 0; i <= 48; i++) {
    const [right, down] = [Math.cos(i / 24 * Math.PI), Math.sin(i / 24 * Math.PI)]
    const long = roomFor(right, down)
    c.lineTo(x + right * long, y + down * long)
  }
  c.stroke()
  c.fillStyle = 'rgba(255, 255, 255, 0.75)'
  c.beginPath()
  c.arc(x, y, 7, 0, Math.PI * 2)
  c.fill()
  if (pull.power < view.nothing) return
  c.strokeStyle = 'rgba(255, 255, 255, 0.6)'
  c.lineWidth = 7
  c.beginPath()
  c.moveTo(x, y)
  c.lineTo(x + pull.right, y + pull.down)
  c.stroke()
}

const PLACES = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th']
const strokes = (n, ace) => (ace ? 'Hole in one!' : `In ${n} ${n === 1 ? 'stroke' : 'strokes'}!`)

function say() {
  const real = pull && pull.power >= view.nothing
  const words = {
    ready: 'This is your ball!',
    wait: 'Waiting for the others',
    play: result ? result[2] ? 'Hole in one!' : `In! ${result[0]} ${result[0] === 1 ? 'stroke' : 'strokes'}` : finger ? (real ? 'Let go!' : 'Pull back!') : told?.[1] ? 'Pull farther!' : watching ? 'Look at the TV!' : 'Pull back, let go!',
    count: view.points === null ? 'Look at the TV!' : view.holed ? strokes(view.strokes, view.ace) : 'Not in this time!',
  }[view.step] ?? 'Look at the TV!'
  if (parts.words.textContent !== words) parts.words.textContent = words
  const free = told ? told[2] : Math.max(0, view.free - putts)
  const help = [
    view.wide && !told && putts === 0 && 'You get a bigger hole!',
    free > 1 ? 'The first 2 tries don’t count, and we help a little.' : free > 0 && `${view.free > 1 ? 'This try doesn’t count either' : 'The first try doesn’t count'}, and we help a little.`,
  ].filter(Boolean).join(' ')
  const more = !playing() ? '' : result ? 'Tap to wave!' : finger ? '' : help
  if (parts.cheer.textContent !== more) parts.cheer.textContent = more
  const counted = view.step === 'count' && view.points > 0
  const points = playing() && result ? PLACES[result[1] - 1] ?? '' : counted ? `+${view.points} points${view.first ? `, first with ${view.strokes}!` : ''}` : ''
  if (parts.points.textContent !== points) parts.points.textContent = points
  root.classList.toggle('is-in', playing() && Boolean(result))
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    result = told = view = parts = face = flying = finger = pull = liftAt = watching = painting = null
    stops = []
  },
  update(next) {
    const before = view
    view = next
    if (!face) {
      face = ctx.art(view.you.avatar)
      face.onload = () => { if (parts) show() }
    }
    if (!parts || slot !== view.slot) {
      for (const stop of stops.splice(0)) stop()
      build()
    }
    if (before?.stageNumber !== view.stageNumber) {
      // The thumb lets go with the hole: what it still pulls is nothing on the next one.
      clearTimeout(watching)
      clearTimeout(liftAt)
      watching = liftAt = result = told = null
      putts = 0
      cancel()
    }
    root.classList.remove('is-ready', 'is-wait', 'is-play', 'is-count', 'is-best', 'is-over')
    root.classList.add(`is-${view.step}`)
    parts.top.textContent = view.step === 'play' ? view.double ? `${view.name} · double points` : `Good players need ${view.par}` : ''
    if (view.step === 'count' && view.points > 0 && before?.step === 'play') ctx.buzz(view.ace ? 60 : 30)
    show()
  },
  // From note() in rules.mjs. The place changes when somebody better comes in.
  note(numbers) {
    told = numbers && numbers[0] === 0 ? numbers : null
    const fresh = numbers && !told && !result
    result = told ? null : numbers
    if (fresh) {
      cancel()
      ctx.buzz(result[2] ? 60 : 30)
    }
    show()
  },
  unmount() {
    clearTimeout(liftAt)
    clearTimeout(watching)
    if (painting) cancelAnimationFrame(painting)
    for (const stop of stops.splice(0)) stop()
    parts = null
  },
}
