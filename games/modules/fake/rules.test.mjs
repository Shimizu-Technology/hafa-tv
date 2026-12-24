import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { SHORT_OF_PLAYERS_MS } from '../../module-game.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { makeKidsPack, mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'game.json'), 'utf8'))


// Made-up words, so a leaked one is found wherever it turns up.
const NAMES = ['zubel', 'quorp', 'mivax', 'dorfin', 'blenk', 'tryggo', 'wampus', 'sploon']
const data = {
  questions: { questions: NAMES.map(name => ({
    text: `The ${name} is really a ___.`,
    answer: `${name}ito`,
    accept: [`old ${name}`],
    decoys: ['alta', 'bero', 'cymi', 'dask'].map(end => `${name}${end}`),
  })) },
  silly: { answers: NAMES.map(name => `silly ${name}`) },
}
const FAKES = ['Purple sock', 'Loud lizard', 'Tiny trumpet', 'Fried boot', 'Wet guitar', 'Slow rocket', 'Kind shark', 'Bald mop']

export function table({ players = 3, little = [], options = {}, seed = 7, rulesUsed = rules } = {}) {
  let now = 1_000
  const settings = { questions: 'five', time: 'normal', ...options }
  const fixed = { ...rulesUsed, start: more => rulesUsed.start({ ...more, options: settings }) }
  const room = createRoom({ now, random: mulberry32(seed), packs: [makeKidsPack()], modules: [{ manifest, rules: fixed, data }] })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now)
  const stage = () => room.getState().stageNumber
  const join = n => run({ type: 'join', code, tokenHash: `t${n}`, avatar: DEFAULT_AVATARS[n - 1], connectionId: `c${n}`, little: little.includes(n) })
  for (let n = 1; n <= players; n++) assert.ok(join(n).ok)
  const started = run({ type: 'start-game', tokenHash: 't1', game: 'fake', stage: stage() })
  assert.ok(started.ok, started.message)
  const t = {
    room, run, stage, join,
    game: () => room.getState().game?.state,
    act: (n, action, fields = {}, at = stage()) => run({ type: 'act', tokenHash: `t${n}`, stage: at, action, fields }),
    write: (n, text = FAKES[n - 1]) => t.act(n, 'write', { text }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    due: () => t.wait(Math.max(0, room.nextDeadline() - now)),
    until: phase => { while (t.game() && t.game().phase !== phase) t.due() },
    view: () => room.view({ role: 'tv' }, now),
    tv: () => room.view({ role: 'tv' }, now).panel,
    phone: n => room.view({ role: 'player', tokenHash: `t${n}` }, now).panel,
    leave: n => run({ type: 'leave', tokenHash: `t${n}` }),
    scores: () => Object.fromEntries(room.getState().players.map(p => [p.id, p.score])),
    // Where things are, for the test only.
    real: () => t.game().cards.findIndex(card => card.real),
    cardOf: n => t.game().cards.findIndex(card => card.by.includes(`p${n}`)),
    choose: (n, card) => t.act(n, 'choose', { card }),
    beat: name => { while (t.game().phase === 'show' && t.game().steps[t.game().step].beat !== name) t.due() },
  }
  return t
}
const refused = (result, code) => assert.deepEqual([result.ok, result.code], [false, code])
const writeAll = (t, players = 3) => { for (let n = 1; n <= players; n++) assert.ok(t.write(n).ok) }

test('one question from the first word to the points', () => {
  const t = table()
  assert.deepEqual([t.tv().phase, t.tv().q, t.tv().total, t.tv().durationMs, t.view().timeLeftMs], ['write', 1, 5, 50_000, 50_000])
  assert.deepEqual(t.write(1).reply, { reply: { close: false } })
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
  assert.deepEqual([t.tv().phase, t.tv().q], ['write', 2])
})

test('the last question counts double and says so, and then somebody wins', () => {
  const t = table({ options: { questions: 'three' } })
  for (let q = 1; q <= 3; q++) {
    assert.deepEqual([t.tv().q, t.tv().double], [q, q === 3])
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

test('almost the real answer is refused, and only that player hears of it', () => {
  const t = table()
  const { answer, accept } = t.game().questions[0]
  const others = () => JSON.stringify([t.view(), t.phone(2), t.phone(3)])
  const before = others()
  for (const text of [answer, answer.toUpperCase(), `the ${answer}s`, `"${answer}!"`, accept[0], `x${answer}`, `${accept[0]} of guam`]) {
    assert.deepEqual(t.write(1, text).reply, { reply: { close: true } }, text)
  }
  assert.equal(others(), before)
  assert.equal(t.phone(1).mine, null)
  t.write(1, 'My own idea')
  assert.equal(t.phone(1).mine, 'MY OWN IDEA')
  // A later try that is too close leaves the good one standing.
  t.write(1, answer)
  assert.equal(t.phone(1).mine, 'MY OWN IDEA')
})

test('the same made-up answer is one card, both get the credit and neither can choose it', () => {
  const t = table({ players: 4 })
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

test('decoys fill up to four cards, and stand in for whoever did not write, for nobody', () => {
  const t = table({ players: 5 })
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
  const u = table()
  u.write(1, 'same')
  u.write(2, 'Same')
  u.write(3, 'SAME.')
  assert.equal(u.tv().cards.length, 4)
})

test('"Give me one" gives a decoy that nobody else was shown, and the same one again', () => {
  const t = table({ players: 4 })
  const ideas = [1, 2, 3, 4].map(n => t.act(n, 'idea').reply.reply.idea)
  assert.equal(new Set(ideas).size, 4)
  t.write(1, ideas[0])
  assert.equal(t.act(1, 'idea').reply.reply.idea, ideas[0])
  assert.equal(t.phone(1).mine, ideas[0].toUpperCase())
  assert.equal(JSON.stringify([t.tv(), t.phone(2)]).includes(ideas[0].toUpperCase()), false)
})

test('a decoy that somebody was offered is the last one to be put in', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const t = table({ seed })
    const { idea } = t.act(1, 'idea').reply.reply
    t.write(1, 'Something else')
    t.write(2)
    t.wait(50_000)
    assert.equal(t.game().cards.some(({ text }) => text === idea.toUpperCase()), false)
  }
})

test('a little player taps one of three and never types', () => {
  const t = table({ little: [2] })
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
  t.run({ type: 'set-little', tokenHash: 't1', targetPlayerId: 'p1', little: true })
  t.until('board')
  t.due()
  assert.equal(t.phone(1).ready.length, 3)
})

test('what anyone typed looks the same on every screen: capitals, marks and "a" in front are gone', () => {
  const t = table({ players: 6 })
  const typed = ['  a big   BOAT. ', '“the Boat”', '- boats?!', 'uncle’s boat', "guma'", 'mañåna']
  typed.forEach((text, i) => assert.ok(t.write(i + 1, text).ok, text))
  const texts = t.tv().cards.map(({ text }) => text)
  for (const text of ['BIG BOAT', 'BOAT', "UNCLE'S BOAT", "GUMA'", 'MAÑÅNA']) assert.ok(texts.includes(text), text)
  assert.ok(texts.every(text => text === text.toUpperCase()))
  assert.equal(texts.length, 6)
})

test('votes: once each, changed while there is time, never your own, never a card that is not there', () => {
  const t = table()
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

test('Hide greys the card out, gives its votes back, and earns its writer nothing', () => {
  const t = table({ players: 4 })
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

test('hiding the real answer looks like any other, and it still comes at the end', () => {
  const t = table()
  writeAll(t)
  t.choose(2, t.real())
  const real = t.real()
  assert.ok(t.act(1, 'hide', { card: real }).ok)
  assert.deepEqual([t.tv().cards[real], t.phone(2).choice], [{ hidden: true }, null])
  t.wait(25_000)
  t.beat('real')
  assert.equal(t.tv().step.text, t.game().questions[0].answer.toUpperCase())
})

test('fewer than two cards left: the real answer, and no points', () => {
  const t = table()
  writeAll(t)
  t.choose(2, t.real())
  for (let n = 0; n < 4; n++) if (n !== t.real()) t.act(1, 'hide', { card: n })
  assert.equal(t.tv().phase, 'show')
  t.beat('real')
  assert.deepEqual([t.tv().step.counts, t.tv().step.gains], [false, {}])
  t.until('board')
  assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0 })
})

test('a card can still go while it is being shown, but not before', () => {
  const t = table()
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

test('Skip gives no points and goes to the next question; there is none while the answers are shown', () => {
  const t = table({ options: { questions: 'three' } })
  const skip = () => t.run({ type: 'skip', tokenHash: 't1', stage: t.stage() })
  assert.ok(skip().ok)
  assert.equal(t.tv().q, 2)
  writeAll(t)
  t.choose(1, t.real())
  assert.ok(skip().ok)
  assert.deepEqual([t.tv().q, t.scores().p1], [3, 0])
  writeAll(t)
  t.wait(25_000)
  refused(skip(), 'wrong-stage') // What the room calls it for the crown player.
  assert.equal(t.view().canSkip ?? false, false)
  t.until('over')
  assert.equal(t.view().stage, 'results')
})

test('a latecomer waits for the next question', () => {
  const t = table()
  t.join(4)
  assert.equal(t.phone(4), null)
  refused(t.write(4), 'not-you')
  writeAll(t)
  assert.equal(t.phone(4), null)
  refused(t.choose(4, 0), 'not-you')
  assert.equal(t.tv().who.length, 3)
  t.until('board')
  t.due()
  assert.deepEqual([t.phone(4).phase, t.tv().who.length], ['write', 4])
})

test('someone who leaves is not waited for, and their card stays without a name', () => {
  const t = table({ players: 5 })
  for (const n of [1, 2, 3, 4]) t.write(n)
  t.leave(5)
  assert.equal(t.tv().phase, 'choose')
  const theirs = t.cardOf(4)
  t.choose(4, t.cardOf(1))
  for (const n of [1, 2]) t.choose(n, theirs)
  t.leave(4)
  assert.equal(t.tv().phase, 'choose')
  t.choose(3, theirs)
  while (t.game().steps[t.game().step].card !== theirs) t.due()
  t.due()
  assert.deepEqual([t.tv().step.text, t.tv().step.by, t.tv().step.ours], ['FRIED BOOT', [], false])
  t.until('board')
  assert.equal(JSON.stringify(t.tv()).includes('p4'), false)
})

test('someone who is away is not waited for, and comes back to the same thing', () => {
  const t = table({ players: 4 })
  for (const n of [1, 2, 3]) t.write(n)
  t.run({ type: 'disconnect', tokenHash: 't1' })
  t.run({ type: 'connect', tokenHash: 't1' })
  assert.equal(t.phone(1).mine, 'PURPLE SOCK')
  t.run({ type: 'disconnect', tokenHash: 't4' })
  t.wait(10_000)
  assert.equal(t.tv().phase, 'choose')
  t.run({ type: 'connect', tokenHash: 't4' })
  assert.deepEqual([t.phone(4).phase, t.phone(4).own], ['choose', null])
  assert.ok(t.choose(4, t.real()).ok)
})

test('fewer than three players end the game kindly', () => {
  const t = table()
  t.leave(2)
  assert.deepEqual([t.view().stage, t.view().endMessage], ['results', 'Fake Answer needs 3 players.'])
  const u = table()
  u.run({ type: 'disconnect', tokenHash: 't2' })
  for (let i = 0; i < 20 && u.game(); i++) u.wait(5_000)
  assert.equal(u.view().stage, 'results')
  assert.ok(SHORT_OF_PLAYERS_MS < 100_000)
})

test('the longest answers from eight people fit', () => {
  const t = table({ players: 8, little: [8] })
  // Letters that grow when they are made capital, in four bytes each, and an animal that isn't a letter.
  const long = n => `${n}${'\u{10428}'.repeat(28)}W`
  for (let n = 1; n <= 7; n++) assert.ok(t.write(n, long(n)).ok)
  t.act(8, 'pick', { n: 0 })
  assert.equal(t.tv().cards.length, 9)
  for (let n = 1; n <= 8; n++) t.choose(n, t.real())
  t.until('board')
  const u = table({ players: 8 })
  for (let n = 1; n <= 8; n++) assert.ok(u.write(n, `${n}${'ΐ'.repeat(29)}`).ok)
  assert.equal(u.tv().phase, 'choose')
})

test('relaxed gives more time, and a game has as many questions as it says', () => {
  const t = table({ options: { questions: 'eight', time: 'relaxed' } })
  assert.deepEqual([t.tv().total, t.tv().durationMs], [8, 80_000])
  writeAll(t)
  assert.equal(t.tv().durationMs, 40_000)
  assert.equal(new Set(t.game().questions.map(({ text }) => text)).size, 8)
})

test('the ending says why, whoever wins', () => {
  const end = tally => rules.finished({ phase: 'over', tally }).moment
  const one = (fooled, found, points) => ({ fooled, found, points })
  assert.equal(rules.finished({ phase: 'show', tally: {} }), null)
  assert.deepEqual(end({}), { text: 'Nobody fooled anybody. Rematch!', ids: [] })
  assert.equal(end({ p1: one(1, 0, 1), p2: one(0, 1, 2) }).text, 'Fell for nothing: 1 real answer!')
  assert.equal(end({ p1: one(4, 0, 4), p2: one(0, 1, 2) }).text, 'Fooled people 4 times!')
  assert.equal(end({ p1: one(2, 0, 2), p2: one(0, 1, 2) }).text, 'Too tricky to beat each other!')
  assert.ok(end({ p1: one(56, 8, 99) }).text.length <= 40)
})

// ---- Secrets

test('while people write, no screen has anybody\'s words, an idea or the real answer', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const t = table({ players: 5, little: [5], seed })
    t.write(1)
    t.write(2)
    t.act(3, 'idea')
    t.act(5, 'pick', { n: 1 })
    const { answer, accept, decoys } = t.game().questions[0]
    const secret = [answer, ...accept, ...decoys, 'silly', 'Purple', 'Loud'].map(text => text.toUpperCase())
    const check = (view, own = []) => {
      const bytes = JSON.stringify(view).toUpperCase()
      for (const text of secret) if (!own.includes(text)) assert.equal(bytes.includes(text), false, text)
    }
    const all = t.room.view({ role: 'player', tokenHash: 't4' }, t.room.getState().lastNow)
    check(t.view())
    check(all)
    check(t.phone(1), ['PURPLE'])
    check(t.phone(3))
    // And of the questions to come, nothing.
    for (const { text } of t.game().questions.slice(1)) for (const view of [t.view(), all]) assert.equal(JSON.stringify(view).includes(text), false)
  }
})

// The strongest check there is: turn round which card is real and who wrote what. If any view changed by
// one byte, that byte would be telling.
test('which card is real and who wrote it change nothing that is sent before the reveal', () => {
  const seats = [1, 2, 3, 4, 5].map(n => ({ id: `p${n}`, connected: true, away: false, little: n === 5, crown: n === 1 }))
  for (let seed = 1; seed <= 60; seed++) {
    const random = mulberry32(seed)
    const now = 0
    const step = (state, id, action) => rules.act(state, { seats, player: seats.find(seat => seat.id === id), action, now, random }).state
    let { state } = rules.start({ seats, options: {}, data, now, random })
    for (const n of [1, 2, 3]) state = step(state, `p${n}`, { type: 'write', text: FAKES[n] })
    state = rules.advance(state, { seats, now, random }).state
    assert.equal(state.phase, 'choose')
    if (seed % 2) state = step(state, 'p1', { type: 'choose', card: state.cards.findIndex(card => !card.by.includes('p1')) })
    if (seed % 3 === 0) state = step(state, 'p1', { type: 'hide', card: Math.floor(random() * 6) })

    // p5 wrote nothing. Every other way to share out "real" and the writers, each with p5's and the TV's view.
    const roles = state.cards.map(({ real, by, hidden }) => ({ real, by, hidden }))
    const seen = JSON.stringify([rules.tv(state, { seats, now }), rules.phone(state, { seats, player: seats[4], now }), rules.deadline(state)])
    for (let turn = 1; turn < roles.length; turn++) {
      const cards = state.cards.map((card, i) => ({ ...card, real: roles[(i + turn) % roles.length].real, by: roles[(i + turn) % roles.length].by }))
      const other = { ...state, cards }
      assert.equal(JSON.stringify([rules.tv(other, { seats, now }), rules.phone(other, { seats, player: seats[4], now }), rules.deadline(other)]), seen)
      for (let n = 0; n < cards.length; n++) {
        const hidden = way => { const result = rules.act(way, { seats, player: seats[0], action: { type: 'hide', card: n }, now, random }); return JSON.stringify([result.refuse, result.reply, result.state && rules.tv(result.state, { seats, now })]) }
        assert.equal(hidden(other), hidden(state))
      }
    }
  }
})

test('while the answers are shown, the writer and the real one only come at their moment', () => {
  const t = table({ players: 5 })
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
