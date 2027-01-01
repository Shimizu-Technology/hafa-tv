import { LEFT_HAND, bodyGame } from '../../body/body.mjs'
import { placesOf } from '../../turns.mjs'
import { countPins, lane, picture, roll, tickLane } from './lane.mjs'
import { frameDone, marks, nextRack, totals } from './scorecard.mjs'
import { newSwing, pose } from './swing.mjs'

export const [NEXT, SETTLE, AIM, ROLL, REACT, FINISH] = Array.from({ length: 6 }, (_, i) => i)
export const [PINS, STRIKE, SPARE, GUTTER, MISS] = Array.from({ length: 5 }, (_, i) => i)
const TIME = 90
// End the underlying Body round between throws, with room for a ball already in flight.
const CHECKPOINT = 81_000
const AFTER_ROLL = 74_000
const IDLE_LIMIT = 5 * CHECKPOINT
const COACH_AFTER = 10_000
export const namedResults = true
const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10 }

function scoreSoFar(card, frames) {
  const running = totals(card, frames)
  const settled = running.findLastIndex(total => total !== null)
  const pinsWithoutBonuses = card.slice(settled + 1).flat().reduce((sum, pins) => sum + pins, 0)
  return (running[settled] ?? 0) + pinsWithoutBonuses
}

const packed = (card, frames) => {
  const running = totals(card, frames)
  return card.map((row, i) => marks(row).reduce((code, mark, j) => {
    const digit = mark === 'X' ? 12 : mark === '/' ? 11 : mark === '–' ? 1 : mark + 1
    return code + digit * 13 ** j
  }, 0) * 1000 + (running[i] ?? -1) + 1)
}

function enter(round, phase, at) {
  round.phase = phase
  round.since = at
  if (phase === NEXT || phase === SETTLE) round.gesture = newSwing()
  if (phase === AIM) round.gesture.last = null
}

function begin({ options }) {
  return {
    frames: NUMBERS[options.frames] ?? 5, cards: [], bowler: 0, frameNo: 0,
    out: [], // The lanes of whoever isn't in any more.
    mask: 1023, lane: lane(), release: [], phase: NEXT, since: 0, at: 0, gesture: newSwing(),
    count: 0, cue: PINS, end: false, shown: [], rolls: 0, pinfall: 0,
    idleAt: 0, waitingAt: 0,
  }
}

function nextTurn(round) {
  const last = round.frameNo + 1 === round.frames
  const row = round.cards[round.bowler][round.frameNo] ?? []
  const handoff = frameDone(row, last) || round.out.includes(round.bowler)
  const lanes = round.cards.length
  let { bowler, frameNo } = round
  if (handoff) {
    // Past the lanes that are empty now.
    for (let n = 0; n === 0 || (n < lanes && round.out.includes(bowler)); n++) {
      bowler = (bowler + 1) % lanes
      if (bowler === 0) frameNo++
    }
  }
  return { handoff, bowler, frameNo, mask: handoff || nextRack(row, last) ? 1023 : round.mask }
}

// On to the next roll, or the next bowler, or the end.
function goOn(round, at) {
  const { handoff, ...next } = nextTurn(round)
  Object.assign(round, next)
  if (round.frameNo >= round.frames) return enter(round, FINISH, at)
  round.lane = lane(round.mask)
  enter(round, handoff && round.cards.length - round.out.length > 1 ? NEXT : SETTLE, at)
  round.waitingAt = at
}

function land(round, at) {
  const { bowler, frameNo, frames } = round
  const card = round.cards[bowler]
  const row = card[frameNo] ?? (card[frameNo] = [])
  round.count = countPins(round.lane.down)
  round.mask &= ~round.lane.down
  row.push(round.count)
  const mark = marks(row).at(-1)
  round.cue = mark === 'X' ? STRIKE : mark === '/' ? SPARE
    : round.count > 0 ? PINS : round.lane.ball.gutter ? GUTTER : MISS
  round.pinfall += round.count
  round.shown[bowler] = packed(card, frames)
  enter(round, REACT, at)
}

function play(round, [place], { at, random }) {
  round.at = at
  if (round.phase === FINISH) {
    if (at - round.since >= 1_500) round.end = true
    return
  }
  if (round.phase === ROLL) {
    if (tickLane(round.lane)) land(round, at)
    return
  }
  if (round.phase === REACT) {
    const wait = round.cue === STRIKE ? 2_230 : round.cue === SPARE ? 1_930 : 1_650
    if (at - round.since < wait) return
    goOn(round, at)
    if (round.phase !== FINISH && at >= AFTER_ROLL) round.end = true
    return
  }
  if (round.out.includes(round.bowler)) return goOn(round, at)
  if (at >= CHECKPOINT || at - round.idleAt >= IDLE_LIMIT) { round.end = true; return }
  const phase = round.phase === NEXT ? 'next' : round.phase === SETTLE ? 'settle' : 'aim'
  const input = pose(round.gesture, place, at, round.since, phase)
  if (round.gesture.motionAt !== null) round.idleAt = Math.max(round.idleAt, round.gesture.motionAt)
  if (!input) return
  if (input.ready) {
    if (round.phase === NEXT) round.waitingAt = at
    enter(round, round.phase === NEXT ? SETTLE : AIM, at)
  }
  else if (input.settle) enter(round, SETTLE, at)
  else {
    const [x, y] = place.points[LEFT_HAND + input.hand]
    round.release = [Math.round(x), Math.round(y)]
    roll(round.lane, input, random)
    round.rolls++
    round.idleAt = round.waitingAt = at
    enter(round, ROLL, at)
  }
}

// The TV gets the lane and scorecard, the release point, and pins so far while bonuses are open.
function show(round) {
  const { phase, bowler, frameNo, since, at, count, cue, rolls, lane, gesture, frames, shown } = round
  const help = phase === NEXT ? Number(at - since >= 12_000)
    : (phase === AIM || phase === SETTLE) && at - round.waitingAt >= COACH_AFTER ? 2 : 0
  return [
    phase, bowler, frameNo, [Math.round((at - since) / 1000 * 30), count, cue, rolls, lane.mask,
      Math.round(gesture.aim * 100), help, countPins(lane.down), lane.splash, lane.slow, frames, gesture.hand],
    ...picture(lane), shown, round.release, round.cards.map(card => scoreSoFar(card, frames)),
  ]
}

function result(round) {
  const { frames, cards, rolls, pinfall } = round
  const scores = cards.map(card => scoreSoFar(card, frames))
  // A stopped camera can interrupt the reaction, after the roll has been scored.
  const continued = round.phase === REACT ? nextTurn(round) : round
  const { bowler, frameNo, mask } = continued
  const phase = round.phase === NEXT || continued.handoff && cards.length - round.out.length > 1 ? NEXT : SETTLE
  return {
    score: Math.max(...scores, 0), each: scores.slice(0, 2), cards, scores, frames, pinfall, rolls,
    bowler, mask, frameNo, phase, done: frameNo >= frames,
    idleMs: round.at - round.idleAt, waitingMs: round.at - round.waitingAt,
  }
}

const latest = state => state.results.at(-1)
const lastRound = state => {
  const last = latest(state)
  return Boolean(last?.done || last?.idleMs >= IDLE_LIMIT)
}
const line = results => {
  const last = results.at(-1)
  if (last.done) return last.score > 0 ? 'Full scorecard!' : 'You rolled to the end!'
  return last.pinfall > 0 ? 'Your scorecard is saved' : 'A fresh roll is ahead'
}

const base = bodyGame({
  sit: true, seconds: TIME, unit: ['point', 'points'], begin, play, show, result, line,
  lastRound, continuous: true, isDone: round => round.end,
  settling: round => round.phase === ROLL || round.phase === REACT || round.phase === FINISH,
})

export const { body, actions, deadline, advance, act, skip, frame, scene, over } = base

export function start(args) {
  const started = base.start(args)
  const { options } = args
  const seats = args.seats.filter(({ remote }) => !remote)
  // Everybody who's in bowls, up to six. Without anybody it's as many as somebody chose.
  const count = seats.some(({ person }) => person) ? Math.min(seats.length, 6) : NUMBERS[options.bowlers === 'party' ? options.party : options.bowlers] ?? Math.max(1, Math.min(seats.length, 6))
  started.state.roster = Array.from({ length: count }, (_, i) => seats[i]?.id ?? null)
  started.state.out = [] // The lanes of whoever isn't in any more.
  started.state.names = started.state.roster.map((_, i) => seats[i]?.name || null)
  started.state.whose = started.state.roster.map((_, i) => seats[i]?.person ?? null)
  return started
}

export function seat(state, args) {
  const { player, change } = args
  const result = base.seat(state, args)
  const i = state.roster.indexOf(player.id)
  // Somebody of the house who goes out leaves their lane, and has it again when they're back. Anybody else who comes in
  // bowls from the next game: nobody starts five frames behind.
  if (player.person && change === 'joined') {
    const mine = state.out.find(n => state.whose[n] === player.person) // By who they are: a name can change in between.
    if (mine === undefined) return result
    const own = (list, value) => list.map((old, n) => (n === mine ? value : old))
    return { ...result, state: { ...result.state, roster: own(state.roster, player.id), names: own(state.names, player.name || null), out: state.out.filter(n => n !== mine) } }
  }
  if (player.person && i >= 0 && ['left', 'removed'].includes(change)) return { ...result, state: { ...result.state, out: [...state.out, i] } }
  if (i < 0 || !player.name || !['left', 'removed'].includes(change)) return result
  const names = state.names.map((name, n) => n === i ? player.name : name)
  return { ...result, state: { ...result.state, names } }
}

export function world(state, args) {
  const live = base.world(state, args)
  if (live?.kind !== 'play') return live
  const { round } = live
  round.out = [...state.out]
  const last = latest(state)
  if (last) {
    const { bowler, frameNo, mask, rolls, pinfall, phase, idleMs, waitingMs } = last
    Object.assign(round, {
      bowler, frameNo, mask, rolls, pinfall, phase, idleAt: -(idleMs ?? 0), waitingAt: -(waitingMs ?? 0),
      lane: lane(mask), cards: last.cards.map(card => card.map(row => [...row])),
    })
  } else {
    round.cards = state.roster.map(() => [])
    if (round.cards.length === 1) round.phase = SETTLE
  }
  round.shown = round.cards.map(card => packed(card, round.frames))
  return live
}

// The room says who's out while a round is on.
export function step(world, inputs, random, room = null) {
  if (world.kind === 'play' && room?.out) world.round.out = [...room.out]
  return base.step(world, inputs, random, room)
}

export function tv(state, args) {
  const panel = base.tv(state, args)
  const card = state.step === 'rest' && (latest(state) ?? { cards: state.roster.map(() => []), frames: NUMBERS[state.options?.frames] ?? 5, done: false })
  const { roster, names, out } = state
  const later = args.seats.filter(({ id, person, remote }) => person && !remote && !roster.includes(id)).map(({ id }) => id)
  return { ...panel, roster, names, out, ...(later.length > 0 ? { later } : {}), ...(card ? { result: card, card: card.cards.map(row => packed(row, card.frames)) } : {}), pill: '', phase: panel.step === 'rest' && panel.last ? 'rest-last' : panel.phase ?? panel.step }
}

export function phone(state, args) {
  return { ...base.phone(state, args), pill: '' }
}

const placeOf = (places, { id }) => places?.find(one => one.id === id)?.place ?? 9

export function finished(state, { seats, early }) {
  if (state.step !== 'over' && !(early && latest(state))) return null
  const last = latest(state)
  const people = seats.filter(({ remote }) => !remote)
  // The title and the places are about the same ones: whoever is in and has rolled.
  const hasRolled = i => !last?.cards || last.cards[i]?.flat().length > 0
  const places = people.some(({ person }) => person) && last?.rolls
    ? placesOf(Object.fromEntries(people.filter(({ id }) => state.roster.includes(id) && hasRolled(state.roster.indexOf(id))).map(({ id }) => [id, last.scores[state.roster.indexOf(id)]]))) : null
  const entries = state.roster.map((id, i) => ({
    name: seats.find(seat => seat.id === id)?.name || state.names?.[i] || `Player ${i + 1}`,
    score: last?.scores[i] ?? 0,
    rolled: hasRolled(i),
  })).filter((_, i) => !state.out?.includes(i)).sort((a, b) => b.score - a.score)
  const [first, second] = entries.filter(({ rolled }) => rolled)
  const title = !last?.rolls || !first ? 'See you at the lane!' : first.score === second?.score ? 'Tie for first!' : `${first.name} wins!`
  const text = entries.filter(({ rolled }) => rolled || !places).map(({ name, score }) => `${name} ${score}`).join('  ·  ') || 'Nobody bowled this time'
  return {
    moment: { title, text, ids: places?.filter(({ place }) => place === 1).map(({ id }) => id) ?? [] },
    standings: people.sort((a, b) => placeOf(places, a) - placeOf(places, b)).map(({ id }) => {
      const scored = last?.scores[state.roster.indexOf(id)]
      const { place = null, score = null } = places?.find(one => one.id === id) ?? {}
      if (places && place === null && scored !== undefined) return { id, place, score, note: 'No turn this time' }
      return { id, place, score, note: scored === undefined ? 'Bowls in the next game' : `${scored} ${scored === 1 ? 'point' : 'points'}` }
    }),
  }
}
