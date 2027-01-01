import { ARCH_OFFSET_MS, ARM_ARCH_MS, LAST_GATE_MS, LANE, MOVE, PACE, RUN_MS, SPEED, STAGES, TIERS } from './tuning.mjs'

const { open, block, jump, duck } = MOVE
const { left, middle, right } = LANE
const FIXED = 685_319 // The same course across revisions for timing and side-by-side comparisons.
const FLIP = [2, 1, 0]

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
const shelter = road([block, open, open], middle)
const channel = road([block, open, block], middle)

const OPENING = [rail, crate, around, boom, tempting, alternate]
const PIECES = [
  [tempting, boom, around],
  [around, rail, alternate],
  [alternate, crate, rail],
  [boom, tempting, crate],
  [crate, boom, tempting],
]
// The high lane commits at the fork and rejoins after the third action.
const RAISED = [
  road([open, open, open], right),
  road([open, open, duck], right, true),
  road([open, open, jump], right, true, true),
  road([open, block, duck], right),
]
const ROLLER = road([open, block, open], right)
const WAVE = [shelter, boom, rail, channel, crate, boom]
const FAST_WAVE = [channel, boom, rail, crate, boom, channel, rail, crate]
const FINISH = [channel, tempting, boom]
const FAST_FINISH = [channel, crate, channel, rail]

function reflect(row) {
  return { ...row, lanes: [...row.lanes].reverse(), reward: FLIP[row.reward] ?? -1 }
}

export function stageOf(at) {
  return STAGES.findLastIndex(start => at >= start)
}

export function distanceAt(at) {
  const time = Math.min(RUN_MS, Math.max(0, at))
  let metres = 0
  for (let i = 0; i < STAGES.length; i++) {
    const from = STAGES[i]
    const span = (STAGES[i + 1] ?? RUN_MS) - from
    const used = Math.min(span, time - from)
    if (used <= 0) break
    const base = SPEED[i], rise = (SPEED[i + 1] ?? base) - base
    metres += (base + rise * used / span / 2) * used / 1000
  }
  return metres
}

function timesOf(tier, chapter) {
  const pace = PACE[tier]
  if (chapter === 0) return pace.opening
  const gap = pace.gaps[chapter - 1]
  const from = STAGES[chapter]
  const end = STAGES[chapter + 1] ?? LAST_GATE_MS
  // Land short of each boundary. The next section's first gap is spread across the boundary.
  const first = from + (chapter === 1 ? 0 : 100)
  const last = chapter < STAGES.length - 1 ? end - Math.round(gap * 0.86) : end - (tier === 'fast' ? 0 : 350)
  const span = last - first
  const count = 1 + Math.min(Math.floor(span / pace.recovery), Math.round(span / gap))
  const even = (last - first) / Math.max(1, count - 1)
  const allowed = pace.gaps[chapter - 1] + 200
  const maxGap = tier === 'standard' ? Math.min(allowed, chapter === 1 ? 2_000 : 1_800) : allowed
  const accent = Math.max(0, Math.min(105, even - pace.recovery, (maxGap - even) / 3 - 1))
  return Array.from({ length: count }, (_, i) => Math.round(first + i * even - (i === count - 1 ? 0 : i % 4 * accent)))
}

// Each authored piece has an ordinary open route plus a choice or a single posture. No randomly obstructed lane
// can replace the guaranteed route. The episode seed changes the piece and its orientation, never the warning time.
export function course(seed, tier, chapter, fixed = false) {
  const pick = randomFor((fixed ? FIXED : seed) + (chapter + 1) * 237_101)
  const times = timesOf(tier, chapter)
  const rows = []
  const fast = tier === 'fast'
  const pool = [OPENING, null, fast ? FAST_WAVE : WAVE, fast ? FAST_FINISH : FINISH][chapter]
  let piece = [], mirror = false
  for (const [index, at] of times.entries()) {
    if (index >= 3 && index % 3 === 0 && chapter === 1) mirror = pick() < 0.5
    if (piece.length === 0 && pool === null) piece = [...PIECES[Math.floor(pick() * PIECES.length)]]
    const template = pool ? pool[index % pool.length] : piece.shift()
    const changeSide = chapter === 1 ? index >= RAISED.length && mirror : chapter > 0 && index >= 3 && pick() < 0.5
    const onFork = tier !== 'easy' && chapter === 1 && index < RAISED.length
    const roller = chapter === 2 && index === Math.min(fast ? 7 : 6, times.length - 2)
    const lateRail = chapter === 2 && index === 8 && tier === 'standard'
    const authored = onFork ? RAISED[index] : roller ? ROLLER : lateRail ? rail : template
    let row = changeSide ? reflect(authored) : authored
    if (tier === 'easy' && !(chapter === 0 && index === 0) && !roller) {
      const light = row.reward >= 0 ? row.reward : index % 3
      const move = row.lanes[light]
      const lanes = [open, open, open]
      if (move === jump || move === duck) lanes[light] = move
      else if (index % 3 === 1) lanes[(light + 1) % 3] = block
      row = { ...row, lanes, reward: light }
    }
    const high = onFork ? right + 1 : 0
    const archAt = (row.arch || chapter >= 1 && index === 2) && index > 1 && times[index + 1] - at >= ARM_ARCH_MS ? at + ARCH_OFFSET_MS : 0
    rows.push({ ...row, archAt, id: chapter * 100 + index + 1, at,
      phrase: chapter === 0 ? 0 : index % 4 + 1,
      high: index === 0 ? high : -high,
      joinAt: onFork && index === 0 ? times[RAISED.length - 1] + 600 : 0,
      roller: roller ? (changeSide ? right : left) + 1 : 0,
    })
  }
  return rows
}

export function verifyCourse(rows, tier) {
  const pace = PACE[tier]
  let reachable = [{ lane: middle, route: 0 }]
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const previous = rows[i - 1]
    const gap = previous ? row.at - previous.at : row.at
    if (gap < pace.recovery || row.at > LAST_GATE_MS) return false
    if (row.at >= STAGES[1] && gap > pace.gaps[stageOf(row.at) - 1] + 200) return false
    const posture = row.lanes.every(move => move === jump || move === duck)
    const next = new Map()
    for (const before of reachable) {
      const route = row.high < 0 ? before.route : 0
      let canPass = false
      for (const [lane, move] of row.lanes.entries()) {
        if (route > 0 && lane !== route - 1 || route < 0 && lane === -route - 1) continue
        const stays = lane === before.lane
        if (Math.abs(lane - before.lane) > 1 || !(move === open || stays && (posture || route > 0))) continue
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
