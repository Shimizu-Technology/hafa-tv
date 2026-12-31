// Does anything that was sent give a secret away? Used on the views in simulate.mjs and on the raw bytes
// in play.mjs.
//
// A game's bot says what is secret in a state: a list of
//   { text: 'coconut crab', knows: ['p2'], tv: false }   these words, which only p2 may have been sent
//   { field: 'by' }                                      a name in a view that nobody should have yet
// `tv: true` means the TV may have it (a picture everyone looks at). When the list no longer holds a secret,
// it has been shown. `wholeOnly: true` is for a phrase of ordinary words ("Brushing your teeth"): only the whole
// phrase counts, also packed up or spelled out, and its single words are not looked for.
//
// Two things look like a secret and aren't. The room talks around every game (the list of games has a "title",
// a player is "playing"), so a field or one ordinary word only counts in the game's own part. And a question
// may have one word of its answer in it, so a single word of several is listed for a person to look at.

const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Every word is looked for after every tap of thousands of games, so what's worked out from one is kept.
const keep = make => {
  const kept = new Map()
  return key => {
    if (!kept.has(key)) kept.set(key, make(key))
    return kept.get(key)
  }
}
const word = keep(text => new RegExp(`(?<![\\p{L}\\p{N}])${escape(text.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u'))
const fieldForm = keep(field => new RegExp(`\\\\?"${escape(field)}\\\\?"\\s*:`))

export const keyOf = ({ text, field }) => (field === undefined ? `text:${text}` : `field:${field}`)

// Whole, also with something else or nothing between its words ("coconut-crab.svg", "coconutCrab"), or packed up as
// base64. Only what a game does by accident: nobody hides an answer on purpose.
const wholeForms = keep(text => {
  const forms = [{ how: 'whole', test: word(text) }]
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  if (words.length > 1) {
    forms.push({ how: 'whole', test: new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[^\\p{L}\\p{N}"]{0,3}')}(?![\\p{L}\\p{N}])`, 'u') })
  }
  const base64 = Buffer.from(text).toString('base64').replace(/=+$/, '')
  if (base64.length >= 8) forms.push({ how: 'as base64', exact: base64 })
  else if (base64.length >= 6) forms.push({ how: 'as base64', exact: base64, alone: new RegExp(`(?<![\\w+/])${escape(base64)}(?![\\w+/])`) })
  return forms
})

// "coconut%20crab", as it stands in an address.
const plain = text => !text.includes('%') ? text : text.replace(/(?:%[\da-f]{2})+/gi, part => {
  try { return decodeURIComponent(part) } catch { return part }
})

// One word of several, or half of one long word.
const pieceForms = keep(text => {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(part => part.length >= 4)
  if (words.length > 1) return words.map(part => ({ how: `the piece "${part}"`, test: word(part) }))
  const [only] = words
  if (!only || only.length < 8) return []
  const half = Math.ceil(only.length / 2)
  return [only.slice(0, half), only.slice(half)].map(part => ({ how: `the piece "${part}"`, test: word(part) }))
})

const fits = (text, lower) => ({ test, exact, alone }) => (alone ? alone.test(text) : exact ? text.includes(exact) : test.test(lower))
const look = (forms, text, lower) => forms.find(fits(text, lower))?.how ?? null
const isOneWord = text => /^(a|an|the)\s+[\p{L}\p{N}]+$/iu.test(text.trim()) // "A ghost"
const isPhrase = text => /[\p{L}\p{N}][^\p{L}\p{N}]+[\p{L}\p{N}]/u.test(text)

// What the room itself says around any game, name by name. Everything else in a message is the game's own part, so
// a name nobody knows here is searched and not overlooked. `true` is a whole value the room fills in.
const all = names => Object.fromEntries(names.split(' ').map(name => [name, true]))
const SEAT = all('id avatar name score place isHost connected away colorSlot little')
const VIEW = {
  ...all('viewer status stageNumber code seatsMax game title stage timeLeftMs canSkip little reason message howTo'),
  you: SEAT,
  players: SEAT,
  setup: { ...all('game title icon ok why packKind needed little games options'), crown: SEAT },
}
const CONTROL = {
  ...all('v chosen options games'),
  room: { ...all('id status game stage needed canSkip turnPlayerId'), players: SEAT },
}
const LINE = all('connection')

function split(value, known) {
  if (known === true) return { rest: value }
  if (Array.isArray(value)) {
    const parts = value.map(one => split(one, known))
    return Object.fromEntries(['own', 'rest'].map(side => [side, parts.map(part => part[side]).filter(part => part !== undefined)])
      .filter(([, list]) => list.length > 0))
  }
  if (known === undefined || value === null || typeof value !== 'object') return known === undefined ? { own: value } : { rest: value }
  const sides = { own: {}, rest: {} }
  for (const [key, one] of Object.entries(value)) {
    const parts = split(one, Object.hasOwn(known, key) ? known[key] : undefined)
    for (const side of ['own', 'rest']) if (parts[side] !== undefined) sides[side][key] = parts[side]
  }
  return Object.fromEntries(Object.entries(sides).filter(([, part]) => Object.keys(part).length > 0))
}

// One message in two parts: `own` is what the game itself says, `rest` what the room says around it.
function twoParts(value) {
  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value)
  // Between games there's no game to have a secret, but a list of them, and the last one's results.
  if (isObject && typeof value.viewer === 'string' && value.status !== 'playing') return { own: '', rest: JSON.stringify(value) }
  const known = !isObject ? undefined : typeof value.viewer === 'string' ? VIEW : 'chosen' in value && 'games' in value ? CONTROL : LINE
  const { own, rest } = split(value, known)
  return { own: own === undefined ? '' : JSON.stringify(own), rest: rest === undefined ? '' : JSON.stringify(rest) }
}

export const readView = view => [twoParts(view)]
// The lines around a message: headers, an event's name, and the length of a chunk, which may well be "dad".
const AROUND = /^(HTTP\/1\.1 .*|[\w-]+: .*|[\da-f]*)\r?$/i
export const readBytes = text => text.split('\n').map(line => {
  const json = line.startsWith('data: ') ? line.slice(6) : line
  if (json === line && AROUND.test(line)) return { own: '', rest: line }
  try { return twoParts(JSON.parse(json)) } catch { return { own: line, rest: '' } }
})

// What a guest's page got over its line, as lines for readBytes. A view there doesn't say whose it is, and is one all the same.
export function frameLines(text) {
  let message
  try { message = JSON.parse(text) } catch { return `${text}\n` }
  return Object.entries(message ?? {}).map(([what, value]) =>
    `data: ${JSON.stringify(what === 'screen' || what === 'me' ? { viewer: 'far', ...value } : { [what]: value })}\n`).join('')
}

// `sent` is what was sent while this was a secret, from readView or readBytes. `others` are all the secrets there
// were: "a robot" isn't given away by "a robot learning to hula", which has its own turn to be looked for.
export function findSecret(secret, sent, others = []) {
  if (secret.field !== undefined) {
    return sent.some(({ own }) => fieldForm(secret.field).test(own)) ? `the field "${secret.field}"` : null
  }
  const whole = wholeForms(secret.text)
  const pieces = secret.wholeOnly ? [] : pieceForms(secret.text)
  const bare = letters(secret.text)
  const mine = secret.text.toLowerCase()
  const longer = [...others].filter(other => other.length > mine.length && other.toLowerCase() !== mine && word(secret.text).test(other.toLowerCase()))
  for (const { own: said, rest: around } of sent) {
    const rest = plain(around)
    const own = longer.reduce((text, other) => text.replace(new RegExp(escape(other), 'giu'), ''), plain(said))
    const lower = own.toLowerCase()
    const found = look(whole, own, lower) ?? look(isPhrase(secret.text) ? whole : whole.slice(1), rest, rest.toLowerCase())
    if (found) return found
    if (pieces.length > 1 && pieces.every(fits(own, lower))) return 'in pieces'
    const drawing = pieces.length > 0 && look(pieces, own, (lower.match(/[\w/-]+\.svg/g) ?? []).join(' '))
    if (drawing) return `${drawing} as a picture's name`
    // Spelled out, letter by letter or in parts: {"a":"coco","b":"nut"}. Only values, one message at a time.
    for (const part of bare.length >= 3 ? [own, rest] : []) {
      // Every string, also the names, or a name's last quote would look like the start of the next one.
      const values = [...part.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?/g)].filter(([, , name]) => !name).map(([, value]) => value)
      if (bare.length >= 6 && letters(values.join('')).includes(bare)) return 'spelled out in parts'
      // A short word turns up in anything that's put together, so there only letter by letter counts.
      const byLetter = values.map(value => (letters(value).length === 1 ? letters(value) : ' ')).join('')
      if (byLetter.includes(bare)) return 'spelled out letter by letter'
    }
  }
  return null
}

// The words around a secret that was found, and which stage that message was about, for whoever has to find out why.
export function quote(secret, sent) {
  const wanted = (secret.text ?? `"${secret.field}"`).toLowerCase()
  for (const { own, rest } of sent) {
    for (const part of [own, rest]) {
      const at = part.toLowerCase().indexOf(wanted)
      if (at === -1) continue
      const stage = /"stageNumber":(\d+)/.exec(rest + own)?.[1]
      return `${stage ? `stage ${stage}: ` : ''}…${part.slice(Math.max(0, at - 70), at + wanted.length + 40)}…`
    }
  }
  return null
}

// One word of a longer secret, in the game's own part. It may be the question's own word, so it's for a person.
export function findPiece(secret, sent) {
  if (secret.text === undefined || secret.wholeOnly) return null
  const pieces = pieceForms(secret.text)
  for (const { own } of sent) {
    const found = look(pieces, own, own.toLowerCase())
    if (found) return found
  }
  return null
}

// --- The files a page loads: scripts, styles and drawings, the same for everybody and in every round ---
//
// A page may load them again in the middle of a round, and they are full of ordinary words. So they aren't
// searched with the messages of that round. Each is looked at once, by itself.

const FILE = /^\/(?:[^?]*\.(?:js|css|svg)|art\/list\.json)?$/
const PUBLIC = /^\/art\// // The names and drawings of all pictures are public.

// The body of one answer, and whether all of it was sent. Node sends a file with its length or in chunks.
function bodyOf(head, bytes) {
  if (!/^transfer-encoding: *chunked/im.test(head)) {
    return { body: bytes, whole: Number(/^content-length: *(\d+)/im.exec(head)?.[1]) === bytes.length }
  }
  const parts = []
  for (let at = 0; ;) {
    const line = bytes.indexOf('\r\n', at)
    const size = line === -1 ? NaN : parseInt(bytes.subarray(at, line).toString(), 16)
    if (!(size > 0)) return { body: Buffer.concat(parts), whole: size === 0 }
    parts.push(bytes.subarray(line + 2, line + 2 + size))
    at = line + 2 + size + 2
  }
}

// `known` has the files as they really are (path -> bytes). For any other the first whole one that was sent
// counts. What isn't the same as that is no shared file, and stays with the messages.
// Returns { files: path -> bytes, rest: chunk -> what's left of it to search, its headers }.
export function takeOutFiles(chunks, known = new Map()) {
  const answers = new Map()
  for (const chunk of chunks) {
    if (!FILE.test(chunk.path ?? '')) continue
    if (!answers.has(chunk.request)) answers.set(chunk.request, [])
    answers.get(chunk.request).push(chunk)
  }
  const files = new Map()
  const rest = new Map()
  for (const parts of answers.values()) {
    const { path } = parts[0]
    const bytes = Buffer.concat(parts.map(part => part.bytes))
    const end = bytes.indexOf('\r\n\r\n') + 4
    if (end < 4) continue
    const head = bytes.subarray(0, end)
    const { body, whole } = bodyOf(head.toString(), bytes.subarray(end))
    const real = known.get(path) ?? files.get(path) ?? (whole ? body : null)
    // A line that was cut in the middle sent the first part of it.
    if (real === null || !(whole ? body.equals(real) : body.equals(real.subarray(0, body.length)))) continue
    files.set(path, real)
    parts.forEach((part, i) => rest.set(part, i === 0 ? head : Buffer.alloc(0)))
  }
  return { files, rest }
}

// Does one of these files have the answers in it? One ordinary word proves nothing: "map" and "dog" are in many
// scripts, and "a ghost" too. A whole phrase does, or a word packed up, or half of the answers there were, when that's three or more, or
// all of them. `words` are the others, to look at.
export function findInFile(texts, path, bytes) {
  if (PUBLIC.test(path)) return { found: [], words: [] }
  const text = bytes.toString('utf8')
  const lower = text.toLowerCase()
  const there = [...new Set(texts)].filter(secret => letters(secret) !== '')
    .map(secret => ({ secret, how: look(wholeForms(secret), text, lower) }))
  const hits = there.filter(({ how }) => how !== null)
  const many = (hits.length > 1 && hits.length === there.length) || (hits.length >= 3 && hits.length >= there.length / 2)
  const proof = ({ secret, how }) => many || how !== 'whole' || (isPhrase(secret) && !isOneWord(secret))
  return { found: hits.filter(proof).map(({ secret }) => secret), words: hits.filter(hit => !proof(hit)).map(({ secret }) => secret) }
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

// A guest has a picture of the TV beside their own phone.
export const mayKnow = (secret, who, isFar = false) => (who === 'tv' ? secret.tv === true : (secret.knows ?? []).includes(who) || (isFar && secret.tv === true))
