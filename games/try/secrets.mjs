// Does anything that was sent give a secret away? Used on the views in simulate.mjs and on the raw bytes
// in play.mjs.
//
// A game's bot says what is secret in a state: a list of
//   { text: 'coconut crab', knows: ['p2'], tv: false }   these words, which only p2 may have been sent
//   { field: 'by' }                                      a name in a view that nobody should have yet
// `tv: true` means the TV may have it (a picture everyone looks at). When the list no longer holds a secret,
// it has been shown.

const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const word = text => new RegExp(`(?<![\\p{L}\\p{N}])${escape(text.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u')

export const keyOf = ({ text, field }) => (field === undefined ? `text:${text}` : `field:${field}`)

// Whole, without its spaces, or packed up as base64.
function wholeForms(text) {
  const forms = [{ how: 'whole', test: word(text) }]
  const base64 = Buffer.from(text).toString('base64').replace(/=+$/, '')
  if (base64.length >= 8) forms.push({ how: 'as base64', exact: base64 })
  return forms
}

// One word of several, or half of one long word.
function pieceForms(text) {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(part => part.length >= 4)
  if (words.length > 1) return words.map(part => ({ how: `the piece "${part}"`, test: word(part) }))
  const [only] = words
  if (!only || only.length < 8) return []
  const half = Math.ceil(only.length / 2)
  return [only.slice(0, half), only.slice(half)].map(part => ({ how: `the piece "${part}"`, test: word(part) }))
}

function look(forms, text, lower) {
  return forms.find(({ test, exact }) => (exact ? text.includes(exact) : test.test(lower)))?.how ?? null
}

// `during` is what was sent while this was a secret, `earlier` what was sent before that.
export function findSecret(secret, during, earlier = '') {
  if (secret.field !== undefined) {
    return new RegExp(`\\\\?"${escape(secret.field)}\\\\?"\\s*:`).test(during) ? `the field "${secret.field}"` : null
  }
  const lower = during.toLowerCase()
  const whole = wholeForms(secret.text)
  const found = look([...whole, ...pieceForms(secret.text)], during, lower)
  if (found) return found
  // Spelled out, letter by letter or in parts: {"a":"coco","b":"nut"}. Only values, one message at a time.
  const bare = letters(secret.text)
  if (bare.length >= 6) {
    for (const line of during.split('\n')) {
      // Every string, also the names, or a name's last quote would look like the start of the next one.
      const values = [...line.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?/g)].filter(([, , name]) => !name).map(([, value]) => value)
      if (letters(values.join('')).includes(bare)) return 'spelled out in parts'
    }
  }
  const before = earlier && look(whole, earlier, earlier.toLowerCase())
  return before ? `${before}, already before the round` : null
}

// Keeps up with a game as it changes, and says what was secret from when to when.
//   const watch = watchSecrets(state => [...], mark => ...)
//   watch.see(state)        call it at every change, before anything about it is sent
//   watch.done              [{ secret, from, to }]   from and to are what `mark()` gave
export function watchSecrets(secretsOf, mark) {
  const open = new Map()
  const done = []
  return {
    done,
    see(state) {
      const now = new Map((state === null ? [] : secretsOf(state)).map(secret => [keyOf(secret), secret]))
      const at = mark()
      for (const [key, entry] of open) {
        const next = now.get(key)
        if (next && String(next.knows) === String(entry.secret.knows)) continue
        done.push({ ...entry, to: at })
        open.delete(key)
      }
      for (const [key, secret] of now) if (!open.has(key)) open.set(key, { secret, from: at })
    },
  }
}

export const mayKnow = (secret, who) => (who === 'tv' ? secret.tv === true : (secret.knows ?? []).includes(who))
