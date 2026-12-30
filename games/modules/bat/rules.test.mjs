import assert from 'node:assert/strict'
import test from 'node:test'
import { LEFT_HAND, RIGHT_HAND } from '../../body/body.mjs'
import { helloThen, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { startTable } from '../../table.mjs'
import bot from './bot.test.mjs'
import { CLIFF, GUAVA, MANGO, OWL, PALM, RING, flyStep, showFlight, startFlight } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const joints = Array.from({ length: 13 }, () => [50, 40])
const look = (seenAt, pose) => ({ seenAt, here: true, left: 50, right: 50, lean: 0, joints, ...pose })
const missing = seenAt => look(seenAt, { here: false, left: 100, right: 0, lean: 100 })

function pilot(items = []) {
  const round = startFlight(() => 0.75)
  round.course = items
  const tick = (at, place, other = null) => flyStep(round, [place, other], { at })
  return { round, tick }
}

function see(tick, until, pose, { start = 0, delay = 225, hz = 12 } = {}) {
  const period = 1000 / hz
  for (let n = Math.ceil(start * 0.03); n <= Math.floor(until * 0.03); n += 1) {
    const at = n * 1000 / 30
    const taken = Math.floor((at - delay) / period) * period
    tick(at, look(taken, pose(taken)))
  }
}

test('two small slow flaps at 12 looks per second lift the bat and buy four seconds of rest', () => {
  const { round, tick } = pilot()
  const stroke = seenAt => Math.round(48 - 8 * Math.cos((seenAt - 200) * 2 * Math.PI / 1250))
  see(tick, 3050, seen => ({ left: stroke(seen), right: stroke(seen) }))
  assert.ok(round.height < 280, round.height)
  assert.ok(round.floatTo > round.at + 3900, round.floatTo)
  const height = round.height
  see(tick, 6900, () => ({ left: 2, right: 2 }), { start: 3100 })
  assert.equal(round.height, height)
  see(tick, 7600, () => ({ left: 2, right: 2 }), { start: 6950 })
  assert.ok(round.height > height)
})

test('gliding holds height longer than resting, and folded wings eventually skim the lagoon', () => {
  const rest = pilot()
  const glide = pilot()
  see(rest.tick, 2000, () => ({ left: 4, right: 4 }))
  see(glide.tick, 2000, () => ({}))
  assert.ok(glide.round.y < rest.round.y - 20)
  see(rest.tick, 20000, () => ({ left: 4, right: 4 }), { start: 2033 })
  assert.equal(rest.round.height, 432)
  assert.ok(rest.round.y > 431.9)
  assert.equal(rest.round.bumpTo, 0)
})

test('tremble, banking, one arm, held looks, and losing sight of a wrist never make a flap', () => {
  const { round, tick } = pilot()
  see(tick, 2200, seen => ({ left: 50 + Math.round(3 * Math.sin(seen / 50)), right: 50 - Math.round(3 * Math.cos(seen / 70)) }))
  assert.equal(round.lastFlap, -Infinity)
  see(tick, 4500, seen => ({ left: Math.round(50 + 23 * Math.sin(seen / 140)) }), { start: 2233 })
  assert.equal(round.lastFlap, -Infinity)
  see(tick, 6500, seen => {
    const angle = Math.round(50 + 23 * Math.sin(seen / 140))
    const hands = joints.slice()
    hands[seen % 3 ? LEFT_HAND : RIGHT_HAND] = null
    return { left: angle, right: angle, joints: hands }
  }, { start: 4533 })
  see(tick, 8500, seen => {
    const tilt = Math.round(24 * Math.sin(seen / 250))
    return { left: 50 + tilt, right: 50 - tilt }
  }, { start: 6533 })
  const last = round.sample
  for (let at = 8533; at < 9033; at += 33) tick(at, look(last, { left: 100, right: 100 }))
  assert.equal(round.lastFlap, -Infinity)
})

test('lean and arm bank steer in either direction, the stronger cue wins, and absence cuts thrust', () => {
  for (const side of [-1, 1]) {
    const leaning = pilot()
    see(leaning.tick, 1000, () => ({ lean: side * 65, left: 48 + side * 7, right: 48 - side * 7 }))
    assert.ok((leaning.round.x - 480) * side > 120)
    const banking = pilot()
    see(banking.tick, 1000, () => ({ lean: -side * 18, left: 50 - side * 20, right: 50 + side * 20 }))
    assert.ok((banking.round.x - 480) * side > 90)
    const x = banking.round.x
    banking.tick(1033, missing(banking.round.sample), look(900, { lean: side * 100 }))
    assert.equal(banking.round.x, x)
  }
})

const obstacle = (kind, at = 2000, y = 373, x = 480) => ({ id: 0, kind, at, x, y, state: 0, leftAt: 0 })

test('palms, cliff and owl require a post-contact look and a close flight, then cost just one fruit', () => {
  for (const kind of [PALM, CLIFF, OWL]) {
    const item = obstacle(kind)
    const { round, tick } = pilot([item])
    round.fruit = 2
    see(tick, 2400, () => ({}), { delay: 500 })
    assert.equal(round.fruit, 2, 'pre-contact pictures cannot cause a bump')
    assert.equal(item.state, 0)
    see(tick, 2834, () => ({}), { start: 2433, delay: 500 })
    assert.equal(round.fruit, 1)
    assert.equal(round.events[0][1], 3)
    assert.equal(round.events[0][5], 1)
    assert.ok(round.bumpTo > round.at)
    see(tick, 4400, () => ({ lean: 65 }), { start: 2866, delay: 500 })
    assert.ok(round.at > round.bumpTo && round.x > 650)
    assert.equal(round.fruit, 1)
  }
})

test('missing or expired looks peel hazards away, and a clear flight can pass an obstacle', () => {
  const vanished = obstacle(PALM)
  const absent = pilot([vanished])
  absent.round.fruit = 1
  see(absent.tick, 1900, () => ({}))
  absent.tick(1933, missing(absent.round.sample))
  assert.equal(vanished.state, 1)
  assert.equal(absent.round.fruit, 1)
  assert.deepEqual(absent.round.events, [])
  see(absent.tick, 2900, () => ({}), { start: 1966 })
  assert.deepEqual(absent.round.events, [])

  const linger = obstacle(CLIFF)
  const old = pilot([linger])
  see(old.tick, 1700, () => ({}))
  for (let at = 1733; at < 2900; at += 33) old.tick(at, look(old.round.sample))
  assert.equal(linger.state, 1)
  assert.deepEqual(old.round.events, [])

  const clear = obstacle(CLIFF)
  const dodge = pilot([clear])
  see(dodge.tick, 2800, () => ({ lean: 53 }))
  assert.equal(clear.state, 1)
  assert.deepEqual(dodge.round.events, [])
})

test('there is a margin for fruit, rings give three, and the same object never scores twice', () => {
  const { round, tick } = pilot([
    obstacle(MANGO, 1800, 381, 522),
    { ...obstacle(RING, 3000, 382), id: 1 },
    { ...obstacle(GUAVA, 3850, 385, 621), id: 2 },
  ])
  see(tick, 4500, () => ({}), { delay: 500 })
  assert.equal(round.fruit, 4)
  assert.equal(round.rings, 1)
  assert.equal(round.catches, 1)
  assert.deepEqual(round.events.map(event => event[1]), [1, 2])
})

test('thumb flap and steering use the same flight, and the route mirrors without changing its timing', () => {
  const { round, tick } = pilot()
  const at = 100
  tick(at, look(at - 40, { side: -100, jumped: true, joints: null }))
  assert.ok(round.x < 480)
  assert.ok(round.height < 305)
  assert.equal(round.lastFlap, at - 40)
  const one = startFlight(() => 0.1)
  const other = startFlight(() => 0.9)
  assert.deepEqual(one.course.map(({ at, x, y, kind }) => [at, 960 - x, y, kind]), other.course.map(({ at, x, y, kind }) => [at, x, y, kind]))
})

test('a small seated player flies 75 seconds at 12 looks/s, even with a second person and a missed stretch', async t => {
  const table = await startTable({ folder, players: 2 })
  assert.equal(table.tv().people, 1)
  const page = await pretendBodyTv(folder)
  const person = helloThen(bot.person(0, 1))
  const camera = newCamera({ age: 250, count: 2, wide: 133, torso: 8 })
  let lastFrame, peakDraw = 0, peakFrame = 0, peakShow = 0, rest = 0, looks = 0
  const [sample, other] = [person, () => ({ lean: 1, left: 'up', right: 'up' })].map(fn => {
    let last = null
    let clock = -1
    return now => {
      const next = Math.floor(now.ms * 12 / 1000)
      if (next !== clock) {
        clock = next
        last = fn(now)
      }
      return last
    }
  })
  // The bench sends at 30 Hz. Give held inputs their original picture age, so the flap logic sees 12 distinct looks.
  const send = (a, b) => {
    const more = camera(a, b)
    const n = looks++
    more[1] += Math.round((n * 1000 / 30) % (1000 / 12))
    return more
  }
  openCamera(table)
  playBodyRound(table, { a: person, b: other, camera })
  const { result } = playBodyRound(table, {
    a: now => {
      const pose = sample(now)
      if (now.clock > 300 && now.clock < 326) return null
      if (now.clock > 0 && !pose?.left && !pose?.right) rest += 1
      return pose
    },
    b: other,
    camera: send,
    onStep(numbers, tick, round) {
      page.paint(table, numbers)
      peakDraw = Math.max(peakDraw, page.draws)
      peakFrame = Math.max(peakFrame, Buffer.byteLength(round.frame(tick - 1).json))
      peakShow = Math.max(peakShow, JSON.stringify(numbers[4]).length)
      lastFrame = numbers
    },
  })
  assert.equal(lastFrame[1][0], 2250)
  assert.equal(lastFrame[2].length, 1)
  assert.ok(result.score >= 12, JSON.stringify(result))
  assert.ok(result.rings >= 1, JSON.stringify(result))
  assert.ok(rest >= 750, rest)
  assert.ok(peakDraw < 1500, peakDraw)
  assert.ok(peakFrame < 1024, peakFrame)
  assert.ok(peakShow < 500, peakShow)
  assert.ok(page.sounds.includes('pop') && page.sounds.includes('gold') && page.sounds.includes('good'))
  assert.equal(showFlight(pilot().round)[1], 0)
  t.diagnostic(`Peak: ${peakDraw} draw calls, ${peakFrame} frame bytes, ${peakShow} game bytes. ${result.score} fruit, ${result.rings} rings, ${rest} arms-down steps.`)
})
