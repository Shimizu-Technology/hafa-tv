// Dance Along on the test bench: whoever dances gets stars however late the pictures are, whoever doesn't gets none, and
// nobody loses anything by a picture that never came.

import assert from 'node:assert/strict'
import test from 'node:test'
import { LEFT_ELBOW, LEFT_HAND } from '../../body/body.mjs'
import { MAX_FRAME_BYTES } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { DANCERS, LAZY, WRISTS, onlyOne, play } from './bench.test.mjs'
import { dancer } from './bot.test.mjs'
import { FIRST_POSE, MOVES, SONGS } from './moves.mjs'
import { ALMOST, OWN, WOW, frame, lengthOf } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const good = DANCERS['dances well']

test('standing or sitting still earns nothing, and neither do arms that are only held up', () => {
  for (const { name: song } of SONGS) for (const name of ['stands still', 'sits still', 'arms up all the time', 'arms out all the time']) {
    for (const look of [{ times: 1 }, { times: 2, fps: 10, age: 300 }]) assert.equal(play({ song, a: LAZY[name], ...look }).score, 0, `${name}, ${song}`)
  }
})

test('waving all the time earns a little, and dancing a lot more', () => {
  for (const { name: song } of SONGS) {
    const small = play({ song, a: DANCERS['a child of five'], times: 1 }).full
    assert.ok(small >= { island: 71, disco: 92, party: 85 }[song], `${song}: a child of five fills ${small} %`)
    for (const name of ['waves one hand', 'waves both, quickly', 'flails, one after the other', 'hops about, arms hanging']) {
      const { full, score } = play({ song, a: LAZY[name], times: 1 })
      assert.ok(score > 0 && full <= 25 && full * 3 < small, `${song}, ${name}: ${full} %`)
    }
  }
})

test('one movement for the whole song is not dancing along, however well it fits a move now and then', () => {
  for (const { name: song } of SONGS) {
    for (let id = 0; id < FIRST_POSE; id++) {
      const { full } = play({ song, a: onlyOne(id), times: 1 })
      assert.ok(full <= 35, `${song}, only "${MOVES[id][0]}": ${full} %`)
    }
    const { full } = play({ song, a: LAZY['flails up and down'], times: 1 })
    assert.ok(full <= 25, `${song}, flails: ${full} %`)
  }
})

test('one wrist that the camera gets wrong is nobody dancing', () => {
  for (const { name: song } of SONGS) for (const [name, make] of Object.entries(WRISTS)) {
    const { score } = play({ song, a: make(), times: 1 })
    assert.ok(score <= 1, `${song}, ${name}: ${score} stars`)
  }
})

test('whoever copies at half speed on a chair gets something for it, and kind words', () => {
  for (const { name: song } of SONGS) {
    const words = new Set()
    const { full } = play({ song, a: DANCERS['copies at half speed, on a chair'], times: 1, onStep: ({ players }) => words.add(players[0].said[1]) })
    assert.ok(full >= 25 && full <= 50, `${song}: ${full} %`)
    assert.ok(words.has(ALMOST))
  }
})

// Six pictures a second that tremble twice as much, each a quarter to half a second old: about the worst there is.
const SELDOM = [1, 2, 3].map(seed => ({ seed, fps: 6, times: 2, age: (_, random) => 250 + random() * 250 }))

test('nobody who copies as well as they can waits long for a kind word, however slow, and with one arm too', () => {
  for (const { name: song } of SONGS) for (const [arms, least] of [['', 40], [' with one arm', 28]]) {
    const { quiet, full } = play({ song, a: DANCERS[`copies at half speed${arms}, on a chair`] })
    assert.ok(quiet < 14 && full >= least, `${song}${arms}: ${quiet.toFixed(0)} s without one, ${full} %`)
  }
})

test('with six pictures a second a wrong wrist earns next to nothing, one movement not much, and a child as much as ever', () => {
  for (const { name: song } of SONGS) {
    const most = make => Math.max(...SELDOM.map(look => play({ song, a: make(), ...look }).score))
    for (const [name, make] of Object.entries(WRISTS)) assert.ok(most(make) <= 2, `${song}, ${name}: ${most(make)} stars`)
    const mean = make => SELDOM.reduce((sum, look) => sum + play({ song, a: make(), ...look }).full, 0) / SELDOM.length
    const others = { 'flails up and down': () => LAZY['flails up and down'], swimming: () => onlyOne(MOVES.findIndex(([name]) => name === 'Swim')) }
    for (const [name, make] of Object.entries(others)) assert.ok(mean(make) < 45, `${song}, ${name}: ${mean(make).toFixed(0)} %`)
    assert.ok(mean(() => DANCERS['a child of five']) >= 65 && mean(() => DANCERS['on a chair, small movements']) >= 90, song)
  }
})

test('good dancing is good with pictures that come late, seldom, trembling or in the wrong order', () => {
  const looks = {
    'at once': { age: 33 }, 'half a second late': { age: 500 }, 'six a second': { fps: 6, age: 300 }, trembling: { times: 2, fps: 15 },
    'overtaking each other': { fps: 15, age: (_, random) => 100 + random() * 400 },
    'small in the picture': { torso: 12, times: 1 },
  }
  for (const [name, look] of Object.entries(looks)) {
    const { full, wows, plan } = play({ song: 'disco', a: DANCERS['follows by eye, 350 ms behind'], ...look })
    assert.ok(full >= 90 && wows >= plan.length * 0.6, `${name}: ${full} %, ${wows} times wow`)
  }
})

test('it finds how far somebody is behind, and keeps it', () => {
  for (const late of [0, 200, 450]) {
    const { round } = play({ song: 'party', a: dancer(0, 1, { late }) })
    const { fits, grades } = round.players[0]
    assert.ok(Math.abs(fits.indexOf(Math.max(...fits)) * 50 - late) <= 50, `${late} ms behind`)
    assert.ok(grades.every(grade => grade === WOW), `${late} ms behind: ${grades}`)
  }
})

test('on a chair, with small movements, hands above the picture, or a child: there are stars for everybody', () => {
  for (const { name: song } of SONGS) assert.ok(play({ song, a: DANCERS['on a chair, small movements'], times: 1 }).full >= 75, song)
  const hidden = play({ a: good, hides: ms => (ms % 4000 < 2500 ? [LEFT_HAND, LEFT_HAND + 1] : []) })
  assert.ok(hidden.full >= 80, `${hidden.full} % without hands`)
  const noArms = play({ a: good, hides: () => [LEFT_HAND, LEFT_ELBOW] })
  assert.ok(noArms.full >= 60, `${noArms.full} % with one arm`)
})

test('a move without pictures says nothing, takes nothing away, and the next one counts again', () => {
  // The camera says nothing for 1 s in every 5 s: too short for the round to stand still.
  const gaps = play({ a: now => (now.ms % 5000 < 1000 ? undefined : good(now)) })
  assert.ok(gaps.full >= 80, `${gaps.full} %`)
  // Away for ten seconds: everything stands still, and goes on where it was.
  let stood = 0
  const away = play({ a: now => (now.ms > 20_000 && now.ms < 30_000 ? null : good(now)), onStep: (_, world) => { stood += Number(world.still) } })
  assert.ok(stood > 200)
  assert.ok(away.full >= 90, `${away.full} % after a walk`)
})

test('two people: each their own stars, one meter, and whoever leaves in the middle takes nothing along', () => {
  const both = play({ people: 2, a: dancer(0, 2), b: dancer(1, 2, { late: 300, sits: true }) })
  assert.ok(both.full === 100 && Math.min(...both.each) > 25, JSON.stringify(both.each))
  const lazy = play({ people: 2, a: dancer(0, 2), b: () => ({}) })
  assert.equal(lazy.each[1], 0)
  assert.ok(lazy.full > 45 && lazy.full < 75, `${lazy.full} % when one of them only stands there`)
  const left = play({ people: 2, a: dancer(0, 2), b: now => (now.ms > 30_000 ? null : dancer(1, 2)(now)) })
  assert.equal(left.full, 100)
  assert.ok(left.each[1] > 5 && left.each[1] < left.each[0])
})

test('two who do it turned towards each other are looked at in a mirror', () => {
  const plan = play({ people: 2, song: 'disco', a: dancer(0, 2), b: dancer(1, 2) })
  assert.ok(plan.round.players[1].grades.every(grade => grade === WOW), String(plan.round.players[1].grades))
  // The second one does what the first one does. Only where it's turned around that's wrong.
  const same = play({ people: 2, song: 'disco', a: dancer(0, 2), b: now => {
    const { left, right, ...how } = dancer(0, 2)(now)
    return left ? { ...how, left: [left[0] + 420, left[1]], right: [right[0] + 420, right[1]] } : how
  } })
  same.plan.forEach(({ apart, id }, n) => { if (!apart && id < 16) assert.equal(same.round.players[1].grades[n], WOW) })
  assert.ok(same.plan.some(({ apart }, n) => apart && same.round.players[1].grades[n] < WOW))
})

test('the meter and the stars never go back', () => {
  let before = [0, 0]
  const { round } = play({ people: 2, a: dancer(0, 2, { misses: 2 }), b: dancer(1, 2, { misses: 3, size: 0.5 }), onStep: round => {
    const now = [round.team, ...round.players.map(({ stars }) => stars)]
    now.forEach((value, i) => assert.ok(value >= (before[i] ?? 0)))
    before = now
  } })
  assert.equal(round.counted, round.plan.length)
})

test('their own dance has a word of its own, and the time at the top is the song\'s', () => {
  const words = new Set()
  play({ a: LAZY['flails up and down'], onStep: ({ players }) => words.add(players[0].said[1]) })
  assert.ok(words.has(OWN))
  let last
  play({ song: 'party', a: good, onStep: (_, world) => { last = frame(world) } })
  assert.ok(last[1][2] - last[1][0] < 5 && Math.abs(last[1][2] * 1000 / 30 - lengthOf(2)) < 40)
})

test('a whole game in the room, on the TV, for two in the quick song: every frame and every picture is small enough', async () => {
  const t = await startTable({ folder, players: 2, options: { people: 'two', song: 'party' } })
  const page = await pretendBodyTv(folder)
  page.paint(t)
  openCamera(t)
  let [bytes, draws] = [0, 0]
  const people = [0, 1].map(place => helloThen(dancer(place, 2)))
  const onStep = (numbers, tick, round) => {
    page.paint(t, numbers)
    bytes = Math.max(bytes, Buffer.byteLength(round.frame(tick - 1).json))
    draws = Math.max(draws, page.draws)
  }
  playBodyRound(t, { a: people[0], b: people[1], onStep })
  const { result } = playBodyRound(t, { a: people[0], b: people[1], onStep })
  assert.ok(result.full >= 95, JSON.stringify(result))
  assert.ok(bytes < MAX_FRAME_BYTES * 0.6, `${bytes} bytes`)
  assert.ok(draws > 100 && draws < 1500, `${draws} calls`)
  if (process.env.SONGS) console.log(`at most ${bytes} bytes and ${draws} drawing calls`)
  assert.ok(page.sounds.includes('gold'))
  playBody(t, { a: people[0], b: people[1] })
  assert.equal(t.room.getState().status, 'results')
  assert.match(t.room.getState().results?.moment?.title ?? 'Best', /Best/)
})
