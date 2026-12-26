// Coconut Catch: everyone slides a basket along the sand under the palms. Together they fill one canoe, or
// each plays for themselves. For yourself, somebody alone plays against the computer, and each wave is won by one side.
//
// ready -> play, a live wave -> tally, the coconuts are counted -> count, the points -> play again.
// After the last wave: together, titles (a kind one for everybody); for yourself, count. Then over.
//
// The points come after the tally, so no phone gives away who won before the TV does.

import {
  REACT_STEPS, RIVAL_NAMES, aloneEnding, byStrength, computerPlayers, firstAgainst, firstStrength, keepAgainst, nextAgainst, roundsAgainst, seeLate,
} from '../../rivals.mjs'
import { littleOnes, whoPlays } from '../../rounds.mjs'

const READY_MS = 6_500
const TALLY_MS = 3_600 // screen.js counts up in TALLY_MS less 900.
const COUNT_MS = 3_000
const WINNER_MS = 5_000 // The last count for yourself says who won.
const TITLES_MS = 8_500
const WAVES = { one: ['only'], three: ['easy', 'middle', 'last'], five: ['easy', 'middle', 'middle', 'fast', 'last'] } // See LEVELS.
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7] // A colour each. It stays theirs for the whole game.
export const STAR_MARKS = [0.4, 0.7, 1] // Of a full canoe.

export const actions = {}

export const start = ({ seats, options, kept, now }) => ({
  state: withPlayers({
    step: 'ready', wave: 0, levels: WAVES[options.waves],
    together: options.play === 'together', // Never with the computer: somebody alone fills a smaller canoe.
    rivals: options.rivals, against: firstAgainst(littleOnes(seats).length > 0, seats, kept), rivalTotals: {},
    slots: {}, baskets: [], caught: [], golden: [], load: 0, before: 0, needed: 0, stars: 0,
    totals: {}, stats: {}, earlier: null, titles: [], moment: null, dueAt: now + READY_MS,
  }, seats),
})

// Who's in the next wave, and in which colour. A basket whose id is null is the computer's.
function withPlayers(state, seats) {
  const slots = Object.fromEntries(seats.filter(({ id }) => id in state.slots).map(({ id }) => [id, state.slots[id]]))
  for (const { id } of seats) slots[id] ??= SLOTS.find(slot => !Object.values(slots).includes(slot))
  const little = littleOnes(seats)
  const baskets = whoPlays(seats).map(id => ({ id, slot: slots[id], little: little.includes(id) }))
  const free = SLOTS.filter(slot => !Object.values(slots).includes(slot))
  const rivals = state.together ? 0 : computerPlayers({ people: baskets.length, rivals: state.rivals, free: free.length })
  for (const slot of free.slice(0, rivals)) baskets.push({ id: null, slot, little: false })
  return { ...state, slots, baskets }
}

// Somebody alone against the computer wins or loses each wave, so every wave starts from nothing. Everybody else is in
// front with the most of the whole game, and then the computer's baskets have a whole game too.
const isAlone = ({ baskets }) => baskets.some(({ id }) => id === null) && baskets.filter(({ id }) => id !== null).length === 1
const hadOf = (state, { id, slot }, totals = state.totals, rivalTotals = state.rivalTotals) =>
  (isAlone(state) ? 0 : (id === null ? rivalTotals[slot] : totals[id]) ?? 0)

const isLast = state => state.wave === state.levels.length
const levelsAfter = state => state.levels.slice(state.wave)
const levelsLeft = state => state.levels.slice(state.step === 'play' ? state.wave - 1 : state.wave)
const isHere = seats => ({ id }) => seats.some(seat => seat.id === id && !seat.away)

// While a wave is being played there's no deadline: the world says when it's over.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats)
  if (state.step === 'play') return tally(state, outcome, now)
  if (state.step === 'tally') return count(state, seats, now)
  return next(state, seats)
}

const play = (state, seats) => ({
  state: withPlayers({ ...state, step: 'play', wave: state.wave + 1, caught: [], golden: [], before: state.load, earlier: null, dueAt: null }, seats),
  window: true,
})

function tally(state, { players, needed, stars }, now) {
  const stats = { ...state.stats }
  state.baskets.forEach(({ id }, i) => {
    if (id === null) return
    const old = stats[id]
    const { caught, ...more } = players[i]
    stats[id] = Object.fromEntries(Object.entries(more).map(([key, n]) => [
      key, key === 'reach' ? Math.max(old?.reach ?? 0, n) : (old?.[key] ?? 0) + n,
    ]))
  })
  return {
    state: {
      ...state,
      step: 'tally',
      caught: players.map(({ caught }) => caught),
      golden: players.map(({ golden }) => golden),
      load: state.load + players.reduce((sum, { caught }) => sum + caught, 0),
      needed: state.needed + needed,
      stars,
      stats,
      dueAt: now + TALLY_MS,
    },
    window: true,
  }
}

const pointsOf = state => Object.fromEntries(state.baskets.flatMap(({ id }, i) => (id === null ? [] : [[id, state.caught[i]]])))

function count(state, seats, now) {
  const points = pointsOf(state)
  const totals = { ...state.totals }
  for (const [id, n] of Object.entries(points)) totals[id] = (totals[id] ?? 0) + n
  const rivalTotals = { ...state.rivalTotals }
  state.baskets.forEach(({ id, slot }, i) => { if (id === null) rivalTotals[slot] = (rivalTotals[slot] ?? 0) + state.caught[i] })
  const baskets = state.baskets.map(({ id, little }, i) => ({ id, little, score: state.caught[i] }))
  const people = baskets.filter(({ id }) => id !== null)
  // Together nobody plays against the computer. With more people the strength from somebody alone is forgotten, as always.
  const against = !state.together ? nextAgainst(state.against, baskets) : people.length > 1 ? nextAgainst(state.against, people) : state.against
  const next = { ...state, step: 'count', totals, rivalTotals, against, earlier: state.totals, rivalsEarlier: state.rivalTotals, dueAt: now + (isLast(state) ? WINNER_MS : COUNT_MS) }
  if (isLast(state) && state.together) {
    Object.assign(next, { step: 'titles', titles: giveTitles(state.stats, seats), dueAt: now + TITLES_MS })
  }
  return { state: next, points, keep: keepAgainst(against), window: true }
}

const next = (state, seats) => (isLast(state)
  ? { state: { ...state, step: 'over', moment: momentOf(state, seats), titles: giveTitles(state.stats, seats), dueAt: null }, window: true }
  : play(state, seats))

export const act = () => ({ refuse: 'unknown' })

// Until the first wave starts, whoever comes in can still play in it.
export const seat = (state, { seats }) => ({ state: state.step === 'ready' ? withPlayers(state, seats) : state })

export function skip(state, { seats }) {
  if (state.step === 'tally') return { refuse: 'not-now' } // The points are earned, and there in a moment.
  if (state.step === 'ready') return play(state, seats)
  return next(state, seats)
}

// --- How it ends ---

// A title for everybody, with the number that earned it. `most` is only said when it's true.
const some = (n, one, many) => `${n} ${n === 1 ? one : many}`
const TITLES = [
  { stat: 'golden', title: 'Golden hands', words: n => `${n} golden`, most: n => `Most golden: ${n}` },
  { stat: 'reach', title: 'Brave reach', words: n => `A run of ${some(n, 'step', 'steps')}`, most: n => `Longest run: ${some(n, 'step', 'steps')}` },
  { stat: 'saves', title: 'Team saver', words: n => `${some(n, 'save', 'saves')} off the sand`, most: n => `Most saves: ${n}` },
  { stat: 'rain', title: 'Rain catcher', words: n => `${n} in the rain`, most: n => `Most in the rain: ${n}` },
  { stat: 'quick', title: 'Quick start', words: n => (n === 1 ? 'First catch of a wave' : `First catch of ${n} waves`) },
  { stat: 'close', title: 'Good neighbor', words: n => `${n} caught side by side`, most: n => `Most side by side: ${n}` },
  { stat: 'feet', title: 'Busy feet', words: n => `${some(n, 'step', 'steps')} in the sand`, most: n => `Most steps: ${n}` },
  { stat: 'crabs', title: 'Crab cuddler', words: n => some(n, 'crab hug', 'crab hugs'), most: n => `Most crab hugs: ${n}` },
]
const FRIEND = { title: 'Good company', note: 'Nice to have you here' }

// Whoever comes closest to being the best at something gets that title, then the next closest, until all have one.
function giveTitles(stats, seats) {
  const people = seats.map(({ id }) => id).filter(id => id in stats)
  const pairs = TITLES.flatMap(({ stat, words, most = words, title }, order) => {
    const all = people.map(id => stats[id][stat])
    const top = Math.max(0, ...all)
    const alone = all.filter(n => n === top).length === 1 && people.length > 1
    return top === 0 ? [] : people.filter(id => stats[id][stat] > 0).map(id => {
      const n = stats[id][stat]
      return { id, title, order, share: n / top, note: (n === top && alone ? most : words)(n) }
    })
  }).sort((a, b) => b.share - a.share || a.order - b.order || people.indexOf(a.id) - people.indexOf(b.id))
  const given = new Map()
  const taken = new Set()
  for (const { id, title, note } of pairs) {
    if (given.has(id) || taken.has(title)) continue
    given.set(id, { id, title, note })
    taken.add(title)
  }
  return people.map(id => given.get(id) ?? { id, ...FRIEND })
}

const STAR_WORDS = [
  'Every coconut counts. Off it sails!',
  'One star! The canoe sails!',
  'Two stars! Almost a full canoe!',
  'Three stars! A full canoe!',
]

// One line that says how it ended. `earlier` is how things stood before the last wave, or null when it was skipped.
function momentOf({ together, load, stars, totals, earlier, levels }, seats, early = false) {
  const here = seats.map(({ id }) => id).filter(id => id in totals)
  if (here.length === 0 || load === 0) return null
  if (together) return { text: STAR_WORDS[stars], ids: here }
  const top = list => Math.max(...here.map(id => list[id] ?? 0))
  const most = top(totals)
  if (most === 0) return null
  const winners = here.filter(id => totals[id] === most)
  if (here.length === 1) return { text: `${some(most, 'coconut', 'coconuts')} caught!`, ids: here }
  if (winners.length > 1) return { text: 'They caught just as many!', ids: winners }
  if (!early && earlier && levels.length > 1 && (earlier[winners[0]] ?? 0) < top(earlier)) return { text: 'Came from behind in the last wave!', ids: winners }
  const lead = most - Math.max(...here.filter(id => id !== winners[0]).map(id => totals[id]))
  if (lead <= 3) return { text: `Won by just ${some(lead, 'coconut', 'coconuts')}!`, ids: winners }
  return { text: 'Caught the most coconuts', ids: winners }
}

// Together nobody is ranked: everyone is in the order they sat down, with their title.
const ending = (together, moment, titles) =>
  (together ? { moment, standings: titles.map(({ id, title }) => ({ id, place: null, note: title })) } : { moment })

// `early`: everybody has left or put their phone away. Whoever comes back finds how it ended up to there, if the points
// of a wave have been given.
export function finished(state, { seats, early }) {
  const alone = early || state.step === 'over' ? aloneEnding(state.against, seats) : null
  if (alone) return alone
  if (state.step === 'over') return ending(state.together, state.moment, state.titles)
  if (!early) return null
  const moment = momentOf(state, seats, true)
  return moment && ending(state.together, moment, giveTitles(state.stats, seats))
}

// --- What the screens get ---

function pill(state) {
  if (state.step === 'ready' || state.levels.length === 1) return ''
  return isLast(state) ? 'Last wave!' : `Wave ${state.wave} of ${state.levels.length}`
}

// How much a full canoe is: what the waves so far asked for, and what the next ones will ask of whoever is here.
const goalOf = (state, seats) =>
  Math.max(1, Math.round(state.needed + needOfAll(state.baskets.filter(isHere(seats)), levelsLeft(state))))

function named(baskets) {
  const rivals = baskets.filter(({ id }) => id === null)
  return baskets.map(basket => ({ id: basket.id, slot: basket.slot, ...(basket.id === null ? { name: RIVAL_NAMES[rivals.indexOf(basket)] } : {}) }))
}

export const tv = (state, { seats }) => ({
  step: state.step,
  half: halfOf(state.baskets.length, state.together),
  together: state.together,
  baskets: named(state.baskets),
  alone: isAlone(state),
  against: state.step === 'count' ? roundsAgainst(state.against) : null,
  solo: state.against.alone || null, // Whose waves those are.
  wave: state.wave,
  last: isLast(state),
  fall: LEVELS[state.levels[Math.max(0, state.wave - 1)]].fall,
  caught: state.caught,
  had: state.baskets.map(basket => (state.step === 'count' ? hadOf(state, basket, state.earlier, state.rivalsEarlier) : hadOf(state, basket))), // before this wave
  before: state.before,
  load: state.load,
  goal: goalOf(state, seats),
  stars: state.stars,
  titles: state.step === 'titles' ? state.titles.map(title => ({ ...title, slot: state.slots[title.id] })) : [],
  points: state.step === 'count' ? pointsOf(state) : {},
  pill: pill(state),
})

export function phone(state, { seats, player }) {
  const me = state.baskets.findIndex(({ id }) => id === player.id)
  const mine = state.titles.find(({ id }) => id === player.id)
  // Someone who wasn't there for the last wave still gets their title.
  if (me === -1 && !(state.step === 'titles' && mine)) return null
  const counted = state.step === 'count' || state.step === 'titles'
  const [mineNow, most] = isAlone(state) ? [state.caught[me], Math.max(0, ...state.caught)]
    : [state.totals[player.id], Math.max(0, ...seats.map(({ id }) => state.totals[id] ?? 0), ...state.baskets.filter(({ id }) => id === null).map(basket => hadOf(state, basket)))]
  return {
    step: state.step,
    slot: state.slots[player.id],
    together: state.together,
    caught: counted ? state.caught[me] ?? 0 : null,
    golden: counted ? state.golden[me] ?? 0 : null,
    total: counted ? state.totals[player.id] : null,
    first: counted && !state.together && most > 0 && mineNow === most,
    title: state.step === 'titles' ? (mine ?? FRIEND).title : null,
    note: state.step === 'titles' ? (mine ?? FRIEND).note : null,
    pill: pill(state),
  }
}

// --- The live wave ---

// The picture is 960 by 540. Baskets slide along the sand at the bottom, with the canoe in the water before it.
const WIDTH = 960
const MIDDLE = WIDTH / 2
const REACH = 432 // A basket's middle goes this far to each side.
const FULL_SLIDE = 0.8 // The pad gives 1 a little before its edge, so the whole beach is 70% of the thumb's way.

export const STEPS = 30 // in a second
export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: baskets can slide already, so everyone finds their own
export const PLAY_STEPS = 38 * STEPS
export const RAIN_STEPS = 9 * STEPS // the last seconds: it rains coconuts, and the gulls are gone
const LAST_STEPS = 140 // Nothing new falls, and what's still up there can be caught.
const LAST_LEAST = 45
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.

const SPEED = 16 // pixels a step
const TIPPED_SPEED = 0.4
// A basket's half. Together they're narrower in a big group, or eight that stand still would cover the beach.
const halfOf = (baskets, together) => (together ? Math.min(50, 54 - 3 * baskets) : baskets <= 3 ? 50 : baskets <= 5 ? 46 : 42)
const LITTLE = 1.4
export const LITTLE_SOLO = 1.65 // Wider still for yourself, where a little one plays against the others.
// For yourself, two middles this close to each other under a coconut are as near, and the one with fewer so far gets it.
// It's a fifth of a basket, so on the TV the two are nearly one, and less for a few players, who meet less often.
// Measured with mixed players: the best one of 5 to 8 wins about twice an equal share, and it was four to six times.
export const asNearOf = players => (players <= 4 ? 10 : 18)
const HELP = 0.8 // how many golden ones come down close to whoever has the least, for yourself
// Whoever sat out a wave counts for that help as if they had caught this part of what the others did in it, so they
// aren't paid back all of it. They win 0.4 to 0.7 of an equal share then. At 0 it was all of one, and at 1 with two 0.16.
const MISSED = 0.5
const HELP_STEPS = 3 * STEPS // Help is for people who play: a thumb that hasn't moved its basket for this long gets none.
const gapsOf = players => (players <= 2 ? 0.5 : 1) // Together, how many coconuts come down where no basket is, so somebody has to go there.
const LATE = 5 * STEPS // Whoever hasn't touched their phone this long into the wave isn't expected in it any more.
const HUNT = 0.8 // and how many crabs go to whoever has the most
const TIP_STEPS = 2 * STEPS
const SAFE_STEPS = 45 // After a crab nobody gets the next one at once.
const FOOT = 40 // One of the steps in a title.

export const KINDS = { coconut: 0, golden: 1, crab: 2, giant: 3 }
const WORTH = [1, 5, 0]
// The very last thing. Together every basket under it gets this, for yourself one. The scores are close by then: between
// equal players 5 changes who wins in 8% of the games with eight and 41% with two, and 10 would do it in half or more.
export const GIANT = 5
export const EVENTS = { caught: 0, golden: 1, saved: 2, tipped: 3, bounced: 4, lost: 5, landed: 6, giant: 7 }

// Where things are, by how long they've been falling. The TV works out the same: `heightOf` in screen.js.
const TOP = 96
export const RIM = 398
const SAND = 462
const HANG = 13 // It shakes in the palm before it falls.
const KIND_FALL = [1, 0.86, 1.15, 1.6]
export const BOUNCE = 42
const BOUNCE_HIGH = 190
const DEEP = 34 // A basket still catches this far under its rim.

export function heightOf({ kind, way, age }, fall) {
  if (way !== 0) return SAND - 4 * BOUNCE_HIGH * (age / BOUNCE) * (1 - age / BOUNCE)
  const part = Math.max(0, age - HANG) / (fall * KIND_FALL[kind])
  return TOP + (RIM - TOP) * (0.55 * part + 0.45 * part * part)
}

export const MOST_THINGS = 16 // coconuts and crabs in the air at once: no new coconut comes when there are this many
export const MOST_GULLS = 3
// fall:  steps from the palm to a basket's rim        pace: steps between two coconuts, for one player
// gulls: steps between two gulls                      rain: how many are golden while it rains
// need:  what a full canoe asks of one player for this wave
const LEVELS = {
  easy: { fall: 66, pace: 42, gulls: 7 * STEPS, rain: 0.2, need: 31 },
  middle: { fall: 56, pace: 36, gulls: 4.5 * STEPS, rain: 0.24, need: 36 },
  fast: { fall: 48, pace: 32, gulls: 3.6 * STEPS, rain: 0.24, need: 39 },
  last: { fall: 48, pace: 32, gulls: 3.6 * STEPS, rain: 0.5, need: 45 },
  only: { fall: 56, pace: 36, gulls: 4 * STEPS, rain: 0.5, need: 42 },
}
const CROWD = 0.72 // Eight players get about four and a half times as many as one.
const CROWD_GULLS = 0.35
const GOLDEN = 0.1
const RAIN = 0.6
export const GULL_SPEED = 7

// How much more than one player 0, 1, 2 to 8 of them catch: measured with bots, so that a full canoe is as hard for eight.
const CROWD_NEED = [0, 1, 2.09, 3.01, 3.9, 4.75, 5.42, 6.02, 6.55]
const LITTLE_NEED = 0.9
function needOf(baskets, level) {
  const people = baskets.reduce((sum, { little }) => sum + (little ? LITTLE_NEED : 1), 0)
  const whole = Math.floor(people)
  const more = people > whole ? (CROWD_NEED[whole + 1] - CROWD_NEED[whole]) * (people - whole) : 0
  return LEVELS[level].need * (CROWD_NEED[whole] + more)
}
const needOfAll = (baskets, levels) => levels.reduce((sum, level) => sum + needOf(baskets, level), 0)
const starsFor = (load, goal) => STAR_MARKS.filter(mark => load >= mark * goal).length

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const places = state.baskets.map((_, i) => i)
  for (let i = places.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]]
  }
  const level = state.levels[state.wave - 1]
  // How many waves somebody touched their phone in, a part of one too, and what a player catches in a whole one.
  const wavesOf = ({ id }) => state.stats[id]?.played ?? 0
  const people = state.baskets.filter(({ id }) => id !== null)
  const alone = isAlone(state)
  const most = Math.max(...people.map(wavesOf))
  const usual = sum(people.map(({ id }) => state.totals[id] ?? 0)) / (sum(people.map(wavesOf)) || 1)
  const half = halfOf(state.baskets.length, state.together)
  return {
    step: 0,
    level,
    half,
    together: state.together,
    asNear: state.together ? 0 : asNearOf(state.baskets.length),
    later: levelsAfter(state),
    load: state.load,
    needed: state.needed, // so far
    asked: 0, // in this wave
    stars: state.stars,
    endedAt: null,
    baskets: state.baskets.map(({ id, slot, little }, i) => ({
      id, little, missed: alone || id === null ? 0 : MISSED * (most - wavesOf({ id })) * usual, half: Math.round(half * (!little ? 1 : state.together ? LITTLE : LITTLE_SOLO)),
      x: Math.round(MIDDLE - REACH + (places[i] + 0.5) * REACH * 2 / state.baskets.length), dx: 0,
      earlier: hadOf(state, { id, slot }), held: false, movedAt: -HELP_STEPS, playing: false, playedFor: 0, gone: false, tipped: 0, safe: 0, from: null, steps: 0,
      caught: 0, golden: 0, saves: 0, reach: 0, rain: 0, quick: 0, close: 0, crabs: 0,
    })),
    things: [], // { kind, x, way, age }. way is 0 when falling, and otherwise the pixels a step of a bounce.
    gulls: [], // { x, way, drop, full }
    giantAt: state.wave === state.levels.length ? WAIT_STEPS + PLAY_STEPS - 45 : null,
    nextCoconut: WAIT_STEPS + 1,
    nextGull: WAIT_STEPS + (level === 'easy' ? 10 : 5) * STEPS,
    gold: random(), // At 1 the next one is golden.
    first: true,
    events: [], // [step, event, basket, x]
    strength: state.against.strength,
    seen: [], // The last frames, for the computer's baskets.
  }
}

const sum = list => list.reduce((all, n) => all + n, 0)
const playLeft = world => WAIT_STEPS + PLAY_STEPS - world.step
const inRain = world => playLeft(world) <= RAIN_STEPS
const here = world => world.baskets.filter(basket => !basket.gone)
// A basket catches nothing and asks for nothing until its thumb first comes down in this wave.
const playing = world => here(world).filter(basket => basket.playing)
const isBusy = (world, { movedAt }) => world.step - movedAt < HELP_STEPS
// Together it's this wave that counts, for yourself the whole game.
const sofar = (world, { caught, earlier }) => (world.together ? caught : caught + earlier)
const note = (world, event, who, x) => world.events.push([world.step, event, who, Math.round(x)])

export function step(world, inputs, random) {
  const picture = world.baskets.some(({ id }) => id === null) ? seeLate(world.seen, frame(world, world.step)) : null
  world.step += 1
  world.baskets.forEach((basket, i) => slide(basket, basket.id === null ? think(world, picture, i, random) : inputs[basket.id], world.step))
  const left = playLeft(world)
  if (left < PLAY_STEPS) {
    if (left >= 0) for (const basket of world.baskets) basket.playedFor += basket.playing ? 1 : 0
    if (left >= 0) world.asked += needOf(playing(world), world.level) / PLAY_STEPS
    if (left > 0) {
      dropCoconuts(world, random)
      sendGulls(world, random)
    }
    flyGulls(world)
    fall(world, random)
    world.stars = Math.max(world.stars, starsFor(loadOf(world), goalNow(world)))
    if (left <= -LAST_STEPS || (left <= -LAST_LEAST && world.things.length === 0)) world.endedAt = world.step
  }
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

const loadOf = world => world.baskets.reduce((sum, { caught }) => sum + caught, world.load)
// When someone leaves, this wave's rest and the next ones ask for less from then on. Someone who doesn't touch their
// phone counts in the next waves, but not in this one.
function goalNow(world) {
  const people = here(world)
  const expected = world.step < WAIT_STEPS + LATE ? people : playing(world)
  const rest = needOf(expected, world.level) * Math.max(0, Math.min(PLAY_STEPS, playLeft(world))) / PLAY_STEPS
  return Math.max(1, world.needed + world.asked + rest + needOfAll(people, world.later))
}

function slide(basket, thumb, step) {
  // Nobody there any more: the basket stays where it is and catches nothing. What it caught stays in the canoe.
  basket.gone = !thumb || thumb.away
  basket.held = !basket.gone && thumb.held
  basket.safe = Math.max(0, basket.safe - 1)
  basket.tipped = Math.max(0, basket.tipped - 1)
  let wish = 0
  if (basket.held) {
    basket.playing = true
    const goal = MIDDLE + REACH * Math.max(-1, Math.min(1, thumb.x / FULL_SLIDE))
    const speed = SPEED * (basket.tipped > 0 ? TIPPED_SPEED : 1)
    wish = Math.max(-speed, Math.min(speed, (goal - basket.x) * 0.4))
  }
  basket.dx += (wish - basket.dx) * 0.6
  if (Math.abs(basket.dx) < 0.3) basket.dx = 0
  if (basket.held && Math.abs(basket.dx) >= 2) basket.movedAt = step
  // Where this run began, for the longest one that ended in a catch.
  if (basket.from === null || Math.abs(basket.dx) < 2 || Math.sign(basket.dx) !== Math.sign(basket.x - basket.from || basket.dx)) basket.from = basket.x
  basket.x = Math.max(MIDDLE - REACH, Math.min(MIDDLE + REACH, basket.x + basket.dx))
  basket.steps += Math.abs(basket.dx)
}

// A computer basket: a thumb that looks up now and then, at the frame the TV had a moment ago. It runs to the coconut that's
// worth it and that nobody else is under. `strength` is how far ahead it looks, how often, and how well it aims, never
// how fast it is. Below the first strength it soon aims much worse and pauses longer, so somebody on a slow line can win too.
const FIRST = firstStrength(false)

function think(world, picture, i, random) {
  const basket = world.baskets[i]
  const { step, strength } = world
  const lazy = Math.max(0, FIRST - strength)
  if (step >= (basket.thinkAt ?? 0)) {
    basket.thinkAt = step + Math.round((byStrength(strength, 37, 18) + lazy * 60) * (1 + random()))
    const [, baskets, list] = picture
    const x = baskets[i * 3]
    const all = []
    for (let n = 0; n < list.length; n += 4) {
      const [kind, at, way, age] = list.slice(n, n + 4)
      const left = (way === 0 ? HANG + LEVELS[world.level].fall * KIND_FALL[kind] : BOUNCE - 3) - age - REACT_STEPS
      if (left > -2) all.push({ kind, at: at + way * (left + REACT_STEPS), left })
    }
    const worth = ({ kind, at, left }) => {
      const far = Math.abs(at - x)
      if (kind === KINDS.giant) return 1000
      if (kind === KINDS.crab || left > byStrength(strength, 34, 48) || far / SPEED > left + 6) return -1
      const others = world.baskets.filter((_, n) => n !== i && !(baskets[n * 3 + 1] & 18) && Math.abs(baskets[n * 3] - at) < Math.min(far, 60)).length
      return (kind === KINDS.golden ? 900 : 500) - far - others * 260 - left * 3
    }
    const best = all.map(thing => ({ at: thing.at, good: worth(thing) })).filter(({ good }) => good > 0).sort((a, b) => b.good - a.good)[0]
    if (best) basket.goal = best.at + (random() * 2 - 1) * (byStrength(strength, 108, 45) + lazy * 160)
    // Out from under a crab, when it notices.
    const goal = basket.goal ?? x
    const crab = all.find(({ kind, at, left }) => kind === KINDS.crab && left < 26 && Math.abs(at - goal) < 66)
    if (crab && random() < byStrength(strength, 0.3, 0.95)) basket.goal = crab.at + (goal >= crab.at ? 1 : -1) * 84
  }
  const goal = basket.goal ?? basket.x
  return { x: Math.max(-1, Math.min(1, (goal - MIDDLE) / REACH)) * FULL_SLIDE, y: 0, held: true, away: false }
}

function dropCoconuts(world, random) {
  // In the last wave the rain stops a little early, and then comes the giant one.
  if (world.giantAt !== null && world.step >= world.giantAt - 30) {
    if (world.step === world.giantAt) world.things.push({ kind: KINDS.giant, x: Math.round(240 + random() * (WIDTH - 480)), way: 0, age: 0 })
    return
  }
  if (world.step < world.nextCoconut) return
  const rain = inRain(world)
  const people = Math.max(1, playing(world).length)
  world.nextCoconut = world.step + Math.max(4, Math.round(LEVELS[world.level].pace / people ** CROWD * (rain ? RAIN : 1) * (0.75 + random() * 0.5)))
  if (world.things.length >= MOST_THINGS) return
  // Not right beside the last ones, so there's something to run for.
  const places = []
  for (let i = 0; i < 30 && places.length < 8; i++) {
    const x = Math.round(62 + random() * (WIDTH - 124))
    if (world.things.every(thing => thing.way !== 0 || thing.age >= 24 || Math.abs(thing.x - x) >= 74)) places.push(x)
  }
  if (places.length === 0) return
  // As many golden ones in every game, so the stars are not a matter of luck.
  world.gold += (rain ? LEVELS[world.level].rain : GOLDEN) * (0.5 + random())
  const kind = world.gold >= 1 ? KINDS.golden : KINDS.coconut
  if (kind === KINDS.golden) world.gold -= 1
  const x = world.together ? emptyPlace(world, places, random) : kind === KINDS.golden ? helpfulPlace(world, places, random) : places[0]
  world.things.push({ kind, x, way: 0, age: 0 })
}

// Of these places the one that's furthest from every basket. Eight baskets that stand still would catch most of it otherwise.
function emptyPlace(world, places, random) {
  const people = playing(world)
  if (people.length === 0 || random() > gapsOf(people.length)) return places[0]
  const free = at => Math.min(...people.map(({ x, half }) => Math.abs(x - at) - half))
  return places.reduce((best, at) => (free(at) > free(best) ? at : best))
}

// For yourself, many golden ones come down close to whoever has the least so far. See MISSED.
function helpfulPlace(world, places, random) {
  const has = basket => sofar(world, basket) + basket.missed
  const least = playing(world).filter(basket => isBusy(world, basket)).sort((a, b) => has(a) - has(b))[0]
  if (!least || random() > HELP) return places[0]
  return Math.round(Math.max(62, Math.min(WIDTH - 62, least.x + (random() - 0.5) * 120)))
}

// A gull comes by with a grumpy crab and lets it go over somebody, or anywhere. Never over a little player.
function sendGulls(world, random) {
  if (world.step < world.nextGull || world.gulls.length >= MOST_GULLS || playLeft(world) < RAIN_STEPS + 2 * STEPS) return
  const people = playing(world)
  if (people.length === 0) return
  world.nextGull = world.step + Math.round(LEVELS[world.level].gulls / people.length ** CROWD_GULLS * (0.7 + random() * 0.6))
  const others = people.filter(({ little }) => !little)
  let drop = 90 + random() * (WIDTH - 180)
  if (others.length > 0 && random() < 0.8) {
    // For yourself, it likes whoever has the most.
    const most = others.reduce((best, other) => (sofar(world, other) > sofar(world, best) ? other : best))
    const target = !world.together && random() < HUNT ? most : others[Math.floor(random() * others.length)]
    drop = target.x + (random() - 0.5) * 120
  }
  drop = Math.round(Math.max(70, Math.min(WIDTH - 70, drop)))
  if (people.some(({ little, x }) => little && Math.abs(x - drop) < 150)) return
  const way = random() < 0.5 ? 1 : -1
  world.gulls.push({ x: way > 0 ? -70 : WIDTH + 70, way, drop, full: true })
}

function flyGulls(world) {
  for (const gull of world.gulls) {
    gull.x += gull.way * GULL_SPEED
    if (gull.full && (gull.drop - gull.x) * gull.way <= 0) {
      gull.full = false
      world.things.push({ kind: KINDS.crab, x: gull.drop, way: 0, age: HANG })
    }
  }
  world.gulls = world.gulls.filter(({ x }) => x > -80 && x < WIDTH + 80)
}

function fall(world, random) {
  const stay = []
  for (const thing of world.things) {
    thing.age += 1
    thing.x += thing.way
    if (thing.kind === KINDS.crab) steerAway(world, thing)
    const y = heightOf(thing, LEVELS[world.level].fall)
    const down = thing.way === 0 || thing.age > BOUNCE / 2
    if (down && y >= RIM && y < RIM + DEEP && take(world, thing)) continue
    if (y < SAND || (thing.way !== 0 && thing.age < BOUNCE)) stay.push(thing)
    else if (thing.kind === KINDS.crab) note(world, EVENTS.landed, -1, thing.x)
    else if (thing.way !== 0) note(world, EVENTS.lost, -1, thing.x)
    else {
      // It hops once, and everybody gets a second go.
      note(world, EVENTS.bounced, -1, thing.x)
      const side = thing.x < 220 ? 1 : thing.x > WIDTH - 220 ? -1 : random() < 0.5 ? 1 : -1
      stay.push({ kind: thing.kind, x: thing.x, way: side * (2 + Math.floor(random() * 3)), age: 0 })
    }
  }
  world.things = stay
}

// Crabs don't like little players' baskets.
function steerAway(world, crab) {
  for (const { little, gone, half, x } of world.baskets) {
    if (little && !gone && Math.abs(crab.x - x) < half + 50) crab.x += crab.x < x ? -4 : 4
  }
  crab.x = Math.max(40, Math.min(WIDTH - 40, crab.x))
}

// The nearest middle gets it. As near: whoever has fewer, and then they take turns. A crab always takes the nearest.
function take(world, { kind, x, way }) {
  const crab = kind === KINDS.crab
  const turn = i => (i + world.step) % world.baskets.length
  const far = i => Math.round(Math.abs(world.baskets[i].x - x))
  const under = world.baskets.map((_, i) => i)
    .filter(i => {
      const { gone, playing, tipped, safe, half } = world.baskets[i]
      return !gone && playing && tipped === 0 && !(crab && safe > 0) && far(i) <= half + (kind === KINDS.giant ? 30 : 0)
    })
  const least = Math.min(...under.map(far))
  const asNear = i => far(i) === least || (!crab && far(i) <= least + world.asNear && isBusy(world, world.baskets[i]))
  const has = i => sofar(world, world.baskets[i])
  const [who] = under.filter(asNear).sort((a, b) => has(a) - has(b) || far(a) - far(b) || turn(a) - turn(b))
  if (who === undefined) return false
  const basket = world.baskets[who]
  if (kind === KINDS.giant) {
    for (const i of world.together ? under : [who]) {
      world.baskets[i].caught += GIANT
      note(world, EVENTS.giant, i, x)
    }
    return true
  }
  if (crab) {
    basket.tipped = TIP_STEPS
    basket.safe = TIP_STEPS + SAFE_STEPS
    basket.crabs += 1
    note(world, EVENTS.tipped, who, x)
    return true
  }
  basket.caught += WORTH[kind]
  basket.reach = Math.max(basket.reach, Math.abs(basket.x - basket.from))
  if (kind === KINDS.golden) basket.golden += 1
  if (way !== 0) basket.saves += 1
  if (inRain(world)) basket.rain += WORTH[kind]
  if (world.first) basket.quick += 1
  if (world.baskets.some(other => other !== basket && !other.gone && Math.abs(other.x - basket.x) < world.half * 2)) basket.close += 1
  world.first = false
  note(world, kind === KINDS.golden ? EVENTS.golden : way !== 0 ? EVENTS.saved : EVENTS.caught, who, x)
  return true
}

// [[what's on: 0 wait, 1 play, 2 the last ones; its seconds left; the step],
//  [x, state, caught, for each basket], [kind, x, way, age, for each thing in the air], [x, way, has a crab, for each gull],
//  [in the canoe, a full canoe, stars], [event, basket or -1, x, for each new one]]
// A basket's state adds up 1 tipped, 2 gone, 4 thumb down, 8 a wide one and 16 not touched yet. For yourself, nobody is told the counts
// in the rain: they're -1, and nothing is in the canoe.
export function frame(world, since) {
  const waiting = world.step < WAIT_STEPS
  const left = playLeft(world)
  const secret = !world.together && !waiting && inRain(world)
  return [
    [waiting ? 0 : left > 0 ? 1 : 2, waiting ? Math.ceil((WAIT_STEPS - world.step) / STEPS) : Math.max(0, Math.ceil(left / STEPS)), world.step],
    world.baskets.flatMap(({ x, tipped, gone, held, half, playing, caught }) => [
      Math.round(x), (tipped > 0 ? 1 : 0) + (gone ? 2 : 0) + (held ? 4 : 0) + (half > world.half ? 8 : 0) + (playing ? 0 : 16), secret ? -1 : caught,
    ]),
    world.things.flatMap(({ kind, x, way, age }) => [kind, x, way, age]),
    world.gulls.flatMap(({ x, way, full }) => [x, way, full ? 1 : 0]),
    secret ? [] : [loadOf(world), Math.round(goalNow(world)), world.stars],
    world.events.filter(([at]) => at > since).flatMap(([, ...event]) => event),
  ]
}

// Every frame has all of it already.
export const scene = () => ({})

export function over(world) {
  if (world.endedAt === null) return null
  return {
    needed: world.asked,
    stars: world.stars,
    players: world.baskets.map(({ caught, golden, saves, reach, rain, quick, close, crabs, steps, playedFor }) => ({
      caught, golden, saves, reach: Math.round(reach / FOOT), rain, quick, close, crabs, feet: Math.round(steps / FOOT), played: playedFor / PLAY_STEPS,
    })),
  }
}
