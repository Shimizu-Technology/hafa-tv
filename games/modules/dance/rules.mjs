// Dance Along: a dancer on the TV shows moves to a song, and whoever stands or sits there does the same.
//
// A move counts over its whole length. Every picture is compared with where the dancer was a little earlier, for eleven delays
// from 0 to 500 ms side by side: the way from the camera, the TV's sound and somebody who follows by eye are all in there.
// The delay that fits best is theirs, and is remembered from move to move.

import { LEFT_ELBOW, LEFT_HAND, LEFT_SHOULDER, CENTRES, MOST_SECONDS, bodyGame } from '../../body/body.mjs'
import { FIRST_POSE, INTRO, SONGS, poseAt } from './moves.mjs'

const TORSO = 125 // On the stage: games/body/people.mjs.
const DELAYS = Array.from({ length: 11 }, (_, i) => i * 50)
// Somebody slower than the dancer, or later than half a second: how fast they do a move, and how far they are behind.
const SLOWER = [0.5, 0.67].flatMap(pace => [200, 500, 900].map(delay => ({ pace, delay })))
const AFTER = 1_600 // The last chord fades.
const SKIP = 1.1 // The first beats of a move are for getting there.
const LEAVE = 0.6 // In its last ones the dancer goes over into the next move already, so nobody is judged by them.
const LONGEST_LOOK = 200 // One picture stands for this long at most.
const NEAR = 45 // A hand this near is right, in hundredths of a torso, and one FAR away isn't at all.
const FAR = 115
const MOVES_AT_ALL = 60 // The dancer moves something there: less than this, squared, and it says nothing about them.
const ENOUGH = 0.35 // Of a move has to be seen, or nobody says anything about it.
const WAIT_MS = 1_400 // For pictures that are late.
export const [NOTHING, GOOD, SUPER, WOW, OWN, ALMOST] = Array(6).keys() // OWN: their own dance, and ALMOST: the dancer's, but not in time. Worth as much as GOOD.
const OWN_EVERY = 3 // Whoever only dances their own dance gets a star for every third move.
const ALIKE = 60 // The dancer's kind of movement, only at another speed or out of time, is a star each time. How far apart, as below.
const OTHER = 25 // Two moves of the dancer are this different at least, or it says nothing that theirs are the same.
const KEPT = 3 // So many moves are remembered.
const CHANGES = 0.35 // Of the dancer's change from one of those to this one. Whoever changes less goes on with what they did before,
const SAME = 3 // and from the third time on that's their own dance, however well it happens to fit.
const MOVED = 5 // Whatever goes less far than this is asked by nobody whether it changes.
const LUCK = 3 // With few pictures two halves of one movement look different too. So many times what that makes is taken off.
const SLOW = [0.3, 0.25] // How clearly somebody has to be the dancer, only slower: in this move, and in the last ones together.
const AGREE = 0.75 // How closely a hand goes with its own elbow.
const WILD = 1_200 // A hand that goes this far, squared, without its elbow is a mistake of the camera.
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
  const elbows = [0, 1].flatMap(side => [0, 1].map(i => (points[LEFT_ELBOW + side] ? (points[LEFT_ELBOW + side][i] - middle[i]) / TORSO * 100 : null)))
  return [...hands, (middle[0] - centre) / TORSO * 100, (middle[1] - 205) / TORSO * 100, ...elbows]
}

// One for each delay, and then one for each way to be slower.
const newTally = () => [...DELAYS, ...SLOWER].map(() => ({ ms: 0, looks: 0, near: 0, sums: Array(6 * (HEARD + 1)).fill(0), arms: Array(4 * 6).fill(0) }))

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
  tally.looks += 1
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
  for (let i = 0; i < 4; i++) {
    const [hand, elbow] = [body[i], body[6 + i]]
    if (hand === null || elbow === null) continue
    ;[1, hand, elbow, hand * hand, elbow * elbow, hand * elbow].forEach((value, n) => { tally.arms[i * 6 + n] += value * ms })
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

const spread = (ms, sum, squares) => (ms > 0 ? Math.max(0, squares / ms - (sum / ms) ** 2) : 0)

// For each arm: how far its hand goes, how far the elbow, and whether the two go together from picture to picture.
const armsOf = ({ arms }) => [0, 1].map(side => {
  let [far, bend, both] = [0, 0, 0]
  for (const i of [side * 2, side * 2 + 1]) {
    const [ms, hand, elbow, hands, elbows, products] = arms.slice(i * 6, i * 6 + 6)
    if (ms === 0) continue
    far += spread(ms, hand, hands)
    bend += spread(ms, elbow, elbows)
    both += products / ms - hand / ms * (elbow / ms)
  }
  return { far, bend, agrees: both > AGREE * Math.sqrt(far * bend) }
})

// Did they dance at all, whatever it was? The body, both hands, or a hand with its elbow has to go further than any trembling.
function isMoving(tally) {
  const [lx, ly, rx, ry, x, y] = [0, 1, 2, 3, 4, 5].map(i => spread(...[0, 1, 3].map(n => tally.sums[i * (HEARD + 1) + n])))
  const hands = [Math.max(lx, ly), Math.max(rx, ry)]
  if (Math.max(x, y) > 500 || Math.min(...hands) > 900) return true
  return armsOf(tally).some(({ bend, agrees }, side) => hands[side] > 600 && bend > 150 && agrees)
}

// One wrist that leaps about while nothing else of them moves nearly as far.
function isWild(tally) {
  const [wild, right] = [false, true].map(whose => Math.max(0, ...armsOf(tally).filter(({ agrees }) => agrees === whose).map(({ far }) => far)))
  return wild > WILD && right < wild * 0.3
}

// What kind of movement it was, without its rhythm: where each of the six things was, how far it went, and how sure that is.
// Theirs, or the dancer's.
const kindOf = ({ looks, sums }, whose) => [0, 1, 2, 3, 4, 5].map(i => {
  const [ms, sum, squares] = [0, 1 + whose, 3 + whose].map(n => sums[i * (HEARD + 1) + n])
  if (ms === 0) return null
  const far = spread(ms, sum, squares)
  return [sum / ms, Math.sqrt(far), whose === 0 ? far / looks : 0]
})
// Which of the six moved, in one of these kinds at least: both ways of a hand, or both of the body.
function movesIn(kinds) {
  const moved = [0, 1, 2, 3, 4, 5].map(i => kinds.some(kind => [i, i ^ 1].some(k => (kind[k]?.[1] ?? 0) > MOVED)))
  return moved.slice(0, 4).some(Boolean) ? moved : moved.map(() => true)
}
function apart(a, b, isAsked) {
  let [sum, n] = [0, 0]
  a.forEach((one, i) => {
    if (!isAsked[i] || !one || !b[i]) return
    const [mean, far, luck] = one
    sum += Math.max(0, (mean - b[i][0]) ** 2 + (far - b[i][1]) ** 2 - LUCK * (luck + b[i][2]))
    n += 2
  })
  return n === 0 ? 0 : Math.sqrt(sum / n)
}

const shapeOf = ({ ms, near }) => (ms === 0 ? 0 : near / ms)
const worth = (tally, isPose) => (isPose ? shapeOf(tally) : shapeOf(tally) * rhythm(tally))

// Their own delay: what fits now, and what fitted before.
function delayOf(player, tallies, isPose) {
  let best = 0
  const sums = DELAYS.map((_, i) => player.fits[i] + (isPose ? 0 : rhythm(tallies[i])))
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
  kinds: [], // What kind of movement the last moves were, theirs and the dancer's.
  slow: 0, // How clearly they were the dancer lately, only slower.
  same: 0, // So many moves in a row they went on as before, while the dancer did something else.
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

// The move somebody is judged by at this beat: only while the dancer on the TV is in the middle of it. -1 between two of them.
export const judgedAt = (plan, beat) => plan.findIndex(slot => beat >= slot.from + SKIP && beat < slot.to - LEAVE)

function look(round, player, place, i) {
  const body = readBody(place.points, CENTRES[round.people][i])
  const ms = clamp(place.seenAt - player.seen, 0, LONGEST_LOOK)
  player.seen = place.seenAt
  if (!body) return
  ;[...DELAYS, ...SLOWER].forEach((how, k) => {
    const { delay, pace } = k < DELAYS.length ? { delay: how, pace: 1 } : how
    const beat = (place.seenAt - delay) / round.beat
    const n = judgedAt(round.plan, beat)
    if (n < player.open) return
    const slot = round.plan[n]
    const tallies = player.tallies[n] ??= newTally()
    count(tallies[k], body, poseAt(slot.id, (beat - slot.from) * pace, isFlipped(slot, i, round.people), round.people === 2), ms)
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
  if (tallies[k].ms < ENOUGH * (slot.to - slot.from - SKIP - LEAVE) * round.beat) { player.grades[n] = null; return }
  const isLeap = !isPose && isWild(tallies[k])
  const good = isLeap ? 0 : worth(tallies[k], isPose)
  // Did they change when the dancer did? One movement for the whole song fits a move now and then, and isn't dancing along.
  const [theirs, ours] = [0, 1].map(whose => kindOf(tallies[k], whose))
  // Only what they move is asked: whoever sits there with one arm hanging down can't change more than the other one.
  const changes = player.kinds.map(([before, dancers]) => {
    const moved = movesIn([theirs, before])
    return [apart(theirs, before, moved), apart(ours, dancers, moved)]
  }).filter(([, change]) => change >= OTHER)
  const slow = Math.max(...tallies.slice(DELAYS.length).map(rhythm))
  player.slow += (slow - player.slow) * 0.4
  // Somebody who sits still trembles in the picture too, but then the hand no more than the elbow.
  const isArm = armsOf(tallies[k]).some(({ far, bend, agrees }) => agrees && far > bend * 1.15)
  const isSlow = !isLeap && isArm && slow >= SLOW[0] && player.slow >= SLOW[1]
  if (changes.length > 0) player.same = Math.min(...changes.map(([change, dancers]) => change / dancers)) < CHANGES ? player.same + 1 : 0
  player.kinds = [...player.kinds.slice(1 - KEPT), [theirs, ours]]
  const isSame = player.same >= SAME
  // The pose at the end is for whoever danced, and not for arms that were up all the time.
  const limits = isPose ? HOLDS : GRADES
  const grade = isSame || (isPose && player.stars < WOW) ? NOTHING : limits.filter(limit => good >= limit).length
  if (!isPose) player.fits = player.fits.map((fit, i) => fit * 0.7 + rhythm(tallies[i]))
  let word = grade
  if (grade === NOTHING && !isPose && (isSlow || good >= GRADES[0] || isMoving(tallies[k]))) {
    if (isSlow || (!isSame && apart(theirs, ours, movesIn([theirs])) < ALIKE)) word = ALMOST
    else if (++player.own === OWN_EVERY) [word, player.own] = [OWN, 0]
  }
  player.grades[n] = word > WOW ? GOOD : grade
  player.stars += player.grades[n]
  player.said = [n, word]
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
