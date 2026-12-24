// What a typed answer looks like to everybody, and when two answers are the same thing.
//
// - shown(text)              every answer in one style, the real one too, so that no capital letter, full
//                            stop, quote mark or "a" in front tells a guest's answer from the real one
// - same(a, b)               the same answer, whatever the capitals, accents, spaces and one or many
// - inFull(text)             the same style with its "a" or "the", for the real answer once everybody knows it
// - tooClose(text, answers)  almost the real answer, which comes first in `answers`, or another way to say it:
//                            a small typing mistake, a word more, or only a part of it

const FILLERS = new Set(['a', 'an', 'the'])
const NUMBERS = new Map([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
].map((word, n) => [word, String(n)]))

const plainMarks = text => text
  .replace(/[\u2018\u2019\u201B\u02BB\u02BC\u0060\u00B4]/gu, "'")
  .replace(/[\u201C-\u201F\u00AB\u00BB"]/gu, '')
  .replace(/[\u2010-\u2015\u2212]/gu, '-')
  .replace(/\u2026/gu, '...')

const clean = text => {
  let tidy = plainMarks(text.normalize('NFC'))
    .replace(/^[\s.,!?;:()*_~-]+|[\s.,!?;:()*_~-]+$/gu, '')
    .replace(/\s+/gu, ' ')
  // A mark at the end alone stays: it's a letter in CHamoru.
  if (/^'.*'$/u.test(tidy)) tidy = tidy.slice(1, -1).trim()
  return tidy
}
export const inFull = text => (clean(text) || text).toUpperCase()
export const shown = text => (clean(text).replace(/^(?:an?|the) (?=.*[\p{L}\p{Nd}])/iu, '') || text).toUpperCase()

const words = text => plainMarks(text.normalize('NFD').replace(/\p{M}/gu, ''))
  .toLowerCase()
  .replace(/'/gu, '')
  .replace(/&/gu, ' and ')
  .split(/[^\p{L}\p{N}]+/u)
  .filter(Boolean)

function parts(text) {
  const all = words(text)
  const kept = all.filter(word => !FILLERS.has(word))
  return (kept.length > 0 ? kept : all).map(word => NUMBERS.get(ones(word).find(one => NUMBERS.has(one))) ?? word.replace(/^(\d+)s$/u, '$1'))
}

const joined = text => parts(text).join('')

// What the word may be when it stands for one: "mangoes" is "mango" or "mangoe", "flies" is "fly".
function ones(word) {
  if (word.length < 4 || !/[^su]s$/u.test(word)) return [word]
  return [word, word.slice(0, -1), ...(word.endsWith('es') ? [word.slice(0, -2)] : []), ...(word.endsWith('ies') ? [`${word.slice(0, -3)}y`] : [])]
}
const sameWord = (a, b) => ones(a).includes(b) || ones(b).includes(a)

export const same = (a, b) => sameWord(joined(a), joined(b))

// Letters added, left out, changed or swapped with the next one.
function distance(a, b) {
  const rows = [Array.from({ length: b.length + 1 }, (_, i) => i)]
  for (let i = 1; i <= a.length; i++) {
    rows.push([i])
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + change)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2][j - 2] + 1)
      rows[i].push(best)
    }
  }
  return rows[a.length][b.length]
}

const mistakesAllowed = ({ length }) => (length < 5 ? 0 : length < 8 ? 1 : 2)
function nearly(mine, real) {
  const allowed = mistakesAllowed(real)
  return allowed > 0 && Math.abs(mine.length - real.length) <= allowed && distance(mine, real) <= allowed
}

const numbersIn = all => all.flatMap(word => word.match(/\d+/gu) ?? [])
const withoutNumbers = all => all.map(word => word.replace(/\d+/gu, '')).filter(Boolean)

export function tooClose(text, answers) {
  const typed = parts(text)
  return answers.some((answer, n) => {
    if (same(text, answer)) return true
    const needed = parts(answer)
    const numbers = numbersIn(needed)
    const isThere = word => typed.some(other => sameWord(word, other))
    // A part of the real answer: "wave" is "wave at".
    if (n === 0 && typed.every(word => needed.some(other => sameWord(word, other)))) return true
    // With one word, whatever has that word in it: "blue whale" is "whale", and so is "blue whael". "Whalewhale"
    // too, but a short word can be a part of any other, so that one has to stand alone.
    if (needed.length === 1) {
      const [word] = needed
      if (isThere(word)) return true
      if (n === 0 && numbers.length === 0 && typed.some(other => nearly(other, word))) return true
      if (n === 0 && word.length >= 5 && typed.join('').includes(word)) return true
    }
    if (numbers.length === 0) {
      if (nearly(typed.join(''), needed.join(''))) return true
    } else {
      // A number is right or wrong: 1945 isn't nearly 1944. With the right one, half of the words are enough:
      // "an 11-year-old kid" gives "an 11-year-old boy" away.
      if (!numbers.every(number => numbersIn(typed).includes(number))) return false
      const rest = withoutNumbers(needed)
      if (nearly(withoutNumbers(typed).join(''), rest.join(''))) return true
      if (rest.length > 0 && rest.filter(isThere).length * 2 >= rest.length) return true
    }
    // "A big robber crab" gives "robber crab" away.
    return needed.length > 1 && (typed.join('').includes(needed.join('')) || needed.every(isThere))
  })
}
