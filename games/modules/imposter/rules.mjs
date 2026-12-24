// Imposter: everyone knows the word but one. The contract is in games/module-game.mjs.
//
// A word goes: look -> clue (one stage for each turn) -> talk -> vote -> count -> reveal -> guess (only when
// caught) -> result. `dropped` ends a word early, and `wait` is between words with fewer than three here.
//
// NOTHING MAY GIVE THE IMPOSTER AWAY before `reveal`. So until then:
//   - tv() reads nothing about the imposter, the word or who voted for whom.
//   - phone() differs between two players only inside `card`, which has the same keys and the same number of
//     bytes for everyone and for every word. `pad` fills it up.
//   - The phone says "I've looked" when the hold starts, before anything is read, so how long somebody stares
//     never shows on the TV.
//   - Who starts, the talk lines and the seats in a list never depend on who the imposter is.

import { readdirSync } from 'node:fs'
import { DEFAULT_ART_DIR } from '../../content.mjs'
import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'
import { loadWords } from '../../words/words.mjs'

// Only from loadWords(), never from the file: it leaves out the words the grandparents haven't checked, so a
// group can have fewer than ten. Without words this throws, and the loader leaves the whole game out.
export function groupsOf({ imposter, rejectedWords }) {
  if (imposter) return imposter.groups
  throw new Error(`no words: ${rejectedWords.map(({ file, reason }) => `${file}: ${reason}`).join('; ')}`)
}
export const GROUPS = groupsOf(loadWords())
const FEWEST_PICTURES = 4 // for a Little imposter to choose from
const MOST_WORDS = Math.max(FEWEST_PICTURES, ...GROUPS.map(({ words }) => words.length))

// Every picture in games/art/ but the animals people play as. A new one counts as soon as it's there:
// "ice-cream" for "ice cream", and "crab" also for "hermit crab". "Eggs" is an egg.
const ART = new Set(readdirSync(DEFAULT_ART_DIR).filter(file => file.endsWith('.svg') && !file.startsWith('avatar-')).map(file => file.slice(0, -4)))
export function pictureOf(word, art = ART) {
  const parts = word.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const names = [parts.join('-'), parts.at(-1)].flatMap(name => [name, name.replace(/s$/, ''), name.replace(/es$/, '')])
  return names.find(name => art.has(name)) ?? null
}
// One word for each picture of a group: two words with the same picture couldn't be told apart.
function drawnWords(words) {
  const seen = new Set()
  return words.filter(word => {
    const picture = pictureOf(word)
    if (picture === null || seen.has(picture)) return false
    seen.add(picture)
    return true
  })
}

export const LEAST = 3
export const TIMES = Object.freeze({
  look: 20_000,
  read: 3_000, // after the last one has started to look
  clue: 15_000,
  vote: 25_000,
  settle: 1_500, // after the last vote, to change a slip of the thumb
  revote: 8_000, // at least this long when the one you chose has left
  count: 3_500,
  reveal: 4_000,
  guess: 15_000,
  result: 7_000,
  dropped: 5_000,
})
const ROUNDS = { two: 2, three: 3, five: 5 }
const LINE_MS = 12_000
const TALK = { short: 45_000, normal: 60_000, long: 90_000 }

export const CARD_BYTES = 240

// "Mango, who do you suspect?" Anyone can be asked any of these, the imposter too.
export const TALK_LINES = Object.freeze([
  'who do you suspect?',
  'explain your clue!',
  'whose clue was strange?',
  'who do you trust most?',
  'whose clue was too easy?',
  'who is too quiet?',
  'give one more clue!',
])

export const actions = {
  look: { from: 'any', fields: {} },
  done: { from: 'any', fields: {} },
  ready: { from: 'any', fields: {} },
  vote: { from: 'any', fields: { entry: { min: 0, max: 7 } } }, // a place in `who`
  name: { from: 'any', fields: { entry: { min: 0, max: MOST_WORDS - 1 } } }, // a place in the group's words
}

const to = (state, stage, ms, now, more = {}) => ({ ...state, ...more, stage, ms, dueAt: now + ms })
// "Red rice", like "Imposter": a small first letter would tell them apart.
const big = word => word[0].toUpperCase() + word.slice(1)
const pick = (items, random) => shuffle(items, random)[0]
const left = state => state.who.filter(id => !state.gone.includes(id))
const hereOf = (state, seats) => left(state).filter(id => seats.some(seat => seat.id === id && !seat.away))

export function start({ seats, options, used, now, random }) {
  const state = {
    rounds: ROUNDS[options?.words] ?? ROUNDS.three,
    deck: [], // the words so far, the one being played last
    asked: used, // this evening, in other games too, the oldest first
    n: 0, played: 0, talkMs: TALK[options?.talk] ?? TALK.normal, been: [], score: {}, escapes: {}, who: [], gone: [],
  }
  return deal(state, seats, now, random)
}

// A word nobody has had this evening, from the group that was longest ago. With a Little player it's one with
// a picture, for as long as there are any left.
export function pickWord(asked, little, random, groups = GROUPS) {
  const when = new Map(asked.map((word, i) => [word, i]))
  const all = groups.map(({ name, words }) => ({ name, words, last: Math.max(...words.map(word => when.get(word) ?? -1)) }))
  const left = wordsOf => all.map(group => ({ ...group, words: wordsOf(group.words).filter(word => !when.has(word)) }))
    .filter(({ words }) => words.length > 0)
  let pool = little ? left(drawnWords) : []
  if (pool.length === 0) pool = left(words => words)
  if (pool.length === 0) return groups.flatMap(({ name, words }) => words.map(word => ({ name, word }))).sort((a, b) => when.get(a.word) - when.get(b.word))[0]
  const longest = Math.min(...pool.map(({ last }) => last))
  const { name, words } = pick(pool.filter(({ last }) => last === longest), random)
  return { name, word: pick(words, random) }
}

// What a caught imposter chooses from: the group's words, or for a Little one the pictures of them. A group
// with few pictures gets some from other groups.
function choicesFor({ name, word }, littleImposter, random) {
  const { words } = GROUPS.find(group => group.name === name)
  if (!littleImposter || pictureOf(word) === null) return shuffle(words, random)
  const own = [word, ...words.filter(other => other !== word)]
  const others = shuffle(GROUPS.filter(group => group.name !== name).flatMap(group => group.words), random)
  const drawn = drawnWords([...own, ...others])
  const size = Math.max(FEWEST_PICTURES, drawn.filter(other => words.includes(other)).length)
  return shuffle(drawn.slice(0, size), random)
}

// Nobody is it twice while at least three of the people playing could still be it. With fewer than that,
// everyone goes back in the hat, or the last ones would be known before the word starts.
export function nextImposter(playing, been, random) {
  const fresh = playing.filter(id => !been.includes(id))
  const again = fresh.length < LEAST
  const imposter = pick(again ? playing : fresh, random)
  return { imposter, been: again ? [imposter] : [...been, imposter] }
}

// The next word, the end after the last one, or a wait. The room ends a wait after 30 s.
function deal(state, seats, now, random) {
  if (state.n === state.rounds) return { state: { ...state, stage: 'over', ms: 0, dueAt: null }, window: true }
  const who = whoPlays(seats)
  if (who.length < LEAST) return { state: { ...state, stage: 'wait', ms: 0, dueAt: null, who, gone: [] }, window: true }
  const little = littleOnes(seats).filter(id => who.includes(id))
  const { imposter, been } = nextImposter(who, state.been, random)
  const { name, word } = pickWord(state.asked, little.length > 0, random)
  const words = choicesFor({ name, word }, little.includes(imposter), random)
  const next = to(state, 'look', TIMES.look, now, {
    n: state.n + 1,
    deck: [...state.deck, { group: name, word: big(word), words: words.map(big) }],
    asked: [...state.asked.filter(other => other !== word), word],
    who,
    gone: [],
    little,
    imposter,
    been,
    order: shuffle(who, random),
    laps: who.length <= 4 ? 2 : 1,
    turn: 0,
    seen: [],
    lines: [],
    ready: [],
    votes: {},
    accused: null,
    named: null,
  })
  return { state: next, window: true, used: [word] }
}

const speaker = state => state.order[state.turn % state.order.length]
const after = (state, seats) => {
  const here = hereOf(state, seats)
  const rest = Array.from({ length: state.order.length * state.laps }, (_, turn) => turn).slice(state.turn + 1)
  const turn = rest.find(other => here.includes(state.order[other % state.order.length]))
  return turn === undefined ? null : state.order[turn % state.order.length]
}

function clueFrom(state, turn, seats, now, random) {
  const here = hereOf(state, seats)
  for (let next = turn; next < state.order.length * state.laps; next++) {
    if (here.includes(state.order[next % state.order.length])) {
      return { state: to(state, 'clue', TIMES.clue, now, { turn: next }), window: true }
    }
  }
  // A new question every 12 seconds or so, going round so nobody is asked twice before the others.
  const asked = shuffle(here, random)
  const lines = shuffle(TALK_LINES, random).slice(0, here.length && Math.round(state.talkMs / LINE_MS))
    .map((text, i) => ({ id: asked[i % asked.length], text }))
  return { state: to(state, 'talk', state.talkMs, now, { lines }), window: true }
}

const toVote = (state, now) => ({ state: to(state, 'vote', TIMES.vote, now), window: true })

function tally(state) {
  const counts = left(state).map(id => ({ id, n: Object.values(state.votes).filter(vote => vote === id).length }))
  const most = Math.max(0, ...counts.map(({ n }) => n))
  const top = counts.filter(({ n }) => n === most)
  return { counts, accused: most > 0 && top.length === 1 ? top[0].id : null }
}

const isCaught = state => state.accused === state.imposter

function toResult(state, now, named = null) {
  const caught = isCaught(state)
  const points = {}
  for (const id of left(state)) {
    if (id !== state.imposter) points[id] = caught ? 2 : 0
    else if (caught) points[id] = named === state.deck[state.n - 1].word ? 1 : 0
    else points[id] = 3
  }
  const score = { ...state.score }
  for (const [id, n] of Object.entries(points)) score[id] = (score[id] ?? 0) + n
  const escapes = caught ? state.escapes : { ...state.escapes, [state.imposter]: (state.escapes[state.imposter] ?? 0) + 1 }
  return { state: to(state, 'result', TIMES.result, now, { named, gained: points, score, escapes, played: state.played + 1 }), points, window: true }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random }) {
  switch (state.stage) {
    case 'look': return clueFrom(state, 0, seats, now, random)
    case 'clue': return clueFrom(state, state.turn + 1, seats, now, random)
    case 'talk': return toVote(state, now)
    case 'vote': return { state: to(state, 'count', TIMES.count, now, { accused: tally(state).accused }), window: true }
    case 'count': return { state: to(state, 'reveal', TIMES.reveal, now), window: true }
    case 'reveal':
      return isCaught(state) ? { state: to(state, 'guess', TIMES.guess, now), window: true } : toResult(state, now)
    case 'guess': return toResult(state, now)
    default: return deal(state, seats, now, random)
  }
}

// What may happen now that somebody has acted, left or gone away.
function settle(state, seats, now, random) {
  const sooner = ms => ({ state: { ...state, dueAt: Math.min(state.dueAt, now + ms) } })
  if (state.stage === 'look' && allDone(seats, left(state), id => state.seen.includes(id))) return sooner(TIMES.read)
  if (state.stage === 'vote' && allDone(seats, left(state), id => Object.hasOwn(state.votes, id))) return sooner(TIMES.settle)
  if (state.stage === 'clue' && !hereOf(state, seats).includes(speaker(state))) return clueFrom(state, state.turn + 1, seats, now, random)
  if (state.stage === 'talk') {
    const { ready, need } = readiness(state, seats)
    if (ready >= need) return toVote(state, now)
  }
  return { state }
}

function readiness(state, seats) {
  const here = hereOf(state, seats)
  return { ready: here.filter(id => state.ready.includes(id)).length, need: Math.floor(here.length / 2) + 1 }
}

export function act(state, { seats, player, action, now, random }) {
  if (!left(state).includes(player.id)) return { refuse: 'not-you' }
  const needs = { look: 'look', done: 'clue', ready: 'talk', vote: 'vote', name: 'guess' }
  if (state.stage !== needs[action.type]) return { refuse: 'not-now' }
  switch (action.type) {
    case 'look':
      if (state.seen.includes(player.id)) return { refuse: 'already' }
      return settle({ ...state, seen: [...state.seen, player.id] }, seats, now, random)
    case 'done':
      if (speaker(state) !== player.id) return { refuse: 'not-you' }
      return clueFrom(state, state.turn + 1, seats, now, random)
    case 'ready':
      if (state.ready.includes(player.id)) return { refuse: 'already' }
      return settle({ ...state, ready: [...state.ready, player.id] }, seats, now, random)
    case 'vote': {
      const id = state.who[action.entry]
      if (id === player.id || !left(state).includes(id)) return { refuse: 'bad-choice' }
      return settle({ ...state, votes: { ...state.votes, [player.id]: id } }, seats, now, random)
    }
    default: {
      if (player.id !== state.imposter) return { refuse: 'not-you' }
      // This group can be shorter than the longest one.
      const { words } = state.deck[state.n - 1]
      return action.entry < words.length ? toResult(state, now, words[action.entry]) : { refuse: 'bad-choice' }
    }
  }
}

export function seat(state, { seats, player, change, now, random }) {
  const { [player.id]: _, ...rest } = state.score
  const score = change === 'left' || change === 'removed' ? rest : state.score
  if (state.stage === 'wait') return whoPlays(seats).length < LEAST ? { state: { ...state, score } } : deal({ ...state, score }, seats, now, random)
  if (change === 'joined' || change === 'back') return { state }
  if (change === 'away') return settle(state, seats, now, random)
  if (!left(state).includes(player.id)) return { state: { ...state, score } }
  const next = { ...state, score, gone: [...state.gone, player.id] }
  if (state.stage === 'result' || state.stage === 'dropped') return { state: next }
  // Once caught, leaving takes nothing away from the others, however few they are.
  if (player.id === state.imposter && isCaught(state)) return toResult(next, now)
  if (player.id === state.imposter || left(next).length < LEAST) {
    const why = player.id === state.imposter ? 'imposter' : 'few'
    return { state: to(next, 'dropped', TIMES.dropped, now, { why }), window: true }
  }
  // A vote for someone who has left is given back, with time to use it.
  const votes = Object.entries(state.votes)
  const kept = votes.filter(([from, id]) => from !== player.id && id !== player.id)
  next.votes = Object.fromEntries(kept)
  if (state.stage === 'vote' && votes.some(([from, id]) => from !== player.id && id === player.id)) {
    next.dueAt = Math.max(state.dueAt, now + TIMES.revote)
  }
  return settle(next, seats, now, random)
}

export const skip = (state, { seats, now, random }) =>
  (['result', 'dropped', 'wait'].includes(state.stage) ? { refuse: 'not-now' } : deal(state, seats, now, random))

// No timer bar where there's nothing to do: the bar would only hurry the big moments.
const TIMED = ['look', 'clue', 'talk', 'vote', 'guess']
const base = state => ({
  stage: state.stage,
  pill: `Word ${Math.max(1, state.n)} of ${state.rounds}`,
  ...(TIMED.includes(state.stage) ? { durationMs: state.ms } : {}),
})

// Everything from the reveal on is the same for everybody.
function told(state) {
  const { group, word, words } = state.deck[state.n - 1]
  const { stage, imposter, accused } = state
  const seated = id => (left(state).includes(id) ? id : null)
  switch (stage) {
    case 'count': return { group, votes: tally(state).counts, accused: seated(accused), level: accused === null }
    case 'reveal': return { group, accused: seated(accused), imposter, caught: isCaught(state) }
    case 'guess': return { group, imposter, words }
    case 'result': return { group, imposter: seated(imposter), caught: isCaught(state), word, words, named: state.named, gained: state.gained }
    default: return { group, word, why: state.why }
  }
}

const missing = seats => ({ missing: Math.max(1, LEAST - whoPlays(seats).length) })

export function tv(state, { seats }) {
  if (state.stage === 'wait') return { ...base(state), ...missing(seats) }
  const { group } = state.deck[state.n - 1]
  const ids = left(state)
  switch (state.stage) {
    case 'look': return { ...base(state), group, ids, first: state.n === 1, done: state.seen.filter(id => ids.includes(id)) }
    case 'clue': return {
      ...base(state), group,
      ids: state.order.filter(id => ids.includes(id)),
      at: speaker(state),
      next: after(state, seats),
      lap: Math.floor(state.turn / state.order.length) + 1,
      laps: state.laps,
    }
    case 'talk': return { ...base(state), group, ids, lines: state.lines.filter(({ id }) => ids.includes(id)), ...readiness(state, seats) }
    case 'vote': return { ...base(state), group, ids, done: ids.filter(id => Object.hasOwn(state.votes, id)) }
    default: return { ...base(state), ...told(state) }
  }
}

// The one place that differs between phones. Three short lines that look alike from the sofa, whichever they are.
export function cardFor(state, id) {
  const { word } = state.deck[state.n - 1]
  const knows = id !== state.imposter
  const card = {
    top: knows ? 'Your word is' : "You're the",
    big: knows ? word : 'Imposter',
    low: knows ? "Don't say it!" : 'Blend in!',
    // Little ones always get a picture: the word's, a plain one when nobody has drawn it, or the mask.
    picture: state.little.includes(id) ? (knows ? pictureOf(word) ?? 'plain.svg' : 'mask.svg') : null,
    pad: '',
  }
  const size = Buffer.byteLength(JSON.stringify(card), 'utf8')
  return { ...card, pad: '.'.repeat(Math.max(0, CARD_BYTES - size)) }
}

export function phone(state, { seats, player }) {
  if (state.stage === 'wait') return { ...base(state), ...missing(seats) }
  if (!left(state).includes(player.id)) return null
  const { group } = state.deck[state.n - 1]
  const open = () => ({ ...base(state), group, card: cardFor(state, player.id) })
  switch (state.stage) {
    case 'look': return { ...open(), looked: state.seen.includes(player.id) }
    case 'clue': return { ...open(), at: speaker(state), next: after(state, seats) }
    case 'talk': return { ...open(), said: state.ready.includes(player.id), ...readiness(state, seats) }
    case 'vote': return {
      ...base(state),
      group,
      entries: state.who.flatMap((id, entry) => (id === player.id || state.gone.includes(id) ? [] : [{ entry, id }])),
      chosen: state.who.indexOf(state.votes[player.id]),
    }
    case 'guess': return {
      ...base(state),
      ...told(state),
      // On the phone of a caught Little imposter, and nowhere else: the TV never shows who is little.
      ...(player.id === state.imposter && state.little.includes(player.id) ? { pictures: told(state).words.map(word => pictureOf(word)) } : {}),
    }
    default: return { ...base(state), ...told(state) }
  }
}

// `early` is when too few are left to go on. A word that was skipped or dropped wasn't played.
export function finished(state, { seats, early }) {
  if (early ? state.played === 0 : state.stage !== 'over') return null
  const score = Object.fromEntries(Object.entries(state.score).filter(([id]) => seats.some(seat => seat.id === id)))
  const most = Math.max(0, ...Object.values(score))
  if (most === 0) return { moment: { text: 'No points this time!', ids: [] } }
  // It stands on everyone's phone, the losers' too, so it speaks about the winners.
  const ids = Object.keys(score).filter(id => score[id] === most)
  const fooled = ids.filter(id => state.escapes[id]).length
  const say = text => ({ moment: { text, ids } })
  if (ids.length > 1) {
    if (!fooled) return say('They caught the imposters together!')
    return say(fooled === ids.length ? 'Nobody could catch them!' : 'Level at the top!')
  }
  if (!fooled) return say('The winner caught the most imposters!')
  return say(state.escapes[ids[0]] > 1 ? `The winner fooled everyone ${state.escapes[ids[0]]} times!` : 'The winner fooled everyone!')
}
