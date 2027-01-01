// Private HTTP/1.1 Unix domain socket (`control.sock`) for the control server.
//
// Verifies the control folder (owner, mode 0750, no ACLs, not a symlink),
// removes only this account's own stale socket, creates `control.sock` with
// mode 0660 before anyone can connect, and serves plain HTTP/1.1 with one
// request per connection, a 2 s hard deadline, 1 KiB request cap, 8 KiB
// response cap (more for the shelf and a picture), exact JSON keys, and at most 5
// simultaneous connections: 4 for the state and commands, 1 for the shelf and the pictures.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { isAbsolute, join, resolve } from 'node:path'
import { StartupError } from '../lan-tls.mjs'
import { readJsonBody } from './http.mjs'
import { HOLDER_RE, isHomeAddress } from './passes.mjs'
import { MAX_SEATS, currentResultsStandings, gameList, isAway, isConnected, shownScore } from './room.mjs'
import { shownOptions } from './settings.mjs'
import { GUESTS, PEOPLE } from './people.mjs'
import { againOf, byPlace, factsOf } from './shelf.mjs'
import { everyone } from './who.mjs'

export const CONTROL_SOCKET_NAME = 'control.sock'
export const CONTROL_DIR_MODE = 0o750
export const CONTROL_SOCKET_MODE = 0o660
export const CONTROL_MAX_CONNECTIONS = 5
export const CONTROL_TIMEOUT_MS = 2_000
export const CONTROL_MAX_REQUEST_BYTES = 1024
export const CONTROL_MAX_RESPONSE_BYTES = 8 * 1024
export const CONTROL_MAX_SHELF_BYTES = 16 * 1024 // What it says about 64 games.
export const CONTROL_MAX_PICTURE_BYTES = 128 * 1024 // One game's picture, as text in JSON.

const SOCKET_UMASK = 0o117
const PROBE_TIMEOUT_MS = 500
const ALLOWED_REFUSALS = new Set([
  'no-room',
  'stage-changed',
  'game-changed',
  'game-problem',
  'needs-players',
  'needs-photos',
  'needs-words',
  'needs-far',
  'not-now',
  'unknown-setting',
  'unknown-player',
])

const modeOf = stat => stat.mode & 0o7777

function hasExactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== expected.length) return false
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) return false
  }
  return true
}

function hasIncomingBody(req) {
  const len = req.headers['content-length']
  return Boolean(req.headers['transfer-encoding']) || (len !== undefined && Number(len) > 0)
}

export function hasNoAcl(dirPath, { execFn = execFileSync, platform = process.platform } = {}) {
  const args = platform === 'darwin' ? ['-lde', '--', dirPath] : ['-ld', '--', dirPath]
  let out
  try {
    out = execFn('/bin/ls', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) {
    if (error?.code === 'ENOENT' && platform !== 'darwin') {
      try {
        out = execFn('ls', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        return false
      }
    } else {
      return false
    }
  }
  if (typeof out !== 'string') return false
  const lines = out.split(/\r?\n/).filter(line => line.length > 0)
  if (lines.length !== 1) return false
  const modeField = lines[0].trimStart().split(/\s+/, 1)[0] ?? ''
  if (modeField.length < 10) return false
  if (modeField.slice(0, 10) !== 'drwxr-x---') return false
  if (modeField.includes('+')) return false
  return true
}

export function verifyControlDirectory(controlDir, {
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  checkNoAcl = hasNoAcl,
} = {}) {
  // `link/` and `link/.` would be followed before the link check below.
  if (typeof controlDir !== 'string' || !isAbsolute(controlDir) || resolve(controlDir) !== controlDir) {
    throw new StartupError('invalid-control-directory')
  }
  let stat
  try {
    stat = statFn(controlDir)
  } catch {
    throw new StartupError('invalid-control-directory')
  }
  if (
    stat.isSymbolicLink?.() ||
    !stat.isDirectory() ||
    stat.uid !== expectedUid ||
    modeOf(stat) !== CONTROL_DIR_MODE
  ) {
    throw new StartupError('invalid-control-directory')
  }
  if (!checkNoAcl(controlDir)) {
    throw new StartupError('invalid-control-directory')
  }
}

export function probeSocketLive(socketPath, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    let settled = false
    const finish = outcome => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(outcome)
    }
    const socket = createConnection(socketPath)
    const timer = setTimeout(() => finish('live'), timeoutMs)
    timer.unref?.()
    socket.once('connect', () => finish('live'))
    socket.once('error', error => {
      if (error?.code === 'ECONNREFUSED') finish('stale')
      else if (error?.code === 'ENOENT') finish('missing')
      else finish('error')
    })
  })
}

export async function removeOwnStaleSocket(socketPath, {
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  unlinkFn = unlinkSync,
  probeFn = probeSocketLive,
} = {}) {
  let stat
  try {
    stat = statFn(socketPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new StartupError('invalid-control-socket')
  }
  if (stat.isSymbolicLink?.() || !stat.isSocket() || stat.uid !== expectedUid) {
    throw new StartupError('invalid-control-socket')
  }
  const status = await probeFn(socketPath)
  if (status === 'live') {
    throw new StartupError('control-socket-in-use')
  }
  if (status === 'missing') return
  if (status !== 'stale') {
    throw new StartupError('invalid-control-socket')
  }

  let recheck
  try {
    recheck = statFn(socketPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new StartupError('invalid-control-socket')
  }
  if (recheck.isSymbolicLink?.() || !recheck.isSocket() || recheck.uid !== expectedUid) {
    throw new StartupError('invalid-control-socket')
  }
  try {
    unlinkFn(socketPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new StartupError('invalid-control-socket')
    }
  }
}

// Everyone in the room. In the results they come in the order of their places, the same as on the TV, and
// whoever joined since comes last. `place` is null outside the results and for whoever the game ranks nowhere.
function playersOf(state) {
  const standings = state.status === 'results' ? currentResultsStandings(state) : []
  const order = standings.map(entry => entry.id)
  const isPhoneGame = state.status === 'playing' && !state.games.get(state.game.kind).inFront
  const all = isPhoneGame ? state.players : everyone(state)
  const joinedSince = all.filter(player => !order.includes(player.id))
  return [...order.map(id => all.find(player => player.id === id)).filter(Boolean), ...joinedSince].map(player => ({
    id: player.id,
    avatar: player.avatar,
    name: player.name ?? '',
    score: shownScore(state, player),
    place: standings.find(entry => entry.id === player.id)?.place ?? null,
    isHost: player.id === state.hostId,
    connected: isConnected(state, player),
    away: isAway(state, player),
  }))
}

// The whole answer, to a read and to every write. No code, token, prompt, answer or drawing is in it.
export function buildControlState({ games, settings, packs, room, photos, played }) {
  const state = room && room.getState().status !== 'closed' ? room.getState() : null
  return {
    v: 2,
    room: state && {
      id: state.id,
      status: state.status,
      game: state.status === 'playing' ? state.game.kind : state.lastResult?.game ?? null,
      stage: state.stageNumber,
      needed: games.get(settings.chosen).min,
      canSkip: room.canSkip(),
      turnPlayerId: state.status === 'playing' ? games.get(state.game.kind).turnPlayerId?.(state.game) ?? null : null,
      players: playersOf(state),
    },
    chosen: settings.chosen,
    options: shownOptions(games, settings),
    games: gameList({ games, packs, players: state?.players ?? [], noPhone: state?.noPhone, remotes: state?.remotes, photos, far: state?.far, house: state?.house, played }),
  }
}

// What the shelf says about each game, and a mark of its picture that changes when the picture does. It's null for the two
// older games, whose pictures the control page has itself.
export function buildShelf({ games, pictures, played }) {
  const again = againOf(played, games)
  return {
    games: [...games.values()].sort(byPlace).map(game => {
      const svg = pictures.get(game.id)
      return { id: game.id, ...factsOf(game, MAX_SEATS), again: again.includes(game.id), picture: svg ? createHash('sha256').update(svg).digest('hex').slice(0, 16) : null }
    }),
  }
}

// What a page needs to run the game that's on, and isn't in the state. Apart from it like the seats, so an older control
// page never meets a field it doesn't know. `camera`: the house has one, and `asleep` while somebody has to wake
// it up first. `rest`: between two rounds.
function nowOf(hub) {
  const state = hub.getRoom()?.getState()
  return {
    room: state?.id ?? null,
    camera: Boolean(hub.camera?.who()),
    asleep: hub.camera?.who()?.doing === 'asleep',
    paused: state?.pause?.why ?? null,
    rest: state?.status === 'playing' && state.game.state?.step === 'rest',
  }
}

const isText = value => typeof value === 'string' && value !== ''
const isStage = Number.isSafeInteger

// Every write: exactly these fields, and what they become. One with `room` is about that room only.
const ROUTES = new Map([
  ['/choose', { fields: { game: isText } }],
  ['/set', { fields: { game: isText, key: isText, value: isText } }],
  ['/start', {
    fields: { game: isText, room: isText, stage: isStage },
    command: ({ game, stage }) => ({ type: 'operator-start', game, stage }),
  }],
  // That game now, whatever is on. What can't be played stops nothing.
  ['/play', {
    fields: { game: isText, room: isText, stage: isStage },
    command: ({ game, stage }) => ({ type: 'operator-play', game, stage }),
  }],
  ['/stop', {
    fields: { game: isText, room: isText, stage: isStage },
    command: ({ game, stage }) => ({ type: 'operator-stop', game, stage }),
  }],
  ['/pause', {
    fields: { game: isText, room: isText },
    command: ({ game }) => ({ type: 'operator-pause', game }),
  }],
  ['/go-on', {
    fields: { game: isText, room: isText },
    command: ({ game }) => ({ type: 'operator-go-on', game }),
  }],
  ['/skip', {
    fields: { room: isText, stage: isStage },
    command: ({ stage }) => ({ type: 'operator-skip', stage }),
  }],
  // No stage: a picture game moves on every few seconds while someone reads the question.
  ['/remove', {
    fields: { room: isText, playerId: isText },
    command: ({ playerId }) => ({ type: 'operator-remove', targetPlayerId: playerId }),
  }],
  ['/end', {
    fields: { room: isText },
    command: () => ({ type: 'remote-key', key: 'end-game' }),
  }],
])

// A way in for one phone. Not in ROUTES: its answer isn't the state, and no other answer ever holds a pass.
const PASS_ROUTE = {
  fields: {
    room: isText,
    holder: value => value === null || (typeof value === 'string' && HOLDER_RE.test(value)),
    home: isHomeAddress,
    runs: value => typeof value === 'boolean',
  },
}

// An evening with people far away, in far/link.mjs. An owner's page is the only one that sends these, and the control
// server is who makes sure of that. The answer is the evening. Not in ROUTES: no room has to be open for it.
const isId = value => typeof value === 'string' && /^[a-z0-9]{1,16}$/.test(value)
const FAR_ROUTES = new Map([
  ['/far/open', { fields: { names: value => typeof value === 'boolean' }, run: (far, { names }) => far.open({ names }) }],
  ['/far/close', { fields: {}, run: far => far.close() }],
  ['/far/new-link', { fields: {}, run: far => far.newLink() }],
  ['/far/names', { fields: { show: value => typeof value === 'boolean' }, run: (far, { show }) => far.showNames(show) }],
  ['/far/let-in', { fields: { id: isId }, run: (far, { id }) => far.letIn(id) }],
  ['/far/remove', { fields: { id: isId }, run: (far, { id }) => far.remove(id) }],
  // The one answer with the link in it, and with nothing else.
  ['/far/link', { fields: {}, link: true }],
])
const FAR_REFUSALS = new Set(['not-set-up', 'already', 'no-line', 'unknown', 'full', 'not-now'])

// Without the link itself, which has a request of its own. 'off' is a house that isn't set up for it.
function farState(far) {
  if (!far) return { phase: 'off' }
  const { phase, msLeft, names, link, linkNo, noLinkMs, doorIsFull, knocks, guests, ended } = far.state()
  const about = ({ id, name, place, zone, playerId, line }) => ({ id, name, place, zone, playerId, line })
  return {
    phase, msLeft, names, hasLink: link !== null, linkNo, noLinkMs, doorIsFull,
    knocks: knocks.map(about), guests: guests.map(about), ended,
  }
}

// What a page of an owner asked for: { status, body }. `far` is missing in a house that isn't set up for it.
export function farAnswer(far, path, body) {
  if (path === '/far') return { status: 200, body: farState(far) }
  const refuse = code => ({ status: 409, body: { error: FAR_REFUSALS.has(code) ? code : 'not-now' } })
  if (!far) return refuse('not-set-up')
  const route = FAR_ROUTES.get(path)
  if (route.link) {
    const { link } = far.state()
    return link ? { status: 200, body: { link } } : refuse('not-now')
  }
  const result = route.run(far, body)
  return result.ok ? { status: 200, body: farState(far) } : refuse(result.code)
}

// The house's camera (house-camera.mjs), for a page that may run games: the control server is who makes sure of that.
// Not in ROUTES: no room has to be open for it. `off` is a server without the camera's page, `wanted` a camera game
// that waits for one. The code is in the one answer to whoever asked for it, and in no other. `of` is the `rev` of the
// camera that somebody changes or removes, and null when there was none.
const CAMERA_FIELDS = { of: value => value === null || isText(value) }
const CAMERA_ROUTES = new Map([
  ['/camera/code', { fields: CAMERA_FIELDS, act: (camera, { of }) => camera.giveCode(of), reply: (_camera, { code }) => ({ code }) }],
  ['/camera/remove', { fields: CAMERA_FIELDS, act: (camera, { of }) => camera.remove(of), reply: cameraState }],
])
function cameraState(camera) {
  if (!camera) return { off: true }
  const who = camera.who()
  return { off: false, rev: who?.rev ?? null, name: who?.name ?? null, doing: who?.doing ?? null, wanted: camera.isWanted() }
}

// Who's playing (people.mjs), for a page that may run games. Like the camera's, and no room has to be open. These are the
// only answers on this socket with a name from the list of the house besides the players'.
const PERSON = value => PEOPLE.includes(value)
const SOMEBODY = value => PERSON(value) || GUESTS.includes(value)
const PEOPLE_ROUTES = new Map([
  ['/people/in', { fields: { person: PERSON }, act: (people, { person }) => people.come(person) }],
  ['/people/out', { fields: { person: SOMEBODY }, act: (people, { person }) => people.go(person) }],
  ['/people/guest', { fields: {}, act: people => people.come('guest') }],
  ['/people/add', { fields: { name: isText, little: value => typeof value === 'boolean' }, act: (people, body) => people.edit('add', body) }],
  ['/people/change', {
    fields: { person: PERSON, name: isText, avatar: isText, little: value => typeof value === 'boolean' },
    act: (people, body) => people.edit('change', body),
  }],
  ['/people/medals', { fields: { on: value => typeof value === 'boolean' }, act: (people, { on }) => people.countMedals(on) }],
  ['/people/remove', { fields: { person: PERSON }, act: (people, body) => people.edit('remove', body) }],
])
const PEOPLE_REFUSALS = new Set(['room-full', 'house-full', 'bad-person', 'name-taken', 'unknown-person', 'not-saved'])
const peopleState = people => (people ? { off: false, ...people.state() } : { off: true })

const fits = ({ fields }, body) =>
  hasExactKeys(body, Object.keys(fields)) && Object.entries(fields).every(([key, isRight]) => isRight(body[key]))

function mapRefusalCode(code) {
  if (code === 'room-closed') return 'no-room'
  if (ALLOWED_REFUSALS.has(code)) return code
  return 'not-now'
}

export async function startControlLink({
  controlDir,
  hub,
  games,
  packs,
  getSettings,
  getPhotos = () => [],
  pictures = new Map(), // Each game's own icon.svg, by its id.
  changeSetting,
  familyActs = () => {}, // Before anything that somebody does on the family's page, whether it can happen or not.
  getFar = () => null,
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  unlinkFn = unlinkSync,
  checkNoAcl = hasNoAcl,
  probeFn = probeSocketLive,
  maxConnections = CONTROL_MAX_CONNECTIONS,
  timeoutMs = CONTROL_TIMEOUT_MS,
  maxRequestBytes = CONTROL_MAX_REQUEST_BYTES,
  maxResponseBytes = CONTROL_MAX_RESPONSE_BYTES,
  report = () => {},
} = {}) {
  verifyControlDirectory(controlDir, { expectedUid, statFn, checkNoAcl })
  const socketPath = join(controlDir, CONTROL_SOCKET_NAME)
  await removeOwnStaleSocket(socketPath, { expectedUid, statFn, unlinkFn, probeFn })

  const sockets = new Set()
  const timers = new WeakMap()
  const seenRequest = new WeakSet()
  const badSockets = new WeakSet()
  let closed = false

  function sendJson(req, res, status, payload, destroyAfter = false, mostBytes = maxResponseBytes) {
    if (res.destroyed || req.socket?.destroyed) return
    const text = JSON.stringify(payload)
    const byteLength = Buffer.byteLength(text, 'utf8')
    if (byteLength > mostBytes) {
      report('controlResponseOversized')
      const fallback = '{"error":"oversized"}'
      res.writeHead(500, {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(fallback, 'utf8')),
        'Cache-Control': 'no-store',
        Connection: 'close',
      })
      res.end(fallback, () => req.socket?.destroy?.())
      return
    }
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': String(byteLength),
      'Cache-Control': 'no-store',
      Connection: 'close',
    })
    res.end(text, () => {
      if (destroyAfter || !req.complete) {
        req.socket?.destroy?.()
      }
    })
  }

  function currentState() {
    return buildControlState({
      games,
      settings: getSettings(),
      packs,
      room: hub.getRoom(),
      photos: getPhotos(),
      played: hub.played?.(),
    })
  }

  function write(route, body) {
    if (!route.command) return changeSetting(body)
    const room = hub.getRoom()
    if (!room || room.getState().status === 'closed') return { ok: false, code: 'no-room' }
    if (room.getState().id !== body.room) return { ok: false, code: 'stage-changed' }
    return hub.dispatch(route.command(body))
  }

  async function onRequest(req, res, expect = false) {
    const socket = req.socket
    if (closed || seenRequest.has(socket)) {
      socket?.destroy?.()
      return
    }
    seenRequest.add(socket)

    if (req.httpVersion !== '1.1') {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    const path = req.url
    if (path === '/state') {
      if (req.method !== 'GET' || hasIncomingBody(req)) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      sendJson(req, res, 200, currentState())
      return
    }

    // Which seats the phones with a pass have. Apart from the state, so a control page from before the passes
    // never meets a field it doesn't know.
    if (path === '/seats') {
      if (req.method !== 'GET' || hasIncomingBody(req)) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      sendJson(req, res, 200, { room: hub.getRoom()?.getState().id ?? null, seats: hub.seatsOfHolders() })
      return
    }

    if (path === '/now' && req.method === 'GET' && !hasIncomingBody(req)) {
      hub.tick()
      sendJson(req, res, 200, nowOf(hub))
      return
    }

    // The same for what each game is played with and by how many, and for a game's picture: a control page from before
    // doesn't ask.
    if (path === '/shelf' && req.method === 'GET' && !hasIncomingBody(req)) {
      sendJson(req, res, 200, buildShelf({ games, pictures, played: hub.played?.() }), false, CONTROL_MAX_SHELF_BYTES)
      return
    }
    if (path.startsWith('/picture/') && req.method === 'GET' && !hasIncomingBody(req)) {
      const svg = pictures.get(path.slice('/picture/'.length))
      if (svg) sendJson(req, res, 200, { svg: String(svg) }, false, CONTROL_MAX_PICTURE_BYTES)
      else sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    if (path === '/far' && req.method === 'GET' && !hasIncomingBody(req)) {
      sendJson(req, res, 200, farAnswer(getFar(), path).body)
      return
    }

    if (path === '/camera' && req.method === 'GET' && !hasIncomingBody(req)) {
      hub.tick()
      sendJson(req, res, 200, cameraState(hub.camera))
      return
    }

    if (path === '/people' && req.method === 'GET' && !hasIncomingBody(req)) {
      hub.tick()
      sendJson(req, res, 200, peopleState(hub.people))
      return
    }

    const route = req.method !== 'POST' ? undefined : path === '/pass' ? PASS_ROUTE : ROUTES.get(path) ?? FAR_ROUTES.get(path) ?? CAMERA_ROUTES.get(path) ?? PEOPLE_ROUTES.get(path)
    if (!route) {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    if (expect) res.writeContinue?.()

    let body
    try {
      body = await readJsonBody(req, {
        allowEmpty: false,
        allowAnyJson: false,
        maxBytes: maxRequestBytes,
        timeoutMs,
      })
    } catch {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    // Bytes after the body already got a 400, so nothing in the request may count.
    if (closed || res.destroyed || socket.destroyed || badSockets.has(socket)) return

    if (!fits(route, body)) {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }
    familyActs()
    if (FAR_ROUTES.has(path)) {
      const { status, body: answer } = farAnswer(getFar(), path, body)
      sendJson(req, res, status, answer)
      return
    }
    hub.tick()
    if (CAMERA_ROUTES.has(path)) {
      const result = hub.camera ? route.act(hub.camera, body) : { ok: false, code: 'not-now' }
      if (result.ok) sendJson(req, res, 200, route.reply(hub.camera, result))
      else sendJson(req, res, 409, { error: result.code })
      return
    }
    if (PEOPLE_ROUTES.has(path)) {
      const result = hub.people ? route.act(hub.people, body) : { ok: false }
      if (result.ok) sendJson(req, res, 200, peopleState(hub.people))
      else sendJson(req, res, 409, { error: PEOPLE_REFUSALS.has(result.code) ? result.code : 'not-now' })
      return
    }
    if (route === PASS_ROUTE) {
      const given = hub.givePass(body.room, body.holder, body.home, body.runs)
      if (given.ok) sendJson(req, res, 200, { pass: given.pass })
      else sendJson(req, res, 409, { error: mapRefusalCode(given.code) })
      return
    }
    const result = write(route, body)
    if (result.ok) sendJson(req, res, 200, currentState())
    else sendJson(req, res, 409, { error: mapRefusalCode(result.code) })
  }

  const server = createServer({
    headersTimeout: timeoutMs,
    requestTimeout: timeoutMs,
    keepAliveTimeout: 0,
    maxHeaderSize: maxRequestBytes,
  }, (req, res) => void onRequest(req, res, false))

  server.prependListener('connection', socket => {
    if (closed || sockets.size >= maxConnections) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    const timer = setTimeout(() => socket.destroy(), timeoutMs)
    timer.unref?.()
    timers.set(socket, timer)
    socket.once('close', () => {
      sockets.delete(socket)
      const activeTimer = timers.get(socket)
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer)
        timers.delete(socket)
      }
    })
    socket.on('error', () => socket.destroy())
  })

  server.on('checkContinue', (req, res) => void onRequest(req, res, true))
  server.on('checkExpectation', (req, res) => {
    sendJson(req, res, 400, { error: 'bad-request' }, true)
  })
  server.on('clientError', (_error, socket) => {
    badSockets.add(socket)
    if (!socket.writable || socket.writableEnded) {
      socket.destroy()
      return
    }
    const body = '{"error":"bad-request"}'
    socket.end(
      `HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
      () => socket.destroy(),
    )
  })

  let closing = null
  function close() {
    if (closing) return closing
    closed = true
    closing = new Promise(resolve => {
      for (const socket of sockets) {
        const activeTimer = timers.get(socket)
        if (activeTimer !== undefined) {
          clearTimeout(activeTimer)
          timers.delete(socket)
        }
        socket.destroy()
      }
      sockets.clear()
      if (!server.listening) {
        resolve()
        return
      }
      server.close(() => resolve())
    })
    return closing
  }

  try {
    // listen() makes the socket file before it returns, so no other code ever runs under this mask.
    const prevMask = process.umask(SOCKET_UMASK)
    try {
      server.listen(socketPath)
    } finally {
      process.umask(prevMask)
    }
    await once(server, 'listening')
  } catch (error) {
    await close()
    if (error instanceof StartupError) throw error
    throw new StartupError('invalid-control-socket')
  }

  try {
    const sockStat = statFn(socketPath)
    if (
      sockStat.isSymbolicLink?.() ||
      !sockStat.isSocket() ||
      sockStat.uid !== expectedUid ||
      modeOf(sockStat) !== CONTROL_SOCKET_MODE
    ) {
      throw new StartupError('invalid-control-socket')
    }
  } catch (error) {
    await close()
    if (error instanceof StartupError) throw error
    throw new StartupError('invalid-control-socket')
  }

  return {
    socketPath,
    close,
  }
}
