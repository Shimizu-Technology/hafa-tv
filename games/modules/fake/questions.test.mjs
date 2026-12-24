// The questions come from the shared words, and one that is held back never gets into a game.

import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadModule } from '../../modules.mjs'
import { DEFAULT_AVATARS } from '../../packs.mjs'
import { createRoom } from '../../room.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { DEFAULT_WORDS_DIR, loadWords } from '../../words/words.mjs'
import { QUESTIONS, questionsIn } from './questions.mjs'
import * as rules from './rules.mjs'

const folder = fileURLToPath(new URL('.', import.meta.url))
const silly = JSON.parse(readFileSync(join(folder, 'data/silly.json'), 'utf8'))
const seats = [1, 2, 3].map(n => ({ id: `p${n}`, connected: true, away: false, little: false, crown: n === 1 }))

// Every question that comes up in many long games.
function asked(more = {}) {
  const seen = new Set()
  const random = mulberry32(8)
  for (let i = 0; i < 400; i++) {
    const { state } = rules.start({ seats, options: { questions: 'eight' }, data: { silly, ...more }, used: [], now: 0, random })
    for (const { question } of state.questions) seen.add(question)
  }
  return seen
}

// The shared words with other answers from the grandparents.
function wordsWhere(t, change) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-words-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(DEFAULT_WORDS_DIR, dir, { recursive: true })
  for (const name of ['sources', 'fake']) {
    const file = join(dir, `${name}.json`)
    const value = JSON.parse(readFileSync(file, 'utf8'))
    change[name]?.(value)
    writeFileSync(file, JSON.stringify(value))
  }
  return loadWords({ dir })
}
const allChecked = isChecked => ({ sources: ({ words }) => { for (const word of words) word.checkedByGrandparents = isChecked } })

test('a game asks everything the shared words give it, and nothing they hold back', () => {
  const words = loadWords()
  const seen = asked()
  assert.deepEqual([...seen].sort(), words.fake.questions.map(({ question }) => question).sort())
  for (const { game, text } of words.heldBack) if (game === 'fake') assert.equal(seen.has(text), false, text)
})

test('a question waits for the grandparents, and comes when they have said yes', t => {
  const before = wordsWhere(t, allChecked(false))
  const after = wordsWhere(t, allChecked(true))
  const held = before.heldBack.filter(({ game }) => game === 'fake').map(({ text }) => text)
  assert.ok(held.length > 0)
  const [early, late] = [before, after].map(words => asked({ questions: questionsIn(words) }))
  for (const text of held) assert.deepEqual([early.has(text), late.has(text)], [false, true], text)
  assert.equal(late.size, early.size + held.length)
})

test('a game with fewer questions than it was asked for plays those, each once', t => {
  const words = wordsWhere(t, { fake: value => { value.questions = value.questions.slice(-6) } })
  const questions = questionsIn(words)
  const { state } = rules.start({ seats, options: { questions: 'eight' }, data: { silly, questions }, used: [], now: 0, random: mulberry32(1) })
  assert.equal(state.questions.length, questions.length)
  assert.equal(new Set(state.questions.map(({ id }) => id)).size, questions.length)
})

test('without any questions the game is left out, and the reason says why', t => {
  const words = wordsWhere(t, { fake: value => { value.questions = [] } })
  assert.throws(() => questionsIn(words), /no questions to ask, fake\.json: /)
})

test('nothing else in this folder says a word that has to be checked', () => {
  const { localWords } = loadWords()
  const own = readdirSync(join(folder, 'data')).map(file => readFileSync(join(folder, 'data', file), 'utf8')).join('\n').toLowerCase()
  assert.deepEqual(readdirSync(join(folder, 'data')), ['silly.json'])
  assert.equal(/[åñ]/u.test(own), false)
  for (const { word } of localWords) assert.equal(own.includes(word.toLowerCase()), false, word)
})

// ---- One evening, one game after the other

const evening = questions => startTable({ folder: new URL('.', import.meta.url), players: 3, seed: 7, options: { questions } })
const isPlaying = t => t.view().stage === 'playing'
const remembered = t => t.room.getState().used.fake.ids

// Goes from question to question, and says which ones were shown.
function playQuickly(t) {
  const shown = []
  while (isPlaying(t)) {
    const { id } = t.state().questions[t.state().q]
    assert.equal(JSON.stringify([t.view(), t.view('p1')]).includes(`"${id}"`), false, `${id} was sent`)
    shown.push(id)
    t.skip()
  }
  return shown
}

test('no question comes twice in an evening until too few are left', async () => {
  const t = await evening('eight')
  const games = Math.floor(QUESTIONS.length / 8)
  const seen = playQuickly(t)
  for (let game = 1; game < games; game++) {
    t.again()
    seen.push(...playQuickly(t))
  }
  assert.equal(seen.length, 8 * games)
  assert.equal(new Set(seen).size, seen.length)

  // The next game has every question that is left. What fills it up was asked the longest ago.
  t.again()
  const next = playQuickly(t)
  const old = next.filter(id => seen.includes(id))
  assert.equal(new Set(next).size, 8)
  assert.equal(new Set([...seen, ...next]).size, QUESTIONS.length)
  for (const id of old) assert.ok(seen.indexOf(id) < Math.ceil(seen.length / 2), id)
})

test('however long the evening is, the last few games never come back', async () => {
  const t = await evening('eight')
  const games = [playQuickly(t)]
  for (let game = 1; game < 40; game++) {
    t.again()
    games.push(playQuickly(t))
    const [now, ...before] = games.slice(-4).reverse()
    assert.equal(new Set(now).size, 8)
    for (const id of now) assert.equal(before.flat().includes(id), false, `${id} in game ${game + 1}`)
  }
})

// As the server does it: End game closes the room, and the next room gets what the last one had used.
test('20 games, each in a new room: always the unasked ones first, then from the half asked the longest ago', async () => {
  const modules = [await loadModule(folder, 'fake')]
  const packs = [{ id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }]
  const random = mulberry32(20)
  let now = 1_000
  let used
  let order = [] // Every question asked so far, by when it was last asked, the oldest first.
  let again = 0

  for (let game = 1; game <= 20; game++) {
    const room = createRoom({ now, random, packs, modules, used })
    const run = command => {
      const result = room.dispatch(command, now += 1_000)
      assert.ok(result.ok, `game ${game}: ${command.type} ${result.code}`)
    }
    const state = () => room.getState()
    for (const [i, avatar] of DEFAULT_AVATARS.slice(0, 3).entries()) run({ type: 'join', code: state().code, tokenHash: `token-${i}`, avatar })
    run({ type: 'set-up', game: 'fake', key: 'questions', value: 'eight' })
    run({ type: 'start-game', tokenHash: 'token-0', game: 'fake', stage: state().stageNumber })

    // Every third game is stopped after five questions.
    const { questions } = state().game.state
    const shown = questions.slice(0, game % 3 === 0 ? 5 : 8).map(({ id }) => id)
    const fresh = QUESTIONS.filter(({ id }) => !order.includes(id)).length
    const old = questions.map(({ id }) => id).filter(id => order.includes(id))
    assert.equal(new Set(questions.map(({ id }) => id)).size, 8)
    assert.equal(old.length, Math.max(0, 8 - fresh), `game ${game}`)
    for (const id of old) assert.ok(order.indexOf(id) < Math.ceil(order.length / 2), `game ${game}: ${id} was asked not long ago`)
    again += old.length

    for (let q = 1; q < shown.length; q++) run({ type: 'operator-skip', stage: state().stageNumber })
    run({ type: 'remote-key', key: 'end-game' })
    assert.equal(state().status, 'closed')
    order = [...order.filter(id => !shown.includes(id)), ...shown]
    used = state().used
    assert.deepEqual(used.fake.ids, order)
    now += 20 * 60_000
  }
  assert.ok(again > 40, `${again} came again`)
})

test('a game that ends early only uses up the questions that were shown', async () => {
  const t = await evening('five')
  const { questions } = t.state()
  t.skip()
  assert.deepEqual(remembered(t), questions.slice(0, 2).map(({ id }) => id))
  t.leave('p2')
  assert.equal(isPlaying(t), false)
  assert.equal(remembered(t).length, 2)
})
