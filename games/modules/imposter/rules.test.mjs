import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import { validateManifest } from '../../modules.mjs'
import * as rules from './rules.mjs'

const { CARD_BYTES, TIMES, nextImposter } = rules
const data = { imposter: JSON.parse(readFileSync(new URL('data/imposter.json', import.meta.url))) }
const GAMES = Number(process.env.IMPOSTER_GAMES ?? 40) // 2,000 before the game is called done
const bytes = value => Buffer.byteLength(JSON.stringify(value))

const game = JSON.parse(readFileSync(new URL('game.json', import.meta.url)))
const manifest = chosen => ({ ...game, options: game.options.map(row => ({ ...row, value: chosen[row.key] ?? row.value })) })

function table({ players = 5, seed = 7, words, talk, little = [], longest = false } = {}) {
  let now = 1_000
  const given = longest
    ? { imposter: { groups: data.imposter.groups.map(({ words: list }) => ({ name: 'W'.repeat(24), words: list.map((_, i) => `${i}${'å'.repeat(17)}`) })) } }
    : data
  const room = createRoom({ now, random: mulberry32(seed), packs: [makeKidsPack()], modules: [{ manifest: manifest({ words, talk }), rules, data: given }] })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now)
  const stage = () => room.getState().stageNumber
  const t = {
    room,
    run,
    now: () => now,
    at: () => room.getState().game?.state,
    join: n => run({ type: 'join', code, tokenHash: `t${n}`, avatar: DEFAULT_AVATARS[n - 1], connectionId: `c${n}`, little: little.includes(n) }),
    start: () => run({ type: 'start-game', tokenHash: 't1', game: 'imposter', stage: stage() }),
    act: (id, action, fields = {}, on = stage()) => run({ type: 'act', tokenHash: `t${id.slice(1)}`, stage: on, action, fields }),
    leave: id => run({ type: 'leave', tokenHash: `t${id.slice(1)}` }),
    drop: id => run({ type: 'disconnect', tokenHash: `t${id.slice(1)}` }),
    back: id => run({ type: 'connect', tokenHash: `t${id.slice(1)}` }),
    skip: () => run({ type: 'skip', tokenHash: 't1', stage: stage() }),
    wait(ms) { now += ms; return run({ type: 'tick' }) },
    next() { now = Math.max(now, room.nextDeadline()); return run({ type: 'tick' }) }, // lets the time run out
    until(name) { for (let i = 0; t.at().stage !== name; i++) { assert.ok(i < 40, `no ${name}`); t.next() } },
    vote: (id, target) => t.act(id, 'vote', { entry: t.at().who.indexOf(target) }),
    phone: id => room.view({ role: 'player', playerId: id }, now),
    tv: () => room.view({ role: 'tv' }, now),
    scores: () => Object.fromEntries(room.getState().players.map(p => [p.id, p.score])),
    others: () => t.at().who.filter(id => id !== t.at().imposter),
    // Everyone votes for the imposter, and the imposter for somebody else.
    catch() {
      t.until('vote')
      for (const id of t.at().who) t.vote(id, id === t.at().imposter ? t.others()[0] : t.at().imposter)
      t.until('guess')
    },
  }
  for (let n = 1; n <= players; n++) assert.ok(t.join(n).ok)
  const started = t.start()
  assert.ok(started.ok, started.code)
  return t
}
const refused = (result, code) => assert.deepEqual([result.ok, result.code], [false, code])

test('everyone gets the word but one, and all cards have the same shape and size', () => {
  const asked = new Set()
  for (let seed = 1; seed <= 40; seed++) {
    const t = table({ players: 4, seed, little: [2, 3] })
    const { who, imposter, deck: [{ group, word }] } = t.at()
    asked.add(imposter)
    for (const id of who) {
      const { panel } = t.phone(id)
      assert.equal(panel.group, group)
      assert.equal(panel.card.big, id === imposter ? 'Imposter' : word)
      assert.deepEqual(Object.keys(panel.card), ['top', 'big', 'low', 'picture', 'pad'])
      assert.equal(bytes(panel.card), CARD_BYTES)
      // A little one always has a picture. Only somebody who knows the word gets the word's own.
      assert.equal(panel.card.picture === null, !['p2', 'p3'].includes(id))
      if (id === imposter && panel.card.picture) assert.equal(panel.card.picture, 'plain')
    }
  }
  assert.equal(asked.size, 4)
})

test('before the reveal nothing sent shows who it is: the TV and the sizes are the same whoever it is', () => {
  for (const longest of [false, true]) {
    const t = table({ players: 8, little: [1, 6], longest })
    const seen = new Set()
    const check = () => {
      const state = t.at()
      const seats = t.room.getState().players.map(p => ({ id: p.id, connected: true, away: false, little: p.little, crown: p.id === 'p1' }))
      const look = (imposter, wordAt) => {
        const { deck, n } = state
        const other = { ...state, imposter, deck: deck.map((round, i) => (i === n - 1 ? { ...round, word: round.words[wordAt] } : round)) }
        return {
          tv: JSON.stringify(rules.tv(other, { seats, now: t.now() })),
          sizes: seats.map(player => bytes(rules.phone(other, { seats, player, now: t.now() }))),
        }
      }
      const real = look(state.imposter, 0)
      for (const id of state.who) for (let word = 0; word < 10; word++) assert.deepEqual(look(id, word), real)
      assert.doesNotMatch(real.tv, /imposter/i)
      seen.add(state.stage)
    }
    while (t.at().stage !== 'count') {
      check()
      if (t.at().stage === 'look') { t.act('p3', 'look'); check() }
      if (t.at().stage === 'vote') { t.vote('p3', 'p4'); check() }
      t.next()
    }
    assert.deepEqual([...seen], ['look', 'clue', 'talk', 'vote'])
    assert.doesNotMatch(JSON.stringify(t.tv()), /imposter":/)
  }
})

test('the one who starts is no likelier and no less likely to be the imposter', () => {
  const firsts = { it: 0, not: 0 }
  const starters = new Set()
  for (let seed = 1; seed <= 1000; seed++) {
    const { order, imposter } = table({ players: 4, seed }).at()
    firsts[order[0] === imposter ? 'it' : 'not'] += 1
    starters.add(order[0])
  }
  assert.ok(firsts.it > 200 && firsts.it < 300, `${firsts.it} of 1000`)
  assert.equal(starters.size, 4)
})

test('nothing on a phone or the TV tells who has been the imposter before', () => {
  const t = table({ players: 5 })
  t.catch()
  t.skip()
  for (const id of t.at().who) assert.doesNotMatch(JSON.stringify(t.phone(id).panel), /been|before/i)
  assert.deepEqual(Object.keys(t.tv().panel), ['stage', 'n', 'of', 'durationMs', 'group', 'ids', 'done'])
})

test('nobody is it twice while three could still be it, and then everyone goes back in the hat', () => {
  const random = mulberry32(3)
  for (let size = 3; size <= 8; size++) {
    const playing = Array.from({ length: size }, (_, i) => `p${i + 1}`)
    for (let game = 0; game < 200; game++) {
      let been = []
      const it = []
      for (let word = 0; word < 5; word++) {
        const drawn = nextImposter(playing, been, random)
        been = drawn.been
        it.push(drawn.imposter)
      }
      const first = it.slice(0, size - 2)
      assert.equal(new Set(first).size, first.length)
    }
  }
  // The last word of a short game is still open: each of three players is it about a third of the time.
  const last = { p1: 0, p2: 0, p3: 0 }
  for (let game = 0; game < 3000; game++) {
    let been = []
    let it
    for (let word = 0; word < 3; word++) ({ imposter: it, been } = nextImposter(['p1', 'p2', 'p3'], been, random))
    last[it] += 1
  }
  for (const n of Object.values(last)) assert.ok(n > 880 && n < 1120, `${n}`)
  // Only the people playing count: two fresh ones and somebody away are too few.
  assert.deepEqual(nextImposter(['p1', 'p2', 'p3'], ['p1'], () => 0).been.length, 1)
})

test('the look ends three seconds after the last one has started to look', () => {
  const t = table({ players: 3 })
  t.act('p1', 'look')
  t.act('p2', 'look')
  assert.deepEqual(t.tv().panel.done, ['p1', 'p2'])
  t.act('p3', 'look')
  assert.equal(t.tv().timeLeftMs, TIMES.read)
  t.wait(TIMES.read)
  assert.equal(t.at().stage, 'clue')
  assert.ok(t.phone('p1').panel.card.big) // still there to look at again
  refused(t.act('p1', 'look'), 'not-now')
})

test('clues go round once, or twice with three or four, and only the one speaking can tap Done', () => {
  for (const [players, laps] of [[3, 2], [4, 2], [5, 1], [8, 1]]) {
    const t = table({ players })
    t.next()
    const spoke = []
    while (t.at().stage === 'clue') {
      const { at } = t.tv().panel
      spoke.push(at)
      refused(t.act(t.at().who.find(id => id !== at), 'done'), 'not-you')
      const drawn = t.room.getState().stageNumber
      assert.ok(t.act(at, 'done').ok)
      const twice = t.act(at, 'done', {}, drawn)
      assert.ok(twice.ok || twice.code === 'stale-stage') // a double tap never ends the next turn
    }
    assert.equal(spoke.length, players * laps)
    assert.deepEqual(spoke, Array.from({ length: laps }, () => t.at().order).flat())
  }
})

test('nobody waits for a speaker who left or went away', () => {
  const t = table({ players: 5 })
  t.next()
  const [first, second, third] = t.at().order
  t.drop(second)
  t.act(first, 'done')
  assert.equal(t.tv().panel.at, second) // only off for a moment
  t.wait(10_000)
  assert.equal(t.tv().panel.at, third)
  t.back(second)
  assert.equal(t.phone(second).panel.card.big, second === t.at().imposter ? 'Imposter' : t.at().deck[0].word)
})

test('more than half ready starts the vote', () => {
  const t = table({ players: 5 })
  t.until('talk')
  assert.equal(t.tv().panel.lines.length, 3)
  t.act('p1', 'ready')
  t.act('p2', 'ready')
  assert.deepEqual([t.tv().panel.ready, t.tv().panel.need], [2, 3])
  t.act('p3', 'ready')
  assert.equal(t.at().stage, 'vote')
  const u = table({ players: 4 })
  u.until('talk')
  u.act('p1', 'ready')
  u.act('p2', 'ready')
  assert.equal(u.at().stage, 'talk')
})

test('a vote can be changed until everyone has voted and a moment after, never for yourself', () => {
  const t = table({ players: 4 })
  t.until('vote')
  refused(t.vote('p1', 'p1'), 'bad-choice')
  refused(t.act('p1', 'vote', { entry: 6 }), 'bad-choice')
  assert.deepEqual(t.phone('p1').panel.entries.map(({ id }) => id), ['p2', 'p3', 'p4'])
  for (const [id, target] of [['p1', 'p2'], ['p2', 'p1'], ['p3', 'p1'], ['p4', 'p2']]) t.vote(id, target)
  assert.equal(t.tv().timeLeftMs, TIMES.settle)
  t.vote('p4', 'p1')
  t.wait(TIMES.settle)
  assert.equal(t.tv().panel.accused, 'p1')
  assert.deepEqual(t.tv().panel.votes.map(({ n }) => n), [3, 1, 0, 0])
})

test('level at the top, or no vote at all, catches nobody and the imposter gets 3', () => {
  for (const votes of [[], [['p1', 'p2'], ['p2', 'p1']]]) {
    const t = table({ players: 4 })
    t.until('vote')
    for (const [id, target] of votes) t.vote(id, target)
    t.until('reveal')
    assert.equal(t.tv().panel.accused, null)
    assert.equal(t.tv().panel.imposter, t.at().imposter)
    assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0, p4: 0 })
    t.next()
    assert.equal(t.at().stage, 'result')
    assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0, p4: 0, [t.at().imposter]: 3 })
  }
})

test('caught: everyone else gets 2, and the imposter 1 for naming the word', () => {
  for (const right of [true, false, null]) {
    const t = table({ players: 5 })
    t.catch()
    const { imposter, deck: [{ word, words }] } = t.at()
    assert.deepEqual(t.tv().panel.words, words)
    assert.equal(Object.hasOwn(t.tv().panel, 'word'), false)
    refused(t.act(t.others()[0], 'name', { entry: 0 }), 'not-you')
    if (right === null) t.next()
    else t.act(imposter, 'name', { entry: words.findIndex(other => (other === word) === right) })
    assert.equal(t.tv().panel.word, word)
    assert.deepEqual(t.scores(), Object.fromEntries(t.at().who.map(id => [id, id === imposter ? Number(right === true) : 2])))
  }
})

test('the imposter leaving, or fewer than three left, drops the word without points', () => {
  for (const at of ['look', 'clue', 'talk', 'vote', 'count', 'reveal', 'guess']) {
    const t = table({ players: 5 })
    if (at === 'guess') t.catch()
    else t.until(at)
    t.leave(t.at().imposter)
    assert.deepEqual([t.at().stage, t.tv().panel.why], ['dropped', 'imposter'])
    assert.equal(t.phone(t.at().who.find(id => !t.at().gone.includes(id))).panel.word, t.at().deck[0].word)
    t.next()
    assert.deepEqual([t.at().stage, t.at().n, Math.max(...Object.values(t.scores()))], ['look', 2, 0])
  }
  const t = table({ players: 3 })
  t.join(4)
  t.leave(t.others().find(id => id !== 'p1'))
  assert.deepEqual([t.at().stage, t.tv().panel.why], ['dropped', 'few'])
  t.next()
  assert.ok(t.at().who.includes('p4'))
})

test('a vote for somebody who leaves is given back with time to use it', () => {
  const t = table({ players: 6 })
  t.until('vote')
  const [gone, a, b] = t.others()
  t.vote(a, gone)
  t.vote(b, a)
  t.wait(TIMES.vote - 1_000)
  t.leave(gone)
  assert.equal(t.tv().timeLeftMs, TIMES.revote)
  assert.equal(t.phone(a).panel.chosen, -1)
  assert.deepEqual(t.tv().panel.done, [b])
  assert.ok(t.vote(a, b).ok)
})

test('a latecomer waits for the next word, and somebody who comes back has the same role', () => {
  const t = table({ players: 4 })
  t.next()
  t.join(5)
  assert.equal(t.phone('p5').panel, null)
  refused(t.act('p5', 'ready'), 'not-you')
  const { imposter } = t.at()
  t.drop(imposter)
  t.wait(12_000)
  t.back(imposter)
  assert.equal(t.phone(imposter).panel.card.big, 'Imposter')
  t.until('result')
  t.next()
  assert.ok(t.at().who.includes('p5'))
  assert.equal(t.phone('p5').panel.stage, 'look')
})

test('skip starts the next word without points and says nothing about this one', () => {
  const t = table({ players: 5 })
  t.catch()
  t.skip()
  assert.deepEqual([t.at().stage, t.at().n, Math.max(...Object.values(t.scores()))], ['look', 2, 0])
  t.skip()
  t.skip()
  assert.equal(t.tv().stage, 'results')
  assert.deepEqual(t.tv().moment, { text: 'No points this time!', ids: [] })
})

test('with fewer than three here at the start of a word it waits, then goes on or ends', () => {
  for (const comesBack of [true, false]) {
    const t = table({ players: 3 })
    t.until('result')
    t.drop('p2')
    t.wait(5_000)
    t.next() // the next word begins before p2 counts as away
    assert.equal(t.at().n, 2)
    t.next()
    t.skip()
    assert.deepEqual([t.tv().panel.stage, t.tv().panel.missing], ['wait', 1])
    assert.equal(t.phone('p1').canSkip, false)
    if (comesBack) {
      t.back('p2')
      assert.deepEqual([t.at().stage, t.at().n], ['look', 3])
    } else {
      t.wait(30_000)
      assert.deepEqual([t.tv().stage, t.tv().endMessage], ['results', 'Imposter needs 3 players.'])
    }
  }
})

test('the settings change the number of words and the time to talk', () => {
  validateManifest(game, 'imposter')
  for (const [words, talk, n, ms] of [[undefined, undefined, 3, 60_000], ['two', 'short', 2, 45_000], ['five', 'long', 5, 90_000]]) {
    const t = table({ words, talk })
    assert.equal(t.tv().panel.of, n)
    t.until('talk')
    assert.equal(t.tv().timeLeftMs, ms)
  }
})

test('the end says who won and why', () => {
  const end = (score, escapes = {}) => rules.finished({ stage: 'over', score, escapes }).moment
  assert.deepEqual(end({ p1: 5, p2: 4 }, { p1: 1 }), { text: 'Fooled everyone and got away!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 4 }, { p1: 2 }), { text: 'Fooled everyone 2 times!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 4 }), { text: 'Best at catching imposters!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 6, p3: 4 }), { text: 'Caught the imposter together!', ids: ['p1', 'p2'] })
  assert.deepEqual(end({ p1: 3, p2: 3 }, { p1: 1, p2: 1 }), { text: 'Level at the top!', ids: ['p1', 'p2'] })
})

test('the words fit, are plain, and ten different ones are in each group', () => {
  const names = data.imposter.groups.map(({ name }) => name)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.length >= 5)
  for (const { name, words } of data.imposter.groups) {
    assert.ok([...name].length <= 24, name)
    assert.equal(new Set(words.map(word => word.toLowerCase())).size, 10, name)
    for (const word of words) assert.ok([...word].length <= 18 && /^[\p{L}\p{M}' -]+$/u.test(word), word)
  }
})

// Whole games with people who dawdle, leave, drop off and come back. `calm` ones only play, to measure the length.
function play({ players, seed, calm }) {
  const random = mulberry32(seed * 100 + players)
  const chance = p => random() < p
  const between = (a, b) => a + random() * (b - a)
  const t = table({ players, seed, little: chance(0.5) ? [2] : [] })
  const began = t.now()
  let joined = players
  let stage = -1
  let plans = []
  let caught = 0
  let words = 0
  for (let steps = 0; t.room.getState().status === 'playing'; steps++) {
    assert.ok(steps < 3000, 'stuck')
    const state = t.at()
    if (stage !== t.room.getState().stageNumber) {
      stage = t.room.getState().stageNumber
      if (state.stage === 'reveal') { words += 1; caught += Number(state.accused === state.imposter) }
      const here = state.who.filter(id => !state.gone.includes(id))
      const plan = (id, from, to, ...what) => ({ id, at: t.now() + between(from, to), what })
      plans = {
        look: () => here.map(id => plan(id, 1_500, 9_000, 'look')),
        clue: () => [plan(state.order[state.turn % state.order.length], 4_000, 13_000, 'done')],
        talk: () => here.map(id => plan(id, 25_000, 75_000, 'ready')),
        // Guessing blindly is right 1 time in n - 1. A family is a little better than that.
        vote: () => here.map(id => {
          const target = chance(0.35) && id !== state.imposter ? state.imposter : here.filter(other => other !== id)[Math.floor(random() * (here.length - 1))]
          return plan(id, 3_000, 16_000, 'vote', { entry: state.who.indexOf(target) })
        }),
        guess: () => [plan(state.imposter, 4_000, 14_000, 'name', { entry: Math.floor(random() * 10) })],
      }[state.stage]?.() ?? []
      plans.sort((a, b) => a.at - b.at)
    }
    if (!calm && chance(0.08)) {
      const seated = t.room.getState().players
      const who = seated[Math.floor(random() * seated.length)]
      if (chance(0.15)) t.leave(who.id)
      else if (who.connected) t.drop(who.id)
      else t.back(who.id)
      if (joined < 12 && chance(0.1) && seated.length < 8) { joined += 1; t.join(joined) }
      if (chance(0.05)) t.skip()
      if (t.room.getState().status !== 'playing') break
    }
    const due = t.room.nextDeadline()
    const plan = plans[0]
    if (plan && plan.at < due && stage === t.room.getState().stageNumber) {
      plans.shift()
      t.wait(Math.max(0, plan.at - t.now()))
      if (t.room.getState().players.some(p => p.id === plan.id && p.connected)) t.act(plan.id, ...plan.what)
    } else {
      t.next()
    }
    for (const { id } of t.room.getState().players) assert.ok(bytes(t.phone(id)) < 6 * 1024)
  }
  assert.equal(t.room.getState().status, 'results')
  return { ms: t.now() - began, caught, words, scores: Object.values(t.scores()) }
}

for (let players = 3; players <= 8; players++) {
  test(`${GAMES} seeded games with ${players}, with leavers and latecomers, always end`, () => {
    for (let seed = 1; seed <= GAMES; seed++) play({ players, seed, calm: false })
  })

  test(`${GAMES} seeded calm games with ${players} are the right length and the points add up`, () => {
    const lengths = []
    let caught = 0
    let words = 0
    for (let seed = 1; seed <= GAMES; seed++) {
      const game = play({ players, seed, calm: true })
      lengths.push(game.ms)
      caught += game.caught
      words += game.words
      const total = game.scores.reduce((sum, n) => sum + n, 0)
      const least = game.caught * 2 * (players - 1) + (game.words - game.caught) * 3
      assert.equal(game.words, 3)
      assert.ok(total >= least && total <= least + game.caught)
    }
    lengths.sort((a, b) => a - b)
    const at = share => Math.round(lengths[Math.floor(share * (lengths.length - 1))] / 1000)
    if (process.env.IMPOSTER_GAMES) console.log(`${players} players: ${at(0.025)} to ${at(0.975)} s, middle ${at(0.5)} s, caught ${Math.round((100 * caught) / words)} %`)
    const inside = lengths.filter(ms => ms >= 300_000 && ms <= 540_000).length / GAMES
    assert.ok(inside >= 0.95, `${Math.round(inside * 100)} % inside, ${at(0.025)} to ${at(0.975)} s`)
  })
}
