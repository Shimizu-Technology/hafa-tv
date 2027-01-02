// Lantern Run on the TV's video, which is some hundred ms later than the TV's own picture: whoever plays moves that much later too.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, PEOPLE } from '../../test-body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { pilot, PROFILES } from './bot.test.mjs'
import { LAST_LEVEL, levelOf } from './levels.mjs'
import { KINDS, player, seen } from './players.test.mjs'
import { OUTCOME } from './tuning.mjs'

const folder = new URL('.', import.meta.url)
const AGE_MS = 120 // How old the camera's look is when it gets here.

// A whole run. People react to what's on the glass, which shows the frame of `delay` ms ago, and the rules are told `told` ms.
async function run({ delay, level = 'fixed', who = null, told = delay, profile, seed, still = false, pace = 'standard', blind = () => false, onStep = () => {} }) {
  const table = await startTable({ folder, options: { people: 'one', level, pace } })
  openCamera(table)
  const camera = newCamera({ count: 1, age: AGE_MS })
  playBodyRound(table, { a: PEOPLE.stand, camera, seed })
  const person = who ?? pilot(PROFILES[profile], seed, 'plan'), frames = []
  const late = () => {
    const at = frames.length - 1 - (AGE_MS + delay) / STEP_MS, numbers = frames[Math.floor(at)]
    if (still || !numbers) return PEOPLE.stand()
    const runner = numbers[4][2][0]
    return person((runner?.[9] ?? []).map(([id, at, a, b, c, reward, spark, archAt, , , , , high, , wave]) => ({ id, at, lanes: [a, b, c], reward, spark, archAt, high, wave, tier: pace })),
      (numbers[1][0] + at % 1) * STEP_MS, runner?.[11])
  }
  const { result } = playBodyRound(table, {
    a: late, camera, seed,
    onStep(numbers, tick, round) {
      if (numbers[0] === 2) frames.push(numbers)
      onStep(numbers, tick)
      round.late(told, blind(tick * STEP_MS))
    },
  })
  return { ...result.runners[0], frames }
}

test('with a video 0, 150, 250 or 300 ms behind, the same people get the same verdicts, and standing still still loses', { timeout: 120_000 }, async t => {
  const share = {}
  for (const [delay, told] of [[0, 0], [150, 150], [250, 250], [300, 300], [250, 0]]) {
    let cleared = 0, judged = 0, unsure = 0
    for (const profile of ['exact', 'good', 'ordinary']) for (let seed = 1; seed <= 6; seed++) {
      const one = await run({ delay, told, profile, seed })
      cleared += one.cleared
      judged += one.judged
      unsure += one.unsure
    }
    const name = delay === told ? delay : 'untold'
    share[name] = cleared / judged
    t.diagnostic(JSON.stringify({ name, judged, cleared: +share[name].toFixed(3), unsure }))
  }
  for (const delay of [150, 250, 300]) assert.ok(Math.abs(share[delay] - share[0]) <= 0.02, `${delay} ms: ${share[delay]} and not ${share[0]}`)
  assert.ok(share.untold < share[0] - 0.1, 'this test can tell the difference')
  for (const delay of [0, 250, 400]) {
    const one = await run({ delay, profile: 'exact', seed: 1, still: true })
    assert.equal(one.delivered, false)
    assert.equal(one.health, 0)
  }
})

test('nobody is hit while the picture stands still, and right after it they can be again', async () => {
  const from = 14_000, until = 22_000, lost = []
  const isBlind = ms => ms >= from && ms < until
  const one = await run({ delay: 250, profile: 'exact', seed: 1, still: true, blind: isBlind, onStep(numbers, tick) {
    if (numbers[0] === 2) lost.push([tick * STEP_MS, numbers[4][2][0]?.[0]])
  } })
  const pips = ms => lost.findLast(([at]) => at <= ms)[1]
  const contacts = one.frames.flatMap(numbers => numbers[4][2][0][9]).filter(row => row[8] === OUTCOME.mercy)
  assert.equal(pips(until), pips(from))
  assert.ok(contacts.length > 0)
  assert.equal(one.health, 0)
})

// Somebody who makes no mistakes (players.test.mjs), as a body in front of the camera.
function exact(calm) {
  const person = player(KINDS.exact, 1)
  let upAt = -Infinity
  return (rows, clock, route) => {
    const { side, duck, jump } = person(seen(rows, calm).filter(row => row.at >= clock - 120), clock, route)
    if (jump) upAt = clock
    return { side: side / 100, duck: duck / 100, jump: Number(clock - upAt < 250) }
  }
}

test('every level can be brought home without a lost lantern, with the video 0 and 300 ms behind, on Regular and on Gentle', { timeout: 240_000 }, async () => {
  for (let n = 1; n <= LAST_LEVEL; n++) for (const pace of ['standard', 'easy']) for (const delay of [0, 300]) {
    const one = await run({ delay, level: `level-${n}`, who: exact(pace === 'easy' || !levelOf(n).storm), seed: n, pace })
    assert.deepEqual([one.delivered, one.health], [true, 3], `level ${n}, ${pace}, ${delay} ms`)
  }
})
