// Whose turn it is in front of the camera, and who's next. Pure, and for every game where fewer play at once than are in:
// games/body/body.mjs and Pier Run go by it, and any other game with people in front of a camera can.
//
//   newTurns(ids, sides)   the order, and how many stand there at once: 1 or 2
//   upNow(turns)           who plays now: one or two ids, the left one first. [] without anybody
//   upNext(turns)          who plays after them, or [] when it's the same again
//   tookTurn(turns)        they have played
//   without(turns, id)     somebody left, and null when that was the last one
//   withOne(turns, id)     somebody came, and is the last of this time around
//   isRoundOver(turns)     everybody has played as often as everybody else
//   groups(turns)          how many turns it takes until everybody has had one
//   roundsFor(turns, most), isLastOf(turns, round, most)   where a game has `most` rounds
//   nextAfter(turns, up, round, most)   who comes once `up` have played round number `round`: nobody after the last one
//   firstTime(ids, sides)  all the turns of the first time around, to show before a game
//
// Everybody gets as many turns as everybody else, so with an odd number one of them stands alone. Side by side, the next
// time around begins one further, so that's somebody else, and nobody is always with the same.
//
// The state is plain: { order, sides, had: { id: turns taken } }.

export const newTurns = (ids, sides) => ({ order: [...ids], sides, had: Object.fromEntries(ids.map(id => [id, 0])) })

export const isRoundOver = ({ order, had }) => new Set(order.map(id => had[id])).size <= 1
export const groups = ({ order, sides }) => Math.ceil(order.length / sides)

export function upNow({ order, sides, had }) {
  if (order.length === 0) return []
  const time = Math.min(...order.map(id => had[id]))
  const from = sides > 1 && order.length > sides ? time % order.length : 0
  return [...order.slice(from), ...order.slice(0, from)].filter(id => had[id] === time).slice(0, sides)
}

// `who` are others than those whose turn it was: somebody took it with a thumb.
export function tookTurn(turns, who = upNow(turns)) {
  const up = who.filter(id => turns.order.includes(id))
  return { ...turns, had: { ...turns.had, ...Object.fromEntries(up.map(id => [id, turns.had[id] + 1])) } }
}

export function upNext(turns) {
  const [now, next] = [upNow(turns), upNow(tookTurn(turns))]
  return turns.order.length > turns.sides ? next : next.filter(id => !now.includes(id))
}

export function without(turns, id) {
  const { [id]: _, ...had } = turns.had
  const order = turns.order.filter(other => other !== id)
  return order.length === 0 ? null : { ...turns, order, had }
}

export function withOne(turns, id) {
  if (turns.order.includes(id)) return turns
  const time = Math.min(...turns.order.map(other => turns.had[other]))
  return { ...turns, order: [...turns.order, id], had: { ...turns.had, [id]: time } }
}

export function firstTime(ids, sides) {
  const all = []
  for (let turns = newTurns(ids, sides); all.length < groups(turns); turns = tookTurn(turns)) all.push(upNow(turns))
  return all
}

// `rounds` is how many there are in all: as many whole times around as fit into `most`, and once in any case.
export const roundsFor = (turns, most) => Math.max(1, Math.floor(most / groups(turns))) * groups(turns)
// Nobody is left without a turn that somebody else had.
export const isLastOf = (turns, round, most) => isRoundOver(turns) && round > 0 && round + groups(turns) > most

// `turns` is as it is then, and it's nobody as well when the same ones play again.
export function nextAfter(turns, up, round, most) {
  const next = upNow(turns)
  return isLastOf(turns, round, most) || next.join() === up.join() ? [] : next
}

// The places of whoever had a turn: [{ id, place, score }], the best first. Equal ones share theirs.
export function placesOf(best) {
  const sorted = Object.entries(best).map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score)
  return sorted.map(({ id, score }) => ({ id, score, place: 1 + sorted.filter(other => other.score > score).length }))
}
