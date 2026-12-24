// The questions come from the shared words, and one that is held back never gets into a game.

import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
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
    const { state } = rules.start({ seats, options: { questions: 'eight' }, data: { silly, ...more }, now: 0, random })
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
  const { state } = rules.start({ seats, options: { questions: 'eight' }, data: { silly, questions }, now: 0, random: mulberry32(1) })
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
