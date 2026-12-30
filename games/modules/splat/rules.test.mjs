import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES } from '../../body/body.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { LAZY, ducker, lazy, mean, play, player } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { KINDS, pose } from './patterns.mjs'
import { AWAY, DRY, GREAT, LEFT, SPLAT, SWAP, WAITS, beginRound, choosePhotos, planRound, playRound, showRound } from './rules.mjs'

const folder = new URL('.', import.meta.url)

// ---------------------------------------------------------------- one picture at a time, without a camera

// Pictures of one or two people for `playRound`, exactly when a test wants them.
function table({ people = 1, seed = 1, little = false } = {}) {
  const round = beginRound({ people, little, random: mulberry32(seed) })
  const joints = points => points.map(at => at && [50 + at[0] / 8, 32 + (at[1] - 205) / 6])
  // looks: for each place [seenAt, how, change] or null for nobody.
  const show = (at, ...looks) => playRound(round, Array.from({ length: people }, (_, i) => {
    const [seenAt, how, change = points => points] = looks[i] ?? [-Infinity, null]
    if (!how) return { here: false, sign: 4, seenAt, points: null, joints: null }
    const points = change(pose(how))
    return { here: true, sign: 0, seenAt, joints: joints(points), points: points.map(at => at && [at[0] + CENTRES[people][i], at[1]]) }
  }), { at })
  // Everybody stands there until so long before zero of the next burst.
  function until(before, how = {}) {
    for (let at = round.at + 33; ; at += 33) {
      if (round.burst && round.burst.lanes[0]?.out === WAITS && at > round.burst.zero - before) return round.burst
      show(at, ...Array(people).fill([at - 200, how]))
    }
  }
  return { round, show, until }
}

const clear = burst => KINDS[burst.lanes[0].name].how(burst.lanes[0].way)

test('the first picture that is clear around zero wins at once, however late it comes', () => {
  for (const [offset, late] of [[-140, 200], [0, 500], [290, 900]]) {
    const { round, show, until } = table()
    const burst = until(1_000)
    const { zero } = burst
    show(zero - 10, [zero - 200, {}])
    const at = Math.max(zero, zero + offset + late)
    show(at, [zero + offset, clear(burst)])
    assert.equal(burst.lanes[0].out, DRY, `${offset}`)
    assert.equal(burst.lanes[0].decided, at)
    assert.equal(round.each[0].points, 1)
    show(at + 40, [zero + offset, clear(burst)])
    assert.equal(round.each[0].points, 1, 'the same picture counts once')
  }
})

test('of several pictures the best one counts, so stepping aside a little late or going back early is fine', () => {
  const { show, until, round } = table()
  const burst = until(1_000)
  const { zero } = burst
  show(zero + 100, [zero - 100, {}])
  assert.equal(burst.lanes[0].out, WAITS, 'touching just before zero decides nothing')
  show(zero + 300, [zero + 100, {}])
  assert.equal(burst.lanes[0].out, WAITS, 'nor does it just after')
  show(zero + 480, [zero + 280, clear(burst)])
  assert.equal(burst.lanes[0].out, DRY)
  assert.equal(round.each[0].splats, 0)
})

test('a picture from before or long after zero never counts, for nor against', () => {
  for (const how of [{}, null]) {
    const { round, show, until } = table()
    const burst = until(1_000)
    const { zero } = burst
    show(zero + 10, [zero - 151, how ?? clear(burst)])
    show(zero + 600, [zero + 301, how ?? clear(burst)])
    assert.equal(burst.lanes[0].out, AWAY)
    assert.deepEqual([round.each[0].points, round.each[0].splats, round.each[0].run], [0, 0, 0])
  }
})

test('touching only before zero and unseen after it is no splat', () => {
  const { round, show, until } = table()
  const burst = until(1_000)
  const { zero } = burst
  show(zero + 50, [zero - 60, {}])
  show(zero + 1_099, [zero - 60, null])
  assert.equal(burst.lanes[0].out, WAITS)
  show(zero + 1_100, [zero - 60, {}])
  assert.equal(burst.lanes[0].out, AWAY)
  assert.equal(round.each[0].splats, 0)
})

test('a splat: paint in that balloon\'s colour on the parts that touched it, and it stays on', () => {
  const { round, show, until } = table()
  const burst = until(1_000)
  const { zero, lanes: [lane] } = burst
  for (let at = zero - 990; at <= zero + 530; at += 33) show(at, [at - 200, {}])
  assert.equal(lane.out, SPLAT)
  const { paint } = round.each[0]
  assert.ok(paint.length >= 1 && paint.length <= 3)
  assert.ok(paint.every(([, colour]) => lane.balloons.some(one => one[3] === colour)))
  const before = paint.map(([part]) => part)
  until(1_000)
  assert.ok(before.every(part => round.each[0].paint.some(([other]) => other === part)))
})

test('whatever is not seen does not touch anything', () => {
  const { show, until, round } = table()
  until(1_000) // The step.
  while (round.burst?.lanes[0].name !== 'arms') show(round.at + 33, [round.at - 167, {}])
  const { burst } = round
  const without = points => points.map((at, i) => ([3, 4, 5, 6].includes(i) ? null : at))
  for (let at = burst.zero - 1_600; at < burst.zero + 600; at += 33) show(at, [at - 200, {}, without])
  assert.equal(burst.lanes[0].out, DRY)
})

test('who runs out of their place is not clear: an arrow back, no paint and no point', () => {
  for (const people of [1, 2]) {
    const { round, show, until } = table({ people })
    const burst = until(1_000)
    for (let at = burst.zero - 900; at < burst.zero + 700; at += 33) show(at, ...Array.from({ length: people }, (_, i) => [at - 200, { x: people === 1 ? 260 : i ? -140 : 140 }]))
    for (const [i, lane] of burst.lanes.entries()) {
      assert.equal(lane.out, LEFT)
      assert.deepEqual([round.each[i].points, round.each[i].splats, round.each[i].paint.length], [0, 0, 0])
    }
  }
})

test('somebody who comes back just before zero may win and never loses', () => {
  for (const [how, out] of [[{}, AWAY], [null, DRY]]) {
    const { show, until } = table({ people: 2 })
    const burst = until(2_400)
    const { zero, lanes } = burst
    const second = KINDS[lanes[1].name].how(lanes[1].way)
    for (let at = zero - 2_300; at < zero + 800; at += 33) {
      const isGone = at < zero - 900
      show(at, [at - 200, {}], isGone ? [zero - 2_700, null] : [at - 200, how ?? second])
    }
    assert.equal(lanes[1].out, out)
  }
})

test('without anybody no balloon comes, and one who is alone gets none for the other', () => {
  const alone = table()
  for (let at = 33; at < 8_000; at += 33) alone.show(at, null)
  assert.equal(alone.round.n, -1)
  const two = table({ people: 2 })
  for (let at = 33; at < 3_000; at += 33) two.show(at, [at - 200, {}], null)
  assert.ok(two.round.burst.lanes[0])
  assert.equal(two.round.burst.lanes[1], null)
})

// ---------------------------------------------------------------- the plan

test('a plan: 13 bursts in about 75 s, slow first and quick later, with something new all along', () => {
  for (const people of [1, 2]) for (let seed = 1; seed <= 200; seed++) {
    const plan = planRound({ people, little: false, random: mulberry32(seed) })
    assert.equal(plan.length, 13)
    const all = plan.reduce((sum, { ms }) => sum + ms + 1_850, 700)
    assert.ok(all > 70_000 && all < 77_000)
    assert.ok(plan.slice(0, 2).every(({ ms }) => ms >= 4_800) && plan.every(({ ms }) => ms >= 2_600))
    assert.equal(plan.at(-1).twist, GREAT)
    const news = plan.map((burst, n) => ({ n, is: burst.twist > 0 || plan.findIndex(({ lanes }) => lanes[0].kind === burst.lanes[0].kind) === n }))
    assert.ok(news.every(({ is }, n) => is || news[n - 1]?.is), 'never two in a row that one has seen')
    assert.ok(new Set(plan.flatMap(({ lanes }) => lanes.map(({ kind }) => kind))).size >= 6)
    if (people === 1) continue
    for (const { lanes } of plan) assert.deepEqual(lanes.map(({ way }) => way), [-1, 1], 'always away from each other')
    const swaps = plan.flatMap((burst, n) => (burst.twist === SWAP ? [n] : []))
    assert.equal(swaps.length, 2)
    for (const n of swaps) assert.deepEqual(plan[n].lanes.map(({ kind }) => kind), plan[n - 1].lanes.map(({ kind }) => kind).toReversed())
  }
  const little = planRound({ people: 1, little: true, random: mulberry32(3) })
  assert.equal(little.length, 11)
  assert.ok(little.every(({ ms }) => ms >= 3_100))
})

test('whoever sits, or whose legs nobody sees, only gets patterns for arms, head and leaning', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const kinds = [new Set(), new Set()]
    play({ people: [player({ seed }), player({ seed: seed + 50 })], sits: [false, true], seed, onStep: ({ burst }) => burst?.lanes.forEach((lane, i) => lane && kinds[i].add(lane.name)) })
    assert.ok([...kinds[1]].every(name => !KINDS[name].legs), [...kinds[1]].join())
    assert.ok([...kinds[0]].some(name => KINDS[name].legs))
  }
})

// ---------------------------------------------------------------- whole rounds with a camera that is late and trembles

test('somebody who plays well gets nearly everything: standing, sitting, small, late, with few and trembling pictures', t => {
  const cases = {
    'as usual': {}, 'on a chair': { sits: [true] }, 'pictures half a second late': { age: 500 },
    'a small child far away': { torso: 12, little: true }, '10 pictures a second, twice the trembling': { fps: 10, times: 2 },
    'pictures 100 to 400 ms late, all mixed up': { age: ms => 250 + 150 * Math.sin(ms * 7) },
  }
  for (const [name, how] of Object.entries(cases)) {
    const rounds = [1, 2, 3, 4].map(seed => play({ people: [player({ seed })], seed, times: 1, ...how }))
    const share = mean(rounds.map(one => one.result.score / one.most))
    t.diagnostic(`${name}: ${Math.round(share * 100)} % of the points`)
    assert.ok(share >= 0.93, `${name}: ${share}`)
  }
})

test('lazy players stay far below that', t => {
  for (const count of [1, 2]) for (const sits of [false, true]) {
    for (const [name, one] of [...Object.entries(LAZY).map(([name, how]) => [name, lazy(how)]), ['ducks every time', ducker]]) {
      const rounds = [1, 2, 3].map(seed => play({ people: Array(count).fill(one), sits: Array(count).fill(sits), seed, times: 1 }))
      const share = Math.max(...[0, 1].slice(0, count).map(i => mean(rounds.map(({ result, most }) => result.each[i] / most))))
      t.diagnostic(`${count}, ${sits ? 'sits' : 'stands'}, ${name}: ${Math.round(share * 100)} %`)
      assert.ok(share <= 0.45, `${count} ${sits} ${name}: ${share}`)
    }
  }
})

test('who ducks for four seconds stays down on the TV, and is clear', () => {
  const low = []
  const { round } = play({
    people: [({ ms, burst, count, i, lane }) => player({ slow: 100, moves: 200 })({ ms, burst, count, i, lane, sits: false })],
    onStep(round, world) {
      if (round.n === 1 && round.burst && Math.abs(world.clock * 100 / 3 - round.burst.zero) < 300) low.push(world.crowd.people[0].points[1][1] + round.each[0].rise)
    },
  })
  assert.ok(low.length > 10 && low.every(y => y > 205 + 50), `${Math.min(...low)}`)
  assert.equal(round.each[0].splats, 0)
})

test('everybody goes away in the middle: balloons and count stand still, and then there is time again', () => {
  let left = null
  const { round } = play({
    people: [now => {
      const { burst, ms } = now
      if (burst?.n === 3 && ms > burst.opened + 2_500 && left === null) left = now.world.step
      if (left !== null && now.world.step < left + 150) return null
      return player({ slow: 500 })(now)
    }],
    onStep(round, world) {
      if (left === null || round.n !== 3 || world.still) return
      if (world.step > left + 160 && round.checked === undefined) {
        round.checked = round.burst.zero - round.at
      }
    },
  })
  assert.ok(round.checked >= 2_000, `${round.checked} ms`)
  assert.equal(round.each[0].splats, 0)
  assert.ok(round.each[0].points >= 13)
})

test('short gaps, a joint that leaps away and a nose that is never found cost next to nothing', () => {
  const gaps = play({ people: [now => (now.ms > 0 && now.ms % 1_700 < 350 ? undefined : player({ seed: 2 })(now))], times: 1 })
  assert.ok(gaps.round.each[0].splats === 0 && gaps.round.each[0].dry >= 12, JSON.stringify(gaps.result))
  const blind = play({ people: [player({ seed: 2 })], times: 1, hides: () => [0] })
  assert.equal(blind.round.each[0].splats, 0)
  const flicker = play({ people: [player({ seed: 2 })], times: 1, hides: ms => (ms % 400 < 130 ? [1, 5] : []) })
  assert.equal(flicker.round.each[0].splats, 0)
})

test('one of two leaves in the middle: the other goes on, and nothing bursts on nobody', () => {
  const { round, result } = play({ people: [player({ seed: 1 }), now => (now.ms > 30_000 ? null : player({ seed: 2 })(now))], seed: 4, times: 1 })
  assert.ok(round.each[0].dry >= 12)
  assert.equal(round.each[1].splats, 0)
  assert.ok(result.each[1] >= 4 && result.each[1] < result.each[0])
})

test('many pauses eat up the time: it still ends with the great one or the photos, within 90 s', () => {
  const { round, world } = play({ people: [now => (now.world.step % 420 < 60 ? null : player({ seed: 5 })(now))] })
  assert.ok(world.clock <= 2_700)
  assert.ok(round.photos.list.length >= 3)
})

test('the photos: three to six, the funniest first, both of two, and they stay up when everybody walks to the TV', () => {
  const { round, world, why } = play({
    people: [player({ misses: 40, seed: 3 }), now => (now.round.photos ? null : player({ misses: 10, seed: 8 })(now))], times: 1,
    onStep(round, world) { if (round.photos) assert.equal(world.still, false) },
  })
  const { list } = round.photos
  assert.ok(list.length >= 3 && list.length <= 6)
  assert.deepEqual(new Set(list.map(({ i }) => i)), new Set([0, 1]))
  assert.equal(list[0].out, SPLAT)
  assert.equal(why, 'done')
  assert.ok(world.clock * 100 / 3 >= round.photos.at + list.length * 1_100 + 3_000)
  const clean = { i: 1, n: 9, fun: 0 }
  assert.ok(choosePhotos([...Array.from({ length: 9 }, (_, n) => ({ i: 0, n, fun: 100 + n })), clean]).includes(clean))
  // A TV that comes late gets all of them in what's left.
  const later = new Set()
  for (let at = round.photos.at + 7_500; at < round.photos.at + 9_500; at += 33) later.add(showRound({ ...round, at })[4][0])
  assert.equal(later.size, list.length)
})

// ---------------------------------------------------------------- the whole game, and the TV

test('a whole game with two people: every frame fits, every picture stays under 1,500 calls, and every sound comes', async t => {
  const room = await startTable({ folder, players: 2, options: { people: 'two' } })
  const page = await pretendBodyTv(folder)
  page.paint(room)
  openCamera(room)
  let [draws, bytes] = [0, 0]
  const texts = new Set()
  const onStep = (numbers, tick, round) => {
    page.paint(room, numbers)
    draws = Math.max(draws, page.draws)
    page.texts.forEach(text => texts.add(text))
    bytes = Math.max(bytes, Buffer.byteLength(round.frame(tick).json))
  }
  const people = { a: helloThen(bot.person(0, 2, { sits: false })), b: helloThen(bot.person(1, 2, { sits: false, clumsy: 3 })) }
  const camera = newCamera({ count: 2, age: 240 })
  playBodyRound(room, { ...people, camera, onStep })
  const { result } = playBodyRound(room, { ...people, camera, onStep })
  assert.equal(result.score, result.each[0] + result.each[1])
  assert.ok(result.each[0] > result.each[1] && result.splats >= 4)
  assert.ok(draws > 0 && draws < 1500, `${draws}`)
  assert.ok(bytes < 1024, `${bytes}`)
  for (const sound of ['tick', 'pop', 'dash', 'splat', 'good', 'win', 'gold']) assert.ok(page.sounds.includes(sound), sound)
  t.diagnostic(`At most ${draws} drawing calls and ${bytes} bytes in a frame. ${JSON.stringify(result)}`)
  playBody(room, people)
  assert.match(room.view().moment.title, /^Best: \d+ points!$/)
})

test('one person alone: the great one is under 1,500 calls too, also on a TV that came in the middle', async t => {
  const room = await startTable({ folder, players: 1 })
  const [page, late] = [await pretendBodyTv(folder), await pretendBodyTv(folder)]
  openCamera(room)
  let draws = 0
  const a = helloThen(bot.person(0, 1))
  playBodyRound(room, { a })
  playBodyRound(room, {
    a,
    onStep(numbers, tick) {
      const tv = tick < 900 ? page : late
      tv.paint(room, numbers)
      draws = Math.max(draws, tv.draws)
    },
  })
  t.diagnostic(`At most ${draws} drawing calls`)
  assert.ok(draws > 0 && draws < 1500, `${draws}`)
})

test('the line at the end is friendly and true', async () => {
  const { tv } = await import('./rules.mjs')
  const lineOf = (...results) => tv({ step: 'rest', options: {}, people: 1, camera: 'p1', thumb: null, on: true, slot: 0, slots: null, round: 1, shown: true, breathMs: 0, results }, { seats: [] }).line
  const one = { score: 6, each: [6, 0], dry: 6, splats: 5, stars: 0, run: 2, camera: true, by: 'p1' }
  assert.equal(lineOf({ ...one, splats: 0 }), 'Not one drop of paint!')
  assert.equal(lineOf({ ...one, splats: 1 }), 'Only one splat!')
  assert.equal(lineOf(one, { ...one, score: 7 }), 'Your best one yet!')
  assert.equal(lineOf({ ...one, run: 4 }), 'Dry 4 times in a row!')
  assert.equal(lineOf({ ...one, score: 0, splats: 12 }), 'What a work of art!')
  assert.equal(lineOf({ ...one, score: 0, splats: 0 }), 'Come and play!')
})
