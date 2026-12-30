// Dance Along: a dancer on the TV shows moves to a song, and whoever stands or sits there dances along as in a mirror.
//
// A move counts over its whole length. Every picture is compared with where the dancer was a little earlier, for eleven delays
// from 0 to 500 ms side by side: the way from the camera, the TV's sound and somebody who follows by eye are all in there.
// The delay that fits best is theirs, and is remembered from move to move.

import { LEFT_ELBOW, LEFT_HAND, LEFT_SHOULDER, CENTRES, MOST_SECONDS, bodyGame } from '../../body/body.mjs'
import { FIRST_POSE, INTRO, SONGS, poseAt } from './moves.mjs'

const TORSO = 125 // On the stage: games/body/people.mjs.
const DELAYS = Array.from({ length: 11 }, (_, i) => i * 50)
const AFTER = 1_600 // The last chord fades.
const SKIP = 1.1 // The first beats of a move are for getting there.
const LONGEST_LOOK = 200 // One picture stands for this long at most.
const NEAR = 45 // A hand this near is right, in hundredths of a torso, and one FAR away isn't at all.
const FAR = 115
const MOVES_AT_ALL = 60 // The dancer moves something there: less than this, squared, and it says nothing about them.
const ENOUGH = 0.35 // Of a move has to be seen, or nobody says anything about it.
const WAIT_MS = 1_400 // For pictures that are late.
export const [NOTHING, GOOD, SUPER, WOW, OWN] = Array(5).keys() // OWN: their own dance, worth as much as GOOD.
const OWN_EVERY = 3 // Whoever only dances their own dance gets a star for every third move.
const GRADES = [0.2, 0.42, 0.64]
const HOLDS = [0.4, 0.6, 0.78]
export const FULL = 0.8 // Of all the stars there are fills the meter.
const HEARD = 5 // Numbers for each of the six things that move: how long, sums of theirs, of the dancer's, squares, both.

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const songOf = name => Math.max(0, SONGS.findIndex(song => song.name === name))

// When each move begins and ends, in beats.
export function planOf(song) {
  let from = INTRO
  return SONGS[song].slots.map(([id, long, flip, apart]) => {
    const slot = { id, from, to: from + long, flip, apart }
    from += long
    return slot
  })
}

export const lengthOf = song => Math.ceil(planOf(song).at(-1).to * 60_000 / SONGS[song].bpm) + AFTER

// The same six things for the dancer and for them: both hands from the middle between the shoulders, and that middle itself.
// A hand above the picture is where its arm points.
function readBody(points, centre) {
  const [a, b] = [points[LEFT_SHOULDER], points[LEFT_SHOULDER + 1]]
  if (!a || !b) return null
  const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const hands = [0, 1].flatMap(side => {
    const [shoulder, elbow] = [points[LEFT_SHOULDER + side], points[LEFT_ELBOW + side]]
    const hand = points[LEFT_HAND + side] ?? (elbow && elbow.map((at, i) => at + (at - shoulder[i]) * 0.9))
    return hand ? [(hand[0] - middle[0]) / TORSO * 100, (hand[1] - middle[1]) / TORSO * 100] : [null, null]
  })
  return [...hands, (middle[0] - centre) / TORSO * 100, (middle[1] - 205) / TORSO * 100]
}

const newTally = () => DELAYS.map(() => ({ ms: 0, near: 0, sums: Array(6 * (HEARD + 1)).fill(0) }))

function count(tally, body, pose, ms) {
  let near = 0
  let hands = 0
  for (const i of [0, 2]) {
    if (body[i] === null) continue
    hands += 1
    near += clamp((FAR - Math.hypot(body[i] - pose[i], body[i + 1] - pose[i + 1])) / (FAR - NEAR), 0, 1)
  }
  if (hands === 0) return
  tally.ms += ms
  tally.near += near / hands * ms
  for (let i = 0; i < 6; i++) {
    const [theirs, ours] = [body[i], pose[i]]
    if (theirs === null) continue
    const n = i * (HEARD + 1)
    tally.sums[n] += ms
    tally.sums[n + 1] += theirs * ms
    tally.sums[n + 2] += ours * ms
    tally.sums[n + 3] += theirs * theirs * ms
    tally.sums[n + 4] += ours * ours * ms
    tally.sums[n + 5] += theirs * ours * ms
  }
}

// How well they moved with the dancer, 0 to 1: the same way at the same time, and not only a little. 0 for standing still.
function rhythm({ sums }) {
  let [theirs, ours, both] = [0, 0, 0]
  for (let n = 0; n < sums.length; n += HEARD + 1) {
    const ms = sums[n]
    if (ms === 0) continue
    const [a, b] = [sums[n + 1] / ms, sums[n + 2] / ms]
    const moves = sums[n + 4] / ms - b * b
    if (moves < MOVES_AT_ALL) continue
    ours += moves
    theirs += Math.max(0, sums[n + 3] / ms - a * a)
    both += sums[n + 5] / ms - a * b
  }
  if (ours === 0 || theirs === 0 || both <= 0) return 0
  return clamp((both / Math.sqrt(theirs * ours) - 0.2) / 0.55, 0, 1) * clamp((both / ours - 0.12) / 0.28, 0, 1)
}

// Did they dance at all, whatever it was? A hand, or all of them, has to go further than any trembling.
const isMoving = ({ sums }) => [0, 1, 2, 3, 4, 5].some(i => {
  const [ms, theirs, , squares] = sums.slice(i * (HEARD + 1))
  return ms > 0 && squares / ms - (theirs / ms) ** 2 > 700
})

const shapeOf = ({ ms, near }) => (ms === 0 ? 0 : near / ms)
const worth = (tally, isPose) => (isPose ? shapeOf(tally) : shapeOf(tally) * rhythm(tally))

// Their own delay: what fits now, and what fitted before.
function delayOf(player, tallies, isPose) {
  let best = 0
  const sums = tallies.map((tally, i) => player.fits[i] + (isPose ? 0 : rhythm(tally)))
  sums.forEach((sum, i) => { if (sum > sums[best]) best = i })
  return best
}

const newPlayer = () => ({
  seen: -Infinity,
  fits: DELAYS.map(ms => (ms === 200 ? 0.02 : 0)), // Nothing known yet: about what a camera takes.
  tallies: {}, // By the number of the move. At most two are open.
  open: 0, // The first move without a word about it.
  grades: [], // null for one that nobody could see.
  said: [-1, 0], // The last move there was a word about, and which.
  live: 0,
  stars: 0,
  own: 0, // Moves in which they danced, but something else.
})

export function startDance({ people, song }) {
  return {
    song, people,
    plan: planOf(song),
    beat: 60_000 / SONGS[song].bpm,
    at: 0,
    players: Array.from({ length: people }, newPlayer),
    team: 0, // Stars together, as many as one alone could get.
    counted: 0,
    heat: 0,
    warm: 0,
  }
}

// Turned towards each other: the second one does it the other way round.
export const isFlipped = (slot, place, people) => (people === 2 && slot.apart === 1 && place === 1 ? 1 - slot.flip : slot.flip)

function look(round, player, place, i) {
  const body = readBody(place.points, CENTRES[round.people][i])
  const ms = clamp(place.seenAt - player.seen, 0, LONGEST_LOOK)
  player.seen = place.seenAt
  if (!body) return
  DELAYS.forEach((delay, k) => {
    const beat = (place.seenAt - delay) / round.beat
    const n = round.plan.findIndex(slot => beat >= slot.from + SKIP && beat < slot.to)
    if (n < player.open) return
    const slot = round.plan[n]
    const tallies = player.tallies[n] ??= newTally()
    count(tallies[k], body, poseAt(slot.id, beat - slot.from, isFlipped(slot, i, round.people), round.people === 2), ms)
  })
}

function judge(round, player, n) {
  const slot = round.plan[n]
  const isPose = slot.id >= FIRST_POSE
  const tallies = player.tallies[n]
  delete player.tallies[n]
  player.open = n + 1
  if (!tallies) { player.grades[n] = null; return }
  const k = delayOf(player, tallies, isPose)
  if (tallies[k].ms < ENOUGH * (slot.to - slot.from - SKIP) * round.beat) { player.grades[n] = null; return }
  const good = worth(tallies[k], isPose)
  // The pose at the end is for whoever danced, and not for arms that were up all the time.
  const limits = isPose ? HOLDS : GRADES
  const grade = isPose && player.stars < WOW ? NOTHING : limits.filter(limit => good >= limit).length
  if (!isPose) player.fits = player.fits.map((fit, i) => fit * 0.7 + rhythm(tallies[i]))
  if (grade === NOTHING && !isPose && isMoving(tallies[k])) player.own += 1
  const isOwn = player.own === OWN_EVERY
  if (isOwn) player.own = 0
  player.grades[n] = isOwn ? GOOD : grade
  player.stars += player.grades[n]
  player.said = [n, isOwn ? OWN : grade]
}

export function playDance(round, places, { at }) {
  round.at = at
  places.forEach((place, i) => {
    const player = round.players[i]
    if (place.here && place.points && place.seenAt > player.seen + 15) look(round, player, place, i)
    while (player.open < round.plan.length) {
      const end = round.plan[player.open].to * round.beat
      const theirs = DELAYS[delayOf(player, player.tallies[player.open] ?? newTally(), true)]
      if (player.seen < end + theirs && at < end + WAIT_MS) break
      judge(round, player, player.open)
    }
    // How it goes just now, for the light around them.
    const now = player.tallies[player.open]
    const isPose = round.plan[player.open]?.id >= FIRST_POSE
    const k = now ? delayOf(player, now, isPose) : 0
    const isKnown = now && place.here && now[k].ms > round.beat * 1.5
    if (isKnown) player.live += (Math.min(1, worth(now[k], isPose) / GRADES[2]) * 100 - player.live) * 0.12
    else player.live *= 0.97
  })
  // A star each for a move is a star together. Whoever wasn't there doesn't count.
  while (round.counted < Math.min(...round.players.map(({ open }) => open))) {
    const grades = round.players.map(player => player.grades[round.counted]).filter(grade => grade !== null)
    if (grades.length > 0) {
      const mean = grades.reduce((sum, grade) => sum + grade, 0) / grades.length
      round.team += mean
      round.warm += (Math.min(1, mean / 2.5) * 100 - round.warm) * 0.45
    }
    round.counted += 1
  }
  round.heat += (round.warm - round.heat) * 0.02
}

const fillOf = round => Math.min(100, Math.round(round.team / (round.plan.length * WOW * FULL) * 100))

// The song, how warm the dance floor is, how full the meter, and for each place: stars, the last move there was a word about,
// the word, and how it goes just now.
export const showDance = round => [round.song, Math.round(round.heat), fillOf(round),
  round.players.map(({ stars, said, live }) => [stars, ...said, Math.round(live)])]

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame: bodyFrame, scene, over } = bodyGame({
  sit: true,
  seconds: MOST_SECONDS, // The song says when it's over.
  unit: ['star', 'stars'],
  begin: ({ people, options }) => startDance({ people, song: songOf(options.song) }),
  play: playDance,
  show: showDance,
  isDone: round => round.at >= lengthOf(round.song),
  result(round) {
    const each = [0, 1].map(i => round.players[i]?.stars ?? 0)
    return { score: each[0] + each[1], each, full: fillOf(round), wows: round.players.flatMap(({ grades }) => grades).filter(grade => grade === WOW).length }
  },
  line(results) {
    const { score, full, wows } = results.at(-1)
    if (full >= 100) return 'All five stars! What a dance!'
    if (full >= 70) return 'The whole beach danced with you!'
    if (wows >= 3) return `${wows} times “Wow!”`
    if (full >= 30) return 'You’ve got rhythm!'
    return score > 0 ? 'The crabs liked that!' : 'The band will play it again!'
  },
  tv: ({ options }) => ({ song: songOf(options.song) }),
})

// The time at the top is the song's and not the 90 s the base keeps.
export function frame(state) {
  const picture = bodyFrame(state)
  if (state.kind === 'play') picture[1][2] = Math.round(lengthOf(state.round.song) * 0.03)
  return picture
}
