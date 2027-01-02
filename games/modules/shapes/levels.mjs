// What the walls of a level are. Who is on which one: ../../levels.mjs.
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
