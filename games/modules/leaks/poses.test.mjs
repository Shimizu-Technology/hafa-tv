import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_FOOT, LEFT_HAND, LEFT_SHOULDER, NOSE, RIGHT_FOOT, RIGHT_HAND } from '../../body/body.mjs'
import { BODY, KINDS, NAMES, SHOULDERS_Y, holderOf, holesFor, measure, onto, pose } from './poses.mjs'

const WAYS = [-1, 1]
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// From somebody narrow with short arms to somebody broad with long ones, all with a torso of 125 as the stage shows them.
const PEOPLE = {
  'somebody like most': BODY,
  'a child of four, with a large head and short arms and legs': { wide: 42, nose: 74, arm: 100, floor: 474 },
  'a child of five': { wide: 44, nose: 70, arm: 106, floor: 484 },
  'somebody tall': { wide: 48, nose: 60, arm: 130, floor: 532 },
  'somebody broad': { wide: 52, nose: 62, arm: 122, floor: 510 },
}
const held = (points, holes) => holes.filter(hole => holderOf(points, hole) !== null).length
// What `measure` knows after some seconds of somebody.
function learned(body) {
  let now = { ...BODY }
  for (let n = 0; n < 200; n++) now = measure(now, pose({}, { ...body }))
  return now
}

test('every group of holes has a pose that holds it: on both sides, for small and large people, one or two of them', () => {
  for (const name of NAMES) for (const way of WAYS) for (const inner of [0, -way]) for (const [who, body] of Object.entries(PEOPLE)) {
    for (const floor of KINDS[name].legs ? [body.floor] : [body.floor, null]) {
      const now = { ...learned({ ...body, floor }), floor }
      const holes = holesFor(name, way, now, inner)
      const points = onto(name, way, holes, { ...body, floor })
      assert.equal(held(points, holes), holes.length)
      KINDS[name].holes(way).forEach(([part, joint]) => {
        const long = { 1: body.arm, 2: 205, 3: 105, 4: body.arm * 0.6, 5: Infinity }[part]
        const from = part === 5 ? points[joint] : points[{ 1: joint - 4, 2: joint - 4, 3: joint - 2, 4: joint - 2 }[part]]
        assert.ok(far(points[joint], from) <= long + 4, `${name} ${way}, ${who}: ${part} is ${far(points[joint], from)} away`)
      })
    }
  }
})

test('that also holds before anybody was measured', () => {
  for (const name of NAMES) for (const way of WAYS) for (const [who, body] of Object.entries(PEOPLE)) {
    const floor = KINDS[name].legs ? body.floor : null // Where the feet are is seen at once.
    assert.equal(held(pose(KINDS[name].how(way), { ...body, floor }), holesFor(name, way, { ...BODY, floor })), KINDS[name].holes(way).length, `${name}, ${who}`)
  }
})

test('nobody has to do it exactly: 25 pixels off in any direction still holds', () => {
  for (const name of NAMES) for (const way of WAYS) for (const [dx, dy] of [[25, 0], [-25, 0], [0, 25], [0, -25]]) {
    const holes = holesFor(name, way)
    const points = onto(name, way, holes).map(([x, y]) => [x + dx, y + dy])
    assert.equal(held(points, holes), holes.length, `${name} ${dx} ${dy}`)
  }
})

test('a pose is one a small child or somebody on a chair can do: no crouch, small steps and leans, one foot always on the floor', () => {
  for (const name of NAMES) for (const way of WAYS) {
    const how = KINDS[name].how(way)
    const points = pose(how)
    assert.ok(Math.abs(how.x ?? 0) <= 26 && Math.abs(how.over ?? 0) <= 38, 'less than a third of a torso')
    assert.ok([0, 1].every(side => points[LEFT_SHOULDER + side][1] === SHOULDERS_Y), 'the shoulders stay up')
    assert.ok(points.slice(LEFT_FOOT).some(([x, y]) => y === BODY.floor && Math.abs(x) < 60), 'the other foot stands under them')
    if (!KINDS[name].legs) assert.ok(KINDS[name].holes(way).every(([part]) => part !== 2 && part !== 3), 'no legs')
    assert.ok((how.x ?? 0) * way >= 0 && (how.over ?? 0) * way >= 0)
    if ((how.x ?? 0) !== 0 || how.leg) assert.ok(KINDS[name].goes, 'two people have to know')
  }
})

test('standing there holds nothing, and no pose that somebody keeps up holds more than one of several', () => {
  for (const name of NAMES) for (const way of WAYS) {
    const holes = holesFor(name, way)
    assert.equal(held(pose(), holes), 0, name)
    const up = pose()
    up[LEFT_HAND] = [-66, 80]; up[RIGHT_HAND] = [66, 80]; up[3] = [-72, 140]; up[4] = [72, 140]
    assert.ok(held(up, holes) < holes.length, `${name}, arms straight up`)
    const hips = pose()
    hips[LEFT_HAND] = [-34, 316]; hips[RIGHT_HAND] = [34, 316]; hips[3] = [-104, 262]; hips[4] = [104, 262]
    assert.ok(held(hips, holes) < holes.length || holes.length === 1, `${name}, hands on the hips`)
  }
})

test('two people stay away from the middle, from the small mirror and from each other', () => {
  for (const name of NAMES) for (const [i, centre] of CENTRES[2].entries()) {
    const outward = i === 0 ? -1 : 1
    for (const way of KINDS[name].goes ? [outward] : WAYS) for (const body of Object.values(PEOPLE)) {
      for (const [x, y] of holesFor(name, way, body, -outward)) {
        assert.ok(Math.abs(centre + 14 * -outward + x - 480) >= 60, `${name}: ${centre + x}`)
        const seen = 480 + (centre + 28 * outward + x - 480) * 0.86
        assert.ok(seen > 60 && seen < 900, `${name}: ${seen}`)
        if (y < 190) assert.ok(centre + 28 + x <= 840)
      }
    }
  }
})

test('holes of one group are apart, so that one hand never holds two', () => {
  for (const name of NAMES) for (const way of WAYS) for (const body of Object.values(PEOPLE)) {
    const holes = holesFor(name, way, body)
    holes.forEach((a, i) => holes.slice(i + 1).forEach(b => assert.ok(far(a, b) > 100, name)))
  }
})

test('who held it holds on a little longer, and any joint will do', () => {
  const points = pose()
  points[RIGHT_HAND] = [150, 150]
  assert.equal(holderOf(points, [150, 200]), null)
  assert.equal(holderOf(points, [150, 200], RIGHT_HAND), RIGHT_HAND)
  assert.equal(holderOf(points, [150, 220], RIGHT_HAND), null)
  points[RIGHT_FOOT] = [150, 210]
  assert.equal(holderOf(points, [150, 220]), RIGHT_FOOT)
  points[NOSE] = null
  assert.equal(holderOf(points, [0, 143]), null)
})
