import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { BALL, CUPS, STEPS, groundOf, isOn, moverAt, newBall, putt, stepBall, tryPutt, wayToCup } from './ground.mjs'
import { HOLES } from './holes.mjs'
import { teeSpots } from './rules.mjs'

const PUTTS = Number(process.env.GOLF_PUTTS ?? 10_000) // on each hole

test('there are at least 14 holes, with a name, a par and room for eight on the tee', () => {
  assert.ok(HOLES.length >= 14)
  assert.equal(new Set(HOLES.map(({ id }) => id)).size, HOLES.length)
  for (const hole of HOLES) {
    const ground = groundOf(hole)
    assert.ok(hole.name.length <= 20 && hole.par >= 2 && [1, 2, 3].includes(hole.level), hole.id)
    for (let many = 1; many <= 8; many++) {
      for (const [x, y] of teeSpots(hole, many)) {
        assert.ok(isOn(ground, x, y), `${hole.id}: a tee for ${many} at ${x}, ${y}`)
        assert.ok(wayToCup(ground, x, y) < 2_000, hole.id)
      }
    }
    assert.ok(isOn(ground, ...hole.cup), hole.id)
    for (const [x, y] of hole.floors.flat()) assert.ok(x >= 70 && x <= 890 && y >= 40 && y <= 430, `${hole.id} is in the picture`)
  }
})

// From one place to the next, as a game goes on, so every corner gets its turn.
test(`${PUTTS} random putts on each hole: never outside, never stuck, still within 8 s`, () => {
  for (const hole of HOLES) {
    const random = mulberry32(hole.id.length * 977)
    const ground = groundOf(hole)
    let ball = newBall(...hole.tee)
    for (let n = 0; n < PUTTS; n++) {
      const [turn, power, begun] = [random() * Math.PI * 2, random() < 0.2 ? 1 : random(), Math.floor(random() * 5_000)]
      const from = { x: ball.x, y: ball.y }
      const where = `${hole.id}, putt ${n}: from ${from.x}, ${from.y}, turn ${turn}, power ${power}, step ${begun}`
      ball = { ...newBall(from.x, from.y), wide: n % 4 }
      putt(ball, turn, power)
      let since = 0
      for (let step = 1; ball.rolling || ball.tunnel; step++) {
        stepBall(ground, ball, begun + step, what => { if (what === 'kick' || what === 'out') since = 0 })
        since += 1
        assert.ok(since <= 8 * STEPS && step < 60 * STEPS, `it lies still: ${where}`)
        if (ball.tunnel || ball.in || ball.wet) continue
        assert.ok(isOn(ground, ball.x, ball.y), `at ${ball.x}, ${ball.y}: ${where}`)
      }
      if (ball.in || (ball.wet && n % 3 === 0)) ball = newBall(...hole.tee)
      else if (ball.wet) ball = newBall(from.x, from.y)
    }
  }
})

test('a ball far faster than any putt stays in, too', () => {
  const random = mulberry32(3)
  for (const hole of HOLES.filter(({ tunnel }) => !tunnel)) {
    const ground = groundOf(hole)
    for (let n = 0; n < 200; n++) {
      const turn = random() * Math.PI * 2
      const ball = { ...newBall(...hole.tee), dx: Math.cos(turn) * 400, dy: Math.sin(turn) * 400, rolling: true }
      for (let i = 0; i < 20 && ball.rolling; i++) stepBall(ground, ball, i)
      assert.ok(ball.in || ball.wet || isOn(ground, ball.x, ball.y), `${hole.id} ${turn}`)
    }
  }
})

test('a crab or a piece of driftwood pushes a ball that lies in its way, and never through a wall', () => {
  for (const hole of HOLES.filter(({ movers }) => movers)) {
    const ground = groundOf(hole)
    for (const mover of hole.movers) {
      for (let i = 0; i < 60; i++) {
        const [x, y, x2 = x, y2 = y] = moverAt(mover, i * 5)
        const ball = newBall((x + x2) / 2 + (i % 7) * 6 - 18, (y + y2) / 2 + (i % 5) * 9 - 18)
        if (!isOn(ground, ball.x, ball.y)) continue
        for (let step = 1; step < 900 && !ball.in; step++) {
          stepBall(ground, ball, i * 5 + step)
          assert.ok(isOn(ground, ball.x, ball.y), `${hole.id} ${i} at step ${step}: ${ball.x}, ${ball.y}`)
        }
      }
    }
  }
})

test('the cup: slow drops in, too fast rolls over, and at the side it turns', () => {
  const ground = groundOf(HOLES[0])
  const [x, y] = HOLES[0].cup
  assert.ok(tryPutt(ground, { x: x - 100, y }, 0, 0.35, 0).ball.in)
  const over = { ...newBall(x - 40, y + 9), dx: 14, dy: 0, rolling: true }
  for (let i = 0; i < 5; i++) stepBall(ground, over, i)
  assert.ok(!over.in && over.dy !== 0 && over.dx < 13)
})

test('sand slows, and a bank gives back most of the speed', () => {
  const toes = groundOf(HOLES.find(({ id }) => id === 'toes'))
  const first = groundOf(HOLES[0])
  assert.ok(tryPutt(toes, { x: 380, y: 200 }, 0, 0.5, 0).ball.x < tryPutt(first, { x: 380, y: 200 }, 0, 0.5, 0).ball.x - 150)
  const ball = { ...newBall(200, 200), dx: 0, dy: -10, rolling: true }
  while (ball.dy < 0) stepBall(first, ball, 0)
  assert.ok(ball.dy > 5 && ball.dy < 8 && ball.y >= 160 + BALL)
})

// A careful player: thinks a lot, keeps the putts that still work when the hand shakes a little, and shakes a little.
test('every hole can be done in par by a careful player', () => {
  for (const hole of HOLES) {
    const random = mulberry32(17)
    const ground = groundOf(hole)
    const shake = () => random() + random() - 1
    const rest = (from, turn, power, step) => {
      const { ball } = tryPutt(ground, from, turn, power, step)
      return { ball, far: ball.in ? 0 : 20 + (ball.wet ? 500 : 0) + wayToCup(ground, ball.wet ? from.x : ball.x, ball.wet ? from.y : ball.y) }
    }
    let good = 0
    for (let game = 0; game < 12; game++) {
      let from = { x: hole.tee[0], y: hole.tee[1] }
      for (let stroke = 1; stroke <= hole.par; stroke++) {
        const step = 300 + stroke * 150 + game * 37
        const tries = Array.from({ length: 500 }, () => {
          const [turn, power] = [random() * Math.PI * 2, 0.18 + random() * 0.82]
          return { turn, power, far: rest(from, turn, power, step).far }
        }).sort((a, b) => a.far - b.far).slice(0, 6)
        for (const one of tries) {
          one.sum = 0
          for (let i = 0; i < 6; i++) one.sum += rest(from, one.turn + shake() * 0.03, one.power * (1 + shake() * 0.05), step).far
        }
        const { turn, power } = tries.sort((a, b) => a.sum - b.sum)[0]
        const { ball } = rest(from, turn + shake() * 0.03, power * (1 + shake() * 0.05), step)
        if (ball.in) {
          good += 1
          break
        }
        if (ball.wet) stroke += 1
        else from = ball
      }
    }
    assert.ok(good >= 6, `${hole.id}: ${good} of 12 in par ${hole.par}`)
  }
})

test('a ball so fast that it would roll far past the cup does not drop in, and not right after the lip turned it away either', () => {
  const ground = groundOf(HOLES[0])
  const [x, y] = HOLES[0].cup
  const past = speed => speed ** 2 / 2 / 0.19
  for (const [off, speed] of [[0, 9.6], [6, 9], [12, 7]]) {
    const ball = { ...newBall(x - 30, y + off), dx: speed, dy: 0, rolling: true }
    for (let i = 0; i < 12; i++) stepBall(ground, ball, i)
    assert.ok(!ball.in, `${off} beside the middle at ${speed}`)
  }
  assert.ok(past(9.3) < 235)
})

test('the biggest hole reaches through no wall, over no water and to nothing that moves', () => {
  for (const hole of HOLES) {
    const ground = groundOf(hole)
    for (let i = 0; i < 64; i++) {
      const turn = i / 32 * Math.PI
      const [x, y] = [hole.cup[0] + Math.cos(turn) * CUPS.at(-1), hole.cup[1] + Math.sin(turn) * CUPS.at(-1)]
      assert.ok(isOn(ground, x, y), hole.id)
      const { ball } = tryPutt(ground, { x, y, wide: 3 }, turn + Math.PI, 0.2, 0)
      assert.ok(ball.in, `${hole.id} ${turn}`)
    }
  }
})
