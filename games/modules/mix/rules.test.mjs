import assert from 'node:assert/strict'
import test from 'node:test'
import { createLiveClock, MAX_FRAME_BYTES, STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { MOVES } from './moves.mjs'
import { AWAY, begin, FINALE, MISS, play, SECONDS, TURNS } from './rules.mjs'

const folder = new URL('.', import.meta.url)

test('ten shuffled cards accelerate, then the game spends its last ten seconds on the finale', () => {
  const orders = new Set(), covered = new Set()
  for (let seed = 1; seed <= 30; seed++) {
    const round = begin({ people: 1, random: mulberry32(seed) })
    for (let at = STEP_MS; at < 90_010; at += STEP_MS) play(round, [], { at })
    assert.equal(round.cards.length, TURNS)
    assert.ok(round.finale >= 74_000 && round.finale <= 80_000, round.finale)
    assert.ok(round.cards.every(card => card.duration >= 7_100 && card.duration <= 8_000))
    assert.ok(round.cards.every((card, i) => !i || card.duration < round.cards[i - 1].duration))
    assert.ok(round.cards.every(card => card.outcome === AWAY))
    assert.equal(round.shells, 5)
    const kinds = round.cards.map(card => card.kind)
    assert.equal(new Set(kinds).size, TURNS)
    orders.add(kinds.join())
    kinds.forEach(kind => covered.add(kind))
  }
  assert.equal(orders.size, 30)
  assert.equal(covered.size, MOVES.length)
})

test('a missed card returns at a slower pace without shrinking the finale', () => {
  const round = begin({ people: 1, random: mulberry32(2) })
  for (let at = STEP_MS; at <= 90_000; at += STEP_MS) {
    for (const lane of round.cards.at(-1).lanes) Object.assign(lane, { eligible: true, span: 700, at })
    play(round, [], { at })
  }
  assert.equal(round.cards.length, TURNS)
  assert.equal(round.shells, 0)
  assert.equal(round.score, 0)
  assert.ok(round.cards.every(card => card.outcome === MISS))
  assert.ok(round.finale >= 74_000 && round.finale <= 80_000)
  const retry = round.cards.find(card => card.retry)
  const first = round.cards.find(card => card.kind === retry.kind)
  assert.ok(retry.duration > first.duration)
  assert.ok(retry.n - first.n > 1)
  assert.ok(round.cards.filter(card => card.retry).length <= 3)
})

async function ready(people = 1) {
  const t = await startTable({ folder, players: 3, options: { people: people === 2 ? 'two' : 'one' } })
  openCamera(t)
  const hello = playBodyRound(t, { a: () => ({}), b: people === 2 ? () => ({ sits: true }) : null })
  assert.equal(hello.why, 'done')
  assert.equal(t.state().step, 'play')
  return t
}

test('live runner finishes after a TV reconnect, a server pause and 40 seconds with neither player seen', async t => {
  const table = await ready(2)
  const sends = newCamera({ count: 2, age: 500 })
  let now = 0, newest, ending, sent = 0, bytes = 0, reconnects = 0, startedAgain = false
  let tvHere = true
  const clock = createLiveClock({
    now: () => now, random: mulberry32(912), autoTimer: false,
    tv: {
      here: () => tvHere,
      unsent: () => 0,
      send(event, json) {
        if (event === 'scene') reconnects++
        if (event === 'frame') bytes = Math.max(bytes, Buffer.byteLength(json))
        newest = JSON.parse(json).f
        return true
      },
    },
    finish: outcome => { ending = outcome },
  })
  clock.sync(table.room)
  for (let tick = 0; !ending && tick < 3460; tick++) {
    const wall = tick * STEP_MS
    now += STEP_MS + 0.001
    if (tick === 430) now += 17_000 // Only the base's limited catch-up runs after a process standstill.
    tvHere = wall < 17_000 || wall >= 25_000
    if (tvHere && wall >= 25_000 && !startedAgain) { startedAgain = true; clock.newScreen() }
    if (tick % 2 === 0) {
      const a = wall >= 29_000 && wall < 69_000 ? null : {}
      const b = wall >= 15_000 && wall < 69_000 ? null : { sits: true }
      const more = sends(a, b)
      assert.equal(clock.input(table.state().camera, 'test', {
        round: table.room.getState().stageNumber, n: ++sent, x: null, y: null, button: 0, more,
      }, now), null)
    }
    clock.tick()
  }
  assert.ok(ending, 'the live runner ended')
  assert.equal(ending.error, undefined)
  assert.equal(ending.outcome.why, 'done')
  assert.equal(newest[1][0], SECONDS * 30)
  assert.equal(newest[4][1], FINALE)
  assert.ok(newest[4][9].filter(mark => mark === AWAY).length >= 3)
  assert.ok(reconnects >= 2, reconnects)
  assert.ok(bytes > 0 && bytes <= MAX_FRAME_BYTES, bytes)
  t.diagnostic(`Live runner max frame with two people: ${bytes} bytes`)
})

test('camera Stop still exits promptly after play has begun', async () => {
  const t = await ready()
  const outcome = playBodyRound(t, {
    a: () => ({}),
    onStep(numbers) {
      if (numbers[1][0] === 60) assert.ok(t.act('p1', 'camera', { on: 'no' }).ok)
    },
  })
  assert.equal(outcome.why, 'closed')
  assert.ok(outcome.result)
})

test('a fresh TV draws every scene below budget, including two seen places and the finale', async t => {
  const table = await ready(2)
  const samples = []
  const added = new Set()
  let maxFrame = 0
  playBodyRound(table, {
    a: () => ({}), b: () => ({ sits: true }),
    onStep(numbers, tick, round) {
      const data = numbers[4]
      const key = `${data[0]}/${data[1]}`
      maxFrame = Math.max(maxFrame, Buffer.byteLength(round.frame(tick - 1).json))
      if (numbers[1][0] >= 1 && !added.has(key)) {
        samples.push(numbers)
        added.add(key)
      }
    },
  })
  assert.ok(maxFrame <= MAX_FRAME_BYTES)
  const during = await ready(2)
  let maxDrawn = 0
  for (const numbers of samples) {
    const page = await pretendBodyTv(folder)
    page.paint(during, numbers)
    maxDrawn = Math.max(maxDrawn, page.draws)
    assert.ok(page.draws < 1500, `${numbers[4][0]}/${numbers[4][1]}: ${page.draws}`)
    page.panel.unmount()
  }
  t.diagnostic(`First-frame drawing calls: ${maxDrawn}; largest two-person live frame: ${maxFrame} bytes`)
})

test('two places contribute to one score, and a place with no current pictures loses nothing', () => {
  const round = begin({ people: 2, random: mulberry32(217) })
  const first = round.cards[0]
  first.lanes.forEach(lane => { lane.hit = true })
  play(round, [], { at: first.until + 650 })
  assert.equal(round.score, 1)
  assert.deepEqual(round.each, [1, 1])
  play(round, [], { at: first.since + first.duration })
  const second = round.cards[1]
  second.lanes[0].hit = true
  // The second player was seen but moved out before this card finished.
  Object.assign(second.lanes[1], { eligible: true, span: 800, at: second.until - 900 })
  play(round, [], { at: second.until + 650 })
  assert.equal(round.score, 2)
  assert.deepEqual(round.each, [2, 1])
  assert.equal(second.lanes[1].outcome, AWAY)
  assert.equal(round.shells, 5)
})
