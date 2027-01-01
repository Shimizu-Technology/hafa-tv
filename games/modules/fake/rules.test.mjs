import assert from 'node:assert/strict'
import test from 'node:test'
import { WAIT_MS } from '../../standstill.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const FAKES = ['Purple sock', 'Loud lizard', 'Tiny trumpet', 'Fried boot', 'Wet guitar', 'Slow rocket', 'Kind shark', 'Bald mop']

async function table({ players = 3, little = [], ...more } = {}) {
  const room = await startTable({ folder: new URL('.', import.meta.url), players, little: little.map(n => `p${n}`), ...more })
  const t = {
    ...room,
    act: (n, action, fields) => room.act(`p${n}`, action, fields),
    late: (n, action, fields, stage) => room.act(`p${n}`, action, fields, stage),
    write: (n, text = FAKES[n - 1]) => t.act(n, 'write', { text }),
    choose: (n, card) => t.act(n, 'choose', { card }),
    phone: n => room.phone(`p${n}`),
    game: () => room.room.getState().game?.state,
    due: room.waitForDeadline,
    until: phase => { while (t.game() && t.game().phase !== phase) t.due() },
    beat: name => { while (t.game().phase === 'show' && t.game().steps[t.game().step].beat !== name) t.due() },
    // Where things are, for the test only.
    real: () => t.game().cards.findIndex(card => card.real),
    cardOf: n => t.game().cards.findIndex(card => card.by.includes(`p${n}`)),
  }
  return t
}
const refused = (result, code) => assert.deepEqual([result.ok, result.code], [false, code])
const writeAll = (t, players = 3) => { for (let n = 1; n <= players; n++) assert.ok(t.write(n).ok) }

test('one question from the first word to the points', async () => {
  const t = await table()
  assert.deepEqual([t.tv().phase, t.tv().pill, t.tv().durationMs, t.view().timeLeftMs], ['write', 'Question 1 of 5', 50_000, 50_000])
  assert.deepEqual(t.write(1).reply, { close: false })
  assert.deepEqual([t.tv().done, t.phone(2).waiting, t.phone(1).mine], [['p1'], ['p2', 'p3'], 'PURPLE SOCK'])
  t.write(2)
  t.write(3)

  // Everybody is done: on at once.
  assert.deepEqual([t.tv().phase, t.tv().cards.length, t.view().timeLeftMs], ['choose', 4, 25_000])
  t.choose(1, t.real())
  t.choose(2, t.cardOf(1))
  assert.deepEqual([t.tv().done, t.phone(1).choice, t.phone(2).own], [['p1', 'p2'], t.real(), t.cardOf(2)])
  t.choose(3, t.cardOf(1))

  // The two nobody chose, then the one that fooled two, then the real one.
  const real = t.game().cards[t.real()].text
  const seen = []
  while (t.game().phase === 'show') {
    const { beat, text, by, fell, gains } = t.tv().step
    seen.push([beat, text, by, fell, gains])
    t.due()
  }
  assert.deepEqual(seen.slice(0, 2).map(([beat, , by, fell]) => [beat, by.length, fell]), [['writer', 1, []], ['writer', 1, []]])
  assert.deepEqual(seen.slice(2), [
    ['fell', 'PURPLE SOCK', undefined, ['p2', 'p3'], undefined],
    ['writer', 'PURPLE SOCK', ['p1'], ['p2', 'p3'], undefined],
    ['drum', undefined, undefined, [], undefined],
    ['real', real, undefined, ['p1'], { p1: 4 }],
  ])
  assert.deepEqual([t.tv().phase, t.tv().gains, t.scores()], ['board', { p1: 4 }, { p1: 4, p2: 0, p3: 0 }])
  t.due()
  assert.deepEqual([t.tv().phase, t.tv().pill], ['write', 'Question 2 of 5'])
})

test('the last question counts double and says so, and then somebody wins', async () => {
  const t = await table({ options: { questions: 'three' } })
  for (let q = 1; q <= 3; q++) {
    assert.deepEqual([t.tv().pill, t.tv().double], [`Question ${q} of 3`, q === 3])
    writeAll(t)
    t.choose(1, t.real())
    t.choose(2, t.cardOf(1))
    t.choose(3, t.cardOf(2))
    t.until(q === 3 ? 'over' : 'board')
    if (q < 3) { assert.equal(t.tv().nextDouble, q === 2); t.due() }
  }
  const { stage, standings, moment } = t.view()
  assert.equal(stage, 'results')
  assert.deepEqual(standings.map(({ id, place, score }) => [id, place, score]), [['p1', 1, 12], ['p2', 2, 4], ['p3', 3, 0]])
  assert.deepEqual(moment, { text: 'Fooled 3, found 3 real answers!', ids: ['p1'] })
})

test('almost the real answer is refused, and only that player hears of it', async () => {
  const t = await table()
  const { answer, accept } = t.game().questions[0]
  const others = () => JSON.stringify([t.view(), t.phone(2), t.phone(3)])
  const before = others()
  for (const text of [answer, answer.toUpperCase(), `the ${answer}s`, `"${answer}!"`, accept[0]]) {
    assert.deepEqual(t.write(1, text).reply, { close: true }, text)
  }
  assert.equal(others(), before)
  assert.equal(t.phone(1).mine, null)
  t.write(1, 'My own idea')
  assert.equal(t.phone(1).mine, 'MY OWN IDEA')
  // A later try that is too close leaves the good one standing.
  t.write(1, answer)
  assert.equal(t.phone(1).mine, 'MY OWN IDEA')
})

test('the same made-up answer is one card, both get the credit and neither can choose it', async () => {
  const t = await table({ players: 4 })
  t.write(1, 'the Mango!')
  t.write(2, 'MANGOES')
  t.write(3)
  t.write(4)
  assert.equal(t.tv().cards.filter(({ text }) => text.startsWith('MANGO')).length, 1)
  assert.equal(t.phone(1).own, t.phone(2).own)
  refused(t.choose(1, t.cardOf(1)), 'bad-choice')
  refused(t.choose(2, t.cardOf(1)), 'bad-choice')
  for (const n of [3, 4]) t.choose(n, t.cardOf(1))
  t.due()
  t.beat('writer')
  while (t.tv().step.fell.length === 0) t.due()
  t.due()
  assert.deepEqual(t.tv().step.by, ['p1', 'p2'])
  t.until('board')
  assert.deepEqual(t.scores(), { p1: 2, p2: 2, p3: 0, p4: 0 })
})

test('decoys fill up to four cards, and stand in for whoever did not write, for nobody', async () => {
  const t = await table({ players: 5 })
  t.write(1)
  t.wait(50_000)
  assert.equal(t.tv().phase, 'choose')
  assert.equal(t.game().cards.length, 6)
  assert.equal(t.phone(3).own, null)
  const decoy = t.game().cards.findIndex(card => !card.real && card.by.length === 0)
  for (let n = 1; n <= 5; n++) t.choose(n, decoy)
  while (t.tv().step.beat !== 'writer' || t.tv().step.fell.length === 0) t.due()
  assert.deepEqual([t.tv().step.by, t.tv().step.ours], [[], true])
  t.until('board')
  assert.deepEqual(Object.values(t.scores()), [0, 0, 0, 0, 0])

  // Two who write the same with three playing: one card, the real one, and two more.
  const u = await table()
  u.write(1, 'same')
  u.write(2, 'Same')
  u.write(3, 'SAME.')
  assert.equal(u.tv().cards.length, 4)
})

test('"Give me one" gives a decoy that nobody else was shown, and the same one again', async () => {
  const t = await table({ players: 4 })
  const ideas = [1, 2, 3, 4].map(n => t.act(n, 'idea').reply.idea)
  assert.equal(new Set(ideas).size, 4)
  t.write(1, ideas[0])
  assert.equal(t.act(1, 'idea').reply.idea, ideas[0])
  t.write(3) // Something else in between, so the room doesn't take it for the same tap again.
  assert.equal(t.act(3, 'idea').reply.idea, ideas[2])
  assert.equal(t.phone(1).mine, ideas[0].toUpperCase())
  assert.equal(JSON.stringify([t.tv(), t.phone(2)]).includes(ideas[0].toUpperCase()), false)
})

test('a decoy that somebody was offered is the last one to be put in', async () => {
  for (let seed = 1; seed <= 30; seed++) {
    const t = await table({ seed })
    const { idea } = t.act(1, 'idea').reply
    t.write(1, 'Something else')
    t.write(2)
    t.wait(50_000)
    assert.equal(t.game().cards.some(({ text }) => text === idea.toUpperCase()), false)
  }
})

test('a little player taps one of three and never types', async () => {
  const t = await table({ little: [2] })
  const { ready, mine } = t.phone(2)
  assert.deepEqual([ready.length, new Set(ready).size, mine], [3, 3, null])
  assert.equal(Object.hasOwn(t.phone(1), 'ready'), false)
  refused(t.write(2, 'typed'), 'not-you')
  refused(t.act(2, 'idea'), 'not-you')
  refused(t.act(1, 'pick', { n: 0 }), 'not-you')
  refused(t.act(2, 'pick', { n: 3 }), 'bad-fields')
  t.act(2, 'pick', { n: 0 })
  t.act(2, 'pick', { n: 1 }) // Changed their mind.
  assert.equal(t.phone(2).mine, ready[1])
  assert.equal(JSON.stringify(t.view()).includes('ittle'), false)
  t.write(1)
  t.write(3)
  assert.equal(t.game().cards[t.cardOf(2)].text, ready[1])
  // The switch counts from the next question.
  t.room.dispatch({ type: 'set-little', tokenHash: 'token-p1', targetPlayerId: 'p1', little: true }, t.room.getState().lastNow)
  t.until('board')
  t.due()
  assert.equal(t.phone(1).ready.length, 3)
})

test('what anyone typed looks the same on every screen: capitals, marks and "a" in front are gone', async () => {
  const t = await table({ players: 6 })
  const typed = ['  a big   BOAT. ', '“the Boat”', '- boats?!', 'uncle’s boat', "guma'", 'mañåna']
  typed.forEach((text, i) => assert.ok(t.write(i + 1, text).ok, text))
  const texts = t.tv().cards.map(({ text }) => text)
  for (const text of ['BIG BOAT', 'BOAT', "UNCLE'S BOAT", "GUMA'", 'MAÑÅNA']) assert.ok(texts.includes(text), text)
  assert.ok(texts.every(text => text === text.toUpperCase()))
  assert.equal(texts.length, 6)
})

test('votes: once each, changed while there is time, never your own, never a card that is not there', async () => {
  const t = await table()
  refused(t.choose(1, 0), 'not-now')
  writeAll(t)
  refused(t.write(1, 'late'), 'not-now')
  refused(t.choose(1, t.cardOf(1)), 'bad-choice')
  refused(t.choose(1, 7), 'bad-choice')
  refused(t.choose(1, 9), 'bad-fields')
  t.choose(1, t.real())
  t.choose(1, t.cardOf(2))
  t.choose(1, t.real())
  t.choose(2, t.real())
  assert.equal(t.phone(1).choice, t.real())
  t.wait(25_000) // The third one never chose.
  assert.equal(t.tv().phase, 'show')
  t.until('board')
  assert.deepEqual(t.scores(), { p1: 2, p2: 2, p3: 0 })
})

test('Hide greys the card out, gives its votes back, and earns its writer nothing', async () => {
  const t = await table({ players: 4 })
  writeAll(t, 4)
  const bad = t.cardOf(3)
  t.choose(1, bad)
  t.choose(2, bad)
  refused(t.act(2, 'hide', { card: bad }), 'not-you')
  refused(t.act(1, 'hide', { card: 8 }), 'bad-choice')
  assert.ok(t.act(1, 'hide', { card: bad }).ok)
  const everything = () => JSON.stringify([t.view(), ...[1, 2, 3, 4].map(n => t.phone(n)), t.room.getState().game])
  assert.equal(everything().includes('TINY'), false)
  assert.deepEqual([t.tv().cards[bad], t.tv().done, t.phone(1).choice], [{ hidden: true }, [], null])
  refused(t.choose(1, bad), 'bad-choice')
  t.choose(1, t.real())
  refused(t.act(1, 'hide', { card: bad }), 'bad-choice')
  t.choose(2, t.cardOf(1))
  t.choose(3, t.real())
  t.choose(4, t.real())
  while (t.game().phase === 'show') { assert.notEqual(t.game().steps[t.game().step].card, bad); t.due() }
  assert.deepEqual(t.scores(), { p1: 3, p2: 0, p3: 2, p4: 2 })
})

test('hiding the real answer looks like any other, and it still comes at the end', async () => {
  const t = await table()
  writeAll(t)
  t.choose(2, t.real())
  const real = t.real()
  assert.ok(t.act(1, 'hide', { card: real }).ok)
  assert.deepEqual([t.tv().cards[real], t.phone(2).choice], [{ hidden: true }, null])
  t.wait(25_000)
  t.beat('real')
  assert.equal(t.tv().step.text, t.game().questions[0].answer.toUpperCase())
})

test('fewer than two cards left: the real answer, and no points', async () => {
  const t = await table()
  writeAll(t)
  t.choose(2, t.real())
  for (let n = 0; n < 4; n++) if (n !== t.real()) t.act(1, 'hide', { card: n })
  assert.equal(t.tv().phase, 'show')
  t.beat('real')
  assert.deepEqual([t.tv().step.counts, t.tv().step.gains], [false, {}])
  t.until('board')
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0 })
})

test('a card can still go while it is being shown, but not before', async () => {
  const t = await table()
  writeAll(t)
  for (const n of [2, 3]) t.choose(n, t.cardOf(1))
  t.choose(1, t.cardOf(2))
  const [first] = t.game().steps
  const later = t.game().steps.at(-3).card
  refused(t.act(1, 'hide', { card: later }), 'bad-choice')
  refused(t.act(1, 'hide', { card: t.real() }), 'bad-choice')
  assert.deepEqual([t.phone(1).canHide, Object.hasOwn(t.phone(2), 'canHide')], [first.card, false])
  while (t.game().steps[t.game().step].card !== later) t.due()
  assert.equal(t.tv().step.text, 'PURPLE SOCK')
  t.act(1, 'hide', { card: later })
  assert.equal(t.tv().step.beat, 'drum')
  assert.equal(JSON.stringify([t.tv(), t.phone(2)]).includes('PURPLE'), false)
  t.until('board')
  assert.equal(t.scores().p1, 0)
})

test('Skip gives no points and goes to the next question; there is none while the answers are shown', async () => {
  const t = await table({ options: { questions: 'three' } })
  assert.ok(t.skip().ok)
  assert.equal(t.tv().pill, 'Question 2 of 3')
  writeAll(t)
  t.choose(1, t.real())
  assert.ok(t.skip().ok)
  assert.deepEqual([t.tv().pill, t.scores().p1], ['Question 3 of 3', 0])
  writeAll(t)
  t.wait(25_000)
  refused(t.skip(), 'not-now')
  assert.equal(t.view('p1').canSkip, false)
  t.until('over')
  assert.equal(t.view().stage, 'results')
})

test('a latecomer waits for the next question', async () => {
  const t = await table()
  t.join()
  assert.equal(t.phone(4), null)
  refused(t.write(4), 'not-you')
  writeAll(t)
  assert.equal(t.phone(4), null)
  refused(t.choose(4, 0), 'not-you')
    t.until('board')
  t.due()
  assert.deepEqual([t.phone(4).phase, t.phone(4).waiting.length], ['write', 4])
})

test('someone who leaves is not waited for, and their card stays without a name', async () => {
  const t = await table({ players: 5 })
  for (const n of [1, 2, 3, 4]) t.write(n)
  t.leave('p5')
  assert.equal(t.tv().phase, 'choose')
  const theirs = t.cardOf(4)
  t.choose(4, t.cardOf(1))
  for (const n of [1, 2]) t.choose(n, theirs)
  t.leave('p4')
  assert.equal(t.tv().phase, 'choose')
  t.choose(3, theirs)
  while (t.game().steps[t.game().step].card !== theirs) t.due()
  t.due()
  assert.deepEqual([t.tv().step.text, t.tv().step.by, t.tv().step.ours], ['FRIED BOOT', [], false])
  t.until('board')
  assert.equal(JSON.stringify(t.tv()).includes('p4'), false)
})

// Everyone writes, and then: who chooses whose card. 0 is the real answer.
function vote(t, votes) {
  writeAll(t, t.players().length)
  for (const [n, whose] of votes) assert.ok(t.choose(n, whose === 0 ? t.real() : t.cardOf(whose)).ok)
}

test('somebody who leaves while people choose takes their vote with them', async () => {
  const t = await table({ players: 5 })
  vote(t, [[4, 1], [5, 1]])
  t.leave('p4')
  assert.deepEqual(t.tv().done, ['p5'])
  for (const n of [1, 2, 3]) t.choose(n, t.real())
  t.beat('fell')
  assert.deepEqual([t.tv().step.fell, t.tv().step.gone], [['p5'], 0])
  t.beat('real')
  assert.deepEqual(t.tv().step.gains, { p1: 3, p2: 2, p3: 2 })
  assert.deepEqual(t.scores(), { p1: 3, p2: 2, p3: 2, p5: 0 })
})

test('a card that only somebody who has left believed is one that nobody believed', async () => {
  const t = await table({ players: 4 })
  vote(t, [[4, 1], [1, 0], [2, 0]])
  t.leave('p4')
  t.choose(3, t.real())
  const card = t.cardOf(1)
  assert.deepEqual(t.game().steps.filter(step => step.card === card).map(({ beat }) => beat), ['writer'])
})

test('a vote still counts when its voter leaves during the showing, on every screen and in the points', async () => {
  const t = await table({ players: 5 })
  vote(t, [[4, 1], [5, 1], [1, 0], [2, 0], [3, 0]])
  t.beat('fell')
  assert.deepEqual([t.tv().step.fell, t.tv().step.gone], [['p4', 'p5'], 0])
  t.leave('p4')
  for (const view of [t.tv(), t.phone(1), t.phone(5)]) assert.deepEqual([view.step.fell, view.step.gone], [['p5'], 1])
  t.beat('writer')
  assert.deepEqual([t.tv().step.fell, t.tv().step.gone], [['p5'], 1])
  t.leave('p5')
  assert.deepEqual([t.tv().step.fell, t.tv().step.gone], [[], 2])
  assert.equal(JSON.stringify([t.tv(), t.phone(1)]).includes('"p4"'), false)
  t.beat('real')
  assert.equal(t.phone(1).step.gain, 4)
  assert.deepEqual(t.scores(), { p1: 4, p2: 2, p3: 2 })
})

test('nobody who has left can win, whenever they leave', async () => {
  // p4 fools two people and finds the real answer. p3 only finds it.
  const best = [[1, 4], [2, 4], [4, 0], [3, 0]]
  for (const when of ['choose', 'show', 'real', 'board']) {
    const t = await table({ players: 4, options: { questions: 'three' } })
    writeAll(t, 4)
    for (const [n, whose] of best.slice(0, 3)) t.choose(n, whose === 0 ? t.real() : t.cardOf(whose))
    if (when === 'choose') t.leave('p4')
    t.choose(3, t.real())
    if (when === 'real') t.beat('real')
    if (when === 'board') t.until('board')
    if (when !== 'choose') t.leave('p4')
    t.until('board')
    assert.equal(Object.hasOwn(t.game().tally, 'p4'), false, when)
    t.until('over')
    const { moment, standings } = t.room.getState().lastResult
    assert.equal(moment.text, 'Fell for nothing: 1 real answer!', when)
    assert.deepEqual([moment.ids, standings[0].id], [['p3'], 'p3'], when)
  }
})

test('nothing can be taken away once the real answer is up, and a question about it closes', async () => {
  const t = await table({ players: 4 })
  vote(t, [[2, 1], [3, 1], [4, 1], [1, 0]])
  t.beat('writer')
  while (t.game().steps[t.game().step].card !== t.cardOf(1)) t.due()
  const card = t.cardOf(1)
  t.beat('drum')
  const open = t.room.getState().stageNumber // The page closes a question when this number changes.
  t.due()
  assert.equal(t.tv().step.beat, 'real')
  assert.ok(t.room.getState().stageNumber > open)
  refused(t.act(1, 'hide', { card }), 'not-now')
  assert.equal(t.late(1, 'hide', { card }, open).code, 'stale-stage')
  assert.equal(t.game().cards[card].hidden, false)
  assert.equal(t.scores().p1, 5)
})

test('a tap from the screen before counts for nothing, at every change', async () => {
  const t = await table()
  const stage = () => t.room.getState().stageNumber
  const isStale = (before, ...tap) => assert.equal(t.late(1, ...tap, before).code, 'stale-stage', tap[0])
  let before = stage()
  writeAll(t)
  assert.equal(t.tv().phase, 'choose')
  isStale(before, 'write', { text: 'too late' })
  before = stage()
  for (const n of [1, 2, 3]) t.choose(n, t.real())
  assert.equal(t.tv().phase, 'show')
  isStale(before, 'choose', { card: t.cardOf(2) })
  t.beat('real')
  before = stage()
  t.due()
  assert.equal(t.tv().phase, 'board')
  isStale(before, 'hide', { card: t.cardOf(2) })
  before = stage()
  t.due()
  assert.equal(t.tv().phase, 'write')
  isStale(before, 'write', { text: 'too early' })
})

test('someone who is away is not waited for, and comes back to the same thing', async () => {
  const t = await table({ players: 4 })
  for (const n of [1, 2, 3]) t.write(n)
  t.lock('p1')
  t.unlock('p1')
  assert.equal(t.phone(1).mine, 'PURPLE SOCK')
  t.lock('p4')
  t.wait(10_000)
  assert.equal(t.tv().phase, 'choose')
  t.unlock('p4')
  assert.deepEqual([t.phone(4).phase, t.phone(4).own], ['choose', null])
  assert.ok(t.choose(4, t.real()).ok)
})

test('fewer than three players end the game kindly', async () => {
  const t = await table()
  t.leave('p2')
  assert.deepEqual([t.view().stage, t.view().endMessage], ['results', 'Fake Answer needs 3 players.'])
  const u = await table()
  u.lock('p2')
  u.wait(10_000 + WAIT_MS - 1)
  assert.equal(u.view().stage, 'playing')
  u.wait(1)
  assert.equal(u.view().stage, 'results')
})

test('the longest answers from eight people fit', async () => {
  const t = await table({ players: 8, little: [8] })
  // Letters that grow when they are made capital, in four bytes each, and an animal that isn't a letter.
  const long = n => `${n}${'\u{10428}'.repeat(28)}W`
  for (let n = 1; n <= 7; n++) assert.ok(t.write(n, long(n)).ok)
  t.act(8, 'pick', { n: 0 })
  assert.equal(t.tv().cards.length, 9)
  for (let n = 1; n <= 8; n++) t.choose(n, t.real())
  t.until('board')
  const u = await table({ players: 8 })
  for (let n = 1; n <= 8; n++) assert.ok(u.write(n, `${n}${'ΐ'.repeat(29)}`).ok)
  assert.equal(u.tv().phase, 'choose')
})

test('relaxed gives more time, and a game has as many questions as it says', async () => {
  const t = await table({ options: { questions: 'eight', time: 'relaxed' } })
  assert.deepEqual([t.tv().pill, t.tv().durationMs], ['Question 1 of 8', 80_000])
  writeAll(t)
  assert.equal(t.tv().durationMs, 40_000)
  assert.equal(new Set(t.game().questions.map(one => one.question)).size, 8)
})

test('the ending says why, whoever wins', async () => {
  const seats = [{ id: 'p1' }, { id: 'p2' }]
  const end = tally => rules.finished({ phase: 'over', tally }, { seats, early: false }).moment
  const one = (fooled, found, points) => ({ fooled, found, points })
  assert.equal(rules.finished({ phase: 'show', tally: {} }, { seats, early: false }), null)
  assert.deepEqual(end({ p1: one(0, 0, 0) }), { text: 'Nobody fooled anybody. Rematch!', ids: [] })
  assert.equal(end({ p1: one(1, 0, 1), p2: one(0, 1, 2) }).text, 'Fell for nothing: 1 real answer!')
  assert.equal(end({ p1: one(4, 0, 4), p2: one(0, 1, 2) }).text, 'Fooled people 4 times!')
  assert.equal(end({ p1: one(2, 0, 2), p2: one(0, 1, 2) }).text, 'Too tricky to beat each other!')
  assert.ok(end({ p1: one(56, 8, 99) }).text.length <= 40)
})

test('when every question is skipped nobody has a place', async () => {
  const t = await table({ players: 3 })
  while (t.view().stage === 'playing') assert.ok(t.skip().ok)
  const { moment, standings } = t.room.getState().lastResult
  assert.deepEqual(moment, { text: 'No points this time. Rematch!', ids: [] })
  assert.deepEqual(standings.map(({ place, score }) => [place, score]), [[null, 0], [null, 0], [null, 0]])
})

test('when too many leave, the ending is for what was played, by those who are still there', async () => {
  const result = t => {
    const { moment, standings } = t.room.getState().lastResult
    return [moment?.text ?? null, moment?.ids ?? null, standings.map(({ id, score }) => [id, score])]
  }
  // p3 is far ahead and leaves.
  const t = await table({ players: 3 })
  vote(t, [[1, 3], [2, 3], [3, 0]])
  t.until('board')
  t.due()
  vote(t, [[1, 0], [2, 1], [3, 1]])
  t.until('board')
  assert.deepEqual(t.scores(), { p1: 4, p2: 0, p3: 4 })
  t.leave('p3')
  assert.deepEqual(result(t), ['Fooled 2, found 1 real answer!', ['p1'], [['p1', 4], ['p2', 0]]])

  // In the middle of the showing, that question gives nobody anything yet.
  const u = await table({ players: 3 })
  vote(u, [[1, 0], [2, 1], [3, 1]])
  u.leave('p2')
  assert.deepEqual(result(u), [null, null, [['p1', 0], ['p3', 0]]])
})

// ---- Secrets

const SEATS = [1, 2, 3, 4, 5].map(n => ({ id: `p${n}`, connected: true, away: false, little: n === 5, crown: n === 1 }))
// Made-up words, so a leaked one is found wherever it turns up.
const NAMES = ['zubel', 'quorp', 'mivax', 'dorfin', 'blenk', 'tryggo']
const data = {
  questions: NAMES.map(name => ({
    id: `id-${name}`,
    about: 'world',
    question: `The ${name} is really a ___.`,
    answer: `${name}ito`,
    accept: [`old ${name}`],
    decoys: ['alta', 'bero', 'cymi', 'dask'].map(end => `${name}${end}`),
  })),
  silly: { answers: NAMES.map(name => `silly ${name}`) },
}
function pure(seed) {
  const more = { seats: SEATS, now: 0, random: mulberry32(seed) }
  return {
    ...more,
    state: rules.start({ ...more, options: {}, data, used: [] }).state,
    act: (state, n, action) => rules.act(state, { ...more, player: SEATS[n - 1], action }),
    due: state => rules.advance(state, more).state,
    tv: state => rules.tv(state, more),
    phone: (state, n) => rules.phone(state, { ...more, player: SEATS[n - 1] }),
  }
}

test("while people write, no screen has anybody's words, an idea or the real answer", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const t = pure(seed)
    let { state } = t
    for (const [n, action] of [[1, { type: 'write', text: FAKES[0] }], [2, { type: 'write', text: FAKES[1] }], [3, { type: 'idea' }], [5, { type: 'pick', n: 1 }]]) {
      state = t.act(state, n, action).state
    }
    const { answer, accept, decoys } = state.questions[0]
    const secret = [...state.questions.map(({ id }) => id), answer, ...accept, ...decoys, 'silly', 'Purple', 'Loud', ...state.questions.slice(1).map(one => one.question)]
    const check = (view, own) => {
      const bytes = JSON.stringify(view).toUpperCase()
      for (const text of secret) if (text !== own) assert.equal(bytes.includes(text.toUpperCase()), false, text)
    }
    check(t.tv(state))
    check(t.phone(state, 1), 'Purple')
    check(t.phone(state, 3))
    check(t.phone(state, 4))
  }
})

// The strongest check there is: turn round which card is real and who wrote what. If any view changed by
// one byte, that byte would be telling.
test('which card is real and who wrote it change nothing that is sent before the reveal', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const t = pure(seed)
    let { state } = t
    for (const n of [1, 2, 3]) state = t.act(state, n, { type: 'write', text: FAKES[n] }).state
    state = t.due(state)
    assert.equal(state.phase, 'choose')
    if (seed % 2) state = t.act(state, 1, { type: 'choose', card: state.cards.findIndex(card => !card.by.includes('p1')) }).state
    if (seed % 3 === 0) state = t.act(state, 1, { type: 'hide', card: seed % 5 }).state

    // p5 wrote nothing. What p5, the TV and the crown player's Hide show, for every other way to share out the roles.
    const all = way => JSON.stringify([t.tv(way), t.phone(way, 5), rules.deadline(way), way.cards.map((_, card) => {
      const { refuse, reply, state: next } = t.act(way, 1, { type: 'hide', card })
      return [refuse, reply, next && t.tv(next)]
    })])
    const roles = state.cards.map(({ real, by }) => ({ real, by }))
    for (let turn = 1; turn < roles.length; turn++) {
      const cards = state.cards.map((card, i) => ({ ...card, ...roles[(i + turn) % roles.length] }))
      assert.equal(all({ ...state, cards }), all(state))
    }
  }
})

test('while the answers are shown, the writer and the real one only come at their moment', async () => {
  const t = await table({ players: 5 })
  writeAll(t, 5)
  const real = t.game().cards[t.real()].text
  for (const n of [2, 3]) t.choose(n, t.cardOf(1))
  for (const n of [1, 4, 5]) t.choose(n, t.real())
  const shownSoFar = new Set()
  while (t.game().phase === 'show') {
    const { beat, card } = t.game().steps[t.game().step]
    if (beat !== 'drum') shownSoFar.add(t.game().cards[card].text)
    const all = JSON.stringify([t.tv(), ...[1, 2, 3, 4, 5].map(n => t.phone(n))])
    if (beat !== 'real') assert.equal(all.includes(real), false)
    for (const { text } of t.game().cards) if (!shownSoFar.has(text)) assert.equal(all.includes(text), false, text)
    if (beat === 'fell') for (const view of [t.tv(), t.phone(2)]) assert.equal(Object.hasOwn(view.step, 'by') || Object.hasOwn(view.step, 'ours'), false)
    if (beat !== 'real') assert.equal(all.includes('gain'), false)
    t.due()
  }
})
