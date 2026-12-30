// What an independent look at Plug the Leaks found, each as a test: rounds full of pauses, two people close together,
// chairs with legs in the picture, somebody else in the same place, one arm only, few pictures, and a TV that comes late.

import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_ELBOW, LEFT_HAND, LEFT_SHOULDER, NOSE, RIGHT_ELBOW, RIGHT_HAND } from '../../body/body.mjs'
import { MAX_ROUND_STEPS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { mean, play, player, table } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { BODY, HAND, KINDS, holderOf, pose } from './poses.mjs'
import { HOME, OPEN, SHUT, WARNS, showRound } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const still = ({ sits }) => ({ sits })

// ---------------------------------------------------------------- 1: the longest round

// Through the real runner, which throws when a round goes on for too long. gone(ms) is on the world's own clock.
async function longest(gone) {
  const room = await startTable({ folder, players: 1 })
  openCamera(room)
  const plays = bot.person(0, 1)
  playBodyRound(room, { a: helloThen(plays) })
  let [steps, homeAt] = [0, null]
  const outcome = playBodyRound(room, {
    a: now => (gone(now.ms) ? null : plays(now)),
    onStep(numbers, tick) { steps = tick; if (numbers[4][0] === HOME) homeAt ??= tick },
  })
  assert.equal(room.state().step, 'rest', 'the round is over and the evening goes on')
  assert.equal(room.state().results.length, 1, 'and what they have counts')
  return { steps, outcome, rideMs: homeAt === null ? 0 : (steps - homeAt) * 100 / 3 }
}

test('three absences of 21 s: the boat still sails home, and the round ends', async () => {
  const { steps, outcome, rideMs } = await longest(ms => [8, 37, 66].some(from => ms >= from * 1000 && ms < (from + 21) * 1000))
  assert.ok(steps < MAX_ROUND_STEPS - 100, `${steps}`)
  assert.equal(outcome.why, 'done')
  assert.ok(rideMs >= 6_000, `${rideMs}`)
})

test('whatever the pauses are, a round ends in time with a result', async t => {
  const cases = { 'gone for 24 s, there for 2 s, over and over': ms => ms > 6_000 && ms % 26_000 < 24_000, 'gone for 20 s, there for 9 s': ms => ms > 9_000 && ms % 29_000 < 20_000 }
  for (let last = 0; last < 12; last++) cases[`gone twice, and then for ${8 + last * 1.5} s`] = ms => (ms > 10_000 && ms < 34_000) || (ms > 40_000 && ms < 64_000) || (ms > 100_000 && ms < 108_000 + last * 1_500)
  for (let seed = 1; seed <= 12; seed++) {
    const random = mulberry32(seed)
    const pauses = Array.from({ length: 7 }, (_, n) => [5_000 + n * 19_000 + random() * 6_000, 4_000 + random() * 14_000])
    cases[`many pauses, ${seed}`] = ms => pauses.some(([from, long]) => ms >= from && ms < from + long)
  }
  const ends = {}
  for (const [name, gone] of Object.entries(cases)) {
    const { steps, outcome, rideMs } = await longest(gone)
    assert.ok(steps < MAX_ROUND_STEPS - 100, `${name}: ${steps}`)
    assert.ok(outcome.result !== null, name)
    const how = `${outcome.why}, ${rideMs > 6_000 ? 'the whole ride' : rideMs > 0 ? 'a short ride' : 'no ride'}`
    ends[how] = (ends[how] ?? 0) + 1
  }
  t.diagnostic(JSON.stringify(ends))
})

// ---------------------------------------------------------------- 2: every hole within reach, with arms as long as they are

const ARM = 118 // Of the made-up people on the bench.
const toward = (from, to, long) => {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1])
  return far <= long ? to : from.map((value, k) => value + (to[k] - value) * long / far)
}
// Can somebody whose middle is at x hold all of these at once? They step or lean a little, and no limb gets any longer.
function canHold({ kind, way, holes }, x, sits) {
  const joints = KINDS[kind].holes(way).map(([, joint]) => joint)
  for (let step = sits ? -12 : -40; step <= (sits ? 12 : 40); step += 4) {
    const points = pose(KINDS[kind].how(way), { ...BODY, arm: ARM, floor: sits ? null : BODY.floor }).map(at => at && [at[0] + x + step, at[1]])
    holes.forEach((hole, n) => {
      const joint = joints[n]
      const to = [hole.x, hole.y]
      if (joint === NOSE) points[joint] = toward(points[joint], to, 25)
      else if (joint === LEFT_HAND || joint === RIGHT_HAND) points[joint] = toward(points[joint - 4], to, ARM)
      else if (joint === LEFT_ELBOW || joint === RIGHT_ELBOW) points[joint] = toward(points[joint - 2], to, ARM * 0.52)
      else points[joint] = toward(points[joint], to, 25)
    })
    if (holes.every(({ x, y }) => holderOf(points, [x, y]) !== null)) return true
  }
  return false
}

test('every hole is one they can reach, inside their own part of the picture', t => {
  const wrong = []
  const seen = {}
  for (const [name, count, sits, wide, torso, side] of [
    ['two before an upright phone', 2, false, 56, 15, 0], ['two on chairs before an upright phone', 2, true, 56, 15, 0], ['two, further away', 2, false, 56, 12, 0],
    ['two close together before an upright phone', 2, false, 56, 15, 0.15], ['two in a square picture', 2, false, 100, 19, 0], ['two, large', 2, true, 133, 27, 0.2],
    ['two as usual', 2, false, 133, 21, 0], ['one before an upright phone', 1, false, 56, 19, 0], ['one at the left', 1, true, 133, 21, -1.6],
    ['one on a chair at 88 % of the picture', 1, true, 133, 21, 2.4], ['one who stands at the right', 1, false, 133, 21, 1.4],
  ]) for (const seed of [1, 2]) {
    const waves = new Set()
    play({
      people: Array(count).fill(({ i }) => ({ sits, side: count === 2 ? side * (i ? -1 : 1) : side })), sits: Array(count).fill(sits), wide, torso, seed,
      onStep({ lanes }, world) {
        lanes.forEach(({ wave }, i) => {
          if (!wave || waves.has(wave.id)) return
          waves.add(wave.id)
          const { points, size } = world.crowd.people[i]
          const middle = (points[7][0] + points[8][0]) / 2
          const where = `${name}: ${wave.kind} ${wave.way} ${wave.holes.map(({ x }) => Math.round(x - middle))}`
          if (!canHold(wave, middle, sits)) wrong.push(`${where} is too far`)
          const [low, high] = count === 1 ? [1, 99] : i === 0 ? [1, 50] : [50, 99]
          for (const { x } of wave.holes) {
            const inPicture = size[1] + (x - CENTRES[count][i]) / size[0] * 100 / wide
            if (inPicture < low || inPicture > high) wrong.push(`${where}: at ${Math.round(inPicture)} % of the picture`)
          }
        })
      },
    })
    seen[name] = waves.size
    assert.ok(waves.size >= 5 * count, `${name}: ${waves.size} groups of holes`)
  }
  t.diagnostic(JSON.stringify(seen))
  assert.deepEqual([wrong.length, wrong.slice(0, 5)], [0, []])
})

test('two before an upright phone get nearly as much as anybody', t => {
  const score = mean([1, 2].map(seed => play({ people: [player(), player()], wide: 56, torso: 14, seed, times: 1 }).result.score))
  t.diagnostic(`${score}`)
  assert.ok(score >= 56, `${score}`)
})

// ---------------------------------------------------------------- 3: chairs, and somebody else in their place

// Of the picture's numbers: knees and feet so many trunks below the hips.
const legs = (thigh, leg, torso = 21) => more => { for (const [k, down] of [thigh, thigh, leg, leg].entries()) { more[10 + (9 + k) * 2] = 50 + (k % 2 ? -4 : 4); more[11 + (9 + k) * 2] = Math.round(32 + torso + torso * down) } }

test('on a high stool with the legs in the picture: no holes for feet and knees, and there is a stool', () => {
  const wrong = []
  for (const [thigh, leg] of [[0.35, 1.15], [0.45, 1.2], [0.42, 1.3], [0.6, 1.25]]) {
    let sitting = 0
    let steps = 0
    play({ people: [still], alter: legs(thigh, leg), onStep: (round, world, show) => {
      const { wave } = round.lanes[0]
      if (wave && KINDS[wave.kind].legs) wrong.push(`${thigh} ${leg}: ${wave.kind}`)
      if (round.at > 2_000 && round.phase < HOME) { steps += 1; sitting += show[3]?.[0] & 1 }
    } })
    assert.equal(sitting, steps, `${thigh} ${leg}: the TV draws the stool`)
  }
  assert.deepEqual([...new Set(wrong)], [])
})

test('whoever stands never gets a stool, also with a foot against the wall', () => {
  let sitting = 0
  const kinds = new Set()
  play({ people: [player()], times: 1, onStep: (round, world, show) => { sitting += show[3]?.[0] & 1; if (round.lanes[0].wave) kinds.add(round.lanes[0].wave.kind) } })
  assert.equal(sitting, 0)
  assert.ok([...kinds].filter(kind => KINDS[kind].legs).length >= 5, [...kinds].join())
})

test('a seated child takes the place of somebody who stands: what does not fit is shut by a crab at once', () => {
  for (const away of [0, 2_000]) {
    let [swap, left, opened, most] = [null, null, null, 0]
    const timeOf = world => world.step * 100 / 3
    play({
      people: [({ world, round }) => {
        const { wave } = round.lanes[0]
        if (swap === null && wave?.state === OPEN && wave.holes.some(({ part }) => part === 2)) [swap, left] = [timeOf(world), wave]
        return swap !== null && timeOf(world) < swap + away ? null : { sits: swap !== null }
      }],
      alter(more, { world }) {
        if (swap === null || more[3] === 4) return
        for (let joint = 0; joint < 13; joint++) {
          const [x, y] = [more[10 + joint * 2], more[11 + joint * 2]]
          if (x >= 0) { more[10 + joint * 2] = Math.round(50 + (x - 50) * 0.55); more[11 + joint * 2] = Math.round(50 + (y - 32) * 0.55) }
        }
      },
      onStep({ lanes: [{ wave }], at }, world) {
        if (swap === null) return
        if (wave === left && wave.state !== SHUT) most = Math.max(most, timeOf(world) - swap - away)
        if (wave && wave !== left && opened === null) opened = { ms: timeOf(world) - swap - away, kind: wave.kind, points: world.crowd.people[0].points }
      },
    })
    assert.ok(swap !== null && most < 1_600, `${away}: still open after ${Math.round(most)} ms`)
    assert.ok(opened && !KINDS[opened.kind].legs, opened?.kind)
    assert.ok(opened.ms < 6_000, `${opened.ms}`)
    assert.ok(Math.abs(opened.points[LEFT_SHOULDER][1] - 205) < 45, 'and the next ones come when the picture has got used to them')
  }
})

// ---------------------------------------------------------------- 4: one arm

test('with one arm only one gets at least 60 % of a good score', t => {
  for (const sits of [false, true]) {
    const scoreOf = how => mean([1, 2].map(seed => play({ people: [player()], sits: [sits], seed, times: 1, ...how }).result.score))
    const good = scoreOf({})
    for (const side of [0, 1]) {
      // The arm in a sling is there, with its hand always at the chest. Or nobody sees it, under a baby.
      const sling = one => now => {
        const how = one(now)
        if (!how) return how
        const x = CENTRES[1][0] + (how.side ?? 0) * 125 + (how.lean ?? 0) * 50
        const way = side ? 1 : -1
        const elbows = [...(how.elbows ?? [undefined, undefined])]
        elbows[side] = [x + way * 58, 262]
        return { ...how, elbows, [side ? 'right' : 'left']: [x + way * 6, 256] }
      }
      const cases = {
        'in a sling': { people: [sling(player())] },
        'never seen': { hides: () => [LEFT_HAND + side, LEFT_ELBOW + side] },
      }
      for (const [name, how] of Object.entries(cases)) {
        const score = 'people' in how ? mean([1, 2].map(seed => play({ sits: [sits], seed, times: 1, people: [sling(player())] }).result.score)) : scoreOf(how)
        t.diagnostic(`${sits ? 'sits' : 'stands'}, ${side ? 'right' : 'left'} arm ${name}: ${score} of ${good}`)
        assert.ok(score >= good * 0.6, `${sits} ${side} ${name}: ${score} of ${good}`)
      }
    }
  }
})

test('and beside somebody with two arms, each side, on chairs too', t => {
  for (const sits of [false, true]) for (const side of [0, 1]) {
    const { result } = play({ people: [player(), player()], sits: [sits, sits], seed: 2, times: 1, hides: () => [LEFT_HAND + side, LEFT_ELBOW + side] })
    t.diagnostic(`${sits ? 'on chairs' : 'standing'}, without the ${side ? 'right' : 'left'} arm: ${result.each}`)
    assert.ok(result.each[0] >= 24 && result.each[1] >= 34, `${sits} ${side}: ${result.each}`)
  }
})

test('an arm that comes back gets holes again', () => {
  const kinds = []
  play({ people: [player()], hides: ms => (ms < 25_000 ? [LEFT_HAND, LEFT_ELBOW] : []), onStep: ({ lanes: [{ wave }], at }) => {
    if (wave?.state === WARNS && at > 32_000) for (const hole of wave.holes) kinds.push(hole.helped)
  } })
  assert.ok(kinds.length > 100 && !kinds.includes(true))
})

// ---------------------------------------------------------------- 5: few pictures, and a partner who is lost for a moment

const without = (points, joint) => points.map((at, n) => (n === joint || n === joint - 2 ? pose()[n] : at))

test('one wrong wrist lets nothing go, also with 6 pictures a second: that takes a second one', () => {
  for (const wrong of [1, 2]) {
    const { round, go, until, holds, picture } = table()
    until(() => round.lanes[0].wave?.state === OPEN, () => holds(0))
    go(400, () => holds(0))
    const { wave } = round.lanes[0]
    const joint = wave.holes[0].by
    assert.ok(joint !== null)
    for (let n = 0; n < wrong; n++) picture(167, [without(holds(0), joint)])
    assert.equal(wave.holes[0].by !== null, wrong === 1, `${wrong}`)
  }
})

test('a partner who is lost for a second in the middle of a hole for both: what is done stays done', () => {
  const { round, go, until, holds, show } = table({ people: 2 })
  const waves = () => round.lanes.map(({ wave }) => wave)
  until(() => waves().every(wave => wave?.joint && wave.state === OPEN), holds)
  go(1_000, holds)
  let before = waves().map(({ done }) => done)
  assert.ok(before.every(done => done > 500))
  for (let n = 0; n < 36; n++) {
    show(round.at + 100 / 3, holds(0), n < 30 ? null : holds(1))
    waves().forEach(({ done }, i) => assert.ok(done >= before[i], `${n}, ${i}: ${done} of ${before[i]}`))
    before = waves().map(({ done }) => done)
  }
})

// ---------------------------------------------------------------- 6: badges, and a TV that comes late

test('no badge is ever over the score, the small mirror and its line, or a face', async () => {
  const page = await pretendBodyTv(folder)
  const drawn = []
  const remember = element => {
    element.context = new Proxy({ canvas: element }, {
      get: (own, name) => own[name] ?? ((...args) => { if (name === 'drawImage' && args[3] === 50 && args[4] === 50) drawn.push(args.slice(1, 3)); return name === 'measureText' ? { width: 10 } : { addColorStop() {} } }),
      set(own, name, value) { own[name] = value; return true },
    })
    return element
  }
  const { createElement } = page.window.document
  page.window.document.createElement = tag => remember(createElement(tag))
  page.panel.mount(page.root, { ...page.ctx, el: (...args) => remember(page.ctx.el(...args)), canvas: () => remember(createElement('canvas')).context })
  let badges = 0
  for (const [people, side] of [[1, 0], [1, -1.4], [1, 1.4], [2, 0], [2, -0.25]]) {
    page.panel.update({ step: 'play', slots: [0, 1], people, sit: true, camera: true, turning: false, score: null })
    page.panel.scene({})
    play({ people: Array(people).fill(({ i }) => ({ side: people === 2 ? side * (i ? -1 : 1) : side })), onStep: ({ at, phase }, world) => {
      if (phase === HOME || Math.round(at * 0.03) % 5) return
      const numbers = [2, [Math.round(at * 0.03), 0, 2_700, 0], world.crowd.people.map(() => [1, 0, 0, 0, 0, 0, 6, 50, 32]), [], showRound(world.round)]
      page.panel.frame(numbers)
      drawn.length = 0
      page.panel.draw(numbers, numbers, 0.5, numbers)
      for (const [x, y] of drawn) {
        badges += 1
        assert.ok(!(x < 198 && y < (people === 2 ? 136 : 104)), `over the score: ${x} ${y}`)
        assert.ok(!(x + 50 > 790 && y < 160), `over the small mirror: ${x} ${y}`)
      }
      // A head on the picture is about 90 wide. The hole for a head has its badge over it.
      const middles = world.crowd.people.filter(({ points }) => points?.[7]).map(({ points }) => 480 + ((points[7][0] + points[8][0]) / 2 - 480) * 0.86)
      if (!side && !world.round.lanes.some(({ wave }) => wave?.holes.some(({ part }) => part === 5))) for (const [x, y] of drawn) {
        assert.ok(y > 230 || middles.every(middle => x > middle + 40 || x + 50 < middle - 40), `over a face: ${x} ${y}`)
      }
    } })
  }
  assert.ok(badges > 500, `${badges}`)
})

test('a TV that comes at any time has every plug in the wall with its first picture', async () => {
  const page = await pretendBodyTv(folder)
  let most = 0
  play({ people: [player(), player()], onStep(round) {
    const visible = round.things.filter(({ gone }) => !gone)
    const show = showRound(round)
    const things = show[3].slice(1).map(n => [Math.floor(n / 1_890) * 4, Math.floor(n % 1_890 / 14) * 4, n % 14])
    assert.deepEqual(things, visible.map(({ x, y, thing }) => [x, y, thing]))
    most = Math.max(most, visible.length)
  } })
  assert.ok(most >= 12, `${most}`)
  assert.ok(page.panel)
})

test('the fullest frame there can be has room to spare', t => {
  // The most the base ever puts around it: games/body/body.mjs, `frame`.
  const place = [1, 10, -100, 100, 99, 100, 11.99, 100.55, 100.55]
  let most = 0
  for (const seed of [1, 2, 3]) for (const how of [{}, { sits: [true, true] }]) {
    play({ people: [player(), player()], seed, ...how, onStep(round) {
      most = Math.max(most, Buffer.byteLength(JSON.stringify({ r: 999_999, t: 4_500, f: [2, [2_700, 10, 2_700, 1], [place, place], [400, ...Array(52).fill(100)], showRound(round)] })))
    } })
  }
  t.diagnostic(`at most ${most} bytes`)
  assert.ok(most <= 960, `${most}`)
})
