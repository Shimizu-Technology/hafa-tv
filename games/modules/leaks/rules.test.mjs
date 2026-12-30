import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND } from '../../body/body.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { LAZY, lazy, mean, play, player } from './bench.test.mjs'
import bot from './bot.test.mjs'
import { KINDS, NAMES, onto, pose } from './poses.mjs'
import { FINAL, HOME, OCTOPUS, OPEN, SAWFISH, SHUT, WARNS, WAVE, beginRound, playRound, showRound } from './rules.mjs'

const folder = new URL('.', import.meta.url)

// ---------------------------------------------------------------- one picture at a time, without a camera

// Places for `playRound`, exactly as a test wants them. looks: for each place its points from its centre, or null for nobody.
function table({ people = 1, seed = 1, little = false } = {}) {
  const round = beginRound({ people, little, random: mulberry32(seed) })
  const show = (at, ...looks) => playRound(round, Array.from({ length: people }, (_, i) => {
    const points = looks[i] ?? null
    if (!points) return { here: false, points: null, seenAt: -Infinity }
    return { here: true, points: points.map(p => p && [p[0] + CENTRES[people][i], p[1]]), seenAt: at - 150 }
  }), { at })
  // Goes on step by step for so long, everybody as `look` says.
  const go = (ms, look = () => pose()) => {
    for (const to = round.at + ms; round.at < to && round.home === null;) show(round.at + 1000 / 30, ...Array.from({ length: people }, (_, i) => look(i)))
  }
  const until = (is, look) => { for (let n = 0; !is(); n++) { assert.ok(n < 3_000, 'it never came'); go(1, look) } }
  const holds = i => {
    const { wave } = round.lanes[i]
    return wave ? onto(wave.kind, wave.way, wave.holes.map(({ x, y }) => [x - CENTRES[people][i], y])) : pose()
  }
  return { round, show, go, until, holds }
}
const waveOf = (round, i = 0) => round.lanes[i].wave

test('a hole is shut by holding it, not by touching it, and it takes as long as a crab needs', () => {
  const { round, go, until, holds } = table()
  until(() => waveOf(round)?.state === OPEN)
  const { need } = waveOf(round)
  go(need - 200, () => holds(0))
  assert.equal(waveOf(round).state, OPEN)
  const { done } = waveOf(round)
  go(600)
  assert.equal(round.lanes[0].points, 0)
  assert.ok(waveOf(round).done < done - 100, 'it comes undone when they let go')
  const from = round.at
  until(() => waveOf(round).state === SHUT, () => holds(0))
  assert.ok(round.at - from <= need)
  assert.equal(round.lanes[0].points, 1)
  assert.equal(round.things.length, 1)
})

test('holes of one group have to be held together: one after the other never shuts them', () => {
  const { round, go, until, holds } = table()
  until(() => waveOf(round)?.state === OPEN && waveOf(round).holes.length === 2, () => holds(0))
  const id = waveOf(round).id
  for (let n = 0; n < 6; n++) go(400, () => holds(0).map((at, joint) => ((n % 2 ? [LEFT_HAND, LEFT_ELBOW, LEFT_FOOT] : [RIGHT_HAND, RIGHT_ELBOW, RIGHT_FOOT]).includes(joint) ? pose()[joint] : at)))
  assert.equal(waveOf(round).id, id)
  assert.equal(waveOf(round).done, 0)
  go(waveOf(round).need + 100, () => holds(0))
  assert.equal(waveOf(round).state, SHUT)
})

test('a hand that is lost for 0.4 s still holds, and one that is seen somewhere else soon does not', () => {
  for (const [lost, away, still] of [[350, false, true], [600, false, false], [100, true, true], [350, true, false]]) {
    const { round, go, until, holds } = table()
    until(() => waveOf(round)?.state === OPEN)
    go(500, () => holds(0))
    const held = waveOf(round).holes[0].by
    assert.ok(held !== null)
    const without = () => holds(0).map((at, joint) => (joint === held || joint === held - 2 ? (away ? pose()[joint] : null) : at))
    go(lost, without)
    assert.equal(waveOf(round).holes[0].by !== null, still, `${lost} ${away}`)
  }
})

test('without a picture nothing is undone, and the water stands still', () => {
  const { round, go, show, until, holds } = table({ people: 2 })
  until(() => waveOf(round)?.state === OPEN && waveOf(round, 1)?.state === OPEN)
  go(700, holds)
  const { done } = waveOf(round, 1)
  for (let n = 0; n < 30; n++) show(round.at + 1000 / 30, holds(0), null)
  assert.ok(waveOf(round, 1).done >= done)
  assert.equal(round.water, 0)
})

test('water rises while a hole is open, goes down while all are shut, and in high water it takes longer', () => {
  const { round, go, until, holds } = table()
  until(() => waveOf(round)?.state === OPEN)
  go(3_000)
  const high = round.water
  assert.ok(high > 0.08)
  go(1_000, () => holds(0))
  assert.ok(round.water < high)
  const times = [0, 1].map(water => {
    const one = table()
    one.until(() => waveOf(one.round)?.state === OPEN)
    const from = one.round.at
    one.until(() => { one.round.water = water; return waveOf(one.round).state === SHUT }, () => one.holds(0))
    return one.round.at - from
  })
  assert.ok(times[1] > times[0] * 1.4 && times[1] < times[0] * 1.8, times.join())
})

test('who cannot reach one gets help after 6 s: that one gives nothing, and the others still count', () => {
  const { round, go, until, holds } = table()
  until(() => waveOf(round)?.state === OPEN && waveOf(round).holes.length === 2, () => holds(0))
  const before = round.lanes[0].points
  const oneHand = () => holds(0).map((at, joint) => ([RIGHT_HAND, RIGHT_ELBOW].includes(joint) ? pose()[joint] : at))
  go(5_800, oneHand)
  assert.ok(waveOf(round).holes.every(({ helped }) => !helped))
  until(() => waveOf(round).state === SHUT, oneHand)
  assert.equal(round.lanes[0].points, before + 1)
})

test('two together: some holes need both at the same time, each their own', () => {
  const { round, go, until, holds } = table({ people: 2 })
  until(() => waveOf(round)?.joint && waveOf(round, 1)?.joint && waveOf(round).state === OPEN && waveOf(round, 1).state === OPEN, holds)
  const need = waveOf(round).need
  go(need + 500, i => (i === 0 ? holds(0) : pose()))
  assert.equal(waveOf(round).state, OPEN, 'one alone is not enough')
  go(need + 200, holds)
  assert.deepEqual([waveOf(round).state, waveOf(round, 1).state], [SHUT, SHUT])
})

test('every hole is where the camera sees it, also with two people near it', () => {
  for (const [people, torso] of [[1, 21], [1, 27], [2, 21], [2, 25]]) {
    play({ people: Array.from({ length: people }, () => player()), torso, seed: 2, onStep: ({ lanes, at }) => lanes.forEach(({ wave }, i) => {
      if (!wave || at > 80_000) return
      const most = (people === 1 ? 50 : 25) * 1.33 * 125 / torso
      for (const { x } of wave.holes) assert.ok(Math.abs(x - CENTRES[people][i]) < (people === 1 || (x - CENTRES[2][i]) * (i * 2 - 1) > 0 ? most : 200), `${people} ${torso}: ${x}`)
    }) })
  }
})

test('one of two who leaves in the middle holds up nobody, and their holes are shut for them', () => {
  for (const from of [5_000, 32_000, 62_000]) {
    const second = player()
    const { result, round } = play({
      people: [player(), now => (now.ms > from ? null : second(now))], seed: 3,
      onStep: ({ at, lanes }) => { if (at > from + 2_500 && at < 80_000) assert.equal(lanes[1].wave, null) },
    })
    assert.ok(result.each[0] >= 34, `${from}: ${result.each}`)
    assert.ok(result.each[1] > 0 && result.each[1] < result.each[0])
    assert.equal(round.phase, HOME)
  }
})

test('one who does nothing holds the other one up for a moment only', t => {
  const { result } = play({ people: [player(), lazy('never moves')], seed: 3 })
  t.diagnostic(`${result.each[0]} beside somebody who never moves`)
  assert.ok(result.each[0] >= 30 && result.each[1] === 0, String(result.each))
})

test('and who comes back gets holes again', () => {
  const one = player()
  const { result } = play({ people: [player(), now => (now.ms > 10_000 && now.ms < 25_000 ? null : one(now))], seed: 4 })
  assert.ok(result.each[1] >= 24, String(result.each))
})

// ---------------------------------------------------------------- the round

test('a round: one hole, then two at once, three at the end, and something new in each chapter', () => {
  for (const seed of [1, 2, 3]) for (const [sits, people] of [[false, 1], [true, 1], [false, 2]]) {
    const waves = new Map()
    const phases = []
    const { round, world } = play({ people: Array.from({ length: people }, () => player()), sits: Array(people).fill(sits), seed, onStep: ({ lanes, phase, at }) => {
      if (phases.at(-1)?.[0] !== phase) phases.push([phase, at])
      lanes.forEach(({ wave }) => wave && waves.set(wave.id, { chapter: wave.chapter, kind: wave.kind, n: wave.holes.length, by: wave.by, warn: wave.opens }))
    } })
    assert.deepEqual(phases.map(([phase]) => phase), [1, 2, 3, 4, 5, 6])
    phases.slice(1).forEach(([, at], n) => assert.ok(at - phases[n][1] >= (n < 3 ? 15_000 : 3_000)))
    const all = [...waves.values()]
    const of = chapter => all.filter(wave => wave.chapter === chapter)
    assert.ok(all.slice(0, people * 3).every(({ n }) => n === 1))
    assert.ok(of(SAWFISH).every(({ n }) => n === 2))
    assert.ok(of(OCTOPUS).some(({ by }) => by === OCTOPUS))
    assert.ok([WAVE, FINAL].flatMap(of).every(({ n }) => n === 3))
    assert.ok(new Set(all.map(({ kind }) => kind)).size >= (sits ? 9 : 11))
    if (sits) assert.ok(all.every(({ kind }) => !KINDS[kind].legs))
    assert.ok(world.clock / 30 <= 90 && world.clock / 30 >= 80)
    assert.ok(round.lanes.every(({ hadFinal }) => hadFinal))
  }
})

test('nobody waits long: each of two has a new hole within 5 s of the last one', t => {
  let most = 0
  for (const seed of [1, 2, 3]) {
    const last = [0, 0]
    play({ people: [player(), player({ slow: 900, moves: 700 })], seed, onStep: ({ lanes, at, phase }) => lanes.forEach(({ wave }, i) => {
      if (wave && wave.state !== SHUT) last[i] = at
      else if (phase < HOME) most = Math.max(most, at - last[i])
    }) })
  }
  t.diagnostic(`at most ${Math.round(most)} ms without a hole`)
  assert.ok(most <= 2_500)
})

test('nobody is over: water up to the shoulders, and it still ends with the boat sailing home', () => {
  const { result, round } = play({ people: [lazy('never moves')] })
  assert.equal(result.wet, 100)
  assert.equal(result.score, 0)
  assert.equal(round.phase, HOME)
  assert.ok(round.things.length > 5, 'the crabs did it')
})

// ---------------------------------------------------------------- who gets how many

const SEEDS = [1, 2]
const scoreOf = (people, how = {}) => mean(SEEDS.map(seed => play({ people: people(), seed, times: 1, ...how }).result.score))
const GOOD = 40

test('somebody who plays gets nearly all: late, few, missing and trembling pictures, a small child, on a chair', t => {
  const cases = {
    'as usual': {}, 'on a chair': { sits: [true] }, 'pictures half a second late': { age: 500 }, '6 pictures a second': { fps: 6, age: 250 },
    'pictures 100 to 400 ms late, all mixed up': { age: ms => 250 + 150 * Math.sin(ms * 7) },
    'a small child far away, who trembles more': { torso: 12, times: 1.5, little: true },
    'hands that are missing in every third picture': { hides: ms => (Math.floor(ms / 100) % 3 === 0 ? [LEFT_HAND, RIGHT_HAND] : []) },
  }
  for (const [name, how] of Object.entries(cases)) {
    const score = scoreOf(() => [player()], how)
    t.diagnostic(`${name}: ${score}`)
    assert.ok(score >= GOOD * 0.85, `${name}: ${score}`)
  }
  const slow = scoreOf(() => [player({ slow: 1_500, moves: 1_000 })])
  t.diagnostic(`somebody slow: ${slow}`)
  assert.ok(slow >= GOOD * 0.7, `slow: ${slow}`)
})

test('who does the same all the time gets well under half of it', t => {
  for (const [people, sits] of [[1, false], [1, true], [2, false], [2, true]]) {
    const good = scoreOf(() => Array.from({ length: people }, () => player()), { sits: Array(people).fill(sits) })
    for (const name of Object.keys(LAZY)) {
      const score = scoreOf(() => Array.from({ length: people }, () => lazy(name)), { sits: Array(people).fill(sits) })
      t.diagnostic(`${people} ${sits ? 'sit' : 'stand'}, ${name}: ${score} of ${good}`)
      assert.ok(score <= good * 0.42, `${people} ${sits}, ${name}: ${score} of ${good}`)
    }
  }
})

// ---------------------------------------------------------------- the frame, the TV and the room

test('a frame stays under 1 KiB and a picture under 1,500 calls, also in the fullest moment, and with little motion', async t => {
  for (const [people, still, a, b] of [['two', false, bot.person(0, 2), bot.person(1, 2)], ['two', false, lazy('never moves'), lazy('never moves')], ['one', true, bot.person(0, 1), null]]) {
    const table = await startTable({ folder, players: 2, options: { people } })
    const page = await pretendBodyTv(folder, { still })
    page.paint(table)
    openCamera(table)
    let [bytes, draws] = [0, 0]
    const count = people === 'two' ? 2 : 1
    const wrap = (one, i) => helloThen(now => one({ ...now, i, count, sits: false }))
    const how = { a: wrap(a, 0), b: b && wrap(b, 1), onStep: numbers => {
      page.paint(table, numbers)
      bytes = Math.max(bytes, Buffer.byteLength(JSON.stringify({ f: numbers })))
      draws = Math.max(draws, page.draws)
    } }
    playBodyRound(table, how)
    playBodyRound(table, how)
    t.diagnostic(`${people}: ${bytes} bytes, ${draws} calls`)
    assert.ok(bytes < 1_000, bytes)
    assert.ok(draws > 100 && draws < 1_500, draws)
  }
})

test('the TV hears of everything in the wall, also one that comes late', () => {
  const { round, go, holds } = table()
  go(50_000, () => holds(0))
  const there = new Map()
  for (let n = 0; n < round.things.length * 2 + 30; n++) {
    go(1, () => holds(0))
    const thing = showRound(round)[3]
    there.set(thing[0], thing.slice(2))
  }
  assert.ok(there.size >= round.things.length - 2)
  for (const [n, [x, y, thing]] of there) assert.deepEqual([x, y, thing], [round.things[n].x, round.things[n].y, round.things[n].thing])
})

test('a whole game in the room: rounds, a rest with a true line, results', async () => {
  const t = await startTable({ folder, players: 3, options: { people: 'two' } })
  openCamera(t)
  const lines = []
  playBody(t, { a: helloThen(bot.person(0, 2)), b: helloThen(bot.person(1, 2)), onStep: () => { const { line } = t.tv(); if (line) lines.push(line) } })
  assert.equal(t.room.getState().status, 'results')
  assert.ok(lines.length > 0 && lines.every(line => line.length <= 40))
})

test('names of kinds on the TV are in the order of the rules', async () => {
  const { readFileSync } = await import('node:fs')
  const list = JSON.parse(/var NAMES = (\[.*\])/.exec(readFileSync(new URL('screen.js', folder), 'utf8'))[1].replaceAll("'", '"'))
  assert.equal(list.length, NAMES.length)
  assert.deepEqual(list.map(Boolean), NAMES.map(name => KINDS[name].holes(1).length > 1))
  assert.equal(list[NAMES.indexOf('starfish')], 'Starfish!')
  assert.equal(list[NAMES.indexOf('robot')], 'Robot!')
})
