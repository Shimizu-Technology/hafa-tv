// Reef Run: one-button coral reef runner for the youngest players. Tap to jump, hold to jump higher,
// tap once more in the air for a small flutter. Hit three hazards and ride a friendly turtle at the back
// where you can keep tapping to collect shells.
//
// ready -> play (live run) -> count (run results & points) -> next play or over.

import { littleOnes, whoPlays } from '../../rounds.mjs'
import {
  RIVAL_NAMES, byStrength, computerPlayers, endAgainst, firstStrength, nextStrength, seeLate,
} from '../../rivals.mjs'

const READY_MS = 5_500
const COUNT_MS = 2_800
const RUNS = { three: 3, five: 5, seven: 7 }
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7]
const PLACE_POINTS = [12, 9, 7, 5, 4, 3, 2, 1]

export { computerPlayers }

export const actions = {}

export const start = ({ seats, options, now }) => {
  const hasLittle = littleOnes(seats).length > 0
  return {
    state: withPlayers({
      step: 'ready',
      round: 0,
      runs: RUNS[options.runs] ?? 5,
      rivals: options.rivals ?? 'alone',
      speed: options.speed ?? 'normal',
      strength: firstStrength(hasLittle),
      runners: [],
      results: [],
      totals: {},
      before: null,
      soloOnly: true,
      soloWins: 0,
      botWins: 0,
      playedRuns: 0,
      dueAt: now + READY_MS,
    }, seats),
  }
}

function withPlayers(state, seats) {
  const little = littleOnes(seats)
  const used = new Set()
  const runners = seats.map((seat, i) => {
    const slot = Number.isInteger(seat.colorSlot) ? seat.colorSlot : SLOTS.find(s => !used.has(s)) ?? (i % 8)
    used.add(slot)
    return { id: seat.id, slot, little: little.includes(seat.id), bot: false, name: null }
  })
  const free = SLOTS.filter(slot => !used.has(slot))
  const active = whoPlays(seats).length
  const bots = computerPlayers({ people: active, rivals: state.rivals, free: free.length })
  for (let i = 0; i < bots; i++) {
    runners.push({ id: null, slot: free[i], little: false, bot: true, name: RIVAL_NAMES[i % RIVAL_NAMES.length] })
  }
  return { ...state, runners, strength: nextStrength(state.strength, null, little.length > 0) }
}

const isLast = state => state.round === state.runs
const isDouble = state => isLast(state) && state.runs > 1

export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats)
  if (state.step === 'play') return count(state, outcome, seats, now)
  return next(state, seats)
}

const play = (state, seats) => ({
  state: withPlayers({ ...state, step: 'play', round: state.round + 1, results: [], dueAt: null }, seats),
  window: true,
})

// Rank all runners who were active in this run.
// Still running beats turtle; more hearts beats fewer; longer survival beats earlier turtle.
// Equal status & hearts & survival share the same place.
function rankRun(outcome) {
  const entries = outcome.runners.map((entry, i) => ({
    i,
    active: entry.everActive,
    running: entry.everActive && entry.hearts > 0 && !entry.gone,
    hearts: entry.hearts,
    survived: entry.survivedSteps,
    shells: entry.shells,
  }))
  const active = entries.filter(e => e.active)
  const keyOf = e => [e.running ? 1 : 0, e.running ? e.hearts : 0, e.running ? 99999 : Math.floor(e.survived / 10)]
  const cmp = (a, b) => {
    const ka = keyOf(a)
    const kb = keyOf(b)
    for (let k = 0; k < ka.length; k++) if (ka[k] !== kb[k]) return kb[k] - ka[k]
    return 0
  }
  active.sort(cmp)
  const places = new Array(outcome.runners.length).fill(null)
  for (let idx = 0; idx < active.length; idx++) {
    const same = idx > 0 && cmp(active[idx - 1], active[idx]) === 0
    places[active[idx].i] = same ? places[active[idx - 1].i] : idx + 1
  }
  return places
}

function pointsForRun(state, results) {
  const mult = isDouble(state) ? 2 : 1
  const points = {}
  for (let i = 0; i < state.runners.length; i++) {
    const runner = state.runners[i]
    const res = results[i]
    if (runner.id === null || !res || res.place === null) continue
    points[runner.id] = res.basePoints * mult
  }
  return points
}

function count(state, outcome, seats, now) {
  const places = rankRun(outcome)
  const mult = isDouble(state) ? 2 : 1
  const results = outcome.runners.map((entry, i) => {
    const place = places[i]
    const placePts = place === null ? 0 : (PLACE_POINTS[place - 1] ?? 1)
    const basePoints = place === null ? 0 : placePts + entry.shells
    return {
      place,
      hearts: entry.hearts,
      shells: entry.shells,
      turtle: entry.everActive && entry.hearts === 0,
      gone: !entry.everActive,
      basePoints,
      points: basePoints * mult,
    }
  })

  const points = pointsForRun(state, results)
  const totals = { ...state.totals }
  for (const [id, n] of Object.entries(points)) totals[id] = (totals[id] ?? 0) + n

  const activeHumans = state.runners.map((r, i) => ({ r, res: results[i] })).filter(({ r, res }) => r.id !== null && !res.gone)
  const activeBots = state.runners.map((r, i) => ({ r, res: results[i] })).filter(({ r, res }) => r.id === null && !res.gone)
  const hasLittle = littleOnes(seats).length > 0 || state.runners.some(r => r.little)

  let strength = state.strength
  let soloWins = state.soloWins
  let botWins = state.botWins
  const soloOnly = state.soloOnly && activeHumans.length <= 1 && activeBots.length > 0

  if (activeHumans.length > 0 && activeBots.length > 0) {
    const bestOf = list => list.reduce((best, item) => {
      if (!best) return item
      if (item.res.place !== best.res.place) return item.res.place < best.res.place ? item : best
      return item.res.shells > best.res.shells ? item : best
    }, null)
    const bestHuman = bestOf(activeHumans)
    const bestBot = bestOf(activeBots)
    const tied = bestHuman.res.place === bestBot.res.place && bestHuman.res.shells === bestBot.res.shells
    const humanWon = tied ? null : (bestHuman.res.place < bestBot.res.place ||
      (bestHuman.res.place === bestBot.res.place && bestHuman.res.shells > bestBot.res.shells))
    strength = nextStrength(strength, humanWon, hasLittle)
    if (activeHumans.length === 1 && humanWon !== null) {
      if (humanWon) soloWins += 1
      else botWins += 1
    }
  }

  return {
    state: {
      ...state,
      step: 'count',
      results,
      totals,
      before: isLast(state) ? state.totals : null,
      strength,
      soloOnly,
      soloWins,
      botWins,
      playedRuns: state.playedRuns + 1,
      dueAt: now + COUNT_MS,
    },
    points,
    window: true,
  }
}

const next = (state, seats) => (isLast(state)
  ? { state: { ...state, step: 'over', dueAt: null }, window: true }
  : play(state, seats))

function momentOf({ totals, before, soloOnly, soloWins, botWins, playedRuns, runs }, seats) {
  const here = seats.map(({ id }) => id)
  if (here.length === 0 || playedRuns === 0) return null
  const top = list => Math.max(...here.map(id => list[id] ?? 0))
  const most = top(totals)
  if (most === 0 && soloWins === 0 && botWins === 0) return null
  if (soloOnly && here.length === 1 && soloWins + botWins > 0) {
    if (soloWins > botWins) return { text: `You beat the computer ${soloWins} to ${botWins}.`, ids: here }
    if (botWins > soloWins) return { text: `The computer won ${botWins} to ${soloWins}.`, ids: here }
    return { text: `Tied with the computer ${soloWins} to ${botWins}!`, ids: here }
  }
  const winners = here.filter(id => (totals[id] ?? 0) === most)
  if (winners.length > 1) return { text: 'Neck and neck at the finish!', ids: winners }
  if (before && runs > 1 && (before[winners[0]] ?? 0) < top(before)) {
    return { text: 'Came from behind on the last run!', ids: winners }
  }
  if (here.length > 1) {
    const second = Math.max(...here.filter(id => id !== winners[0]).map(id => totals[id] ?? 0))
    const lead = most - second
    if (lead <= 2) return { text: `Won by just ${lead} ${lead === 1 ? 'point' : 'points'}!`, ids: winners }
  }
  return { text: 'Fastest feet on the reef!', ids: winners }
}

export const act = () => ({ refuse: 'unknown' })

export const seat = (state, { seats }) => ({
  state: state.step === 'ready' ? withPlayers(state, seats) : state,
})

export function skip(state, { seats }) {
  if (state.step === 'ready') return play(state, seats)
  return next(state, seats)
}

export function finished(state, { seats, early }) {
  if (!early && state.step !== 'over') return null
  if (state.soloOnly && seats.length === 1 && state.playedRuns > 0) {
    return endAgainst(seats[0].id, state.soloWins, state.botWins)
  }
  return { moment: momentOf(state, seats) }
}

function pill(state) {
  if (state.step === 'ready' || state.runs === 1) return ''
  return isDouble(state) ? 'Last run: double!' : `Run ${state.round} of ${state.runs}`
}

export const tv = state => ({
  step: state.step,
  runners: state.runners.map(({ id, slot, bot, name }) => ({ id, slot, bot, name: name ?? null })),
  round: state.round,
  runs: state.runs,
  double: isDouble(state),
  results: state.step === 'count' ? state.results : [],
  points: state.step === 'count' ? pointsForRun(state, state.results) : {},
  pill: pill(state),
})

export function phone(state, { player }) {
  const me = state.runners.findIndex(({ id }) => id === player.id)
  if (me === -1) return null
  const counted = state.step === 'count'
  const res = counted ? state.results[me] : null
  return {
    step: state.step,
    slot: state.runners[me].slot,
    double: isDouble(state),
    place: res ? res.place : null,
    shells: res ? res.shells : null,
    turtle: res ? res.turtle : false,
    points: res ? res.points : null,
    pill: pill(state),
  }
}

// --- The live world ---

export const WIDTH = 960
export const HEIGHT = 540
export const GROUND_Y = 416
export const TURTLE_Y = 404
export const STEPS = 30
export const WAIT_STEPS = 3 * STEPS
export const RUN_STEPS = 25 * STEPS
export const STOP_STEPS = 36
const REMEMBER_STEPS = 31
const HUMAN_TURTLE_GRACE_STEPS = 3 * STEPS

// Jump & flutter physics (pixels / step at 30 Hz).
export const JUMP_VY = -14.0
export const GRAVITY = 0.94
export const LITTLE_GRAVITY = 0.86
export const HOLD_GRAVITY = 0.48
export const HOLD_MAX_STEPS = 10
export const CUT_VY = -6.6
export const FLUTTER_VY = -9.6
export const JELLY_VY = -17.0

export const TURTLE_JUMP_VY = -11.6
export const TURTLE_GRAVITY = 0.66

// Forgiveness windows (100 ms = 3 steps at 30 Hz).
export const COYOTE_STEPS = 3
export const LITTLE_COYOTE_STEPS = 5
export const BUFFER_STEPS = 5
export const LITTLE_BUFFER_STEPS = 7
export const GRACE_STEPS = 3
export const LITTLE_GRACE_STEPS = 5
export const INVULN_STEPS = 48
export const TUMBLE_ANIM_STEPS = 18

// Speeds (px / step): gentle ramp after the easy first 5 seconds.
const SPEEDS = {
  gentle: { start: 4.5, end: 7.4, waveRatio: 0.24 },
  normal: { start: 5.6, end: 10.2, waveRatio: 0.28 },
}
const WARMUP_STEPS = 5 * STEPS

export const HAZARDS = { crab: 0, wood: 1, wave: 2 }
export const EVENTS = { jump: 0, flutter: 1, jelly: 2, tumble: 3, turtle: 4, shell: 5, finish: 6 }

// Hitbox dimensions (generously smaller than visual art for forgiving edges).
const HAZARD_BOX = [
  { hw: 16, h: 22 }, // sleeping crab (visual ~56x34)
  { hw: 12, h: 32 }, // driftwood log (visual ~44x52)
  { hw: 16, h: 30 }, // rolling wave (visual ~64x46)
]
const JELLY_R = 30
const SHELL_R = 34
const LITTLE_SHELL_R = 42

// Runner screen X slots: expand up to half the width with more players so 8 runners never heap together.
const RUN_X_MIN_SMALL = 140
const RUN_X_MAX_SMALL = 380
const RUN_X_MIN_WIDE = 96
const RUN_X_MAX_WIDE = 476
const TUMBLE_BACK_SMALL = 24
const TUMBLE_BACK_WIDE = 18
const TURTLE_X_BASE = 62

// Wave position is a deterministic function of world.dist so server & TV match without per-wave frame bytes.
export function waveX(hazard, dist, waveRatio) {
  if (hazard.kind !== HAZARDS.wave) return hazard.x
  const active = Math.max(0, dist - (hazard.x - 980))
  return hazard.x - active * waveRatio
}

export function speedAt(stepNum, speedSpec) {
  if (stepNum <= WAIT_STEPS + WARMUP_STEPS) return speedSpec.start
  const frac = Math.min(1, (stepNum - WAIT_STEPS - WARMUP_STEPS) / (RUN_STEPS - WARMUP_STEPS))
  return speedSpec.start + (speedSpec.end - speedSpec.start) * frac
}

// Build a deterministic, varied, provably clearable coral reef course from `random`.
export function buildCourse(speedKey, random) {
  const speedSpec = SPEEDS[speedKey] ?? SPEEDS.normal
  const startSpeed = speedSpec.start
  // Estimate total scroll distance over RUN_STEPS so the finish arch lands right around 35 s.
  let totalDist = 0
  for (let s = WAIT_STEPS + 1; s <= WAIT_STEPS + RUN_STEPS; s++) totalDist += speedAt(s, speedSpec)
  const finishX = Math.round(totalDist + 240)

  const gaps = []    // { x, w }
  const hazards = [] // { kind, x }
  const jellies = [] // { x, y }
  const shells = []  // { x, y }

  const addShellArc = (cx, peakY, count, spacing) => {
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0 : (i / (count - 1)) * 2 - 1 // -1..1
      const x = Math.round(cx + t * spacing * (count - 1) * 0.5)
      const y = Math.round(peakY + t * t * 34)
      shells.push({ x, y: Math.max(150, Math.min(GROUND_Y - 24, y)) })
    }
  }

  // First 5 seconds: easy warm-up!
  // 1) Welcoming pair of low shells at ~2.0 s.
  const introX = Math.round(320 + startSpeed * 60)
  shells.push({ x: introX, y: GROUND_Y - 28 }, { x: introX + 52, y: GROUND_Y - 28 })

  // 2) One friendly sleeping crab at ~3.5 s with an inviting shell above it.
  const firstCrabX = Math.round(introX + startSpeed * 58)
  hazards.push({ kind: HAZARDS.crab, x: firstCrabX })
  addShellArc(firstCrabX, GROUND_Y - 102, 1, 44)

  // Cursor advances through rhythmic set-pieces until 460 px before finishX.
  let cursor = firstCrabX + Math.round(startSpeed * 64)
  let lastKind = 'crab'
  let pieces = 0

  while (cursor < finishX - 520) {
    const progress = Math.min(1, cursor / totalDist)
    const curSpeed = speedSpec.start + (speedSpec.end - speedSpec.start) * progress
    // Safe runway after a high hold-jump (~40 steps) so you ALWAYS land cleanly before the next obstacle!
    const restGap = Math.round(curSpeed * (45 - progress * 5 + random() * 9))

    // Pick a varied set-piece without repeating the exact same one twice in a row.
    const pool = pieces === 0
      ? ['gap', 'jelly'] // Second obstacle is an easy gap or fun bouncy jellyfish!
      : progress < 0.25
        ? ['crab', 'gap', 'wood', 'jelly', 'shells']
        : ['crab', 'wood', 'gap', 'wave', 'jelly', 'crab', 'wood', 'gap', 'wave', 'shells']
    const choices = pool.filter(k => k !== lastKind)
    const pick = choices[Math.floor(random() * choices.length)]
    lastKind = pick
    pieces += 1

    if (pick === 'crab') {
      hazards.push({ kind: HAZARDS.crab, x: cursor })
      if (random() < 0.55) addShellArc(cursor, GROUND_Y - 104, 1, 42)
      cursor += restGap
    } else if (pick === 'wood') {
      hazards.push({ kind: HAZARDS.wood, x: cursor })
      if (random() < 0.5) addShellArc(cursor, GROUND_Y - 126, 1, 44)
      cursor += restGap + Math.round(curSpeed * 6)
    } else if (pick === 'gap') {
      // Gap width scales gently with speed, always comfortably inside a hold-jump span!
      const maxW = Math.round(Math.min(132, curSpeed * 15))
      const minW = Math.round(Math.min(88, curSpeed * 11))
      const w = Math.round(minW + random() * (maxW - minW))
      gaps.push({ x: cursor, w })
      if (random() < 0.6) addShellArc(cursor + Math.round(w / 2), GROUND_Y - 112, 2, 46)
      cursor += w + restGap + Math.round(curSpeed * 5)
    } else if (pick === 'wave') {
      // Wave rolls left once it enters screen (from x - 980). Leave clean buffer on both sides for x = 96..476!
      const rollOffset = Math.round(680 * speedSpec.waveRatio)
      const waveSpawnX = cursor + rollOffset + 70
      if (waveSpawnX < finishX - 460) {
        hazards.push({ kind: HAZARDS.wave, x: waveSpawnX })
        if (random() < 0.55) addShellArc(cursor + 70, GROUND_Y - 118, 1, 44)
        cursor += restGap + Math.round(curSpeed * 16)
      } else {
        cursor += restGap
      }
    } else if (pick === 'jelly') {
      const jellyY = GROUND_Y - 58
      jellies.push({ x: cursor, y: jellyY })
      // High celebratory sky arc of 3 bonus shells reached via the jellyfish bounce!
      const arcStart = cursor + Math.round(curSpeed * 15)
      addShellArc(arcStart + Math.round(curSpeed * 10), 210, 3, Math.round(curSpeed * 5.6))
      // Optional safe low crab right under the high arc (only with plenty of landing room after!)
      if (progress > 0.25 && random() < 0.45) {
        hazards.push({ kind: HAZARDS.crab, x: cursor + Math.round(curSpeed * 20) })
      }
      cursor += Math.round(curSpeed * 52) + restGap
    } else {
      // Cheerful shell pair on flat reef (gives little kids a fun breather & reward!).
      const high = random() < 0.5
      addShellArc(cursor + 60, high ? GROUND_Y - 105 : GROUND_Y - 30, 2, 48)
      cursor += Math.round(curSpeed * 24) + Math.round(restGap * 0.7)
    }
  }

  // Cap shells cleanly (~14-16 per run) so shells reward every player while place stays decisive.
  const trimmedShells = shells.length > 16 ? shells.slice(0, 16) : shells
  return { speedKey, finishX, gaps, hazards, jellies, shells: trimmedShells }
}

// Compute shuffled horizontal positions and 3 visual depth lanes (0=back, 1=middle, 2=front)
// so adjacent runners are always separated in both X and depth with zero seat bias.
function laneLayout(count, random) {
  const order = Array.from({ length: count }, (_, i) => i)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  const minX = count >= 5 ? RUN_X_MIN_WIDE : RUN_X_MIN_SMALL
  const maxX = count >= 5 ? RUN_X_MAX_WIDE : RUN_X_MAX_SMALL
  return order.map(pos => {
    const x = count === 1 ? 240 : Math.round(minX + (pos / (count - 1)) * (maxX - minX))
    const lane = count === 1 ? 1 : count === 2 ? (pos === 0 ? 0 : 2) : pos % 3
    return { x, lane }
  })
}

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const course = buildCourse(state.speed ?? 'normal', random)
  const layout = laneLayout(state.runners.length, random)
  const strength = state.strength ?? 0.35

  return {
    step: 0,
    dist: 0,
    speedKey: course.speedKey,
    speedSpec: SPEEDS[course.speedKey] ?? SPEEDS.normal,
    course,
    strength,
    ending: null, // counts down from STOP_STEPS once run finish is triggered
    humanTurtleSteps: 0,
    seen: [], // Quarter-second delayed screen pictures for computer players (via seeLate).
    runners: state.runners.map((r, i) => ({
      id: r.id,
      slot: r.slot,
      little: Boolean(r.little),
      bot: Boolean(r.bot),
      lane: layout[i].lane,
      baseX: layout[i].x,
      x: layout[i].x,
      y: GROUND_Y,
      vy: 0,
      onGround: true,
      holdSteps: 0,
      fromJelly: false,
      flutterLeft: 1,
      flutterAnim: 0,
      coyote: r.little ? LITTLE_COYOTE_STEPS : COYOTE_STEPS,
      jumpBuf: 0,
      grace: 0,
      graceHit: -1,
      savedHazard: -1,
      hearts: 3,
      tumbles: 0,
      invuln: 0,
      tumbleAnim: 0,
      shells: 0,
      collected: new Uint8Array(course.shells.length),
      survivedSteps: 0,
      gone: false,
      everActive: r.bot,
      holding: false,
      botHoldLeft: 0,
      botCooldown: 0,
      botSkipId: -1,
    })),
    shellPicks: [], // [step, shellIdx, runnerIdx]
    events: [],     // [step, eventKind, runnerIdx]
  }
}

// Pure physics step for one runner (shared by live world AND the course solvability verifier!).
function stepRunner(w, r, idx, input, playing) {
  const gone = !r.bot && (!input || input.away)
  r.gone = gone
  if (!gone && playing) r.everActive = true

  const pressed = !gone && Boolean(input?.pressed)
  const button = !gone && Boolean(input?.button)
  r.holding = button

  // During 3-2-1 countdown & finish celebration: allow fun hops and let turtle riders finish gliding back.
  if (!playing) {
    if (r.hearts === 0) {
      const targetX = TURTLE_X_BASE + (idx % 4) * 26
      r.x += (targetX - r.x) * 0.14
    }
    if (pressed && r.onGround) {
      r.vy = -9.6
      r.onGround = false
      w.events.push([w.step, EVENTS.jump, idx])
    }
    if (!r.onGround) {
      r.vy += GRAVITY
      r.y += r.vy
      const floorY = r.hearts === 0 ? TURTLE_Y : GROUND_Y
      if (r.y >= floorY) {
        r.y = floorY
        r.vy = 0
        r.onGround = true
      }
    }
    return
  }

  if (gone) return

  // Decrement timers.
  if (r.invuln > 0) r.invuln -= 1
  if (r.tumbleAnim > 0) r.tumbleAnim -= 1
  if (r.flutterAnim > 0) r.flutterAnim -= 1
  if (r.jumpBuf > 0) r.jumpBuf -= 1
  if (pressed) r.jumpBuf = r.little ? LITTLE_BUFFER_STEPS : BUFFER_STEPS

  // --- Turtle rider mode (after 3 tumbles): glide at back & tap to hop for shells! ---
  if (r.hearts === 0) {
    const targetX = TURTLE_X_BASE + (idx % 4) * 26
    r.x += (targetX - r.x) * 0.14
    const onWater = r.y >= TURTLE_Y - 1
    if (r.jumpBuf > 0 && onWater) {
      r.vy = TURTLE_JUMP_VY
      r.y = TURTLE_Y - 1
      r.onGround = false
      r.holdSteps = 0
      r.flutterLeft = 1
      r.jumpBuf = 0
      w.events.push([w.step, EVENTS.jump, idx])
    } else if (pressed && !onWater && r.flutterLeft > 0) {
      r.vy = -8.4
      r.flutterLeft = 0
      r.flutterAnim = 12
      r.jumpBuf = 0
      w.events.push([w.step, EVENTS.flutter, idx])
    }
    if (button && r.vy < 0 && r.holdSteps < 9) {
      r.vy += TURTLE_GRAVITY * 0.55
      r.holdSteps += 1
    } else {
      r.vy += TURTLE_GRAVITY
    }
    r.y += r.vy
    if (r.y >= TURTLE_Y) {
      r.y = TURTLE_Y
      r.vy = 0
      r.onGround = true
      r.flutterLeft = 1
    }
    collectShells(w, r, idx)
    return
  }

  // Smooth horizontal position: shifts back a bit with each tumble.
  const wide = w.runners.length >= 5
  const backStep = wide ? TUMBLE_BACK_WIDE : TUMBLE_BACK_SMALL
  const minRunX = wide ? 74 : 96
  const targetX = Math.max(minRunX, r.baseX - r.tumbles * backStep)
  r.x += (targetX - r.x) * 0.14

  // --- 100 ms deferred-hit jump-cancel rescue ---
  if (r.grace > 0) {
    if (pressed || r.jumpBuf > 0) {
      // Player's tap arrived within the 100 ms forgiveness edge: rescue cleanly!
      r.grace = 0
      r.savedHazard = r.graceHit
      r.graceHit = -1
      r.jumpBuf = 0
      r.y = Math.min(r.y, GROUND_Y) - 18
      r.vy = JUMP_VY
      r.onGround = false
      r.holdSteps = 2
      r.fromJelly = false
      r.coyote = 0
      w.events.push([w.step, EVENTS.jump, idx])
    } else {
      r.grace -= 1
      if (r.grace === 0) {
        applyTumble(w, r, idx)
        return
      }
    }
  }

  // --- Ground / Gap check ---
  const wx = w.dist + r.x
  const lip = r.little ? 24 : 12
  const overGap = w.course.gaps.find(g => wx > g.x + lip && wx < g.x + g.w - lip) ?? null

  if (r.onGround) {
    if (overGap) {
      r.onGround = false
    } else {
      r.coyote = r.little ? LITTLE_COYOTE_STEPS : COYOTE_STEPS
    }
  } else if (r.coyote > 0) {
    r.coyote -= 1
  }

  // --- Jump & mid-air flutter ---
  let jumpedNow = false
  if (r.jumpBuf > 0 && (r.onGround || r.coyote > 0)) {
    r.vy = JUMP_VY
    r.onGround = false
    r.coyote = 0
    r.jumpBuf = 0
    r.holdSteps = 0
    r.fromJelly = false
    jumpedNow = true
    w.events.push([w.step, EVENTS.jump, idx])
  } else if (pressed && !r.onGround && !jumpedNow && r.flutterLeft > 0) {
    r.vy = Math.min(r.vy * 0.2, 0) + FLUTTER_VY
    r.flutterLeft = 0
    r.flutterAnim = 12
    r.fromJelly = false
    r.jumpBuf = 0
    w.events.push([w.step, EVENTS.flutter, idx])
  }

  // --- Vertical integration (hold to jump higher!) ---
  if (!r.onGround) {
    const baseG = r.little ? LITTLE_GRAVITY : GRAVITY
    let g = baseG
    if (button && r.vy < 0 && r.holdSteps < HOLD_MAX_STEPS && !r.fromJelly) {
      g = HOLD_GRAVITY
      r.holdSteps += 1
    } else if (!button && r.vy < CUT_VY && !r.fromJelly) {
      g = baseG * 1.48
    }
    r.vy = Math.min(18, r.vy + g)
    r.y += r.vy

    // Landing on reef floor (unless over a gap).
    if (!overGap && r.y >= GROUND_Y && r.vy >= 0) {
      r.y = GROUND_Y
      r.vy = 0
      r.onGround = true
      r.flutterLeft = 1
      r.fromJelly = false
      r.coyote = r.little ? LITTLE_COYOTE_STEPS : COYOTE_STEPS
    }
  }

  // --- Gap fall & Little player gap-edge assist ---
  if (overGap && r.y > GROUND_Y + 18) {
    // Little player gentle bubble-lift near the far edge of a gap!
    if (r.little && wx > overGap.x + overGap.w - 42 && r.vy > 0) {
      r.y = GROUND_Y - 8
      r.vy = -9.6
      r.flutterLeft = 1
      w.events.push([w.step, EVENTS.flutter, idx])
    } else if (r.invuln === 0 && r.grace === 0) {
      r.grace = r.little ? LITTLE_GRACE_STEPS : GRACE_STEPS
      r.graceHit = -2
    } else if (r.y > GROUND_Y + 64) {
      // Fell through while invulnerable: hop safely back up onto reef.
      r.y = GROUND_Y
      r.vy = -8.5
      r.onGround = false
    }
  }

  // --- Bouncing jellyfish ---
  for (let j = 0; j < w.course.jellies.length; j++) {
    const jelly = w.course.jellies[j]
    const dx = wx - jelly.x
    const dy = (r.y - 16) - jelly.y
    if (dx * dx + dy * dy <= (JELLY_R + 16) * (JELLY_R + 16) && r.vy >= -4) {
      r.vy = JELLY_VY
      r.y = Math.min(r.y, jelly.y - 10)
      r.onGround = false
      r.flutterLeft = 1
      r.fromJelly = true
      r.grace = 0
      w.events.push([w.step, EVENTS.jelly, idx])
    }
  }

  // --- Ground hazards (crab, driftwood, rolling wave) ---
  if (r.invuln === 0 && r.grace === 0) {
    const waveRatio = w.speedSpec.waveRatio
    for (let h = 0; h < w.course.hazards.length; h++) {
      if (h === r.savedHazard) continue
      const haz = w.course.hazards[h]
      const hx = waveX(haz, w.dist, waveRatio)
      const box = HAZARD_BOX[haz.kind]
      if (Math.abs(wx - hx) <= box.hw + 11 && r.y > GROUND_Y - box.h) {
        r.grace = r.little ? LITTLE_GRACE_STEPS : GRACE_STEPS
        r.graceHit = h
        break
      }
    }
  }

  // --- Collect shells ---
  collectShells(w, r, idx)
}

function collectShells(w, r, idx) {
  const wx = w.dist + r.x
  const ry = r.y - 22
  const reach = r.little || r.hearts === 0 ? LITTLE_SHELL_R : SHELL_R
  const reachSq = reach * reach
  const shells = w.course.shells
  for (let s = 0; s < shells.length; s++) {
    if (r.collected[s]) continue
    const sh = shells[s]
    const dx = wx - sh.x
    if (dx < -reach || dx > reach) continue
    const dy = ry - sh.y
    if (dx * dx + dy * dy <= reachSq) {
      r.collected[s] = 1
      r.shells += 1
      w.shellPicks.push([w.step, s, idx])
      w.events.push([w.step, EVENTS.shell, idx])
    }
  }
}

function applyTumble(w, r, idx) {
  r.grace = 0
  r.graceHit = -1
  r.hearts = Math.max(0, r.hearts - 1)
  r.tumbles += 1
  r.invuln = INVULN_STEPS
  r.tumbleAnim = TUMBLE_ANIM_STEPS
  r.flutterLeft = 1
  r.fromJelly = false
  if (r.hearts === 0) {
    r.survivedSteps = Math.max(0, w.step - WAIT_STEPS)
    r.y = TURTLE_Y
    r.vy = -6
    r.onGround = false
    w.events.push([w.step, EVENTS.turtle, idx])
  } else {
    r.y = GROUND_Y
    r.vy = -8.5
    r.onGround = false
    w.events.push([w.step, EVENTS.tumble, idx])
  }
}

// Plain copy of ONLY what is visible on the TV screen right now (fed through seeLate for computer players).
export function screenPicture(w) {
  const dist = w.dist
  const speed = speedAt(w.step, w.speedSpec)
  const waveRatio = w.speedSpec.waveRatio
  const gaps = []
  for (let g = 0; g < w.course.gaps.length; g++) {
    const gap = w.course.gaps[g]
    const sx = gap.x - dist
    if (sx + gap.w >= -40 && sx <= 940) gaps.push({ id: 1000 + g, x: gap.x, w: gap.w })
  }
  const hazards = []
  for (let h = 0; h < w.course.hazards.length; h++) {
    const haz = w.course.hazards[h]
    const hx = waveX(haz, dist, waveRatio)
    const sx = hx - dist
    if (sx >= -60 && sx <= 940) hazards.push({ id: h, kind: haz.kind, x: hx })
  }
  const shells = []
  for (let s = 0; s < w.course.shells.length; s++) {
    const sh = w.course.shells[s]
    const sx = sh.x - dist
    if (sx >= -30 && sx <= 940) shells.push({ id: s, x: sh.x, y: sh.y })
  }
  return {
    playing: w.step > WAIT_STEPS && w.ending === null,
    dist,
    speed,
    waveRatio,
    gaps,
    hazards,
    shells,
    runners: w.runners.map(r => ({ x: r.x, y: r.y, vy: r.vy, onGround: r.onGround, hearts: r.hearts, flutterLeft: r.flutterLeft })),
  }
}

// Computer player brain: sees ONLY the quarter-second-delayed TV picture from seeLate(), never hidden state.
// Returns a standard thumb { x, y, held, button, pressed, away } fed to the exact same stepRunner() as humans.
export function thinkBot(picture, idx, mem, strength, random) {
  let wantPress = false
  let wantHold = false
  const me = picture?.runners?.[idx]

  if (picture?.playing && me) {
    if (mem.botCooldown > 0) mem.botCooldown -= 1
    if (mem.botHoldLeft > 0) {
      mem.botHoldLeft -= 1
      wantHold = true
    }

    const speed = picture.speed
    const waveRatio = picture.waveRatio
    const wx = picture.dist + me.x

    if (me.hearts === 0) {
      if (me.y >= TURTLE_Y - 2 && mem.botCooldown === 0) {
        const ahead = picture.shells.find(sh => sh.x - wx > 20 && sh.x - wx < 130 && sh.y < TURTLE_Y - 20)
        if (ahead && random() < byStrength(strength, 0.35, 0.75)) {
          wantPress = true
          wantHold = ahead.y < 300
          mem.botHoldLeft = wantHold ? 6 : 0
          mem.botCooldown = 14
        }
      }
    } else {
      // Picture is already REACT_STEPS (8 steps) behind reality, so lead compensates for that + takeoff!
      const leadPx = speed * (8 + 8.5)
      const jitter = byStrength(strength, 36, 4)
      const triggerPx = leadPx + (random() - 0.5) * jitter
      const missChance = 0.46 * Math.pow(1 - strength, 1.8) + 0.02

      let threatDist = Infinity
      let threatId = -1
      let needHigh = false

      for (const gap of picture.gaps) {
        const d = gap.x - wx
        if (d > -10 && d < threatDist) {
          threatDist = d
          threatId = gap.id
          needHigh = gap.w > 95
        }
      }
      for (const haz of picture.hazards) {
        const relSpeed = haz.kind === HAZARDS.wave ? speed * (1 + waveRatio) : speed
        const d = (haz.x - wx) * (speed / relSpeed)
        if (d > -12 && d < threatDist) {
          threatDist = d
          threatId = haz.id
          needHigh = haz.kind === HAZARDS.wood || haz.kind === HAZARDS.wave
        }
      }

      if (threatId !== -1 && threatDist <= triggerPx && mem.botCooldown === 0) {
        if (mem.botSkipId !== threatId) {
          if (random() < missChance) {
            mem.botSkipId = threatId
          } else if (me.onGround) {
            wantPress = true
            wantHold = needHigh || random() < byStrength(strength, 0.3, 0.7)
            mem.botHoldLeft = wantHold ? (needHigh ? 10 : 6) : 0
            mem.botCooldown = 10
          } else if (me.flutterLeft > 0 && me.vy > 0 && threatDist < 90 && random() < byStrength(strength, 0.25, 0.9)) {
            wantPress = true
            mem.botCooldown = 10
          }
        }
      }
    }
  }

  return { x: 0, y: 0, held: wantPress || wantHold, button: wantPress || wantHold, pressed: wantPress, away: false }
}

export function step(w, inputs, random) {
  w.step += 1
  const playing = w.step > WAIT_STEPS && w.ending === null
  if (playing) {
    w.dist += speedAt(w.step, w.speedSpec)
  } else if (w.ending !== null && w.ending > 0) {
    // Gentle coast-down after finish line.
    w.dist += speedAt(w.step, w.speedSpec) * 0.25
    w.ending -= 1
  }

  const past = w.runners.some(r => r.bot) ? seeLate(w.seen, screenPicture(w)) : null
  for (let i = 0; i < w.runners.length; i++) {
    const r = w.runners[i]
    const input = r.bot ? thinkBot(past, i, r, w.strength, random) : inputs[r.id]
    stepRunner(w, r, i, input, playing)
  }

  // Check run-end conditions during play.
  if (playing) {
    const active = w.runners.filter(r => !r.gone)
    const standing = active.filter(r => r.hearts > 0)
    const activeHumans = active.filter(r => !r.bot)
    const standingHumans = activeHumans.filter(r => r.hearts > 0)
    const reachedFinish = w.dist >= w.course.finishX || w.step >= WAIT_STEPS + RUN_STEPS

    let done = reachedFinish
    if (!done && active.length >= 2 && standing.length <= 1 && w.step > WAIT_STEPS + 30) {
      done = true
    }
    if (!done && active.length === 1 && standing.length === 0) {
      done = true
    }
    // If all human players are on the turtle while bots keep running, let kids enjoy 4 s of turtle shell-hopping then finish.
    if (!done && activeHumans.length > 0 && standingHumans.length === 0 && standing.length >= 2) {
      w.humanTurtleSteps += 1
      if (w.humanTurtleSteps >= HUMAN_TURTLE_GRACE_STEPS) done = true
    }

    if (done) {
      w.ending = STOP_STEPS
      w.events.push([w.step, EVENTS.finish, 0])
    }
  }

  // Trim event history older than 1 second (REMEMBER_STEPS).
  while (w.shellPicks.length > 0 && w.shellPicks[0][0] <= w.step - REMEMBER_STEPS) w.shellPicks.shift()
  while (w.events.length > 0 && w.events[0][0] <= w.step - REMEMBER_STEPS) w.events.shift()
  return w
}

// Compact numbers-only frame (<= 1 KiB with 8 players and everything happening at once).
// [
//   [phase(0=wait,1=run,2=stop), secLeft, dist],
//   [x, y, vy*10, flags, hearts, ... per runner],
//   [shellIdx, runnerIdx, ... new picks after since],
//   [eventKind, runnerIdx, ... new events after since],
//   [shellCount per runner]
// ]
// flags: 1=air, 2=fluttering, 4=tumbling/invuln, 8=turtle, 16=gone, 32=holding
export function frame(w, since) {
  const waiting = w.step < WAIT_STEPS
  const phase = waiting ? 0 : w.ending !== null ? 2 : 1
  const secLeft = waiting
    ? Math.ceil((WAIT_STEPS - w.step) / STEPS)
    : w.ending !== null
      ? 0
      : Math.max(0, Math.ceil((WAIT_STEPS + RUN_STEPS - w.step) / STEPS))

  const runnersFlat = []
  const shellCounts = []
  for (let i = 0; i < w.runners.length; i++) {
    const r = w.runners[i]
    const flags = (!r.onGround ? 1 : 0) |
      (r.flutterAnim > 0 ? 2 : 0) |
      (r.invuln > 0 ? 4 : 0) |
      (r.hearts === 0 ? 8 : 0) |
      (r.gone ? 16 : 0) |
      (r.holding ? 32 : 0)
    runnersFlat.push(Math.round(r.x), Math.round(r.y), Math.round(r.vy * 10), flags, r.hearts)
    shellCounts.push(r.shells)
  }

  const picks = []
  for (let i = 0; i < w.shellPicks.length; i++) {
    if (w.shellPicks[i][0] > since) picks.push(w.shellPicks[i][1], w.shellPicks[i][2])
  }
  const evs = []
  for (let i = 0; i < w.events.length; i++) {
    if (w.events[i][0] > since) evs.push(w.events[i][1], w.events[i][2])
  }

  return [
    [phase, secLeft, Math.round(w.dist)],
    runnersFlat,
    picks,
    evs,
    shellCounts,
  ]
}

export function scene(w) {
  const c = w.course
  return {
    speed: c.speedKey,
    waveRatio: w.speedSpec.waveRatio,
    finishX: c.finishX,
    lanes: w.runners.map(r => r.lane),
    gaps: c.gaps.flatMap(g => [g.x, g.w]),
    hazards: c.hazards.flatMap(h => [h.kind, h.x]),
    jellies: c.jellies.flatMap(j => [j.x, j.y]),
    shells: c.shells.flatMap(s => [s.x, s.y]),
  }
}

export function over(w) {
  if (w.ending !== 0) return null
  return {
    runners: w.runners.map(r => ({
      hearts: r.hearts,
      shells: r.shells,
      survivedSteps: r.hearts > 0 ? RUN_STEPS : r.survivedSteps,
      gone: r.gone,
      everActive: r.everActive,
    })),
  }
}

// Course solvability prover: proves a single normal runner (at any starting X lane) using the exact live
// jump/hold/flutter physics can run through any seeded course from start to finish with 0 tumbles.
export function canClearCourse(speedKey, random, startX = 240) {
  const testState = {
    step: 'play',
    speed: speedKey,
    strength: 0.5,
    runners: [{ id: 'p1', slot: 0, little: false, bot: false }],
  }
  const w = world(testState, { random })
  const r = w.runners[0]
  r.x = r.baseX = startX
  const waveRatio = w.speedSpec.waveRatio
  let holdLeft = 0

  while (over(w) === null && w.step < WAIT_STEPS + RUN_STEPS + STOP_STEPS + 10) {
    const playing = w.step >= WAIT_STEPS && w.ending === null
    let pressed = false
    let button = false
    if (playing) {
      if (holdLeft > 0) {
        holdLeft -= 1
        button = true
      }
      const speed = speedAt(w.step + 1, w.speedSpec)
      const wx = w.dist + r.x
      // Check upcoming gap or hazard within ideal takeoff window.
      let needJump = false
      let needHigh = false
      for (const g of w.course.gaps) {
        const d = g.x - wx
        if (d > -4 && d <= speed * 6.5) {
          needJump = true
          needHigh = true
        }
      }
      for (const h of w.course.hazards) {
        const hx = waveX(h, w.dist, waveRatio)
        const rel = h.kind === HAZARDS.wave ? speed * (1 + waveRatio) : speed
        const d = (hx - wx) * (speed / rel)
        if (d > -6 && d <= speed * 9.5) {
          needJump = true
          needHigh = h.kind !== HAZARDS.crab
        }
      }
      if (needJump && (r.onGround || r.coyote > 0)) {
        pressed = true
        button = true
        holdLeft = needHigh ? 10 : 5
      } else if (needJump && !r.onGround && r.flutterLeft > 0 && r.vy > 0.5) {
        pressed = true
        button = true
      }
    }
    step(w, { p1: { x: 0, y: 0, held: button, button, pressed, away: false } }, random)
    if (r.tumbles > 0) return { ok: false, step: w.step, dist: w.dist, hearts: r.hearts }
  }
  return { ok: r.tumbles === 0 && r.hearts === 3, step: w.step, dist: w.dist, shells: r.shells }
}
