import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { WAIT_MS } from '../../standstill.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import { COLUMNS, ROWS, note } from './rules.mjs'

const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })
const wander = seed => {
  const random = mulberry32(seed)
  const thumbs = {}
  return id => {
    if (!thumbs[id] || random() < 0.05) thumbs[id] = { x: random() * 2 - 1, y: random() * 2 - 1, down: random() < 0.2 }
    return random() < 0.02 ? null : thumbs[id]
  }
}

test('a round: ready, paint, points for the floor, and a winner', async () => {
  const t = await table({ players: 2 })
  assert.equal(t.tv().step, 'ready')
  t.waitForDeadline()
  assert.equal(t.tv().step, 'play')
  const { points } = playLiveRound(t, id => (id === 'p1' ? { x: 1, y: 0.2, down: false } : null))
  assert.ok(points.p1 > points.p2 && points.p2 > 0, JSON.stringify(points))
  assert.deepEqual(t.scores(), points)
  assert.equal(t.view().stage, 'results')
  assert.deepEqual(t.view().moment, { text: 'Painted the most floor', ids: ['p1'] })
})

test('the same seed and the same thumbs give the same round', async () => {
  const play = async seed => {
    const t = await table()
    t.waitForDeadline()
    return playLiveRound(t, wander(9), { seed })
  }
  assert.deepEqual(await play(1), await play(1))
})

test('a player who leaves stops and keeps the paint, and a latecomer waits for the next round', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  let late
  const { points } = playLiveRound(t, wander(3), {
    onStep(tick) {
      if (tick === 300) t.leave('p2')
      if (tick === 310) late = t.join()
      if (tick === 320) assert.equal(t.phone(late), null)
    },
  })
  assert.ok(points.p2 > 0)
  assert.equal(points[late], undefined)
  assert.equal(t.scores().p2, undefined)
})

test('too few players left: the ending so far, once a round has really been played', async () => {
  for (const played of [false, true]) {
    const t = await table({ players: 2, options: { length: 'long' } })
    t.waitForDeadline()
    if (played) playLiveRound(t, wander(5))
    else t.skip()
    assert.deepEqual([t.tv().step, t.tv().pill], ['ready', 'Round 2 of 5'])
    for (const id of t.players()) t.lock(id)
    t.wait(10_000) // Now they're away.
    t.wait(WAIT_MS)
    assert.equal(t.room.getState().lastResult.endReason, 'too-few-players')
    assert.equal(t.room.getState().lastResult.moment?.text, played ? 'Painted the most floor' : undefined)
  }
})

test('the busiest moment fits: eight dots at full speed, all splashing at once', async () => {
  const t = await table({ players: 8 })
  t.waitForDeadline()
  playLiveRound(t, (id, tick) => ({ x: tick % 60 < 30 ? 1 : -1, y: tick % 40 < 20 ? 1 : -1, down: tick % 4 === 0 }))
})

test('40 games for each number of players end, and every frame fits', async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= 40; seed++) {
      const t = await table({ players, seed })
      playLiveGame(t, wander(seed), { seed })
      assert.equal(t.view().stage, 'results')
    }
  }
})

test("a phone hears how much of the floor is its own player's, and somebody who isn't in it hears nothing", async () => {
  const t = await table({ players: 2 })
  t.waitForDeadline()
  let last
  const { points } = playLiveRound(t, id => (id === 'p1' ? { x: 1, y: 0.2, down: false } : null), { onStep: (tick, round) => { last = round.note('p1') } })
  assert.equal(last, `[${Math.round(points.p1 / (COLUMNS * ROWS) * 100)}]`)
  assert.equal(note({ dots: [] }, 'p9'), null)
})
