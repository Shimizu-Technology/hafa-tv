// A pose is a snapshot. The TV keeps the highest number it has seen, even when the line delivers them out of order.
export const CAMERA_TIMEOUT_MS = 900
const SEND_GAP_MS = 33
const WAIT_FOR_POSE_MS = 200
const STUCK_MS = 300 // The last place waits so long when the line suddenly stops answering, or a long hole follows.
const LATE_JUMP_MS = 600 // The TV didn't get it by then. It would jump out of nowhere.
const PLACES = 4 // One is kept for a jump. The browser opens six at most, and the stream and the beat need two.

// shares()   the camera's picture needs one of the places now
export function createCameraInput({
  now, aim, read, post, answered, estimate = () => null, shares = () => false, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let target = null
  let timer = null
  let number = 0
  let button = 0
  let jumps = [] // When each one began that the TV hasn't said it has.
  let count = 0 // Goes up when jumps are taken back: an answer from before says nothing about the new ones.
  let reply = null
  let sentAt = -Infinity
  const onTheWay = new Set()
  const places = () => PLACES - (shares() ? 1 : 0)

  function forget(job) {
    clearTimer(job.timer)
    onTheWay.delete(job)
  }

  function cancel(job) {
    forget(job)
    job.stop.abort()
  }

  function release() {
    clearTimer(timer)
    for (const job of onTheWay.keys()) cancel(job)
  }

  function where() {
    const to = aim()
    if (!to) return null
    if (to.connection !== target?.connection || to.round !== target.round) {
      release()
      target = to
      button = 0
      jumps = []
      count += 1
      sentAt = -Infinity
    }
    return target
  }

  function dueIn() {
    // Spread the ordinary sends over a round trip. Sent together, they leave a long hole on a slow line.
    const roundTrip = reply ?? estimate()
    const ordinary = places() - 1
    const oldest = onTheWay.values().next().value
    const isStuck = oldest && roundTrip !== null && onTheWay.size >= ordinary - 1 && now() - oldest.at > Math.max(2 * SEND_GAP_MS - 1, 3 * roundTrip)
    const gap = isStuck ? STUCK_MS
      : roundTrip === null && oldest ? WAIT_FOR_POSE_MS : Math.max(SEND_GAP_MS, Math.ceil((roundTrip ?? 0) / ordinary))
    return Math.max(0, sentAt + gap - now())
  }

  function plan() {
    clearTimer(timer)
    if (!where() || onTheWay.size >= places() - 1) return
    timer = setTimer(() => dueIn() > 0 ? plan() : send(), dueIn())
  }

  function send(jump) {
    clearTimer(timer)
    const to = where()
    if (!to) return
    const more = read(jump)
    if (!more) {
      timer = setTimer(plan, SEND_GAP_MS)
      return
    }
    if (jump && onTheWay.size >= places()) cancel([...onTheWay].find(job => !job.jump) ?? onTheWay.values().next().value)
    sentAt = now()
    const old = jumps.filter(at => sentAt - at > LATE_JUMP_MS).length
    if (old) {
      button -= 2 * old
      jumps = jumps.slice(old)
      count += 1
    }
    if (jump) {
      button += 2
      jumps.push(sentAt)
    }
    const job = { jump: Boolean(jump), at: sentAt, count, button, stop: new AbortController() }
    onTheWay.add(job)
    job.timer = setTimer(() => {
      job.stop.abort()
      end({ ok: false, status: 0 })
    }, CAMERA_TIMEOUT_MS)
    void post({ ...to, n: ++number, x: null, y: null, button, more }, {
      signal: job.stop.signal, keepalive: Boolean(jump),
    }).then(end)

    function end(answer) {
      if (!onTheWay.has(job)) return
      forget(job)
      const ms = now() - job.at
      if (answer.ok || answer.data?.error === 'old-number') reply = reply === null ? ms : reply * 0.8 + ms * 0.2
      if (answer.ok && job.count === count) jumps = jumps.slice(Math.max(0, jumps.length - (button - job.button) / 2))
      answered(answer, ms)
      plan()
    }
    plan()
  }

  return { refresh: plan, fire: send, release, waiting: () => onTheWay.size, reply: () => reply === null ? null : Math.round(reply) }
}
