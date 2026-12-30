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

for (const direction of [90, -90]) {
  for (const fraction of [1, 0.5, 0.1, 0]) {
    test(`finds ${direction}° and returns to zero when ${fraction * 100}% of old-angle looks find a sideways body`, t => {
      const rotation = createRotation()
      const frameMs = 40
      let at = 0
      const see = bodies => { at += frameMs; return rotation.see(bodies, at) }
      const settle = angle => {
        for (let look = 0; look < 30; look++) {
          assert.equal(rotation.next(), angle)
          assert.deepEqual(see([upright]), { turn: angle, use: true })
        }
      }
      function movePhone(from, to) {
        const every = fraction === 0 ? Infinity : 1 / fraction
        let oldLooks = 0
        for (let elapsed = 0; elapsed < 4_000; elapsed += frameMs) {
          const trial = rotation.next()
          if (trial === from) oldLooks++
          const bodies = trial === to ? [upright] : trial === from && oldLooks % every === 0 ? [sideways] : []
          const result = see(bodies)
          if (result.turn === to && result.use) return elapsed
        }
        assert.fail('the new angle was not found within four seconds')
      }

      settle(0)
      const down = movePhone(0, direction)
      settle(direction)
      const back = movePhone(direction, 0)
      settle(0)
      t.diagnostic(JSON.stringify({ direction, fraction, downMs: down, backMs: back }))
    })
  }
}

test('an alternate gets a confirming look when its first picture was lost to tracking', () => {
  const rotation = createRotation()
  let last = 0
  for (let look = 0; look < 30; look++) rotation.see([upright], look * 40)
  for (let elapsed = 0; elapsed < 4_000; elapsed += 40) {
    const trial = rotation.next()
    const bodies = trial === -90 && trial === last ? [upright] : []
    last = trial
    const result = rotation.see(bodies, 1_200 + elapsed)
    if (result.turn === -90 && result.use) return
  }
  assert.fail('the right angle did not get a confirming look')
})

test('an upright player wins over someone lying in the same picture', () => {
  const rotation = createRotation()
  for (let look = 0; look < 180; look++) {
    assert.equal(rotation.next(), 0)
    const bodies = look % 2 ? [sideways, upright] : [upright, sideways]
    assert.deepEqual(rotation.see(bodies, look * 40), { turn: 0, use: true })
  }
})
