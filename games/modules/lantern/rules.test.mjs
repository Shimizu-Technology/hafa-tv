import assert from 'node:assert/strict'
import test from 'node:test'
import { openRound, STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, PEOPLE } from '../../test-body.mjs'
import { loadModule, MODULES_DIR } from '../../modules.mjs'
import { begin, isDone, play, result, show } from './run.mjs'
import { checkCourses, course, distanceAt, randomFor } from './course.mjs'
import { pilot, PROFILES } from './bot.test.mjs'
import { LANE, MOVE, OUTCOME, PACE, RUN_MS, STAGES, TIERS } from './tuning.mjs'

const folder = new URL('.', import.meta.url)

test('fixed and seeded courses have reachable adjacent routes and room to recover', () => {
  for (let seed = 0; seed < 500; seed++) assert.equal(checkCourses(seed, false), true, seed)
  assert.equal(checkCourses(0, true), true)
  assert.notDeepEqual(course(1, 'standard', 1), course(2, 'standard', 1))
  assert.deepEqual(course(1, 'standard', 1, true), course(2, 'standard', 1, true))
  assert.equal(distanceAt(0), 0)
  assert.ok(distanceAt(RUN_MS) > 500)
  for (const tier of TIERS) {
    const rows = STAGES.flatMap((_, chapter) => course(10, tier, chapter, true))
    assert.ok(rows.some(row => row.archAt > 0))
    const beginning = rows.findIndex(row => row.at >= STAGES[1])
    const end = rows.findIndex(row => row.at >= STAGES[3])
    if (tier === 'standard') {
      assert.ok(rows.slice(beginning, end).every((row, i) => row.at - rows[beginning + i - 1].at <= 2_000))
      assert.ok(rows.slice(end - 6).every((row, i) => row.at - rows[end - 7 + i].at >= 1_300 &&
        row.at - rows[end - 7 + i].at <= 1_800))
    }
  }
})

function race({ people = 1, seed = 1, profile = 'ordinary', fixed = true, tier = 'standard', every = 2, gap = () => false } = {}) {
  const round = begin({ people, options: { seed, pace: tier, course: fixed ? 'fixed' : 'evening' } })
  const rng = randomFor(seed + 100)
  const bots = Array.from({ length: people }, (_, i) => pilot(PROFILES[i === 0 ? profile : 'good'], seed * 137 + i))
  const last = Array(people).fill(null)
  const rising = Array(people).fill(false)
  for (let tick = 0; tick <= 1_800 && !isDone(round); tick++) {
    const at = tick * STEP_MS
    const places = round.runners.map((runner, i) => {
      if (gap(at, i)) return { here: false }
      if (tick % every !== 0) return last[i] && { ...last[i], jumped: false }
      const age = Math.round(115 + rng() * 40) + (every >= 5 ? 12 : 0)
      const seenAt = at - age
      const visible = runner.rows.filter(row => row.at - seenAt <= PACE[row.tier].lead + age && row.at >= seenAt - 120)
      const action = bots[i](visible, seenAt)
      const jumped = !rising[i] && Boolean(action.jump)
      rising[i] = Boolean(action.jump)
      return last[i] = { here: true, seenAt, side: action.side * 100, crouch: action.duck * 100, left: 0, right: 0, jumped }
    })
    play(round, places, { at })
  }
  return { round, results: result(round).runners }
}

test('the idle runner loses promptly while the second body still gets a full run', () => {
  const { results: [idle, other] } = race({ people: 2, profile: 'idle' })
  assert.equal(idle.health, 0)
  assert.equal(idle.distance < other.distance, true)
  assert.equal(idle.endedAt <= 18_800, true)
  assert.equal(other.endedAt, RUN_MS)
  assert.equal(other.delivered, true)
})

test('a missing camera look cannot spend a pip and cannot score a clear', () => {
  const { results: [one] } = race({ profile: 'exact', gap: at => at >= 3_100 && at <= 4_390 })
  assert.ok(one.unsure > 0)
  assert.equal(one.health, 3)
})

test('a charged flare spends once at an arch and protects exactly one hit', () => {
  const round = begin({ people: 1, options: { pace: 'standard', course: 'fixed' } })
  const [one] = round.runners
  one.sparks = 2
  // Start after the opening to isolate two confirmed failures around an arch.
  one.rows = [
    { id: 1, at: 4_000, tier: 'standard', lanes: [0, 0, 0], reward: -1, archAt: 4_600, status: OUTCOME.coming },
    { id: 2, at: 6_000, tier: 'standard', lanes: [2, 2, 2], reward: -1, status: OUTCOME.coming },
    { id: 3, at: 7_700, tier: 'standard', lanes: [3, 3, 3], reward: -1, status: OUTCOME.coming },
  ]
  for (let at = 3_000; at <= 8_300; at += 40) {
    const arms = at > 4_220 && at < 5_100 ? 100 : 0
    play(round, [{ here: true, seenAt: at - 120, side: 0, crouch: 0, left: arms, right: arms, jumped: false }], { at })
  }
  assert.deepEqual(one.rows.map(row => row.status), [OUTCOME.clear, OUTCOME.shield, OUTCOME.hit])
  assert.equal(one.sparks, 0)
  assert.equal(one.health, 2)
  assert.equal(one.streak, 0)
  assert.equal(one.score, 150)
})

test('a duo on the same seed sees the same opening, regardless of the phone seats', async () => {
  const mod = await loadModule(MODULES_DIR + '/lantern', 'lantern')
  assert.equal(mod.manifest.order, 1)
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

test('fixed pace bot results spread by skill, with the median ordinary loss in the last third', t => {
  const rows = {}
  for (const tier of TIERS) {
    for (const profile of ['clumsy', 'ordinary', 'good']) {
      const runs = Array.from({ length: 36 }, (_, i) => race({ profile, tier, seed: i + 1 }).results[0])
      const loss = runs.filter(one => !one.delivered).sort((a, b) => a.endedAt - b.endedAt)
      const early = loss.filter(one => one.endedAt < 15_000).length
      const late = loss.filter(one => one.endedAt >= 40_000).length
      const medianLoss = Math.round((loss[Math.floor(loss.length / 2)]?.endedAt ?? 0) / 1000)
      const clear = Math.round(100 * runs.reduce((sum, one) => sum + one.cleared, 0) / runs.reduce((sum, one) => sum + one.judged, 0))
      rows[tier + ':' + profile] = { clear, loss: loss.length, late, early, medianLoss }
      t.diagnostic(JSON.stringify({ tier, profile, ...rows[tier + ':' + profile] }))
    }
  }
  assert.ok(rows['standard:good'].clear > rows['standard:ordinary'].clear)
  assert.ok(rows['standard:ordinary'].clear > rows['standard:clumsy'].clear)
  assert.ok(rows['standard:ordinary'].loss > 18)
  assert.ok(rows['standard:ordinary'].late > rows['standard:ordinary'].loss / 2)
  assert.ok(rows['standard:ordinary'].early <= 3)
})

test('at low capture rate other valid motions still judge, with visible slow mode', () => {
  const { round, results: [one] } = race({ profile: 'exact', every: 5 })
  assert.equal(show(round)[2][0][8], 1)
  assert.ok(one.cleared >= 14, one.cleared)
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
  assert.deepEqual(JSON.parse(clock.intent('p1', ask, 5_000)), { r: stageNumber, t: 92, i: [1, 4] })
  assert.equal(clock.intent('p1', ask, 5_010), null)
  assert.deepEqual(JSON.parse(clock.intent('p1', { ...ask, more: pose({}, null) }, 5_200)).i, [1, 0])
  assert.deepEqual(clock.frame(0), base)
  const late = newCamera({ count: 2, age: 500 })
  assert.equal(clock.intent('p1', { ...ask, more: late({}, {}) }, 6_000), null)
})
