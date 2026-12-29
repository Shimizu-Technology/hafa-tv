// A pose is a snapshot. The TV keeps the highest number it has seen, even when the line delivers them out of order.
export const CAMERA_TIMEOUT_MS = 900
const SEND_GAP_MS = 33
const WAIT_FOR_POSE_MS = 200
const PLACES = 4 // One is kept for a jump. The browser opens six at most, and the stream and the beat need two.

export function createCameraInput({ now, aim, read, post, answered, estimate = () => null, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let target = null
  let timer = null
  let number = 0
  let button = 0
  let reply = null
  let sentAt = -Infinity
  const onTheWay = new Set()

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
      sentAt = -Infinity
    }
    return target
  }

  function plan() {
    clearTimer(timer)
    if (!where() || onTheWay.size >= PLACES - 1) return
    // Spread the ordinary sends over a round trip. Sent together, they leave a long hole on a slow line.
    const roundTrip = reply ?? estimate()
    const gap = Math.max(SEND_GAP_MS, roundTrip === null && onTheWay.size ? WAIT_FOR_POSE_MS : Math.ceil((roundTrip ?? 0) / (PLACES - 1)))
    timer = setTimer(() => send(), Math.max(0, sentAt + gap - now()))
  }

  function send(jump) {
    const to = where()
    if (!to) return
    const more = read(jump)
    if (!more) {
      timer = setTimer(plan, SEND_GAP_MS)
      return
    }
    if (jump && onTheWay.size === PLACES) {
      const oldest = [...onTheWay.keys()].find(job => !job.jump) ?? onTheWay.keys().next().value
      cancel(oldest)
    }
    if (jump) button += 2
    sentAt = now()
    const job = { jump: Boolean(jump), at: sentAt, stop: new AbortController() }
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
      answered(answer, ms)
      plan()
    }
    plan()
  }

  return { refresh: plan, fire: send, release, reply: () => reply === null ? null : Math.round(reply) }
}
