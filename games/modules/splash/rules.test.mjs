import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, MAX_FRAME_GAP_STEPS, MAX_SCENE_BYTES } from '../../live/world.mjs'
import { REACT_STEPS, firstStrength, nextStrength } from '../../rivals.mjs'
import { makePerson } from '../../try/bots.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import bot from './bot.test.mjs'
import {
  CELL, CELLS, COLUMNS, EVENTS, KINDS, PLAY_STEPS, ROWS, RUSH_STEPS, WAIT_STEPS, frame, over, scene, step, think, world,
} from './rules.mjs'

const GAMES = Number(process.env.SPLASH_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })
const wander = seed => {
  const random = mulberry32(seed)
  const thumbs = {}
  return id => {
    if (!thumbs[id] || random() < 0.05) thumbs[id] = { x: random() * 2 - 1, y: random() * 2 - 1, down: false }
    return random() < 0.02 ? null : thumbs[id]
  }
}
const still = () => null
const minds = new WeakMap()
function steers({ world, random }, i) { // As the computer's crabs do at their best, but without being late.
  const crab = world.crabs[i]
  if (!minds.has(crab)) minds.set(crab, {})
  return think(world, minds.get(crab), i, random)
}

// A round without a room, for a look at the world itself.
const nobody = { x: 0, y: 0, held: false, away: false }
const open = (crabs, { speed = 'normal', seed = 1, strength = 0.35 } = {}) => {
  const random = mulberry32(seed)
  const made = world({ step: 'play', speed, against: { strength }, crabs: crabs.map(crab => ({ little: false, ...crab })) }, { random })
  return { world: made, random, run(steps, thumb = () => nobody) {
    for (let i = 0; i < steps; i++) {
      const inputs = Object.fromEntries(made.crabs.filter(crab => crab.id && thumb(crab.id)).map(crab => [crab.id, thumb(crab.id)]))
      step(made, inputs, random)
    }
  } }
}
const pair = [{ id: 'a' }, { id: 'b' }]
const place = (crab, x, y, faceX = 1, faceY = 0) => Object.assign(crab, { x, y, faceX, faceY, dx: 0, dy: 0 })
const go = (x, y) => ({ x, y, held: true, away: false })
const cellAt = (world, x, y) => world.floor[Math.floor(y / CELL) * COLUMNS + Math.floor(x / CELL)]
const drop = (world, kind, x, y) => world.tokens.push({ kind, x, y, born: world.step - 30 })

test('three rounds: ready, play, the buckets, the points, and the last one counts double', async () => {
  const t = await table({ players: 2 })
  assert.equal(t.tv().step, 'ready')
  t.waitForDeadline()
  for (let round = 1; round <= 3; round++) {
    assert.equal(t.tv().step, 'play')
    assert.equal(t.tv().pill, round === 3 ? 'Last round: double!' : `Round ${round} of 3`)
    const before = t.scores()
    const { cells } = playLiveRound(t, wander(round))
    const shares = cells.map(n => Math.round(n * 100 / CELLS))
    assert.deepEqual(t.tv().shares, shares)
    assert.deepEqual(t.scores(), before, 'no score gives it away while the buckets fill')
    assert.deepEqual([t.phone('p1').step, t.phone('p1').share, t.phone('p1').points, t.phone('p1').first], ['fill', null, null, false])
    t.waitForDeadline()
    assert.equal(t.tv().step, 'count')
    const points = shares.map(n => n * (round === 3 ? 2 : 1))
    assert.deepEqual(t.scores(), { p1: before.p1 + points[0], p2: before.p2 + points[1] })
    assert.deepEqual([t.phone('p1').share, t.phone('p1').points], [shares[0], points[0]])
    t.waitForDeadline()
  }
  assert.equal(t.view().stage, 'results')
  assert.ok(t.view().moment.text)
})

test('settings: one round has no double, five rounds have one, and gentle is slower', async () => {
  const one = await table({ options: { rounds: 'one' } })
  one.waitForDeadline()
  assert.deepEqual([one.tv().double, one.tv().pill], [false, ''])
  playLiveGame(one, wander(1))
  const five = await table({ options: { rounds: 'five' } })
  let rounds = 0
  while (five.room.getState().status === 'playing') {
    if (five.tv().step === 'play') {
      rounds += 1
      assert.equal(five.tv().double, rounds === 5)
      playLiveRound(five, still)
    } else five.waitForDeadline()
  }
  assert.equal(rounds, 5)

  const far = speed => {
    const round = open(pair, { speed })
    round.run(WAIT_STEPS)
    place(round.world.crabs[0], 100, 100)
    place(round.world.crabs[1], 100, 500)
    round.run(60, () => go(1, 0))
    return round.world.crabs[0].x
  }
  assert.ok(far('gentle') < far('normal') - 60)
})

test('a game at the normal setting takes 2:45 to 3:30', async () => {
  const t = await table({ players: 5 })
  const began = t.room.getState().lastNow
  let live = 0
  playLiveGame(t, wander(4), { onStep: () => { live += 1 } })
  const seconds = (t.room.getState().lastNow - began) / 1000 + live / 30
  assert.ok(seconds >= 165 && seconds <= 210, `${seconds} s`)
})

test('for three seconds a crab only turns to its thumb, and then it walks and paints', () => {
  const round = open(pair)
  const [a] = round.world.crabs
  const { x, y } = a
  round.run(WAIT_STEPS, () => go(0, -1))
  assert.deepEqual([a.x, a.y, a.cells], [x, y, 0])
  assert.deepEqual(frame(round.world, round.world.step).at(1).slice(2, 3), [27], 'the arrow points up')
  round.run(10, () => go(0, -1))
  assert.ok(a.y < y - 20 && a.cells > 0)
  assert.equal(cellAt(round.world, a.x, a.y), 1)
})

test('a crab is never still, speeds up with the thumb, and turns round at the edge by itself', () => {
  const round = open(pair)
  round.run(WAIT_STEPS)
  const [a, b] = round.world.crabs
  place(a, 480, 100)
  place(b, 480, 440)
  round.run(30, id => (id === 'a' ? nobody : go(1, 0)))
  assert.ok(a.x > 510 && b.x > a.x + 60, `${a.x} ${b.x}`)
  place(a, 930, 100)
  round.run(60)
  assert.ok(a.x < 930 && a.faceX < 0)
  round.run(120, id => (id === 'a' ? go(1, 1) : null))
  assert.deepEqual([a.x, a.y].map(Math.round), [938, 518], 'a thumb holds it in the corner')
  assert.equal(cellAt(round.world, 959, 539), 1, 'and the corner can be painted')
})

test('a short thumb is as fast as a long one', () => {
  const round = open(pair)
  round.run(WAIT_STEPS)
  const [a, b] = round.world.crabs
  place(a, 100, 100)
  place(b, 100, 440)
  round.run(60, id => go(id === 'a' ? 0.7 : 1, 0))
  assert.ok(Math.abs(a.x - b.x) < 1, `${a.x} ${b.x}`)
  round.run(60, id => go(id === 'a' ? 0.3 : 1, 0))
  assert.ok(a.x < b.x - 60, 'and a small push is still a slower walk')
})

test('paint goes over other paint, and in the same step whoever has less floor wins', () => {
  const round = open(pair)
  round.run(WAIT_STEPS)
  const [a, b] = round.world.crabs
  place(a, 200, 200)
  place(b, 700, 400)
  round.run(60, id => (id === 'a' ? go(1, 0) : nobody))
  assert.ok(a.cells > b.cells)
  place(a, 480, 270)
  place(b, 484, 270)
  round.run(1)
  assert.equal(cellAt(round.world, 482, 270), 2)
  assert.equal(round.world.floor.reduce((sum, cell) => sum + (cell === 1), 0), a.cells, 'the count is the floor')
})

test('two crabs that bump both hop back, and a little player less', () => {
  const hop = little => {
    const round = open([{ id: 'a', little }, { id: 'b' }])
    round.run(WAIT_STEPS)
    const [a, b] = round.world.crabs
    place(a, 460, 270)
    place(b, 505, 270, -1)
    round.run(1)
    const events = frame(round.world, round.world.step - 1).at(-1)
    round.run(5)
    return { a: 460 - a.x, b: b.x - 505, events }
  }
  const same = hop(false)
  assert.ok(same.a > 5 && same.b > 5, JSON.stringify(same))
  assert.deepEqual(same.events, [EVENTS.bump, 0])
  assert.ok(hop(true).a < same.a - 3)
})

test('a wide brush, quick feet and a splash each do what they show', () => {
  const after = kind => {
    const round = open(pair)
    round.run(WAIT_STEPS)
    place(round.world.crabs[0], 200, 200)
    place(round.world.crabs[1], 800, 500)
    round.world.nextToken = Infinity
    if (kind !== null) drop(round.world, kind, 210, 200)
    round.run(40, id => (id === 'a' ? go(1, 0) : null))
    return { world: round.world, cells: round.world.crabs[0].cells, x: round.world.crabs[0].x, round }
  }
  const plain = after(null)
  const wide = after(KINDS.wide)
  const quick = after(KINDS.quick)
  const splat = after(KINDS.splat)
  assert.ok(wide.cells > plain.cells * 1.4)
  assert.ok(quick.x > plain.x + 60)
  assert.ok(splat.cells > plain.cells + 60)
  assert.equal(wide.world.tokens.length, 0)
  wide.round.run(150)
  assert.equal(wide.world.crabs[0].wide, 0, 'six seconds, and it is over')
})

test('things land further from the leader than from whoever has the least', () => {
  const far = [0, 0]
  for (let seed = 1; seed <= 60; seed++) {
    const round = open([{ id: 'a' }, { id: 'b' }], { seed })
    round.run(WAIT_STEPS)
    const [a, b] = round.world.crabs
    place(a, 240, 270)
    place(b, 720, 270)
    a.cells = 500
    round.world.nextToken = 0
    round.run(1, () => nobody)
    const [token] = round.world.tokens
    if (!token) continue
    far[0] += Math.hypot(token.x - a.x, token.y - a.y)
    far[1] += Math.hypot(token.x - b.x, token.y - b.y)
  }
  assert.ok(far[0] > far[1] * 1.3, far.join(' '))
})

test('the last ten seconds: everyone is quicker and nobody is told who leads', () => {
  const round = open(pair)
  round.run(WAIT_STEPS + PLAY_STEPS - RUSH_STEPS - 1, id => go(id === 'a' ? 1 : -1, 0.3))
  assert.equal(frame(round.world, round.world.step)[4].length, 2)
  round.run(1)
  assert.deepEqual(frame(round.world, round.world.step)[0], [1, 10])
  assert.deepEqual(frame(round.world, round.world.step)[4], [])
  round.world.nextToken = Infinity
  round.world.tokens = []
  Object.assign(round.world.crabs[0], { quick: 0 })
  place(round.world.crabs[0], 100, 100)
  place(round.world.crabs[1], 800, 500)
  round.run(30, id => (id === 'a' ? go(1, 0) : null))
  assert.ok(round.world.crabs[0].x > 280, String(round.world.crabs[0].x))
})

test('"Stop!" stops everybody, and nothing is painted after it', () => {
  const round = open(pair)
  round.run(WAIT_STEPS + PLAY_STEPS, () => go(1, 0))
  assert.deepEqual(frame(round.world, round.world.step)[0], [2, 0])
  // Both stand at the wall on the right, and the floor to their left is bare.
  round.world.floor.fill(0)
  round.world.crabs.forEach(crab => { crab.cells = 0 })
  const cells = round.world.crabs.map(crab => crab.cells)
  round.run(44, () => go(-1, 0))
  assert.equal(over(round.world), null)
  round.run(1, () => go(-1, 0))
  assert.deepEqual(over(round.world), { cells })
})

const rivalsOf = t => t.tv().crabs.filter(({ id }) => id === null)
const endRound = (t, cells) => {
  const result = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome: { cells: cells.map(n => n * CELLS / 100) } }, t.room.getState().lastNow)
  assert.ok(result.ok)
  t.waitForDeadline()
}

test('one player gets three crabs to play against, and the end says who won', async () => {
  const end = async rounds => {
    const t = await table({ players: 1 })
    assert.deepEqual(t.tv().crabs.map(({ id, name }) => name ?? id), ['p1', 'Salty', 'Sandy', 'Shelly'])
    t.waitForDeadline()
    for (const cells of rounds) {
      endRound(t, cells)
      assert.equal(typeof t.phone('p1').best, 'number')
      t.waitForDeadline()
    }
    assert.equal(t.view().standings.length, 1)
    return [t.view().moment.text, t.view().standings[0].place]
  }
  assert.deepEqual(await end([[40, 20, 20, 10], [20, 30, 20, 10], [30, 20, 25, 10]]), ['You beat the computer 2 to 1.', 1])
  assert.deepEqual(await end([[40, 20, 20, 10], [20, 30, 20, 10], [20, 20, 25, 10]]), ['The computer won 2 to 1.', null])
})

test('a round with so little paint that the share is 0 is still a round lost, and a phone that was away has none', async () => {
  const round = async cells => {
    const t = await table({ players: 1 })
    t.waitForDeadline()
    const { stageNumber, lastNow } = t.room.getState()
    assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome: { cells } }, lastNow).ok)
    t.waitForDeadline()
    return [t.tv().shares[0], t.tv().against, t.tv().solo]
  }
  assert.deepEqual(await round([4, 900, 300, 200]), [0, [0, 1], 'p1'])
  assert.deepEqual(await round([0, 900, 300, 200]), [0, null, 'p1'])
})

test('whose rounds those are stays the same when somebody else takes over the last round', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  endRound(t, [40, 20, 20, 10])
  assert.equal(t.tv().solo, 'p1')
  while (t.tv().step !== 'count') t.waitForDeadline()
  t.join()
  t.leave('p1')
  while (t.tv().step !== 'play') t.waitForDeadline()
  assert.equal(t.tv().solo, 'p1')
})

test('no round is worth double for somebody alone, also when the crab of somebody who is gone still stands there', async () => {
  const t = await table({ players: 1 })
  const away = await table({ players: 2 })
  away.lock('p2')
  for (const game of [t, away]) {
    game.waitForDeadline()
    for (let round = 1; round <= 3; round++) {
      endRound(game, [40, 20, 20, 10, 5].slice(0, game.tv().crabs.length))
      if (round < 3) while (game.tv().step !== 'play') game.waitForDeadline()
    }
    assert.deepEqual([game.tv().double, game.tv().pill], [false, 'Last round!'])
  }
  assert.equal(t.scores().p1, 120)
})

test('they go when a second person plays, come back when that one leaves, and with Always fill up to four', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  t.join()
  assert.equal(rivalsOf(t).length, 3, 'not in the middle of a round')
  endRound(t, [40, 20, 20, 10])
  assert.deepEqual([t.tv().against, t.scores()], [[1, 0], { p1: 40, p2: 0 }])
  assert.equal(t.state().against.strength, 0.47)
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 0)
  t.leave('p2')
  endRound(t, [40, 20])
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 3)
  for (const [players, rivals] of [[1, 3], [2, 2], [3, 1], [4, 0], [8, 0]]) {
    const always = await table({ players, options: { rivals: 'friends' } })
    assert.equal(rivalsOf(always).length, rivals)
    assert.equal(new Set(always.tv().crabs.map(({ slot }) => slot)).size, players + rivals)
  }
})

// Somebody alone for one round. `strength` is the computer's.
function alone(seed, type, strength, little = false) {
  const round = open([{ id: 'a', little }, { id: null }, { id: null }, { id: null }], { seed, strength })
  const state = { crabs: [{ id: 'a' }] }
  const me = makePerson(type, round.random)
  const seen = []
  let thumb = null
  while (over(round.world) === null) {
    seen.push(frame(round.world, round.world.step))
    if (seen.length > 4) seen.shift()
    if (round.world.step % 2 === 0) thumb = bot.steer({ frame: seen[0], state, id: 'a', me })
    step(round.world, { a: go(thumb.x, thumb.y) }, round.random)
  }
  const [mine, ...others] = over(round.world).cells
  return mine === Math.max(...others) ? null : mine > Math.max(...others)
}

test('weak, middling and strong thumbs against the computer', t => {
  const games = GAMES < 400 ? 14 : 200
  const shares = {}
  for (const [who, type, little, least, most] of [['weak', 'slow', false, 0.3, 0.6], ['middling', 'normal', false, 0.45, 0.7], ['strong', 'good', false, 0.6, 0.85], ['little', 'little', true, 0.5, 0.82]]) {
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
  // The strength goes on from game to game, so its two ends must be out of reach of the strong and the weak.
  const share = (type, strength) => Array.from({ length: 24 }, (_, n) => alone(n * 331 + 5, type, strength)).filter(Boolean).length / 24
  shares.ends = [share('slow', 0), share('good', 1)].map(n => `${Math.round(n * 100)}%`)
  assert.ok(share('slow', 0) > 0.5 && share('good', 1) < 0.62, JSON.stringify(shares))
  t.diagnostic(`rounds won: ${JSON.stringify(shares)}`)
})

test('a computer crab knows only what the TV showed a quarter of a second ago, and is never quicker', () => {
  const thumbs = change => {
    const round = open([{ id: 'a' }, { id: null }], { strength: 1 })
    round.run(WAIT_STEPS + 60)
    const crab = round.world.crabs[1]
    change(round.world)
    crab.mind = {}
    const ways = []
    for (let i = 0; i < REACT_STEPS; i++) {
      crab.mind.goal = null
      round.run(1)
      ways.push(crab.mind.goal)
    }
    return ways
  }
  const same = thumbs(() => {})
  assert.deepEqual(thumbs(made => { drop(made, KINDS.splat, 500, 300); made.floor.fill(2) }), same, 'it has not seen that yet')
  assert.notDeepEqual(thumbs(({ seen }) => { for (const picture of seen) picture.floor.fill(2) }), same)

  const round = open([{ id: 'a' }, { id: null }], { strength: 1 })
  round.world.nextToken = Infinity
  round.run(WAIT_STEPS)
  for (let i = 0; i < 300; i++) {
    round.run(1, () => go(1, 0))
    const [, crab] = round.world.crabs
    if (crab.bumped === 0) assert.ok(Math.hypot(crab.dx, crab.dy) <= round.world.speed.run + 0.01)
  }
})

test('someone leaves: the crab stops, the paint stays, and nobody bumps into it', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  let at
  const { cells } = playLiveRound(t, wander(3), {
    onStep(tick, round) {
      if (tick === 600) t.leave('p2')
      const [, crabs] = JSON.parse(round.frame(tick).json).f
      if (tick === 610) at = crabs.slice(4, 7)
      if (tick > 610) assert.deepEqual(crabs.slice(4, 8), [...at, 4 + (crabs[7] & 3)])
    },
  })
  assert.ok(cells[1] > 0)
  t.waitForDeadline()
  assert.equal(t.scores().p2, undefined)
  t.waitForDeadline()
  assert.deepEqual(t.tv().crabs.map(({ id }) => id), ['p1', 'p3'])
})

test('a crab whose player left paints no more, not even where it stands', () => {
  const round = open(pair)
  const [a, b] = round.world.crabs
  round.run(WAIT_STEPS)
  place(a, 480, 270)
  place(b, 200, 270)
  round.run(1, id => go(id === 'a' ? 1 : -1, 0))
  assert.equal(cellAt(round.world, 480, 270), 1)
  const { cells } = a
  place(b, 380, 270)
  round.run(60, id => (id === 'a' ? null : go(1, 0)))
  assert.ok(b.x > 600, String(b.x))
  assert.equal(cellAt(round.world, 480, 270), 2, 'someone else can paint over it')
  assert.ok(a.cells < cells / 2)
})

test('a phone that locks just before a round is in that round all the same, and plays on when it is back', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  const { slot } = t.phone('p2')
  // Locked four seconds before the end of a round, back twenty seconds later.
  playLiveRound(t, wander(8), { onStep(tick) {
    if (tick === WAIT_STEPS + PLAY_STEPS - 120) t.lock('p2')
    if (tick === WAIT_STEPS + PLAY_STEPS) t.wait(4_000)
  } })
  while (t.tv().step !== 'play') t.waitForDeadline()
  assert.equal(t.tv().pill, 'Round 2 of 3')
  assert.equal(t.room.getState().players[1].away, true)
  assert.deepEqual(t.tv().crabs.map(({ id }) => id), ['p1', 'p2', 'p3'])
  const before = t.scores().p2
  const back = 250
  let at
  const { cells } = playLiveRound(t, wander(9), { onStep(tick, round) {
    const crab = JSON.parse(round.frame(tick).json).f[1].slice(4, 8)
    if (tick === 1) at = crab
    if (tick <= back) assert.deepEqual(crab, at, 'it waits')
    if (tick === back) {
      assert.equal(crab[3], 4)
      t.unlock('p2')
      assert.deepEqual([t.phone('p2').step, t.phone('p2').slot], ['play', slot])
    }
    if (tick === back + 60) assert.ok(crab[3] !== 4 && Math.hypot(crab[0] - at[0], crab[1] - at[1]) > 20, `${at} ${crab}`)
  } })
  assert.ok(cells[1] > 0)
  t.waitForDeadline()
  assert.equal(t.scores().p2, before + Math.round(cells[1] * 100 / CELLS))
})

test('someone whose only company is away gets three crabs to play against as well', async () => {
  const t = await table({ players: 2 })
  t.lock('p2')
  t.waitForDeadline()
  playLiveRound(t, wander(4))
  while (t.tv().step !== 'play') t.waitForDeadline()
  assert.deepEqual(t.tv().crabs.map(({ id }) => id), ['p1', 'p2', null, null, null])
})

test('a locked phone keeps its crab and colour. After a while the crab waits, and it goes on when they are back', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  const slot = t.phone('p2').slot
  t.lock('p2')
  playLiveRound(t, wander(5))
  t.unlock('p2')
  assert.equal(t.phone('p2').slot, slot)
  const round = open(pair)
  round.run(WAIT_STEPS + 10)
  const { x, y } = round.world.crabs[0]
  round.run(20, id => ({ ...nobody, away: id === 'a' }))
  assert.deepEqual([round.world.crabs[0].x, round.world.crabs[0].y], [x, y])
  round.run(20)
  assert.notDeepEqual([round.world.crabs[0].x, round.world.crabs[0].y], [x, y])
})

test('a latecomer plays at once while the TV explains, and otherwise from the next round', async () => {
  const t = await table({ players: 2 })
  const early = t.join()
  assert.equal(t.phone(early).step, 'ready')
  t.waitForDeadline()
  let late
  playLiveRound(t, wander(6), { onStep(tick) { if (tick === 200) late = t.join() } })
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late).step, 'play')
  assert.equal(new Set(t.tv().crabs.map(({ slot }) => slot)).size, 4, 'a colour each')
})

test('Skip: past the explaining, out of a round without points, and never over the points', async () => {
  const t = await table({ players: 2 })
  t.skip()
  assert.equal(t.tv().step, 'play')
  t.skip()
  assert.equal(t.tv().pill, 'Round 2 of 3')
  playLiveRound(t, wander(1))
  assert.equal(t.view('p1').canSkip, false)
  assert.equal(t.skip().ok, false)
  t.waitForDeadline()
  t.skip()
  t.skip()
  assert.equal(t.view().stage, 'results')
  const none = await table({ players: 2, options: { rounds: 'one' } })
  none.skip()
  none.skip()
  assert.equal(none.view().moment, null, 'nobody painted, so nobody is praised')
})

test('the last line says why: from behind, just as much, by a little, or plainly the most', async () => {
  const end = async rounds => {
    const t = await table({ players: 2 })
    t.waitForDeadline()
    for (const cells of rounds) {
      const result = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome: { cells: cells.map(n => n * CELLS / 100) } }, t.room.getState().lastNow)
      assert.ok(result.ok)
      t.waitForDeadline()
      t.waitForDeadline()
    }
    return t.view().moment
  }
  assert.deepEqual(await end([[50, 30], [50, 30], [20, 60]]), { text: 'Came from behind in the last round!', ids: ['p2'] })
  assert.deepEqual(await end([[50, 30], [30, 50], [40, 40]]), { text: 'They painted just as much!', ids: ['p1', 'p2'] })
  assert.deepEqual(await end([[40, 41], [40, 40], [40, 40]]), { text: 'Won by just 1 point!', ids: ['p2'] })
  assert.deepEqual(await end([[60, 30], [60, 30], [60, 30]]), { text: 'Painted the most floor', ids: ['p1'] })
})

test('everybody is gone: the ending so far, once a round has been counted', async () => {
  const early = async (rounds, players = 1, skipped = 0) => {
    const t = await table({ players })
    t.waitForDeadline()
    for (let i = 0; i < rounds; i++) {
      playLiveRound(t, wander(3))
      t.waitForDeadline()
      t.waitForDeadline()
    }
    for (let i = 0; i < skipped; i++) assert.ok(t.skip().ok)
    t.players().forEach(t.lock)
    for (let i = 0; i < 10 && t.room.getState().status === 'playing'; i++) t.wait(10_000)
    assert.equal(t.room.getState().lastResult.endReason, 'too-few-players')
    return t.view().moment
  }
  assert.equal(await early(0), null)
  assert.match((await early(1)).text, /computer|Nobody won/)
  assert.ok((await early(2, 3)).ids.length > 0)
  // A skipped round wasn't played.
  assert.equal(await early(0, 1, 2), null)
  assert.equal(await early(0, 3, 2), null)
  assert.deepEqual(await early(1, 1, 1), await early(1))
  assert.deepEqual(await early(1, 3, 1), await early(1, 3))
})

test('a little player paints a wider line, and the TV is not told who that is', async () => {
  const line = little => {
    const round = open([{ id: 'a', little }, { id: 'b' }])
    round.run(WAIT_STEPS)
    place(round.world.crabs[0], 100, 200)
    place(round.world.crabs[1], 800, 500)
    round.world.nextToken = Infinity
    round.run(60, () => go(1, 0))
    return round.world.crabs[0].cells
  }
  assert.ok(line(true) > line(false), `${line(true)} ${line(false)}`)
  const t = await table({ players: 2, little: ['p2'] })
  assert.ok(!JSON.stringify(t.tv()).includes('little'))
})

// Chance alone makes a tenth in this few rounds, so the strict line is for SPLASH_GAMES=2000.
test('equal crabs are equal: nobody wins too often, and no start is better', () => {
  const rounds = Math.min(480, GAMES + 8)
  const off = rounds < 400 ? 0.2 : 0.1
  for (const players of [3, 8]) {
    const wins = new Array(players).fill(0)
    const share = new Array(players).fill(0)
    for (let seed = 1; seed <= rounds; seed++) {
      const round = open(Array.from({ length: players }, (_, i) => ({ id: `p${i}` })), { seed })
      const around = round.world.crabs.map(({ x, y }) => Math.floor((Math.atan2((y - 270) / 175, (x - 480) / 330) / Math.PI / 2 + 1) * players) % players)
      const thumbs = {}
      while (over(round.world) === null) {
        if (round.world.step % 6 === 0) round.world.crabs.forEach((crab, i) => { thumbs[crab.id] = steers(round, i) })
        step(round.world, thumbs, round.random)
      }
      const { cells } = over(round.world)
      const all = cells.reduce((sum, n) => sum + n, 0)
      wins[cells.indexOf(Math.max(...cells))] += 1
      cells.forEach((n, i) => { share[around[i]] += n / all / rounds * players })
    }
    assert.ok(Math.max(...wins) < rounds / players * (rounds < 400 ? 2.5 : 2), `${players}: ${wins}`)
    assert.ok(share.every(n => Math.abs(n - 1) < off), `${players}: ${share}`)
  }
})

// How many rounds the first crab wins, as times an equal share. The others steer as the tests' crabs do, and so does
// the first, unless it has a thumb of its own.
function shareOfWins(rounds, crabs, { little = false, thumb = null } = {}) {
  let wins = 0
  for (let seed = 1; seed <= rounds; seed++) {
    const round = open(Array.from({ length: crabs }, (_, i) => ({ id: `p${i}`, little: little && i === 0 })), { seed: seed * 7919 })
    const thumbs = {}
    while (over(round.world) === null) {
      if (round.world.step % 6 === 0) {
        round.world.crabs.forEach((crab, i) => { thumbs[crab.id] = (i === 0 && thumb) || steers(round, i) })
      }
      step(round.world, thumbs, round.random)
    }
    const { cells } = over(round.world)
    const most = Math.max(...cells)
    if (cells[0] === most) wins += 1 / cells.filter(n => n === most).length
  }
  return wins / rounds * crabs
}

// Each limit is more than four standard deviations from what it really is: 1.19, 1.26 and 1.25.
test('a little player who steers like everybody wins a bit more often, and never most of the time', () => {
  for (const [crabs, rounds, most] of [[2, 1700, 1.3], [3, 1100, 1.5], [8, 2800, 1.5]]) {
    const share = shareOfWins(rounds, crabs, { little: true })
    assert.ok(share >= 1 && share <= most, `${crabs} crabs: ${share} times an equal share`)
  }
})

test('a phone nobody touches does not win more than its share', () => {
  for (const crabs of [2, 8]) {
    const share = shareOfWins(200, crabs, { thumb: nobody })
    assert.ok(share <= 1, `${crabs} crabs: ${share} times an equal share`)
  }
})

test('with eight crabs four steps of news fit in a frame, and the whole floor with a second of news in a scene', () => {
  const round = open(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })))
  let most = 0
  let whole = 0
  while (over(round.world) === null) {
    const inputs = Object.fromEntries(round.world.crabs.map((crab, i) => [crab.id, steers(round, i)]))
    step(round.world, inputs, round.random)
    most = Math.max(most, JSON.stringify(frame(round.world, round.world.step - 4)).length)
    whole = Math.max(whole, JSON.stringify([scene(round.world), frame(round.world, round.world.step - MAX_FRAME_GAP_STEPS)]).length)
  }
  assert.ok(most <= MAX_FRAME_BYTES, `${most} bytes for four steps`)
  assert.ok(whole <= MAX_SCENE_BYTES / 4, `${whole} bytes for everything`)
  assert.equal(ROWS * COLUMNS, CELLS)
})

test(`${GAMES} games for each number of players end, with whole points that add up`, async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const t = await table({ players, seed, little: seed % 3 === 0 ? ['p1'] : [] })
      const random = mulberry32(seed * 31 + players)
      playLiveGame(t, wander(seed), {
        seed,
        onStep(tick) {
          if (random() > 0.0008) return
          const ids = t.players()
          const id = ids[Math.floor(random() * ids.length)]
          const what = random()
          if (what < 0.3) t.lock(id)
          else if (what < 0.6) t.unlock(id)
          else if (what < 0.75 && ids.length < 8) t.join()
          else if (what < 0.85 && ids.length > 1) t.leave(id)
          else if (what < 0.9) t.skip()
        },
      })
      assert.equal(t.view().stage, 'results')
      for (const score of Object.values(t.scores())) assert.ok(Number.isInteger(score) && score >= 0 && score <= 400)
    }
  }
})
