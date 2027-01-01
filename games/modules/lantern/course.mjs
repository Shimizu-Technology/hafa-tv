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
  const first = from + (chapter === 1 ? 0 : 150)
  const last = chapter < STAGES.length - 1 ? end - Math.round(gap * 0.86) : end - (tier === 'fast' ? 0 : 350)
  const span = last - first
  const count = 1 + Math.min(Math.floor(span / pace.recovery), Math.round(span / gap))
  return Array.from({ length: count }, (_, i) => Math.round(first + i * (last - first) / Math.max(1, count - 1)))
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
    const changeSide = chapter === 1 ? mirror : chapter > 0 && index >= 3 && pick() < 0.5
    const row = changeSide ? reflect(template) : template
    const archAt = (row.arch || chapter >= 1 && index === 2) && index > 1 && times[index + 1] - at >= ARM_ARCH_MS ? at + ARCH_OFFSET_MS : 0
    rows.push({ ...row, archAt, id: chapter * 100 + index + 1, at })
  }
  return rows
}

export function verifyCourse(rows, tier) {
  const pace = PACE[tier]
  let reachable = [middle]
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const previous = rows[i - 1]
    const gap = previous ? row.at - previous.at : row.at
    if (gap < pace.recovery || row.at > LAST_GATE_MS) return false
    if (row.at >= STAGES[1] && gap > pace.gaps[stageOf(row.at) - 1] + 200) return false
    const posture = row.lanes.every(move => move === jump || move === duck)
    const next = row.lanes.flatMap((move, lane) => (move === open || (posture && (move === jump || move === duck))) &&
      reachable.some(before => posture ? lane === before : Math.abs(before - lane) <= 1) ? [lane] : [])
    if (next.length === 0) return false
    // Every lane that was safe on the previous row must have at least one comfortable way through this one.
    if (reachable.some(before => !next.some(lane => posture ? lane === before : Math.abs(before - lane) <= 1))) return false
    reachable = next
  }
  return true
}

export function checkCourses(seed, fixed) {
  return TIERS.every(tier => verifyCourse(STAGES.flatMap((_, chapter) => course(seed, tier, chapter, fixed)), tier))
}
