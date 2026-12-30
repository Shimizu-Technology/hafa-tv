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
      if (found.use && trial === expected) assert.equal(found.turn, expected)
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


const turnedBody = angle => {
  const s = Math.sin(angle * Math.PI / 180)
  const c = Math.cos(angle * Math.PI / 180)
  return Object.fromEntries(Object.entries(upright).map(([joint, [x, y, vis]]) =>
    [joint, [0.5 + (x - 0.5) * c - (y - 0.5) * s, 0.5 + (x - 0.5) * s + (y - 0.5) * c, vis]]))
}

const scaleBody = (body, factor) => Object.fromEntries(Object.entries(body).map(([i, [x, y, vis]]) =>
  [i, [x * factor, y * factor, vis]]))

for (const people of [1, 2]) {
  for (const size of [0.75, 1, 1.2]) {
    for (const order of ['sofa first', 'players first', 'players return after five seconds']) {
      test(`standing keeps the angle with ${people} playing, a ${size}× sofa figure, ${order}`, () => {
        const rotation = createRotation()
        let at = 0
        let playerLooks = 0
        function see(playing, lounging) {
          const trial = rotation.next()
          const bodies = playing && ++playerLooks % 10 !== 0 ? [turnedBody(trial)] : []
          if (playing && people === 2) bodies.push(scaleBody(turnedBody(trial), 0.65))
          if (lounging) bodies.splice(Math.floor(at / 40) % (bodies.length + 1), 0, scaleBody(turnedBody(trial - 90), size))
          at += 40
          return rotation.see(bodies, at)
        }
        if (order !== 'sofa first') {
          for (let i = 0; i < 40; i++) assert.equal(see(true, false).turn, 0)
        }
        const withoutPlayers = order === 'sofa first' ? 50 : order === 'players first' ? 0 : 125
        for (let i = 0; i < withoutPlayers; i++) see(false, true)
        if (withoutPlayers) assert.equal(rotation.next(), 90, 'the sofa had enough time to take the angle')
        let recovered = false
        for (let i = 0; i < 85; i++) {
          if (see(true, true).turn === 0) {
            recovered = true
            break
          }
        }
        assert.ok(recovered, 'the standing player restores the angle within 3.4 seconds')
        for (let i = 0; i < 100; i++) {
          assert.equal(rotation.next(), 0)
          assert.deepEqual(see(true, true), { turn: 0, use: true })
        }
      })
    }
  }
}

for (const [from, to] of [[90, -90], [-90, 90]]) {
  for (const size of [0.5, 1]) {
    test(`two people, the second ${size}× as large: the phone laid on its other side is found again, ${from}° to ${to}°`, () => {
      const rotation = createRotation()
      let at = 0
      const see = right => {
        const body = turnedBody(rotation.next() - right)
        return rotation.see([body, scaleBody(body, size)], at += 40)
      }
      for (let i = 0; i < 100; i++) see(from)
      assert.equal(see(from).turn, from)
      for (let i = 0; i < 100; i++) see(to)
      assert.deepEqual(see(to), { turn: to, use: true }, 'within four seconds')
    })
  }
}

test('a bigger person with a shoulder cut off does not take looks from the upright player', () => {
  const rotation = createRotation()
  const atEdge = scaleBody(sideways, 2)
  atEdge[12][2] = 0.2
  for (let i = 0; i < 180; i++) {
    assert.equal(rotation.next(), 0)
    assert.deepEqual(rotation.see([atEdge, upright], i * 40), { turn: 0, use: true })
  }
})

test('the head over visible hips holds the angle when one shoulder is cropped', () => {
  const rotation = createRotation()
  const clipped = { ...upright, 12: [0.4, 0.35, 0.2], 24: [0.45, 0.75, 1] }
  for (let i = 0; i < 30; i++) rotation.see([upright], i * 40)
  for (let i = 30; i < 180; i++) {
    assert.equal(rotation.next(), 0)
    assert.deepEqual(rotation.see([clipped], i * 40), { turn: 0, use: true })
  }
})

for (const [from, to] of [[-90, 90], [90, -90], [-90, 0], [90, 0]]) {
  test(`keeps the present angle while switching from ${from}° to ${to}°`, () => {
    const rotation = createRotation()
    for (let look = 0; look < 50; look++) {
      rotation.see([turnedBody(rotation.next() - from)], look * 40)
    }
    assert.equal(rotation.next(), from)
    for (let elapsed = 0; elapsed < 4_000; elapsed += 40) {
      const trial = rotation.next()
      const result = rotation.see([turnedBody(trial - to)], 2_000 + elapsed)
      if (result.turn === to) {
        assert.equal(result.use, true)
        return
      }
      assert.equal(result.turn, from)
      assert.equal(result.use, trial === from)
    }
    assert.fail('the new angle did not win')
  })
}

test('a standing player takes back the upright angle after a person lies in the picture for two seconds', () => {
  const rotation = createRotation()
  let result
  for (let at = 0; at < 2_000; at += 40) {
    result = rotation.see([turnedBody(rotation.next() - 90)], at)
  }
  assert.equal(result.turn, 90)
  for (let at = 2_000; at < 6_000; at += 40) {
    const trial = rotation.next()
    result = rotation.see([turnedBody(trial)], at)
    if (result.turn === 0 && result.use) return
    assert.equal(result.turn, 90)
  }
  assert.fail('the standing player did not restore the upright angle')
})

test('a cropped body reaches the movement detector before the first confirmation', () => {
  const rotation = createRotation()
  const cropped = { 11: [0.58, 0.35, 1], 12: [-0.01, 0.38, 0.22] }
  assert.deepEqual(rotation.see([cropped], 0), { turn: 0, use: true })
})

for (const rate of [30, 12]) {
  for (const missed of [0.43, 0.55]) {
    test(`keeps at least 99% of good looks when ${Math.round(missed * 100)}% miss at ${rate} looks/s`, t => {
      let total = 0
      let skipped = 0
      let worst = 0
      for (let seed = 1; seed <= 32; seed++) {
        let rng = seed * 259
        let good = 0
        let lost = 0
        const rotation = createRotation()
        for (let i = 0; i < rate * 60; i++) {
          rng = (Math.imul(rng, 1_664_525) + 1_013_904_223) >>> 0
          const visible = rng / 2 ** 32 >= missed
          const trial = rotation.next()
          const pose = rotation.see(visible && trial === 0 ? [upright] : [], i * 1_000 / rate)
          if (visible) {
            good++
            if (trial !== 0 || !pose.use) lost++
          }
        }
        worst = Math.max(worst, lost / good)
        total += good
        skipped += lost
      }
      t.diagnostic(JSON.stringify({ rate, missed, retained: total - skipped, good: total, worst }))
      assert.ok(worst <= 0.01)
    })
  }
}
