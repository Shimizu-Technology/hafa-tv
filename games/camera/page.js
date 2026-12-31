// This is the same seat as the play page. It sends body input only on the game's camera seat.
import { createCamera, isIPad } from '/camera/capture.mjs'
import { createRestGesture, SIGN } from '/camera/moves.mjs'
import { createCameraInput } from '/camera/input.mjs'
import { createPicturePair, createPictures, createShrinker, pictureGap } from '/camera/picture.mjs'
import { createLine, createOutline, createReport, HOME_ONLY, WORDS } from '/camera/mirror.mjs'

const $ = id => document.getElementById(id)
const now = () => performance.now()
const STEPS = new Set(['meet', 'run', 'play', 'rest'])
const START = 'Turn the camera on'
const AWAY_SAY_MS = 2_000
const AWAY_STOP_MS = 10_000
const STREAM_QUIET_MS = 9_000
const RETRY_MS = 1_000
const OFF_TRIES = 16 // Slower and slower, for over three minutes. By then the TV has let go by itself.
const MOST_WAY_MS = 60
const LENSES = { front: 'front', 'back-lens': 'back', wide: 'wide' }
const NO_JOINTS = Array(26).fill(-1)
const ABSENT = [SIGN.nobody, 0, 0, 0, 0, 0, 0, ...NO_JOINTS]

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
let autoStart = location.hash === '#now'
if (autoStart) history.replaceState(history.state, '', location.pathname + location.search)
let tapNeeded = false
let preferredLens = 'front'
try {
  const saved = localStorage.getItem('hafa-camera-facing')
  if (saved === 'back' || saved === 'wide') preferredLens = saved
} catch {}
let facing = preferredLens
let lensIds = {}
function savedTurn() {
  try {
    const shape = localStorage.getItem('hafa-camera-shape-' + facing)
    const turn = Number(localStorage.getItem('hafa-camera-turn-' + facing))
    if (['wide', 'tall'].includes(shape) && [0, 90, -90].includes(turn)) return { shape, turn }
  } catch {}
  return null
}
let outlineOnly = false
try { outlineOnly = localStorage.getItem('hafa-camera-outline-only') === 'yes' } catch {}
let reportOpen = false
let usedCamera = false
const outline = createOutline($('outline'))
const report = createReport()
const inputLine = createLine()
const hereLine = createLine()

const shared = () => view?.panel?.body
const panel = () => shared() ?? (view?.game === 'pier' ? view.panel : null)
const inGame = () => view?.status === 'playing' && Boolean(panel())
const gameName = () => view?.title || (view?.game === 'pier' ? 'Pier Run' : 'Game camera')
const isCamera = () => inGame() && panel().role === 'camera'
const stepOf = () => panel()?.step
const running = () => stepOf() === 'run' || stepOf() === 'play'
const canStart = () => inGame() && stepOf() === 'camera' && panel().role !== 'thumb' && !isCamera()
const target = () => connection && view ? { connection, round: view.stageNumber } : null
const keyOf = to => to && `${to.connection}:${to.round}`
const aim = () => attempt?.sending && synced && connection && awayAt === null && !document.hidden &&
  isCamera() && STEPS.has(stepOf()) ? target() : null

const input = createCameraInput({
  now, aim, read: readMore, estimate: hereLine.reply, shares: () => pictures.busy(),
  post(body, options) {
    report.sent(shared() ? body.more[1] : body.more[6])
    return post('/api/input', body, options)
  },
  answered(answer, ms) {
    const at = now()
    report.answer(ms, answer.status, 'pose', answer.data?.error)
    inputLine.answer(at, input.reply() ?? ms, answer.status)
    if (answer.ok) report.heard(at, true)
  },
})

// Small pictures can show during setup. A large one waits for play and for the outline of its own capture.
const smallPicture = createShrinker($('video'), () => attempt?.turn ?? 0)
const pairedPicture = createPicturePair()
const largePicture = () => shared()?.picture === 'large'
const pictures = createPictures({
  now, large: largePicture,
  take: () => largePicture() ? pairedPicture.take() : smallPicture.take(),
  letGo() { pairedPicture.letGo(); smallPicture.letGo() },
  seat: () => connection && isCamera() ? target() : null,
  aim: () => attempt?.preview && synced && connection && awayAt === null && !document.hidden && isCamera() && (!largePicture() || stepOf() === 'play') ? target() : null,
  reply: () => input.reply() ?? hereLine.reply() ?? 0,
  hasRoom: () => input.waiting() <= 2,
  gap: () => pictureGap({ running: running(), model: attempt?.model, large: largePicture() }),
  changed() {
    report.pictureRefused(pictures.refusal())
    render()
  },
  async send({ connection, round, n }, jpeg, signal, check) {
    let status = 0
    let error
    try {
      const headers = jpeg ? { 'Content-Type': 'image/jpeg' } : {}
      if (check) headers['X-Hafa-Picture-Check'] = '1'
      if (jpeg?.pose) {
        const old = age(jpeg.at)
        if (old > 750) return { status }
        headers['X-Hafa-Pose'] = [jpeg.wide, old, ...jpeg.pose].join(',')
      }
      const answer = await fetch(`/api/mirror?connection=${connection}&round=${round}&n=${n}`, {
        method: 'POST', body: jpeg?.blob ?? jpeg, headers, credentials: 'same-origin', cache: 'no-store', signal,
      })
      status = answer.status
      if (status === 403) error = (await answer.json().catch(() => null))?.error
    } catch {}
    if (jpeg) report.small(status === 200)
    return { status, error }
  },
})
pictures.outlineOnly(outlineOnly)

async function post(path, body, { signal = AbortSignal.timeout(5_000), ...options } = {}) {
  try {
    const answer = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'same-origin', cache: 'no-store', signal, ...options,
    })
    return { ok: answer.ok, status: answer.status, data: await answer.json().catch(() => null) }
  } catch { return { ok: false, status: 0, data: null } }
}

function act(action, fields, to, keepalive = false) {
  return post('/api/do', { type: 'act', action, fields, connection: to.connection, stage: to.round }, { keepalive })
}

function readMore(jump) {
  const pose = jump ?? attempt?.pose
  if (!aim() || !pose) return null
  if (shared()) {
    const body = attempt.body
    const people = shared().people
    if (!body || attempt.peopleMode !== people) return null
    const old = age(pose.at)
    if (old >= 500) report.stale()
    return [2, wireAge(old), pose.wide, ...bodyPlace(body[0], attempt.jumps[0], old),
      ...(people === 2 ? bodyPlace(body[1], attempt.jumps[1], old) : ABSENT)]
  }
  const old = age(pose.at)
  if (!jump && old >= 500) {
    report.stale()
    return wirePose({ sign: SIGN.nobody, side: 0, crouch: 0, lean: 0, left: 0, right: 0, wide: pose.wide }, old)
  }
  return wirePose(pose, old)
}

// Predict the age at the TV using half the round trip, capped so a single slow answer matters less.
const wireAge = old => Math.min(1_000, old + Math.min(MOST_WAY_MS, Math.round((input.reply() ?? 0) / 2)))
const wirePose = ({ sign, side, crouch, lean, left, right, wide, outline }, old) =>
  [sign, side, crouch, lean, left, right, wireAge(old), wide, ...(outline ?? [])]

function bodyPlace(pose, jumps, old) {
  if (!pose || old >= 500 || pose.sign === SIGN.nobody) return [SIGN.nobody, 0, 0, 0, 0, 0, jumps, ...NO_JOINTS]
  const { sign, side, crouch, lean, left, right, outline } = pose
  return [sign, side, crouch, lean, left, right, jumps, ...(outline ?? NO_JOINTS)]
}
const age = at => Math.min(1_000, Math.max(0, Math.round(now() - at)))
const slowLine = () => attempt?.sending
  ? inputLine.slow(now(), input.reply()) : hereLine.slow(now())

const needLight = at => attempt?.nobodyAt != null && at - attempt.nobodyAt >= 3_000 && at - attempt.lastLook < 500
let lastLightHint = false

function render() {
  const mine = attempt
  const step = stepOf()
  const tracking = mine?.pose?.sign
  const slow = slowLine()
  lastLightHint = needLight(now())
  const preview = Boolean(mine?.preview)
  let sign = 'Camera setup'
  let hint = why
  let mode = 'setup'
  let action = START
  if (terminal) {
    sign = terminal
    mode = 'end'
  } else if (mine) {
    mode = 'busy'
    action = 'Stop'
    if (awayAt !== null && now() - awayAt >= AWAY_SAY_MS) {
      sign = 'No TV'
      hint = 'Trying to reconnect…'
      mode = 'warning'
    } else if (slow) {
      sign = 'Slow connection'
      hint = 'Turn on Wi-Fi, the one at home.'
      mode = 'warning'
    } else if (mine.notice) {
      sign = 'Couldn’t switch cameras'
      hint = 'Try again.'
      mode = 'warning'
    } else if (tracking !== undefined && tracking !== SIGN.good) {
      const words = WORDS[tracking]
      sign = words[0]
      hint = tracking === SIGN.nobody && lastLightHint ? 'More light in front of you helps.' : words[1]
      mode = 'warning'
    } else if (mine.live && isCamera() && !mine.switching) {
      sign = step === 'meet' ? WORDS[SIGN.good][0] : 'Camera on'
      hint = ''
      mode = 'live'
    } else {
      sign = 'Getting ready'
      const progress = mine.step === 'get' ? capture.percent() : null
      hint = progress !== null && progress < 99 ? `Getting the body model… ${progress}%`
        : preview ? 'Stand in front of the camera.' : 'Allow the camera when asked.'
    }
  } else if (!loaded || closing || (isCamera() && !canStart())) {
    sign = why ? 'Camera off' : 'One moment'
  } else if (canStart()) {
    if (why) sign = 'Camera off'
    else if (slow) {
      sign = 'Slow connection'
      hint = 'Turn on Wi-Fi, the one at home.'
    }
  } else {
    const title = view?.game === 'pier' ? 'Pier Run' : null
    sign = inGame() ? 'Watch the TV' : title ? title + ' isn’t playing' : 'No body game is playing'
    hint = inGame() ? 'Go back to play on this device.' : title ? 'Open ' + title + ' from the play page.' : 'Open a body game from the play page.'
    mode = 'end'
  }
  const main = document.querySelector('main')
  main.dataset.mode = mode
  main.dataset.preview = preview ? 'on' : 'off'
  main.dataset.step = step ?? ''
  main.dataset.people = String(shared()?.people ?? 1)
  main.dataset.edge = !slow && tracking === SIGN.head ? 'top' : !slow && tracking === SIGN.feet ? 'bottom' : ''
  setText('title', gameName())
  document.title = gameName() === 'Game camera' ? gameName() : gameName() + ' camera'
  setText('players-in-picture', shared()?.people === 2 ? 'Two players side by side in the picture' : 'One player in the picture')
  setText('sign', sign)
  setText('hint', hint)
  setText('action', action)
  $('action').setAttribute('aria-label', mine ? 'Stop camera' : START)
  $('setup').hidden = mode !== 'setup' || !canStart() || Boolean(why) || slow
  $('ipad').hidden = !isIPad() || Boolean(mine) || !canStart()
  $('lens').hidden = !preview && !mine?.switching
  $('wide').hidden = !lensIds.wide
  $('lens').dataset.wide = String(Boolean(lensIds.wide))
  for (const [id, lens] of Object.entries(LENSES)) {
    const button = $(id)
    button.setAttribute('aria-pressed', String(facing === lens))
    button.disabled = !preview || !mine?.claimed || Boolean(mine.claiming || mine.asking || mine.flipping || mine.switching) || !isCamera() || !synced || awayAt !== null
  }
  $('on').hidden = !preview || sign === 'Camera on'
  $('action').hidden = mode === 'end'
  $('action').disabled = !mine && (!canStart() || !synced || !connection || Boolean(closing))
  $('back').hidden = mode !== 'end'
  $('info').hidden = !mine
  $('outline-only').hidden = mode === 'end' || !(mine || canStart()) || pictures.refused()
  $('outline-only').setAttribute('aria-checked', String(outlineOnly))
  setText('privacy', outlineOnly ? 'No picture leaves this device.' : pictures.refusal() === 'home-only' ? HOME_ONLY
    : pictures.refused() ? 'No picture leaves this device.' : 'Your picture goes only to your TV. Nothing is saved.')
  $('info').setAttribute('aria-expanded', String(reportOpen))
  $('report').hidden = !(usedCamera && (!mine || reportOpen))
}

function setText(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}

function pauseInput(mine) {
  if (!mine) return
  if (!mine.sending) return
  mine.sending = false
  input.release()
}

function take(next) {
  const wasInGame = inGame()
  const wasCamera = isCamera()
  const nextStep = (next.panel?.body ?? next.panel)?.step
  if (next.stageNumber !== view?.stageNumber || nextStep !== stepOf()) {
    stageAt = now()
    if (largePicture()) pictures.stop()
    const newRound = next.stageNumber !== view?.stageNumber
    if (attempt) {
      if (newRound) pauseInput(attempt)
      if (nextStep === 'rest') {
        attempt.again = [createRestGesture(), createRestGesture()]
        attempt.againSent = false
      }
    }
  }
  view = next
  if (inGame()) report.game(gameName())
  loaded = true
  if (attempt && isCamera()) {
    attempt.reserved = true
    attempt.to = target() ?? attempt.to
  }
  if (!inGame()) {
    const seatLost = next.status === 'removed' || next.status === 'unjoined'
    if (attempt) stop(seatLost ? 'This device lost its seat.' : 'The game is over.')
    if (closing) finishOff(closing)
    if (wasInGame) {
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
  maybeStart()
  if (attempt?.live) {
    void ready(attempt)
    syncInput()
  }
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
  if (inGame() && !source) listen()
}

async function here() {
  const at = now()
  const mine = connection
  const stream = source
  const answer = await post('/api/here', { connection: mine })
  const { ok, status } = answer
  const end = now()
  report.answer(end - at, status, 'heartbeat', answer.data?.error)
  if (source !== stream || connection !== mine) return
  hereLine.answer(end, end - at, status)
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
  if (!mine?.live || mine.switching || !synced || !connection || awayAt !== null || document.hidden ||
    !isCamera() || !STEPS.has(stepOf())) return
  if (!mine.sending) {
    clearTimeout(mine.readyTimer)
    mine.sending = true
    report.expect(now(), true)
  }
  input.refresh()
}

async function sayOn(mine, on) {
  let expected = null
  for (let tries = 0; tries < 3 && attempt === mine; tries++) {
    const current = target() ?? mine.to
    const to = expected?.connection === current.connection && expected.round > current.round ? expected : current
    mine.claiming = act('camera', { on }, to)
    const answer = await mine.claiming
    mine.claiming = null
    if (answer.ok || attempt !== mine) return answer
    const stage = answer.data?.expectedStage
    if (answer.data?.error === 'stale-stage' && Number.isInteger(stage)) expected = { ...to, round: stage }
    else if (answer.status !== 0 && answer.status !== 429 && answer.status < 500) return answer
    if (tries < 2) await new Promise(resolve => setTimeout(resolve, RETRY_MS))
  }
  return { ok: false }
}

async function ready(mine) {
  if (mine.ready || mine.flipping || mine.asking || !mine.claimed || !connection || !synced || !isCamera() ||
    (!mine.switching && stepOf() !== 'camera')) return
  mine.ready = mine.asking = true // Until it's answered the lens stays, also between two tries.
  const answer = await sayOn(mine, 'yes')
  mine.asking = false
  if (attempt !== mine) return
  if (!answer.ok && stepOf() === 'camera') return stop('The TV couldn’t turn this camera on.')
  mine.switching = false
  mine.previousLens = null
  // The reply and the view are independent. Only the view can turn on body input.
  if (!aim()) mine.readyTimer = setTimeout(() => {
    if (attempt === mine && !mine.sending) stop('The TV couldn’t turn this camera on.')
  }, 5_000)
  syncInput()
  render()
}

function pose(mine, here, body) {
  mine.pose = here
  mine.body = body
  if (!aim()) return
  const rest = stepOf() === 'rest'
  if (body) {
    for (let i = 0; i < body.length; i++) {
      if (body[i].jump) mine.jumps[i] = (mine.jumps[i] + 1) % 100
    }
  } else if (here.jump && !rest) input.fire(here)
  const ready = rest && now() - stageAt >= 10_000
  const again = (body ?? [here]).map((player, i) => mine.again[i]({ ...player, at: here.at, rest, ready }))
  if (!mine.againSent && again.some(Boolean)) {
    mine.againSent = true
    void act('again', {}, aim())
  }
}

const capture = createCamera({
  video: $('video'), poses: () => shared()?.people === 2 ? 3 : 2,
  light: true, rememberChip: true, handsFree: true, previewFirst: true,
  playing: () => ({
    arms: shared() ? shared().sit : panel()?.moves === 'arms',
    people: shared()?.people,
    rest: stepOf() === 'rest',
    meet: stepOf() === 'meet',
    rotation: attempt?.rotation,
    ...(largePicture() && stepOf() === 'play' ? {
      pictureId: pairedPicture.request(),
      pictureConstrained: (input.reply() ?? hereLine.reply() ?? 0) >= 60,
    } : {}),
  }),
  stopped(message, options, media) {
    report.capture(media)
    if (attempt?.auto && options?.permission) {
      // Some browsers need the next attempt inside the tap itself.
      tapNeeded = true
      message = 'Tap to allow the camera.'
    }
    if (attempt?.switching && attempt.previousLens) {
      facing = attempt.previousLens
      attempt.previousLens = attempt.requestedLens = null
      lensFailed(attempt)
      outline.clear()
      attempt.preview = false
      report.endLook(now())
      openLens()
      return
    }
    stop(message)
  },
  change(current) {
    if (attempt && current) {
      const { step, preview } = current
      Object.assign(attempt, { step, preview })
      if (preview) {
        if (current.lenses) lensIds = current.lenses
        const settings = current.settings
        const actual = settings?.deviceId && settings.deviceId === lensIds.wide ? 'wide'
          : (settings?.facingMode ?? current.facing) === 'user' ? 'front'
            : (settings?.facingMode ?? current.facing) === 'environment' ? 'back' : facing
        if (actual !== facing) {
          facing = actual
          attempt.rotation = savedTurn()
        }
        if (attempt.requestedLens) {
          if (attempt.requestedLens === actual) saveLens(actual)
          else lensFailed(attempt)
          attempt.requestedLens = null
        }
        reportSize()
      }
    }
    if (attempt?.step === 'get' || current) render()
  },
  frame(current, { pictureId, jpeg, ...data }, at, measuring) {
    const mine = attempt
    if (!mine) return
    if ((shared() && data.peopleMode !== shared().people) || (!shared() && data.body)) return
    if (data.aligned) rememberTurn(mine, data.turn)
    if ((data.turn ?? 0) !== mine.turn) {
      mine.turn = data.turn ?? 0
      mine.drawAt = 0
      reportSize()
    }
    const wide = Math.round(100 * data.width)
    if (pictureId) {
      const pose = [0, 1].flatMap(i => data.body?.[i]?.outline ?? NO_JOINTS)
      pairedPicture.heard(pictureId, jpeg && !measuring ? { blob: jpeg, pose, wide, at: data.at } : null)
    }
    const oldSign = mine.pose?.sign
    const primary = data.pose ?? data.body.find(player => player.sign !== SIGN.nobody) ?? data.body[0]
    const next = { ...primary, at: data.at, wide }
    if (next.sign !== SIGN.nobody || at - mine.lastLook >= 500) mine.nobodyAt = null
    if (next.sign === SIGN.nobody) mine.nobodyAt ??= at
    mine.lastLook = at
    mine.model = data.model
    report.look(at, { ...data, pose: primary }, current.trying)
    if (at >= mine.drawAt) {
      mine.drawAt = at + (running() ? 100 : 30)
      const shown = data.body?.map(player => player.sign === SIGN.nobody ? null : player.outline)
      outline.draw(shown ? shown[0] : next.outline, wide, shown?.[1])
    }
    if (!measuring && !mine.live) {
      mine.live = true
      void ready(mine)
      syncInput()
    }
    if (!measuring) {
      mine.peopleMode = data.peopleMode
      pose(mine, next, data.body)
    } else mine.pose = next
    if (oldSign !== next.sign) render()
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
    if (!result.ok && (synced || !mine.claimed) && !isCamera() &&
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
  pictures.stop()
  pauseInput(mine)
  mine.pose = null
  report.capture(capture.stop())
  outline.clear()
  report.expect(now(), false)
  report.endLook(now())
  reportOpen = false
  $('report-text').hidden = true
  setText('copied', '')
  clearTimeout(mine.readyTimer)
  why = message
  // If the TV already took this seat away, there is nothing to turn off. Keep the off tap for a claim still in flight.
  if (release && inGame() && (isCamera() || (!mine.reserved && mine.to))) {
    turnOff(mine, target() ?? mine.to)
  }
  render()
}

function openLens() {
  attempt.rotation = savedTurn()
  attempt.turn = 0
  const deviceId = lensIds[facing]
  const facingMode = facing === 'front' ? 'user' : 'environment'
  void capture.open(facingMode, true, { deviceId, preferWide: facing === 'wide' })
}

function rememberTurn(mine, turn) {
  const { videoWidth: w, videoHeight: h } = $('video')
  if (!w || !h) return
  const shape = w >= h ? 'wide' : 'tall'
  if (mine.rotation?.shape === shape && mine.rotation.turn === turn) return
  mine.rotation = { shape, turn }
  try {
    localStorage.setItem('hafa-camera-shape-' + facing, shape)
    localStorage.setItem('hafa-camera-turn-' + facing, String(turn))
  } catch {}
}
function reportSize() {
  const { videoWidth: width, videoHeight: height } = $('video')
  if (!attempt?.preview || !width || !height) return
  const turn = attempt.turn ?? 0
  const mirror = document.querySelector('.mirror')
  mirror.dataset.turned = String(Boolean(turn))
  mirror.style.setProperty('--turn', turn + 'deg')
  mirror.style.setProperty('--shape', turn ? height / width : width / height)
  report.picture(facing, ...(turn ? [height, width] : [width, height]))
}
$('video').addEventListener('resize', reportSize)
function saveLens(lens) {
  preferredLens = lens
  try { localStorage.setItem('hafa-camera-facing', lens) } catch {}
}

function lensFailed(mine) {
  mine.notice = true
  setTimeout(() => {
    if (attempt !== mine) return
    mine.notice = false
    render()
  }, 4_000)
}

function maybeStart() {
  if (!autoStart || !canStart() || !synced || !connection || document.hidden || closing) return
  autoStart = false
  void start(true)
}

async function start(automatic = false) {
  if (!canStart() || !synced || !connection || document.hidden || closing) return
  why = ''
  awayAt = null
  clearedClaim = null
  exhaustedOff = null
  usedCamera = true
  facing = preferredLens
  const mine = attempt = {
    again: [createRestGesture(), createRestGesture()], jumps: [0, 0], auto: automatic, drawAt: 0, nobodyAt: null, lastLook: -Infinity,
    step: 'get', to: target(),
  }
  const claiming = sayOn(mine, 'soon')
  if (tapNeeded) openLens()
  render()
  const answer = await claiming
  if (attempt !== mine) return
  if (!answer.ok) {
    if (answer.data?.error === 'already') {
      stop('', { release: false })
      terminal = 'Another camera is on'
      closeStream()
      render()
    } else stop('The TV couldn’t turn this camera on.')
    return
  }
  mine.claimed = true
  if (inGame() && !document.hidden) {
    if (!tapNeeded) openLens()
    else if (mine.live) void ready(mine)
    tapNeeded = false
  } else stop('The camera was turned off.')
}

async function flip(next) {
  const mine = attempt
  if (!mine?.preview || !mine.claimed || mine.asking || mine.flipping || mine.switching || !isCamera() ||
    !synced || !connection || awayAt !== null || facing === next || mine.claiming) return
  mine.flipping = true
  mine.notice = false
  render()
  const answer = await sayOn(mine, 'soon')
  if (attempt !== mine) return
  mine.flipping = false
  if (!answer.ok) {
    lensFailed(mine)
    render()
    return
  }
  mine.previousLens = facing
  mine.requestedLens = next
  facing = next
  mine.switching = true
  mine.live = mine.preview = false
  mine.turn = 0
  mine.ready = mine.pose = mine.body = mine.nobodyAt = null
  pauseInput(mine)
  report.expect(now(), false) // Nothing is meant to come while the other lens starts.
  // The round can stay the same, so keep the jump count and reset only the picture.
  if (largePicture()) pictures.stop()
  clearTimeout(mine.readyTimer)
  report.endLook(now())
  outline.clear()
  report.capture(capture.stop())
  openLens()
}

$('action').addEventListener('click', () => attempt ? stop('You turned the camera off.') : void start())
$('front').addEventListener('click', () => void flip('front'))
$('back-lens').addEventListener('click', () => void flip('back'))
$('wide').addEventListener('click', () => void flip('wide'))
$('info').addEventListener('click', () => { reportOpen = !reportOpen; render() })
$('outline-only').addEventListener('click', () => {
  outlineOnly = !outlineOnly
  try { localStorage.setItem('hafa-camera-outline-only', outlineOnly ? 'yes' : 'no') } catch {}
  pictures.outlineOnly(outlineOnly)
  render()
})
$('copy').addEventListener('click', async () => {
  clearTimeout(returnTimer)
  const words = report.text(now(), navigator.userAgent, navigator.maxTouchPoints, capture.current())
  try {
    await navigator.clipboard.writeText(words)
    $('report-text').hidden = true
    setText('copied', 'Copied')
  } catch {
    const field = $('report-text')
    field.value = words
    field.hidden = false
    field.focus()
    field.select()
    setText('copied', 'Select and copy the text.')
  }
})

const beat = setInterval(() => { if (connection && !document.hidden) void here() }, 3_000)
let wasSlow = false
const waiting = setInterval(() => {
  const at = now()
  if (source && !document.hidden && at - streamAt >= STREAM_QUIET_MS) reconnect(at)
  if (attempt && awayAt !== null && at - awayAt >= AWAY_STOP_MS) stop('Couldn’t reach the TV, so the camera turned off.')
  else if (attempt?.live && synced && !attempt.ready) void ready(attempt)
  const nextSlow = slowLine()
  if (nextSlow !== wasSlow || needLight(at) !== lastLightHint || (attempt && awayAt !== null)) render()
  wasSlow = nextSlow
  void pictures.next()
  maybeStart()
}, 250)

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop('The page was hidden, so the camera turned off.')
  else if (inGame()) listen()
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
  if (inGame()) listen()
  else void begin()
})

await begin()
