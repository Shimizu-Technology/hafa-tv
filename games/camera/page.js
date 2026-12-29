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

let view = null
let source = null
let connection = null
let synced = false
let retry = null
let pageGone = false
let lastHeard = now()
let awayAt = null
let attempt = null
let closing = null
let why = ''
let terminal = ''
let returnTimer = null
let loaded = false
let stageAt = now()
let clearedClaim = null

const inPier = () => view?.status === 'playing' && view.game === 'pier' && Boolean(view.panel)
const isCamera = () => inPier() && view.panel.role === 'camera'
const canStart = () => inPier() && view.panel.step === 'camera' && view.panel.role !== 'thumb' && !isCamera()
const aim = () => attempt?.sending && synced && connection && awayAt === null && !document.hidden &&
  isCamera() && STEPS.has(view.panel.step) ? { connection, round: view.stageNumber } : null

const thumb = createThumb({
  now,
  aim,
  sendGapMs: 33,
  post(body, options) {
    if (!body.more) return Promise.resolve({ ok: true, status: 200 })
    const target = aim()
    if (!target || target.connection !== body.connection || target.round !== body.round) return Promise.resolve({ ok: false, status: 409 })
    const mine = attempt
    if (body.button !== mine.lastButton) {
      mine.lastButton = body.button
      mine.jumpOnWire = mine.jumps.shift()
    }
    const jump = mine.jumpOnWire
    if (jump) body = { ...body, more: wirePose(jump, age(jump.at)) }
    return post('/api/input', body, { ...options, timeoutMs: GIVE_UP_MS }).then(answer => {
      if (answer.ok && mine.jumpOnWire === jump) mine.jumpOnWire = null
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

const wirePose = ({ sign, side, crouch, lean, left, right }, old) => [sign, side, crouch, lean, left, right, old]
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

function hasTv(at) {
  lastHeard = Math.max(lastHeard, at)
  if (awayAt !== null && at >= awayAt) awayAt = null
}

function take(next) {
  const wasPier = inPier()
  const wasCamera = isCamera()
  if (next.stageNumber !== view?.stageNumber || next.panel?.step !== view?.panel?.step) {
    stageAt = now()
    if (attempt) {
      attempt.lastButton = 0
      attempt.jumps = []
      attempt.jumpOnWire = null
      if (next.panel?.step === 'rest') {
        attempt.again = createRestGesture()
      }
    }
  }
  view = next
  loaded = true
  if (attempt && isCamera()) attempt.reserved = true
  if (!inPier()) {
    const seatLost = next.status === 'removed' || next.status === 'unjoined'
    if (attempt) stop(seatLost ? 'This device lost its seat.' : 'The game is over.')
    if (wasPier) {
      terminal = seatLost ? 'Seat lost' : 'Game over'
      returnTimer ??= setTimeout(() => location.replace('/'), 3_000)
    }
  } else if (attempt && !isCamera() && (wasCamera || !canStart())) {
    stop(wasCamera ? 'The TV let this camera go.' : 'Another device is playing.')
  }
  if (!attempt && isCamera() && synced && connection && !closing) {
    const key = `${connection}:${view.stageNumber}`
    if (clearedClaim !== key) {
      clearedClaim = key
      turnOff(null, { connection, round: view.stageNumber })
    }
  }
  if (canStart()) void capture.getFiles().catch(() => {}) // Files can come while the player reads the page.
  if (attempt?.live) syncInput()
  render()
}

function listen() {
  clearTimeout(retry)
  if (pageGone || document.hidden || terminal) return
  source?.close()
  synced = false
  const stream = source = new EventSource('/api/stream')
  const on = (type, run) => stream.addEventListener(type, event => { if (source === stream) run(event) })
  on('connection', event => {
    connection = JSON.parse(event.data).connection
    if (attempt) {
      attempt.lastButton = 0
      attempt.jumps = []
      attempt.jumpOnWire = null
    }
    void here()
  })
  on('state', event => {
    synced = true
    take(JSON.parse(event.data))
  })
  on('replaced', () => {
    closeStream()
    terminal = 'Playing in another tab'
    stop('This camera turned off.')
    render()
  })
  stream.onerror = () => {
    if (source !== stream) return
    closeStream()
    awayAt ??= lastHeard
    retry = setTimeout(async () => {
      await checkSeat()
      if (inPier()) listen()
    }, 1_000)
    render()
  }
}

function closeStream() {
  source?.close()
  source = connection = null
  synced = false
  clearTimeout(retry)
}

async function checkSeat() {
  const { data } = await post('/api/session', {})
  if (pageGone) return
  if (data && (!synced || !data.you || data.open === false)) take(data)
  else if (!data && !loaded) {
    loaded = true
    terminal = 'No TV'
    why = 'Couldn’t reach the TV.'
    render()
  }
}

async function here() {
  const at = now()
  const mine = connection
  const { ok, status } = await post('/api/here', { connection: mine })
  if (connection !== mine) return
  if (ok) {
    hasTv(at)
    if (attempt?.sending) thumb.refresh()
  }
  else if (at >= lastHeard) awayAt ??= lastHeard
  if (status >= 400 && status < 500 && status !== 429) await checkSeat()
  render()
}

function syncInput() {
  const mine = attempt
  if (!mine || !isCamera() || !STEPS.has(view.panel.step)) return
  if (!mine.sending) {
    mine.sending = true
    thumb.more(readMore)
  }
  thumb.refresh()
}

async function ready(mine) {
  if (mine.ready || !connection || !synced || !isCamera() || view.panel.step !== 'camera') return
  const to = { connection, round: view.stageNumber }
  mine.ready = act('camera', { on: 'yes' }, to)
  const answer = await mine.ready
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
  if (here.jump && here.sign === SIGN.good && view.panel.step !== 'rest') {
    mine.jumps.push(mine.pose)
    thumb.fire()
  }
  const rested = rest && now() - stageAt >= 10_000
  if (mine.again({ ...here, at, rest, ready: rested })) void act('again', {}, aim())
}

const capture = createCamera({
  video: $('video'), poses: 2, light: true, rememberChip: true, stopped: stop,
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

async function letGo(mine, to) {
  // Hiding between the tap and its reply must not strand a claimed camera. A late stage gets the server's new one.
  if (mine && !isCamera() && !(await mine.soon).ok) return
  if (mine?.ready && view?.panel?.step === 'camera') await mine.ready
  let answer = await act('camera', { on: 'no' }, to, true)
  if (answer.data?.error === 'stale-stage' && Number.isInteger(answer.data.expectedStage) && inPier()) {
    answer = await act('camera', { on: 'no' }, { ...to, round: answer.data.expectedStage }, true)
  }
  return answer
}

function turnOff(mine, to) {
  closing = letGo(mine, to).finally(() => { closing = null; render() })
}

function stop(message) {
  const mine = attempt
  if (!mine) return
  attempt = null
  mine.pose = mine.jumpOnWire = mine.moves = null
  mine.jumps = []
  capture.stop()
  clearTimeout(mine.readyTimer)
  thumb.release()
  why = message
  // If the TV already took this seat away, there is nothing to turn off. Keep the off tap for a claim still in flight.
  if (connection && inPier() && (isCamera() || (mine.soon && !mine.reserved))) {
    const to = { connection, round: view.stageNumber }
    turnOff(mine, to)
  }
  render()
}

$('ipad').hidden = !isIPad()
$('action').addEventListener('click', async () => {
  if (attempt) return stop('You turned the camera off.')
  if (!canStart() || !synced || !connection || document.hidden || closing) return
  why = ''
  awayAt = null
  const mine = attempt = {
    moves: createMoves({ arms: view.panel.moves === 'arms' }), again: createRestGesture(),
    lastButton: 0, jumps: [], step: 'get',
  }
  mine.soon = act('camera', { on: 'soon' }, { connection, round: view.stageNumber })
  render()
  const answer = await mine.soon
  if (attempt !== mine) return
  if (!answer.ok) {
    if (answer.data?.error === 'already') {
      attempt = null
      terminal = 'Another camera is on'
      render()
    } else stop('The TV couldn’t turn this camera on.')
    return
  }
  if (inPier() && !document.hidden) void capture.open($('rear').checked ? 'environment' : 'user')
  else stop('The camera was turned off.')
})

const beat = setInterval(() => { if (connection && !document.hidden) void here() }, 3_000)
const waiting = setInterval(() => {
  if (attempt && awayAt !== null && now() - awayAt >= AWAY_STOP_MS) stop('Couldn’t reach the TV, so the camera turned off.')
  else if (attempt?.live && synced && !attempt.ready) void ready(attempt)
  if (attempt && awayAt !== null) render()
}, 250)

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop('The page was hidden, so the camera turned off.')
  else if (!source && inPier()) listen()
})
window.addEventListener('pagehide', () => {
  stop('You left the page, so the camera turned off.')
  pageGone = true
  closeStream()
  clearTimeout(returnTimer)
})
window.addEventListener('pageshow', event => {
  if (!event.persisted) return
  pageGone = false
  if (inPier()) listen()
  else void checkSeat()
})

await checkSeat()
if (inPier()) listen()
