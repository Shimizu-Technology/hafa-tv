// The questions, out of the words that all the family games share (games/words/README.md).
//
// `loadWords` holds back every question with a CHamoru word that no grandparent has checked yet, so there
// is no copy of the questions in this folder and there must never be one. How many are left can change.

import { loadWords } from '../../words/words.mjs'

export function questionsIn({ fake, rejectedWords }) {
  if (!fake || fake.questions.length === 0) {
    throw new Error(`no questions to ask${rejectedWords.map(({ file, reason }) => `, ${file}: ${reason}`).join('')}`)
  }
  return fake.questions.map(({ id, about, question, answer, accept, decoys }) => ({ id, about, question, answer, accept, decoys }))
}

// Read once. Without any, this throws, and the loader leaves this game out and starts the others.
export const QUESTIONS = Object.freeze(questionsIn(loadWords()))
