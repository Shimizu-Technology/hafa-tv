// Startup loader and checker for the words and questions of the family games.
//
// Reads `fake.json`, `imposter.json`, `charades.json`, `likely.json` and
// `sources.json` from `games/words/` once at start. Each game's file is checked
// on its own. A missing or bad file leaves only its own game out, with a reason,
// and never stops the server: `loadWords` does not throw for anything it reads.
//
// ---------------------------------------------------------------------------
// WHAT IS CHECKED
// ---------------------------------------------------------------------------
//
//   - Shape:         only the fields listed in README.md, all of the right type.
//   - Length:        `LIMITS` below, counted in letters as people see them.
//   - Letters:       plain letters, digits and simple punctuation, plus the
//                    accented letters Guam names need (å, ñ, á ...).
//   - Repeats:       no two items the same, and no two nearly the same (small
//                    words, plurals, accents and one-letter slips are ignored).
//   - `fake`:        one blank, an answer that is not given away by the question
//                    or by "a" in front of the blank, and decoys that a player
//                    could not mistake for the true answer.
//   - Sources:       every `fake` question has two pages read on two different
//                    websites, with title, address and date.
//   - Local words:   a word with å or ñ must be marked in `sources.json`, with two
//                    sources for its spelling. Other Chamorro words can't be
//                    told from English by their letters, so mark them by hand.
//
// WHAT IS HELD BACK
//
// A Chamorro word whose `checkedByGrandparents` is false never reaches a game:
//
//   - `fake`:                leaves out each question that uses the word anywhere.
//   - `imposter`:            leaves out only the word. A group goes when its name
//                            uses the word, or when too few words are left.
//   - `charades`, `likely`:  leave out each line that uses the word.
//
// `heldBack` lists all of it. Setting the word to true brings it back. If the
// list of words can't be read, nobody can tell which ones were checked, so every
// game is left out.
//
// Exports:
//   loadWords({ dir }?)        -> frozen { fake, imposter, charades, likely,
//                                          localWords, heldBack, rejectedWords }
//                                 (a game that was left out is `null`)
//   checkFake(raw, sources)    -> { ok: true, value } | { ok: false, code, message }
//   checkImposter(raw, sources), checkCharades(raw, sources),
//   checkLikely(raw, sources)  -> the same shape; `sources` is { words, facts }
//   checkLocalWords(raw), checkFacts(raw)
//                              -> the same shape, for the two parts of sources.json
//   isNearRepeat(a, b)         -> boolean
//   answerKey(text)            -> how a typed answer is compared with another
//   LIMITS, MINIMUMS, GAMES, DEFAULT_WORDS_DIR

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_WORDS_DIR = path.dirname(fileURLToPath(import.meta.url))

export const GAMES = Object.freeze(['fake', 'imposter', 'charades', 'likely'])

/** The most letters each kind of text may have. */
export const LIMITS = Object.freeze({
  question: 110,
  answer: 30,
  groupName: 30,
  groupWord: 24,
  charade: 60,
  likely: 80,
})

/** The fewest items a game needs before one round can be played with 8 players. */
export const MINIMUMS = Object.freeze({
  fake: 5,
  groups: 3,
  groupWords: 10,
  charadesPerLevel: 16,
  likely: 8,
})

/** The fewest words an imposter group may have after unchecked ones are held back. */
const GROUP_WORDS_LEFT = 5

export const LEVELS = Object.freeze(['easy', 'middle', 'hard'])

const MAX_FILE_BYTES = 512 * 1024
const BLANK = '___'
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TEXT_RE = /^[A-Za-z0-9åÅǻǺñÑáÁéÉíÍóÓúÚ .,!?'"$&:-]+$/
// A word that sounds like it starts with a vowel, close enough for "a" or "an":
// "umbrella", but not "unicorn", "used car" or "ukulele".
const VOWEL_SOUND_RE = /^(?:[aeio]|u(?!ni|se|ku))/i
const LOCAL_LETTER_RE = /[åÅǻǺñÑ]/
// English words that are spelled with one of those letters.
const ENGLISH_WITH_ACCENT = new Set(['pinata'])
const LIKELY_START = "Who's most likely to "

const SMALL_WORDS = new Set((
  'a an the to of in on at and or for from with into out up off by as is it its '
  + 'are was be been your you their they them his her he she who that this'
).split(' '))

class Refused extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function refuse(code, message) {
  throw new Refused(code, message)
}

function attempt(check) {
  try {
    return { ok: true, value: check() }
  } catch (err) {
    if (err instanceof Refused) return { ok: false, code: err.code, message: err.message }
    return { ok: false, code: 'bad-file', message: `Could not be checked: ${err.message}` }
  }
}

// ---------------------------------------------------------------------------
// Comparing texts
// ---------------------------------------------------------------------------

function wordsOf(text) {
  return String(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['\u2018\u2019\u02BB\u02BC]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function withoutPlural(word) {
  return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word
}

function mainWords(text) {
  const all = wordsOf(text)
  const main = all.filter(word => !SMALL_WORDS.has(word))
  return (main.length > 0 ? main : all).map(withoutPlural)
}

/** One text for every way of typing the same answer: "The Coral Reefs!" -> "coral reef". */
export function answerKey(text) {
  return mainWords(text).join(' ')
}

function isOneLetterSlip(a, b) {
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1) return false
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  let i = 0
  while (i < short.length && short[i] === long[i]) i += 1
  const rest = a.length === b.length ? short.slice(i + 1) : short.slice(i)
  return rest === long.slice(i + 1)
}

function compared(text) {
  const main = mainWords(text)
  return { joined: main.join(''), words: new Set(main) }
}

function isNear(left, right) {
  if (left.joined === right.joined || isOneLetterSlip(left.joined, right.joined)) return true
  const [few, many] = left.words.size <= right.words.size ? [left.words, right.words] : [right.words, left.words]
  if (few.size < 3) return false
  let shared = 0
  for (const word of few) if (many.has(word)) shared += 1
  return shared / many.size >= 0.7
}

/** True when two texts are the same, or so close that players would notice. */
export function isNearRepeat(a, b) {
  return isNear(compared(a), compared(b))
}

function refuseRepeats(texts, what) {
  const list = texts.map(compared)
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (isNear(list[i], list[j])) refuse('repeat', `${what} repeats: "${texts[i]}" and "${texts[j]}"`)
    }
  }
}

// ---------------------------------------------------------------------------
// Checking shapes
// ---------------------------------------------------------------------------

function objectWith(raw, keys, where) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    refuse('bad-shape', `${where} must be an object`)
  }
  for (const key of keys) {
    if (!Object.hasOwn(raw, key)) refuse('bad-shape', `${where} has no "${key}"`)
  }
  for (const key of Object.keys(raw)) {
    if (!keys.includes(key)) refuse('bad-shape', `${where} has an unknown field "${key}"`)
  }
  return raw
}

function listOf(raw, min, max, where) {
  if (!Array.isArray(raw)) refuse('bad-shape', `${where} must be a list`)
  if (raw.length < min) refuse('too-few', `${where} has ${raw.length}, and needs at least ${min}`)
  if (raw.length > max) refuse('too-many', `${where} has ${raw.length}, and may have at most ${max}`)
  return raw
}

function plainText(raw, limit, where, { allowBlank = false } = {}) {
  if (typeof raw !== 'string' || raw === '') refuse('bad-shape', `${where} must be a text`)
  if (raw !== raw.normalize('NFC')) refuse('bad-letters', `${where} must use composed letters (NFC)`)
  if (raw !== raw.trim() || raw.includes('  ')) refuse('bad-letters', `${where} has extra spaces: "${raw}"`)
  if (!TEXT_RE.test(allowBlank ? raw.replace(BLANK, '') : raw)) refuse('bad-letters', `${where} has a letter the games can't show: "${raw}"`)
  const length = [...raw].length
  if (length > limit) refuse('too-long', `${where} has ${length} letters, and may have ${limit}: "${raw}"`)
  return raw
}

// A word with å or ñ is Chamorro unless it is a known English word, so it needs a
// mark in sources.json: that is the list the grandparents check.
function refuseUnmarkedWords(text, sources, where) {
  const accented = text.split(/[^\p{L}']+/u).filter(word => LOCAL_LETTER_RE.test(word))
  for (const word of accented) {
    if (ENGLISH_WITH_ACCENT.has(answerKey(word))) continue
    const marked = sources?.words.some(entry => entry.word.toLowerCase() === word.toLowerCase())
    if (!marked) refuse('unmarked-word', `${where} uses "${word}", which is not marked in sources.json`)
  }
}

// ---------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------

function siteOf(source) {
  return new URL(source.url).hostname.replace(/^(www|amp|m)\./, '')
}

function checkSource(raw, extraKeys, where) {
  const keys = ['title', 'url', 'read', ...extraKeys]
  if (raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'copy')) keys.push('copy')
  objectWith(raw, keys, where)
  for (const key of keys) {
    if (typeof raw[key] !== 'string' || raw[key].trim() === '') refuse('bad-source', `${where} has no ${key}`)
  }
  for (const key of ['url', 'copy']) {
    if (raw[key] !== undefined && !/^https?:\/\/\S+$/.test(raw[key])) {
      refuse('bad-source', `${where} has a bad address: "${raw[key]}"`)
    }
    if (raw[key] !== undefined && !URL.canParse(raw[key])) {
      refuse('bad-source', `${where} has a bad address: "${raw[key]}"`)
    }
  }
  if (!DATE_RE.test(raw.read) || Number.isNaN(Date.parse(raw.read))) {
    refuse('bad-source', `${where} has no date it was read`)
  }
  return Object.freeze({ ...raw })
}

function twoSources(raw, extraKeys, where) {
  if (!Array.isArray(raw) || raw.length < 2) refuse('missing-source', `${where} needs two sources`)
  const list = raw.map((entry, i) => checkSource(entry, extraKeys, `${where}, source ${i + 1}`))
  if (new Set(list.map(siteOf)).size < 2) {
    refuse('missing-source', `${where} needs sources from two different websites`)
  }
  return Object.freeze(list)
}

/** The `words` part of sources.json: the Chamorro words, and which are checked. */
export function checkLocalWords(raw) {
  return attempt(() => {
    const words = listOf(raw?.words, 0, 200, 'words').map((entry, i) => {
      const where = `words[${i}]`
      objectWith(entry, ['word', 'meaning', 'spelling', 'checkedByGrandparents', 'sources'], where)
      for (const key of ['word', 'meaning', 'spelling']) plainText(entry[key], 90, `${where}.${key}`)
      if (typeof entry.checkedByGrandparents !== 'boolean') {
        refuse('bad-shape', `${where}.checkedByGrandparents must be true or false`)
      }
      return Object.freeze({
        ...entry,
        sources: twoSources(entry.sources, ['entry', 'found'], `The word "${entry.word}"`),
      })
    })
    refuseRepeats(words.map(entry => entry.word), 'words')
    return Object.freeze(words)
  })
}

/** The `facts` part of sources.json: the pages behind each `fake` question. */
export function checkFacts(raw) {
  return attempt(() => {
    objectWith(raw, ['words', 'facts'], 'sources.json')
    if (raw.facts === null || typeof raw.facts !== 'object' || Array.isArray(raw.facts)) {
      refuse('bad-shape', 'facts must be an object')
    }
    const facts = new Map()
    for (const [id, list] of Object.entries(raw.facts)) {
      facts.set(id, twoSources(list, [], `The fact "${id}"`))
    }
    return facts
  })
}

export function checkFake(raw, sources) {
  return attempt(() => {
    objectWith(raw, ['questions'], 'fake.json')
    const ids = new Set()
    const questions = listOf(raw.questions, MINIMUMS.fake, 500, 'questions').map((entry, i) => {
      objectWith(entry, ['id', 'about', 'question', 'answer', 'accept', 'decoys'], `questions[${i}]`)
      const { id, about } = entry
      if (typeof id !== 'string' || !ID_RE.test(id)) refuse('bad-shape', `questions[${i}] has a bad id`)
      if (ids.has(id)) refuse('repeat', `Two questions have the id "${id}"`)
      ids.add(id)
      if (about !== 'pacific' && about !== 'world') refuse('bad-shape', `"${id}" must be about "pacific" or "world"`)

      if (typeof entry.question !== 'string') refuse('bad-shape', `"${id}" question must be a text`)
      if (!/^[^_]*___[^_]*$/.test(entry.question)) refuse('bad-blank', `"${id}" must have one blank, written ${BLANK}`)
      const question = plainText(entry.question, LIMITS.question, `"${id}" question`, { allowBlank: true })
      const answer = plainText(entry.answer, LIMITS.answer, `"${id}" answer`)
      const accept = listOf(entry.accept, 2, 3, `"${id}" accept`)
        .map(text => plainText(text, LIMITS.answer, `"${id}" accept`))
      const decoys = listOf(entry.decoys, 4, 4, `"${id}" decoys`)
        .map(text => plainText(text, LIMITS.answer, `"${id}" decoy`))
      for (const text of [question, answer, ...accept, ...decoys]) refuseUnmarkedWords(text, sources, `"${id}"`)

      const right = [answer, ...accept]
      if (new Set(right.map(text => text.toLowerCase())).size !== right.length) {
        refuse('repeat', `"${id}" lists the same right answer twice`)
      }
      refuseRepeats(decoys, `"${id}" decoys`)
      for (const decoy of decoys) {
        const mixUp = right.find(text => isNearRepeat(text, decoy))
        if (mixUp) refuse('decoy-is-right', `"${id}" has a decoy "${decoy}" that is too close to "${mixUp}"`)
      }
      if (` ${answerKey(question)} `.includes(` ${answerKey(answer)} `)) {
        refuse('answer-shown', `"${id}" gives its answer away in the question`)
      }
      const article = /\b(an?) ___/i.exec(question)?.[1].toLowerCase()
      const misfit = article && [answer, ...decoys].find(text => VOWEL_SOUND_RE.test(text) !== (article === 'an'))
      if (misfit) refuse('article-hint', `"${id}" says "${article} ${BLANK}", which does not fit "${misfit}"`)

      if (!sources?.facts) refuse('missing-source', 'The facts in sources.json could not be used')
      const facts = sources.facts.get(id)
      if (!facts) refuse('missing-source', `"${id}" has no sources`)

      return Object.freeze({
        id,
        about,
        question,
        answer,
        accept: Object.freeze(accept),
        decoys: Object.freeze(decoys),
        sources: facts,
      })
    })
    refuseRepeats(questions.map(entry => entry.question), 'questions')
    refuseRepeats(questions.map(entry => entry.answer), 'answers')
    return Object.freeze({ questions: Object.freeze(questions) })
  })
}

export function checkImposter(raw, sources) {
  return attempt(() => {
    const keys = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'pictures')
      ? ['groups', 'pictures']
      : ['groups']
    objectWith(raw, keys, 'imposter.json')
    const groups = listOf(raw.groups, MINIMUMS.groups, 200, 'groups').map((entry, i) => {
      objectWith(entry, ['name', 'words'], `groups[${i}]`)
      const name = plainText(entry.name, LIMITS.groupName, `groups[${i}].name`)
      const words = listOf(entry.words, MINIMUMS.groupWords, 30, `The group "${name}"`)
        .map(text => plainText(text, LIMITS.groupWord, `A word in "${name}"`))
      for (const text of [name, ...words]) refuseUnmarkedWords(text, sources, `The group "${name}"`)
      return Object.freeze({ name, words: Object.freeze(words) })
    })
    refuseRepeats(groups.map(group => group.name), 'group names')
    refuseRepeats(groups.flatMap(group => group.words), 'words')

    const knownWords = new Set(groups.flatMap(group => group.words))
    const pictures = {}
    if (Object.hasOwn(raw, 'pictures')) {
      if (raw.pictures === null || typeof raw.pictures !== 'object' || Array.isArray(raw.pictures)) {
        refuse('bad-shape', 'pictures must be an object mapping words to picture names')
      }
      for (const [word, key] of Object.entries(raw.pictures)) {
        if (!knownWords.has(word)) {
          refuse('unknown-word', `pictures names "${word}", which is not in any group`)
        }
        if (typeof key !== 'string' || !ID_RE.test(key)) {
          refuse('bad-shape', `pictures["${word}"] must be a picture name`)
        }
        pictures[word] = key
      }
    }
    return Object.freeze({ groups: Object.freeze(groups), pictures: Object.freeze(pictures) })
  })
}

export function checkCharades(raw, sources) {
  return attempt(() => {
    objectWith(raw, ['pictures', ...LEVELS], 'charades.json')
    const pictures = listOf(raw.pictures, 1, 100, 'pictures')
    for (const key of pictures) {
      if (typeof key !== 'string' || !ID_RE.test(key)) refuse('bad-shape', 'pictures must be a list of picture names')
    }
    if (new Set(pictures).size !== pictures.length) refuse('repeat', 'pictures has the same picture twice')

    const value = { pictures: Object.freeze([...pictures]) }
    for (const level of LEVELS) {
      value[level] = Object.freeze(listOf(raw[level], MINIMUMS.charadesPerLevel, 500, level).map(text => {
        plainText(text, LIMITS.charade, `A line in "${level}"`)
        refuseUnmarkedWords(text, sources, `A line in "${level}"`)
        return text
      }))
    }
    refuseRepeats(LEVELS.flatMap(level => value[level]), 'things to act')
    return Object.freeze(value)
  })
}

export function checkLikely(raw, sources) {
  return attempt(() => {
    objectWith(raw, ['lines'], 'likely.json')
    const lines = listOf(raw.lines, MINIMUMS.likely, 500, 'lines').map((entry, i) => {
      objectWith(entry, ['text', 'kids'], `lines[${i}]`)
      const text = plainText(entry.text, LIMITS.likely, `lines[${i}]`)
      if (!text.startsWith(LIKELY_START) || !text.endsWith('?')) {
        refuse('bad-shape', `lines[${i}] must start with "${LIKELY_START}" and end with "?"`)
      }
      if (!/[a-z]/i.test(text.slice(LIKELY_START.length, -1))) refuse('bad-shape', `lines[${i}] asks nothing`)
      if (typeof entry.kids !== 'boolean') refuse('bad-shape', `lines[${i}].kids must be true or false`)
      refuseUnmarkedWords(text, sources, `lines[${i}]`)
      return Object.freeze({ text, kids: entry.kids })
    })
    refuseRepeats(lines.map(line => line.text.slice(LIKELY_START.length)), 'lines')
    return Object.freeze({ lines: Object.freeze(lines) })
  })
}

const CHECKS = Object.freeze({
  fake: checkFake,
  imposter: checkImposter,
  charades: checkCharades,
  likely: checkLikely,
})

// ---------------------------------------------------------------------------
// Holding back words the grandparents have not checked
// ---------------------------------------------------------------------------

/**
 * Leave out what uses an unchecked word. `note(word, text)` is told about each
 * thing left out. The files themselves were already checked in full.
 */
const HOLD_BACK = Object.freeze({
  fake(value, uncheckedIn, note) {
    const questions = value.questions.filter(entry => {
      const texts = [entry.question, entry.answer, ...entry.accept, ...entry.decoys]
      const word = texts.map(uncheckedIn).find(Boolean)
      if (word) note(word, entry.question)
      return !word
    })
    listOf(questions, MINIMUMS.fake, 500, 'questions, without unchecked words,')
    return { questions: Object.freeze(questions) }
  },
  imposter(value, uncheckedIn, note) {
    const keep = text => {
      const word = uncheckedIn(text)
      if (word) note(word, text)
      return !word
    }
    const groups = value.groups
      .filter(group => keep(group.name))
      .map(group => Object.freeze({ name: group.name, words: Object.freeze(group.words.filter(keep)) }))
      .filter(group => group.words.length >= GROUP_WORDS_LEFT)
    listOf(groups, MINIMUMS.groups, 200, 'groups, without unchecked words,')
    const keptWords = new Set(groups.flatMap(group => group.words))
    const pictures = {}
    for (const [word, key] of Object.entries(value.pictures ?? {})) {
      if (keptWords.has(word)) pictures[word] = key
    }
    return { groups: Object.freeze(groups), pictures: Object.freeze(pictures) }
  },
  charades(value, uncheckedIn, note) {
    const left = { pictures: value.pictures }
    for (const level of LEVELS) {
      left[level] = Object.freeze(value[level].filter(text => {
        const word = uncheckedIn(text)
        if (word) note(word, text)
        return !word
      }))
      listOf(left[level], MINIMUMS.charadesPerLevel, 500, `${level}, without unchecked words,`)
    }
    return left
  },
  likely(value, uncheckedIn, note) {
    const lines = value.lines.filter(line => {
      const word = uncheckedIn(line.text)
      if (word) note(word, line.text)
      return !word
    })
    listOf(lines, MINIMUMS.likely, 500, 'lines, without unchecked words,')
    return { lines: Object.freeze(lines) }
  },
})

/** Finds the first unchecked word in a text, whatever its accents, capitals or plural. */
function uncheckedFinder(localWords) {
  const unchecked = localWords
    .filter(entry => !entry.checkedByGrandparents)
    .map(entry => ({ word: entry.word, key: ` ${answerKey(entry.word)} ` }))
  return text => {
    const key = ` ${answerKey(text)} `
    return unchecked.find(entry => key.includes(entry.key))?.word
  }
}

function readJson(file) {
  return attempt(() => {
    let stats
    try {
      stats = fs.lstatSync(file)
    } catch {
      refuse('missing-file', 'The file is missing')
    }
    if (!stats.isFile()) refuse('missing-file', 'This is not a plain file')
    if (stats.size > MAX_FILE_BYTES) refuse('too-big', `The file is larger than ${MAX_FILE_BYTES} bytes`)
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      return refuse('bad-json', `The file could not be read: ${err.message}`)
    }
  })
}

/**
 * Read and check all the words once. Never throws for a missing or bad file.
 *
 * `localWords` is the list of Chamorro words with their sources and whether the
 * grandparents have checked them. It is for showing them what to check, not for a
 * game. `heldBack` says what was left out because of an unchecked word, and
 * `rejectedWords` says which file was left out and why.
 *
 * When the facts in `sources.json` are bad, `fake` is left out, because it has no
 * proof. When its list of words is bad, all four games are left out.
 */
export function loadWords({ dir = DEFAULT_WORDS_DIR } = {}) {
  const rejected = []
  const reject = (name, { code, message }) => rejected.push(Object.freeze({
    file: `${name}.json`,
    game: GAMES.includes(name) ? name : null,
    code,
    reason: message,
  }))
  const read = name => readJson(path.join(dir, `${name}.json`))

  const file = read('sources')
  const localWords = file.ok ? checkLocalWords(file.value) : file
  const facts = file.ok ? checkFacts(file.value) : file
  if (!localWords.ok) reject('sources', localWords)
  else if (!facts.ok) reject('sources', facts)

  const heldBack = []
  const sources = { words: localWords.value, facts: facts.value }
  const uncheckedIn = uncheckedFinder(localWords.value ?? [])

  const load = game => {
    const raw = read(game)
    if (!raw.ok) return raw
    if (!localWords.ok) {
      return { ok: false, code: 'unknown-words', message: 'sources.json does not say which Chamorro words are checked' }
    }
    const checked = CHECKS[game](raw.value, sources)
    if (!checked.ok) return checked
    return attempt(() => Object.freeze(HOLD_BACK[game](checked.value, uncheckedIn, (word, text) => {
      heldBack.push(Object.freeze({ file: `${game}.json`, game, word, text }))
    })))
  }

  const games = {}
  for (const game of GAMES) {
    const result = load(game)
    games[game] = result.ok ? result.value : null
    if (!result.ok) reject(game, result)
  }

  return Object.freeze({
    ...games,
    localWords: localWords.value ?? Object.freeze([]),
    heldBack: Object.freeze(heldBack),
    rejectedWords: Object.freeze(rejected),
  })
}
