import '../../live/phone.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, MAX_SCENE_BYTES } from '../../live/world.mjs'
import { REACT_STEPS, RIVALS_ROW } from '../../rivals.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import bot, { openEyes, person, steer } from './bot.test.mjs'
import { LAGOON, SPEED, bodyOf, rimAt, swim } from './lagoon.mjs'
import {
  BACK_STEPS, BITES, END_STEPS, EVENTS, GLOW_STEPS, LEAST_SIZE, POINT, RUSH_STEPS, START_SIZE, STATES, STEPS, WAIT_STEPS,
  frame, longOf, over, scene, step, world,
} from './rules.mjs'

const GAMES = Number(process.env.EELS_GAMES ?? 6) // for each number of players. games/try plays 40 more of each.
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 3, ...more })
const NAMES = 'abcdefgh'

const nobody = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const go = (way, button = false, push = 1) => ({ ...nobody, x: Math.cos(way) * push, y: Math.sin(way) * push, held: true, button })

// A round without a room, for a look at the world itself. No food unless a test lays some.
function open(count, { computers = 0, seconds = 60, speed = 'normal', strength = 0.35, little = [], seed = 1, wait = false, food = false, room = 1 } = {}) {
  const random = mulberry32(seed)
  const eels = Array.from({ length: count + computers }, (_, i) => ({ id: i < count ? NAMES[i] : null, slot: i, little: little.includes(NAMES[i]) }))
  const made = world({ step: 'play', round: 1, lengths: [seconds], speed, against: 'big-', strength: { 'big-': strength }, eels }, { random })
  if (room !== null) made.room = room // As big as for four, whoever is in it.
  const round = {
    world: made, eels: made.eels, events: [], left: [],
    run(steps, thumb = () => nobody) {
      for (let n = 0; n < steps; n++) {
        if (!food) for (const [id, one] of made.food) if (one.owner === -1 && !one.laid) made.food.delete(id)
        step(made, Object.fromEntries(eels.filter(({ id }) => id && !round.left.includes(id)).map(({ id }) => [id, thumb(id, n)])), random)
        round.events.push(...made.events.filter(([at]) => at === made.step))
      }
      return round
    },
    kinds: () => round.events.map(([, kind]) => kind),
  }
  return wait ? round : round.run(WAIT_STEPS + GLOW_STEPS + 2, (_, n) => (n < WAIT_STEPS ? nobody : go(0)))
}
// Puts an eel somewhere, swimming that way, with its whole body behind it.
function place(eel, x, y, way, size = START_SIZE) {
  const long = longOf(size)
  const trail = []
  for (let far = long; far >= 0; far -= 3) trail.push([x - Math.cos(way) * far, y - Math.sin(way) * far, long - far])
  Object.assign(eel, { on: true, x, y, way, size, long, trail, swum: long, glow: 0, longest: Math.max(eel.longest, size) })
}
const lay = (round, x, y, value = 1, owner = -1) => {
  const id = 900 + round.world.food.size
  round.world.food.set(id, { id, x, y, value, owner, at: -100, falls: false, laid: true })
}

function endRound(t, points) {
  const outcome = { eels: t.state().eels.map((_, i) => ({ longest: points[i]?.[0] ?? 0, points: points[i]?.[1] ?? points[i]?.[0] ?? 0, caught: points[i]?.[2] ?? 0 })) }
  const result = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome }, t.room.getState().lastNow)
  assert.ok(result.ok, result.code)
}

test('one round: ready, play, how long everybody got, and a line that says why', async () => {
  const t = await table()
  assert.deepEqual([t.tv().step, t.phone('p1').step], ['ready', 'ready'])
  t.waitForDeadline()
  assert.equal(t.tv().step, 'play')
  endRound(t, [[84, 90, 3], [40], [12]])
  assert.deepEqual([t.tv().step, t.tv().result[0]], ['count', { longest: 84, points: 90, caught: 3 }])
  assert.deepEqual([t.phone('p1').first, t.phone('p2').first, t.phone('p2').points], [true, false, 40])
  assert.deepEqual(t.scores(), { p1: 90, p2: 40, p3: 12 })
  t.waitForDeadline()
  assert.deepEqual(t.view().moment, { text: 'Grew to 84 and caught 3 eels!', ids: ['p1'] })
})

test('settings: one, two or three minutes, where three are two rounds and add up, and a gentle speed', async () => {
  for (const [length, lengths] of [['one', [60]], ['two', [120]], ['three', [90, 90]]]) {
    const t = await table({ options: { length } })
    t.waitForDeadline()
    for (const [i, seconds] of lengths.entries()) {
      assert.equal(world(t.state(), { random: mulberry32(1) }).left, seconds * STEPS)
      assert.equal(t.tv().pill, lengths.length > 1 ? `Round ${i + 1} of 2` : '')
      assert.deepEqual(t.tv().before, i ? [30, 20, 0] : [])
      endRound(t, [[30, 30, 1], [20]])
      t.waitForDeadline()
    }
    assert.equal(t.view().stage, 'results')
    assert.equal(t.scores().p1, 30 * lengths.length)
  }
  assert.ok(SPEED.gentle < SPEED.normal)
})

test('the settings row of the computer players is the same as in every game', async () => {
  const { default: manifest } = await import('./game.json', { with: { type: 'json' } })
  assert.deepEqual(manifest.options.find(({ key }) => key === 'rivals'), RIVALS_ROW)
})

test('alone there are three computers, with company none, and with "Always" four eels in all', async () => {
  const count = async (players, rivals) => {
    const t = await table({ players, options: { rivals } })
    t.waitForDeadline()
    const { eels } = t.tv()
    assert.equal(new Set(eels.map(({ slot }) => slot)).size, eels.length, 'a colour each')
    assert.equal(eels.filter(({ id }) => id !== null).length, players)
    return eels.length - players
  }
  assert.deepEqual([await count(1, 'alone'), await count(2, 'alone'), await count(1, 'friends'), await count(2, 'friends'), await count(4, 'friends'), await count(8, 'friends')], [3, 0, 3, 2, 0, 0])
})

test('against the computer: who really won, and it gets better or worse for the next game of the evening', async () => {
  const t = await table({ players: 1 })
  const strength = () => t.state().strength['big-']
  const play = points => {
    t.waitForDeadline()
    endRound(t, points)
    const after = strength()
    t.waitForDeadline()
    return after
  }
  assert.equal(strength(), 0.22)
  assert.equal(play([[50, 60], [40]]), 0.34)
  assert.deepEqual(t.view().moment, { text: 'You beat the computer 60 to 40.', ids: ['p1'] })
  t.again()
  assert.equal(strength(), 0.34)
  assert.equal(play([[30], [40]]), 0.22)
  assert.equal(t.view().moment.text, 'The computer won 40 to 30.')
  assert.equal(t.view().standings[0].place, null, 'nobody is told they won')
  t.again()
  assert.equal(play([[40], [40]]), 0.22, 'a tie changes nothing')
  assert.equal(t.view().moment.text, 'Level with the computer at 40!')
  assert.deepEqual(Object.keys(t.scores()), ['p1'])
})

test('when a computer was the longest, the results say so and nobody comes first, whoever else is there', async () => {
  const end = async (t, points, before = () => {}) => {
    t.waitForDeadline()
    before()
    endRound(t, points)
    return t
  }
  const seen = async t => {
    if (t.view().stage !== 'results') t.waitForDeadline()
    const { moment, standings } = t.view()
    return { ...moment, places: Object.fromEntries(standings.map(({ id, place }) => [id, place])) }
  }
  const won = { title: 'The computer won!', text: '40 to 30.' }

  // Somebody came in during the round, so there are two people in it and three computers.
  const joined = await table({ players: 1 })
  await end(joined, [[30], [40], [12], [10], [9]], () => joined.join())
  assert.deepEqual(await seen(joined), { ...won, ids: ['p1'], places: { p1: null, p2: null } })
  // Everybody plays against them.
  const always = await table({ players: 2, options: { rivals: 'friends' } })
  assert.deepEqual(await seen(await end(always, [[20], [30], [40]])), { ...won, ids: ['p2'], places: { p1: null, p2: null } })
  const level = await table({ players: 2, options: { rivals: 'friends' } })
  assert.deepEqual(await seen(await end(level, [[40], [30], [40]])),
    { title: 'A tie with the computer!', text: '40 to 40.', ids: ['p1'], places: { p1: null, p2: null } })
  const people = await table({ players: 2, options: { rivals: 'friends' } })
  assert.deepEqual(await seen(await end(people, [[50], [30], [40]])), { text: 'Grew to 50!', ids: ['p1'], places: { p1: 1, p2: 2 } })

  // Somebody who came in when it was over didn't play: no place for them, and it says the same about who did.
  const late = await end(await table({ players: 1 }), [[30], [40]])
  late.join()
  assert.deepEqual(await seen(late), { text: 'The computer won 40 to 30.', ids: ['p1'], places: { p1: null, p2: null } })
  const beaten = await end(await table({ players: 1 }), [[50], [40]])
  beaten.join()
  assert.deepEqual(await seen(beaten), { text: 'You beat the computer 50 to 40.', ids: ['p1'], places: { p1: 1, p2: null } })
  // And when whoever played has left, it's still the computer that won, not the one who came.
  const left = await end(await table({ players: 1 }), [[50], [40]])
  left.join()
  left.leave('p1')
  assert.deepEqual(await seen(left), { text: 'The computer won!', ids: [], places: { p2: null } })
})

test('how strong the computer is belongs to whoever played, not to the next person', async () => {
  const t = await table({ players: 1 })
  const strength = () => t.state().strength['big-']
  t.waitForDeadline()
  endRound(t, [[50], [10]])
  t.waitForDeadline()
  t.again()
  assert.equal(strength(), 0.34)
  t.waitForDeadline()
  endRound(t, [[50], [10]])
  t.waitForDeadline()
  const next = t.join()
  t.leave('p1')
  t.again()
  assert.deepEqual([t.tv().eels[0].id, strength()], [next, 0.22])
})

test('a locked phone keeps its colour: a computer makes room for somebody new when the colours run out', () => {
  const round = open(3, { computers: 4 })
  const computers = () => round.eels.filter(({ computer, gone }) => computer && !gone).length
  const come = ids => step(round.world, Object.fromEntries([...ids].map(id => [id, id === 'c' ? { ...nobody, away: true } : go(0)])), () => 0.5)
  come('abc')
  come('abcd')
  assert.equal(computers(), 4, 'eight colours for eight')
  come('abcde')
  assert.equal(computers(), 3, 'c is away, and has a colour all the same')
})

test('a tie at the top is a tie on the phone', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  endRound(t, [[40], [40], [20], [10]])
  assert.deepEqual([t.phone('p1').first, t.phone('p1').shared], [true, true])
  const alone = await table({ players: 1 })
  alone.waitForDeadline()
  endRound(alone, [[40], [30], [30], [10]])
  assert.deepEqual([alone.phone('p1').first, alone.phone('p1').shared], [true, false])
})

test('a little player starts against a weaker computer, and it never gets better than half', async () => {
  const t = await table({ players: 1, little: ['p1'] })
  assert.equal(t.state().strength['little-'], 0.1)
  for (let n = 0; n < 6; n++) {
    t.waitForDeadline()
    endRound(t, [[50], [10]])
    if (n === 5) assert.equal(t.state().strength['little-'], 0.5)
    t.waitForDeadline()
    t.again()
  }
})

test('for three seconds the eels stay where they are, and then they always swim', () => {
  const round = open(2, { wait: true })
  const [a] = round.eels
  const { x, y } = a
  round.run(WAIT_STEPS, () => go(-Math.PI / 2))
  assert.deepEqual([a.x, a.y], [x, y])
  assert.equal(frame(round.world, round.world.step)[1][3], 27, 'its eyes go up')
  round.run(20)
  assert.ok(Math.hypot(a.x - x, a.y - y) > 20 * SPEED.normal * 0.9, 'also without a thumb')
})

test('it turns in a curve to where the thumb points, and more calmly when the thumb is near the middle', () => {
  const turned = push => {
    const round = open(1)
    place(round.eels[0], 480, 246, 0)
    round.run(6, () => go(Math.PI / 2, false, push))
    return round.eels[0].way
  }
  assert.ok(turned(1) > 0.6 && turned(1) < 1.2, `${turned(1)}`)
  assert.ok(turned(0.03) < turned(1) * 0.65 && turned(0.03) > turned(1) * 0.4)
  assert.equal(turned(0.2), turned(1), 'but a small push is all it takes')
  const round = open(1)
  place(round.eels[0], 300, 246, 0)
  round.run(40, () => go(Math.PI))
  assert.ok(Math.abs(Math.cos(round.eels[0].way) + 1) < 0.02, 'all the way round')
})

test('the eel turns well at every step of the thumb, from Calm to Quick', () => {
  const { FEELS, pushOf } = globalThis.HafaInput
  for (const feel of FEELS) {
    // A small slide: 25 points down. The eel swims to the right and is asked to go down.
    const round = open(1)
    const [eel] = round.eels
    place(eel, 480, 200, 0)
    let steps = 0
    while (eel.way < Math.PI / 2 - 0.2 && steps < 60) {
      round.run(1, () => go(Math.PI / 2, false, pushOf(25, feel)))
      steps += 1
    }
    assert.ok(steps <= 18, `${feel.name}: ${steps} steps for a quarter turn`)
  }
})

test('the rim turns an eel and never stops or bursts it', () => {
  const random = mulberry32(3)
  for (let n = 0; n < 300; n++) {
    const room = [0.6, 1, 1.28][n % 3] // for two, for four and for eight
    let at
    do at = { x: LAGOON.x + (random() - 0.5) * 920 * room, y: LAGOON.y + (random() - 0.5) * 468 * room, way: random() * 7, head: 12 }
    while (rimAt(at.x, at.y, room).far < 13)
    const want = random() * 7
    for (let i = 0; i < 300; i++) {
      const next = { ...swim(at, want, 1, n % 2 === 0, 'normal', room), head: 12 }
      assert.ok(rimAt(next.x, next.y, room).far >= 11.9, `${next.x} ${next.y}`)
      at = next
    }
    // Pushed at the rim it goes along to the place it wants and turns round there, so it still moves.
    const ten = { ...at }
    for (let i = 0; i < 10; i++) at = { ...swim(at, null, 0, false, 'normal', room), head: 12 }
    assert.ok(Math.hypot(at.x - ten.x, at.y - ten.y) > 8, `stuck at ${ten.x} ${ten.y}`)
  }
})

test('eating makes it longer and thicker, by one for every few bites', () => {
  const round = open(1)
  const [a] = round.eels
  place(a, 200, 246, 0)
  for (let i = 0; i < POINT; i++) lay(round, 240 + i * 20, 246, 2)
  round.run(100)
  assert.equal(a.size, START_SIZE + POINT * 2)
  assert.equal(over({ ...round.world, left: 0, endedAt: 0, step: 999 }).eels[0].points, 8)
  assert.ok(a.long > longOf(START_SIZE) + 8 && bodyOf(a.size) > bodyOf(START_SIZE))
  assert.ok(longOf(200 * BITES, 8) < 620, 'and the longest still fits')
})

test('into somebody\'s body: it bursts into food for all, and is back small after two seconds, glowing', () => {
  const round = open(2)
  const [a, b] = round.eels
  place(a, 480, 246, 0, 40 * BITES)
  place(b, 430, 320, -Math.PI / 2, 50 * BITES) // Swims up into a's body, and is longer.
  round.run(40, id => go(id === 'a' ? 0 : -Math.PI / 2))
  assert.deepEqual(round.events.find(([, kind]) => kind === EVENTS.burst).slice(1), [EVENTS.burst, 1, 0])
  assert.deepEqual([b.on, a.on, a.bursts, b.longest], [false, true, 1, 50 * BITES])
  const left = [...round.world.food.values()].filter(({ owner }) => owner === 1)
  assert.ok(left.length > 10 && left.every(({ x, y }) => rimAt(x, y, 1).far > 20))
  const [burstAt] = round.events.find(([, kind]) => kind === EVENTS.burst)
  round.run(BACK_STEPS - (round.world.step - burstAt), () => go(0))
  assert.ok(b.on && b.size === START_SIZE && b.glow === GLOW_STEPS)
  assert.ok(round.kinds().includes(EVENTS.back))
  // Nothing happens to it, or through it, while it glows.
  place(a, b.x + 60, b.y, Math.PI, 40 * BITES)
  round.run(25, id => go(id === 'a' ? Math.PI : 0))
  assert.deepEqual(round.kinds().filter(kind => kind === EVENTS.burst).length, 1)
})

test('a glow that goes out while two are in each other bursts neither, whichever one glowed', () => {
  for (const glows of ['a', 'b']) {
    const round = open(2)
    const [a, b] = round.eels
    const bursts = () => round.kinds().filter(kind => kind === EVENTS.burst).length
    const across = () => { // b swims up through the middle of a's body.
      place(a, 600, 246, 0, 60 * BITES)
      place(b, 480, 262, -Math.PI / 2)
    }
    const steer = id => go(id === 'a' ? 0 : -Math.PI / 2)
    across()
    round.eels['ab'.indexOf(glows)].glow = 2
    round.run(3, steer)
    assert.deepEqual([a.glow, b.glow], [0, 0], 'it goes out on time')
    round.run(20, steer)
    assert.deepEqual([bursts(), a.on, b.on], [0, true, true], `${glows} glowed`)
    // Once they were apart it counts again.
    across()
    round.run(3, steer)
    assert.deepEqual([bursts(), b.on], [1, false])
  }
})

test('nobody stays safe by following a tail: for everybody else the glow is over', () => {
  const round = open(3)
  const [a, b, c] = round.eels
  place(a, 500, 246, 0, 60 * BITES)
  place(b, 300, 246, 0) // On a's tail, and stays there.
  place(c, 280, 330, -Math.PI / 2, 20 * BITES)
  b.glow = 2
  round.run(30, id => go(id === 'c' ? -Math.PI / 2 : 0))
  assert.equal(b.glow, 0)
  assert.ok(b.on, 'still on a')
  place(c, b.x - 35, b.y + 20, -Math.PI / 2, 20 * BITES)
  round.run(4, id => go(id === 'c' ? -Math.PI / 2 : 0))
  assert.deepEqual([a.on, b.on, c.on], [true, true, false], 'c bursts on b')
})

test('its own body does nothing', () => {
  const round = open(1)
  place(round.eels[0], 480, 246, 0, 90 * BITES)
  round.run(200, (_, n) => go(n * 0.15))
  assert.equal(round.events.length, 0)
})

test('head to head: the shorter one bursts, and both when they are the same', () => {
  for (const [sizes, on] of [[[30, 20], [true, false]], [[20, 30], [false, true]], [[25, 25], [false, false]]]) {
    const round = open(2)
    const [a, b] = round.eels
    place(a, 440, 246, 0, sizes[0] * BITES)
    place(b, 520, 246, Math.PI, sizes[1] * BITES)
    round.run(14, id => go(id === 'a' ? 0 : Math.PI))
    assert.deepEqual([a.on, b.on], on)
  }
})

test('a dash is faster, leaves food behind that adds up, and stops at the least size', () => {
  const round = open(2)
  const [a, b] = round.eels
  place(b, 480, 420, 0)
  place(a, 330, 200, 0, 30 * BITES)
  round.run(60, id => go(0, id === 'a'))
  assert.ok(a.x - 330 > 60 * SPEED.normal * 1.6)
  const dropped = [...round.world.food.values()].filter(({ owner }) => owner === 0).reduce((sum, { value }) => sum + value, 0)
  assert.equal(a.size + dropped, 30 * BITES)
  assert.ok(dropped >= 15)
  assert.equal(a.longest, 30 * BITES, 'the points stay')
  round.run(1, () => go(0)) // Lets go of the button.
  place(a, 160, 330, 0, LEAST_SIZE)
  round.events.length = 0
  const own = () => [...round.world.food.values()].filter(({ owner }) => owner === 0).length
  const before = own()
  round.run(20, id => go(0, id === 'a'))
  assert.ok(a.size >= LEAST_SIZE)
  assert.equal(own(), before)
  assert.deepEqual(round.kinds(), [EVENTS.small], 'once for a press')
})

test('what came from others counts half again, what came from yourself doesn\'t', () => {
  for (const [owner, points] of [[1, 12], [0, 10], [-1, 10]]) {
    const round = open(2)
    place(round.eels[1], 480, 420, 0)
    place(round.eels[0], 200, 200, 0)
    lay(round, 240, 200, POINT * 4, owner)
    round.run(20, () => go(0))
    assert.equal(frame(round.world, 0)[1][5], points)
  }
})

test('whoever is leading wears the crown, and leaves a feast', () => {
  const eatable = crowned => {
    const round = open(2)
    const [a, b] = round.eels
    place(a, 480, 246, 0, 40 * POINT)
    place(b, 430, 320, -Math.PI / 2, 30 * POINT)
    b.ate = crowned ? 40 * POINT : 0 // Shorter now, but with more points.
    round.run(1, id => go(id === 'a' ? 0 : -Math.PI / 2))
    assert.equal(round.world.crown, crowned ? 1 : 0)
    assert.ok(frame(round.world, 0)[1][(crowned ? 1 : 0) * 6 + 4] & STATES.crown)
    round.run(40, id => go(id === 'a' ? 0 : -Math.PI / 2))
    assert.equal(b.on, false)
    if (crowned) assert.equal(round.world.crown, -1, 'and nobody has it while the leader is out')
    return [...round.world.food.values()].reduce((sum, { value, owner }) => sum + (owner === 1 ? value : 0), 0) + a.ate
  }
  assert.ok(eatable(true) > eatable(false) * 1.4)
  const small = open(2)
  small.run(1)
  assert.equal(small.world.crown, -1, 'nobody leads yet')
  // In the second of two rounds what counts is both together, as under the lagoon.
  const second = open(2)
  Object.assign(second.eels[1], { before: 50 })
  place(second.eels[0], 480, 100, 0, 30 * POINT)
  second.run(1)
  assert.equal(second.world.crown, 1)
})

test('two have a small lagoon and something falls into the middle for them, a crowd has a big one and glows longer', () => {
  const sizes = [2, 3, 4, 8].map(count => open(count, { room: null }).world.room)
  assert.ok(sizes[0] < 0.7 && sizes[0] < sizes[1] && sizes[1] < sizes[2] && sizes[2] === 1 && sizes[3] > 1.2, `${sizes}`)
  const two = open(2, { room: null, seconds: 120 })
  two.run(60 * STEPS, (id, n) => go(n / 20))
  const treats = () => two.kinds().filter(kind => kind === EVENTS.treat).length
  assert.ok(treats() >= 1)
  for (const id of [...two.world.food.keys()]) two.world.food.delete(id)
  const before = treats()
  two.run(12 * STEPS, (id, n) => go(n / 20))
  assert.equal(treats(), before + 1, 'when the last ones are gone')
  assert.ok(two.eels.every(({ on, x, y }) => !on || rimAt(x, y, two.world.room).far > 0))
  // When more come it opens, and it never closes around anybody.
  step(two.world, Object.fromEntries('abcd'.split('').map(id => [id, go(0)])), () => 0.5)
  assert.equal(two.world.room, 1)
  assert.equal(frame(two.world, 0)[0][3], 100)
  step(two.world, { a: go(0) }, () => 0.5)
  assert.equal(two.world.room, 1)
  // Two who are left of three have the lagoon of three, and the food of two.
  const three = open(3, { room: null, seconds: 120 })
  three.run(20 * STEPS, (id, n) => go(n / 20))
  assert.ok(!three.kinds().includes(EVENTS.treat))
  three.run(13 * STEPS, (id, n) => (id === 'c' ? { ...nobody, away: true } : go(n / 20)))
  assert.equal(three.world.room, sizes[1])
  assert.ok(three.kinds().includes(EVENTS.treat))
  const glow = count => {
    const round = open(count, { room: null })
    Object.assign(round.eels[0], { on: false, out: 1 })
    round.run(1, () => go(0))
    return round.eels[0].glow
  }
  assert.ok(glow(8) > glow(4))
})

test('in the last 20 seconds there is much more food, and it falls in', () => {
  const round = open(1, { food: true, seconds: 60 })
  const before = round.world.food.size
  round.run(round.world.left - RUSH_STEPS + 150)
  assert.ok(round.world.food.size > before * 1.35)
  assert.ok([...round.world.food.values()].some(({ falls }) => falls))
  assert.equal(frame(round.world, 0)[0][2], 1)
})

test('the round ends on time, with the longest each has been', () => {
  const round = open(1, { seconds: 60 })
  place(round.eels[0], 480, 246, 0, 40 * POINT)
  round.run(round.world.left)
  assert.equal(over(round.world), null)
  round.run(END_STEPS)
  assert.deepEqual(over(round.world).eels, [{ longest: 40, points: 40, caught: 0 }])
})

test('a little player reaches farther and glows longer', () => {
  const round = open(2, { little: ['a'] })
  const [a, b] = round.eels
  place(a, 200, 150, 0)
  place(b, 200, 350, 0)
  lay(round, 260, 150 + 32)
  lay(round, 260, 350 + 32)
  round.run(30, () => go(0))
  assert.deepEqual([a.size, b.size], [START_SIZE + 1, START_SIZE])
  Object.assign(a, { on: false, out: 1 })
  round.run(1, () => go(0))
  assert.equal(a.glow, GLOW_STEPS * 2)
})

test('somebody leaves or locks their phone: the eel turns to food, and comes back with them', () => {
  const round = open(2)
  const [a, b] = round.eels
  round.run(1, id => (id === 'a' ? { ...nobody, away: true } : go(0)))
  round.left.push('b')
  round.run(1, () => ({ ...nobody, away: true }))
  assert.deepEqual([a.gone, b.gone, a.on, b.on], [true, true, false, false])
  assert.deepEqual(frame(round.world, 0)[1].slice(0, 5), [-1, -1, 0, -1, STATES.out + STATES.gone])
  round.run(BACK_STEPS + 1, () => go(0))
  assert.ok(a.on && !a.gone && !b.on)
})

test('a phone that was locked before the round has no eel and no points until it is back', async () => {
  const t = await table({ players: 2, options: { length: 'one' } })
  t.lock('p2')
  t.wait(11_000)
  while (t.tv().step === 'ready') t.waitForDeadline()
  let seen = 0
  let burst = false
  playLiveRound(t, () => ({ x: 1, y: 0 }), { onStep(tick, round) {
    const [, eels, , , events] = JSON.parse(round.frame(Math.max(0, tick - 1)).json).f
    const i = t.state().eels.findIndex(({ id }) => id === 'p2')
    if (tick < 900) {
      assert.deepEqual(eels.slice(i * 6, i * 6 + 6), [-1, -1, 0, -1, STATES.out + STATES.gone, 0])
      for (let k = 0; k < events.length; k += 3) burst ||= events[k] === EVENTS.burst && events[k + 1] === i
    }
    if (tick === 900) t.unlock('p2')
    if (tick > 1000) seen = Math.max(seen, eels[i * 6 + 5])
  } })
  assert.equal(burst, false)
  assert.ok(seen >= 6, 'back, and with points of its own')
  // And one that is locked in 3, 2, 1 goes without leaving food.
  const round = open(2, { wait: true })
  round.run(20)
  round.run(WAIT_STEPS, id => (id === 'b' ? { ...nobody, away: true } : nobody))
  assert.deepEqual(round.kinds().filter(kind => kind === EVENTS.burst), [])
  assert.equal(frame(round.world, 0)[1][6 + 5], 0)
})

test('a latecomer gets an eel at once, and a computer makes room for the ninth', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  let eels = 0
  playLiveRound(t, () => ({ x: 1, y: 0 }), { onStep(tick, round) {
    const now = JSON.parse(round.frame(tick - 1).json).f[1]
    if (tick >= 200 && tick < 200 + 7 * 40 && tick % 40 === 0) {
      const id = t.join()
      assert.equal(t.phone(id).step, 'play')
    }
    if (tick === 600) {
      eels = now.length / 6
      assert.equal(eels, t.tv().eels.length)
      const here = t.tv().eels.filter((_, i) => !(now[i * 6 + 4] & STATES.gone))
      assert.equal(here.length, 8)
      assert.equal(new Set(here.map(({ slot }) => slot)).size, 8, 'and no two have the same colour')
    }
  } })
  assert.equal(eels, 11)
  assert.equal(t.tv().result.length, 11)
  assert.ok(t.players().every(id => t.scores()[id] >= 6))
})

test('everybody away before the round: it waits, and then it starts', async () => {
  const t = await table({ players: 1, options: { length: 'three' } })
  t.waitForDeadline()
  t.lock('p1')
  t.wait(11_000)
  endRound(t, [[20]])
  t.wait(60_000)
  assert.deepEqual([t.tv().step, t.view().paused], ['count', 'away'])
  t.unlock('p1')
  t.waitForDeadline()
  assert.equal(t.tv().step, 'play')
})

test('Skip: past the explaining, out of the round without points, and past the points', async () => {
  const t = await table()
  t.skip()
  assert.equal(t.tv().step, 'play')
  t.skip()
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment ?? null, null)
  assert.deepEqual(Object.values(t.scores()), [0, 0, 0])
})

test('the last line says why', async () => {
  const ends = async (points, players = 3) => {
    const t = await table({ players })
    t.waitForDeadline()
    endRound(t, points)
    t.waitForDeadline()
    return t.view().moment
  }
  assert.equal((await ends([[20, 20, 1], [10]])).text, 'Grew to 20 and caught 1 eel!')
  assert.equal((await ends([[20, 24], [10]])).text, 'Grew to 20!')
  assert.equal((await ends([[20], [20]])).text, 'They share it!')
})

// --- The computer's eels ---

test('they see late: something new changes nothing for a quarter of a second, and what isn\'t on the TV never does', () => {
  const ways = change => {
    const round = open(1, { computers: 1, strength: 1, food: true, seed: 5 })
    place(round.eels[0], 480, 420, 0)
    place(round.eels[1], 200, 246, 0)
    round.run(20, () => go(0))
    change(round)
    const at = []
    round.run(40, () => { at.push(round.eels[1].way); return go(0) })
    return at
  }
  const plain = ways(() => {})
  const wall = ways(({ eels }) => {
    const [a, b] = eels
    place(a, b.x + 75, b.y - 60, -Math.PI / 2, 40 * BITES)
  })
  let same = 0
  while (wall[same] === plain[same]) same += 1
  assert.ok(same > REACT_STEPS && same < 30, `it turns after ${same} steps`)
  const secret = ways(({ world: { pieces } }) => { for (let n = 0; n < 200; n++) pieces.push([950, 480, 0, 0]) })
  assert.deepEqual(secret.slice(0, 9), plain.slice(0, 9))
})

test('they are as fast as people and turn no sharper, also the strongest', () => {
  const round = open(1, { computers: 3, strength: 1, food: true, seconds: 120 })
  let [fast, sharp] = [0, 0]
  for (let n = 0; n < 1500; n++) {
    const before = round.eels.map(({ x, y, way, on }) => ({ x, y, way, on }))
    round.run(1)
    round.eels.forEach((eel, i) => {
      if (!eel.on || !before[i].on) return
      if (!eel.dash) fast = Math.max(fast, Math.hypot(eel.x - before[i].x, eel.y - before[i].y))
      if (rimAt(eel.x, eel.y, 1).far > 70) sharp = Math.max(sharp, Math.abs(Math.atan2(Math.sin(eel.way - before[i].way), Math.cos(eel.way - before[i].way))))
    })
  }
  assert.ok(fast < SPEED.normal + 0.01, `${fast}`)
  assert.ok(sharp < 0.151, `${sharp}`)
})

test('they don\'t go round in circles and don\'t burst all the time', t => {
  let [bursts, still] = [0, 0]
  for (let seed = 1; seed <= 6; seed++) {
    const round = open(1, { computers: 3, strength: 0.35, food: true, seconds: 120, seed })
    let was = null
    while (round.world.left > 0) {
      round.run(150)
      const now = round.eels.slice(1).map(({ x, y, longest, ate }) => ({ x, y, got: longest + ate }))
      if (was) now.forEach((eel, i) => { if (Math.hypot(eel.x - was[i].x, eel.y - was[i].y) < 40 && eel.got === was[i].got) still += 1 })
      was = now
    }
    bursts += round.events.filter(([, kind, who]) => kind === EVENTS.burst && who > 0).length
  }
  t.diagnostic(`a computer bursts ${(bursts / 18).toFixed(1)} times in two minutes`)
  assert.ok(bursts / 18 < 9, `${bursts / 18}`)
  assert.ok(still < 20, `${still} of 414 times one hadn't gone anywhere in five seconds`)
})

// --- Whole games ---

// People who play like people. Every step's frame goes to their eyes, as the TV would show it.
function family(t, seed, type = () => 'normal') {
  const random = mulberry32(seed)
  const people = {}
  let eyes = openEyes()
  let shown = 0
  return {
    steer(id) {
      const i = t.state().eels.findIndex(eel => eel.id === id)
      people[id] ??= person(random, type(id))
      return eyes.seen.scene && i !== -1 ? steer(eyes.seen, i, people[id]) : null
    },
    onStep(tick, round) {
      if (tick === 1) [eyes, shown] = [openEyes(), 0]
      const made = JSON.parse((tick === 1 ? round.scene() : round.frame(shown)).json)
      assert.ok(tick === 1 || made.s === undefined, 'too much for a frame')
      eyes.take(made.f, made.s ?? null)
      shown = tick
    },
  }
}

test('weak, middling and strong thumbs against the computer: about half of the games, once it knows them', { timeout: 600_000 }, async t => {
  for (const type of ['slow', 'normal', 'good']) {
    const table_ = await table({ players: 1, seed: 7, options: { length: 'one' } })
    let won = 0
    const games = 60 // With 24 a slow thumb, which wins about one in three, fell out of the range by chance.
    for (let n = 0; n < games; n++) {
      if (n > 0) table_.again()
      const { steer: thumb, onStep } = family(table_, 50 + n, () => type)
      playLiveGame(table_, thumb, { seed: 300 + n, onStep })
      won += table_.view().moment.text.startsWith('You beat') ? 1 : 0
    }
    t.diagnostic(`${type}: won ${won} of ${games}`)
    assert.ok(won >= games * 0.25 && won <= games * 0.75, `${type} won ${won} of ${games}`)
  }
})

test('whole games for every number of people: they end, everybody gets points and nothing is too big', { timeout: 600_000 }, async t => {
  let long = 0
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const table_ = await table({ players, seed, options: { length: 'one' } })
      const { steer: thumb, onStep } = family(table_, seed * 10 + players)
      playLiveGame(table_, thumb, { seed, onStep })
      const scores = Object.values(table_.scores())
      assert.ok(scores.every(points => points >= 6 && points < 400), `${scores}`)
      long = Math.max(long, ...scores)
    }
  }
  t.diagnostic(`the most points in a minute: ${long}`)
})

test('two meet often, and with eight an eel has time to grow', { timeout: 600_000 }, async t => {
  const median = list => list.sort((a, b) => a - b)[list.length >> 1]
  for (const [players, games] of [[2, 8], [8, 4]]) {
    const [bursts, lives] = [[], []]
    for (let n = 0; n < games; n++) {
      const table_ = await table({ players, seed: 40 + n })
      table_.waitForDeadline()
      const { steer: thumb, onStep } = family(table_, 90 + n, () => 'normal')
      const born = Array(players).fill(WAIT_STEPS)
      let last = WAIT_STEPS
      let shown = 0
      playLiveRound(table_, thumb, { seed: 500 + n, onStep(tick, round) {
        onStep(tick, round)
        const events = JSON.parse(round.frame(shown).json).f[4]
        shown = tick
        for (let k = 0; k < events.length; k += 3) {
          if (events[k] === EVENTS.back) born[events[k + 1]] = tick
          if (events[k] !== EVENTS.burst) continue
          bursts.push((tick - last) / STEPS)
          lives.push((tick - born[events[k + 1]]) / STEPS)
          last = tick
        }
      } })
    }
    const between = bursts.reduce((sum, one) => sum + one, 0) / bursts.length
    t.diagnostic(`${players} players: a burst every ${between.toFixed(1)} s, half of the eels live ${median(lives).toFixed(1)} s or more`)
    assert.ok(players === 2 ? between < 15 : median(lives) >= 8.5)
  }
})

test('the busiest moment: eight long eels burst at once, all dash, all eat, and it fits', () => {
  const round = open(8, { food: true, seconds: 120 })
  round.eels.forEach((eel, i) => place(eel, 860, 70 + i * 45, 0, 110 * BITES))
  round.world.left = RUSH_STEPS - 1
  let [most, biggest] = [0, 0]
  const look = () => {
    most = Math.max(most, Buffer.byteLength(`{"r":123,"t":12345,"f":${JSON.stringify(frame(round.world, round.world.step - 3))}}`))
    biggest = Math.max(biggest, JSON.stringify(scene(round.world)).length)
  }
  for (let n = 0; n < 12; n++) { round.run(1, () => go(Math.PI, true)); look() }
  round.eels.forEach((eel, i) => place(eel, i % 2 ? 440 : 520, 80 + (i >> 1) * 90, i % 2 ? 0 : Math.PI, 110 * BITES))
  for (let n = 0; n < 90; n++) { round.run(1, (id) => go('aceg'.includes(id) ? Math.PI : 0)); look() }
  assert.ok(round.kinds().filter(kind => kind === EVENTS.burst).length >= 8)
  assert.ok(most < MAX_FRAME_BYTES * 0.8, `${most} bytes`)
  assert.ok(biggest < MAX_SCENE_BYTES * 0.6, `${biggest} bytes`)
})

test('the longest names and eight players fit in every view', async () => {
  const t = await table({ players: 8 })
  t.waitForDeadline()
  endRound(t, Array.from({ length: 8 }, () => [199, 299, 29]))
  assert.ok(JSON.stringify(t.tv()).length < 2048)
  assert.equal(typeof bot.steer, 'function')
})
