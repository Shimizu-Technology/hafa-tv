// This is the same seat as the play page. It sends body input only after Pier Run names this seat its camera.
import { createCamera, isIPad } from '/camera/capture.mjs'
import { createMoves, createRestGesture, SIGN } from '/camera/moves.mjs'

const { createThumb, GIVE_UP_MS } = window.HafaInput
const $ = id => document.getElementById(id)
const now = () => performance.now()
const STEPS = new Set(['meet', 'run', 'rest'])
const CLEAR = 'The floor is clear. Turn the camera on'
const AWAY_SAY_MS = 2_000
const AWAY_STOP_MS = 10_000
const STREAM_QUIET_MS = 9_000
const RETRY_MS = 1_000
const OFF_TRIES = 16 // Slower and slower, for over three minutes. By then the TV has let go by itself.
const MOST_WAY_MS = 60

let view = null
let source = null
let connection = null
let synced = false
let retry = null
let pageGone = false
let streamAt = now()
let awayAt = null
let attempt = null
let closing = null
let why = ''
let terminal = ''
let returnTimer = null
let loaded = false
let stageAt = now()
let clearedClaim = null
let exhaustedOff = null

const inPier = () => view?.status === 'playing' && view.game === 'pier' && Boolean(view.panel)
const isCamera = () => inPier() && view.panel.role === 'camera'
const canStart = () => inPier() && view.panel.step === 'camera' && view.panel.role !== 'thumb' && !isCamera()
const target = () => connection && view ? { connection, round: view.stageNumber } : null
const keyOf = to => to && `${to.connection}:${to.round}`
const aim = () => attempt?.sending && synced && connection && awayAt === null && !document.hidden &&
  isCamera() && STEPS.has(view.panel.step) ? target() : null

const thumb = createThumb({
  now,
  aim,
  sendGapMs: 33,
  post(body, options) {
    if (!body.more) return Promise.resolve({ ok: true, status: 200 })
    const active = aim()
    if (!active || active.connection !== body.connection || active.round !== body.round) return Promise.resolve({ ok: false, status: 409 })
    const mine = attempt
    if (body.button > mine.lastButton) {
      mine.lastButton = body.button
      mine.jumpOnWire = mine.jumps.shift()
    }
    const jump = mine.jumpOnWire
    if (jump) body = { ...body, more: wirePose(jump, age(jump.at)) }
    return post('/api/input', body, { ...options, timeoutMs: GIVE_UP_MS }).then(answer => {
      const retrying = !answer.ok && (answer.status === 0 || answer.status === 429 || answer.status >= 500)
      if (!retrying && mine.jumpOnWire === jump) mine.jumpOnWire = null
      return answer
    })
  },
})

async function post(path, body, { timeoutMs = 5_000, ...options } = {}) {
  try {
    const answer = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), ...options,
    })
    return { ok: answer.ok, status: answer.status, data: await answer.json().catch(() => null) }
  } catch { return { ok: false, status: 0, data: null } }
}

function act(action, fields, to, keepalive = false) {
  return post('/api/do', { type: 'act', action, fields, connection: to.connection, stage: to.round }, { keepalive })
}

function readMore() {
  const pose = attempt?.pose
  if (!aim() || !pose) return null
  const old = age(pose.at)
  if (old >= 500) return [SIGN.nobody, 0, 0, 0, 0, 0, old]
  return wirePose(pose, old)
}

// How old it will be when the TV has it: half of the way there and back is the way there. One slow answer doesn't count for much.
const wirePose = ({ sign, side, crouch, lean, left, right }, old) =>
  [sign, side, crouch, lean, left, right, Math.min(1_000, old + Math.min(MOST_WAY_MS, Math.round((thumb.reply() ?? 0) / 2)))]
const age = at => Math.min(1_000, Math.max(0, Math.round(now() - at)))

function render() {
  const mine = attempt
  let sign = 'Camera setup'
  let hint = why
  let mode = 'setup'
  let action = CLEAR
  if (terminal) {
    sign = terminal
    mode = 'end'
  } else if (mine) {
    mode = 'busy'
    action = 'Stop camera'
    if (awayAt !== null && now() - awayAt >= AWAY_SAY_MS) {
      sign = 'No TV'
      hint = 'Trying to reconnect…'
      mode = 'warning'
    } else if (mine.dark) {
      sign = 'Too dark'
      hint = 'Turn on a light.'
      mode = 'warning'
    } else if (mine.live && isCamera()) {
      sign = 'Camera on'
      hint = ''
      mode = 'live'
    } else if (mine.step === 'get') {
      sign = 'Getting ready'
      const progress = capture.percent()
      hint = progress === null ? 'Getting the body model…' : `Getting the body model… ${progress}%`
    } else {
      sign = 'Getting ready'
      hint = mine.media ? 'Stand in front of the camera.' : 'Allow the camera when asked.'
    }
  } else if (!loaded || closing || (isCamera() && !canStart())) {
    sign = why ? 'Camera off' : 'One moment'
    action = 'Turn the camera back on'
  } else if (canStart()) {
    if (why) {
      sign = 'Camera off'
      action = 'Turn the camera back on'
    }
  } else {
    sign = inPier() ? 'Watch the TV' : 'Pier Run isn’t playing'
    hint = inPier() ? 'Go back to play on this device.' : 'Open Pier Run from the play page.'
    mode = 'end'
  }
  const setup = mode === 'setup' && canStart()
  document.querySelector('main').dataset.mode = mode
  setText('sign', sign)
  setText('hint', hint)
  setText('action', action)
  $('setup').hidden = !setup || Boolean(why)
  $('options').hidden = !setup || Boolean(mine)
  $('on').hidden = !mine?.media || mode === 'live'
  $('action').hidden = mode === 'end'
  $('action').disabled = !mine && (!canStart() || !synced || !connection || Boolean(closing))
  $('back').hidden = mode !== 'end'
}

function setText(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}

function pauseInput(mine) {
  if (!mine) return
  mine.jumps = []
  mine.jumpOnWire = null
  if (!mine.sending) return
  mine.sending = false
  thumb.release()
}

function take(next) {
  const wasPier = inPier()
  const wasCamera = isCamera()
  if (next.stageNumber !== view?.stageNumber || next.panel?.step !== view?.panel?.step) {
    stageAt = now()
    const newRound = next.stageNumber !== view?.stageNumber
    if (attempt) {
      if (newRound) {
        pauseInput(attempt)
        attempt.lastButton = 0
      }
      if (next.panel?.step === 'rest') attempt.again = createRestGesture()
    }
  }
  view = next
  loaded = true
  if (attempt && isCamera()) {
    attempt.reserved = true
    attempt.to = target() ?? attempt.to
  }
  if (!inPier()) {
    const seatLost = next.status === 'removed' || next.status === 'unjoined'
    if (attempt) stop(seatLost ? 'This device lost its seat.' : 'The game is over.')
    if (closing) finishOff(closing)
    if (wasPier) {
      terminal = seatLost ? 'Seat lost' : 'Game over'
      if (!seatLost) why = 'Going back to play…'
      returnTimer ??= setTimeout(() => location.replace('/'), 3_000)
    }
  } else if (attempt && !isCamera() && (wasCamera || !canStart())) {
    stop(wasCamera ? 'The TV let this camera go.' : 'Another device is playing.')
  }
  if (closing && !closing.waiting && !isCamera()) finishOff(closing)
  if (closing && synced && connection) void tellOff(closing, target())
  else if (!attempt && isCamera() && synced && connection) {
    const key = keyOf(target())
    if (clearedClaim !== key && exhaustedOff !== key) turnOff(null, target())
  }
  if (canStart()) void capture.getFiles().catch(() => {}) // Files can come while the player reads the page.
  if (attempt?.live) syncInput()
  render()
}

function listen() {
  if (pageGone || document.hidden || terminal) return
  closeStream()
  streamAt = now()
  const stream = source = new EventSource('/api/stream')
  const on = (type, run) => stream.addEventListener(type, event => {
    if (source !== stream) return
    streamAt = now()
    run(event)
  })
  on('connection', event => {
    connection = JSON.parse(event.data).connection
    if (attempt) attempt.lastButton = 0
    void here()
  })
  on('state', event => {
    synced = true
    take(JSON.parse(event.data))
  })
  on('beat', () => {})
  on('replaced', () => {
    closeStream()
    terminal = 'Playing in another tab'
    stop('This camera turned off.', { release: false })
    if (closing) finishOff(closing)
    render()
  })
  stream.onerror = () => {
    if (source === stream) reconnect(now())
  }
}

function reconnect(at) {
  awayAt ??= at
  closeStream()
  retry = setTimeout(begin, RETRY_MS)
  render()
}

function closeStream() {
  source?.close()
  source = connection = null
  synced = false
  clearTimeout(retry)
  pauseInput(attempt)
}

async function checkSeat({ refresh = false } = {}) {
  const previous = view
  const { ok, data: said } = await post('/api/session', {})
  const data = ok ? said : null // A server in trouble answers too, but not with a view.
  if (pageGone) return
  if (data && terminal === 'No TV') terminal = why = ''
  if (data && (!synced || !data.you || data.open === false || (refresh && view === previous))) take(data)
  else if (!data && !view) {
    loaded = true
    terminal = 'No TV'
    why = 'Couldn’t reach the TV. Trying again…'
    render()
    // Without a view there's no stream either, so nothing else would ask again.
    clearTimeout(retry)
    retry = setTimeout(begin, 3 * RETRY_MS)
  }
}

async function begin() {
  await checkSeat()
  if (inPier() && !source) listen()
}

async function here() {
  const at = now()
  const mine = connection
  const stream = source
  const { ok, status } = await post('/api/here', { connection: mine })
  if (source !== stream || connection !== mine) return
  if (ok) {
    if (awayAt !== null && at >= awayAt) awayAt = null
    syncInput()
  } else if (status === 409 || status === 0 || status >= 500) {
    reconnect(status === 409 ? now() : at)
    return
  } else if (status >= 400 && status < 500 && status !== 429) {
    await checkSeat()
  }
  render()
}

function syncInput() {
  const mine = attempt
  if (!mine?.live || !synced || !connection || awayAt !== null || document.hidden ||
    !isCamera() || !STEPS.has(view.panel.step)) return
  if (!mine.sending) {
    clearTimeout(mine.readyTimer)
    mine.sending = true
    thumb.more(readMore)
  }
  thumb.refresh()
}

async function ready(mine) {
  if (mine.ready || !connection || !synced || !isCamera() || view.panel.step !== 'camera') return
  const to = { connection, round: view.stageNumber }
  mine.ready = mine.claiming = act('camera', { on: 'yes' }, to)
  const answer = await mine.ready
  mine.claiming = null
  if (attempt !== mine) return
  if (!answer.ok && view.panel.step === 'camera') return stop('The TV couldn’t turn this camera on.')
  // The reply and the view are independent. Only the view can turn on body input.
  if (!aim()) mine.readyTimer = setTimeout(() => {
    if (attempt === mine && !mine.sending) stop('The TV couldn’t turn this camera on.')
  }, 5_000)
  syncInput()
  render()
}

function pose({ at, width, bodies, dark }) {
  const mine = attempt
  if (!mine) return
  if (dark !== mine.dark) { mine.dark = dark; render() }
  const rest = view?.panel?.step === 'rest'
  const here = mine.moves({ at, width, bodies, dark, rest })
  mine.pose = { ...here, at }
  if (!aim()) return
  if (here.jump && view.panel.step !== 'rest') {
    mine.jumps.push(mine.pose)
    thumb.fire()
  }
  const rested = rest && now() - stageAt >= 10_000
  if (mine.again({ ...here, at, rest, ready: rested })) void act('again', {}, aim())
}

const capture = createCamera({
  video: $('video'), poses: 2, light: true, rememberChip: true, handsFree: true, stopped: stop,
  change(current) {
    if (attempt && current) {
      const { step, media } = current
      Object.assign(attempt, { step, media })
    }
    if (attempt?.step === 'get' || current) render()
  },
  frame(_current, data, _time, measuring) {
    if (!attempt || measuring) return
    if (!attempt.live) {
      attempt.live = true
      void ready(attempt)
      syncInput()
    }
    pose(data)
  },
})

function finishOff(job) {
  clearTimeout(job.timer)
  // One that's still on its way could turn off the camera that's turned on next. So the button waits for its answer.
  if (job.sending) {
    job.done = true
    return
  }
  closing = null
  render()
}

async function tellOff(job, to) {
  if (to && (!job.to || job.to.connection !== to.connection || to.round >= job.to.round)) job.to = to
  if (closing !== job || job.sending || job.done || !job.to) return
  clearTimeout(job.timer)
  const sent = job.to
  const key = keyOf(sent)
  if (job.key !== key) {
    job.key = key
    job.tries = 0
  }
  if (job.tries >= OFF_TRIES && !job.waiting) {
    exhaustedOff = key
    return finishOff(job)
  }
  // When a claim is outstanding, let it settle before asking again.
  if (job.waiting && job.tries) return
  job.tries++
  job.sending = true
  const beforeClaim = job.waiting
  const answer = await act('camera', { on: 'no' }, sent, true)
  job.sending = false
  if (closing !== job) return
  if (job.done) return finishOff(job)
  const changedStage = answer.data?.error === 'stale-stage' &&
    Number.isInteger(answer.data.expectedStage) && answer.data.expectedStage !== sent.round
  if (changedStage && keyOf(job.to) === key) {
    job.to = { ...sent, round: answer.data.expectedStage }
  }
  const retryable = changedStage || answer.status === 0 || answer.status === 429 || answer.status >= 500 ||
    ['replaced', 'not-connected'].includes(answer.data?.error)
  if (!job.waiting && !beforeClaim && (answer.ok || !retryable)) {
    clearedClaim = key
    finishOff(job)
    if (answer.data?.error === 'already' && isCamera()) void checkSeat({ refresh: true })
    return
  }
  if (job.waiting) return
  if (beforeClaim) return tellOff(job)
  if (pageGone) return
  const next = target()
  const wait = next && keyOf(next) !== key ? 0 : Math.min(15_000, RETRY_MS * 2 ** (job.tries - 1)) // Somewhere new, it's a first try.
  job.timer = setTimeout(() => void tellOff(job, target()), wait)
}

function turnOff(mine, to) {
  const claim = mine?.claiming
  const job = closing = { waiting: Boolean(claim), to }
  void tellOff(job)
  // Send immediately, even at pagehide. A claim already crossing the line may still win the race.
  if (claim) void claim.then(result => {
    if (closing !== job) return
    job.waiting = false
    if (!result.ok && (synced || claim === mine.soon) && !isCamera() &&
      result.status >= 400 && result.status < 500 && result.status !== 429) {
      return finishOff(job)
    }
    void tellOff(job, target())
  })
}

function stop(message, { release = true } = {}) {
  const mine = attempt
  if (!mine) return
  attempt = null
  pauseInput(mine)
  mine.pose = mine.moves = null
  capture.stop()
  clearTimeout(mine.readyTimer)
  why = message
  // If the TV already took this seat away, there is nothing to turn off. Keep the off tap for a claim still in flight.
  if (release && inPier() && (isCamera() || (mine.soon && !mine.reserved))) {
    turnOff(mine, target() ?? mine.to)
  }
  render()
}

$('ipad').hidden = !isIPad()
$('action').addEventListener('click', async () => {
  if (attempt) return stop('You turned the camera off.')
  if (!canStart() || !synced || !connection || document.hidden || closing) return
  why = ''
  awayAt = null
  clearedClaim = null
  exhaustedOff = null
  const mine = attempt = {
    moves: createMoves({ arms: view.panel.moves === 'arms' }), again: createRestGesture(),
    lastButton: 0, jumps: [], step: 'get', to: target(),
  }
  mine.soon = mine.claiming = act('camera', { on: 'soon' }, mine.to)
  render()
  const answer = await mine.soon
  mine.claiming = null
  if (attempt !== mine) return
  if (!answer.ok) {
    if (answer.data?.error === 'already') {
      attempt = null
      terminal = 'Another camera is on'
      closeStream()
      render()
    } else stop('The TV couldn’t turn this camera on.')
    return
  }
  if (inPier() && !document.hidden) void capture.open($('rear').checked ? 'environment' : 'user')
  else stop('The camera was turned off.')
})

const beat = setInterval(() => { if (connection && !document.hidden) void here() }, 3_000)
const waiting = setInterval(() => {
  const at = now()
  if (source && !document.hidden && at - streamAt >= STREAM_QUIET_MS) reconnect(at)
  if (attempt && awayAt !== null && at - awayAt >= AWAY_STOP_MS) stop('Couldn’t reach the TV, so the camera turned off.')
  else if (attempt?.live && synced && !attempt.ready) void ready(attempt)
  if (attempt && awayAt !== null) render()
}, 250)

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop('The page was hidden, so the camera turned off.')
  else if (inPier()) listen()
})
window.addEventListener('pagehide', () => {
  stop('You left the page, so the camera turned off.')
  if (closing) void tellOff(closing, target())
  pageGone = true
  closeStream()
  clearTimeout(returnTimer)
})
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  pageGone = false
  if (inPier()) listen()
  else void begin()
})

await begin()
