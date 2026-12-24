import assert from 'node:assert/strict'
import test from 'node:test'
import { loadWords } from '../../words/words.mjs'
import { QUESTIONS, idOf, questionsIn } from './questions.mjs'

test('QUESTIONS comes from loadWords(), has unique ids/titles, and drops the five sensitive lines', () => {
  const words = loadWords()
  assert.ok(words.likely && words.likely.lines.length >= 90)
  assert.equal(QUESTIONS.length, words.likely.lines.length)

  const ids = new Set()
  const titles = new Set()
  let kidsCount = 0
  for (const q of QUESTIONS) {
    assert.equal(q.id, idOf(q.text))
    assert.equal(ids.has(q.id), false, `duplicate id ${q.id}`)
    ids.add(q.id)
    assert.ok(typeof q.title === 'string' && q.title.length >= 1 && [...q.title].length <= 24, q.text)
    assert.notEqual(q.title, 'Most Likely', `missing bespoke title for "${q.text}" (${q.id})`)
    assert.equal(titles.has(q.title.toLowerCase()), false, `duplicate title ${q.title}`)
    titles.add(q.title.toLowerCase())
    assert.equal(typeof q.kids, 'boolean')
    if (q.kids) kidsCount++
  }
  assert.ok(kidsCount >= 30, 'need plenty of kids questions')

  const removedPhrases = [
    "call someone by the dog's name",
    'get lost in a parking lot',
    'without the milk',
    'take food home from every party',
    'opening a bag of chips quietly',
    'two different shoes',
  ]
  for (const phrase of removedPhrases) {
    assert.equal(
      QUESTIONS.some(q => q.text.toLowerCase().includes(phrase)),
      false,
      `removed question still present: ${phrase}`,
    )
  }
})

test('questionsIn throws cleanly when loadWords() leaves likely out, and falls back for unknown lines', () => {
  assert.throws(
    () => questionsIn({ likely: null, rejectedWords: [{ file: 'likely.json', reason: 'bad' }] }),
    /no questions to ask/,
  )
  const fresh = questionsIn({
    likely: { lines: [{ text: "Who's most likely to invent a brand new snack?", kids: true }] },
    rejectedWords: [],
  })
  assert.equal(fresh.length, 1)
  assert.equal(fresh[0].title, 'Most Likely')
  assert.equal(fresh[0].kids, true)
})
