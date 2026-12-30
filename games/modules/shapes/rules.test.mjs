import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { openCamera, helloThen, newCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import { BONK, PENDING, PERFECT, SHAPES, SINK, THROUGH, playWall, showWall, startRound } from './rules.mjs'
import bot from './bot.test.mjs'

const folder = new URL('.', import.meta.url)
const radians = n => n * Math.PI / 180
const absent = seenAt => ({ here: false, seenAt, points: null })

function look(seenAt, [left, right, lean, spread], { sits = false, seatedLegs = false, scale = 1, x = 0, error = 0 } = {}) {
  const tilt = Math.tan(radians(lean)) * 100
  const shoulders = [[-34 + tilt, 0], [34 + tilt, 0]]
  const hands = [left, right].map((n, i) => {
    const theta = radians(n + error)
    return [shoulders[i][0] + (i ? 1 : -1) * 100 * Math.cos(theta), 100 * Math.sin(theta)]
  })
  const elbows = shoulders.map((a, i) => a.map((n, axis) => (n + hands[i][axis]) / 2))
  const hips = [[-23, 100], [23, 100]]
  const knees = seatedLegs ? [[-24, 125], [24, 125]] : hips.map(([h], i) => [h + (i ? 1 : -1) * Math.tan(radians(spread)) * 75, 175])
  const feet = knees.map(([k, y], i) => [k + (i ? 1 : -1) * Math.tan(radians(spread)) * 75, y + 75])
  const legs = sits ? [null, null, null, null] : [...knees, ...feet]
  return {
    here: true, sign: 0, seenAt,
    points: [[tilt, -55], ...shoulders, ...elbows, ...hands, ...hips, ...legs].map(p =>
      p && [x + p[0] * scale, 300 + p[1] * scale]),
  }
}

function game(people = 1, random = () => 0) {
  const round = startRound(people)
  const tick = (at, ...places) => playWall(round, places, { at, random })
  tick(0, ...Array.from({ length: people }, () => absent(0)))
  return { round, tick, arrival: round.arrival, outcome: () => round.lanes[0].outcome }
}

test('looks up to 500 ms late count at both edges of the window and the best look wins', () => {
  const shape = SHAPES[0]
  for (const offset of [-500, 0, 250]) {
    const { tick, arrival, outcome, round } = game()
    tick(arrival - 40, look(arrival - 140, SHAPES[1]))
    assert.equal(outcome(), PENDING)
    tick(arrival + offset + 500, look(arrival + offset, shape))
    tick(arrival + 760, look(arrival + 140, SHAPES[1]))
    assert.equal(outcome(), PENDING)
    tick(arrival + 950, absent(arrival + 500))
    assert.equal(outcome(), PERFECT)
    assert.deepEqual(round.each, [1, 0])
    tick(arrival + 1000, look(arrival + 250, shape))
    assert.deepEqual(round.each, [1, 0], 'a resent look cannot score twice')
  }
})

test('outside the window cannot clear a wall, and a bonk needs a usable look at or after contact', () => {
  const wrong = SHAPES[1]
  const right = SHAPES[0]
  const { tick, arrival, outcome } = game()
  tick(arrival - 300, look(arrival - 501, right))
  tick(arrival + 200, look(arrival + 1, wrong))
  tick(arrival + 350, look(arrival + 251, right))
  tick(arrival + 950, absent(arrival + 600))
  assert.equal(outcome(), BONK)

  for (const post of [
    at => absent(at),
    at => ({ ...look(at, wrong), sign: 4 }), // The base can hang on to an outline briefly after "nobody".
    at => { const sample = look(at, wrong); sample.points[5] = null; return sample },
    at => look(at + 251, wrong),
  ]) {
    const next = game()
    next.tick(next.arrival - 10, look(next.arrival - 200, wrong))
    next.tick(next.arrival + 850, post(next.arrival + 245))
    next.tick(next.arrival + 950, absent(next.arrival + 800))
    assert.equal(next.outcome(), SINK)
    assert.deepEqual(next.round.each, [0, 0])
  }
})

test('jitter and a small outline still fit, with separate lights for the left and right arms', () => {
  const { tick, arrival, outcome, round } = game()
  tick(arrival - 800, look(arrival - 1000, [-72, 40, 0, 0], { scale: 0.45, x: 130 }))
  assert.equal(round.lanes[0].mask, 1)
  tick(arrival - 700, look(arrival - 900, [40, -72, 0, 0], { scale: 0.45, x: -90 }))
  assert.equal(round.lanes[0].mask, 2)
  for (const [i, error] of [29, 26, 27, 24, 26].entries()) {
    const seen = arrival - 180 + i * 75
    tick(seen + 250, look(seen, SHAPES[0], { sits: true, scale: 0.45, x: -120, error }))
  }
  tick(arrival + 950, absent(arrival + 600))
  assert.equal(outcome(), THROUGH)
})

function schedule(seed, how, steps = 67000) {
  const random = mulberry32(seed)
  const round = startRound(how.length)
  const walls = []
  for (let at = 0; at < steps; at += 100) {
    const seen = at - 200
    playWall(round, how.map(mode => mode === 'gone' ? absent(seen) : look(seen, SHAPES[1], mode)), { at, random })
    if (walls.length <= round.index) walls.push(round.lanes.map(({ id }) => id))
  }
  return walls
}

test('ten seeded walls get quicker, vary sides, and keep leg poses for verified standing players', () => {
  const seen = new Set()
  let stoodForStar = false, different = false, together = false
  for (let seed = 1; seed <= 40; seed++) {
    const walls = schedule(seed, [{}, { seatedLegs: true }])
    assert.deepEqual(walls, schedule(seed, [{}, { seatedLegs: true }]))
    assert.equal(walls.length, 10)
    assert.ok(walls.slice(0, 2).flat().every(id => id < 2))
    assert.ok(walls.every(([a, b], i) => (i === 0 || (a !== walls[i - 1][0] && b !== walls[i - 1][1])) && b !== 7))
    stoodForStar ||= walls.some(([a]) => a === 7)
    different ||= walls.some(([a, b]) => a !== b)
    together ||= walls.some(([a, b]) => a === b)
    seen.add(JSON.stringify(walls))
  }
  assert.ok(stoodForStar && different && together)
  assert.ok(seen.size > 15)
  assert.ok(schedule(2, [{ sits: true }, 'gone']).flat().every(id => id < 7))

  const { round, tick } = game(1, () => 0.99)
  const arrivals = [round.arrival]
  do {
    tick(round.next, absent(round.next))
    arrivals.push(round.arrival)
  } while (round.index < 9)
  const gaps = arrivals.slice(1).map((at, i) => at - arrivals[i])
  assert.ok(gaps.slice(1).every((gap, i) => gap < gaps[i]))
  assert.ok(round.next >= 60000 && round.next <= 80000)
})

test('both mirrored mixed poses score only on the matching side', () => {
  const { round, tick } = game(2)
  tick(round.next, absent(round.next), absent(round.next))
  tick(round.next, absent(round.next), absent(round.next))
  const ids = round.lanes.map(({ id }) => id)
  assert.deepEqual(ids, [2, 3])
  tick(round.arrival + 260, look(round.arrival + 10, SHAPES[2]), look(round.arrival + 10, SHAPES[2]))
  assert.deepEqual(round.lanes.map(({ mask }) => mask), [3, 0])
  tick(round.arrival + 950, absent(round.arrival + 750), absent(round.arrival + 750))
  assert.deepEqual(round.lanes.map(({ outcome }) => outcome), [PERFECT, BONK])
})

test('a small seated player clears real camera frames through a round and can play again', async () => {
  const t = await startTable({ folder, players: 1 })
  const pose = bot.person(0, 1)
  const a = helloThen(now => ({ ...pose(now), sits: true }))
  const camera = newCamera({ age: 500, wide: 75, torso: 10 })
  openCamera(t)
  playBodyRound(t, { a, camera })
  const first = playBodyRound(t, { a, camera })
  const rounds = [first, ...playBody(t, { a }).filter(({ result }) => result)]
  assert.equal(rounds.length, 6)
  assert.ok(rounds.every(({ result }) => result.score >= 7 && result.score <= 10))
  assert.match(t.view().moment.title, /^Best: ([789]|10) shapes!$/)
})

test('two people play independently when one leaves, with sounds and room in the frame and draw budget', async t => {
  const room = await startTable({ folder, players: 2, options: { people: 'two' } })
  const page = await pretendBodyTv(folder)
  const [a, b] = [0, 1].map(i => helloThen(bot.person(i, 2)))
  const camera = newCamera({ count: 2, age: 240 })
  let draws = 0, frameBytes = 0
  const results = [new Set(), new Set()]
  const onStep = (numbers, tick, round) => {
    page.paint(room, numbers)
    draws = Math.max(draws, page.draws)
    frameBytes = Math.max(frameBytes, Buffer.byteLength(round.frame(tick - 1).json))
    if (numbers[0] === 2) numbers[4][5].forEach((row, i) => results[i].add(row[2]))
  }
  openCamera(room)
  playBodyRound(room, { a, b, camera, onStep })
  const { result } = playBodyRound(room, { a, b: now => now.ms >= 24000 ? null : b(now), camera, onStep })
  assert.ok(result.each[0] >= 7, JSON.stringify(result))
  assert.ok(result.each[1] > 0 && result.each[1] < result.each[0])
  assert.equal(result.score, result.each[0] + result.each[1])
  assert.ok(results[0].has(BONK) && results[1].has(SINK))
  assert.ok(page.sounds.includes('bonk') && page.sounds.includes('splash') && page.sounds.includes('gold'))
  assert.ok(draws < 1500, draws)
  assert.ok(frameBytes < 1024, frameBytes)
  t.diagnostic(`Peak: ${draws} drawing calls, ${frameBytes} frame bytes, ${JSON.stringify(result.each)} shapes`)
})

test('a standing star fits with both feet down, but a missing foot is an unjudged look', () => {
  const { round, tick } = game(1, () => 0.99)
  while (round.index < 6) {
    const next = round.next
    for (let at = next - 800; at < next; at += 100) tick(at, look(at - 200, SHAPES[1]))
    tick(next, look(next - 200, SHAPES[1]))
  }
  const [item] = showWall(round)[5]
  assert.equal(item[0], 7)
  tick(round.arrival + 120, look(round.arrival - 100, SHAPES[7], { sits: true }))
  assert.equal(round.lanes[0].mask, 3)
  tick(round.arrival + 220, look(round.arrival + 10, [...SHAPES[7].slice(0, 3), 0]))
  assert.equal(round.lanes[0].mask, 3, 'straight feet do not light up the star legs')
  tick(round.arrival + 240, look(round.arrival + 30, SHAPES[7]))
  tick(round.arrival + 950, absent(round.arrival + 750))
  assert.equal(round.lanes[0].outcome, PERFECT)
})
