// Which level is on, and what its walls are. It's kept for the evening only, in the results of its rounds.
import { LEVELS } from './tuning.mjs'

const LAST = LEVELS.length

// The one after the last, and all that follow: as hard as the last, with other walls each time.
export function levelOf(number) {
  if (number <= LAST) return LEVELS[number - 1]
  const random = seedOf(number, 99), { time } = LEVELS[LAST - 1]
  return { walls: '.' + Array.from({ length: 9 }, () => 'flmsgsg'[Math.floor(random() * 7)]).join(''), time }
}

// Numbers that are the same each time for this wall of this level.
export function seedOf(level, index) {
  let a = (level * 7919 + index * 104729 + 17) | 0
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Where somebody is: the level after the last one they were through, or the one they lost, and how often in a row. `from` is the level they chose to
// begin at: what they played before they chose that counts no more.
function whereIs(results, from) {
  const since = results.slice(results.findLastIndex(one => one.from !== from) + 1), last = since.at(-1)
  if (!last) return { level: from, losses: 0 }
  if (last.isDone) return { level: last.level + 1, losses: 0 }
  return { level: last.level, losses: since.length - 1 - since.findLastIndex(one => one.isDone || one.level !== last.level) }
}

// The one that was chosen to begin at: 'level-4'.
export const firstOf = ({ level = 'level-1' }) => Number(level.slice(6))

// The level for whoever plays now. Two play the lower one's, and if one of them is through, the next one is open for both.
export function progressOf({ results, options, up }) {
  const from = firstOf(options)
  if (!up?.length) return whereIs(results, from)
  const each = up.map(id => whereIs(results.filter(({ who }) => who?.includes(id)), from))
  return each.reduce((low, one) => (one.level < low.level ? one : low))
}
