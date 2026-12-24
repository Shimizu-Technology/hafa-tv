import { lstatSync, realpathSync } from 'node:fs'
import { createConnection } from 'node:net'
import { isAbsolute, join, resolve } from 'node:path'
import { SHARED_DIR_MODE } from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'

export const TV_APPS = Object.freeze(['YouTube', 'Disney+', 'Netflix', 'Hulu', 'Peacock'])
export const TV_WHATS = Object.freeze(['return', ...TV_APPS])
export const TV_KEYS = Object.freeze([
  'powerOn', 'powerOff', 'volumeUp', 'volumeDown', 'mute',
  'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input'
])
export const TV_KEY_OUTCOMES = Object.freeze(['sent', 'notTaken', 'mayHaveSent'])
export const PAUSE_MINUTES = Object.freeze([15, 60, 120, 240])
export const TV_ON = Object.freeze([
  'hafaTV', 'web', 'app', 'vizioHome', 'unknown', 'off', 'otherInput', 'unreachable', 'needsPairing'
])
export const TV_REFUSED = Object.freeze([
  'busy', 'off', 'otherInput', 'unreachable', 'needsPairing', 'alreadyOpen', 'notListed', 'tooSoon', 'failed'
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

const SOCKET_MODE = 0o660
const TICKET_RETENTION_MS = 65_000
const MAX_TRACKED_TICKETS = 256
const WATCH_TTL_MS = 6_000

const decoder = new TextDecoder('utf-8', { fatal: true })

export function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const present = Object.keys(value)
  if (present.length !== keys.length) return false
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) return false
  }
  return true
}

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
  // A TV service without the remote leaves its keys out.
  const parts = ['reading', 'live', 'busy', 'actions', 'pause', 'last']
  if (!hasExactKeys(state, state && Object.hasOwn(state, 'keys') ? [...parts, 'keys'] : parts)) throw Error('invalid-state')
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
      last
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
    last
  }
}

function waitWithSignal(pending, signal) {
  if (!signal) return pending
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      value => { signal.removeEventListener('abort', onAbort); resolvePromise(value) },
      error => { signal.removeEventListener('abort', onAbort); rejectPromise(error) }
    )
  })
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
  const sockPath = configured ? join(statusDir, 'tv.sock') : null
  // Use monotonic time in production and injectable time in tests.
  const clock = now === Date.now ? () => Math.trunc(performance.now()) : now

  const openSockets = new Set()
  const tickets = new Map()
  const activeAskDevices = new Set()
  const maxAsks = maxConnections >= 3 ? Math.min(2, maxConnections - 2) : 1
  let activeConnections = 0
  let activeState = 0
  let activeAsks = 0
  let activeActions = 0
  let actionGen = 0
  let cache = null
  let inFlightState = null
  let lastWatchedAt = -Infinity
  let pollTimer = null
  let closed = false
  let reportedUnavailable = false

  function verifySocket() {
    if (!configured) throw Error('tv-not-configured')
    const dirInfo = lstatSync(statusDir)
    if (realpathSync(statusDir) !== resolve(statusDir) || !dirInfo.isDirectory() ||
        (dirInfo.mode & 0o7777) !== SHARED_DIR_MODE || dirInfo.uid !== statusUid ||
        (sharedGid !== undefined && dirInfo.gid !== sharedGid)) {
      throw Error('invalid-status-directory')
    }
    const sockInfo = lstatSync(sockPath)
    if (!sockInfo.isSocket() || sockInfo.uid !== statusUid ||
        (sharedGid !== undefined && sockInfo.gid !== sharedGid) ||
        (sockInfo.mode & 0o7777) !== SOCKET_MODE) {
      throw Error('invalid-tv-socket')
    }
  }

  async function callSocket(payload, parse, {
    timeoutMs, signal, recheck, lane = 'action', deviceId, onWrite
  } = {}) {
    if (closed) throw new ControlError(503, 'tv-unavailable')
    if (signal?.aborted) throw signal.reason
    const line = JSON.stringify(payload) + '\n'
    if (Buffer.byteLength(line, 'utf8') > MAX_REQUEST_BYTES) {
      throw new ControlError(400, 'invalid-request')
    }
    try {
      verifySocket()
    } catch {
      throw new ControlError(503, 'tv-unavailable')
    }
    if (beforeConnect) {
      await waitWithSignal(Promise.resolve(beforeConnect(payload.command)), signal)
      if (closed) throw new ControlError(503, 'tv-unavailable')
      try {
        verifySocket()
      } catch {
        throw new ControlError(503, 'tv-unavailable')
      }
    }
    recheck?.()
    if (lane === 'ask') {
      const reservedForOthers = (activeState === 0 ? 1 : 0) + (activeActions === 0 ? 1 : 0)
      if (activeAsks >= maxAsks || (deviceId && activeAskDevices.has(deviceId)) ||
          activeConnections >= maxConnections - reservedForOthers) {
        throw new ControlError(503, 'slow-down')
      }
      activeAsks += 1
      if (deviceId) activeAskDevices.add(deviceId)
    } else if (lane === 'state') {
      if (activeState >= 1 || activeConnections >= maxConnections) {
        throw new ControlError(503, 'tv-unavailable')
      }
      activeState += 1
    } else {
      const reservedForState = activeState === 0 ? 1 : 0
      if (activeConnections >= maxConnections - reservedForState) {
        throw new ControlError(503, 'tv-unavailable')
      }
      activeActions += 1
    }
    activeConnections += 1
    let socket
    let callTimer
    let writeTimer
    let done = false
    const onAbort = () => finish(signal.reason)
    let resolvePromise
    let rejectPromise
    const promise = new Promise((res, rej) => {
      resolvePromise = res
      rejectPromise = rej
    })

    function finish(error, value) {
      if (done) return
      done = true
      clearTimeout(callTimer)
      clearTimeout(writeTimer)
      signal?.removeEventListener('abort', onAbort)
      if (socket) {
        openSockets.delete(socket)
        socket.destroy()
      }
      activeConnections -= 1
      if (lane === 'ask') {
        activeAsks -= 1
        if (deviceId) activeAskDevices.delete(deviceId)
      } else if (lane === 'state') {
        activeState -= 1
      } else {
        activeActions -= 1
      }
      if (error) rejectPromise(error)
      else resolvePromise(value)
    }

    try {
      socket = createConnection(sockPath)
      openSockets.add(socket)
      signal?.addEventListener('abort', onAbort, { once: true })
      callTimer = setTimeout(() => finish(new ControlError(503, 'tv-unavailable')), timeoutMs)

      const chunks = []
      let receivedBytes = 0
      socket.once('connect', () => {
        if (done) return
        writeTimer = setTimeout(() => finish(new ControlError(503, 'tv-unavailable')),
          Math.min(writeTimeoutMs, timeoutMs))
        onWrite?.()
        socket.write(line, 'utf8', err => {
          clearTimeout(writeTimer)
          if (err) finish(new ControlError(503, 'tv-unavailable'))
        })
      })
      socket.on('data', chunk => {
        if (done) return
        receivedBytes += chunk.length
        if (receivedBytes > MAX_RESPONSE_BYTES) {
          finish(new ControlError(503, 'tv-unavailable'))
          return
        }
        chunks.push(chunk)
      })
      socket.once('end', () => {
        if (done) return
        try {
          const text = decoder.decode(Buffer.concat(chunks))
          if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) {
            throw Error('invalid-line')
          }
          const parsed = parse(JSON.parse(text.slice(0, -1)))
          finish(null, parsed)
        } catch {
          finish(new ControlError(503, 'tv-unavailable'))
        }
      })
      socket.once('error', () => finish(new ControlError(503, 'tv-unavailable')))
      socket.once('close', () => {
        if (!done) finish(new ControlError(503, 'tv-unavailable'))
      })
    } catch {
      finish(new ControlError(503, 'tv-unavailable'))
    }
    return promise
  }

  function refreshState() {
    if (closed || !configured) return Promise.resolve(null)
    if (inFlightState && inFlightState.gen === actionGen) return inFlightState.promise
    if (inFlightState) {
      const older = inFlightState.promise
      return older.then(() => {
        if (closed || !configured) return null
        if (cache && cache.gen === actionGen && clock() - cache.fetchedAt < pollMs) return cache
        return refreshState()
      })
    }
    const startedGen = actionGen
    const startedAt = clock()
    const promise = (async () => {
      try {
        const result = await callSocket({ command: 'state' }, parseStateResponse, {
          timeoutMs: commandTimeoutMs,
          lane: 'state'
        })
        if (!closed && startedGen === actionGen) {
          cache = { state: result.state, fetchedAt: startedAt, gen: startedGen }
          reportedUnavailable = false
        }
        return cache
      } catch {
        if (!closed && !reportedUnavailable) {
          reportedUnavailable = true
          report('controlTvUnavailable')
        }
        return cache
      } finally {
        if (inFlightState?.promise === promise) inFlightState = null
      }
    })()
    inFlightState = { promise, gen: startedGen }
    return promise
  }

  function schedulePoll() {
    if (closed || pollTimer || !configured) return
    if (clock() - lastWatchedAt > watchTtlMs) return
    pollTimer = setTimeout(() => {
      pollTimer = null
      if (closed || clock() - lastWatchedAt > watchTtlMs) return
      void refreshState().finally(() => schedulePoll())
    }, pollMs)
    pollTimer.unref?.()
  }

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
    prepareGo(data, deviceId) {
      if (!hasExactKeys(data, ['ticket'])) throw new ControlError(400, 'invalid-ticket')
      assertTicketOwner(data.ticket, deviceId)
      return { ticket: data.ticket }
    },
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
    async readState({ signal, recheck } = {}) {
      lastWatchedAt = clock()
      if (!configured || closed) return { available: false, state: null }
      schedulePoll()
      if (!cache || cache.gen < actionGen || clock() - cache.fetchedAt >= pollMs) {
        recheck?.()
        await waitWithSignal(refreshState(), signal)
      }
      if (!cache) return { available: false, state: null }
      const stateAge = Math.max(0, clock() - cache.fetchedAt)
      if (stateAge > STATE_MAX_AGE_MS) return { available: false, state: null }
      return {
        available: true,
        stateAge,
        state: adjustStateForAge(cache.state, stateAge)
      }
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
        if (cache && (cache.state.reading.on !== response.ticket.on || cache.state.reading.app !== response.ticket.app)) {
          actionGen += 1
        }
      } else {
        actionGen += 1
      }
      return response
    },
    async go(ticketId, deviceId, { signal, recheck } = {}) {
      const entry = assertTicketOwner(ticketId, deviceId)
      actionGen += 1
      const response = await callSocket(
        { command: 'go', ticket: ticketId },
        raw => parseGoResponse(raw, ticketId, entry.what),
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      actionGen += 1
      if (cache && response.result) {
        if (response.result.outcome === 'working') {
          const pause = response.result.pauseEnded ? null : cache.state.pause
          cache = { ...cache, gen: actionGen, state: { ...cache.state, busy: true, pause, last: response.result } }
        } else {
          // Reading may have changed (e.g. opened, throughHome, changed); force next readState to refresh.
          const pause = response.result.pauseEnded ? null : cache.state.pause
          cache = { ...cache, state: { ...cache.state, pause, last: response.result } }
        }
      }
      return response
    },
    async pause(minutes, { signal, recheck } = {}) {
      if (!PAUSE_MINUTES.includes(minutes)) {
        throw new ControlError(400, 'invalid-minutes')
      }
      actionGen += 1
      const response = await callSocket(
        { command: 'pause', minutes },
        parsePauseResponse,
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      actionGen += 1
      if ('pause' in response && cache) {
        const elapsed = Math.max(0, clock() - cache.fetchedAt)
        const pause = { left: response.pause.left + elapsed }
        cache = { ...cache, gen: actionGen, state: { ...cache.state, pause } }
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
      if (!['volumeUp', 'volumeDown', 'mute'].includes(key)) actionGen += 1
      return response
    },
    async resume({ signal, recheck } = {}) {
      actionGen += 1
      const response = await callSocket(
        { command: 'resume' },
        parseResumeResponse,
        { timeoutMs: commandTimeoutMs, signal, recheck, lane: 'action' }
      )
      actionGen += 1
      if ('pause' in response && cache) {
        cache = { ...cache, gen: actionGen, state: { ...cache.state, pause: null } }
      }
      return response
    },
    async close() {
      closed = true
      clearTimeout(pollTimer)
      pollTimer = null
      for (const socket of openSockets) socket.destroy()
      openSockets.clear()
      tickets.clear()
      activeAskDevices.clear()
    }
  }
}
