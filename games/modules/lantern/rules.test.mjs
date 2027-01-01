import assert from 'node:assert/strict'
import test from 'node:test'
import { openRound, STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, PEOPLE } from '../../test-body.mjs'
import { loadModule, MODULES_DIR } from '../../modules.mjs'
import { begin, isDone, play, result, show } from './run.mjs'
import { checkCourses, course, distanceAt } from './course.mjs'
import { race } from './replay.test.mjs'
import world from './world.js'
import { LAST_GATE_MS, MOVE, OUTCOME, RUN_MS, STAGES, TIERS } from './tuning.mjs'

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
      const replays = Array.from({ length: 36 }, (_, i) => race({ profile, tier, seed: i + 1 }))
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
