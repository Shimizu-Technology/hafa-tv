// The phone's part of Coconut Boom: a big thumb pad and one Drop button.
// The crab leans with your thumb and hops when you tap Drop, so something answers right away.
// The pad stays from the first screen to the last so nobody has to lift their thumb between rounds.

import './screen.js' // For its crab art only.

const { COLOURS, makeCrab } = window.HafaBoomArt
const HINT_MS = 2_500
const LEAN = 58

let root, ctx, parts, slot, little, view, art, hint, goAt, liveNote, hadHelmet, savedNotice, savedTimer

function build() {
  slot = view.slot
  little = Boolean(view.little)
  const look = COLOURS[slot]
  const pad = ctx.el('div', 'boom-pad')
  const crab = document.createElement('canvas')
  crab.width = crab.height = 320
  crab.className = 'boom-me'
  crab.setAttribute('role', 'img')
  crab.setAttribute('aria-label', `Your crab: ${look.name}${little ? ', with a coconut helmet' : ''}`)
  const words = ctx.el('p', 'boom-words', '')
  words.setAttribute('aria-live', 'polite')
  const sub = ctx.el('p', 'boom-sub', '')
  const points = ctx.el('p', 'boom-got', '')
  pad.setAttribute('role', 'application')
  pad.setAttribute('aria-label', 'Steering pad. Slide your thumb to glide through the maze.')
  pad.style.backgroundColor = look.deep
  pad.style.setProperty('--live-knob', look.colour)
  pad.append(crab, words, sub, points)

  const button = ctx.el('button', 'boom-drop')
  button.type = 'button'
  button.setAttribute('aria-label', 'Drop a coconut, or throw one as a ghost')
  const refill = ctx.el('span', 'boom-refill')
  refill.setAttribute('aria-hidden', 'true')
  const label = ctx.el('span', 'boom-label', 'Drop!')
  button.append(refill, label)

  root.replaceChildren(pad, button)
  parts = { pad, crab, words, sub, points, button, refill, label, fills: [] }
  parts.live = ctx.input.pad(pad, { button, below: sub })
  lean(pad, crab)
  button.addEventListener('pointerdown', dropped)
  button.addEventListener('click', ev => { if (ev.detail === 0) dropped() })
  drawMe()
}

const loaded = img => img?.complete && img.naturalWidth > 0

function drawMe() {
  if (!parts || !loaded(art.shape) || !loaded(art.lines)) return
  const c = parts.crab.getContext('2d')
  c.clearRect(0, 0, 320, 320)
  const helmetOn = liveNote ? liveNote[2] === 1 : little
  c.drawImage(makeCrab(art, slot, loaded(art.face) ? art.face : null, 320, helmetOn), 0, 0)
}

function lean(pad, crab) {
  let from = null
  const to = (x, y) => {
    crab.style.transform = ctx.reducedMotion ? '' : `translate(${x * 16}px, ${y * 12}px) rotate(${x * 9}deg)`
  }
  pad.addEventListener('pointerdown', ev => {
    from = { x: ev.clientX, y: ev.clientY }
    clearTimeout(hint)
    say()
  })
  pad.addEventListener('pointermove', ev => {
    if (!from || !held()) return
    const dx = ev.clientX - from.x
    const dy = ev.clientY - from.y
    const far = Math.max(LEAN, Math.hypot(dx, dy))
    to(dx / far, dy / far)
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

function dropped() {
  if (view.step !== 'play') return
  if (!ctx.reducedMotion) {
    parts.crab.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.14, 0.84)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }],
      { duration: 240, easing: 'ease-out' },
    )
  }
  if (performance.now() >= goAt) ctx.buzz(15)
}

function fill(duration) {
  goAt = performance.now() + duration
  if (duration <= 0) return
  parts.fills.push(parts.refill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration, easing: 'linear' }))
}

const held = () => parts.pad.classList.contains('is-held')

function countHeadline() {
  if (view.points === null) return 'Look at the TV!'
  if (view.won) return view.shared ? 'You share the beach!' : 'Last crab standing!'
  if (view.place === 2) return 'Second place!'
  if (view.place === 3) return 'Third place!'
  if (view.hits > 0) return `Splashed ${view.hits} ${view.hits === 1 ? 'crab' : 'crabs'}!`
  return view.lastRound ? 'Splashed! Final scores next!' : 'Splashed! Next round!'
}

function say() {
  if (!parts || !view) return
  const ghost = view.step === 'play' && (liveNote ? liveNote[0] === 1 : Boolean(view.off))
  const comeback = view.step === 'play' && liveNote !== null && liveNote[0] === 0 && liveNote[1] === 1
  const helmetLost = view.step === 'play' && (little || hadHelmet) && liveNote !== null && liveNote[0] === 0 && liveNote[2] === 0
  const words = {
    ready: 'This is your crab!',
    wait: 'Waiting for the others',
    play: ghost ? 'You’re a ghost!' : comeback ? "You're back in!" : helmetLost ? 'Helmet gone, careful!' : savedNotice || (held() ? 'Drop a coconut, then run!' : 'Slide your thumb!'),
    count: countHeadline(),
  }[view.step] ?? ''
  const sub = {
    ready: view.little ? 'Your own coconuts can’t get you 4 times. Watch out for the others!' : 'Drop a coconut, then run!',
    wait: '',
    play: ghost ? 'Move along the edge. Hit someone to come back!' : 'Out? Throw coconuts from the edge!',
    count: view.hits > 0 ? `${view.hits} ${view.hits === 1 ? 'hit' : 'hits'} this round` : '',
  }[view.step] ?? ''
  const btnText = ghost ? 'Throw!' : 'Drop!'
  root.classList.toggle('is-ghost', ghost)
  if (parts.label.textContent !== btnText) parts.label.textContent = btnText
  if (parts.words.textContent !== words) parts.words.textContent = words
  if (parts.sub.textContent !== sub) {
    parts.sub.textContent = sub
    parts.live?.rest?.()
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    view = null
    liveNote = null
    hadHelmet = false
    savedNotice = ''
    savedTimer = null
    goAt = 0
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
    if (!parts || slot !== view.slot || little !== Boolean(view.little)) build()
    if (view.step === 'play' && before?.stageNumber !== view.stageNumber) {
      liveNote = null
      hadHelmet = Boolean(view.little)
      clearTimeout(savedTimer)
      savedNotice = ''
      for (const old of parts.fills.splice(0)) old.cancel()
      fill(view.goMs)
      drawMe()
    }
    root.classList.remove('is-ready', 'is-wait', 'is-play', 'is-count')
    root.classList.add(`is-${view.step}`)
    const counted = view.step === 'count' && view.points > 0
    parts.points.textContent = counted ? `+${view.points} ${view.points === 1 ? 'point' : 'points'}` : ''
    if (counted && view.won && before?.step === 'play') ctx.buzz(40)
    say()
  },
  note(numbers) {
    const prev = liveNote
    liveNote = numbers
    if (numbers && numbers[2] === 1) hadHelmet = true
    if (!parts || !view) return
    const prevGhost = prev ? prev[0] === 1 : Boolean(view.off)
    const nextGhost = numbers ? numbers[0] === 1 : Boolean(view.off)
    const prevHelmet = prev ? prev[2] === 1 : little
    const nextHelmet = numbers ? numbers[2] === 1 : little
    const prevOwn = prev && prev.length > 3 ? prev[3] : null
    const nextOwn = numbers && numbers.length > 3 ? numbers[3] : null
    if (numbers && nextGhost && !prevGhost) ctx.buzz(30)
    else if (numbers && !nextGhost && prevGhost) ctx.buzz(40)
    else if (numbers && nextHelmet && prevOwn !== null && nextOwn !== null && nextOwn < prevOwn) {
      ctx.buzz(20)
      savedNotice = `Helmet saved you! ${nextOwn} left`
      clearTimeout(savedTimer)
      savedTimer = setTimeout(() => { savedNotice = ''; say() }, 2_000)
    }
    if (!numbers || !nextHelmet) {
      clearTimeout(savedTimer)
      savedNotice = ''
    }
    if (prevHelmet !== nextHelmet) drawMe()
    say()
  },
  unmount() {
    clearTimeout(hint)
    clearTimeout(savedTimer)
    liveNote = null
    hadHelmet = false
    savedNotice = ''
    parts = null
  },
}
