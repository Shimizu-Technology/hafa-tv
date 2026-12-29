// Made-up people in front of a made-up camera: joints worked out from how a body moves, with the shaking a model adds.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createJumps } from './jump.mjs'
import { createSign, whereTheyStand } from './signs.mjs'

const G = 9.81
function chance(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const ease = part => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, part)))) / 2

const ADULT = { tall: 1.7, high: 0.2 } // How high the middle of the body flies.
const CHILD = { tall: 1.0, high: 0.12 }

// Where the body is `t` seconds into a jump: how far hips and shoulders (up), and each ankle (left, right), are above
// standing. Down into the knees, a push that ends on the toes, the flight, and down again. `off` is when the feet leave.
function jump({ tall, high }) {
  const [dip, toes, down] = [0.1 * tall, 0.045 * tall, 0.3]
  const speed = Math.sqrt(2 * G * high)
  const push = 2 * (dip + toes) / speed
  const off = down + push
  const air = 2 * speed / G
  return {
    off,
    long: off + air + 0.4,
    at(t) {
      if (t < 0 || t > off + air + 0.4) return { up: 0, left: 0, right: 0 }
      if (t < down) return { up: -dip * ease(t / down), left: 0, right: 0 }
      if (t < off) {
        const up = -dip + speed * (t - down) ** 2 / (2 * push)
        const feet = Math.max(0, up)
        return { up, left: feet, right: feet }
      }
      if (t < off + air) {
        const s = t - off
        const up = toes + speed * s - G * s * s / 2
        return { up, left: up, right: up }
      }
      const left = 1 - ease((t - off - air) / 0.1)
      const s = (t - off - air) / 0.4
      return { up: toes * (1 - s) - dip * 0.7 * Math.sin(Math.PI * s), left: toes * left, right: toes * left }
    },
  }
}

// `moves(t)` gives { up, left, right, bend, away, side, arms }. The camera stands `eye` m high, `away` m from the person.
function film(person, moves, { fps = 30, seconds = 10, shake = 0.004, seed = 1, eye = 0.7, away = 2.5, late = 0, lose = () => false } = {}) {
  const random = chance(seed)
  const noise = () => (random() + random() + random() - 1.5) * 2 * shake
  const looks = []
  for (let i = 0; i < seconds * fps; i++) {
    const t = i / fps + (random() - 0.5) * late
    const now = { up: 0, left: 0, right: 0, bend: 0, away, side: 0, arms: 0, ...moves(t) }
    const size = 0.75 / now.away // The picture is 1.33 m tall for every metre away.
    const { tall } = person
    const joints = Array.from({ length: 33 }, () => [0.375, 0.5, 0.99])
    const put = (n, x, high) => { joints[n] = [0.375 + (now.side + x) * size + noise(), 0.5 - (high - eye - 0.2) * size + noise(), 0.97] }
    const shoulders = tall * 0.82 + now.up - now.bend * tall * 0.05
    for (let n = 0; n <= 10; n++) put(n, 0, tall * 0.93 + now.up - now.bend * tall * 0.05)
    put(11, 0.11 * tall, shoulders)
    put(12, -0.11 * tall, shoulders)
    put(15, 0.2 * tall, shoulders + now.arms * tall * 0.3)
    put(16, -0.2 * tall, shoulders - now.arms * tall * 0.3)
    put(23, 0.06 * tall, tall * 0.53 + now.up)
    put(24, -0.06 * tall, tall * 0.53 + now.up)
    for (const [ankle, rest, x, high] of [[27, [29, 31], 0.06, now.left], [28, [30, 32], -0.06, now.right]]) {
      put(ankle, x * tall, tall * 0.045 + high)
      for (const n of rest) put(n, x * tall, 0.01 + high)
    }
    looks.push({ at: 1000 + t * 1000, joints: lose(t) ? null : joints })
  }
  return looks
}
const presses = looks => {
  const jumps = createJumps()
  return looks.map(look => jumps.see(look)).filter(Boolean).map(({ at }) => (at - 1000) / 1000)
}

test('a quick rise to the toes after seven seconds down is no take-off', () => {
  const looks = film(ADULT, t => {
    const up = -0.40 * (ease((t - 1.2) / 0.3) - ease((t - 8.25) / 0.22))
    const toes = ease((t - 8.38) / 0.16)
    return { up: up + 0.04 * toes, left: 0.075 * toes, right: 0.075 * toes }
  }, { seconds: 9, shake: 0 })
  const withDuck = looks.map(look => ({ ...look, duck: look.at >= 2_420 && look.at <= 9_430 }))
  assert.deepEqual(presses(withDuck), [])
  assert.equal(presses(looks).length, 1, 'the same crouch would have taught the wrong standing height without the flag')
})

const EVERY = 1.6
function jumpsOf(person, count = 20) {
  const one = jump(person)
  return { off: Array.from({ length: count }, (_, i) => 1.5 + i * EVERY + one.off), moves: t => (t < 1.5 || t >= 1.5 + count * EVERY ? {} : one.at((t - 1.5) % EVERY)), seconds: 2.5 + count * EVERY }
}

for (const [who, person] of Object.entries({ 'an adult': ADULT, 'a child of 1.0 m': CHILD })) {
  for (const fps of [24, 30, 60]) {
    test(`${who} at ${fps} pictures a second: every jump is one press, around take-off`, () => {
      for (const eye of [0.2, 0.7, 1.1]) {
        for (let seed = 1; seed <= 5; seed++) {
          const { off, moves, seconds } = jumpsOf(person)
          const found = presses(film(person, moves, { fps, seconds, seed, eye, late: 0.006 }))
          assert.equal(found.length, 20, `${eye} m high, ${seed}: ${found.length}`)
          found.forEach((at, i) => assert.ok(at > off[i] - 0.08 && at < off[i] + 0.11, `jump ${i}: ${Math.round((at - off[i]) * 1000)} ms after the feet left`))
        }
      }
    })
  }
}

test('low jumps, two in a row without a rest, and 15 pictures a second', () => {
  const low = jumpsOf({ tall: 1.7, high: 0.1 })
  assert.equal(presses(film(ADULT, low.moves, low)).length, 20)
  const one = jump(ADULT)
  const twice = t => (t < 1.5 ? {} : one.at((t - 1.5) % one.long))
  assert.equal(presses(film(ADULT, twice, { seconds: 1.5 + one.long * 10 + 0.02 })).length, 10)
  const slow = jumpsOf(ADULT)
  assert.ok(presses(film(ADULT, slow.moves, { ...slow, fps: 15 })).length >= 19)
})

const turn = (t, hz) => Math.sin(2 * Math.PI * hz * t)
const lift = (t, hz, high) => ({ left: high * Math.max(0, turn(t, hz)), right: high * Math.max(0, -turn(t, hz)) })
const NOT_JUMPS = {
  'standing still': () => () => ({}),
  'walking on the spot and waving': ({ tall }) => t => ({ up: 0.015 * tall * turn(t, 3.6), ...lift(t, 1.8, 0.09 * tall), side: 0.1 * turn(t, 0.9), arms: turn(t, 1.5) }),
  'walking from side to side': ({ tall }) => t => ({ up: 0.015 * tall * turn(t, 3.6), ...lift(t, 1.8, 0.09 * tall), side: 0.5 * turn(t, 0.2) }),
  'waving with both arms': () => t => ({ arms: turn(t, 2.5) }),
  'squatting, slow and fast': ({ tall }) => t => (t < 2 ? {} : { up: -0.25 * tall * ease(Math.max(0, turn(t, t < 15 ? 0.25 : 0.7)) * 1.4), bend: Math.max(0, turn(t, t < 15 ? 0.25 : 0.7)) }),
  'sitting down for a while and standing up': ({ tall }) => t => ({ up: -0.25 * tall * (ease((t % 8 - 2) / 0.6) - ease((t % 8 - 6) / 0.35)) }),
  'coming nearer and going back': ({ tall }) => t => ({ away: 2.5 + 0.9 * turn(t, 0.2), up: 0.015 * tall * turn(t, 3.6), ...lift(t, 1.8, 0.09 * tall) }),
  'jogging on the spot': ({ tall }) => t => ({ up: 0.025 * tall * turn(t, 5.2), left: 0.01 * tall + 0.16 * tall * Math.max(0, turn(t, 2.6)), right: 0.01 * tall + 0.16 * tall * Math.max(0, -turn(t, 2.6)) }),
  // Up on one leg with the other knee high, as between two steps.
  'a hop on one leg between steps': person => {
    const hop = jump({ tall: person.tall, high: 0.05 })
    return t => {
      const now = hop.at(t % 1.2 - 0.1)
      return { ...now, up: now.up * 0.6 + 0.02 * person.tall, right: now.right + 0.18 * person.tall }
    }
  },
  'up on the toes and down': ({ tall }) => t => {
    const up = 0.045 * tall * ease(turn(t, 0.8) + 0.5)
    return { up, left: up, right: up }
  },
}
for (const [what, moves] of Object.entries(NOT_JUMPS)) {
  test(`must not count: ${what}`, () => {
    for (const person of [ADULT, CHILD]) {
      for (const fps of [24, 30, 60]) {
        for (const eye of [0.2, 1.0]) {
          for (let seed = 1; seed <= 2; seed++) {
            const found = presses(film(person, moves(person), { fps, eye, seed, seconds: 30, late: 0.006 }))
            assert.deepEqual(found, [], `${person.tall} m, ${fps} a second, camera ${eye} m high`)
          }
        }
      }
    }
  })
}

// What the real model saw in two free videos (README.md), a real person each time.
const recorded = JSON.parse(readFileSync(new URL('./recorded.json', import.meta.url)))
const played = lines => {
  const jumps = createJumps()
  return lines.filter(([at, numbers]) => {
    const joints = numbers && []
    if (numbers) recorded.points.forEach((n, i) => { joints[n] = numbers.slice(i * 3, i * 3 + 3).map(value => value / 1000) })
    return jumps.see({ at, joints })
  }).map(([at]) => at)
}
test('recorded: ten small hops, 2.1 s apart. The first comes before the page knows how they stand', () => {
  const found = played(recorded.hops)
  assert.equal(found.length, 9)
  for (let i = 1; i < found.length; i++) assert.ok(Math.abs(found[i] - found[i - 1] - 2_100) < 150, `${found[i]}`)
})
test('recorded: lunges with a weight, and standing up out of them, are no jump', () => {
  assert.ok(recorded.lunges.length > 400)
  assert.deepEqual(played(recorded.lunges), [])
})

test('hopping on and on without a rest: at 10 cm a child of 1.0 m, at 20 cm an adult', () => {
  for (const [person, high] of [[CHILD, 0.1], [ADULT, 0.2]]) {
    const speed = Math.sqrt(2 * G * high)
    const [ground, air] = [0.2, 2 * speed / G]
    const hops = t => {
      const s = (t - 1.5) % (ground + air)
      if (t < 1.5) return {}
      if (s < ground) return { up: -0.05 * person.tall * Math.sin(Math.PI * s / ground) }
      const up = speed * (s - ground) - G * (s - ground) ** 2 / 2
      return { up, left: up, right: up }
    }
    for (let seed = 1; seed <= 5; seed++) {
      const found = presses(film(person, hops, { seed, seconds: 1.5 + 20 * (ground + air) })).length
      assert.ok(found >= 18 && found <= 20, `${person.tall} m: ${found} of 20`)
    }
  }
})

test('joints that shake twice as much make no press, and the jumps still count', () => {
  for (const person of [ADULT, CHILD]) {
    for (let seed = 1; seed <= 10; seed++) {
      assert.deepEqual(presses(film(person, () => ({}), { shake: 0.008, seconds: 60, seed })), [])
      const all = jumpsOf(person)
      const found = presses(film(person, all.moves, { ...all, shake: 0.008, seed })).length
      assert.ok(found >= 18 && found <= 20, `${person.tall} m: ${found} of 20`)
    }
  }
})

test('lost joints: a moment in every jump costs little, and coming back is no jump', () => {
  const { off, moves, seconds } = jumpsOf(ADULT)
  const found = presses(film(ADULT, moves, { seconds, lose: t => off.some(at => t > at - 0.2 && t < at - 0.08) }))
  assert.equal(found.length, 20)
  assert.deepEqual(presses(film(ADULT, () => ({}), { seconds: 30, lose: t => t % 3 > 2 })), [])
  assert.deepEqual(presses(film(ADULT, () => ({}), { lose: () => true })), [])
})

test('somebody walking through behind: the model may take them for the player, and that is no jump', () => {
  const player = film(ADULT, () => ({}), { seconds: 20 })
  const other = film(CHILD, t => ({ side: 1.5 - (t % 4), ...lift(t, 1.8, 0.09) }), { seconds: 20, away: 3.6, seed: 5 })
  // Back and forth between the two, for one picture and for longer.
  const mixed = player.map((look, i) => (i % 120 > 90 || i % 47 === 0 ? other[i] : look))
  assert.deepEqual(presses(mixed), [])
  // And afterwards the player's own jumps count again.
  const { moves, seconds } = jumpsOf(ADULT, 5)
  const after = film(ADULT, moves, { seconds }).map(look => ({ ...look, at: look.at + 20_500 }))
  assert.equal(presses([...mixed, ...after]).length, 5)
})

test('times that go back or stand still are left out', () => {
  const { moves, seconds } = jumpsOf(ADULT, 3)
  const looks = film(ADULT, moves, { seconds }).flatMap(look => [look, look, { ...look, at: look.at - 500 }])
  assert.equal(presses(looks).length, 3)
})

test('the signs', () => {
  const at = away => whereTheyStand(film(ADULT, () => ({}), { seconds: 0.1, away })[0].joints, 0.75)
  assert.equal(whereTheyStand(null, 0.75), 'nobody')
  assert.equal(at(1.2), 'back')
  assert.equal(at(2.5), 'good')
  assert.equal(at(5), 'nearer')
  const cut = film(ADULT, () => ({}), { seconds: 0.1 })[0].joints
  cut[27][2] = 0.1
  assert.equal(whereTheyStand(cut, 0.75), 'back', 'a foot is hidden')
  const sign = createSign({ holdMs: 300 })
  assert.equal(sign.see('good', 0), 'nobody')
  assert.equal(sign.see('good', 200), 'nobody')
  assert.equal(sign.see('good', 310), 'good')
  assert.equal(sign.see('back', 400), 'good', 'one look changes nothing')
  assert.equal(sign.see('good', 430), 'good')
})
