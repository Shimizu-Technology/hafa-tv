// The rules every body game shares, played by the made-up people of games/test-body.mjs. The game is Star Reach.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { STEP_MS } from '../live/world.mjs'
import { MODULES_DIR, loadModules } from '../modules.mjs'
import { AWAY_MS } from '../room.mjs'
import { startTable } from '../table.mjs'
import bot from '../samples/reach/bot.test.mjs'
import { PEOPLE, helloThen, newCamera, openCamera, playBody, playBodyRound } from '../test-body.mjs'
import { LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, MIDDLE, NOBODY, RIGHT_FOOT, SLOW, bodyGame, follow, movedIn, newCrowd, placeOf, readMore } from './body.mjs'

const folder = new URL('../samples/reach/', import.meta.url)
const { stand, up, jump, wave, gone } = PEOPLE
const HOUSE = Object.freeze({ id: 'house', name: 'iPad', doing: 'ready', away: false })
const table = (options = {}, players = 2) => startTable({ folder, players, options })
const meet = (t, how = {}) => playBodyRound(t, { a: stand, ...how })
const two = { people: 'two' }

// A small game that writes down what it gets.
function watched({ sit = false, seconds = 30, ...more } = {}) {
  const seen = []
  const game = bodyGame({
    sit, seconds, unit: ['one', 'many'], begin: () => ({}), show: () => [], result: () => ({ score: 0, each: [0, 0] }), line: () => 'Good!',
    play: (round, places, now) => { seen.push({ places, ...now }) }, ...more,
  })
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const play = ({ people = 'one', middles = null, steps, give }) => {
    const { state } = game.start({ seats, options: { people }, now: 0 })
    const world = game.world({ ...state, step: 'play', camera: 'p1', on: true, middles }, { seats, random: () => 0.5 })
    for (let n = 0; n < steps && game.over(world) === null; n++) game.step(world, { p1: give(n, world) }, () => 0.5)
    return world
  }
  return { game, seen, play, seats }
}
const sent = (more, moreMs = 0) => ({ more, moreMs, pressed: false })

// ---------------------------------------------------------------- the numbers

test('only 69 whole numbers of the agreed form are news', () => {
  const good = newCamera({ count: 2 })({}, {})
  assert.equal(good.length, 69)
  const { both } = readMore(good)
  assert.deepEqual(both.map(({ sign }) => sign), [0, 0])
  const wrong = [
    good.slice(0, 68), [...good, 0], [0, ...good.slice(1)], good.with(1, 1001), good.with(2, 10), good.with(3, 6), good.with(3, 9),
    good.with(4, 101), good.with(9, 100), good.with(10, 101), good.with(10, -1), good.with(40, 0.5), null, undefined,
  ]
  for (const more of wrong) assert.equal(readMore(more), null, JSON.stringify(more?.slice(0, 12)))
})

test('joints come as the TV shows them: their left hand is on the left', () => {
  const { both: [a] } = readMore(newCamera()({ left: [300, 200] }))
  assert.ok(a.joints[LEFT_HAND][0] < 50, 'mirrored')
})

test('a hand that touches a place on the stage is there, however large they are in the picture and however wide it is', () => {
  for (const [count, place, wide, torso] of [[1, 0, 133, 21], [1, 0, 75, 16], [1, 0, 178, 30], [2, 1, 133, 18], [2, 0, 178, 24]]) {
    const { seen, play } = watched()
    const camera = newCamera({ count, wide, torso })
    const target = [[480, 270][count - 1] + place * 420 + 120, 130]
    const how = { right: target }
    play({ people: count === 2 ? 'two' : 'one', steps: 130, give: () => sent(place === 0 ? camera(how, {}) : camera({}, how)) })
    const [x, y] = seen.at(-1).places[place].points[6]
    assert.ok(Math.hypot(x - target[0], y - target[1]) < 14, `${count} ${wide} ${torso}: ${[x, y]}`)
  }
})

// ---------------------------------------------------------------- how much somebody moves

test('who stands still moves 0, also with the trembling of a real camera, and who dances does not', () => {
  // Joints a camera page saw in two free videos: games/camera/README.md.
  const recorded = JSON.parse(readFileSync(new URL('../camera/recorded.json', import.meta.url)))
  const at = (looks, from, to) => {
    const all = looks.map(([ms, p]) => ({ at: ms, joints: Array.from({ length: 13 }, (_, i) => {
      const k = [1, 2, 7, 8, 11, 12].indexOf(i)
      return k < 0 ? null : [Math.round(p[k * 3] / 10), Math.round(p[k * 3 + 1] / 10)]
    }) }))
    return all.filter(look => look.at >= from && look.at < to).map(look => movedIn(all.filter(one => one.at <= look.at && one.at > look.at - 300), 100))
  }
  const share = (list, good) => list.filter(good).length / list.length
  assert.ok(share(at(recorded.hops, 5_600, 6_400), n => n === 0) > 0.95, 'between two hops')
  assert.ok(share(at(recorded.lunges, 500, 6_000), n => n <= 10) > 0.95, 'standing in another room')
  assert.ok(Math.max(...at(recorded.hops, 6_400, 7_300)) === 100, 'a hop')

  const { seen, play } = watched()
  const camera = newCamera()
  play({ steps: 300, give: n => sent(camera(n < 200 ? {} : wave({ ms: n * STEP_MS }))) })
  assert.ok(seen.slice(0, 100).every(({ places: [one] }) => one.moved === 0))
  const waving = Math.max(...seen.slice(-30).map(({ places: [one] }) => one.moved)) // It's 0 for a moment where the hand turns.
  assert.ok(waving > 30, `${waving}`)
})

test('a late picture says when it was taken, and the same one again is no new look', () => {
  const crowd = newCrowd({ by: 'camera', count: 1 })
  const more = newCamera({ age: 200 })({})
  follow(crowd, sent(more, 0), 1_000, true)
  follow(crowd, sent(more, 33), 1_033, true)
  assert.equal(crowd.people[0].looks.length, 1)
  assert.equal(placeOf(crowd, crowd.people[0], 1_033).seenAt, 800)
})

// ---------------------------------------------------------------- jumps

test('a jump is one step long, over 99 too, and a page that counts anew makes none', () => {
  const { seen, play } = watched()
  const base = newCamera()({})
  const counts = [97, 97, 98, 98, 0, 0, 3, 3, 60, 60]
  play({ steps: 100 + counts.length, give: n => sent(base.with(9, counts[Math.max(0, n - 100)])) })
  assert.deepEqual(seen.filter(({ places: [one] }) => one.jumped).length, 3)
})

// ---------------------------------------------------------------- finding the place

test('meet waits for both, and 8 s after the first one it goes on with one', async () => {
  const t = await table(two)
  openCamera(t)
  let ticks = 0
  assert.equal(meet(t, { b: gone, onStep: (f, tick) => { ticks = tick } }).why, 'done')
  assert.ok(ticks > 240 && ticks < 340, `${ticks}`)
  const both = await table(two)
  openCamera(both)
  meet(both, { b: stand, onStep: (f, tick) => { ticks = tick } })
  assert.ok(ticks < 90, `${ticks}`)
})

test('standing, the middle is the middle of the picture: the TV asks for it, but never for more than 6 s', () => {
  const { game, seats } = watched()
  const { state } = game.start({ seats, options: {}, now: 0 })
  const world = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
  const camera = newCamera()
  const says = () => game.frame(world)[2][0][1]
  for (let n = 0; n < 60; n++) game.step(world, { p1: sent(camera({ side: 0.6 })) })
  assert.equal(says(), MIDDLE)
  for (let n = 0; n < 60 && !game.over(world); n++) game.step(world, { p1: sent(camera({ side: 0.1 })) })
  assert.equal(says(), 0)
  assert.equal(world.part, 1)
  const stubborn = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
  for (let n = 0; n < 260; n++) game.step(stubborn, { p1: sent(camera({ side: 0.6 })) })
  assert.equal(game.over(stubborn).why, 'done')
})

test('the 3-2-1 waits for somebody who is not in the middle, 5 s at most', () => {
  const { play } = watched()
  const camera = newCamera()
  assert.equal(play({ steps: 60, give: () => sent(camera({ side: 0.6 })) }).clock, -90)
  assert.ok(play({ steps: 60, give: n => sent(camera({ side: n < 30 ? 0.6 : 0 })) }).clock > -70)
  assert.ok(play({ steps: 200, give: () => sent(camera({ side: 0.6 })) }).clock > -50)
})

test('sitting, the middle is where they sat at the hello, and nobody asks for another', async () => {
  const { game, seen, play, seats } = watched({ sit: true })
  const { state } = game.start({ seats, options: {}, now: 0 })
  const world = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
  const camera = newCamera()
  while (!game.over(world)) game.step(world, { p1: sent(camera({ side: 0.8, sits: true, sign: 7 })) })
  const { middles } = game.over(world)
  assert.equal(middles[0].side, 80)
  play({ steps: 100, middles, give: () => sent(camera({ side: 0.8, sits: true })) })
  const [one] = seen.at(-1).places
  assert.equal(one.side, 0)
  assert.ok(Math.abs((one.points[1][0] + one.points[2][0]) / 2 - 480) < 10, 'and the TV shows them in the middle')
})

test('in a game one can sit in, whoever stands has the middle everybody has, and whoever sits their own. Each for themselves', () => {
  const { game, seen, play, seats } = watched({ sit: true })
  const { state } = game.start({ seats, options: { people: 'two' }, now: 0 })
  const world = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
  const camera = newCamera({ count: 2, wide: 178, torso: 20 })
  const says = () => game.frame(world)[2].map(place => place[1])
  for (let n = 0; n < 60; n++) game.step(world, { p1: sent(camera({ side: 0.7 }, { side: 0.7, sits: true })) })
  assert.deepEqual(says(), [MIDDLE, 0], 'only the one who stands is asked to come')
  while (!game.over(world)) game.step(world, { p1: sent(camera({}, { side: 0.7, sits: true })) })
  const { middles } = game.over(world)
  play({ people: 'two', steps: 140, middles, give: n => sent(camera({ side: n < 100 ? 0 : 0.7 }, { side: 0.7, sits: true })) })
  const { places } = seen.at(-1)
  assert.deepEqual(places.map(({ side }) => side), [70, 0])
  assert.ok(places[0].points[LEFT_SHOULDER][0] > 270 - 46 + 60, 'and stands beside it on the stage')
  // Whoever stands and then goes down low in the round doesn't sit all at once.
  play({ people: 'two', steps: 300, middles, give: n => sent(camera({ side: n < 100 ? 0 : 0.7, duck: n > 150 ? 1 : 0 }, null)) })
  assert.equal(seen.at(-1).places[0].side, 70)
})

// Their legs as one camera saw them: from the hips to the knees and to the feet, in % of the picture's height.
const legs = (more, knee, foot) => more.map((n, at) => {
  const joint = Math.floor((at - 10) / 2)
  if (joint < LEFT_KNEE || joint > RIGHT_FOOT) return n
  const [x, y] = [more[10 + LEFT_HIP * 2 + (joint - LEFT_HIP) % 2 * 2], more[11 + LEFT_HIP * 2]]
  return at % 2 === 0 ? x : y + (joint < LEFT_FOOT ? knee : foot)
})

test('in a game one can sit in, nobody is asked to come to the middle for long, however their legs were read', () => {
  const said = (count, how, look, sit = true) => {
    const { game, play } = watched({ sit })
    const camera = newCamera({ count, ...look })
    const signs = []
    const world = play({ people: count === 2 ? 'two' : 'one', steps: 240, give: (n, now) => {
      signs.push(game.frame(now)[2][0][1])
      return sent(legs(camera(how(n), count === 2 ? {} : null), Math.round(look.torso * 0.56), Math.round(look.torso * 1.5)))
    } })
    return { asked: signs.filter(sign => sign === MIDDLE).length, clock: world.clock, side: world.crowd.people[0].side }
  }
  // On a high stool, which looks as if they stood.
  const stool = said(1, () => ({ side: 0.55 }), { torso: 16 })
  assert.ok(stool.asked > 60 && stool.asked < 95 && stool.clock > 0 && stool.side === 0, JSON.stringify(stool))
  // Whoever still walks about isn't there yet, and whoever's arms wouldn't fit in the picture, or in their half, has to come.
  assert.ok(said(1, n => ({ side: 0.6 + n * 0.01 }), { torso: 16 }).asked > 200)
  assert.ok(said(1, () => ({ side: -2.2 }), { torso: 21 }).asked > 200)
  assert.ok(said(2, () => ({ side: 0.55 }), { torso: 20 }).asked > 200)
  assert.equal(said(2, () => ({ side: 0.55 }), { torso: 14 }).side, 0)
  const standing = said(1, () => ({ side: 0.55 }), { torso: 16 }, false)
  assert.ok(standing.asked > 200 && standing.side === 55, 'where everybody has to stand, the middle is the middle')
})

test('whoever stands up or sits down before "go" is read again, and in the round nobody is', () => {
  const camera = newCamera({ torso: 20 })
  const sits = () => legs(camera({ side: 0.7 }), 3, 18)
  const stands = () => legs(camera({ side: 0.7 }), 12, 30)
  const at = (clock, middles, before, after) => {
    const { play } = watched({ sit: true })
    let since = null
    const world = play({ steps: 260, middles, give: (n, now) => {
      if (now.clock > clock) since ??= n
      return sent(now.clock > clock ? after() : before())
    } })
    return Math.round(world.crowd.people[0].side / 10) * 10 + 0
  }
  const [chair, floor] = [[{ side: 70, x: 60.5, own: true, stands: false }], [{ side: 0, x: 50, own: false, stands: true }]]
  assert.equal(at(-60, chair, sits, sits), 0)
  assert.equal(at(-60, chair, sits, stands), 70, 'their middle is the one everybody has')
  assert.equal(at(-60, floor, () => legs(camera({}), 12, 30), sits), 0, 'their middle is the chair')
  assert.equal(at(5, chair, sits, stands), 0)
  assert.equal(at(5, floor, () => legs(camera({}), 12, 30), sits), 70)
  // One wrong look is no reason.
  let n = 0
  assert.equal(at(-60, chair, sits, () => (n++ % 12 === 0 ? sits() : stands())), 0)
})

test('the 3 s and the half second go by what is seen: not while they are away, not over a gap, and not while they walk closer', () => {
  // Starts "To the middle" for somebody who stands at 0.55, and says in which step it stopped.
  const settledAt = give => {
    const { game, seats } = watched({ sit: true })
    const { state } = game.start({ seats, options: {}, now: 0 })
    const world = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
    for (let n = 0; !game.over(world); n++) {
      game.step(world, { p1: give(n, newCamera({ torso: 16 })) })
      if (world.crowd.people[0].middle?.own) return n
    }
    return null
  }
  const there = camera => legs(camera({ side: 0.55 }), 9, 24)
  const [straight, away] = [settledAt((n, camera) => sent(there(camera))), settledAt((n, camera) => sent(n >= 50 && n < 100 ? camera(null) : there(camera)))]
  assert.ok(straight >= 88 && straight <= 95, `${straight}`)
  assert.ok(away >= 188 && away <= 195, `${away}: all over again`)
  const blink = settledAt((n, camera) => sent(n >= 50 && n < 54 ? camera(null) : there(camera)))
  assert.ok(blink >= 142 && blink <= 149, `${blink}: also after a moment`)
  // From 10 to 19 % of the picture's height, always at the same place in it.
  const walks = n => { const torso = 10 + n * 0.1; return sent(legs(newCamera({ torso })({ side: 0.9 * 10 / torso + 0.36 }), Math.round(torso * 0.56), Math.round(torso * 1.5))) }
  assert.equal(settledAt(n => walks(Math.min(n, 89))) >= 150, true)

  // Two pictures where they look as if they sat, half a second apart, and nothing new in between.
  const { play } = watched({ sit: true })
  const camera = newCamera({ torso: 20 })
  const [stands, sits] = [legs(camera({}), 12, 30), legs(camera({}), 3, 18)]
  const read = new Set()
  play({ steps: 80, give: (n, now) => { read.add(now.crowd.people[0].middle?.stands); return n < 20 || n > 35 ? sent(stands) : sent(sits, n < 35 ? (n - 20) * STEP_MS : 0) } })
  assert.ok(!read.has(false), [...read].join())
})

test('nobody gets a middle of their own where their arms do not fit, however they were read, and the hello ends all the same', () => {
  const meet = (people, look, ...how) => {
    const { game, seats } = watched({ sit: true })
    const { state } = game.start({ seats, options: { people }, now: 0 })
    const world = game.world({ ...state, step: 'meet', camera: 'p1' }, { seats })
    const camera = newCamera({ count: how.length, ...look })
    const asked = new Set()
    while (!game.over(world)) { game.step(world, { p1: sent(camera(...how)) }); asked.add(game.frame(world)[2][0][1]) }
    const { why, middles } = game.over(world)
    return { why, own: middles.map(({ own }) => own), asked: asked.has(MIDDLE), steps: world.step }
  }
  // Their legs aren't in the picture. At 93 % of it a hand would be outside.
  const edge = meet('one', { torso: 16 }, { side: 3.55, sits: true })
  assert.deepEqual([edge.why, edge.own, edge.asked], ['done', [false], true])
  assert.ok(edge.steps < 9 * 30, `${edge.steps}`)
  // Two who nearly touch each other in the middle of the picture.
  const close = meet('two', { torso: 16 }, { side: 1.6, sits: true }, { side: -1.6, sits: true })
  assert.deepEqual([close.why, close.own, close.asked], ['done', [false, false], true])
  assert.deepEqual(meet('one', { torso: 16 }, { side: 1.5, sits: true }).own, [true])
})

test('somebody on a chair far beside the middle moves as far to both sides as anybody', () => {
  const { seen, play } = watched({ sit: true })
  const camera = newCamera({ wide: 178, torso: 20 })
  // They sit 1.5 torsos to the right. The page says 100 for that, and for everything further out.
  const at = way => ({ side: 1.5 + way, sits: true })
  play({ steps: 400, give: n => sent(camera(at(n < 150 ? 0 : n < 250 ? 0.6 : -0.6))) })
  const [out, back] = [seen[130], seen.at(-1)].map(({ places: [one] }) => one.side)
  assert.ok(seen[0].places[0].side === 0 && Math.abs(out - 60) <= 8 && Math.abs(back + 60) <= 8, `${out} ${back}`)
})

// ---------------------------------------------------------------- somebody goes away

test('without somebody in the picture their place says so at once, with the time of the last one they were in', () => {
  const { seen, play } = watched()
  const camera = newCamera({ count: 2, age: 100 })
  play({ people: 'two', steps: 200, give: n => sent(camera({ left: [270, 98] }, {}).map((v, i, all) => (n >= 150 && i >= 3 && i < 36 ? (i === 3 ? 4 : i < 10 ? 0 : -1) : v))) })
  const last = seen.findLastIndex(({ places: [one] }) => one.here)
  const [before, first, later] = [seen[last], seen[last + 1], seen[last + 30]]
  assert.equal(Math.round(before.at - before.places[0].seenAt), 100)
  assert.ok(first.places[0].points, 'the last pose is still there, for drawing')
  for (const { places } of [first, later]) assert.equal(places[0].seenAt, before.places[0].seenAt)
  assert.deepEqual([later.places[0].points, later.places[1].here, later.places[1].seenAt], [null, true, Math.round(later.at - 100)])
  // Somebody who never came.
  const alone = watched()
  alone.play({ people: 'two', steps: 100, give: () => sent(camera({}, null)) })
  assert.ok(alone.seen.length > 0 && alone.seen.every(({ places: [, b] }) => !b.here && b.seenAt === -Infinity))
})

test('a phone that goes silent: it stands still 1.2 s after its last word', () => {
  const { play, game } = watched()
  const camera = newCamera()
  const stills = []
  // As the server gives it: a last word stands for half a second, and then there's none.
  play({ steps: 260, give(n, world) {
    stills.push(game.frame(world)[1][1])
    const ago = Math.max(0, n - 150) * STEP_MS
    return ago > 500 ? { more: null, moreMs: 0, pressed: false } : sent(camera({}), ago)
  } })
  const from = stills.findIndex(sign => sign === SLOW)
  assert.ok(from - 150 >= 36 && from - 150 <= 38, `${from - 150} steps`)
})

test('nobody there: everything stands still after 1.2 s, and goes on 0.7 s after they are back', () => {
  const { seen, play, game } = watched()
  const camera = newCamera()
  const stills = []
  const counts = []
  play({ steps: 300, give(n, world) {
    stills.push(game.frame(world)[1][1])
    counts.push(seen.length)
    return sent(camera(n >= 150 && n < 220 ? null : {}))
  } })
  const from = stills.findIndex(sign => sign === NOBODY)
  assert.ok(from - 150 >= 35 && from - 150 <= 38, `${from}`)
  const on = stills.findIndex((sign, i) => i > from && sign === 0)
  assert.ok(on - 220 >= 20 && on - 220 <= 23, `${on}`)
  assert.equal(counts[on] - counts[from], 1, 'and the round got nothing meanwhile, but for the step it goes on with')
})

test('one of two may leave: the other plays on, and the place says that nobody is there', () => {
  const { seen, play } = watched()
  const camera = newCamera({ count: 2 })
  const world = play({ people: 'two', steps: 300, give: n => sent(camera({}, n < 150 ? {} : null)) })
  assert.equal(world.still, false)
  assert.deepEqual(seen.at(-1).places.map(({ here }) => here), [true, false])
  assert.equal(seen.at(-1).places[1].joints, null)
})

test('a glimpse of 0.4 s without anybody takes nothing away, and too near is not playing', () => {
  const { seen, play } = watched()
  const camera = newCamera()
  play({ steps: 160, give: n => sent(camera(n >= 140 && n < 150 ? null : {})) })
  assert.ok(seen.every(({ places: [one] }) => one.joints && one.points))
  assert.equal(seen.filter(({ places: [one] }) => !one.here).length, 10, 'and it says from the first look that nobody is there')
  const near = play({ steps: 200, give: n => sent(camera({ sign: n < 100 ? 0 : 1 })) })
  assert.equal(near.still, true)
})

test('a phone that says nothing is slow, and after 25 s of it everybody can choose a camera again', async () => {
  const t = await table()
  openCamera(t)
  meet(t)
  const signs = new Set()
  const outcome = playBodyRound(t, { a: stand, camera: quietAfter(200), onStep: f => signs.add(f[1][1]) })
  assert.ok(signs.has(SLOW))
  assert.equal(outcome.why, 'lost')
  assert.equal(outcome.quiet, true)
  assert.equal(t.tv().step, 'camera')
  assert.equal(t.tv().off, true)
})
function quietAfter(steps) {
  const camera = newCamera()
  let n = 0
  return (...who) => (n++ > steps / 2 ? undefined : camera(...who))
}

test('they walk away: the round ends, and the camera stays theirs', async () => {
  const t = await table()
  openCamera(t)
  meet(t)
  assert.equal(playBodyRound(t, { a: ({ ms }) => (ms < 6_000 ? {} : null) }).why, 'lost')
  assert.equal(t.tv().step, 'rest')
  assert.equal(t.state().camera, 'p1')
})

// ---------------------------------------------------------------- taps, rests, and the end

test('what the camera page goes by, word for word', async () => {
  const t = await table(two)
  const body = id => t.phone(id).body
  assert.deepEqual(body('p1'), { step: 'camera', role: null, people: 2, sit: true })
  t.act('p1', 'camera', { on: 'soon' })
  assert.deepEqual([body('p1').role, body('p2').role, t.tv().soon], ['camera', null, true])
  assert.equal(t.act('p2', 'camera', { on: 'soon' }).code, 'already')
  assert.equal(t.act('p2', 'thumb').code, 'already')
  t.act('p1', 'camera', { on: 'yes' })
  assert.deepEqual([body('p1'), body('p2').role], [{ step: 'meet', role: 'camera', people: 2, sit: true }, 'watch'])
  meet(t, { b: stand })
  assert.equal(body('p1').step, 'play')
  t.skip()
  assert.equal(body('p1').step, 'rest')
  t.act('p1', 'camera', { on: 'no' })
  assert.deepEqual([body('p1').step, body('p1').role, t.tv().off], ['camera', null, true])
})

test('a camera that never comes, and one that goes away in every step', async () => {
  const never = await table()
  never.act('p1', 'camera', { on: 'soon' })
  never.wait(90_000)
  assert.deepEqual([never.state().step, never.state().camera], ['camera', null])
  never.waitForDeadline()
  assert.equal(never.view().status, 'results')
  for (const step of ['camera', 'rest']) {
    const t = await table()
    t.act('p1', 'camera', { on: 'soon' })
    if (step === 'rest') { t.act('p1', 'camera', { on: 'yes' }); meet(t); t.skip() }
    t.leave('p1')
    assert.deepEqual([t.state().step, t.state().camera], ['camera', null], step)
  }
})

// Every way a camera can end in the middle of a round.
const ENDS = {
  'it says so': t => t.act('p1', 'camera', { on: 'no' }),
  'its page is gone': (t, camera) => { camera.isGone = true },
  'its player leaves': t => t.leave('p1'),
}
async function cutAt(clock, end) {
  const t = await table({}, 3)
  openCamera(t)
  meet(t)
  const real = newCamera()
  const camera = Object.assign((...who) => (camera.isGone ? undefined : real(...who)), { isGone: false })
  let had = null
  const outcome = playBodyRound(t, { a: bot.person(0, 1), camera, onStep(f) {
    if (had !== null || f[1][0] < clock) return
    had = f[4][2]
    end(t, camera)
  } })
  return { t, had, outcome }
}

test('a camera that ends after "go", whichever way: what they have counts, and the round is one of the six', async () => {
  for (const [name, end] of Object.entries(ENDS)) {
    const { t, had, outcome } = await cutAt(12 * 30, end)
    assert.ok(had > 3, `${name}: ${had}`)
    assert.ok(outcome.result.score >= had, name)
    assert.deepEqual([t.tv().step, t.tv().off, t.state().camera, t.state().round], ['camera', true, null, 1], name)
    t.waitForDeadline()
    assert.equal(t.view().moment.title, `Best: ${outcome.result.score} stars!`, name)
  }
})

test('cut off before anybody was seen after "go", it counts for nothing, whichever way, and nobody hears a word about it', async () => {
  // A camera that only falls silent is noticed a while later, when the clock may be past "go".
  for (const clock of [-60, -28, -10, -1]) {
    for (const [name, end] of Object.entries(ENDS)) {
      const { t, outcome } = await cutAt(clock, end)
      assert.equal(outcome.result, null, `${name} ${clock}`)
      assert.deepEqual([t.tv().step, t.state().round, t.state().results], ['camera', 0, []], `${name} ${clock}`)
      t.waitForDeadline()
      assert.equal(t.view().moment.title, 'See you next time!', name)
    }
  }
})

test('somebody who comes back in a picture from after "go" has a round that counts, also while everything still stands still', () => {
  for (const age of [100, 250, 400]) {
    for (const [comesBack, score] of [[true, { score: 0, each: [0, 0] }], [false, null]]) {
      const { game, seats } = watched()
      const { state } = game.start({ seats, options: {}, now: 0 })
      const world = game.world({ ...state, step: 'play', camera: 'p1', on: true }, { seats, random: () => 0.5 })
      const camera = newCamera({ age })
      const step = (how, room) => game.step(world, { p1: sent(camera(how)) }, () => 0.5, room)
      while (world.clock < -34) step({})
      while (!world.still) step(null) // The camera still speaks, and sees nobody.
      assert.ok(world.clock > 0, 'it noticed just after "go"')
      for (let n = 0; n < 20; n++) step(comesBack ? {} : null)
      step({}, { closed: true })
      assert.deepEqual(game.over(world).result, score, `${age} ${comesBack}`)
    }
  }
})

test('the colours of a round stay, through its rest too, whoever comes or goes', async () => {
  const t = await table(two, 3)
  openCamera(t)
  meet(t, { b: stand })
  const { slots } = t.tv()
  playBodyRound(t, { a: stand, b: stand, onStep(f, tick) {
    if (tick === 200) t.leave('p2')
    assert.deepEqual(t.tv().slots, slots)
  } })
  assert.equal(t.tv().step, 'rest')
  assert.deepEqual(t.tv().slots, slots)
  playBodyRound(t, { a: up, b: stand })
  assert.notDeepEqual(t.tv().slots, slots, 'and the next round has its own')
})

test('a rest whose camera is away: it says so, nobody is offered what cannot be, and anybody can go on', async () => {
  for (const next of ['camera', 'thumb', 'back']) {
    const t = await table()
    openCamera(t)
    meet(t)
    t.skip()
    t.wait(10_100)
    assert.deepEqual([t.phone('p2').lost, t.tv().lost, t.act('p2', 'camera', { on: 'no' }).code, t.tv().step], [false, false, 'not-now', 'rest'], 'nobody else ends a camera that is there')
    t.lock('p1')
    t.wait(AWAY_MS)
    assert.deepEqual([t.phone('p2').lost, t.tv().lost, t.tv().step], [true, true, 'rest'])
    assert.equal(t.act('p2', 'again').code, 'not-now')
    if (next === 'camera') {
      assert.ok(t.act('p2', 'camera', { on: 'no' }).ok)
      assert.deepEqual([t.tv().step, t.state().camera], ['camera', null])
      assert.ok(t.act('p2', 'camera', { on: 'soon' }).ok)
    } else if (next === 'thumb') {
      assert.ok(t.act('p2', 'thumb').ok)
      assert.deepEqual([t.state().step, t.state().thumb, t.state().camera], ['play', 'p2', null])
    } else {
      t.unlock('p1')
      assert.equal(t.phone('p2').lost, false)
      assert.ok(t.act('p2', 'again').ok)
    }
  }
})

test('the line at the top is another one for two who play together', async () => {
  for (const [options, words] of [[{}, ['meet', 'play']], [two, ['meet-two', 'play-two']]]) {
    const t = await table(options)
    openCamera(t)
    const seen = [t.tv().phase ?? t.tv().step]
    meet(t, { b: stand })
    assert.deepEqual([...seen, t.tv().phase ?? t.tv().step], words)
  }
})

test('a rest: a breath first, then both arms up or a tap', async () => {
  const t = await table()
  openCamera(t)
  meet(t)
  t.skip()
  assert.equal(t.act('p1', 'again').code, 'not-now')
  let ticks = 0
  assert.equal(playBodyRound(t, { a: up, onStep: (f, tick) => { ticks = tick } }).why, 'again')
  assert.ok(ticks >= 330 && ticks < 340, `${ticks}`)
  t.skip()
  t.wait(10_100)
  assert.ok(t.act('p2', 'again').ok)
  assert.equal(t.state().round, 3)
})

test('six rounds at the most, and one that nobody starts again ends after 45 s', async () => {
  const t = await table({}, 1)
  openCamera(t)
  assert.equal(playBody(t, { a: helloThen(jump) }).filter(({ result }) => result).length, 6)
  const once = await table({}, 1)
  openCamera(once)
  const outcomes = playBody(once, { a: stand })
  assert.equal(outcomes.at(-1).why, 'enough')
  assert.equal(once.view().status, 'results')
})

test('with a thumb: no camera, no meet, one person, and the next one can take over', async () => {
  const t = await table(two)
  assert.ok(t.act('p2', 'thumb').ok)
  assert.deepEqual(t.phone('p2').body, { step: 'play', role: 'thumb', people: 1, sit: true })
  assert.equal(t.tv().phase, 'thumb-play')
  t.skip()
  t.wait(4_100)
  assert.ok(t.act('p1', 'thumb').ok)
  assert.equal(t.state().thumb, 'p1')
  const { game } = watched()
  assert.equal(game.actions.thumb, undefined, 'only in a game that says so')
})

test('every body game asks who plays in the same words, and has a line for one and for two', async () => {
  const { modules, rejected } = await loadModules([MODULES_DIR, new URL('../samples', import.meta.url).pathname])
  assert.deepEqual(rejected, [])
  const games = modules.filter(({ manifest }) => manifest.body)
  assert.ok(games.length > 0)
  for (const { manifest: { id, doing }, rules } of games) {
    for (const step of ['ready', 'camera', 'meet', 'meet-two', 'play', 'play-two', 'rest', ...(rules.body.thumb ? ['thumb-play'] : [])]) assert.ok(doing?.[step], `${id}: "doing" has no line for ${step}`)
    for (const step of ['meet-two', 'play-two']) assert.doesNotMatch(doing[step], /^One by one/, id)
  }
})

test('the smallest game in the guide works just as it stands there', async t => {
  const guide = readFileSync(new URL('../modules/README.md', import.meta.url), 'utf8')
  const files = Object.fromEntries([...guide.slice(guide.indexOf('**The smallest one there is**')).matchAll(/^`([a-z.]+)`[^\n]*\n\n```[a-z]+\n([^]*?)```$/gm)].map(([, name, text]) => [name, text]))
  assert.deepEqual(Object.keys(files), ['game.json', 'icon.svg', 'rules.mjs', 'phone.js', 'screen.js', 'rules.test.mjs'])
  const dir = join(mkdtempSync(join(tmpdir(), 'hafa-guide-')), 'bell')
  t.after(() => rmSync(join(dir, '..'), { recursive: true }))
  mkdirSync(dir)
  const games = new URL('..', import.meta.url).href
  for (const [name, text] of Object.entries({ ...files, 'phone.css': '', 'screen.css': '' })) writeFileSync(join(dir, name), text.replaceAll("from '../../", `from '${games}`))
  const { NODE_TEST_CONTEXT, ...env } = process.env // A test in a test says nothing with it.
  const said = execFileSync(process.execPath, ['--test', join(dir, 'rules.test.mjs')], { encoding: 'utf8', timeout: 60_000, env })
  assert.match(said, /pass 1\n/)
})

test("the house's camera is asleep: a round ends at once with what they have, and a player's own waits as ever", async () => {
  const { seat, act } = (await import(new URL('rules.mjs', folder))) // One for all of them.
  const playing = { step: 'play', camera: 'house', closed: false, round: 1, results: [], options: {} }
  for (const change of ['away', 'removed']) {
    assert.equal(seat(playing, { player: HOUSE, change, now: 0 }).state.closed, true, change)
    const { state, window } = seat({ ...playing, step: 'meet' }, { player: HOUSE, change, now: 0 })
    assert.deepEqual([state.step, state.off, window], ['camera', true, true], change)
  }
  const player = { id: 'p1', colorSlot: 0 }
  assert.equal(seat({ ...playing, camera: 'p1' }, { player, change: 'away', now: 0 }).state.closed, false)
  assert.equal(seat({ ...playing, step: 'meet', camera: 'p1' }, { player, change: 'away', now: 0 }).state.step, 'meet')
  // One that was added while a player's camera is on doesn't take the game from it, and that one may still turn.
  const turn = who => act({ ...playing, camera: 'p1', turning: false }, { seats: [player], player: who, action: { type: 'camera', on: 'soon' }, now: 0, house: HOUSE })
  assert.equal(turn(player).state.turning, true)
  assert.equal(turn(HOUSE).refuse, 'already')
})
