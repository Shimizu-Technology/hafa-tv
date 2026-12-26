// Computer players for rules.mjs: how many there are, how good they are, and what they get to see.
// games/modules/README.md, "Computer players", says what a game does with them.

// The settings row, the same in every game that has computer players. game.json holds a copy, and a test compares them.
export const RIVALS_ROW = Object.freeze({
  key: 'rivals',
  label: 'Computer players',
  value: 'alone',
  values: [{ value: 'alone', label: 'When alone' }, { value: 'friends', label: 'Always' }],
})

// How many play in the round that starts now.
// people: how many people play in it. rivals: the setting. free: how many colours nobody in the room has.
// alone:  how many somebody alone gets. room: how many there are in all, people too, when they always play.
// With 0 people somebody has only just locked their phone, so that counts as one.
export function computerPlayers({ people, rivals = 'alone', free, alone = 3, room = 4 }) {
  const wanted = people < 2 ? alone : rivals === 'friends' ? room - people : 0
  return Math.max(0, Math.min(wanted, free))
}

// Strength goes from 0 to 1. A game keeps one number in its state, for all its computer players.
const STEP = 0.12
const MOST_LITTLE = 0.5
const hundredths = strength => Math.round(strength * 100) / 100

// `little`: a little player is in it.
export const firstStrength = (little = false) => (little ? 0.15 : 0.35)

// After each round. won: true when a person came before every computer player, false when none did, null when
// nobody can say (a tie, a skipped round). Then it stays.
export function nextStrength(strength, won, little = false) {
  const next = won === null ? strength : strength + (won ? STEP : -STEP)
  return hundredths(Math.min(little ? MOST_LITTLE : 1, Math.max(0, next)))
}

// From weak to strong: how far off it aims, how often it misses, how long until it looks again.
export const byStrength = (strength, weak, strong) => weak + (strong - weak) * strength

// A quarter of a second: nobody's thumb is faster than that after something happens on the screen.
export const REACT_STEPS = 8

// What a computer player sees: the picture as it was REACT_STEPS ago. Keep `seen` in the world, starting as [], and
// call this once in every step with a copy of what's on the screen, never with the world's own objects.
export function seeLate(seen, now, steps = REACT_STEPS) {
  seen.push(now)
  while (seen.length > steps + 1) seen.shift()
  return seen[0]
}

// Their names on the TV, in this order. `tv` sends them, so every game has the same ones.
export const RIVAL_NAMES = Object.freeze(['Salty', 'Sandy', 'Shelly', 'Pebble', 'Breezy', 'Coral', 'Misty'])

// How a game against the computer ended, in rounds won.
export function endWords(won, lost) {
  if (won === 0 && lost === 0) return 'Nobody won a round.'
  if (won > lost) return `You beat the computer ${won} to ${lost}.`
  if (won < lost) return `The computer won ${lost} to ${won}.`
  return `You and the computer won ${won} each.`
}

// So the results know such an ending by its words, whichever game it comes from.
export const isAgainstWords = text => /^((You beat the computer|The computer won|You and the computer won) \d+|Level with the computer\b)/.test(text) || text === endWords(0, 0)

// What `finished` returns when `id` played alone against the computer. Somebody alone in the room always has the most
// points, and the results would say they won. So they only get the first place when they did.
export const endAgainst = (id, won, lost) => ({
  moment: { text: endWords(won, lost), ids: [id] },
  standings: [{ id, place: won > lost ? 1 : null }],
})

// The whole score against the computer, as one thing to keep in the state. With `seats` and the `kept` that `start` got,
// somebody who's still alone goes on with the strength from their last game.
// alone: who played every round so far alone against it. null before the first round, false once somebody else played.
// least and most: that game starts neither below nor above them. For a game that hardly needs playing to win below, or
// where somebody good would lose most of the first rounds above.
export function firstAgainst(little = false, seats = [], kept = null, { least = 0, most = 1 } = {}) {
  const same = kept !== null && seats.length === 1 && seats[0].id === kept.id
  const first = firstStrength(little)
  const strength = same ? Math.min(most, Math.max(Math.min(least, first), nextStrength(kept.strength, null, little))) : first
  return { strength, alone: null, won: 0, lost: 0 }
}

// What the result of a counted round keeps for this game's next start in the room: `keep: keepAgainst(against)`. Null, so
// nothing, once somebody else played too, and undefined, so no change, before the first round.
export function keepAgainst({ alone, strength }) {
  if (alone === null) return undefined
  return alone ? { id: alone, strength } : null
}

// After each round that was played. players: [{ id, score, little }], everybody who was in it, and id is null for the
// computer's. The side with the best score won it, and a tie is nobody's.
export function nextAgainst(against, players) {
  const people = players.filter(({ id }) => id !== null)
  const rivals = players.filter(({ id }) => id === null)
  if (people.length === 0) return against
  const alone = people.length === 1 && rivals.length > 0 && [null, people[0].id].includes(against.alone) ? people[0].id : false
  if (rivals.length === 0) return { ...against, alone }
  const best = list => Math.max(...list.map(({ score }) => score))
  const won = best(people) === best(rivals) ? null : best(people) > best(rivals)
  return {
    strength: nextStrength(against.strength, won, people.some(({ little }) => little)),
    alone,
    won: against.won + (won === true ? 1 : 0),
    lost: against.lost + (won === false ? 1 : 0),
  }
}

// For the TV after a round: [won, lost] for somebody alone, or null.
export const roundsAgainst = ({ alone, won, lost }) => (alone ? [won, lost] : null)

// For `finished`: the ending when somebody here played all of it alone, or null. Whoever came in during the last round
// reads it too, on the TV and on their own phone, so then nothing in it says "you". The names are there already when
// somebody won, and otherwise the title takes their place.
export function aloneEnding({ alone, won, lost }, seats) {
  if (!seats.some(({ id }) => id === alone)) return null
  const ending = endAgainst(alone, won, lost)
  return seats.length === 1 ? ending : { ...ending, moment: { ids: [alone], ...wordsForAll(won, lost) } }
}

function wordsForAll(won, lost) {
  if (won > lost) return { text: `Beat the computer ${won} to ${lost}.` }
  if (won < lost) return { title: 'The computer won!', text: `${lost} to ${won}.` }
  if (won === 0) return { title: 'No winner!', text: endWords(won, lost) }
  return { title: 'A tie with the computer!', text: `${won} to ${lost}.` }
}
