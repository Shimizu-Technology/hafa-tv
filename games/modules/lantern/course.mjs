import { LAST_GATE_MS, LANE, MOVE, PACE, RUN_MS, SPEED, STAGES } from './tuning.mjs'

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

// The course for measuring: always the same, whatever anybody has reached. The ones that people play are in levels.mjs.
export function course(tier, chapter) {
  const beats = chapter === 3 && tier !== 'easy' ? TOWER : PHRASES[chapter]
  return beats.map(([at, authored], index) => {
    const onFork = tier !== 'easy' && (chapter === 1 || chapter === 3) && index < 4
    const wave = at === 37900 ? 1 : at === 40000 ? 2 : 0
    let row = fixedRoad(tier, chapter, index, at, authored)
    if (wave) row = road(tier === 'easy' && wave === 2 ? [open, open, block] : row.lanes)
    const high = onFork ? right + 1 : 0
    return { ...row, lanes: [...row.lanes], at, id: chapter * 100 + index + 1,
      archAt: at === 36500 ? at : 0, phrase: index + 1, high: index === 0 || !high ? high : -high,
      joinAt: onFork && index === 0 ? beats[3][0] + 450 : 0,
      roller: at === 41800 ? left + 1 : 0, wave,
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
    const next = new Map()
    for (const before of reachable) {
      const route = row.high < 0 ? before.route : 0
      let canPass = false
      for (const [lane, move] of row.lanes.entries()) {
        if (route > 0 && lane !== route - 1 || route < 0 && lane === -route - 1) continue
        const stays = lane === before.lane
        if (Math.abs(lane - before.lane) > 1 || !(move === open || (move === jump || move === duck) && (stays || gap >= pace.recovery))) continue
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
