// What a typed answer looks like to everybody, and when two answers are the same thing.
//
// - shown(text)              every answer in one style, the real one too, so that no capital letter, full
//                            stop, quote mark or "a" in front tells a guest's answer from the real one
// - same(a, b)               the same answer, whatever the capitals, accents, spaces and one or many
// - tooClose(text, answers)  almost the real answer, a small typing mistake included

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

export function shown(text) {
  let tidy = plainMarks(text.normalize('NFC'))
    .replace(/^[\s.,!?;:()*_~-]+|[\s.,!?;:()*_~-]+$/gu, '')
    .replace(/\s+/gu, ' ')
  // A mark at the end alone stays: it's a letter in CHamoru.
  if (/^'.*'$/u.test(tidy)) tidy = tidy.slice(1, -1).trim()
  tidy = tidy.replace(/^(?:an?|the) (?=.*[\p{L}\p{Nd}])/iu, '')
  return (tidy || text).toUpperCase()
}

const words = text => plainMarks(text.normalize('NFD').replace(/\p{M}/gu, ''))
  .toLowerCase()
  .replace(/'/gu, '')
  .replace(/&/gu, ' and ')
  .split(/[^\p{L}\p{N}]+/u)
  .filter(Boolean)

function parts(text) {
  const all = words(text)
  const kept = all.filter(word => !FILLERS.has(word))
  return (kept.length > 0 ? kept : all).map(word => NUMBERS.get(word) ?? word)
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
  return answers.some(answer => {
    if (same(text, answer)) return true
    const needed = parts(answer)
    const numbers = numbersIn(needed)
    const isThere = word => typed.some(other => sameWord(word, other))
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
    // "A big robber crab" gives "robber crab" away. One word alone isn't enough: "chicken" isn't "chicken feet".
    return needed.length > 1 && (typed.join('').includes(needed.join('')) || needed.every(isThere))
  })
}
