/* A thumb on a phone, on its way to the TV. The shell gives a live game's panel this as `ctx.input`:
 *
 *   pad(surface, { slide?, button?, look?, below? })   steer anywhere on `surface`. The centre is where the thumb lands.
 *                                              With no thumb the ring waits in the middle, or in the middle of what's
 *                                              left under the element `below`
 *   steer(x, y), lift(), press(down, again?)   the same from anything else. -1 to 1, y down. `again` is one more
 *                                              press while it's down: another finger
 *   fire()                                     a press and letting go, with the thumb where it is now: that place goes
 *                                              out with it, wherever the thumb is by the time it's sent
 *   more(read)                               sample extra numbers at send time, or null to stop
 *   reply()                                    how long the server took to answer lately, in ms, or null
 *   wide()                                     on a sliding pad: x is this times the way from the middle to the edge
 *
 * One request at a time, with the newest thumb, and at once on a press or on letting go. A held thumb
 * repeats every 200 ms. Extra numbers are asked for on every send, even with no thumb down. When the
 * phone locks, letting go of everything doesn't wait for the request that is running. When the page
 * closes the server lets go by itself. games/live/world.mjs is the other end.
 */
(function (root) {
  'use strict'

  const SEND_GAP_MS = 50
  const FAR_SEND_GAP_MS = 50
  const SHOW_SHOT_MS = 50
  const REPEAT_MS = 200
  const GIVE_UP_MS = 400
  const TURN_PUSH = 20 // A clear turn, above the small movements near the centre.

  // How far a thumb goes: everybody chooses a step for themselves, and it stays on their phone. The server never
  // hears of it. It changes the hand and not the crab: every step goes from 0 to 1.
  //
  // Steering, in points from where the thumb landed: nothing happens up to `still`, `full` is ENOUGH, which is full
  // speed in the games, and at `most` it's 1 and the centre comes along. `soft` over 1 is a soft start.
  // Sliding: `wide` is how much of the way across the thumb is spared. Coconut Catch needs 0.8 / wide of the pad's
  // width for the whole beach, Canoe Race 0.7 / wide.
  // Quick is what everybody had before there were steps.
  const ENOUGH = 0.7
  const FEELS = [
    { name: 'Calm', still: 6, full: 84, most: 94, soft: 1.6, wide: 0.88 },
    { name: 'Gentle', still: 6, full: 72, most: 82, soft: 1.5, wide: 0.94 },
    { name: 'Normal', still: 6, full: 62, most: 72, soft: 1.4, wide: 1 },
    { name: 'Lively', still: 6, full: 52, most: 62, soft: 1.25, wide: 1.07 },
    { name: 'Quick', still: 7.2, full: 42, most: 60, soft: 1, wide: 1.15 },
  ]
  const NORMAL = 2
  const EDGE = 10 // A finger can't go nearer to the edge of the screen than this.
  const LEAST_ROOM = 16

  // How hard a thumb this far out pushes, 0 to 1.
  function pushOf(far, { still, full, most, soft }) {
    if (far < still) return 0
    if (far <= full) return ENOUGH * Math.pow(far / full, soft)
    return Math.min(1, ENOUGH + (1 - ENOUGH) * (far - full) / (most - full))
  }

  // The same the other way round: how far out a thumb is that pushes this hard.
  const farFor = (push, { full, most, soft }) => (push <= ENOUGH
    ? full * Math.pow(push / ENOUGH, 1 / soft)
    : full + (most - full) * (push - ENOUGH) / (1 - ENOUGH))

  // The two steps of this phone. Storage that's missing, full or has something else in it is Normal.
  function createFeel(storage) {
    const keyOf = kind => `hafa-thumb-${kind}`
    const read = kind => {
      try {
        const step = FEELS.findIndex(({ name }) => name === storage.getItem(keyOf(kind)))
        return step === -1 ? NORMAL : step
      } catch { return NORMAL }
    }
    const steps = { steer: read('steer'), slide: read('slide') }
    const watching = new Set()
    return {
      step: kind => steps[kind],
      of: kind => FEELS[steps[kind]],
      choose(kind, step) {
        if (!FEELS[step]) return
        steps[kind] = step
        for (const tell of watching) tell()
        try { storage.setItem(keyOf(kind), FEELS[step].name) } catch {} // Then it's for this visit.
      },
      watch(tell) {
        watching.add(tell)
        return () => watching.delete(tell)
      },
    }
  }

  // post(body, { keepalive }) -> Promise of { ok, status }.  aim() -> { connection, round }, or null when there's nobody to tell.
  function createThumb({ post, aim, now, sendGapMs = SEND_GAP_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let x = null
    let y = null
    let down = false
    let button = 0 // Counts every change, so a quick press between two requests isn't lost. Odd is down.
    let n = 0
    let target = null
    let changed = false
    let urgent = false
    let failed = false
    let refused = false // The server is already past this round, or not in it yet. A new target clears it.
    let unheard = false // There was nobody to tell the last time.
    let sentX = null // Where the server last heard the thumb is.
    let sentY = null
    let sending = 0 // The number of the request that is running, or 0.
    let lastSentAt = -Infinity
    let timer = null
    let reply = null
    let readMore = null
    let lastReadAt = -Infinity
    let sentMore = false
    let shots = [] // What `fire` said and the server hasn't: { x, y, button }. They go first, in their order.
    let onItsWay = null // The one the running request has.
    let shownUntil = -Infinity // The server's next steps still have to see the last one.

    const held = () => x !== null || button % 2 === 1
    // Local connections are IDs. The far page uses its relay object, with a smaller shared allowance.
    const fromFar = () => target !== null && typeof target.connection !== 'string'

    // A new tab and a new round both start the server's count of presses again, so start here too.
    function look() {
      const next = aim()
      if (next && (!target || next.connection !== target.connection || next.round !== target.round)) {
        target = next
        if (fromFar()) readMore = null
        button = 0
        shots = []
        onItsWay = null
        sentX = sentY = null
        unheard = true
        if (x !== null) changed = true
      }
      if (next && unheard) {
        unheard = failed = refused = false // Whatever went wrong was before this. Nothing waits for it now.
        lastReadAt = -Infinity
      }
      return next
    }

    function plan() {
      if (sending) return
      clearTimer(timer)
      timer = null
      let gap = REPEAT_MS
      if (changed && !failed) {
        if (fromFar()) gap = FAR_SEND_GAP_MS
        else gap = urgent || shots.length ? 0 : sendGapMs
      }
      const thumbAt = changed || held() ? lastSentAt + gap : Infinity
      const moreAt = readMore ? lastReadAt + (failed || refused ? REPEAT_MS : sendGapMs) : Infinity
      if (thumbAt === Infinity && moreAt === Infinity) return
      const wait = Math.max(Math.min(thumbAt, moreAt), shownUntil) - now()
      if (wait > 0) timer = setTimer(send, wait)
      else send()
    }

    function send() {
      timer = null
      if (!look()) {
        // Not connected, or the round is over. A thumb still down looks again soon; letting go needs no telling,
        // because the server lets go by itself.
        button -= 2 * shots.length
        shots = []
        changed = held()
        failed = unheard = true
        urgent = false
        lastSentAt = lastReadAt = now()
        plan()
        return
      }
      const sentAt = now()
      const more = fromFar() ? null : readMore?.()
      if (readMore) lastReadAt = sentAt
      if (more == null && !changed && (!held() || sentAt < lastSentAt + REPEAT_MS)) {
        plan()
        return
      }
      sentMore = more != null
      const number = ++n
      lastSentAt = sentAt
      sending = number
      const to = target
      const shot = shots.shift()
      onItsWay = shot ?? null
      const thumb = shot ?? { x, y, button }
      sentX = thumb.x
      sentY = thumb.y
      changed = Boolean(shot) && (shots.length > 0 || x !== shot.x || y !== shot.y || button !== shot.button)
      urgent = urgent && changed
      // Letting go must still arrive when the page closes right after it.
      post({ connection: to.connection, round: to.round, n, ...thumb, ...(more == null ? {} : { more }) },
        { keepalive: Boolean(shot) || (!held() && more == null) }).then(res => {
        if (sending !== number) return // `release` went after it, and the server keeps the higher number.
        sending = 0
        onItsWay = null
        refused = res.status === 409 && to === target
        failed = !res.ok && (res.status === 0 || res.status === 429 || res.status >= 500)
        if (shot) shownUntil = now() + SHOW_SHOT_MS
        if (shot && failed && to === target) shots.unshift(shot)
        if (failed) changed = true
        else if (res.ok) reply = reply === null ? now() - sentAt : reply * 0.8 + (now() - sentAt) * 0.2
        plan()
      })
    }

    function change(nextX, nextY, atOnce) {
      if (nextX === x && nextY === y) return
      // From where the server has it: on its way over, a thumb passes the middle and small pushes that nobody was sent.
      const turns = nextX !== null && sentX !== null && nextX * sentX + nextY * sentY < 0 &&
        nextX * nextX + nextY * nextY >= TURN_PUSH * TURN_PUSH
      x = nextX
      y = nextY
      changed = true
      if (atOnce || turns) urgent = true
      plan()
    }
    const whole = value => Math.round(Math.max(-1, Math.min(1, value)) * 100)

    return {
      steer: (toX, toY, atOnce = false) => change(whole(toX), whole(toY), atOnce),
      lift: () => change(null, null, true),
      press(on, again = false) {
        if (down === on && !(on && again)) return
        down = on
        look()
        const isDown = button % 2 === 1
        if (isDown === on && !again) return
        button += isDown && on ? 2 : 1 // Let go and pressed: the server lets a game see both.
        changed = true
        if (on) urgent = true
        plan()
      },
      fire() {
        look()
        button += 2
        shots.push({ x, y, button })
        changed = true
        plan()
      },
      more(read) {
        look()
        if (fromFar() || read === readMore) return
        readMore = read
        lastReadAt = -Infinity
        if (!read && sentMore) {
          changed = true
          urgent = true
        }
        plan()
      },
      // Everything at once, now: the page may not get another turn.
      release() {
        // A press by `fire` whose place the game may never see is no press: it would go where the thumb was before.
        button -= 2 * (shots.length + (onItsWay ? 1 : 0))
        const takesBack = onItsWay !== null // The server may have that one already, and must hear the count go back.
        shots = []
        onItsWay = null
        down = false // Also when the count began again under a held button, and there's nothing to tell.
        readMore = null
        if (!held() && !changed && !sentMore && !takesBack) {
          clearTimer(timer)
          timer = null
          return
        }
        x = null
        y = null
        button += button % 2
        changed = true
        clearTimer(timer)
        send()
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
  function createPad(surface, thumb, { slide = false, button = null, look = true, below = null, buzz = () => {}, feel = createFeel() } = {}) {
    const stops = []
    const on = (target, types, handler, options) => {
      for (const type of types.split(' ')) {
        target.addEventListener(type, handler, options)
        stops.push(() => target.removeEventListener(type, handler, options))
      }
    }
    const fingers = new Map() // pointer id -> { x, y, touch }, where its centre is. The newest one steers.
    const presses = new Map() // pointer id -> { touch }, for the fingers on the button.
    const ring = div('live-ring')
    const knob = div('live-knob')
    surface.classList.add('live-pad')
    button?.classList.add('live-button')
    if (look) surface.append(ring, knob)
    let box = null

    let ringFor = null

    function draw(centre, dx, dy) {
      surface.classList.toggle('is-held', centre !== null)
      if (!look) return
      if (!slide && ringFor !== feel.of('steer')) {
        ringFor = feel.of('steer')
        ring.style.setProperty('--live-most', `${ringFor.most}px`)
      }
      const at = centre ?? { x: box.left + box.width / 2, y: (Math.max(box.top, below ? below.getBoundingClientRect().bottom : box.top) + box.top + box.height) / 2 }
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
        if (box.width <= 0) return
        const across = ((x - box.left) / box.width * 2 - 1) * feel.of('slide').wide // Both ends are easy to reach.
        draw({ x, y }, 0, 0)
        thumb.steer(across, 0)
        return
      }
      if (finger.x === null) Object.assign(finger, { x, y }) // The phone was turned: start again from here.
      const step = feel.of('steer')
      let dx = x - finger.x
      let dy = y - finger.y
      let far = Math.hypot(dx, dy)
      if (far > step.most) {
        // The centre comes along, so turning back works at once.
        finger.x += dx * (1 - step.most / far)
        finger.y += dy * (1 - step.most / far)
        dx *= step.most / far
        dy *= step.most / far
        far = step.most
      }
      draw(finger, dx, dy)
      // Towards an edge that's too near for the whole way, the way is as long as there's room.
      const push = far === 0 ? 0 : pushOf(far / Math.min(1, roomFor(finger, dx / far, dy / far) / step.most), step)
      thumb.steer(push === 0 ? 0 : dx / far * push, push === 0 ? 0 : dy / far * push)
    }

    function roomFor(centre, right, down) {
      const until = (at, size, way) => (way > 0 ? (size - EDGE - at) / way : way < 0 ? (at - EDGE) / -way : Infinity)
      const { innerWidth = Infinity, innerHeight = Infinity } = window
      return Math.max(LEAST_ROOM, Math.min(until(centre.x, innerWidth, right), until(centre.y, innerHeight, down)))
    }

    function letGo(which) {
      let some = false
      for (const [id, finger] of [...fingers]) if (which(id, finger)) some = fingers.delete(id) || some
      if (some && fingers.size === 0) {
        thumb.lift()
        rest()
      }
    }

    function letGoOfButton(which) {
      let some = false
      for (const [id, finger] of [...presses]) if (which(id, finger)) some = presses.delete(id) || some
      if (some && presses.size === 0) {
        button.classList.remove('is-down')
        thumb.press(false)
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
      if (ev.touches.length > 0) return
      letGo((id, finger) => finger.touch)
      letGoOfButton((id, finger) => finger.touch)
    }, { passive: true })
    // No scroll, zoom, magnifier or selection while steering.
    on(surface, 'touchstart gesturestart', ev => { if (ev.cancelable) ev.preventDefault() }, { passive: false })

    if (button) {
      // Every finger that comes down is a press of its own, also with another one still there. The button is let go
      // when the last one leaves. These fingers and the steering ones never touch each other's lists.
      const press = (id, touch) => {
        presses.set(id, { touch })
        button.classList.add('is-down')
        thumb.press(true, true)
      }
      on(button, 'pointerdown', ev => {
        if (ev.pointerType === 'mouse' && ev.button !== 0) return
        if (ev.isPrimary) presses.clear()
        try { button.setPointerCapture(ev.pointerId) } catch {}
        buzz(18)
        press(ev.pointerId, ev.pointerType === 'touch')
      })
      on(button, 'pointerup pointercancel lostpointercapture', ev => letGoOfButton(id => id === ev.pointerId))
      // Two thumbs on it are two presses, and not a pinch or a double tap that takes them away.
      on(button, 'touchstart gesturestart', ev => { if (ev.cancelable) ev.preventDefault() }, { passive: false })
      on(button, 'click', ev => {
        if (ev.detail !== 0) return // A real finger was handled above. This is a keyboard or VoiceOver.
        press('click', false)
        letGoOfButton(id => id === 'click')
      })
    }

    const everything = () => {
      fingers.clear()
      presses.clear()
      button?.classList.remove('is-down')
      rest()
      thumb.release()
    }
    on(window, 'blur pagehide', everything)
    on(document, 'visibilitychange', () => { if (document.hidden) everything() })
    on(window, 'resize orientationchange', () => {
      if (fingers.size === 0) return rest()
      box = surface.getBoundingClientRect()
      for (const finger of fingers.values()) finger.x = null
      thumb.lift()
    })
    stops.push(feel.watch(() => { if (fingers.size === 0) rest() }))
    rest()

    function stop() {
      everything()
      for (const undo of stops) undo()
      ring.remove()
      knob.remove()
      surface.classList.remove('live-pad', 'is-held')
      button?.classList.remove('live-button')
    }
    stop.letGo = everything
    stop.rest = () => { if (fingers.size === 0) rest() } // After the words above the ring changed.
    return stop
  }

  function createInput(options) {
    const thumb = createThumb(options)
    const { feel = createFeel() } = options
    let pads = []
    const released = new Set()
    return {
      steer: thumb.steer,
      lift: thumb.lift,
      press: thumb.press,
      fire: thumb.fire,
      more: thumb.more,
      reply: thumb.reply,
      refresh: thumb.refresh,
      wide: () => feel.of('slide').wide,
      pad(surface, padOptions) {
        const stop = createPad(surface, thumb, { buzz: options.buzz, feel, ...padOptions })
        pads.push(stop)
        return stop
      },
      onRelease(reset) {
        released.add(reset)
        return () => released.delete(reset)
      },
      // The shell calls this when something opens over the panel. A finger that's still down has to come down again.
      letGo() {
        for (const stop of pads) stop.letGo()
        for (const reset of released) reset()
        thumb.release()
      },
      // The shell calls this when the panel goes.
      stop() {
        for (const stop of pads) stop()
        pads = []
        thumb.release()
      },
    }
  }

  root.HafaInput = { GIVE_UP_MS, FEELS, NORMAL, createFeel, pushOf, farFor, createThumb, createPad, createInput }
  if (typeof module === 'object' && module.exports) module.exports = root.HafaInput
}(typeof window !== 'undefined' ? window : globalThis))
