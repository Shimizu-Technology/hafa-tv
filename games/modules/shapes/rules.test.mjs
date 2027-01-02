import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { openCamera, helloThen, newCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import { BONK, PENDING, PERFECT, SHAPES, SINK, THROUGH, measure, playWall, showWall, startRound, frame, late, step, world } from './rules.mjs'
import { TALL, jointsOf } from './look/body.js'
import { STAR, STRONG_ARMS, missing, partsOf } from './look/shapes.js'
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

// Photos during the preview establish that the person has been there long enough to see the shape.
function preview(run, ...poses) {
  const { arrival } = run.round
  for (let offset = -2500; offset <= -550; offset += 325) {
    run.tick(arrival + offset, ...poses.map(p => p ? look(arrival + offset - 100, p) : absent(arrival + offset)))
  }
}

test('a perfect fit lands at contact or as soon as a late picture arrives, including both edges', () => {
  for (const offset of [-500, 0, 450]) {
    const run = game()
    const { tick, arrival, outcome, round } = run
    preview(run, [0, 0, 0, 0])
    const seen = arrival + offset
    for (let time = arrival - 350; time < seen; time += 300) tick(time + 60, look(time, [0, 0, 0, 0]))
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
    const run = game()
    const { tick, arrival, outcome, round } = run
    preview(run, wrong)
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
    const next = game(2)
    preview(next, wrong, wrong)
    next.tick(next.arrival - 10, look(next.arrival - 200, wrong), look(next.arrival - 200, wrong))
    next.tick(next.arrival + 850, post(next.arrival + 245), look(next.arrival + 600, wrong))
    next.tick(next.arrival + 1100, absent(next.arrival + 850), look(next.arrival + 850, wrong))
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

test('whoever leans early and holds it keeps all of it, also when the hips tilt along', () => {
  for (const way of [-1, 1]) for (const ms of [33, 66]) {
    const run = game(1, () => (way < 0 ? 0 : 0.99)), tilt = 8 * way
    let at = 50
    for (; run.round.index < 3; at += ms) run.tick(at, look(at, SHAPES[1]))
    const id = run.round.shape
    assert.equal(id, way < 0 ? 4 : 5)
    for (; at < run.round.arrival + 600 && run.outcome() === PENDING; at += ms) {
      const leans = look(at, [SHAPES[id][0], SHAPES[id][1], 16 * way, 0]) // Not quite as far as the wall shows.
      const turn = Math.tan(tilt * Math.PI / 180) * 23
      leans.points[7][1] -= turn
      leans.points[8][1] += turn
      run.tick(at, leans)
    }
    assert.equal(run.outcome(), PERFECT, `${way} ${ms}`)
  }
})

test('after a miss the wall keeps the best of what they did, so the star that was missing is the one that is shown, and the log has it for each wall', () => {
  const [UP, WIDE, LEFT] = [SHAPES[0], SHAPES[1], [0, 78, 0, 0]]
  const run = game(1)
  run.round.lanes[0].id = run.round.shape = 1 // Arms wide.
  preview(run, LEFT)
  const { arrival } = run
  for (let at = arrival - 400; at <= arrival + 400; at += 100) run.tick(at, look(at - 50, LEFT))
  for (let at = arrival + 500; at <= arrival + 700; at += 100) run.tick(at, look(at - 20, [78, 78, 0, 0])) // They have given up by then.
  const [lane] = run.round.lanes
  assert.deepEqual([lane.outcome, lane.mask, missing(1, lane.mask)], [BONK, 1, 'Right arm'])
  assert.deepEqual(run.round.log, [[[1, BONK, 2, null]]])
  const fits = game(1)
  fits.round.lanes[0].id = fits.round.shape = 1
  for (let at = arrival - 2500; at <= arrival + 100; at += 50) fits.tick(at, look(at, at < arrival - 600 ? UP : WIDE))
  assert.deepEqual(fits.round.log, [[[1, PERFECT, 0, -600]]])
  for (const [id, mask, says] of [[0, 0, 'Both arms'], [0, 2, 'Left arm'], [4, 3, 'Lean more'], [7, 3, null]]) assert.equal(missing(id, mask), says)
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

test('the correct arms without a lean do not pass jittery hips, but a ten degree lean fits', () => {
  for (const camera of [-8, 0, 8]) for (const way of [-1, 1]) for (const degrees of [0, 10]) {
    const run = game(1, () => way < 0 ? 0 : 0.99)
    while (run.round.index < 3) run.tick(run.round.next, absent(run.round.next))
    const { arrival } = run.round
    const arms = way < 0 ? [-18, 78] : [78, -18]
    assert.equal(run.round.lanes[0].id, way < 0 ? 4 : 5)
    for (let offset = -4250, n = 0; offset < 900; offset += 67, n++) {
      const seen = arrival + offset - 150
      const photo = look(seen, [...arms, way * degrees, 0], { scale: 0.25 })
      const jitter = (n % 2 ? -1 : 1) * 2.1
      photo.points[7][1] += jitter
      photo.points[8][1] -= jitter
      const c = Math.cos(radians(camera)), s = Math.sin(radians(camera))
      photo.points = photo.points.map(([x, y]) => [x * c - y * s, y * c + x * s])
      run.tick(arrival + offset, photo)
    }
    assert.equal(run.outcome() >= THROUGH, degrees > 0, `${camera}° roll, ${way * degrees}° lean`)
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

test('ten seeded walls get quicker, are the same for both, and have a star only when everybody there stands', () => {
  const seen = new Set()
  let stars = 0
  for (let seed = 1; seed <= 40; seed++) {
    const walls = schedule(seed, [{}, {}])
    assert.deepEqual(walls, schedule(seed, [{}, {}]))
    assert.equal(walls.length, 10)
    assert.ok(walls.slice(0, 2).flat().every(id => id < 2))
    assert.ok(walls.every(([a, b], i) => a === b && (i === 0 || a !== walls[i - 1][0])), JSON.stringify(walls))
    assert.ok(walls.some(([a]) => a === STAR), 'everybody who stands gets a star in each round')
    stars += walls.filter(([a]) => a === STAR).length
    seen.add(JSON.stringify(walls))
    for (const who of [[{}, { seatedLegs: true }], [{ sits: true }, {}], [{ sits: true }, 'gone']]) {
      const one = schedule(seed, who)
      assert.ok(one.every(([a, b]) => a === b && a !== STAR))
    }
    assert.ok(schedule(seed, [{}, 'gone']).some(([a]) => a === STAR), 'somebody who has left keeps nobody from it')
  }
  assert.ok(seen.size > 15)
  assert.ok(stars >= 40 && stars <= 120, stars)

  const { round, tick } = game(1, () => 0.99)
  const arrivals = [round.arrival]
  do {
    tick(round.next, absent(round.next))
    arrivals.push(round.arrival)
  } while (round.index < 9)
  const gaps = arrivals.slice(1).map((at, i) => at - arrivals[i])
  assert.ok(gaps.slice(1).every((gap, i) => i === 5 || gap < gaps[i]))
  assert.equal(gaps[6], 7000, 'the switch wall gives extra preview time')
  assert.ok(round.next >= 60000 && round.next <= 80000)
})

test('a mirrored pose is another pose: with the same wall before both, only the right side counts', () => {
  const run = game(2)
  const { round, tick } = run
  tick(round.next, absent(round.next), absent(round.next))
  tick(round.next, absent(round.next), absent(round.next))
  assert.deepEqual(round.lanes.map(({ id }) => id), [2, 2])
  preview(run, [0, 0, 0, 0], [0, 0, 0, 0])
  for (const offset of [-200, 260, 700]) {
    const at = round.arrival + offset
    tick(at, look(at - 200, SHAPES[2]), look(at - 200, SHAPES[3]))
    if (offset === 260) assert.deepEqual(round.lanes.map(({ mask }) => mask), [3, 0])
  }
  assert.deepEqual(round.lanes.map(({ outcome }) => outcome), [PERFECT, BONK])
})

test('whoever fills the hole as it is cut has every star, and nobody has one that the rules do not count', () => {
  const down = ([x, y]) => [x * 100, -y * 100]
  SHAPES.forEach((shape, id) => {
    const at = jointsOf(shape, { strong: id === STRONG_ARMS })
    const points = [at.head, at.left[0], at.right[0], at.left[1], at.right[1], at.left[2], at.right[2], [-TALL.hips, TALL.hip], [TALL.hips, TALL.hip],
      ...at.legs.map(([hip, foot]) => hip.map((n, k) => (n + foot[k]) / 2)), ...at.legs.map(([, foot]) => foot)].map(down)
    const parts = partsOf(id), all = parts.reduce((bits, { bit }) => bits | bit, 0)
    assert.deepEqual(measure(points, id), { mask: all, grade: PERFECT }, `shape ${id}`)
    for (const { bit, joints } of parts) {
      const wrong = points.slice()
      if (joints.includes(0)) { const [x] = points[0]; for (const k of [0, 1, 2, 3, 4, 5, 6]) wrong[k] = [points[k][0] - x, points[k][1]] } // Upright.
      for (const k of joints) if (k > 10) wrong[k] = [0, points[k][1]]; else if (k) wrong[k] = [points[k - 4][0], points[k - 4][1] + (shape[k - 5] > 45 ? -90 : 90)]
      assert.equal(measure(wrong, id).mask & bit, 0, `shape ${id}, part ${bit}`)
    }
  })
})

// Everybody reacts to the wall they see, and that is `delay` ms older than the rules' own.
function verdicts(delay, { told = delay, seed, blind = () => false } = {}) {
  const random = mulberry32(seed), people = [0, 1].map(who => mulberry32(seed * 10 + who)), step = 1000 / 30
  const state = { kind: 'play', round: startRound(2) }, { round } = state, seen = [], all = []
  const ways = [0, 1].map(() => ({ wall: -1 }))
  for (let n = 1; n * step < 69000; n++) {
    const at = n * step, then = at - 150 // Two looks at once and a picture that's 150 ms old, as a camera has it.
    const glass = seen.findLast(one => one.at <= then - delay)
    const places = ways.map((way, i) => {
      if (glass && glass.wall !== way.wall) {
        const r = people[i]()
        // Most get there in time, some only just, and some do something else.
        Object.assign(way, { wall: glass.wall, id: r < 0.2 ? null : glass.id, at: glass.arrival - (r < 0.5 ? 2400 : 900 - 1500 * people[i]()), off: (people[i]() - 0.5) * 50 })
      } else if (glass && way.id !== null && way.id !== glass.id && glass.at >= glass.arrival - 3500 + 500) way.id = glass.id
      const isIn = glass && way.id !== null && glass.at >= way.at
      const [a, b, lean, spread] = SHAPES[isIn ? way.id : 1]
      return look(then, isIn ? [a + way.off, b + way.off, lean, spread] : [60, 60, 0, 0], way.id === STRONG_ARMS && isIn ? { error: -30 } : {})
    })
    late(state, told, blind(at))
    playWall(round, places, { at, random })
    seen.push({ at, wall: round.index, id: round.shape, arrival: round.arrival })
    all[round.index] = round.lanes.map(({ outcome }) => outcome)
  }
  return all
}

test('with a video 0, 150 or 300 ms behind, the same people get the same verdicts', t => {
  const count = {}
  let others = 0
  for (let seed = 1; seed <= 12; seed++) {
    const [now, ...later] = [0, 150, 300].map(delay => verdicts(delay, { seed }))
    for (const one of later) assert.deepEqual(one, now, `seed ${seed}`)
    for (const how of now.flat()) count[how] = (count[how] ?? 0) + 1
    others += verdicts(300, { seed, told: 0 }).flat().filter((how, i) => how !== now.flat()[i]).length
  }
  t.diagnostic(`${JSON.stringify(count)}, and ${others} others when the rules aren't told`)
  assert.ok(count[PERFECT] > 30 && count[THROUGH] > 15 && count[BONK] > 30, 'there is some of everything')
  assert.ok(others > 10, 'this test can tell the difference')
})

test('nobody is bonked by a wall that stood still on the TV, and whoever fits is through all the same', () => {
  const all = verdicts(200, { seed: 3, blind: () => true }).flat()
  assert.ok(all.includes(PERFECT) && all.includes(SINK) && !all.includes(BONK))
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

test('whoever plays alone sees their own best of this evening at the end, and two people do not', async () => {
  const pose = bot.person(0, 1), plays = helloThen(pose), stands = helloThen(() => ({}))
  const t = await startTable({ folder, players: 1 }), owns = [], scores = []
  openCamera(t)
  const camera = newCamera({ count: 1 })
  for (const a of [stands, plays, stands]) {
    playBodyRound(t, { a: plays, camera }) // The hello, and later the rest: both arms up for another one.
    scores.push(playBodyRound(t, { a, camera }).result.score)
    assert.equal(t.state().step, 'rest')
    owns.push(t.tv().own)
  }
  assert.ok(scores[1] > scores[0] && scores[1] > scores[2], scores.join())
  assert.deepEqual(owns, [null, { best: scores[1], isBest: true }, { best: scores[1], isBest: false }])
  const two = await startTable({ folder, players: 2, options: { people: 'two' } })
  openCamera(two)
  while (two.state().step !== 'rest') playBodyRound(two, { a: helloThen(bot.person(0, 2)), b: helloThen(bot.person(1, 2)) })
  assert.equal('own' in two.tv(), false)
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

test('a star can swap if someone sits early or count their arms if they sit at contact', () => {
  for (const early of [true, false]) {
    const { round, tick } = openStar()
    const arrival = round.arrival
    const sitsAt = arrival - (early ? 4200 : 420)
    for (let at = round.opened + 67; at < arrival + 800; at += 67) {
      tick(at, look(at - 170, [-36, -36, 0, 0], { seatedLegs: at - 170 >= sitsAt }))
    }
    if (early) {
      assert.notEqual(round.lanes[0].id, 7)
    } else {
      assert.equal(round.lanes[0].id, 7)
      assert.equal(round.lanes[0].outcome, THROUGH)
    }
  }
})

test('a wide standing star stays a star through contact, even if both feet leave the picture', () => {
  for (const spread of [22, 30, 36, 50, 65]) for (const crop of [false, true]) {
    const { round, tick } = openStar()
    for (let at = round.opened + 67; at <= round.arrival + 850; at += 67) {
      const seen = at - 200
      const photo = look(seen, [-36, -36, 0, spread], { scale: 0.4 })
      if (crop && seen >= round.arrival - 2500) photo.points[11] = photo.points[12] = null
      tick(at, photo)
    }
    assert.equal(round.lanes[0].id, 7, `${spread}°`)
    assert.equal(round.lanes[0].outcome, crop ? THROUGH : PERFECT, `${spread}°, cropped ${crop}`)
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
  assert.equal(round.arrival - round.at, 3500)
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
    assert.equal(round.stars, 0)
  }
})

test('a new arrival just before contact sinks, while the other lane can clear', () => {
  const run = game(2)
  preview(run, [0, 0, 0, 0], null)
  for (let offset = -400; offset < 800; offset += 67) {
    run.tick(run.arrival + offset, look(run.arrival + offset - 220, [-90, -90, 0, 0]), look(run.arrival + offset - 220, [0, 0, 0, 0]))
  }
  assert.deepEqual(run.round.lanes.map(lane => lane.outcome), [PERFECT, SINK])
})

test('a whole-room camera or player pause backs up the wall and gives everybody time to fit', () => {
  for (const interruption of ['camera', 'person', 'cached photo']) for (const before of [1000, 1500]) {
    const random = () => 0
    const room = world({ step: 'play', people: 1, camera: 'p1', thumb: null, options: {} }, { seats: [], random })
    const camera = newCamera({ age: 220 })
    const feed = how => step(room, how === undefined ? {} : { p1: { more: camera(how), moreMs: 0 } }, random)
    for (let n = 0; n < 300 && (room.round.index < 0 || room.round.arrival - room.clock * 1000 / 30 > before); n++) feed({})
    const arrival = room.round.arrival
    const time = frame(room)[1][2]
    const cached = camera({})
    for (let i = 0; i < 100; i++) {
      if (interruption === 'cached photo' && i < 25) {
        step(room, { p1: { more: cached, moreMs: (i + 1) * 1000 / 30 } }, random)
      } else feed(interruption === 'person' ? null : undefined)
    }
    assert.equal(room.still, true)
    assert.equal(room.round.lanes[0].outcome, PENDING)
    for (let n = 0; n < 90 && room.still; n++) feed({})
    assert.equal(room.still, false)
    assert.ok(room.round.arrival > arrival)
    assert.ok(frame(room)[1][2] > time)
    assert.ok(room.round.arrival - room.round.at >= 2150)
    for (let i = 0; i < 36; i++) feed({})
    for (let n = 0; n < 150 && room.round.lanes[0].outcome === PENDING && room.end === null; n++) feed({ left: 'up', right: 'up' })
    assert.equal(room.round.lanes[0].outcome, PERFECT)
  }
})

test('hands at chest height and strong arms with elbows tucked fail', () => {
  const chest = look(0, [65, 65, 0, 0]).points
  assert.equal(measure(chest, 0).grade, BONK)
  const tucked = look(0, [-55, -55, 0, 0]).points
  tucked[3] = [tucked[1][0], tucked[1][1] + 22]
  tucked[4] = [tucked[2][0], tucked[2][1] + 22]
  assert.equal(measure(tucked, 6).grade, BONK)
})

test('switching discards the old pose and its score', () => {
  const run = game()
  while (run.round.index < 7) run.tick(run.round.next, absent(run.round.next))
  const lane = run.round.lanes[0]
  lane.best = PERFECT
  lane.mask = 7
  const at = run.round.swap
  run.tick(at, look(at - 200, SHAPES[lane.id]))
  assert.notEqual(lane.best, PERFECT)
  assert.notEqual(lane.mask, 7)
})

test('a held perfect pose survives a 0.7 to 1 second camera dropout just before contact', () => {
  for (const silence of [700, 800, 1000]) for (const before of [2200, 1400, 1000, 700, 400]) {
    const random = () => 0
    const state = world({ step: 'play', people: 1, camera: 'p1', thumb: null, options: {} }, { seats: [], random })
    const camera = newCamera({ age: 220 })
    const held = camera({ left: 'up', right: 'up' })
    const feed = (moreMs = 0) => step(state, { p1: { more: held, moreMs } }, random)
    for (let n = 0; n < 300 && (state.round.index < 0 || state.round.arrival - state.round.at > before); n++) feed()
    const arrival = state.round.arrival
    for (let age = 1000 / 30; age <= silence + 0.01; age += 1000 / 30) feed(Math.round(age))
    for (let n = 0; n < 100 && state.round.lanes[0].outcome === PENDING; n++) feed()
    assert.equal(state.round.arrival, arrival, 'this dropout is short enough that the wall never restarts')
    assert.equal(state.round.lanes[0].outcome, PERFECT, `${silence} ms silence from ${before} ms before contact`)
  }
})

test('a player who runs in late can still earn either kind of fit', () => {
  for (const grade of [PERFECT, THROUGH]) {
    const run = game(2)
    preview(run, [0, 0, 0, 0], null)
    const angles = grade === PERFECT ? [-90, -90, 0, 0] : [-120, -120, 0, 0]
    for (let offset = -450; offset < 900; offset += 67) {
      run.tick(run.arrival + offset,
        look(run.arrival + offset - 220, [-90, -90, 0, 0]),
        look(run.arrival + offset - 220, offset < 100 ? [0, 0, 0, 0] : angles))
    }
    assert.deepEqual(run.round.lanes.map(lane => lane.outcome), [PERFECT, grade])
  }
})

test('a quick fifteen-degree lean has time to register when it starts 300 ms before contact', () => {
  const run = game()
  while (run.round.index < 3) run.tick(run.round.next, absent(run.round.next))
  const { arrival, opened } = run.round
  assert.equal(run.round.lanes[0].id, 4)
  for (let at = opened + 67; at <= arrival + 900; at += 67) {
    const seen = at - 220
    const fraction = Math.max(0, Math.min(1, (seen - (arrival - 300)) / 300))
    run.tick(at, look(seen, [-18, 78, -15 * fraction, 0]))
  }
  assert.equal(run.outcome(), THROUGH)
})

test('the wall resumes from its frozen position after a short visible pause, even before the switch', () => {
  for (const index of [0, 7]) {
    const run = game()
    const { round, tick } = run
    while (round.index < index) tick(round.next, absent(round.next))
    const heldAt = index === 7 ? round.swap - 100 : round.opened + 2400
    tick(heldAt, look(heldAt - 220, [0, 0, 0, 0]))
    const held = round.approach
    const oldArrival = round.arrival
    tick(heldAt + 50, absent(heldAt - 220))
    tick(heldAt + 900, look(heldAt + 680, [0, 0, 0, 0]))
    assert.equal(round.approach, held)
    assert.ok(round.arrival >= oldArrival + 900)
    tick(heldAt + 1000, look(heldAt + 780, [0, 0, 0, 0]))
    assert.ok(Math.abs(round.approach - held) <= 4, 'the wall is still near its previous position')
    if (index === 7) {
      assert.ok(round.swap >= heldAt + 1150)
      assert.equal(round.arrival - round.swap, 3500)
    }
  }
})

test('a near-contact restart glides back before starting its next approach', () => {
  const { round, tick, arrival } = game()
  const at = arrival - 200
  tick(at, look(at - 220, [0, 0, 0, 0]))
  const held = round.approach
  tick(at + 50, absent(at - 220))
  const resume = at + 900
  tick(resume, look(resume - 220, [0, 0, 0, 0]))
  assert.equal(round.approach, held)
  tick(resume + 160, look(resume - 60, [0, 0, 0, 0]))
  const halfway = round.approach
  tick(resume + 320, look(resume + 100, [0, 0, 0, 0]))
  assert.ok(round.approach < halfway && halfway < held)
})

test('a star remains offered when each projected thigh is over half a torso', () => {
  const { round, tick } = openStar()
  for (let at = round.opened + 67; at < round.arrival + 850; at += 67) {
    const photo = look(at - 200, [-36, -36, 0, 0])
    for (const [i, side] of [-1, 1].entries()) {
      const [x, y] = photo.points[7 + i]
      photo.points[9 + i] = [x + side * 40, y + 42]
      photo.points[11 + i] = [x + side * 92, y + 87]
    }
    tick(at, photo)
  }
  assert.equal(round.lanes[0].id, 7)
  assert.equal(round.lanes[0].outcome, PERFECT)
})

test('repeated pauses cannot extend the scheduled deck beyond the shared 90-second limit', () => {
  const { round, tick } = game()
  const visible = at => look(at - 220, [-90, -90, 0, 0])
  tick(200, visible(200))
  for (let paused = 200; paused < 29000; paused += 900) {
    tick(paused + 50, absent(paused - 220))
    tick(paused + 900, visible(paused + 900))
    assert.ok(round.extension <= 22200)
  }
  for (let at = 29067; at <= 90000; at += 67) tick(at, visible(at))
  assert.equal(round.index, 9)
  assert.equal(round.next, 90000)
})
