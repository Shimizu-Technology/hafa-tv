// Fake Answer: make up an answer to a strange question, then spot the real one among everybody's.
//
// One question goes: write, choose, show, board. `show` is a list of steps that the clock walks through:
// every made-up answer from the least chosen up (first who fell for it, then who wrote it), and the real one last.
//
// Until its step comes, nothing says which answer is real or who wrote what. `card()` is the only place
// that puts an answer into a view, and it gives the words alone.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'
import { QUESTIONS } from './questions.mjs'
import { inFull, same, shown, tooClose } from './text.mjs'

const HOW_MANY = { three: 3, five: 5, eight: 8 }
const TIMES = {
  normal: { write: 50_000, choose: 25_000 },
  relaxed: { write: 80_000, choose: 40_000 },
}
const LEAST_CARDS = 4
const REAL_POINTS = 2

// [longest, all of them together, shortest]: each answer gets less time when there are many.
export const SHOW_MS = Object.freeze({
  quiet: [2600, 7500, 1500], // An answer nobody chose, with its writer.
  fell: [2600, 8000, 2000], // Who fell for it…
  writer: [2600, 8000, 2000], // …and who wrote it.
  drum: 1800,
  real: 5500,
  board: 3800,
})
const share = ([longest, all, shortest], n) => Math.round(Math.max(shortest, Math.min(longest, all / n)))

export const actions = {
  write: { from: 'any', fields: { text: { letters: 30 } } },
  idea: { from: 'any', fields: {} },
  pick: { from: 'any', fields: { n: { min: 0, max: 2 } } },
  choose: { from: 'any', fields: { card: { min: 0, max: 8 } } },
  hide: { from: 'crown', fields: { card: { min: 0, max: 8 } } },
}

// ---- One question after the other

export function start({ seats, options, data, used, now, random }) {
  const total = HOW_MANY[options.questions] ?? HOW_MANY.five
  const all = data.questions ?? QUESTIONS // Only tests bring their own.
  const questions = mixed(notAskedYet(all, used, total, random), total, random)
  return write({
    questions,
    silly: shuffle(data.silly.answers, random),
    times: TIMES[options.time] ?? TIMES.normal,
    q: -1,
    tally: {},
  }, seats, now, random)
}

// The questions nobody has had this evening. With too few of those left the list starts again: they all come,
// and the rest is picked from the half that was asked the longest ago.
function notAskedYet(all, used, total, random) {
  const fresh = all.filter(({ id }) => !used.includes(id))
  const missing = Math.min(total, all.length) - fresh.length
  if (missing <= 0) return fresh
  const asked = used.map(id => all.find(one => one.id === id)).filter(Boolean)
  const longAgo = asked.slice(0, Math.max(missing, Math.ceil(asked.length / 2)))
  return [...fresh, ...shuffle(longAgo, random).slice(0, missing)]
}

// About a third of them from the Pacific, wherever they fall.
function mixed(all, total, random) {
  const shuffled = shuffle(all, random)
  const near = shuffled.filter(({ about }) => about === 'pacific').slice(0, Math.round(total * 0.36))
  const far = shuffled.filter(one => one.about !== 'pacific').slice(0, total - near.length)
  const rest = shuffled.filter(one => !near.includes(one) && !far.includes(one))
  return shuffle([...near, ...far, ...rest].slice(0, total), random)
}

function write(before, seats, now, random) {
  const { questions, silly, times, tally } = before
  const q = before.q + 1
  if (q >= questions.length) return { state: { ...before, phase: 'over', dueAt: null } }
  const who = whoPlays(seats)
  const little = littleOnes(seats).filter(id => who.includes(id))
  const decoys = shuffle(questions[q].decoys, random)
  // A little player's three: two good ones and a silly one that isn't nearly the real one. Those that were
  // shown go to the end of the row, so the others come first.
  const right = [questions[q].answer, ...questions[q].accept]
  const fits = silly.filter(text => !tooClose(text, right)).slice(0, little.length)
  const ready = Object.fromEntries(little.map((id, i) => [id, shuffle([
    decoys[(2 * i) % decoys.length],
    decoys[(2 * i + 1) % decoys.length],
    fits[i % fits.length],
  ], random)]))
  return {
    window: true,
    used: [questions[q].id], // Only what was shown: a game that ends early keeps the rest for later.
    state: {
      questions, silly: [...silly.filter(text => !fits.includes(text)), ...fits], times, tally,
      q, phase: 'write', who, ready, decoys, ideas: {}, written: {}, dueAt: now + times.write,
    },
  }
}

const question = state => state.questions[state.q]
const isLast = state => state.q === state.questions.length - 1
const isNextLast = state => state.q === state.questions.length - 2

// The decoys the fewest people have seen come first: whoever was offered one knows that it isn't real.
function leastSeen(state) {
  const seen = [...Object.values(state.ready).flat(), ...Object.values(state.ideas)]
  const times = decoy => seen.filter(other => other === decoy).length
  return [...state.decoys].sort((a, b) => times(a) - times(b))
}

function choose(state, now, random) {
  const cards = []
  const add = (text, more) => {
    const twin = cards.find(card => same(card.text, text))
    if (!twin) cards.push({ text: shown(text), by: [], real: false, hidden: false, ...more })
    else if (more.by) twin.by = [...twin.by, ...more.by]
    return !twin
  }
  add(question(state).answer, { real: true })
  for (const id of state.who) if (Object.hasOwn(state.written, id)) add(state.written[id], { by: [id] })
  // Whoever didn't write gets a decoy put in for them, which earns nobody anything.
  let missing = state.who.filter(id => !Object.hasOwn(state.written, id)).length
  for (const decoy of leastSeen(state)) {
    if (missing <= 0 && cards.length >= LEAST_CARDS) break
    if (add(decoy, {})) missing--
  }
  const { ready, ideas, written, decoys, ...rest } = state
  return {
    window: true,
    state: { ...rest, phase: 'choose', cards: shuffle(cards, random), votes: {}, dueAt: now + state.times.choose },
  }
}

const fellFor = (state, n) => Object.keys(state.votes).filter(id => state.votes[id] === n)

function show(state, now) {
  const inPlay = state.cards.filter(card => !card.hidden).length
  const counts = inPlay >= 2 // The crown player took nearly everything away: the real answer, and no points.
  const fakes = state.cards
    .map((card, n) => ({ card, n, votes: fellFor(state, n).length }))
    .filter(({ card }) => counts && !card.real && !card.hidden)
    .sort((a, b) => a.votes - b.votes)
  const quiet = fakes.filter(({ votes }) => votes === 0).length
  const loud = fakes.length - quiet
  const real = state.cards.findIndex(card => card.real)
  const steps = [
    ...fakes.flatMap(({ n, votes }) => (votes === 0
      ? [{ card: n, beat: 'writer', ms: share(SHOW_MS.quiet, quiet) }]
      : ['fell', 'writer'].map(beat => ({ card: n, beat, ms: share(SHOW_MS[beat], loud) })))),
    { card: real, beat: 'drum', ms: SHOW_MS.drum },
    { card: real, beat: 'real', ms: SHOW_MS.real },
  ]
  return { window: true, state: { ...state, phase: 'show', counts, steps, step: 0, dueAt: now + steps[0].ms } }
}

// The points come with the real answer, so a made-up one that was hidden before then earns nothing.
// Then the prompt is a new one, so a late "take it away" can't change what has been paid.
function nextStep(state, seats, now) {
  const step = state.step + 1
  if (step === state.steps.length) return board(state, now)
  const next = { ...state, step, dueAt: now + state.steps[step].ms }
  if (state.steps[step].beat !== 'real') return { state: next }
  const gains = state.counts ? count(state, seats) : {}
  const tally = { ...state.tally }
  const points = {}
  for (const [id, { fooled, found, points: earned }] of Object.entries(gains)) {
    const had = tally[id] ?? { fooled: 0, found: 0, points: 0 }
    tally[id] = { fooled: had.fooled + fooled, found: had.found + found, points: had.points + earned }
    points[id] = earned
  }
  return { window: true, state: { ...next, gains: points, tally }, points }
}

// Nobody who has left: they'd come back into the tally and could win it.
function count(state, seats) {
  const times = isLast(state) ? 2 : 1
  return Object.fromEntries(here(state.who, seats).map(id => {
    const found = Object.hasOwn(state.votes, id) && state.cards[state.votes[id]].real ? 1 : 0
    const fooled = state.cards.reduce((sum, card, n) => (
      card.by.includes(id) && !card.hidden ? sum + fellFor(state, n).length : sum), 0)
    return [id, { fooled, found, points: (found * REAL_POINTS + fooled) * times }]
  }))
}

function board(state, now) {
  if (isLast(state)) return { state: { ...state, phase: 'over', dueAt: null } }
  return { window: true, state: { ...state, phase: 'board', dueAt: now + SHOW_MS.board } }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random }) {
  if (state.phase === 'write') return choose(state, now, random)
  if (state.phase === 'choose') return show(state, now)
  if (state.phase === 'show') return nextStep(state, seats, now)
  return write(state, seats, now, random)
}

// Everyone who is still here is done: go on at once.
function goOn(state, seats, now, random) {
  if (state.phase === 'write' && allDone(seats, state.who, id => Object.hasOwn(state.written, id))) return choose(state, now, random)
  if (state.phase === 'choose' && allDone(seats, state.who, id => Object.hasOwn(state.votes, id))) return show(state, now)
  return { state }
}

// ---- What players do

export function act(state, { seats, player, action, now, random }) {
  const { id } = player
  if (action.type === 'hide') return hide(state, action.card, seats, now, random)
  if (!state.who.includes(id)) return { refuse: 'not-you' }

  if (action.type === 'choose') {
    if (state.phase !== 'choose') return { refuse: 'not-now' }
    const card = state.cards[action.card]
    if (!card || card.hidden || card.by.includes(id)) return { refuse: 'bad-choice' }
    return goOn({ ...state, votes: { ...state.votes, [id]: action.card } }, seats, now, random)
  }

  if (state.phase !== 'write') return { refuse: 'not-now' }
  const ready = state.ready[id]
  if ((action.type === 'pick') !== (ready !== undefined)) return { refuse: 'not-you' }
  if (action.type === 'idea') {
    const idea = state.ideas[id] ?? leastSeen(state)[0]
    return { state: { ...state, ideas: { ...state.ideas, [id]: idea } }, reply: { idea } }
  }
  const text = action.type === 'pick' ? ready[action.n] : action.text
  const { answer, accept } = question(state)
  // Only this player hears of it, and nothing anyone else can see changes.
  if (action.type === 'write' && tooClose(text, [answer, ...accept])) return { state, reply: { close: true } }
  const written = { ...state.written, [id]: text }
  return { ...goOn({ ...state, written }, seats, now, random), reply: { close: false } }
}

// The crown player can't know which one is real, so hiding that one works like any other.
function hide(state, n, seats, now, random) {
  const card = state.cards?.[n]
  if (state.phase !== 'choose' && state.phase !== 'show') return { refuse: 'not-now' }
  if (!card || card.hidden) return { refuse: 'bad-choice' }
  const cards = state.cards.map((other, i) => (i === n ? { ...other, text: '', hidden: true } : other))
  if (state.phase === 'choose') {
    const votes = Object.fromEntries(Object.entries(state.votes).filter(([, vote]) => vote !== n))
    const next = { ...state, cards, votes }
    if (cards.filter(other => !other.hidden).length < 2) return show(next, now)
    return goOn(next, seats, now, random)
  }
  // Now only an answer that has been shown can go, with its steps, and none once the points are given.
  const at = state.steps[state.step]
  if (at.beat === 'real') return { refuse: 'not-now' }
  const wasShown = state.steps.slice(0, state.step + 1).some(step => step.card === n)
  if (card.real || !wasShown) return { refuse: 'bad-choice' }
  const next = { ...state, cards, steps: state.steps.filter(step => step.card !== n) }
  const before = state.steps.slice(0, state.step).filter(step => step.card !== n).length
  if (at.card !== n) return { state: { ...next, step: before } }
  return { state: { ...next, step: before, dueAt: now + next.steps[before].ms } }
}

// ---- Who comes and goes

// A vote counts when its voter was there as the showing began. After that it stays, also without them.

export function seat(state, { seats, player, change, now, random }) {
  if (change === 'joined' || change === 'back') return { state }
  if (change === 'left' || change === 'removed') {
    const { [player.id]: gone, ...tally } = state.tally
    if (state.phase !== 'choose') return goOn({ ...state, tally }, seats, now, random)
    const { [player.id]: vote, ...votes } = state.votes
    return goOn({ ...state, tally, votes }, seats, now, random)
  }
  return goOn(state, seats, now, random)
}

// Not while the answers are shown: it's short, and the points for a question that was played stay earned.
export function skip(state, { seats, now, random }) {
  return state.phase === 'show' ? { refuse: 'not-now' } : write(state, seats, now, random)
}

// ---- What everyone sees

const here = (ids, seats) => ids.filter(id => seats.some(seat => seat.id === id))
const card = ({ text, hidden }) => (hidden ? { hidden: true } : { text })

function common(state) {
  return {
    phase: state.phase,
    pill: `Question ${state.q + 1} of ${state.questions.length}`,
    double: isLast(state),
    question: question(state).question,
  }
}

function shownStep(state, seats) {
  const { card: n, beat } = state.steps[state.step]
  const { text, by, real } = state.cards[n]
  const all = fellFor(state, n)
  const fell = here(all, seats)
  const view = { n: state.step, beat, fell, gone: all.length - fell.length } // gone: how many have left since.
  if (beat === 'drum') return { beat, fell: [] }
  if (beat === 'fell') return { ...view, text }
  if (beat === 'writer') return { ...view, text, by: here(by, seats), ours: by.length === 0 }
  return { ...view, text: real ? inFull(question(state).answer) : text, gains: hereOnly(state.gains, seats), counts: state.counts }
}

const hereOnly = (gains, seats) => Object.fromEntries(Object.entries(gains).filter(([id, n]) => n > 0 && here([id], seats).length > 0))

export function tv(state, { seats }) {
  const view = common(state)
  if (state.phase === 'write') {
    return { ...view, durationMs: state.times.write, done: here(Object.keys(state.written), seats) }
  }
  if (state.phase === 'choose') {
    return {
      ...view,
      durationMs: state.times.choose,
      done: here(Object.keys(state.votes), seats),
      cards: state.cards.map(card),
    }
  }
  if (state.phase === 'show') return { ...view, step: shownStep(state, seats) }
  return { ...view, gains: hereOnly(state.gains, seats), nextDouble: isNextLast(state) }
}

export function phone(state, { seats, player }) {
  const { id } = player
  if (!state.who.includes(id)) return null
  const view = common(state)
  const waiting = done => state.who.filter(other => !Object.hasOwn(done, other) && seats.some(seat => seat.id === other && !seat.away))
  if (state.phase === 'write') {
    const mine = Object.hasOwn(state.written, id) ? shown(state.written[id]) : null
    const ready = state.ready[id]
    return { ...view, durationMs: state.times.write, waiting: waiting(state.written), mine, ...(ready ? { ready: ready.map(shown) } : {}) }
  }
  if (state.phase === 'choose') {
    const own = state.cards.findIndex(({ by }) => by.includes(id))
    return {
      ...view,
      durationMs: state.times.choose,
      waiting: waiting(state.votes),
      cards: state.cards.map(card),
      own: own < 0 ? null : own,
      choice: state.votes[id] ?? null,
    }
  }
  if (state.phase === 'show') {
    const { card: n, beat } = state.steps[state.step]
    const { gains, ...step } = shownStep(state, seats)
    const mine = beat !== 'drum' && state.cards[n].by.includes(id)
    return {
      ...view,
      step: { ...step, mine, ...(gains ? { gain: gains[id] ?? 0 } : {}) },
      ...(player.crown && beat !== 'drum' && beat !== 'real' ? { canHide: n } : {}),
    }
  }
  return { ...view, gain: state.gains[id] ?? 0, nextDouble: isNextLast(state) }
}

// ---- The end

const some = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`

// `early`: too many have left. Then it's the same ending for what was played, and none before the first point.
export function finished(state, { seats, early }) {
  if (state.phase !== 'over' && !early) return null
  const all = here(Object.keys(state.tally), seats).map(id => state.tally[id])
  const best = Math.max(0, ...all.map(({ points }) => points))
  const first = all.filter(({ points }) => points === best)
  if (best === 0 && early) return null
  // Every question was skipped, or its answers were taken away: nobody has won, and nobody has a place.
  if (all.length === 0) {
    return { moment: { text: 'No points this time. Rematch!', ids: [] }, standings: seats.map(({ id }) => ({ id, place: null })) }
  }
  if (best === 0) return { moment: { text: 'Nobody fooled anybody. Rematch!', ids: [] } }
  if (first.length > 1) return { moment: { text: 'Too tricky to beat each other!' } }
  const [{ fooled, found }] = first
  if (fooled === 0) return { moment: { text: `Fell for nothing: ${some(found, 'real answer')}!` } }
  if (found === 0) return { moment: { text: `Fooled people ${some(fooled, 'time')}!` } }
  return { moment: { text: `Fooled ${fooled}, found ${some(found, 'real answer')}!` } }
}
