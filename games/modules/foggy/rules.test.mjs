// Foggy Photo with made-up photos and made-up people: who plays gets the stars, who doesn't gets none, and nothing a camera
// or a line does decides for them. Most of it is whole rounds on the bench, a few are single pictures.

import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { jointsOf } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { LAZY, PHOTOS, guesser, mean, play, player } from './bench.test.mjs'
import { CELLS, COLUMNS, HIGH, ROWS, WIDE, bitsOf, fogUp, handOf, newGlass, onGlass, shareOf, shouldersOf, torsoOf, wipe } from './glass.mjs'
import { ASKS, HOLD_MS, MOST_MS, PART_MS, ROW_MS, SHOWS, WIPES, beginPhoto, playPhoto, showPhoto, starsFor, tv } from './rules.mjs'

const SEEDS = [1, 2, 3, 4]
const rounds = how => SEEDS.map(seed => play({ seed, times: 1, ...how(seed) }))
const starsOf = list => mean(list.map(({ result }) => result.score))
const knownOf = list => mean(list.map(({ result }) => result.known))
const wrongOf = list => list.flatMap(({ parts }) => parts).filter(({ answer, right }) => answer >= 0 && answer !== right).length

// ---------------------------------------------------------------- one picture at a time

// Pictures of one or two people for one photo, exactly when a test wants them. `right`: where the right name hangs.
function table({ people = 1, right = 1 } = {}) {
  const round = beginPhoto({ people, random: mulberry32(1), right })
  const place = (how, i, seenAt) => {
    if (!how) return { here: false, points: null, joints: null, seenAt, side: 0, lean: 0 }
    const points = jointsOf(how, CENTRES[people][i])
    const joints = points.map(at => at && [Math.round((people === 1 ? 50 : 25 + i * 50) + (at[0] - CENTRES[people][i]) / 8), Math.round(32 + (at[1] - 205) / 6)])
    return { here: true, points, joints, seenAt, side: Math.round((how.side ?? 0) * 100), lean: Math.round((how.lean ?? 0) * 100) }
  }
  let at = 0
  // For `ms` they all do what `hows` says. A real picture is never twice the same: here a foot moves.
  function go(ms, ...hows) {
    for (const end = at + ms; at < end;) {
      at += STEP_MS
      const places = hows.map((how, i) => {
        const now = place(typeof how === 'function' ? how(at) : how, i, at - 100)
        if (now.joints) now.joints[11] = [40, Math.round(at / STEP_MS) % 9]
        return now
      })
      playPhoto(round, places, { at, random: () => 0.5 })
    }
    return round
  }
  // Somebody stands there until the names hang.
  function asked(how = {}) {
    while (round.phase === WIPES) go(STEP_MS, ...Array(people).fill(how))
    go(300, ...Array(people).fill(how))
    return round
  }
  return { round, go, asked }
}
const LEFT = { lean: -0.9 }
const RIGHT = { lean: 0.9 }

test('an answer is held for a second, and one sees it fill up', () => {
  const { round, go, asked } = table()
  asked()
  go(HOLD_MS / 2 + 300, RIGHT)
  assert.equal(round.phase, ASKS)
  const [half] = [showPhoto(round)[5]]
  assert.ok(half >= 30 && half <= 70, `${half} %`)
  go(HOLD_MS / 2 + 200, RIGHT)
  assert.deepEqual([round.phase, round.answer], [SHOWS, 1])
})

test('whoever lets go or changes their mind before that has said nothing', () => {
  const { round, go, asked } = table()
  asked()
  go(1_000, LEFT)
  assert.ok(round.meter < -400, `${round.meter}`)
  go(900, {})
  assert.equal(round.meter, 0)
  go(1_000, LEFT)
  go(1_100, RIGHT)
  assert.equal(round.phase, ASKS, 'whoever was over on the other side a moment ago may only be swaying')
  go(1_700, RIGHT)
  assert.equal(round.answer, 1)
})

test('a step, a lean or an arm that points, to either side, and across the chest for somebody with one arm', () => {
  const ways = {
    step: way => ({ side: way * 0.7 }), lean: way => ({ lean: way * 0.8 }),
    point: way => (way < 0 ? { left: [480 - 165, 205] } : { right: [480 + 165, 205] }),
    across: way => (way < 0 ? { right: [480 - 80, 200], elbows: [undefined, [505, 255]] } : { left: [480 + 80, 200], elbows: [[455, 255]] }),
  }
  for (const [name, how] of Object.entries(ways)) for (const way of [-1, 1]) {
    const { round, go, asked } = table()
    asked()
    go(HOLD_MS + (name === 'step' || name === 'lean' ? 500 : 1_100), how(way)) // A hand also has to be still first.
    assert.deepEqual([round.phase, round.answer], [SHOWS, way > 0 ? 1 : 0], `${name} ${way}`)
  }
})

test('one wild wrist decides nothing, not for a picture nor for half a second', () => {
  for (const ms of [40, 200, 500]) {
    const { round, go, asked } = table()
    asked()
    for (let n = 0; n < 5; n++) {
      go(ms, { right: [480 + 170, 205] })
      go(ms, {})
    }
    assert.equal(round.phase, ASKS, `${ms} ms`)
  }
})

test('whoever knew it before the names hung there answers at once, and whoever has leant since the photo came does not', () => {
  const early = table()
  early.go(1_500, {})
  while (early.round.phase === WIPES) early.go(STEP_MS, RIGHT)
  early.go(HOLD_MS + 300, RIGHT)
  assert.equal(early.round.answer, 1)
  const always = table()
  always.go(9_000, RIGHT)
  assert.equal(always.round.phase, ASKS)
  assert.equal(always.round.meter, 0)
})

test('where somebody stands or how they sit is no answer', () => {
  const { round, go, asked } = table()
  asked({ side: 0.3, lean: 0.15 })
  go(5_000, { side: 0.38, lean: 0.2 })
  assert.equal(round.meter, 0)
})

test('two of them: together in one second, one alone in two, against each other not at all', () => {
  const answerMs = (a, b) => {
    const { round, go, asked } = table({ people: 2 })
    asked()
    const from = round.at
    for (let ms = 0; ms < 4_000 && round.phase === ASKS; ms += STEP_MS) go(STEP_MS, a, b)
    return round.phase === SHOWS ? round.at - from : null
  }
  const [both, one, against] = [answerMs(RIGHT, RIGHT), answerMs(RIGHT, {}), answerMs(RIGHT, LEFT)]
  assert.ok(both > 900 && both < 1_500, `${both}`)
  assert.ok(one > 1_900 && one < 2_600, `${one}`)
  assert.equal(against, null)
  const alone = answerMs(RIGHT, null)
  assert.ok(alone > 900 && alone < 1_500, `${alone}: nobody waits for one who isn't there`)
})

test('whoever is left alone points to either name, with either hand, from where they stand, and has the whole window', () => {
  for (const i of [0, 1]) for (const way of [-1, 1]) for (const across of [false, true]) {
    const centre = CENTRES[2][i]
    const both = how => (i === 0 ? [how, null] : [null, how])
    const { round, go } = table({ people: 2, right: way > 0 ? 1 : 0 })
    go(1_000, {}, {})
    while (round.phase === WIPES) go(STEP_MS, ...both({}))
    go(300, ...both({}))
    assert.ok(round.each[i].hasAll)
    const out = across ? 80 : 165
    const hand = [centre + way * out, 200]
    const side = across ? -way : way // Over their own chest it's the hand of the other side.
    go(HOLD_MS + 1_400, ...both({
      [side < 0 ? 'left' : 'right']: hand,
      ...(across ? { elbows: side < 0 ? [[centre - 25, 255]] : [undefined, [centre + 25, 255]] } : {}),
    }))
    assert.deepEqual([round.phase, round.answer], [SHOWS, way > 0 ? 1 : 0], `place ${i}, ${way}, ${across ? 'across' : 'out'}`)
  }
})

test('next to somebody else an arm that points inwards says nothing, for it may only reach over', () => {
  const { round, go, asked } = table({ people: 2 })
  asked()
  go(3_000, { right: [270 + 165, 200] }, {})
  assert.equal(round.meter, 0)
})

test('two of them, and one has only one arm free: over their own chest it points outwards too, and inwards it says nothing', () => {
  for (const i of [0, 1]) for (const way of [-1, 1]) {
    const centre = CENTRES[2][i]
    const { round, go, asked } = table({ people: 2 })
    asked()
    // To the right with the left hand, and the other way round.
    const how = way > 0 ? { left: [centre + 80, 200], elbows: [[centre - 25, 255]] } : { right: [centre - 80, 200], elbows: [undefined, [centre + 25, 255]] }
    go(HOLD_MS * 2 + 1_400, ...(i === 0 ? [how, {}] : [{}, how]))
    if (way === i * 2 - 1) assert.deepEqual([round.phase, round.answer], [SHOWS, i], `place ${i}, outwards`)
    else assert.deepEqual([round.phase, round.meter], [ASKS, 0], `place ${i}, inwards`)
  }
})

test('the less is wiped the more it is worth, and who has seen nothing gets one', () => {
  assert.deepEqual([0, 0.19, 0.25, 0.45, 0.5, 0.7, 0.9].map(starsFor), [1, 1, 5, 5, 4, 3, 2])
})

test('what the TV says a photo is worth is what an answer gets: five while the names are not there yet, and one for who has seen nothing', () => {
  const round = beginPhoto({ people: 1, random: () => 0.5 })
  const worth = phase => showPhoto(Object.assign(round, { phase }))[3]
  assert.deepEqual([worth(WIPES), worth(ASKS)], [5, starsFor(0)])
})

// ---------------------------------------------------------------- the glass

const reach = (how, centre, people, i) => {
  const points = jointsOf(how, centre)
  const torso = torsoOf(points)
  return [0, 1].map(side => onGlass(handOf(points, side, torso), { shoulders: shouldersOf(points), torso, centre: CENTRES[people][i], people, i }))
}
// Two joints of arm: 0.9 of a trunk from the shoulder, less than anybody has.
const arm = (centre, way, x, y) => [centre + way * 46 + way * x * 112, 205 + y * 112]

test('every corner is in reach of an arm that is not even stretched, sitting too, and of two together', () => {
  for (const sits of [false, true]) {
    const corners = { up: arm(480, 1, 0.75, -0.66), low: arm(480, 1, 0.75, 0.66) }
    for (const [name, right] of Object.entries(corners)) {
      const [, at] = reach({ sits, right }, 480, 1, 0)
      assert.ok(at[0] >= WIDE - 40, `${name}: ${at}`)
      assert.ok(name === 'up' ? at[1] <= 95 : at[1] >= HIGH - 60, `${name}: ${at}`)
    }
  }
  const tall = reach({ right: [480 + 60, 205 - 110] }, 480, 1, 0)[1]
  assert.ok(tall[1] <= 40, `the top edge: ${tall}`)
  const [a] = reach({ left: arm(270, -1, 0.7, 0) }, 270, 2, 0)
  const [, b] = reach({ right: arm(270, 1, 0.95, 0) }, 270, 2, 0)
  assert.ok(a[0] <= 40 && b[0] >= 280, `${a} ${b}`)
})

test('two of them each have their own half, and never wipe the other one\'s', () => {
  for (const [i, centre] of [[0, 270], [1, 690]]) {
    const xs = [-300, 300].flatMap(by => reach({ left: [centre + by, 200], right: [centre + by, 200], elbows: [[centre + by * 0.6, 200], [centre + by * 0.6, 200]] }, centre, 2, i)).map(([x]) => x)
    assert.ok(Math.min(...xs) >= (i === 0 ? 0 : 285) && Math.max(...xs) <= (i === 0 ? 315 : 600), xs.join())
  }
})

test('a hand that is lost or leaps away wipes where the elbow says', () => {
  const points = jointsOf({ right: [600, 150] }, 480)
  const real = handOf(points, 1, 125)
  const lost = points.with(6, null)
  const wild = points.with(6, [900, 20])
  for (const one of [lost, wild]) {
    const at = handOf(one, 1, 125)
    assert.ok(Math.hypot(at[0] - real[0], at[1] - real[1]) < 45, `${at} instead of ${real}`)
  }
  assert.equal(handOf(lost.with(4, null), 1, 125), null)
})

test('a cloth leaves a soft track without holes, and the fog creeps back from its edges, later and slowly', () => {
  const glass = newGlass()
  wipe(glass, [100, 200], [500, 200], 30, 1_000)
  const row = Math.floor(200 / 20)
  for (let column = 5; column < 25; column++) assert.ok(glass.clear[row * COLUMNS + column] > 0)
  const share = shareOf(glass)
  const clear = () => glass.clear.filter(Boolean).length
  const before = clear()
  fogUp(glass, 3_000, mulberry32(1))
  assert.equal(clear(), before, 'not at once')
  for (let at = 4_400; at < 8_000; at += 320) fogUp(glass, at, mulberry32(at))
  assert.ok(clear() < before && clear() > before * 0.2, `${before} to ${clear()}`)
  assert.equal(shareOf(glass), share, 'what has been seen has been seen')
})

test('the bits say exactly which cells are clear', () => {
  const glass = newGlass()
  const random = mulberry32(3)
  for (let n = 0; n < CELLS; n++) glass.clear[n] = random() < 0.4 ? 1 : 0
  const bits = bitsOf(glass)
  assert.equal(bits.length, COLUMNS)
  for (let n = 0; n < CELLS; n++) assert.equal(Math.floor(bits[n % COLUMNS] / 2 ** Math.floor(n / COLUMNS)) % 2, glass.clear[n])
  assert.ok(Math.max(...bits) < 2 ** ROWS)
})

// ---------------------------------------------------------------- whole rounds with a camera that is late and trembles

test('whoever plays knows them, whatever their camera, their line, their size, their chair or their one arm', t => {
  const cases = {
    'as usual': {}, 'half a second late': { age: 500 }, 'pictures 100 to 400 ms late, all mixed up': { age: ms => 250 + 150 * Math.sin(ms * 7) },
    '6 pictures a second': { fps: 6 }, '10 a second, twice the trembling': { fps: 10, times: 2 }, 'a small child far away': { torso: 12 },
    'on a chair, no legs seen': { sits: [true] },
    'every third picture without the right hand': { hides: ms => (Math.floor(ms / 33) % 3 === 0 ? [6] : []) },
    'a nose that is never found': { hides: () => [0] },
  }
  for (const [name, how] of Object.entries(cases)) {
    const list = rounds(seed => ({ people: [player({ seed })], ...how }))
    t.diagnostic(`${name}: knew ${knownOf(list)} of 6, ${starsOf(list)} stars, ${Math.round(mean(list.map(({ ms }) => ms)) / 1000)} s`)
    assert.ok(knownOf(list) >= 5.5 && starsOf(list) >= 20, name)
    assert.ok(wrongOf(list) <= 1, `${name}: ${wrongOf(list)} answers nobody gave`)
  }
  for (const how of ['step', 'point']) {
    const list = rounds(seed => ({ people: [player({ seed, how })] }))
    t.diagnostic(`answers with a ${how}: knew ${knownOf(list)}, ${starsOf(list)} stars`)
    assert.ok(knownOf(list) >= 5.5 && wrongOf(list) === 0, how)
  }
  const one = rounds(seed => ({ people: [player({ seed, one: true, knows: [0.2, 0.35] })], hides: () => [3, 5] }))
  t.diagnostic(`with one arm: knew ${knownOf(one)}, ${starsOf(one)} stars`)
  assert.ok(knownOf(one) >= 5.5)
})

test('lazy ways: nobody gets even a quarter of what a player has', t => {
  const good = starsOf(rounds(seed => ({ people: [player({ seed })] })))
  t.diagnostic(`somebody who plays: ${good} stars`)
  for (const count of [1, 2]) for (const sits of [false, true]) {
    for (const [name, how] of [...Object.entries(LAZY), ['guesses without wiping', guesser]]) {
      const list = SEEDS.slice(0, 2).map(seed => play({ seed, times: 1, people: Array(count).fill(how), sits: Array(count).fill(sits) }))
      t.diagnostic(`${count === 2 ? 'two' : 'one'}, ${sits ? 'sitting' : 'standing'}, ${name}: ${starsOf(list)} stars`)
      assert.ok(starsOf(list) <= good / 4, `${count} ${sits} ${name}: ${starsOf(list)}`)
      assert.ok(list.every(({ result, parts }) => result.shown === 6 && parts.at(-1).part === null), 'every photo clears up, and all of them hang there at the end')
    }
  }
})

test('two of them, one on a chair, play it together', t => {
  const list = rounds(seed => ({ people: [player({ seed }), player({ seed: seed + 9 })], sits: [false, true] }))
  t.diagnostic(`two: knew ${knownOf(list)}, ${starsOf(list)} stars`)
  assert.ok(knownOf(list) >= 5.5 && starsOf(list) >= 16)
})

test('one of two walks away in the middle, or wanders in and out: the other one plays on, not worse', () => {
  const alone = rounds(seed => ({ people: [player({ seed }), () => null] }))
  const cases = { 'walks away': ({ ms }) => ms > 15_000, 'wanders in and out': ({ ms }) => ms % 4_000 > 2_000 }
  for (const [name, isGone] of Object.entries(cases)) {
    const list = rounds(seed => {
      const other = player({ seed: seed + 9 })
      return { people: [player({ seed }), now => (isGone(now) ? null : other(now))] }
    })
    assert.ok(knownOf(list) >= 5.5, `${name}: ${knownOf(list)}`)
    assert.ok(starsOf(list) >= 16, `${name}: ${starsOf(list)}`)
  }
  assert.ok(knownOf(alone) >= 5.5 && starsOf(alone) >= 20, 'alone from the start in a game for two')
})

test('a small child who does nothing beside somebody who plays costs time and not the answer', () => {
  const list = rounds(seed => ({ people: [player({ seed }), ({ ms }) => ({ sits: true, lean: Math.sin(ms / 700) * 0.2 })] }))
  assert.ok(knownOf(list) >= 5.5, `${knownOf(list)}`)
})

test('a child takes an adult\'s place in the middle: after a while away and at once, both can wipe to every edge', () => {
  for (const away of [2_000, 0]) {
    const torsos = []
    const play1 = player({ seed: 3 })
    const { result } = play({
      times: 1, seed: 3,
      people: [now => (now.ms > 12_000 && now.ms < 12_000 + away ? null : play1(now))],
      alter(more, { ms }) {
        if (ms < 12_000 + away || more[10] < 0) return
        for (let joint = 0; joint < 13; joint++) { // Half as large, and lower.
          const i = 10 + joint * 2
          if (more[i] >= 0) [more[i], more[i + 1]] = [Math.round(50 + (more[i] - 50) / 2), Math.round(60 + (more[i + 1] - 32) / 2)]
        }
      },
      onStep(round, world) { if (world.crowd.people[0].size) torsos.push([round.at, round.each[0].torso * 100 / world.crowd.people[0].size[0]]) },
    })
    const last = torsos.at(-1)[1]
    assert.ok(last < 1_250 && torsos[200][1] > 1_800, `${torsos[200][1]} to ${last}`)
    assert.ok(result.known >= 5, `${away}: ${result.known}`)
  }
})

// ---------------------------------------------------------------- time

test('nobody there: everything stands still, and it goes on with as much time as there was', () => {
  const one = player({ seed: 2 })
  const seen = []
  const { result } = play({
    seed: 2, people: [now => (now.ms > 8_000 && now.ms < 14_000 ? null : one(now))],
    onStep(round, world) { if (world.still) seen.push(round.at) },
  })
  assert.ok(seen.length > 60 && new Set(seen).size === 1, `${new Set(seen).size}`)
  assert.equal(result.known, 6)
})

test('however often and long everybody is away, a round ends in its time, with the photos there were', t => {
  const cases = {
    'away 20 of every 26 s': ms => ms % 26_000 > 6_000, 'away 24 of every 30 s': ms => ms % 30_000 > 6_000,
    'away 5 of every 10 s': ms => ms % 10_000 > 5_000, 'away for 30 s': ms => ms > 20_000 && ms < 50_000, 'away for good': ms => ms > 20_000,
  }
  for (const [name, isGone] of Object.entries(cases)) for (const news of [null, undefined]) {
    const one = player({ seed: 1 })
    const { ms, state, result, parts } = play({ times: 1, people: [now => (isGone(now.ms) ? news : one(now))] })
    t.diagnostic(`${name}${news === null ? '' : ', without a word from the phone'}: ${Math.round(ms / 1000)} s, ${result.shown} photos`)
    assert.ok(ms <= MOST_MS + ROW_MS + 100, `${name}: ${ms}`)
    assert.equal(state.step === 'rest' || state.step === 'camera', true)
    assert.ok(result.shown >= 2)
    if (!name.endsWith('good') && !name.endsWith('30 s')) assert.equal(parts.at(-1).part, null, 'the row at the end')
  }
})

test('a whole round is 90 s at most when nobody ever answers, and shorter for whoever does', () => {
  const never = play({ people: [LAZY['wipes and never answers']] })
  assert.ok(never.ms <= 6 * PART_MS + ROW_MS + 3_500 && never.parts.filter(({ judged }) => judged).length === 6, `${never.ms}`)
  assert.ok(play({ people: [player()] }).ms < 65_000)
})

test('an answer that is half full when the time is up may still be held', () => {
  const hold = ({ show, partMs }) => (show[0] === ASKS && partMs > 9_100 ? { lean: 0.9 } : {})
  const { parts } = play({ people: [hold] })
  assert.ok(parts.slice(0, 6).every(({ answer }) => answer === 1), JSON.stringify(parts.map(({ answer }) => answer)))
})

test('the first photo has 3, 2, 1 and the others follow at once, on one clock', () => {
  const clocks = []
  play({ people: [player()], onStep(round, world) { if (world.clock <= 0 || round.at - round.from <= 40) clocks.push([round.part, world.clock]) } })
  assert.ok(clocks.some(([part, clock]) => part === 0 && clock < -60))
  assert.ok(clocks.every(([part, clock]) => part === 0 || part === null || clock > 0))
})

// ---------------------------------------------------------------- what a frame and the line say

test('a frame says which name is right only after the answer, and never a name', () => {
  const names = new Set(PHOTOS.map(({ name }) => name))
  play({
    people: [player()],
    onStep(round) {
      const show = showPhoto(round)
      const text = JSON.stringify(show)
      assert.ok(show[0] === SHOWS ? show[7] === round.right : show[7] === -1, text)
      assert.ok(!/[a-z]/i.test(text))
    },
    onState: ({ foggy }) => assert.ok(!foggy.photo || names.has(foggy.photo.name)),
  })
  const [left, right] = [0, 1].map(side => showPhoto(beginPhoto({ people: 1, random: mulberry32(1), right: side })))
  assert.deepEqual(left, right, 'nobody can tell from the numbers')
})

test('the line at the end is friendly and true', () => {
  const lineOf = (...results) => tv({ step: 'rest', options: {}, people: 1, camera: 'p1', thumb: null, on: true, slot: 0, slots: null, round: 1, shown: true, breathMs: 0, results }, { seats: [] }).line
  const one = { score: 9, each: [3, 0], shown: 6, known: 3, quick: 0, camera: true, by: 'p1' }
  assert.equal(lineOf(one), '3 of 6 known!')
  assert.equal(lineOf({ ...one, known: 6 }), 'You knew every one!')
  assert.equal(lineOf(one, { ...one, score: 10 }), 'Your best one yet!')
  assert.equal(lineOf({ ...one, quick: 2 }), '2 through thick fog!')
  assert.equal(lineOf({ ...one, known: 0, score: 0 }), 'Those were tricky ones!')
  assert.equal(lineOf({ ...one, known: 0, shown: 0, score: 0 }), 'Come and wipe!')
})
