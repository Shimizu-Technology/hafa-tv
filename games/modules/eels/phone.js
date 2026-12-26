// The phone's part of Eel Feast: a pad for one thumb and a big button to hold. The eel in the pad swims where the
// thumb points at once, before the TV answers, and keeps that way when the thumb is up, as the one on the TV does.
//
// The pad stays from the first screen to the last, so nobody has to let go between rounds.

import './screen.js' // For its pictures only.

const { COLOURS, drawEel } = window.HafaEelsArt
const LONG = 130
const HINT_MS = 2_500
const TURN = 0.13 // As fast as on the TV, for each 1/30 s.
const FAR = 8 // A thumb this far from where it landed points somewhere.

let root, ctx, parts, slot, view, face, way, want, trail, loop, paintedAt, hint

function build() {
  slot = view.slot
  const look = COLOURS[slot]
  const pad = ctx.el('div', 'eels-pad')
  const eel = document.createElement('canvas')
  eel.width = 480
  eel.height = 360
  eel.className = 'eels-me'
  eel.setAttribute('role', 'img')
  eel.setAttribute('aria-label', `Your eel: ${look.name}`)
  const words = ctx.el('p', 'eels-words', '')
  words.setAttribute('aria-live', 'polite')
  const points = ctx.el('p', 'eels-got', '')
  const more = ctx.el('p', 'eels-more', '')
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Steering pad. Slide your thumb and your eel swims that way.')
  pad.style.backgroundColor = look.deep
  pad.style.setProperty('--live-knob', look.colour)
  pad.append(eel, words, points, more)
  const button = ctx.el('button', 'eels-dash')
  button.type = 'button'
  button.setAttribute('aria-label', 'Dash. Hold it to swim faster. It makes your eel shorter.')
  button.append(ctx.el('span', 'eels-label', 'Dash!'), ctx.el('span', 'eels-hold', 'Hold to go fast. You get shorter.'))
  root.replaceChildren(pad, button)
  parts = { pad, eel, words, points, more, button }
  ctx.input.pad(pad, { button })
  follow(pad)
  paint()
}

const held = () => parts.pad.classList.contains('is-held')
const swims = () => view.step === 'play' || held()

function follow(pad) {
  let from = null
  pad.addEventListener('pointerdown', ev => {
    from = { x: ev.clientX, y: ev.clientY }
    clearTimeout(hint)
    say()
    wake()
  })
  pad.addEventListener('pointermove', ev => {
    if (!from || !held()) return
    const [x, y] = [ev.clientX - from.x, ev.clientY - from.y]
    const far = Math.hypot(x, y)
    if (far < FAR) return
    want = Math.atan2(y, x)
    // The centre comes along as the ring's does, so this eel turns when the one on the TV does.
    const most = parseFloat(pad.querySelector('.live-ring')?.style.getPropertyValue('--live-most')) || 72
    if (far > most) from = { x: ev.clientX - x * most / far, y: ev.clientY - y * most / far }
    wake()
  })
  const up = () => {
    from = null
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
  }
  pad.addEventListener('pointerup', up)
  pad.addEventListener('pointercancel', up)
}

function wake() {
  loop ??= requestAnimationFrame(run)
}

function run(now) {
  loop = null
  if (!parts) return
  const steps = Math.min(4, (now - (paintedAt ?? now)) / 33)
  paintedAt = now
  const turn = Math.atan2(Math.sin(want - way), Math.cos(want - way)) * 0.4
  way += Math.max(-TURN, Math.min(TURN, turn)) * steps
  if (!ctx.reducedMotion) {
    // The eel stays in the middle and the water goes by.
    const far = (parts.button.classList.contains('is-down') ? 7 : 4) * steps
    const [dx, dy] = [Math.cos(way) * far, Math.sin(way) * far]
    for (let i = 0; i < trail.length; i += 2) {
      trail[i] -= dx
      trail[i + 1] -= dy
    }
    if (far > 0) trail.unshift(0, 0)
    if (trail.length > 240) trail.length = 240
  } else trail = straight(way)
  paint(now)
  if (swims() && !(ctx.reducedMotion && Math.abs(turn) < 0.01)) wake()
  else paintedAt = null
}

const straight = to => Array.from({ length: 44 }, (_, i) => -(i >> 1) * 8 * (i % 2 ? Math.sin(to) : Math.cos(to)))

function paint(now = 0) {
  const c = parts.eel.getContext('2d')
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, 480, 360)
  // In the middle of its body, so that it's all in the picture whichever way it goes.
  let k = 0
  for (let far = 0; far < LONG / 2 - 12 && k + 3 < trail.length; k += 2) far += Math.hypot(trail[k + 2] - trail[k], trail[k + 3] - trail[k + 1])
  const [mx, my] = [trail[k], trail[k + 1]]
  c.translate(240 - mx * 1.5, 180 - my * 1.5)
  c.scale(1.5, 1.5)
  drawEel(c, { way: trail, long: LONG, wide: 14, slot, look: held() ? want : null, face, still: ctx.reducedMotion || !swims(), time: now })
}

function say() {
  const { step, first, shared, longest, against } = view
  const words = {
    ready: 'This is your eel!',
    wait: 'Waiting for the others',
    play: held() ? '' : 'Point with your thumb!',
    count: first && shared ? 'You share first place!' : first ? (against ? 'You beat them all!' : 'You ate the most!') : `You grew to ${longest}!`,
  }[step]
  if (parts.words.textContent !== words) parts.words.textContent = words
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = view = face = loop = paintedAt = null
    way = want = 0

    trail = straight(0)
  },
  update(next) {
    const before = view
    view = next
    if (!face) {
      const img = ctx.art(view.you.avatar)
      img.onload = () => {
        // Small, on a canvas: drawing an SVG 60 times a second is slow.
        face = document.createElement('canvas')
        face.width = face.height = 128
        face.getContext('2d').drawImage(img, 0, 0, 128, 128)
        if (parts) paint()
      }
    }
    if (!parts || slot !== view.slot) build()
    root.classList.remove('is-ready', 'is-wait', 'is-play', 'is-count')
    root.classList.add(`is-${view.step}`)
    const counted = view.step === 'count' && view.points !== null
    parts.points.textContent = counted ? `+${view.points} ${view.points === 1 ? 'point' : 'points'}` : ''
    // The points are how long it grew and what it ate from others.
    const eaten = view.points - view.longest
    parts.more.textContent = !counted ? '' : eaten > 0 ? `+${eaten} from others${view.caught > 0 ? `, ${view.caught} caught` : ''}` : view.caught > 0 ? `You caught ${view.caught} ${view.caught === 1 ? 'eel' : 'eels'}.` : ''
    if (counted && view.first && before?.step === 'play') ctx.buzz(40)
    say()
    if (swims()) wake()
  },
  unmount() {
    clearTimeout(hint)
    cancelAnimationFrame(loop)
    loop = parts = null
  },
}
