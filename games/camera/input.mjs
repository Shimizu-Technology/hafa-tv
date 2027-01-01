// A pose is a snapshot. The TV keeps the highest number it has seen, even when the line delivers them out of order.
export const CAMERA_TIMEOUT_MS = 900
const SEND_GAP_MS = 33
const WAIT_FOR_POSE_MS = 200
const STUCK_MS = 350 // The last place waits so long when the line suddenly stops answering, or a long hole follows.
const LATE_JUMP_MS = 600 // The TV didn't get it by then. It would jump out of nowhere.
const PLACES = 4 // One is kept for a jump. The browser opens six at most, and the stream and the beat need two.

// shares()   the camera's picture needs one of the places now
export function createCameraInput({
  now, aim, read, post, answered, estimate = () => null, shares = () => false, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let target = null
  let timer = null
  let number = 0
  let jumped = 0 // Two more for each jump, and never fewer: the TV may have one that it didn't get to say.
  let known = 0 // What the TV said it has.
  let jumps = [] // The others: { at, button }.
  let era = 0 // Goes up when jumps are given up: an answer from before says nothing about what comes after.
  let reply = null
  let sentAt = -Infinity
  let oldRound = false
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
      jumped = known = 0
      jumps = []
      era += 1
      sentAt = -Infinity
      oldRound = false
    }
    return oldRound ? null : target
  }

  function dueIn() {
    // Spread the ordinary sends over a round trip. Sent together, they leave a long hole on a slow line.
    const roundTrip = reply ?? estimate()
    const ordinary = places() - 1
    const oldest = onTheWay.values().next().value
    const isStuck = oldest && roundTrip !== null && onTheWay.size >= ordinary - 1 && now() - oldest.at > roundTrip + 12
    const gap = isStuck ? STUCK_MS
      : roundTrip === null && oldest ? WAIT_FOR_POSE_MS : Math.max(SEND_GAP_MS, Math.ceil((roundTrip ?? 0) / ordinary))
    return Math.max(0, sentAt + gap - now())
  }

  function plan() {
    clearTimer(timer)
    if (!where() || onTheWay.size >= places() - 1) return
    timer = setTimer(() => dueIn() > 0 ? plan() : send(), dueIn())
  }

  function send(jump, intent = null) {
    clearTimer(timer)
    const to = where()
    if (!to) return
    const more = read(jump)
    if (!more) {
      timer = setTimer(plan, SEND_GAP_MS)
      return
    }
    if ((jump || intent) && onTheWay.size >= places()) cancel([...onTheWay].find(job => !job.jump) ?? onTheWay.values().next().value)
    sentAt = now()
    const { length } = jumps
    const way = (reply ?? estimate() ?? 0) / 2
    jumps = jumps.filter(({ at }) => sentAt - at + way <= LATE_JUMP_MS + SEND_GAP_MS)
    if (jumps.length < length) era += 1
    if (jump) jumps.push({ at: sentAt, button: jumped += 2 })
    const button = jumps.at(-1)?.button ?? known
    const job = { jump: Boolean(jump), at: sentAt, era, button, stop: new AbortController() }
    onTheWay.add(job)
    job.timer = setTimer(() => {
      job.stop.abort()
      end({ ok: false, status: 0 })
    }, CAMERA_TIMEOUT_MS)
    const [x, y] = intent ?? [null, null]
    void post({ ...to, n: ++number, x, y, button, more }, {
      signal: job.stop.signal, keepalive: Boolean(jump),
    }).then(end)

    function end(answer) {
      if (!onTheWay.has(job)) return
      forget(job)
      const ms = now() - job.at
      if (answer.ok || answer.data?.error === 'old-number') reply = reply === null ? ms : reply * 0.8 + ms * 0.2
      if (answer.ok && job.era === era) {
        known = Math.max(known, job.button)
        jumps = jumps.filter(({ button }) => button > known)
      }
      answered(answer, ms)
      if (answer.data?.error === 'old-round' && target === to) {
        oldRound = true
        release()
      }
      plan()
    }
    plan()
  }

  return { refresh: plan, fire: send, intent: codes => send(null, codes), release, waiting: () => onTheWay.size, reply: () => reply === null ? null : Math.round(reply) }
}
