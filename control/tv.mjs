import { createConnection } from 'node:net'
import { isAbsolute } from 'node:path'
import { isPhotoId } from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'
import { clockFrom, hasExactKeys, privateSocket, sharedState } from './private-socket.mjs'

export const TV_APPS = Object.freeze(['YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock', 'Paramount+', 'Starz'])
export const TV_WHATS = Object.freeze(['return', 'game', ...TV_APPS])
export const TV_KEYS = Object.freeze([
  'powerOn', 'powerOff', 'volumeUp', 'volumeDown', 'mute',
  'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input'
])
export const TV_KEY_OUTCOMES = Object.freeze(['sent', 'notTaken', 'mayHaveSent'])
export const PAUSE_MINUTES = Object.freeze([15, 60, 120, 240])
export const TV_ON = Object.freeze([
  'hafaTV', 'web', 'app', 'game', 'vizioHome', 'unknown', 'off', 'otherInput', 'unreachable', 'needsPairing'
])
export const TV_GAME_STATES = Object.freeze(['down', 'ready', 'on'])
export const TV_REFUSED = Object.freeze([
  'busy', 'off', 'otherInput', 'unreachable', 'needsPairing', 'alreadyOpen', 'notListed', 'tooSoon', 'failed',
  'notLive', 'gamesDown'
])
export const TV_OUTCOMES = Object.freeze([
  'working', 'opened', 'alreadyLive', 'throughHome', 'unconfirmed',
  'changed', 'expired', 'notSent', 'busy', 'mayHaveSent'
])
export const TICKET_ID = /^[0-9a-f]{32}$/

export const MAX_REQUEST_BYTES = 1024
export const MAX_RESPONSE_BYTES = 4096
export const MAX_CONNECTIONS = 4
export const STATE_MAX_AGE_MS = 5_000
export const STATE_POLL_MS = 1_000
export const ASK_TIMEOUT_MS = 8_000
export const COMMAND_TIMEOUT_MS = 2_000
export const KEY_TIMEOUT_MS = 6_000 // The TV service gives the TV 3 seconds, after a look of up to 2.
export const WRITE_TIMEOUT_MS = 2_000

const TICKET_RETENTION_MS = 65_000
const MAX_TRACKED_TICKETS = 256
const WATCH_TTL_MS = 6_000

const decoder = new TextDecoder('utf-8', { fatal: true })

function isWholeMs(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function isValidOnApp(on, app) {
  if (typeof on !== 'string' || !TV_ON.includes(on)) return false
  if (on === 'app') return typeof app === 'string' && TV_APPS.includes(app)
  return app === null
}

function parsePauseValue(value) {
  if (value === null) return null
  if (!hasExactKeys(value, ['left']) || !isWholeMs(value.left)) throw Error('invalid-pause')
  return { left: value.left }
}

function parseResultValue(value) {
  if (!hasExactKeys(value, ['id', 'what', 'outcome', 'pauseEnded', 'age'])) throw Error('invalid-result')
  if (typeof value.id !== 'string' || !TICKET_ID.test(value.id)) throw Error('invalid-result')
  if (typeof value.outcome !== 'string' || !TV_OUTCOMES.includes(value.outcome)) throw Error('invalid-result')
  if (typeof value.pauseEnded !== 'boolean' || !isWholeMs(value.age)) throw Error('invalid-result')
  if (value.outcome === 'mayHaveSent') {
    if (value.what !== null) throw Error('invalid-result')
  } else if (value.outcome === 'busy') {
    if (value.what !== null && (typeof value.what !== 'string' || !TV_WHATS.includes(value.what))) {
      throw Error('invalid-result')
    }
  } else if (typeof value.what !== 'string' || !TV_WHATS.includes(value.what)) {
    throw Error('invalid-result')
  }
  return {
    id: value.id,
    what: value.what,
    outcome: value.outcome,
    pauseEnded: value.pauseEnded,
    age: value.age
  }
}

export function parseStateResponse(value) {
  if (!hasExactKeys(value, ['state'])) throw Error('invalid-state')
  const state = value.state
  // A TV service without the remote or the games leaves those parts out.
  const optional = state && typeof state === 'object' ? ['game', 'keys'].filter(part => Object.hasOwn(state, part)) : []
  if (!hasExactKeys(state, ['reading', 'live', 'busy', 'actions', 'pause', 'last', ...optional])) throw Error('invalid-state')
  const hasGame = optional.includes('game')
  if (hasGame && !TV_GAME_STATES.includes(state.game)) throw Error('invalid-state')
  const reading = state.reading
  if (!hasExactKeys(reading, ['on', 'app', 'age'])) throw Error('invalid-reading')
  if (!isValidOnApp(reading.on, reading.app)) throw Error('invalid-reading')
  if (reading.age !== null && !isWholeMs(reading.age)) throw Error('invalid-reading')
  if (typeof state.live !== 'boolean' || typeof state.busy !== 'boolean') throw Error('invalid-state')
  if (!Array.isArray(state.actions)) throw Error('invalid-actions')
  const seen = new Set()
  const actions = []
  for (const item of state.actions) {
    if (typeof item !== 'string' || !TV_WHATS.includes(item) || seen.has(item)) throw Error('invalid-actions')
    seen.add(item)
    actions.push(item)
  }
  const keys = state.keys ?? []
  if (!Array.isArray(keys) || state.keys === null || new Set(keys).size !== keys.length ||
      keys.some(key => !TV_KEYS.includes(key))) throw Error('invalid-keys')
  const pause = parsePauseValue(state.pause)
  const last = state.last === null ? null : parseResultValue(state.last)
  return {
    state: {
      reading: { on: reading.on, app: reading.app, age: reading.age },
      live: state.live,
      busy: state.busy,
      actions,
      keys: [...keys],
      pause,
      last,
      ...(hasGame ? { game: state.game } : {})
    }
  }
}

export function parseAskResponse(value, expectedWhat) {
  if (hasExactKeys(value, ['refused'])) {
    if (typeof value.refused !== 'string' || !TV_REFUSED.includes(value.refused)) throw Error('invalid-refusal')
    return { refused: value.refused }
  }
  if (!hasExactKeys(value, ['ticket'])) throw Error('invalid-ticket')
  const ticket = value.ticket
  if (!hasExactKeys(ticket, ['id', 'what', 'question', 'on', 'app', 'left'])) throw Error('invalid-ticket')
  if (typeof ticket.id !== 'string' || !TICKET_ID.test(ticket.id)) throw Error('invalid-ticket')
  if (ticket.what !== expectedWhat) throw Error('invalid-ticket')
  if (typeof ticket.question !== 'boolean') throw Error('invalid-ticket')
  if (!isValidOnApp(ticket.on, ticket.app)) throw Error('invalid-ticket')
  if (!isWholeMs(ticket.left)) throw Error('invalid-ticket')
  return {
    ticket: {
      id: ticket.id,
      what: ticket.what,
      question: ticket.question,
      on: ticket.on,
      app: ticket.app,
      left: ticket.left
    }
  }
}

export function parseGoResponse(value, expectedTicket, expectedWhat) {
  if (!hasExactKeys(value, ['result'])) throw Error('invalid-result')
  const result = parseResultValue(value.result)
  if (result.id !== expectedTicket) throw Error('invalid-result')
  if (expectedWhat !== undefined) {
    if (result.outcome === 'mayHaveSent') {
      if (result.what !== null) throw Error('invalid-result')
    } else if (result.outcome === 'busy') {
      if (result.what !== null && result.what !== expectedWhat) throw Error('invalid-result')
    } else if (result.what !== expectedWhat) {
      throw Error('invalid-result')
    }
  }
  return { result }
}

export function parsePauseResponse(value) {
  if (hasExactKeys(value, ['refused'])) {
    if (value.refused !== 'failed') throw Error('invalid-pause')
    return { refused: 'failed' }
  }
  if (!hasExactKeys(value, ['pause']) || value.pause === null) throw Error('invalid-pause')
  return { pause: parsePauseValue(value.pause) }
}

export function parseResumeResponse(value) {
  if (hasExactKeys(value, ['refused'])) {
    if (value.refused !== 'failed') throw Error('invalid-resume')
    return { refused: 'failed' }
  }
  if (!hasExactKeys(value, ['pause']) || value.pause !== null) throw Error('invalid-resume')
  return { pause: null }
}

export function parseKeyResponse(value) {
  if (hasExactKeys(value, ['refused'])) {
    if (!TV_REFUSED.includes(value.refused)) throw Error('invalid-refusal')
    return { refused: value.refused }
  }
  if (!hasExactKeys(value, ['key']) || !TV_KEY_OUTCOMES.includes(value.key)) throw Error('invalid-key')
  return { key: value.key }
}

// Whether the TV can show a photo somebody asked for right now: Hafa TV on the screen, with a recent
// reading. Otherwise the word for why not, the same words the TV service uses. Nothing is ever kept for later.
export function tvShowRefusal(view) {
  if (!view?.available || !view.state) throw new ControlError(503, 'tv-unavailable')
  const { reading, live, busy, game } = view.state
  if (reading.on === 'unreachable' || reading.on === 'needsPairing') return reading.on
  if (reading.age === null || reading.age > STATE_MAX_AGE_MS) return 'unreachable'
  if (reading.on === 'off' || reading.on === 'otherInput') return reading.on
  if (busy) return 'busy'
  if (reading.on !== 'hafaTV' || !live || game === 'on') return 'notLive'
  return null
}

// Whether the TV itself says that Hafa TV's photos are on. Null while nobody can tell.
export function tvShowsPhotos(view) {
  if (!view?.available || !view.state) return null
  const { reading, live, game } = view.state
  if (reading.age === null || reading.age > STATE_MAX_AGE_MS) return null
  return reading.on === 'hafaTV' && live && game !== 'on'
}

function adjustStateForAge(state, stateAge) {
  const readingAge = state.reading.age === null ? null : state.reading.age + stateAge
  const pauseLeft = state.pause ? state.pause.left - stateAge : 0
  const pause = state.pause && pauseLeft > 0 ? { left: pauseLeft } : null
  const last = state.last ? { ...state.last, age: state.last.age + stateAge } : null
  return {
    reading: { ...state.reading, age: readingAge },
    live: state.live,
    busy: state.busy,
    actions: [...state.actions],
    keys: [...state.keys],
    pause,
    last,
    ...(state.game !== undefined ? { game: state.game } : {})
  }
}

export function createTvClient(config = {}, {
  now = Date.now,
  report = () => {},
  askTimeoutMs = ASK_TIMEOUT_MS,
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  keyTimeoutMs = KEY_TIMEOUT_MS,
  writeTimeoutMs = WRITE_TIMEOUT_MS,
  pollMs = STATE_POLL_MS,
  watchTtlMs = WATCH_TTL_MS,
  maxConnections = MAX_CONNECTIONS,
  beforeConnect
} = {}) {
  const { statusDir, statusUid, sharedGid } = config
  const configured = typeof statusDir === 'string' && isAbsolute(statusDir) &&
    Number.isInteger(statusUid) && statusUid >= 0
  const clock = clockFrom(now)
  const unavailable = () => new ControlError(503, 'tv-unavailable')
  const socket = configured
    ? privateSocket({ dir: statusDir, name: 'tv.sock', uid: statusUid, gid: sharedGid, unavailable, beforeConnect })
    : { call: () => Promise.reject(unavailable()), close() {} }

  const tickets = new Map()
  const activeAskDevices = new Set()
  const maxAsks = maxConnections >= 3 ? Math.min(2, maxConnections - 2) : 1
  let activeConnections = 0
  let activeState = 0
  let activeAsks = 0
  let activeActions = 0
  let closed = false

  // Takes a place on the socket, keeping one free for state reads and one for actions.
  function admit(lane, deviceId) {
    if (lane === 'ask') {
      const reservedForOthers = (activeState === 0 ? 1 : 0) + (activeActions === 0 ? 1 : 0)
      if (activeAsks >= maxAsks || (deviceId && activeAskDevices.has(deviceId)) ||
          activeConnections >= maxConnections - reservedForOthers) {
        throw new ControlError(503, 'slow-down')
      }
      activeAsks += 1
      if (deviceId) activeAskDevices.add(deviceId)
    } else if (lane === 'state') {
      if (activeState >= 1 || activeConnections >= maxConnections) throw unavailable()
      activeState += 1
    } else {
      const reservedForState = activeState === 0 ? 1 : 0
      if (activeConnections >= maxConnections - reservedForState) throw unavailable()
      activeActions += 1
    }
    activeConnections += 1
    return () => {
      activeConnections -= 1
      if (lane === 'ask') {
        activeAsks -= 1
        if (deviceId) activeAskDevices.delete(deviceId)
      } else if (lane === 'state') activeState -= 1
      else activeActions -= 1
    }
  }

  // One JSON line out, one JSON line back.
  function callSocket(payload, parse, { timeoutMs, signal, recheck, lane = 'action', deviceId, onWrite } = {}) {
    const line = JSON.stringify(payload) + '\n'
    if (Buffer.byteLength(line, 'utf8') > MAX_REQUEST_BYTES) {
      return Promise.reject(new ControlError(400, 'invalid-request'))
    }
    return socket.call({
      label: payload.command,
      admit: () => admit(lane, deviceId),
      timeoutMs, signal, recheck,
      start(path, finish) {
        const connection = createConnection(path)
        const chunks = []
        let receivedBytes = 0
        let writeTimer
        connection.once('connect', () => {
          writeTimer = setTimeout(() => finish(unavailable()), Math.min(writeTimeoutMs, timeoutMs))
          onWrite?.()
          connection.write(line, 'utf8', error => {
            clearTimeout(writeTimer)
            if (error) finish(unavailable())
          })
        })
        connection.once('close', () => clearTimeout(writeTimer))
        connection.on('data', chunk => {
          receivedBytes += chunk.length
          if (receivedBytes > MAX_RESPONSE_BYTES) finish(unavailable())
          else chunks.push(chunk)
        })
        connection.once('end', () => {
          try {
            const text = decoder.decode(Buffer.concat(chunks))
            if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) throw Error('invalid-line')
            finish(null, parse(JSON.parse(text.slice(0, -1))))
          } catch {
            finish(unavailable())
          }
        })
        return connection
      }
    })
  }

  const shared = sharedState({
    read: async () => (await callSocket({ command: 'state' }, parseStateResponse, {
      timeoutMs: commandTimeoutMs, lane: 'state'
    })).state,
    clock, pollMs, watchTtlMs, maxAgeMs: STATE_MAX_AGE_MS, soonDown: true,
    onDown: () => report('controlTvUnavailable')
  })

  function pruneTickets() {
    const cutoff = clock() - TICKET_RETENTION_MS
    for (const [id, entry] of tickets) {
      if (entry.recordedAt < cutoff) tickets.delete(id)
    }
    while (tickets.size > MAX_TRACKED_TICKETS) {
      const oldest = tickets.keys().next().value
      tickets.delete(oldest)
    }
  }

  function rememberTicket(id, deviceId, what) {
    pruneTickets()
    tickets.set(id, { deviceId, what, recordedAt: clock() })
  }

  function assertTicketOwner(ticketId, deviceId) {
    if (typeof ticketId !== 'string' || !TICKET_ID.test(ticketId)) {
      throw new ControlError(400, 'invalid-ticket')
    }
    pruneTickets()
    const entry = tickets.get(ticketId)
    if (!entry || entry.deviceId !== deviceId) {
      throw new ControlError(404, 'invalid-ticket')
    }
    return entry
  }

  function prepareGo(data, deviceId, allowed) {
    if (!hasExactKeys(data, ['ticket'])) throw new ControlError(400, 'invalid-ticket')
    const { what } = assertTicketOwner(data.ticket, deviceId)
    if (allowed && !allowed.includes(what)) throw new ControlError(404, 'invalid-ticket')
    return { ticket: data.ticket }
  }

  return {
    assertTicketOwner,
    prepareOpen(data) {
      if (!hasExactKeys(data, ['app']) || typeof data.app !== 'string' || !TV_APPS.includes(data.app)) {
        throw new ControlError(400, 'invalid-app')
      }
      return { app: data.app }
    },
    prepareReturn(data) {
      if (!hasExactKeys(data, [])) throw new ControlError(400, 'invalid-request')
      return {}
    },
    prepareGame(data) {
      if (!hasExactKeys(data, [])) throw new ControlError(400, 'invalid-request')
      return {}
    },
    prepareGo,
    // Starting a game sends only its own two steps, never an app somebody asked for earlier.
    prepareGamesGo: (data, deviceId) => prepareGo(data, deviceId, ['return', 'game']),
    preparePause(data) {
      if (!hasExactKeys(data, ['minutes']) || !PAUSE_MINUTES.includes(data.minutes)) {
        throw new ControlError(400, 'invalid-minutes')
      }
      return { minutes: data.minutes }
    },
    prepareKey(data) {
      if (!hasExactKeys(data, ['key']) || !TV_KEYS.includes(data.key)) throw new ControlError(400, 'invalid-key')
      return { key: data.key }
    },
    prepareResume(data) {
      if (!hasExactKeys(data, [])) throw new ControlError(400, 'invalid-request')
      return {}
    },
    prepareShow(data) {
      if (!hasExactKeys(data, ['photo']) || !isPhotoId(data.photo)) throw new ControlError(400, 'invalid-photo')
      return { photo: data.photo }
    },
    async readState(options) {
      const latest = configured && !closed ? await shared.latest(options) : null
      if (!latest) return { available: false, state: null }
      return { available: true, stateAge: latest.age, state: adjustStateForAge(latest.state, latest.age) }
    },
    async ask(what, deviceId, { signal, recheck } = {}) {
      if (typeof what !== 'string' || !TV_WHATS.includes(what)) {
        throw new ControlError(400, 'invalid-app')
      }
      const response = await callSocket(
        { command: 'ask', what },
        raw => parseAskResponse(raw, what),
        { timeoutMs: askTimeoutMs, signal, recheck, lane: 'ask', deviceId }
      )
      recheck?.()
      if ('ticket' in response) {
        rememberTicket(response.ticket.id, deviceId, response.ticket.what)
        const reading = shared.state?.reading
        if (reading && (reading.on !== response.ticket.on || reading.app !== response.ticket.app)) shared.changed()
      } else {
        shared.changed()
      }
      return response
    },
    async go(ticketId, deviceId, { signal, recheck } = {}) {
      const entry = assertTicketOwner(ticketId, deviceId)
      shared.changed()
      const response = await callSocket(
        { command: 'go', ticket: ticketId },
        raw => parseGoResponse(raw, ticketId, entry.what),
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      shared.changed()
      const { result } = response
      const working = result.outcome === 'working'
      // Any other outcome may have changed what's on, so the next page to look asks the TV again.
      shared.patch({ last: result, ...(working && { busy: true }), ...(result.pauseEnded && { pause: null }) },
        { current: working })
      return response
    },
    async pause(minutes, { signal, recheck } = {}) {
      if (!PAUSE_MINUTES.includes(minutes)) {
        throw new ControlError(400, 'invalid-minutes')
      }
      shared.changed()
      const response = await callSocket(
        { command: 'pause', minutes },
        parsePauseResponse,
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      shared.changed()
      if ('pause' in response && shared.state) {
        const elapsed = Math.max(0, clock() - shared.at)
        shared.patch({ pause: { left: response.pause.left + elapsed } })
      }
      return response
    },
    // One press. Once it was handed to the TV service, no answer means nobody knows. Nothing sends it again.
    async key(key, { signal, recheck } = {}) {
      let handedOver = false
      let response
      try {
        response = await callSocket({ command: 'key', key }, parseKeyResponse, {
          timeoutMs: keyTimeoutMs, signal, recheck, lane: 'action', onWrite: () => { handedOver = true }
        })
      } catch (error) {
        if (!handedOver) throw error
        response = { key: 'mayHaveSent' }
      }
      // Volume changes nothing that the page shows.
      if (!['volumeUp', 'volumeDown', 'mute'].includes(key)) shared.changed()
      return response
    },
    async resume({ signal, recheck } = {}) {
      shared.changed()
      const response = await callSocket(
        { command: 'resume' },
        parseResumeResponse,
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      shared.changed()
      if ('pause' in response) shared.patch({ pause: null })
      return response
    },
    async close() {
      closed = true
      shared.close()
      socket.close()
      tickets.clear()
      activeAskDevices.clear()
    }
  }
}
