// What an independent look at Splat! found, each as a test: rounds full of pauses, wild joints, whoever comes back or
// changes places, chairs, and a TV that joins at the very end.

import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_ROUND_STEPS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { play, table } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { KINDS } from './patterns.mjs'
import { AWAY, DRY, LEFT, SPLAT, WAITS, showRound } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const clear = (burst, i = 0) => KINDS[burst.lanes[i].name].how(burst.lanes[i].way)

// ---------------------------------------------------------------- 1: the longest round

// Through the real runner, which throws when a round goes on for too long. gone(ms) is on the world's own clock.
async function longest(gone) {
  const room = await startTable({ folder, players: 1 })
  openCamera(room)
  const plays = bot.person(0, 1)
  playBodyRound(room, { a: helloThen(plays) })
  assert.equal(room.state().step, 'play')
  let [steps, photosFrom, photos] = [0, null, 0]
  const outcome = playBodyRound(room, {
    a: now => (gone(now.ms, now.show) ? null : plays(now)),
    onStep(numbers, tick) {
      steps = tick
      if (numbers[4]?.[0] === -2) { photosFrom ??= tick; photos = numbers[4][1] }
    },
  })
  assert.equal(room.state().step, 'rest', 'the round is over and the evening goes on')
  assert.equal(room.state().results.length, 1, 'and what they have counts')
  return { steps, outcome, photos, photosMs: photosFrom === null ? 0 : (steps - photosFrom) * 100 / 3 }
}

test('three absences of 21 s: photos for as long as there is time, and the round ends', async () => {
  const { steps, outcome, photos, photosMs } = await longest(ms => [20, 48, 76].some(from => ms >= from * 1000 && ms < (from + 21) * 1000))
  assert.ok(steps < MAX_ROUND_STEPS - 100, `${steps}`)
  assert.equal(outcome.why, 'done')
  assert.ok(photos >= 3 && photosMs >= photos * 1_100 + 1_500, `${photos} photos for ${photosMs} ms`)
})

test('whatever the pauses are, a round ends in time with a result', async t => {
  const ends = {}
  const cases = { 'gone for 24 s, there for 2 s, over and over': ms => ms > 6_000 && ms % 26_000 < 24_000, 'gone for 20 s, there for 9 s': ms => ms > 9_000 && ms % 29_000 < 20_000 }
  // The photos can begin at any moment before the end: all of them in steps of 1.5 s.
  for (let last = 0; last < 12; last++) cases[`gone twice, and then for ${8 + last * 1.5} s`] = ms => (ms > 10_000 && ms < 34_000) || (ms > 40_000 && ms < 64_000) || (ms > 100_000 && ms < 108_000 + last * 1_500)
  for (const [name, gone] of Object.entries(cases)) {
    const { steps, outcome, photos } = await longest(gone)
    assert.ok(steps < MAX_ROUND_STEPS - 100, `${name}: ${steps}`)
    assert.ok(outcome.result !== null, name)
    ends[`${outcome.why} ${photos}`] = (ends[`${outcome.why} ${photos}`] ?? 0) + 1
  }
  t.diagnostic(`how they ended, and with how many photos: ${JSON.stringify(ends)}`)
})

// ---------------------------------------------------------------- 2: pictures that aren't what they seem

// To the burst with the arms, where somebody stands well.
function atArms() {
  const here = table()
  const { round, show } = here
  while (round.burst?.lanes[0].name !== 'arms') show(round.at + 33, [round.at - 167, round.burst ? clear(round.burst) : {}])
  const { burst } = round
  const good = clear(burst)
  for (let at = round.at + 33; at < burst.zero - 200; at += 33) show(at, [at - 200, good])
  return { ...here, burst, good, lane: burst.lanes[0] }
}
const wild = hand => points => points.map((at, i) => (i === hand ? [i === 5 ? -112 : 112, 335] : at))

test('few pictures, a gap, and one wrist that leaps into a balloon: no paint', () => {
  for (const hand of [5, 6]) {
    const { round, show, burst, good, lane } = atArms()
    const { zero } = burst
    const before = round.each[0].splats
    show(zero + 220, [zero + 20, good, wild(hand)]) // The only picture around zero.
    for (let at = zero + 560; at <= zero + 1_200; at += 160) show(at, [at - 200, good])
    assert.equal(round.each[0].splats, before)
    assert.equal(lane.out, DRY)
  }
})

test('a hand that really is in the balloon is splatted: two pictures say so, or the elbow does', () => {
  const inTwo = atArms()
  let { zero } = inTwo.burst
  for (const taken of [-330, 20, 340]) inTwo.show(zero + taken + 200, [zero + taken, inTwo.good, wild(6)])
  assert.equal(inTwo.lane.out, SPLAT)
  const withElbow = atArms()
  ;({ zero } = withElbow.burst)
  withElbow.show(zero + 220, [zero + 20, withElbow.good, points => points.map((at, i) => (i === 4 ? [104, 300] : i === 6 ? [112, 345] : at))])
  withElbow.show(zero + 560, [zero + 360, withElbow.good])
  assert.equal(withElbow.lane.out, SPLAT)
})

test('the same picture sent twice is no second picture', () => {
  const { show, burst, good, lane } = atArms()
  const { zero } = burst
  show(zero + 220, [zero + 20, good, wild(6)])
  show(zero + 260, [zero + 60, good, wild(6)]) // The phone thinks now that the way takes 40 ms less.
  show(zero + 560, [zero + 360, good])
  assert.equal(lane.out, DRY)
})

test('a newer picture whose time was guessed a little earlier still counts', () => {
  const { show, burst, good, lane } = atArms()
  const { zero } = burst
  for (const taken of [-330, 20, 140]) show(zero + taken + 200, [zero + taken, good, wild(6)])
  assert.equal(lane.out, WAITS)
  show(zero + 380, [zero + 100, good])
  assert.equal(lane.out, DRY)
})

// ---------------------------------------------------------------- 3: back again, and the middle

test('whoever comes back shortly before zero has a full warning again, alone and beside somebody else', () => {
  for (const people of [1, 2]) for (const back of [2_000, 1_000, 300]) {
    const { round, show, until } = table({ people })
    const burst = until(back + 900)
    const old = burst.zero
    const last = people - 1
    const looks = (at, how) => Array.from({ length: people }, (_, i) => (i === last ? how : [at - 200, {}]))
    let at = round.at
    for (; at < old - back; at += 33) show(at, ...looks(at, null))
    const from = at
    show(at, ...looks(at, [at - 200, {}]))
    assert.ok(burst.zero - from >= 2_600, `${people}, ${back}: ${burst.zero - from} ms`)
    // Seen again for so short a time, nobody is painted.
    const { zero } = burst
    for (; at < zero - 1_000; at += 33) show(at, ...looks(at, [at - 200, {}]))
    for (; at < zero - 200; at += 33) show(at, ...looks(at, null))
    for (; at < burst.zero + 1_200 && burst.lanes[last].out === WAITS; at += 33) show(at, ...looks(at, [at - 200, {}]))
    assert.equal(burst.lanes[last].out, AWAY)
    assert.equal(round.each[last].splats, 0)
  }
})

test('somebody who comes and goes all the time does not stop the other one\'s balloons', () => {
  const { round, show } = table({ people: 2 })
  for (let at = 33; at < 60_000; at += 33) show(at, [at - 200, {}], at % 1_500 < 700 ? null : [at - 200, {}])
  assert.ok(round.n >= 7, `${round.n}`)
  assert.equal(round.each[1].splats, 0)
})

test('two of them: nobody is painted for standing close to the line between them', () => {
  // Large people fill their half: there the line is only 100 pixels away. x is where the shoulders are in the picture.
  for (const x of [45, 48, 51]) for (const i of [0, 1]) for (const torso of [21, 34, 42]) {
    const lanes = []
    const { round } = play({
      people: [0, 1].map(one => ({ lane }) => {
        if (lane && !lanes.includes(lane) && one === i) lanes.push(lane)
        return { sits: true, side: one === i ? (i ? -1 : 1) * (x - 25) * 1.33 / torso : 0 }
      }), sits: [true, true], torso, times: 0,
    })
    assert.equal(round.each[i].splats, 0, `${i} at ${x} %, torso ${torso}`)
    assert.ok(lanes.some(({ out }) => out === LEFT || out === DRY || out === AWAY))
  }
})

// ---------------------------------------------------------------- 4: chairs, and somebody else in their place

const legs = (thigh, leg) => points => points.map((at, i) => {
  if (i < 9) return at
  const side = i % 2 ? -1 : 1
  return [side * 34, 330 + 125 * (i < 11 ? thigh : leg)]
})

test('on a chair with knees and feet in the picture nobody has to step, duck or lift a foot', () => {
  const wrong = []
  for (const [thigh, leg] of [[0.2, 0.9], [0.35, 1.15], [0.45, 1.2], [0.42, 1.3], [0.6, 1.25], [0.48, 1.5]]) {
    const { round, show } = table({ seed: 4 })
    for (let at = 33; at < 80_000 && !round.photos; at += 33) {
      show(at, [at - 200, {}, legs(thigh, leg)])
      const name = round.burst?.lanes[0]?.name
      if (name && KINDS[name].legs) { wrong.push(`${thigh} ${leg}: ${name}`); break }
    }
  }
  assert.deepEqual(wrong, [])
})

test('whoever sat at the hello has patterns for a chair all round, also when the legs look long for a while', () => {
  const kinds = new Set()
  play({
    people: [() => ({ sits: true })],
    // Leaning forward makes the trunk short, and the legs look long next to it.
    alter(more, { ms }) { if (ms > 3_000) [58, 58, 72, 72].forEach((y, k) => { more[10 + (9 + k) * 2] = 45 + k % 2 * 10; more[11 + (9 + k) * 2] = y + 11 }) },
    onStep: ({ burst }) => burst?.lanes[0] && kinds.add(burst.lanes[0].name),
  })
  assert.deepEqual([...kinds].filter(name => KINDS[name].legs), [])
})

test('a child takes an adult\'s place: measured anew, after a while away and at once', () => {
  for (const [away, from] of [[2_000, 1_100], [300, 700]]) {
    const swap = 12_000
    let [seen, worst, splatted] = [0, 0, false]
    const { round } = play({
      people: [({ world }) => (world.step * 100 / 3 > swap && world.step * 100 / 3 < swap + away ? null : {})],
      torso: 28,
      alter(more, { world }) {
        if (world.step * 100 / 3 < swap + away || more[3] === 4) return
        // Half as tall, on the same floor: the shoulders 25 % of the picture further down.
        for (let joint = 0; joint < 13; joint++) {
          const [x, y] = [more[10 + joint * 2], more[11 + joint * 2]]
          if (x >= 0) { more[10 + joint * 2] = Math.round(50 + (x - 50) * 0.55); more[11 + joint * 2] = Math.round(57 + (y - 32) * 0.55) }
        }
      },
      onStep(round, world) {
        const ms = world.step * 100 / 3 - swap - away
        const { points } = world.crowd.people[0]
        if (ms < 0 || !points?.[1] || round.photos) return
        if (ms < 2_500 && round.each[0].splats > (round.before ??= round.each[0].splats)) splatted = true
        if (ms > from + 200 && ms < 6_000) { seen += 1; worst = Math.max(worst, Math.abs(points[1][1] + round.each[0].rise - 205)) }
      },
    })
    assert.ok(seen > 60 && worst < 25, `${away} ms away: ${Math.round(worst)} px off (${seen})`)
    assert.equal(splatted, false)
    assert.ok(round.photos)
  }
})

// ---------------------------------------------------------------- 5: a TV that joins at the very end

test('a TV that comes for the last picture of a round has every photo', async () => {
  for (const count of [1, 2]) {
    const room = await startTable({ folder, players: 2, options: { people: count === 2 ? 'two' : 'one' } })
    openCamera(room)
    const people = { a: helloThen(bot.person(0, count, { clumsy: 2 })), b: count === 2 ? helloThen(bot.person(1, 2, { sits: false, clumsy: 2 })) : null }
    playBodyRound(room, people)
    let [last, bytes] = [null, 0]
    playBodyRound(room, { ...people, onStep(numbers, tick, live) { last = numbers; if (numbers[4][0] === -2) bytes = Math.max(bytes, Buffer.byteLength(live.frame(tick).json)) } })
    assert.equal(last[4][0], -2)
    const page = await pretendBodyTv(folder)
    page.panel.update({ ...room.view().panel, step: 'play', people: count, slots: [0, 1], turning: false })
    page.texts.length = 0
    page.panel.scene({})
    page.panel.frame(last)
    const captions = page.texts.filter(text => ['Dry!', 'Splat!', 'On the head!', 'Got the star!', 'Work of art!'].includes(text))
    assert.equal(captions.length, last[4][1], 'one caption for each')
    assert.equal(last[4][1], 6)
    assert.ok(bytes < 1024, `${bytes}`)
  }
})

test('six photos full of paint, two people full of paint: the frame still fits', () => {
  const paint = Array.from({ length: 11 }, (_, part) => [part, 5])
  const { round } = table({ people: 2 })
  for (const one of round.each) Object.assign(one, { points: 20, run: 13, rise: -160, paint })
  const shot = { i: 1, said: 4, paint, points: Array(13).fill([392, 696]) }
  Object.assign(round, { at: 88_000, photos: { at: 78_000, ends: 90_000, list: Array(6).fill(shot) } })
  // The most the base ever puts around it: games/body/body.mjs, `frame`.
  const place = [1, 10, -100, 100, 99, 100, 11.99, 100.55, 100.55]
  const all = { r: 999_999, t: 4_500, f: [2, [2_700, 10, 2_700, 1], [place, place], [400, ...Array(52).fill(100)], showRound(round)] }
  const bytes = Buffer.byteLength(JSON.stringify(all))
  assert.ok(bytes <= 1024, `${bytes}`)
})

test('the finale: only balloons that count have an X', async () => {
  const page = await pretendBodyTv(folder)
  // Mounted once more with canvases that remember whether an X was drawn on them (its ink is 34 wide), and what goes on the TV.
  const shown = []
  const remember = (element, onDraw) => {
    element.context = new Proxy({ canvas: element }, {
      get: (own, name) => own[name] ?? ((...args) => { if (name === 'drawImage') onDraw?.(args[0]); return name === 'measureText' ? { width: 10 } : { addColorStop() {} } }),
      set(own, name, value) { own[name] = value; if (name === 'lineWidth' && value === 34) element.hasX = true; return true },
    })
    return element
  }
  const { createElement } = page.window.document
  page.window.document.createElement = tag => remember(createElement(tag))
  page.panel.mount(page.root, { ...page.ctx, el: (...args) => remember(page.ctx.el(...args)), canvas: () => remember(createElement('canvas'), picture => shown.push(picture)).context })
  for (const count of [1, 2]) {
    const { round, show } = table({ people: count })
    const looks = at => Array(count).fill([at - 200, {}])
    while (!(round.burst?.n === round.plan.length - 1 && round.at > round.burst.opened + 2_500)) show(round.at + 33, ...looks(round.at + 33))
    const place = [1, 0, 0, 0, 0, 0, 6, 50, 32]
    const numbers = [2, [Math.round(round.at * 0.03), 0, 2_700, 0], Array(count).fill(place), [], showRound(round)]
    page.panel.update({ step: 'play', slots: [0, 1], people: count, sit: true, camera: true, turning: false, score: null })
    page.panel.scene({})
    page.panel.frame(numbers)
    shown.length = 0
    page.panel.draw(numbers, numbers, 0.5, numbers)
    const real = round.burst.lanes.reduce((all, { balloons }) => all + balloons.length, 0)
    assert.equal(shown.filter(({ hasX }) => hasX).length, real, `${count}`)
    assert.ok(shown.length > real)
  }
})
