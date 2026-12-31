import assert from 'node:assert/strict'
import test from 'node:test'
import { loadModule } from '../../modules.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, PEOPLE, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { fileURLToPath } from 'node:url'
import { person } from './bot.test.mjs'
import { TRICKS, TRICK_MS } from './rules.mjs'

const folder = new URL('.', import.meta.url)
async function play({ count = 1, age = 60, seed = 1, torso = 21, change, paints = false, fresh = false } = {}) {
  const table = await startTable({ folder, players: count, options: { people: count === 2 ? 'two' : 'one' } })
  openCamera(table)
  const people = Array.from({ length: count }, (_, i) => helloThen(change?.(i) ?? person(i, count)))
  playBodyRound(table, { a: PEOPLE.stand, b: count === 2 ? PEOPLE.stand : null })
  const page = paints ? await pretendBodyTv(folder) : null
  let maxBytes = 0, maxDraws = 0
  const tricks = new Map()
  const round = playBodyRound(table, {
    a: people[0], b: people[1], seed, camera: newCamera({ count, age, torso }),
    onStep(f, tick) {
      maxBytes = Math.max(maxBytes, Buffer.byteLength(JSON.stringify({ r: 100, t: tick, f })))
      if (f[0] !== 2 || f[1][0] < 1) return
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
  const score = async dull => (await play({ seed: 42, change: () => person(0, count, { dull }) })).result.score
  const [playing, idle, up, wave] = [await score(null), await score('idle'), await score('up'), await score('wave')]
  t.diagnostic(JSON.stringify({ playing, idle, up, wave }))
  assert.ok(playing > Math.max(idle, up, wave))
  assert.equal(idle, 0)
})
