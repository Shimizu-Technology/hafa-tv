// Tests for the family games' words: the real files, and what happens to bad ones.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, describe } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_WORDS_DIR,
  GAMES,
  LEVELS,
  LIMITS,
  answerKey,
  isNearRepeat,
  loadWords,
} from './words.mjs'

const FILES = ['fake.json', 'imposter.json', 'charades.json', 'likely.json', 'sources.json']
const KIDS_PACK = fileURLToPath(new URL('../packs/kids.json', import.meta.url))
const tempDirs = []

function readReal(file) {
  return JSON.parse(fs.readFileSync(path.join(DEFAULT_WORDS_DIR, file), 'utf8'))
}

/** Copy the real files, change some, and load the copy. A string is written as it is. */
function loadWith(changes = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-words-'))
  tempDirs.push(dir)
  for (const file of FILES) {
    const name = file.replace('.json', '')
    let content = readReal(file)
    if (Object.hasOwn(changes, name)) {
      const change = changes[name]
      if (change === null) continue
      if (typeof change === 'function') change(content)
      else content = change
    }
    fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return loadWords({ dir })
}

/** Only `game` is left out, for the reason `code`. */
function assertLeftOut(words, game, code) {
  assert.deepEqual(words.rejectedWords.map(r => [r.file, r.game, r.code]), [[`${game}.json`, game, code]])
  assert.ok(words.rejectedWords[0].reason.length > 0)
  for (const other of GAMES) assert.equal(words[other] === null, other === game, other)
}

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

describe('the real words', () => {
  const words = loadWords()

  test('all four games load, and nothing is left out', () => {
    assert.deepEqual(words.rejectedWords, [])
    assert.ok(Object.isFrozen(words) && Object.isFrozen(words.fake.questions[0].decoys))
  })

  test('fake has 80 questions, at least a third about the Pacific', () => {
    assert.equal(words.fake.questions.length, 80)
    assert.ok(words.fake.questions.filter(q => q.about === 'pacific').length >= 27)
    for (const q of words.fake.questions) {
      assert.ok(q.answer.split(' ').length <= 4, q.answer)
      assert.equal(q.decoys.length, 4)
      assert.ok(q.sources.length >= 2)
    }
  })

  test('there is no left-over source for a question that is gone', () => {
    const ids = words.fake.questions.map(q => q.id).sort()
    assert.deepEqual(Object.keys(readReal('sources.json').facts).sort(), ids)
  })

  test('imposter has 25 groups of 10 words', () => {
    assert.equal(words.imposter.groups.length, 25)
    for (const group of words.imposter.groups) assert.equal(group.words.length, 10, group.name)
  })

  test('charades has 40 things to act at each level', () => {
    for (const level of LEVELS) assert.equal(words.charades[level].length, 40, level)
  })

  test("the charades pictures are all in the kids' pack", () => {
    const pack = JSON.parse(fs.readFileSync(KIDS_PACK, 'utf8'))
    const keys = new Set(pack.entries.map(item => item.key))
    for (const key of words.charades.pictures) assert.ok(keys.has(key), key)
  })

  test('likely has 100 lines, at least a third for children', () => {
    assert.equal(words.likely.lines.length, 100)
    assert.ok(words.likely.lines.filter(line => line.kids).length >= 34)
  })

  test('every local word is really used, and is marked for the grandparents', () => {
    const everything = ['fake.json', 'imposter.json', 'charades.json', 'likely.json']
      .map(file => fs.readFileSync(path.join(DEFAULT_WORDS_DIR, file), 'utf8')).join('\n')
    assert.ok(words.localWords.length > 0)
    for (const entry of words.localWords) {
      assert.ok(everything.includes(entry.word), entry.word)
      assert.equal(typeof entry.checkedByGrandparents, 'boolean')
    }
  })
})

describe('a bad file leaves only its own game out', () => {
  for (const game of GAMES) {
    test(`${game}: missing, broken, empty and wrong files`, () => {
      assertLeftOut(loadWith({ [game]: null }), game, 'missing-file')
      assertLeftOut(loadWith({ [game]: '{ "oops": ' }), game, 'bad-json')
      assertLeftOut(loadWith({ [game]: 'null' }), game, 'bad-shape')
      assertLeftOut(loadWith({ [game]: {} }), game, 'bad-shape')
      assertLeftOut(loadWith({ [game]: ' '.repeat(600 * 1024) }), game, 'too-big')
      assertLeftOut(loadWith({ [game]: file => { file.extra = 1 } }), game, 'bad-shape')
    })
  }

  test('a folder that does not exist leaves all games out without throwing', () => {
    const words = loadWords({ dir: path.join(os.tmpdir(), 'hafa-words-that-are-not-there') })
    for (const game of GAMES) assert.equal(words[game], null)
    assert.equal(words.rejectedWords.length, FILES.length)
    assert.deepEqual(words.localWords, [])
  })
})

describe('fake', () => {
  const change = edit => loadWith({ fake: file => edit(file.questions[0], file.questions) })
  const cases = [
    ['a question over the limit', 'too-long', q => { q.question = `${'very '.repeat(22)}___` }],
    ['an answer over the limit', 'too-long', q => { q.answer = 'x'.repeat(LIMITS.answer + 1) }],
    ['a decoy over the limit', 'too-long', q => { q.decoys[0] = 'x'.repeat(LIMITS.answer + 1) }],
    ['letters the games cannot show', 'bad-letters', q => { q.answer = 'wave 👋' }],
    ['markup', 'bad-letters', q => { q.decoys[1] = '<b>honk</b>' }],
    ['extra spaces', 'bad-letters', q => { q.answer = ' wave at' }],
    ['no blank', 'bad-blank', q => { q.question = 'Drivers on Rota wave.' }],
    ['two blanks', 'bad-blank', q => { q.question = 'Drivers ___ at ___.' }],
    ['only one accepted answer', 'too-few', q => { q.accept = ['wave to'] }],
    ['three decoys', 'too-few', q => { q.decoys.pop() }],
    ['five decoys', 'too-many', q => { q.decoys.push('whistle at') }],
    ['the same decoy twice', 'repeat', q => { q.decoys[1] = q.decoys[0].toUpperCase() }],
    ['the same right answer twice', 'repeat', q => { q.accept[0] = q.answer.toUpperCase() }],
    ['a decoy that is the answer', 'decoy-is-right', q => { q.decoys[2] = 'Wave at!' }],
    ['a decoy that is an accepted answer', 'decoy-is-right', q => { q.decoys[2] = 'the wave' }],
    ['an answer shown in the question', 'answer-shown', q => { q.question = 'People who wave at cars like to ___.' }],
    ['"a" before a vowel', 'article-hint', q => { q.question = 'On Rota, every car gets a ___.'; q.decoys[0] = 'apple' }],
    ['an unknown region', 'bad-shape', q => { q.about = 'moon' }],
    ['the same id twice', 'repeat', (q, all) => { all[1].id = q.id }],
    ['the same question again', 'repeat', (q, all) => { all[1].question = q.question.toUpperCase().replace('CUSTOM', 'custom') }],
    ['the same answer again', 'repeat', (q, all) => { all[1].answer = q.answer; all[1].decoys = [...q.decoys]; all[1].question = 'What they like is to ___.' }],
    ['a Chamorro word with no mark', 'unmarked-word', q => { q.decoys[0] = 'tåsa' }],
  ]
  for (const [name, code, edit] of cases) {
    test(`refuses ${name}`, () => assertLeftOut(change(edit), 'fake', code))
  }

  test('refuses a question with no sources', () => {
    assertLeftOut(loadWith({ sources: file => { delete file.facts['rota-wave'] } }), 'fake', 'missing-source')
  })
})

describe('sources', () => {
  // Without its sources `fake` has no proof, and the real `imposter` uses Hagåtña.
  const cases = [
    ['only one source', 'missing-source', f => { f.facts['rota-wave'].pop() }],
    ['two pages of one website', 'missing-source', f => {
      f.facts['rota-wave'][1].url = f.facts['rota-wave'][0].url.replace('https://', 'https://www.')
    }],
    ['no date', 'bad-source', f => { f.facts['rota-wave'][0].read = 'last week' }],
    ['no title', 'bad-source', f => { f.facts['rota-wave'][0].title = '' }],
    ['a bad address', 'bad-source', f => { f.facts['rota-wave'][0].url = 'somewhere' }],
    ['a word with one source', 'missing-source', f => { f.words[0].sources.pop() }],
    ['a word that does not say if it was checked', 'bad-shape', f => { delete f.words[0].checkedByGrandparents }],
  ]
  for (const [name, code, edit] of cases) {
    test(`refuses ${name}, and keeps the games that need no proof`, () => {
      const words = loadWith({ sources: edit })
      assert.deepEqual(words.rejectedWords.map(r => [r.file, r.code]), [
        ['sources.json', code],
        ['fake.json', 'missing-source'],
        ['imposter.json', 'unmarked-word'],
      ])
      assert.equal(words.fake, null)
      assert.equal(words.imposter, null)
      assert.ok(words.charades && words.likely)
    })
  }
})

describe('imposter, charades and likely', () => {
  const cases = [
    ['imposter', 'a group of nine', 'too-few', f => { f.groups[0].words.pop() }],
    ['imposter', 'a word in two groups', 'repeat', f => { f.groups[1].words[0] = f.groups[0].words[0] }],
    ['imposter', 'a near-repeat', 'repeat', f => { f.groups[1].words[0] = 'The Lumpias' }],
    ['imposter', 'a long word', 'too-long', f => { f.groups[0].words[0] = 'x'.repeat(LIMITS.groupWord + 1) }],
    ['imposter', 'an unmarked word', 'unmarked-word', f => { f.groups[0].words[0] = "å'pan" }],
    ['charades', 'a missing level', 'bad-shape', f => { delete f.hard }],
    ['charades', 'the same thing on two levels', 'repeat', f => { f.hard[0] = f.easy[0] }],
    ['charades', 'a long line', 'too-long', f => { f.easy[0] = 'x'.repeat(LIMITS.charade + 1) }],
    ['charades', 'a bad picture name', 'bad-shape', f => { f.pictures[0] = '../dog' }],
    ['likely', 'a long line', 'too-long', f => { f.lines[0].text = `Who's most likely to ${'x'.repeat(60)}?` }],
    ['likely', 'another opening', 'bad-shape', f => { f.lines[0].text = 'Who is the slowest?' }],
    ['likely', 'a near-repeat', 'repeat', f => {
      f.lines[0].text = "Who's most likely to talk to dogs?"
      f.lines[1].text = "Who's most likely to talk to the dog?"
    }],
    ['likely', 'no mark for children', 'bad-shape', f => { delete f.lines[0].kids }],
  ]
  for (const [game, name, code, edit] of cases) {
    test(`${game} refuses ${name}`, () => assertLeftOut(loadWith({ [game]: edit }), game, code))
  }
})

describe('comparing answers', () => {
  test('small words, accents, capitals, plurals and marks do not matter', () => {
    assert.equal(answerKey('The Coral Reefs!'), answerKey('a coral reef'))
    assert.equal(answerKey('Hagåtña'), answerKey('hagatna'))
    assert.equal(answerKey("fina'denne'"), answerKey('fina\u2019denne\u2019'))
    assert.equal(answerKey('The'), 'the')
  })

  test('near repeats are found, and different things stay different', () => {
    assert.ok(isNearRepeat('rubber chicken', 'ruber chicken'))
    assert.ok(isNearRepeat('fall asleep in the big chair', 'fall asleep in a chair, big'))
    assert.ok(!isNearRepeat('goat', 'boat'))
    assert.ok(!isNearRepeat('washing the car', 'washing dishes'))
    assert.ok(!isNearRepeat('guitar', 'ukulele'))
  })
})
