// The phone's part of Beach Ball: a pad for one thumb, which way their goal is, and one big button. The button fills
// up while it's down, so everybody sees how hard the kick will be before the TV shows it.
//
// The pad stays from the first screen to the last, so nobody has to let go between kick-offs.

import './screen.js' // For its pictures only.

const { TEAMS, PLAYERS, makeCrab } = window.HafaBallArt

let root, ctx, parts, look, view, art, filling, stopPad
const fingers = new Set() // On the button. Each one that comes down kicks and starts again, and the last one to go kicks.

const lookOf = ({ slot, team }) => `${slot}/${team}`

function build() {
  fingers.clear()
  stopPad?.() // Somebody changed over: the old pad listens no more.
  look = lookOf(view)
  const team = TEAMS[view.team]
  // Coral plays to the right and lagoon to the left, the same as on the TV.
  const pad = ctx.el('div', `ball-pad ${view.team === 0 ? 'is-right' : 'is-left'}`)
  const crab = document.createElement('canvas')
  crab.width = crab.height = 320
  crab.className = 'ball-me'
  crab.setAttribute('role', 'img')
  crab.setAttribute('aria-label', `Your crab: ${team.name}, with ${team.band}, and a ring that is ${PLAYERS[view.slot].name.split(' with')[0]}`)
  const words = ctx.el('p', 'ball-words', '')
  words.setAttribute('aria-live', 'polite')
  const more = ctx.el('p', 'ball-more', '')
  const way = ctx.el('div', 'ball-way')
  way.setAttribute('aria-hidden', 'true')
  way.append(ctx.el('span', 'ball-way-arrow'), ctx.el('span', 'ball-way-word', 'Their goal'))
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', `Steering pad. Slide your thumb and your crab runs that way. Their goal is on the ${view.team === 0 ? 'right' : 'left'}.`)
  pad.style.backgroundColor = team.deep
  pad.style.setProperty('--live-knob', team.colour)
  pad.append(crab, words, more, way)
  const button = ctx.el('button', 'ball-kick')
  button.type = 'button'
  const fill = ctx.el('span', 'ball-fill')
  fill.setAttribute('aria-hidden', 'true')
  const label = ctx.el('span', 'ball-label', 'Kick!')
  const hint = ctx.el('span', 'ball-hint', 'Hold for more')
  button.append(fill, label, hint)
  root.replaceChildren(pad, button)
  parts = { pad, crab, words, more, button, fill, hint }
  stopPad = ctx.input.pad(pad, { button })
  button.addEventListener('pointerdown', charge)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, lift)
  drawMe()
}

const loaded = img => img?.complete && img.naturalWidth > 0

function drawMe() {
  if (!parts || !loaded(art.shape) || !loaded(art.lines)) return
  const c = parts.crab.getContext('2d')
  c.clearRect(0, 0, 320, 320)
  c.drawImage(makeCrab(art, view.slot, view.team, loaded(art.face) ? art.face : null, 320), 0, 0)
}

// Not `disabled`: a finger that is still on it must be able to let go.
const kicks = () => view.step === 'ready' || view.step === 'play'

function charge(ev) {
  if (ev.isPrimary) fingers.clear()
  fingers.add(ev.pointerId)
  filling?.cancel()
  filling = null
  if (!kicks()) return
  filling = parts.fill.animate([{ transform: 'scaleX(0.08)' }, { transform: 'scaleX(1)' }], { duration: view.fullMs, easing: 'linear', fill: 'forwards' })
}

function lift(ev) {
  if (fingers.delete(ev.pointerId) && fingers.size === 0) letGo()
}

function letGo() {
  if (!filling) return
  filling.cancel()
  filling = null
  if (view.step === 'play' && !ctx.reducedMotion) {
    parts.crab.animate([{ scale: 1 }, { scale: '1.15 0.85' }, { scale: 1.15 }, { scale: 1 }], { duration: 260, easing: 'ease-out' })
  }
}

function wordsNow() {
  const { step, team, score, points, goals, small, moved } = view
  const [mine, theirs] = team === 0 ? score : [...score].reverse()
  const name = TEAMS[team].name
  if (step === 'ready') return [`You're ${name}!`, 'Push the ball into their goal']
  if (step === 'wait') return ['Waiting for the others', '']
  if (step === 'half') return [mine > theirs ? 'You lead!' : mine < theirs ? 'Catch up!' : 'All level!', `${mine}\u00a0to\u00a0${theirs}`]
  if (step === 'end') return [mine > theirs ? 'You won!' : mine < theirs ? 'Good game!' : 'All level!', points === null ? `${mine}\u00a0to\u00a0${theirs}` : `+${points} points`]
  if (moved) return [`Now you're ${name}!`, 'To make the teams even']
  if (view.extra) return ['Next goal wins!', '']
  if (small === team) return [`${name} ${mine}\u00a0to\u00a0${theirs}`, 'You\'re one fewer, so your goal is smaller']
  return [`${name} ${mine}\u00a0to\u00a0${theirs}`, goals > 0 ? `${goals} by you!` : '']
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = view = filling = stopPad = null
    look = ''
    art = { shape: ctx.art('art/crab.svg'), lines: ctx.art('art/crab-lines.svg'), face: null }
    art.shape.onload = art.lines.onload = drawMe
  },
  update(next) {
    const before = view
    view = next
    if (!art.face) {
      art.face = ctx.art(view.you.avatar)
      art.face.onload = drawMe
    }
    if (!parts || look !== lookOf(view)) build()
    root.classList.remove('is-ready', 'is-wait', 'is-play', 'is-half', 'is-end')
    root.classList.add(`is-${view.step}`)
    parts.button.setAttribute('aria-disabled', String(!kicks()))
    if (!kicks()) letGo()
    const [words, more] = wordsNow()
    if (parts.words.textContent !== words) parts.words.textContent = words
    parts.more.textContent = more
    if (before && (view.goals > before.goals || (view.step === 'end' && before.step !== 'end'))) ctx.buzz(40)
  },
  unmount() {
    fingers.clear()
    stopPad?.()
    filling?.cancel()
    parts = filling = stopPad = null
  },
}
