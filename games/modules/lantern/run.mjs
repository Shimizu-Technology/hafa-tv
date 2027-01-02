import { INTENT } from '../../camera/intent.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { course, distanceAt, stageOf } from './course.mjs'
import { levelCourse, levelOf } from './levels.mjs'
import world from './world.js'
import {
  BREATHS, ARCH_EARLY_MS, ARCH_LATE_MS, ARMS_DOWN, ARMS_HOLD_MS, ARMS_UP, BRUSH_MS, CAMERA_BLINK_MS, CROUCH_DOWN, CROUCH_UP, MERCY_MS,
  DODGE_GRACE_MS, FRAME_TAIL_MS, HOP_GRACE_MS, JOIN_GRACE_MS, JUDGE_TAIL_MS, JUDGE_WAIT_MS, LANE, LOOK_GAP_MS,
  LOOK_MEMORY_MS, LOOK_TAIL_MS, LOW_RATE_GAP_MS, LOW_RATE_LOOKS, MAX_AGE_MS,
  MOVE, OUTCOME, PACE, PIPS, POINTS, REAL_STEP, RESUME_MS, RUN_MS, SAMPLE_MS, SEAT_WAIT_MS, SIDE_IN, SIDE_OUT, SOLO_WAIT_MS, SPARKS_PER_FLARE, STAGES,
  SHOW_AHEAD_MS, STEP_HISTORY_MS, SWITCH_AHEAD_MS, TIERS,
} from './tuning.mjs'

const { left, middle, right } = LANE
const { open, block, jump, duck } = MOVE
const { coming, clear, hit, unsure, shield, mercy } = OUTCOME
const { motion, laneOf, waterEdge } = world.HafaLanternWorld

function newRunner(tier, seat) {
  return {
    tier, seat, joined: false, active: false, retiredAt: null, missingAt: null, moves: [0, 0, 0], health: PIPS, score: 0, streak: 0, bestStreak: 0, sparks: 0, armed: false,
    lane: middle, route: 0, routeAt: -Infinity, joinAt: 0, candidate: middle, candidateAt: -Infinity, changedAt: -Infinity,
    motion: motion.initial(), tucked: false, cue: null, previewJumpAt: -Infinity, armsAt: Infinity, armsUsed: false,
    seenAt: -Infinity, here: false, looks: [], jumps: [], lastJumpAt: -Infinity, jumpCount: 0, slow: false, gaps: [],
    nextStage: 0, rows: [], boardwalk: [], profile: [], lastHit: -Infinity, streakLeft: 3600, surge: 0, surgeAt: 0, collected: 0, breathMask: 0,
    cleared: 0, judged: 0, uncertain: 0, byMove: Array.from({ length: 4 }, () => [0, 0, 0]),
    missesMs: [], recent: [], distance: 0, interrupted: false, endedAt: null,
  }
}

export function begin({ people, options, gates = null }) {
  const given = TIERS.includes(options.pace) ? options.pace : 'standard'
  const level = options.run ? levelOf(options.run.level) : null // Without one it's the course for measuring.
  const tier = level && given !== 'easy' ? level.fast ? 'fast' : 'standard' : given
  const round = {
    level, gates: gates ?? (level && levelCourse(level.number, { gentle: tier === 'easy', kind: options.run.kind })), calm: tier === 'easy' || level !== null && !level.storm,
    at: 0, started: false, holding: false, resumeLeft: RESUME_MS, presenceAt: null, visibleAt: -Infinity, pace: tier,
    runners: Array.from({ length: people }, (_, seat) => newRunner(tier, seat)),
  }
  for (const runner of round.runners) appendStage(round, runner)
  return round
}

// Ingest the same seat-scoped gesture that goes to the TV. A later detector count
// confirms this motion without starting a second takeoff.
export function cueMotion(round, index, code) {
  if (code !== INTENT.jump && code !== INTENT.duck) return
  const runner = round.runners[index]
  if (runner && (!round.started || runner.active) && runner.endedAt === null) runner.cue = { code, at: round.at }
}

function placeLane(side, lane) {
  if (side <= -SIDE_IN || lane === left && side < -SIDE_OUT) return left
  if (side >= SIDE_IN || lane === right && side > SIDE_OUT) return right
  return middle
}

const isHere = (place, at) => Boolean(place?.here && at - place.seenAt <= MAX_AGE_MS + STEP_MS)

function markMove(runner, at) {
  if (at >= 0 && at <= RUN_MS) runner.moves[Math.min(2, Math.floor(at * 3 / RUN_MS))]++
}

function jumpAt(runner, seenAt) {
  runner.jumps.push(seenAt)
  runner.lastJumpAt = seenAt
  runner.jumpCount++
  markMove(runner, seenAt)
}

function look(runner, place, at) {
  if (!runner.here) return
  const seenAt = Math.min(place.seenAt, at)
  // A one-shot jump still counts when jitter puts its detector look inside the pose throttle.
  if (place.jumped && seenAt > runner.lastJumpAt) jumpAt(runner, seenAt)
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
  const side = place.side
  const previous = runner.looks.at(-1)
  const moved = runner.looks.some(sample => sample.lane === runner.lane && sample.candidate === runner.lane &&
    seenAt - sample.at <= STEP_HISTORY_MS && Math.abs(side - sample.side) >= REAL_STEP)
  let requested = placeLane(side, runner.lane)
  // A small step across a biased stance can cross the middle without crossing 28.
  // Returning to middle uses the lower threshold in placeLane.
  if (!place.thumb && runner.lane === middle && moved && Math.abs(side) >= 25 && Math.abs(side) < SIDE_IN) {
    requested = side < 0 ? left : right
  }
  const next = runner.route > 0 ? runner.route - 1
    : runner.route < 0 && requested === -runner.route - 1 ? middle : requested
  if (next !== runner.candidate) Object.assign(runner, { candidate: next, candidateAt: seenAt })
  if (next !== runner.lane) {
    const settle = previous?.requested === next && seenAt - previous.at <= MAX_AGE_MS + STEP_MS
    const placed = next === middle
      ? Math.abs(side) <= SIDE_OUT && Math.abs(previous?.side ?? Infinity) <= SIDE_OUT
      : Math.abs(side) >= 35 && Math.abs(previous?.side ?? 0) >= 35
    const steadyTravel = runner.looks.some(sample => sample.lane === runner.lane &&
      sample.candidate === runner.lane && Math.abs(side - sample.side) >= REAL_STEP)
    if (place.thumb || settle && (steadyTravel || placed || runner.route !== 0)) {
      if (place.thumb || runner.route === 0) markMove(runner, seenAt)
      Object.assign(runner, { lane: next, changedAt: runner.candidateAt })
    }
  }

  const gentle = runner.tier === 'easy'
  const tucked = place.crouch >= (gentle ? runner.tucked ? 34 : 47 : runner.tucked ? CROUCH_UP : CROUCH_DOWN)
  if (tucked && !runner.tucked) markMove(runner, seenAt)
  runner.tucked = tucked

  const up = Math.min(place.left, place.right)
  if (up <= ARMS_DOWN) Object.assign(runner, { armsAt: Infinity, armsUsed: false })
  if (up >= ARMS_UP && runner.armsAt === Infinity) runner.armsAt = seenAt
  const armLift = !runner.armsUsed && seenAt - runner.armsAt >= ARMS_HOLD_MS
  // A slow camera may miss a whole hop. The same two held hands can clear a rail in Gentle or after a low rate is detected.
  if (armLift && !place.thumb && (runner.slow || runner.tier === 'easy')) {
    const arch = runner.sparks >= SPARKS_PER_FLARE && runner.rows.some(row => row.archAt &&
      seenAt >= row.archAt - ARCH_EARLY_MS - ARMS_HOLD_MS && seenAt <= row.archAt + ARCH_LATE_MS)
    if (!arch) {
      if (seenAt > runner.lastJumpAt) jumpAt(runner, seenAt)
      runner.armsUsed = true
    }
  }

  // Evidence can show a sidestep in progress while the avatar still holds its lane.
  const candidate = runner.route === 0 && next === runner.lane ? placeLane(side, middle) : next
  runner.looks.push({ at: seenAt, lane: runner.lane, candidate, requested: next, side, tucked })
  runner.looks = runner.looks.filter(sample => sample.at >= at - LOOK_MEMORY_MS)
  runner.jumps = runner.jumps.filter(time => time >= at - LOOK_MEMORY_MS)
}

function appendStage(round, runner) {
  if (runner.nextStage >= STAGES.length) return
  const stage = runner.nextStage++
  const tier = runner.tier
  runner.profile.push(tier)
  const previous = runner.rows.at(-1)
  const rows = round.gates ? round.gates.filter(row => row.place === stage) : course(tier, stage)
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
  row.passed = true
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
  if (row.free) { row.status = mercy; return } // The first of something new.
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

// Two looks can agree on the new lane. A brief dodge caught in just one look
// needs motion on the way out or back as well as the look at the farthest point.
function crossed(looks, index, from) {
  const next = looks[index]
  const before = looks.slice(0, index).filter(sample =>
    sample.lane === from && sample.candidate === from && next.at - sample.at <= STEP_HISTORY_MS)
  const origin = before.find(sample => Math.abs(next.side - sample.side) >= REAL_STEP)
  if (!origin) return false
  const movement = next.side - origin.side
  const toward = Math.sign(movement)
  const agrees = sample => sample?.candidate === next.candidate &&
    Math.abs(sample.at - next.at) <= LOOK_GAP_MS && Math.abs(sample.side - origin.side) >= SIDE_OUT
  if (agrees(looks[index - 1]) || agrees(looks[index + 1])) return true
  return [looks[index - 1], looks[index + 1]].some(sample => sample && sample !== origin &&
    Math.abs(sample.at - next.at) <= LOOK_GAP_MS &&
    (sample.side - origin.side) * toward >= 8 && (next.side - sample.side) * toward >= 8)
}

function madeTheMove(runner, row, contact, lane, move, calm) {
  const hopped = runner.jumps.some(time => time >= contact - HOP_GRACE_MS && time <= contact + 55)
  if (!row.wave && move === jump && hopped) return true
  const edge = row.wave ? waterEdge(contact, null, calm) : null
  return runner.looks.some((sample, index, looks) => {
    if (sample.at < contact - DODGE_GRACE_MS || sample.at > contact + LOOK_TAIL_MS) return false
    if (row.wave) {
      if (laneOf(sample.lane) < edge) return true
      const wet = looks.slice(0, index).findLast(previous => laneOf(previous.lane) >= edge)
      return laneOf(sample.candidate) < edge && wet && crossed(looks, index, wet.lane)
    }
    const passes = into => {
      const required = row.lanes[into]
      return required === open || required === duck && sample.tucked || required === jump && hopped
    }
    return passes(sample.lane) || sample.candidate !== sample.lane && crossed(looks, index, lane) && passes(sample.candidate)
  })
}

function looksAcross(runner, at) {
  return runner.looks.some(sample => sample.at >= at - 120 && sample.at <= at) &&
    runner.looks.some(sample => sample.at >= at && sample.at <= at + 120)
}

function judge(runner, row, at, distance, pose, { isBlind, calm }) {
  if (row.archAt && !row.usedFlare && !runner.armed && runner.sparks >= SPARKS_PER_FLARE &&
      runner.here && !runner.armsUsed && runner.seenAt >= row.archAt - ARCH_EARLY_MS && runner.seenAt <= row.archAt + ARCH_LATE_MS &&
      runner.seenAt - runner.armsAt >= ARMS_HOLD_MS) {
    row.usedFlare = runner.armed = runner.armsUsed = true
    runner.sparks = 0
    runner.surge = 1; runner.surgeAt = Math.round(at)
  }
  if (row.status !== coming) return
  if (isBlind && (row.contact || row.unseen !== undefined)) { row.status = mercy; return }
  if (row.unseen !== undefined) {
    const plane = row.unseen
    if (runner.here && looksAcross(runner, plane)) {
      // The looks can verify the pass. The opportunity to score at the gate has gone.
      row.status = clear
      row.passed = true
    } else if (at >= plane + JUDGE_WAIT_MS) {
      row.status = unsure
      runner.uncertain++
    }
    return
  }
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
    const immune = isBlind || at - runner.lastHit <= MERCY_MS
    const reward = recent && row.reward === lane && Math.abs(pose.x - laneOf(lane)) < 0.6
    if (row.wave) {
      const starts = row.wave === 1 ? 36500 : 39000
      const ends = row.wave === 1 ? 39000 : 41350
      if (at >= starts && at < ends && recent &&
          (pose.x < waterEdge(at, null, calm) || pose.hop > 0.22 || runner.surge === 1)) row.passed = true
      if (at >= ends || row.wave === 2 && calm) {
        row.status = row.passed || row.wave === 2 && calm ? clear : unsure
        if (row.status === unsure) runner.uncertain++
        return
      }
      if (at < starts || immune || runner.surge === 1 ||
          pose.x < waterEdge(at, null, calm) || pose.hop > 0.22) return
      row.contact = [Math.round(at), lane, block, 0]
      if (!runner.surge) { runner.surge = 2; runner.surgeAt = Math.round(at) }
    } else {
      // Read the avatar at the pier's contact plane, including steps in progress.
      const hazard = row.lanes.findIndex((move, i) => motion.collides(move, pose) &&
        Math.abs(pose.x - laneOf(i)) < motion.width(move) &&
        (row.high >= 0 || runner.route <= 0 || i === lane))
      if (immune) {
        if (reward && hazard === -1) scoreClear(runner, row, lane, false, true)
        else {
          row.status = mercy
          row.passed = recent && hazard === -1
        }
        return
      }
      if (hazard === -1) {
        const pass = row.lanes[lane] !== open ||
          (runner.route <= 0 && row.lanes.some((move, i) => move === block && Math.abs(i - lane) === 1))
        if (!recent) { row.unseen = at; return }
        scoreClear(runner, row, lane, pass, reward)
        return
      }
      row.contact = [Math.round(at), hazard, row.lanes[hazard], runner.armed ? 1 : 0]
    }
  }
  const [contact, lane, move] = row.contact
  row.cameraGap ||= !runner.here
  const look = runner.looks.findLast(sample => sample.at <= contact + LOOK_TAIL_MS && sample.at >= contact - 120)
  const enough = runner.seenAt >= contact + LOOK_TAIL_MS
  const deadline = contact + JUDGE_WAIT_MS
  const pendingStep = look && look.candidate !== look.lane && look.candidate !== lane
  if ((!enough || !runner.here) && at < deadline || !enough && pendingStep && at < deadline + 2 * STEP_MS) return
  const observed = !row.cameraGap || looksAcross(runner, contact)
  if (look && observed && madeTheMove(runner, row, contact, lane, move, calm)) {
    row.status = clear
    row.passed = true
    row.effect = 1
    runner.score += POINTS.brush
  } else if (look && observed && enough && runner.here && at <= deadline + STEP_MS) {
    missed(runner, row, at)
  } else {
    row.status = unsure
    runner.uncertain++
    runner.byMove[move][2]++
  }
}

// `round.late` is how much later than usual people see the run. What's still ahead of them comes that much earlier.
export function play(round, places, { at, wallAt = at }) {
  const late = round.late ?? 0
  const elapsed = at - round.at
  const distance = distanceAt(at, round.pace)
  const travelled = distance - distanceAt(round.at, round.pace)
  round.at = at
  if (round.presenceAt !== wallAt) updatePresence(round, places, at, wallAt)
  for (const runner of round.runners) {
    if (!runner.active || runner.endedAt !== null) continue
    const place = places[runner.seat]
    const jumps = runner.jumpCount
    look(runner, place, at)
    const cue = runner.here && runner.cue && at - runner.cue.at <= 120 ? runner.cue.code : INTENT.none
    runner.cue = null
    const jumped = cue === INTENT.jump || runner.jumpCount !== jumps && at - runner.previewJumpAt >= 300
    if (cue === INTENT.jump && !motion.at(runner.motion, at).airborne) runner.previewJumpAt = at
    const ducked = runner.here && (runner.tucked || cue === INTENT.duck)
    if (runner.nextStage < STAGES.length && at >= STAGES[runner.nextStage] - SWITCH_AHEAD_MS - late) appendStage(round, runner)
    const beam = runner.rows.find(row => row.at >= at && row.at <= at + 1400 &&
      row.lanes[runner.lane] === duck)
    const rail = runner.rows.find(row => row.at >= at && row.at <= at + 760 && row.lanes[runner.lane] === jump)
    motion.update(runner.motion, at, runner.lane, ducked, beam ? beam.at + 120 : -1e6, jumped, rail?.at ?? at)
    const pose = motion.at(runner.motion, at)
    const onRamp = runner.route > 0 && at - runner.routeAt < 1350
    const boost = onRamp ? 1.35 * Math.sin(Math.PI * (at - runner.routeAt) / 1350) ** 2 : 0
    runner.viewDistance = distance + boost
    for (const row of runner.rows) {
      if (row.roller && !row.rollLocked && row.at - at <= 1600 + late) {
        const occupied = Math.max(left, Math.min(right, middle + Math.round(pose.x / laneOf(right))))
        const target = row.tier === 'easy' ? occupied === right ? left : right : occupied
        row.roller = target === left ? right + 1 : left + 1
        row.lanes = row.lanes.map((_, lane) => lane === target ? block : open)
        row.rollLocked = true
      }
      if (row.wave ? at < 36500 || at > 41700 : row.at > at + ARMS_HOLD_MS || row.at < at - JUDGE_TAIL_MS) continue
      judge(runner, row, at, runner.viewDistance, pose, round)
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
    if (runner.here && runner.streak && runner.rows.some(row => row.status === coming && row.at > at && row.at - at < 2200 &&
      (row.reward >= 0 || row.lanes.some(move => move !== open)) && !row.wave)) {
      runner.streakLeft = Math.max(0, runner.streakLeft - elapsed)
    }
    if (runner.here) runner.distance += travelled
  }
}

// Presence uses wall time. Gate judgement uses time on the course.
// State       Camera                   Motion / scoring                   TV
// Count-in    Seen                     Enrol for this round               Countdown
// Running     Seen                     Jog and judge                     Course
// Running     Unseen, another seen     Jog; reconcile gates for 265 ms   Step back in
// Running     Unseen for 8 s, other on  Retire; keep earned points        Other seat fills view
// Running     Nobody seen for 1.5 s     Freeze course                     Step back in
// Waiting     Seen or gap <= 300 ms    Count down for 3 s; no scoring    Remaining count
// Waiting     Longer gap               Hold the remaining count         Step back in
function updatePresence(round, places, at, wallAt) {
  round.presenceAt = wallAt
  let seen = false
  for (const runner of round.runners) {
    if (runner.retiredAt !== null || runner.endedAt !== null) continue
    runner.here = isHere(places[runner.seat], at)
    if (runner.here && (!round.started || at <= JOIN_GRACE_MS)) runner.joined = runner.active = true
    if (!runner.active) continue
    if (runner.here) { runner.missingAt = null; seen = true }
    else runner.missingAt ??= wallAt
  }
  round.started ||= round.runners.some(runner => runner.joined)
  if (!seen) return
  // A shared camera wait does not consume either runner's solo absence allowance.
  if (wallAt - round.visibleAt >= SOLO_WAIT_MS) {
    for (const runner of round.runners) if (runner.active && runner.missingAt !== null) runner.missingAt = wallAt
  }
  round.visibleAt = wallAt
  for (const runner of round.runners) {
    if (runner.active && runner.endedAt === null && runner.missingAt !== null && wallAt - runner.missingAt >= SEAT_WAIT_MS) {
      runner.active = false
      runner.interrupted = true
      runner.retiredAt = Math.max(0, at)
    }
  }
}

export function waitForRunner(round, places, at, wallAt) {
  const elapsed = round.presenceAt === null ? 0 : wallAt - round.presenceAt
  updatePresence(round, places, at, wallAt)
  if (!round.holding) {
    const missingTooLong = round.started && !isDone(round) && wallAt - round.visibleAt >= SOLO_WAIT_MS
    if (!missingTooLong && (round.started || at < 0)) return 0
    round.holding = true
    round.resumeLeft = RESUME_MS
    return -1
  }
  if (wallAt - round.visibleAt > CAMERA_BLINK_MS) return -1
  round.resumeLeft -= elapsed
  if (round.resumeLeft > 0.001) return Math.ceil((round.resumeLeft - 0.001) / 1000)
  round.holding = false
  return 0
}

export function isDone(round) {
  return round.started && round.runners.every(runner => !runner.active || runner.endedAt !== null)
}

// [stage, distance cm, people]. Runner fields 0–19 keep their existing indices.
// Fields 20 and 21 identify the camera seat and whether it is briefly out of view.
// A row has [id, impact ms, left/middle/right requirements, reward lane, spark, flare arch ms, outcome, payoff, cm, phrase, high lane, barrel start lane].
export function show(round) {
  const late = round.late ?? 0, now = round.at + late, metres = distanceAt(now, round.pace)
  const ahead = metres - distanceAt(round.at, round.pace)
  return [stageOf(now), Math.round(metres * 100), round.runners.filter(runner => !round.started || runner.active).map(runner => [
    runner.health, runner.score, runner.streak, runner.lane, Number(runner.tucked), runner.sparks, Number(runner.armed),
    Number(runner.endedAt !== null), Number(runner.slow),
    runner.rows.filter(row => (row.wave && (row.status === coming && round.at <= 41400 || row.contact && round.at - row.contact[0] <= FRAME_TAIL_MS) ||
        row.at >= round.at - FRAME_TAIL_MS) && row.at <= now + SHOW_AHEAD_MS).slice(0, 5)
      .map(row => {
        const fields = [row.id, row.at, ...row.lanes, row.reward, Number(row.spark), row.archAt, row.status,
          row.effect ?? 0, row.cm, row.phrase || 0, row.high || 0, row.roller || 0, row.wave || 0]
        if (row.contact) fields.push(row.contact)
        return fields
      }),
    runner.jumpCount, runner.route, runner.boardwalk, [runner.surge, runner.surge ? Math.round(runner.surgeAt + late) : runner.surgeAt], Math.round(runner.lastClear || 0), runner.breathMask, runner.motion.map((n, i) => Math.round((motion.times.includes(i) && Math.abs(n) < 1e5 ? n + late : n) * 1000) / 1000), Math.round(runner.streakLeft),
    BREATHS.map(([from, to]) => Math.round(distanceAt((from + to) / 2, round.pace) * 100)), Math.round((runner.viewDistance === undefined ? metres : runner.viewDistance + ahead) * 100),
    runner.seat, Number(runner.missingAt !== null),
  ])]
}

// almost: there at the end with a lantern, but moved too little to light the tower.
// unseen: so far with a lantern too, but the camera didn't see them at the end, so nobody knows whether they were there.
export function result(round) {
  const runners = round.runners.filter(runner => runner.joined).map(runner => {
    const gates = runner.rows.filter(row => row.wave ? row.wave !== 2 || !round.calm : row.lanes.some(Boolean))
    const passed = gates.filter(row => row.passed && (row.status === clear || row.status === mercy)).length
    const endedAt = runner.endedAt ?? runner.retiredAt ?? round.at
    const lasted = runner.endedAt === null && runner.retiredAt === null && round.at >= RUN_MS
    const arrived = lasted && (runner.missingAt === null || round.presenceAt - runner.missingAt <= CAMERA_BLINK_MS)
    const delivered = arrived && (round.pace === 'easy' ? runner.moves.every(Boolean) && runner.moves.reduce((sum, count) => sum + count, 0) >= 4 : runner.moves.some(Boolean)) &&
      passed * 2 >= gates.length
    return {
      seat: runner.seat, score: runner.score, distance: Math.round(runner.distance), health: runner.health, streak: runner.bestStreak,
      sparks: runner.collected, delivered, almost: arrived && !delivered, unseen: lasted && !arrived, left: runner.retiredAt !== null, medal: delivered ? runner.health === PIPS && passed >= gates.length * 0.8 && runner.recent.every(n => n > 0) ? 3 : 2 : runner.retiredAt === null && endedAt >= STAGES[2] ? 1 : 0,
      cleared: runner.cleared, judged: runner.judged, unsure: runner.uncertain, interrupted: runner.interrupted,
      endedAt: Math.round(endedAt), byMove: runner.byMove, late: runner.missesMs, profile: runner.profile,
    }
  })
  const each = round.runners.map(one => one.joined ? one.score : 0)
  return { score: each.reduce((sum, score) => sum + score, 0), each, runners }
}
