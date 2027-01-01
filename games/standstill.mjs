// When a game stands still, who it needs, and when an evening is over. Pure, and the one place for all three: the room
// (room.mjs) calls settle() after everything that happens.
//
// WHO IT NEEDS. A player isn't a phone. In front of the camera nobody holds one: a seat counts there until somebody
// gives it up, whatever its phone does, and whoever stands in front of the house's camera is one more. A game on the
// phones needs the phones.
//
// STANDING STILL. `state.pause` is { at, why, stage }, or null. `stage` is where it began:
//   asked     somebody paused it, on the family's page or the phone that chooses
//   choosing  somebody looks at the games on the TV. What's under them waits
//   away      a game on the phones, and without the ones that have gone there are too few. It goes on by itself as soon
//             as enough are back. After WAIT_MS it ends with the points so far
// A game has a clock of its own, which is the room's without the time it stood still (`state.still`). Its rules only
// ever get that one, so whatever they wait for is as far away after a pause as it was before. Another game ends a pause,
// and a round that changes because somebody left doesn't.
//   While somebody asked for it or looks at the games, the room takes no play from anybody: no tap, no hands up, no skip.
//   Only what ends the pause or the game does anything (takesNoPlay). Otherwise one late tap would end it for everybody.
//
// WHEN IT'S OVER. While a round or any other step of a game goes by itself, never: every one of those ends by itself.
// Otherwise it's so long since the last sign of anybody: a tap, a key, or the end of a game they played.

import { phonesOf } from './who.mjs'

// As long as a phone call, the door, or a battery that needs its charger.
export const WAIT_MS = 5 * 60_000
export const waitEndsAt = ({ pause }) => (pause?.why === 'away' ? pause.at + WAIT_MS : null)

// How many there are for this game. `isHere` says which phones count, where a game needs them.
export const howMany = (game, { players, noPhone = [], house }, isHere) =>
  (game.inFront ? players.length + noPhone.length + (house ? 1 : 0) : players.filter(isHere).length)

const gameOn = state => (state.status === 'playing' ? state.games.get(state.game.kind) : null)

// Whose phone a game in front of the camera is played with: as the thumb, or as the camera where the house has none.
const phoneInUse = ({ game: { state }, ...room }) => {
  const id = state?.thumb ?? state?.camera ?? null
  return phonesOf(room).some(phone => phone.id === id) ? id : null
}

// Somebody plays in front of the house's camera right now, or could.
export const isFreeOfPhones = state => Boolean(gameOn(state)?.inFront && state.house) && phoneInUse(state) === null

// Whether it matters that this player's phone is here. Whoever only plays in front of somebody's camera is never away.
export const needsPhoneOf = (state, { id }) => !gameOn(state)?.inFront ||
  (!isFreeOfPhones(state) && [null, id].includes(phoneInUse(state)))

export const waitsForPhone = state => gameOn(state) !== null && !isFreeOfPhones(state) && state.players.some(({ away }) => away) &&
  state.players.filter(({ away }) => !away).length < gameOn(state).min

export const takesNoPlay = ({ pause }) => pause?.why === 'asked' || pause?.why === 'choosing'

export const clockOf = ({ pause, still }, now) => (pause ? pause.at : now) - still
// When something due on the game's clock comes, on the room's. Never, as long as it stands still. With parts of a
// millisecond the sum may come out a hair too early, and then the game would still say "not yet" when the room calls.
export function dueAt({ pause, still }, due) {
  if (pause || due === null) return null
  const at = due + still
  return at - still < due ? at + 0.001 : at
}

export const standStill = (state, why, now) => ({ ...state, pause: { at: state.pause?.at ?? now, why, stage: state.pause?.stage ?? state.stageNumber } })
export const goOnPlaying = (state, now) => (state.pause ? { ...state, pause: null, still: state.still + now - state.pause.at } : state)

// `goesByItself` tells whether the game's next step comes without anybody.
export function settle(state, now, goesByItself) {
  if (state.status === 'closed') return state
  let next = state
  if (next.pause && (gameOn(next) === null || next.pause.stage < next.gameSince)) next = goOnPlaying(next, now)
  const waits = waitsForPhone(next)
  if (waits && !next.pause) next = standStill(next, 'away', now)
  else if (!waits && next.pause?.why === 'away') next = goOnPlaying(next, now)
  const isQuiet = !(gameOn(next) && !next.pause && goesByItself(next))
  if (isQuiet === (next.quietSince !== null)) return next
  return { ...next, quietSince: isQuiet ? now : null }
}
