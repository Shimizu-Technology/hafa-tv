import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/people.mjs'
import { createIntent } from '../../camera/intent.mjs'
import { createLiveClock, createSlots, MAX_FRAME_BYTES, openRound, STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, PEOPLE } from '../../test-body.mjs'
import { loadModule, MODULES_DIR } from '../../modules.mjs'
import { begin, cueMotion, isDone, play, result, show } from './run.mjs'
import { checkCourses, course, distanceAt, randomFor, verifyCourse } from './course.mjs'
import { advance, phone, start, step, tv, world as bodyWorld } from './rules.mjs'
import { pilot, PROFILES } from './bot.test.mjs'
import { race } from './replay.test.mjs'
import world from './world.js'
import { LAST_GATE_MS, LANE, MOVE, OUTCOME, PACE, RUN_MS, STAGES, TIERS } from './tuning.mjs'

const folder = new URL('.', import.meta.url)

test('fixed and seeded courses have reachable adjacent routes and room to recover', () => {
  for (let seed = 0; seed < 500; seed++) assert.equal(checkCourses(seed, false), true, seed)
  assert.equal(checkCourses(0, true), true)
  for (let chapter = 0; chapter < STAGES.length; chapter++) {
    const variants = new Set(Array.from({ length: 36 }, (_, seed) => JSON.stringify(course(seed, 'standard', chapter))))
    assert.ok(variants.size >= 2, `phrase ${chapter + 1}`)
  }
  assert.deepEqual(course(1, 'standard', 1, true), course(2, 'standard', 1, true))
  assert.equal(distanceAt(0), 0)
  assert.equal(distanceAt(RUN_MS), 907)
  assert.ok(distanceAt(RUN_MS, 'easy') < 700)
  assert.ok(distanceAt(RUN_MS, 'fast') > 1000)
  assert.ok(distanceAt(1_000) > 11 && distanceAt(1_000) < 12)
  assert.ok(distanceAt(RUN_MS) - distanceAt(RUN_MS - 1_000) > 18.9)
  for (const tier of TIERS) {
    const rows = STAGES.flatMap((_, chapter) => course(10, tier, chapter, true))
    assert.ok(rows.some(row => row.archAt > 0))
    const gaps = rows.slice(1).map((row, i) => row.at - rows[i].at)
    assert.equal(gaps.filter(gap => gap >= 2500).length, 3)
    assert.ok(gaps.every(gap => gap <= 2200 || gap >= 2500))
    assert.ok(rows.at(-1).at <= LAST_GATE_MS)
    if (tier !== 'easy') assert.ok(gaps.slice(-8).every(gap => gap >= 1300 && gap <= 1550))
    const flare = rows.find(row => row.archAt)
    assert.ok(rows.filter(row => row.lanes.includes(2)).every(row => Math.abs(row.at - flare.archAt) >= 1800))
    const verticals = rows.filter(row => row.lanes.every(move => move === 2 || move === 3))
    const jumps = verticals.filter(row => row.lanes[0] === 2)
    const ducks = verticals.filter(row => row.lanes[0] === 3)
    assert.ok(jumps.length <= 8 && ducks.length <= 8)
    for (const jump of jumps) for (const duck of ducks) {
      assert.ok(Math.abs(jump.at - duck.at) >= ({ easy:2000, standard:1600, fast:1250 })[tier])
    }
  }
})


test('a raised route cannot pass through a blocked lane in a mixed obstacle', () => {
  const { open, block, jump } = MOVE
  const fork = { id: 1, at: 3000, high: 3, lanes: [open, open, open] }
  assert.equal(verifyCourse([fork, { id: 2, at: 5000, high: -3, lanes: [block, jump, block] }], 'standard'), false)
})

test('the distance marker outlives the score history', () => {
  const { state } = start({ options: { pace: 'standard', course: 'fixed' }, random: () => 0, seats: [], now: 0 })
  const attempts = [[907, 8540], [834, 11420], ...Array(7).fill([150, 900])]
  const results = attempts.map(([distance, score]) => ({ score, runners: [{ score, distance }] }))
  const before = { ...state, step: 'play', results: results.slice(0, -1) }
  const { state: after } = advance(before, { now: 0, seats: [], outcome: { result: results.at(-1) } })
  assert.equal(after.results.length, 8)
  assert.equal(tv(after, { seats: [] }).eveningBest, 11420)
  assert.equal(tv(after, { seats: [] }).bestDistance, 907)
})

test('the phone and the TV say why a runner with every lantern did not light the tower', () => {
  const { state } = start({ options: { pace: 'easy', course: 'fixed' }, random: () => 0, seats: [], now: 0 })
  const lineOf = (...runners) => {
    const { state: rest } = advance({ ...state, step: 'play' }, { now: 0, seats: [], outcome: { result: { score: 0, runners: runners.map(one => ({ score: 0, distance: 0, ...one })) } } })
    const lines = [tv(rest, { seats: [] }).line, phone(rest, { seats: [], player: { id: 'p1' }, now: 0 }).line]
    assert.equal(lines[0], lines[1])
    return lines[0]
  }
  assert.equal(lineOf({ almost: true }), 'So close! Step, jump and duck to light the tower.')
  assert.equal(lineOf({ almost: false }, { almost: true }), 'So close! Step, jump and duck to light the tower.')
  assert.equal(lineOf({ almost: true }, { delivered: true }), 'Lantern delivered!')
  assert.equal(lineOf({ unseen: true }), 'So close! The camera lost you at the very end.')
  assert.equal(lineOf({ unseen: true }, { almost: true }), 'So close! Step, jump and duck to light the tower.')
  assert.equal(lineOf({ almost: false }), 'Lantern out!')
})

test('a wrist dropout in a held flare cannot arm the server retry', () => {
  const { state } = start({ options: { pace: 'standard' }, random: () => 0, seats: [], now: 0 })
  const world = bodyWorld({ ...state, step: 'rest', camera: 'p1' }, { seats: [], random: () => 0 })
  const camera = newCamera()
  const held = camera(PEOPLE.up())
  const unseen = camera(PEOPLE.stand())
  unseen.fill(-1, 20, 24) // Both wrists alone are out of the outline.
  function looks(more, count) {
    for (let i = 0; i < count && world.end === null; i++) step(world, { p1: { more, moreMs: 0 } })
  }
  looks(held, 30)
  looks(unseen, 11)
  looks(held, 40)
  assert.equal(world.end, null)
  looks(camera(PEOPLE.stand()), 1)
  looks(held, 31)
  assert.equal(world.end, 'again')
})

test('a 15-to-6 fps camera keeps the Regular course and its recovery spacing', () => {
  const wanted = STAGES.flatMap((_, chapter) => course(0, 'standard', chapter))
  const round = begin({ people: 1, options: { pace: 'standard', seed: 0 } })
  const [runner] = round.runners
  let look
  for (let tick = 0; tick <= 1800; tick++) {
    const at = tick * STEP_MS
    if (tick % (at < 36_000 ? 2 : 5) === 0) {
      look = { here: true, seenAt: at - 60, side: 0, crouch: 0, left: 0, right: 0, jumped: false }
    }
    play(round, [look], { at })
    // Keep the idle test body alive for every published gate.
    if (runner.endedAt !== null) { runner.endedAt = null; runner.health = 3 }
  }
  assert.equal(runner.slow, true)
  assert.deepEqual(runner.profile, ['standard', 'standard', 'standard', 'standard'])
  assert.deepEqual(runner.rows.map(row => row.at), wanted.map(row => row.at))
  const last = runner.rows.filter(row => row.at >= STAGES.at(-1))
  assert.ok(last.every((row, i) => i === 0 || row.at - last[i - 1].at >= PACE.standard.recovery))
})

test('the fixed Regular run gives at least six lane decisions that change the next demand', () => {
  const rows = STAGES.flatMap((_, chapter) => course(0, 'standard', chapter, true))
  let decisions = 0
  for (const [index, row] of rows.slice(0, -1).entries()) {
    if (row.high < 0 || row.wave || rows[index + 1].wave) continue
    const lanes = row.lanes.flatMap((move, lane) => move === MOVE.block ? [] : [lane])
    if (new Set(lanes.map(lane => rows[index + 1].lanes[lane])).size > 1) decisions++
  }
  assert.ok(decisions >= 6, decisions)
})

test('the idle runner loses promptly while the second body still gets a full run', () => {
  const { results: [idle, other] } = race({ people: 2, profile: 'idle' })
  assert.equal(idle.health, 0)
  assert.equal(idle.distance < other.distance, true)
  assert.equal(idle.endedAt <= 18_800, true)
  assert.equal(other.endedAt, RUN_MS)
  assert.equal(other.delivered, true)
})

test('a missing camera look cannot spend a pip and cannot score a clear', () => {
  const { round } = race({ profile: 'exact', gap: at => at >= 3_100 && at <= 4_390 })
  assert.equal(round.runners[0].rows[0].status, OUTCOME.unsure)
})

test('a charged flare spends once at an arch and protects exactly one hit', () => {
  const round = begin({ people: 1, options: { pace: 'standard', course: 'fixed' } })
  const [one] = round.runners
  one.sparks = 2
  // Start after the opening to isolate two confirmed failures around an arch.
  one.rows = [
    { id: 1, at: 4_000, tier: 'standard', lanes: [0, 0, 0], reward: -1, archAt: 4_600, status: OUTCOME.coming },
    { id: 2, at: 6_000, tier: 'standard', lanes: [2, 2, 2], reward: -1, status: OUTCOME.coming },
    { id: 3, at: 8_200, tier: 'standard', lanes: [3, 3, 3], reward: -1, status: OUTCOME.coming },
  ]
  for (let at = 3_000; at <= 8_600; at += 40) {
    const arms = at > 4_220 && at < 5_100 ? 100 : 0
    play(round, [{ here: true, seenAt: at - 120, side: 0, crouch: 0, left: arms, right: arms, jumped: false }], { at })
  }
  assert.deepEqual(one.rows.map(row => row.status), [OUTCOME.clear, OUTCOME.shield, OUTCOME.hit])
  assert.equal(one.sparks, 0)
  assert.equal(one.health, 2)
  assert.equal(one.streak, 0)
  assert.equal(one.score, 0)
})

test('a confirmed hit makes covered demands harmless until mercy expires', () => {
  for (const pace of TIERS) {
    const immunity = 2_000
    const round = begin({ people: 1, options: { pace, course: 'fixed' } })
    const [runner] = round.runners
    runner.rows = [3000, 3000 + immunity - 100, 3600 + immunity].map((at, index) => ({
      id: index + 1, at, tier: pace, lanes: [2,2,2], reward: -1, status: OUTCOME.coming,
    }))
    for (let at = 2300; at <= 3900 + immunity; at += 33) {
      play(round, [{ here: true, seenAt: at - 120, side: 0, crouch: 0, left: 0, right: 0, jumped: false }], { at })
    }
    assert.deepEqual(runner.rows.map(row => row.status), [OUTCOME.hit, OUTCOME.mercy, OUTCOME.hit])
    assert.equal(runner.health, 1)
  }
})

test('a duo on the same seed sees the same opening, regardless of the phone seats', async () => {
  const mod = await loadModule(MODULES_DIR + '/lantern', 'lantern')
  assert.equal(mod.manifest.order, 20)
  const room = await startTable({ folder, players: 1, options: { people: 'two', course: 'fixed' } })
  openCamera(room)
  const idle = PEOPLE.stand
  playBodyRound(room, { a: idle, b: idle, camera: newCamera({ count: 2, age: 100 }) })
  assert.equal(room.state().step, 'play')
  const { result: outcome } = playBodyRound(room, { a: idle, b: idle, camera: newCamera({ count: 2, age: 100 }) })
  assert.equal(outcome.runners.length, 2)
  assert.deepEqual(outcome.runners.map(one => one.health), [0, 0])
  assert.equal(room.state().step, 'rest')
})

function runnerCamera(seat, pace, strategy = 'plan') {
  const choose = pilot(PROFILES.exact, seat + 23, strategy)
  return ({ step, show, clock }) => {
    if (step !== 'play' || clock <= 0) return PEOPLE.stand()
    const runner = show[2]?.find(one => one[20] === seat)
    const rows = runner?.[9].map(([id, at, a, b, c, reward, spark, , , , , , high, roller]) => ({
      id, at, lanes: [a, b, c], reward, spark, high, roller, tier: pace,
    })) ?? []
    return choose(rows, clock * STEP_MS - 120, runner?.[11])
  }
}

test('two moving camera players complete a live round with room in every frame', async t => {
  const pace = 'standard'
  const table = await startTable({ folder, options: { people: 'two', course: 'fixed', pace } })
  openCamera(table)
  const camera = newCamera({ count: 2, age: 120 })
  const a = runnerCamera(0, pace)
  const b = runnerCamera(1, pace, 'safe')
  const sizes = []
  playBodyRound(table, { a, b, camera })
  const { result: outcome } = playBodyRound(table, {
    a, b, camera,
    onStep(numbers, tick, round) {
      const frame = round.frame(tick - 1)
      assert.equal(frame.event, 'frame')
      sizes.push(Buffer.byteLength(frame.json))
      assert.equal(numbers[4][2].length, 2)
    },
  })
  const max = Math.max(...sizes)
  t.diagnostic(`${sizes.length} frames, mean ${Math.round(sizes.reduce((sum, size) => sum + size, 0) / sizes.length)} bytes, max ${max}`)
  assert.ok(max <= MAX_FRAME_BYTES - 80, max)
  assert.deepEqual(outcome.runners.map(one => one.seat), [0, 1])
  assert.ok(outcome.runners.every(one => one.delivered && one.score > 2000), JSON.stringify(outcome))
})

test('a lone camera player keeps either seat after hello and only they earn a medal', async () => {
  for (const seat of [0, 1]) {
    const pace = 'easy'
    const table = await startTable({ folder, options: { people: 'two', course: 'fixed', pace } })
    openCamera(table)
    const camera = newCamera({ count: 2, age: 120 })
    const stand = PEOPLE.stand
    // The other seat is either missing throughout hello or leaves before the start.
    playBodyRound(table, { a: stand, b: seat === 0 ? PEOPLE.gone : stand, camera })
    const one = runnerCamera(seat, pace)
    const { result: outcome } = playBodyRound(table, {
      a: seat === 0 ? one : PEOPLE.gone, b: seat === 1 ? one : PEOPLE.gone, camera,
      onStep([kind, [clock], , mirror, data]) {
        if (kind !== 2 || clock <= 1) return
        assert.deepEqual(data[2].map(runner => runner[20]), [seat])
        assert.equal(mirror[seat + 1].length, 26, 'the solo outline uses the same camera seat')
      },
    })
    assert.deepEqual(outcome.runners.map(one => [one.seat, one.delivered]), [[seat, true]])
    const score = outcome.runners[0].score
    assert.ok(score > 0)
    assert.deepEqual(outcome.each, seat === 0 ? [score, 0] : [0, score])
    assert.ok(outcome.runners[0].medal >= 2)
  }
})

test('a camera dropout gives the runner eight seconds and keeps their result if they leave', async () => {
  const pace = 'easy'
  const table = await startTable({ folder, options: { people: 'two', course: 'fixed', pace } })
  openCamera(table)
  const camera = newCamera({ count: 2, age: 120 })
  playBodyRound(table, { a: PEOPLE.stand, b: PEOPLE.stand, camera })
  const a = runnerCamera(0, pace)
  const b = runnerCamera(1, pace)
  const gone = now => {
    const ms = now.clock * STEP_MS
    return now.ms >= 3_000 && now.ms < 3_165 || ms >= 8_000 && ms < 11_000 || ms >= 18_000 ? null : a(now)
  }
  const seen = []
  const score = []
  const { result: outcome } = playBodyRound(table, {
    a: gone, b, camera,
    onStep([kind, [clock], , , data]) {
      if (kind !== 2 || clock < 0) return
      seen[clock] = data[2].map(runner => [runner[20], runner[21]])
      score[clock] = data[2].find(runner => runner[20] === 0)?.slice(0, 2)
    },
  })
  assert.deepEqual(seen[10], [[0, 0], [1, 0]], 'a bad look at Go does not remove the runner')
  assert.deepEqual(seen[250], [[0, 1], [1, 0]], 'waiting for the first runner')
  assert.deepEqual(score[320], score[250], 'pips and points are held during the gap')
  assert.deepEqual(seen[350], [[0, 0], [1, 0]], 'both back after three seconds')
  assert.deepEqual(seen[770], [[0, 1], [1, 0]], 'still waiting just before eight seconds')
  assert.deepEqual(seen[790], [[1, 0]], 'the remaining runner has the full view')
  assert.deepEqual(outcome.runners.map(one => [one.seat, one.delivered, one.left]), [[0, false, true], [1, true, false]])
  assert.equal(outcome.runners[0].score, score[770][1])
})

test('a solo loss pauses after 1.5 seconds and resumes after three fresh seconds', async () => {
  const pace = 'easy'
  const table = await startTable({ folder, options: { people: 'one', course: 'fixed', pace } })
  openCamera(table)
  const camera = newCamera({ age: 120 })
  playBodyRound(table, { a: PEOPLE.stand, camera })
  const a = runnerCamera(0, pace)
  const waits = new Map()
  const resume = []
  const { result: outcome } = playBodyRound(table, {
    a: now => now.ms >= 9_000 && now.ms < 13_000 ? null : a(now), camera,
    onStep([kind, [clock, , , , count]], tick) {
      if (kind === 2 && count) {
        if (!waits.has(count)) waits.set(count, 0)
        waits.set(count, waits.get(count) + 1)
        resume.push([clock, tick])
      }
    },
  })
  assert.deepEqual([...waits.keys()], [-1, 3, 2, 1])
  assert.ok(Math.abs(waits.get(3) + waits.get(2) + waits.get(1) - 90) <= 1)
  assert.ok(Math.abs(resume[0][1] * STEP_MS - 10_500) < 130)
  assert.equal(new Set(resume.map(([clock]) => clock)).size, 1)
  assert.ok(outcome.runners[0].delivered)
})

test('solo waits use a separate five-minute wall limit', async () => {
  for (const returns of [true, false]) {
    const pace = 'easy'
    const table = await startTable({ folder, options: { people: 'one', course: 'fixed', pace } })
    openCamera(table)
    const camera = newCamera({ age: 120 })
    playBodyRound(table, { a: PEOPLE.stand, camera })
    const a = runnerCamera(0, pace)
    let ticks = 0
    const { why, result: outcome } = playBodyRound(table, {
      camera,
      a(now) {
        const t = now.ms
        const away = returns ? t >= 6_000 && t < 66_000 || t >= 73_000 && t < 133_000 : t >= 13_000
        return away ? null : a(now)
      },
      onStep(_, tick) { ticks = tick },
    })
    if (returns) {
      assert.ok(ticks * STEP_MS > 145_000 && ticks * STEP_MS < 300_000)
      assert.equal(why, 'done')
      assert.ok(outcome.runners[0].delivered)
    } else {
      assert.equal(ticks * STEP_MS, 300_000)
      assert.equal(why, 'time')
      assert.ok(!outcome.runners[0].delivered)
    }
  }
})

test('a missing gate look waits for both sides and grants qualification only with evidence', () => {
  for (const awayFor of [0, 500]) {
    const round = begin({ people: 1, options: { pace: 'standard' } })
    const [runner] = round.runners
    const row = { id: 1, at: 4_000, cm: Math.round(distanceAt(4_000) * 100), tier: 'standard',
      lanes: [MOVE.block, MOVE.open, MOVE.block], reward: -1, status: OUTCOME.coming }
    runner.rows = [row]
    runner.nextStage = STAGES.length
    let contact = null
    for (let tick = 96; tick <= 134; tick++) {
      const at = tick * STEP_MS
      if (contact === null && row.cm / 100 - distanceAt(at) <= world.HafaLanternWorld.motion.contactZ) contact = at
      const away = (awayFor && at > 3_700 && (contact === null || at <= contact + awayFor)) || at === contact
      const pose = { here: true, seenAt: at - 120, side: 0, crouch: 0, left: 0, right: 0 }
      play(round, away ? [null] : [pose], { at })
      if (at === contact) assert.equal(row.status, OUTCOME.coming, 'a missing look starts the evidence window')
    }
    assert.equal(row.status, awayFor ? OUTCOME.unsure : OUTCOME.clear)
    assert.equal(Boolean(row.passed), awayFor === 0)
    assert.equal(runner.health, 3)
    assert.equal(runner.score, 0)
  }
})

test('the last picture can be missing or stale without taking away a delivery', () => {
  for (const people of [1, 2]) {
    const round = begin({ people, options: { pace: 'easy' } })
    const place = { here: true, side: 0, crouch: 0, left: 0, right: 0, seenAt: 0 }
    play(round, Array(people).fill(place), { at: STEP_MS })
    for (const runner of round.runners) {
      runner.rows = []
      runner.nextStage = STAGES.length
      runner.score = 345
      runner.moves = [2, 1, 1]
    }
    const last = { ...place, seenAt: RUN_MS - 300 }
    play(round, [last, null], { at: RUN_MS })
    assert.deepEqual(result(round).runners.map(one => [one.delivered, one.score]), Array.from({ length: people }, () => [true, 345]))
  }
})

function isolatedGesture({ pace, gate, start, delay, jitter, stepHop = false }) {
  const round = begin({ people: 1, options: { pace, course: 'fixed' } })
  const [runner] = round.runners
  const gateTime = 48_000
  const row = { id: 1, at: gateTime, cm: Math.round(distanceAt(gateTime, pace) * 100), tier: pace,
    lanes: gate === MOVE.block ? [0, gate, 0] : [gate, gate, gate], reward: -1, status: OUTCOME.coming }
  runner.rows = [row]
  runner.nextStage = STAGES.length
  const looks = []
  let fired = false
  for (let i = 0, seenAt = gateTime - 1400; seenAt <= gateTime + 400; i++, seenAt += 29 + (i % 3) * 6) {
    const since = seenAt - gateTime
    const moved = since >= start
    const jumped = !fired && (gate === MOVE.jump && moved || stepHop && since >= start + 24)
    fired ||= jumped
    looks.push({ arrival: seenAt + delay + (i * 23 % (jitter + 1)), seenAt, here: true,
      side: gate === MOVE.block && moved ? 75 : 0, crouch: gate === MOVE.duck && moved ? 90 : 0, left: 0, right: 0, jumped })
  }
  let last = null
  for (let at = gateTime - 1080; at <= gateTime + 500; at += STEP_MS) {
    while (looks[0]?.arrival <= at) {
      last = looks.shift()
      play(round, [last], { at })
    }
    if (last) play(round, [{ ...last, jumped: false }], { at })
  }
  return row.status
}

test('sidesteps, small hop-steps, ducks and jumps survive capture delays across all three paces', t => {
  const misses = []
  let trials = 0
  for (const pace of TIERS) {
    for (const delay of [60, 100, 120, 160, 200]) {
      for (const jitter of [0, 10, 20, 30, 40]) {
        for (const [gate, stepHop, earliest] of [[MOVE.block, false, -800], [MOVE.block, true, -800], [MOVE.duck, false, -800], [MOVE.jump, false, -500]]) {
          for (let start = earliest; start <= -50; start += 25) {
            const trial = { pace, gate, stepHop, start, delay, jitter }
            const outcome = isolatedGesture(trial)
            trials++
            if (outcome !== OUTCOME.clear) misses.push({ ...trial, outcome })
          }
        }
      }
    }
  }
  t.diagnostic(`${trials} gesture trials`)
  assert.equal(misses.length, 0, JSON.stringify(misses.slice(0, 16)))
  for (const pace of TIERS) {
    assert.equal(isolatedGesture({ pace, gate: MOVE.jump, start: -1100, delay: 120, jitter: 30 }), OUTCOME.hit)
    assert.equal(isolatedGesture({ pace, gate: MOVE.jump, start: 300, delay: 120, jitter: 30 }), OUTCOME.hit)
  }
})

const ramp = (at, start, length) => Math.max(0, Math.min(1, (at - start) / length))
const stepFrom = (from, to) => (at, start) => from + (to - from) * ramp(at, start - 60, 160)
const pulse = (amount, length) => (at, start) =>
  amount * (ramp(at, start - 60, 100) - ramp(at, start + length - 40, 100))

function cameraGate({ pace, at: gateAt = 48_000, lanes, from = LANE.middle, side, bend, hop, wave = 0, roller = 0,
  start, delay, jitter, fps, phase, seed, noise = 0 }) {
  const round = begin({ people: 1, options: { pace, course: 'fixed' } })
  const [runner] = round.runners
  runner.rows = [{ id: 1, at: gateAt, cm: Math.round(distanceAt(gateAt, pace) * 100), tier: pace,
    lanes: [...lanes], reward: -1, status: OUTCOME.coming, wave, roller }]
  runner.nextStage = STAGES.length
  runner.lane = runner.candidate = from
  runner.motion[0] = runner.motion[1] = world.HafaLanternWorld.laneOf(from)
  const crowd = newCrowd({ by: 'camera', count: 1, sit: false, middles: null })
  const slots = createSlots()
  const camera = newCamera()
  const preview = createIntent()
  const random = randomFor(seed)
  const pictures = []
  const gap = 1000 / fps
  const until = wave === 1 ? 39_150 : wave === 2 ? 41_500 : gateAt + 650
  for (let capture = gateAt - 2000 + phase * gap; capture <= until; capture += gap) {
    const clock = capture - gateAt
    const x = (side?.(clock, start) ?? (from - 1) * 0.75) + (random() * 2 - 1) * noise
    const duck = bend?.(clock, start) ?? 0
    const jumping = hop !== undefined && clock >= start + hop && clock < start + hop + 180
    const more = camera({ side: x, duck, jump: jumping ? 0.4 : 0 })
    const arrives = capture + delay + random() * jitter
    more[1] = Math.round(arrives - capture)
    pictures.push({ capture, arrives, more, cue: preview({ sign: 0, side: x * 100, crouch: duck * 100,
      lifting: jumping, jump: false, left: 0, right: 0 }, capture) })
  }
  pictures.sort((a, b) => a.arrives - b.arrives)
  let newest = -Infinity, n = 0
  for (let tick = Math.ceil((gateAt - 1600) / STEP_MS); tick * STEP_MS <= until + 10; tick++) {
    const at = tick * STEP_MS
    while (pictures[0]?.arrives <= at) {
      const picture = pictures.shift()
      if (picture.capture <= newest) continue
      newest = picture.capture
      const { arrives, more, cue } = picture
      slots.put('camera', 'phone', { n: ++n, x: cue, y: 0, button: 0, more }, arrives, arrives)
      cueMotion(round, 0, cue)
    }
    const inputs = slots.read([{ id: 'camera', away: false }], at)
    follow(crowd, inputs.camera, at, false)
    play(round, [placeOf(crowd, crowd.people[0], at)], { at })
  }
  return runner.rows[0].status
}

test('the actual camera capture path judges alternate lanes, combined moves and brief gestures', t => {
  const scenarios = [
    { name: 'rail to open', lanes: [0, 2, 0], side: stepFrom(0, 0.75) },
    { name: 'rail from left', lanes: [2, 0, 0], from: LANE.left, side: stepFrom(-0.75, 0) },
    { name: 'beam to open', lanes: [0, 3, 0], side: stepFrom(0, 0.75) },
    { name: 'beam from right', lanes: [0, 0, 3], from: LANE.right, side: stepFrom(0.75, 0) },
    { name: 'step and duck', lanes: [0, 3, 1], from: LANE.right, side: stepFrom(0.75, 0), bend: stepFrom(0, 0.95) },
    { name: 'step and jump', lanes: [2, 1, 3], side: stepFrom(0, -0.75), hop: 40 },
    { name: 'duck briefly', lanes: [3, 3, 3], bend: pulse(0.95, 200), starts: [-250, -200, -150] },
    { name: 'dodge and return', lanes: [0, 1, 0], side: pulse(0.75, 220), starts: [-300, -250, -200, -150] },
    { name: 'barrel', lanes: [1, 0, 0], roller: 1, side: stepFrom(0, 0.75) },
    { name: 'water on the outside', at: 36_800, lanes: [0, 0, 1], wave: 1, from: LANE.right,
      side: stepFrom(0.75, 0), starts: [-300, -200, -150, -100] },
    { name: 'water in the middle', at: 39_300, lanes: [0, 1, 1], wave: 2, side: stepFrom(0, -0.75), starts: [-300, -250, -200, -150, -100] },
    { name: 'small step', lanes: [0, 1, 0], side: stepFrom(0, 0.30), starts: [-350, -300, -250, -200] },
    { name: 'small step across centre', lanes: [0, 1, 0], side: stepFrom(0.24, -0.25), starts: [-350, -300, -250, -200, -150, -100] },
    { name: 'duck where the right lane was held', lanes: [3, 3, 3], from: LANE.right, side: () => 0.22,
      bend: pulse(0.95, 200), starts: [-250, -200, -150] },
    { name: 'duck where the middle lane was held', lanes: [3, 3, 3], side: () => 0.30,
      bend: pulse(0.95, 200), starts: [-250, -200, -150] },
    { name: 'one wild look', lanes: [0, 1, 0], side: (at, start) => at >= start && at < start + 31 ? 0.75 : 0.20, reject: true },
    { name: 'too little evidence', lanes: [0, 1, 0], side: () => 0.23, noise: 0.085, reject: true },
    { name: 'step without duck', lanes: [0, 3, 1], from: LANE.right, side: stepFrom(0.75, 0), reject: true },
    { name: 'step without jump', lanes: [2, 1, 3], side: stepFrom(0, -0.75), reject: true },
    { name: 'duck under rail', lanes: [2, 2, 2], bend: pulse(0.95, 400), reject: true },
  ]
  const failures = []
  for (const scenario of scenarios) {
    const counts = Array(6).fill(0)
    let seed = 0
    for (const pace of TIERS) {
      for (const start of scenario.starts ?? [-350, -250, -200, -150, -100, -50]) {
        for (const delay of [60, 130, 200]) for (const jitter of [0, 20, 40]) {
          for (const fps of [12, 20, 30]) for (const phase of [0, 0.5]) {
            counts[cameraGate({ pace, start, delay, jitter, fps, phase, seed: ++seed, ...scenario })]++
          }
        }
      }
    }
    const [, clears, hits, uncertain] = counts
    t.diagnostic(JSON.stringify({ scenario: scenario.name, trials: seed, clears, hits, uncertain }))
    if (scenario.reject ? clears !== 0 : hits / seed > 0.08 || clears / seed < 0.85) failures.push(scenario.name)
  }
  assert.deepEqual(failures, [])
})

test('a one-time takeoff inside the pose sampling interval still counts', () => {
  const round = begin({ people: 1, options: { pace: 'fast' } })
  const [runner] = round.runners
  const place = { here: true, side: 0, crouch: 0, left: 0, right: 0 }
  play(round, [{ ...place, seenAt: 100 }], { at: 250 })
  play(round, [{ ...place, seenAt: 115, jumped: true }], { at: 250 + STEP_MS })
  assert.equal(runner.seenAt, 100)
  assert.equal(runner.jumpCount, 1)
  play(round, [{ ...place, seenAt: 115, jumped: true }], { at: 250 + 2 * STEP_MS })
  assert.deepEqual(runner.jumps, [115])
})

test('only Gentle uses seated camera calibration', async () => {
  const { rules } = await loadModule(MODULES_DIR + '/lantern', 'lantern')
  for (const pace of TIERS) {
    const table = await startTable({ folder, players: 1, options: { pace } })
    const state = table.state()
    const context = { seats: [], player: {} }
    assert.equal(rules.tv(state, context).sit, pace === 'easy')
    assert.equal(rules.phone(state, context).body.sit, pace === 'easy')
  }
})

test('fixed pace bot results spread by skill, with the median ordinary loss in the last third', t => {
  const rows = {}
  for (const tier of TIERS) {
    for (const profile of ['clumsy', 'ordinary', 'good', 'flat']) {
      // Gentle delivery now requires an attempt in every third. Use the player
      // that pursues sparks instead of letting the safety route idle through.
      const strategy = tier === 'easy' && profile !== 'flat' ? 'plan' : 'natural'
      const replays = Array.from({ length: 36 }, (_, i) => race({ profile, tier, strategy, seed: i + 1 }))
      const runs = replays.map(replay => replay.results[0])
      const rate = (from, to) => {
        const gates = replays.flatMap(replay => replay.round.runners[0].rows)
          .filter(row => row.at >= from && row.at < to && row.lanes.some(Boolean) &&
            [OUTCOME.hit, OUTCOME.shield, OUTCOME.clear].includes(row.status))
        return gates.filter(row => row.status === OUTCOME.hit || row.status === OUTCOME.shield).length / gates.length
      }
      const first = rate(0, 32_000), last = rate(48_000, RUN_MS)
      const loss = runs.filter(one => !one.delivered).sort((a, b) => a.endedAt - b.endedAt)
      const early = loss.filter(one => one.endedAt < 15_000).length
      const late = loss.filter(one => one.endedAt >= 40_000).length
      const medianLoss = Math.round((loss[Math.floor(loss.length / 2)]?.endedAt ?? 0) / 1000)
      const clear = Math.round(100 * runs.reduce((sum, one) => sum + one.cleared, 0) / runs.reduce((sum, one) => sum + one.judged, 0))
      const reachesStorm = runs.filter(one => one.endedAt >= STAGES[2]).length
      rows[tier + ':' + profile] = { clear, loss: loss.length, late, early, medianLoss, reachesStorm, first, last }
      t.diagnostic(JSON.stringify({ tier, profile, ...rows[tier + ':' + profile] }))
    }
  }
  assert.ok(rows['easy:clumsy'].reachesStorm >= 30)
  assert.ok(rows['easy:clumsy'].loss <= 3)
  assert.ok(rows['standard:good'].clear > rows['standard:ordinary'].clear)
  assert.ok(rows['standard:ordinary'].clear > rows['standard:clumsy'].clear)
  assert.ok(rows['standard:ordinary'].loss >= 15 && rows['standard:ordinary'].loss <= 23)
  assert.ok(rows['standard:ordinary'].late > rows['standard:ordinary'].loss / 2)
  assert.ok(rows['standard:ordinary'].early <= 3)
  assert.ok(rows['standard:clumsy'].medianLoss < rows['standard:ordinary'].medianLoss)
  assert.ok(rows['fast:good'].loss > rows['standard:good'].loss)
  for (const tier of ['standard', 'fast']) {
    assert.ok(rows[tier + ':flat'].last > rows[tier + ':flat'].first, tier)
  }
})

test('a fork holds either choice through three beats and openly rejoins', () => {
  const [entry, ...phrase] = course(0, 'standard', 1, true).slice(0, 4)
  assert.deepEqual(phrase.map(row => row.phrase), [2, 3, 4])
  assert.equal(entry.high, 3)
  const checked = []
  for (const raised of [true, false]) {
    const round = begin({ people: 1, options: { pace: 'standard', course: 'fixed' } })
    const [runner] = round.runners
    for (let at = entry.at - 1_350; at <= entry.joinAt + 450; at += 50) {
      const seemsRight = at < entry.at + 400 ? raised : !raised
      const side = seemsRight ? 75 : 0
      play(round, [{ here: true, seenAt: at - 125, side, crouch: 90, left: 0, right: 0, jumped: false }], { at })
      if (at > entry.at + 850 && at < entry.joinAt) {
        assert.equal(runner.route, raised ? 3 : -3)
        assert.equal(runner.lane, raised ? 2 : 1)
      }
    }
    assert.equal(runner.route, 0)
    checked.push(runner.lane)
  }
  assert.deepEqual(checked, [1, 2])
})

test('at low capture rate other valid motions still judge, with visible slow mode', () => {
  const { round, results: [one] } = race({ profile: 'exact', every: 5 })
  assert.equal(show(round)[2][0][8], 1)
  assert.ok(one.delivered && one.cleared >= 12, JSON.stringify(one))
})

test('camera intent is seat-scoped, uses fresh evidence, and leaves the judgement frame alone', async () => {
  const table = await startTable({ folder, players: 2, options: { people: 'two' } })
  openCamera(table)
  const pose = newCamera({ count: 2, age: 125 })
  playBodyRound(table, { a: PEOPLE.stand, b: PEOPLE.stand, camera: pose })
  const { stageNumber } = table.room.getState()
  const clock = openRound(table.room.getState(), 0)
  const seen = { button: 0, more: pose({}, {}), moreMs: 0 }
  for (let i = 0; i < 92; i++) clock.step({ p1: seen })
  const base = clock.frame(0)
  const ask = { ...seen, x: 1, y: 4 }
  assert.equal(clock.intent('p2', ask, 5_000), null)
  assert.deepEqual(JSON.parse(clock.intent('p1', ask, 5_000)), { r: stageNumber, t: 92, i: [1, 4], a: 125 })
  assert.equal(clock.intent('p1', ask, 5_010), null)
  assert.deepEqual(JSON.parse(clock.intent('p1', { ...ask, more: pose({}, null) }, 5_200)).i, [1, 0])
  assert.deepEqual(clock.frame(0), base)
  const late = newCamera({ count: 2, age: 500 })
  assert.equal(clock.intent('p1', { ...ask, more: late({}, {}) }, 6_000), null)
})

test('the same camera jump clears the first rail with a writable or backed-up TV', async () => {
  const table = await startTable({ folder, options: { pace: 'standard', course: 'fixed' } })
  openCamera(table)
  playBodyRound(table, { a: PEOPLE.stand })
  const state = table.room.getState()
  const outcomes = []
  for (const blocked of [false, true]) {
    let time = 10_000, buffered = 0, n = 0, frame, previews = 0
    const camera = newCamera({ age: 60 })
    const live = createLiveClock({
      now: () => time, random: () => 0, autoTimer: false,
      tv: {
        here: () => true, unsent: () => buffered,
        send(event, json) {
          if (event === 'intent') previews++
          else frame = JSON.parse(json).f
        },
      },
      finish() {},
    })
    live.sync({ getState: () => state })
    let cued = false, counted = false
    for (let tick = 0; tick < 230 && frame[1][0] < 129; tick++) {
      const clock = frame[1][0]
      const cue = clock >= 108 && !cued
      if (cue) cued = true
      const jump = clock >= 115 && !counted
      if (jump) counted = true
      buffered = cue && blocked ? 1 : 0
      assert.equal(live.input('p1', 'camera', {
        round: state.stageNumber, n: ++n, x: cue ? 3 : 0, y: 0, button: 0, more: camera(jump ? { jump: 1 } : {}),
      }, time), null)
      buffered = 0
      time += 34
      live.tick()
    }
    assert.ok(frame[1][0] >= 129, 'the first rail was judged')
    const runner = frame[4][2][0]
    outcomes.push(runner.slice(0, 2))
    assert.equal(previews, blocked ? 0 : 1)
  }
  assert.deepEqual(outcomes, [[3, 100], [3, 100]])
})

test('a camera jump during a room pause produces neither a cue nor a delayed takeoff', async () => {
  const table = await startTable({ folder })
  openCamera(table)
  const pose = newCamera({ age: 120 })
  playBodyRound(table, { a: PEOPLE.stand, camera: pose })
  let time = 10_000, paused = null, n = 0
  const events = []
  const live = createLiveClock({
    now: () => time, random: () => 0, autoTimer: false,
    tv: { here: () => true, unsent: () => 0, send(event, json) { events.push([event, JSON.parse(json)]) } },
    finish() {},
  })
  live.sync({ getState: () => ({ ...table.room.getState(), pause: paused }) })
  const input = (body, code = 0) => assert.equal(live.input('p1', 'camera', {
    round: table.room.getState().stageNumber, n: ++n, x: code, y: 0, button: 0, more: pose(body),
  }, time), null)
  const tick = () => { time += 34; live.tick() }
  const latest = () => events.findLast(([event]) => event === 'frame')[1].f[4][2][0]
  for (let i = 0; i < 98; i++) { input({}); tick() }
  assert.equal(latest()[10], 0)

  paused = { why: 'asked' }
  tick()
  input({ jump: 1 }, 3)
  assert.ok(events.every(([event]) => event !== 'intent'))
  paused = null
  tick() // Nothing from the suspended slot is stepped.
  input({}) // The camera's next packet still includes the old jump count.
  tick()
  assert.equal(latest()[10], 0)
  assert.equal(latest()[16][7], -1e6)

  input({ jump: 1 }, 3)
  tick()
  assert.deepEqual(events.filter(([event]) => event === 'intent').map(([, { i }]) => i), [[3, 0]])
  assert.equal(latest()[10], 1)
  assert.ok(latest()[16][7] > 0)
})

test('planning the reward line beats playing it safe on the same course', t => {
  const safe = race({ profile: 'exact', strategy: 'safe' }).results[0]
  const plan = race({ profile: 'exact', strategy: 'plan' }).results[0]
  const ratio = safe.score / plan.score
  t.diagnostic(JSON.stringify({ safe: safe.score, planned: plan.score, ratio }))
  assert.ok(safe.delivered && plan.delivered)
  assert.ok(ratio >= 0.40 && ratio <= 0.62, ratio)
})

test('the barrel locks to the occupied lane 1.6 seconds out, then gives the runner a way around it', () => {
  const round = begin({ people: 1, options: { pace: 'standard', course: 'fixed' } })
  const [runner] = round.runners
  const row = course(0, 'standard', 2, true).find(row => row.roller)
  runner.rows = [{ ...row, tier: 'standard', status: OUTCOME.coming }]
  runner.nextStage = STAGES.length
  for (let at = 38_600; at <= 42_060; at += 20) {
    const side = at < row.at - 1300 ? -80 : 0
    play(round, [{ here: true, seenAt: at - 125, side, crouch: 0, left: 0, right: 0, jumped: false }], { at })
    const picture = runner.rows[0]
    if (at < row.at - 1600) assert.deepEqual(picture.lanes, [0, 0, 0])
    else assert.deepEqual(picture.lanes, [1, 0, 0])
  }
  assert.equal(runner.health, 3)
  assert.equal(runner.rows[0].status, OUTCOME.clear)
})

test('storm damage follows the painted edge as it reaches the right and middle lanes', () => {
  const { waterEdge, laneOf } = world.HafaLanternWorld
  for (const [lane, side, expectedWaves] of [[0, -80, []], [1, 0, [2]], [2, 80, [1, 2]]]) {
    const round = begin({ people: 1, options: { pace: 'standard', course: 'fixed' } })
    const [runner] = round.runners
    runner.rows = course(0, 'standard', 2, true).filter(row => row.wave)
      .map(row => ({ ...row, tier: 'standard', status: OUTCOME.coming }))
    runner.nextStage = STAGES.length
    for (let at = 35300; at <= 41900; at += 25) {
      play(round, [{ here: true, seenAt: at - 110, side, crouch: 0, left: 0, right: 0, jumped: false }], { at })
    }
    const hits = runner.rows.filter(row => row.status === OUTCOME.hit)
    assert.deepEqual(hits.map(hit => hit.wave), expectedWaves)
    assert.equal(runner.health, 3 - expectedWaves.length)
    for (const hit of hits) assert.ok(laneOf(lane) >= waterEdge(hit.contact[0], null, false))
  }
})
