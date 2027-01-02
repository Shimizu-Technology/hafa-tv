// Guest HTTP/HTTPS handlers, rate limits, cookie handling, and TLS server
// for Hafa TV phone games.

import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readLineAddress } from './camera-line.mjs'
import { LARGE_PICTURE_MAX_BYTES, MIRROR_MAX_BYTES, MIRROR_PER_SEC_LIMIT, MIRROR_READ_MS, cleanPicture, readPicturePose, readSendAddress } from './mirror-picture.mjs'
import { DOINGS } from './house-camera.mjs'
import { WAVES } from './far/rules.mjs'
import { createRoomHub } from './stream.mjs'

export const COOKIE_NAME = '__Host-hafagame'
export const COOKIE_MAX_AGE_S = 4 * 3600
// The key of the house's camera (house-camera.mjs). It stays, and every visit makes it last anew. No browser keeps one longer.
export const CAMERA_COOKIE_NAME = '__Host-hafacamera'
export const CAMERA_COOKIE_MAX_AGE_S = 400 * 24 * 3600
export const MAX_BODY_BYTES = 4 * 1024
export const HEADER_TIMEOUT_MS = 10_000
export const BODY_TIMEOUT_MS = 10_000
export const SOCKET_LIMIT = 64
export const PEER_SOCKET_LIMIT = 16
export const ROOM_CHECK_PEER_LIMIT = 10
export const ROOM_CHECK_GLOBAL_LIMIT = 100
export const JOIN_PEER_LIMIT = 10
export const JOIN_GLOBAL_LIMIT = 100
// Every phone that comes over Tailscale arrives with one address, this computer's own (`sharedPeer`). Together they have
// this many connections and tries. Their connections are beside the ones of the phones on the home Wi-Fi. Their tries also
// count towards the limit for everybody, and at least half of that is left for home. A phone is told apart by its cookie
// here, so among the phones over Tailscale the limits are fair play and no wall.
export const SHARED_PEER_SOCKET_LIMIT = 64
export const SHARED_PEER_TRY_LIMIT = 50
export const COMMAND_PER_SEC_LIMIT = 5
export const INPUT_PER_SEC_LIMIT = 80
export const LINES_PER_SEC_LIMIT = 4
const LINE_BYTES = 32 * 1024
export const MAX_INPUT_BYTES = 704 // Room for 72 numbers in `more`.
const MAX_MORE = 72 // Over 40 only from the camera of a body game: stream.mjs.

const JSON_TYPE = 'application/json'
const ALLOWED_DO_TYPES = new Set([
  'set-name',
  'set-avatar',
  'choose-game',
  'another-game',
  'set-option',
  'continue',
  'start-game',
  'answer',
  'draw-batch',
  'draw-clear',
  'skip-drawing',
  'remove-player',
  'leave',
  'act',
  'skip',
  'set-little',
  'let-choose',
  'stop-game',
  'end-games',
  'play-game',
  'list-games',
  'pause-game',
  'go-on',
  'be',
  'person-in',
  'person-out',
  'guest-in',
  'open-game',
  'close-game',
  'stay',
  'wave', // Only while a guest from far away is in: games/far/evening.mjs.
])
const DRAWING_COMMANDS = new Set(['draw-batch', 'draw-clear'])

export const GAME_SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // Only the camera page (camera/assets.mjs) may ask for a camera.
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=()',
})

export class HttpError extends Error {
  constructor(status, code, details = null) {
    super(code)
    this.status = status
    this.code = code
    if (details) this.details = details
  }
}

export function generateToken() {
  return randomBytes(32).toString('base64url')
}

export function isGameToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

export function hashToken(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function parseGameCookie(req, cookieName = COOKIE_NAME) {
  const header = req.headers.cookie
  if (typeof header !== 'string' || header === '') return { token: null, hash: null }
  const prefix = `${cookieName}=`
  const matches = header
    .split(';')
    .map(part => part.trim())
    .filter(part => part.startsWith(prefix))
  if (matches.length !== 1) return { token: null, hash: null }
  const raw = matches[0].slice(prefix.length)
  if (!isGameToken(raw)) return { token: null, hash: null }
  return { token: raw, hash: hashToken(raw) }
}

function setGameCookie(res, raw, { cookieName = COOKIE_NAME, secure = true, maxAge = COOKIE_MAX_AGE_S } = {}) {
  const secureFlag = secure ? ' Secure;' : ''
  res.setHeader(
    'Set-Cookie',
    `${cookieName}=${raw}; Path=/;${secureFlag} HttpOnly; SameSite=Strict; Max-Age=${maxAge}`,
  )
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const liveFile = (file, type) => ({ type: `text/${type}; charset=utf-8`, bytes: readFileSync(join(MODULE_DIR, 'live', file)) })

// The page's half of live games: the thumb on a phone, the picture and the sounds on the TV.
const LIVE_FILES = Object.freeze({
  phone: [['/live/phone.js', liveFile('phone.js', 'javascript')], ['/live/phone.css', liveFile('phone.css', 'css')],
    ['/who.js', liveFile('../public/who.js', 'javascript')], ['/who.css', liveFile('../public/who.css', 'css')],
    ['/house-camera.js', liveFile('../public/house-camera.js', 'javascript')], ['/house-camera.css', liveFile('../public/house-camera.css', 'css')]],
  tv: [['/screen/live.js', liveFile('tv.js', 'javascript')], ['/screen/sound.js', liveFile('sound.js', 'javascript')],
    ['/screen/far.js', liveFile('../screen/far.js', 'javascript')],
    ['/screen/paint.js', liveFile('../storybook/paint.js', 'javascript')],
    ['/screen/warm.js', liveFile('../screen/warm.js', 'javascript')], ['/screen/warm.css', liveFile('../screen/warm.css', 'css')],
    ['/screen/wall.css', liveFile('../screen/wall.css', 'css')],
    ['/screen/before.js', liveFile('../screen/before.js', 'javascript')], ['/screen/before.css', liveFile('../screen/before.css', 'css')],
    ['/screen/after.js', liveFile('../screen/after.js', 'javascript')], ['/screen/after.css', liveFile('../screen/after.css', 'css')],
    ['/screen/house-camera.js', liveFile('../screen/house-camera.js', 'javascript')], ['/screen/house-camera.css', liveFile('../screen/house-camera.css', 'css')]],
})

// The four waves: only pages with a guest from far away in the room ask for these. Three are in a folder of their own, because
// every phone gets all that's in art/ itself when it comes in.
const WAVE_FILES = [['wave', 'waves/wave.svg'], ['heart', 'waves/heart.svg'], ['laugh', 'waves/laugh.svg'], ['star', 'art/star.svg']]
  .map(([what, file]) => [`/far/${what}.svg`, Object.freeze({ type: 'image/svg+xml; charset=utf-8', bytes: readFileSync(join(MODULE_DIR, file)) })])

// The letters of the storybook look, for every game that has it, and their licences.
const FONT_FILES = ['dm-sans-700.woff2', 'fraunces-900.woff2', 'fraunces-italic-800.woff2', 'OFL-DM-Sans.txt', 'OFL-Fraunces.txt'].map(file =>
  [`/screen/storybook/${file}`, Object.freeze({ type: file.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'font/woff2', bytes: readFileSync(join(MODULE_DIR, 'storybook', 'fonts', file)) })])

// What a page may ask for by exact address. A game's own files are here only when game.json lists them for
// that page, so its rules, data and tests are simply not there.
export function addModuleFiles(assets, modules, list) {
  for (const [route, asset] of LIVE_FILES[list]) assets.set(route, asset)
  for (const [route, asset] of WAVE_FILES) assets.set(route, asset)
  if (list === 'tv') for (const [route, asset] of FONT_FILES) assets.set(route, asset)
  for (const { files } of modules) {
    for (const [route, asset] of files[list]) assets.set(route, asset)
  }
  return assets
}

// The code that shows a new game's panel is the same file on phones and on the TV.
export const PANEL_HOST = Object.freeze({
  type: 'text/javascript; charset=utf-8',
  bytes: readFileSync(join(MODULE_DIR, 'panel-host.js')),
})

// The pictures in games/art/ are in the public repo and the same for everyone, so a phone may keep them
// for an evening. Nothing else is kept: everything a home adds has its own answer, with `no-store`.
const KEEP_ART = 'private, max-age=14400'

export function loadGuestAssets({ publicDir, art, modules = [] }) {
  const assets = new Map()
  const files = [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
    ['/app.css', 'app.css', 'text/css; charset=utf-8'],
  ]
  for (const [route, file, type] of files) {
    const bytes = readFileSync(join(publicDir, file))
    assets.set(route, { type, bytes })
  }
  if (art) {
    for (const [key, svg] of art) {
      const bytes = Buffer.isBuffer(svg) ? svg : Buffer.from(svg, 'utf8')
      assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes, cache: KEEP_ART })
    }
    assets.set('/art/list.json', { type: JSON_TYPE, bytes: Buffer.from(JSON.stringify([...art.keys()])) })
  }
  assets.set('/panel-host.js', PANEL_HOST)
  return addModuleFiles(assets, modules, 'phone')
}

function createWindowLimiter(now, windowMs) {
  const hits = new Map()
  let nextSweep = 0

  function recent(key) {
    const t = now()
    if (t >= nextSweep) {
      for (const [entry, times] of hits) {
        if (times.length === 0 || times[times.length - 1] <= t - windowMs) {
          hits.delete(entry)
        }
      }
      nextSweep = t + windowMs
    }
    const list = hits.get(key)
    if (!list) return []
    return list.filter(ts => ts > t - windowMs)
  }

  return {
    check(key, limit) {
      if (recent(key).length >= limit) {
        throw new HttpError(429, 'slow-down')
      }
    },
    take(key) {
      const list = recent(key)
      list.push(now())
      hits.set(key, list)
    },
  }
}

function isJsonContentType(contentType) {
  return /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(contentType ?? '')
}

function checkNoBody(req) {
  const len = req.headers['content-length']
  if (req.headers['transfer-encoding'] || Number(len) > 0) {
    throw new HttpError(400, 'unexpected-body')
  }
}

function hasIncomingBody(req) {
  const len = req.headers['content-length']
  if (req.headers['transfer-encoding']) return true
  if (len !== undefined && Number(len) > 0) return true
  return false
}

export async function readJsonBody(req, {
  allowEmpty = false,
  allowAnyJson = false,
  includeRaw = false,
  maxBytes = MAX_BODY_BYTES,
  timeoutMs = BODY_TIMEOUT_MS,
} = {}) {
  if (req.headers['content-encoding']) {
    throw new HttpError(415, 'unsupported-content-type')
  }
  const hasBody = hasIncomingBody(req)
  const contentType = req.headers['content-type']
  if (allowEmpty && !hasBody && contentType === undefined) {
    return includeRaw ? { value: {}, raw: Buffer.alloc(0) } : {}
  }
  if (!isJsonContentType(contentType)) {
    throw new HttpError(415, 'json-required')
  }
  const raw = await readBytes(req, { maxBytes, timeoutMs })
  if (allowEmpty && raw.length === 0) return includeRaw ? { value: {}, raw } : {}
  let value
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    value = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'invalid-json')
  }
  if (!allowAnyJson && (!value || typeof value !== 'object' || Array.isArray(value))) {
    throw new HttpError(400, 'invalid-json')
  }
  return includeRaw ? { value, raw } : value
}

async function readBytes(req, { maxBytes, timeoutMs }) {
  const contentLength = req.headers['content-length']
  if (contentLength !== undefined) {
    const parsedLength = Number(contentLength)
    if (!Number.isInteger(parsedLength) || parsedLength < 0) {
      throw new HttpError(400, 'invalid-content-length')
    }
    if (parsedLength > maxBytes) {
      throw new HttpError(413, 'body-too-large')
    }
  }

  const controller = new AbortController()
  const timer = timeoutMs > 0
    ? setTimeout(() => controller.abort(new HttpError(408, 'request-timeout')), timeoutMs)
    : null
  timer?.unref?.()

  const onClose = () => {
    if (!req.complete) controller.abort(new HttpError(408, 'request-timeout'))
  }
  req.socket?.once?.('close', onClose)

  try {
    const parts = []
    let total = 0
    const iterator = req[Symbol.asyncIterator]()
    while (true) {
      const next = await new Promise((resolve, reject) => {
        if (controller.signal.aborted) {
          reject(controller.signal.reason)
          return
        }
        const onAbort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', onAbort, { once: true })
        iterator.next().then(
          val => {
            controller.signal.removeEventListener('abort', onAbort)
            resolve(val)
          },
          err => {
            controller.signal.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
      if (next.done) break
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value)
      total += chunk.length
      if (total > maxBytes) {
        throw new HttpError(413, 'body-too-large')
      }
      parts.push(chunk)
    }

    return Buffer.concat(parts)
  } finally {
    if (timer !== null) clearTimeout(timer)
    req.socket?.off?.('close', onClose)
  }
}

export function applySecurityHeaders(res) {
  for (const [key, value] of Object.entries(GAME_SECURITY_HEADERS)) {
    res.setHeader(key, value)
  }
}

export function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': JSON_TYPE })
  res.end(body)
}

export function writeError(req, res, error, { expect = false, report = () => {}, reportCode = 'gamesRequestFailed' } = {}) {
  if (res.destroyed || req.socket?.destroyed) return
  const known = error instanceof HttpError
  if (!known) report(reportCode)
  const status = known ? error.status : 500
  const body = known
    ? JSON.stringify({ ...(error.details ?? {}), error: error.code })
    : JSON.stringify({ error: 'try-again' })
  if (!req.complete || expect || status === 400 || status === 408 || status === 413) {
    res.setHeader('Connection', 'close')
  }
  res.writeHead(status, { 'Content-Type': JSON_TYPE })
  res.end(body, status === 400 || status === 408 || status === 413 ? () => req.socket?.destroy?.() : undefined)
}

function sendRoomResult(res, result) {
  if (result.ok) {
    writeJson(res, result.status ?? 200, result.reply ?? { ok: true })
    return
  }
  const payload = {
    ...(result.details ?? {}),
    ...(result.message ? { message: result.message } : {}),
    error: result.code ?? 'error',
  }
  writeJson(res, result.status ?? 400, payload)
}

function assertOnlyKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, 'unexpected-field', { field: key })
    }
  }
}

const API_METHODS = new Map([
  ['/api/session', 'POST'],
  ['/api/room', 'POST'],
  ['/api/join', 'POST'],
  ['/api/stream', 'GET'],
  ['/api/here', 'POST'],
  ['/api/do', 'POST'],
  ['/api/input', 'POST'],
])

// The house's camera. Everything its own page asks for looks like what a player's seat asks for, one folder further down.
// `code` and `remove` are the only two for a player's phone. Without the camera's page none of them is there.
const CAMERA_API = '/api/camera/'
const CAMERA_METHODS = new Map(['session', 'add', 'here', 'do', 'input', 'stop', 'code', 'remove'].map(name => [CAMERA_API + name, 'POST']))
CAMERA_METHODS.set(`${CAMERA_API}stream`, 'GET')

const EMPTY_KEYS = new Set()
const ROOM_KEYS = new Set(['code'])
const JOIN_KEYS = new Set(['code', 'avatar', 'little', 'person', 'remote'])
const PASS_KEYS = new Set(['pass', 'avatar', 'name', 'little', 'person', 'remote'])
// The people of the house, from the phone that chooses: games/people.mjs reads what's in them.
const PEOPLE_EDITS = { 'person-add': ['name', 'avatar', 'little'], 'person-change': ['person', 'name', 'avatar', 'little'], 'person-remove': ['person'] }
const joinedAs = ({ person, remote }) => (person !== undefined ? { person } : remote !== undefined ? { remote } : null)
const HERE_KEYS = new Set(['connection'])
const WAVE_KEYS = new Set(['connection', 'type', 'what'])
const CAMERA_OF_KEYS = new Set(['connection', 'of'])
const ADD_KEYS = new Set(['code', 'name'])
const CAMERA_HERE_KEYS = new Set(['connection', 'doing'])
const CAMERA_DO_KEYS = new Set(['type', 'connection', 'stage', 'action', 'fields'])
const INPUT_KEYS = new Set(['connection', 'round', 'n', 'x', 'y', 'button', 'more'])

const isWhole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max

// { connection, round, n, x, y, button, more? }: games/live/world.mjs says what they mean.
function readInput(data) {
  assertOnlyKeys(data, INPUT_KEYS)
  const { connection, x, y, ...rest } = data
  const thumb = (x === null && y === null) || (isWhole(x, -100, 100) && isWhole(y, -100, 100))
  const { more } = rest
  const extra = more === undefined || (Array.isArray(more) && more.length >= 1 && more.length <= MAX_MORE &&
    more.every(n => isWhole(n, -1000, 1000)))
  if (typeof connection !== 'string' || connection === '' || !thumb || !extra ||
      !isWhole(rest.round, 1, Infinity) || !isWhole(rest.n, 1, Infinity) || !isWhole(rest.button, 0, Infinity)) {
    throw new HttpError(400, 'invalid-input')
  }
  return { connection, thumb: { x, y, ...rest } }
}

const takesBrotli = (accepts = '') => accepts.split(',').some(one => {
  const [name, ...rest] = one.split(';').map(part => part.trim().toLowerCase())
  return name === 'br' && !rest.some(part => /^q=0(?:\.0*)?$/.test(part))
})

// A connection on which nothing happens for a while is closed (`socketIdle`), and Node counts a write as something only
// when all of it is on its way. So a big file goes in parts: over a slow line it takes as long as it takes, and a phone
// that takes nothing any more is still let go.
const PART_BYTES = 64 * 1024
function sendInParts(res, bytes) {
  let at = 0
  function more() {
    while (at + PART_BYTES < bytes.length) {
      if (!res.write(bytes.subarray(at, at += PART_BYTES))) return void res.once('drain', more)
    }
    res.end(bytes.subarray(at))
  }
  more()
}

export function createGuestHandler({
  hub: providedHub,
  room,
  now = () => performance.now(),
  random,
  nextToken = generateToken,
  nextConnectionId,
  getOrigin,
  allowedPeer = () => true,
  sharedPeer = null,
  assets = new Map(),
  bodyTimeout = BODY_TIMEOUT_MS,
  cookieName = COOKIE_NAME,
  cameraCookieName = CAMERA_COOKIE_NAME,
  cookieSecure = true,
  allowMissingOrigin = false,
  report = () => {},
} = {}) {
  const hub = providedHub ?? createRoomHub({
    room: room ?? null,
    now,
    random,
    nextConnectionId,
    report,
    autoTimer: false,
    sseHeaders: GAME_SECURITY_HEADERS,
  })

  const minuteLimits = createWindowLimiter(now, 60_000)
  const secondLimits = createWindowLimiter(now, 1_000)

  // Counts one try in this minute. Phones that share an address also count each for itself, so one of them can't use up
  // what the others have.
  function countTry(kind, peer, phone, most, mostOfAll) {
    const limits = peer === sharedPeer ? [[phone, most], [peer, SHARED_PEER_TRY_LIMIT]] : [[peer, most]]
    limits.push(['all', mostOfAll])
    for (const [who, limit] of limits) minuteLimits.check(`${kind}:${who}`, limit)
    for (const [who] of limits) minuteLimits.take(`${kind}:${who}`)
  }

  // The camera's picture for the TV: mirror-picture.mjs. Whoever may not send one is told so before it's read, and
  // whether it's still wanted is asked again when it's here. Without a body: take away the one there is. The camera page
  // asks that way before its first one, so a phone that isn't at home never lets a picture go.
  async function takeMirror(req, res, tokenHash, ask, { peer, expect }) {
    const { 'content-length': length, 'content-type': type, 'content-encoding': packed } = req.headers
    if (length === undefined) throw new HttpError(411, 'length-required')
    if (!(Number(length) <= LARGE_PICTURE_MAX_BYTES)) throw new HttpError(413, 'body-too-large')
    // Phones that come over Tailscale share this computer's address. Where nobody knows which one that is, nobody is at home.
    if (sharedPeer === null || peer === sharedPeer) throw new HttpError(403, 'home-only')
    // Fetch cannot wait for 100 Continue. The large sender checks with an empty request before it captures a JPEG.
    if (req.headers['x-hafa-picture-check'] === '1') {
      if (Number(length) !== 0) throw new HttpError(400, 'invalid-picture')
      const ready = hub.mirror(tokenHash, ask)
      return ready.ok && !ready.large ? { ok: false, status: 409, code: 'old-round' } : ready
    }
    if (Number(length) === 0) return hub.mirrorOff(tokenHash, ask)
    const first = hub.mirror(tokenHash, ask)
    if (!first.ok) return first
    const ceiling = first.large ? LARGE_PICTURE_MAX_BYTES : MIRROR_MAX_BYTES
    if (Number(length) > ceiling) throw new HttpError(413, 'body-too-large')
    const pose = first.large ? readPicturePose(req.headers['x-hafa-pose']) : null
    if (first.large && !pose) throw new HttpError(400, 'invalid-picture')
    if (type !== 'image/jpeg' || packed) throw new HttpError(415, 'jpeg-required')
    secondLimits.check(`mirror:${tokenHash}`, MIRROR_PER_SEC_LIMIT)
    secondLimits.take(`mirror:${tokenHash}`)
    if (expect) res.writeContinue?.()
    const readAt = performance.now()
    const picture = cleanPicture(await readBytes(req, { maxBytes: ceiling, timeoutMs: Math.min(bodyTimeout, MIRROR_READ_MS) }), first.large)
    if (!picture) throw new HttpError(400, 'invalid-picture')
    if (pose) pose.age += Math.max(0, Math.round(performance.now() - readAt))
    return hub.mirror(tokenHash, ask, picture, pose)
  }

  // Two ends find each other for the large, moving picture: camera-line.mjs. { sdp } gives the answer, { off: true } ends the line, and
  // { round: [numbers] } says for the log how it went, also from a phone that gets no line.
  async function takeLine(req, res, tokenHash, ask, { peer, expect }) {
    // The line may only lead to the very device that asks. Where nobody knows which one that is, there's none.
    const isHome = sharedPeer !== null && peer !== sharedPeer
    secondLimits.check(`line:${tokenHash}`, LINES_PER_SEC_LIMIT)
    secondLimits.take(`line:${tokenHash}`)
    const first = await hub.cameraLine(tokenHash, ask)
    if (!first.ok) return first
    if (expect) res.writeContinue?.()
    const body = await readJsonBody(req, { maxBytes: LINE_BYTES, timeoutMs: bodyTimeout })
    if (body?.round !== undefined) return hub.cameraLine(tokenHash, ask, { round: body.round || [] })
    if (!isHome) throw new HttpError(403, 'home-only')
    if (body?.off === true) return hub.cameraLine(tokenHash, ask, false)
    if (typeof body?.sdp !== 'string') throw new HttpError(400, 'invalid-offer')
    return hub.cameraLine(tokenHash, ask, { sdp: body.sdp, peer: String(peer).replace(/^::ffff:/, '') })
  }

  const readConnection = ({ connection }) => {
    if (typeof connection !== 'string' || connection === '') throw new HttpError(400, 'invalid-connection')
    return connection
  }
  const keepCameraCookie = (res, raw) => setGameCookie(res, raw, { cookieName: cameraCookieName, secure: cookieSecure, maxAge: CAMERA_COOKIE_MAX_AGE_S })

  // The house's camera is at home, and so is whoever adds or takes away one. Over Tailscale nobody can tell.
  async function takeCamera(req, res, path, { peer, seat, expect }) {
    const { camera } = hub
    const name = path.slice(CAMERA_API.length)
    const device = parseGameCookie(req, cameraCookieName)
    if (sharedPeer === null || peer === sharedPeer) throw new HttpError(403, 'home-only')
    if (name === 'stream') {
      checkNoBody(req)
      if (!device.hash) throw new HttpError(401, 'cookie-required')
      const opened = camera.openStream(device.hash, req, res, { onOpen: () => keepCameraCookie(res, device.token) })
      if (!opened.ok) sendRoomResult(res, opened)
      return { isStream: opened.ok }
    }
    if (expect) res.writeContinue?.()
    const data = await readJsonBody(req, { allowEmpty: name === 'session', maxBytes: name === 'input' ? MAX_INPUT_BYTES : MAX_BODY_BYTES, timeoutMs: bodyTimeout })
    if (res.destroyed || req.socket?.destroyed) return { isStream: false }
    const answer = result => {
      sendRoomResult(res, result)
      return { isStream: false }
    }

    if (name === 'session') {
      assertOnlyKeys(data, EMPTY_KEYS)
      const raw = device.token ?? nextToken()
      keepCameraCookie(res, raw)
      return answer({ ok: true, reply: camera.about(hashToken(raw)) })
    }
    if (name === 'code' || name === 'remove') {
      assertOnlyKeys(data, CAMERA_OF_KEYS)
      if (!seat.hash) throw new HttpError(401, 'cookie-required')
      secondLimits.check(`cmd:${seat.hash}`, COMMAND_PER_SEC_LIMIT)
      secondLimits.take(`cmd:${seat.hash}`)
      return answer(camera[name === 'code' ? 'code' : 'removeFrom'](seat.hash, readConnection(data), data.of ?? null))
    }
    if (!device.hash) throw new HttpError(401, 'cookie-required')
    if (name === 'add') {
      assertOnlyKeys(data, ADD_KEYS)
      countTry('camera', peer, device.hash, JOIN_PEER_LIMIT, JOIN_GLOBAL_LIMIT)
      return answer(camera.add(device.hash, data.code, data.name))
    }
    if (name === 'stop') {
      assertOnlyKeys(data, EMPTY_KEYS)
      return answer(camera.stop(device.hash))
    }
    if (name === 'here') {
      assertOnlyKeys(data, CAMERA_HERE_KEYS)
      if (!DOINGS.includes(data.doing)) throw new HttpError(400, 'invalid-camera')
      return answer(camera.here(device.hash, readConnection(data), data.doing))
    }
    const limit = name === 'input' ? INPUT_PER_SEC_LIMIT : COMMAND_PER_SEC_LIMIT
    secondLimits.check(`camera-${name}:${device.hash}`, limit)
    secondLimits.take(`camera-${name}:${device.hash}`)
    if (name === 'input') {
      const { connection, thumb } = readInput(data)
      return answer(camera.input(device.hash, connection, thumb))
    }
    assertOnlyKeys(data, CAMERA_DO_KEYS)
    if (data.type !== 'act') throw new HttpError(400, 'invalid-command')
    return answer(camera.act(device.hash, readConnection(data), data))
  }

  async function handle(req, res, { peer = req.socket?.remoteAddress, expect = false } = {}) {
    applySecurityHeaders(res)
    try {
      const origin = typeof getOrigin === 'function' ? getOrigin() : getOrigin
      if (!origin || req.headers.host !== origin.host) {
        throw new HttpError(421, 'wrong-host')
      }
      if (!allowedPeer(peer)) {
        throw new HttpError(403, 'peer-denied')
      }

      const path = req.url
      const asset = assets.get(path)
      if (asset) {
        if (req.method !== 'GET') throw new HttpError(405, 'method-denied')
        checkNoBody(req)
        // Only big files that never change have a packed one (camera/assets.mjs).
        const packed = asset.packed && takesBrotli(req.headers['accept-encoding']) ? asset.packed : null
        res.writeHead(200, {
          'Content-Type': asset.type, 'Content-Length': (packed ?? asset.bytes).length, ...(asset.cache ? { 'Cache-Control': asset.cache } : {}), ...asset.headers,
          ...(asset.packed ? { Vary: 'Accept-Encoding' } : {}), ...(packed ? { 'Content-Encoding': 'br' } : {}),
        })
        sendInParts(res, packed ?? asset.bytes)
        return { isStream: false }
      }

      const mirrorAsk = readSendAddress(path), lineAsk = readLineAddress(path), pictureAsk = mirrorAsk ?? lineAsk
      const ofCamera = hub.camera && CAMERA_METHODS.has(path)
      const expectedMethod = pictureAsk ? 'POST' : ofCamera ? CAMERA_METHODS.get(path) : API_METHODS.get(path)
      if (!expectedMethod) {
        throw new HttpError(404, 'not-found')
      }
      if (req.method !== expectedMethod) {
        throw new HttpError(405, 'method-denied')
      }

      const site = req.headers['sec-fetch-site']
      if (site !== undefined && site !== 'same-origin') {
        throw new HttpError(403, 'site-denied')
      }
      if (req.method !== 'GET') {
        const reqOrigin = req.headers.origin
        if (!(allowMissingOrigin && reqOrigin === undefined) && reqOrigin !== origin.origin) {
          throw new HttpError(403, 'origin-denied')
        }
      }

      const cookie = parseGameCookie(req, pictureAsk?.house ? cameraCookieName : cookieName)
      if (ofCamera) return await takeCamera(req, res, path, { peer, seat: cookie, expect })

      if (path === '/api/stream') {
        checkNoBody(req)
        if (!cookie.hash) throw new HttpError(401, 'cookie-required')
        const opened = hub.openPlayerStream(cookie.hash, req, res, {
          onOpen: () => setGameCookie(res, cookie.token, { cookieName, secure: cookieSecure }),
        })
        if (!opened.ok) {
          sendRoomResult(res, opened)
          return { isStream: false }
        }
        return { isStream: true }
      }

      if (pictureAsk) {
        if (!cookie.hash) throw new HttpError(401, 'cookie-required')
        sendRoomResult(res, await (mirrorAsk ? takeMirror : takeLine)(req, res, cookie.hash, pictureAsk, { peer, expect }))
        return { isStream: false }
      }

      if (expect) res.writeContinue?.()
      const data = await readJsonBody(req, {
        allowEmpty: path === '/api/session',
        maxBytes: path === '/api/input' ? MAX_INPUT_BYTES : MAX_BODY_BYTES,
        timeoutMs: bodyTimeout,
      })

      if (res.destroyed || req.socket?.destroyed) return { isStream: false }

      if (path === '/api/session') {
        assertOnlyKeys(data, EMPTY_KEYS)
        let tokenHash = cookie.hash
        const isNewCookie = !tokenHash
        if (isNewCookie) {
          const raw = nextToken()
          setGameCookie(res, raw, { cookieName, secure: cookieSecure })
          tokenHash = hashToken(raw)
        }
        const view = hub.sessionView(tokenHash)
        if (
          !isNewCookie &&
          cookie.token &&
          view &&
          view.open !== false &&
          view.status !== 'unjoined' &&
          view.status !== 'closed' &&
          view.status !== 'removed'
        ) {
          setGameCookie(res, cookie.token, { cookieName, secure: cookieSecure })
        }
        writeJson(res, 200, view)
        return { isStream: false }
      }

      if (!cookie.hash) {
        throw new HttpError(401, 'cookie-required')
      }

      if (path === '/api/input') {
        secondLimits.check(`input:${cookie.hash}`, INPUT_PER_SEC_LIMIT)
        secondLimits.take(`input:${cookie.hash}`)
        const { connection, thumb } = readInput(data)
        sendRoomResult(res, hub.input(cookie.hash, connection, thumb))
        return { isStream: false }
      }

      if (path === '/api/room') {
        assertOnlyKeys(data, ROOM_KEYS)
        countTry('room', peer, cookie.hash, ROOM_CHECK_PEER_LIMIT, ROOM_CHECK_GLOBAL_LIMIT)
        const result = hub.dispatch({ type: 'room-info', code: data.code })
        sendRoomResult(res, result)
        return { isStream: false }
      }

      if (path === '/api/join') {
        const withPass = Object.hasOwn(data, 'pass')
        assertOnlyKeys(data, withPass ? PASS_KEYS : JOIN_KEYS)
        countTry('join', peer, cookie.hash, JOIN_PEER_LIMIT, JOIN_GLOBAL_LIMIT)
        const result = withPass
          ? hub.joinWithPass(cookie.hash, data.pass, data)
          : hub.join(cookie.hash, data.code, data.avatar, data.little, joinedAs(data))
        sendRoomResult(res, result)
        return { isStream: false }
      }

      if (path === '/api/here') {
        assertOnlyKeys(data, HERE_KEYS)
        if (typeof data.connection !== 'string' || data.connection === '') {
          throw new HttpError(400, 'invalid-connection')
        }
        const result = hub.here(cookie.hash, data.connection)
        sendRoomResult(res, result)
        return { isStream: false }
      }

      if (path === '/api/do') {
        if (typeof data.connection !== 'string' || data.connection === '') {
          throw new HttpError(400, 'invalid-connection')
        }
        if (typeof data.type !== 'string' || !(ALLOWED_DO_TYPES.has(data.type) || Object.hasOwn(PEOPLE_EDITS, data.type))) {
          throw new HttpError(400, 'invalid-command')
        }
        if (Object.hasOwn(data, 'tokenHash')) {
          throw new HttpError(400, 'unexpected-field', { field: 'tokenHash' })
        }
        if (Object.hasOwn(data, 'connectionId')) {
          throw new HttpError(400, 'unexpected-field', { field: 'connectionId' })
        }
        if (!DRAWING_COMMANDS.has(data.type)) {
          secondLimits.check(`cmd:${cookie.hash}`, COMMAND_PER_SEC_LIMIT)
          secondLimits.take(`cmd:${cookie.hash}`)
        }
        const { connection, ...command } = data
        if (Object.hasOwn(PEOPLE_EDITS, command.type)) {
          const { type, ...fields } = command
          assertOnlyKeys(fields, new Set(PEOPLE_EDITS[type]))
          sendRoomResult(res, hub.editPeople(cookie.hash, connection, type.slice('person-'.length), fields))
          return { isStream: false }
        }
        if (command.type === 'wave') {
          assertOnlyKeys(data, WAVE_KEYS)
          if (!WAVES.includes(command.what)) throw new HttpError(400, 'invalid-command')
          sendRoomResult(res, hub.wave(cookie.hash, connection, command.what))
          return { isStream: false }
        }
        const result = hub.playerCommand(cookie.hash, connection, command)
        sendRoomResult(res, result)
        return { isStream: false }
      }

      throw new HttpError(404, 'not-found')
    } catch (error) {
      writeError(req, res, error, { expect, report, reportCode: 'gamesRequestFailed' })
      return { isStream: false }
    }
  }

  return Object.assign(handle, { hub })
}

export function attachServerGuards(server, {
  allowedPeer,
  sockets = new Set(),
  socketLimit = SOCKET_LIMIT,
  peerLimit = PEER_SOCKET_LIMIT,
  sharedPeer = null,
  socketIdle = HEADER_TIMEOUT_MS,
  streamSockets,
  pending,
}) {
  const peers = new Map()
  const socketPeers = new Map()
  function releaseSocket(socket) {
    if (!socketPeers.has(socket)) return
    const peer = socketPeers.get(socket)
    socketPeers.delete(socket)
    sockets.delete(socket)
    const remaining = (peers.get(peer) ?? 1) - 1
    if (remaining > 0) peers.set(peer, remaining)
    else peers.delete(peer)
  }
  function dropSockets(predicate = () => true) {
    for (const [socket, peer] of [...socketPeers.entries()]) {
      if (!predicate(socket, peer)) continue
      releaseSocket(socket)
      socket.destroy()
    }
  }
  server.prependListener('connection', socket => {
    const peer = socket.remoteAddress
    const count = peers.get(peer) ?? 0
    const isFull = sharedPeer !== null && peer === sharedPeer ? count >= SHARED_PEER_SOCKET_LIMIT
      : count >= peerLimit || sockets.size - (peers.get(sharedPeer) ?? 0) >= socketLimit
    if (!allowedPeer(peer) || isFull) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socketPeers.set(socket, peer)
    peers.set(peer, count + 1)
    socket.once('close', () => {
      releaseSocket(socket)
    })
  })
  server.setTimeout(socketIdle, socket => {
    if (!pending.has(socket) && !streamSockets.has(socket)) {
      socket.destroy()
    }
  })
  server.on('checkExpectation', (_req, res) => {
    res.writeHead(417, { ...GAME_SECURITY_HEADERS, Connection: 'close' })
    res.end()
  })
  server.on('tlsClientError', (_error, socket) => socket.destroy())
  server.on('clientError', (error, socket) => {
    const fields = Object.entries(GAME_SECURITY_HEADERS).map(([key, value]) => `${key}: ${value}\r\n`).join('')
    const status = error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout' : '400 Bad Request'
    if (!socket.writable || socket.writableEnded) {
      socket.destroy()
      return
    }
    socket.end(`HTTP/1.1 ${status}\r\n${fields}Connection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy())
  })
  return { dropSockets }
}

export function createGuestServer({
  tls,
  sockets = new Set(),
  headerTimeout = HEADER_TIMEOUT_MS,
  socketIdle = HEADER_TIMEOUT_MS,
  peerLimit = PEER_SOCKET_LIMIT,
  ...options
}) {
  const handler = createGuestHandler(options)
  const pending = new WeakMap()
  const streamSockets = new WeakSet()

  async function onRequest(req, res, expect = false) {
    const socket = req.socket
    pending.set(socket, (pending.get(socket) ?? 0) + 1)
    try {
      const outcome = await handler(req, res, { peer: socket.remoteAddress, expect })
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
  attachServerGuards(server, {
    allowedPeer: options.allowedPeer ?? (() => true),
    sockets,
    socketIdle,
    peerLimit,
    sharedPeer: options.sharedPeer,
    streamSockets,
    pending,
  })

  return Object.assign(server, { hub: handler.hub, handler })
}
