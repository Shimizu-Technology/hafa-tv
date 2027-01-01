// Signed TV game screen HTTPS server (port 8757) and attempt coordinator.
//
// Answers only while a daemon attempt is open and only to the TV IPv4 address
// named in `open`. Uses `choiceTrial` (unattended, no app choices, `End game`,
// `Start game`, and fixed `Set <key> <value>` signals) to prove the page is
// the TV, creates the room only at `matched`, issues a 128-bit `/stream/<key>`
// key bound to the active session, and sends `finish` only for signed End game,
// control socket End, or when nobody has been there for a while (room.mjs).

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { choiceTrial } from '../choice.mjs'
import {
  BODY_TIMEOUT_MS,
  GAME_SECURITY_HEADERS,
  HEADER_TIMEOUT_MS,
  PANEL_HOST,
  addModuleFiles,
  applySecurityHeaders,
  attachServerGuards,
  readJsonBody,
} from './http.mjs'
import { readTvAddress } from './mirror-picture.mjs'
import { GUESTS, PEOPLE } from './people.mjs'
import { PHOTO_ADDRESS } from './photo-names.mjs'
import { SHOW_TV_FILES } from './show.mjs'
import { loadStageAssets, STAGE_CSP, STAGE_SIGNAL_BYTES, startTvStage } from './stage.mjs'
import {
  TV_CHECK_BODY_BYTES, TV_CHECK_CSP, TV_CHECK_MS,
  createTvCheckReport, loadTvCheckAssets, tvCheckDownload,
} from './tv-check.mjs'
import { WENT_MAX_BYTES, createWent, gameOf } from './went.mjs'

export const TV_SCREEN_DEFAULT_PORT = 8757
export const MAX_SCREEN_BODY_BYTES = 512
export const ATTEMPT_MATCH_TIMEOUT_MS = 25_000
export const SIGN_IN_WINDOW_MS = 10_000
export const COMPARISON_WINDOW_MS = 15_000
export const SILENCE_LIMIT_MS = 9_000
export const END_GAME_SIGNAL = 'End game'
export const TAKE_OVER_SIGNAL = 'Take over' // What a page that was loaded again signs.

// Skip and Stop end with the last digits of the stage somebody pressed them in. The list of what the TV may sign is
// fixed, so it can't hold every stage, and one from this many stages ago can't arrive any more.
export const STAGE_MARKS = 20

// The newest stage with that mark: this one, or one that is over.
const stageOf = (mark, now) => now - (((now - mark) % STAGE_MARKS) + STAGE_MARKS) % STAGE_MARKS

// Everything the TV may sign besides moving about, and what each one does in the room. Each names the game that was
// on the screen: if somebody has just chosen another one, nothing starts.
export function buildScreenSignals(games) {
  const commands = new Map([
    [END_GAME_SIGNAL, { type: 'remote-key', key: 'end-game' }],
    ['Guest', { type: 'operator-guest' }],
    ['Close game', { type: 'operator-back' }],
  ])
  // Everybody by their place, so no name is ever signed.
  for (const person of [...PEOPLE, ...GUESTS]) {
    commands.set(`In ${person}`, { type: 'operator-in', person })
    commands.set(`Out ${person}`, { type: 'operator-out', person })
  }
  for (const { id: game, options } of games.values()) {
    commands.set(`Choose ${game}`, { type: 'choose', game })
    commands.set(`Open ${game}`, { type: 'operator-open', game }) // The screen before it.
    commands.set(`Start ${game}`, { type: 'operator-start', game })
    commands.set(`Continue ${game}`, { type: 'operator-continue', game })
    commands.set(`Pause ${game}`, { type: 'operator-pause', game, choosing: true }) // To look at the games.
    commands.set(`Go on ${game}`, { type: 'operator-go-on', game })
    for (let mark = 0; mark < STAGE_MARKS; mark++) {
      commands.set(`Skip ${game} ${mark}`, { type: 'operator-skip', game, mark })
      commands.set(`Stop ${game} ${mark}`, { type: 'operator-stop', game, mark })
      commands.set(`Play ${game} ${mark}`, { type: 'operator-play', game, mark }) // The mark is of the game that's on.
    }
    for (const { key, values } of options) {
      for (const { value } of values) commands.set(`Set ${game} ${key} ${value}`, { type: 'set-up', game, key, value })
    }
  }
  return { signals: [TAKE_OVER_SIGNAL, ...commands.keys()], commands }
}

const STREAM_PATH_RE = /^\/stream\/([0-9a-f]{32})$/
const CHECK_PATH_RE = /^\/tv-check\/([0-9a-f]{32})\/(line|ping|bulk|clip)$/
const STAGE_PATH_RE = /^\/tv-stage\/([0-9a-f]{32})\/(offer|answer|player|leave)$/
const VIDEO_PATH_RE = /^\/video\/([0-9a-f]{32})\/(offer|answer|said)$/
const WENT_PATH_RE = /^\/went\/([0-9a-f]{32})$/
const FINISH_REASONS = new Set(['tv-end-game', 'idle-timeout'])
const MAX_TIMER_DELAY_MS = 2_147_483_647

function defaultStreamKey() {
  return randomBytes(16).toString('hex')
}

function keysMatch(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false
  if (candidate.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(candidate, 'ascii'), Buffer.from(expected, 'ascii'))
}

function hasNoBody(req) {
  const len = req.headers['content-length']
  return !req.headers['transfer-encoding'] && !(len !== undefined && Number(len) > 0)
}

export function loadTvScreenAssets({ screenDir, art, modules = [], show = false }) {
  const assets = new Map()
  const files = [
    ['/', 'tv.html', 'text/html; charset=utf-8'],
    ['/screen/screen.js', 'screen.js', 'text/javascript; charset=utf-8'],
    ['/screen/tv.js', 'tv.js', 'text/javascript; charset=utf-8'],
    ['/screen/screen.css', 'screen.css', 'text/css; charset=utf-8'],
  ]
  for (const [route, file, type] of files) {
    const bytes = readFileSync(join(screenDir, file))
    assets.set(route, { type, bytes })
  }
  if (art) {
    for (const [key, svg] of art) {
      const bytes = Buffer.isBuffer(svg) ? svg : Buffer.from(svg, 'utf8')
      assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes })
    }
  }
  assets.set('/screen/panel-host.js', PANEL_HOST)
  if (show) {
    for (const [route, file] of SHOW_TV_FILES) assets.set(route, file)
    const { type, bytes } = assets.get('/')
    const scripts = [...SHOW_TV_FILES.keys()].map(route => `  <script src="${route}" defer></script>\n`).join('')
    assets.set('/', { type, bytes: Buffer.from(bytes.toString('utf8').replace('  <script src="/screen/tv.js"', `${scripts}  <script src="/screen/tv.js"`)) })
  }
  assets.tvCheck = loadTvCheckAssets()
  const checkHtml = assets.get('/').bytes.toString('utf8')
    .replace('</head>', '  <link rel="stylesheet" href="/screen/check/check.css">\n</head>')
    .replace('  <script src="/screen/tv.js"', [
      'check', 'graphics', 'video',
    ].map(name => `  <script src="/screen/check/${name}.js" defer></script>\n`).join('') + '  <script src="/screen/tv.js"')
  assets.tvCheck.set('/', { type: assets.get('/').type, bytes: Buffer.from(checkHtml) })
  // The stage is opt-in. A damaged stage bundle must not block ordinary Games.
  try {
    assets.stage = loadStageAssets()
    const stageHtml = assets.get('/').bytes.toString('utf8')
      .replace('</head>', '  <link rel="stylesheet" href="/screen/stage-receiver.css">\n</head>')
      .replace('  <script src="/screen/tv.js"', '  <script src="/screen/stage-wire.js" defer></script>\n' +
        '  <script src="/screen/stage-catch-up.js" defer></script>\n' +
        '  <script src="/screen/stage-media.js" defer></script>\n' +
        '  <script src="/screen/stage-tiles.js" defer></script>\n' +
        '  <script src="/screen/stage-receiver.js" defer></script>\n  <script src="/screen/tv.js"')
    assets.stage.receiver.set('/', { type: assets.get('/').type, bytes: Buffer.from(stageHtml) })
  } catch {
    assets.stage = null
  }
  return addModuleFiles(assets, modules, 'tv')
}

export function createTvScreenController({
  hub,
  getOrigin,
  allowedPeer = () => true,
  assets = new Map(),
  games = new Map(),
  createRoomForAttempt,
  takeCheck = () => false,
  takeStage = () => false,
  stageOptions,
  show = null,
  demos = null, // What a demo needs: { signals, assets(plan), create(plan, over), disarm() }, where assets() gives null if there's no such game. demo.mjs
  readPhoto = null, // (id, step) -> the JPEG of a family photo, or null
  sendDaemon = () => false,
  now = () => performance.now(),
  nextStreamKey = defaultStreamKey,
  bodyTimeout = BODY_TIMEOUT_MS,
  autoTimer = true,
  onDropSockets = () => {},
  report = () => {},
} = {}) {
  const { signals: screenSignals, commands: signalCommands } = buildScreenSignals(games)
  const went = createWent({ report })
  let attempt = null
  let timer = null
  let destroyed = false
  const stageStops = new Set()

  // A demo has a room and a show of its own.
  const hubNow = () => attempt?.demo?.run?.hub ?? hub
  const showNow = () => (attempt?.demo ? attempt.demo.run?.show ?? null : show)

  function keepUntil(stopped) {
    stageStops.add(stopped)
    stopped.then(() => stageStops.delete(stopped))
  }

  function stopDemo(mine) {
    const run = mine.demo?.run
    if (!run) return
    mine.demo.run = null
    keepUntil(run.stop().catch(() => report('gamesDemo:cleanup-error')))
  }

  function openRoom({ isWarm = false } = {}) {
    const created = createRoomForAttempt()
    hub.setRoom(created.room, created.meta)
    report('gamesRoomOpened')
    if (!isWarm) show?.warm?.()
  }

  // Somebody of the family wants the games: the demo is gone, and here they are. One that hasn't begun never does.
  function leaveDemo() {
    const mine = attempt
    if (!mine?.demo || mine.finishing) return
    stopDemo(mine)
    mine.demo = null
    if (!mine.matched) return report('gamesDemo:cancelled')
    mine.streamKey = nextStreamKey()
    openRoom({ isWarm: true }) // By the demo's own Chrome, which may still be on its way out.
  }

  // Also one that's only armed: its marker is used up, so it doesn't come some other evening.
  function familyActs() {
    if (destroyed) return
    if (demos?.disarm()) report('gamesDemo:cancelled')
    leaveDemo()
  }

  // The games are open, or about to be, also with nobody in them yet.
  const isInUse = () => {
    const state = hub?.getRoom?.()?.getState()
    return Boolean(state && state.status !== 'closed') || Boolean(attempt && !attempt.demo && !attempt.check && !attempt.finishing)
  }

  // They're on the TV right now, and it's signed in. A demo counts, the measurings don't, and photos never do.
  const isOpen = () => !destroyed && Boolean(attempt?.matched && !attempt.finishing && !attempt.check)

  function stopStage(mine) {
    if (!mine.stage) return
    keepUntil(mine.stage.stop().catch(() => report('gamesStage:cleanup-error')))
    mine.stage = null
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function nextDeadlineAt() {
    if (destroyed || !attempt) return null
    let earliest = attempt.check && !attempt.finishing ? attempt.check.until : Infinity
    if (!attempt.matched) {
      const openDue = attempt.openedAt + ATTEMPT_MATCH_TIMEOUT_MS
      if (openDue < earliest) earliest = openDue
    }
    if (attempt.trial) {
      if (attempt.focusedAt === null) {
        const signInDue = attempt.beganAt + SIGN_IN_WINDOW_MS
        if (signInDue < earliest) earliest = signInDue
      } else {
        const silenceDue = attempt.lastContactAt + SILENCE_LIMIT_MS
        if (silenceDue < earliest) earliest = silenceDue
        if (!attempt.matched) {
          const cmpDue = attempt.focusedAt + COMPARISON_WINDOW_MS
          if (cmpDue < earliest) earliest = cmpDue
        }
      }
    }
    return Number.isFinite(earliest) ? earliest : null
  }

  function schedule() {
    clearTimer()
    if (!autoTimer || destroyed) return
    const due = nextDeadlineAt()
    if (due === null) return
    const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, Math.ceil(due - now())))
    timer = setTimeout(() => {
      timer = null
      tick()
    }, delay)
    timer.unref?.()
  }

  function teardownAttempt(reason) {
    if (!attempt) return
    const prev = attempt
    attempt = null
    clearTimer()
    prev.trial?.stop()
    stopStage(prev)
    stopDemo(prev)
    if (hub?.getRoom?.()) {
      hub.closeRoom(reason)
    } else {
      hub?.closeScreenStream?.()
    }
    onDropSockets(() => true)
  }

  function stageLeft(mine, reason) {
    if (mine.stageReason) return false
    mine.stageReason = reason
    report(`gamesStage:tv:${reason}`)
    return true
  }

  function sync() {
    if (destroyed || !attempt) return
    const t = now()
    if (!attempt.matched && t >= attempt.openedAt + ATTEMPT_MATCH_TIMEOUT_MS) {
      report('tvAttemptMatchTimeout')
      teardownAttempt('match-timeout')
      return
    }
    if (attempt.check && !attempt.finishing && t >= attempt.check.until) {
      if (attempt.stageMode) stageLeft(attempt, 'late')
      else attempt.check.log(['end', 'timeout', TV_CHECK_MS])
      finish('check-timeout')
    }
    if (attempt.trial && !attempt.trial.live()) {
      if (attempt.check && attempt.matched && !attempt.finishing) {
        if (attempt.stageMode) stageLeft(attempt, 'stall')
        else attempt.check.log(['end', 'timeout', Math.floor(t - attempt.openedAt)])
        finish('check-silent')
      }
      report('tvSessionExpired')
      teardownAttempt('tv-silent')
    }
  }

  function tick() {
    if (destroyed) return
    sync()
    hubNow()?.tick?.()
    sync()
    schedule()
  }

  function handleDaemonMessage(msg) {
    if (destroyed || !msg || typeof msg !== 'object') return
    sync()

    if (msg.type === 'open') {
      const wasInUse = isInUse()
      if (attempt) {
        teardownAttempt('replaced-attempt')
      } else {
        onDropSockets(() => true)
      }
      const openedAt = now()
      const plan = (assets.stage || demos) && takeStage()
      const demo = plan?.demo && demos ? openDemo(plan.demo, wasInUse) : null
      const stagePlan = assets.stage && !plan?.demo && plan
      const stageMode = Boolean(stagePlan)
      const check = (stageMode || (assets.tvCheck && takeCheck()))
        ? { until: openedAt + TV_CHECK_MS, log: createTvCheckReport(report), ping: 20, bulk: 1, clip: 1 }
        : null
      attempt = {
        check,
        demo, // { plan, files, run }, and `run` from when the TV is known until it's over.
        files: demo?.files ?? null, // What its page is made of. It's the same page if somebody of the family takes over.
        stageMode, stagePlan,
        stage: null,
        id: msg.attempt,
        tv: msg.tv,
        openedAt,
        began: false,
        beganAt: null,
        focusedAt: null,
        lastContactAt: null,
        trial: null,
        matched: false,
        sessionId: null,
        challenge: null, // The newest, once a page has signed in.
        streamKey: null,
        started: null, // The first stage of the game it has just started.
        finishing: false,
        finishSent: false,
        lastAccepted: null,
      }
      sendDaemon('armed', msg.attempt)
      report('tvAttemptArmed')
      schedule()
      return
    }

    if (msg.type === 'matched') {
      if (!attempt || attempt.id !== msg.attempt || attempt.matched || !attempt.trial) {
        return
      }
      const comparison = attempt.trial.comparison()
      if (!comparison || !attempt.trial.confirm(comparison)) {
        sync()
        schedule()
        return
      }
      attempt.matched = true
      attempt.streamKey = nextStreamKey()
      if (attempt.check) {
        report(attempt.stageMode ? 'gamesStage:start' : 'gamesTvCan:start')
      } else if (attempt.demo) {
        startDemo(attempt)
      } else openRoom()
      schedule()
      return
    }

    if (msg.type === 'gone') {
      if (!attempt || attempt.id !== msg.attempt) {
        return
      }
      report('tvAttemptGone')
      teardownAttempt('tv-gone')
    }
  }

  // With `files` null there's nothing to show, and the photos are back as soon as the TV is known: whoever armed it isn't a
  // family that wants to play.
  function openDemo(plan, isBusy) {
    if (isBusy) {
      report('gamesDemo:busy')
      return null
    }
    let files = null
    try {
      files = demos.assets(plan)
      if (!files) report('gamesDemo:no-such-game')
    } catch { report('gamesDemo:broken') }
    return { plan, files, run: null }
  }

  function startDemo(mine) {
    const { demo } = mine
    if (!demo.files) return finish('demo-broken')
    report('gamesDemo:start')
    try {
      demo.run = demos.create(demo.plan, word => { if (attempt === mine) finish(`demo-${word}`) })
      demo.run.start()
    } catch {
      demo.run?.stop('broken').catch(() => {}) // finish() waits for it.
      finish('demo-broken')
    }
  }

  function handleDaemonDisconnect() {
    if (destroyed) return
    if (attempt) {
      report('tvAttemptSocketClosed')
      teardownAttempt('socket-closed')
    }
  }

  function finish(reason) {
    if (!attempt?.matched || attempt.finishSent) return
    attempt.finishing = true
    attempt.finishSent = true
    attempt.streamKey = null
    stopStage(attempt)
    stopDemo(attempt)
    sendDaemon('finish', attempt.id)
    report(`tvFinishSent:${reason}`)
    schedule()
  }

  function handleRoomClosed(reason) {
    if (destroyed) return
    sync()
    if (FINISH_REASONS.has(reason)) finish(reason)
  }

  function deny(req, res) {
    if (res.destroyed || req.socket?.destroyed) return { isStream: false }
    res.writeHead(404, { Connection: 'close' })
    res.end('', () => {
      if (!req.complete) req.socket?.destroy?.()
    })
    return { isStream: false }
  }

  async function handle(req, res, { peer = req.socket?.remoteAddress, expect = false } = {}) {
    applySecurityHeaders(res)
    sync()

    const origin = typeof getOrigin === 'function' ? getOrigin() : getOrigin
    if (
      destroyed ||
      !req.socket?.encrypted ||
      !origin ||
      req.headers.host !== origin.host ||
      !allowedPeer(peer) ||
      !attempt ||
      peer !== attempt.tv
    ) {
      return deny(req, res)
    }

    const path = req.url
    const checkAsset = attempt.check && (attempt.stageMode ? assets.stage.receiver : assets.tvCheck).get(path)
    const asset = checkAsset || (attempt.demo?.files ?? assets).get(path) || attempt.files?.get(path)
    if (asset) {
      if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
      // The pictures of a hidden game are for the signed-in TV, while its demo runs.
      if (asset.type.startsWith('image/') && !checkAsset && !assets.has(path) && !(attempt.demo?.run && attempt.trial?.live())) return deny(req, res)
      if ((show || attempt.files) && path === '/') res.setHeader('Content-Security-Policy', `${GAME_SECURITY_HEADERS['Content-Security-Policy']}; media-src blob:`)
      if (checkAsset && path === '/') res.setHeader('Content-Security-Policy', attempt.stageMode ? STAGE_CSP : TV_CHECK_CSP)
      res.writeHead(200, { 'Content-Type': asset.type })
      res.end(asset.bytes)
      return { isStream: false }
    }

    if (attempt.check && path !== '/begin' && path !== '/event') {
      const mine = attempt
      const site = req.headers['sec-fetch-site']
      const proof = key => attempt === mine && mine.matched && !mine.finishing &&
        now() < mine.check.until && mine.trial?.live() && keysMatch(key, mine.streamKey)
      if (site !== undefined && site !== 'same-origin') return deny(req, res)

      if (mine.stageMode) {
        const match = STAGE_PATH_RE.exec(path)
        if (!match || !proof(match[1])) return deny(req, res)
        let data = {}
        if (match[2] === 'offer') {
          if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
          mine.stage ??= startTvStage({
            ...stageOptions, tv: mine.tv, assets: assets.stage, tvAssets: assets,
            plan: mine.stagePlan,
            windowMs: TV_CHECK_MS,
            remaining: () => Math.max(0, Math.floor(mine.check.until - now())), report,
          })
          data = mine.stage.offer()
        } else {
          const leave = match[2] === 'leave'
          if (req.method !== 'POST' || req.headers.origin !== origin.origin || (!leave && !mine.stage)) return deny(req, res)
          if (expect) res.writeContinue?.()
          const body = await readJsonBody(req, { maxBytes: leave ? 80 : match[2] === 'player' ? 2048 : STAGE_SIGNAL_BYTES, timeoutMs: bodyTimeout }).catch(() => null)
          if (!proof(match[1])) return deny(req, res)
          if (leave) {
            if (!['back', 'stall', 'no-picture', 'late', 'done'].includes(body?.reason) || !stageLeft(mine, body.reason)) return deny(req, res)
          } else if (match[2] === 'player') {
            if (!mine.stage?.player(body)) return deny(req, res)
          } else if (!mine.stage?.answer(body)) return deny(req, res)
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
        return { isStream: false }
      }
      const match = CHECK_PATH_RE.exec(path)
      const isOurs = () => proof(match[1])
      if (!match || !isOurs()) return deny(req, res)
      const kind = match[2]
      if (kind === 'line') {
        if (req.method !== 'POST' || req.headers.origin !== origin.origin) return deny(req, res)
        if (expect) res.writeContinue?.()
        const line = await readJsonBody(req, { allowAnyJson: true, maxBytes: TV_CHECK_BODY_BYTES, timeoutMs: bodyTimeout }).catch(() => null)
        if (!isOurs() || !mine.check.log(line)) return deny(req, res)
      } else {
        if (req.method !== 'GET' || !hasNoBody(req) || mine.check[kind] <= 0) return deny(req, res)
        mine.check[kind]--
      }
      if (kind === 'bulk' || kind === 'clip') {
        const bytes = kind === 'bulk' ? tvCheckDownload() : assets.tvCheck.clip
        res.writeHead(200, {
          'Content-Type': kind === 'bulk' ? 'application/octet-stream' : 'video/mp4',
          'Content-Length': bytes.length,
        })
        res.end(bytes)
      } else {
        res.writeHead(204)
        res.end()
      }
      return { isStream: false }
    }

    const streamMatch = STREAM_PATH_RE.exec(path)
    if (streamMatch) {
      if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
      const site = req.headers['sec-fetch-site']
      if (site !== undefined && site !== 'same-origin') return deny(req, res)
      if (
        !attempt ||
        !attempt.matched ||
        attempt.finishing ||
        !attempt.streamKey ||
        !attempt.trial?.live() ||
        !keysMatch(streamMatch[1], attempt.streamKey)
      ) {
        return deny(req, res)
      }
      hubNow().openScreenStream(req, res, { closeOnRoomClose: true })
      return { isStream: true }
    }

    const photoMatch = readPhoto && PHOTO_ADDRESS.exec(path)
    if (photoMatch) {
      if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
      const site = req.headers['sec-fetch-site']
      if (site !== undefined && site !== 'same-origin') return deny(req, res)
      const mine = attempt
      const asked = () => (attempt === mine && mine.matched && !mine.finishing && mine.trial?.live()
        ? hub.screenPhoto(photoMatch[1])
        : null)
      const photo = asked()
      const bytes = photo && await readPhoto(photo.id, photo.step).catch(() => null)
      // Reading takes a moment. The round may be over by now, or the TV gone.
      if (!bytes || !asked()) return deny(req, res)
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length })
      res.end(bytes)
      return { isStream: false }
    }

    // The camera's picture: mirror-picture.mjs.
    const mirrorAsk = readTvAddress(path)
    if (mirrorAsk) {
      if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
      const site = req.headers['sec-fetch-site']
      if (site !== undefined && site !== 'same-origin') return deny(req, res)
      const isOurs = attempt.matched && !attempt.finishing && attempt.trial?.live()
      const bytes = isOurs ? hub.screenMirror(mirrorAsk) : null
      if (!bytes) return deny(req, res)
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length })
      res.end(bytes)
      return { isStream: false }
    }

    // The video of a game that this Mac draws, for the page that has the stream: show.mjs.
    const videoMatch = VIDEO_PATH_RE.exec(path)
    if (videoMatch) {
      const mine = attempt, show = showNow(), [, key, what] = videoMatch
      const isOurs = () => attempt === mine && showNow() === show && mine.streamKey && mine.matched && !mine.finishing && mine.trial?.live() && keysMatch(key, mine.streamKey)
      const site = req.headers['sec-fetch-site']
      if ((site !== undefined && site !== 'same-origin') || !isOurs()) return deny(req, res)
      let data = {}
      if (what === 'offer') {
        if (req.method !== 'GET' || !hasNoBody(req)) return deny(req, res)
        data = show ? show.offer() : { off: true }
      } else {
        if (!show || req.method !== 'POST' || req.headers.origin !== origin.origin) return deny(req, res)
        if (expect) res.writeContinue?.()
        const body = await readJsonBody(req, { maxBytes: what === 'said' ? 400 : STAGE_SIGNAL_BYTES, timeoutMs: bodyTimeout }).catch(() => null)
        if (!isOurs() || !(what === 'said' ? show.said(body) : show.answer(body, mine.tv))) return deny(req, res)
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
      return { isStream: false }
    }

    // How a game went on this TV: went.mjs. Whoever has the stream may say it.
    const wentMatch = WENT_PATH_RE.exec(path)
    if (wentMatch) {
      const isOurs = () => attempt?.streamKey && attempt.matched && !attempt.finishing && attempt.trial?.live() && keysMatch(wentMatch[1], attempt.streamKey)
      const site = req.headers['sec-fetch-site']
      if (req.method !== 'POST' || (site !== undefined && site !== 'same-origin') || req.headers.origin !== origin.origin || !isOurs()) return deny(req, res)
      if (expect) res.writeContinue?.()
      const game = gameOf(hubNow().getRoom?.()) // Now: the next one can begin before the numbers are here.
      const numbers = await readJsonBody(req, { allowEmpty: false, allowAnyJson: true, maxBytes: WENT_MAX_BYTES, timeoutMs: bodyTimeout }).catch(() => null)
      if (!isOurs() || !went(game, numbers)) return deny(req, res)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
      return { isStream: false }
    }

    if (path !== '/begin' && path !== '/event') {
      return deny(req, res)
    }
    if (req.method !== 'POST') return deny(req, res)
    const site = req.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin') return deny(req, res)
    if (req.headers.origin !== origin.origin) return deny(req, res)

    const capturedId = attempt.id
    if (expect) res.writeContinue?.()

    let packet
    let raw
    try {
      const parsed = await readJsonBody(req, {
        allowEmpty: false,
        allowAnyJson: true,
        includeRaw: true,
        maxBytes: MAX_SCREEN_BODY_BYTES,
        timeoutMs: bodyTimeout,
      })
      packet = parsed.value
      raw = parsed.raw
    } catch {
      return deny(req, res)
    }

    if (destroyed || res.destroyed || req.socket?.destroyed) return { isStream: false }

    sync()
    if (!attempt || attempt.id !== capturedId || peer !== attempt.tv) {
      return deny(req, res)
    }

    if (path === '/begin') {
      if (packet !== null) return deny(req, res)
      if (attempt.began) {
        // The TV loaded its page again, or somebody says so. Asking changes nothing, and the answer is no secret:
        // the next packet counts only when it's signed with the key of the page that signed in first.
        if (attempt.challenge === null || !attempt.trial.live()) return deny(req, res)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: attempt.sessionId, challenge: attempt.challenge, again: true }))
        return { isStream: false }
      }
      attempt.began = true
      attempt.beganAt = now()
      attempt.trial = choiceTrial(origin.origin, now, [], true, attempt.demo ? demos.signals : screenSignals)
      const start = attempt.trial.begin()
      if (!start) {
        return deny(req, res)
      }
      attempt.sessionId = start.id
      schedule()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(start))
      return { isStream: false }
    }

    // POST /event
    if (!attempt.trial || !Array.isArray(packet) || packet.length !== 3) {
      return deny(req, res)
    }
    // `Vizio Home` is explicitly refused before `submit` because `choice.mjs` ends the session on it.
    if (packet[0] === 'Vizio Home') {
      return deny(req, res)
    }
    if (!attempt.trial.live()) {
      sync()
      schedule()
      return deny(req, res)
    }

    // Exact-byte repeat of the newest accepted packet returns the cached answer
    // with no `shown`, no new challenge, and no side effects.
    if (
      attempt.lastAccepted &&
      raw.length === attempt.lastAccepted.raw.length &&
      timingSafeEqual(raw, attempt.lastAccepted.raw)
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(attempt.lastAccepted.body)
      return { isStream: false }
    }

    const reply = attempt.trial.submit(packet)
    if (!reply) {
      sync()
      schedule()
      return deny(req, res)
    }

    const eventTime = now()
    attempt.lastContactAt = eventTime
    attempt.challenge = reply.challenge
    const eventName = packet[0]
    if (eventName === 'focus') {
      attempt.focusedAt = eventTime
      attempt.trial.beginComparison(eventTime + COMPARISON_WINDOW_MS)
    }

    sendDaemon('shown', attempt.id)

    if (reply.state === 'active' && !attempt.finishing) {
      if (attempt.check) {
        // A reload still proves itself, but never starts a second measurement.
        if (eventName === END_GAME_SIGNAL || eventName === TAKE_OVER_SIGNAL) finish('check-end')
      } else if (eventName === TAKE_OVER_SIGNAL) {
        // The page that signed in last is the only one that may open the stream.
        attempt.streamKey = nextStreamKey()
      } else if (attempt.demo) {
        if (eventName === END_GAME_SIGNAL) finish('demo-end')
        else if (eventName === 'pulse') hubNow()?.tick()
        else leaveDemo() // Any key at all.
      } else if (eventName === 'move') {
        hub.dispatch({ type: 'remote-key', key: 'move' })
      } else if (signalCommands.has(eventName)) {
        hub.tick()
        const { mark, ...command } = signalCommands.get(eventName)
        const stage = hub.getRoom?.()?.getState().stageNumber
        if (mark !== undefined) command.stage = stageOf(mark, stage)
        else if (command.type === 'operator-start') command.stage = stage
        // Back, and the start before it is through already: the room takes that one back.
        if (command.type === 'operator-back' && attempt.started) command.started = attempt.started
        const result = hub.dispatch(command)
        // Whatever else comes in between, somebody who sits out or a setting, it's still the same start.
        if (attempt && command.type === 'operator-start' && result?.ok) attempt.started = hub.getRoom?.()?.getState().gameSince
        else if (attempt && command.type === 'operator-back') attempt.started = null
      } else if (eventName === 'pulse') {
        hub.tick()
      }
    }

    if (!attempt || attempt.id !== capturedId) {
      return deny(req, res)
    }

    const responseBody = { state: reply.state, challenge: reply.challenge }
    if (attempt.demo) {
      responseBody.demo = true // Any key ends it.
      if (!attempt.demo.plan.sound) responseBody.quiet = true
      else if (attempt.demo.plan.early !== null) responseBody.early = attempt.demo.plan.early
    }
    if (reply.state === 'active') {
      if (attempt.finishing) {
        responseBody.closing = true
      } else if (attempt.check) {
        responseBody.check = attempt.streamKey
        if (attempt.stageMode) responseBody.stage = true
        responseBody.checkMs = Math.max(0, Math.floor(attempt.check.until - now()))
      } else if (attempt.streamKey) {
        responseBody.stream = attempt.streamKey
      }
    }

    const responseJson = JSON.stringify(responseBody)
    attempt.lastAccepted = { raw, body: responseJson }

    schedule()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(responseJson)
    return { isStream: false }
  }

  function isPeerAllowed(peer) {
    if (destroyed) return false
    sync()
    return Boolean(attempt && peer === attempt.tv)
  }

  function destroy() {
    if (destroyed) return Promise.all(stageStops)
    destroyed = true
    clearTimer()
    if (attempt) {
      attempt.trial?.stop()
      stopStage(attempt)
      stopDemo(attempt)
      attempt = null
    }
    onDropSockets(() => true)
    return Promise.all(stageStops)
  }

  return Object.assign(handle, {
    signals: Object.freeze([...screenSignals]),
    handleDaemonMessage,
    handleDaemonDisconnect,
    handleRoomClosed,
    isOpen,
    familyActs, // For the family's page: whatever somebody does there about the games.
    isPeerAllowed,
    tick,
    destroy,
    getAttempt: () => (attempt ? {
      id: attempt.id,
      tv: attempt.tv,
      began: attempt.began,
      matched: attempt.matched,
      finishing: attempt.finishing,
      streamKey: attempt.streamKey,
    } : null),
  })
}

export function createScreenServer({
  tls,
  sockets = new Set(),
  headerTimeout = HEADER_TIMEOUT_MS,
  socketIdle = HEADER_TIMEOUT_MS,
  ...options
}) {
  const baseAllowedPeer = options.allowedPeer ?? (() => true)
  let guards = null
  const controller = createTvScreenController({
    ...options,
    allowedPeer: baseAllowedPeer,
    onDropSockets: predicate => guards?.dropSockets(predicate),
  })
  const pending = new WeakMap()
  const streamSockets = new WeakSet()

  async function onRequest(req, res, expect = false) {
    const socket = req.socket
    pending.set(socket, (pending.get(socket) ?? 0) + 1)
    try {
      const outcome = await controller(req, res, { peer: socket.remoteAddress, expect })
      if (outcome?.isStream) {
        streamSockets.add(socket)
      }
    } finally {
      const left = (pending.get(socket) ?? 1) - 1
      if (left > 0) pending.set(socket, left)
      else pending.delete(socket)
    }
  }

  const server = createServer({
    ...tls,
    handshakeTimeout: headerTimeout,
    headersTimeout: headerTimeout,
    requestTimeout: 0,
    connectionsCheckingInterval: 250,
  }, (req, res) => void onRequest(req, res, false))

  server.on('checkContinue', (req, res) => void onRequest(req, res, true))
  guards = attachServerGuards(server, {
    allowedPeer: peer => baseAllowedPeer(peer) && controller.isPeerAllowed(peer),
    sockets,
    socketLimit: 16,
    peerLimit: 16,
    socketIdle,
    streamSockets,
    pending,
  })

  return Object.assign(server, {
    controller,
    headers: GAME_SECURITY_HEADERS,
  })
}
