// The phone's part of Coconut Catch: the whole panel is one strip of beach, and the player's own basket follows the
// thumb on it at once, before the TV answers. The basket on the TV goes to the same place.
//
// The pad stays from the first screen to the last, so a small child never has to let go between waves.

import './screen.js' // For its pictures only.

const { PAINTS, drawBasket, phoneToTouch } = window.HafaCoconutArt
const HINT_MS = 2_500
const SIZE = { width: 260, height: 190 } // of the picture. phone.css says how big it's shown.

let root, ctx, parts, slot, view, face, hint, stops
let touched = false // In this wave. Until then the basket catches nothing, and it's pale here and on the TV.

const el = (tag, className, text = '') => ctx.el(tag, className, text)

function build() {
  for (const stop of stops) stop()
  stops = []
  slot = view.slot
  ctx.input.stop()
  const pad = el('div', 'coconut-pad')
  const words = el('p', 'coconut-say')
  words.setAttribute('aria-live', 'polite')
  const track = el('div', 'coconut-track')
  track.setAttribute('aria-hidden', 'true')
  const basket = document.createElement('canvas')
  Object.assign(basket, SIZE)
  basket.className = 'coconut-basket'
  basket.setAttribute('role', 'img')
  basket.setAttribute('aria-label', `Your basket: ${PAINTS[slot].name}`)
  const touch = phoneToTouch(4)
  touch.className = 'coconut-touch'
  touch.setAttribute('aria-hidden', 'true')
  const me = el('div', 'coconut-me')
  // Which way it goes, for somebody who can't read yet. Gone while a thumb is on it.
  me.append(el('span', 'coconut-way is-left'), basket, touch, el('span', 'coconut-way is-right'))
  const card = el('div', 'coconut-card')
  const big = el('p', 'coconut-big')
  const note = el('p', 'coconut-note')
  const total = el('p', 'coconut-note is-total')
  card.append(big, note, total)
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Beach. Slide your thumb left and right and your basket goes to the same place.')
  pad.style.setProperty('--coconut-deep', PAINTS[slot].deep)
  pad.style.setProperty('--coconut-light', PAINTS[slot].light)
  pad.append(words, card, track, me)
  root.replaceChildren(pad)
  parts = { pad, words, me, basket, card, big, note, total }
  ctx.input.pad(pad, { slide: true, look: false })
  follow(pad)
  drawMe()
}

function drawMe() {
  const c = parts.basket.getContext('2d')
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, SIZE.width, SIZE.height)
  c.translate(130, 84)
  c.scale(1.45, 1.45)
  drawBasket(c, slot, face?.complete && face.naturalWidth ? face : null, 50)
}

// The basket under the thumb, here on the phone. It stays where it was let go, as on the TV.
function follow(pad) {
  let box = pad.getBoundingClientRect()
  let at = 0.5
  const place = () => {
    const half = parts.basket.offsetWidth * 0.3 // The picture has room around it.
    const x = Math.max(half, Math.min(box.width - half, at * box.width))
    parts.me.style.transform = `translateX(${(x - box.width / 2).toFixed(1)}px)`
  }
  const move = ev => {
    if (!held()) return
    at = (ev.clientX - box.left) / box.width
    place()
  }
  const down = ev => {
    box = pad.getBoundingClientRect()
    clearTimeout(hint)
    touchedNow()
    move(ev)
    say()
  }
  const up = () => {
    clearTimeout(hint)
    hint = setTimeout(say, HINT_MS)
  }
  for (const [type, handler] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]]) {
    pad.addEventListener(type, handler)
  }
  const size = new ResizeObserver(() => {
    box = pad.getBoundingClientRect()
    place()
  })
  size.observe(pad)
  stops.push(() => size.disconnect())
}

const held = () => parts.pad.classList.contains('is-held')
const coconuts = n => (n === 1 ? 'coconut' : 'coconuts')

// A page that is loaded again in the middle of a wave still knows, as the TV does. Only the last wave touched is kept.
const TOUCHED = 'coconut-touched'
const thisWave = () => `${view.you.id} ${view.stageNumber}`

function touchedNow() {
  touched = true
  if (view.step !== 'play') return
  try { sessionStorage.setItem(TOUCHED, thisWave()) } catch {}
}

function wasTouched() {
  try { return sessionStorage.getItem(TOUCHED) === thisWave() } catch { return false }
}

function say() {
  if (!parts) return
  const words = {
    ready: 'This is your basket!',
    play: held() ? '' : ctx.keys ? 'Press an arrow key!' : touched ? 'Slide your thumb!' : 'Touch here to play!',
    tally: ctx.far ? 'Look at the picture!' : 'Look at the TV!',
    count: view.first ? 'You have the most!' : 'You caught',
    titles: 'Your title',
  }[view.step]
  if (parts.words.textContent !== words) parts.words.textContent = words
  parts.pad.classList.toggle('is-waiting', view.step === 'play' && !touched)
}

function fillCard() {
  const { card, big, note, total } = parts
  card.hidden = view.step !== 'count' && view.step !== 'titles'
  card.classList.toggle('is-title', view.step === 'titles')
  if (view.step === 'count') {
    big.textContent = String(view.caught)
    note.textContent = view.golden > 0 ? `${coconuts(view.caught)}, ${view.golden} golden!` : coconuts(view.caught)
    total.textContent = view.total > view.caught ? `${view.total} in all` : ''
  }
  if (view.step === 'titles') {
    big.textContent = view.title
    note.textContent = view.note
    total.textContent = `${view.total} ${coconuts(view.total)} in all`
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    face = null
    stops = []
  },
  update(next) {
    const before = view?.step
    const isNew = view?.stageNumber !== next.stageNumber // A skipped wave goes straight to the next one.
    view = next
    if (!parts || slot !== view.slot) build()
    if (!face) {
      face = ctx.art(view.you.avatar)
      face.onload = () => { if (parts) drawMe() }
    }
    const { pad } = parts
    if (isNew && view.step === 'play') {
      touched = wasTouched()
      if (held()) touchedNow()
    }
    pad.classList.remove('is-ready', 'is-play', 'is-tally', 'is-count', 'is-titles')
    pad.classList.add(`is-${view.step}`)
    fillCard()
    say()
    if (before !== view.step && (view.step === 'titles' || view.first)) ctx.buzz(40)
  },
  unmount() {
    clearTimeout(hint)
    for (const stop of stops) stop()
    view = null
    parts = null
  },
}
