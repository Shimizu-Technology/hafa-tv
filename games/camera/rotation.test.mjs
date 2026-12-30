import assert from 'node:assert/strict'
import test from 'node:test'
import { createRotation, drawPicture } from './rotation.mjs'

const upright = { 0: [0.5, 0.15, 1], 11: [0.6, 0.35, 1], 12: [0.4, 0.35, 1], 23: [0.55, 0.75, 1] }
const sideways = Object.fromEntries(Object.entries(upright).map(([joint, [x, y, visible]]) => [joint, [1 - y, x, visible]]))

for (const expected of [0, 90, -90]) {
  test(`finds and holds an upright body at ${expected} degrees`, () => {
    const rotation = createRotation()
    let found
    for (let look = 0; look < 20; look++) {
      const trial = rotation.next()
      found = rotation.see([trial === expected ? upright : sideways], look * 33)
      if (found.use) assert.equal(found.turn, expected)
    }
    assert.deepEqual(found, { turn: expected, use: true })
    for (let look = 0; look < 2; look++) assert.equal(rotation.see([], 660 + look * 33).turn, expected)
    assert.equal(rotation.next(), expected)
    assert.equal(rotation.see([upright], 726).use, true)
  })
}

test('confirmed rotation stays for short gaps and lets an edge-cut body through on return', () => {
  const rotation = createRotation(90)
  for (let look = 0; look < 10; look++) rotation.see([upright], look * 33)
  const lastBody = 9 * 33
  for (let off = 33; off < 3_000; off += 33) {
    assert.equal(rotation.next(), 90)
    assert.deepEqual(rotation.see([], lastBody + off), { turn: 90, use: true })
  }
  const cutOff = { 11: [0.58, 0.35, 1] }
  assert.deepEqual(rotation.see([cutOff], lastBody + 3_000), { turn: 90, use: true })
  assert.equal(rotation.next(), 90)
})

test('after three seconds a confirmed angle keeps six looks out of ten and either alternate can win', () => {
  for (const alternate of [90, -90]) {
    const rotation = createRotation()
    for (let look = 0; look < 10; look++) rotation.see([upright], look * 33)
    const expired = 9 * 33 + 3_000
    rotation.see([], expired)
    const turns = []
    for (let look = 1; look <= 10; look++) {
      turns.push(rotation.next())
      assert.equal(rotation.see([], expired + look * 33).turn, 0)
    }
    assert.deepEqual(turns, [0, 0, 0, 90, 90, 0, 0, 0, -90, -90])
    for (let look = 11; look <= 20; look++) {
      const trial = rotation.next()
      const result = rotation.see(trial === alternate ? [upright] : [], expired + look * 33)
      if (result.turn === alternate) break
    }
    assert.equal(rotation.next(), alternate)
    assert.deepEqual(rotation.see([upright], expired + 21 * 33), { turn: alternate, use: true })
  }
})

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
