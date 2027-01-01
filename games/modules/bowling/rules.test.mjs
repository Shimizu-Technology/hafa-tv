import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_FRAME_BYTES } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

import { PEOPLE, helloThen, jointsOf, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { bowl } from './bot.test.mjs'
import { tremble } from '../crab/bench.test.mjs'

import { countPins, lane, roll, tickLane } from './lane.mjs'
import { TURNED } from '../../body/body.mjs'
import { AIM, FINISH, NEXT, REACT, ROLL, SETTLE, STRIKE, finished } from './rules.mjs'
import { frameDone, marks, nextRack, scoreOf, totals } from './scorecard.mjs'
import { newSwing, pose } from './swing.mjs'

const folder = new URL('.', import.meta.url)
const fixture = args => startTable({ folder, players: 2, ...args })
const years = Array.from({ length: 10 }, () => [10])

test('tenpin scores wait for bonuses, including a separate final fill rack', () => {
  const perfect = [...years.slice(0, 9), [10, 10, 10]]
  assert.equal(scoreOf(perfect, 10), 300)
  const spares = Array.from({ length: 9 }, () => [5, 5]).concat([[5, 5, 5]])
  assert.equal(scoreOf(spares, 10), 150)
  assert.deepEqual(totals([[10], [7, 3], [9, 0]], 3), [20, 39, 48])
  assert.deepEqual(totals([[10], [10]], 3), [null, null])
  assert.deepEqual(totals([[0, 2], [10], [0]], 3), [2, null, null])
  assert.equal(frameDone([10, 0], true), false)
  assert.equal(frameDone([9, 1], true), false)
  assert.equal(frameDone([0, 8], true), true)
  assert.equal(frameDone([10], false), true)
  assert.equal(nextRack([10], true), true)
  assert.equal(nextRack([10, 0], true), false)
  assert.equal(nextRack([10, 10], true), true)
  assert.equal(nextRack([0, 10], true), true)
  assert.deepEqual(marks([10, 0, 10]), ['X', '–', '/'])
  assert.deepEqual(marks([0, 10, 10]), ['–', '/', 'X'])
  assert.deepEqual(marks([10, 5, 5]), ['X', 5, '/'])
  assert.deepEqual(marks([10, 10, 10]), ['X', 'X', 'X'])
})

test('the shot is deterministic and takes standing pins only, with a chance to bump out of a gutter', () => {
  const shot = (mask, aim, luck) => {
    const shot = lane(mask)
    roll(shot, { aim, steer: 0, power: 0.9 }, () => luck)
    while (!tickLane(shot)) {}
    return shot
  }
  const strike = shot(1023, 0.29, 0.5)
  assert.equal(countPins(strike.down), 10)
  assert.deepEqual(strike, shot(1023, 0.29, 0.5))
  assert.ok(strike.pins.every(pin => pin.tilt > 0))
  const spare = shot(1, 0, 0.5)
  assert.equal(spare.down, 1)
  const saved = shot(1023, 2.39, 0.15)
  assert.equal(saved.ball.saved, true)
  assert.ok(countPins(saved.down) > 0)
  assert.equal(shot(1023, 2.39, 0.75).down, 0)
})

const place = (seenAt, how = {}, scale = 1) => ({
  here: how !== null, seenAt, points: how && jointsOf(how, 480).map(p => p && p.map(value => value * scale)), side: 100 * (how?.side ?? 0), lean: 100 * (how?.lean ?? 0),
})

test('capture time gates old, repeated and missing pictures without an aim lock', () => {
  let state = newSwing()
  const late = 500
  for (let ms = 0; ms <= 750; ms += 150) {
    assert.equal(pose(state, place(ms, { side: ms / 500 }), ms + late, 0, 'settle'), null)
  }
  const still = { sits: true }
  for (let ms = 900; ms < 1500; ms += 150) assert.equal(pose(state, place(ms, still), ms + late, 900, 'settle'), null)
  assert.deepEqual(pose(state, place(1500, still), 2000, 900, 'settle'), { ready: true })

  state = newSwing()
  for (let ms = 100; ms < 1000; ms += 150) pose(state, place(ms, { lean: 0.38 }), ms + late, 1000, 'aim')
  assert.equal(state.aim, 0)
  pose(state, place(1000, { lean: 0.38 }), 1500, 1000, 'aim')
  const aim = state.aim
  assert.ok(aim > 0)
  assert.equal(pose(state, place(1000, { lean: -0.38 }), 1533, 1000, 'aim'), null)
  assert.equal(state.aim, aim)
  assert.equal(pose(state, place(1300, null), 1800, 1000, 'aim'), null)
  assert.deepEqual(pose(state, place(1600, null), 2100, 1000, 'aim'), { settle: true })
})

test('a short seated swing survives a missing picture at six pictures a second', () => {
  const state = newSwing()
  const points = [[0, 345], [167, 345], [334, 314], [668, 267], [835, 267], [1002, 267], [1169, 267], [1336, 267]]
  let shot
  for (const [seenAt, handY] of points) {
    shot = pose(state, place(seenAt, { sits: true, left: [410, handY] }, 0.42), seenAt + 500, 0, 'aim')
    if (seenAt === 334) assert.equal(pose(state, place(501, null), 1001, 0, 'aim'), null)
    if (shot) break
  }
  assert.ok(shot?.power >= 0)
})

test('a returning arm leaves time for a second rise and uses its power', () => {
  const start = () => {
    const state = newSwing()
    const look = (ms, x, y) => pose(state, place(ms, { right: [x, y] }), ms + 250, 0, 'aim')
    assert.equal(look(0, 552, 345), null)
    assert.equal(look(200, 555, 310), null)
    assert.equal(look(460, 567, 263), null)
    assert.equal(look(570, 552, 315), null)
    assert.equal(look(700, 552, 345), null)
    return look
  }

  const onlyOneRise = start()
  assert.equal(onlyOneRise(1000, 552, 345), null)
  const fallback = onlyOneRise(1100, 552, 345)
  assert.ok(fallback?.steer > 0)

  const twoRises = start()
  const forward = twoRises(830, 519, 283)
  assert.ok(forward?.steer < 0)
  assert.ok(forward.power > fallback.power)
})

test('old images and fidgeting cannot start a frame or throw', async () => {
  const walking = ({ ms, show }) => show[0] === NEXT ? { side: Math.sin(ms / 340) * 0.6 } : bowl({ ms, show })
  const fidget = ({ ms, show, clock, still }) => {
    if (show[0] !== AIM) return bowl({ ms, show, clock, still })
    return { right: [551 + 3 * Math.sin(ms / 30), 323 + 4 * Math.sin(ms / 55)] }
  }
  const flail = ({ ms }) => ({ left: [399, 222 + Math.sin(ms / 135) * 118], right: [563, 242 + Math.sin(ms / 117) * 101] })
  for (const person of [PEOPLE.stand, PEOPLE.up, PEOPLE.wave, flail, walking, fidget]) {
    const t = await fixture()
    openCamera(t)
    playBodyRound(t, { a: PEOPLE.stand })
    const { result } = playBodyRound(t, { a: person, camera: newCamera({ age: 500 }) })
    assert.equal(result.rolls, 0, person.name)
    assert.equal(result.pinfall, 0, person.name)
  }
})

test('five frames for two stay on the same lane until the final scorecard', async () => {
  const t = await fixture({ options: { frames: 'five', bowlers: 'two' } })
  const tv = await pretendBodyTv(folder)
  assert.deepEqual(t.tv().roster, ['p1', 'p2'])
  assert.equal(t.tv().people, 1)
  openCamera(t)
  const a = helloThen(now => bowl(now, { wait: 1680, slow: true, sits: true }))
  let maxDraw = 0
  let maxBytes = 0
  const phases = new Set()
  let rests = 0
  const clock = { steps: 0 }
  const onStep = (numbers, tick, live) => {
    if (numbers[0] !== 2) return
    phases.add(numbers[4][0])
    maxBytes = Math.max(maxBytes, Buffer.byteLength(live.frame(tick).json))
    if (tick % 8 !== 0) return
    tv.paint(t, numbers)
    maxDraw = Math.max(maxDraw, tv.draws)
  }
  const camera = newCamera({ torso: 13, age: 500 })
  const run = (...args) => {
    let ticks = 0
    const out = playBodyRound(t, { a, camera, onStep: (n, tick, live) => { ticks = tick; onStep(n, tick, live) }, ...args[0] })
    clock.steps += ticks
    return out
  }
  run()
  const played = []
  while (t.room.getState().status === 'playing' && played.length < 9) {
    if (t.state().step === 'play') {
      if (played.length) assert.equal(t.state().continued, true)
      played.push(run().result)
      if (t.state().step === 'rest') assert.equal(played.at(-1).done, true)
    } else { rests++; run() }
  }
  assert.ok(played.length > 1)
  assert.equal(rests, 1)
  const last = played.at(-1)
  assert.equal(last.done, true)
  assert.deepEqual(last.cards.map(card => card.length), [5, 5])
  assert.ok(last.scores.every(n => n > 0))
  assert.deepEqual([...phases].sort(), [NEXT, SETTLE, AIM, ROLL, REACT, FINISH])
  assert.ok(maxBytes < MAX_FRAME_BYTES, String(maxBytes))
  assert.ok(maxDraw > 0 && maxDraw < 1500, String(maxDraw))
  const seconds = Math.round(clock.steps / 30)
  assert.ok(seconds > 180 && seconds < 290, String(seconds))
  assert.deepEqual(t.room.getState().status, 'results')
  console.log(`2×5 synthetic, 500 ms late: ${seconds}s, ${last.scores}, ${maxBytes} bytes, ${maxDraw} canvas calls`)
})

test('six sequential positions can use one joined phone and finish ten frames', async () => {
  const t = await fixture({ players: 1, options: { frames: 'ten', bowlers: 'party', party: 'six' } })
  assert.deepEqual(t.tv().roster, ['p1', null, null, null, null, null])
  const a = helloThen(bowl)
  const tv = await pretendBodyTv(folder, { still: true })
  let maxBytes = 0, maxDraw = 0
  const said = new Set()
  openCamera(t)
  playBodyRound(t, { a })
  let last
  const onStep = (n, tick, round) => {
    if (n[0] !== 2) return
    maxBytes = Math.max(maxBytes, Buffer.byteLength(round.frame(tick).json))
    if (n[4][0] !== FINISH && (n[4][0] !== REACT || tick % 5 !== 0)) return
    tv.paint(t, n)
    tv.texts.forEach(text => said.add(text)) // The scorecard is painted when it changes, and not in every picture.
    maxDraw = Math.max(maxDraw, tv.draws)
  }
  for (let round = 0; round < 22 && t.room.getState().status === 'playing'; round++) {
    if (t.state().step === 'play') last = playBodyRound(t, { a, onStep }).result
    else playBodyRound(t, { a })
  }
  assert.equal(last?.done, true)
  assert.deepEqual(last.cards.map(card => card.length), [10, 10, 10, 10, 10, 10])
  assert.ok(last.scores.every(n => n > 0))
  assert.ok(maxBytes < MAX_FRAME_BYTES, String(maxBytes))
  assert.ok(maxDraw < 1500, String(maxDraw))
  assert.ok(said.has('Player 6'))
  console.log(`6×10 synthetic: ${maxBytes} bytes, ${maxDraw} canvas calls`)
})

test('a bowler can walk away during pinfall and a returning bowler keeps the rack', async () => {
  const t = await fixture({ options: { frames: 'three', bowlers: 'two' } })
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  let release = null
  let reacted = false
  let resumed = false
  let left = false
  let noPinClaim = false
  let handoffUntil = 0
  const { result } = playBodyRound(t, { a(now) {
    const { show: [phase], ms, still } = now
    if (release === null && phase === ROLL) release = ms
    if (release !== null && ms < release + 5500) {
      if (phase === REACT && !still) reacted = true
      return null
    }
    if (ms < handoffUntil) {
      const lift = Math.sin(ms / 150) * 89
      return { side: Math.sin(ms / 400) * 0.7, right: [553, 254 - lift] }
    }
    return bowl(now)
  }, onStep(n, tick) {
    if (!left && release !== null) { left = true; assert.ok(t.leave('p2').ok) }
    if (!resumed && n[0] === 2 && n[4][0] === NEXT && n[4][1] === 1) {
      resumed = true
      handoffUntil = tick * 1000 / 30 + 1800
    }
    if (tick * 1000 / 30 < handoffUntil) assert.notEqual(n[4][0], ROLL, 'a handoff must not throw')
    if (n[0] === 2 && n[1][1] && n[4][0] !== ROLL && !n[4][6][0].length) noPinClaim = true
  } })
  assert.ok(reacted && resumed)
  assert.equal(noPinClaim, false)
  assert.ok(result.cards[0][0][0] > 0)
  assert.ok(result.cards[1].length > 0)
})

test('walking forward, turning and sitting down make the bowler settle again', () => {
  const motions = [
    ['walking forward', place(800, { right: [551, 265] }, 1.36)],
    ['turning round', { ...place(800, { right: [551, 265] }), sign: TURNED }],
    ['sitting down', place(800, { sits: true, duck: 0.55, right: [551, 265] })],
  ]
  for (const [name, moving] of motions) {
    const state = newSwing()
    for (let at = 0; at <= 600; at += 150) pose(state, place(at), at + 100, 0, 'settle')
    assert.equal(pose(state, place(700), 800, 670, 'aim'), null)
    assert.deepEqual(pose(state, moving, 900, 670, 'aim'), { settle: true }, name)
  }
})

test('a solo bowler keeps rolling without raising a hand, including after a strike', async () => {
  const t = await fixture({ players: 1, options: { frames: 'five', bowlers: 'one' } })
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  let celebratingUntil = -1, struck = false, last
  while (t.state().step === 'play') {
    celebratingUntil = -1
    const { result } = playBodyRound(t, {
      seed: 3,
      a(now) {
        if (now.ms < celebratingUntil) {
          const t = (Math.sin(now.ms / 70) + 1) * 0.5
          return { left: [425 + 44 * t, 273 - t * 51], right: [535 - 44 * t, 273 - t * 51] }
        }
        return bowl(now, { speed: 1.15 })
      },
      onStep(n, tick) {
        const [phase, , , d] = n[4]
        assert.notEqual(phase, NEXT)
        const ms = tick * 1000 / 30
        if (!struck && phase === REACT && d[2] === STRIKE) {
          struck = true
          celebratingUntil = ms + 3800
        }
        if (celebratingUntil > ms) assert.notEqual(phase, ROLL, 'clapping must not roll the next coconut')
      },
    })
    last = result
  }
  assert.equal(struck, true)
  assert.equal(last.done, true)
  assert.equal(t.state().step, 'rest')
  assert.equal(t.tv().card[0].length, 5)
})

test('camera replacement returns to the next roll on the saved scorecard', async () => {
  const t = await fixture({ options: { frames: 'five', bowlers: 'two' } })
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  let stopped = false
  const { result: before } = playBodyRound(t, { a: bowl, onStep(n) {
    if (!stopped && n[4][0] === ROLL) {
      stopped = true
      assert.ok(t.act('p1', 'camera', { on: 'no' }).ok)
    }
  } })
  assert.equal(stopped, true)
  assert.equal(t.state().step, 'camera')
  assert.equal(before.rolls, 1)
  assert.equal(before.cards[0][0].length, 1)
  openCamera(t, 'p2')
  playBodyRound(t, { a: PEOPLE.stand })
  let first
  const { result: after } = playBodyRound(t, { a: bowl, onStep(n) { first ??= n[4] } })
  assert.equal(first[1], before.bowler)
  assert.equal(first[2], before.frameNo)
  assert.equal(first[3][4], before.mask)
  assert.equal(after.cards[0][0][0], before.cards[0][0][0])
  assert.ok(after.rolls > before.rolls)
})

test('a small throw is forgiving, an aimed throw rewards timing, and random throws scatter', () => {
  const profiles = [
    { title: 'Small child', torso: 0.4, lean: 0.23, side: 0.25, spread: 17, lift: 76, speed: 485 },
    { title: 'Careful', torso: 1, lean: 0.095, side: 0.08, spread: 14, lift: 120, speed: 375 },
    { title: 'Random', torso: 1, lean: 0.95, side: 0.58, spread: 124, lift: 96, speed: 460 },
  ]
  for (const profile of profiles) {
    const { title, torso, lean, side, spread, lift, speed } = profile
    const random = mulberry32(87321)
    const pins = Array(11).fill(0)
    let noThrow = 0
    for (let i = 0; i < 240; i++) {
      const state = newSwing()
      const little = title === 'Small child'
      const careful = title === 'Careful'
      const way = i % 2 === 0 ? 1 : -1
      const hand = way === 1 ? 'right' : 'left'
      const sway = careful ? way * (0.09 + random() * lean) : (random() * 2 - 1) * lean
      const step = (random() * 2 - 1) * side
      const cross = (random() - 0.5) * spread
      const height = lift * (0.82 + random() * 0.36)
      const length = speed * (0.72 + random() * 0.58)
      const every = [1000 / 30, 1000 / 15, 1000 / 6][i % 3]
      const age = [100, 250, 500][Math.floor(i / 3) % 3]
      const ready = { sits: little, side: step, lean: sway, [hand]: [480 + 125 * step + way * 72, 346] }
      for (let ms = -800; ms < 0; ms += every) pose(state, place(ms, ready, torso), ms + age, -800, 'settle')
      let shot
      for (let ms = 0; ms < 2900 && !shot; ms += every) {
        const t = Math.max(0, Math.min(1, (ms - 900) / length))
        const tremble = little ? 2 : 1
        const x = 480 + 125 * step + way * 72 + t * cross + (random() - 0.5) * tremble
        const y = 346 - t * height + (random() - 0.5) * tremble
        const seen = place(ms, { sits: little, side: step, lean: sway, [hand]: [x, y] }, torso)
        shot = pose(state, seen, ms + age, 0, 'aim')
      }
      if (shot?.power === undefined) { noThrow++; continue }
      const board = lane()
      roll(board, shot, random)
      while (!tickLane(board)) {}
      pins[countPins(board.down)]++
    }
    console.log(`${title}, 240 attempts, 0–10 pins: ${pins.join(', ')} / no throw: ${noThrow}`)
    const hit = pins.slice(1).reduce((sum, count) => sum + count, 0)
    if (title === 'Small child') assert.ok(hit >= 218, `hit something on ${hit} tries`)
    if (title === 'Careful') assert.ok(pins[10] >= 20 && pins[10] <= 155, `${pins[10]} strikes`)
    if (title === 'Random') assert.ok(pins[0] > 25 && pins[10] < 55, `${pins[0]} misses, ${pins[10]} strikes`)
  }
})

test('the next bowler may already have either or both hands at shoulder height', () => {
  for (const how of [{ left: 'up' }, { left: 'up', right: 'up' }, { right: [553, 205] }]) {
    const state = newSwing()
    let ready
    for (let ms = 0; ms <= 1200 && !ready; ms += 100) ready = pose(state, place(ms, how), ms, 0, 'next')
    assert.deepEqual(ready, { ready: true }, JSON.stringify(how))
  }
  const state = newSwing()
  let readyAt
  for (let ms = 0; ms <= 15500; ms += 100) {
    const ready = pose(state, place(ms), ms, 0, 'next')
    if (ready?.ready) { readyAt = ms; break }
  }
  assert.ok(readyAt >= 14900 && readyAt <= 15300, String(readyAt))
})

// Capture at the requested rate, queue for 500 ms, and step the recognizer at 30 Hz with the latest picture.
const clearSwing = (ms, i) => {
  const t = Math.max(0, Math.min(1, (ms - 650 - i * 19 % 170) / (430 + i * 37 % 320)))
  return { right: [552 - (16 + i % 8) * t, 345 - (80 + i * 17 % 54) * t] }
}

function cameraTrial(fps, times, i, move, { drop = false, length = 3450, once = true } = {}) {
  const state = newSwing()
  const camera = newCamera({ torso: 18 })
  let next = -900
  let n = 0
  let latest
  let shots = 0
  let canAim = true
  for (let tick = -27; tick < length * 0.03; tick++) {
    const at = tick * 1000 / 30
    if (at + 1e-6 >= next + 500) {
      const ms = next
      next += 1000 / fps
      const picture = n++
      if (!drop || (picture + i) % 10 !== 2) {
        const how = ms < 0 ? { right: [552, 345] } : move(ms, i)
        const here = place(ms, how)
        const exact = camera(how)
        const noisy = exact.slice()
        tremble(noisy, { picture: picture * 2 + i * 13, times, torso: 18 })
        here.points = here.points.map((p, j) => p && [p[0] - (noisy[10 + j * 2] - exact[10 + j * 2]) * 125 * 1.33 / 18, p[1] + (noisy[11 + j * 2] - exact[11 + j * 2]) * 125 / 18])
        latest = here
      }
    }
    if (!latest) continue
    const phase = latest.seenAt < 0 || !canAim ? 'settle' : 'aim'
    const result = pose(state, latest, at, -900, phase)
    if (result?.ready) canAim = true
    if (result?.settle) canAim = false
    if (result?.power !== undefined) {
      shots++
      if (once) return shots
      Object.assign(state, newSwing())
      canAim = false
    }
  }
  return shots
}

test('sparse delayed camera frames recognize clear swings', () => {
  const hits = Array.from({ length: 100 }, (_, i) => cameraTrial(6, 0, i, clearSwing, { drop: true })).reduce((a, b) => a + b)
  console.log(`6 fps, 500 ms late, 1 in 10 missing: ${hits}/100 clear swings`)
  assert.ok(hits >= 91, String(hits))
})

test('camera tremble retains real swings and cannot roll with a held arm', () => {
  const held = [ms => ({ right: [552, 345] }), ms => ({ right: [552, 200] })]
  for (const fps of [6, 10, 15, 30]) {
    const clear = Array.from({ length: 100 }, (_, i) => cameraTrial(fps, 1, i, clearSwing)).reduce((a, b) => a + b)
    const heldRolls = held.flatMap(move => Array.from({ length: 40 }, (_, i) => cameraTrial(fps, 1.5, i, move))).reduce((a, b) => a + b)
    const still = cameraTrial(fps, 1.5, 3, held[0], { length: 720000, once: false })
    console.log(`${fps} fps: clear ${clear}/100, held arms ${heldRolls}/80, still ${still} in 12 min`)
    assert.ok(clear >= 90, `${fps} fps saw ${clear}`)
    assert.equal(heldRolls + still, 0, `${fps} fps`)
  }
})

test('one lift from hip to head height rolls', () => {
  const lift = ms => ({ right: [552, 345 - 198 * Math.min(1, Math.max(0, (ms - 650) / 460))] })
  assert.equal(cameraTrial(15, 1, 4, lift), 1)
})

test('ending a match during a roll keeps the score for every position', async () => {
  const t = await fixture({ players: 2, options: { frames: 'five', bowlers: 'party', party: 'three' } })
  const now = t.room.getState().lastNow
  assert.ok(t.room.dispatch({ type: 'set-name', tokenHash: 'token-p1', name: 'Alexandria W' }, now).ok)
  assert.ok(t.room.dispatch({ type: 'set-name', tokenHash: 'token-p2', name: 'Ben' }, now).ok)
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  let skipped = false
  const { result } = playBodyRound(t, { a: bowl, onStep(n) {
    if (!skipped && n[4][0] === ROLL) {
      skipped = true
      assert.ok(t.skip().ok)
      assert.ok(t.leave('p2').ok)
    }
  } })
  assert.equal(skipped, true)
  assert.equal(result.rolls, 1)
  assert.ok(result.scores[0] > 0)
  assert.equal(t.state().step, 'rest')
  assert.equal(t.tv().last, true)
  playBodyRound(t, { a: () => ({}) })
  assert.match(t.view().moment.title, /Alexandria W wins/)
  assert.match(t.view().moment.text, /Ben 0.*Player 3 0/)
})

test('a slow match has no round-count cutoff when the card keeps progressing', async () => {
  const { body, tv } = await import('./rules.mjs')
  assert.equal(body.sit, true)
  const results = Array.from({ length: 36 }, (_, rolls) => ({ rolls, score: 0, cards: [[]], frames: 10 }))
  assert.equal(tv({ step: 'rest', results, round: results.length, roster: ['p1'], thumb: null, people: 1, camera: null, slots: null }, { seats: [] }).last, false)
})

test('a stalled turn teaches the swing and a moving bowler keeps the match open', async () => {
  const t = await fixture({ players: 1 })
  const tv = await pretendBodyTv(folder, { still: true })
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  let coaching = false
  const seated = { sits: true }
  for (let checkpoint = 0; checkpoint < 6; checkpoint++) {
    const { result } = playBodyRound(t, { a: ({ ms }) => ({ ...seated, right: [553 + Math.sin(ms / 540) * 53, 203] }),
      onStep(n, tick) {
        if (coaching || tick % 30 !== 0 || n[0] !== 2) return
        tv.paint(t, n)
        coaching = tv.texts.includes('Arm down, then swing forward')
      },
    })
    assert.equal(result.rolls, 0)
    assert.equal(t.state().step, 'play', 'the moving bowler still has a turn')
  }
  assert.equal(coaching, true)
})

test('an unattended match reaches its final rest with no rolls', async () => {
  const t = await fixture({ players: 1 })
  openCamera(t)
  playBodyRound(t, { a: PEOPLE.stand })
  for (let i = 0; i < 5; i++) {
    const { result } = playBodyRound(t, { a: PEOPLE.stand })
    assert.equal(result.rolls, 0)
    assert.equal(t.state().step, i === 4 ? 'rest' : 'play')
  }
  assert.equal(t.tv().last, true)
  playBodyRound(t, { a: PEOPLE.stand })
  assert.match(t.view().moment.title, /See you at the lane!/)
})

test('a tie credits neither bowler above the other and includes both scores', () => {
  const state = { step: 'over', roster: ['p1', 'p2'], results: [{ rolls: 12, scores: [42, 42] }] }
  const seats = [{ id: 'p1' }, { id: 'p2' }]
  assert.deepEqual(finished(state, { seats }).moment, {
    title: 'Tie for first!', text: ['', { id: 'p1', or: 'Player 1' }, ' 42', '  ·  ', { id: 'p2', or: 'Player 2' }, ' 42'], ids: [],
  })
})
