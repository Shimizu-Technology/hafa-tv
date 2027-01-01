import { INTENT } from '../../camera/intent.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { course, distanceAt, stageOf } from './course.mjs'
import world from './world.js'
import {
  BREATHS, ARCH_EARLY_MS, ARCH_LATE_MS, ARMS_DOWN, ARMS_HOLD_MS, ARMS_UP, BRUSH_MS, CROUCH_DOWN, CROUCH_UP, MERCY_MS,
  FRAME_TAIL_MS, JUDGE_TAIL_MS, JUDGE_WAIT_MS, LANE, LANE_HOLD_MS, LOOK_GAP_MS,
  LOOK_MEMORY_MS, LOST_MS, LOW_RATE_GAP_MS, LOW_RATE_LOOKS, MAX_AGE_MS,
  MOVE, OUTCOME, PACE, PIPS, POINTS, RUN_MS, SAMPLE_MS, SIDE_IN, SIDE_OUT, SPARKS_PER_FLARE, STAGES,
  SHOW_AHEAD_MS, SWITCH_AHEAD_MS, TIERS,
} from './tuning.mjs'

const { left, middle, right } = LANE
const { open, block, jump, duck } = MOVE
const { coming, clear, hit, unsure, shield, mercy } = OUTCOME
const { motion, laneOf, waterEdge } = world.HafaLanternWorld

function newRunner(tier) {
  return {
    tier, health: PIPS, score: 0, streak: 0, bestStreak: 0, sparks: 0, armed: false,
    lane: middle, route: 0, routeAt: -Infinity, joinAt: 0, candidate: middle, candidateAt: -Infinity, changedAt: -Infinity,
    motion: motion.initial(), tucked: false, downAt: -Infinity, cue: null, previewJumpAt: -Infinity, armsAt: Infinity, armsUsed: false,
    seenAt: -Infinity, here: false, looks: [], jumps: [], jumpCount: 0, slow: false, gaps: [],
    nextStage: 0, rows: [], boardwalk: [], profile: [], lastHit: -Infinity, streakLeft: 3600, surge: 0, surgeAt: 0, collected: 0, breathMask: 0,
    cleared: 0, judged: 0, uncertain: 0, byMove: Array.from({ length: 4 }, () => [0, 0, 0]),
    missesMs: [], recent: [], distance: 0, interrupted: false, endedAt: null,
  }
}

export function begin({ people, options }) {
  const tier = TIERS.includes(options.pace) ? options.pace : 'standard'
  const round = {
    at: 0, pace: tier, seed: options.seed ?? 0, fixed: options.course === 'fixed',
    runners: Array.from({ length: people }, () => newRunner(tier)),
  }
  for (const runner of round.runners) appendStage(round, runner)
  return round
}

// Ingest the same seat-scoped gesture that goes to the TV. A later detector count
// confirms this motion without starting a second takeoff.
export function cueMotion(round, index, code) {
  if (code !== INTENT.jump && code !== INTENT.duck) return
  const runner = round.runners[index]
  if (runner && runner.endedAt === null) runner.cue = { code, at: round.at }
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
  const stage = runner.nextStage++
  const tier = runner.tier
  runner.profile.push(tier)
  const previous = runner.rows.at(-1)
  const rows = course(round.seed, tier, stage, round.fixed)
  const delay = previous ? Math.max(0, previous.at + PACE[tier].recovery - rows[0].at) : 0
  const fork = rows.find(row => row.high > 0)
  if (fork) runner.boardwalk = [Math.round(distanceAt(fork.at, round.pace) * 100), Math.round(distanceAt(fork.joinAt, round.pace) * 100), fork.high]
  runner.rows.push(...rows.map((row, i) => ({
    ...row, at: row.at + (i === 0 ? delay : 0), cm: Math.round(distanceAt(row.at + (i === 0 ? delay : 0), round.pace) * 100),
    tier, status: coming, usedFlare: false, effect: 0,
  })))
}

function near(row, sample) {
  return row.at - sample.changedAt >= 0 && row.at - sample.changedAt <= BRUSH_MS &&
    row.lanes.some((move, lane) => move === block && Math.abs(lane - sample.lane) === 1)
}

function scoreClear(runner, row, lane, pass, reward) {
  row.status = clear
  const move = row.lanes[lane]
  const brush = pass && near(row, { lane, changedAt: runner.changedAt })
  if (pass || reward) {
    runner.streak++
    runner.streakLeft = 3600
    runner.lastClear = row.at
    runner.bestStreak = Math.max(runner.streak, runner.bestStreak)
    const multiplier = runner.streak >= 6 ? 3 : runner.streak >= 3 ? 2 : 1
    if (pass) runner.score += POINTS.clear * multiplier + (brush ? POINTS.brush : 0)
    if (reward) {
      row.effect = row.spark ? 2 : 3
      runner.score += row.spark ? POINTS.spark : POINTS.lights
      if (row.spark) { runner.sparks = Math.min(SPARKS_PER_FLARE, runner.sparks + 1); runner.collected++ }
    } else if (brush) row.effect = 1
    runner.cleared++
    runner.judged++
    runner.byMove[move][0]++
    runner.recent.push(reward && row.spark ? 2 : 1)
  }
}

function missed(runner, row, at) {
  const [contact, , kind] = row.contact
  const late = runner.looks.find(look => look.at > contact &&
    (kind === block ? row.lanes[look.lane] === open : kind === duck && look.tucked))
  if (late) runner.missesMs.push(Math.round(late.at - contact))
  runner.byMove[kind][1]++
  runner.judged++
  runner.streak = 0
  runner.recent.push(0)
  runner.lastHit = contact
  if (runner.armed && !row.wave) {
    runner.armed = false
    row.status = shield
    return
  }
  row.status = hit
  runner.health--
  if (runner.health === 0) runner.endedAt = at
}

function judge(runner, row, at, distance, pose) {
  if (row.archAt && !row.usedFlare && !runner.armed && runner.sparks >= SPARKS_PER_FLARE &&
      runner.here && !runner.armsUsed && runner.seenAt >= row.archAt - ARCH_EARLY_MS && runner.seenAt <= row.archAt + ARCH_LATE_MS &&
      runner.seenAt - runner.armsAt >= ARMS_HOLD_MS) {
    row.usedFlare = runner.armed = runner.armsUsed = true
    runner.sparks = 0
    runner.surge = 1; runner.surgeAt = Math.round(at)
  }
  if (row.status !== coming) return
  if (!row.contact) {
    const ahead = (row.cm === undefined ? distanceAt(row.at, runner.tier) : row.cm / 100) - distance
    if (!row.wave && ahead > motion.contactZ) return
    const lane = Math.max(left, Math.min(right, middle + Math.round(pose.x / laneOf(right))))
    const recent = runner.here && at - runner.seenAt <= MAX_AGE_MS + STEP_MS

    if (row.high > 0 && runner.joinAt < row.at) {
      runner.route = lane === row.high - 1 ? row.high : -row.high
      runner.routeAt = at
      runner.joinAt = row.joinAt
    }
    const immune = at - runner.lastHit <= MERCY_MS
    const reward = recent && row.reward === lane && Math.abs(pose.x - laneOf(lane)) < 0.6
    if (row.wave) {
      const starts = row.wave === 1 ? 36500 : 39000
      const ends = row.wave === 1 ? 39000 : 41350
      if (at >= ends || row.wave === 2 && row.tier === 'easy') {
        row.status = clear
        return
      }
      if (at < starts || immune || runner.surge === 1 ||
          pose.x < waterEdge(at, null, row.tier === 'easy') || pose.hop > 0.22) return
      row.contact = [Math.round(at), lane, block, 0]
      if (!runner.surge) { runner.surge = 2; runner.surgeAt = Math.round(at) }
    } else {
      // Read the avatar at the pier's contact plane, including steps in progress.
      const hazard = row.lanes.findIndex((move, i) => motion.collides(move, pose) &&
        Math.abs(pose.x - laneOf(i)) < motion.width(move) &&
        (row.high >= 0 || runner.route <= 0 || i === lane))
      if (immune) {
        if (reward && hazard === -1) scoreClear(runner, row, lane, false, true)
        else row.status = mercy
        return
      }
      if (hazard === -1) {
        if (!recent) { row.status = unsure; runner.uncertain++; return }
        const pass = row.lanes[lane] !== open ||
          (runner.route <= 0 && row.lanes.some((move, i) => move === block && Math.abs(i - lane) === 1))
        scoreClear(runner, row, lane, pass, reward)
        return
      }
      row.contact = [Math.round(at), hazard, row.lanes[hazard], runner.armed ? 1 : 0]
    }
  }
  const [contact, lane, move] = row.contact
  const look = runner.looks.findLast(sample => sample.at <= contact + 65 && sample.at >= contact - 120)
  const touched = runner.looks.find(sample => sample.at >= contact)
  if (look && touched && runner.seenAt >= contact + 65) {
    const hopWindow = row.at < 40_000 || row.tier === 'easy' ? 360 : row.tier === 'fast' ? 110 : 235
    const clearInTime = row.wave ? laneOf(look.lane) < waterEdge(contact, null, row.tier === 'easy') : move === jump ? runner.jumps.some(time => time >= contact - hopWindow && time <= contact + 55)
      : move === duck ? look.tucked && look.downAt >= contact - 360
      : row.lanes[look.lane] === open && look.lane !== lane &&
        look.changedAt >= contact - BRUSH_MS && look.changedAt <= contact + 65
    if (clearInTime) {
      row.status = clear
      row.effect = 1
      runner.score += POINTS.brush
      return
    }
    missed(runner, row, at)
  } else if (at >= contact + JUDGE_WAIT_MS) {
    row.status = unsure
    runner.uncertain++
    runner.byMove[move][2]++
  }
}

export function play(round, places, { at }) {
  const elapsed = at - round.at
  const distance = distanceAt(at, round.pace)
  const travelled = distance - distanceAt(round.at, round.pace)
  round.at = at
  round.runners.forEach((runner, i) => {
    if (runner.endedAt !== null) return
    const place = places[i]
    const jumps = runner.jumpCount
    look(runner, place, at)
    const cue = runner.here && runner.cue && at - runner.cue.at <= 120 ? runner.cue.code : INTENT.none
    runner.cue = null
    const jumped = cue === INTENT.jump || runner.jumpCount !== jumps && at - runner.previewJumpAt >= 300
    if (cue === INTENT.jump && !motion.at(runner.motion, at).airborne) runner.previewJumpAt = at
    const ducked = runner.tucked || cue === INTENT.duck
    if (runner.nextStage < STAGES.length && at >= STAGES[runner.nextStage] - SWITCH_AHEAD_MS) appendStage(round, runner)
    const beam = runner.rows.find(row => row.at >= at && row.at <= at + 1400 &&
      row.lanes[runner.lane] === duck)
    const rail = runner.rows.find(row => row.at >= at && row.at <= at + 760 && row.lanes[runner.lane] === jump)
    motion.update(runner.motion, at, runner.lane, ducked, beam ? beam.at + 120 : -1e6, jumped, rail?.at ?? at)
    const pose = motion.at(runner.motion, at)
    const onRamp = runner.route > 0 && at - runner.routeAt < 1350
    const boost = onRamp ? 1.35 * Math.sin(Math.PI * (at - runner.routeAt) / 1350) ** 2 : 0
    runner.viewDistance = distance + boost
    for (const row of runner.rows) {
      if (row.roller && !row.rollLocked && row.at - at <= 1600) {
        const occupied = Math.max(left, Math.min(right, middle + Math.round(pose.x / laneOf(right))))
        const target = row.tier === 'easy' ? occupied === right ? left : right : occupied
        row.roller = target === left ? right + 1 : left + 1
        row.lanes = row.lanes.map((_, lane) => lane === target ? block : open)
        row.rollLocked = true
      }
      if (row.wave ? at < 36500 || at > 41700 : row.at > at + ARMS_HOLD_MS || row.at < at - JUDGE_TAIL_MS) continue
      judge(runner, row, at, runner.viewDistance, pose)
    }
    for (const [i, [from, to]] of BREATHS.entries()) {
      const midpoint = (from + to) / 2
      if (!(runner.breathMask & (1 << i)) && runner.here && Math.abs(distanceAt(midpoint, round.pace) - distance) <= 0.65 &&
          Math.abs(pose.x - laneOf(i % 2 === 0 ? right : left)) < 0.65) {
        runner.breathMask |= 1 << i
        runner.score += POINTS.lights
        runner.lastClear = Math.round(at)
      }
    }
    if (runner.streak && runner.rows.some(row => row.status === coming && row.at > at && row.at - at < 2200 &&
      (row.reward >= 0 || row.lanes.some(move => move !== open)) && !row.wave)) {
      runner.streakLeft = Math.max(0, runner.streakLeft - elapsed)
    }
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
  return [stageOf(round.at), Math.round(distanceAt(round.at, round.pace) * 100), round.runners.map(runner => [
    runner.health, runner.score, runner.streak, runner.lane, Number(runner.tucked), runner.sparks, Number(runner.armed),
    Number(runner.endedAt !== null), Number(runner.slow),
    runner.rows.filter(row => (row.wave && (row.status === coming && round.at <= 41400 || row.contact && round.at - row.contact[0] <= FRAME_TAIL_MS) ||
        row.at >= round.at - FRAME_TAIL_MS) && row.at <= round.at + SHOW_AHEAD_MS).slice(0, 5)
      .map(row => [row.id, row.at, ...row.lanes, row.reward, Number(row.spark), row.archAt, row.status,
        row.effect ?? 0, row.cm, row.phrase || 0, row.high || 0, row.roller || 0, row.wave || 0, row.contact || []]),
    runner.jumpCount, runner.route, runner.boardwalk, [runner.surge, runner.surgeAt], Math.round(runner.lastClear || 0), runner.breathMask, runner.motion.slice(), Math.round(runner.streakLeft),
    BREATHS.map(([from, to]) => Math.round(distanceAt((from + to) / 2, round.pace) * 100)), Math.round((runner.viewDistance ?? distanceAt(round.at, round.pace)) * 100),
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
