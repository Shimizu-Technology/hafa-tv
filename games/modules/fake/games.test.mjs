// Whole games with players who dawdle, type like people, leave, come back and tap things they shouldn't.
// 40 for each number of players here; HAFA_GAMES_EACH=2000 for the long run, which also prints the numbers.

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadModules } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import { same, shown, tooClose } from './text.mjs'

const EACH = Number(process.env.HAFA_GAMES_EACH ?? 40)
const { modules, rejected } = await loadModules([join(dirname(fileURLToPath(import.meta.url)), '..')])
const fake = modules.find(({ manifest }) => manifest.id === 'fake')
const { questions } = fake?.data.questions ?? { questions: [] }

test('the game loads', () => {
  assert.equal(rejected.find(({ id }) => id === 'fake'), undefined)
  assert.ok(fake)
})

const OWN = [
  'a purple cow', 'Uncle Ben’s truck', 'my SISTER', 'mango', 'Mangoes!', 'the moon', 'spam', 'a big ol rooster', 'karaoke',
  'grandmas slippers', 'fish', 'flip flops', 'a coconut with legs', 'I dont know', '7', 'seven', 'Hagåtña', 'red rice',
  'an old tire', 'toothpaste', 'NOTHING', 'pancakes', 'cheese.', 'sand', 'a tiny hat', 'snoring', 'dance', 'Pickles',
]

// Seconds to write and to choose, as bots have them: one quick, one slow, the rest in between.
const between = (random, low, high) => low + (high - low) * ((random() + random()) / 2)
const paceOf = (n, random) => (n === 1 ? 0.6 : n === 2 ? 1.6 : 0.8 + random() * 0.5)

function play(seed, players, { trouble, questionsSet = 'five' }) {
  const random = mulberry32(seed * 7919 + players)
  const chance = share => random() < share
  let now = 5_000
  const manifest = { ...fake.manifest, options: fake.manifest.options.map(row => (row.key === 'questions' ? { ...row, value: questionsSet } : row)) }
  const rules = { ...fake.rules, start: more => fake.rules.start({ ...more, options: { questions: questionsSet, time: 'normal' } }) }
  const room = createRoom({ now, random, packs: [makeKidsPack()], modules: [{ ...fake, manifest, rules }] })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now)
  let seat = 0
  const newcomer = () => run({ type: 'join', code, tokenHash: `t${++seat}`, avatar: DEFAULT_AVATARS[seat % 12], connectionId: `c${seat}`, little: chance(0.2) })
  for (let n = 0; n < players; n++) newcomer()
  assert.ok(run({ type: 'start-game', tokenHash: 't1', game: 'fake', stage: room.getState().stageNumber }).ok)
  const begun = now
  const stats = { places: [], steps: 0 }
  const expected = {}
  let plans = []
  let planned = -1
  let counted = -1

  // The points, worked out again from the cards and the votes as they are when the real answer comes.
  const countAgain = () => {
    const { status, stageNumber, game } = room.getState()
    if (status !== 'playing' || game.state.phase !== 'show' || counted === stageNumber) return
    const { steps, step, counts, q, questions: { length }, votes, cards } = game.state
    if (steps[step].beat !== 'real') return
    counted = stageNumber
    if (!counts) return
    for (const [id, n] of Object.entries(votes)) {
      const { real, hidden, by } = cards[n]
      for (const winner of real ? [id, id] : hidden ? [] : by) expected[winner] = (expected[winner] ?? 0) + (q === length - 1 ? 2 : 1)
    }
  }

  while (room.getState().status === 'playing') {
    assert.ok(++stats.steps < 3_000, `seed ${seed}: never ends`)
    const state = room.getState()
    const game = state.game.state
    const { stageNumber } = state

    if (planned !== stageNumber) {
      planned = stageNumber
      const seconds = game.phase === 'write' ? [8, 45] : [4, 20]
      plans = game.phase === 'write' || game.phase === 'choose'
        ? game.who.map(id => ({ id, at: now + between(random, ...seconds) * paceOf(Number(id.slice(1)), random) * 1000 }))
        : []
      if (game.phase === 'choose') stats.places.push([game.cards.findIndex(card => card.real), game.cards.length])
    }
    plans.sort((a, b) => a.at - b.at)
    const due = room.nextDeadline()
    if (plans.length > 0 && plans[0].at < due) {
      const { id, at } = plans.shift()
      now = Math.max(now, at)
      const player = state.players.find(other => other.id === id)
      if (!player) continue
      const act = (action, fields = {}) => run({ type: 'act', tokenHash: player.tokenHash, stage: stageNumber, action, fields })
      if (game.phase === 'write') {
        if (trouble && chance(0.08)) continue
        if (game.ready[id]) act('pick', { n: Math.floor(random() * 3) })
        else {
          let text = OWN[Math.floor(random() * OWN.length)]
          if (chance(0.25)) text = act('idea').reply.reply.idea
          if (chance(0.05)) text = game.questions[game.q].answer
          const { reply } = act('write', { text })
          if (reply?.reply.close) act('write', { text: 'something else' })
        }
      } else if (game.phase === 'choose') {
        const open = game.cards.map((card, n) => n).filter(n => !game.cards[n].hidden && !game.cards[n].by.includes(id))
        // Some answers sound better than others, and everybody hears the same.
        const appeal = n => 1 + ((n * 7 + stageNumber * 5 + seed) % 5) ** 1.5
        let left = random() * open.reduce((sum, n) => sum + appeal(n), 0)
        const card = open.find(n => (left -= appeal(n)) < 0)
        if (card !== undefined) act('choose', { card })
      }
    } else {
      now = Math.max(now, due)
      run({ type: 'tick' })
    }
    countAgain()

    if (trouble && chance(0.08) && room.getState().status === 'playing') {
      const list = room.getState().players
      const other = list[Math.floor(random() * list.length)]
      const command = { tokenHash: other.tokenHash }
      const stage = room.getState().stageNumber
      const what = Math.floor(random() * 8)
      if (what === 0 && list.length < 8) newcomer()
      else if (what === 1 && list.length > 3) run({ type: 'leave', ...command })
      else if (what === 2) run({ type: 'disconnect', ...command })
      else if (what === 3) run({ type: 'connect', ...command })
      else if (what === 4 && chance(0.3)) run({ type: 'skip', ...command, stage })
      else if (what === 5) run({ type: 'act', ...command, stage, action: 'hide', fields: { card: Math.floor(random() * 9) } })
      else if (what === 6) run({ type: 'act', ...command, stage: stage - 1, action: 'choose', fields: { card: 0 } })
      else run({ type: 'act', ...command, stage, action: 'write', fields: { text: 'at the wrong time' } })
    }
  }
  const { lastResult, players: left } = room.getState()
  assert.ok(['completed', 'too-few-players'].includes(lastResult.endReason), lastResult.endReason)
  if (lastResult.endReason === 'completed') {
    assert.notEqual(lastResult.moment, null)
    for (const player of left) assert.equal(player.score, expected[player.id] ?? 0, `seed ${seed}: points of ${player.id}`)
  }
  return { ...stats, ms: now - begun, reason: lastResult.endReason, scores: lastResult.standings.map(({ score }) => score) }
}

const LENGTH = [5 * 60_000, 9 * 60_000]
const minutes = ms => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

for (let players = 3; players <= 8; players++) {
  test(`${EACH} games with ${players} players: they end, the points add up, the length fits`, () => {
    const lengths = []
    const places = new Map()
    let lead = 0
    for (let seed = 1; seed <= EACH; seed++) {
      play(seed, players, { trouble: true, questionsSet: ['three', 'five', 'eight'][seed % 3] })
      const calm = play(seed, players, { trouble: false })
      assert.equal(calm.reason, 'completed')
      lengths.push(calm.ms)
      if (calm.scores[0] > calm.scores[1]) lead++
      for (const [place, size] of calm.places) places.set(`${size}`, [...(places.get(`${size}`) ?? []), place])
    }
    lengths.sort((a, b) => a - b)
    const at = share => lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * share))]
    const inside = lengths.filter(ms => ms >= LENGTH[0] && ms <= LENGTH[1]).length / lengths.length
    if (EACH > 100) {
      console.log(`${players} players: ${minutes(at(0.025))} to ${minutes(at(0.975))}, middle ${minutes(at(0.5))}, ${(inside * 100).toFixed(1)} % inside, one clear winner ${Math.round(lead / EACH * 100)} %`)
    }
    assert.ok(inside >= 0.95, `${(inside * 100).toFixed(1)} % between ${LENGTH.map(minutes).join(' and ')}`)
    // The real answer is in every place about as often as in any other.
    for (const [size, list] of places) {
      const cards = Number(size)
      const fair = list.length / cards
      if (fair < 15) continue
      for (let place = 0; place < cards; place++) {
        const n = list.filter(other => other === place).length
        assert.ok(Math.abs(n - fair) < 4.5 * Math.sqrt(fair), `${n} of ${list.length} at place ${place} of ${cards}`)
      }
    }
  })
}

// ---- The questions

const allDifferent = list => list.every((a, i) => list.every((b, j) => i === j || !same(a, b)))

test('every question is well made: a gap, four different decoys, none of them nearly right', () => {
  assert.ok(questions.length >= 8)
  assert.equal(new Set(questions.map(({ text }) => text)).size, questions.length)
  for (const { text, answer, accept, decoys, ...rest } of questions) {
    assert.deepEqual(Object.keys(rest), [], text)
    assert.equal(text.split('___').length, 2, text)
    assert.ok([...text].length <= 110, text)
    assert.ok(decoys.length === 4 && accept.length >= 1, text)
    for (const word of [answer, ...accept, ...decoys]) assert.ok([...word].length <= 30 && /[\p{L}\d]/u.test(word), word)
    assert.ok(allDifferent([answer, ...decoys]), text)
    for (const decoy of decoys) assert.equal(tooClose(decoy, [answer, ...accept]), false, `${text} ${decoy}`)
    assert.equal(tooClose(shown(answer), [answer]), true)
    assert.equal(text.toLowerCase().includes(answer.toLowerCase()), false, text)
  }
})

test('the ready-made silly answers never happen to be right', () => {
  const { answers } = fake.data.silly
  assert.ok(allDifferent(answers))
  for (const silly of answers) {
    assert.ok([...silly].length <= 30)
    for (const { answer, accept, decoys } of questions) {
      assert.equal(tooClose(silly, [answer, ...accept]), false, silly)
      assert.equal(decoys.some(decoy => same(decoy, silly)), false, silly)
    }
  }
})

test('no simple habit finds the real answer: the longest, the shortest, the most words, a or z first', () => {
  const habits = {
    longest: text => -[...text].length,
    shortest: text => [...text].length,
    'most words': text => -text.split(' ').length,
    'fewest words': text => text.split(' ').length,
    'first in the alphabet': text => text.codePointAt(0),
    'last in the alphabet': text => -text.codePointAt(0),
  }
  for (const [name, rank] of Object.entries(habits)) {
    let right = 0
    for (const { answer, decoys } of questions) {
      const cards = [answer, ...decoys].map(shown)
      const best = Math.min(...cards.map(rank))
      const chosen = cards.filter(text => rank(text) === best)
      if (chosen.includes(shown(answer))) right += 1 / chosen.length
    }
    const share = right / questions.length
    if (EACH > 100) console.log(`"${name}" is right ${(share * 100).toFixed(0)} % of the time; blind guessing is 20 %`)
    assert.ok(share <= 0.2 + 2.6 * Math.sqrt(0.16 / questions.length), `${name}: ${(share * 100).toFixed(0)} %`)
  }
})
