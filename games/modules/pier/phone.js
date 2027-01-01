// The phone's part of Pier Run. Before a run: who's the camera, or a thumb? The camera has a page of its own, /camera,
// and this one only leads there. During a run a thumb gets a pad and a big Jump button, and everybody else looks up.
//
// The figure on the pad moves with the thumb at once, before the TV answers.

import './screen.js' // For its pictures only.

const { PAINTS, drawBuddy } = window.HafaPierArt
const CAMERA_PAGE = '/camera'
const CAMERA_NOW = '/camera#now' // Turns the camera on without another button: whoever tapped here has said so.
const JUMP_MS = 620
const TALL = 300 // How high the picture of the figure is, in its own points, with room for a jump.
const PRACTICE = ['Slide to steer, down to duck', 'Tap Jump!', 'Slide down!', 'Slide this way!', 'Slide this way!']

let root, ctx, view, key, parts, slot
let hasCamera // Does this server have the camera's page? null until it has answered.
let numbers, waiting, painting, stops, thumbPad
let another // They want another phone or iPad to be the camera, and read how it gets in.
let closing // Telling the TV that the camera is off.
let pose // What the figure on the pad does: { side, duck, jumpAt }, and where it is on its way there.

const nameOf = id => {
  const player = view.players.find(other => other.id === id)
  return player ? ctx.name(player) : 'Somebody'
}

// ---------------------------------------------------------------- pieces

function button(text, className, tap) {
  const node = ctx.el('button', `btn ${className}`, text)
  node.type = 'button'
  node.addEventListener('click', () => tap(node))
  return node
}

// A tap that's sent. `act` notes the stage, so it's asked for here and not in the tap.
function sender(text, className, action, fields = {}) {
  const send = ctx.act(action)
  return button(text, className, async node => {
    node.disabled = true
    ctx.buzz(18)
    const { ok, code } = await send(fields)
    if (ok || !node.isConnected) return
    node.disabled = false
    if (code === 'already') Object.assign(parts.words, { textContent: 'Somebody was quicker!', hidden: false })
  })
}

function picture(high) {
  const canvas = document.createElement('canvas')
  const sharp = Math.min(3, window.devicePixelRatio || 1)
  canvas.className = 'pier-me'
  canvas.height = Math.round(high * sharp)
  canvas.width = canvas.height
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Your runner')
  return canvas
}

function paint(canvas, how, { high = 0, x = 0 } = {}) {
  const c = canvas.getContext('2d')
  const scale = canvas.height / TALL
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, canvas.width, canvas.height)
  c.setTransform(scale, 0, 0, scale, canvas.width / 2 + x * scale, (TALL - 18 - high) * scale)
  drawBuddy(c, slot, how)
}

// ---------------------------------------------------------------- the pages

function page(name, { title, words = '', face = {}, buttons = [], extra = null }) {
  const box = ctx.el('section', `pier-page is-${name}`)
  const me = picture(190)
  const line = ctx.el('p', 'pier-text', words)
  line.setAttribute('aria-live', 'polite')
  box.append(...(extra ? [] : [me]), ctx.el('h1', 'pier-head', title), line, ...(extra ? [extra] : []))
  const row = ctx.el('div', 'pier-buttons')
  row.append(...buttons)
  if (buttons.length > 0) box.append(row)
  root.replaceChildren(box)
  parts = { box, words: line, buttons }
  paint(me, { face: 'happy', left: 0.95, right: 0.3, ...face })
}

// It stays enabled: a phone that comes back from there may show this page just as it was.
const toCamera = text => button(text, 'btn-primary pier-big', () => location.assign(CAMERA_NOW))

function choose() {
  const { role, cameraId, off } = view
  if (cameraId !== null && role !== 'camera') {
    return page('watch', { title: 'Look at the TV!', words: `${nameOf(cameraId)} is getting the camera ready` })
  }
  const byThumb = [sender('No camera, my thumb', 'btn-secondary pier-small', 'thumb')]
  // The house's one camera comes by itself, or this says what it needs.
  const house = ctx.camera?.waits(view, { another, thumb: byThumb, redraw(to) { another = to; refresh() } })
  if (house) return page(another ? 'another' : 'choose', house)
  if (hasCamera === null) return page('choose', { title: 'One moment' })
  if (!hasCamera) {
    return page('choose', { title: 'Run on the pier!', words: 'Jump, duck and steer with your thumb.', buttons: [sender('Play with my thumb', 'btn-primary pier-big', 'thumb')] })
  }
  if (another) return howAnother()
  const box = ctx.el('section', 'pier-page is-which')
  const line = ctx.el('p', 'pier-text', off ? 'The camera is off.' : '')
  line.setAttribute('aria-live', 'polite')
  line.hidden = !off
  const here = button('', 'btn-primary pier-big', node => (ctx.camera ? void ctx.camera.use(node) : location.assign(CAMERA_NOW)))
  here.classList.add('pier-this')
  here.append(device(), ctx.el('span', '', isIPad() ? 'This iPad' : 'This phone'))
  const other = button('', 'btn-secondary pier-other', () => { another = true; refresh() })
  other.append(ctx.el('span', '', 'Another phone or iPad'), ctx.el('small', '', 'It scans a code'))
  const row = ctx.el('div', 'pier-buttons')
  row.append(here, other, ...byThumb)
  box.append(ctx.el('h1', 'pier-head', 'Which device is the camera?'), line, ctx.el('p', 'pier-safe', 'Clear the floor. Mind the ceiling fan. No socks.'), row)
  root.replaceChildren(box)
  parts = { box, words: line, buttons: [] }
}

// The same code is on the TV as long as the game has no camera.
function howAnother() {
  page('another', {
    title: 'Another phone or iPad', words: 'Scan this with it, here or on the TV. Then stand it under the TV.', extra: ctx.camera?.codeBox(),
    buttons: [button('Back', 'btn-secondary pier-small', () => { another = false; refresh() })],
  })
}

// An iPad can say it's a Mac. A Mac doesn't have a touch screen.
const isIPad = () => /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

function device() {
  const picture = ctx.el('span', 'pier-device')
  picture.setAttribute('aria-hidden', 'true')
  return picture
}

function watch() {
  if (view.role === 'camera') {
    return page('watch', { title: 'Your camera is closed', words: 'Open it, and lay this phone on its side under the TV again.', buttons: [toCamera('Open the camera again')] })
  }
  const title = view.step === 'run' && view.actorId ? `${nameOf(view.actorId)} is running!` : 'Look at the TV!'
  // The camera under the TV is on by itself, and somebody has only a thumb for it today.
  const byThumb = view.step === 'meet' && view.house && view.cameraId === null ? [sender('No camera, my thumb', 'btn-secondary pier-small', 'thumb')] : []
  return page('watch', { title, words: view.step === 'run' ? 'Clap, shout, help!' : 'Soon somebody runs.', face: { right: 0.95 }, buttons: byThumb })
}

function rest() {
  const { role, cleared, line, last, camera, cameraId, lost, actorId } = view
  const mine = role === 'thumb'
  const byCamera = camera || cameraId !== null // The house's own has no player.
  // Everybody has their turn, whoever's phone it is.
  const next = mine && view.next ? view.next[0] : null
  const buttons = []
  if (!last && !lost && (byCamera || mine)) buttons.push(sender(next ? `${nameOf(next)}\u2019s turn` : 'Run again', 'btn-primary pier-big', 'again'))
  if (!last && (!byCamera || lost) && !mine) buttons.push(sender('My turn!', 'btn-primary pier-big', 'thumb'))
  const again = lost && !last ? [sender('Choose the camera again', 'btn-secondary pier-small', 'camera', { on: 'no' })] : []
  const who = actorId && actorId !== view.you.id ? nameOf(actorId) : null
  page('rest', {
    title: cleared === null ? 'Ready for a run?' : `${cleared} cleared!`,
    words: last ? 'That was the last run.' : line ?? '',
    face: { left: 0.95, right: 0.95 },
    buttons: [...buttons, ...again],
  })
  parts.buttons = buttons // These wait for the breath.
  if (who && cleared !== null) parts.words.textContent = `${who}: ${line}`
  if (lost && !last) parts.box.append(ctx.el('p', 'pier-more', 'The camera is away. Is its screen still on?'))
  else if (camera && !last) parts.box.append(ctx.el('p', 'pier-more', 'Or both arms up, in front of the TV'))
}

// Nobody can go on before they've had their breath. The server has the last word.
function wait() {
  clearTimeout(waiting)
  if (view.step !== 'rest') return
  const isEarly = view.waitMs > 0
  for (const node of parts.buttons) node.disabled = isEarly
  if (isEarly) waiting = setTimeout(() => { for (const node of parts.buttons) node.disabled = false }, view.waitMs + 80)
}

// ---------------------------------------------------------------- the pad

function pad() {
  const look = PAINTS[slot]
  const surface = ctx.el('div', 'pier-pad')
  surface.setAttribute('role', 'application')
  surface.setAttribute('aria-label', 'Steering pad. Slide your thumb to step to the side, and down to duck.')
  surface.style.backgroundColor = look.deep
  surface.style.setProperty('--live-knob', look.colour)
  const me = picture(180)
  const words = ctx.el('p', 'pier-words', PRACTICE[0])
  words.setAttribute('aria-live', 'polite')
  const arrow = ctx.el('span', 'pier-arrow')
  arrow.setAttribute('aria-hidden', 'true')
  // The pad is only for the thumb. What tells it what to do is above, where neither the thumb nor its ring comes.
  const show = ctx.el('div', 'pier-show')
  show.style.backgroundColor = look.deep
  const figure = ctx.el('div', 'pier-figure')
  figure.append(me, arrow)
  show.append(figure, words)
  const side = ctx.el('div', 'pier-side')
  side.append(show, surface)
  const jump = ctx.el('button', 'pier-jump', 'Jump!')
  jump.type = 'button'
  jump.style.setProperty('--pier-colour', look.colour)
  root.replaceChildren(side, jump)
  parts = { surface, me, words, arrow, jump, buttons: [] }
  pose = { side: 0, duck: 0, jumpAt: null, now: { side: 0, duck: 0 } }
  numbers = null
  listen(surface, jump)
  thumbPad = ctx.input.pad(surface, { button: jump })
  move()
}

// The same thumb as the shared pad's: its centre is where it came down, and comes along at the end of the ring.
function listen(surface, jump) {
  let from = null
  const on = (node, type, run) => {
    node.addEventListener(type, run)
    stops.push(() => node.removeEventListener(type, run))
  }
  on(surface, 'pointerdown', ev => { from = { id: ev.pointerId, x: ev.clientX, y: ev.clientY } })
  on(surface, 'pointermove', ev => {
    if (from?.id !== ev.pointerId) return
    const most = parseFloat(surface.querySelector('.live-ring')?.style.getPropertyValue('--live-most')) || 72
    const [x, y] = [ev.clientX - from.x, ev.clientY - from.y]
    const far = Math.hypot(x, y)
    if (far > most) from = { ...from, x: ev.clientX - x * most / far, y: ev.clientY - y * most / far }
    const full = most * 0.86
    pose.side = Math.max(-1, Math.min(1, x / full))
    pose.duck = y > full * (pose.duck > 0 ? 0.5 : 0.7) ? 1 : 0
    move()
  })
  const up = ev => {
    if (from?.id !== ev.pointerId) return
    from = null
    Object.assign(pose, { side: 0, duck: 0 })
    move()
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(surface, type, up)
  const leap = () => {
    if (pose.jumpAt !== null) return
    pose.jumpAt = performance.now()
    move()
  }
  on(jump, 'pointerdown', leap)
  on(jump, 'click', ev => { if (ev.detail === 0) leap() })
}

function move() {
  painting ??= requestAnimationFrame(run)
}

function run(now) {
  painting = null
  if (!parts?.me || !pose) return
  const at = pose.now
  const quick = ctx.reducedMotion ? 1 : 0.4
  at.side += (pose.side - at.side) * quick
  at.duck += (pose.duck - at.duck) * quick
  const t = pose.jumpAt === null ? 1 : Math.max(0, now - pose.jumpAt) / JUMP_MS
  if (t >= 1) pose.jumpAt = null
  const isUp = t < 1
  const high = isUp ? 4 * t * (1 - t) * 70 : 0
  paint(parts.me, { face: 'back', duck: isUp ? 0 : at.duck, lean: at.side * 0.4, left: isUp ? 0.7 : 0, right: isUp ? 0.7 : 0, air: isUp }, { high, x: at.side * 70 })
  if (isUp || Math.abs(pose.side - at.side) > 0.01 || Math.abs(pose.duck - at.duck) > 0.01) move()
}

// ---------------------------------------------------------------- the shell's part

// This phone's camera ran on a page of its own, and here is another one: so it's off, whatever the TV still thinks.
// A word sent while a page goes away often doesn't get there.
async function closeCamera() {
  if (closing) return
  closing = true
  await ctx.act('camera')({ on: 'no' })
  closing = false
}

function build() {
  for (const stop of stops.splice(0)) stop()
  pose = null
  root.classList.remove('is-pad')
  if (view.step === 'run' && view.role === 'thumb') {
    root.classList.add('is-pad')
    pad()
  } else if (view.step === 'camera') choose()
  else if (view.step === 'rest') rest()
  else watch()
}

function refresh() {
  if (!view) return
  // Everybody sees themselves, but whoever only watches a run sees who's running.
  slot = (['meet', 'run'].includes(view.step) ? view.slot : view.you.colorSlot) % PAINTS.length
  if (view.step !== 'camera') another = false
  // Only what this page is about makes it new: somebody who comes or goes changes nothing under a thumb.
  if (view.role === 'camera' && !(view.step === 'rest' && view.last)) void closeCamera()
  const next = JSON.stringify([view.stageNumber, view.step, view.role, view.cameraId, view.off, view.last, view.lost, view.cleared, view.step === 'rest' ? view.next?.[0] : null, slot, view.you.isHost, ['camera', 'meet'].includes(view.step) ? view.house : null, view.step === 'camera' ? hasCamera : null, another])
  if (next !== key) {
    key = next
    build()
  }
  wait()
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    view = key = parts = pose = numbers = painting = waiting = null
    closing = another = false
    stops = []
    hasCamera = null
    // A server without the model of a body has no such page. Then there's only the thumb.
    fetch(CAMERA_PAGE, { cache: 'no-store' }).then(res => res.ok, () => false).then(there => {
      hasCamera = there
      if (parts || view) refresh()
    })
  },
  update(next) {
    view = next
    refresh()
  },
  // [how many, hits, what to do now, or that the practice is over]
  note(next) {
    if (!next || !pose) return
    const [cleared, hits, hint] = next
    if (numbers && hits > numbers[1]) ctx.buzz([40, 50, 40])
    else if (numbers && cleared > numbers[0]) ctx.buzz(14)
    numbers = next
    parts.words.textContent = PRACTICE[hint] ?? (cleared > 0 ? `${cleared} cleared` : 'Now it counts!')
    thumbPad?.rest() // The words may take another line now, and the pad begins below them.
    parts.arrow.className = `pier-arrow${hint === 2 ? ' is-down' : hint === 3 ? ' is-back' : hint === 4 ? ' is-on' : ''}`
    parts.jump.classList.toggle('is-now', hint === 1)
  },
  unmount() {
    clearTimeout(waiting)
    cancelAnimationFrame(painting)
    for (const stop of stops.splice(0)) stop()
    view = parts = pose = null
  },
}
