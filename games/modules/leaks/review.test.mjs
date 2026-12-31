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
import { BODY, KINDS, holderOf, pose } from './poses.mjs'
import { HOME, OPEN, SHUT, WARNS, frame, showRound } from './rules.mjs'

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

test('on a chair with the legs in the picture: no holes for feet and knees, and a stool only when it is sure', () => {
  const wrong = []
  for (const [thigh, leg, isSure] of [[0.3, 1.15, true], [0.35, 0.95, true], [0.5, 0.9, true], [0.48, 1.25, false], [0.55, 1.3, false], [0.6, 1.25, false]]) {
    let [sitting, steps] = [0, 0]
    play({ people: [still], alter: legs(thigh, leg), onStep: (round, world, show) => {
      const { wave } = round.lanes[0]
      if (wave && KINDS[wave.kind].legs) wrong.push(`${thigh} ${leg}: ${wave.kind}`)
      if (round.at > 2_000 && round.phase < HOME) { steps += 1; sitting += show[3][0] & 1 }
    } })
    assert.equal(sitting, isSure ? steps : 0, `${thigh} ${leg}: the TV draws the stool`)
  }
  assert.deepEqual([...new Set(wrong)], [])
})

test('on a high stool with both legs hanging down it looks like standing: one pose at the most asks for a foot', t => {
  for (const seed of [1, 2, 3]) {
    const plays = player()
    const poses = new Map()
    let most = 0
    const { result } = play({
      // Plays well with everything but the legs.
      people: [now => { const how = plays(now); return how && { ...how, legs: [] } }], seed, times: 1,
      onStep: ({ lanes: [{ wave }], at }, world, show) => {
        assert.equal(show[3][0] & 1, 0, 'and no stool on a guess')
        if (!wave || !KINDS[wave.kind].legs) return
        poses.set(wave.id, wave.kind)
        if (wave.state === OPEN) most = Math.max(most, at - wave.opens)
      },
    })
    t.diagnostic(`${result.score}: ${[...poses.values()]}, open for ${Math.round(most)} ms`)
    assert.ok(poses.size <= 1, [...poses.values()].join())
    assert.ok(most <= 4_000, `${most}`)
    assert.ok(result.score >= 35, `${result.score}`)
  }
})

test('a child who stands loses no pose and gets no stool, and a foot that is lifted brings the leg poses back', () => {
  let stools = 0
  const kinds = new Set()
  const { round } = play({
    people: [player({ slow: 900, moves: 700 })], times: 1.2, torso: 18,
    onStep: ({ lanes: [{ wave }] }, world, show) => { stools += show[3][0] & 1; if (wave && KINDS[wave.kind].legs) { kinds.add(wave.kind); assert.ok(wave.holes.every(({ part, helped }) => !(helped && [2, 3].includes(part)))) } },
  })
  assert.equal(stools, 0)
  assert.ok(kinds.size >= 4 && round.lanes[0].points >= 34, `${[...kinds]} ${round.lanes[0].points}`)
  // Does nothing with the first one, and lifts a foot at 40 s.
  const later = []
  const plays = player()
  play({
    people: [now => {
      const how = plays(now)
      if (now.ms > 40_000 && now.ms < 41_500) return { legs: [null, [540, 380], null, [540, 450]] }
      return now.ms < 40_000 ? { ...how, legs: [] } : how
    }],
    onStep: ({ lanes: [{ wave }], at }) => { if (wave && KINDS[wave.kind].legs) later.push(at) },
  })
  assert.ok(!later.some(at => at > 20_000 && at < 40_000) && later.some(at => at > 41_000))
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

// Everything `by` times as large, around the middle of their hips.
const larger = (more, by) => {
  for (let joint = 0; joint < 13; joint++) {
    const [x, y] = [more[10 + joint * 2], more[11 + joint * 2]]
    if (x >= 0) { more[10 + joint * 2] = Math.max(0, Math.min(100, Math.round(50 + (x - 50) * by))); more[11 + joint * 2] = Math.max(0, Math.min(100, Math.round(48 + (y - 48) * by))) }
  }
}
// They walk: from here to there in a second and a half, stay, and go back.
const walks = ms => { const t = ms % 6_000; return 1 + 0.6 * (t < 1_500 ? t / 1_500 : t < 3_000 ? 1 : t < 4_500 ? (4_500 - t) / 1_500 : 0) }

test('who steps towards the phone again and again is still the same one, also when pictures are lost on the way', t => {
  for (const [name, how] of Object.entries({ usual: {}, '6 pictures a second': { fps: 6, age: 250 }, 'lost pictures': { lost: ms => ms > 3_000 && ms % 1_100 < 450 } })) {
    let changes = 0
    let last = null
    const { result } = play({
      people: [player()], torso: 16, times: 1, ...how,
      alter(more, { ms }) { larger(more, walks(ms)); if (how.lost?.(ms)) more[3] = 4 },
      onStep: ({ lanes: [lane] }) => { if (lane.anewAt !== null && lane.anewAt !== last) { changes += 1; last = lane.anewAt } },
    })
    t.diagnostic(`${name}: ${changes} changes, ${result.score}`)
    assert.equal(changes, 0, name)
    if (!how.lost) assert.ok(result.score >= 34, `${name}: ${result.score}`)
  }
})

test('and somebody of another size is noticed at once, large or small, also after half a second without a picture', () => {
  for (const by of [0.58, 1.7]) for (const lost of [0, 500]) for (const fps of [30, 6]) {
    let noticed = null
    play({
      people: [still], torso: by > 1 ? 14 : 22, times: 1, fps,
      alter(more, { ms }) { if (ms > 20_000 && ms < 20_000 + lost) more[3] = 4; else if (ms > 20_000) larger(more, by) },
      onStep: ({ lanes: [lane], at }) => { if (lane.anewAt !== null) noticed ??= at },
    })
    assert.ok(noticed > 20_000 && noticed < 21_600 + lost, `${by} ${lost} ${fps}: ${noticed}`)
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

// Every badge and every title the panel draws, as [what, left, top, right, bottom], and the faces: [x, y] of the noses.
async function drawnIn(how, count, onPicture) {
  const page = await pretendBodyTv(folder)
  const drawn = []
  const remember = element => {
    element.context = new Proxy({ canvas: element, font: '' }, {
      get: (own, name) => own[name] ?? ((...args) => {
        if (name === 'fillText') element.text = args[0]
        if (name === 'measureText') return { width: args[0].length * parseFloat(/([\d.]+)px/.exec(own.font)?.[1] ?? 10) * 0.55 }
        if (name === 'drawImage' && args.length === 5) {
          const [picture, x, y, wide, high] = args
          if (wide === 50 && high === 50) drawn.push(['badge', x, y, x + 50, y + 50])
          // The letters themselves are not as high as their picture.
          else if (/!$/.test(picture?.text ?? '')) drawn.push([picture.text, x + wide * 0.08, y + high * 0.27, x + wide * 0.92, y + high * 0.73])
        }
        return { addColorStop() {} }
      }),
      set(own, name, value) { own[name] = value; return true },
    })
    return element
  }
  const { createElement } = page.window.document
  page.window.document.createElement = tag => remember(createElement(tag))
  page.panel.mount(page.root, { ...page.ctx, el: (...args) => remember(page.ctx.el(...args)), canvas: () => remember(createElement('canvas')).context })
  page.panel.update({ step: 'play', slots: [0, 1], people: count, sit: true, camera: true, turning: false, score: null })
  page.panel.scene({})
  play({ ...how, onStep(round, world) {
    if (round.phase === HOME || world.clock < 1 || world.step % 3) return
    const numbers = frame(world)
    page.panel.frame(numbers)
    drawn.length = 0
    page.panel.draw(numbers, numbers, 1, numbers)
    const faces = world.crowd.people.filter(({ points }) => points?.[NOSE] && points[1] && points[2]).map(({ points }) => {
      const y = (points[1][1] + points[2][1]) / 2
      return [480 + (points[NOSE][0] - 480) * 0.86, 532 - (532 - Math.max(y - 110, Math.min(y - 46, points[NOSE][1]))) * 0.86]
    })
    onPicture(drawn, faces, world)
  } })
}
const isOver = ([, left, top, right, bottom], [x, y]) => left < x + 34 && right > x - 34 && top < y + 32 && bottom > y - 26

test('no badge is ever over the score, the small mirror and its line, or a face', async () => {
  for (const [name, count, how] of [
    ['one', 1, {}], ['one at the left', 1, { side: -1.4 }], ['one at the right', 1, { side: 1.4 }], ['two', 2, {}], ['two, closer', 2, { side: 0.25 }],
    ['two before an upright phone', 2, { side: 0.1, wide: 56, torso: 15 }], ['two close together there', 2, { side: 0.2, wide: 56, torso: 17 }], ['two who play there', 2, { plays: true, wide: 56, torso: 15 }],
  ]) {
    let [badges, wrong] = [0, 0]
    const { side = 0, plays = false, ...more } = how
    const people = Array.from({ length: count }, () => (plays ? player({ slow: 1_500 }) : ({ i }) => ({ side: count === 2 ? side * (i ? -1 : 1) : side })))
    await drawnIn({ people, ...more }, count, (drawn, faces) => {
      for (const one of drawn.filter(([what]) => what === 'badge')) {
        const [, x, y] = one
        badges += 1
        assert.ok(!(x < 198 && y < (count === 2 ? 136 : 104)), `${name}, over the score: ${x} ${y}`)
        assert.ok(!(x + 50 > 790 && y < 160), `${name}, over the small mirror: ${x} ${y}`)
        if (faces.some(face => isOver(one, face))) wrong += 1
      }
    })
    assert.ok(badges > 100, `${name}: ${badges}`)
    assert.equal(wrong, 0, `${name}: ${wrong} of ${badges} over a face`)
  }
})

test('no title is ever over a face, also of somebody who walks', async () => {
  for (const [name, count, how] of [
    ['one', 1, {}], ['one who steps nearer', 1, { alter: (more, { ms }) => larger(more, walks(ms)), torso: 16 }],
    ['one who walks to and fro', 1, { walk: 1.6 }], ['two', 2, {}], ['two who walk', 2, { walk: 0.5 }],
  ]) {
    let [titles, wrong] = [0, []]
    const { walk = 0, ...more } = how
    const people = Array.from({ length: count }, () => { const plays = player(); return now => { const it = plays(now); return walk ? { ...it, side: (it.side ?? 0) + Math.sin(now.ms / 900) * walk, left: null, right: null, elbows: [], legs: [] } : it } })
    await drawnIn({ people, ...more }, count, (drawn, faces, world) => {
      for (const one of drawn.filter(([what]) => what !== 'badge')) {
        titles += 1
        if (faces.some(face => isOver(one, face))) wrong.push(`${one[0]} at ${Math.round(world.round.at)}`)
        assert.ok(one[2] > 45, 'and never over the bar with the time')
      }
    })
    assert.ok(titles > 30, `${name}: ${titles}`)
    assert.deepEqual([wrong.length, wrong.slice(0, 3)], [0, []], name)
  }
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
