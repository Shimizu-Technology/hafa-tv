/* A thumb on a phone, on its way to the TV. The shell gives a live game's panel this as `ctx.input`:
 *
 *   pad(surface, { slide?, button?, look? })   steer anywhere on `surface`. The centre is where the thumb lands
 *   steer(x, y), lift(), press(down)           the same from anything else, such as tilt. -1 to 1, y down
 *   reply()                                    how long the server took to answer lately, in ms, or null
 *
 * One request at a time, the newest thumb only, at most 20 a second, again every 200 ms while held, and at
 * once on letting go. games/live/world.mjs is the other end.
 */
(function (root) {
  'use strict'

  const SEND_GAP_MS = 50
  const REPEAT_MS = 200
  const GIVE_UP_MS = 400
  const PAD_RADIUS = 60
  const STILL = 0.12

  // post(body) -> Promise of { ok, status }.  aim() -> { connection, round }, or null when there's nobody to tell.
  function createThumb({ post, aim, now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let x = null
    let y = null
    let down = false
    let button = 0 // Counts every change, so a quick press between two requests isn't lost. Odd is down.
    let n = 0
    let target = null
    let changed = false
    let urgent = false
    let failed = false
    let sending = false
    let lastSentAt = -Infinity
    let timer = null
    let reply = null

    // A new tab and a new round both start the server's count of presses again, so start here too.
    function look() {
      const next = aim()
      if (next && (!target || next.connection !== target.connection || next.round !== target.round)) {
        target = next
        button = 0
        changed = true
      }
      return next
    }

    function plan() {
      if (sending) return
      clearTimer(timer)
      timer = null
      const held = x !== null || button % 2 === 1
      if (!changed && !held) return
      const gap = urgent ? 0 : changed && !failed ? SEND_GAP_MS : REPEAT_MS
      const wait = lastSentAt + gap - now()
      if (wait > 0) timer = setTimer(send, wait)
      else send()
    }

    function send() {
      timer = null
      if (!look()) {
        failed = true // Not connected: look again soon.
        urgent = false
        lastSentAt = now()
        plan()
        return
      }
      const sentAt = now()
      lastSentAt = sentAt
      sending = true
      changed = false
      urgent = false
      n += 1
      post({ connection: target.connection, round: target.round, n, x, y, button }).then(res => {
        sending = false
        failed = !res.ok && (res.status === 0 || res.status === 429 || res.status >= 500)
        if (failed) changed = true
        else if (res.ok) reply = reply === null ? now() - sentAt : reply * 0.8 + (now() - sentAt) * 0.2
        plan()
      })
    }

    function change(nextX, nextY, atOnce) {
      if (nextX === x && nextY === y) return
      x = nextX
      y = nextY
      changed = true
      if (atOnce) urgent = true
      plan()
    }
    const whole = value => Math.round(Math.max(-1, Math.min(1, value)) * 100)

    return {
      steer: (toX, toY) => change(whole(toX), whole(toY), false),
      lift: () => change(null, null, true),
      press(on) {
        if (down === on) return
        down = on
        look()
        if ((button % 2 === 1) === on) return
        button += 1
        changed = true
        plan()
      },
      // The shell calls this with each new view: a held thumb steers on in the new round at once.
      refresh() {
        if (look()) plan()
      },
      reply: () => (reply === null ? null : Math.round(reply)),
    }
  }

  function div(className) {
    const node = document.createElement('div')
    node.className = className
    node.setAttribute('aria-hidden', 'true')
    return node
  }

  // Every way a finger can go missing ends in letting go: lifted, cancelled, a call, another app, a lost touch end.
  function createPad(surface, thumb, { slide = false, button = null, look = true, buzz = () => {} } = {}) {
    const stops = []
    const on = (target, types, handler, options) => {
      for (const type of types.split(' ')) {
        target.addEventListener(type, handler, options)
        stops.push(() => target.removeEventListener(type, handler, options))
      }
    }
    const fingers = new Map() // pointer id -> { x, y, touch }, where its centre is. The newest one steers.
    const ring = div('live-ring')
    const knob = div('live-knob')
    surface.classList.add('live-pad')
    if (look) surface.append(ring, knob)
    let box = null

    function draw(centre, dx, dy) {
      surface.classList.toggle('is-held', centre !== null)
      if (!look) return
      const at = centre ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      const move = (x, y) => `translate(${(x - box.left).toFixed(1)}px, ${(y - box.top).toFixed(1)}px)`
      ring.style.transform = move(at.x, at.y)
      knob.style.transform = move(at.x + dx, at.y + dy)
    }
    function rest() {
      box = surface.getBoundingClientRect()
      draw(null, 0, 0)
    }

    function follow(id, x, y) {
      const finger = fingers.get(id)
      if (!finger || id !== [...fingers.keys()].pop()) return
      if (slide) {
        const across = ((x - box.left) / box.width * 2 - 1) * 1.15 // Both ends are easy to reach.
        draw({ x, y }, 0, 0)
        thumb.steer(across, 0)
        return
      }
      if (finger.x === null) Object.assign(finger, { x, y }) // The phone was turned: start again from here.
      let dx = x - finger.x
      let dy = y - finger.y
      const far = Math.hypot(dx, dy)
      if (far > PAD_RADIUS) {
        // The centre comes along, so turning back works at once.
        finger.x += dx * (1 - PAD_RADIUS / far)
        finger.y += dy * (1 - PAD_RADIUS / far)
        dx *= PAD_RADIUS / far
        dy *= PAD_RADIUS / far
      }
      draw(finger, dx, dy)
      const still = far < PAD_RADIUS * STILL
      thumb.steer(still ? 0 : dx / PAD_RADIUS, still ? 0 : dy / PAD_RADIUS)
    }

    function letGo(which) {
      let some = false
      for (const [id, finger] of [...fingers]) if (which(id, finger)) some = fingers.delete(id) || some
      if (some && fingers.size === 0) {
        thumb.lift()
        rest()
      }
    }

    on(surface, 'pointerdown', ev => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return
      if (button && button.contains(ev.target)) return
      // The first finger of a touch: any we still have never told us they left.
      if (ev.isPrimary) for (const id of [...fingers.keys()]) fingers.delete(id)
      if (fingers.size === 0) {
        box = surface.getBoundingClientRect()
        buzz(10)
      }
      try { surface.setPointerCapture(ev.pointerId) } catch {}
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, touch: ev.pointerType === 'touch' })
      follow(ev.pointerId, ev.clientX, ev.clientY)
    })
    on(surface, 'pointermove', ev => follow(ev.pointerId, ev.clientX, ev.clientY))
    on(surface, 'pointerup pointercancel lostpointercapture', ev => letGo(id => id === ev.pointerId))
    on(window, 'touchend touchcancel', ev => {
      if (ev.touches.length === 0) letGo((id, finger) => finger.touch)
    }, { passive: true })
    // No scroll, zoom, magnifier or selection while steering.
    on(surface, 'touchstart gesturestart', ev => { if (ev.cancelable) ev.preventDefault() }, { passive: false })

    if (button) {
      let holder = null
      const press = (id, down) => {
        holder = down ? id : null
        button.classList.toggle('is-down', down)
        thumb.press(down)
      }
      on(button, 'pointerdown', ev => {
        if (ev.pointerType === 'mouse' && ev.button !== 0) return
        try { button.setPointerCapture(ev.pointerId) } catch {}
        buzz(18)
        press(ev.pointerId, true)
      })
      on(button, 'pointerup pointercancel lostpointercapture', ev => {
        if (ev.pointerId === holder) press(null, false)
      })
      on(button, 'click', ev => {
        if (ev.detail !== 0) return // A real finger was handled above. This is a keyboard or VoiceOver.
        press(null, true)
        press(null, false)
      })
      stops.push(() => press(null, false))
      on(window, 'blur pagehide', () => press(null, false))
    }

    const everything = () => letGo(() => true)
    on(window, 'blur pagehide', everything)
    on(document, 'visibilitychange', () => { if (document.hidden) everything() })
    on(window, 'resize orientationchange', () => {
      if (fingers.size === 0) return rest()
      box = surface.getBoundingClientRect()
      for (const finger of fingers.values()) finger.x = null
      thumb.lift()
    })
    rest()

    return function stop() {
      everything()
      for (const undo of stops) undo()
      ring.remove()
      knob.remove()
      surface.classList.remove('live-pad', 'is-held')
    }
  }

  function createInput(options) {
    const thumb = createThumb(options)
    let pads = []
    return {
      steer: thumb.steer,
      lift: thumb.lift,
      press: thumb.press,
      reply: thumb.reply,
      refresh: thumb.refresh,
      pad(surface, padOptions) {
        const stop = createPad(surface, thumb, { buzz: options.buzz, ...padOptions })
        pads.push(stop)
        return stop
      },
      // The shell calls this when the panel goes.
      stop() {
        for (const stop of pads) stop()
        pads = []
        thumb.press(false)
        thumb.lift()
      },
    }
  }

  // The phone as a steering wheel, held flat, upright or sideways. Only ever an extra: the pad works without it.
  function createTilt({ steer, lift }) {
    const FULL_TURN = Math.sin(25 * Math.PI / 180)
    let stop = () => {}

    function read({ beta, gamma }) {
      if (beta === null || gamma === null) return null
      const turn = Math.PI / 180
      const right = Math.cos(beta * turn) * Math.sin(gamma * turn) // How far the right edge is down,
      const top = Math.sin(beta * turn) // and how far the top edge is up.
      const angle = (screen.orientation ? screen.orientation.angle : window.orientation || 0) % 360
      return { 0: right, 90: top, 180: -right, 270: -top, '-90': -top }[angle]
    }

    return {
      possible: typeof DeviceOrientationEvent !== 'undefined',
      // Call it from a tap: an iPhone asks for permission. True once the phone really answers.
      async start() {
        stop()
        try {
          const ask = DeviceOrientationEvent.requestPermission
          if (ask && await ask.call(DeviceOrientationEvent) !== 'granted') return false
        } catch { return false }
        return new Promise(done => {
          let answered = false
          const onTilt = ev => {
            const side = read(ev)
            if (side === null || side === undefined) return
            answered = true
            done(true)
            steer(side / FULL_TURN, 0)
          }
          window.addEventListener('deviceorientation', onTilt)
          const timer = setTimeout(() => { if (!answered) stop() }, 1000)
          stop = () => {
            stop = () => {}
            clearTimeout(timer)
            window.removeEventListener('deviceorientation', onTilt)
            lift()
            done(false)
          }
        })
      },
      stop: () => stop(),
    }
  }

  root.HafaInput = { GIVE_UP_MS, createThumb, createInput, createTilt }
  if (typeof module === 'object' && module.exports) module.exports = root.HafaInput
}(typeof window !== 'undefined' ? window : globalThis))
