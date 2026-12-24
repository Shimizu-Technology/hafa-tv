// Small helpers for rules.mjs: the parts of "the same in every game" that need to know a game's rounds.

export { shuffle } from './packs.mjs'

// Who plays the round that starts now. Whoever joins later isn't on the list, so they wait for the next one.
export const whoPlays = seats => seats.filter(seat => !seat.away).map(seat => seat.id)

// Little player counts from the start of a round, so keep this list in the round as well.
export const littleOnes = seats => seats.filter(seat => seat.little).map(seat => seat.id)

// Nobody left to wait for: everyone in the round who is still here is done. With nobody connected the clock runs on.
export function allDone(seats, ids, isDone) {
  const here = seats.filter(seat => ids.includes(seat.id) && !seat.away)
  return here.some(seat => seat.connected) && here.every(seat => isDone(seat.id))
}
