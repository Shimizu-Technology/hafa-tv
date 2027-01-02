// Who is in the hole, without anything that draws: the player while there's a picture of them, and Pip at once when there's none.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Lane } from './look/painter.js'
import { Person } from './look/person.js'
import { BONK, PENDING, THROUGH } from './rules.mjs'
import { far, holeOf, jointsOf, windowOf } from './look/body.js'
import { cubHole, cubJoints } from './look/stand-in.js'
import { SHAPES, STRONG_ARMS, partsOf } from './look/shapes.js'

// A lane as it's made, and `see()` is a picture of the TV, 1/60 s after the last one. Gives who is there.
function openLane() {
  let clock = 0, puffs = 0
  const lane = { isCub: true, wasLost: true, metAt: -9, hereAt: null, middle: 0, person: { isHere: false }, bits: { puff() { puffs++ } } }
  return {
    puffs: () => puffs,
    see({ picture = true, isHere = true, isFree = false, ms = 17 } = {}) {
      for (const until = clock + ms / 1000; clock < until;) { clock += 1 / 60; lane.person.isHere = isHere; Lane.prototype.choose.call(lane, { camera: picture ? {} : null, clock, isFree }) }
      return lane.isCub ? 'Pip' : 'player'
    },
  }
}

test('without a picture Pip is there in the very next picture of the TV, and the player comes back between two walls', () => {
  const lane = openLane()
  assert.equal(lane.see({ picture: false, isHere: false }), 'Pip') // Nobody has a camera on yet, and the hole isn't empty.
  assert.equal(lane.see({ isFree: true, ms: 500 }), 'player')
  assert.equal(lane.see({ ms: 3_000 }), 'player')
  assert.equal(lane.see({ picture: false, isHere: false }), 'Pip') // "Outline only", or a line that is lost.
  assert.equal(lane.see({ ms: 2_000 }), 'Pip', 'the hole was cut for Pip, so nobody else is put into it')
  assert.equal(lane.see({ isFree: true, ms: 100 }), 'player')
  assert.ok(lane.puffs() > 0)
})

test('somebody who is out of the picture for a moment stays who they are, and after that Pip waits for them', () => {
  const lane = openLane()
  lane.see({ isFree: true, ms: 500 })
  assert.equal(lane.see({ isHere: false, ms: 600 }), 'player')
  assert.equal(lane.see({ isHere: true, ms: 100 }), 'player')
  assert.equal(lane.see({ isHere: false, ms: 1_000 }), 'Pip')
  assert.equal(lane.see({ isHere: true, ms: 100 }), 'Pip', 'not for a glimpse')
  assert.equal(lane.see({ isHere: true, ms: 400 }), 'player')
})

// How far a point is inside a hole that's made of sticks with a width at each end. Below 0 it's outside.
function inside({ a, r }, [x, y]) {
  let most = -Infinity
  for (let i = 0; i < r.length / 2; i++) {
    const [ax, ay, bx, by] = a.slice(i * 4, i * 4 + 4), d = [bx - ax, by - ay], l = d[0] ** 2 + d[1] ** 2
    const t = l ? Math.max(0, Math.min(1, ((x - ax) * d[0] + (y - ay) * d[1]) / l)) : 0
    most = Math.max(most, r[i * 2] + (r[i * 2 + 1] - r[i * 2]) * t - Math.hypot(x - ax - d[0] * t, y - ay - d[1] * t))
  }
  return most
}

test('Pip’s hole has room for Pip in every shape, and no two shapes that the rules tell apart have the same one', () => {
  const hands = SHAPES.map((shape, id) => {
    const strong = id === STRONG_ARMS, hole = cubHole(shape, { strong }), { head, hip, left, right, legs } = cubJoints(shape, { strong })
    for (const at of [head, hip, ...left, ...right, ...legs.flat()]) assert.ok(inside(hole, at) > 0.05, `${id}: ${at}`)
    assert.ok(partsOf(id).length >= 2)
    return [left[2], right[2], head, ...legs.map(([, foot]) => foot)]
  })
  for (let a = 0; a < hands.length; a++) for (let b = 0; b < a; b++) {
    const most = Math.max(...hands[a].map((at, i) => Math.hypot(at[0] - hands[b][i][0], at[1] - hands[b][i][1])))
    assert.ok(most > 0.12, `${a} and ${b} look the same: ${most}`)
  }
})

test('the round window has room for somebody from head to foot, for Pip too, and the wall keeps its edges', () => {
  for (const half of [1.00, 1.52]) for (const [hole, j] of [[holeOf(SHAPES[0]), jointsOf([75, 75, 0, 0])], [cubHole(SHAPES[0]), cubJoints([60, 60, 0, 0])]]) {
    const window = windowOf(hole, half < 1.2 ? 0.72 : 0.80)
    for (const at of [j.head, j.hip, ...j.left, ...j.right, j.legs[0][0], j.legs[1][0]]) assert.ok(far(...at, window) < -0.05, `${half}: ${at}`)
    assert.ok(far(half - 0.1, 1.2, window) > 0 && far(0, 2.5, window) > 0)
    assert.equal(window.a.length, hole.a.length)
    assert.equal(window.r.length, hole.r.length)
  }
})

// Everybody's 13 joints as the camera sends them, in % of its picture.
const seen = ({ shoulders = true } = {}) => {
  const j = jointsOf(SHAPES[0]), at = ([x, y]) => [50 + x * 20, 90 - y * 30]
  const all = [j.head, j.left[0], j.right[0], j.left[1], j.right[1], j.left[2], j.right[2], [j.hip[0] - 0.1, j.hip[1]], [j.hip[0] + 0.1, j.hip[1]], j.legs[0][0], j.legs[1][0], j.legs[0][1], j.legs[1][1]].map(at)
  return all.flatMap((one, k) => (!shoulders && (k === 1 || k === 2) ? [-1, -1] : one))
}

test('somebody whose shoulders are out of the picture is out of it, for as long as that lasts', () => {
  const person = new Person({ texture: null })
  let at = 0
  const see = options => { person.see({ at: at += 33, wide: 133, people: [seen(options)] }, 0); return person.isHere }
  assert.equal(see(), true)
  const body = person.body
  for (let i = 0; i < 60; i++) assert.equal(see({ shoulders: false }), false)
  assert.equal(person.body, body, 'their last shape is there for the moment until Pip comes')
  assert.equal(see(), true)
  person.close()
})

test('when it is decided, the stars show the best they did and not their last moment, and stay like that', () => {
  const wall = { dress() {}, show() {}, hide() {} }, lit = [], spot = () => ({ visible: false, position: { set() {}, z: 0 }, material: { uniforms: { uOn: { value: 0 }, uShow: { value: 0 }, uMissed: { value: 0 }, uLook: { value: { set() {}, x: 0 } } } } })
  const open = () => {
    const lane = Object.assign(Object.create(Lane.prototype), { which: 0, middle: 0, half: 1.5, isCub: true, wasLost: true, metAt: -9, hereAt: null, walls: [wall, { ...wall }], wall: null, index: -1, id: null, was: PENDING, fall: null, lit: [], there: [], stars: [], open: 1,
      person: { see() {}, isHere: false, fit: { feet: true, arms: 1 }, group: {} }, cub: { show() {} }, bits: { sparkle() {}, puff() {}, random: () => 1 }, spots: Array.from({ length: 5 }, spot), settled() {} })
    let clock = 10
    return (mask, outcome, approach = 100) => { clock += 1 / 60; lane.show({ index: 0, approach, contact: 0, row: [0, mask, outcome, ...SHAPES[0], 0, 1, 0], clock, dt: 1 / 60, camera: null, joints: null, still: true }); return lane.stars.map(({ bit }, k) => (lane.lit[k] > 0 ? bit : 0)).reduce((a, b) => a | b, 0) }
  }
  for (const [before, mask, outcome] of [[1, 2, BONK], [0, 3, THROUGH], [3, 1, BONK]]) {
    const show = open()
    for (let i = 0; i < 20; i++) lit.push(show(before, PENDING, 90))
    assert.equal(lit.at(-1), before)
    assert.equal(show(mask, outcome), mask)
    for (let i = 0; i < 20; i++) assert.equal(show(mask, outcome), mask)
  }
  assert.equal(open()(3, THROUGH), 3, 'also when the first that is heard of a wall is its end')
})
