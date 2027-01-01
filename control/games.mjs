import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { isAbsolute } from 'node:path'
import { ControlError } from './devices.mjs'
import { isPlainDrawing, markOf, readGameIcons } from './game-icons.mjs'
import { clockFrom, hasExactKeys, privateSocket, sharedState } from './private-socket.mjs'

export const GAMES_VERSION = 2
export const ROOM_STATUSES = Object.freeze(['lobby', 'playing', 'results'])
export const GAME_GROUPS = Object.freeze(['little', 'everyone', 'grown'])
export const GAME_REASONS = Object.freeze(['players', 'photos', 'words', 'far'])
export const GAME_REFUSALS = Object.freeze([
  'no-room', 'stage-changed', 'game-changed', 'needs-players', 'needs-photos', 'needs-words', 'game-problem',
  'needs-far', 'not-now', 'unknown-setting', 'unknown-player'
])
// What an evening with people far away can say no with.
export const FAR_REFUSALS = Object.freeze(['not-set-up', 'already', 'no-line', 'unknown', 'full', 'not-now'])

export const MAX_REQUEST_BYTES = 1024
export const MAX_RESPONSE_BYTES = 8192
export const MAX_SHELF_BYTES = 16 * 1024 // what it says about 64 games
export const MAX_PICTURE_BYTES = 128 * 1024 // a game's picture, as text in JSON
export const MAX_HEADER_BYTES = 4096
export const MAX_CONNECTIONS = 4
export const STATE_MAX_AGE_MS = 5_000
export const STATE_POLL_MS = 1_000
export const COMMAND_TIMEOUT_MS = 2_000
export const PASSES_RETRY_MS = 60_000 // how often an older game server is asked whether it gives passes by now
export const SHELF_MS = 60_000 // how often it's asked what it says about each game

const WATCH_TTL_MS = 6_000
const SHELF_RETRY_MS = 5_000
const MAX_GAMES = 64
const MAX_OPTIONS = 3
const MAX_VALUES = 32
const MAX_PLAYERS = 8
const MAX_TEXT = 64
const WORD = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/ // a game, a setting or one of its values
const ROOM_ID = /^[a-zA-Z0-9_-]{1,64}$/
const PLAYER_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/
const AVATAR_ID = /^avatar-(?:0[1-9]|1[0-2])$/
const HOLDER = /^[0-9a-f]{32}$/
const PASS = /^[A-Za-z0-9_-]{22,64}$/
const PICTURE_MARK = /^[0-9a-f]{16}$/
const REFUSAL = /^[a-z][a-z-]{0,31}$/
// Control letters, line breaks and marks that turn the text around them.
const HIDDEN_LETTERS = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/

const decoder = new TextDecoder('utf-8', { fatal: true })
const unavailable = () => new ControlError(503, 'games-unavailable')
const outOfDate = () => new ControlError(503, 'games-outdated')

const isWholeNonNeg = value => Number.isSafeInteger(value) && value >= 0
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
const isSeats = value => Number.isInteger(value) && value >= 1 && value <= MAX_PLAYERS

function must(ok, what) {
  if (!ok) throw Error('invalid-' + what)
}

// A guest's name must never take the page away from an owner, so odd letters go and the rest stays.
function cleanText(value, what) {
  must(typeof value === 'string', what)
  return [...value.toWellFormed().replace(HIDDEN_LETTERS, '')].slice(0, MAX_TEXT).join('').trim()
}

function parseLabel(value, what) {
  const text = cleanText(value, what)
  must(text, what)
  return text
}

function parseList(value, max, what, keyOf, parse) {
  must(Array.isArray(value) && value.length <= max, what)
  const items = value.map(parse)
  must(new Set(items.map(keyOf)).size === items.length, what)
  return items
}

// Only with photos that are too few: how many more, and what for.
function parseShort(short, why) {
  must(why === 'photos' && hasExactKeys(short, ['more', 'what']), 'short')
  must(isWholeNonNeg(short.more) && short.more > 0, 'short')
  return { more: short.more, what: parseLabel(short.what, 'short') }
}

function parseGame(item) {
  const keys = ['id', 'title', 'group', 'min', 'max', 'ok', 'why']
  const hasShort = Object.hasOwn(item ?? {}, 'short')
  must(hasExactKeys(item, hasShort ? [...keys, 'short'] : keys), 'game')
  const { id, title, group, min, max, ok, why } = item
  must(matches(id, WORD) && GAME_GROUPS.includes(group), 'game')
  must(isSeats(min) && isSeats(max) && min <= max, 'game')
  must(ok === true ? why === null : ok === false && GAME_REASONS.includes(why), 'game')
  return { id, title: parseLabel(title, 'game'), group, min, max, ok, why, ...(hasShort ? { short: parseShort(item.short, why) } : {}) }
}

function parseOption(item) {
  must(hasExactKeys(item, ['key', 'label', 'value', 'values']) && matches(item.key, WORD), 'option')
  const values = parseList(item.values, MAX_VALUES, 'option', choice => choice.value, choice => {
    must(hasExactKeys(choice, ['value', 'label']) && matches(choice.value, WORD), 'option')
    return { value: choice.value, label: parseLabel(choice.label, 'option') }
  })
  must(values.some(choice => choice.value === item.value), 'option')
  return { key: item.key, label: parseLabel(item.label, 'option'), value: item.value, values }
}

// A game server from before places sends none.
const hasPlace = item => Object.hasOwn(item ?? {}, 'place')

function parsePlayer(item) {
  const keys = ['id', 'avatar', 'name', 'score', 'isHost', 'connected', 'away']
  must(hasExactKeys(item, hasPlace(item) ? [...keys, 'place'] : keys), 'player')
  const { id, avatar, name, score, place = null, isHost, connected, away } = item
  must(matches(id, PLAYER_ID) && matches(avatar, AVATAR_ID), 'player')
  must(score === null || isWholeNonNeg(score), 'player') // null in a game without points
  must(place === null || (isWholeNonNeg(place) && place > 0), 'player')
  must([isHost, connected, away].every(flag => typeof flag === 'boolean'), 'player')
  return { id, avatar, name: cleanText(name, 'player'), score, place, isHost, connected, away }
}

function parseRoom(room) {
  if (room === null) return null
  must(hasExactKeys(room, ['id', 'status', 'game', 'stage', 'needed', 'canSkip', 'turnPlayerId', 'players']), 'room')
  const { id, status, game, stage, needed, canSkip, turnPlayerId } = room
  must(matches(id, ROOM_ID) && ROOM_STATUSES.includes(status), 'room')
  must(game === null ? status === 'lobby' : matches(game, WORD), 'room')
  must(isWholeNonNeg(stage) && isSeats(needed) && typeof canSkip === 'boolean', 'room')
  must(turnPlayerId === null || matches(turnPlayerId, PLAYER_ID), 'room')
  const players = parseList(room.players, MAX_PLAYERS, 'room', player => player.id, parsePlayer)
  // The results come in the order of their places. Without places, the most points come first.
  if (status === 'results' && !room.players.some(hasPlace)) players.sort((a, b) => b.score - a.score)
  // Someone who left is nobody's turn.
  const turn = players.some(player => player.id === turnPlayerId) ? turnPlayerId : null
  return { id, status, game, stage, needed, canSkip, turnPlayerId: turn, players }
}

export function parseGameState(value) {
  if (Number.isInteger(value?.v) && value.v !== GAMES_VERSION) throw outOfDate()
  must(hasExactKeys(value, ['v', 'room', 'chosen', 'options', 'games']) && value.v === GAMES_VERSION, 'game-state')
  const games = parseList(value.games, MAX_GAMES, 'games', game => game.id, parseGame)
  must(games.some(game => game.id === value.chosen), 'chosen')
  return {
    v: GAMES_VERSION,
    room: parseRoom(value.room),
    chosen: value.chosen,
    options: parseList(value.options, MAX_OPTIONS, 'options', option => option.key, parseOption),
    games
  }
}

// What each game is played with and by how many, which every screen says in the game server's words. It may say more by
// then than this page knows, so only what's known here is taken.
export function parseShelf(value) {
  must(value && typeof value === 'object', 'shelf')
  return new Map(parseList(value.games, MAX_GAMES, 'shelf', item => item.id, item => {
    const { id, uses, plays, alone, picture, goal = '', again = false } = item ?? {} // The last two: not from an older one.
    must(matches(id, WORD) && ['camera', 'phones'].includes(uses) && typeof alone === 'boolean' && typeof again === 'boolean', 'shelf')
    must(picture === null || matches(picture, PICTURE_MARK), 'shelf')
    return { id, uses, plays: parseLabel(plays, 'shelf'), alone, picture, goal: goal === '' ? '' : parseLabel(goal, 'shelf'), again }
  }).map(({ id, ...about }) => [id, about]))
}

// Only a plain drawing, by the same rules as this server's own.
function parsePicture(value) {
  must(hasExactKeys(value, ['svg']) && typeof value.svg === 'string', 'picture')
  const svg = Buffer.from(value.svg)
  must(isPlainDrawing(svg), 'picture')
  return svg
}

// An evening with people far away. Names and places are a stranger's words. `off` is a house without it, and says no more.
const FAR_PHASES = ['closed', 'opening', 'waiting', 'open']
const FAR_ENDS = ['owner', 'time', 'no-line', 'problem']
const FAR_ID = /^[a-z0-9]{1,16}$/
const ZONE = /^[A-Za-z][\w+/-]{0,63}$/
const MAX_AT_THE_DOOR = 16
const isLeft = value => value === null || (Number.isFinite(value) && value >= 0)
const farOff = Object.freeze({ phase: 'off', msLeft: null })

function parseSomebody(item) {
  must(hasExactKeys(item, ['id', 'name', 'place', 'zone', 'playerId', 'line']) && matches(item.id, FAR_ID), 'somebody')
  const { id, name, place, zone, playerId, line } = item
  must(playerId === null || matches(playerId, PLAYER_ID), 'somebody')
  must(typeof line === 'boolean', 'somebody')
  return {
    id, name: cleanText(name, 'somebody'), place: place === null ? null : cleanText(place, 'somebody') || null,
    zone: matches(zone, ZONE) ? zone : null, playerId, line
  }
}

export function parseFar(value) {
  if (value?.phase === 'off') return farOff
  must(hasExactKeys(value, ['phase', 'msLeft', 'names', 'hasLink', 'linkNo', 'noLinkMs', 'doorIsFull', 'knocks', 'guests', 'ended']), 'far')
  const { phase, msLeft, names, hasLink, linkNo, noLinkMs, doorIsFull, ended } = value
  must(FAR_PHASES.includes(phase) && isLeft(msLeft) && isLeft(noLinkMs) && isWholeNonNeg(linkNo), 'far')
  must([names, hasLink, doorIsFull].every(flag => typeof flag === 'boolean'), 'far')
  must(ended === null || FAR_ENDS.includes(ended), 'far')
  const somebody = list => parseList(list, MAX_AT_THE_DOOR, 'far', item => item.id, parseSomebody)
  return { phase, msLeft, names, hasLink, linkNo, noLinkMs, doorIsFull, knocks: somebody(value.knocks), guests: somebody(value.guests), ended }
}

// The house's one camera. `off` is a game server without the camera's page, or one from before it.
const CAMERA_NAMES = ['iPad', 'iPhone', 'tablet', 'phone']
const CAMERA_DOINGS = ['ready', 'tap', 'stuck', 'on', 'asleep']
const CAMERA_REV = /^[A-Za-z0-9_-]{8}$/ // Which one it is, for whoever changes or removes it: another one with each camera.
const cameraOff = Object.freeze({ off: true })
export function parseCamera(value) {
  if (value?.off === true) return cameraOff
  must(hasExactKeys(value, ['off', 'rev', 'name', 'doing', 'wanted']) && value.off === false && typeof value.wanted === 'boolean', 'camera')
  const { rev, name, doing, wanted } = value
  must(name === null ? doing === null && rev === null : matches(rev, CAMERA_REV) && CAMERA_NAMES.includes(name) && CAMERA_DOINGS.includes(doing), 'camera')
  return { off: false, rev, name, doing, wanted }
}
// The people of the house and who's in tonight. `off` is a game server from before it.
const PERSON = /^h(?:\d|1[01])$/
const GUEST = /^g[0-7]$/
const MAX_PEOPLE = 12
const peopleOff = Object.freeze({ off: true })
export function parsePeople(value) {
  if (value?.off === true) return peopleOff
  const { medals = null, ...rest } = value ?? {} // An older game server doesn't count them.
  must(hasExactKeys(rest, ['off', 'people', 'guests']) && rest.off === false && (medals === null || typeof medals === 'boolean'), 'people')
  return {
    off: false,
    people: parseList(value.people, MAX_PEOPLE, 'people', one => one.person, one => {
      must(hasExactKeys(one, ['person', 'name', 'avatar', 'colorSlot', 'little', 'in', 'last']), 'person')
      must(matches(one.person, PERSON) && matches(one.avatar, AVATAR_ID) && isWholeNonNeg(one.colorSlot) && one.colorSlot < MAX_PLAYERS, 'person')
      must([one.little, one.in, one.last].every(flag => typeof flag === 'boolean'), 'person')
      return { ...one, name: parseLabel(one.name, 'person') }
    }),
    guests: parseList(value.guests, MAX_PLAYERS, 'guests', place => place, place => {
      must(matches(place, GUEST), 'guests')
      return place
    }),
    medals
  }
}
const PEOPLE_REFUSALS = ['room-full', 'house-full', 'bad-person', 'name-taken', 'unknown-person', 'not-saved', 'not-now']
const CAMERA_CODE = /^[A-Za-z0-9_-]{12}$/
const CAMERA_REFUSALS = ['changed', 'not-saved']

// Where guests go is a setting of this server's own, so a game server that's been taken over can't send the family
// elsewhere. https and a name, the same rule as in both installers. http only on this computer, for games/try/.
const MESSENGER = /^(?:https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+|http:\/\/127\.0\.0\.1:\d{1,5})$/
export function messengerOrigin(value) {
  return matches(value, MESSENGER) && URL.canParse(value) && new URL(value).origin === value ? value : null
}

// Only the signs behind the # are taken from the game server. They're what lets somebody knock.
function parseFarLink(value, messenger) {
  must(hasExactKeys(value, ['link']) && typeof value.link === 'string', 'far-link')
  const link = `${messenger}/#${/[0-9a-f]{32}$/.exec(value.link)?.[0] ?? ''}`
  if (value.link !== link || link.endsWith('#')) throw new ControlError(503, 'wrong-messenger')
  return { link }
}

// Every refusal means nothing changed. A word this page doesn't know still means that.
export function parseGameRefusal(value, known = GAME_REFUSALS) {
  must(hasExactKeys(value, ['error']) && matches(value.error, REFUSAL), 'refusal')
  return { error: known.includes(value.error) ? value.error : 'not-now' }
}

// Which seats the phones with a pass have. Asked apart from the state, and an older game server doesn't know it.
export function parseSeats(value) {
  must(hasExactKeys(value, ['room', 'seats']) && (value.room === null || matches(value.room, ROOM_ID)), 'seats')
  must(value.seats && typeof value.seats === 'object' && !Array.isArray(value.seats), 'seats')
  const seats = Object.entries(value.seats)
  must(seats.length <= MAX_PLAYERS && seats.every(([holder, id]) => matches(holder, HOLDER) && matches(id, PLAYER_ID)), 'seats')
  return { room: value.room, of: new Map(seats) }
}

// What's asked apart from the state too: whether the game that's on stands still, and why. Without an answer the game
// server is from before, and can't change games or pause one.
const PAUSES = ['asked', 'choosing', 'away']
export function parseNow(value) {
  must(hasExactKeys(value, ['room', 'camera', 'asleep', 'paused', 'rest']) && (value.room === null || matches(value.room, ROOM_ID)), 'now')
  const { room, camera, asleep, paused, rest } = value
  must(typeof camera === 'boolean' && typeof asleep === 'boolean' && typeof rest === 'boolean' && (paused === null || PAUSES.includes(paused)), 'now')
  return { room, camera, asleep, paused, rest }
}

function parsePass(value) {
  must(hasExactKeys(value, ['pass']) && matches(value.pass, PASS), 'pass')
  return { pass: value.pass }
}

// What the game server hears instead of who it is.
const holderOf = deviceId => createHash('sha256').update('hafa-games ' + deviceId).digest('hex').slice(0, 32)

export function buildGuestUrl(gamesHost) {
  if (typeof gamesHost !== 'string' || !HOST_NAME.test(gamesHost)) return null
  try {
    const url = new URL(`https://${gamesHost}:8756/`)
    return url.hostname === gamesHost ? url.href : null
  } catch {
    return null
  }
}

// What each request must hold, exactly.
const fields = {
  of: value => value === null || matches(value, CAMERA_REV),
  game: value => matches(value, WORD),
  key: value => matches(value, WORD),
  value: value => matches(value, WORD),
  room: value => matches(value, ROOM_ID),
  playerId: value => matches(value, PLAYER_ID),
  stage: isWholeNonNeg,
  guest: value => typeof value === 'boolean',
  id: value => matches(value, FAR_ID),
  names: value => typeof value === 'boolean',
  show: value => typeof value === 'boolean',
  person: value => matches(value, PERSON) || matches(value, GUEST),
  name: value => typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT, // The game server says which are allowed.
  avatar: value => matches(value, AVATAR_ID),
  little: value => typeof value === 'boolean',
  on: value => typeof value === 'boolean'
}
const commands = {
  choose: ['game'],
  set: ['game', 'key', 'value'],
  start: ['game', 'room', 'stage'],
  play: ['game', 'room', 'stage'],
  stop: ['game', 'room', 'stage'],
  pause: ['game', 'room'],
  'go-on': ['game', 'room'],
  skip: ['room', 'stage'],
  remove: ['room', 'playerId'],
  end: ['room'],
  pass: ['room', 'guest'] // guest: for whoever scans it, not for this phone
}
const farCommands = {
  open: ['names'], close: [], 'new-link': [], names: ['show'], 'let-in': ['id'], remove: ['id'], link: []
}

const peopleCommands = {
  in: ['person'], out: ['person'], guest: [], add: ['name', 'little'], change: ['person', 'name', 'avatar', 'little'], remove: ['person'], medals: ['on']
}

export function createGamesClient(config = {}, {
  now = Date.now,
  report = () => {},
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  pollMs = STATE_POLL_MS,
  watchTtlMs = WATCH_TTL_MS,
  maxConnections = MAX_CONNECTIONS,
  icons = readGameIcons(),
  beforeConnect,
  lstat
} = {}) {
  const { gamesHost, gamesDir, gamesUid, gamesGid } = config
  const guestUrl = buildGuestUrl(gamesHost)
  const messenger = messengerOrigin(config.gamesMessenger) // Without it there's no evening with people far away.
  const configured = Boolean(
    guestUrl &&
    typeof gamesDir === 'string' && isAbsolute(gamesDir) &&
    Number.isInteger(gamesUid) && gamesUid >= 0 &&
    (gamesGid === undefined || (Number.isInteger(gamesGid) && gamesGid >= 0))
  )
  const socket = configured
    ? privateSocket({ dir: gamesDir, name: 'control.sock', uid: gamesUid, gid: gamesGid, unavailable, beforeConnect, lstat })
    : { call: () => Promise.reject(unavailable()), close() {} }
  const clock = clockFrom(now)

  let activeConnections = 0
  let activeState = 0
  let activeShelf = 0
  let closed = false
  let outdated = false

  // Takes a place on the socket, always keeping one free for state reads. What it says about the games and their
  // pictures come one at a time on a place of their own, which the game server has for them: no command ever waits
  // or fails because of a picture.
  function admit(lane) {
    if (lane === 'shelf') {
      // One that hasn't told anything yet may be from before that place.
      if (activeShelf >= 1 || (!shelf && activeConnections > 0)) throw unavailable()
      activeShelf += 1
      return () => { activeShelf -= 1 }
    }
    if (lane === 'state') {
      if (activeState >= 1 || activeConnections >= maxConnections) throw unavailable()
      activeState += 1
    } else if (activeConnections >= maxConnections - (activeState === 0 ? 1 : 0)) {
      throw unavailable()
    }
    activeConnections += 1
    return () => {
      activeConnections -= 1
      if (lane === 'state') activeState -= 1
    }
  }

  // Plain HTTP/1.1, one request on each connection.
  function callSocket(method, path, payload, { signal, recheck, lane = 'action', parse = parseGameState, refusals, maxBytes = MAX_RESPONSE_BYTES } = {}) {
    const body = payload === undefined ? '' : JSON.stringify(payload)
    if (Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) {
      return Promise.reject(new ControlError(400, 'invalid-request'))
    }
    return socket.call({
      label: path,
      admit: () => admit(lane),
      timeoutMs: commandTimeoutMs, signal, recheck,
      start(socketPath, finish) {
        const req = httpRequest({
          socketPath, method, path, agent: false, maxHeaderSize: MAX_HEADER_BYTES,
          headers: {
            Host: 'localhost',
            Connection: 'close',
            Accept: 'application/json',
            ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body, 'utf8') })
          }
        })
        req.on('response', res => {
          const { statusCode: status, headers } = res
          if (status === 400) {
            res.resume()
            finish(Object.assign(unavailable(), { unknown: true })) // An older game server doesn't know this request.
            return
          }
          if ((status !== 200 && status !== 409) || !JSON_CONTENT_TYPE.test(headers['content-type'] ?? '') ||
              Number(headers['content-length'] ?? 0) > maxBytes) {
            res.resume()
            finish(unavailable())
            return
          }
          const chunks = []
          let receivedBytes = 0
          res.on('data', chunk => {
            receivedBytes += chunk.length
            if (receivedBytes > maxBytes) finish(unavailable())
            else chunks.push(chunk)
          })
          res.once('end', () => {
            try {
              must(res.complete, 'reply')
              const reply = JSON.parse(decoder.decode(Buffer.concat(chunks)))
              if (status === 409) finish(new ControlError(409, parseGameRefusal(reply, refusals).error))
              else finish(null, parse(reply))
            } catch (error) {
              finish(error instanceof ControlError ? error : unavailable())
            }
          })
          res.once('error', () => finish(unavailable()))
        })
        req.end(body, 'utf8')
        return req
      }
    })
  }

  let passes = false // whether the game server lets a phone in without the letters
  let askPassesAt = -Infinity
  const nobody = { room: null, of: new Map() }

  async function readSeats(before) {
    if (!passes && clock() < askPassesAt) return nobody
    try {
      const seats = await callSocket('GET', '/seats', undefined, { lane: 'state', parse: parseSeats })
      passes = true
      return seats
    } catch (error) {
      if (!error.unknown) return before
      passes = false
      askPassesAt = clock() + PASSES_RETRY_MS
      return nobody
    }
  }

  let onNow = null // What's asked apart from the state about the game that's on. null with an older game server.
  let askNowAt = -Infinity
  async function readNow() {
    if (clock() < askNowAt) return null
    try {
      return await callSocket('GET', '/now', undefined, { lane: 'state', parse: parseNow })
    } catch (error) {
      if (!error.unknown) return onNow
      askNowAt = clock() + PASSES_RETRY_MS
      return null
    }
  }

  let shelf = null // What the game server says about each game. An older one says nothing.
  let askShelfAt = -Infinity
  let learning = false
  let order = null // Of the games, and which one is on, as the state had them last.
  const pictures = new Map() // game -> svg: only what the shelf names now and this server doesn't have itself.

  const isOwn = (id, mark) => icons.has(id) && markOf(icons.get(id)) === mark

  // Nobody waits for this: until it's here the page has what the state says, and this server's own pictures. The first
  // time it only has a place while nothing else is on its way, so whichever look comes first begins with it.
  async function learnShelf() {
    if (learning || closed || clock() < askShelfAt) return
    learning = true
    askShelfAt = clock() + SHELF_MS
    try {
      const before = shelf
      shelf = await callSocket('GET', '/shelf', undefined, { lane: 'shelf', parse: parseShelf, maxBytes: MAX_SHELF_BYTES })
      for (const id of pictures.keys()) if (shelf.get(id)?.picture !== before?.get(id)?.picture) pictures.delete(id)
      await learnPictures()
    } catch (error) {
      if (error.unknown) {
        shelf = null
        pictures.clear()
      } else askShelfAt = clock() + SHELF_RETRY_MS
    } finally {
      learning = false
    }
  }

  // One after the other. A picture that fails, or isn't the one the shelf names, is passed over until the next look.
  async function learnPictures() {
    for (const [id, { picture: mark }] of shelf) {
      if (mark === null || isOwn(id, mark) || pictures.has(id)) continue
      if (closed || clock() >= askShelfAt) return // Another look is due, maybe at another release.
      try {
        const svg = await callSocket('GET', '/picture/' + id, undefined, { lane: 'shelf', parse: parsePicture, maxBytes: MAX_PICTURE_BYTES })
        if (markOf(svg) === mark) pictures.set(id, svg)
      } catch { /* The next one may be fine. */ }
    }
  }

  // Where the page finds a game's picture, or null when there's none anywhere. Its card shows a letter then.
  function pictureOf(id, mark) {
    if (pictures.has(id)) return '/api/games/picture/' + id + '?v=' + mark
    return icons.has(id) ? '/game-icons/' + id + '.svg' : null
  }

  const withShelf = state => shelf ? {
    ...state,
    games: state.games.map(game => {
      const about = shelf.get(game.id)
      return about ? { ...game, ...about, picture: pictureOf(game.id, about.picture) } : game
    })
  } : state

  // Two may ask at the same moment. Whoever asked last knows best.
  let nowAsked = 0
  async function lookNow() {
    const asked = ++nowAsked
    const now = await readNow()
    if (asked === nowAsked) onNow = now
  }

  let seats = nobody
  const shared = sharedState({
    async read() {
      void learnShelf()
      try {
        const state = await callSocket('GET', '/state', undefined, { lane: 'state' })
        outdated = false
        // A game began, so "Again?" has another one in it. The first ever may have been the first on the list already.
        const now = [state.room?.game, ...state.games.map(({ id }) => id)].join()
        if (order !== null && now !== order) askShelfAt = -Infinity
        order = now
        void learnShelf()
        if (state.room || !passes) seats = await readSeats(seats)
        await lookNow()
        return state
      } catch (error) {
        outdated = error.message === 'games-outdated'
        askShelfAt = -Infinity // It may come back as another release.
        if (outdated) shared.forget()
        throw error
      }
    },
    clock, pollMs, watchTtlMs, maxAgeMs: STATE_MAX_AGE_MS,
    onDown: () => report(outdated ? 'controlGamesOutdated' : 'controlGamesUnavailable')
  })

  // The evening with people far away. Nothing asks for it until a page does, and an older game server knows none.
  let askFarAt = -Infinity
  const evening = sharedState({
    async read() {
      if (clock() < askFarAt) return farOff
      void learnShelf()
      try {
        return await callSocket('GET', '/far', undefined, { parse: parseFar })
      } catch (error) {
        if (!error.unknown) throw error
        askFarAt = clock() + PASSES_RETRY_MS
        return farOff
      }
    },
    clock, pollMs, watchTtlMs, maxAgeMs: STATE_MAX_AGE_MS,
    onDown: () => {} // The state says so already.
  })

  let askCameraAt = -Infinity
  const camera = sharedState({
    async read() {
      if (clock() < askCameraAt) return cameraOff
      void learnShelf()
      try {
        return await callSocket('GET', '/camera', undefined, { parse: parseCamera })
      } catch (error) {
        if (!error.unknown) throw error
        askCameraAt = clock() + PASSES_RETRY_MS
        return cameraOff
      }
    },
    clock, pollMs, watchTtlMs, maxAgeMs: STATE_MAX_AGE_MS,
    onDown: () => {}
  })

  let askPeopleAt = -Infinity
  const people = sharedState({
    async read() {
      if (clock() < askPeopleAt) return peopleOff
      try {
        return await callSocket('GET', '/people', undefined, { parse: parsePeople })
      } catch (error) {
        if (!error.unknown) throw error
        askPeopleAt = clock() + PASSES_RETRY_MS
        return peopleOff
      }
    },
    clock, pollMs, watchTtlMs, maxAgeMs: STATE_MAX_AGE_MS,
    onDown: () => {}
  })

  async function callFar(run) {
    if (!messenger) throw new ControlError(409, 'not-set-up')
    return run()
  }

  let saidWrong = false // Once is enough: a page asks again and again.
  async function farLink(payload, options) {
    try {
      const answer = await callSocket('POST', '/far/link', payload, { ...options, parse: value => parseFarLink(value, messenger), refusals: FAR_REFUSALS })
      saidWrong = false
      return answer
    } catch (error) {
      if (error.message === 'wrong-messenger' && !saidWrong) {
        saidWrong = true
        report('controlWrongMessenger')
      }
      throw error
    }
  }

  function prepared(data, keys) {
    if (!keys || !hasExactKeys(data, keys) || !keys.every(key => fields[key](data[key]))) {
      throw new ControlError(400, 'invalid-request')
    }
    return Object.fromEntries(keys.map(key => [key, data[key]]))
  }

  // An action whose answer is what there is now, for everybody who's watching.
  async function sendFor(watched, path, payload, options) {
    const started = watched.changed()
    const startedAt = clock()
    try {
      const state = await callSocket('POST', path, payload, options)
      // With another action under way at the same time, nobody can say whose answer is newer. The next look asks.
      if (watched.changed() === started + 1) watched.keep(state, startedAt)
      return state
    } catch (error) {
      watched.changed()
      throw error
    }
  }

  return {
    configured,
    guestUrl,
    // Checks what a page sent before anything is opened, and returns only the fields it may hold.
    prepare: (command, data) => prepared(data, commands[command]),
    prepareFar: (command, data) => prepared(data, farCommands[command]),
    async send(command, payload, options) {
      const state = await sendFor(shared, '/' + command, payload, options)
      // Asked and never guessed: what somebody wanted may not be what it is now.
      if (onNow && ['play', 'stop', 'pause', 'go-on', 'skip'].includes(command)) await lookNow()
      return withShelf(state)
    },
    // A picture the page was sent to at the games service, or null.
    picture: id => pictures.get(id) ?? null,
    sendFar: (command, payload, options) =>
      callFar(() => sendFor(evening, '/far/' + command, payload, { ...options, parse: parseFar, refusals: FAR_REFUSALS })),
    // For this answer only, like a pass: nothing keeps it or writes it down.
    farLink: (payload, options) => callFar(() => farLink(payload, options)),
    prepareCamera: data => prepared(data, ['of']),
    async readCamera(options) {
      if (!configured) return cameraOff
      const latest = closed ? null : await camera.latest(options)
      if (!latest) throw unavailable()
      return latest.state.off ? cameraOff : { ...latest.state, url: guestUrl + 'camera' }
    },
    // The address that makes one device the camera, for this answer only. The code is all that comes from the game server.
    cameraCode: (payload, options) => callSocket('POST', '/camera/code', payload, {
      ...options, refusals: CAMERA_REFUSALS,
      parse(value) {
        must(hasExactKeys(value, ['code']) && matches(value.code, CAMERA_CODE), 'camera-code')
        return { url: guestUrl + 'camera#' + value.code }
      }
    }),
    removeCamera: async (payload, options) => ({
      ...await sendFor(camera, '/camera/remove', payload, { ...options, parse: parseCamera, refusals: CAMERA_REFUSALS }), url: guestUrl + 'camera'
    }),
    // No name from here is written down anywhere: not in what was done, and not in a report.
    preparePeople: (command, data) => prepared(data, peopleCommands[command]),
    async readPeople(options) {
      if (!configured) return peopleOff
      const latest = closed ? null : await people.latest(options)
      if (!latest) throw unavailable()
      return latest.state
    },
    async sendPeople(command, payload, options) {
      const state = await sendFor(people, '/people/' + command, payload, { ...options, parse: parsePeople, refusals: PEOPLE_REFUSALS })
      shared.changed() // Who's in the room is different too.
      return state
    },
    // Everything about the evening. What somebody may see of it is up to the route.
    async readFar(options) {
      if (!configured || !messenger) return farOff
      const latest = closed ? null : await evening.latest(options)
      if (!latest) throw unavailable()
      return latest.state
    },
    // A secret for one phone to join with. It's for this answer only, and nothing keeps or writes it down.
    // `runs`: this device may run games, so it's the phone that chooses.
    pass({ room, guest, runs }, deviceId, home, options) {
      return callSocket('POST', '/pass', { room, holder: guest ? null : holderOf(deviceId), home, runs: runs && !guest }, { ...options, parse: parsePass })
    },
    // `seat` is the player this device's phone is in the room, and `passes` whether it can go in without the letters.
    async readState(options, deviceId) {
      const latest = configured && !closed ? await shared.latest(options) : null
      if (latest) {
        const { state } = latest
        const seat = passes && state.room && seats.room === state.room.id ? seats.of.get(holderOf(deviceId)) ?? null : null
        // About another room than the state's it says nothing but that it can be asked.
        const now = onNow && (onNow.room === (state.room?.id ?? null) ? onNow : { ...onNow, paused: null, rest: false })
        return {
          configured, available: true, stateAge: latest.age, state: withShelf(state), guestUrl, passes, seat,
          now: now && { camera: now.camera, asleep: now.asleep, paused: now.paused, rest: now.rest }
        }
      }
      return { configured, available: false, outdated: configured && outdated, state: null, guestUrl }
    },
    async close() {
      closed = true
      shared.close()
      evening.close()
      camera.close()
      people.close()
      socket.close()
    }
  }
}
