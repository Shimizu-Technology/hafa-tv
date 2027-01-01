import { LAST_GATE_MS, LANE, MOVE, PACE, RUN_MS, SPEED, STAGES, TIERS } from './tuning.mjs'

const { open, block, jump, duck } = MOVE
const { left, middle, right } = LANE

export function randomFor(seed) {
  let state = seed >>> 0
  return () => {
    let n = state = (state + 0x6D2B79F5) >>> 0
    n = Math.imul(n ^ n >>> 15, n | 1)
    n ^= n + Math.imul(n ^ n >>> 7, n | 61)
    return ((n ^ n >>> 14) >>> 0) / 2 ** 32
  }
}

function road(lanes, reward = -1, spark = false, arch = false) {
  return { lanes, reward, spark, arch }
}

const rail = road([jump, jump, jump])
const boom = road([duck, duck, duck])
const crate = road([open, block, open], right)
const tempting = road([open, jump, open], middle, true)
const alternate = road([open, duck, open], middle, true, true)
const around = road([block, open, open], right)
const channel = road([block, open, block], middle)

const splitLeft = road([open, block, open], left)
const splitRight = road([open, open, block], middle)
const fork = [
  road([open, open, open]),
  road([open, duck, duck], right, true),
  road([block, open, jump], right, true),
  road([open, block, open], right),
]
const towerFork = [
  road([open, open, open]),
  road([duck, block, open], left, true),
  road([open, open, jump], right, true),
  road([block, duck, open], middle),
]
const PHRASES = [
  [[3800, rail], [5900, crate], [7450, tempting], [9450, boom], [11300, channel], [13350, alternate]],
  [[16400, fork[0]], [17950, fork[1]], [19800, fork[2]], [21500, fork[3]], [23400, rail],
    [25300, crate], [27000, boom], [28650, around], [30500, boom]],
  [[33500, rail], [35150, road([open, open, open], left)], [36500, road([open, open, open], left)], [37900, road([open, open, block], middle)],
    [40000, road([open, block, block], left)], [41800, road([open, open, open])], [43500, boom], [45400, rail]],
  [[48500, towerFork[0]], [50060, towerFork[1]], [51900, towerFork[2]], [53750, towerFork[3]],
    [55450, rail], [57250, splitLeft], [59100, boom]],
]

export function stageOf(at) {
  return STAGES.findLastIndex(start => at >= start)
}

export function distanceAt(at, tier = 'standard') {
  const speed = SPEED[tier] ?? SPEED.standard
  const time = Math.min(RUN_MS, Math.max(0, at))
  let metres = 0
  for (let i = 0; i < STAGES.length; i++) {
    const from = STAGES[i]
    const span = (STAGES[i + 1] ?? RUN_MS) - from
    const used = Math.min(span, time - from)
    if (used <= 0) break
    const base = speed[i], rise = (speed[i + 1] ?? base) - base
    metres += (base + rise * used / span / 2) * used / 1000
  }
  return metres
}

const TOWER = [
  [48500, towerFork[0]],
  [49850, road([open, block, duck], right, true)],
  [51200, road([block, open, open], middle)],
  [52550, road([open, block, jump], right, true)],
  [53900, channel], [55250, road([jump, jump, open], right)],
  [56600, road([jump, block, jump], right, true)], [57950, road([open, duck, block], left)], [59300, boom],
]
// A layout changes lane choices at authored beats. The unlisted beats still
// teach the place's anchor moves or give the player recovery time.
const PIER_LAYOUTS = [
  { name: 'Spark or space', beats: { 3: road([duck, duck, open]) },
    gentle: { 1: crate, 4: road([open, block, open], left) } },
  { name: 'Over, under, over', beats: {
    1: road([open, block, open], left), 2: road([open, open, jump], right, true),
    3: road([duck, duck, open]), 4: road([block, open, jump], middle),
    5: road([open, open, duck], right, true),
  }, gentle: { 1: crate } },
  { name: 'Cross the pier', beats: {
    1: road([block, open, open], right), 2: road([open, block, jump], right, true),
    3: road([duck, open, block], left), 4: road([open, duck, block], left),
    5: road([duck, open, open], left, true),
  }, gentle: { 1: crate, 2: road([open, open, jump], right, true), 4: road([duck, open, block], middle) } },
  { name: 'A spark on the long way', beats: {
    1: road([open, block, open], left), 2: road([jump, open, block], left, true),
    3: road([open, duck, duck]), 4: road([block, open, open], right),
    5: road([open, open, duck], right, true),
  }, gentle: { 1: road([open, open, block], middle), 2: road([jump, open, open], left, true), 4: road([open, duck, open], left) } },
  { name: 'The inside closes', beats: {
    1: road([open, open, block], middle), 2: road([jump, block, open], left, true),
    3: road([duck, duck, open]), 4: road([duck, open, block], middle),
    5: road([open, duck, open], middle, true),
  }, gentle: { 2: road([jump, open, open], left, true), 5: road([open, duck, open], left) } },
]

const MANGROVE_LAYOUTS = [
  { name: 'Under then over', beats: {}, gentle: { 3: road([block, open, open], middle) } },
  { name: 'Over then under on the lower path', beats: {
    1: road([jump, open, duck], right, true), 2: road([open, duck, jump], right, true),
    3: road([duck, open, open], middle), 5: road([block, open, open], middle),
    7: road([open, block, open], left), 8: road([open, duck, duck]),
  }, gentle: { 1: road([open, open, jump], right), 2: road([open, open, duck], right), 3: road([open, open, block], middle), 7: road([open, open, block], middle), 8: road([duck, open, open], middle) } },
  { name: 'Three beats on the bridge', beats: {
    1: road([duck, open, duck], right, true), 2: road([open, block, jump], right, true),
    3: road([block, open, duck], middle), 5: road([open, open, block], left),
    6: road([duck, duck, open]), 7: road([block, open, open], right),
  }, gentle: { 6: road([duck, open, open], middle) } },
  { name: 'The lower road switches', beats: {
    1: road([block, open, duck], right, true), 2: road([open, jump, jump], right, true),
    3: road([duck, block, open], left), 5: road([open, block, open], left),
    6: road([open, duck, duck]), 7: road([open, open, block], middle),
  } },
  { name: 'A slow way onto the straight', beats: {
    1: road([open, duck, duck], right, true), 2: road([jump, open, jump], right, true),
    3: road([block, open, open], middle), 4: road([jump, jump, open], right),
    5: road([open, open, block], middle), 7: road([block, open, open], right),
  } },
]

const STORM_LAYOUTS = [
  { name: 'The edge creeps in', beats: { 1: road([open, open, open], left) } },
  { name: 'Leave the spark before the surge', beats: {
    0: road([open, jump, jump], right, true), 1: road([open, duck, open], right),
    6: road([duck, duck, open]), 7: road([jump, open, jump]),
  }, gentle: { 6: road([duck, open, open], middle), 7: road([open, open, jump], middle) } },
  { name: 'Two breaths, then the barrel', beats: {
    0: road([jump, open, jump], middle), 1: road([block, open, open], middle),
    6: road([open, duck, duck]), 7: road([jump, jump, open]),
  }, gentle: { 1: road([open, open, duck], middle), 6: road([open, open, duck], left), 7: road([jump, open, open], middle) } },
  { name: 'Stay low after the water', beats: {
    0: road([jump, open, jump], middle), 1: road([open, open, duck], right, true),
    6: boom, 7: road([jump, open, jump]),
  }, gentle: { 6: road([open, duck, open], left), 7: road([open, open, jump], middle) } },
  { name: 'From the dry boards to a hop', beats: {
    0: road([jump, jump, open], right, true), 1: road([duck, open, open], left),
    6: road([duck, open, duck]), 7: rail,
  }, gentle: { 0: road([jump, open, open], middle), 6: road([duck, open, open], right), 7: road([open, jump, open], right) } },
]

const TOWER_LAYOUTS = [
  { name: 'The tower toll', beats: {
    1: road([open, block, duck], right, true), 6: road([jump, jump, block], middle, true),
  }, fast: { 6: road([jump, block, jump], right, true) }, gentle: { 3: road([open, duck, open], left), 5: road([open, block, open], left) } },
  { name: 'Over, under, and across', beats: {
    1: road([open, block, jump], right, true), 2: road([block, open, duck], right, true),
    3: road([jump, open, jump], right, true), 4: road([open, block, duck], left),
    6: road([jump, block, jump], right, true), 7: road([block, duck, open], right),
  }, fast: { 6: road([jump, duck, block], left, true) }, gentle: {
    1: road([jump, open, open], middle), 2: road([open, duck, open], middle, true),
    3: road([open, open, block], left), 4: road([open, open, jump], right, true),
    5: road([open, open, block], left),
  } },
  { name: 'The left road leads back', beats: {
    1: road([duck, open, duck], right, true), 2: road([open, block, jump], right, true),
    3: road([block, open, duck], right, true), 4: road([open, block, jump], left),
    6: road([duck, jump, jump], left, true), 7: road([block, duck, open], right),
  }, gentle: {
    1: road([open, open, jump], middle), 2: road([block, open, open], middle),
    3: road([duck, open, block], middle), 4: road([open, duck, open], left),
    5: road([open, block, open], left),
  } },
  { name: 'The spark across the street', beats: {
    1: road([block, open, duck], right, true), 2: road([open, duck, jump], right, true),
    3: road([jump, open, open], right, true), 4: road([duck, block, open], left, true),
    5: road([jump, jump, open], left), 7: road([open, duck, block], middle),
  }, fast: { 4: road([open, duck, block], left), 7: road([block, duck, open], right) }, gentle: {
    1: road([open, duck, open], left), 2: road([open, open, block], left),
    3: road([jump, open, open], middle), 4: road([open, open, duck], right, true),
    5: road([open, open, block], left),
  } },
  { name: 'Keep a lane for the last roof', beats: {
    1: road([open, block, duck], right, true), 2: road([duck, open, jump], right, true),
    3: road([open, block, duck], right, true), 4: road([block, open, jump], middle),
    6: road([duck, duck, jump], right, true), 7: road([open, duck, block], left),
  }, fast: { 6: road([duck, block, jump], right, true) }, gentle: {
    1: road([duck, open, open], middle), 2: road([open, open, jump], right, true),
    3: road([open, duck, open], left), 4: road([open, jump, open], middle, true),
    5: road([open, duck, open], left),
  } },
]

const EVENING_LAYOUTS = [PIER_LAYOUTS, MANGROVE_LAYOUTS, STORM_LAYOUTS, TOWER_LAYOUTS]
const SPARK_BEATS = [[2, 5], [1, 2], [1], [1, 3, 6]]
const GENTLE_SPARK_BEATS = [[0, 2], [2, 4, 6], [0, 7], [2, 6]]

function evenRewards(row, tier, chapter, index, ordinal) {
  const beats = tier === 'easy' ? GENTLE_SPARK_BEATS[chapter]
    : chapter === 3 && ordinal >= 2 ? [1, 2, 6] : SPARK_BEATS[chapter]
  const spark = beats.includes(index)
  if (!spark || row.reward >= 0) return { ...row, spark }
  const posture = row.lanes.findIndex(move => move === jump || move === duck)
  const reward = posture >= 0 ? posture : row.lanes.findIndex(move => move === open)
  return { ...row, reward, spark }
}

// Each consecutive card changes at least three places, including last to first.
const EVENING_DECK = [
  [1, 4, 2, 1], [2, 1, 3, 2], [4, 4, 2, 1], [3, 0, 0, 3], [1, 1, 3, 4],
  [0, 3, 4, 0], [2, 2, 1, 2], [2, 0, 2, 0], [3, 3, 1, 1], [1, 2, 0, 2],
  [4, 1, 3, 4], [0, 4, 4, 3], [3, 3, 0, 0], [0, 0, 1, 3], [4, 2, 4, 4],
]

// Confirmed hits and shield hits per 100 flat-bot runs, by place and phrase.
// The deck keeps the sum of these measured values close across its cards.
const DIFFICULTY = {
  easy: [[5, 7, 7, 5, 7], [7, 12, 11, 7, 8], [5, 8, 4, 5, 5], [13, 9, 5, 10, 5]],
  standard: [[27, 24, 22, 27, 21], [33, 25, 27, 20, 30], [24, 23, 18, 18, 27], [105, 117, 113, 73, 118]],
  fast: [[27, 24, 22, 27, 21], [33, 25, 27, 20, 30], [24, 23, 18, 18, 27], [100, 117, 114, 115, 122]],
}

export const EVENING_LENGTH = EVENING_DECK.length

function phraseIndex(seed, chapter) {
  return EVENING_DECK[(seed % EVENING_LENGTH + EVENING_LENGTH) % EVENING_LENGTH][chapter]
}

export function eveningPhrase(seed, chapter) {
  const index = phraseIndex(seed, chapter)
  return {
    index,
    name: EVENING_LAYOUTS[chapter][index].name,
    difficulty: Object.fromEntries(TIERS.map(tier => [tier, DIFFICULTY[tier][chapter][index]])),
  }
}

function fixedRoad(tier, chapter, index, at, authored) {
  let row = authored
  if (chapter === 1 && index === 7) row = splitRight
  if (tier === 'fast' && at === 49850) row = road([jump, block, duck], right, true)
  if (tier === 'fast' && at === 51200) row = road([open, block, jump], right, true)
  if (tier === 'fast' && at === 55250) row = rail
  if (tier === 'fast' && at === 57950) row = road([duck, open, block], middle, true)
  if (tier !== 'easy') return row
  if (at === 7450) return road([open, open, open], middle, true)
  if (at === 48500) return road([open, open, open], middle)
  if (at === 55450 || at === 45400) return road([jump, open, open], left, at === 45400)
  if (at === 57250) return road([open, open, open], left)
  if (at === 59100) return road([open, open, duck], right, true)
  if (chapter === 0 && index === 1 || chapter === 1 && index === 5 || chapter === 3 && index === 1) {
    return road([open, open, open], right, true)
  }
  return gentleRoad(row, index, at)
}

function gentleRoad(row, index, at) {
  if (at === 37900 || at === 40000 || at === 41800) return row
  if (index % 2 === 1 && row.lanes.includes(duck)) return road([open, open, open], middle)
  if (!row.lanes.every(move => move === jump || move === duck)) return row
  const preferred = index % 3
  const lanes = [open, open, open]
  lanes[preferred] = row.lanes[0]
  return road(lanes, preferred, true)
}

export function course(seed, tier, chapter, fixed = false) {
  const ordinal = fixed ? -1 : phraseIndex(seed, chapter)
  const layout = EVENING_LAYOUTS[chapter][ordinal]
  const beats = chapter === 3 && tier !== 'easy' ? TOWER : PHRASES[chapter]
  return beats.map(([at, authored], index) => {
    const onFork = tier !== 'easy' && (chapter === 1 || chapter === 3) && index < 4
    const wave = at === 37900 ? 1 : at === 40000 ? 2 : 0
    const roller = at === 41800
    const gentleChoice = tier === 'easy' ? layout?.gentle?.[index] : null
    const fastChoice = tier === 'fast' ? layout?.fast?.[index] : null
    const replacement = tier === 'easy' && chapter === 3 ? null : layout?.beats[index]
    let row = replacement ?? fixedRoad(tier, chapter, index, at, authored)
    if (replacement && tier === 'easy') row = gentleRoad(replacement, index, at)
    row = gentleChoice ?? fastChoice ?? row
    if (layout && !wave) row = evenRewards(row, tier, chapter, index, ordinal)
    if (wave) row = road(tier === 'easy' && wave === 2 ? [open, open, block] : row.lanes)
    const high = onFork ? right + 1 : 0
    return { ...row, lanes: [...row.lanes], at, id: chapter * 100 + index + 1, layout: ordinal,
      archAt: at === 36500 ? at : 0, phrase: index + 1, high: index === 0 || !high ? high : -high,
      joinAt: onFork && index === 0 ? beats[3][0] + 450 : 0,
      roller: roller ? left + 1 : 0, wave,
    }
  })
}

export function verifyCourse(rows, tier) {
  const pace = PACE[tier]
  let reachable = [{ lane: middle, route: 0 }]
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const previous = rows[i - 1]
    const gap = previous ? row.at - previous.at : row.at
    if (gap < Math.min(pace.recovery, 1300) || row.at > LAST_GATE_MS) return false
    if (previous && (row.id / 100 | 0) !== (previous.id / 100 | 0) && (gap < 2500 || gap > 3500)) return false
    const posture = row.lanes.some(move => move === jump || move === duck)
    const next = new Map()
    for (const before of reachable) {
      const route = row.high < 0 ? before.route : 0
      let canPass = false
      for (const [lane, move] of row.lanes.entries()) {
        if (route > 0 && lane !== route - 1 || route < 0 && lane === -route - 1) continue
        const stays = lane === before.lane
        if (Math.abs(lane - before.lane) > 1 || !(move === open || posture && (stays || gap >= pace.recovery))) continue
        const nextRoute = row.high > 0 ? (lane === row.high - 1 ? row.high : -row.high) : route
        next.set(lane, { lane, route: nextRoute })
        canPass = true
      }
      if (!canPass) return false
    }
    reachable = [...next.values()]
  }
  return true
}

export function checkCourses(seed, fixed) {
  return TIERS.every(tier => verifyCourse(STAGES.flatMap((_, chapter) => course(seed, tier, chapter, fixed)), tier))
}
