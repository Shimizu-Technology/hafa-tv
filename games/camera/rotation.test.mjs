import assert from 'node:assert/strict'
import test from 'node:test'
import { createRotation, drawPicture } from './rotation.mjs'

const upright = { 0: [0.5, 0.15, 1], 11: [0.6, 0.35, 1], 12: [0.4, 0.35, 1], 23: [0.55, 0.75, 1] }
const sideways = Object.fromEntries(Object.entries(upright).map(([joint, [x, y, visible]]) => [joint, [1 - y, x, visible]]))

for (const expected of [0, 90, -90]) {
  test(`finds and holds an upright body at ${expected} degrees`, () => {
    const rotation = createRotation()
    let found
    for (let look = 0; look < 10; look++) {
      const trial = rotation.next()
      found = rotation.see([trial === expected ? upright : sideways])
      if (found.use) assert.equal(found.turn, expected)
    }
    assert.deepEqual(found, { turn: expected, use: true })
    for (let look = 0; look < 2; look++) assert.equal(rotation.see([]).turn, expected)
    assert.equal(rotation.next(), expected)
    assert.equal(rotation.see([upright]).use, true)
  })
}

test('a JPEG and a model picture rotate around the center and fill a frame of the new shape', () => {
  const picture = { width: 480, height: 640 }
  const calls = []
  const context = Object.fromEntries(['save', 'translate', 'rotate', 'drawImage', 'restore'].map(op => [op, (...args) => calls.push([op, ...args])]))
  drawPicture(context, picture, 320, 240, -90)
  assert.deepEqual(calls, [
    ['save'], ['translate', 160, 120], ['rotate', -Math.PI / 2],
    ['drawImage', picture, -120, -160, 240, 320], ['restore'],
  ])
})
