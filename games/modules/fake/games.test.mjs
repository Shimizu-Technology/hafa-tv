// Whole games with players who dawdle, type like people, leave, come back and tap things they shouldn't.
// 40 for each number of players here; HAFA_GAMES_EACH=2000 for the long run, which also prints the numbers.

import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadModule } from '../../modules.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'
import { QUESTIONS as questions } from './questions.mjs'
import { same, shown, tooClose } from './text.mjs'

const EACH = Number(process.env.HAFA_GAMES_EACH ?? 40)
const folder = new URL('.', import.meta.url)
const { data } = await loadModule(fileURLToPath(folder), 'fake')

const OWN = [
  'a purple cow', 'Uncle Ben’s truck', 'my SISTER', 'mango', 'Mangoes!', 'the moon', 'spam', 'a big ol rooster', 'karaoke',
  'grandmas slippers', 'fish', 'flip flops', 'a coconut with legs', 'I dont know', '7', 'seven', 'Hagåtña', 'red rice',
  'an old tire', 'toothpaste', 'NOTHING', 'pancakes', 'cheese.', 'sand', 'a tiny hat', 'snoring', 'dance', 'Pickles',
]

// Seconds to write and to choose, as bots have them: one quick, one slow, the rest in between.
const between = (random, low, high) => low + (high - low) * ((random() + random()) / 2)
const paceOf = (n, random) => (n === 1 ? 0.6 : n === 2 ? 1.6 : 0.8 + random() * 0.5)

async function play(seed, players, { trouble, options = {} }) {
  const random = mulberry32(seed * 7919 + players)
  const chance = share => random() < share
  const little = Array.from({ length: 8 }, (_, i) => `p${i + 1}`).filter(() => chance(0.2))
  const t = await startTable({ folder, players, seed: seed * 10 + players, options, little })
  const room = () => t.room.getState()
  const places = []
  const expected = {}
  let ms = 0
  let plans = []
  let planned = -1
  let counted = -1
  const wait = time => { ms += time; t.wait(time) }

  // The points, worked out again from the cards and the votes as they are when the real answer comes.
  function countAgain() {
    const { status, stageNumber, game } = room()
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

  for (let step = 0; room().status === 'playing'; step++) {
    assert.ok(step < 3_000, `seed ${seed}: never ends`)
    const { stageNumber, lastNow } = room()
    const game = t.state()
    if (planned !== stageNumber) {
      planned = stageNumber
      const seconds = { write: [8, 45], choose: [4, 20] }[game.phase]
      plans = !seconds ? [] : game.who
        .map(id => ({ id, at: lastNow + between(random, ...seconds) * paceOf(Number(id.slice(1)), random) * 1000 }))
        .sort((a, b) => a.at - b.at)
      if (game.phase === 'choose') places.push([game.cards.findIndex(card => card.real), game.cards.length])
    }
    const due = t.room.nextDeadline()
    if (plans.length === 0 || plans[0].at >= due) wait(Math.max(0, due - lastNow))
    else {
      const { id, at } = plans.shift()
      wait(Math.max(0, at - lastNow))
      if (room().stageNumber === stageNumber && t.players().includes(id) && !(trouble && chance(0.08))) tap(id, stageNumber)
    }
    countAgain()
    if (trouble && chance(0.08) && room().status === 'playing') bother()
  }

  function tap(id, stageNumber) {
    const game = t.state()
    if (game.phase === 'write' && game.ready[id]) t.act(id, 'pick', { n: Math.floor(random() * 3) })
    else if (game.phase === 'write') {
      let text = OWN[Math.floor(random() * OWN.length)]
      if (chance(0.25)) text = t.act(id, 'idea').reply.idea
      if (chance(0.05)) text = game.questions[game.q].answer
      if (t.act(id, 'write', { text }).reply?.close) t.act(id, 'write', { text: 'something else' })
    } else if (game.phase === 'choose') {
      const open = game.cards.map((_, n) => n).filter(n => !game.cards[n].hidden && !game.cards[n].by.includes(id))
      // Some answers sound better than others, and everybody hears the same.
      const appeal = n => 1 + ((n * 7 + stageNumber * 5 + seed) % 5) ** 1.5
      let left = random() * open.reduce((sum, n) => sum + appeal(n), 0)
      const card = open.find(n => (left -= appeal(n)) < 0)
      if (card !== undefined) t.act(id, 'choose', { card })
    }
  }

  function bother() {
    const list = t.players()
    const id = list[Math.floor(random() * list.length)]
    const what = Math.floor(random() * 8)
    if (what === 0 && list.length < 8) t.join()
    else if (what === 1 && list.length > 3) t.leave(id)
    else if (what === 2) t.lock(id)
    else if (what === 3) t.unlock(id)
    else if (what === 4 && chance(0.3)) t.skip()
    else if (what === 5) t.act(id, 'hide', { card: Math.floor(random() * 9) })
    else if (what === 6) t.act(id, 'choose', { card: Math.floor(random() * 9) })
    else t.act(id, 'write', { text: 'at any time' })
  }

  const { lastResult } = room()
  assert.ok(['completed', 'too-few-players'].includes(lastResult.endReason), lastResult.endReason)
  if (lastResult.endReason === 'completed') {
    for (const [id, score] of Object.entries(t.scores())) assert.equal(score, expected[id] ?? 0, `seed ${seed}: points of ${id}`)
  }
  return { ms, places, reason: lastResult.endReason, scores: lastResult.standings.map(({ score }) => score) }
}

const LENGTH = [5 * 60_000, 9 * 60_000]
const minutes = ms => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

for (let players = 3; players <= 8; players++) {
  test(`${EACH} games with ${players} players: they end, the points add up, the length fits`, async () => {
    const lengths = []
    const places = new Map()
    let lead = 0
    for (let seed = 1; seed <= EACH; seed++) {
      await play(seed, players, { trouble: true, options: { questions: ['three', 'five', 'eight'][seed % 3] } })
      const calm = await play(seed, players, { trouble: false })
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
  assert.ok(questions.length >= 5)
  assert.equal(new Set(questions.map(({ question }) => question)).size, questions.length)
  for (const { question: text, answer, accept, decoys } of questions) {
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

test('real, shortened, one more or one less: nearly the real answer never gets on the board', () => {
  const other = text => (/[^s]s$/.test(text) ? text.slice(0, -1) : `${text}s`)
  for (const { answer, accept } of questions) {
    const right = [answer, ...accept]
    const refused = text => assert.equal(tooClose(text, right), true, `${text}, for ${right.join(', ')}`)
    for (const text of right) for (const near of [text, `real ${text}`, `the big ${text}`, `${text} thing`]) refused(near)
    refused(other(answer))
    refused(`real ${other(answer)}`)
    for (const word of shown(answer).split(/[ -]/)) if (word !== 'THE') refused(word)
  }
})

test('no silly answer comes twice in a game', () => {
  const seats = [1, 2, 3].map(n => ({ id: `p${n}`, connected: true, away: false, little: n > 1, crown: n === 1 }))
  const random = mulberry32(5)
  let { state } = rules.start({ seats, options: { questions: 'eight' }, data, used: [], now: 0, random })
  const seen = []
  while (state.phase === 'write') {
    seen.push(...Object.values(state.ready).flat().filter(text => data.silly.answers.includes(text)))
    state = rules.skip(state, { seats, now: 0, random }).state
  }
  assert.deepEqual([seen.length, new Set(seen).size], [16, 16])
})

test('the real answer has its small word back once it is out, and not on its card', () => {
  const withArticle = questions.filter(({ answer }) => /^(an?|the) /.test(answer))
  assert.ok(withArticle.length > 0)
  const seats = [1, 2, 3].map(n => ({ id: `p${n}`, connected: true, away: false, little: false, crown: n === 1 }))
  for (const one of withArticle) {
    const random = mulberry32(5)
    const on = state => rules.advance(state, { seats, now: 0, random }).state
    let state = on(rules.start({ seats, options: {}, data: { ...data, questions: [one] }, used: [], now: 0, random }).state)
    const cards = rules.tv(state, { seats }).cards.map(({ text }) => text)
    assert.ok(cards.includes(one.answer.toUpperCase().replace(/^(AN?|THE) /, '')))
    assert.ok(cards.every(text => !/^(AN?|THE) /.test(text)))
    while (rules.tv(state, { seats }).step?.beat !== 'real') state = on(state)
    assert.equal(rules.tv(state, { seats }).step.text, one.answer.toUpperCase())
    assert.equal(rules.phone(state, { seats, player: seats[0] }).step.text, one.answer.toUpperCase())
    assert.doesNotMatch(one.question, /\b(an?|the) ___/i)
  }
})

test('a little player is never offered a silly answer that is nearly right', async () => {
  const { answers } = data.silly
  assert.ok(allDifferent(answers))
  assert.ok(answers.every(silly => [...silly].length <= 30))
  const random = mulberry32(5)
  for (const one of questions) {
    const right = [one.answer, ...one.accept]
    assert.ok(answers.filter(silly => !tooClose(silly, right)).length >= 16, one.answer)
    assert.equal(answers.some(silly => one.decoys.some(decoy => same(decoy, silly))), false)
    const seats = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ id: `p${n}`, connected: true, away: false, little: true, crown: n === 1 }))
    const { state } = rules.start({ seats, options: {}, data: { ...data, questions: [one] }, used: [], now: 0, random })
    const offered = Object.values(state.ready).flat()
    assert.equal(offered.length, 24)
    for (const text of offered) assert.equal(tooClose(text, right), false, `${text}, for ${one.answer}`)
    assert.equal(new Set(offered.filter(text => answers.includes(text))).size, 8)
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
