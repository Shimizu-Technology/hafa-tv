import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { DEFAULT_WORDS_DIR, answerKey, loadWords } from '../../words/words.mjs'
import * as rules from './rules.mjs'

const { CARD_BYTES, GROUPS, TIMES, groupsOf, nextImposter, pickWord, pictureOf } = rules
const GAMES = Number(process.env.IMPOSTER_GAMES ?? 40) // 2,000 before the game is called done
const bytes = value => Buffer.byteLength(JSON.stringify(value))

const LONGEST = { group: 'W'.repeat(24), words: Array.from({ length: 10 }, (_, i) => `${i}${'å'.repeat(23)}`) }

// The shared table, with what this game does all the time.
async function table({ players = 5, seed = 7, words, talk, little = [] } = {}) {
  const options = { ...(words && { words }), ...(talk && { talk }) }
  const t = await startTable({ folder: new URL('.', import.meta.url), players, seed, options, little })
  const at = () => t.room.getState().game?.state
  const more = {
    at,
    now: () => t.room.getState().lastNow,
    until(name) { for (let i = 0; at().stage !== name; i++) { assert.ok(i < 40, `no ${name}`); t.waitForDeadline() } },
    vote: (id, target) => t.act(id, 'vote', { entry: at().who.indexOf(target) }),
    others: () => at().who.filter(id => id !== at().imposter),
    // Everyone votes for the imposter, and the imposter for somebody else.
    catch(name = 'guess') {
      more.until('vote')
      for (const id of at().who) more.vote(id, id === at().imposter ? more.others()[0] : at().imposter)
      more.until(name)
    },
  }
  return { ...t, ...more }
}
const refused = (result, code) => assert.deepEqual([result.ok, result.code], [false, code])

test('everyone gets the word but one, and all cards have the same shape and size', async () => {
  const asked = new Set()
  for (let seed = 1; seed <= 40; seed++) {
    const t = await table({ players: 4, seed, little: ['p2', 'p3'] })
    const { who, imposter, deck: [{ group, word }] } = t.at()
    asked.add(imposter)
    for (const id of who) {
      const panel = t.phone(id)
      assert.equal(panel.group, group)
      assert.equal(panel.card.big, id === imposter ? 'Imposter' : word)
      assert.deepEqual(Object.keys(panel.card), ['top', 'big', 'low', 'picture', 'pad'])
      assert.equal(bytes(panel.card), CARD_BYTES)
      const little = ['p2', 'p3'].includes(id)
      assert.equal(panel.card.picture, !little ? null : id === imposter ? 'mask.svg' : pictureOf(word))
      assert.ok(!little || panel.card.picture)
    }
  }
  assert.equal(asked.size, 4)
})

test('before the reveal nothing sent shows who it is: the TV and the sizes are the same whoever it is', async () => {
  for (const long of [null, LONGEST]) {
    const t = await table({ players: 8, little: ['p1', 'p6'] })
    const seen = new Set()
    const check = () => {
      const state = t.at()
      const seats = t.room.getState().players.map(p => ({ id: p.id, connected: true, away: false, little: p.little, crown: p.id === 'p1' }))
      const look = (imposter, wordAt) => {
        const { deck, n } = state
        const other = { ...state, imposter, deck: deck.map((round, i) => {
          const now = i === n - 1 ? long ?? round : round
          return { ...now, word: now.words[wordAt % now.words.length] }
        }) }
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
      t.waitForDeadline()
    }
    assert.deepEqual([...seen], ['look', 'clue', 'talk', 'vote'])
    assert.doesNotMatch(JSON.stringify(t.tv()), /imposter":/)
  }
})

test('what a phone is really sent is as long for the imposter as for everyone else', async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const t = await table({ players: 6, seed })
    while (t.at().stage !== 'count') {
      // p1 has the crown, and with it the list of players for the settings.
      const sizes = t.at().who.filter(id => id !== 'p1').map(id => bytes(t.view(id)))
      assert.equal(new Set(sizes).size, 1, `${t.at().stage}: ${sizes}`)
      t.waitForDeadline()
    }
  }
})

test('the one who starts is no likelier and no less likely to be the imposter', async () => {
  const firsts = { it: 0, not: 0 }
  const starters = new Set()
  for (let seed = 1; seed <= 1000; seed++) {
    const { order, imposter } = (await table({ players: 4, seed })).at()
    firsts[order[0] === imposter ? 'it' : 'not'] += 1
    starters.add(order[0])
  }
  assert.ok(firsts.it > 200 && firsts.it < 300, `${firsts.it} of 1000`)
  assert.equal(starters.size, 4)
})

test('nothing on a phone or the TV tells who has been the imposter before', async () => {
  const t = await table({ players: 5 })
  t.catch()
  t.skip()
  for (const id of t.at().who) assert.doesNotMatch(JSON.stringify(t.phone(id)), /been|before/i)
  assert.deepEqual(Object.keys(t.tv()), ['stage', 'pill', 'durationMs', 'group', 'ids', 'first', 'done'])
})

test('nobody is it twice while three could still be it, and then everyone goes back in the hat', async () => {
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

test('the look ends three seconds after the last one has started to look', async () => {
  const t = await table({ players: 3 })
  t.act('p1', 'look')
  t.act('p2', 'look')
  assert.deepEqual(t.tv().done, ['p1', 'p2'])
  t.act('p3', 'look')
  assert.equal(t.view().timeLeftMs, TIMES.read)
  t.wait(TIMES.read)
  assert.equal(t.at().stage, 'clue')
  assert.ok(t.phone('p1').card.big) // still there to look at again
  refused(t.act('p1', 'look'), 'not-now')
})

test('clues go round once, or twice with three or four, and only the one speaking can tap Done', async () => {
  for (const [players, laps] of [[3, 2], [4, 2], [5, 1], [8, 1]]) {
    const t = await table({ players })
    t.waitForDeadline()
    const spoke = []
    while (t.at().stage === 'clue') {
      const { at } = t.tv()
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

test('nobody waits for a speaker who left or went away', async () => {
  const t = await table({ players: 5 })
  t.waitForDeadline()
  const [first, second, third] = t.at().order
  t.lock(second)
  t.act(first, 'done')
  assert.equal(t.tv().at, second) // only off for a moment
  t.wait(10_000)
  assert.equal(t.tv().at, third)
  t.unlock(second)
  assert.equal(t.phone(second).card.big, second === t.at().imposter ? 'Imposter' : t.at().deck[0].word)
})

test('more than half ready starts the vote', async () => {
  const t = await table({ players: 5 })
  t.until('talk')
  const { lines } = t.tv()
  assert.equal(lines.length, 5)
  assert.equal(new Set(lines.map(({ id }) => id)).size, 5)
  t.act('p1', 'ready')
  t.act('p2', 'ready')
  assert.deepEqual([t.tv().ready, t.tv().need], [2, 3])
  t.act('p3', 'ready')
  assert.equal(t.at().stage, 'vote')
  const u = await table({ players: 4 })
  u.until('talk')
  u.act('p1', 'ready')
  u.act('p2', 'ready')
  assert.equal(u.at().stage, 'talk')
})

test('a vote can be changed until everyone has voted and a moment after, never for yourself', async () => {
  const t = await table({ players: 4 })
  t.until('vote')
  refused(t.vote('p1', 'p1'), 'bad-choice')
  refused(t.act('p1', 'vote', { entry: 6 }), 'bad-choice')
  assert.deepEqual(t.phone('p1').entries.map(({ id }) => id), ['p2', 'p3', 'p4'])
  for (const [id, target] of [['p1', 'p2'], ['p2', 'p1'], ['p3', 'p1'], ['p4', 'p2']]) t.vote(id, target)
  assert.equal(t.view().timeLeftMs, TIMES.settle)
  t.vote('p4', 'p1')
  t.wait(TIMES.settle)
  assert.equal(t.tv().accused, 'p1')
  assert.deepEqual(t.tv().votes.map(({ n }) => n), [3, 1, 0, 0])
})

test('level at the top, or no vote at all, catches nobody and the imposter gets 3', async () => {
  for (const votes of [[], [['p1', 'p2'], ['p2', 'p1']]]) {
    const t = await table({ players: 4 })
    t.until('vote')
    for (const [id, target] of votes) t.vote(id, target)
    t.until('reveal')
    assert.equal(t.tv().accused, null)
    assert.equal(t.tv().imposter, t.at().imposter)
    assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0, p4: 0 })
    t.waitForDeadline()
    assert.equal(t.at().stage, 'result')
    assert.deepEqual(t.scores(), { p1: 0, p2: 0, p3: 0, p4: 0, [t.at().imposter]: 3 })
  }
})

test('caught: everyone else gets 2, and the imposter 1 for naming the word', async () => {
  for (const right of [true, false, null]) {
    const t = await table({ players: 5 })
    t.catch()
    const { imposter, deck: [{ word, words }] } = t.at()
    assert.deepEqual(t.tv().words, words)
    assert.equal(Object.hasOwn(t.tv(), 'word'), false)
    refused(t.act(t.others()[0], 'name', { entry: 0 }), 'not-you')
    if (right === null) t.waitForDeadline()
    else t.act(imposter, 'name', { entry: words.findIndex(other => (other === word) === right) })
    assert.equal(t.tv().word, word)
    assert.deepEqual(t.scores(), Object.fromEntries(t.at().who.map(id => [id, id === imposter ? Number(right === true) : 2])))
  }
})

test('an uncaught imposter leaving, or fewer than three left, drops the word without points', async () => {
  for (const at of ['look', 'clue', 'talk', 'vote', 'count', 'reveal']) {
    const t = await table({ players: 5 })
    t.until(at)
    t.leave(t.at().imposter)
    assert.deepEqual([t.at().stage, t.tv().why], ['dropped', 'imposter'])
    assert.equal(t.phone(t.at().who.find(id => !t.at().gone.includes(id))).word, t.at().deck[0].word)
    t.waitForDeadline()
    assert.deepEqual([t.at().stage, t.at().n, Math.max(...Object.values(t.scores()))], ['look', 2, 0])
  }
  const t = await table({ players: 3 })
  t.join()
  t.leave(t.others().find(id => id !== 'p1'))
  assert.deepEqual([t.at().stage, t.tv().why], ['dropped', 'few'])
  t.waitForDeadline()
  assert.ok(t.at().who.includes('p4'))
})

test('a caught imposter who leaves before the result still gives everyone else 2', async () => {
  for (const players of [3, 5, 7]) {
    for (const at of ['count', 'reveal', 'guess']) {
      const t = await table({ players })
      t.join() // with only three in the room the room itself ends the game
      t.catch(at)
      const { imposter, deck: [{ word }] } = t.at()
      const others = t.others()
      t.leave(imposter)
      assert.equal(t.at().stage, 'result')
      assert.deepEqual(t.scores(), { ...Object.fromEntries(others.map(id => [id, 2])), [`p${players + 1}`]: 0 })
      for (const panel of [t.tv(), ...others.map(id => t.phone(id))]) {
        assert.deepEqual([panel.stage, panel.word, panel.caught, panel.imposter, panel.named], ['result', word, true, null, null])
      }
      t.waitForDeadline()
      assert.deepEqual([t.at().stage, t.at().n], ['look', 2])
    }
  }
})

test('a vote for somebody who leaves is given back with time to use it', async () => {
  const t = await table({ players: 6 })
  t.until('vote')
  const [gone, a, b] = t.others()
  t.vote(a, gone)
  t.vote(b, a)
  t.wait(TIMES.vote - 1_000)
  t.leave(gone)
  assert.equal(t.view().timeLeftMs, TIMES.revote)
  assert.equal(t.phone(a).chosen, -1)
  assert.deepEqual(t.tv().done, [b])
  assert.ok(t.vote(a, b).ok)
})

test('a leaver takes their own vote along, and the vote ends when the last one to wait for leaves', async () => {
  const t = await table({ players: 5 })
  t.until('vote')
  const [a, b, c, d] = t.others()
  t.vote(a, b)
  t.vote(c, b)
  t.leave(a)
  assert.deepEqual(t.tv().done, [c])
  t.vote(b, c)
  t.vote(d, c)
  t.vote(t.at().imposter, b)
  t.wait(TIMES.settle)
  assert.equal(t.at().accused, null) // b and c have two each: with a's vote it would be b
  assert.deepEqual([t.tv().accused, t.tv().level], [null, true])

  const u = await table({ players: 5 })
  u.until('vote')
  const [last, ...voters] = u.others()
  for (const id of [...voters, u.at().imposter]) u.vote(id, id === voters[0] ? voters[1] : voters[0])
  assert.ok(u.view().timeLeftMs > TIMES.settle)
  u.leave(last)
  assert.equal(u.view().timeLeftMs, TIMES.settle)
})

test('a latecomer waits for the next word, and somebody who comes back has the same role', async () => {
  const t = await table({ players: 4 })
  t.waitForDeadline()
  t.join()
  assert.equal(t.phone('p5'), null)
  refused(t.act('p5', 'ready'), 'not-you')
  const { imposter } = t.at()
  t.lock(imposter)
  t.wait(12_000)
  t.unlock(imposter)
  assert.equal(t.phone(imposter).card.big, 'Imposter')
  t.until('result')
  t.waitForDeadline()
  assert.ok(t.at().who.includes('p5'))
  assert.equal(t.phone('p5').stage, 'look')
})

test('skip starts the next word without points and says nothing about this one', async () => {
  const t = await table({ players: 5 })
  t.catch()
  t.skip()
  assert.deepEqual([t.at().stage, t.at().n, Math.max(...Object.values(t.scores()))], ['look', 2, 0])
  t.skip()
  assert.equal(t.at().n, 3)
  t.until('result')
  assert.equal(t.view('p1').canSkip, false) // the points are given: nothing left to skip
  const u = await table({ players: 5 })
  for (let word = 0; word < 3; word++) u.skip()
  assert.equal(u.view().stage, 'results')
  assert.deepEqual(u.view().moment, { text: 'No points this time!', ids: [] })
})

test('with fewer than three here at the start of a word it waits, then goes on or ends', async () => {
  for (const comesBack of [true, false]) {
    const t = await table({ players: 3 })
    t.until('result')
    t.lock('p2')
    t.wait(5_000)
    t.waitForDeadline() // the next word begins before p2 counts as away
    assert.equal(t.at().n, 2)
    t.waitForDeadline()
    t.skip()
    assert.deepEqual([t.tv().stage, t.tv().missing], ['wait', 1])
    assert.equal(t.view('p1').canSkip, false)
    if (comesBack) {
      t.unlock('p2')
      assert.deepEqual([t.at().stage, t.at().n], ['look', 3])
    } else {
      t.wait(30_000)
      assert.deepEqual([t.view().stage, t.view().endMessage], ['results', 'Imposter needs 3 players.'])
    }
  }
})

test('the settings change the number of words and the time to talk', async () => {
  for (const [words, talk, n, ms] of [[undefined, undefined, 3, 60_000], ['two', 'short', 2, 45_000], ['five', 'long', 5, 90_000]]) {
    const t = await table({ words, talk })
    assert.equal(t.tv().pill, `Word 1 of ${n}`)
    t.until('talk')
    assert.equal(t.view().timeLeftMs, ms)
  }
})

test('the end says who won and why', async () => {
  const seats = ['p1', 'p2', 'p3'].map(id => ({ id }))
  const end = (score, escapes = {}, more = {}) => rules.finished({ stage: 'over', score, escapes, played: 1, ...more }, { seats, early: more.stage !== undefined })?.moment
  assert.deepEqual(end({ p1: 5, p2: 4 }, { p1: 1 }), { text: 'The winner fooled everyone!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 4 }, { p1: 2 }), { text: 'The winner fooled everyone 2 times!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 4 }), { text: 'The winner caught the most imposters!', ids: ['p1'] })
  assert.deepEqual(end({ p1: 6, p2: 6, p3: 4 }), { text: 'They caught the imposters together!', ids: ['p1', 'p2'] })
  assert.deepEqual(end({ p1: 4, p2: 4 }, { p1: 1 }), { text: 'Level at the top!', ids: ['p1', 'p2'] })
  assert.deepEqual(end({ p1: 3, p2: 3 }, { p1: 1, p2: 1 }), { text: 'Nobody could catch them!', ids: ['p1', 'p2'] })
  // Too few left: what was played so far, by those who are still here. Nothing played, nothing to say.
  assert.deepEqual(end({ p1: 2, p9: 6 }, { p9: 2 }, { stage: 'clue' }), { text: 'The winner caught the most imposters!', ids: ['p1'] })
  assert.equal(end({}, {}, { stage: 'clue', played: 0 }), undefined)
})

test('a game that ends early says how it stood, and a skipped or dropped word was not played', async () => {
  const t = await table({ players: 3 })
  t.catch('result')
  const winners = t.others()
  t.waitForDeadline()
  t.leave(t.at().who.find(id => !winners.includes(id)))
  assert.deepEqual(t.view().moment, { text: 'They caught the imposters together!', ids: winners })
  const u = await table({ players: 4 })
  u.skip()
  u.leave('p4')
  u.leave('p3')
  assert.equal(u.view().stage, 'results')
  assert.equal(u.view().moment ?? null, null)
})

test('a picture counts as soon as it is there, for the whole word before its last part', () => {
  const art = new Set(['crab', 'egg', 'ice-cream', 'dish', 'mango'])
  assert.deepEqual(['Mango', 'Eggs', 'Hermit crab', 'ice cream', 'dishes', 'Star fruit', "Fina'denne'"].map(word => pictureOf(word, art)),
    ['mango', 'egg', 'crab', 'ice-cream', 'dish', null, null])
  assert.equal(pictureOf('turtle'), 'turtle')
  assert.equal(pictureOf('avatar 01'), null)
})

test('with a Little player only words with a picture are dealt, until there are none left this evening', () => {
  const random = mulberry32(8)
  const drawn = new Set(GROUPS.flatMap(({ words }) => words.map(word => pictureOf(word)).filter(Boolean).filter((one, i, all) => all.indexOf(one) === i).map(one => one + words)))
  const asked = []
  for (let i = 0; i < drawn.size; i++) asked.push(pickWord(asked, true, random).word)
  assert.ok(drawn.size >= 15)
  assert.ok(asked.every(word => pictureOf(word)))
  assert.equal(new Set(asked).size, asked.length)
  // Then any word nobody has had, and never the same one twice.
  while (asked.length < GROUPS.flatMap(({ words }) => words).length) asked.push(pickWord(asked, true, random).word)
  assert.equal(new Set(asked).size, asked.length)
  assert.equal(pickWord(asked, true, random).word, asked[0])
})

test('a caught Little imposter chooses from different pictures on their own phone, and the TV shows no pictures', async () => {
  let seen = 0
  for (let seed = 1; seed <= 60; seed++) {
    const t = await table({ players: 4, seed, little: ['p2', 'p3'] })
    t.catch()
    const { imposter, deck: [{ word }] } = t.at()
    for (const panel of [t.tv(), ...t.others().map(id => t.phone(id))]) assert.equal(Object.hasOwn(panel, 'pictures'), false)
    const { words, pictures } = t.phone(imposter)
    if (!['p2', 'p3'].includes(imposter)) { assert.equal(pictures, undefined); continue }
    seen += 1
    assert.ok(pictures.length >= 4 && pictures.every(Boolean))
    assert.equal(new Set(pictures).size, pictures.length)
    t.act(imposter, 'name', { entry: words.indexOf(word) })
    assert.equal(t.scores()[imposter], 1)
  }
  assert.ok(seen > 10)
})

test('a word the grandparents have not checked never reaches a game', async () => {
  const held = loadWords().heldBack.filter(({ game }) => game === 'imposter').map(({ text }) => answerKey(text))
  assert.ok(GROUPS.every(({ words }) => words.every(word => !held.includes(answerKey(word)))))
  for (let seed = 1; seed <= 60; seed++) {
    const t = await table({ players: 3, seed, words: 'five' })
    for (let word = 1; word < 5; word++) t.skip()
    assert.equal(t.at().deck.length, 5)
    const said = t.at().deck.flatMap(({ words, word }) => [...words, word]).map(answerKey)
    assert.deepEqual(said.filter(word => held.includes(word)), [])
  }

  // Also when every word is checked one day: take the yes back from one, and it's gone.
  const dir = mkdtempSync(join(tmpdir(), 'imposter-words-'))
  try {
    cpSync(DEFAULT_WORDS_DIR, dir, { recursive: true })
    const sources = JSON.parse(readFileSync(join(dir, 'sources.json')))
    const save = yes => writeFileSync(join(dir, 'sources.json'),
      JSON.stringify({ ...sources, words: sources.words.map(entry => ({ ...entry, checkedByGrandparents: yes(entry) })) }))
    const all = () => groupsOf(loadWords({ dir })).flatMap(({ words }) => words).map(answerKey)
    save(() => true)
    const everything = all()
    const one = sources.words.find(({ word }) => everything.includes(answerKey(word)))
    save(entry => entry !== one)
    assert.ok(!all().includes(answerKey(one.word)))
    assert.ok(all().length < everything.length)
    // Nobody can tell what was checked: no game rather than a wrong word.
    writeFileSync(join(dir, 'sources.json'), '{}')
    assert.throws(() => groupsOf(loadWords({ dir })), /no words/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no group comes twice in an evening until all of them have been shown, and only shown ones count', async () => {
  const t = await table({ players: 3, words: 'five' })
  const seen = []
  const finish = () => {
    let deck
    while (t.view().stage === 'playing') {
      ({ deck } = t.at())
      if (t.at().stage === 'look') t.act('p1', 'look') // a room nobody touches closes itself
      t.waitForDeadline()
    }
    return deck.map(({ group }) => group)
  }
  const games = Math.floor(GROUPS.length / 5)
  for (let game = 0; game < games; game++) {
    seen.push(...finish())
    t.again()
  }
  assert.equal(new Set(seen).size, games * 5)
  // Then the ones from longest ago, after any that nobody has seen, and with another word.
  const rest = GROUPS.length - seen.length
  assert.deepEqual(finish().slice(rest), seen.slice(0, 5 - rest))
  const { ids } = t.room.getState().used.imposter
  assert.equal(new Set(ids).size, (games + 1) * 5)

  // A game that ends in its first word has used one, not five.
  const u = await table({ players: 3, words: 'five' })
  const { deck } = u.at()
  u.leave('p3')
  assert.equal(u.view().stage, 'results')
  assert.deepEqual(u.room.getState().used.imposter.ids.map(answerKey), [answerKey(deck[0].word)])
})

test('a group can be short: a place past its end is refused, every place in it counts', async () => {
  const most = Math.max(...GROUPS.map(({ words }) => words.length))
  for (const size of [5, 7, 9, 10]) {
    const t = await table({ players: 4 })
    t.catch()
    const { imposter, deck: [{ words, ...first }, ...rest] } = t.at()
    const state = { ...t.at(), deck: [{ ...first, words: words.slice(0, size), word: words[size - 1] }, ...rest] }
    const seats = t.players().map(id => ({ id, connected: true, away: false, little: false, crown: false }))
    const name = entry => rules.act(state, { seats, player: { id: imposter }, action: { type: 'name', entry }, now: t.now(), random: () => 0 })
    for (let entry = size; entry < most; entry++) assert.deepEqual(name(entry), { refuse: 'bad-choice' })
    if (size <= words.length) assert.equal(name(size - 1).points[imposter], 1)
    refused(t.act(imposter, 'name', { entry: most }), 'bad-fields')
    assert.equal(t.at().stage, 'guess')
  }
})

test('the words fit, are plain and different, and there are enough for the longest game', async () => {
  const names = GROUPS.map(({ name }) => name)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.length >= 5)
  for (const { name, words } of GROUPS) {
    assert.ok([...name].length <= 24, name)
    assert.ok(words.length >= 5 && new Set(words.map(word => word.toLowerCase())).size === words.length, name)
    for (const word of words) assert.ok([...word].length <= 24 && /^[\p{L}\p{M}' -]+$/u.test(word), word)
  }
})

// Whole games with people who dawdle, leave, drop off and come back. `calm` ones only play, to measure the length.
async function play({ players, seed, calm }) {
  const random = mulberry32(seed * 100 + players)
  const chance = p => random() < p
  const between = (a, b) => a + random() * (b - a)
  const t = await table({ players, seed, little: chance(0.5) ? ['p2'] : [] })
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
        guess: () => [plan(state.imposter, 4_000, 14_000, 'name', { entry: Math.floor(random() * state.deck[state.n - 1].words.length) })],
      }[state.stage]?.() ?? []
      plans.sort((a, b) => a.at - b.at)
    }
    if (!calm && chance(0.08)) {
      const seated = t.room.getState().players
      const who = seated[Math.floor(random() * seated.length)]
      if (chance(0.15)) t.leave(who.id)
      else if (who.connected) t.lock(who.id)
      else t.unlock(who.id)
      if (joined < 12 && chance(0.1) && seated.length < 8) { joined += 1; t.join() }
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
      t.waitForDeadline()
    }
  }
  assert.equal(t.room.getState().status, 'results')
  return { ms: t.now() - began, caught, words, scores: Object.values(t.scores()) }
}

for (let players = 3; players <= 8; players++) {
  test(`${GAMES} seeded games with ${players}, with leavers and latecomers, always end`, async () => {
    for (let seed = 1; seed <= GAMES; seed++) await play({ players, seed, calm: false })
  })

  test(`${GAMES} seeded calm games with ${players} are the right length and the points add up`, async () => {
    const lengths = []
    let caught = 0
    let words = 0
    for (let seed = 1; seed <= GAMES; seed++) {
      const game = await play({ players, seed, calm: true })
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
    assert.ok(inside >= (GAMES < 1000 ? 0.9 : 0.95), `${Math.round(inside * 100)} % inside, ${at(0.025)} to ${at(0.975)} s`)
  })
}
