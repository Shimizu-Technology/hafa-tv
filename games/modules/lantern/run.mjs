import { STEP_MS } from '../../live/world.mjs'
import { course, distanceAt, stageOf } from './course.mjs'
import {
  BREATHS, ARCH_EARLY_MS, ARCH_LATE_MS, ARMS_DOWN, ARMS_HOLD_MS, ARMS_UP, BRUSH_MS, CROUCH_DOWN, CROUCH_UP, DUCK_EARLY_MS, DUCK_HOLD_MS, MERCY_MS,
  EARLIEST_CLEAR_MS, FAST_STORM_AT, FAST_STORM_JUMP_EARLY_MS, FRAME_TAIL_MS, JUDGE_TAIL_MS, JUDGE_WAIT_MS, JUMP_EARLY_MS, LANE, LANE_HOLD_MS, LOOK_GAP_MS,
  LOOK_MEMORY_MS, LOST_MS, LOW_RATE_GAP_MS, LOW_RATE_LOOKS, MAX_AGE_MS,
  MOVE, OUTCOME, PACE, PIPS, POINTS, REGULAR_STORM_JUMP_EARLY_MS, RUN_MS, SAMPLE_MS, SIDE_IN, SIDE_OUT, SPARKS_PER_FLARE, STAGES, STEP_EARLY_MS,
  SHOW_AHEAD_MS, SWITCH_AHEAD_MS, TIERS,
} from './tuning.mjs'

const { left, middle, right } = LANE
const { open, block, jump, duck } = MOVE
const { coming, clear, hit, unsure, shield, mercy } = OUTCOME

function newRunner(tier) {
  return {
    tier, health: PIPS, score: 0, streak: 0, bestStreak: 0, sparks: 0, armed: false,
    lane: middle, route: 0, joinAt: 0, candidate: middle, candidateAt: -Infinity, changedAt: -Infinity,
    tucked: false, downAt: -Infinity, armsAt: Infinity, armsUsed: false,
    seenAt: -Infinity, here: false, looks: [], jumps: [], jumpCount: 0, slow: false, gaps: [],
    nextStage: 0, ramps: 0, rows: [], boardwalk: [], profile: [], lastHit: -Infinity, surge: 0, surgeAt: 0, collected: 0, breathMask: 0,
    cleared: 0, judged: 0, uncertain: 0, byMove: Array.from({ length: 4 }, () => [0, 0, 0]),
    missesMs: [], recent: [], distance: 0, interrupted: false, endedAt: null,
  }
}

export function begin({ people, options }) {
  const tier = TIERS.includes(options.pace) ? options.pace : 'standard'
  const round = {
    at: 0, seed: options.seed ?? 0, fixed: options.course === 'fixed',
    runners: Array.from({ length: people }, () => newRunner(tier)),
  }
  for (const runner of round.runners) appendStage(round, runner)
  return round
}

function placeLane(side, lane) {
  if (side <= -SIDE_IN || lane === left && side < -SIDE_OUT) return left
  if (side >= SIDE_IN || lane === right && side > SIDE_OUT) return right
  return middle
}

function look(runner, place, at) {
  runner.here = Boolean(place?.here && at - place.seenAt <= MAX_AGE_MS + STEP_MS)
  if (!runner.here) return
  const seenAt = Math.min(place.seenAt, at)
  if (seenAt < runner.seenAt + SAMPLE_MS) return
  if (Number.isFinite(runner.seenAt)) {
    runner.gaps.push(seenAt - runner.seenAt)
    if (runner.gaps.length > LOW_RATE_LOOKS) runner.gaps.shift()
    if (runner.gaps.length === LOW_RATE_LOOKS && runner.gaps.filter(gap => gap >= LOW_RATE_GAP_MS && gap <= LOOK_GAP_MS).length >= LOW_RATE_LOOKS - 1) {
      runner.slow = true
    }
  }
  runner.seenAt = seenAt
  if (seenAt >= runner.joinAt) runner.route = 0
  const requested = placeLane(place.side, runner.lane)
  const next = runner.route > 0 ? runner.route - 1
    : runner.route < 0 && requested === -runner.route - 1 ? middle : requested
  if (next !== runner.candidate) Object.assign(runner, { candidate: next, candidateAt: seenAt })
  // Already discrete in thumb play; with a camera the second look confirms a crossing.
  if (next !== runner.lane && (place.thumb || seenAt - runner.candidateAt >= LANE_HOLD_MS)) {
    Object.assign(runner, { lane: next, changedAt: runner.candidateAt })
  }

  const gentle = runner.tier === 'easy'
  const tucked = place.crouch >= (gentle ? runner.tucked ? 34 : 47 : runner.tucked ? CROUCH_UP : CROUCH_DOWN)
  if (tucked && !runner.tucked) runner.downAt = seenAt
  runner.tucked = tucked

  const up = Math.min(place.left, place.right)
  if (up <= ARMS_DOWN) Object.assign(runner, { armsAt: Infinity, armsUsed: false })
  if (up >= ARMS_UP && runner.armsAt === Infinity) runner.armsAt = seenAt
  const armLift = !runner.armsUsed && seenAt - runner.armsAt >= ARMS_HOLD_MS
  // A slow camera may miss a whole hop. The same two held hands can clear a rail in Gentle or after a low rate is detected.
  if (place.jumped) { runner.jumps.push(seenAt); runner.jumpCount++ }
  if (armLift && !place.thumb && (runner.slow || runner.tier === 'easy')) {
    const arch = runner.sparks >= SPARKS_PER_FLARE && runner.rows.some(row => row.archAt &&
      seenAt >= row.archAt - ARCH_EARLY_MS - ARMS_HOLD_MS && seenAt <= row.archAt + ARCH_LATE_MS)
    if (!arch) { runner.jumps.push(seenAt); runner.jumpCount++; runner.armsUsed = true }
  }

  runner.looks.push({ at: seenAt, lane: runner.lane, tucked, downAt: runner.downAt, changedAt: runner.changedAt })
  runner.looks = runner.looks.filter(sample => sample.at >= at - LOOK_MEMORY_MS)
  runner.jumps = runner.jumps.filter(time => time >= at - LOOK_MEMORY_MS)
}

function appendStage(round, runner) {
  if (runner.nextStage >= STAGES.length) return
  if (runner.nextStage > 0 && runner.slow && !round.fixed) runner.tier = 'easy'
  if (!round.fixed && runner.nextStage > 0 && !runner.slow && runner.ramps < 2 && runner.recent.length >= 4) {
    const index = TIERS.indexOf(runner.tier)
    const last = runner.recent.slice(-4)
    const next = last.every(value => value > 0) && last.includes(2) ? index + 1
      : last.filter(value => value > 0).length <= 2 ? index - 1 : index
    const tier = TIERS[Math.max(0, Math.min(next, TIERS.length - 1))]
    if (runner.tier !== 'easy' && tier !== runner.tier) {
      runner.tier = tier
      runner.ramps++
    }
  }
  const stage = runner.nextStage++
  const tier = runner.tier
  runner.profile.push(tier)
  const previous = runner.rows.at(-1)
  const rows = course(round.seed, tier, stage, round.fixed)
  const delay = previous ? Math.max(0, previous.at + PACE[tier].recovery - rows[0].at) : 0
  const fork = rows.find(row => row.high > 0)
  if (fork) runner.boardwalk = [Math.round(distanceAt(fork.at) * 100), Math.round(distanceAt(fork.joinAt) * 100), fork.high]
  runner.rows.push(...rows.map((row, i) => ({
    ...row, at: row.at + (i === 0 ? delay : 0), cm: Math.round(distanceAt(row.at + (i === 0 ? delay : 0)) * 100),
    tier, status: coming, usedFlare: false, effect: 0,
  })))
}

function near(row, sample) {
  return row.at - sample.changedAt >= 0 && row.at - sample.changedAt <= BRUSH_MS &&
    row.lanes.some((move, lane) => move === block && Math.abs(lane - sample.lane) === 1)
}

function covers(looks, from, end) {
  const first = looks.findLastIndex(sample => sample.at <= from)
  if (first < 0) return false
  for (let i = first + 1; i < looks.length; i++) {
    if (looks[i].at - looks[i - 1].at > LOOK_GAP_MS) return false
    if (looks[i].at >= end) return true
  }
  return false
}

function clearWith(runner, row) {
  const { at, lanes, tier } = row
  const late = PACE[tier].late
  const stormJump = tier === 'fast' ? FAST_STORM_JUMP_EARLY_MS : tier === 'standard' ? REGULAR_STORM_JUMP_EARLY_MS : JUMP_EARLY_MS
  const jumpEarly = at >= FAST_STORM_AT && !runner.slow ? stormJump : JUMP_EARLY_MS
  const contact = runner.looks.findLast(sample => sample.at <= at)
  const after = runner.looks.find(sample => sample.at >= at)
  if (!contact || at - contact.at > LOOK_GAP_MS || !after || after.at - at > LOOK_GAP_MS) return null
  const around = [contact, ...runner.looks.filter(look => look.at > at && look.at <= at + late)]
  for (const sample of around) {
    const move = lanes[sample.lane]
    if (move === open && (sample === contact || sample.changedAt >= at - STEP_EARLY_MS)) return { sample, move }
    if (move === jump) {
      const lifted = runner.jumps.find(time => time > at - jumpEarly && time <= at + late)
      if (lifted !== undefined) return { sample, move, delta: lifted - at }
    }
  }
  for (const sample of runner.looks) {
    if (sample.at < at - DUCK_EARLY_MS || sample.at > at + late || lanes[sample.lane] !== duck) continue
    const held = sample.tucked && sample.at - sample.downAt >= DUCK_HOLD_MS
    const jumped = runner.jumps.some(time => time >= sample.downAt && time <= sample.at + STEP_EARLY_MS)
    if (held && !jumped) return { sample, move: duck, delta: sample.downAt - at }
  }
  return null
}

function scoreClear(runner, row, { sample, move }) {
  row.status = clear
  runner.streak++
  runner.lastClear = row.at
  runner.bestStreak = Math.max(runner.streak, runner.bestStreak)
  const multiplier = runner.streak >= 6 ? 3 : runner.streak >= 3 ? 2 : 1
  const reward = row.reward === sample.lane
  const brush = near(row, sample)
  row.effect = brush ? 1 : reward && row.spark ? 2 : 0
  runner.score += POINTS.clear * multiplier + (brush ? POINTS.brush : 0)
  if (reward) {
    runner.score += row.spark ? POINTS.spark : POINTS.lights
    if (row.spark) { runner.sparks = Math.min(SPARKS_PER_FLARE, runner.sparks + 1); runner.collected++ }
  }
  runner.cleared++
  runner.judged++
  runner.byMove[move][0]++
  runner.recent.push(reward && row.spark ? 2 : 1)
}

function missed(runner, row, at) {
  const sample = runner.looks.findLast(one => one.at <= row.at)
  const expected = row.lanes[sample?.lane ?? runner.lane]
  const timing = expected === jump ? runner.jumps.find(time => time > row.at + PACE[row.tier].late)
    : expected === duck ? runner.looks.find(look => look.at > row.at + PACE[row.tier].late && look.tucked)?.downAt
    : runner.looks.find(look => look.at > row.at + PACE[row.tier].late && row.lanes[look.lane] === open)?.changedAt
  if (Number.isFinite(timing)) runner.missesMs.push(Math.round(timing - row.at))
  runner.byMove[expected][1]++
  runner.judged++
  runner.streak = 0
  runner.recent.push(0)
  if (runner.armed) {
    runner.armed = false
    row.status = shield
    return
  }
  row.status = hit
  runner.lastHit = at
  runner.health--
  if (runner.health === 0) runner.endedAt = at
}

function judge(runner, row, at) {
  if (row.archAt && !row.usedFlare && !runner.armed && runner.sparks >= SPARKS_PER_FLARE &&
      runner.here && !runner.armsUsed && runner.seenAt >= row.archAt - ARCH_EARLY_MS && runner.seenAt <= row.archAt + ARCH_LATE_MS &&
      runner.seenAt - runner.armsAt >= ARMS_HOLD_MS) {
    row.usedFlare = runner.armed = runner.armsUsed = true
    runner.sparks = 0
    runner.score += POINTS.flare
    runner.surge = 1; runner.surgeAt = Math.round(at)
  }
  if (row.status !== coming || at < row.at) return
  if (row.at < runner.lastHit + MERCY_MS[row.tier]) {
    row.status = mercy
    return
  }
  if (row.wave) {
    if (at < row.at + PACE[row.tier].late) return
    const contact = runner.looks.findLast(one => one.at <= row.at)
    if (!contact || row.at - contact.at > LOOK_GAP_MS || runner.surge === 1) {
      row.status = runner.surge === 1 ? clear : unsure
      return
    }
    if (runner.surge === 0) { runner.surge = 2; runner.surgeAt = Math.round(at) }
    if (contact.lane >= 3 - row.wave) missed(runner, row, at)
    else {
      row.status = clear
      if (row.wave === 1) runner.streak = 0
    }
    return
  }
  if (row.high > 0 && runner.joinAt < row.at) {
    const contact = runner.looks.findLast(sample => sample.at <= row.at)
    if (contact && runner.seenAt >= row.at) {
      runner.route = contact.lane === row.high - 1 ? row.high : -row.high
      runner.joinAt = row.joinAt
      runner.lane = contact.lane
    }
  }
  const late = PACE[row.tier].late
  // Leave enough time to distinguish a deliberate duck from a jump wind-up.
  const looksReady = runner.seenAt >= row.at + Math.min(late, EARLIEST_CLEAR_MS)
  const move = looksReady ? clearWith(runner, row) : null
  if (move?.move === duck && runner.seenAt < row.at + late && at < row.at + JUDGE_WAIT_MS) return
  if (move) { scoreClear(runner, row, move); return }
  if (at < row.at + JUDGE_WAIT_MS) return
  if (covers(runner.looks, row.at - STEP_EARLY_MS, row.at + late) && !(runner.slow && row.lanes.every(kind => kind === jump) && !runner.here)) {
    missed(runner, row, at)
  } else {
    row.status = unsure
    runner.uncertain++
    runner.byMove[row.lanes[runner.lane]][2]++
  }
}

export function play(round, places, { at }) {
  const travelled = distanceAt(at) - distanceAt(round.at)
  round.at = at
  round.runners.forEach((runner, i) => {
    if (runner.endedAt !== null) return
    const place = places[i]
    look(runner, place, at)
    if (runner.nextStage < STAGES.length && at >= STAGES[runner.nextStage] - SWITCH_AHEAD_MS) appendStage(round, runner)
    for (const row of runner.rows) {
      if (row.at > at + ARMS_HOLD_MS || row.at < at - JUDGE_TAIL_MS) continue
      judge(runner, row, at)
    }
    for (const [i, [from, to]] of BREATHS.entries()) {
      const midpoint = (from + to) / 2
      if (!(runner.breathMask & (1 << i)) && runner.here && Math.abs(runner.seenAt - midpoint) <= 290 &&
          runner.lane === (i % 2 === 0 ? right : left)) {
        runner.breathMask |= 1 << i
        runner.score += POINTS.lights
        runner.lastClear = Math.round(at)
      }
    }
    if (runner.streak && at - runner.lastClear > 3600) runner.streak = 0
    if (at - Math.max(0, runner.seenAt) <= LOST_MS) runner.distance += travelled
    else runner.interrupted = true
  })
}

export function isDone(round) {
  return round.runners.every(runner => runner.endedAt !== null)
}

// [stage, distance cm, people]. A person has [pips, score, streak, lane, duck, charge, armed, ended, slow, rows, jumps, route, raised boardwalk].
// A row has [id, impact ms, left/middle/right requirements, reward lane, spark, flare arch ms, outcome, payoff, cm, phrase, high lane, barrel start lane].
export function show(round) {
  return [stageOf(round.at), Math.round(distanceAt(round.at) * 100), round.runners.map(runner => [
    runner.health, runner.score, runner.streak, runner.lane, Number(runner.tucked), runner.sparks, Number(runner.armed),
    Number(runner.endedAt !== null), Number(runner.slow),
    runner.rows.filter(row => row.at >= round.at - FRAME_TAIL_MS && row.at <= round.at + SHOW_AHEAD_MS).slice(0, 5)
      .map(row => [row.id, row.at, ...row.lanes, row.reward, Number(row.spark), row.archAt, row.status,
        row.effect ?? 0, row.cm, row.phrase || 0, row.high || 0, row.roller || 0, row.wave || 0]),
    runner.jumpCount, runner.route, runner.boardwalk, [runner.surge, runner.surgeAt], Math.round(runner.lastClear || 0), runner.breathMask,
  ])]
}

export function result(round) {
  const runners = round.runners.map(runner => {
    const gates = runner.judged + runner.uncertain
    const endedAt = runner.endedAt ?? round.at
    const delivered = runner.endedAt === null && round.at >= RUN_MS
    return {
      score: runner.score, distance: Math.round(runner.distance), health: runner.health, streak: runner.bestStreak,
      sparks: runner.collected, delivered, medal: delivered ? runner.health === PIPS && runner.cleared / gates >= 0.8 && runner.recent.every(n => n > 0) ? 3 : 2 : endedAt >= STAGES[2] ? 1 : 0,
      cleared: runner.cleared, judged: runner.judged, unsure: runner.uncertain, interrupted: runner.interrupted,
      endedAt: Math.round(endedAt), byMove: runner.byMove, late: runner.missesMs, profile: runner.profile,
    }
  })
  const each = runners.map(one => one.score)
  return { score: each.reduce((sum, score) => sum + score, 0), each, runners }
}
