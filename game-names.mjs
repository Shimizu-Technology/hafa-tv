// Whether two names on photos for the games are the same person, place or event. Capitals, spaces, punctuation
// and how a letter with an accent is stored make no difference: "Uncle Bo", "uncle bo." and "UncleBo" are one.
// A game that showed both spellings would give its answer away. An accent does: "Jose" and "José" are two.

const APOSTROPHES = /['‘’ʻʼʹ′´`]/gu
const VARIATION = /[\uFE0E\uFE0F]/g // Whether an emoji is drawn in colour.
const BETWEEN_DIGITS = /(?<=\p{N})[\p{P}\p{Z}\s]+(?=\p{N})/gu // "1/23" isn't "12/3".
const APART = /[\p{P}\p{Z}\s]+/gu

export function gameNameKey(name) {
  const letters = name.replace(APOSTROPHES, '').normalize('NFKC').replace(VARIATION, '')
    .toUpperCase().toLowerCase().normalize('NFC')
  // Something that is only punctuation is compared as it is.
  return letters.replace(BETWEEN_DIGITS, '\u0000').replace(APART, '') || letters.trim()
}
