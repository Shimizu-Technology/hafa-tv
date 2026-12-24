// Pure room state machine and viewer projections for Hafa TV phone games.
//
// No network, files, timers, pages or TV code; the caller passes `now` (monotonic ms)
// and `random` (returning [0, 1)) into every step. Never reads the system clock.
//
// ---------------------------------------------------------------------------
// INTERFACE SUMMARY
// ---------------------------------------------------------------------------
//
// Construction:
//   createRoom({ now, random, packs, avatars?, settings? }) -> room object:
//     - getState()                     -> current immutable room state
//     - dispatch(command, now, random) -> { ok, status, code?, message?, details?, reply?, state, events }
//     - tick(now, random)              -> shorthand for dispatch({ type: 'tick' }, now, random)
//     - view(viewer, now)              -> viewer-scoped projection (same as viewFor(state, viewer, now))
//     - nextDeadline()                 -> timestamp (ms) of next scheduled transition, or null
//
//   Pure functions (also exported for stateless callers):
//     createRoomState({ now, random, packs, avatars?, settings? }) -> state
//     stepRoom(state, command, now, random)                        -> { ok, status, ..., state, events }
//     nextDeadline(state)                                          -> number | null
//     viewFor(state, viewer, now)                                  -> plain JSON-safe view object
//     defaultSettings(packs)                                       -> default settings object
//     validateSettingChange(packs, key, value)                     -> { ok } | { ok: false, code }
//     validateSettings(packs, rawSettings)                         -> { ok, settings } | { ok: false, code, message }
//
// Settings (only these keys and values exist):
//   - game:        'match' (default) | 'draw'
//   - pack:        kids' pack id (default) | any loaded pack id (Picture Match-Up only)
//   - matchLength: 'normal' (8, default) | 'short' (5) | 'long' (12)
//   - drawLength:  'once' (default, <= 8 turns) | 'twice' (<= 16 turns)
//   - time:        'normal' (default) | 'relaxed' (45 s kids / 30 s words / 90 s draw guess)
//
// Commands (strictly validated; unknown/client-smuggled fields like points/time return 400):
//   - { type: 'tick' }
//   - { type: 'room-info', code }
//   - { type: 'join', code, tokenHash, avatar, connectionId? }
//   - { type: 'connect', tokenHash, connectionId? }
//   - { type: 'disconnect', tokenHash, connectionId? }
//   - { type: 'set-name', tokenHash, name }
//   - { type: 'start-game', tokenHash, game: 'match' | 'draw', packId, stage }
//   - { type: 'answer', tokenHash, stage, choice: 0..3 }
//   - { type: 'draw-batch', tokenHash, stage, seq, ops }
//   - { type: 'draw-clear', tokenHash, stage }
//   - { type: 'skip-drawing', tokenHash, stage }
//   - { type: 'remove-player', tokenHash, targetPlayerId, stage? }
//   - { type: 'leave', tokenHash }
//   - { type: 'remote-key', key }      ('end-game' closes room; others reset 15-min idle timer)
//   - { type: 'close', reason }        (first cause wins; later closes do nothing)
//   Only games/live/ sends this one, when a live round's world is over or broke:
//   - { type: 'world', stage, outcome } or { type: 'world', stage, error }
//   Operator commands (no tokenHash; created only by signed TV screen or control socket):
//   - { type: 'set-up', key, value }
//   - { type: 'operator-start', stage }
//   - { type: 'operator-skip', stage }
//   - { type: 'operator-remove', targetPlayerId, stage }
//
// Events emitted in result.events (never contain unrevealed answers or player choices):
//   - { type: 'player-joined', playerId, avatar, isHost, lateJoiner }
//   - { type: 'player-connected', playerId }
//   - { type: 'tab-replaced', playerId, previousConnectionId, connectionId }
//   - { type: 'player-disconnected', playerId }
//   - { type: 'player-away', playerId }
//   - { type: 'player-name-changed', playerId, name }
//   - { type: 'player-left', playerId }
//   - { type: 'player-removed', playerId }
//   - { type: 'host-changed', hostId, reason }
//   - { type: 'set-up-changed' }
//   - { type: 'stage-changed', status, game, stage, stageNumber }
//   - { type: 'player-answered', playerId, stageNumber, finished }
//   - { type: 'draw-batch', stageNumber, seq, ops, pointCount, lineCount, full }  (TV only)
//   - { type: 'draw-cleared', stageNumber, revision }                             (TV only)
//   - { type: 'turn-skipped', stageNumber, reason }
//   - { type: 'game-ended', stageNumber, reason, message }
//   - { type: 'over', reason }
//
// Views (viewFor(state, viewer, now)):
//   viewer = { role: 'tv' } | { role: 'player', tokenHash } | { role: 'player', playerId }
//   - TV view includes `setup: { settings, packs, needed }` in every non-closed state.
//   - Joined player view includes `setup: { game, packKind, needed }` in every non-closed state.
//   - All timestamps are converted to `timeLeftMs` / `drawTimeLeftMs` (never raw `*At` fields).
//   - No phone ever receives another player's answer, `tokenHash`, `drawing` lines, or the
//     right answer (`answerIndex`, `promptKey`) before `reveal` (only the drawer sees `prompt`).
//   - In word packs, guesser phones receive only `{ index, word }` choices (never picture keys).
//
// Rules settled explicitly:
//   - Away (10 s) and host handover (30 s) are both measured from `disconnectedAt` (stream close).
//   - Drawing commands (`draw-batch`, `draw-clear`, `skip-drawing`, `operator-skip`) in `draw-guess`
//     also accept the same turn's `draw-watch` stage number so actions crossing the 5 s mark are not dropped.
//   - `start-game` from the crown uses `matchLength`, `drawLength`, and `time` from `settings`, and updates
//     `settings.game` and `settings.pack` to match.
//   - Not included in this rules layer: hiding a single name, freeing away seats after 5 min.

import {
  DEFAULT_AVATARS,
  generateRoomCode,
  normalizeRoomCode,
  validateAvatars,
  validateName,
  validatePacks,
} from './packs.mjs'
import { computeStandings } from './scoring.mjs'
import { createGames } from './registry.mjs'
import { endGameToResults, newStage } from './stages.mjs'

export const MAX_SEATS = 8
export const ROOM_FULL_MESSAGE = 'This game is full. 8 can play.'
export const AWAY_MS = 10_000
export const HOST_HANDOVER_MS = 30_000
export const ROOM_IDLE_MS = 15 * 60 * 1000

export const SETTING_KEYS = Object.freeze(['game', 'pack', 'matchLength', 'drawLength', 'time'])
export const SETTING_VALUES = Object.freeze({
  game: Object.freeze(['match', 'draw']),
  matchLength: Object.freeze(['normal', 'short', 'long']),
  drawLength: Object.freeze(['once', 'twice']),
  time: Object.freeze(['normal', 'relaxed']),
})

const SETTING_KEY_SET = new Set(SETTING_KEYS)
const SETTING_VALUE_SETS = new Map([
  ['game', new Set(SETTING_VALUES.game)],
  ['matchLength', new Set(SETTING_VALUES.matchLength)],
  ['drawLength', new Set(SETTING_VALUES.drawLength)],
  ['time', new Set(SETTING_VALUES.time)],
])

function toPacksMap(packs) {
  if (packs instanceof Map) return packs
  if (Array.isArray(packs)) {
    const map = new Map()
    for (const pack of packs) {
      if (pack && typeof pack.id === 'string') map.set(pack.id, pack)
    }
    return map
  }
  return new Map()
}

export function defaultKidsPack(packs) {
  const map = toPacksMap(packs)
  for (const pack of map.values()) {
    if (pack.kind === 'kids') return pack
  }
  return map.values().next().value ?? null
}

export function defaultSettings(packs) {
  const kids = defaultKidsPack(packs)
  if (!kids) {
    throw new Error('At least one pack is required for default settings')
  }
  return {
    game: 'match',
    pack: kids.id,
    matchLength: 'normal',
    drawLength: 'once',
    time: 'normal',
  }
}

export function validateSettingChange(packs, key, value) {
  if (typeof key !== 'string' || typeof value !== 'string') {
    return { ok: false, code: 'unknown-setting' }
  }
  if (!SETTING_KEY_SET.has(key)) {
    return { ok: false, code: 'unknown-setting' }
  }
  if (key === 'pack') {
    const map = toPacksMap(packs)
    return map.has(value) ? { ok: true } : { ok: false, code: 'unknown-setting' }
  }
  const allowed = SETTING_VALUE_SETS.get(key)
  return allowed && allowed.has(value) ? { ok: true } : { ok: false, code: 'unknown-setting' }
}

export function validateSettings(packs, rawSettings) {
  const map = toPacksMap(packs)
  const base = defaultSettings(map)
  if (rawSettings === undefined) {
    return { ok: true, settings: base }
  }
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return { ok: false, code: 'invalid-settings', message: 'Settings must be an object' }
  }
  const next = { ...base }
  for (const key of Object.keys(rawSettings)) {
    const value = rawSettings[key]
    const check = validateSettingChange(map, key, value)
    if (!check.ok) {
      return { ok: false, code: 'unknown-setting', message: `Invalid setting "${key}"` }
    }
    next[key] = value
  }
  return { ok: true, settings: next }
}

export function effectivePackForSetup(packs, settings) {
  const map = toPacksMap(packs)
  if (settings.game === 'match') {
    return map.get(settings.pack) ?? defaultKidsPack(map)
  }
  return defaultKidsPack(map) ?? map.get(settings.pack)
}

export function neededPlayersForGame(game, games = createGames()) {
  return games.get(game).min
}

const defaultOptions = manifest => Object.fromEntries(manifest.options.map(row => [row.key, row.value]))

const COMMAND_KEYS = {
  'tick': new Set(['type']),
  'room-info': new Set(['type', 'code']),
  'join': new Set(['type', 'code', 'tokenHash', 'avatar', 'connectionId', 'little']),
  'connect': new Set(['type', 'tokenHash', 'connectionId']),
  'disconnect': new Set(['type', 'tokenHash', 'connectionId']),
  'set-name': new Set(['type', 'tokenHash', 'name']),
  'set-little': new Set(['type', 'tokenHash', 'targetPlayerId', 'little']),
  'act': new Set(['type', 'tokenHash', 'stage', 'action', 'fields']),
  'skip': new Set(['type', 'tokenHash', 'stage']),
  'start-game': new Set(['type', 'tokenHash', 'game', 'packId', 'stage']),
  'answer': new Set(['type', 'tokenHash', 'stage', 'choice']),
  'draw-batch': new Set(['type', 'tokenHash', 'stage', 'seq', 'ops']),
  'draw-clear': new Set(['type', 'tokenHash', 'stage']),
  'skip-drawing': new Set(['type', 'tokenHash', 'stage']),
  'remove-player': new Set(['type', 'tokenHash', 'targetPlayerId', 'stage']),
  'leave': new Set(['type', 'tokenHash']),
  'remote-key': new Set(['type', 'key']),
  'close': new Set(['type', 'reason']),
  'set-up': new Set(['type', 'key', 'value']),
  'world': new Set(['type', 'stage', 'outcome', 'error']),
  'operator-start': new Set(['type', 'stage']),
  'operator-skip': new Set(['type', 'stage']),
  'operator-remove': new Set(['type', 'targetPlayerId', 'stage']),
}

// Only the older game being played knows what these do. New games use `act`.
const GAME_COMMANDS = new Set(['answer', 'draw-batch', 'draw-clear'])

function assertNow(now, minNow = -Infinity) {
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new TypeError('now must be a finite number')
  }
  if (now < minNow) {
    throw new RangeError(`now (${now}) cannot move backwards before ${minNow}`)
  }
}

function isTokenHash(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function currentStageName(state) {
  if (state.status === 'playing' && state.game) return state.game.stage
  return state.status
}

function packSummaries(packs) {
  return [...packs.values()].map(pack => ({
    id: pack.id,
    title: pack.title,
    kind: pack.kind,
  }))
}

function publicPlayers(players, hostId) {
  return players.map(p => ({
    id: p.id,
    avatar: p.avatar,
    name: p.name,
    score: p.score,
    isHost: p.id === hostId,
    connected: p.connected,
    away: p.away,
  }))
}

function longestJoinedConnected(players) {
  let best = null
  for (const p of players) {
    if (!p.connected) continue
    if (!best || p.joinedOrder < best.joinedOrder) best = p
  }
  return best
}

function closeState(state, reason, events) {
  if (state.status === 'closed') return state
  const closeReason = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : 'closed'
  events.push({ type: 'over', reason: closeReason })
  return {
    ...state,
    status: 'closed',
    closeReason,
    stageNumber: state.stageNumber + 1,
    players: [],
    removedTokenHashes: new Set(),
    hostId: null,
    game: null,
    lastResult: null,
  }
}

function currentResultsStandings(state) {
  if (!state.lastResult) return []
  if (state.lastResult.standings) {
    return state.lastResult.standings.map(entry => {
      const seat = state.players.find(p => p.id === entry.id)
      return { ...entry, name: seat ? seat.name : entry.name, isHost: entry.id === state.hostId }
    })
  }
  const participantSet = new Set(state.lastResult.participantIds)
  const remaining = state.players.filter(p => participantSet.has(p.id))
  return computeStandings(remaining, state.hostId)
}

// Every game with whether it can start now, and if not, what is missing. Photos come later.
export function gameList({ games, packs, players }) {
  const connected = players.filter(p => p.connected).length
  const missing = { photos: true, words: ![...packs.values()].some(pack => pack.kind === 'words') }
  return [...games.values()].map(({ id, title, group, min, needs = [] }) => {
    const why = needs.find(need => missing[need]) ?? (connected < min ? 'players' : null)
    return { id, title, group, min, max: MAX_SEATS, ok: why === null, why }
  })
}

const resultsMoment = ({ lastResult }) =>
  (lastResult.standings ? { title: lastResult.title, moment: lastResult.moment } : {})

function checkUnexpectedField(command) {
  if (typeof command.type !== 'string' || !Object.hasOwn(COMMAND_KEYS, command.type)) {
    return { unknownType: true }
  }
  const allowed = COMMAND_KEYS[command.type]
  for (const key of Object.keys(command)) {
    if (!allowed.has(key)) return { unexpectedField: key }
  }
  return null
}

// The game being played, and the one that goes with a game id.
const playing = state => (state.status === 'playing' && state.game ? state.games.get(state.game.kind) : null)

function checkStage(state, stage, { mismatchCode = 'stale-stage', command = null } = {}) {
  if (!Number.isInteger(stage)) {
    return {
      ok: false,
      status: 409,
      code: mismatchCode,
      details: { expectedStage: state.stageNumber, stage: currentStageName(state) },
    }
  }
  if (stage === state.stageNumber) return { ok: true }
  if (command !== null && playing(state)?.alsoStage?.(state.game, stage, command)) return { ok: true }
  return {
    ok: false,
    status: 409,
    code: mismatchCode,
    details: { expectedStage: state.stageNumber, stage: currentStageName(state) },
  }
}

export function nextDeadline(state) {
  if (!state || state.status === 'closed') return null
  let earliest = state.lastActivityAt + ROOM_IDLE_MS

  for (const p of state.players) {
    if (!p.connected && !p.away && p.disconnectedAt !== null) {
      const awayAt = p.disconnectedAt + AWAY_MS
      if (awayAt < earliest) earliest = awayAt
    }
  }

  if (state.hostId !== null) {
    const host = state.players.find(p => p.id === state.hostId)
    if (host && !host.connected && host.disconnectedAt !== null) {
      const handoverAt = host.disconnectedAt + HOST_HANDOVER_MS
      if (handoverAt < earliest) earliest = handoverAt
    }
  }

  const gameDeadline = playing(state)?.deadline(state.game) ?? null
  if (gameDeadline !== null && gameDeadline < earliest) earliest = gameDeadline

  return earliest
}

function advanceSingleDeadline(state, now, random, events) {
  let cur = { ...state, lastNow: now }

  // 1. 15-minute room idle timeout closes the room from any state.
  if (now >= cur.lastActivityAt + ROOM_IDLE_MS) {
    return closeState(cur, 'idle-timeout', events)
  }

  // 2. Mark disconnected players as `away` after 10 s.
  const wentAway = []
  const nextPlayers = cur.players.map(p => {
    if (!p.connected && !p.away && p.disconnectedAt !== null && now >= p.disconnectedAt + AWAY_MS) {
      const player = { ...p, away: true, awayAt: now }
      wentAway.push(player)
      events.push({ type: 'player-away', playerId: p.id })
      return player
    }
    return p
  })
  if (wentAway.length > 0) {
    cur = { ...cur, players: nextPlayers }
  }

  // 3. Host handover after 30 s disconnected.
  if (cur.hostId !== null) {
    const host = cur.players.find(p => p.id === cur.hostId)
    if (host && !host.connected && host.disconnectedAt !== null && now >= host.disconnectedAt + HOST_HANDOVER_MS) {
      const candidate = longestJoinedConnected(cur.players)
      const nextHostId = candidate ? candidate.id : null
      if (nextHostId !== cur.hostId) {
        cur = { ...cur, hostId: nextHostId }
        events.push({ type: 'host-changed', hostId: nextHostId, reason: 'away' })
      }
    }
  }

  // 4. The game's own next step, because of the time or because someone went away.
  return playing(cur)?.advance(cur, now, random, events, wentAway) ?? cur
}

function advanceTime(state, targetNow, random, events) {
  let cur = state
  if (cur.status === 'closed') return cur
  let guard = 0
  while (cur.status !== 'closed') {
    const due = nextDeadline(cur)
    if (due === null || due > targetNow) break
    if (++guard > 1000) {
      throw new Error('Room timer loop exceeded safety guard')
    }
    cur = advanceSingleDeadline(cur, due, random, events)
  }
  if (cur.status !== 'closed' && targetNow > cur.lastNow) {
    cur = { ...cur, lastNow: targetNow }
  }
  return cur
}

function handlePlayerDeparture(state, departingPlayer, wasRemoved, now, random, events) {
  let cur = state
  const remainingPlayers = cur.players.filter(p => p.id !== departingPlayer.id)
  const removedTokenHashes = wasRemoved
    ? new Set([...cur.removedTokenHashes, departingPlayer.tokenHash])
    : cur.removedTokenHashes

  let hostId = cur.hostId
  if (hostId === departingPlayer.id) {
    const nextHost = longestJoinedConnected(remainingPlayers)
    hostId = nextHost ? nextHost.id : null
    events.push({
      type: 'host-changed',
      hostId,
      reason: wasRemoved ? 'removed' : 'left',
    })
  }

  cur = {
    ...cur,
    players: remainingPlayers,
    removedTokenHashes,
    hostId,
    lastActivityAt: now,
  }

  // Removing someone is how a rude name goes away, so it goes from fixed standings too.
  if (wasRemoved && cur.lastResult?.standings) {
    const standings = cur.lastResult.standings.filter(entry => entry.id !== departingPlayer.id)
    cur = { ...cur, lastResult: { ...cur.lastResult, standings } }
  }

  if (cur.status !== 'playing' || !cur.game) {
    return cur
  }

  // End the game at once when everyone leaves.
  if (remainingPlayers.length === 0) {
    return playing(cur).end?.(cur, 'everyone-left', null, events) ?? endGameToResults(cur, 'everyone-left', null, events)
  }

  return playing(cur).seat(cur, departingPlayer, wasRemoved ? 'removed' : 'left', now, random, events)
}

function removePlayer(state, target, now, random, events) {
  events.push({ type: 'player-removed', playerId: target.id })
  return {
    ok: true,
    status: 200,
    reply: { removedPlayerId: target.id },
    state: handlePlayerDeparture(state, target, true, now, random, events),
    events,
  }
}

function connectedAndNeeded(state, gameId) {
  return { connected: state.players.filter(p => p.connected).length, needed: state.games.get(gameId).min }
}

function startGame(state, gameId, pack, now, random, events) {
  const game = state.games.get(gameId)
  const options = game.manifest ? defaultOptions(game.manifest) : { ...state.settings, pack: pack.id }
  const players = state.players.map(p => ({ ...p, score: 0 }))
  const next = game.start({ ...state, players, lastResult: null, lastActivityAt: now }, options, now, random, events)
  return {
    ok: true,
    status: 200,
    reply: {
      game: gameId,
      ...(game.manifest ? {} : { packId: pack.id }),
      stage: currentStageName(next),
      stageNumber: next.stageNumber,
    },
    state: next,
    events,
  }
}

function skipRound(state, by, notNowCode, now, random, events) {
  const game = playing(state)
  if (!game?.canSkip?.(state, now, by)) return { ok: false, status: 409, code: notNowCode, state, events }
  const next = { ...game.skip(state, now, random, by, events), lastActivityAt: now }
  return { ok: true, status: 200, reply: { skipped: true, stageNumber: next.stageNumber }, state: next, events }
}

export function createRoomState({ now, random, packs: rawPacks, avatars = DEFAULT_AVATARS, settings: rawSettings, modules = [] }) {
  assertNow(now)
  const packsResult = validatePacks(rawPacks)
  if (!packsResult.ok) {
    throw new Error(`Invalid packs: ${packsResult.code} (${packsResult.message})`)
  }
  const avatarsResult = validateAvatars(avatars)
  if (!avatarsResult.ok) {
    throw new Error(`Invalid avatars: ${avatarsResult.message}`)
  }
  const settingsResult = validateSettings(packsResult.packs, rawSettings)
  if (!settingsResult.ok) {
    throw new Error(`Invalid settings: ${settingsResult.code} (${settingsResult.message})`)
  }
  const code = generateRoomCode(random)
  return {
    code,
    status: 'lobby',
    closeReason: null,
    stageNumber: 1,
    createdAt: now,
    lastNow: now,
    lastActivityAt: now,
    avatars: avatarsResult.avatars,
    packs: packsResult.packs,
    games: createGames(modules),
    settings: settingsResult.settings,
    players: [],
    removedTokenHashes: new Set(),
    nextPlayerSeq: 1,
    nextConnectionSeq: 1,
    hostId: null,
    game: null,
    lastResult: null,
  }
}

export function stepRoom(state, command, now, random) {
  assertNow(now, state.lastNow)
  if (!command || typeof command !== 'object' || Array.isArray(command)) {
    return { ok: false, status: 400, code: 'invalid-command', state, events: [] }
  }

  const fieldCheck = checkUnexpectedField(command)
  if (fieldCheck?.unknownType) {
    return { ok: false, status: 400, code: 'unknown-command', state, events: [] }
  }
  if (fieldCheck?.unexpectedField) {
    return {
      ok: false,
      status: 400,
      code: 'unexpected-field',
      details: { field: fieldCheck.unexpectedField },
      state,
      events: [],
    }
  }

  // `close` works from any state; first cause wins and later closes do nothing.
  if (command.type === 'close') {
    if (state.status === 'closed') {
      return {
        ok: true,
        status: 200,
        reply: { closed: true, alreadyClosed: true, reason: state.closeReason },
        state,
        events: [],
      }
    }
    const events = []
    const closed = closeState({ ...state, lastNow: now }, command.reason, events)
    return {
      ok: true,
      status: 200,
      reply: { closed: true, alreadyClosed: false, reason: closed.closeReason },
      state: closed,
      events,
    }
  }

  if (state.status === 'closed') {
    return {
      ok: false,
      status: 410,
      code: 'room-closed',
      details: { reason: state.closeReason },
      state,
      events: [],
    }
  }

  // Always advance elapsed timers up to `now` before evaluating the command.
  const events = []
  let cur = advanceTime(state, now, random, events)

  if (cur.status === 'closed') {
    if (command.type === 'tick') {
      return { ok: true, status: 200, state: cur, events }
    }
    return {
      ok: false,
      status: 410,
      code: 'room-closed',
      details: { reason: cur.closeReason },
      state: cur,
      events,
    }
  }

  if (command.type === 'tick') {
    return { ok: true, status: 200, state: cur, events }
  }

  if (command.type === 'remote-key') {
    if (typeof command.key !== 'string' || command.key.trim() === '') {
      return { ok: false, status: 400, code: 'invalid-key', state: cur, events }
    }
    if (command.key === 'end-game') {
      const closed = closeState(cur, 'tv-end-game', events)
      return { ok: true, status: 200, reply: { closed: true, reason: closed.closeReason }, state: closed, events }
    }
    const updated = { ...cur, lastActivityAt: now }
    return { ok: true, status: 200, reply: { ok: true }, state: updated, events }
  }

  if (command.type === 'set-up') {
    if (typeof command.key !== 'string' || typeof command.value !== 'string') {
      return { ok: false, status: 400, code: 'invalid-setting', state: cur, events }
    }
    const check = validateSettingChange(cur.packs, command.key, command.value)
    if (!check.ok) {
      return { ok: false, status: 409, code: 'unknown-setting', state: cur, events }
    }
    const nextSettings = { ...cur.settings, [command.key]: command.value }
    events.push({ type: 'set-up-changed' })
    return {
      ok: true,
      status: 200,
      reply: { settings: { ...nextSettings } },
      state: { ...cur, settings: nextSettings, lastActivityAt: now },
      events,
    }
  }

  if (command.type === 'world') {
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) return { ...stageCheck, state: cur, events }
    const game = playing(cur)
    if (!game?.live) return { ok: false, status: 409, code: 'not-now', state: cur, events }
    if (command.error) throw command.error
    const next = game.worldOver(cur, command.outcome, now, random, events)
    return { ok: true, status: 200, state: { ...next, lastActivityAt: now }, events }
  }

  if (command.type === 'operator-start') {
    if (!Number.isInteger(command.stage)) {
      return { ok: false, status: 400, code: 'invalid-stage', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage, { mismatchCode: 'stage-changed' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    if (cur.status !== 'lobby' && cur.status !== 'results') {
      return { ok: false, status: 409, code: 'not-now', state: cur, events }
    }
    const pack = effectivePackForSetup(cur.packs, cur.settings)
    const { needed, connected } = connectedAndNeeded(cur, cur.settings.game)
    if (connected < needed) {
      return { ok: false, status: 409, code: 'needs-players', details: { needed, connected }, state: cur, events }
    }
    return startGame(cur, cur.settings.game, pack, now, random, events)
  }

  if (command.type === 'operator-skip') {
    if (!Number.isInteger(command.stage)) {
      return { ok: false, status: 400, code: 'invalid-stage', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage, { mismatchCode: 'stage-changed', command: 'skip' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    return skipRound(cur, 'owner', 'not-now', now, random, events)
  }

  if (command.type === 'operator-remove') {
    if (!Number.isInteger(command.stage)) {
      return { ok: false, status: 400, code: 'invalid-stage', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage, { mismatchCode: 'stage-changed' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    if (typeof command.targetPlayerId !== 'string' || command.targetPlayerId === '') {
      return { ok: false, status: 400, code: 'invalid-target', state: cur, events }
    }
    const target = cur.players.find(p => p.id === command.targetPlayerId)
    if (!target) {
      return { ok: false, status: 409, code: 'unknown-player', state: cur, events }
    }
    return removePlayer(cur, target, now, random, events)
  }

  if (command.type === 'room-info') {
    const code = normalizeRoomCode(command.code)
    if (!code || code !== cur.code) {
      return { ok: false, status: 404, code: 'wrong-code', state: cur, events }
    }
    const takenAvatars = cur.players.map(p => p.avatar)
    const full = cur.players.length >= MAX_SEATS
    return {
      ok: true,
      status: 200,
      reply: {
        code: cur.code,
        status: cur.status,
        avatars: [...cur.avatars],
        takenAvatars,
        full,
        seatsLeft: Math.max(0, MAX_SEATS - cur.players.length),
        ...(full ? { message: ROOM_FULL_MESSAGE } : {}),
      },
      state: cur,
      events,
    }
  }

  if (command.type === 'join') {
    const code = normalizeRoomCode(command.code)
    if (!code || code !== cur.code) {
      return { ok: false, status: 404, code: 'wrong-code', state: cur, events }
    }
    if (!isTokenHash(command.tokenHash)) {
      return { ok: false, status: 400, code: 'invalid-token', state: cur, events }
    }
    if (cur.removedTokenHashes.has(command.tokenHash)) {
      return { ok: false, status: 403, code: 'player-removed', state: cur, events }
    }

    // Safe to repeat with the same cookie (lost join reply).
    const existing = cur.players.find(p => p.tokenHash === command.tokenHash)
    if (existing) {
      const connectionId = typeof command.connectionId === 'string' && command.connectionId !== ''
        ? command.connectionId
        : existing.connectionId
      let nextHostId = cur.hostId
      const nextPlayers = cur.players.map(p => {
        if (p.id !== existing.id) return p
        return {
          ...p,
          connected: true,
          away: false,
          disconnectedAt: null,
          awayAt: null,
          connectionId,
        }
      })
      if (nextHostId === null) {
        nextHostId = existing.id
        events.push({ type: 'host-changed', hostId: existing.id, reason: 'returned' })
      }
      const nextState = {
        ...cur,
        players: nextPlayers,
        hostId: nextHostId,
        lastActivityAt: now,
      }
      return {
        ok: true,
        status: 200,
        reply: {
          playerId: existing.id,
          avatar: existing.avatar,
          isHost: existing.id === nextHostId,
          rejoined: true,
          connectionId,
        },
        state: nextState,
        events,
      }
    }

    if (command.little !== undefined && typeof command.little !== 'boolean') {
      return { ok: false, status: 400, code: 'invalid-little', state: cur, events }
    }
    if (cur.players.length >= MAX_SEATS) {
      return {
        ok: false,
        status: 409,
        code: 'room-full',
        message: ROOM_FULL_MESSAGE,
        state: cur,
        events,
      }
    }

    if (typeof command.avatar !== 'string' || !cur.avatars.includes(command.avatar)) {
      return { ok: false, status: 400, code: 'invalid-avatar', state: cur, events }
    }
    if (cur.players.some(p => p.avatar === command.avatar)) {
      return {
        ok: false,
        status: 409,
        code: 'avatar-taken',
        details: { takenAvatars: cur.players.map(p => p.avatar) },
        state: cur,
        events,
      }
    }

    const playerSeq = cur.nextPlayerSeq
    const playerId = `p${playerSeq}`
    const connectionId = typeof command.connectionId === 'string' && command.connectionId !== ''
      ? command.connectionId
      : `c${cur.nextConnectionSeq}`

    const newPlayer = {
      id: playerId,
      tokenHash: command.tokenHash,
      avatar: command.avatar,
      name: null,
      little: command.little === true,
      score: 0,
      joinedOrder: playerSeq,
      connected: true,
      away: false,
      disconnectedAt: null,
      awayAt: null,
      connectionId,
    }

    const becameHost = cur.hostId === null
    const nextHostId = becameHost ? playerId : cur.hostId
    const lateJoiner = cur.status === 'playing'

    events.push({
      type: 'player-joined',
      playerId,
      avatar: newPlayer.avatar,
      isHost: becameHost,
      lateJoiner,
    })
    if (becameHost) {
      events.push({ type: 'host-changed', hostId: playerId, reason: 'joined' })
    }

    const nextState = {
      ...cur,
      players: [...cur.players, newPlayer],
      nextPlayerSeq: playerSeq + 1,
      nextConnectionSeq: cur.nextConnectionSeq + 1,
      hostId: nextHostId,
      lastActivityAt: now,
    }

    return {
      ok: true,
      status: 200,
      reply: {
        playerId,
        avatar: newPlayer.avatar,
        isHost: becameHost,
        lateJoiner,
        rejoined: false,
        connectionId,
      },
      state: playing(nextState)?.seat(nextState, newPlayer, 'joined', now, random, events) ?? nextState,
      events,
    }
  }

  // All remaining commands require a valid player tokenHash.
  if (!isTokenHash(command.tokenHash)) {
    return { ok: false, status: 400, code: 'invalid-token', state: cur, events }
  }
  if (cur.removedTokenHashes.has(command.tokenHash)) {
    return { ok: false, status: 403, code: 'player-removed', state: cur, events }
  }
  const player = cur.players.find(p => p.tokenHash === command.tokenHash)
  if (!player) {
    return { ok: false, status: 404, code: 'unknown-player', state: cur, events }
  }

  if (command.type === 'connect') {
    const nextConnId = typeof command.connectionId === 'string' && command.connectionId !== ''
      ? command.connectionId
      : `c${cur.nextConnectionSeq}`

    const replacingActiveTab = player.connected && nextConnId !== player.connectionId
    if (replacingActiveTab) {
      events.push({
        type: 'tab-replaced',
        playerId: player.id,
        previousConnectionId: player.connectionId,
        connectionId: nextConnId,
      })
    }

    const nextPlayers = cur.players.map(p => {
      if (p.id !== player.id) return p
      return {
        ...p,
        connected: true,
        away: false,
        disconnectedAt: null,
        awayAt: null,
        connectionId: nextConnId,
      }
    })

    let nextHostId = cur.hostId
    if (nextHostId === null) {
      nextHostId = player.id
      events.push({ type: 'host-changed', hostId: player.id, reason: 'returned' })
    }

    if (!player.connected) {
      events.push({ type: 'player-connected', playerId: player.id })
    }

    const nextState = {
      ...cur,
      players: nextPlayers,
      hostId: nextHostId,
      nextConnectionSeq: cur.nextConnectionSeq + 1,
    }

    return {
      ok: true,
      status: 200,
      reply: {
        playerId: player.id,
        connectionId: nextConnId,
        replacedTab: replacingActiveTab,
        isHost: player.id === nextHostId,
      },
      state: (!player.connected && playing(nextState)?.seat(nextState, player, 'back', now, random, events)) || nextState,
      events,
    }
  }

  if (command.type === 'disconnect') {
    if (
      typeof command.connectionId === 'string' &&
      command.connectionId !== '' &&
      command.connectionId !== player.connectionId
    ) {
      return { ok: true, status: 200, reply: { ignored: true }, state: cur, events }
    }
    if (!player.connected) {
      return { ok: true, status: 200, reply: { alreadyDisconnected: true }, state: cur, events }
    }
    const nextPlayers = cur.players.map(p => {
      if (p.id !== player.id) return p
      return {
        ...p,
        connected: false,
        disconnectedAt: now,
      }
    })
    events.push({ type: 'player-disconnected', playerId: player.id })
    return {
      ok: true,
      status: 200,
      reply: { disconnected: true },
      state: { ...cur, players: nextPlayers },
      events,
    }
  }

  if (command.type === 'set-name') {
    const validated = validateName(command.name)
    if (!validated.ok) {
      return { ok: false, status: 400, code: validated.code, state: cur, events }
    }
    const nextPlayers = cur.players.map(p =>
      p.id === player.id ? { ...p, name: validated.name } : p,
    )
    events.push({ type: 'player-name-changed', playerId: player.id, name: validated.name })
    return {
      ok: true,
      status: 200,
      reply: { name: validated.name },
      state: { ...cur, players: nextPlayers, lastActivityAt: now },
      events,
    }
  }

  if (command.type === 'set-little') {
    if (player.id !== cur.hostId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    const { targetPlayerId, little } = command
    if (typeof little !== 'boolean') return { ok: false, status: 400, code: 'invalid-little', state: cur, events }
    if (!cur.players.some(p => p.id === targetPlayerId)) {
      return { ok: false, status: 404, code: 'player-not-found', state: cur, events }
    }
    const players = cur.players.map(p => (p.id === targetPlayerId ? { ...p, little } : p))
    return { ok: true, status: 200, reply: { little }, state: { ...cur, players, lastActivityAt: now }, events }
  }

  if (command.type === 'leave') {
    events.push({ type: 'player-left', playerId: player.id })
    const nextState = handlePlayerDeparture(cur, player, false, now, random, events)
    return { ok: true, status: 200, reply: { left: true }, state: nextState, events }
  }

  if (command.type === 'remove-player') {
    if (player.id !== cur.hostId) {
      return { ok: false, status: 403, code: 'not-host', state: cur, events }
    }
    if (command.stage !== undefined) {
      const stageCheck = checkStage(cur, command.stage)
      if (!stageCheck.ok) {
        return { ...stageCheck, state: cur, events }
      }
    }
    if (typeof command.targetPlayerId !== 'string' || command.targetPlayerId === '') {
      return { ok: false, status: 400, code: 'invalid-target', state: cur, events }
    }
    if (command.targetPlayerId === player.id) {
      return { ok: false, status: 400, code: 'cannot-remove-self', state: cur, events }
    }
    const target = cur.players.find(p => p.id === command.targetPlayerId)
    if (!target) {
      return { ok: false, status: 404, code: 'player-not-found', state: cur, events }
    }
    return removePlayer(cur, target, now, random, events)
  }

  if (command.type === 'start-game') {
    if (player.id !== cur.hostId) {
      return { ok: false, status: 403, code: 'not-host', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    if (cur.status !== 'lobby' && cur.status !== 'results') {
      return { ok: false, status: 409, code: 'wrong-stage', state: cur, events }
    }
    if (!cur.games.has(command.game)) {
      return { ok: false, status: 400, code: 'invalid-game', state: cur, events }
    }
    const isModule = Boolean(cur.games.get(command.game).manifest)
    const pack = typeof command.packId === 'string' ? cur.packs.get(command.packId) : null
    if (isModule ? command.packId !== undefined : !pack) {
      return { ok: false, status: 400, code: 'invalid-pack', state: cur, events }
    }

    const { needed, connected } = connectedAndNeeded(cur, command.game)
    if (connected < needed) {
      return {
        ok: false,
        status: 409,
        code: 'too-few-players',
        details: { required: needed, connected },
        state: cur,
        events,
      }
    }

    const packId = pack?.id ?? cur.settings.pack
    const settingsChanged = cur.settings.game !== command.game || cur.settings.pack !== packId
    const nextSettings = settingsChanged
      ? { ...cur.settings, game: command.game, pack: packId }
      : cur.settings
    if (settingsChanged) {
      events.push({ type: 'set-up-changed' })
    }

    return startGame({ ...cur, settings: nextSettings }, command.game, pack, now, random, events)
  }

  if (GAME_COMMANDS.has(command.type)) {
    const stageCheck = checkStage(cur, command.stage, { command: command.type })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    const act = playing(cur)?.commands?.[command.type]
    if (!act) {
      return { ok: false, status: 409, code: 'wrong-stage', state: cur, events }
    }
    const result = act(cur, player, command, now, events)
    if (!result.ok) {
      const { status, code, message, details } = result
      return { ok: false, status, code, ...(message ? { message } : {}), ...(details ? { details } : {}), state: cur, events }
    }
    return { ok: true, status: 200, reply: result.reply, state: { ...result.state, lastActivityAt: now }, events }
  }

  if (command.type === 'act') {
    const game = playing(cur)
    if (!game?.act) {
      const stageCheck = checkStage(cur, command.stage)
      const refusal = stageCheck.ok ? { ok: false, status: 409, code: 'not-now' } : stageCheck
      return { ...refusal, state: cur, events }
    }
    const result = game.act(cur, player, command, now, random, events)
    if (!result.ok) return { ...result, state: cur, events }
    return { ok: true, status: 200, reply: result.reply, state: { ...result.state, lastActivityAt: now }, events }
  }

  if (command.type === 'skip-drawing' || command.type === 'skip') {
    if (player.id !== cur.hostId) {
      return { ok: false, status: 403, code: 'not-host', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage, { command: 'skip' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    return skipRound(cur, 'crown', 'wrong-stage', now, random, events)
  }

  return { ok: false, status: 400, code: 'unknown-command', state: cur, events }
}

export function viewFor(state, viewer, now = state.lastNow) {
  assertNow(now)
  if (!viewer || typeof viewer !== 'object') {
    throw new TypeError('viewer must be an object')
  }

  if (viewer.role === 'tv') {
    if (state.status === 'closed') {
      return { viewer: 'tv', status: 'closed', reason: state.closeReason }
    }
    const players = publicPlayers(state.players, state.hostId)
    const packs = packSummaries(state.packs)
    const setup = {
      settings: { ...state.settings },
      packs,
      needed: neededPlayersForGame(state.settings.game, state.games),
    }
    const base = {
      viewer: 'tv',
      status: state.status,
      stageNumber: state.stageNumber,
      code: state.code,
      seatsMax: MAX_SEATS,
      players,
      setup,
    }
    if (state.status === 'lobby') {
      return {
        ...base,
        stage: 'lobby',
        packs,
      }
    }
    if (state.status === 'results') {
      return {
        ...base,
        stage: 'results',
        game: state.lastResult.game,
        packId: state.lastResult.packId,
        packKind: state.lastResult.packKind,
        endReason: state.lastResult.endReason,
        endMessage: state.lastResult.endMessage,
        standings: currentResultsStandings(state),
        ...resultsMoment(state),
      }
    }
    // playing
    return {
      ...base,
      ...playing(state).tv(state, now),
    }
  }

  if (viewer.role === 'player') {
    if (state.status === 'closed') {
      return { viewer: 'player', status: 'closed', reason: state.closeReason }
    }
    if (viewer.tokenHash && state.removedTokenHashes.has(viewer.tokenHash)) {
      return { viewer: 'player', status: 'removed' }
    }
    const player = viewer.tokenHash
      ? state.players.find(p => p.tokenHash === viewer.tokenHash)
      : state.players.find(p => p.id === viewer.playerId)
    if (!player) {
      return {
        viewer: 'player',
        status: 'unjoined',
        full: state.players.length >= MAX_SEATS,
        ...(state.players.length >= MAX_SEATS ? { message: ROOM_FULL_MESSAGE } : {}),
      }
    }

    const isHost = player.id === state.hostId
    const connectedCount = state.players.filter(p => p.connected).length
    const you = {
      id: player.id,
      avatar: player.avatar,
      name: player.name,
      score: player.score,
      isHost,
      connected: player.connected,
      away: player.away,
    }
    const setupPack = effectivePackForSetup(state.packs, state.settings)
    const base = {
      viewer: 'player',
      status: state.status,
      stageNumber: state.stageNumber,
      you,
      setup: {
        game: state.settings.game,
        packKind: setupPack.kind,
        needed: neededPlayersForGame(state.settings.game, state.games),
        ...(isHost ? { little: state.players.filter(p => p.little).map(p => p.id) } : {}),
        ...(isHost && state.status !== 'playing' ? { games: gameList(state) } : {}),
      },
      ...(isHost ? { players: publicPlayers(state.players, state.hostId) } : {}),
    }

    if (state.status === 'lobby') {
      return {
        ...base,
        stage: 'lobby',
        ...(isHost
          ? {
              canStartMatch: connectedCount >= state.games.get('match').min,
              canStartDraw: connectedCount >= state.games.get('draw').min,
              packs: packSummaries(state.packs),
            }
          : {
              waitingForHost: true,
              message: 'Waiting for the crown player',
            }),
      }
    }

    if (state.status === 'results') {
      const standings = currentResultsStandings(state)
      const ownStanding = standings.find(s => s.id === player.id)
      return {
        ...base,
        stage: 'results',
        game: state.lastResult.game,
        packId: state.lastResult.packId,
        packKind: state.lastResult.packKind,
        endReason: state.lastResult.endReason,
        endMessage: state.lastResult.endMessage,
        ownPlace: ownStanding ? ownStanding.place : null,
        score: player.score,
        standings,
        ...resultsMoment(state),
        ...(isHost
          ? {
              canStartMatch: connectedCount >= state.games.get('match').min,
              canStartDraw: connectedCount >= state.games.get('draw').min,
              packs: packSummaries(state.packs),
            }
          : {}),
      }
    }

    // playing
    return {
      ...base,
      ...(playing(state).manifest ? { players: publicPlayers(state.players, state.hostId) } : {}),
      ...playing(state).phone(state, player, now),
    }
  }

  throw new TypeError(`Unknown viewer role: ${viewer.role}`)
}

// With `onProblem`, a rule that throws ends its game with the scores so far and the evening goes on.
// Without it the error comes out, which is what a test wants.
export function createRoom({ onProblem = null, ...options }) {
  let state = createRoomState(options)
  let broken = false // A view threw. The game ends at the next step, which is due at once.

  const inModule = () => (playing(state)?.manifest ? playing(state) : null)
  const ended = events => inModule().end(state, 'problem', 'This game had a problem.', events)

  function stepOver(command, now, random) {
    const events = []
    const after = stepRoom(ended(events), command, now, random)
    broken = false
    return { ...after, events: [...events, ...after.events] }
  }

  function step(command, now, random) {
    if (broken && inModule()) return stepOver(command, now, random)
    try {
      return stepRoom(state, command, now, random)
    } catch (error) {
      if (!onProblem) throw error
      if (inModule()) {
        onProblem(inModule().id, error)
        return stepOver(command, now, random)
      }
      const starting = command?.type === 'operator-start' ? state.settings.game : command?.game
      if (!state.games.get(starting)?.manifest) throw error
      onProblem(starting, error)
      return { ok: false, status: 409, code: 'game-problem', state, events: [] }
    }
  }

  function dispatch(command, now, random = options.random) {
    const result = step(command, now, random)
    state = result.state
    return result
  }

  return {
    getState: () => state,
    nextDeadline: () => (broken && inModule() ? state.lastNow : nextDeadline(state)),
    dispatch,
    tick: (now, random) => dispatch({ type: 'tick' }, now, random),
    view(viewer, now = state.lastNow) {
      try {
        return viewFor(state, viewer, now)
      } catch (error) {
        if (!onProblem || !inModule()) throw error
        if (!broken) onProblem(inModule().id, error)
        broken = true
        return viewFor(ended([]), viewer, now)
      }
    },
  }
}
