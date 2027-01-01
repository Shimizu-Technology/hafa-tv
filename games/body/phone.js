// The phone's part of every body game. Before a round: which device is the camera? The camera has a page of its own,
// /camera, and this one only leads there. During a round everybody looks at the TV, or a thumb gets a pad.
//
// A game's own phone.js is two lines:
//   import { bodyPhone } from './body.js'
//   export default bodyPhone({ hello: 'Reach for the stars!', cheer: 'Clap, shout, help!' })
// A game with "thumb": true in its rules says what the pad does too: thumb: { words: 'Slide to reach', button: 'Jump!' }

import './body-art.js'

const { PAINTS, drawBuddy } = window.HafaBodyArt
const CAMERA_PAGE = '/camera'
const CAMERA_NOW = '/camera#now' // Turns the camera on without another button: whoever tapped here has said so.
const SLOW_MS = 4_000 // The question whether there is a camera page isn't answered for so long.
const TALL = 260 // How high the picture of the beast is, in its own points.

// An iPad can say it's a Mac. A Mac doesn't have a touch screen.
const isIPad = () => /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

export function bodyPhone({ hello, cheer, thumb: pad = null }) {
  let root, ctx, view, key, parts
  let hasCamera // Does this server have the camera's page? null until it has answered, 'late' when it didn't in time.
  let asked // Each time it's asked, so that a late answer is only for the last time.
  let waiting
  let another // They want another phone or iPad to be the camera, and read how it gets in.
  let leavePad = null
  let closing // Telling the TV that the camera is off.

  const nameOf = id => {
    const player = view.players.find(other => other.id === id)
    return player ? ctx.name(player) : 'Somebody'
  }

  // -------------------------------------------------------------- pieces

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

  function beast(face) {
    const canvas = document.createElement('canvas')
    const sharp = Math.min(3, window.devicePixelRatio || 1)
    canvas.className = 'body-me'
    canvas.width = canvas.height = Math.round(190 * sharp)
    canvas.setAttribute('aria-hidden', 'true')
    const c = canvas.getContext('2d')
    const scale = canvas.height / TALL
    c.setTransform(scale, 0, 0, scale, canvas.width / 2, (TALL - 18) * scale)
    drawBuddy(c, view.you.colorSlot % PAINTS.length, { face: 'happy', left: 0.95, right: 0.3, ...face })
    return canvas
  }

  function page(name, { title, words = '', face, buttons = [], extra = null }) {
    const box = ctx.el('section', `body-page is-${name}`)
    const line = ctx.el('p', 'body-text', words)
    line.setAttribute('aria-live', 'polite')
    box.append(...(extra ? [] : [beast(face)]), ctx.el('h1', 'body-head', title), line, ...(extra ? [extra] : []))
    const row = ctx.el('div', 'body-buttons')
    row.append(...buttons)
    if (buttons.length > 0) box.append(row)
    root.replaceChildren(box)
    parts = { box, words: line, buttons }
  }

  // It stays enabled: a phone that comes back from there may show this page just as it was.
  const toCamera = text => button(text, 'btn-primary body-big', () => location.assign(CAMERA_NOW))

  // -------------------------------------------------------------- the pages

  function choose() {
    const { cameraId, off, thumb, body } = view
    if (cameraId !== null && body.role !== 'camera') {
      return page('watch', { title: 'Look at the TV!', words: `${nameOf(cameraId)} is getting the camera ready` })
    }
    // Whoever plays with a thumb needn't wait for the answer.
    const byThumb = thumb ? [sender('No camera, my thumb', 'btn-secondary body-small', 'thumb')] : []
    // The house's one camera comes by itself, or this says what it needs.
    const house = ctx.camera?.waits(view, { another, thumb: byThumb, redraw(to) { another = to; refresh() } })
    if (house) return page(another ? 'another' : 'choose', house)
    if (hasCamera === null) return page('choose', { title: 'One moment', buttons: byThumb })
    if (hasCamera === 'late') {
      return page('choose', { title: 'The camera page is slow', words: 'Is this phone on the Wi-Fi at home?', buttons: [button('Try again', 'btn-primary body-big', askForCamera), ...byThumb] })
    }
    if (!hasCamera) {
      // A server without the model of a body has no camera page. Then there's only the thumb, if the game has one.
      return thumb
        ? page('choose', { title: hello, words: 'Play it with your thumb.', buttons: [sender('Play with my thumb', 'btn-primary body-big', 'thumb')] })
        : page('choose', { title: 'This game needs a camera', words: 'It plays with your whole body, and this TV can\u2019t use a camera yet. Pick another game for now.', face: { left: 0.2, right: 0.2 } })
    }
    if (another) return howAnother()
    const box = ctx.el('section', 'body-page is-which')
    const line = ctx.el('p', 'body-text', off ? 'The camera is off.' : '')
    line.setAttribute('aria-live', 'polite')
    line.hidden = !off
    const here = button('', 'btn-primary body-big', node => (ctx.camera ? void ctx.camera.use(node) : location.assign(CAMERA_NOW)))
    here.classList.add('body-this')
    const device = ctx.el('span', 'body-device')
    device.setAttribute('aria-hidden', 'true')
    here.append(device, ctx.el('span', '', isIPad() ? 'This iPad' : 'This phone'))
    const other = button('', 'btn-secondary body-other', () => { another = true; refresh() })
    other.append(ctx.el('span', '', 'Another phone or iPad'), ctx.el('small', '', 'It scans a code'))
    const row = ctx.el('div', 'body-buttons')
    row.append(here, other, ...byThumb)
    box.append(ctx.el('h1', 'body-head', 'Which device is the camera?'), line, ctx.el('p', 'body-safe', 'Clear the floor. Mind the ceiling fan. No socks.'), row)
    root.replaceChildren(box)
    parts = { box, words: line, buttons: [] }
  }

  // The same code is on the TV as long as the game has no camera.
  function howAnother() {
    page('another', {
      title: 'Another phone or iPad', words: 'Scan this with it, here or on the TV. Then stand it under the TV.', extra: ctx.camera?.codeBox(),
      buttons: [button('Back', 'btn-secondary body-small', () => { another = false; refresh() })],
    })
  }

  function watch() {
    if (view.body.role === 'camera') {
      return page('watch', { title: 'Your camera is closed', words: 'Open it, and lay this phone under the TV again.', buttons: [toCamera('Open the camera again')] })
    }
    const isOn = view.step === 'play'
    // The camera under the TV is on by itself, and somebody has only a thumb for it today.
    const byThumb = view.step === 'meet' && view.house && view.cameraId === null && view.thumb ? [sender('No camera, my thumb', 'btn-secondary body-small', 'thumb')] : []
    const title = isOn && view.actorId ? `${nameOf(view.actorId)} is playing!` : 'Look at the TV!'
    page('watch', { title, words: isOn ? cheer : 'It starts in a moment.', face: { right: 0.95 }, buttons: byThumb })
  }

  // Everybody has their turn, whoever's phone it is.
  const nextOne = () => (view.body.role === 'thumb' && view.next && view.next[0]) || null
  const turnOf = id => `${nameOf(id)}\u2019s turn`

  function rest() {
    const { score, unit, line, last, camera, cameraId, lost, actorId, thumb, body } = view
    const mine = body.role === 'thumb'
    const byCamera = camera || cameraId !== null // The house's own has no player.
    const buttons = []
    if (!last && !lost && (byCamera || mine)) buttons.push(sender(nextOne() ? turnOf(nextOne()) : 'Play again', 'btn-primary body-big', 'again'))
    if (!last && thumb && (!byCamera || lost) && !mine) buttons.push(sender('My turn!', 'btn-primary body-big', 'thumb'))
    const another = lost && !last ? [sender('Choose the camera again', 'btn-secondary body-small', 'camera', { on: 'no' })] : []
    const who = actorId && actorId !== view.you.id ? `${nameOf(actorId)}: ` : ''
    page('rest', {
      title: score === null ? 'Ready?' : `${score} ${unit[score === 1 ? 0 : 1]}!`,
      words: last ? 'That was the last round.' : line === null ? '' : `${who}${line}`,
      face: { left: 0.95, right: 0.95 },
      buttons: [...buttons, ...another],
    })
    parts.buttons = buttons // These wait for the breath.
    if (lost && !last) parts.box.append(ctx.el('p', 'body-more', 'The camera is away. Is its screen still on?'))
    else if (camera && !last) parts.box.append(ctx.el('p', 'body-more', 'Or both arms up, in front of the TV'))
  }

  // Nobody can go on before they've had their breath. The server has the last word.
  function wait() {
    clearTimeout(waiting)
    if (view.step !== 'rest') return
    const isEarly = view.waitMs > 0
    for (const node of parts.buttons) node.disabled = isEarly
    if (isEarly) waiting = setTimeout(() => { for (const node of parts.buttons) node.disabled = false }, view.waitMs + 80)
  }

  function thumbPad() {
    const { words: how, button: name } = pad ?? { words: 'Slide your thumb' } // The loader wants one, and may be fooled.
    const words = view.actorId && view.actorId !== view.you.id ? `${nameOf(view.actorId)}: ${how}` : how
    const look = PAINTS[view.slot % PAINTS.length]
    const surface = ctx.el('div', 'body-pad')
    surface.setAttribute('role', 'application')
    surface.setAttribute('aria-label', `Pad. ${words}`)
    surface.style.backgroundColor = look.deep
    surface.style.setProperty('--live-knob', look.colour)
    const press = name ? ctx.el('button', 'body-press', name) : null
    if (press) press.type = 'button'
    root.replaceChildren(ctx.el('p', 'body-words', words), surface, ...(press ? [press] : []))
    parts = { buttons: [] }
    if (pad?.mount) leavePad = pad.mount(surface, ctx, view)
    else ctx.input.pad(surface, press ? { button: press } : {})
  }

  // -------------------------------------------------------------- the shell's part

  // Without an answer the page says so, and what to do. A server that has none answers at once.
  function askForCamera() {
    const question = asked = {}
    const answer = there => {
      if (asked !== question) return
      clearTimeout(late)
      hasCamera = there
      refresh()
    }
    const late = setTimeout(() => answer('late'), SLOW_MS)
    hasCamera = null
    refresh()
    fetch(CAMERA_PAGE, { cache: 'no-store' }).then(res => answer(res.ok), () => answer('late'))
  }

  // This phone's camera ran on a page of its own, and here is another one: so it's off, whatever the TV still thinks.
  // A word sent while a page goes away often doesn't get there.
  async function closeCamera() {
    if (closing) return
    closing = true
    await ctx.act('camera')({ on: 'no' })
    closing = false
  }

  function build() {
    leavePad?.()
    leavePad = null
    const isPad = view.step === 'play' && view.body.role === 'thumb'
    root.classList.toggle('is-pad', isPad)
    if (isPad) thumbPad()
    else if (view.step === 'camera') choose()
    else if (view.step === 'rest') rest()
    else watch()
  }

  function refresh() {
    if (!view) return
    const { step, body, last } = view
    if (step !== 'camera') another = false
    if (body.role === 'camera' && !(step === 'rest' && last)) void closeCamera()
    // Only what this page is about makes it new: somebody who comes or goes changes nothing under a thumb.
    const next = JSON.stringify([view.stageNumber, step, body.role, view.cameraId, view.off, last, view.lost, view.score, nextOne(), view.you.colorSlot, view.you.isHost, step === 'camera' || step === 'meet' ? view.house : null, step === 'camera' ? hasCamera : null, another])
    if (next !== key) {
      key = next
      build()
    }
    wait()
  }

  return {
    mount(to, tools) {
      root = to
      ctx = tools
      view = key = parts = waiting = null
      closing = another = false
      askForCamera()
    },
    update(next) {
      view = next
      refresh()
    },
    unmount() {
      leavePad?.()
      leavePad = null
      clearTimeout(waiting)
      view = parts = asked = null
    },
  }
}
