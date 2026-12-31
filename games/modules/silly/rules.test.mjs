import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModule } from '../../modules.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, PEOPLE, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { fileURLToPath } from 'node:url'
import { tremble } from '../crab/bench.test.mjs'
import { person } from './bot.test.mjs'
import { TRICKS, TRICK_MS } from './rules.mjs'

const folder = new URL('.', import.meta.url)
async function play({ count = 1, age = 60, seed = 1, torso = 21, change, paints = false, fresh = false, trembles = 0, noisyAngles = false, observe = () => {} } = {}) {
  const table = await startTable({ folder, players: count, options: { people: count === 2 ? 'two' : 'one' } })
  openCamera(table)
  const people = Array.from({ length: count }, (_, i) => helloThen(change?.(i) ?? person(i, count)))
  playBodyRound(table, { a: PEOPLE.stand, b: count === 2 ? PEOPLE.stand : null })
  const page = paints ? await pretendBodyTv(folder) : null
  let maxBytes = 0, maxDraws = 0
  const tricks = new Map()
  const sample = newCamera({ count, age, torso })
  let picture = 0
  const round = playBodyRound(table, {
    a: people[0], b: people[1], seed, camera(...players) {
      const more = sample(...players)
      if (trembles) tremble(more, { picture: picture++, times: trembles, torso })
      if (noisyAngles) for (const arm of [0, 1]) {
        const shoulder = 12 + 2 * arm, wrist = 20 + 2 * arm
        more[7 + arm] = Math.round(50 + Math.atan2(more[shoulder + 1] - more[wrist + 1],
          Math.abs(more[shoulder] - more[wrist]) * 1.33) * 100 / Math.PI)
      }
      return more
    },
    onStep(f, tick) {
      maxBytes = Math.max(maxBytes, Buffer.byteLength(JSON.stringify({ r: 100, t: tick, f })))
      if (f[0] !== 2 || f[1][0] < 1) return
      observe(f[4])
      const [index, fx] = f[4]
      if (!tricks.has(index)) {
        tricks.set(index, fx)
        page?.paint(table, f)
        maxDraws = Math.max(maxDraws, page?.draws ?? 0)
        if (fresh && page) {
          page.panel.scene({})
          page.paint(table, f)
          maxDraws = Math.max(maxDraws, page.draws)
        }
      }
    },
  })
  page?.panel.unmount()
  return { ...round, tricks: [...tricks.values()], maxBytes, maxDraws }
}

test('the shelf and the eight shuffled ten-second tricks', async () => {
  const game = await loadModule(fileURLToPath(folder), 'silly')
  assert.equal(game.manifest.title, 'Silly Mirror')
  assert.equal(game.manifest.order, 15)
  assert.equal(game.manifest.body.mirror, 'large')
  const a = await play({ seed: 42 }), b = await play({ seed: 198 })
  assert.equal(TRICKS.length * TRICK_MS, 80_000)
  assert.deepEqual(a.tricks.toSorted(), [0, 1, 2, 3, 4, 5, 6, 7])
  assert.notDeepEqual(a.tricks, b.tricks)
  assert.ok(a.result.score > 0)
})

test('seated small player, one arm, late looks, jitter and a second player leaving', async t => {
  const seated = person(0, 2, { sits: true, oneArm: true })
  const second = person(1, 2)
  const a = await play({ count: 2, age: 430, torso: 13, paints: true, fresh: true, change: i => now => {
    if (i === 1 && now.clock > 670) return null
    const pose = (i ? second : seated)(now)
    return { ...pose, side: Math.sin(now.clock * 0.7) * 0.012 }
  } })
  assert.equal(a.tricks.length, 8)
  assert.ok(a.result.each[0] > 15, JSON.stringify(a.result))
  assert.ok(a.result.each[1] > 0)
  assert.equal(a.result.score, a.result.each[0] + a.result.each[1])
  t.diagnostic(`Maximum live frame ${a.maxBytes} bytes and ${a.maxDraws} drawing calls on a mid-round join.`)
  assert.ok(a.maxBytes <= 1024 && a.maxDraws > 0 && a.maxDraws <= 1500, JSON.stringify(a))
})

test('joining in earns more giggles than idle, arms up or waving through all eight', async t => {
  const count = 1
  const score = async (dull, waveRate) => (await play({ seed: 42, change: () => person(0, count, { dull, waveRate }) })).result.score
  const [playing, idle, up] = [await score(null), await score('idle'), await score('up')]
  const waves = {}
  for (const rate of [3, 6, 12, 30]) waves[rate] = await score('wave', rate)
  t.diagnostic(JSON.stringify({ playing, idle, up, waves }))
  assert.ok(Math.max(...Object.values(waves)) <= playing * 0.6 && up <= playing * 0.1)
  assert.equal(idle, 0)
})

test('recorded camera tremble cannot change hats, flush a perched bird, or drive the tricks', async t => {
  for (const times of [1, 1.5]) for (const torso of [12, 21]) for (const noisyAngles of [false, true]) {
    let hats = 0, landings = 0, departures = 0, last = 0
    const peaks = Array(8).fill(0)
    const a = await play({ torso, trembles: times, noisyAngles, change: () => () => ({}), observe([, trick, , [[hat, charge, parrot]]]) {
      if (trick === 0 && hat !== last) hats++
      if (trick === 7 && parrot !== last) {
        if (parrot) landings++
        if (last) departures++
      }
      last = trick === 0 ? hat : trick === 7 ? parrot : 0
      peaks[trick] = Math.max(charge, peaks[trick])
    } })
    t.diagnostic(JSON.stringify({ times, torso, noisyAngles, hats, landings, departures, peaks, giggles: a.result.score }))
    assert.ok(hats === 0 && landings === 1 && departures === 0)
    assert.ok(a.result.score <= 8)
    assert.ok(Math.max(...peaks) <= 10)
  }
})

test('quiet players still get at most two hats per minute on average across shuffled rounds', async t => {
  for (const times of [1, 1.5]) {
    const groups = []
    for (const torso of [12, 16, 21]) for (const raised of [false, true]) {
      let hats = 0
      for (const seed of [13, 37, 59, 71, 149, 237]) {
        let last = 0
        await play({ torso, seed, trembles: times, noisyAngles: true,
          change: () => () => raised ? { left: [408, 137] } : {},
          observe([, trick, , [[hat]]]) {
            if (trick !== 0) return
            if (hat !== last) hats++
            last = hat
          },
        })
      }
      groups.push({ torso, raised, hats })
    }
    t.diagnostic(`${times}× jitter, hats per minute: ${JSON.stringify(groups)}`)
    assert.ok(groups.every(group => group.hats <= 4))
    assert.ok(groups.reduce((sum, group) => sum + group.hats, 0) / groups.length <= 2)
  }
})


test('a real reach sends the bird up once, then it perches again', async () => {
  const arm = t => t > 4.1 && t < 5.6 ? [410, 118] : [342, 220]
  const said = []
  await play({ trembles: 1.5, change: () => ({ clock }) => ({ left: arm(clock % 300 / 30) }),
    observe([, trick, , [[, , bird]]]) { if (trick === 7 && said.at(-1) !== bird) said.push(bird) } })
  assert.ok(said.includes(0) && said.includes(1))
  assert.ok(said.slice(2).includes(0) && said.at(-1) > 0, JSON.stringify(said))
  assert.ok(said.length <= 6, JSON.stringify(said))
})
