import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { openCamera, helloThen, newCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import { BONK, PENDING, PERFECT, SHAPES, SINK, THROUGH, measure, playWall, showWall, startRound } from './rules.mjs'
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

test('a perfect fit lands at contact or as soon as a late picture arrives, including both edges', () => {
  for (const offset of [-500, 0, 450]) {
    const { tick, arrival, outcome, round } = game()
    const seen = arrival + offset
    const picture = look(seen, [-90, -90, 0, 0])
    tick(seen + 350, picture)
    if (offset < 0) {
      assert.equal(outcome(), PENDING)
      tick(arrival, picture)
    }
    assert.equal(outcome(), PERFECT)
    assert.deepEqual(round.each, [1, 0])
    tick(arrival + 1000, picture)
    assert.deepEqual(round.each, [1, 0], 'a resent look cannot score twice')
  }
})

test('the first fresh picture after the window settles both an ordinary fit and a bonk', () => {
  const wrong = [0, 0, 0, 0]
  for (const intended of [BONK, THROUGH]) {
    const { tick, arrival, outcome, round } = game()
    tick(arrival - 300, look(arrival - 501, [-90, -90, 0, 0]))
    tick(arrival + 200, look(arrival + 1, intended === BONK ? wrong : [-120, -120, 0, 0]))
    assert.equal(outcome(), PENDING)
    tick(arrival + 700, look(arrival + 451, [-90, -90, 0, 0]))
    assert.equal(outcome(), intended)
    assert.equal(round.lanes[0].resolved, arrival + 700)
  }
})

test('a miss needs a usable look at or after contact, and an absent lane stays hidden', () => {
  const wrong = [0, 0, 0, 0]
  for (const post of [
    at => absent(at),
    at => ({ ...look(at, wrong), sign: 4 }),
    at => { const sample = look(at, wrong); sample.points[5] = null; return sample },
    at => look(at + 451, wrong),
  ]) {
    const next = game()
    next.tick(next.arrival - 10, look(next.arrival - 200, wrong))
    next.tick(next.arrival + 850, post(next.arrival + 45))
    next.tick(next.arrival + 1100, absent(next.arrival + 850))
    assert.equal(next.outcome(), SINK)
    assert.deepEqual(next.round.each, [0, 0])
  }
  const empty = game()
  empty.tick(empty.arrival + 1100, absent(empty.arrival))
  assert.equal(empty.outcome(), SINK)
  assert.equal(showWall(empty.round)[5][0][8], 0)
})

test('a small outline lights up the left and right arms independently', () => {
  for (const [angles, mask] of [[[-72, 40], 1], [[40, -72], 2]]) {
    const { tick, arrival, round } = game()
    tick(arrival - 800, look(arrival - 1000, [...angles, 0, 0], { scale: 0.45, x: 130, sits: true }))
    assert.equal(round.lanes[0].mask, mask)
  }
})

test('hands together, hands on the head and straight-up arms all fit', () => {
  const body = look(0, [-90, -90, 0, 0], { scale: 0.55, sits: true }).points
  assert.equal(measure(body, 0).grade, PERFECT)
  for (const y of [body[0][1] - 12, body[0][1] + 1]) {
    const joined = body.slice()
    joined[5] = joined[6] = [0, y]
    assert.ok(measure(joined, 0).grade >= THROUGH)
    joined[6] = [85, body[2][1]]
    assert.ok(measure(joined, 2).grade >= THROUGH, 'the raised arm in the mixed pose uses the same rule')
  }
})

test('the correct arms without a lean do not fit, even with a tilted camera', () => {
  for (const tilt of [-8, 0, 8]) {
    const rotate = points => points.map(([x, y]) =>
      [x * Math.cos(radians(tilt)) - y * Math.sin(radians(tilt)), y * Math.cos(radians(tilt)) + x * Math.sin(radians(tilt))])
    assert.equal(measure(rotate(look(0, [-18, 78, 0, 0]).points), 4).mask, 3)
    assert.equal(measure(rotate(look(0, [-18, 78, 0, 0]).points), 4).grade, BONK)
    assert.ok(measure(rotate(look(0, [-18, 78, -21, 0]).points), 4).grade >= THROUGH)
    assert.ok(measure(rotate(look(0, [78, -18, 21, 0]).points), 5).grade >= THROUGH)
  }
})

function schedule(seed, how, steps = 67000) {
  const random = mulberry32(seed)
  const round = startRound(how.length)
  const walls = []
  for (let at = 0; at < steps; at += 100) {
    const seen = at - 200
    playWall(round, how.map(mode => mode === 'gone' ? absent(seen) : look(seen, SHAPES[1], mode)), { at, random })
    walls[round.index] = round.lanes.map(({ id }) => id)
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
  tick(round.arrival + 700, look(round.arrival + 500, SHAPES[2]), look(round.arrival + 500, SHAPES[2]))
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
  const { result } = playBodyRound(room, { a, b: now => now.ms >= 26800 ? null : b(now), camera, onStep })
  assert.ok(result.each[0] >= 7, JSON.stringify(result))
  assert.ok(result.each[1] > 0 && result.each[1] < result.each[0])
  assert.equal(result.score, result.each[0] + result.each[1])
  assert.ok(results[0].has(BONK) && results[1].has(SINK))
  assert.ok(page.sounds.includes('bonk') && page.sounds.includes('splash') && page.sounds.includes('gold'))
  assert.ok(draws < 1500, draws)
  assert.ok(frameBytes < 1024, frameBytes)
  t.diagnostic(`Peak: ${draws} drawing calls, ${frameBytes} frame bytes, ${JSON.stringify(result.each)} shapes`)
})

function openStar() {
  const playing = game(1, () => 0.99)
  const { round, tick } = playing
  while (round.index < 6) {
    const next = round.next
    for (let at = next - 800; at < next; at += 100) tick(at, look(at - 200, [0, 0, 0, 0]))
    tick(next, look(next - 200, [0, 0, 0, 0]))
  }
  assert.equal(round.lanes[0].id, 7)
  return playing
}

test('a star can swap after a player sits down early, or sink if they sit at contact', () => {
  for (const early of [true, false]) {
    const { round, tick } = openStar()
    const at = early ? round.arrival - 2000 : round.arrival - 320
    for (let i = 0; i < 12; i++) {
      const capture = at - 200 + i * 50
      tick(at + i * 50, look(capture, [-36, -36, 0, 0], { seatedLegs: true }))
    }
    if (early) {
      assert.notEqual(round.lanes[0].id, 7)
      assert.equal(showWall(round)[5][0][9], 1)
    } else assert.equal(round.lanes[0].outcome, SINK)
  }
})

test('only feet apart make a star Perfect and missing feet can still give an upper-body fit', () => {
  const missing = look(0, [-36, -36, 0, 0], { sits: true }).points
  const straight = look(0, [-36, -36, 0, 0]).points
  assert.deepEqual(measure(missing, 7), { mask: 3, grade: THROUGH })
  assert.deepEqual(measure(straight, 7), { mask: 3, grade: THROUGH })
  assert.deepEqual(measure(look(0, [-36, -36, 0, 22]).points, 7), { mask: 7, grade: PERFECT })
})

test('the second-half switch warns before contact and never replaces a shape inside its scoring window', () => {
  const { round, tick } = game()
  while (round.index < 7) tick(round.next, absent(round.next))
  const before = round.lanes[0].id
  tick(round.swap - 1, absent(round.swap - 10))
  assert.equal(round.lanes[0].id, before)
  tick(round.swap, absent(round.swap - 10))
  assert.notEqual(round.lanes[0].id, before)
  assert.ok(round.arrival - round.at > 2000)
  assert.equal(showWall(round)[5][0][9], 1)
  const changed = round.lanes[0].id
  tick(round.arrival - 600, absent(round.arrival - 800))
  assert.equal(round.lanes[0].id, changed)
  assert.equal(showWall(round)[5][0][9], 0)
})

test('a short shin, bent knees or one straight glimpse cannot unlock a star', () => {
  for (const change of [
    points => { points[11][1] -= 58; points[12][1] -= 58 },
    points => { points[11][0] -= 92; points[12][0] += 92 },
    (points, n) => { if (n % 10 !== 8) points[11] = null },
  ]) {
    const { round, tick } = game(1, () => 0.99)
    for (let n = 1; n * 67 < 67000; n++) {
      const at = n * 67
      const picture = look(at - 200, [0, 0, 0, 0])
      change(picture.points, n)
      tick(at, picture)
    }
    assert.equal(round.stars[0], 0)
  }
})
