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
//   createRoom({ now, random, packs, avatars?, settings?, modules?, id?, used?, photos?, year?, howToMs?, nobodyMs?, onProblem? })
//   -> room object:
//     - getState()                     -> current immutable room state
//     - dispatch(command, now, random) -> { ok, status, code?, message?, details?, reply?, state, events }
//                                       A refused command can still move the room on, because due timers
//                                       run first. Always use the returned state and events.
//     - tick(now, random)              -> shorthand for dispatch({ type: 'tick' }, now, random)
//     - view(viewer, now)              -> viewer-scoped projection (same as viewFor(state, viewer, now))
//     - nextDeadline()                 -> timestamp (ms) of next scheduled transition, or null
//     - canSkip()                      -> can an owner skip right now
//
//   Pure functions (also exported for stateless callers):
//     createRoomState({ now, random, packs, avatars?, settings?, modules?, id? }) -> state
//     stepRoom(state, command, now, random)                        -> { ok, status, ..., state, events }
//     nextDeadline(state)                                          -> number | null
//     viewFor(state, viewer, now)                                  -> plain JSON-safe view object
//
// Settings are the chosen game and every game's options (settings.mjs). `id` is the room's own random
// name for the control socket, because stage numbers start again in the next room. `howToMs` is how long
// the how-to before a game may stay (how-to.mjs). Without it there is none; the real server always has it.
// `nobodyMs` is how long a room in which no game goes by itself waits for a tap or a key before it closes,
// and every screen says so LEAVING_MS before. Who a game needs and when it stands still: standstill.mjs.
// `photos` is the list for the games with family photos, [{ id, kind, name, year }]. The room holds it for them
// and puts none of it in a view. `year()` says which calendar year it is.
//
// Commands (strictly validated; unknown/client-smuggled fields like points/time return 400):
//   - { type: 'tick' }
//   - { type: 'room-info', code }
//   - { type: 'join', code, tokenHash, avatar, connectionId? }
//   - { type: 'connect', tokenHash, connectionId? }
//   - { type: 'disconnect', tokenHash, connectionId? }
//   - { type: 'set-name', tokenHash, name }
//   - { type: 'set-avatar', tokenHash, avatar }                   (between games)
//   - { type: 'run-games', tokenHash }                            (never from a phone: its pass says it may)
//   - { type: 'start-game', tokenHash, game, packId?, stage, known? }   (packId changes that game's own pack
//     option; `known: true` leaves the how-to out, because this phone has gone past it before)
//   - { type: 'choose-game', tokenHash, game, stage }             (crown only, as `choose` below)
//   - { type: 'another-game', tokenHash, stage }                 (crown only, after a game: the TV shows the games)
//   - { type: 'set-option', tokenHash, game, key, value, stage }  (crown only, as `set-up` below)
//   - { type: 'continue', tokenHash, stage }                      (crown only: on from the how-to)
//   - { type: 'answer', tokenHash, stage, choice: 0..3 }
//   - { type: 'draw-batch', tokenHash, stage, seq, ops }
//   - { type: 'draw-clear', tokenHash, stage }
//   - { type: 'skip-drawing', tokenHash, stage }
//   - { type: 'remove-player', tokenHash, targetPlayerId, stage? }
//   - { type: 'let-choose', tokenHash, targetPlayerId }          (crown only: hands the crown on, for good)
//   - { type: 'stop-game', tokenHash, game, stage }               (crown only: that game stops, back to choosing)
//   - { type: 'end-games', tokenHash }                            (crown only: closes the room, back to the photos)
//   - { type: 'play-game', tokenHash, game, stage, known? }       (crown only, as `operator-play` below)
//   - { type: 'list-games', tokenHash }                          (crown only: the games with what each needs, in any stage)
//   - { type: 'pause-game', tokenHash, game }, { type: 'go-on', tokenHash, game }   (crown only: it stands still, and goes on)
//   - { type: 'stay', tokenHash }                                 (somebody is still here)
//   - { type: 'leave', tokenHash }
//   - { type: 'remote-key', key }      ('end-game' closes room; any other is a sign of somebody)
//   - { type: 'close', reason }        (first cause wins; later closes do nothing)
//   Only games/live/ sends this one, when a live round's world is over or broke:
//   - { type: 'world', stage, outcome } or { type: 'world', stage, error }
//   and in the middle of a round, when its game has something the room must know:
//   - { type: 'world', stage, told }
//   Only server.mjs sends this one, when the list of family photos changed:
//   - { type: 'photos', photos }
//   Only stream.mjs sends these two, about the house's camera (house-camera.mjs). It has no seat:
//   - { type: 'house-camera', camera }              (null, or { rev, name, doing, isNew? }, whenever that changes)
//   - { type: 'house-act', stage, action, fields }  (what its own page asks for: `camera` and `again`)
//   Only stream.mjs sends this one, when the list of the people of the house changed (people.mjs):
//   - { type: 'people', people, medals? }
//   Who's in (who.mjs). `person` is a place on that list, `h0` to `h11`, or a guest's, `g0` to `g7`. Twice is once:
//   - { type: 'operator-in', person }, { type: 'operator-out', person }, { type: 'operator-guest' }
//   - { type: 'person-in', tokenHash, person }, { type: 'person-out', … }, { type: 'guest-in', tokenHash }   (crown only)
//   - { type: 'be', tokenHash, person }        (this phone is that person's, 'guest' for a new guest's, or null for
//     nobody's: then it's a remote. A `join` has `person` or `remote: true` for the same, in place of an animal)
//   The screen before the chosen game, on every screen at once:
//   - { type: 'operator-open', game }, { type: 'operator-back', started? }
//   - { type: 'open-game', tokenHash, game, stage }, { type: 'close-game', tokenHash, stage }   (crown only)
//   Only games/far/ sends this one, and a `join` with `far: true`: somebody plays from far away:
//   - { type: 'far', open }
//   Operator commands (no tokenHash; created only by signed TV screen or control socket):
//   - { type: 'choose', game, ahead? }         (refused when it can't be played now, unless `ahead`: chosen on the
//     family's page for people who are about to come in)
//   - { type: 'set-up', game, key, value }     (counts from that game's next start)
//   - { type: 'operator-start', game?, stage } (refused when `game` isn't the chosen one any more)
//   - { type: 'operator-continue', game }      (on from the how-to of that game, and of no other)
//   - { type: 'operator-skip', game?, stage }
//   - { type: 'operator-stop', game, stage }   (that game stops for everybody, as with `stop-game`. `stage` is one it was
//     on when somebody pressed: a game that was started again since goes on)
//   - { type: 'operator-play', game, stage }   (that game now, whatever is on: everybody in the room comes along. What can't
//     be played stops nothing. `stage` as for `operator-stop`)
//   - { type: 'operator-pause', game, choosing? }, { type: 'operator-go-on', game }   (`choosing`: to look at the games on the TV)
//   - { type: 'operator-remove', targetPlayerId, stage? }
//
// Events emitted in result.events (never contain unrevealed answers or player choices):
//   - { type: 'player-joined', playerId, avatar, isHost, lateJoiner }
//   - { type: 'player-connected', playerId }
//   - { type: 'tab-replaced', playerId, previousConnectionId, connectionId }
//   - { type: 'player-disconnected', playerId }
//   - { type: 'player-away', playerId }
//   - { type: 'player-name-changed', playerId, name }
//   - { type: 'player-avatar-changed', playerId, avatar }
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
//   - TV view includes `setup: { chosen, packKind, options, games }` in the lobby and the results. During a game it
//     has `canSkip`. `leaving: true` with `leavingInMs` means nobody is here and it's about to close, and `phone: true`
//     that somebody's phone is here to tap on. `paused` is why a game stands still. With 'choosing'
//     the view is the list of games instead of the game.
//   - Joined player view includes `setup: { game, title, icon, uses, plays, ok, why, packKind, needed, crown }`: the chosen
//     game, and who can change it (`crown: { id, name, avatar }`). For the crown also `little`, plus `games`
//     and the chosen game's `options` in the lobby and the results.
//   - Each of `games` has its `icon` and what shelf.mjs says about it: `uses`, `count`, `plays`, `alone` and
//     `goal`, and `again` when this house played it last or most.
//   - `people` is everybody of the house, for the TV and the phones at home between two games, with `last` for whoever
//     played last time. In `players`, `person` says who of them that is, and `phone: false` that they have none.
//   - `before` is the screen before the chosen game: { game, title, goal, icon, pictures, choices, camera, turns, sides?,
//     noPhone? }. `choices` are the keys of `setup.options` to show there, two at most. In
//     front of the camera `turns` is everybody's first turn, [[id, id], …], and `sides` 1 or 2. For a game on the phones
//     `noPhone` is who's in and would sit out. A phone also gets `thumb`, and the one that chooses `canAdd`.
//   - A phone that's nobody's has `you: { id: 'r1', remote: true, … }`.
//   - Every player has a `colorSlot`, 0 to 7, in `players`, `you` and `standings`: theirs until they leave.
//   - `icon` is the address of a game's picture, or null for the two older games, whose picture the pages draw.
//   - The how-to is `status: 'playing', stage: 'how-to'` with `game`, `title`, `goal`, `timeLeftMs`, `durationMs`
//     and `waiting`: its time is over, but a phone that only locked isn't back yet. `pictures` is the moving
//     drawing, [{ src, size, x, y, move, later? }] in percent, and is missing for the two older games.
//   - All timestamps are converted to `timeLeftMs` / `drawTimeLeftMs` (never raw `*At` fields).
//   - No phone ever receives another player's answer, `tokenHash`, `drawing` lines, or the
//     right answer (`answerIndex`, `promptKey`) before `reveal` (only the drawer sees `prompt`).
//   - In word packs, guesser phones receive only `{ index, word }` choices (never picture keys).
//
// Rules settled explicitly:
//   - Away (10 s) and host handover (30 s) are both measured from `disconnectedAt` (stream close).
//   - Drawing commands (`draw-batch`, `draw-clear`, `skip-drawing`, `operator-skip`) in `draw-guess`
//     also accept the same turn's `draw-watch` stage number so actions crossing the 5 s mark are not dropped.
//   - Every start uses the chosen game's own options. `start-game` chooses its game first.
//   - Not included in this rules layer: hiding a single name, freeing away seats after 5 min.

import {
  DEFAULT_AVATARS,
  generateRoomCode,
  normalizeRoomCode,
  validateAvatars,
  validateName,
  validatePacks,
} from './packs.mjs'
import { atHome, canSitDown, hasToWait, isFar, mayNot, openOrClose } from './far/seat.mjs'
import { backToLobby, goOn, howTo, isHowTo, showHowTo } from './how-to.mjs'
import { computeStandings } from './scoring.mjs'
import { createGames } from './registry.mjs'
import { afterStart, changeSettings, readSettings } from './settings.mjs'
import { PEOPLE } from './people.mjs'
import { againOf, byPlace, factsOf, playedOnce } from './shelf.mjs'
import { isAgainstWords } from './rivals.mjs'
import { endGameToResults, newStage } from './stages.mjs'
import {
  MAX_SEATS, addRemote, beforeOf, comeIn, everyone, goOnBy, goOut, guestIn, hasPeople, isRemote, optionsNow, peopleView, phoneIs, phoneWith, phonesOf,
  medalsOf, sideBySide, tellPeople, whoIsIn, winnersOf, withPhone, withinReach,
} from './who.mjs'
import { clockOf, dueAt, goOnPlaying, howMany, needsPhoneOf, settle, standStill, takesNoPlay, waitEndsAt, waitsForPhone } from './standstill.mjs'

export { MAX_SEATS }
export const ROOM_FULL_MESSAGE = 'This game is full. 8 can play.'
export const AWAY_MS = 10_000
export const HOST_HANDOVER_MS = 30_000
// So long without a sign of anybody while nothing goes on by itself, and the evening is over. Long enough for a drink, a
// quarrel about the next game or a phone call, and the photos are back before anybody misses them. In the last minute
// the TV says so: time to come back from the kitchen. The house's camera has no part in it: outside a game it stays off.
export const NOBODY_MS = 10 * 60_000
export const LEAVING_MS = 60_000
export const READ_MS = 10_000 // How long a live game's own first screen stays at the least, the first time.

export const COMMAND_KEYS = {
  'tick': new Set(['type']),
  'room-info': new Set(['type', 'code']),
  'join': new Set(['type', 'code', 'tokenHash', 'avatar', 'connectionId', 'little', 'far', 'person', 'remote']),
  'connect': new Set(['type', 'tokenHash', 'connectionId']),
  'disconnect': new Set(['type', 'tokenHash', 'connectionId']),
  'set-name': new Set(['type', 'tokenHash', 'name']),
  'set-avatar': new Set(['type', 'tokenHash', 'avatar']),
  'run-games': new Set(['type', 'tokenHash']),
  'be': new Set(['type', 'tokenHash', 'person']),
  'person-in': new Set(['type', 'tokenHash', 'person']),
  'person-out': new Set(['type', 'tokenHash', 'person']),
  'guest-in': new Set(['type', 'tokenHash']),
  'open-game': new Set(['type', 'tokenHash', 'game', 'stage']),
  'close-game': new Set(['type', 'tokenHash', 'stage']),
  'set-little': new Set(['type', 'tokenHash', 'targetPlayerId', 'little']),
  'let-choose': new Set(['type', 'tokenHash', 'targetPlayerId']),
  'stop-game': new Set(['type', 'tokenHash', 'game', 'stage']),
  'end-games': new Set(['type', 'tokenHash']),
  'play-game': new Set(['type', 'tokenHash', 'game', 'stage', 'known']),
  'list-games': new Set(['type', 'tokenHash']),
  'pause-game': new Set(['type', 'tokenHash', 'game']),
  'go-on': new Set(['type', 'tokenHash', 'game']),
  'stay': new Set(['type', 'tokenHash']),
  'act': new Set(['type', 'tokenHash', 'stage', 'action', 'fields']),
  'skip': new Set(['type', 'tokenHash', 'stage']),
  'another-game': new Set(['type', 'tokenHash', 'stage']),
  'choose-game': new Set(['type', 'tokenHash', 'game', 'stage']),
  'set-option': new Set(['type', 'tokenHash', 'game', 'key', 'value', 'stage']),
  'continue': new Set(['type', 'tokenHash', 'stage']),
  'start-game': new Set(['type', 'tokenHash', 'game', 'packId', 'stage', 'known']),
  'answer': new Set(['type', 'tokenHash', 'stage', 'choice']),
  'draw-batch': new Set(['type', 'tokenHash', 'stage', 'seq', 'ops']),
  'draw-clear': new Set(['type', 'tokenHash', 'stage']),
  'skip-drawing': new Set(['type', 'tokenHash', 'stage']),
  'remove-player': new Set(['type', 'tokenHash', 'targetPlayerId', 'stage']),
  'leave': new Set(['type', 'tokenHash']),
  'remote-key': new Set(['type', 'key']),
  'close': new Set(['type', 'reason']),
  'choose': new Set(['type', 'game', 'ahead']),
  'set-up': new Set(['type', 'game', 'key', 'value']),
  'world': new Set(['type', 'stage', 'outcome', 'error', 'told']),
  'photos': new Set(['type', 'photos']),
  'far': new Set(['type', 'open']),
  'house-camera': new Set(['type', 'camera']),
  'people': new Set(['type', 'people', 'medals']),
  'operator-in': new Set(['type', 'person']),
  'operator-out': new Set(['type', 'person']),
  'operator-guest': new Set(['type']),
  'operator-open': new Set(['type', 'game']),
  'operator-back': new Set(['type', 'started']),
  'house-act': new Set(['type', 'stage', 'action', 'fields']),
  'operator-start': new Set(['type', 'game', 'stage']),
  'operator-continue': new Set(['type', 'game']),
  'operator-skip': new Set(['type', 'game', 'stage']),
  'operator-stop': new Set(['type', 'game', 'stage']),
  'operator-play': new Set(['type', 'game', 'stage']),
  'operator-pause': new Set(['type', 'game', 'choosing']),
  'operator-go-on': new Set(['type', 'game']),
  'operator-remove': new Set(['type', 'targetPlayerId', 'stage']),
}

// Only the older game being played knows what these do. New games use `act`.
const GAME_COMMANDS = new Set(['answer', 'draw-batch', 'draw-clear'])
// Everything that plays, from whoever it comes. A camera that turns on or off says how the device is, and plays nothing.
const PLAY = new Set([...GAME_COMMANDS, 'act', 'house-act', 'skip', 'skip-drawing', 'continue', 'operator-skip', 'operator-continue'])
const isPlay = ({ type, action }) => PLAY.has(type) && action !== 'camera'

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

// A game may have no points. Then no score leaves the server, during it or in its results.
export function shownScore(state, player) {
  const game = state.games.get(state.game?.kind ?? state.lastResult?.game)
  return game?.manifest?.points === false ? null : player.score
}

// A player's own colour, 0 to 7, from joining until leaving. Their place in the list changes when somebody
// before them leaves; this doesn't.
function freeColorSlot(players) {
  let slot = 0
  while (players.some(player => player.colorSlot === slot)) slot++
  return slot
}

// Where nobody needs somebody's phone, they aren't away because of it.
export const isAway = (state, player) => player.away && needsPhoneOf(state, player)
export const isConnected = (state, player) => player.connected || !needsPhoneOf(state, player)

const phoneGameOn = state => state.status === 'playing' && !state.games.get(state.game.kind).inFront

// A game on the phones only has those with one.
function publicPlayers(state) {
  return (phoneGameOn(state) ? state.players : everyone(state)).map(p => ({
    id: p.id,
    avatar: p.avatar,
    colorSlot: p.colorSlot,
    name: p.name,
    score: shownScore(state, p),
    isHost: p.id === state.hostId,
    connected: isConnected(state, p),
    away: isAway(state, p),
    ...(p.person ? { person: p.person } : {}),
    ...(p.tokenHash === null ? { phone: false } : {}),
  }))
}

// Who chooses next: a family phone that may run games if one is here, else whoever came first. Never somebody who's
// far away.
function nextToChoose(phones) {
  const players = atHome(phones)
  return longestJoinedConnected(players.filter(p => p.runs)) ?? longestJoinedConnected(players)
}

// Someone is here again. The crown goes back to them if it was theirs before they went away, and to anybody if it's
// nobody's.
function crownBack(state, id, events) {
  const at = state.lent.indexOf(id)
  if (at < 0 && state.hostId !== null) return state
  if (isFar(phonesOf(state).find(phone => phone.id === id))) return state
  events.push({ type: 'host-changed', hostId: id, reason: 'returned' })
  return { ...state, hostId: id, lent: at < 0 ? state.lent : state.lent.slice(0, at) }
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
    noPhone: [],
    remotes: [],
    before: false,
    removedTokenHashes: new Set(),
    hostId: null,
    game: null,
    lastResult: null,
  }
}

export function currentResultsStandings(state) {
  if (!state.lastResult) return []
  if (state.lastResult.standings) {
    return state.lastResult.standings.map(entry => {
      const seat = everyone(state).find(p => p.id === entry.id)
      return { ...entry, name: seat ? seat.name : entry.name, avatar: seat ? seat.avatar : entry.avatar, isHost: entry.id === state.hostId }
    })
  }
  const participantSet = new Set(state.lastResult.participantIds)
  const remaining = state.players.filter(p => participantSet.has(p.id))
  return computeStandings(remaining, state.hostId)
}

// Somebody played alone against the computer: one line says how it went, and no screen has points beside it.
const againstComputer = state => (isAgainstWords(state.lastResult.moment?.text) ? { againstComputer: true } : {})

// What a game still needs before it can start: { why }, with null for nothing. When there are photos
// but too few, `short` is { more, what }: how many more, and what for in words.
function missingFor(game, { packs, players, noPhone = [], remotes = [], photos, far, house }) {
  const { min, needs = [] } = game
  if (hasToWait(game, { players, far })) return { why: 'far' }
  if (needs.includes('photos')) {
    const missing = game.missingPhotos(photos)
    if (missing) return { why: 'photos', ...(missing.short ? { short: missing.short } : {}) }
  }
  if (needs.includes('words') && ![...packs.values()].some(pack => pack.kind === 'words')) return { why: 'words' }
  // To begin in front of the camera there has to be one: the house's, or a phone that's here.
  const phones = game.inFront ? [...players, ...remotes] : players
  const here = house ? howMany(game, { players, noPhone, house }, p => p.connected) : phones.filter(p => p.connected).length
  return { why: here < min ? 'players' : null }
}

// Every game with whether it can start now, and if not, what is missing. In the order every screen shows them: what this
// house plays comes first.
export function gameList({ games, packs, players, noPhone, remotes, photos = [], far, house, played }) {
  const again = againOf(played, games)
  const others = [...games.values()].filter(({ id }) => !again.includes(id)).sort(byPlace)
  return [...again.map(id => games.get(id)), ...others].map(game => {
    const { id, title, group, min } = game
    const missing = missingFor(game, { packs, players, noPhone, remotes, photos, far, house })
    return { id, title, group, min, max: MAX_SEATS, ok: missing.why === null, ...missing }
  })
}

// The same list for the pages, with each game's picture and what the shelf says about it.
const iconOf = ({ id, manifest }) => (manifest ? `/games/${id}/${manifest.icon}` : null)
function gamesWithIcons(state) {
  const again = againOf(state.played, state.games)
  return gameList(state).map(game => ({
    ...game, icon: iconOf(state.games.get(game.id)), ...factsOf(state.games.get(game.id), MAX_SEATS), ...(again.includes(game.id) ? { again: true } : {}),
  }))
}

const chosenGame = state => state.games.get(state.settings.chosen)
const packOf = (state, gameId) => state.packs.get(state.settings.options[gameId].pack) ?? null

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

// The game being played, or the how-to before it, which answers the same calls.
const playing = state => {
  if (isHowTo(state)) return howTo
  return state.status === 'playing' && state.game ? state.games.get(state.game.kind) : null
}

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

// Since when there's been no sign of anybody. Null while a game goes on by itself.
function nobodySince(state) {
  return state.quietSince === null ? null : Math.max(state.lastActivityAt, state.quietSince)
}

// Does the next step of what's being played come without anybody? A live round always ends itself.
const goesByItself = state => Boolean(playing(state).live) || playing(state).deadline(state.game) !== null

// When it began to say that it's closing. Whatever happened after that has called it off.
function leavingSince(state) {
  const since = nobodySince(state)
  return since !== null && state.leavingAt !== null && state.leavingAt > since ? state.leavingAt : null
}

function nobodyDueAt(state) {
  const since = nobodySince(state)
  if (since === null) return null
  const leaving = leavingSince(state)
  return leaving === null ? since + state.nobodyMs - LEAVING_MS : leaving + LEAVING_MS
}

export function nextDeadline(state) {
  if (!state || state.status === 'closed') return null
  let earliest = nobodyDueAt(state) ?? Infinity

  for (const p of phonesOf(state)) {
    if (!p.connected && !p.away && p.disconnectedAt !== null) {
      const awayAt = p.disconnectedAt + AWAY_MS
      if (awayAt < earliest) earliest = awayAt
    }
  }

  if (state.hostId !== null) {
    const host = phonesOf(state).find(p => p.id === state.hostId)
    if (host && !host.connected && host.disconnectedAt !== null) {
      const handoverAt = host.disconnectedAt + HOST_HANDOVER_MS
      if (handoverAt < earliest) earliest = handoverAt
    }
  }

  const gameDeadline = dueAt(state, playing(state)?.deadline(state.game) ?? null)
  if (gameDeadline !== null && gameDeadline < earliest) earliest = gameDeadline
  const waitEnds = waitEndsAt(state)
  if (waitEnds !== null && waitEnds < earliest) earliest = waitEnds

  return earliest === Infinity ? null : earliest // A live round ends itself.
}

function advanceSingleDeadline(state, now, random, events) {
  let cur = { ...state, lastNow: now }

  // 1. Nobody has been here for a while, and no game goes on by itself. The TV says it first.
  const nobodyDue = nobodyDueAt(cur)
  if (nobodyDue !== null && now >= nobodyDue) {
    if (leavingSince(cur) !== null) return closeState(cur, 'idle-timeout', events)
    cur = { ...cur, leavingAt: now }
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
  const isGone = p => !p.connected && !p.away && p.disconnectedAt !== null && now >= p.disconnectedAt + AWAY_MS
  if (cur.remotes.some(isGone)) cur = { ...cur, remotes: cur.remotes.map(p => (isGone(p) ? { ...p, away: true, awayAt: now } : p)) }

  // 3. Host handover after 30 s disconnected.
  if (cur.hostId !== null) {
    const host = phonesOf(cur).find(p => p.id === cur.hostId)
    if (host && !host.connected && host.disconnectedAt !== null && now >= host.disconnectedAt + HOST_HANDOVER_MS) {
      const candidate = nextToChoose(phonesOf(cur))
      const nextHostId = candidate ? candidate.id : null
      if (nextHostId !== cur.hostId) {
        cur = { ...cur, hostId: nextHostId, lent: [...cur.lent, cur.hostId] }
        events.push({ type: 'host-changed', hostId: nextHostId, reason: 'away' })
      }
    }
  }

  // 4. The game's own next step, because of the time or because someone went away.
  const waitEnds = waitEndsAt(cur)
  if (waitEnds !== null && now >= waitEnds) {
    const { title, min } = cur.games.get(cur.game.kind)
    const over = playing(cur).tooFew?.(cur, events) ??
      endGameToResults(cur, 'too-few-players', `${title} needs ${min} player${min === 1 ? '' : 's'}.`, events)
    return settle(over, now, goesByItself)
  }
  // It waits for whoever just went, so its rules don't go on without them.
  if (waitsForPhone(cur)) return settle(cur, now, goesByItself)
  return settle(playing(cur)?.advance(cur, clockOf(cur, now), random, events, wentAway) ?? cur, now, goesByItself)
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
    cur = advanceSingleDeadline(cur, Math.max(due, cur.lastNow), random, events)
  }
  if (cur.status !== 'closed' && targetNow > cur.lastNow) {
    cur = { ...cur, lastNow: targetNow }
  }
  return cur
}

function handlePlayerDeparture(state, departingPlayer, wasRemoved, now, random, events) {
  let cur = state
  const isOther = p => p.id !== departingPlayer.id
  const [players, noPhone, remotes] = [cur.players, cur.noPhone, cur.remotes].map(list => list.filter(isOther))
  const removedTokenHashes = wasRemoved && departingPlayer.tokenHash !== null
    ? new Set([...cur.removedTokenHashes, departingPlayer.tokenHash])
    : cur.removedTokenHashes

  let hostId = cur.hostId
  if (hostId === departingPlayer.id) {
    const nextHost = nextToChoose([...players, ...remotes])
    hostId = nextHost ? nextHost.id : null
    events.push({
      type: 'host-changed',
      hostId,
      reason: wasRemoved ? 'removed' : 'left',
    })
  }

  cur = {
    ...cur,
    players,
    noPhone,
    remotes,
    removedTokenHashes,
    hostId,
    lent: cur.lent.filter(id => id !== departingPlayer.id),
    lastActivityAt: now,
  }

  // Removing someone is how a rude name goes away, so it goes from fixed standings too.
  if (wasRemoved && cur.lastResult?.standings) {
    const standings = cur.lastResult.standings.filter(entry => entry.id !== departingPlayer.id)
    cur = { ...cur, lastResult: { ...cur.lastResult, standings } }
  }

  if (cur.status !== 'playing' || !cur.game || isRemote(departingPlayer)) return cur
  return leftGame(cur, departingPlayer, wasRemoved ? 'removed' : 'left', now, random, events)
}

// Somebody isn't in any more. A game on the phones never knew who has none.
function leftGame(cur, seat, change, now, random, events) {
  if (phoneGameOn(cur) && seat.tokenHash === null) return cur

  // End the game at once when everyone leaves, unless somebody plays in front of the house's camera.
  if (howMany(cur.games.get(cur.game.kind), cur, () => true) === 0) {
    return playing(cur).end?.(cur, 'everyone-left', null, events) ?? endGameToResults(cur, 'everyone-left', null, events)
  }

  return playing(cur).seat(cur, seat, change, clockOf(cur, now), random, events)
}

// Somebody of the house, or a guest, is only not in any more. Anybody else's phone is shown out, and stays out.
function takeOut(state, target, now, random, events) {
  if (!target.person) return removePlayer(state, target, now, random, events)
  return { ...whoChanged(state, goOut(state, target.person), now, random, events), reply: { removedPlayerId: target.id } }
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

// Every start comes through here, so every start uses the same options.
function startGame(state, by, now, random, events, { known = false } = {}) {
  const game = chosenGame(state)
  const { why: missing } = missingFor(game, state)
  if (missing === 'players') {
    const connected = (game.inFront ? phonesOf(state) : state.players).filter(p => p.connected).length
    return by === 'crown'
      ? { ok: false, status: 409, code: 'too-few-players', details: { required: game.min, connected }, state, events }
      : { ok: false, status: 409, code: 'needs-players', details: { needed: game.min, connected }, state, events }
  }
  if (missing) return { ok: false, status: 409, code: `needs-${missing}`, state, events }
  const options = state.settings.options[game.id]
  const again = state.status === 'results' && state.lastResult.game === game.id
  const ready = { ...state, ...noPoints(state), before: false, lastResult: null, lastActivityAt: now, gameSince: state.stageNumber + 1 }
  const first = state.howToMs > 0 && !again && !known && !(state.before && !state.players.some(isFar)) // That screen said it all, in the house.
  const next = first && !game.live
    ? showHowTo(ready, game, options, clockOf(state, now), state.howToMs, events)
    : game.start(ready, options, clockOf(state, now), random, events, first ? Math.min(READ_MS, state.howToMs) : 0)
  if (hasPeople(state)) events.push({ type: 'who-changed', played: true })
  if (state.played) events.push({ type: 'game-began', game: game.id })
  const played = state.played && playedOnce(state.played, game.id)
  const began = { ...next, played, settings: afterStart(state.games, next.settings, game.id) }
  if (began.settings !== next.settings) events.push({ type: 'set-up-changed' })
  return {
    ok: true,
    status: 200,
    reply: {
      game: game.id,
      ...(game.manifest ? {} : { packId: options.pack }),
      stage: currentStageName(next),
      stageNumber: next.stageNumber,
    },
    // 840: for 1 to 8 people.
    state: { ...began, beganBefore: state.beganWith, beganWith: game.inFront ? (state.beganWith + goOnBy(state, game)) % 840 : state.beganWith },
    events,
  }
}

const noPoints = ({ players, noPhone }) => ({ players: players.map(p => ({ ...p, score: 0 })), noPhone: noPhone.map(p => ({ ...p, score: 0 })) })

// Choosing a game or changing one of its settings, from any screen. The last one wins, but a game that can't be
// played now never takes the place of the chosen one.
function changeSetup(state, { ahead = false, ...change }, now, events) {
  const wanted = change.key === undefined && change.game !== state.settings.chosen ? state.games.get(change.game) : null
  const why = wanted ? missingFor(wanted, state).why : null
  if (why && !(ahead && why === 'players')) return { ok: false, status: 409, code: `needs-${why}`, state, events }
  const settings = changeSettings(state.games, state.settings, change)
  if (!settings) return { ok: false, status: 409, code: 'unknown-setting', state, events }
  events.push({ type: 'set-up-changed' })
  const next = { ...state, settings, lastActivityAt: now }
  // Another pace has levels of its own.
  return { ok: true, status: 200, reply: { settings }, state: change.key === 'pace' ? withinReach(next) : next, events }
}

// The screen before a game, for everybody. A game that only needs people opens all the same: there it says who's missing.
function openGame(state, game, now, events) {
  if (state.status === 'playing') return { ok: false, status: 409, code: 'not-now', state, events }
  const result = changeSetup(state, { game, ahead: true }, now, events)
  return result.ok ? { ...result, state: { ...result.state, before: true } } : result
}
// `started`: the first stage of a game that this same screen has just started. Back was pressed before it knew, so nothing was
// started at all: that game ends, the screen before it is there again, and whoever was to begin still does.
function closeGame(state, now, events, started = null) {
  if (state.status !== 'playing' || started !== state.gameSince) return toTheGames(state, now, events)
  const game = state.games.get(state.game.kind)
  return openGame(backToLobby({ ...state, ...noPoints(state), beganWith: state.beganBefore }, events), game.id, now, events)
}
const toTheGames = (state, now, events) => ({ ok: true, status: 200, reply: {}, state: { ...state, before: false, lastActivityAt: now }, events })

// Who's in has changed (who.mjs): `came` and `went` are the seats the game has to hear of.
function whoChanged(before, result, now, random, events) {
  if (!result.ok) {
    return { ok: false, status: 409, code: result.code, ...(result.code === 'room-full' ? { message: ROOM_FULL_MESSAGE } : {}), state: before, events }
  }
  let state = withinReach({ ...result.state, lastActivityAt: now })
  if (state.settings !== before.settings) events.push({ type: 'set-up-changed' })
  events.push({ type: 'who-changed', played: false })
  for (const seat of [result.went ?? []].flat()) {
    if (state.status === 'playing') state = leftGame(state, seat, 'left', now, random, events)
  }
  const { came } = result
  if (came && state.status === 'playing' && !(phoneGameOn(state) && came.tokenHash === null)) {
    state = playing(state).seat(state, came, 'joined', clockOf(state, now), random, events) ?? state
  }
  return { ok: true, status: 200, reply: {}, state, events }
}

const WHO = {
  'operator-in': (state, { person }) => comeIn(state, person),
  'person-in': (state, { person }) => comeIn(state, person),
  'operator-out': (state, { person }) => goOut(state, person),
  'person-out': (state, { person }) => goOut(state, person),
  'operator-guest': guestIn,
  'guest-in': guestIn,
}

// In a game a phone that plays, or is its camera, stays what it is. One that's nobody's can become somebody's.
function takePerson(state, phone, person, now, random, events) {
  const inUse = state.status === 'playing' && (!isRemote(phone) || [state.game.state?.camera, state.game.state?.thumb].includes(phone.id))
  if (inUse) return { ok: false, status: 409, code: 'not-now', state, events }
  if (person !== null && person !== 'guest' && !state.people.some(one => one.person === person) && !everyone(state).some(one => one.person === person)) {
    return { ok: false, status: 409, code: 'unknown-person', state, events }
  }
  const result = phoneIs(state, phone, person)
  // In a game on the phones somebody who was in all the time only comes into it now.
  const came = result.ok && phoneGameOn(state) && !isRemote(result.phone) ? result.phone : result.came
  const after = whoChanged(state, { ...result, came }, now, random, events)
  return after.ok ? { ...after, reply: { playerId: result.phone.id } } : after
}

// A new phone that's somebody's from the start, or nobody's.
function joinAs(state, { tokenHash, person, remote, connectionId, far, little }, now, random, events) {
  const isRight = far === undefined && little === undefined &&
    (remote === undefined ? typeof person === 'string' : remote === true && person === undefined)
  if (!isRight) return { ok: false, status: 400, code: 'invalid-person', state, events }
  const connection = typeof connectionId === 'string' && connectionId !== '' ? connectionId : `c${state.nextConnectionSeq}`
  const phone = { tokenHash, runs: false, connected: true, away: false, disconnectedAt: null, awayAt: null, connectionId: connection }
  const { state: added, remote: mine } = addRemote({ ...state, nextConnectionSeq: state.nextConnectionSeq + 1 }, phone)
  let next = added
  let id = mine.id
  if (person !== undefined) {
    const taken = takePerson(added, mine, person, now, random, events)
    if (!taken.ok) return { ...taken, state }
    next = taken.state
    id = taken.reply.playerId
  }
  const isHost = next.hostId === null
  if (isHost) {
    next = { ...next, hostId: id }
    events.push({ type: 'host-changed', hostId: id, reason: 'joined' })
  }
  const avatar = everyone(next).find(one => one.id === id)?.avatar ?? null
  const reply = { playerId: id, avatar, isHost, lateJoiner: state.status === 'playing', rejoined: false, connectionId: connection }
  return { ok: true, status: 200, reply, state: { ...next, lastActivityAt: now }, events }
}

const isReadyScreen = state => playing(state).isReadyScreen?.(state.game) ?? false

function leaveHowTo(state, now, random, events) {
  const next = goOn({ ...state, lastActivityAt: now }, clockOf(state, now), random, events)
  return { ok: true, status: 200, reply: { stageNumber: next.stageNumber }, state: next, events }
}

// It names the game, and a stage since that game began: a round that goes on while somebody reads the question changes
// nothing, and what comes late or twice stops no game that was started after it.
function stopGame(state, { game, stage }, now, events) {
  if (!Number.isInteger(stage)) return { ok: false, status: 400, code: 'invalid-stage', state, events }
  if (stage < state.gameSince) return { ok: false, status: 409, code: 'stage-changed', state, events }
  if (state.status !== 'playing' || state.game.kind !== game) return { ok: false, status: 409, code: 'not-now', state, events }
  return { ok: true, status: 200, reply: { stopped: true }, state: { ...backToLobby({ ...state, ...noPoints(state) }, events), lastActivityAt: now }, events }
}

// Play this one now. While a game is on, that one stops and the screen before the new one opens, where everybody sees what
// it is and who plays; the next "play" or "start" begins it. So it is when somebody or a phone is still missing, whatever
// is on. Whoever asked saw `stage`: nothing that began since then is stopped by it, so of two people who ask at the same
// moment the second one changes nothing. What can't be played stops nothing either.
function playNow(state, { game, stage, known }, by, now, random, events) {
  const refuse = (status, code) => ({ ok: false, status, code, state, events })
  if (!Number.isInteger(stage)) return refuse(400, 'invalid-stage')
  if (!state.games.has(game)) return refuse(400, 'invalid-game')
  if (stage < state.gameSince || stage > state.stageNumber) return refuse(409, 'stage-changed')
  const { why } = missingFor(state.games.get(game), state)
  if (why && why !== 'players') return refuse(409, `needs-${why}`)
  if (state.status === 'playing') {
    const opened = openGame(backToLobby({ ...state, ...noPoints(state) }, events), game, now, events)
    return { ...opened, reply: { game }, state: { ...opened.state, gameSince: opened.state.stageNumber } }
  }
  if (why) return { ...openGame(state, game, now, events), reply: { game } }
  const before = state.before && game === state.settings.chosen // That screen said nothing about another game.
  const started = startGame({ ...state, before, settings: { ...state.settings, chosen: game } }, by, now, random, events, { known: known === true })
  if (!started.ok) return { ...started, state }
  events.push({ type: 'set-up-changed' })
  return started
}

// They name the game, so what comes late does nothing to the next one. Twice is once.
function pauseGame(state, { game, choosing }, now, events) {
  if (state.status !== 'playing' || state.game.kind !== game) return { ok: false, status: 409, code: 'not-now', state, events }
  const why = choosing ? 'choosing' : state.pause?.why ?? 'asked'
  return { ok: true, status: 200, reply: { paused: why }, state: { ...standStill(state, why, now), lastActivityAt: now }, events }
}

// What waits for a phone goes on with the phone, and with nothing else.
function resumeGame(state, { game }, now, events) {
  if (state.status !== 'playing' || state.game.kind !== game || state.pause?.why === 'away') return { ok: false, status: 409, code: 'not-now', state, events }
  return { ok: true, status: 200, reply: { paused: null }, state: { ...goOnPlaying(state, now), lastActivityAt: now }, events }
}

// Nothing is skipped while it stands still, for whatever reason.
const canSkip = (state, by, now) => !state.pause && Boolean(playing(state)?.canSkip?.(state, clockOf(state, now), by))

function skipRound(state, by, notNowCode, now, random, events) {
  const game = playing(state)
  if (!canSkip(state, by, now)) return { ok: false, status: 409, code: notNowCode, state, events }
  const next = { ...game.skip(state, clockOf(state, now), random, by, events), lastActivityAt: now }
  return { ok: true, status: 200, reply: { skipped: true, stageNumber: next.stageNumber }, state: next, events }
}

export function createRoomState({ now, random, packs: rawPacks, avatars = DEFAULT_AVATARS, settings, modules = [], id = 'room', used = {}, photos = [], year, howToMs = 0, nobodyMs = NOBODY_MS, people = [], tonight = [], lastPlayed = [], medals = null, played = null, progress = {} }) {
  assertNow(now)
  const packsResult = validatePacks(rawPacks)
  if (!packsResult.ok) {
    throw new Error(`Invalid packs: ${packsResult.code} (${packsResult.message})`)
  }
  const avatarsResult = validateAvatars(avatars)
  if (!avatarsResult.ok) {
    throw new Error(`Invalid avatars: ${avatarsResult.message}`)
  }
  const games = createGames({ modules, packs: packsResult.packs, year })
  const code = generateRoomCode(random)
  const state = {
    id,
    code,
    status: 'lobby',
    closeReason: null,
    stageNumber: 1,
    gameSince: 1, // the first stage of the game that is or was on
    createdAt: now,
    lastNow: now,
    lastActivityAt: now,
    avatars: avatarsResult.avatars,
    packs: packsResult.packs,
    games,
    settings: readSettings(games, settings),
    players: [], // who.mjs has these three.
    noPhone: [],
    remotes: [],
    people, // Of the house: [{ person, name, avatar, colorSlot, little }].
    known: {}, // Who has which place: who.mjs.
    lastPlayed, // Who of them played last time.
    played, // What this house plays, as in shelf.mjs. null: nobody keeps it.
    progress, // How far each of them is in a game with levels, as in people.mjs, and a guest by their `who`. In no view and no answer.
    medals, // How many games each of them has won tonight, { h0: 2 }. null: nobody counts.
    before: false, // The screen before the chosen game is open.
    beganWith: 0, // So not always the same people begin.
    beganBefore: 0, // And what that was before the last start, which can be taken back.
    removedTokenHashes: new Set(),
    nextPlayerSeq: 1,
    nextRemoteSeq: 1,
    nextConnectionSeq: 1,
    hostId: null,
    lent: [], // whose crown it was before they went away, first to last
    game: null,
    lastResult: null,
    howToMs,
    nobodyMs,
    quietSince: now, // standstill.mjs has these three.
    pause: null,
    still: 0,
    leavingAt: null,
    house: undefined, // The house's camera: { rev, name, doing }, null for none, or undefined where the server has no camera page.
    photos, // Names and years to be guessed: in no view, no answer and no event.
    used, // What each game has used up (module-game.mjs). Still here once closed, for the next room. In no view and no answer.
    kept: {}, // What each game keeps for its next start in this room only (module-game.mjs). In no view and no answer.
  }
  // Side by side was for those who were in then.
  const start = people.length > 0 && tonight.length < 2 ? { ...state, settings: sideBySide(state, false) } : state
  return tonight.reduce((before, place) => comeIn(before, place).state ?? before, start)
}

export function stepRoom(state, command, now, random) {
  const result = take(state, command, now, random)
  return { ...result, state: settle(result.state, now, goesByItself) }
}

function take(state, command, now, random) {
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

  if (command.type === 'photos') {
    const told = { ...cur, photos: command.photos }
    return { ok: true, status: 200, state: playing(told)?.photos?.(told, clockOf(told, now), random, events) ?? told, events }
  }

  if (command.type === 'people') {
    const isGone = who => PEOPLE.includes(who) && !command.people.some(({ person }) => person === who)
    const progress = Object.fromEntries(Object.entries(cur.progress).filter(([who]) => !isGone(who)))
    const told = { ...cur, progress, ...(command.medals === undefined ? {} : { medals: command.medals }) }
    return { ...whoChanged(told, tellPeople(told, command.people), now, random, events), reply: undefined }
  }

  if (command.type === 'house-camera') {
    const told = { ...cur, house: command.camera }
    return { ok: true, status: 200, state: playing(told)?.house?.(told, cur.house, clockOf(told, now), random, events) ?? told, events }
  }

  // Before anything else looks at it. What's refused here was on its way when somebody paused, so the pages say nothing.
  if (isPlay(command) && takesNoPlay(cur)) {
    return { ok: false, status: 409, code: GAME_COMMANDS.has(command.type) ? 'wrong-stage' : 'not-now', state: cur, events }
  }

  if (command.type === 'house-act') {
    const game = playing(cur)
    if (!game?.houseAct || !cur.house) return { ok: false, status: 409, code: 'not-now', state: cur, events }
    const result = game.houseAct(cur, command, clockOf(cur, now), random, events)
    if (!result.ok) return { ...result, state: cur, events }
    return { ok: true, status: 200, reply: result.reply, state: { ...result.state, lastActivityAt: now }, events }
  }

  if (command.type === 'far') {
    const { refuse, state: next } = openOrClose(cur, command.open)
    return refuse ? { ok: false, status: 409, code: refuse, state: cur, events } : { ok: true, status: 200, state: next, events }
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

  if (command.type === 'choose' || command.type === 'set-up') {
    const { type, ...change } = command
    // A `set-up` without its key would otherwise count as `choose`.
    if (type === 'set-up' && change.key === undefined) return { ok: false, status: 409, code: 'unknown-setting', state: cur, events }
    return changeSetup(cur, change, now, events)
  }

  if (command.type === 'operator-continue') {
    const isThis = cur.status === 'playing' && cur.game.kind === command.game
    if (isThis && isReadyScreen(cur)) return skipRound(cur, 'operator', 'not-now', now, random, events)
    if (!isThis || !isHowTo(cur)) return { ok: false, status: 409, code: 'not-now', state: cur, events }
    return leaveHowTo(cur, now, random, events)
  }

  if (command.type === 'world') {
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) return { ...stageCheck, state: cur, events }
    const game = playing(cur)
    if (!game?.live) return { ok: false, status: 409, code: 'not-now', state: cur, events }
    if (command.error) throw command.error
    if (command.told !== undefined) return { ok: true, status: 200, state: game.worldTold(cur, command.told, clockOf(cur, now), random, events), events }
    const next = game.worldOver(cur, command.outcome, clockOf(cur, now), random, events)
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
    if (command.game !== undefined && command.game !== cur.settings.chosen) {
      return { ok: false, status: 409, code: 'game-changed', state: cur, events }
    }
    return startGame(cur, 'owner', now, random, events)
  }

  if (command.type === 'operator-skip') {
    if (!Number.isInteger(command.stage)) {
      return { ok: false, status: 400, code: 'invalid-stage', state: cur, events }
    }
    const stageCheck = checkStage(cur, command.stage, { mismatchCode: 'stage-changed', command: 'skip' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    if (command.game !== undefined && command.game !== cur.game?.kind) return { ok: false, status: 409, code: 'game-changed', state: cur, events }
    return skipRound(cur, 'owner', 'not-now', now, random, events)
  }

  if (command.type === 'operator-open') return openGame(cur, command.game, now, events)
  if (command.type === 'operator-back') return closeGame(cur, now, events, command.started)
  if (command.type.startsWith('operator-') && WHO[command.type]) return whoChanged(cur, WHO[command.type](cur, command), now, random, events)

  if (command.type === 'operator-stop') return stopGame(cur, command, now, events)
  if (command.type === 'operator-play') return playNow(cur, command, 'owner', now, random, events)
  if (command.type === 'operator-pause') return pauseGame(cur, command, now, events)
  if (command.type === 'operator-go-on') return resumeGame(cur, command, now, events)

  if (command.type === 'operator-remove') {
    const stageCheck = command.stage === undefined
      ? { ok: true }
      : checkStage(cur, command.stage, { mismatchCode: 'stage-changed' })
    if (!stageCheck.ok) {
      return { ...stageCheck, state: cur, events }
    }
    if (typeof command.targetPlayerId !== 'string' || command.targetPlayerId === '') {
      return { ok: false, status: 400, code: 'invalid-target', state: cur, events }
    }
    const target = everyone(cur).find(p => p.id === command.targetPlayerId)
    if (!target) {
      return { ok: false, status: 409, code: 'unknown-player', state: cur, events }
    }
    return takeOut(cur, target, now, random, events)
  }

  if (command.type === 'room-info') {
    const code = normalizeRoomCode(command.code)
    if (!code || code !== cur.code) {
      return { ok: false, status: 404, code: 'wrong-code', state: cur, events }
    }
    const takenAvatars = everyone(cur).map(p => p.avatar)
    const full = everyone(cur).length >= MAX_SEATS
    return {
      ok: true,
      status: 200,
      reply: {
        code: cur.code,
        status: cur.status,
        avatars: [...cur.avatars],
        takenAvatars,
        full,
        seatsLeft: Math.max(0, MAX_SEATS - everyone(cur).length),
        ...(cur.noPhone.length > 0 ? { noPhone: cur.noPhone.map(({ person, name, avatar }) => ({ person, name, avatar })) } : {}),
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
    const existing = phoneWith(cur, command.tokenHash)
    if (existing) {
      const connectionId = typeof command.connectionId === 'string' && command.connectionId !== ''
        ? command.connectionId
        : existing.connectionId
      const back = withPhone(cur, existing.id, { connected: true, away: false, disconnectedAt: null, awayAt: null, connectionId })
      const nextState = { ...crownBack(cur, existing.id, events), ...back, lastActivityAt: now }
      return {
        ok: true,
        status: 200,
        reply: {
          playerId: existing.id,
          avatar: existing.avatar,
          isHost: existing.id === nextState.hostId,
          rejoined: true,
          connectionId,
        },
        state: (existing.away && !isRemote(existing) && playing(nextState)?.seat(nextState, existing, 'back', clockOf(nextState, now), random, events)) || nextState,
        events,
      }
    }

    if (command.far !== undefined && (command.far !== true || !canSitDown(cur))) {
      return { ok: false, status: 409, code: 'not-now', state: cur, events }
    }
    if (command.little !== undefined && typeof command.little !== 'boolean') {
      return { ok: false, status: 400, code: 'invalid-little', state: cur, events }
    }
    if (command.person !== undefined || command.remote !== undefined) return joinAs(cur, command, now, random, events)
    if (everyone(cur).length >= MAX_SEATS) {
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
    if (everyone(cur).some(p => p.avatar === command.avatar)) {
      return {
        ok: false,
        status: 409,
        code: 'avatar-taken',
        details: { takenAvatars: everyone(cur).map(p => p.avatar) },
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
      colorSlot: freeColorSlot(everyone(cur)),
      name: null,
      little: command.little === true,
      runs: false, // a family phone that may run games
      score: 0,
      joinedOrder: playerSeq,
      connected: true,
      away: false,
      disconnectedAt: null,
      awayAt: null,
      connectionId,
      ...(command.far ? { far: true } : {}),
    }

    const becameHost = cur.hostId === null && !isFar(newPlayer)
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
      state: playing(nextState)?.seat(nextState, newPlayer, 'joined', clockOf(nextState, now), random, events) ?? nextState,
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
  const player = phoneWith(cur, command.tokenHash)
  if (!player) {
    return { ok: false, status: 404, code: 'unknown-player', state: cur, events }
  }
  if (mayNot(player, command.type)) {
    return { ok: false, status: 403, code: 'not-from-afar', state: cur, events }
  }

  if (command.type === 'connect') {
    if (isFar(player) && !player.connected && !canSitDown(cur)) return { ok: false, status: 409, code: 'not-now', state: cur, events }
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

    const back = withPhone(cur, player.id, { connected: true, away: false, disconnectedAt: null, awayAt: null, connectionId: nextConnId })

    const crowned = crownBack(cur, player.id, events)

    if (!player.connected) {
      events.push({ type: 'player-connected', playerId: player.id })
    }

    const nextState = {
      ...crowned,
      ...back,
      nextConnectionSeq: cur.nextConnectionSeq + 1,
      // Somebody opened their phone again. A line that only blinked says nothing about anybody.
      ...(player.away && cur.quietSince !== null ? { quietSince: now } : {}),
    }

    return {
      ok: true,
      status: 200,
      reply: {
        playerId: player.id,
        connectionId: nextConnId,
        replacedTab: replacingActiveTab,
        isHost: player.id === nextState.hostId,
      },
      state: (!player.connected && !isRemote(player) && playing(nextState)?.seat(nextState, player, 'back', clockOf(nextState, now), random, events)) || nextState,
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
    events.push({ type: 'player-disconnected', playerId: player.id })
    return {
      ok: true,
      status: 200,
      reply: { disconnected: true },
      state: { ...cur, ...withPhone(cur, player.id, { connected: false, disconnectedAt: now }) },
      events,
    }
  }

  if (command.type === 'be') return takePerson(cur, player, command.person, now, random, events)

  if (['person-in', 'person-out', 'guest-in', 'open-game', 'close-game'].includes(command.type)) {
    if (player.id !== cur.hostId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    if (WHO[command.type]) return whoChanged(cur, WHO[command.type](cur, command), now, random, events)
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) return { ...stageCheck, state: cur, events }
    return command.type === 'open-game' ? openGame(cur, command.game, now, events) : closeGame(cur, now, events)
  }

  // A person of the house has their name from the list, and a phone that's nobody's has none.
  if (['set-name', 'set-avatar'].includes(command.type) && (isRemote(player) || (player.person && !player.person.startsWith('g')))) {
    return { ok: false, status: 409, code: 'not-now', state: cur, events }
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

  // A family phone that may run games came in, or came back, by a tap on Play. It chooses. Only another one of those
  // keeps the crown, while its game is on.
  if (command.type === 'run-games') {
    const host = phonesOf(cur).find(p => p.id === cur.hostId)
    const runs = withPhone(cur, player.id, { runs: true })
    if (host?.id === player.id || (cur.status === 'playing' && host?.runs && host.connected)) {
      return { ok: true, status: 200, reply: { isHost: host.id === player.id }, state: { ...cur, ...runs }, events }
    }
    events.push({ type: 'host-changed', hostId: player.id, reason: 'family' })
    const lent = [...cur.lent, ...(host && !host.connected ? [host.id] : [])].filter(id => id !== player.id)
    return { ok: true, status: 200, reply: { isHost: true }, state: { ...cur, ...runs, hostId: player.id, lent }, events }
  }

  // Between games only: a game may have handed the animals out already.
  if (command.type === 'set-avatar') {
    const { avatar } = command
    if (cur.status === 'playing') return { ok: false, status: 409, code: 'not-now', state: cur, events }
    if (typeof avatar !== 'string' || !cur.avatars.includes(avatar)) return { ok: false, status: 400, code: 'invalid-avatar', state: cur, events }
    if (everyone(cur).some(p => p.id !== player.id && p.avatar === avatar)) {
      return { ok: false, status: 409, code: 'avatar-taken', details: { takenAvatars: everyone(cur).map(p => p.avatar) }, state: cur, events }
    }
    events.push({ type: 'player-avatar-changed', playerId: player.id, avatar })
    const players = cur.players.map(p => (p.id === player.id ? { ...p, avatar } : p))
    return { ok: true, status: 200, reply: { avatar }, state: { ...cur, players, lastActivityAt: now }, events }
  }

  if (command.type === 'set-little') {
    const { targetPlayerId, little } = command
    // Everybody says it about themselves, as when they joined.
    if (player.id !== cur.hostId && player.id !== targetPlayerId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    if (typeof little !== 'boolean') return { ok: false, status: 400, code: 'invalid-little', state: cur, events }
    if (!everyone(cur).some(p => p.id === targetPlayerId)) {
      return { ok: false, status: 404, code: 'player-not-found', state: cur, events }
    }
    const change = p => (p.id === targetPlayerId ? { ...p, little } : p)
    const state = { ...cur, players: cur.players.map(change), noPhone: cur.noPhone.map(change), lastActivityAt: now }
    return { ok: true, status: 200, reply: { little }, state, events }
  }

  // "Yes, we're still here", from any phone.
  if (command.type === 'stay') return { ok: true, status: 200, reply: {}, state: { ...cur, lastActivityAt: now }, events }

  if (['let-choose', 'stop-game', 'end-games', 'play-game', 'list-games', 'pause-game', 'go-on'].includes(command.type)) {
    if (player.id !== cur.hostId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    if (command.type === 'play-game') return playNow(cur, command, 'crown', now, random, events)
    if (command.type === 'pause-game') return pauseGame(cur, command, now, events)
    if (command.type === 'go-on') return resumeGame(cur, command, now, events)
    // During a game the view has no room for them, so the phone asks when somebody wants to see them.
    if (command.type === 'list-games') return { ok: true, status: 200, reply: { games: gamesWithIcons(cur) }, state: cur, events }
    if (command.type === 'end-games') {
      return { ok: true, status: 200, reply: { closed: true }, state: closeState(cur, 'tv-end-game', events), events }
    }
    if (command.type === 'stop-game') {
      return stopGame(cur, command, now, events)
    }
    const target = phonesOf(cur).find(p => p.id === command.targetPlayerId)
    if (!target) return { ok: false, status: 404, code: 'player-not-found', state: cur, events }
    if (isFar(target)) return { ok: false, status: 409, code: 'not-from-afar', state: cur, events }
    if (!target.connected) return { ok: false, status: 409, code: 'player-away', state: cur, events }
    if (target.id === player.id) return { ok: true, status: 200, reply: { hostId: player.id }, state: cur, events } // They choose already.
    events.push({ type: 'host-changed', hostId: target.id, reason: 'given' })
    return { ok: true, status: 200, reply: { hostId: target.id }, state: { ...cur, hostId: target.id, lent: [], lastActivityAt: now }, events }
  }

  if (command.type === 'leave') {
    events.push({ type: 'player-left', playerId: player.id })
    const nextState = handlePlayerDeparture(cur, player, false, now, random, events)
    if (player.person) events.push({ type: 'who-changed', played: false })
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
    const target = everyone(cur).find(p => p.id === command.targetPlayerId)
    if (!target) {
      return { ok: false, status: 404, code: 'player-not-found', state: cur, events }
    }
    return takeOut(cur, target, now, random, events)
  }

  // The phone that chooses went back to the games, so the TV shows them too. Nothing is chosen yet.
  if (command.type === 'another-game') {
    if (player.id !== cur.hostId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) return { ...stageCheck, state: cur, events }
    if (cur.status !== 'results') return { ok: false, status: 409, code: 'wrong-stage', state: cur, events }
    return { ok: true, status: 200, reply: { choosing: true }, state: { ...cur, lastActivityAt: now, lastResult: { ...cur.lastResult, choosing: true } }, events }
  }

  if (command.type === 'choose-game' || command.type === 'set-option' || command.type === 'continue') {
    if (player.id !== cur.hostId) return { ok: false, status: 403, code: 'not-host', state: cur, events }
    const stageCheck = checkStage(cur, command.stage)
    if (!stageCheck.ok) return { ...stageCheck, state: cur, events }
    if (command.type === 'continue') {
      if (!isHowTo(cur)) return { ok: false, status: 409, code: 'wrong-stage', state: cur, events }
      return leaveHowTo(cur, now, random, events)
    }
    const { game, key, value } = command
    // Without its key, `set-option` would otherwise count as choosing.
    if (command.type === 'set-option' && key === undefined) return { ok: false, status: 409, code: 'unknown-setting', state: cur, events }
    return changeSetup(cur, { game, key, value }, now, events)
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
    const { game, packId } = command
    let { settings } = cur
    if (packId !== undefined) {
      settings = changeSettings(cur.games, settings, { game, key: 'pack', value: packId })
      if (!settings) return { ok: false, status: 400, code: 'invalid-pack', state: cur, events }
    }
    const started = startGame({ ...cur, settings: { ...settings, chosen: game } }, 'crown', now, random, events, { known: command.known === true })
    if (!started.ok) return { ...started, state: cur }
    events.push({ type: 'set-up-changed' })
    return started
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
    const result = act(cur, player, command, clockOf(cur, now), events)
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
    const result = game.act(cur, player, command, clockOf(cur, now), random, events)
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

// On a phone that's nobody's while the others play on theirs.
const watching = (state, { id }, clock) => ({
  game: state.game.kind,
  title: state.games.get(state.game.kind).title,
  stage: 'watching',
  canSkip: id === state.hostId && canSkip(state, 'crown', clock),
})

// A phone that plays also hears what its thumb will do, as in the how-to, and the one that chooses whether it may write
// somebody down.
function whoView(state, player) {
  const game = chosenGame(state)
  const { before } = beforeOf(state, iconOf(game))
  const thumb = player && !isRemote(player) && !game.inFront && game.thumb
  const canAdd = player?.runs && player.id === state.hostId
  return { ...peopleView(state), ...(before ? { before: { ...before, ...(thumb ? { thumb } : {}), ...(canAdd ? { canAdd } : {}) } } : {}) }
}

// The house's camera, for the lists of games at home: who chooses is never somebody far away.
const houseView = ({ house }) => (house === undefined ? {} : { house })

export function viewFor(state, viewer, now = state.lastNow) {
  assertNow(now)
  if (!viewer || typeof viewer !== 'object') {
    throw new TypeError('viewer must be an object')
  }

  if (viewer.role === 'tv') {
    if (state.status === 'closed') {
      return { viewer: 'tv', status: 'closed', reason: state.closeReason }
    }
    const players = publicPlayers(state)
    const packs = packSummaries(state.packs)
    const leaving = leavingSince(state)
    const clock = clockOf(state, now)
    // Somebody looks at the games over the one that's on. That one waits, so what it shows isn't sent.
    const isChoosing = state.pause?.why === 'choosing'
    const base = {
      viewer: 'tv',
      status: state.status,
      stageNumber: state.stageNumber,
      code: state.code,
      seatsMax: MAX_SEATS,
      players,
      ...(leaving === null ? {} : { leaving: true, leavingInMs: Math.max(0, leaving + LEAVING_MS - now), ...(phonesOf(state).some(p => p.connected) ? { phone: true } : {}) }),
      ...(state.pause ? { paused: state.pause.why } : {}),
      ...(state.status === 'playing' && !isChoosing
        ? { canSkip: canSkip(state, 'owner', now) }
        : {
            setup: {
              chosen: state.settings.chosen,
              packKind: packOf(state, state.settings.chosen)?.kind ?? null,
              options: optionsNow(state),
              games: gamesWithIcons(state),
            },
            ...houseView(state),
            ...(isChoosing ? {} : whoView(state)),
          }),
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
        ...(state.lastResult.choosing ? { choosing: true } : {}),
        ...againstComputer(state),
        ...(state.games.get(state.lastResult.game)?.manifest?.look ? { look: true } : {}),
        standings: currentResultsStandings(state),
        ...resultsMoment(state),
        ...(medalsOf(state).length > 0 ? { medals: medalsOf(state) } : {}),
      }
    }
    // playing
    if (isChoosing) return { ...base, stage: 'choosing', game: state.game.kind, title: state.games.get(state.game.kind).title }
    return {
      ...base,
      ...playing(state).tv(state, clock),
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
      ? phoneWith(state, viewer.tokenHash)
      : phonesOf(state).find(p => p.id === viewer.playerId)
    if (!player) {
      return {
        viewer: 'player',
        status: 'unjoined',
        // Somebody who's in without a phone can still have this one.
        ...(everyone(state).length >= MAX_SEATS && state.noPhone.length === 0 ? { full: true, message: ROOM_FULL_MESSAGE } : { full: false }),
      }
    }

    const isHost = player.id === state.hostId
    const connectedCount = state.players.filter(p => p.connected).length
    const you = {
      id: player.id,
      avatar: player.avatar,
      colorSlot: player.colorSlot,
      name: player.name,
      little: player.little,
      score: shownScore(state, player),
      isHost,
      connected: player.connected,
      away: player.away,
      ...(player.person ? { person: player.person } : {}),
      ...(isRemote(player) ? { remote: true } : {}),
    }
    const chosen = chosenGame(state)
    const crown = phonesOf(state).find(p => p.id === state.hostId)
    const missing = missingFor(chosen, state)
    const { uses, plays } = factsOf(chosen, MAX_SEATS)
    const base = {
      viewer: 'player',
      status: state.status,
      stageNumber: state.stageNumber,
      you,
      ...(leavingSince(state) === null ? {} : { leaving: true }),
      ...(state.pause ? { paused: state.pause.why } : {}),
      setup: {
        game: chosen.id,
        title: chosen.title,
        icon: iconOf(chosen),
        uses,
        plays,
        ok: missing.why === null,
        ...missing,
        packKind: packOf(state, chosen.id)?.kind ?? null,
        needed: chosen.min,
        crown: crown ? { id: crown.id, name: crown.name, avatar: crown.avatar } : null,
        ...(isHost ? { little: everyone(state).filter(p => p.little).map(p => p.id) } : {}),
        ...(isHost && state.status !== 'playing'
          ? { games: gamesWithIcons(state), options: optionsNow(state) }
          : {}),
      },
      ...(isHost && state.status !== 'playing' ? houseView(state) : {}),
      ...(isHost || (state.before && !isFar(player)) ? { players: publicPlayers(state) } : {}),
      ...(state.status !== 'playing' ? { takenAvatars: everyone(state).map(p => p.avatar) } : {}),
      ...(state.status !== 'playing' && !isFar(player) ? whoView(state, player) : {}),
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
        score: shownScore(state, player),
        ...againstComputer(state),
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
    const shown = isRemote(player) && phoneGameOn(state) && !isHowTo(state)
      ? watching(state, player, clockOf(state, now)) : { ...playing(state).phone(state, player, clockOf(state, now)) }
    if (state.pause) { // No button for what a pause refuses.
      delete shown.canSkipDrawing
      if (shown.canSkip) shown.canSkip = false
    }
    return {
      ...base,
      ...(playing(state).manifest ? { players: publicPlayers(state) } : {}),
      ...shown,
    }
  }

  // The house's camera has no seat and hears of nothing but the game it's wanted for.
  if (viewer.role === 'camera') {
    const game = state.house && playing(state)
    if (!game?.housePhone) return { viewer: 'camera', status: 'waiting' }
    return { viewer: 'camera', status: 'playing', stageNumber: state.stageNumber, ...game.housePhone(state, clockOf(state, now)) }
  }

  throw new TypeError(`Unknown viewer role: ${viewer.role}`)
}

// With `onProblem`, a rule that throws ends its game with the scores so far and the evening goes on.
// Without it the error comes out, which is what a test wants.
export function createRoom({ onProblem = null, ...options }) {
  let state = createRoomState(options)
  let broken = false // A view threw. The game ends at the next step, which is due at once.

  // Also during its how-to, because its start is what may break then.
  const inModule = () => {
    const game = state.status === 'playing' && state.games.get(state.game.kind)
    return game?.manifest ? game : null
  }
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
      const starting = command?.type === 'operator-start' ? state.settings.chosen : command?.game
      if (!state.games.get(starting)?.manifest) throw error
      onProblem(starting, error)
      return { ok: false, status: 409, code: 'game-problem', state, events: [] }
    }
  }

  // A game is over, whichever way: whoever won it has one more.
  function count(result) {
    const { state: after, events } = result
    if (!after.medals || state.status === 'results' || after.status !== 'results') return result
    const won = winnersOf(currentResultsStandings(after), everyone(after))
    if (won.length === 0) return result
    const medals = { ...after.medals, ...Object.fromEntries(won.map(person => [person, (after.medals[person] ?? 0) + 1])) }
    return { ...result, state: { ...after, medals }, events: [...events, { type: 'won', people: won }] }
  }

  function dispatch(command, now, random = options.random) {
    const result = count(step(command, now, random))
    state = result.state
    return result
  }

  // What only looks at the game. When the rules throw, the game ends at the next step.
  function look(fn, instead) {
    try {
      return fn()
    } catch (error) {
      if (!onProblem || !inModule()) throw error
      if (!broken) onProblem(inModule().id, error)
      broken = true
      return instead()
    }
  }

  return {
    getState: () => state,
    canSkip: () => look(() => canSkip(state, 'owner', state.lastNow), () => false),
    nextDeadline: () => (broken && inModule() ? state.lastNow : nextDeadline(state)),
    stepEndsAt: () => (broken && inModule() ? state.lastNow : dueAt(state, playing(state)?.deadline(state.game) ?? null)), // Of the game alone.
    dispatch,
    tick: (now, random) => dispatch({ type: 'tick' }, now, random),
    view: (viewer, now = state.lastNow) =>
      look(() => viewFor(state, viewer, now), () => viewFor(ended([]), viewer, now)),
  }
}
