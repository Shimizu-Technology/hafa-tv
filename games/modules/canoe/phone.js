// The phone's part of Canoe Race: a small piece of the same water with your canoe on it. The canoe goes where the thumb
// is, here at once and on the TV a moment later, between the same two beaches. The wake runs down behind it.
//
// The pad stays from the first screen to the last, so nobody has to let go between races.

const PAINTS = ['red with dots', 'blue with waves', 'orange with stripes', 'purple with diamonds',
  'teal with zigzags', 'pink with rings', 'lime with checks', 'brown with bars']
const PLACES = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th']
// A thumb this far from the middle has its canoe at the beach: rules.mjs reaches it at 0.7, and everybody sets for
// themselves what the pad makes of the way to its edge.
const beachAt = () => 0.7 / ctx.input.wide()
const LEAST_SIZE = 96 // Of the canoe. It grows with the pad,
const MOST_SIZE = 176 // up to this.
const FLOW = 0.16 // Pixels a millisecond, down the pad.
const FADE_MS = 1_500
const DROP_MS = 45
const HINT_MS = 2_500

let root, ctx, parts, slot, view, drops, loop, hint, stops, still, send, at, shown, turn, lastAt, dropAt, fingers

function build() {
  slot = view.slot
  for (const stop of stops) stop()
  stops = []
  const { el } = ctx
  const top = el('div', 'canoe-top')
  const words = el('p', 'canoe-words', '')
  words.setAttribute('aria-live', 'polite')
  top.append(words)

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

  const ready = el('button', 'canoe-ready', "I'm ready")
  ready.type = 'button'
  ready.addEventListener('click', onReady)
  root.replaceChildren(top, pad, ready)
  parts = { words, pad, water, me, card, place, points, ready }
  at = { x: 0.5, y: null }
  shown = 0.5
  turn = 0
  drops = []
  fingers = []
  stops.push(ctx.input.pad(pad, { slide: true, look: false }))
  follow(pad, water)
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
    parts.size = Math.round(Math.min(MOST_SIZE, Math.max(LEAST_SIZE, Math.min(box.width * 0.44, box.height * 0.45))))
    parts.me.style.width = parts.me.style.height = `${parts.size}px`
    parts.card.style.paddingTop = `${parts.size + 8}px` // The canoe rests there.
    lastAt = 0
    run()
  }
  const touch = ev => {
    at = { x: (ev.clientX - box.left) / box.width, y: ev.clientY - box.top }
    run()
  }
  const listen = (type, handler) => {
    pad.addEventListener(type, handler)
    stops.push(() => pad.removeEventListener(type, handler))
  }
  // With two thumbs down the newest one steers, like on the TV: a resting one may tremble.
  listen('pointerdown', ev => {
    if (ev.isPrimary) fingers = []
    fingers.push(ev.pointerId)
    box = pad.getBoundingClientRect()
    touch(ev)
    clearTimeout(hint)
    say()
  })
  listen('pointermove', ev => { if (held() && ev.pointerId === fingers.at(-1)) touch(ev) })
  const up = ev => {
    fingers = fingers.filter(id => id !== ev.pointerId)
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
    run()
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
  const { box, me, water, size } = parts
  const passed = lastAt ? Math.min(50, now - lastAt) : 16
  lastAt = now
  const { width, height } = box
  const beach = (1 - beachAt()) / 2
  const placed = view.step === 'places' // The canoe rests above its place.
  const goal = placed ? 0.5 : Math.min(1 - beach, Math.max(beach, at.x))
  const before = shown
  shown += (goal - shown) * Math.min(1, passed / 45)
  if (Math.abs(goal - shown) < 0.001) shown = goal
  turn += ((shown - before) * width / passed * 42 - turn) * Math.min(1, passed / 70)
  if (Math.abs(turn) < 0.2) turn = 0
  // Above the thumb, so the finger doesn't hide it.
  const x = shown * width
  const y = placed ? height / 2 - 70 : Math.min(height - size / 2 - 6, Math.max(size / 2 + 2, at.y === null ? height * 0.5 : at.y - size / 2 - 32))
  me.style.transform = `translate(${(x - size / 2).toFixed(1)}px, ${(y - size / 2).toFixed(1)}px) rotate(${Math.max(-40, Math.min(40, turn)).toFixed(1)}deg)`

  const flows = view.step === 'race' && !still
  const moving = Math.abs(goal - shown) > 0.002 || turn !== 0
  const arrows = !placed && !held()
  if (!placed && (flows || moving) && now - dropAt > DROP_MS) {
    dropAt = now
    for (const side of [-1, 1]) drops.push({ x: x + side * size * 0.1, y: y + size * 0.34, side, born: now })
  }
  while (drops.length > 0 && now - drops[0].born > FADE_MS) drops.shift()
  const c = water.getContext('2d')
  drawWater(c, width, height, beach * width, now)
  if (arrows) drawArrows(c, x, y, width, size, now)
  if (flows || (arrows && !still) || moving || drops.length > 0) run()
  else lastAt = 0
}

function drawWater(c, width, height, beach, now) {
  c.clearRect(0, 0, width, height)
  // The wake: a line of foam on each side that runs down and fades.
  if (drops.length > 0) {
    const newest = drops.at(-1).y
    const fade = c.createLinearGradient(0, newest, 0, newest + FADE_MS * FLOW)
    fade.addColorStop(0, 'rgba(255, 255, 255, 0.65)')
    fade.addColorStop(1, 'rgba(255, 255, 255, 0)')
    c.strokeStyle = fade
    c.lineWidth = 11
    c.lineCap = 'round'
    c.lineJoin = 'round'
    for (const side of [-1, 1]) {
      let last = null
      c.beginPath()
      for (const drop of drops) {
        if (drop.side !== side) continue
        const age = now - drop.born
        const at = [drop.x + side * age * 0.022, drop.y + age * FLOW]
        if (last && drop.born - last < DROP_MS * 4) c.lineTo(...at)
        else c.moveTo(...at)
        last = drop.born
      }
      c.stroke()
    }
  }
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

// Hands off: an arrow on each side says where a thumb can go.
function drawArrows(c, x, y, width, size, now) {
  const out = still ? 0 : (1 - Math.cos(now / 1_400 * Math.PI * 2)) * 4
  c.strokeStyle = '#ffffff'
  c.lineWidth = 9
  c.lineCap = 'round'
  c.lineJoin = 'round'
  for (const side of [-1, 1]) {
    const tip = x + side * (size * 0.5 + 22 + out)
    if (tip < 40 || tip > width - 40) continue
    c.beginPath()
    c.moveTo(tip - side * 14, y - 18)
    c.lineTo(tip, y)
    c.lineTo(tip - side * 14, y + 18)
    c.stroke()
  }
}

// --- The button and the words ---

async function onReady() {
  const { ready } = parts
  if (view.ready || ready.disabled) return
  ready.disabled = true
  ready.textContent = 'Ready!'
  ctx.buzz(20)
  const { ok, code } = await send({})
  // The race started first, or it was already counted: both are fine. The next view shows it.
  if (ok || code === 'already' || code === 'stale-stage' || code === 'not-now' || !parts || view.step !== 'ready') return
  ready.disabled = false
  ready.textContent = "I'm ready"
}

function say() {
  if (!parts) return
  const words = {
    ready: 'This is your canoe!',
    race: held() ? 'Look at the TV!' : 'Slide your thumb!',
    places: view.place === 1 ? 'You won the race!' : view.place === 2 && view.close ? 'So close!' : 'Good paddling!',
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
    still = tools.reducedMotion
    dropAt = 0
  },
  update(next) {
    const before = view
    view = next
    const fresh = before?.stageNumber !== view.stageNumber
    if (!parts || slot !== view.slot) build()
    const { pad, card, place, points, ready } = parts
    if (fresh) {
      send = ctx.act('ready')
      if (view.step === 'race' && !held()) at = { ...at, x: 0.5 + view.start * beachAt() / 2 }
      if (view.step === 'places') drops = []
      say()
    }
    pad.classList.remove('is-ready', 'is-race', 'is-places')
    pad.classList.add(`is-${view.step}`)
    ready.hidden = view.step !== 'ready'
    if (view.ready) {
      ready.disabled = true
      ready.textContent = 'Ready!'
    }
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
    view = null
    parts = null
  },
}
