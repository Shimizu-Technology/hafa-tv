// What may be written in the two fields of the door. The house decides (validateName and cleanText in games/packs.mjs,
// and names.test.mjs holds the two against each other). This only says so before somebody has knocked for nothing.

export const NAME_LETTERS = 12
export const PLACE_LETTERS = 20
const NEVER = /[\p{C}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u
const NAME = /^[\p{L}\p{M}\p{Nd} '\-.]+$/u
const SOMETHING = /[\p{L}\p{Nd}]/u
const MARKS = /^\p{M}|\p{M}{3,}/u
const ODD = 'Only letters and numbers, please'

// A phone writes ’ by itself, and an odd space when it corrects a word.
const tidy = text => text.replace(/[‘’]/g, "'").replace(/\p{Zs}+/gu, ' ').normalize('NFC').trim()
const isOdd = text => NEVER.test(text) || !SOMETHING.test(text) || MARKS.test(text) || MARKS.test(text.normalize('NFD'))

export function checkName(text) {
  const name = tidy(text)
  if (!name) return { say: 'Write your name first' }
  if ([...name].length > NAME_LETTERS) return { say: `Your name can have ${NAME_LETTERS} letters. Try a shorter one.` }
  return isOdd(name) || !NAME.test(name) ? { say: ODD } : { name }
}

export function checkPlace(text) {
  const place = tidy(text)
  if (!place) return { place: null }
  if ([...place].length > PLACE_LETTERS) return { say: `The place can have ${PLACE_LETTERS} letters. Try a shorter one.` }
  return isOdd(place) ? { say: ODD } : { place }
}
