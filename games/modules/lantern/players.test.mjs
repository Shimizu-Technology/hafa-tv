// Made-up players with human mistakes, to measure how hard each level is. What they can do is written down here, so that it can be
// argued with: they aren't people, and only an evening in front of the TV says how hard a level is for somebody.
//
// They see a gate when it comes out of the mist, or when their eyes leave the one before. Then they need a moment to read it, a
// little longer to choose, and time for the step. Whoever has too little of it picks wrong more often, and moves late. Now and then
// they miss a gate for no reason, more often when they're tired. They know nothing about the course from the time before.
//
// evidence/p30.9/table.mjs makes the table of the levels with them.

import { STEP_MS } from '../../live/world.mjs'
import { randomFor } from './course.mjs'
import { begin, isDone, play, result } from './run.mjs'
import { LANE, MOVE, OUTCOME } from './tuning.mjs'

const { open, block, jump, duck } = MOVE
const LANES = [LANE.left, LANE.middle, LANE.right]

// read: ms to read a gate. step: ms for a step to the side. slip: how often a gate is missed for no reason. muddle: how often with
// no time to spare. early: for how long before a gate is over the eyes are on the next one. plan: how often they think of the one
// after. off: how far a jump or a duck is from where it should be, in ms. greed: how often a spark is worth a detour.
export const KINDS = {
  child: { read: 640, step: 430, slip: 0.05, muddle: 0.55, early: 0, plan: 0.15, off: 170, greed: 0.6, far: 2_200 },
  adult: { read: 500, step: 380, slip: 0.045, muddle: 0.5, early: 250, plan: 0.6, off: 120, greed: 0.35, far: 2_550 },
  good: { read: 400, step: 300, slip: 0.018, muddle: 0.4, early: 550, plan: 0.95, off: 80, greed: 0.45, far: 3_000 },
  still: { read: 1e9, step: 1, slip: 0, muddle: 0, early: 0, plan: 0, off: 0, greed: 0, far: 0 },
  exact: { read: 300, step: 250, slip: 0, muddle: 0, early: 800, plan: 1, off: 0, greed: 0, far: 3_000 },
}

export function player(kind, seed) {
  const random = randomFor(seed)
  const bell = () => (random() + random() + random() + random() - 2) / 0.577
  let lane = LANE.middle, from = 0, movedAt = -1e6, plan = null, lastAt = -1e6, jumped = null
  const sideAt = clock => {
    const t = Math.max(0, Math.min(1, (clock - movedAt) / (kind.step * Math.max(1, Math.abs(lane - 1 - from)))))
    return from + (lane - 1 - from) * t * t * (3 - 2 * t)
  }

  function decide(row, next, route, at) {
    const allowed = LANES.filter(one => Math.abs(one - lane) <= 1 && row.lanes[one] !== block && !(route > 0 && one !== route - 1) && !(route < 0 && one === -route - 1))
    const cost = one => {
      const move = row.lanes[one]
      let sum = Math.abs(one - lane) * 0.35 + (move === open ? 0 : 0.6) + random() * 0.15
      if (row.spark && row.reward === one && random() < kind.greed) sum -= 1.5
      if (next && random() < kind.plan && !LANES.some(to => Math.abs(to - one) <= 1 && next.lanes[to] === open)) sum += 0.4
      return sum
    }
    const best = allowed.map(one => [cost(one), one]).sort(([a], [b]) => a - b)[0]?.[1] ?? lane
    const move = row.lanes[best]
    const need = Math.abs(best - lane) * kind.step + (move === open ? 0 : 200)
    const spare = row.at - at - need
    const tired = 1 + 0.6 * row.at / 60_000
    const wrong = random() < kind.slip * tired + kind.muddle * Math.exp(-Math.max(0, spare) / 350)
    if (!wrong) return { lane: best, move }
    // Too slow to do anything, the wrong one of two moves, or the wrong lane.
    const how = random()
    if (how < 0.5 || move === open && best !== lane) return { lane, move: open }
    return { lane: best, move: move === jump ? duck : move === duck ? jump : open }
  }

  return (rows, clock, isOn = 0, sight = Infinity) => {
    const row = rows.find(one => one.at > clock - 120)
    const route = row?.high < 0 ? isOn : 0 // The gate after a road can be had from any lane.
    const key = row && row.id + row.lanes.join('') + Math.sign(route)
    if (row && plan?.key !== key) {
      const isSame = plan?.id === row.id // A barrel has chosen its lane, or they're on one of two roads now.
      const seenAt = Math.max(row.at - Math.min(sight, kind.far), isSame ? clock : lastAt - kind.early, isSame ? clock : 0)
      const isHarder = new Set(row.lanes).size > 2 ? 0.3 : row.lanes.some(Boolean) && row.lanes.some(move => move !== row.lanes[0]) ? 0.15 : 0
      plan = { key, id: row.id, row, at: seenAt + kind.read * (1 + isHarder) * Math.exp(0.22 * bell()), off: bell() * kind.off, done: false }
      lastAt = row.at
    }
    if (plan && !plan.done && clock >= plan.at) {
      plan.done = true
      if (plan.row.lanes.some(Boolean) || plan.row.reward >= 0) {
        const next = rows.find(one => one.at > plan.row.at)
        Object.assign(plan, decide(plan.row, next, route, clock))
        if (plan.lane !== lane) { from = sideAt(clock); lane = plan.lane; movedAt = clock }
      }
    }
    const until = plan ? clock - plan.row.at - plan.off : 0
    const isUp = Boolean(plan?.done && plan.move === jump && until >= -230 && until <= 120 && jumped !== plan.row.id)
    if (isUp) jumped = plan.row.id
    return { side: sideAt(clock) * 65, duck: plan?.done && plan.move === duck && until >= -330 && until <= 200 ? 100 : 0, jump: isUp }
  }
}

// The water rises for everybody to see, long before it's on the boards, and stays for a while.
export function seen(rows, calm) {
  return rows.filter(row => row.wave !== 1).map(row => (row.archAt ? { ...row, at: 36_400, lanes: [open, open, block] }
    : row.wave ? { ...row, at: 38_900, lanes: calm ? [open, open, block] : [open, block, block] } : row))
}

// A whole run. The camera is 115 to 155 ms behind, as in replay.test.mjs.
export function playRun({ who = 'adult', seed = 1, options, gates }) {
  const round = begin({ people: 1, options: { pace: options.pace, run: options.level ? { level: options.level, kind: options.kind ?? 0 } : null }, gates })
  const [runner] = round.runners, person = player(KINDS[who], seed * 137), random = randomFor(seed + 100)
  const sight = round.level?.sight ?? Infinity
  let place = null
  for (let tick = 0; tick <= 1_800 && !isDone(round); tick++) {
    const at = tick * STEP_MS
    if (tick % 2 === 0) {
      const seenAt = at - 115 - Math.round(random() * 40)
      const how = person(seen(runner.rows, round.calm).filter(row => row.at >= seenAt - 120), seenAt, runner.route, sight)
      place = { here: true, seenAt, side: how.side, crouch: how.duck, left: 0, right: 0, jumped: how.jump }
    } else place = { ...place, jumped: false }
    play(round, [place], { at })
  }
  return { one: result(round).runners[0], rows: runner.rows }
}

export function measure(who, options, runs, { from = 1, gatesOf = () => undefined } = {}) {
  const places = [0, 0, 0, 0], types = {}
  let home = 0, hits = 0
  for (let seed = from; seed < from + runs; seed++) {
    const { one, rows } = playRun({ who, seed, options: typeof options === 'function' ? options(seed) : options, gates: gatesOf(seed) })
    if (one.delivered) home++
    else places[one.endedAt < 16_000 ? 0 : one.endedAt < 34_000 ? 1 : one.endedAt < 48_000 ? 2 : 3]++
    for (const row of rows) if ([OUTCOME.hit, OUTCOME.shield].includes(row.status)) { hits++; types[row.type ?? 'x'] = (types[row.type ?? 'x'] ?? 0) + 1 }
  }
  return { home: home / runs, hits: hits / runs, places: places.map(n => n / runs), types }
}
