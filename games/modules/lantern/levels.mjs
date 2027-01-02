// The levels of Lantern Run. Each has a course of its own, which is the same every time, and is a little harder than the one before.
//
//   levelOf(n)                          what a level is made of. After the last one that's written down they go on without an end
//   levelCourse(n, { gentle, kind })    its gates, as course.mjs has them. `gentle` is for a small child or somebody seated, `kind`
//                                       (0 to 2) for whoever has lost it a few times
//   isFair(rows, { gentle })            whether a body can do all of it
//
// A course is put together from the kinds of gate below, by chance, and the chance has a seed. The seeds were picked with the
// made-up players of players.test.mjs: evidence/p30.9 has the table. The places, the forks, the breaths and the wave stand at the
// same time in every level, because the scenery and the music do. They all run at the same
// speed: another one means another length of everything along the way, and to build that takes the painter a second and more. All gates are on a beat of the music or between two.

import { randomFor, verifyCourse } from './course.mjs'
import { LANE, MOVE } from './tuning.mjs'

const { open, block, jump, duck } = MOVE
const { left, middle, right } = LANE
const BARREL_GAP_MS = 1_750
const LANES = [left, middle, right]
export const GRID_MS = 250 // The music has 120 beats a minute, so this is half of one.
const KINDS = [0, 1, 2] // After how many lost runs it's kinder: LOSSES in rules.mjs.

// What a gate can ask for. `w` is how often it comes, and the rest of the line is what it teaches.
//   rail, boom    jump or duck, wherever you are
//   crate         the lane you're in is closed
//   toll          a spark for a jump or a duck. Beside it it's free
//   squeeze       two lanes are closed
//   both          two lanes are closed, and the third one wants a jump or a duck
//   mixed         jump in one lane, duck in another, and the third is closed
//   barrel        rolls into the lane you're in
const LEVELS = [
  { seed: 11, gaps: [1500, 1750, 2000], w: { rail: 4, boom: 4, crate: 5, toll: 2 } },
  { seed: 3, gaps: [1500, 1750, 2000], w: { rail: 4, boom: 4, crate: 5, toll: 2 }, barrels: 2, news: 'barrel' },
  { seed: 11, gaps: [1500, 1750], w: { rail: 3, boom: 3, crate: 4, toll: 2, squeeze: 5 }, barrels: 1, news: 'squeeze' },
  { seed: 8, gaps: [1500, 1750], w: { rail: 3, boom: 3, crate: 3, toll: 2, squeeze: 4, both: 4 }, barrels: 1, news: 'both' },
  { seed: 11, gaps: [1500, 1750, 2000], w: { rail: 2, boom: 2, crate: 3, toll: 2, squeeze: 4, both: 3 }, barrels: 1, fork: true, news: 'fork' },
  { seed: 13, gaps: [1500, 1750], w: { rail: 2, boom: 2, crate: 3, toll: 2, squeeze: 4, both: 3 }, barrels: 1, fork: true, storm: true, news: 'storm' },
  { seed: 10, gaps: [1500, 1750], w: { rail: 2, boom: 2, crate: 3, toll: 1, squeeze: 4, both: 5 }, barrels: 1, fork: true, storm: true },
  { seed: 15, gaps: [1250, 1500, 1750], w: { rail: 2, boom: 2, crate: 3, toll: 1, squeeze: 4, both: 4 }, barrels: 1, fork: true, storm: true, news: 'quick' },
  { seed: 10, gaps: [1250, 1500, 1750], w: { rail: 2, boom: 2, crate: 3, squeeze: 3, both: 5, mixed: 5 }, barrels: 1, fork: true, storm: true, news: 'mixed' },
  { seed: 10, gaps: [1250, 1500], w: { rail: 2, boom: 2, crate: 2, squeeze: 4, both: 5, mixed: 5 }, barrels: 1, fork: true, storm: true, sight: 2000, news: 'mist' },
  { seed: 13, gaps: [1250, 1500], w: { rail: 2, boom: 2, crate: 1, squeeze: 4, both: 6, mixed: 6 }, barrels: 2, fork: true, storm: true, sight: 1800 },
  { seed: 12, gaps: [1250, 1250, 1500], w: { rail: 1, boom: 1, squeeze: 4, both: 7, mixed: 7 }, barrels: 2, fork: true, storm: true, sight: 1600 },
]
export const LAST_LEVEL = LEVELS.length
export const FAR_MS = 6_400 // As far ahead as anything is sent. Nothing is hidden before that.

export function levelOf(n) {
  const given = LEVELS[Math.min(n, LAST_LEVEL) - 1]
  return { barrels: 0, fork: false, storm: false, sight: FAR_MS, news: null, ...given, ...(n > LAST_LEVEL ? { seed: n * 7919 } : {}), number: n }
}

// From when to when each place has gates: the first of them, and where the last one may be. The breaths are between them.
const PIER = [[4000, 3500, 3750], [13_000, 13_750]]
const FORKS = { 1: { at: 16_400, first: 18_000, last: 21_500, joinAt: 21_950, after: [23_000, 23_250, 23_500], until: [30_000, 30_750] },
  3: { at: 48_500, first: 50_000, last: 52_550, joinAt: 53_000, after: [54_000, 54_250, 54_500], until: [58_250, 59_250] } }

export const reach = (from, lanes, gap, recovery = 1_200) => LANES.filter(lane => lanes[lane] !== block &&
  from.some(one => one === lane || Math.abs(one - lane) === 1 && (lanes[lane] === open || gap >= recovery)))

// Times from `from` on, with gaps the level has, so that the last one is in `until`.
// A barrel (the one with this index) needs time to roll to where somebody is.
function times(random, from, until, gaps, barrel = -1) {
  for (let tries = 0; tries < 400; tries++) {
    const all = [from]
    while (all.at(-1) < until[0]) {
      const gap = gaps[Math.floor(random() * gaps.length)]
      all.push(all.at(-1) + (all.length === barrel ? Math.max(BARREL_GAP_MS, gap) : gap))
    }
    if (all.at(-1) <= until[1]) return all
  }
  return null
}

function build(level, random) {
  const pick = list => list[Math.floor(random() * list.length)]
  const posture = () => (random() < 0.5 ? jump : duck)
  let from = [middle], line = middle, before = null, hard = 0
  const rows = []

  // Everybody who got through the last gate must get through this one, whichever lane that left them in.
  const fits = lanes => from.every(one => LANES.some(lane => Math.abs(lane - one) <= 1 && lanes[lane] !== block))
  const put = (place, at, type, lanes, more = {}) => {
    const gap = rows.length ? at - rows.at(-1).at : at
    from = reach(from, lanes, gap)
    if (!from.includes(line)) line = from.reduce((a, b) => (Math.abs(a - line) <= Math.abs(b - line) ? a : b))
    hard = [jump, duck].includes(lanes[line]) && !lanes.includes(open) ? hard + 1 : 0
    before = lanes.join('') + type
    rows.push({ type, lanes, reward: -1, spark: false, arch: false, place, at, archAt: 0, high: 0, joinAt: 0, roller: 0, wave: 0, ...more })
  }
  const only = (lane, move) => LANES.map(one => (one === lane ? move : block))
  function gate(type) {
    const beside = LANES.filter(lane => Math.abs(lane - line) === 1)
    if (type === 'rail') return { lanes: [jump, jump, jump] }
    if (type === 'boom') return { lanes: [duck, duck, duck] }
    if (type === 'crate') return { lanes: LANES.map(lane => (lane === line ? block : open)), reward: pick(beside) }
    if (type === 'toll') { const lane = pick(beside), move = posture(); return { lanes: LANES.map(one => (one === lane ? move : open)), reward: lane } }
    if (type === 'squeeze') { const lane = pick(beside); return { lanes: only(lane, open), reward: lane } }
    if (type === 'both') { const lane = pick(beside); return { lanes: only(lane, posture()) } }
    const closed = pick([line, line, pick(LANES)]), first = posture()
    return { lanes: LANES.map(lane => (lane === closed ? block : lane === LANES.find(one => one !== closed) ? first : first === jump ? duck : jump)) }
  }
  function any(place, at, weights = level.w) {
    const all = Object.entries(weights).flatMap(([type, w]) => Array(w).fill(type))
    for (let tries = 0; tries < 60; tries++) {
      const type = pick(all), one = gate(type)
      if (!fits(one.lanes) || one.lanes.join('') + type === before || hard >= 2 && !one.lanes.includes(open)) continue
      // The same move twice in a row is a chore, and a rail right after a rail is missed for no good reason.
      const last = rows.at(-1)
      if (last && type !== 'mixed' && [jump, duck].some(move => one.lanes.every(lane => lane === move || lane === block) && last.lanes.includes(move) && !last.lanes.includes(open))) continue
      return put(place, at, type, one.lanes, { reward: one.reward ?? -1 })
    }
    return put(place, at, 'light', [open, open, open], { reward: pick(LANES) })
  }
  const barrel = (place, at, more) => put(place, at, 'barrel', [open, open, open], { roller: left + 1, ...more })

  // Something new comes first of all, with time around it, and it doesn't count yet.
  function pier() {
    const [firsts, until] = PIER, isShown = ['barrel', 'squeeze', 'both', 'mixed', 'mist'].includes(level.news)
    const at = pick(firsts)
    if (isShown) {
      if (level.news === 'barrel') barrel(0, 4000, { free: true })
      else any(0, 4000, { [level.news === 'mist' ? 'crate' : level.news]: 1 })
      rows[0].free = true
    }
    const all = times(random, isShown ? 6500 : at, until, level.gaps)
    if (!all) return false
    all.forEach((one, i) => (level.news === 'barrel' && i === 2 ? barrel(0, one) : any(0, one)))
    if (level.news === 'quick') rows[0].free = true
    return true
  }
  // The high road is the right lane, and whoever takes it stays on it. It has the sparks. Once forks matter it also has the
  // jumps and ducks, and below it's a matter of stepping aside.
  function fork(place) {
    const { at, first, last, joinAt, after, until } = FORKS[place]
    put(place, at, 'fork', [open, open, open], { high: right + 1, joinAt })
    const all = times(random, pick([first, first + 250]), [last - 1000, last], level.gaps.length > 2 ? level.gaps.slice(0, 2) : level.gaps)
    if (!all) return false
    let low = pick([left, middle]), up = posture()
    all.forEach((time, i) => {
      const shut = low
      low = low === left ? middle : left
      up = up === jump ? duck : jump
      const isAsked = level.fork || i === 0
      const lanes = [open, open, isAsked ? up : open]
      if (level.fork || i % 2 === 1) lanes[shut] = block
      else lanes[shut] = open
      if (level.w.both && level.fork && i === all.length - 1 && place === 3) lanes[low] = up === jump ? duck : jump
      put(place, time, 'road', lanes, { high: -(right + 1), reward: right })
    })
    from = LANES
    line = middle
    const barrelAt = place === 3 && level.barrels > 1 && level.news !== 'barrel' ? 1 : -1
    const rest = times(random, pick(after), until, level.gaps, barrelAt)
    if (!rest || rest[0] - all.at(-1) < level.gaps[0]) return false
    rest.forEach((time, i) => (i === barrelAt ? barrel(place, time) : any(place, time)))
    return true
  }
  function storm() {
    any(2, 33_500)
    put(2, 35_000, 'light', [open, open, open], { reward: pick([left, middle]) })
    put(2, 36_500, 'arch', [open, open, open], { reward: left, archAt: 36_500 })
    put(2, 37_900, 'wave', [open, open, block], { wave: 1 })
    put(2, 40_000, 'wave', level.storm ? [open, block, block] : [open, open, block], { wave: 2, ...(level.news === 'storm' ? { free: true } : {}) })
    from = level.storm ? [left] : [left, middle]
    line = left
    if (level.barrels) { barrel(2, 42_000); from = [left, middle, right] } else any(2, 42_000, { crate: 1 })
    const all = times(random, pick([43_750, 44_000, 44_250]), [45_000, 46_000], level.gaps)
    if (!all) return false
    all.forEach(time => any(2, time))
    return true
  }
  return pier() && fork(1) && storm() && fork(3) ? rows : null
}

// How many sparks each place has, as ever. They lie where a jump or a duck is asked for, if there's one.
const SPARKS = [2, 2, 1, 3]
function light(rows) {
  for (const [place, count] of SPARKS.entries()) {
    const own = rows.filter(row => row.place === place && !row.wave && !row.roller && !row.free && !row.archAt && row.type !== 'fork')
    const worth = row => (row.type === 'road' ? 4 : row.type === 'toll' ? 3 : ['rail', 'boom', 'both'].includes(row.type) ? 2 : 1)
    const best = [...own].sort((a, b) => worth(b) - worth(a) || a.at - b.at).slice(0, count)
    for (const row of best) {
      row.spark = true
      if (row.reward < 0) row.reward = row.lanes[middle] !== block ? middle : row.lanes.findIndex(move => move !== block)
    }
  }
  return rows
}

// After three lost runs every other gate closes one lane alone, and after five so do half of the rest. The gates stand where they
// stood, and nobody is told. A gate stays as it is when somebody would then come to the next one from a lane that has no way through.
// So does the high road.
function kinder(rows, kind) {
  const all = [...rows]
  const asked = rows.flatMap((row, i) => (row.wave || row.roller || row.high || row.lanes.filter(Boolean).length < 2 ? [] : [i]))
  for (const turns of [[1, 3], [0]].slice(0, kind)) for (const i of asked.filter((_, n) => turns.includes(n % 4))) {
    const before = all[i], lane = before.lanes[middle] ? middle : before.lanes.findIndex(Boolean)
    all[i] = { ...before, lanes: before.lanes.map((move, one) => (one === lane ? move : open)) }
    if (!isFair(numbered(all))) all[i] = before
  }
  return all
}

// For a small child, or somebody on a chair: fewer gates, one lane of them at a time, and no fork. The water stays low.
const GENTLE_GAP_MS = 1_750
function gentleRows(rows, n, kind) {
  const gap = Math.max(GENTLE_GAP_MS, 2_250 - n * 50) + 250 * kind
  const isSet = row => Boolean(row.wave || row.archAt || row.roller || row.free)
  const all = []
  for (const [i, row] of rows.entries()) {
    const last = all.at(-1)
    // The last gate of a place stays, so that the breath after it isn't any longer.
    const isLast = rows[i + 1]?.place !== row.place
    if (last && row.place === last.place && row.at - last.at < gap) {
      if (isLast && !isSet(last)) all.pop()
      else if (!isSet(row) && !(isLast && row.at - last.at >= GENTLE_GAP_MS)) continue
    }
    all.push(row)
  }
  const asked = [middle, left, right] // Whoever stands still, wherever that is, has something to do before long.
  return all.map(row => {
    const one = { ...row, high: 0, joinAt: 0 }
    if (row.wave) return { ...one, lanes: [open, open, block] }
    const move = row.lanes.find(move => move > block) ?? (row.lanes.includes(block) ? block : open)
    if (move === open) return one
    const lane = asked.shift()
    asked.push(lane)
    return { ...one, lanes: LANES.map(at => (at === lane ? move : open)), reward: move === block ? (lane === middle ? right : middle) : lane }
  })
}

const numbered = rows => {
  const count = [0, 0, 0, 0]
  return rows.map(row => {
    const phrase = ++count[row.place]
    return { ...row, phrase, id: row.place * 100 + phrase }
  })
}

const FAIR = { jumps: 3, hopsMost: 18 }
export function isFair(rows, { gentle = false } = {}) {
  let inRow = 0, asked = 0
  for (const [i, row] of rows.entries()) {
    const gap = i ? row.at - rows[i - 1].at : row.at
    const isForced = !row.wave && !row.roller && row.lanes.every(move => move !== open)
    inRow = isForced ? inRow + 1 : 0
    asked += isForced
    if (inRow > FAIR.jumps || row.roller && gap < 1_600) return false
  }
  return asked <= FAIR.hopsMost && verifyCourse(rows, gentle ? 'easy' : 'fast')
}

const kept = new Map()
export function levelCourse(n, { gentle = false, kind = 0, seed = levelOf(n).seed } = {}) {
  const key = [n, gentle, kind, seed].join()
  if (!kept.has(key)) {
    if (kept.size > 200) kept.clear()
    kept.set(key, make(levelOf(n), { gentle, kind, seed }))
  }
  return kept.get(key)
}

// Gentle and the kinder ones are made from the same gates as the level. So it has to be fair in all of them.
function make(level, { gentle, kind, seed }) {
  for (let tries = 0; tries < 2000; tries++) {
    const built = build(level, randomFor(seed * 1009 + tries))
    if (!built) continue
    const plain = light(built)
    const slow = by => numbered(gentleRows(plain, level.number, by))
    if (isFair(numbered(plain)) && KINDS.every(by => isFair(slow(by), { gentle: true }))) return gentle ? slow(kind) : numbered(kinder(plain, kind))
  }
  throw new Error(`Level ${level.number} has no course`)
}
