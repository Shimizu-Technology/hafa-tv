// The questions, out of the words that all the family games share (games/words/README.md).
//
// `loadWords` holds back every line with a CHamoru word that no grandparent has checked yet, so there
// is no copy of the questions in this folder and there must never be one.

import { readFileSync } from 'node:fs'
import { loadWords } from '../../words/words.mjs'

const TITLES = Object.freeze(JSON.parse(readFileSync(new URL('./data/titles.json', import.meta.url), 'utf8')))

export function idOf(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `q-${(h >>> 0).toString(16).padStart(8, '0')}`
}

export function questionsIn({ likely, rejectedWords }, titles = TITLES) {
  if (!likely || likely.lines.length === 0) {
    throw new Error(`no questions to ask${rejectedWords.map(({ file, reason }) => `, ${file}: ${reason}`).join('')}`)
  }
  return likely.lines.map(({ text, kids }) => {
    const id = idOf(text)
    const title = Object.hasOwn(titles, id) ? titles[id] : 'Most Likely'
    return Object.freeze({ id, text, title, kids: Boolean(kids) })
  })
}

// Read once. Without any, this throws, and the loader leaves this game out and starts the others.
export const QUESTIONS = Object.freeze(questionsIn(loadWords()))
