import { lstatSync, realpathSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { SHARED_DIR_MODE } from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'
import { hasExactKeys } from './tv.mjs'

export const GAME_KINDS = Object.freeze(['match', 'draw'])
export const MATCH_LENGTHS = Object.freeze(['normal', 'short', 'long'])
export const DRAW_LENGTHS = Object.freeze(['once', 'twice'])
export const GAME_TIMES = Object.freeze(['normal', 'relaxed'])
export const PACK_KINDS = Object.freeze(['kids', 'words'])
export const ROOM_STATUSES = Object.freeze(['lobby', 'playing', 'results'])
export const GAME_SETTING_KEYS = Object.freeze(['game', 'pack', 'matchLength', 'drawLength', 'time'])
export const GAME_REFUSALS = Object.freeze([
  'no-room', 'stage-changed', 'needs-players', 'not-now', 'unknown-setting', 'unknown-player'
])

export const MAX_REQUEST_BYTES = 1024
export const MAX_RESPONSE_BYTES = 8192
export const MAX_HEADER_BYTES = 4096
export const MAX_CONNECTIONS = 4
export const STATE_MAX_AGE_MS = 5_000
export const STATE_POLL_MS = 1_000
export const COMMAND_TIMEOUT_MS = 2_000

const SOCKET_MODE = 0o660
const WATCH_TTL_MS = 6_000
const MAX_PACKS = 32
const MAX_PLAYERS = 8
const PACK_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/
const PLAYER_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/
const AVATAR_ID = /^avatar-(?:0[1-9]|1[0-2])$/
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/

const decoder = new TextDecoder('utf-8', { fatal: true })

function isWholeNonNeg(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function parsePack(item) {
  if (!hasExactKeys(item, ['id', 'title', 'kind'])) throw Error('invalid-pack')
  if (typeof item.id !== 'string' || !PACK_ID.test(item.id)) throw Error('invalid-pack')
  if (typeof item.title !== 'string' || item.title.length === 0 || item.title.length > 64 || CONTROL_CHARS.test(item.title)) {
    throw Error('invalid-pack')
  }
  if (typeof item.kind !== 'string' || !PACK_KINDS.includes(item.kind)) throw Error('invalid-pack')
  return { id: item.id, title: item.title, kind: item.kind }
}

function parsePlayer(item) {
  if (!hasExactKeys(item, ['id', 'avatar', 'name', 'score', 'isHost', 'connected', 'away'])) {
    throw Error('invalid-player')
  }
  if (typeof item.id !== 'string' || !PLAYER_ID.test(item.id)) throw Error('invalid-player')
  if (typeof item.avatar !== 'string' || !AVATAR_ID.test(item.avatar)) throw Error('invalid-player')
  if (typeof item.name !== 'string' || item.name.length > 64 || CONTROL_CHARS.test(item.name)) {
    throw Error('invalid-player')
  }
  if (!isWholeNonNeg(item.score)) throw Error('invalid-player')
  if (typeof item.isHost !== 'boolean' || typeof item.connected !== 'boolean' || typeof item.away !== 'boolean') {
    throw Error('invalid-player')
  }
  return {
    id: item.id,
    avatar: item.avatar,
    name: item.name,
    score: item.score,
    isHost: item.isHost,
    connected: item.connected,
    away: item.away
  }
}

function parseRoom(room) {
  if (room === null) return null
  if (!hasExactKeys(room, ['status', 'game', 'stage', 'needed', 'canSkip', 'turnPlayerId', 'players'])) {
    throw Error('invalid-room')
  }
  if (typeof room.status !== 'string' || !ROOM_STATUSES.includes(room.status)) throw Error('invalid-room')
  if (room.status === 'lobby') {
    if (room.game !== null && (typeof room.game !== 'string' || !GAME_KINDS.includes(room.game))) {
      throw Error('invalid-room')
    }
  } else if (typeof room.game !== 'string' || !GAME_KINDS.includes(room.game)) {
    throw Error('invalid-room')
  }
  if (!isWholeNonNeg(room.stage)) throw Error('invalid-room')
  if (!Number.isSafeInteger(room.needed) || room.needed < 1 || room.needed > MAX_PLAYERS) throw Error('invalid-room')
  if (typeof room.canSkip !== 'boolean') throw Error('invalid-room')
  if (room.turnPlayerId !== null && (typeof room.turnPlayerId !== 'string' || !PLAYER_ID.test(room.turnPlayerId))) {
    throw Error('invalid-room')
  }
  if (!Array.isArray(room.players) || room.players.length > MAX_PLAYERS) throw Error('invalid-room')
  const seen = new Set()
  const players = []
  for (const rawPlayer of room.players) {
    const player = parsePlayer(rawPlayer)
    if (seen.has(player.id)) throw Error('invalid-room')
    seen.add(player.id)
    players.push(player)
  }
  return {
    status: room.status,
    game: room.game,
    stage: room.stage,
    needed: room.needed,
    canSkip: room.canSkip,
    turnPlayerId: room.turnPlayerId,
    players
  }
}

export function parseGameState(value) {
  if (!hasExactKeys(value, ['v', 'settings', 'packs', 'room'])) throw Error('invalid-game-state')
  if (value.v !== 1) throw Error('invalid-game-state')
  if (!Array.isArray(value.packs) || value.packs.length < 1 || value.packs.length > MAX_PACKS) {
    throw Error('invalid-packs')
  }
  const packIds = new Set()
  const packs = []
  for (const rawPack of value.packs) {
    const pack = parsePack(rawPack)
    if (packIds.has(pack.id)) throw Error('invalid-packs')
    packIds.add(pack.id)
    packs.push(pack)
  }
  const settings = value.settings
  if (!hasExactKeys(settings, GAME_SETTING_KEYS)) throw Error('invalid-settings')
  if (typeof settings.game !== 'string' || !GAME_KINDS.includes(settings.game)) throw Error('invalid-settings')
  if (typeof settings.pack !== 'string' || !packIds.has(settings.pack)) throw Error('invalid-settings')
  if (typeof settings.matchLength !== 'string' || !MATCH_LENGTHS.includes(settings.matchLength)) {
    throw Error('invalid-settings')
  }
  if (typeof settings.drawLength !== 'string' || !DRAW_LENGTHS.includes(settings.drawLength)) {
    throw Error('invalid-settings')
  }
  if (typeof settings.time !== 'string' || !GAME_TIMES.includes(settings.time)) throw Error('invalid-settings')
  const room = parseRoom(value.room)
  return {
    v: 1,
    settings: {
      game: settings.game,
      pack: settings.pack,
      matchLength: settings.matchLength,
      drawLength: settings.drawLength,
      time: settings.time
    },
    packs,
    room
  }
}

export function parseGameRefusal(value) {
  if (!hasExactKeys(value, ['error'])) throw Error('invalid-refusal')
  if (typeof value.error !== 'string' || !GAME_REFUSALS.includes(value.error)) throw Error('invalid-refusal')
  return { error: value.error }
}

function cloneState(state) {
  return {
    v: state.v,
    settings: { ...state.settings },
    packs: state.packs.map(pack => ({ ...pack })),
    room: state.room
      ? { ...state.room, players: state.room.players.map(player => ({ ...player })) }
      : null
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

export function buildGuestUrl(gamesHost) {
  if (typeof gamesHost !== 'string' || !HOST_NAME.test(gamesHost)) return null
  try {
    const url = new URL(`https://${gamesHost}:8756/`)
    if (url.hostname !== gamesHost) return null
    return url.href
  } catch {
    return null
  }
}

export function createGamesClient(config = {}, {
  now = Date.now,
  report = () => {},
  commandTimeoutMs = COMMAND_TIMEOUT_MS,
  pollMs = STATE_POLL_MS,
  watchTtlMs = WATCH_TTL_MS,
  maxConnections = MAX_CONNECTIONS,
  beforeConnect
} = {}) {
  const { gamesHost, gamesDir, gamesUid, gamesGid } = config
  const guestUrl = buildGuestUrl(gamesHost)
  const configured = Boolean(
    guestUrl &&
    typeof gamesDir === 'string' && isAbsolute(gamesDir) &&
    Number.isInteger(gamesUid) && gamesUid >= 0 &&
    (gamesGid === undefined || (Number.isInteger(gamesGid) && gamesGid >= 0))
  )
  const sockPath = configured ? join(gamesDir, 'control.sock') : null
  const clock = now === Date.now ? () => Math.trunc(performance.now()) : now

  const openRequests = new Set()
  let activeConnections = 0
  let activeState = 0
  let actionGen = 0
  let cache = null
  let inFlightState = null
  let lastWatchedAt = -Infinity
  let pollTimer = null
  let closed = false
  let reportedUnavailable = false

  function verifySocket() {
    if (!configured) throw Error('games-not-configured')
    const dirInfo = lstatSync(gamesDir)
    if (realpathSync(gamesDir) !== resolve(gamesDir) || !dirInfo.isDirectory() ||
        (dirInfo.mode & 0o7777) !== SHARED_DIR_MODE || dirInfo.uid !== gamesUid ||
        (gamesGid !== undefined && dirInfo.gid !== gamesGid)) {
      throw Error('invalid-games-directory')
    }
    const sockInfo = lstatSync(sockPath)
    if (!sockInfo.isSocket() || sockInfo.uid !== gamesUid ||
        (gamesGid !== undefined && sockInfo.gid !== gamesGid) ||
        (sockInfo.mode & 0o7777) !== SOCKET_MODE) {
      throw Error('invalid-games-socket')
    }
  }

  async function callSocket(method, path, payload, { timeoutMs = commandTimeoutMs, signal, recheck, lane = 'action' } = {}) {
    if (closed || !configured) throw new ControlError(503, 'games-unavailable')
    if (signal?.aborted) throw signal.reason
    const body = payload === undefined ? null : JSON.stringify(payload)
    if (body !== null && Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) {
      throw new ControlError(400, 'invalid-request')
    }
    try {
      verifySocket()
    } catch {
      throw new ControlError(503, 'games-unavailable')
    }
    if (beforeConnect) {
      await waitWithSignal(Promise.resolve(beforeConnect(path)), signal)
      if (closed) throw new ControlError(503, 'games-unavailable')
      try {
        verifySocket()
      } catch {
        throw new ControlError(503, 'games-unavailable')
      }
    }
    recheck?.()
    if (lane === 'state') {
      if (activeState >= 1 || activeConnections >= maxConnections) {
        throw new ControlError(503, 'games-unavailable')
      }
      activeState += 1
    } else {
      const reservedForState = activeState === 0 ? 1 : 0
      if (activeConnections >= maxConnections - reservedForState) {
        throw new ControlError(503, 'games-unavailable')
      }
    }
    activeConnections += 1

    let req
    let timer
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
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (req) {
        openRequests.delete(req)
        req.destroy()
      }
      activeConnections -= 1
      if (lane === 'state') activeState -= 1
      if (error) rejectPromise(error)
      else resolvePromise(value)
    }

    try {
      const reqHeaders = {
        Host: 'localhost',
        Connection: 'close',
        Accept: 'application/json',
        ...(body !== null && {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body, 'utf8')
        })
      }
      req = httpRequest({
        socketPath: sockPath,
        method,
        path,
        agent: false,
        maxHeaderSize: MAX_HEADER_BYTES,
        headers: reqHeaders
      })
      openRequests.add(req)
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => finish(new ControlError(503, 'games-unavailable')), timeoutMs)

      req.on('response', res => {
        if (done) {
          res.resume()
          return
        }
        const status = res.statusCode
        const contentType = res.headers['content-type'] ?? ''
        const declaredLength = res.headers['content-length']
        if ((status !== 200 && status !== 409) || !JSON_CONTENT_TYPE.test(contentType) ||
            (declaredLength !== undefined && Number(declaredLength) > MAX_RESPONSE_BYTES)) {
          res.resume()
          finish(new ControlError(503, 'games-unavailable'))
          return
        }
        const chunks = []
        let receivedBytes = 0
        res.on('data', chunk => {
          if (done) return
          receivedBytes += chunk.length
          if (receivedBytes > MAX_RESPONSE_BYTES) {
            finish(new ControlError(503, 'games-unavailable'))
            return
          }
          chunks.push(chunk)
        })
        res.once('end', () => {
          if (done) return
          if (!res.complete) {
            finish(new ControlError(503, 'games-unavailable'))
            return
          }
          try {
            const text = decoder.decode(Buffer.concat(chunks))
            const parsed = JSON.parse(text)
            if (status === 409) {
              const refusal = parseGameRefusal(parsed)
              finish(new ControlError(409, refusal.error))
              return
            }
            finish(null, parseGameState(parsed))
          } catch {
            finish(new ControlError(503, 'games-unavailable'))
          }
        })
        res.once('error', () => finish(new ControlError(503, 'games-unavailable')))
        res.once('aborted', () => finish(new ControlError(503, 'games-unavailable')))
      })
      req.once('error', () => finish(new ControlError(503, 'games-unavailable')))
      req.once('close', () => {
        if (!done) finish(new ControlError(503, 'games-unavailable'))
      })
      if (body !== null) req.end(body, 'utf8')
      else req.end()
    } catch {
      finish(new ControlError(503, 'games-unavailable'))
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
        const state = await callSocket('GET', '/state', undefined, {
          timeoutMs: commandTimeoutMs,
          lane: 'state'
        })
        if (!closed && startedGen === actionGen) {
          cache = { state, fetchedAt: startedAt, gen: startedGen }
          reportedUnavailable = false
        }
        return cache
      } catch {
        if (!closed && !reportedUnavailable) {
          reportedUnavailable = true
          report('controlGamesUnavailable')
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

  async function mutateSocket(path, payload, { signal, recheck } = {}) {
    actionGen += 1
    const startedAt = clock()
    try {
      const state = await callSocket('POST', path, payload, {
        timeoutMs: commandTimeoutMs,
        signal,
        recheck,
        lane: 'action'
      })
      actionGen += 1
      if (!closed) {
        cache = { state, fetchedAt: startedAt, gen: actionGen }
        reportedUnavailable = false
      }
      return cloneState(state)
    } catch (error) {
      actionGen += 1
      throw error
    }
  }

  return {
    configured,
    guestUrl,
    prepareSet(data) {
      if (!hasExactKeys(data, ['key', 'value']) || typeof data.key !== 'string' || typeof data.value !== 'string') {
        throw new ControlError(400, 'invalid-setting')
      }
      const { key, value } = data
      const valid =
        (key === 'game' && GAME_KINDS.includes(value)) ||
        (key === 'matchLength' && MATCH_LENGTHS.includes(value)) ||
        (key === 'drawLength' && DRAW_LENGTHS.includes(value)) ||
        (key === 'time' && GAME_TIMES.includes(value)) ||
        (key === 'pack' && PACK_ID.test(value))
      if (!valid) throw new ControlError(400, 'invalid-setting')
      return { key, value }
    },
    prepareStage(data) {
      if (!hasExactKeys(data, ['stage']) || !isWholeNonNeg(data.stage)) {
        throw new ControlError(400, 'invalid-stage')
      }
      return { stage: data.stage }
    },
    prepareRemove(data) {
      if (!hasExactKeys(data, ['playerId', 'stage']) ||
          typeof data.playerId !== 'string' || !PLAYER_ID.test(data.playerId) ||
          !isWholeNonNeg(data.stage)) {
        throw new ControlError(400, 'invalid-request')
      }
      return { playerId: data.playerId, stage: data.stage }
    },
    async readState({ signal, recheck } = {}) {
      lastWatchedAt = clock()
      if (!configured || closed) return { configured, available: false, state: null, guestUrl }
      schedulePoll()
      if (!cache || cache.gen < actionGen || clock() - cache.fetchedAt >= pollMs) {
        recheck?.()
        await waitWithSignal(refreshState(), signal)
      }
      if (!cache) return { configured: true, available: false, state: null, guestUrl }
      const stateAge = Math.max(0, clock() - cache.fetchedAt)
      if (stateAge > STATE_MAX_AGE_MS) return { configured: true, available: false, state: null, guestUrl }
      return {
        configured: true,
        available: true,
        stateAge,
        state: cloneState(cache.state),
        guestUrl
      }
    },
    set(key, value, options) {
      return mutateSocket('/set', { key, value }, options)
    },
    start(stage, options) {
      return mutateSocket('/start', { stage }, options)
    },
    skip(stage, options) {
      return mutateSocket('/skip', { stage }, options)
    },
    remove(playerId, stage, options) {
      return mutateSocket('/remove', { playerId, stage }, options)
    },
    end(stage, options) {
      return mutateSocket('/end', { stage }, options)
    },
    async close() {
      closed = true
      clearTimeout(pollTimer)
      pollTimer = null
      for (const req of openRequests) req.destroy()
      openRequests.clear()
    }
  }
}
