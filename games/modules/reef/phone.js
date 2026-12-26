// The phone's part of Reef Run: the ENTIRE phone panel is one giant, joyful jump button.
// Tapping anywhere answers in < 16 ms with a bouncy runner leap and ripple ring, before the TV responds.
// Holding lifts the runner higher; tapping again mid-air gives a cute flutter wiggle!

import './screen.js' // For HafaReefArt only.

const { PAINTS, paintOf, drawRunner } = window.HafaReefArt

let root, ctx, parts, slot, view, face, loop, jumpState

function el(tag, className, text) {
  return ctx.el(tag, className, text)
}

function build() {
  slot = view.slot
  const look = PAINTS[slot % PAINTS.length]
  const pad = el('div', 'reef-pad')
  const jumpBtn = el('button', 'reef-jump')
  jumpBtn.type = 'button'
  jumpBtn.setAttribute('aria-label', `Jump button. Your runner: ${look.name}. Tap to jump, hold to jump higher, tap again in the air to flutter.`)
  jumpBtn.style.backgroundColor = look.deep

  const bg = document.createElement('canvas')
  bg.className = 'reef-bg'
  bg.setAttribute('aria-hidden', 'true')

  const ripple = el('div', 'reef-ripple')
  ripple.setAttribute('aria-hidden', 'true')

  const runner = document.createElement('canvas')
  runner.width = runner.height = 240
  runner.className = 'reef-me'
  runner.setAttribute('role', 'img')
  runner.setAttribute('aria-label', `Your runner: ${look.name}`)

  const words = el('p', 'reef-words', '')
  words.setAttribute('aria-live', 'polite')

  const hint = el('p', 'reef-hint', '')

  const card = el('div', 'reef-card')
  const big = el('p', 'reef-big', '')
  const sub = el('p', 'reef-sub', '')
  const got = el('p', 'reef-got', '')
  card.append(big, sub, got)

  jumpBtn.append(bg, ripple, runner, words, hint, card)
  pad.append(jumpBtn)
  root.replaceChildren(pad)

  parts = { pad, jumpBtn, bg, ripple, runner, words, hint, card, big, sub, got, pattern: null }
  ctx.input.pad(pad, { button: jumpBtn, look: false })

  jumpState = { y: 0, vy: 0, held: false, fluttered: false, rippleAt: 0 }
  bindFeedback(jumpBtn, bg)
  drawMe()
}

function drawPatternBg() {
  if (!parts) return
  const box = parts.jumpBtn.getBoundingClientRect()
  const w = Math.max(1, Math.round(box.width))
  const h = Math.max(1, Math.round(box.height))
  if (parts.bg.width === w && parts.bg.height === h && parts.pattern) return
  parts.bg.width = w
  parts.bg.height = h
  const c = parts.bg.getContext('2d')
  parts.pattern = paintOf(c, slot)
  c.clearRect(0, 0, w, h)
  // Soft patterned wave along the bottom edge so your colour & pattern are unmistakable.
  const top = h - Math.min(110, h * 0.22)
  c.fillStyle = parts.pattern
  c.beginPath()
  c.moveTo(0, top)
  c.bezierCurveTo(w * 0.28, top - 24, w * 0.56, top + 24, w, top - 6)
  c.lineTo(w, h)
  c.lineTo(0, h)
  c.closePath()
  c.fill()
}

function drawMe() {
  if (!parts) return
  const c = parts.runner.getContext('2d')
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, 240, 240)
  c.translate(120, 134)
  c.scale(1.85, 1.85)
  const pat = paintOf(c, slot)
  const stride = jumpState && jumpState.y < -4 ? 2 : 0
  drawRunner(c, slot, face?.complete && face.naturalWidth ? face : null, stride, pat)
}

function triggerJumpVisual() {
  if (!parts || ctx.reducedMotion) return
  const st = jumpState
  if (st.y >= -4) {
    st.vy = -12.5
    st.fluttered = false
  } else if (!st.fluttered) {
    st.vy = -9.2
    st.fluttered = true
  }
  st.held = true
  st.rippleAt = performance.now()
  parts.ripple.classList.remove('is-pop')
  void parts.ripple.offsetWidth
  parts.ripple.classList.add('is-pop')
  if (!loop) loop = requestAnimationFrame(animateJump)
}

function animateJump() {
  if (!parts) { loop = null; return }
  const st = jumpState
  const g = st.held && st.vy < 0 ? 0.48 : 0.92
  st.vy += g
  st.y += st.vy
  if (st.y >= 0) {
    st.y = 0
    st.vy = 0
    st.fluttered = false
    parts.runner.style.transform = ''
    drawMe()
    loop = null
    return
  }
  const tilt = st.fluttered ? -10 : st.vy < 0 ? -5 : 4
  parts.runner.style.transform = `translateY(${Math.max(-92, st.y).toFixed(1)}px) rotate(${tilt}deg)`
  drawMe()
  loop = requestAnimationFrame(animateJump)
}

function bindFeedback(jumpBtn) {
  const onDown = ev => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return
    triggerJumpVisual()
  }
  const onUp = () => {
    if (jumpState) jumpState.held = false
  }
  jumpBtn.addEventListener('pointerdown', onDown)
  jumpBtn.addEventListener('pointerup', onUp)
  jumpBtn.addEventListener('pointercancel', onUp)
  jumpBtn.addEventListener('click', ev => { if (ev.detail === 0) triggerJumpVisual() })
  const ro = new ResizeObserver(drawPatternBg)
  ro.observe(jumpBtn)
  parts.stopResize = () => ro.disconnect()
  drawPatternBg()
}

function ordinal(n) {
  if (n === 1) return '1st place!'
  if (n === 2) return '2nd place!'
  if (n === 3) return '3rd place!'
  return `${n}th place`
}

function pointsLine() {
  const pts = `+${view.points} ${view.points === 1 ? 'point' : 'points'}`
  return view.double ? `${pts}, double!` : pts
}

function say() {
  if (!parts || !view) return
  const words = {
    ready: 'Tap anywhere to jump!',
    play: 'TAP TO JUMP!',
    count: view.turtle ? 'Turtle rider!' : view.place === 1 ? 'You won the run!' : 'Nice run!',
  }[view.step] ?? ''
  const hint = {
    ready: 'Hold = jump higher. Tap again in the air = little extra jump.',
    play: 'Hold = jump higher. Tap again in the air = little extra jump.',
    count: '',
  }[view.step] ?? ''
  if (parts.words.textContent !== words) parts.words.textContent = words
  if (parts.hint.textContent !== hint) parts.hint.textContent = hint
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    parts = null
    face = null
    loop = null
    view = null
  },
  update(next) {
    const before = view?.step
    view = next
    if (!parts || slot !== view.slot) build()
    if (!face) {
      face = ctx.art(view.you.avatar)
      face.onload = drawMe
    }
    const { pad, card, big, sub, got } = parts
    pad.classList.remove('is-ready', 'is-play', 'is-count')
    pad.classList.add(`is-${view.step}`)
    card.hidden = view.step !== 'count'
    if (view.step === 'count') {
      big.textContent = view.place !== null ? ordinal(view.place) : 'Next run!'
      sub.textContent = `${view.shells ?? 0} ${view.shells === 1 ? 'shell' : 'shells'}`
      got.textContent = view.points !== null ? pointsLine() : ''
      if (before !== 'count' && view.place === 1) ctx.buzz(40)
    }
    say()
  },
  unmount() {
    cancelAnimationFrame(loop)
    parts?.stopResize?.()
    loop = null
    view = null
    parts = null
  },
}
