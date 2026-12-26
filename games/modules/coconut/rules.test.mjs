import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, MAX_SCENE_BYTES } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import { REACT_STEPS, firstStrength, nextStrength } from '../../rivals.mjs'
import { makePerson } from '../../try/bots.mjs'
import bot from './bot.test.mjs'
import {
  EVENTS, GIANT, KINDS, LITTLE_SOLO, MOST_GULLS, MOST_THINGS, PLAY_STEPS, RAIN_STEPS, STAR_MARKS, WAIT_STEPS, advance, asNearOf, finished, frame, heightOf, over, scene, skip, start, step, tv, world,
} from './rules.mjs'

const GAMES = Number(process.env.COCONUT_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })
const still = () => null
const wander = seed => {
  const random = mulberry32(seed)
  const thumbs = {}
  return id => {
    if (!thumbs[id] || random() < 0.05) thumbs[id] = { x: random() * 2 - 1, y: 0, down: false }
    return random() < 0.02 ? null : thumbs[id]
  }
}

// A wave without a room, for a look at the world itself.
const nobody = { x: 0, y: 0, held: false, away: false }
const to = x => ({ x: (x - 480) / 432 * 0.8, y: 0, held: true, away: false }) // the thumb that sends a basket to x
const seatsOf = players => players.map(({ id, little = false }) => ({ id, little, connected: true, away: false }))
function open(players, { waves = 'three', play = 'together', wave = 1, seed = 1, totals = {}, stats = {}, quiet = true } = {}) {
  const random = mulberry32(seed)
  const seats = seatsOf(players)
  const { state } = start({ seats, options: { waves, play }, now: 0 })
  const playing = { ...advance({ ...state, wave: wave - 1, totals, stats }, { seats, now: 0 }).state }
  const made = world(playing, { random })
  if (quiet) Object.assign(made, { nextCoconut: Infinity, nextGull: Infinity, giantAt: null })
  return { world: made, state: playing, random, seats, baskets: made.baskets, run(steps, thumb = () => nobody) {
    for (let i = 0; i < steps; i++) {
      const inputs = Object.fromEntries(made.baskets.map(({ id }) => [id, thumb(id)]).filter(([, input]) => input))
      step(made, inputs, random)
    }
    return this
  } }
}
const pair = [{ id: 'a' }, { id: 'b' }]
const eight = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` }))
const drop = (world, kind, x) => world.things.push({ kind, x, way: 0, age: 0 })
const eventsOf = world => world.events.map(([, event, who]) => [event, who])
const FALLS = 130 // steps in which anything has come down

test('three waves together: ready, play, the count, the points, and a title for everybody', async () => {
  const t = await table({ players: 3 })
  assert.deepEqual([t.tv().step, t.tv().together, t.tv().pill], ['ready', true, ''])
  t.waitForDeadline()
  let load = 0
  for (let wave = 1; wave <= 3; wave++) {
    assert.equal(t.tv().step, 'play')
    assert.equal(t.tv().pill, wave === 3 ? 'Last wave!' : `Wave ${wave} of 3`)
    const before = t.scores()
    const { players } = playLiveRound(t, wander(wave))
    const caught = players.map(player => player.caught)
    assert.equal(t.tv().step, 'tally')
    assert.deepEqual(t.tv().caught, caught)
    assert.equal(t.tv().before, load)
    load += caught.reduce((sum, n) => sum + n, 0)
    assert.equal(t.tv().load, load, 'everything is in the canoe')
    assert.deepEqual(t.scores(), before, 'no score before the TV has counted')
    assert.deepEqual([t.phone('p1').caught, t.phone('p1').total, t.phone('p1').first], [null, null, false])
    t.waitForDeadline()
    assert.equal(t.tv().step, wave === 3 ? 'titles' : 'count')
    assert.deepEqual(t.scores(), { p1: before.p1 + caught[0], p2: before.p2 + caught[1], p3: before.p3 + caught[2] })
    assert.equal(t.phone('p2').caught, caught[1])
    if (wave < 3) t.waitForDeadline()
  }
  const { titles } = t.tv()
  assert.deepEqual(titles.map(({ id }) => id), ['p1', 'p2', 'p3'])
  assert.deepEqual([t.phone('p2').title, t.phone('p2').note], [titles[1].title, titles[1].note])
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.deepEqual(t.view().standings.map(({ place, note }) => [place, note]), titles.map(({ title }) => [null, title]), 'nobody is ranked')
  assert.deepEqual(t.view().moment.ids, ['p1', 'p2', 'p3'])
})

test('for yourself: points decide, and nobody is told the counts while it rains', async () => {
  const t = await table({ players: 3, options: { play: 'solo' } })
  t.waitForDeadline()
  assert.equal(t.tv().together, false)
  const seen = new Set()
  playLiveRound(t, wander(4), { onStep(tick, round) {
    if (tick % 15) return
    const [[phase, seconds], baskets, , , load] = JSON.parse(round.frame(tick).json).f
    const counts = baskets.filter((_, i) => i % 3 === 2)
    const secret = phase === 2 || (phase === 1 && seconds <= RAIN_STEPS / 30)
    assert.equal(counts.every(n => n === -1), secret, `${phase} ${seconds}`)
    assert.equal(load.length === 0, secret)
    seen.add(secret)
  } })
  assert.equal(seen.size, 2)
  playLiveGame(t, wander(5))
  const { standings, moment } = t.view()
  assert.equal(standings[0].place, 1)
  assert.ok(standings[0].score >= standings[1].score && standings[1].score >= standings[2].score)
  assert.ok(moment.text)
})

test('settings: one, three or five waves', async () => {
  for (const [waves, count] of [['one', 1], ['three', 3], ['five', 5]]) {
    const t = await table({ players: 2, options: { waves } })
    let played = 0
    let last
    while (t.view().stage !== 'results') {
      if (t.tv().step === 'play') {
        played += 1
        last = t.tv().last
        playLiveRound(t, still)
      } else t.waitForDeadline()
    }
    assert.deepEqual([played, last], [count, true])
  }
})

test('a game at the normal setting takes 2:30 to 3:15, in both ways to play', async () => {
  for (const play of ['together', 'solo']) {
    const t = await table({ players: 5, options: { play } })
    const began = t.room.getState().lastNow
    let live = 0
    playLiveGame(t, wander(4), { onStep: () => { live += 1 } })
    const seconds = (t.room.getState().lastNow - began) / 1000 + live / 30
    assert.ok(seconds >= bot.length[0] && seconds <= bot.length[1], `${play}: ${seconds} s`)
  }
})

test('a basket goes where the thumb is, in the first three seconds too, and stays when it lets go', () => {
  const round = open(pair)
  const [a] = round.baskets
  round.run(80, id => (id === 'a' ? to(800) : nobody))
  assert.ok(Math.abs(a.x - 800) < 3, String(a.x))
  round.run(30)
  assert.ok(Math.abs(a.x - 800) < 3)
  round.run(5, () => to(100))
  assert.ok(a.x > 700, 'and it never jumps')
})

test('the whole beach is within 70% of the thumb\'s way', () => {
  const round = open(pair)
  round.run(80, id => ({ ...nobody, held: true, x: (id === 'a' ? -1 : 1) * 0.7 * 1.15 }))
  assert.deepEqual(round.baskets.map(({ x }) => Math.round(x)), [48, 912])
})

test('a coconut is 1 and a golden one is 5', () => {
  const round = open([{ id: 'a' }])
  round.run(WAIT_STEPS, () => to(300))
  drop(round.world, KINDS.coconut, 310)
  round.run(FALLS, () => to(300))
  assert.equal(round.baskets[0].caught, 1)
  drop(round.world, KINDS.golden, 270)
  round.run(FALLS, () => to(300))
  assert.deepEqual([round.baskets[0].caught, round.baskets[0].golden], [6, 1])
})

test('a coconut nobody caught hops once, and can still be saved', () => {
  const missed = open([{ id: 'a' }])
  missed.run(WAIT_STEPS, () => to(100))
  drop(missed.world, KINDS.coconut, 600)
  const events = []
  for (let i = 0; i < FALLS + 40; i++) {
    missed.run(1, () => to(100))
    events.push(...missed.world.events.filter(([at]) => at === missed.world.step).map(([, event]) => event))
  }
  assert.deepEqual(events, [EVENTS.bounced, EVENTS.lost])
  assert.equal(missed.world.things.length, 0)

  const saved = open([{ id: 'a' }])
  saved.run(WAIT_STEPS, () => to(300))
  drop(saved.world, KINDS.coconut, 600)
  while (!saved.world.things.some(({ way }) => way !== 0)) saved.run(1, () => to(300))
  const [{ x, way }] = saved.world.things
  saved.run(60, () => to(x + way * 38))
  assert.deepEqual([saved.baskets[0].caught, saved.baskets[0].saves], [1, 1])
  assert.deepEqual(eventsOf(saved.world).at(-1), [EVENTS.saved, 0])
})

test('two baskets under one coconut: the nearer middle, then the one with fewer, then they take turns', () => {
  const who = (ax, bx, caught = [0, 0], more = 0) => {
    const round = open(pair)
    round.run(WAIT_STEPS + more)
    Object.assign(round.baskets[0], { x: ax, caught: caught[0], playing: true })
    Object.assign(round.baskets[1], { x: bx, caught: caught[1], playing: true })
    drop(round.world, KINDS.coconut, 480)
    round.run(FALLS)
    return round.baskets.findIndex(({ caught: n }, i) => n > caught[i])
  }
  assert.equal(who(470, 495), 0)
  assert.equal(who(455, 490), 1)
  assert.equal(who(470, 490, [7, 3]), 1)
  assert.equal(who(470, 490, [3, 7]), 0)
  assert.notEqual(who(470, 490, [3, 3], 0), who(470, 490, [3, 3], 1))
})

test('for yourself, two middles that are nearly as near: the one with fewer in the whole game gets it', () => {
  const most = asNearOf(2)
  const who = (ax, bx, totals, { play = 'solo', kind = KINDS.coconut, busy = true } = {}) => {
    const round = open(pair, { play, wave: 2, totals: { a: totals[0], b: totals[1] } })
    round.run(WAIT_STEPS)
    Object.assign(round.baskets[0], { x: ax, playing: true, movedAt: Infinity })
    Object.assign(round.baskets[1], { x: bx, playing: true, movedAt: busy ? Infinity : 0 })
    drop(round.world, kind, 480)
    round.run(FALLS)
    return round.baskets.findIndex(({ caught, crabs }) => caught + crabs > 0)
  }
  assert.equal(who(480, 480 + most, [30, 20]), 1)
  assert.equal(who(480, 480 - most, [30, 20]), 1, 'on both sides')
  assert.equal(who(470, 491 + most, [30, 20]), 0, 'a plain difference counts, whoever is behind')
  assert.equal(who(480, 480 + most, [20, 30]), 0)
  assert.equal(who(476, 487, [20, 20]), 0, 'as many: the nearer one')
  assert.equal(who(476, 487, [30, 20]), 1)
  assert.equal(who(476, 487, [30, 20], { busy: false }), 0, 'nobody is helped who just sits there')
  assert.equal(who(476, 487, [30, 20], { kind: KINDS.crab }), 0, 'a crab only looks who is nearer')
  assert.equal(who(476, 487, [30, 20], { play: 'together' }), 0, 'and together it is the nearer one, always')
  for (let players = 2; players <= 8; players++) {
    const { asNear, half } = open(eight.slice(0, players), { play: 'solo' }).world
    assert.ok(asNear * 2 < half, `${players}: never half of the way to a basket's edge`)
  }
})

test('a crab tips the basket for two seconds, and nothing is lost', () => {
  const round = open(pair)
  round.run(WAIT_STEPS, id => to(id === 'a' ? 300 : 800))
  round.baskets[0].caught = 9
  drop(round.world, KINDS.crab, 300)
  while (round.baskets[0].tipped === 0) round.run(1, id => to(id === 'a' ? 300 : 800))
  assert.deepEqual([round.baskets[0].caught, round.baskets[0].crabs], [9, 1])
  assert.equal(frame(round.world, 0)[1][1] & 1, 1, 'the TV knows')
  round.world.things.push({ kind: KINDS.coconut, x: 300, way: 0, age: 50 })
  round.run(40, id => to(id === 'a' ? 300 : 800))
  assert.equal(round.baskets[0].caught, 9, 'a tipped basket catches nothing')
  round.run(20)
  assert.equal(round.baskets[0].tipped, 0)
  drop(round.world, KINDS.crab, round.baskets[0].x)
  round.world.things[0].age = 60
  round.run(25)
  assert.equal(round.baskets[0].crabs, 1, 'and no second crab at once')
})

test('a gull drops its crab where it meant to, and never over a little player', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const round = open([{ id: 'a' }, { id: 'b', little: true }], { seed, wave: 2 })
    round.run(WAIT_STEPS, id => to(id === 'a' ? 200 : 700))
    round.world.nextGull = 0
    round.run(1)
    const [gull] = round.world.gulls
    if (!gull) continue
    assert.ok(Math.abs(gull.drop - 700) >= 150, String(gull.drop))
    round.world.nextGull = Infinity
    while (gull.full) round.run(1)
    assert.ok(Math.abs(round.world.things[0].x - gull.drop) <= 4)
  }
})

test('a little player: a wider basket, and crabs step aside', () => {
  const round = open([{ id: 'a' }, { id: 'b', little: true }])
  assert.ok(round.baskets[1].half > round.baskets[0].half * 1.3)
  const solo = open([{ id: 'a' }, { id: 'b', little: true }], { play: 'solo' }).baskets
  assert.equal(solo[1].half, Math.round(solo[0].half * LITTLE_SOLO), 'wider still for yourself')
  round.run(WAIT_STEPS, id => to(id === 'a' ? 200 : 600))
  drop(round.world, KINDS.crab, 640)
  round.run(FALLS, id => to(id === 'a' ? 200 : 600))
  assert.equal(round.baskets[1].crabs, 0)
  drop(round.world, KINDS.crab, 240)
  round.run(FALLS, id => to(id === 'a' ? 200 : 600))
  assert.equal(round.baskets[0].crabs, 1, 'the other one catches it')
})

test('no view says who is little', async () => {
  const t = await table({ players: 2, little: ['p2'] })
  assert.ok(!JSON.stringify([t.view(), t.view('p1')].map(view => view.panel)).includes('little'))
})

test('the last nine seconds: it rains, and no more gulls come', () => {
  const count = steps => {
    let n = 0
    for (let seed = 1; seed <= 20; seed++) {
      const round = open(pair, { seed, quiet: false, wave: 2 })
      round.run(WAIT_STEPS)
      round.world.step += steps
      Object.assign(round.world, { nextCoconut: 0, nextGull: 0 })
      let gulls = 0
      for (let i = 0; i < 150; i++) {
        round.run(1)
        n += round.world.things.filter(({ age, way, kind }) => age === 1 && way === 0 && kind !== KINDS.crab).length
        gulls += round.world.gulls.length
      }
      if (steps > PLAY_STEPS - RAIN_STEPS) assert.equal(gulls, 0)
    }
    return n
  }
  assert.ok(count(PLAY_STEPS - RAIN_STEPS + 1) > count(300) * 1.4)
})

test('the giant one ends the last wave: for everybody under it together, for one for yourself', () => {
  const end = play => {
    const round = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { play, wave: 3 })
    round.run(WAIT_STEPS)
    round.world.giantAt = round.world.step + 1
    round.run(1)
    const [{ kind, x }] = round.world.things
    assert.equal(kind, KINDS.giant)
    round.run(150, id => to({ a: x, b: x + 40, c: x < 480 ? 900 : 60 }[id]))
    return round.baskets.map(({ caught }) => caught)
  }
  assert.deepEqual(end('together'), [GIANT, GIANT, 0])
  assert.deepEqual(end('solo'), [GIANT, 0, 0])
  for (const wave of [1, 2]) assert.equal(world(open(pair, { wave }).state, { random: () => 0.5 }).giantAt, null)
})

test('what is still in the air when the clock ends can be caught, and then the wave is over', () => {
  const round = open(pair)
  round.run(WAIT_STEPS + PLAY_STEPS - 1, () => to(480))
  drop(round.world, KINDS.coconut, 480)
  round.run(2, () => to(480))
  assert.deepEqual(frame(round.world, round.world.step)[0].slice(0, 2), [2, 0])
  while (over(round.world) === null) round.run(1, () => to(480))
  assert.equal(round.baskets.reduce((sum, { caught }) => sum + caught, 0), 1)
})

test('the stars: at 40%, 70% and all of a full canoe, and a star is never lost', () => {
  assert.deepEqual(STAR_MARKS, [0.4, 0.7, 1])
  const round = open(pair)
  round.run(WAIT_STEPS + 1)
  const goal = frame(round.world, 0)[4][1]
  const starsAt = part => {
    round.baskets[0].caught = Math.ceil(goal * part) + 1
    round.run(1)
    return frame(round.world, 0)[4][2]
  }
  assert.deepEqual([0, 0.38, 0.41, 0.71, 1, 0.5].map(starsAt), [0, 0, 1, 2, 3, 3])
})

test('a basket catches nothing until its thumb first comes down in the wave, and asks for nothing', () => {
  const round = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
  const only = (...ids) => id => (ids.includes(id) ? to({ a: 200, b: 480, c: 760 }[id]) : nobody)
  const pale = () => round.baskets.map((_, i) => (frame(round.world, 0)[1][i * 3 + 1] & 16) > 0)
  assert.deepEqual(pale(), [true, true, true])
  round.run(WAIT_STEPS, only('a'))
  const before = frame(round.world, 0)[4][1]
  assert.deepEqual(pale(), [false, true, true])
  for (const x of [200, 480]) drop(round.world, KINDS.coconut, x)
  round.baskets[1].x = 480
  drop(round.world, KINDS.crab, 480)
  round.run(FALLS, only()) // A thumb that has been there and is gone again still catches.
  assert.deepEqual(round.baskets.map(({ caught, crabs }) => caught + crabs), [1, 0, 0])
  round.run(5 * 30, only('a'))
  const [, goal] = frame(round.world, 0)[4]
  assert.ok(goal < before * 0.95, `${goal} of ${before}`)
  drop(round.world, KINDS.coconut, 480)
  round.run(FALLS, only('a', 'b'))
  assert.equal(round.baskets[1].caught, 1, 'and from then on it does')
  assert.ok(frame(round.world, 0)[4][1] > goal, 'and it counts')
  while (over(round.world) === null) round.run(1, only('a'))
  const { needed } = over(round.world)
  const all = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
  while (over(all.world) === null) all.run(1, only('a', 'b', 'c'))
  assert.ok(needed < over(all.world).needed * 0.7)
})

test('nobody touches their phone: no star, no points, no gulls, and the wave ends as always', () => {
  for (const players of [1, 5, 8]) {
    const round = open(eight.slice(0, players), { quiet: false, wave: 3 })
    while (over(round.world) === null) round.run(1)
    assert.ok(round.world.step > WAIT_STEPS + PLAY_STEPS)
    assert.deepEqual([over(round.world).stars, over(round.world).needed], [0, 0])
    assert.ok(over(round.world).players.every(({ caught, crabs }) => caught + crabs === 0))
  }
})

test('for yourself, golden ones come down near the one with the least who plays, and crabs go for the leader', () => {
  const near = { golden: { a: 0, b: 0, c: 0 }, crab: { a: 0, b: 0, c: 0 } }
  const at = { a: 160, b: 480, c: 800 }
  for (let seed = 1; seed <= 60; seed++) {
    // c has the least, but only sits there. b plays, with fewer than a.
    const round = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { play: 'solo', wave: 2, seed, totals: { a: 40, b: 20, c: 10 } })
    round.run(WAIT_STEPS - 30, id => to(at[id]))
    for (let n = 0; n < 200; n++) {
      if (n % 10 === 0) Object.assign(round.world, { nextCoconut: 0, gold: 1, nextGull: 0, gulls: [] })
      // Two of them never stop moving a little.
      round.run(1, id => to(at[id] + (id === 'c' ? 0 : n % 20 < 10 ? 25 : -25)))
      for (const { drop: x } of round.world.gulls) {
        if (n % 10 === 0) for (const id of 'abc') near.crab[id] += Math.abs(x - at[id]) < 90 ? 1 : 0
      }
      const newest = round.world.things.at(-1)
      if (newest?.kind === KINDS.golden && newest.age === 1 && newest.way === 0) for (const id of 'abc') near.golden[id] += Math.abs(newest.x - at[id]) < 90 ? 1 : 0
    }
  }
  assert.ok(near.golden.b > 3 * near.golden.a && near.golden.b > 3 * near.golden.c, JSON.stringify(near.golden))
  assert.ok(near.crab.a > 2 * near.crab.b && near.crab.a > 2 * near.crab.c, JSON.stringify(near.crab))
})

test('for yourself, somebody who sat out a wave is not paid back all of it in golden ones', () => {
  const goldenFor = (caught, played = { a: 1, b: 1 }) => {
    let near = 0
    for (let seed = 1; seed <= 60; seed++) {
      const stats = Object.fromEntries(Object.entries(played).map(([id, n]) => [id, { played: n }]))
      const round = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { play: 'solo', wave: 2, seed, totals: { a: 40, b: 20 }, stats })
      const at = { a: 160, b: 480, c: 800 }
      round.run(WAIT_STEPS, id => to(at[id] + (round.world.step % 20 < 10 ? 25 : -25)))
      round.baskets[2].caught = caught
      Object.assign(round.world, { nextCoconut: 0, gold: 1 })
      round.run(1, id => to(at[id]))
      near += Math.abs(round.world.things[0].x - at.c) < 90 ? 1 : 0
    }
    return near / 60
  }
  assert.ok(goldenFor(0) > 0.6, 'they still get help')
  assert.ok(goldenFor(8) < 0.4, 'and no more once they are close: 8 and half of 30 is more than 20')
  assert.ok(goldenFor(8, { a: 1, b: 1, c: 1 }) > 0.6, 'somebody who played and has 8 does')
  assert.ok(goldenFor(8, {}) > 0.6, 'and when the wave before was skipped nobody missed anything')

  const round = open([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { play: 'solo' })
  while (over(round.world) === null) round.run(1, id => (id === 'a' || (id === 'b' && round.world.step === WAIT_STEPS + PLAY_STEPS / 2) ? to(480) : nobody))
  assert.deepEqual(over(round.world).players.map(({ played }) => Math.round(played * 100) / 100), [1, 0.5, 0])
})

test('about as many golden ones fall in every game, so the stars are not a matter of luck', () => {
  for (const play of ['together', 'solo']) {
    const counts = Array.from({ length: 30 }, (_, seed) => {
      const round = open(eight.slice(0, 3), { play, wave: 2, seed: seed + 1, quiet: false })
      let golden = 0
      while (over(round.world) === null) {
        round.run(1, () => to(480))
        golden += round.world.things.filter(({ kind, way, age }) => kind === KINDS.golden && way === 0 && age === 1).length
      }
      return golden
    })
    assert.ok(Math.min(...counts) > 5 && Math.max(...counts) - Math.min(...counts) <= 4, `${play}: ${counts}`)
  }
})

// How full the canoe gets in whole games, for each number of players: standing still is no way to fill it.
test('together, steering fills the canoe: a thumb that never moves gets about one star, people who play two or three', () => {
  const games = Math.min(100, Math.max(12, GAMES / 4))
  const stars = (kinds, seed) => {
    const seats = seatsOf(kinds.map((kind, i) => ({ id: `p${i}`, little: kind === 'little' })))
    const random = mulberry32(seed)
    const people = kinds.map(typeName => ({ typeName, pick: n => Math.floor(random() * n), knows: () => random() < 0.75 }))
    let { state } = start({ seats, options: { waves: 'three', play: 'together' }, now: 0 })
    while (state.step !== 'titles') {
      let outcome
      if (state.step === 'play') {
        const made = world(state, { random })
        const first = made.baskets.map(({ x }) => to(x))
        const thumbs = {}
        while (over(made) === null) {
          if (made.step % 2 === 0) {
            const now = frame(made, made.step)
            seats.forEach(({ id }, i) => {
              thumbs[id] = kinds[i] === 'holds' ? first[i] : { ...bot.steer({ frame: now, state, id, me: people[i] }), held: true, away: false }
            })
          }
          step(made, thumbs, random)
        }
        outcome = over(made)
      }
      state = advance(state, { seats, now: 0, outcome }).state
    }
    return state.stars
  }
  const mean = kinds => Array.from({ length: games }, (_, seed) => stars(kinds, seed + 1)).reduce((sum, n) => sum + n, 0) / games
  for (const players of [2, 5, 8]) {
    const [holds, normal, good] = ['holds', 'normal', 'good'].map(kind => mean(new Array(players).fill(kind)))
    const all = `${players}: ${say([holds, normal, good])}`
    assert.ok(holds > 0.7 && holds < 1.3, all)
    assert.ok(normal >= 2 && normal < 2.6 && good >= 2, all)
  }
  assert.ok(mean(['little', 'little', 'little', 'normal', 'normal']) >= 2)
  assert.ok(mean(['slow']) >= 1, 'somebody slow, alone')
})

test('a full canoe grows with who plays, less for a little one, and not with the time', () => {
  const goal = players => tv(open(players).state, { seats: seatsOf(players) }).goal
  const people = n => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }))
  for (let n = 2; n <= 8; n++) assert.ok(goal(people(n)) > goal(people(n - 1)))
  assert.ok(goal([{ id: 'a' }, { id: 'b', little: true }]) < goal(pair))
  const round = open(pair)
  const all = new Set()
  while (over(round.world) === null) all.add(frame(round.run(1, () => to(480)).world, 0)[4][1])
  assert.equal(all.size, 1, [...all].join())
})

test('someone leaves: their coconuts stay in the canoe, and a full one is smaller from then on', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  const goals = []
  let theirs
  const { players } = playLiveRound(t, wander(3), { onStep(tick, round) {
    if (tick === 700) t.leave('p2')
    const [, baskets, , , load] = JSON.parse(round.frame(tick).json).f
    if (tick > 100) goals.push(load[1])
    if (tick === 705) theirs = baskets[5]
    if (tick > 705) assert.deepEqual([baskets[4] & 2, baskets[5]], [2, theirs])
  } })
  assert.ok(theirs > 0)
  assert.equal(players[1].caught, theirs)
  assert.equal(new Set(goals).size, 2)
  assert.ok(goals.at(-1) < goals[0])
  assert.equal(t.tv().load, players.reduce((sum, { caught }) => sum + caught, 0))
  assert.equal(t.tv().goal, goals.at(-1))
  t.waitForDeadline()
  assert.equal(t.scores().p2, undefined)
  t.waitForDeadline()
  assert.deepEqual(t.tv().baskets.map(({ id }) => id), ['p1', 'p3'])
  playLiveGame(t, wander(3))
  assert.deepEqual(t.view().standings.map(({ id }) => id), ['p1', 'p3'])
})

test('a locked phone keeps its place and colour, and its basket waits when they are away for long', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  const { slot } = t.phone('p2')
  t.lock('p2')
  playLiveRound(t, wander(5))
  t.unlock('p2')
  assert.equal(t.phone('p2').slot, slot)
  const round = open(pair)
  round.run(WAIT_STEPS, () => to(480))
  const goal = frame(round.world, 0)[4][1]
  drop(round.world, KINDS.coconut, 480)
  round.run(FALLS, () => ({ ...to(480), away: true }))
  assert.equal(round.baskets.reduce((sum, { caught }) => sum + caught, 0), 0)
  assert.ok(frame(round.world, 0)[4][1] < goal)
  drop(round.world, KINDS.coconut, 480)
  round.run(FALLS, () => to(480))
  assert.equal(round.baskets.reduce((sum, { caught }) => sum + caught, 0), 1, 'and they are back at once')
})

test('someone who missed the last wave still gets their title', async () => {
  const t = await table({ players: 3 })
  let waves = 0
  while (t.tv().step !== 'titles') {
    if (t.tv().step !== 'play') {
      if (t.tv().step === 'count' && waves === 2) {
        t.lock('p3')
        t.wait(2_900)
      }
      t.waitForDeadline()
      continue
    }
    waves += 1
    playLiveRound(t, wander(waves))
  }
  assert.ok(t.tv().titles.some(({ id, slot }) => id === 'p3' && slot === 2))
  t.unlock('p3')
  assert.equal(t.phone('p3').title, t.tv().titles[2].title)
})

test('a latecomer plays at once while the TV explains, and otherwise from the next wave', async () => {
  const t = await table({ players: 2 })
  const early = t.join()
  assert.equal(t.phone(early).step, 'ready')
  t.waitForDeadline()
  let late
  playLiveRound(t, wander(6), { onStep(tick) { if (tick === 200) late = t.join() } })
  const { goal } = t.tv()
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late).step, 'play')
  assert.equal(new Set(t.tv().baskets.map(({ slot }) => slot)).size, 4, 'a colour each')
  assert.ok(t.tv().goal > goal, 'and the canoe has room for more')
})

test('together, somebody alone fills the canoe with the marks for one, and no computer plays, also with Always', async () => {
  for (const rivals of ['alone', 'friends']) {
    const alone = await table({ players: 1, options: { rivals } })
    assert.deepEqual([alone.tv().together, alone.tv().baskets.length], [true, 1])
    const two = await table({ players: 2, options: { rivals } })
    assert.equal(two.tv().baskets.length, 2)
    assert.ok(alone.tv().goal < two.tv().goal * 0.55)
    playLiveGame(alone, wander(2))
    assert.ok(alone.view().moment.text)
    assert.doesNotMatch(alone.view().moment.text, /computer/)
  }
  const later = await table({ players: 1 })
  later.join()
  assert.equal(later.tv().baskets.length, 2, 'whoever comes in fills it too')
})

const rivalsOf = t => t.tv().baskets.filter(({ id }) => id === null)
const endWave = (t, caught) => {
  const { stageNumber, lastNow } = t.room.getState()
  const more = { golden: 0, saves: 0, reach: 0, rain: 0, quick: 0, close: 0, crabs: 0, feet: 0, played: 1 }
  const outcome = { needed: 10, stars: 0, players: caught.map(n => ({ caught: n, ...more })) }
  assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome }, lastNow).ok)
  assert.equal(t.tv().against, null, 'the TV counts first')
  t.waitForDeadline()
}

test('for yourself, one player gets three baskets to play against, and the end says who won', async () => {
  const end = async waves => {
    const t = await table({ players: 1, options: { play: 'solo' } })
    assert.deepEqual(t.tv().baskets.map(({ id, name }) => name ?? id), ['p1', 'Salty', 'Sandy', 'Shelly'])
    t.waitForDeadline()
    for (const caught of waves) {
      endWave(t, caught)
      assert.deepEqual(t.tv().had, [0, 0, 0, 0], 'each wave starts from nothing')
      assert.equal(t.phone('p1').first, caught[0] === Math.max(...caught))
      t.waitForDeadline()
    }
    assert.equal(t.view().standings.length, 1)
    return [t.view().moment.text, t.view().standings[0].place]
  }
  assert.deepEqual(await end([[30, 20, 20, 10], [20, 30, 20, 10], [30, 20, 25, 10]]), ['You beat the computer 2 to 1.', 1])
  assert.deepEqual(await end([[90, 20, 20, 10], [20, 30, 20, 10], [20, 20, 25, 10]]), ['The computer won 2 to 1.', null])
})

test('after a game together with more people, somebody alone starts as if for the first time', async () => {
  const play = async together => {
    const t = await table({ players: 1, options: { play: 'solo', waves: 'three' } })
    const set = value => assert.ok(t.room.dispatch({ type: 'set-up', game: 'coconut', key: 'play', value }, t.room.getState().lastNow).ok)
    const all = caught => {
      while (t.view().stage !== 'results') {
        if (t.tv().step === 'play') endWave(t, caught)
        else t.waitForDeadline()
      }
    }
    all([90, 1, 1, 1])
    if (together) {
      set('together')
      t.join()
      t.again()
      all([10, 10])
      t.leave('p2')
      set('solo')
    }
    t.again()
    return t.state().against.strength
  }
  assert.deepEqual([await play(false), await play(true)], [0.71, 0.35])
})

test('they go when a second person plays, come back when that one leaves, and with Always fill up to four', async () => {
  const t = await table({ players: 1, options: { play: 'solo' } })
  t.waitForDeadline()
  t.join()
  assert.equal(rivalsOf(t).length, 3, 'not in the middle of a wave')
  endWave(t, [30, 20, 20, 10])
  assert.deepEqual([t.tv().against, t.scores()], [[1, 0], { p1: 30, p2: 0 }])
  assert.equal(t.state().against.strength, 0.47)
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 0)
  t.leave('p2')
  endWave(t, [30, 20])
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 3)
  for (const [players, rivals] of [[1, 3], [2, 2], [3, 1], [4, 0], [8, 0]]) {
    const always = await table({ players, options: { play: 'solo', rivals: 'friends' } })
    assert.equal(rivalsOf(always).length, rivals)
    assert.equal(new Set(always.tv().baskets.map(({ slot }) => slot)).size, players + rivals)
  }
  // With more people the whole game counts, for the computer's baskets too.
  const always = await table({ players: 2, options: { play: 'solo', rivals: 'friends' } })
  always.waitForDeadline()
  endWave(always, [30, 20, 40, 10])
  assert.equal(always.tv().against, null)
  assert.equal(always.phone('p1').first, false)
  always.waitForDeadline()
  assert.deepEqual(always.tv().had, [30, 20, 40, 10])
  assert.deepEqual(always.scores(), { p1: 30, p2: 20 })
})

// Somebody alone for one wave. `strength` is the computer's.
function alone(seed, type, wave, strength, little = false) {
  const round = open([{ id: 'a', little }], { seed, wave, play: 'solo', quiet: false })
  round.world.strength = strength
  const me = makePerson(type, round.random)
  const seen = []
  let thumb = null
  while (over(round.world) === null) {
    seen.push(frame(round.world, round.world.step))
    if (seen.length > 4) seen.shift()
    if (round.world.step % 2 === 0) thumb = bot.steer({ frame: seen[0], state: round.state, id: 'a', me })
    step(round.world, { a: thumb ? { ...nobody, x: thumb.x, held: true } : nobody }, round.random)
  }
  const [mine, ...others] = over(round.world).players.map(({ caught }) => caught)
  return mine === Math.max(...others) ? null : mine > Math.max(...others)
}

test('weak, middling and strong thumbs against the computer', t => {
  const games = GAMES < 400 ? 14 : 200
  const shares = {}
  for (const [who, type, little, least, most] of [['weak', 'slow', false, 0.2, 0.55], ['middling', 'normal', false, 0.4, 0.68], ['strong', 'good', false, 0.55, 0.85], ['little', 'little', true, 0.35, 0.7]]) {
    let won = 0
    for (let game = 1; game <= games; game++) {
      let strength = firstStrength(little)
      for (let n = 0; n < 3; n++) {
        const result = alone(game * 977 + n, type, n + 1, strength, little)
        strength = nextStrength(strength, result, little)
        won += result ? 1 / games / 3 : 0
      }
    }
    shares[who] = `${Math.round(won * 100)}%`
    const slack = GAMES < 400 ? 0.2 : 0
    assert.ok(won > least - slack && won < most + slack, `${who}: ${won}`)
  }
  // The strength goes on from game to game, so its two ends must be out of reach of the strong and the weak.
  const share = (type, strength) => Array.from({ length: 45 }, (_, n) => alone(n * 331 + 5, type, n % 3 + 1, strength)).filter(Boolean).length / 45
  shares.ends = [share('slow', 0), share('good', 1)].map(n => `${Math.round(n * 100)}%`)
  assert.ok(share('slow', 0) > 0.5 && share('good', 1) < 0.62, JSON.stringify(shares))
  t.diagnostic(`waves won: ${JSON.stringify(shares)}`)
})

test('a computer basket knows only what the TV showed a quarter of a second ago, and is as big and as fast as any', () => {
  const goals = change => {
    const round = open([{ id: 'a' }], { play: 'solo' })
    round.world.strength = 1
    round.run(WAIT_STEPS + 40)
    const basket = round.baskets[1]
    basket.goal = basket.x
    change(round.world, basket)
    const list = []
    for (let i = 0; i < REACT_STEPS; i++) {
      basket.thinkAt = 0
      round.run(1)
      list.push(basket.goal)
    }
    return list
  }
  const same = goals(() => {})
  assert.deepEqual(goals((made, { x }) => { made.things.push({ kind: KINDS.golden, x: x + 100, way: 0, age: 30 }) }), same, 'it has not seen that yet')
  assert.notDeepEqual(goals((made, { x }) => { for (const picture of made.seen) picture[2] = [KINDS.golden, x + 100, 0, 30] }), same)

  const round = open([{ id: 'a' }], { play: 'solo', quiet: false })
  assert.equal(new Set(round.baskets.map(({ half }) => half)).size, 1)
  while (over(round.world) === null) {
    round.run(1)
    for (const { dx } of round.baskets) assert.ok(Math.abs(dx) <= 16)
  }
})

test('for yourself, the last player left gets the computer to play against in the next wave', async () => {
  const left = await table({ players: 2, options: { play: 'solo' } })
  left.waitForDeadline()
  playLiveRound(left, wander(2), { onStep(tick) { if (tick === 500) left.leave('p2') } })
  while (left.tv().step !== 'play') left.waitForDeadline()
  assert.equal(rivalsOf(left).length, 3)
  playLiveGame(left, wander(2))
  assert.match(left.view().moment.text, /^\d+ coconuts? caught!$/)
})

test('Skip: past the explaining, out of a wave without points, and never over the points', async () => {
  const t = await table({ players: 2 })
  t.skip()
  assert.equal(t.tv().step, 'play')
  t.skip()
  assert.deepEqual([t.tv().pill, t.tv().load], ['Wave 2 of 3', 0])
  playLiveRound(t, wander(1))
  assert.equal(t.view('p1').canSkip, false)
  assert.equal(t.skip().ok, false)
  t.waitForDeadline()
  t.skip()
  playLiveRound(t, wander(1))
  t.waitForDeadline()
  assert.equal(t.tv().step, 'titles')
  t.skip()
  assert.equal(t.view().stage, 'results')
  const none = await table({ players: 2, options: { waves: 'one' } })
  none.skip()
  none.skip()
  assert.equal(none.view().stage, 'results')
  assert.equal(none.view().moment, null, 'nothing was caught, so nothing is praised')
})

test('a skipped wave was not played: it gives no ending when everybody goes, and no words about it at the end', async () => {
  for (const play of ['together', 'solo']) {
    const goAway = async counted => {
      const t = await table({ players: 2, options: { play } })
      t.waitForDeadline()
      if (counted) {
        playLiveRound(t, wander(3))
        t.waitForDeadline()
        t.waitForDeadline()
      }
      const points = t.scores()
      t.skip()
      assert.equal(t.tv().step, 'play')
      assert.equal(playLiveRound(t, wander(4), { onStep(tick) {
        if (tick === 300) t.leave('p2')
        if (tick === 400) t.lock('p1')
        if (tick === 500) while (t.view().stage !== 'results') t.wait(5_000)
      } }), null)
      assert.equal(t.scores().p1, points.p1)
      return t.view()
    }
    assert.equal((await goAway(false)).moment, null, 'one wave skipped, one cut short: nothing was played')
    assert.deepEqual((await goAway(true)).moment.ids, ['p1'], 'but the wave before that was')
  }
  const seats = seatsOf(pair)
  const none = { golden: 0, saves: 0, reach: 0, rain: 0, quick: 0, close: 0, crabs: 0, feet: 0 }
  let { state } = start({ seats, options: { waves: 'three', play: 'solo' }, now: 0 })
  state = advance(state, { seats, now: 0 }).state
  for (const caught of [[30, 20], [10, 60]]) {
    state = advance(state, { seats, now: 0, outcome: { needed: 50, stars: 0, players: caught.map(n => ({ ...none, caught: n })) } }).state
    state = advance(state, { seats, now: 0 }).state
    state = advance(state, { seats, now: 0 }).state
  }
  state = skip(state, { seats, now: 0 }).state
  assert.deepEqual(finished(state, { seats, early: false }).moment, { text: 'Caught the most coconuts', ids: ['b'] })
})

test('nobody touches anything: the game still ends kindly', async () => {
  for (const play of ['together', 'solo']) {
    const t = await table({ players: 8, options: { play } })
    playLiveGame(t, still)
    assert.equal(t.view().stage, 'results')
    assert.equal(t.view().standings.length, 8)
  }
})

// One player is enough for this game, so it only ends early when nobody is left or every phone is away for long.
test('two players, one leaves for good and the other phone stays away: a kind ending with what there is so far', async () => {
  for (const play of ['together', 'solo']) {
    for (const wave of [1, 2, 3]) {
      const t = await table({ players: 2, options: { play } })
      let points = {}
      for (let n = 1; n < wave; n++) {
        t.waitForDeadline()
        playLiveRound(t, wander(n))
        t.waitForDeadline()
        points = t.scores()
      }
      t.waitForDeadline()
      assert.equal(t.tv().pill, wave === 3 ? 'Last wave!' : `Wave ${wave} of 3`)
      const outcome = playLiveRound(t, wander(9), { onStep(tick) {
        if (tick === 300) t.leave('p2')
        if (tick === 600) t.lock('p1')
        if (tick === 700) while (t.view().stage !== 'results') t.wait(5_000)
      } })
      assert.equal(outcome, null, 'the wave is cut short, and gives nothing')
      const { standings, moment } = t.view()
      assert.deepEqual(standings.map(({ id, score }) => [id, score]), [['p1', points.p1 ?? 0]])
      if (wave === 1) {
        assert.equal(moment, null)
        continue
      }
      assert.deepEqual(moment.ids, ['p1'])
      if (play === 'solo') assert.equal(moment.text, `${points.p1} coconuts caught!`)
      else assert.deepEqual([standings[0].place, typeof standings[0].note], [null, 'string'])
    }
  }
})

test('every phone is away while a wave is counted: only points that were given count, and nobody is ranked together', async () => {
  for (const play of ['together', 'solo']) {
    for (const wave of [1, 2]) {
      const t = await table({ players: 3, options: { play } })
      for (let n = 1; n <= wave; n++) {
        t.waitForDeadline()
        playLiveRound(t, wander(n))
        if (n < wave) t.waitForDeadline()
      }
      assert.equal(t.tv().step, 'tally')
      const { state } = t.room.getState().game
      const seats = seatsOf([{ id: 'p1' }, { id: 'p3' }])
      const end = finished(state, { seats, early: true })
      assert.equal(finished(state, { seats, early: false }), null)
      if (wave === 1) assert.equal(end, null)
      else if (play === 'together') assert.deepEqual(end.standings.map(({ id, place }) => [id, place]), [['p1', null], ['p3', null]])
      else assert.ok(end.moment.ids.every(id => ['p1', 'p3'].includes(id)) && !end.moment.text.includes('last wave'))
      assert.equal(finished(state, { seats: [], early: true }), null, 'and with nobody there it says nothing')
    }
  }
})

test('the last line says how it ended', () => {
  const players = [{ id: 'a' }, { id: 'b' }]
  const seats = seatsOf(players)
  const one = (caught, more = {}) => ({ caught, golden: 0, saves: 0, reach: 0, rain: 0, quick: 0, close: 0, crabs: 0, feet: 0, ...more })
  const end = (play, waves, stars = 0) => {
    let { state } = start({ seats, options: { waves: 'three', play }, now: 0 })
    state = advance(state, { seats, now: 0 }).state
    for (const caught of waves) {
      state = advance(state, { seats, now: 0, outcome: { needed: 50, stars, players: caught.map(n => one(n)) } }).state
      state = advance(state, { seats, now: 0 }).state
      state = advance(state, { seats, now: 0 }).state
    }
    return finished(state, { seats, early: false }).moment
  }
  assert.deepEqual(end('solo', [[30, 20], [30, 20], [10, 60]]), { text: 'Came from behind in the last wave!', ids: ['b'] })
  assert.deepEqual(end('solo', [[30, 20], [20, 30], [40, 40]]), { text: 'They caught just as many!', ids: ['a', 'b'] })
  assert.deepEqual(end('solo', [[30, 20], [20, 30], [40, 41]]), { text: 'Won by just 1 coconut!', ids: ['b'] })
  assert.deepEqual(end('solo', [[30, 20], [30, 20], [30, 20]]), { text: 'Caught the most coconuts', ids: ['a'] })
  assert.equal(end('solo', [[0, 0], [0, 0], [0, 0]]), null)
  const texts = [0, 1, 2, 3].map(stars => end('together', [[30, 20], [30, 20], [30, 20]], stars))
  assert.equal(new Set(texts.map(({ text }) => text)).size, 4)
  for (const { ids } of texts) assert.deepEqual(ids, ['a', 'b'])
})

test('titles: whoever is best at something gets that one, "most" is only said when it is true, and nobody goes without', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const seats = seatsOf(ids.map(id => ({ id })))
  const titlesOf = list => {
    const nothing = { caught: 0, golden: 0, saves: 0, reach: 0, rain: 0, quick: 0, close: 0, crabs: 0, feet: 0 }
    const here = seats.slice(0, list.length)
    let { state } = start({ seats: here, options: { waves: 'one', play: 'together' }, now: 0 })
    state = advance(state, { seats: here, now: 0 }).state
    state = advance(state, { seats: here, now: 0, outcome: { needed: 9, stars: 0, players: list.map(more => ({ ...nothing, ...more })) } }).state
    return advance(state, { seats: here, now: 0 }).state.titles
  }
  const all = titlesOf([{ golden: 9, reach: 9 }, { golden: 8, reach: 8 }, { saves: 3 }, { crabs: 1 }, { feet: 200 }, { rain: 5 }, { close: 2 }, {}])
  assert.deepEqual(all.map(({ title }) => title),
    ['Golden hands', 'Brave reach', 'Team saver', 'Crab cuddler', 'Busy feet', 'Rain catcher', 'Good neighbor', 'Good company'])
  assert.equal(all[0].note, 'Most golden: 9')
  assert.equal(all[1].note, 'A run of 8 steps', 'theirs was not the longest')
  assert.equal(titlesOf([{ golden: 4 }])[0].note, '4 golden', 'alone there is no most')
  const level = titlesOf([{ golden: 4 }, { golden: 4 }])
  assert.deepEqual(level.map(({ note }) => note), ['4 golden', 'Nice to have you here'])
  const same = titlesOf(ids.map(() => ({ golden: 1, saves: 1, reach: 1, rain: 1, quick: 1, close: 1, crabs: 1, feet: 1 })))
  assert.equal(new Set(same.map(({ title }) => title)).size, 8)
  for (const { title, note } of [...all, ...same]) assert.ok(title.length <= 16 && note.length <= 32, note)
})

test('the busiest moment fits in a frame: eight baskets, the air full, and everybody catching in the same step', () => {
  const round = open(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, little: i % 2 === 0 })), { wave: 3 })
  const { world: made } = round
  round.run(WAIT_STEPS + PLAY_STEPS - 200)
  round.baskets.forEach((basket, i) => Object.assign(basket, { x: 940 - i * 4, caught: 999, tipped: i % 2 }))
  made.load = 99_999
  made.gulls = [1, 2, 3].map(n => ({ x: 900 + n, way: -1, drop: 100, full: true }))
  made.things = Array.from({ length: MOST_THINGS + 1 }, (_, i) => ({ kind: KINDS.golden, x: 900 + i, way: -3, age: 30 }))
  // Four steps of news, twice as much as there is between two frames, and in each step all eight catch something.
  made.events = [3, 2, 1, 0].flatMap(ago => round.baskets.map((_, i) => [made.step - ago, EVENTS.golden, i, 900 + i]))
  // Wrapped as the server sends it, or the TV would get a scene instead.
  const bytes = JSON.stringify({ r: 99, t: made.step, f: frame(made, made.step - 4) }).length
  assert.ok(bytes <= MAX_FRAME_BYTES, `${bytes} bytes`)
})

// A TV that was away gets a scene with the numbers of a frame, and over 32 KiB the game would end.
test('a scene with the most news there can be stays far under its limit', () => {
  const round = open(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })), { wave: 3 })
  const { world: made } = round
  round.run(WAIT_STEPS + PLAY_STEPS - 200)
  round.baskets.forEach((basket, i) => Object.assign(basket, { x: 940 - i * 4, caught: 999 }))
  made.gulls = Array.from({ length: MOST_GULLS }, (_, n) => ({ x: 900 + n, way: -1, drop: 100, full: true }))
  made.things = Array.from({ length: MOST_THINGS + MOST_GULLS + 1 }, (_, i) => ({ kind: KINDS.golden, x: 900 + i, way: -3, age: 30 }))
  // Everything there is comes down in every one of the 31 steps that are kept.
  made.events = Array.from({ length: 31 }, (_, ago) => made.things.map((_, i) => [made.step - ago, EVENTS.golden, i % 8, 900 + i])).flat()
  const bytes = JSON.stringify({ r: 99, t: made.step, f: frame(made, 0), s: scene(made) }).length
  assert.ok(bytes <= MAX_SCENE_BYTES / 2, `${bytes} bytes`)
  round.run(40)
  assert.ok(made.events.every(([at]) => at >= made.step - 31), 'and older news is forgotten')
})

test('the TV draws everything where the rules have it', async () => {
  const window = {}
  const code = await readFile(new URL('screen.js', import.meta.url), 'utf8')
  assert.ok(code.includes(`GIANT_WORTH = ${GIANT} `), 'and says what the giant one is worth')
  assert.ok(code.includes(`(!wide ? 1 : view.together ? 1.4 : ${LITTLE_SOLO})`), 'and a wide basket as wide as it catches')
  vm.runInNewContext(code, { window })
  for (const fall of [48, 66]) {
    for (const kind of Object.values(KINDS)) {
      for (const way of [0, 3]) {
        for (let age = 0; age <= 42; age += 0.5) {
          assert.equal(window.HafaCoconutArt.heightOf(kind, way, age, fall), heightOf({ kind, way, age }, fall))
        }
      }
    }
  }
})

test('never more in the air than the TV was promised', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const round = open(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })), { wave: 3, seed, quiet: false })
    while (over(round.world) === null) {
      round.run(1)
      assert.ok(round.world.things.length <= MOST_THINGS + MOST_GULLS && round.world.gulls.length <= MOST_GULLS)
    }
  }
})

// Whole games for yourself without a room, with these kinds of people in seats that change. How often each seat's kind
// wins and what each place on the sand gets, as parts of an equal share.
const KNOWS = { normal: 0.75, sits: 0.75, good: 0.97, slow: 0.6, wanders: 0.7, little: 0.5 }
function soloGames(kinds, games) {
  const players = kinds.length
  const wins = new Array(players).fill(0)
  const places = new Array(players).fill(0)
  for (let seed = 1; seed <= games; seed++) {
    const random = mulberry32(seed * 7_919 + players)
    const cast = kinds.map((_, i) => [random(), i]).sort(([a], [b]) => a - b).map(([, i]) => i)
    const seats = seatsOf(cast.map((kind, i) => ({ id: `p${i}`, little: kinds[kind] === 'little' })))
    const people = Object.fromEntries(seats.map(({ id }, i) => [id, {
      typeName: kinds[cast[i]], pick: n => Math.floor(random() * n), knows: () => random() < KNOWS[kinds[cast[i]]],
    }]))
    let { state } = start({ seats, options: { waves: 'three', play: 'solo' }, now: 0 })
    while (state.step !== 'over') {
      if (state.step !== 'play') {
        state = advance(state, { seats, now: 0 }).state
        continue
      }
      const made = world(state, { random })
      const order = made.baskets.map(({ x }, i) => [x, i]).sort(([a], [b]) => a - b).map(([, i]) => i)
      const thumbs = {}
      while (over(made) === null) {
        if (made.step % 2 === 0) {
          const now = frame(made, made.step)
          for (const { id } of seats) thumbs[id] = { ...bot.steer({ frame: now, state, id, me: people[id] }), held: people[id].typeName !== 'sits' || state.wave > 1, away: false }
        }
        step(made, thumbs, random)
      }
      const outcome = over(made)
      const all = outcome.players.reduce((sum, { caught }) => sum + caught, 0)
      order.forEach((i, place) => { places[place] += outcome.players[i].caught / all / 3 / games * players })
      state = advance(state, { seats, now: 0, outcome }).state
    }
    const totals = seats.map(({ id }) => state.totals[id])
    const winners = totals.flatMap((n, i) => (n === Math.max(...totals) ? [i] : []))
    for (const i of winners) wins[cast[i]] += players / games / winners.length
  }
  return { wins, places }
}
const say = list => list.map(n => n.toFixed(2)).join(' ')

// Chance alone makes some difference in this few games, so the strict lines are for COCONUT_GAMES=2000.
test('equal players are equal: nobody wins too often, and no place on the sand is better', () => {
  const games = Math.min(300, GAMES)
  for (const players of [3, 8]) {
    const { wins, places } = soloGames(new Array(players).fill('normal'), games)
    const strict = games >= 300
    assert.ok(Math.max(...wins) < (strict ? 2 : 2.8), `${players}: ${say(wins)}`)
    if (strict) assert.ok(Math.min(...wins) > 0.5, `${players}: ${say(wins)}`)
    assert.ok(places.every(n => Math.abs(n - 1) < 0.1), `${players}: ${say(places)}`)
  }
})

// A family: five of them, and up to eight with more normal ones.
test('for yourself the best player wins most, and a little or a slow one wins too', () => {
  const games = Math.min(600, GAMES)
  for (const players of [5, 8]) {
    const kinds = ['good', 'slow', 'little', 'wanders', 'normal', 'normal', 'normal', 'normal'].slice(0, players)
    const { wins: [good, slow, little] } = soloGames(kinds, games)
    const all = `${players}: good ${good.toFixed(2)}, slow ${slow.toFixed(2)}, little ${little.toFixed(2)}`
    if (games >= 600) assert.ok(good > 1.4 && good < 2.8 && slow > 0.35 && little > 0.35, all)
    else assert.ok(good > 0.8 && good < 3.8 && slow + little > 0, all)
  }
})

// Somebody who sits out the first of three waves is behind, and still in reach.
test('for yourself, sitting out a wave costs something', { skip: GAMES < 600 && 'only with COCONUT_GAMES=600 or more' }, () => {
  for (const players of [2, 5, 8]) {
    const { wins } = soloGames(['sits', ...new Array(players - 1).fill('normal')], 600)
    assert.ok(wins[0] > 0.25 && wins[0] < 0.9, `${players}: ${say(wins)}`)
  }
})

test('skip is refused only while the coconuts are counted', () => {
  const seats = seatsOf(pair)
  const { state } = start({ seats, options: { waves: 'three', play: 'solo' }, now: 0 })
  for (const name of ['ready', 'play', 'count', 'titles']) assert.ok(skip({ ...state, step: name }, { seats, now: 0 }).state)
  assert.deepEqual(skip({ ...state, step: 'tally' }, { seats, now: 0 }), { refuse: 'not-now' })
})

test(`${GAMES} games for each number of players end, with whole points that add up`, async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const t = await table({
        players, seed, little: seed % 3 === 0 ? ['p1'] : [],
        options: { play: seed % 2 ? 'together' : 'solo', waves: ['three', 'one', 'five'][seed % 7 === 0 ? 2 : seed % 5 === 0 ? 1 : 0] },
      })
      const random = mulberry32(seed * 31 + players)
      const given = {}
      const thumbs = wander(seed)
      for (let n = 0; t.view().stage !== 'results'; n++) {
        assert.ok(n < 100)
        if (t.tv().step !== 'play') {
          t.waitForDeadline()
          continue
        }
        const { baskets } = t.tv()
        const outcome = playLiveRound(t, thumbs, { seed: seed * 1000 + n, onStep() {
          if (random() > 0.0008) return
          const ids = t.players()
          const id = ids[Math.floor(random() * ids.length)]
          const what = random()
          if (what < 0.3) t.lock(id)
          else if (what < 0.6) t.unlock(id)
          else if (what < 0.75 && ids.length < 8) t.join()
          else if (what < 0.85 && ids.length > 1) t.leave(id)
          else if (what < 0.9) t.skip()
        } })
        outcome?.players.forEach(({ caught }, i) => { given[baskets[i].id] = (given[baskets[i].id] ?? 0) + caught })
      }
      for (const [id, score] of Object.entries(t.scores())) assert.equal(score, given[id] ?? 0)
    }
  }
})
