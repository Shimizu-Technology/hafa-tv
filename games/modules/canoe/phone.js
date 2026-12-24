// The phone's part of Canoe Race: a small piece of the same water with your canoe on it. The canoe goes where the thumb
// is, here at once and on the TV a moment later, between the same two beaches. The wake runs down behind it.
//
// The pad stays from the first screen to the last, so nobody has to let go between races. Tilting is an extra: the
// button for it comes after "I'm ready", and the same button brings the thumb back.

const PAINTS = ['red with dots', 'blue with waves', 'lime with checks', 'purple with diamonds', 'orange with stripes',
  'teal with zigzags', 'pink with rings', 'brown with bars']
const PLACES = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th']
// A thumb this far from the middle has its canoe at the beach: rules.mjs reaches it at 0.7, and the pad makes 1.15 of
// the way to its edge.
const BEACH = 0.7 / 1.15
const FLOW = 0.16 // Pixels a millisecond, down the pad.
const FADE_MS = 1_500
const DROP_MS = 45
const HINT_MS = 2_500

const still = matchMedia('(prefers-reduced-motion: reduce)').matches

let root, ctx, parts, slot, view, drops, loop, hint, stops, stopPad, tilting, send, at, shown, turn, lastAt, dropAt

function build() {
  slot = view.slot
  for (const stop of stops) stop()
  stops = []
  const { el } = ctx
  const top = el('div', 'canoe-top')
  const words = el('p', 'canoe-words', '')
  words.setAttribute('aria-live', 'polite')
  const tilt = button('canoe-tilt', 'Tilt instead', onTilt)
  top.append(words, tilt)

  const pad = el('div', 'canoe-pad')
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Steering pad. Slide your thumb to a side and your canoe goes there.')
  const water = document.createElement('canvas')
  water.className = 'canoe-water'
  water.setAttribute('aria-hidden', 'true')
  const me = el('div', 'canoe-me')
  me.setAttribute('role', 'img')
  me.setAttribute('aria-label', `Your canoe: ${PAINTS[slot]}`)
  const face = ctx.art(view.you.avatar)
  face.className = 'canoe-face'
  me.append(ctx.art(`canoe-${slot + 1}.svg`), face)
  const card = el('div', 'canoe-card')
  const place = el('p', 'canoe-big', '')
  const points = el('p', 'canoe-got', '')
  card.append(place, points)
  pad.append(water, me, card)

  const ready = button('canoe-ready', "I'm ready", onReady)
  root.replaceChildren(top, pad, ready)
  parts = { top, words, tilt, pad, water, me, card, place, points, ready }
  tilting = false
  at = { x: 0.5, y: null }
  shown = 0.5
  turn = 0
  drops = []
  steerWithThumb()
  follow(pad, water)
}

function button(className, text, onClick) {
  const made = ctx.el('button', className, text)
  made.type = 'button'
  made.addEventListener('click', onClick)
  return made
}

function steerWithThumb() {
  stopPad ??= ctx.input.pad(parts.pad, { slide: true, look: false })
}

// --- The canoe and its wake, here on the phone ---

function follow(pad, water) {
  let box
  const fit = () => {
    box = pad.getBoundingClientRect()
    const sharp = Math.min(2, devicePixelRatio || 1)
    water.width = Math.round(box.width * sharp)
    water.height = Math.round(box.height * sharp)
    water.getContext('2d').setTransform(sharp, 0, 0, sharp, 0, 0)
    parts.box = box
    lastAt = 0
    run()
  }
  const touch = ev => {
    if (tilting) return
    at = { x: (ev.clientX - box.left) / box.width, y: ev.clientY - box.top }
    run()
  }
  const listen = (type, handler) => {
    pad.addEventListener(type, handler)
    stops.push(() => pad.removeEventListener(type, handler))
  }
  listen('pointerdown', ev => {
    box = pad.getBoundingClientRect()
    touch(ev)
    clearTimeout(hint)
    say()
  })
  listen('pointermove', ev => { if (held()) touch(ev) })
  const up = () => {
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
  }
  listen('pointerup', up)
  listen('pointercancel', up)
  const size = new ResizeObserver(fit)
  size.observe(pad)
  stops.push(() => size.disconnect())
  fit()
}

const held = () => parts.pad.classList.contains('is-held')
const run = () => { loop ??= requestAnimationFrame(paint) }

function paint(now) {
  loop = null
  if (!parts) return
  const { box, me, water } = parts
  const passed = lastAt ? Math.min(50, now - lastAt) : 16
  lastAt = now
  const { width, height } = box
  const beach = (1 - BEACH) / 2
  const goal = tilting ? 0.5 : Math.min(1 - beach, Math.max(beach, at.x))
  const before = shown
  shown += (goal - shown) * Math.min(1, passed / 45)
  if (Math.abs(goal - shown) < 0.001) shown = goal
  turn += ((shown - before) * width / passed * 42 - turn) * Math.min(1, passed / 70)
  if (Math.abs(turn) < 0.2) turn = 0
  // Above the thumb, so the finger doesn't hide it.
  const x = shown * width
  const y = Math.min(height - 70, Math.max(66, at.y === null ? height * 0.5 : at.y - 96))
  me.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${Math.max(-40, Math.min(40, turn)).toFixed(1)}deg)`

  const flows = view.step === 'race' && !still
  const moving = Math.abs(goal - shown) > 0.002 || turn !== 0
  if ((flows || moving) && now - dropAt > DROP_MS) {
    dropAt = now
    for (const side of [-1, 1]) drops.push({ x: x + side * 13, y: y + 44, side, born: now })
  }
  while (drops.length > 0 && now - drops[0].born > FADE_MS) drops.shift()
  drawWater(water.getContext('2d'), width, height, beach * width, now)
  if (flows || moving || drops.length > 0) run()
  else lastAt = 0
}

function drawWater(c, width, height, beach, now) {
  c.clearRect(0, 0, width, height)
  c.fillStyle = '#ffffff'
  for (const { x, y, side, born } of drops) {
    const age = now - born
    c.globalAlpha = 0.6 * (1 - age / FADE_MS)
    c.beginPath()
    c.arc(x + side * age * 0.022, y + age * FLOW, 5 + age * 0.004, 0, Math.PI * 2)
    c.fill()
  }
  c.globalAlpha = 1
  // The two beaches. The pad's edge is the end of the sand.
  for (const [colour, more] of [['#ffffff', 7], ['#f7e3b5', 0]]) {
    c.fillStyle = colour
    for (const right of [false, true]) {
      c.beginPath()
      c.moveTo(right ? width : 0, 0)
      for (let y = 0; y <= height + 12; y += 12) {
        const edge = beach - 34 + more + Math.sin(y / 34 + (right ? 2 : 0)) * 5
        c.lineTo(right ? width - edge : edge, y)
      }
      c.lineTo(right ? width : 0, height + 12)
      c.fill()
    }
  }
}

// --- The buttons ---

async function onReady() {
  const { ready } = parts
  if (view.ready || ready.disabled) return
  ready.disabled = true
  ready.textContent = 'Ready!'
  parts.tilt.classList.toggle('is-there', ctx.tilt.possible)
  ctx.buzz(20)
  const { ok, code } = await send({})
  // The race started first, or it was already counted: both are fine. The next view shows it.
  if (ok || code === 'already' || code === 'stale-stage' || code === 'not-now' || !parts || view.step !== 'ready') return
  ready.disabled = false
  ready.textContent = "I'm ready"
}

async function onTilt() {
  const { tilt } = parts
  if (tilting) return backToThumb('')
  tilt.disabled = true
  const works = await ctx.tilt.start()
  if (!parts) return
  tilt.disabled = false
  if (!works) return backToThumb("This phone can't tilt. Slide your thumb!")
  tilting = true
  stopPad?.()
  stopPad = null
  // Taking the pad away lets go of the thumb. From here on the phone's own tilt steers.
  tilt.textContent = 'Use my thumb'
  parts.pad.classList.add('is-tilting')
  say()
  run()
}

function backToThumb(why) {
  ctx.tilt.stop()
  tilting = false
  parts.tilt.textContent = 'Tilt instead'
  parts.pad.classList.remove('is-tilting')
  steerWithThumb()
  say(why)
  run()
}

function say(first = '') {
  if (!parts) return
  const words = first || {
    ready: 'This is your canoe!',
    race: tilting ? 'Tilt to steer!' : held() ? 'Look at the TV!' : 'Slide your thumb!',
    places: view.place === 1 ? 'You won the race!' : 'You came',
  }[view.step]
  if (parts.words.textContent !== words) parts.words.textContent = words
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    loop = null
    stops = []
    stopPad = null
    dropAt = 0
  },
  update(next) {
    const before = view
    view = next
    const fresh = before?.stageNumber !== view.stageNumber
    if (!parts || slot !== view.slot) {
      stopPad?.()
      stopPad = null
      ctx.tilt.stop()
      build()
    }
    const { pad, card, place, points, ready, tilt } = parts
    if (fresh) {
      send = ctx.act('ready')
      say()
    }
    pad.classList.remove('is-ready', 'is-race', 'is-places')
    pad.classList.add(`is-${view.step}`)
    ready.hidden = view.step !== 'ready'
    if (view.ready) {
      ready.disabled = true
      ready.textContent = 'Ready!'
    }
    if (view.ready || view.step !== 'ready') tilt.classList.toggle('is-there', ctx.tilt.possible)
    card.hidden = view.step !== 'places'
    if (view.step === 'places') {
      place.textContent = PLACES[view.place - 1]
      points.textContent = `+${view.points} ${view.points === 1 ? 'point' : 'points'}${view.double ? ', double!' : ''}`
      if (fresh && view.place === 1) ctx.buzz(40)
    }
    run()
  },
  unmount() {
    clearTimeout(hint)
    cancelAnimationFrame(loop)
    for (const stop of stops) stop()
    stopPad = null
    view = null
    parts = null
  },
}
