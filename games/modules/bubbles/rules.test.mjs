// Bubble Pop with made-up people: whole rounds on the test bench, and single moments with bubbles put where they're needed.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import bot from './bot.test.mjs'
import * as rules from './rules.mjs'

const { BUBBLE, GOLDEN, JELLY, TINGLE_MS } = rules
const folder = new URL('.', import.meta.url)
const stand = () => ({})
const two = { people: 'two' }

async function table(options = {}, players = 2) {
  const t = await startTable({ folder, players, options })
  openCamera(t)
  playBodyRound(t, { a: stand, b: stand })
  return t
}
const listsOf = (numbers, size) => Array.from({ length: numbers.length / size }, (_, i) => numbers.slice(i * size, (i + 1) * size))

// A round that has begun, with only these bubbles and no new ones. `go(how)` is one step with somebody who stands like that.
function moment(...bubbles) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = rules.start({ seats, options: { people: 'one' }, now: 0 })
  const world = rules.world({ ...state, step: 'play', camera: 'p1', on: true }, { seats, random: () => 0.5 })
  const camera = newCamera()
  const go = how => {
    rules.step(world, { p1: { more: camera(how), moreMs: 0, pressed: false } }, () => 0.5)
    return world.round
  }
  while (world.clock < 0) go({})
  world.round.nextAt = Infinity
  const put = (...more) => {
    world.round.bubbles = more.map(([kind, x, y, r = 40], n) => ({ n: 100 + world.step + n, kind, x, y, r, speed: 0, sways: 0, from: 0 }))
  }
  put(...bubbles)
  return { go, put, round: world.round }
}

// Enough of a world for `frame`.
const worldOf = round => ({ kind: 'play', clock: 1, still: false, round, crowd: { by: 'thumb', people: [], shaky: 0 } })

// ---------------------------------------------------------------- what pops

test('hands pop them, and so do a foot and a head', () => {
  for (const [what, x, y, how] of [
    ['the left hand', 300, 200, { left: [310, 190] }], ['the right hand', 660, 200, { right: [650, 190] }],
    ['a foot', 380, 500, { side: -0.2 }], ['the head', 480 + 95, 143, { lean: 0.6 }],
  ]) {
    const { go, round } = moment([BUBBLE, x, y])
    go({})
    assert.deepEqual(round.each, [0, 0], `${what}: not yet`)
    for (let n = 0; n < 3; n++) go(how)
    assert.deepEqual(round.each, [1, 0], what)
    assert.equal(round.bubbles.length, 0)
  }
})

test('a quick hand pops what it swept through on its way', () => {
  const { go, round } = moment([BUBBLE, 680, 200])
  go({ right: [680, 340] })
  assert.equal(round.each[0], 0)
  go({ right: [680, 60] })
  assert.equal(round.each[0], 1)
})

test('a golden one counts three', () => {
  const { go, round } = moment([GOLDEN, 660, 200])
  go({ right: [660, 200] })
  assert.deepEqual([round.each, round.golden], [[3, 0], 1])
})

test('a jellyfish only tingles: that hand pops nothing for 1.5 s, and the other one does', () => {
  const { go, put, round } = moment([JELLY, 660, 200])
  const reach = { left: [300, 200], right: [660, 200] }
  go(reach)
  assert.deepEqual([round.each[0], round.bubbles.length], [0, 1], 'it swims on')
  assert.deepEqual(rules.frame(worldOf(round))[4][1], [0, 1])
  put([BUBBLE, 660, 200], [BUBBLE, 300, 200])
  go(reach)
  assert.equal(round.each[0], 1, 'only the left one')
  const steps = Math.round(TINGLE_MS / 1000 * 30)
  for (let n = 2; n < steps; n++) go(reach)
  assert.equal(round.each[0], 1)
  go(reach)
  assert.equal(round.each[0], 2, 'and then it pops again')
})

test('a foot and a head feel nothing of a jellyfish', () => {
  const { go, round } = moment([JELLY, 380, 500], [JELLY, 575, 143])
  for (let n = 0; n < 3; n++) go({ side: -0.2, lean: 0.6 })
  assert.deepEqual(round.tingles, [[0, 0]])
})

test('nothing passes through somebody: it slides around them, on the side it is on', () => {
  for (const x of [455, 505]) {
    const { go, round } = moment([BUBBLE, x, 530, 50])
    round.bubbles[0].speed = 158
    let nearest = Infinity
    let end = x
    for (let n = 0; n < 90; n++) {
      // Arms up and feet far away, so that nothing pops it.
      go({ left: [330, 60], right: [630, 60], sits: true })
      if (round.bubbles.length === 0) break
      end = round.bubbles[0].x
      const { y } = round.bubbles[0]
      if (y > 205 && y < 330) nearest = Math.min(nearest, Math.abs(end - 480))
    }
    assert.ok(nearest >= 50 + 45, `${nearest}`)
    assert.equal(Math.sign(end - 480), Math.sign(x - 480))
  }
})

// ---------------------------------------------------------------- whole rounds

test('standing or on a chair, alone: many pop, golden ones count three, and it is 60 seconds', async () => {
  for (const sits of [false, true]) {
    const t = await table()
    const pops = new Map()
    let steps = 0
    const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 1, { sits })), onStep: ([, [clock],,, show]) => {
      steps = clock
      for (const [n, kind] of listsOf(show[3], 5)) pops.set(n, kind)
    } })
    assert.equal(steps, 60 * 30)
    assert.ok(result.score > 50, `${result.score}`)
    const kinds = [...pops.values()]
    assert.ok(kinds.includes(GOLDEN) && !kinds.includes(JELLY))
    assert.equal(result.score, kinds.reduce((sum, kind) => sum + (kind === GOLDEN ? 3 : 1), 0))
  }
})

test('two together: one number, and each their own. Both get about as many bubbles', async () => {
  const t = await table(two)
  const came = [new Set(), new Set()]
  const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 2)), b: helloThen(bot.person(1, 2)), onStep: ([,,,, show]) => {
    for (const [n, , x] of listsOf(show[2], 5)) if (![...came[0], ...came[1]].includes(n)) came[x < 480 ? 0 : 1].add(n)
  } })
  assert.equal(result.score, result.each[0] + result.each[1])
  assert.ok(result.each.every(n => n > 50), JSON.stringify(result))
  assert.ok(Math.abs(came[0].size - came[1].size) <= 6, `${came.map(({ size }) => size)}`)
})

test('one of two goes away: the bubbles rise beside whoever is still there', async () => {
  const t = await table(two)
  const late = new Set()
  playBodyRound(t, { a: ({ ms }) => (ms > 15_000 ? null : {}), b: stand, onStep: ([, [clock],,, show]) => {
    if (clock > 25 * 30) for (const [n, , x] of listsOf(show[2], 5)) if (x < 400) late.add(n)
  } })
  assert.equal(late.size, 0)
})

test('whoever only stands there pops nothing by chance, and everything that rises is within an arm', async () => {
  for (const [options, middles] of [[{}, [480]], [two, [270, 690]]]) {
    const t = await table(options)
    let furthest = 0
    const { result } = playBodyRound(t, { a: stand, b: stand, onStep: ([,,,, show]) => {
      for (const [, , x, y, r] of listsOf(show[2], 5)) {
        if (y < 330 && y > 240) furthest = Math.max(furthest, Math.min(...middles.map(middle => Math.abs(x - middle))) - r)
      }
    } })
    assert.ok(result.score <= 2, `${result.score}`)
    assert.ok(furthest > 100 && furthest < 46 + 150 + 30, `${furthest}`)
  }
})

test('big slow ones first, small quick ones later, and no jellyfish at the start', async () => {
  const t = await table()
  const seen = new Map()
  playBodyRound(t, { a: stand, onStep: ([, [clock],,, show]) => {
    for (const [n, kind, , y, r] of listsOf(show[2], 5)) {
      if (!seen.has(n)) seen.set(n, { kind, r, from: clock, y, to: clock, top: y })
      Object.assign(seen.get(n), { to: clock, top: y })
    }
  } })
  const all = [...seen.values()]
  const plain = all.filter(({ kind, from, to }) => kind === BUBBLE && from > 0 && to < 1790)
  const speed = ({ y, top, from, to }) => (y - top) / (to - from)
  assert.ok(plain[0].r > 45 && plain.at(-1).r < 38, `${plain[0].r} ${plain.at(-1).r}`)
  assert.ok(speed(plain.at(-1)) > speed(plain[0]) * 1.5)
  const jellies = all.filter(({ kind }) => kind === JELLY)
  assert.ok(jellies.length >= 3 && jellies.every(({ from }) => from > 15 * 30))
})

test('more of them come to somebody who gets them all than to somebody who does not', async () => {
  const count = async a => {
    const t = await table()
    let most = 0
    playBodyRound(t, { a, onStep: ([,,,, show]) => { most = Math.max(most, ...listsOf(show[2], 5).map(([n]) => n)) } })
    return most
  }
  const [quick, slow] = [await count(helloThen(bot.person(0, 1))), await count(stand)]
  assert.ok(quick > slow * 1.6, `${quick} and ${slow}`)
})

test('six rounds, and what it says at the end is true', async () => {
  const t = await table()
  const rounds = playBody(t, { a: helloThen(bot.person(0, 1)) }).filter(({ result }) => result)
  assert.equal(rounds.length, 6)
  const best = Math.max(...rounds.map(({ result }) => result.score))
  assert.equal(t.view().moment.title, `Best: ${best} bubbles!`)
})

test('the line about a round is true, whoever reads it', () => {
  const one = (score, golden = 0, each = [score, 0]) => ({ score, golden, each })
  assert.equal(rules.line([one(0)]), 'So many bubbles!')
  assert.equal(rules.line([one(9), one(12)]), 'Your most bubbles yet!')
  assert.equal(rules.line([one(12), one(12, 3)]), '3 golden ones!')
  assert.equal(rules.line([one(12, 3, [6, 6])]), 'Both the same!')
  assert.equal(rules.line([one(12, 1, [5, 7])]), 'Great teamwork!')
  assert.equal(rules.line([one(12, 1)]), 'Splendid popping!')
})

// ---------------------------------------------------------------- the TV

test('the TV: every pop once with its sound, the tingle, and never more than an old TV can draw', async t => {
  for (const options of [{}, two]) {
    const table_ = await startTable({ folder, players: 2, options })
    const page = await pretendBodyTv(folder)
    page.paint(table_)
    openCamera(table_)
    const person = place => helloThen(bot.person(place, options.people ? 2 : 1, { careful: 0 }))
    const pops = new Set()
    const said = new Set()
    let [most, large] = [0, 0]
    const onStep = numbers => {
      page.paint(table_, numbers)
      if (numbers[0] === 2) for (const [n] of listsOf(numbers[4][3], 5)) pops.add(n)
      page.texts.forEach(text => said.add(text))
      most = Math.max(most, page.draws)
      large = Math.max(large, JSON.stringify(numbers).length)
    }
    playBodyRound(table_, { a: stand, b: stand, onStep })
    playBodyRound(table_, { a: person(0), b: person(1), onStep })
    const heard = name => page.sounds.filter(sound => sound === name).length
    // The 'pop' of the rest is the shared part's own, and this ends before it.
    assert.equal(heard('blop') + heard('pop') + heard('gold'), pops.size)
    assert.ok(heard('tingle') > 0)
    for (const words of ['+1', '+3']) assert.ok(said.has(words), words)
    t.diagnostic(`${options.people ?? 'one'}: at most ${most} calls in a picture, ${large} bytes in a frame`)
    assert.ok(most < 1500, `${most}`)
    assert.ok(large < 900, `${large}`)
  }
})
