import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, MAX_SCENE_BYTES } from '../../live/world.mjs'
import { WAIT_MS } from '../../standstill.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { REACT_STEPS, firstStrength, nextStrength } from '../../rivals.mjs'
import { makePerson } from '../../try/bots.mjs'
import bot from './bot.test.mjs'
import {
  EVENTS, HALF_WIDTH, LEAST_X, LENGTH, MOST_X, ON, RACE_STEPS, SHORE, STOP_STEPS, WAIT_STEPS,
  course, frame, over, placesOf, pointsFor, scene, shuffled, step, wayRound, world,
} from './rules.mjs'

const GAMES = Number(process.env.CANOE_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })
const wander = seed => {
  const random = mulberry32(seed)
  const thumbs = {}
  return id => {
    if (!thumbs[id] || random() < 0.05) thumbs[id] = { x: random() * 2 - 1, y: 0, down: false }
    return random() < 0.02 ? null : thumbs[id]
  }
}
const still = () => null

// A race without a room, for a look at the world itself. An empty course unless it says otherwise.
const nobody = { x: 0, y: 0, held: false, away: false }
const at = x => ({ x: (x - 480) / 384 * 0.7, y: 0, held: true, away: false }) // The thumb for this place in the water.
const open = (ids, { water = 'normal', seed = 1, race = 1, totals = {}, little = [], reefs = [], waves = false, strength = 0.35 } = {}) => {
  const random = mulberry32(seed)
  const canoes = ids.map(id => ({ id, little: little.includes(id) }))
  const made = world({ step: 'race', race, water, totals, against: { strength }, canoes, lanes: shuffled(canoes.length, random) }, { random })
  if (reefs !== null) made.reefs = reefs
  if (!waves) made.nextWave = Infinity
  return { world: made, random, run(steps, thumb = () => nobody) {
    for (let i = 0; i < steps; i++) {
      step(made, Object.fromEntries(ids.filter(id => id && thumb(id)).map(id => [id, thumb(id)])), random)
    }
    return made
  } }
}
const put = (canoe, x, d = canoe.d, v = 4.4) => Object.assign(canoe, { x, d, v, dx: 0, target: x })
const started = (ids, more) => {
  const round = open(ids, more)
  round.run(WAIT_STEPS)
  return round
}

// Somebody who plays, on top of the harness's bot.
function people(seed, types = ['normal']) {
  const random = mulberry32(seed)
  const all = {}
  return (id, now) => {
    const me = all[id] ??= {
      typeName: types[Object.keys(all).length % types.length],
      pick: n => Math.floor(random() * n), knows: () => random() < 0.75, reactMs: () => 200 + random() * 200,
    }
    return bot.steer({ ...now, id, me })
  }
}

// Whole races between these people, without a room. For fairness.
function races(ids, { seed, types, water = 'normal', count = 3, little = [] }) {
  const steer = people(seed, types)
  const random = mulberry32(seed * 7_919)
  let state = { step: 'race', water, totals: {}, against: { strength: 0.35 }, canoes: ids.map(id => ({ id, little: little.includes(id) })) }
  const after = []
  for (let race = 1; race <= count; race++) {
    state = { ...state, race }
    const made = world({ ...state, lanes: shuffled(ids.length, random) }, { random })
    const all = scene(made)
    const thumbs = {}
    while (over(made) === null) {
      if (made.step % 2 === 0) {
        const now = { frame: frame(made, made.step), scene: all, state }
        for (const id of ids) {
          const thumb = steer(id, now)
          thumbs[id] = thumb ? { ...thumb, held: true, away: false } : nobody
        }
      }
      step(made, thumbs, random)
    }
    const { places } = over(made)
    const totals = { ...state.totals }
    ids.forEach((id, i) => { totals[id] = (totals[id] ?? 0) + pointsFor(places[i], ids.length) * (race === count && count > 1 ? 2 : 1) })
    state = { ...state, totals }
    after.push({ places, totals, steps: made.step })
  }
  return after
}
const leaders = totals => Object.keys(totals).filter(id => totals[id] === Math.max(...Object.values(totals)))

test('a whole game: ready, three races, points by place, and the last race counts double', async () => {
  const t = await table({ players: 4 })
  assert.equal(t.tv().step, 'ready')
  assert.equal(t.phone('p1').step, 'ready')
  t.waitForDeadline()
  for (let race = 1; race <= 3; race++) {
    assert.equal(t.tv().step, 'race')
    assert.equal(t.tv().pill, race === 3 ? 'Last race: double!' : `Race ${race} of 3`)
    const before = t.scores()
    const { places } = playLiveRound(t, wander(race), { seed: race })
    assert.equal(t.tv().step, 'places')
    assert.deepEqual([...places].sort(), [1, 2, 3, 4])
    const points = places.map(place => [8, 6, 3, 1][place - 1] * (race === 3 ? 2 : 1))
    places.forEach((place, i) => {
      const id = `p${i + 1}`
      assert.equal(t.scores()[id], before[id] + points[i])
      assert.deepEqual([t.phone(id).place, t.phone(id).of, t.phone(id).points], [place, 4, points[i]])
    })
    t.waitForDeadline()
  }
  assert.equal(t.view().stage, 'results')
  assert.ok(t.view().moment.text)
})

test('points go from 8 down to 1, scaled to the players, and two at once share a place', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(place => pointsFor(place, 8)), [8, 7, 6, 5, 4, 3, 2, 1])
  assert.deepEqual([1, 2, 3].map(place => pointsFor(place, 3)), [8, 5, 1])
  assert.deepEqual([1, 2].map(place => pointsFor(place, 2)), [8, 1])
  assert.equal(pointsFor(1, 1), 8)
  const canoe = (time, d = 0) => ({ time, d, gone: false })
  assert.deepEqual(placesOf({ canoes: [canoe(20), canoe(10), canoe(20), canoe(30)] }), [2, 1, 2, 4])
})

test('"I\'m ready": the race starts when everyone who is there has tapped it, and by itself after a while', async () => {
  const t = await table({ players: 3 })
  assert.equal(t.act('p1', 'ready').ok, true)
  assert.equal(t.phone('p1').ready, true)
  assert.equal(t.phone('p2').ready, false)
  assert.deepEqual(t.tv().ready, ['p1'])
  assert.equal(t.act('p2', 'ready').ok, true)
  assert.equal(t.tv().step, 'ready')
  t.leave('p3')
  assert.equal(t.tv().step, 'race', 'nobody waits for someone who left')
  assert.equal(t.act('p1', 'ready', {}).code, 'not-now')

  const slow = await table({ players: 2 })
  slow.waitForDeadline()
  assert.equal(slow.tv().step, 'race')
})

test('settings: one race without double, five with one, and calm water is slower and emptier than wild', async () => {
  const one = await table({ options: { races: 'one' } })
  one.waitForDeadline()
  assert.deepEqual([one.tv().double, one.tv().pill], [false, ''])
  playLiveGame(one, wander(1))
  assert.equal(one.view().moment.text, 'First over the line!')
  const five = await table({ options: { races: 'five' } })
  let count = 0
  while (five.room.getState().status === 'playing') {
    if (five.tv().step === 'race') {
      count += 1
      assert.equal(five.tv().double, count === 5)
      playLiveRound(five, wander(count), { seed: count })
    } else five.waitForDeadline()
  }
  assert.equal(count, 5)

  const far = water => started(['a', 'b'], { water }).run(300, id => at(id === 'a' ? 200 : 700)).canoes[0].d
  assert.ok(far('calm') < far('normal') - 80 && far('normal') < far('wild') - 60)
  const waves = water => open(['a', 'b'], { water, waves: true }).run(WAIT_STEPS + 900).waveCount
  assert.ok(waves('calm') < waves('normal') && waves('normal') < waves('wild'))
})

test('a game at the normal setting takes 3:00 to 4:15, with people who play or who do nothing', async () => {
  for (const [players, steer] of [[2, wander(4)], [8, wander(5)], [3, still]]) {
    const t = await table({ players })
    const began = t.room.getState().lastNow
    let live = 0
    playLiveGame(t, steer, { onStep: () => { live += 1 } })
    const seconds = (t.room.getState().lastNow - began) / 1000 + live / 30
    assert.ok(seconds >= 180 && seconds <= 255, `${seconds} s`)
  }
})

test('for three seconds a canoe only turns its nose to the thumb, and then it goes there', () => {
  const round = open(['a', 'b'])
  const [a, b] = round.world.canoes
  const { x, d } = a
  round.run(WAIT_STEPS, id => at(id === 'a' ? 860 : 100))
  assert.deepEqual([a.x, a.d], [x, d])
  assert.ok(frame(round.world, 0)[2][2] > 0 || x > 800, 'its nose shows the way')
  round.run(150, id => at(id === 'a' ? 860 : 100))
  assert.ok(Math.abs(a.x - 860) < 8 && Math.abs(b.x - 100) < 8, `${a.x} ${b.x}`)
  assert.ok(a.d > 400)
})

test('a short thumb reaches all of the water, and a canoe keeps its line when the thumb lifts', () => {
  const round = started(['a', 'b'])
  const [a, b] = round.world.canoes
  round.run(150, id => ({ ...at(480), x: id === 'a' ? -0.7 : 1 }))
  assert.ok(a.x < LEAST_X + 5 && b.x > MOST_X - 5)
  round.run(3, id => (id === 'a' ? at(600) : nobody))
  round.run(150)
  assert.ok(Math.abs(a.x - 600) < 5, `a tap is enough: ${a.x}`)
  assert.ok(b.x > MOST_X - 5)
})

test('a reef slows a canoe for a second and never stops it, wherever it hits', () => {
  for (const [name, reef] of [
    ['round', { x: 480, d: 700, w: 0, r: 60 }], ['wide', { x: 480, d: 700, w: 150, r: 40 }],
    ['from the left', { x: 270, d: 700, w: 164, r: 36 }], ['from the right', { x: 690, d: 700, w: 164, r: 36 }],
  ]) {
    for (let x = LEAST_X; x <= MOST_X; x += 24) {
      const round = started(['a', 'b'], { reefs: [reef] })
      const [a, b] = round.world.canoes
      put(a, x, 560)
      put(b, x < 480 ? 860 : 100, 560)
      round.world.cam = 220
      let slowest = 9
      let bare = true
      for (let i = 0; i < 180; i++) {
        round.run(1, id => (id === 'a' ? at(x) : nobody))
        if (a.scraped > 0) slowest = Math.min(slowest, a.v)
        if (Math.abs(a.d - reef.d) < 10 && Math.abs(a.x - reef.x) < reef.w + reef.r - 14 && a.d > round.world.cam + 60) bare = false
      }
      assert.ok(a.d > 900, `${name}, at ${x}: ${a.d}`)
      assert.ok(bare, `${name}, at ${x}: it went over the reef`)
      if (slowest < 9) assert.ok(slowest < 2.6 && slowest > 0.5, `${name}, at ${x}: ${slowest}`)
    }
  }
  const scrape = little => {
    const round = started(['a', 'b'], { reefs: [{ x: 480, d: 700, w: 0, r: 60 }], little: little ? ['a'] : [] })
    put(round.world.canoes[0], 440, 610)
    put(round.world.canoes[1], 860, 610)
    round.world.cam = 270
    round.run(1)
    while (round.world.canoes[0].scraped === 0 && round.world.canoes[0].d < 720) round.run(1)
    return round.world.canoes[0].scraped
  }
  assert.ok(scrape(false) === 30 && scrape(true) < 12)
})

test('two canoes fit through every gap of every course', () => {
  for (const water of ['calm', 'normal', 'wild']) {
    for (let seed = 1; seed <= 300; seed++) {
      const reefs = course(mulberry32(seed), water, 1 + seed % 8)
      assert.ok(reefs.length >= 8 && reefs.length <= 60, `${reefs.length} reefs`)
      for (const reef of reefs) {
        assert.ok(reef.d > 500 && reef.d < LENGTH - 200)
        // Everything beside this reef, as pieces of closed water. The widest piece that's left is the way through.
        const closed = reefs.filter(({ d }) => Math.abs(d - reef.d) < 110).map(({ x, w, r }) => [x - w - r, x + w + r])
        let from = SHORE[0]
        let widest = 0
        for (const [left, right] of closed.sort((a, b) => a[0] - b[0])) {
          widest = Math.max(widest, left - from)
          from = Math.max(from, right)
        }
        widest = Math.max(widest, SHORE[1] - from)
        assert.ok(widest >= 130, `${water} ${seed}: ${widest} at ${reef.d}`)
        // And the side a canoe is sent to is never the sand.
        for (const x of [LEAST_X, reef.x, MOST_X]) {
          const edge = reef.x + wayRound(reef, x) * (reef.w + reef.r + HALF_WIDTH)
          assert.ok(edge > LEAST_X && edge < MOST_X, `${water} ${seed}: sent to ${edge}`)
        }
      }
    }
  }
})

test('every race has a new course', () => {
  const seen = new Set(Array.from({ length: 50 }, (_, seed) => JSON.stringify(course(mulberry32(seed + 1), 'normal', 4))))
  assert.equal(seen.size, 50)
})

test('two canoes that touch slide off to the sides, and neither is held up', () => {
  const round = started(['a', 'b', 'c'])
  const [a, b, c] = round.world.canoes
  put(a, 440, 500)
  put(b, 510, 520)
  put(c, 860, 500)
  round.world.cam = 200
  const from = c.d
  round.run(6, id => at({ a: 700, b: 250, c: 860 }[id]))
  assert.deepEqual(frame(round.world, round.world.step - 6)[4], [EVENTS.bump, 0])
  assert.ok(b.x > a.x, 'nobody goes through anybody')
  a.target = b.target = 475
  round.run(40)
  assert.ok(b.x - a.x >= 40, `${a.x} ${b.x}`)
  assert.ok(a.d - 500 > (c.d - from) * 0.9 && b.d - 520 > (c.d - from) * 0.9, `${a.d} ${b.d} ${c.d}`)
  const hop = little => {
    const pair = started(['a', 'b'], { little: little ? ['a'] : [] })
    put(pair.world.canoes[0], 470, 500)
    put(pair.world.canoes[1], 520, 500)
    pair.world.canoes[1].dx = -7
    pair.world.cam = 200
    pair.run(6)
    return 470 - pair.world.canoes[0].x
  }
  assert.ok(hop(true) < hop(false) - 2, 'a little player is pushed less')
})

test('in a crowd every seat is as good: eight canoes do the same when they sit the other way round', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  for (let seed = 1; seed <= 40; seed++) {
    const random = mulberry32(seed)
    const heap = ids.map((_, i) => [400 + random() * 160, i < 3 ? 500 : 500 + random() * 120])
    const after = places => {
      const round = started(ids)
      Object.assign(round.world, { cam: 400, reefs: [], nextWave: Infinity })
      round.world.canoes.forEach((canoe, i) => put(canoe, ...places[i]))
      round.run(48, () => at(480))
      return round.world.canoes.map(({ x, d }) => `${x.toFixed(3)} ${d.toFixed(3)}`)
    }
    assert.deepEqual(after(heap), after([...heap].reverse()).reverse())
  }
})

test('a wave takes along whoever is in front of it, and leaves behind whoever is beside it', () => {
  const round = started(['a', 'b'])
  const [a, b] = round.world.canoes
  put(a, 300, 500)
  put(b, 700, 500)
  round.world.cam = 160
  round.world.waves.push({ n: 1, x: 300, d: 470, dx: 0.5, born: round.world.step })
  round.run(1)
  assert.deepEqual(frame(round.world, round.world.step - 1)[4], [EVENTS.wave, 0])
  round.run(90)
  assert.ok(a.d > b.d + 70, `${a.d} ${b.d}`)
  assert.ok(a.x > 330, 'and it drifts with the wave')
  assert.equal(frame(round.world, round.world.step)[2][3] & ON.wave, ON.wave)
  round.run(20, id => at(id === 'a' ? 560 : 700))
  round.run(30, id => at(id === 'a' ? 560 : 700))
  assert.equal(a.wave, null, 'steering off it lets it go')
})

test('a canoe behind another gets a small tow, and the last of the pack a tail wind', () => {
  const lead = x => {
    const round = started(['a', 'b', 'c'])
    const [a, b, c] = round.world.canoes
    put(a, 300, 600)
    put(b, x, 500)
    put(c, 800, 400)
    round.world.cam = 260
    round.run(60)
    return { b: b.d - 500, tow: b.tow, wind: c.wind, c: c.d - 400, a: a.d - 600 }
  }
  const [behind, beside] = [lead(300), lead(560)]
  assert.ok(behind.tow && !beside.tow)
  assert.ok(behind.b > beside.b + 5 && behind.b < beside.b + 20, `${behind.b} ${beside.b}`)
  assert.ok(beside.wind && beside.c > beside.a + 15)
})

test('nobody ever leaves the picture, even someone who does nothing on a full course', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const round = open(['a', 'b', 'c', 'd'], { seed, reefs: null, waves: true, water: 'wild' })
    const random = mulberry32(seed)
    const thumbs = {}
    while (over(round.world) === null) {
      if (round.world.step % 20 === 0) for (const id of ['a', 'b']) thumbs[id] = at(100 + random() * 760)
      round.run(1, id => thumbs[id] ?? nobody)
      if (round.world.step < WAIT_STEPS + 60) continue
      const [, , canoes] = frame(round.world, round.world.step)
      for (let i = 0; i < 4; i++) {
        const [x, up] = canoes.slice(i * 5)
        assert.ok(x >= LEAST_X && x <= MOST_X && up >= 40 && up <= 480, `${seed}, step ${round.world.step}: ${x} ${up}`)
      }
    }
  }
})

test('first over the line is first, and canoes glide to a stop behind it', () => {
  const round = started(['a', 'b', 'c'])
  const [a, b, c] = round.world.canoes
  put(a, 200, LENGTH - 100)
  put(b, 480, LENGTH - 98)
  put(c, 800, LENGTH - 300)
  round.world.cam = LENGTH - 380
  round.run(30)
  assert.deepEqual([frame(round.world, round.world.step)[2][4], frame(round.world, round.world.step)[2][9]], [2, 1])
  while (over(round.world) === null) round.run(1)
  assert.deepEqual(over(round.world), { places: [2, 1, 3], close: true })
  for (const canoe of [a, b, c]) assert.ok(canoe.d > LENGTH + 20 && canoe.d < LENGTH + 110, String(canoe.d))
})

test('after 75 seconds the race is over, and distance decides', () => {
  const round = started(['a', 'b', 'c'])
  const [a, b, c] = round.world.canoes
  round.run(RACE_STEPS - 1, () => {
    put(a, 200, 400, 0)
    put(b, 480, 520, 0)
    put(c, 800, 450, 0)
    return nobody
  })
  round.world.cam = 180
  assert.equal(over(round.world), null)
  round.run(1 + STOP_STEPS)
  assert.deepEqual(over(round.world), { places: [3, 1, 2], close: false })
})

test('someone leaves: the canoe drifts to the side, nobody waits for it, and it is last', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  let steps = 0
  const { places } = playLiveRound(t, wander(3), {
    onStep(tick, round) {
      steps = tick
      if (tick === 600) t.leave('p2')
      if (tick !== 800) return
      const [, , canoes] = JSON.parse(round.frame(tick).json).f
      assert.ok(canoes[5] < 110 || canoes[5] > 850, `at the side: ${canoes[5]}`)
      assert.ok(canoes[6] < 0 && canoes[8] === ON.gone)
    },
  })
  assert.equal(places[1], 3)
  assert.ok(steps < WAIT_STEPS + RACE_STEPS)
  assert.equal(t.scores().p2, undefined)
  t.waitForDeadline()
  assert.deepEqual(t.tv().canoes.map(({ id }) => id), ['p1', 'p3'])
})

test('away and back: the canoe starts again from the back of the pack, in its own colour', async () => {
  const round = started(['a', 'b', 'c'])
  const [a] = round.world.canoes
  round.run(200, id => ({ ...nobody, away: id === 'a' }))
  assert.ok(a.d < round.world.cam)
  round.run(1)
  assert.ok(Math.abs(a.d - round.world.cam - 54) < 8, String(a.d - round.world.cam))
  round.run(60)
  assert.ok(a.v > 4)

  const t = await table({ players: 3 })
  t.waitForDeadline()
  const { slot } = t.phone('p2')
  t.lock('p2')
  playLiveRound(t, wander(5))
  t.unlock('p2')
  assert.equal(t.phone('p2').slot, slot)
  assert.ok(t.phone('p2').points >= 1)
})

test('a latecomer races at once while the TV explains, and otherwise from the next race', async () => {
  const t = await table({ players: 2 })
  const early = t.join()
  assert.equal(t.phone(early).step, 'ready')
  t.waitForDeadline()
  let late
  playLiveRound(t, wander(6), { onStep(tick) { if (tick === 200) late = t.join() } })
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late).step, 'race')
  assert.equal(new Set(t.tv().canoes.map(({ slot }) => slot)).size, 4, 'a colour each')
})

test('Skip: past the explaining, out of a race without points, and past the places', async () => {
  const t = await table({ players: 2 })
  t.skip()
  assert.equal(t.tv().step, 'race')
  t.skip()
  assert.equal(t.tv().pill, 'Race 2 of 3')
  assert.deepEqual(t.scores(), { p1: 0, p2: 0 })
  playLiveRound(t, wander(1))
  const scores = t.scores()
  assert.equal(Object.values(scores).reduce((sum, n) => sum + n), 9)
  t.skip()
  assert.deepEqual([t.tv().pill, t.scores()], ['Last race: double!', scores])
  t.skip()
  assert.equal(t.view().stage, 'results')
  const none = await table({ players: 2, options: { races: 'one' } })
  none.skip()
  none.skip()
  assert.equal(none.view().moment, null, 'nobody raced, so nobody is praised')
})

const rivalsOf = t => t.tv().canoes.filter(({ id }) => id === null)
const endRace = (t, places) => {
  const { stageNumber, lastNow } = t.room.getState()
  assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome: { places, close: false } }, lastNow).ok)
}

test('one player races three canoes, and the end says who won', async () => {
  const end = async list => {
    const t = await table({ players: 1 })
    assert.deepEqual(t.tv().canoes.map(({ id, name }) => name ?? id), ['p1', 'Salty', 'Sandy', 'Shelly'])
    t.act('p1', 'ready')
    assert.equal(t.tv().step, 'race')
    for (const places of list) {
      endRace(t, places)
      t.waitForDeadline()
    }
    assert.equal(t.view().standings.length, 1)
    return [t.view().moment.text, t.view().standings[0].place]
  }
  assert.deepEqual(await end([[1, 2, 3, 4], [2, 1, 3, 4], [1, 2, 3, 4]]), ['You beat the computer 2 to 1.', 1])
  assert.deepEqual(await end([[1, 2, 3, 4], [2, 1, 3, 4], [4, 2, 3, 1]]), ['The computer won 2 to 1.', null])
})

test('against the computer everyone starts level in every race, and no race is worth double', async () => {
  const round = open(['a', null, null, null], { race: 2, totals: { a: 8 } })
  assert.equal(new Set(round.world.canoes.map(({ d }) => d)).size, 1)
  const t = await table({ players: 1 })
  t.waitForDeadline()
  for (let race = 1; race <= 3; race++) {
    assert.deepEqual([t.tv().pill, t.tv().double, t.phone('p1').double], [race === 3 ? 'Last race!' : `Race ${race} of 3`, false, false])
    endRace(t, [1, 2, 3, 4])
    assert.equal(t.tv().doubleNext, false)
    t.waitForDeadline()
  }
  assert.equal(t.scores().p1, 24)
})

test('they go when a second person plays, come back when that one leaves, and with Always fill up to four', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  t.join()
  assert.equal(rivalsOf(t).length, 3, 'not in the middle of a race')
  endRace(t, [1, 2, 3, 4])
  assert.deepEqual([t.tv().against, t.scores()], [[1, 0], { p1: 8, p2: 0 }])
  assert.equal(t.state().against.strength, 0.47)
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 0)
  t.leave('p2')
  endRace(t, [1, 2])
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 3)
  for (const [players, rivals] of [[1, 3], [2, 2], [3, 1], [4, 0], [8, 0]]) {
    const always = await table({ players, options: { rivals: 'friends' } })
    assert.equal(rivalsOf(always).length, rivals)
    assert.equal(new Set(always.tv().canoes.map(({ slot }) => slot)).size, players + rivals)
  }
})

// Somebody alone for one race. `strength` is the computer's.
function alone(seed, type, strength, little = false) {
  const round = open(['a', null, null, null], { seed, strength, little: little ? ['a'] : [], reefs: null, waves: true })
  const state = { canoes: [{ id: 'a' }] }
  const me = makePerson(type, round.random)
  const course = scene(round.world)
  const seen = []
  let thumb = null
  while (over(round.world) === null) {
    seen.push(frame(round.world, round.world.step))
    if (seen.length > 4) seen.shift()
    if (round.world.step % 2 === 0) thumb = bot.steer({ frame: seen[0], scene: course, state, id: 'a', me })
    step(round.world, thumb ? { a: { ...nobody, x: thumb.x, held: true } } : { a: nobody }, round.random)
  }
  const [mine, ...others] = over(round.world).places
  return mine === Math.min(...others) ? null : mine === 1
}

test('weak, middling and strong thumbs against the computer', t => {
  const games = GAMES < 400 ? 14 : 200
  const shares = {}
  for (const [who, type, little, least, most] of [['weak', 'slow', false, 0.2, 0.55], ['middling', 'normal', false, 0.4, 0.65], ['strong', 'good', false, 0.5, 0.8], ['little', 'little', true, 0.45, 0.85]]) {
    let won = 0
    for (let game = 1; game <= games; game++) {
      let strength = firstStrength(little)
      for (let n = 0; n < 3; n++) {
        const result = alone(game * 977 + n, type, strength, little)
        strength = nextStrength(strength, result, little)
        won += result ? 1 / games / 3 : 0
      }
    }
    shares[who] = `${Math.round(won * 100)}%`
    const slack = GAMES < 400 ? 0.2 : 0
    assert.ok(won > least - slack && won < most + slack, `${who}: ${won}`)
  }
  t.diagnostic(`races won: ${JSON.stringify(shares)}`)
})

test('a computer canoe knows only what the TV showed a quarter of a second ago', () => {
  const goals = change => {
    const round = open(['a', null], { strength: 1, water: 'normal' })
    round.run(WAIT_STEPS + 60)
    const canoe = round.world.canoes[1]
    change(round.world)
    const list = []
    for (let i = 0; i < REACT_STEPS; i++) {
      canoe.thinkAt = 0
      round.run(1)
      list.push(canoe.goal)
    }
    return list
  }
  const wave = made => { made.waves.push({ n: 9, x: made.canoes[1].x - 110, d: made.canoes[1].d - 100, dx: 0, born: made.step }) }
  const same = goals(() => {})
  assert.deepEqual(goals(wave), same, 'it has not seen that wave yet')
  assert.notDeepEqual(goals(made => {
    for (const picture of made.seen) picture[3] = [9, made.canoes[1].x - 110, picture[2][6] - 100, 5]
  }), same)
  // A reef above the picture isn't there for it yet.
  const above = made => { made.reefs.push({ x: made.canoes[1].x, d: made.cam + 540 + 60, w: 40, r: 40 }) }
  assert.deepEqual(goals(above), same)
  assert.notDeepEqual(goals(made => { made.reefs.push({ x: made.canoes[1].x, d: made.cam + 440, w: 40, r: 40 }) }), same)
})

test('the last line says why: from behind, neck and neck, every race, by a little, or simply fastest', async () => {
  const end = async (list, { close = false } = {}) => {
    const t = await table({ players: list[0].length })
    t.waitForDeadline()
    for (const places of list) {
      if (places === 'skip') {
        t.skip()
        continue
      }
      const { stageNumber, lastNow } = t.room.getState()
      const outcome = { places, close: close && places === list.at(-1) }
      assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome }, lastNow).ok)
      t.waitForDeadline()
    }
    return t.view().moment
  }
  assert.deepEqual(await end([[1, 2, 3], [2, 1, 3], [3, 1, 2]]), { text: 'The fastest canoe on the water', ids: ['p2'] })
  assert.deepEqual(await end([[1, 2, 3], [1, 2, 3], [3, 1, 2]]), { text: 'Came from behind in the last race!', ids: ['p2'] })
  // Level on points. Only a close finish between the two of them was neck and neck.
  const twoEasyOnes = [[1, 2], [1, 2], [2, 1]]
  assert.deepEqual(await end(twoEasyOnes), { text: 'All square! You share it!', ids: ['p1', 'p2'] })
  assert.deepEqual(await end(twoEasyOnes, { close: true }), { text: 'Neck and neck to the end!', ids: ['p1', 'p2'] })
  assert.deepEqual(await end([[1, 2], [2, 1], 'skip'], { close: true }), { text: 'All square! You share it!', ids: ['p1', 'p2'] })
  const everyone = await end([[2, 1, 4, 3], [2, 1, 4, 3], [3, 4, 1, 2]], { close: true })
  assert.deepEqual(everyone, { text: 'All square! You share it!', ids: ['p1', 'p2', 'p3', 'p4'] }, 'close, but not for all of them')
  assert.deepEqual(await end([[1, 2], [1, 2], [1, 2]]), { text: 'Won every race!', ids: ['p1'] })
  assert.deepEqual(await end([[1, 2, 3, 4], [2, 3, 1, 4], [2, 1, 3, 4]]), { text: 'Won by just 1 point!', ids: ['p1'] })
  assert.deepEqual(await end([[1, 2, 3, 4], [1, 2, 3, 4], [3, 1, 4, 2]]), { text: 'Came from behind in the last race!', ids: ['p2'] })
  assert.deepEqual(await end([[1, 2, 4, 3], [1, 3, 2, 4], [2, 1, 3, 4]]), { text: 'Won by just 3 points!', ids: ['p1'] })
})

test('nobody is left: the game ends with a kind line for the races so far', async () => {
  // In the race after `list`, `leaves` goes home and then every other phone goes off.
  const cut = async (list, { players = 3, leaves = null } = {}) => {
    const t = await table({ players })
    t.waitForDeadline()
    for (const places of list) {
      if (places === 'skip') {
        t.skip()
        continue
      }
      const { stageNumber, lastNow } = t.room.getState()
      assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome: { places, close: false } }, lastNow).ok)
      t.waitForDeadline()
    }
    assert.equal(t.tv().step, 'race')
    const scores = t.scores()
    if (leaves) {
      t.leave(leaves)
      assert.equal(t.view().stage, 'playing', 'the others race on')
      delete scores[leaves]
    }
    for (const id of t.players()) t.lock(id)
    t.wait(10_000)
    t.wait(WAIT_MS)
    const { stage, endReason, moment, standings } = t.view()
    assert.deepEqual([stage, endReason], ['results', 'too-few-players'])
    assert.deepEqual(Object.fromEntries(standings.map(({ id, score }) => [id, score])), scores)
    return moment
  }
  // The first race never came to its end: no points, and nothing to say.
  assert.equal(await cut([]), null)
  assert.equal(await cut([], { leaves: 'p1' }), null)
  assert.deepEqual(await cut([[2, 1, 3]]), { text: 'First over the line!', ids: ['p2'] })
  assert.deepEqual(await cut([[2, 1, 3]], { leaves: 'p3' }), { text: 'First over the line!', ids: ['p2'] })
  // Whoever was first has left, so nobody here was first over the line.
  assert.deepEqual(await cut([[2, 1, 3]], { leaves: 'p2' }), { text: 'The fastest canoe on the water', ids: ['p1'] })
  assert.deepEqual(await cut([[1, 2, 3], [1, 3, 2]], { leaves: 'p3' }), { text: 'Won every race!', ids: ['p1'] })
  assert.deepEqual(await cut([[1, 2], [2, 1]], { players: 2 }), { text: 'All square! You share it!', ids: ['p1', 'p2'] })
  assert.deepEqual(await cut([[1, 2, 3, 4]], { players: 1 }), { text: 'You beat the computer 1 to 0.', ids: ['p1'] })
  assert.deepEqual(await cut([[1, 2, 3, 4], [2, 1, 3, 4]], { players: 1 }), { text: 'You and the computer won 1 each.', ids: ['p1'] })
  // A race that was skipped wasn't raced.
  assert.equal(await cut(['skip']), null)
  assert.equal(await cut(['skip', 'skip']), null)
  assert.deepEqual(await cut(['skip', [2, 1, 3]]), { text: 'First over the line!', ids: ['p2'] })
  assert.deepEqual(await cut([[2, 1, 3], 'skip']), { text: 'First over the line!', ids: ['p2'] })
  assert.deepEqual(await cut(['skip', [2, 1, 3, 4]], { players: 1 }), { text: 'The computer won 1 to 0.', ids: ['p1'] })

  const t = await table({ players: 2 })
  t.leave('p1')
  t.leave('p2')
  assert.notEqual(t.view().stage, 'playing')
})

test('after the first race whoever has the most points starts at the back', () => {
  const totals = { a: 8, b: 1, c: 5 }
  assert.deepEqual(open(['a', 'b', 'c'], { totals }).world.canoes.map(({ d }) => d), [-60, -60, -60])
  const [a, b, c] = open(['a', 'b', 'c'], { race: 2, totals }).world.canoes.map(({ d }) => d)
  assert.ok(b > c && c > a, `${a} ${b} ${c}`)
  const [d, e] = open(['a', 'b'], { race: 3, totals: { a: 9, b: 9 } }).world.canoes.map(canoe => canoe.d)
  assert.equal(d, e)
})

test('a little player leans round a reef, scrapes for a moment only, and the TV is not told who that is', async () => {
  const past = little => {
    let scraped = 0
    for (let x = 380; x <= 580; x += 20) {
      const round = started(['a', 'b'], { reefs: [{ x: 480, d: 900, w: 20, r: 60 }], little: little ? ['a'] : [] })
      put(round.world.canoes[0], x, 500)
      put(round.world.canoes[1], 860, 500)
      round.world.cam = 160
      for (let i = 0; i < 160; i++) {
        round.run(1, id => (id === 'a' ? at(x) : nobody))
        if (round.world.canoes[0].scraped > 0) scraped += 1
      }
    }
    return scraped
  }
  assert.ok(past(true) < past(false) * 0.5, `${past(true)} ${past(false)}`)
  const t = await table({ players: 2, little: ['p2'] })
  assert.ok(!JSON.stringify(t.tv()).includes('little'))
})

test('a canoe starts at the same place on its phone and on the TV', async () => {
  for (const players of [2, 5, 8]) {
    const t = await table({ players, seed: players })
    assert.equal(t.phone('p1').start, null)
    t.waitForDeadline()
    playLiveRound(t, still, {
      onStep(tick, round) {
        if (tick !== 1) return
        const [, , canoes] = JSON.parse(round.frame(0).json).f
        t.players().forEach((id, i) => assert.ok(Math.abs(at(canoes[i * 5]).x - t.phone(id).start * 0.7) < 0.05, id))
      },
    })
  }
})

test('the start lanes are shuffled: another order for another race, and nobody is stuck in one lane', async () => {
  const orders = new Set()
  const lanes = [new Set(), new Set(), new Set()]
  for (let seed = 1; seed <= 20; seed++) {
    const t = await table({ players: 3, seed })
    t.waitForDeadline()
    for (let race = 1; race <= 3; race++) {
      const across = t.players().map(id => t.phone(id).start)
      const order = across.map(x => [...across].sort((a, b) => a - b).indexOf(x))
      assert.deepEqual([...order].sort(), [0, 1, 2], 'a lane each')
      orders.add(order.join())
      order.forEach((lane, i) => lanes[i].add(lane))
      t.skip()
    }
  }
  assert.equal(orders.size, 6)
  assert.deepEqual(lanes.map(({ size }) => size), [3, 3, 3])
})

test('"So close!" is for the phone too, and only after a close finish', async () => {
  for (const close of [true, false]) {
    const t = await table({ players: 2 })
    t.waitForDeadline()
    assert.equal(t.phone('p2').close, false)
    const { stageNumber, lastNow } = t.room.getState()
    assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome: { places: [1, 2], close } }, lastNow).ok)
    assert.deepEqual([t.tv().close, t.phone('p2').close], [close, close])
  }
})

test('behind the finish eight canoes make room for each other, wherever they came in', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  for (const x of [LEAST_X, 480, MOST_X]) {
    const round = started(ids)
    round.world.canoes.forEach((canoe, i) => put(canoe, x, LENGTH - 60 - i * 30))
    round.world.cam = LENGTH - 380
    while (over(round.world) === null) round.run(1, () => at(x))
    const row = round.world.canoes.map(canoe => canoe.x).sort((a, b) => a - b)
    for (let i = 1; i < row.length; i++) assert.ok(row[i] - row[i - 1] > 60, `${x}: ${row.map(Math.round)}`)
    assert.ok(row[0] >= LEAST_X && row.at(-1) <= MOST_X)
  }
  // With room to spare it still goes where the thumb is.
  const round = started(['a', 'b'])
  put(round.world.canoes[0], 300, LENGTH - 20)
  put(round.world.canoes[1], 700, LENGTH - 600)
  round.world.cam = LENGTH - 380
  round.run(60, id => at(id === 'a' ? 420 : 700))
  assert.ok(Math.abs(round.world.canoes[0].x - 420) < 5, String(round.world.canoes[0].x))
})

test('the same seed and the same thumbs give the same race', async () => {
  const play = async seed => {
    const t = await table()
    t.waitForDeadline()
    return playLiveRound(t, wander(9), { seed })
  }
  assert.deepEqual(await play(3), await play(3))
})

test('the busiest moment fits in a frame: eight canoes bumping, scraping and riding on wild water', () => {
  let most = 0
  for (let seed = 1; seed <= 5; seed++) {
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`)
    const round = open(ids, { water: 'wild', seed, reefs: null, waves: true })
    while (over(round.world) === null) {
      // Everyone to the same place, and to the other side again.
      round.run(1, () => at(round.world.step % 80 < 40 ? 300 : 660))
      most = Math.max(most, JSON.stringify(frame(round.world, round.world.step - 4)).length)
    }
    // Every event there is, from everyone, in the same step.
    round.world.events = ids.flatMap((_, i) => Object.values(EVENTS).map(event => [round.world.step, event, i]))
    most = Math.max(most, JSON.stringify(frame(round.world, round.world.step - 1)).length)
  }
  assert.ok(most <= MAX_FRAME_BYTES * 0.7, `${most} bytes`)
})

test('the whole scene with its numbers stays small: eight canoes, wild water, at any moment', async () => {
  let most = 0
  for (let seed = 1; seed <= 5; seed++) {
    const t = await table({ players: 8, seed, options: { water: 'wild' } })
    t.waitForDeadline()
    playLiveRound(t, wander(seed), { seed, onStep: (tick, round) => { most = Math.max(most, Buffer.byteLength(round.scene().json)) } })
  }
  assert.ok(most <= MAX_SCENE_BYTES / 10, `${most} bytes`)
})

test('equal people are equal: nobody wins too often, and the leader after two races can still lose', () => {
  const games = Math.min(400, Math.max(30, GAMES))
  for (const players of [3, 8]) {
    const ids = Array.from({ length: players }, (_, i) => `p${i}`)
    const wins = Object.fromEntries(ids.map(id => [id, 0]))
    let led = 0
    let lost = 0
    for (let seed = 1; seed <= games; seed++) {
      const after = races(ids, { seed })
      const winners = leaders(after[2].totals)
      for (const id of winners) wins[id] += 1 / winners.length
      const [leader, ...others] = leaders(after[1].totals)
      if (others.length > 0) continue
      led += 1
      if (!winners.includes(leader)) lost += 1
    }
    const most = Math.max(...Object.values(wins))
    assert.ok(most < games / players * (games < 400 ? 3 : 2), `${players}: ${JSON.stringify(wins)}`)
    assert.ok(lost / led >= 0.2, `${players}: the leader lost ${lost} of ${led}`)
  }
})

test(`${GAMES} games for each number of players end, with points that add up`, async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const t = await table({ players, seed, little: seed % 3 === 0 ? ['p1'] : [], options: { water: ['calm', 'normal', 'wild'][seed % 3] } })
      const random = mulberry32(seed * 31 + players)
      function trouble() {
        if (seed % 2 === 0) return // Every other game has some trouble in it.
        const ids = t.players()
        const id = ids[Math.floor(random() * ids.length)]
        const chance = random()
        if (chance < 0.0004) t.leave(id)
        else if (chance < 0.001) t.lock(id)
        else if (chance < 0.002) t.unlock(id)
        else if (chance < 0.0024 && ids.length < 8) t.join()
        else if (chance < 0.0026) t.skip()
      }
      const playing = () => t.room.getState().status === 'playing'
      for (let races = 0; playing();) {
        if (t.tv().step !== 'race') {
          t.waitForDeadline()
          continue
        }
        races += 1
        assert.ok(races <= 3)
        const { canoes, double } = t.tv()
        const before = t.scores()
        const outcome = playLiveRound(t, wander(seed * races), { seed: seed * races, onStep: trouble })
        if (!playing()) break
        canoes.forEach(({ id }, i) => {
          if (!t.players().includes(id)) return
          const got = outcome === null ? 0 : pointsFor(outcome.places[i], canoes.length) * (double ? 2 : 1)
          assert.equal(t.scores()[id], (before[id] ?? 0) + got, `${players} players, seed ${seed}, race ${races}`)
        })
      }
      if (t.room.getState().status !== 'closed') assert.equal(t.view().stage, 'results') // Closed: the last one left.
    }
  }
})
