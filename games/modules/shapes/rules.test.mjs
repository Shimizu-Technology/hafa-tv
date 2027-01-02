import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { openCamera, helloThen, newCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import { BONK, PENDING, PERFECT, SHAPES, SINK, THROUGH, measure, playWall, showWall, startRound, frame, late, step, world } from './rules.mjs'
import { TALL, jointsOf } from './look/body.js'
import { NONE, STAR, STRONG_ARMS, flipOf, missing, movesOf, othersOf, partsOf } from './look/shapes.js'
import { DURATIONS, ENOUGH, FOLLOW, KINDER, LEVELS, NEW, ON_TIME, REACTION, SHOWN, TWISTS } from './tuning.mjs'
import { levelOf, progressOf } from './levels.mjs'
import { measureRounds, playRound } from '../../test-shape-people.mjs'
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

// Its first wall wants both arms up.
function game(people = 1, { id = 0, ...options } = {}) {
  const round = startRound(people, options)
  const tick = (at, ...places) => playWall(round, places, { at })
  tick(0, ...Array.from({ length: people }, () => absent(0)))
  plain(round, id)
  return { round, tick, arrival: round.arrival, outcome: () => round.lanes[0].outcome }
}

// A wall that has this shape from the beginning, and keeps it.
function plain(round, id) {
  round.shape = id
  for (const lane of round.lanes) Object.assign(lane, { id, turns: [] })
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
    if (offset > 0) tick(seen + 450, look(seen + 60, [-90, -90, 0, 0])) // It waits for something better until then.
    if (offset < 0) {
      assert.equal(outcome(), PENDING)
      tick(arrival, picture)
    }
    assert.equal(outcome(), offset > ON_TIME ? THROUGH : PERFECT, 'Perfect is in time too')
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
    const run = game(), tilt = 8 * way
    let at = 50
    for (; run.round.index < 3; at += ms) run.tick(at, look(at, SHAPES[1]))
    const id = way < 0 ? 4 : 5
    plain(run.round, id)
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
  assert.deepEqual(run.round.log, [[[1, BONK, 2, null, 0]]])
  const fits = game(1)
  fits.round.lanes[0].id = fits.round.shape = 1
  for (let at = arrival - 2500; at <= arrival + 100; at += 50) fits.tick(at, look(at, at < arrival - 600 ? UP : WIDE))
  assert.deepEqual(fits.round.log, [[[1, PERFECT, 0, -600, 0]]])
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
    const run = game()
    while (run.round.index < 3) run.tick(run.round.next, absent(run.round.next))
    const { arrival } = run.round
    const arms = way < 0 ? [-18, 78] : [78, -18]
    plain(run.round, way < 0 ? 4 : 5)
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

function schedule(level, how) {
  const round = startRound(how.length, { level })
  const walls = []
  for (let at = 0; round.index < 9 || at < round.next; at += 100) {
    const seen = at - 200
    playWall(round, how.map(mode => mode === 'gone' ? absent(seen) : look(seen, SHAPES[1], mode)), { at })
    walls[round.index] = round.lanes.map(({ id, turns }) => turns.at(-1)?.id ?? id)
  }
  return walls
}

test('a level has the same walls every time and for both, no two alike in a row, and a star only when everybody there stands', () => {
  const seen = new Set()
  let stars = 0
  for (let level = 1; level <= LEVELS.length + 6; level++) {
    const walls = schedule(level, [{}, {}])
    assert.deepEqual(walls, schedule(level, [{}, {}]))
    assert.equal(walls.length, 10)
    assert.ok(walls.every(([a, b], i) => a === b && (i === 0 || a !== walls[i - 1][0])), JSON.stringify(walls))
    stars += walls.filter(([a]) => a === STAR).length
    seen.add(JSON.stringify(walls))
    for (const who of [[{}, { seatedLegs: true }], [{ sits: true }, {}], [{ sits: true }, 'gone']]) {
      const one = schedule(level, who)
      assert.ok(one.every(([a, b]) => a === b && a !== STAR))
      assert.deepEqual(one, schedule(level, who))
    }
    assert.equal(schedule(level, [{}, 'gone']).some(([a]) => a === STAR), walls.some(([a]) => a === STAR), 'somebody who has left keeps nobody from it')
  }
  assert.equal(seen.size, LEVELS.length + 6)
  assert.ok(stars >= LEVELS.length, stars)
  assert.equal(DURATIONS.length, 10)
  const all = DURATIONS.reduce((sum, ms) => sum + ms, 0)
  assert.ok(all >= 60000 && all <= 75000)
})

test('each level is a step: ten walls, one new thing at a time with more time for it, and less time than the one before', () => {
  const known = new Set('.')
  LEVELS.forEach(({ walls, time }, i) => {
    assert.match(walls, /^\.[.flmsg]{9}$/)
    assert.ok(i === 0 || time < LEVELS[i - 1].time)
    const fresh = [...new Set(walls)].filter(one => !known.has(one))
    assert.ok(fresh.length <= (i === 0 ? 2 : 1), `level ${i + 1}: ${fresh}`)
    const round = startRound(1, { level: i + 1 })
    for (let n = 0; n < 10; n++) {
      playWall(round, [absent(round.next)], { at: round.next })
      const isNew = fresh.includes(walls[n]) && walls.indexOf(walls[n]) === n
      if (walls[n] !== '.') assert.equal(round.lanes[0].turns.at(-1).lead, Math.round(TWISTS[walls[n]].lead * time * (isNew ? NEW : 1)), `level ${i + 1}, wall ${n + 1}`)
    }
    for (const one of fresh) known.add(one)
  })
  assert.equal(known.size, Object.keys(TWISTS).length)
  assert.notEqual(levelOf(13).walls, levelOf(14).walls)
  assert.deepEqual(levelOf(20), levelOf(20))
  assert.equal(levelOf(99).time, LEVELS.at(-1).time)
})

test('enough walls open the next level, a lost one is on again, and each of two counts from where they are themselves', () => {
  const won = (level, who, from = 1) => ({ level, isDone: true, who, from }), lost = (level, who, from = 1) => ({ level, isDone: false, who, from })
  const at = (results, up = ['a'], options = {}) => progressOf({ results, up, options })
  assert.deepEqual(at([]), { level: 1, losses: 0 })
  assert.deepEqual(at([won(1, ['a']), lost(2, ['a']), lost(2, ['a'])]), { level: 2, losses: 2 })
  assert.deepEqual(at([lost(1, ['a']), won(1, ['a'])]), { level: 2, losses: 0 })
  assert.equal(at([won(1, ['a']), won(2, ['a'])], ['b']).level, 1, 'a guest begins at the beginning')
  assert.equal(at([won(1, ['a']), won(2, ['a']), won(1, ['b'])], ['a', 'b']).level, 2, 'two play the lower one')
  assert.equal(at([won(1, ['a', 'b'])], ['b']).level, 2, 'and it opens for both')
  assert.equal(at([won(1), won(2)], []).level, 3, 'without names it goes on from the last round')
  assert.deepEqual(at([won(1, ['a']), won(2, ['a'])], ['a'], { level: 'level-7' }), { level: 7, losses: 0 })
  assert.equal(at([won(1, ['a']), won(7, ['a'], 7)], ['a'], { level: 'level-7' }).level, 8)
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
  const people = [0, 1].map(who => mulberry32(seed * 10 + who)), step = 1000 / 30
  const state = { kind: 'play', round: startRound(2, { level: 1 + seed % 9 }) }, { round } = state, seen = [], all = []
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
    playWall(round, places, { at })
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

test('a small seated player clears real camera frames level after level, and a lost level is on again', async () => {
  const t = await startTable({ folder, players: 1 })
  const pose = bot.person(0, 1)
  const a = helloThen(now => ({ ...pose(now), sits: true })), tired = helloThen(() => ({ sits: true }))
  const camera = newCamera({ age: 500, wide: 75, torso: 10 })
  const rounds = []
  openCamera(t)
  for (const who of [a, a, tired, a]) {
    playBodyRound(t, { a, camera }) // The hello, and later the rest: both arms up for another one.
    assert.equal(t.tv().pill, `Level ${t.tv().level}`)
    rounds.push(playBodyRound(t, { a: who, camera }).result)
    assert.deepEqual([t.tv().level, t.tv().enough, t.tv().result.isDone], [rounds.at(-1).level, ENOUGH, who === a])
  }
  assert.deepEqual(rounds.map(({ level }) => level), [1, 2, 3, 3])
  assert.ok([0, 1, 3].every(i => rounds[i].score >= 7))
  assert.match(t.tv().line, /Level 3 is done! Level 4 is open\.|What a run of perfect fits! Level 4 is open\./)
})

test('whoever plays alone sees their own best on this level at the end, and two people do not', async () => {
  const pose = bot.person(0, 1), plays = helloThen(now => (now.show?.[0] < 6 ? pose(now) : {})), stands = helloThen(() => ({}))
  const t = await startTable({ folder, players: 1 }), owns = [], scores = []
  openCamera(t)
  const camera = newCamera({ count: 1 })
  for (const a of [stands, plays, stands]) {
    playBodyRound(t, { a: helloThen(pose), camera }) // The hello, and later the rest: both arms up for another one.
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
  const playing = game()
  const { round, tick } = playing
  while (round.index < 6) {
    const next = round.next
    for (let at = next - 800; at < next; at += 100) tick(at, look(at - 200, [0, 0, 0, 0]))
    tick(next, look(next - 200, [0, 0, 0, 0]))
  }
  plain(round, STAR)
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

// A wall of this kind, with somebody there whose arms hang down.
function twist(kind = '', people = 1, nth = 0) {
  const [level, index] = LEVELS.flatMap(({ walls }, i) => [...walls].flatMap((one, n) => (n > 0 && TWISTS[one].kind === kind ? [[i + 1, n]] : [])))[nth]
  const run = game(people, { level }), { round, tick } = run, idle = at => round.players.map(() => look(at - 60, [60, 60, 0, 0]))
  while (round.index < index) for (const at of [round.next - 400, round.next]) tick(at, ...idle(at))
  run.goes = (to, each = () => {}) => { for (let at = Math.max(round.at + 33, round.opened + 33); at <= to; at += 33) { tick(at, ...idle(at)); each(at) } }
  return run
}

test('a wall turns as its kind says: with its time before it is there, never near the moment that counts, and a word for it', () => {
  const words = { late: 2, flip: 3, move: 4, switch: 1 }
  for (const kind of ['late', 'flip', 'move', 'switch', 'golden']) for (let nth = 0; nth < 7; nth++) {
    const { round, goes } = twist(kind, 1, nth), seen = []
    goes(round.arrival, at => {
      const [[id, , , ...rest]] = showWall(round)[5]
      if (seen.at(-1)?.id !== id) seen.push({ id, left: round.arrival - at, how: rest.at(-1) })
    })
    const [first, ...turns] = seen, shape = turns.at(-1).id
    assert.equal(shape, round.shape)
    assert.equal(first.id === NONE, kind === 'late' || kind === 'golden')
    if (kind === 'flip') assert.equal(shape, flipOf(first.id))
    if (kind === 'move') assert.ok(movesOf(first.id).includes(shape))
    if (kind === 'switch') assert.ok(othersOf(first.id).includes(shape))
    assert.deepEqual(turns.map(({ how }) => how), kind === 'golden' ? [words.late, words.switch] : [words[kind]])
    if (kind === 'golden') assert.ok(othersOf(turns[0].id).includes(shape))
    assert.ok(Math.abs(turns.at(-1).left - round.lanes[0].lead) < 40 && round.lanes[0].lead >= 450, JSON.stringify(seen))
    const now = round.at + 1200
    goes(Math.min(now, round.arrival))
    if (now < round.arrival) assert.equal(showWall(round)[5][0][9], 0)
  }
})

test('nobody hears what a shape will be before it comes, and the window asks for nothing', () => {
  const { round, tick } = twist('late')
  const at = round.opened + 1500
  tick(at, look(at, SHAPES[round.shape]))
  const row = showWall(round)[5][0]
  assert.deepEqual(row, [NONE, 0, PENDING, 0, 0, 0, 0, 0, 1, 0])
  assert.ok(!JSON.stringify(frameOf(round)).includes(`[${round.shape},`))
})
const frameOf = round => showWall(round)[5]

test('two misses in a row give that player more time and three Perfects less, the other one keeps theirs, and the shape is the same', () => {
  const leads = (times, each = [0, 0]) => {
    const { round, tick } = game(2)
    while (round.index < 3) {
      round.players.forEach((player, i) => { player.level = times[i] })
      round.each = each.slice()
      tick(round.next, absent(round.next), absent(round.next))
    }
    assert.equal(round.lanes[0].turns[0].id, round.lanes[1].turns[0].id)
    return round.lanes.map(({ turns }) => turns[0].lead)
  }
  const usual = TWISTS.f.lead * LEVELS[0].time * NEW, most = DURATIONS[3] - REACTION - SHOWN[0]
  assert.deepEqual(leads([0, 0]), [usual, usual].map(Math.round))
  assert.deepEqual(leads([-1, 0]), [usual * FOLLOW.less, usual].map(Math.round))
  assert.deepEqual(leads([0, 1]), [usual, Math.min(most, usual * FOLLOW.more)].map(Math.round))
  assert.deepEqual(leads([0, 0], [1 + FOLLOW.behind, 1]), [usual, Math.min(most, usual * FOLLOW.more)].map(Math.round), 'and so does being behind')

  const { round, tick } = game(2), times = [], alone = game(1)
  for (let at = 33; round.index < 4; at += 33) {
    const wall = round.index
    tick(at, look(at - 100, SHAPES[round.lanes[0].id] ?? [60, 60, 0, 0]), look(at - 100, [60, 60, 0, 0]))
    if (round.index !== wall) times.push(round.players.map(({ level }) => level))
  }
  assert.deepEqual(times, [[0, 0], [0, 1], [-1, 2], [-1, 3]])
  assert.deepEqual(round.each, [4, 0])
  for (let at = 33; alone.round.index < 9; at += 33) alone.tick(at, look(at - 100, [60, 60, 0, 0]))
  assert.equal(alone.round.players[0].level, FOLLOW.alone, 'alone the level is what makes it hard')
})

test('the next round begins where each of two left off, and a level that was lost a few times is a little kinder until it is done', () => {
  const state = { step: 'play', people: 2, camera: 'p1', thumb: null, options: {}, up: ['b', 'a'],
    results: [{ who: ['a', 'b'], times: [-3, 2], level: 3, from: 1, isDone: true }, { who: ['c'], times: [4], level: 1, from: 1, isDone: false }] }
  const begins = (over = {}) => { const { round } = world({ ...state, ...over }, { seats: [], random: () => 0 }); return [round.level, ...round.players.map(({ level }) => level)] }
  assert.deepEqual(begins(), [4, FOLLOW.keep, -FOLLOW.keep])
  assert.deepEqual(begins({ up: ['d'] }), [1, 0, 0])
  const lost = Array.from({ length: KINDER.losses }, () => ({ who: ['d'], times: [1], level: 2, from: 1, isDone: false }))
  assert.deepEqual(begins({ up: ['d'], people: 1, results: lost.slice(1) }).slice(0, 2), [2, 0])
  assert.deepEqual(begins({ up: ['d'], people: 1, results: lost }).slice(0, 2), [2, KINDER.level])
  assert.deepEqual(begins({ up: ['d'], people: 1, results: [...lost, { ...lost[0], isDone: true }] }).slice(0, 2), [3, 0])
})

test('a gentle pace has longer walls and more time for each shape, a fast one less, and all of them end within the limit', () => {
  const [easy, standard, fast] = ['easy', 'standard', 'fast'].map(pace => {
    const round = startRound(1, { pace }), leads = []
    for (let n = 0; n < 10; n++) { playWall(round, [absent(round.next)], { at: round.next }); leads.push(round.lanes[0].turns.at(-1)?.lead ?? 0) }
    return { leads, ends: round.next }
  })
  easy.leads.forEach((lead, i) => assert.ok(LEVELS[0].walls[i] === '.' ? lead === 0 : lead > standard.leads[i] && standard.leads[i] > fast.leads[i]))
  assert.ok(easy.ends > standard.ends && standard.ends > fast.ends && easy.ends <= 82000)
  assert.equal(startRound(1, { pace: 'nonsense' }).pace, 'standard')
})

// Who gets through how many, with their mistakes and a video that's 300 ms late: the whole table is in evidence/p31-shape-up/README.md.
test('level 1 is for everybody, an ordinary adult needs a few tries later on, and only somebody good gets through the last ones', t => {
  const many = (kind, level, options) => measureRounds([kind], { rounds: 40, level, ...options })[0]
  const adult = [1, 6, 10].map(level => many('adult, first evening', level)), good = [1, 12].map(level => many('adult, good at it', level))
  const slow = [many('child of 5', 1), many('grandparent of 85, seated', 1)], gentle = many('grandparent of 85, seated', 1, { pace: 'easy' })
  t.diagnostic(JSON.stringify([...adult, ...good, ...slow, gentle].map(({ through, perfect, least, done }) => [through, perfect, least, done])))
  for (const one of [adult[0], good[0], ...slow]) assert.ok(one.walls.slice(0, 3).every(share => share >= 0.95), 'the first three are for everybody')
  assert.ok(adult[0].done > 0.9 && adult[1].through >= 6.5 && adult[1].through <= 8 && adult[1].perfect >= 3 && adult[2].done < 0.4)
  assert.ok(good[1].done > 0.5 && good[1].full < 0.2)
  for (const one of slow) assert.ok(one.through >= 6 && one.least >= 4)
  assert.ok(gentle.done > 0.8)
})

test('a child beside an adult has a fair fight, once it is known how they play', t => {
  const wins = [0, 0, 0], level = 3
  for (let evening = 1; evening <= 12; evening++) {
    let times = [0, 0]
    for (let n = 0; n < 4; n++) {
      const log = playRound(['adult, first evening', 'child of 5'], { seed: evening * 50 + n, level, times }), [a, b] = log.map(walls => walls.filter(([, outcome]) => outcome >= THROUGH).length)
      times = log.times.map(one => Math.max(-FOLLOW.keep, Math.min(FOLLOW.keep, one)))
      if (n > 0) wins[a > b ? 0 : a === b ? 1 : 2] += 1
    }
  }
  t.diagnostic(`adult ${wins[0]}, level ${wins[1]}, child ${wins[2]}`)
  assert.ok(wins[1] + wins[2] >= 12, 'at least one in three')
})

test('a short shin, bent knees or one straight glimpse cannot unlock a star', () => {
  for (const change of [
    points => { points[11][1] -= 58; points[12][1] -= 58 },
    points => { points[11][0] -= 92; points[12][0] += 92 },
    (points, n) => { if (n % 10 !== 8) points[11] = null },
  ]) {
    const { round, tick } = game()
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
    const room = world({ step: 'play', people: 1, camera: 'p1', thumb: null, options: {}, up: [], results: [] }, { seats: [], random })
    const camera = newCamera({ age: 220 })
    const feed = how => step(room, how === undefined ? {} : { p1: { more: camera(how), moreMs: 0 } }, random)
    for (let n = 0; n < 300 && (room.round.index < 0 || room.round.arrival - room.clock * 1000 / 30 > before); n++) feed({})
    plain(room.round, 0)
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

test('a turn discards the old pose and its score', () => {
  const { round, goes } = twist('switch'), [lane] = round.lanes
  goes(round.arrival - lane.turns[0].lead - 40)
  lane.best = PERFECT
  lane.mask = 7
  goes(round.at + 70)
  assert.equal(lane.turns.length, 0)
  assert.notEqual(lane.best, PERFECT)
  assert.notEqual(lane.mask, 7)
})

test('a held perfect pose survives a 0.7 to 1 second camera dropout just before contact', () => {
  for (const silence of [700, 800, 1000]) for (const before of [2200, 1400, 1000, 700, 400]) {
    const random = () => 0
    const state = world({ step: 'play', people: 1, camera: 'p1', thumb: null, options: {}, up: [], results: [] }, { seats: [], random })
    const camera = newCamera({ age: 220 })
    const held = camera({ left: 'up', right: 'up' })
    const feed = (moreMs = 0) => step(state, { p1: { more: held, moreMs } }, random)
    for (let n = 0; n < 300 && (state.round.index < 0 || state.round.arrival - state.round.at > before); n++) feed()
    plain(state.round, 0)
    const arrival = state.round.arrival
    for (let age = 1000 / 30; age <= silence + 0.01; age += 1000 / 30) feed(Math.round(age))
    for (let n = 0; n < 100 && state.round.lanes[0].outcome === PENDING; n++) feed()
    assert.equal(state.round.arrival, arrival, 'this dropout is short enough that the wall never restarts')
    assert.equal(state.round.lanes[0].outcome, PERFECT, `${silence} ms silence from ${before} ms before contact`)
  }
})

test('a player who runs in late is still through, but not Perfect any more', () => {
  for (const isExact of [true, false]) {
    const run = game(2)
    preview(run, [0, 0, 0, 0], null)
    const angles = isExact ? [-90, -90, 0, 0] : [-120, -120, 0, 0]
    for (let offset = -450; offset < 900; offset += 67) {
      run.tick(run.arrival + offset,
        look(run.arrival + offset - 220, [-90, -90, 0, 0]),
        look(run.arrival + offset - 220, offset < 300 ? [0, 0, 0, 0] : angles))
    }
    assert.deepEqual(run.round.lanes.map(lane => lane.outcome), [PERFECT, THROUGH])
  }
})

test('a quick fifteen-degree lean has time to register when it starts 300 ms before contact', () => {
  const run = game()
  while (run.round.index < 3) run.tick(run.round.next, absent(run.round.next))
  const { arrival, opened } = run.round
  plain(run.round, 4)
  for (let at = opened + 67; at <= arrival + 900; at += 67) {
    const seen = at - 220
    const fraction = Math.max(0, Math.min(1, (seen - (arrival - 300)) / 300))
    run.tick(at, look(seen, [-18, 78, -15 * fraction, 0]))
  }
  assert.equal(run.outcome(), THROUGH)
})

test('the wall resumes from its frozen position after a short visible pause, and what it still had to do gets its whole time', () => {
  for (const kind of [undefined, 'switch', 'golden']) {
    const { round, tick } = twist(kind), [lane] = round.lanes, leads = lane.turns.map(({ lead }) => lead)
    const heldAt = kind ? round.arrival - leads[0] - 100 : round.opened + 2400
    tick(heldAt, look(heldAt - 220, [0, 0, 0, 0]))
    const held = round.approach
    const oldArrival = round.arrival
    tick(heldAt + 50, absent(heldAt - 220))
    tick(heldAt + 900, look(heldAt + 680, [0, 0, 0, 0]))
    assert.equal(round.approach, held)
    assert.ok(round.arrival >= oldArrival + 900)
    tick(heldAt + 1000, look(heldAt + 780, [0, 0, 0, 0]))
    assert.ok(Math.abs(round.approach - held) <= 4, 'the wall is still near its previous position')
    if (kind) {
      assert.deepEqual(lane.turns.map(({ lead }) => lead), leads)
      assert.ok(round.arrival - round.at >= leads[0] + 100)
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
    assert.ok(round.extension <= 90000 - DURATIONS.reduce((sum, ms) => sum + ms, 0))
  }
  for (let at = 29067; at <= 90000; at += 67) tick(at, visible(at))
  assert.equal(round.index, 9)
  assert.equal(round.next, 90000)
})

test('an arm that was there at the wall has been, also when the camera lost the other hand just then', () => {
  const run = game()
  preview(run, [0, 0, 0, 0])
  const wrong = at => look(at, [0, 0, 0, 0]), left = at => { const one = look(at, [-90, 0, 0, 0]); one.points[6] = null; return one }
  run.tick(run.arrival + 20, wrong(run.arrival))
  run.tick(run.arrival + 120, left(run.arrival + 100))
  for (const at of [300, 460, 600]) run.tick(run.arrival + at + 20, wrong(run.arrival + at))
  assert.equal(run.outcome(), BONK)
  assert.equal(run.round.lanes[0].mask, 1)
  assert.equal(run.round.log[0].at(-1)[2], 2, 'only the right arm was missing')
})

test('whoever had the shape keeps it when there is no time left to show the wall again, and each wall is in the log', () => {
  const run = game(2), { round, tick, arrival } = run
  preview(run, [-90, -90, 0, 0], [0, 0, 0, 0])
  round.lateGoal = round.late = 300 // They see the wall later, so nothing is decided when it's there.
  for (const at of [300, 367]) tick(arrival + at, look(arrival + at - 50, [-120, -120, 0, 0]), look(arrival + at - 50, [0, 0, 0, 0]))
  assert.deepEqual(round.lanes.map(({ outcome, best }) => [outcome, best]), [[PENDING, THROUGH], [PENDING, BONK]])
  round.extension = 90_000 - DURATIONS.reduce((sum, ms) => sum + ms, 0) // All of it has been used up.
  tick(arrival + 400, absent(arrival + 317), absent(arrival + 317))
  const back = round.next + 100
  tick(back, look(back - 50, [0, 0, 0, 0]), look(back - 50, [0, 0, 0, 0]))
  assert.equal(round.index, 1)
  assert.deepEqual(round.each, [1, 0])
  assert.deepEqual(round.log.map(log => log.map(([, outcome]) => outcome)), [[THROUGH], [SINK]])
})
