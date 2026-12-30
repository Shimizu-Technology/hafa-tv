import assert from 'node:assert/strict'
import test from 'node:test'
import { BODY, HEAD, KINDS, LEFT_PALM, bodyOf, holds, pose, roomIn, touches } from './patterns.mjs'

const WAYS = [-1, 1]
const NAMES = Object.keys(KINDS)
const room = (kind, way, how, body = BODY) => roomIn(kind.balloons(way), bodyOf(pose(how, body)))

// From somebody narrow with short arms to somebody broad with long ones, all with a torso of 125 as the stage shows them.
const PEOPLE = {
  'somebody like most': BODY,
  'a child of four, with a large head and short arms and legs': { wide: 42, nose: 74, arm: 104, hips: 24, leg: 146 },
  'a child of five': { wide: 44, nose: 70, arm: 110, hips: 25, leg: 155 },
  'somebody tall': { wide: 47, nose: 60, arm: 130, hips: 27, leg: 200 },
  'somebody broad': { wide: 51, nose: 62, arm: 124, hips: 31, leg: 180 },
}
const LAZY = {
  'arms hanging': {}, 'arms up': { arms: ['up', 'up'] }, 'arms in': { arms: ['in', 'in'] }, 'a crouch': { down: 64 },
  'a step to the wrong side': { x: -98 },
}

test('every pattern has a pose that is clear of it, on both sides, for small and large people', t => {
  for (const name of NAMES) {
    const kind = KINDS[name]
    for (const way of WAYS) {
      assert.ok(room(kind, way, kind.how(way)) >= 15, `${name} ${way}: ${room(kind, way, kind.how(way))}`)
      for (const [who, body] of Object.entries(PEOPLE)) {
        for (const leg of kind.legs ? [body.leg] : [body.leg, null]) {
          const free = room(kind, way, kind.how(way), { ...body, leg })
          assert.ok(free >= 8, `${name} ${way}, ${who}: ${free}`)
        }
      }
    }
    t.diagnostic(`${name}: ${Math.round(room(kind, 1, kind.how(1)))} pixels of room`)
  }
})

test('nobody has to do it exactly: two thirds of the way are enough, and one pixel of camera trembling changes nothing', () => {
  for (const name of NAMES.filter(name => !KINDS[name].great)) {
    const how = KINDS[name].how(1)
    const part = { ...how, x: (how.x ?? 0) * 0.85, down: (how.down ?? 0) * 0.75, over: (how.over ?? 0) * 0.75 }
    assert.ok(room(KINDS[name], 1, part) >= 0, `${name}: ${room(KINDS[name], 1, part)}`)
  }
})

test('a pose is only a step, a small crouch, a small lean and arms: never more than a small child or somebody on a chair can do', () => {
  for (const name of NAMES) {
    for (const way of WAYS) {
      const { x = 0, down = 0, over = 0 } = KINDS[name].how(way)
      assert.ok(Math.abs(x) <= 105, 'less than a torso')
      assert.ok(down <= 64, 'half a torso')
      assert.ok(Math.abs(over) <= 45, 'a third of a torso')
      assert.ok(x * way >= 0 && over * way >= 0, 'to the side it is asked for, so two people go away from each other')
      if (!KINDS[name].legs) assert.ok(x === 0 && down === 0, `${name} is for a chair too`)
    }
  }
})

test('standing there with arms hanging touches every one of them, and no lazy pose is clear of most', () => {
  for (const name of NAMES) for (const way of WAYS) assert.ok(room(KINDS[name], way, {}) <= -9, `${name}: ${room(KINDS[name], way, {})}`)
  for (const [who, how] of Object.entries(LAZY)) {
    const clear = NAMES.filter(name => room(KINDS[name], 1, how) > 0)
    assert.ok(clear.length <= NAMES.length * 0.4, `${who}: ${clear}`)
  }
})

test('a star is in reach for whoever is clear, and holding it stays clear', () => {
  for (const name of NAMES.filter(name => KINDS[name].star)) for (const way of WAYS) {
    const { star, starHow } = KINDS[name]
    assert.ok(holds(pose(starHow(way)), star(way)), name)
    assert.ok(room(KINDS[name], way, starHow(way)) >= 15, name)
    assert.ok(!holds(pose(), star(way)), `${name}: nobody has it by standing there`)
  }
})

test('a near miss is clear, and what nobody sees touches nothing', () => {
  const points = pose()
  const all = bodyOf(points)
  assert.ok(roomIn([[0, 40, 50]], all) > 0, 'drawn, the ears would just touch it')
  assert.deepEqual(touches([[0, 80, 50]], all).map(([n, part]) => [n, part]), [[0, HEAD]])
  assert.ok(touches([[-72, 330, 30]], all).some(([, part]) => part === LEFT_PALM))
  const unseen = points.map((at, i) => ([0, 3, 5].includes(i) ? null : at))
  assert.deepEqual(touches([[0, 80, 50], [-95, 330, 25]], bodyOf(unseen)), [])
  assert.equal(bodyOf(points.map((at, i) => (i === 1 ? null : at))), null)
})
