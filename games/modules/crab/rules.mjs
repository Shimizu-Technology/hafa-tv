// Crab Freeze: a giant coconut crab sleeps on a heap of mangoes. While it snores, whoever dances sneaks up to the heap and
// takes some. The snoring stops, an eye twitches, and then it looks: who moves now loses one. games/body/body.mjs does
// everything but the round itself.

import { LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, NOBODY, DARK, TURNED, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_SHOULDER, bodyGame, clamp } from '../../body/body.mjs'

const SECONDS = 75
export const HEAP = { 1: 60, 2: 110 }

// ---------------------------------------------------------------- the crab's sleep, all of it known when a round begins

export const [NAP, WAKE, LOOK, YAWN, DEEP, CHEER] = [1, 2, 3, 4, 5, 6]
export const [WAVE, STOMP, TWIST] = [1, 2, 3]
export const WAKE_MS = 1_200 // The warning: no snoring, one eye twitches.
const YAWN_MS = 1_300 // After a look. Time to laugh, and nothing counts.
const DEEP_AT = 62_000 // The big finish: a deep sleep where everything counts double, and one last look.
const DEEP_MS = 7_600
const LAST_LOOK_MS = 2_400
const [SHORT_NAP, FIRST_NAP] = [2_600, 5_500]
const INVITE_NAP = 4_200 // A nap needs to be so long for "Wave!".
const INVITE_MS = 3_200

// A list of { kind, from, to }, one after the other from 0 to the end. `dream`: a warning, and then it sleeps on.
// `invite`: { move, from, to } in a nap.
export function planSleep(random) {
  const looks = Array.from({ length: random() < 0.5 ? 5 : 6 }, (_, i) => (i === 0 ? 2_400 : 2_300 + Math.round(random() * 1_300)))
  const dreamAt = random() < 0.75 ? 2 + Math.floor(random() * (looks.length - 2)) : null // Never before everybody knows the game.
  const naps = looks.length + (dreamAt === null ? 0 : 1)
  const awake = looks.reduce((sum, ms) => sum + WAKE_MS + ms + YAWN_MS, 0) + (dreamAt === null ? 0 : WAKE_MS)
  const least = n => (n === 0 ? FIRST_NAP : SHORT_NAP)
  const spare = DEEP_AT - awake - FIRST_NAP - SHORT_NAP * (naps - 1)
  const shares = Array.from({ length: naps }, () => 0.15 + random())
  const all = shares.reduce((a, b) => a + b, 0)
  const lengths = shares.map((share, n) => Math.floor(least(n) + spare * share / all))
  const longest = lengths.indexOf(Math.max(...lengths.slice(1)), 1)

  const list = []
  let at = 0
  let move = Math.floor(random() * 3)
  const add = (kind, ms, more = {}) => { list.push({ kind, from: at, to: at + ms, ...more }); at += ms }
  const nap = n => {
    const isInvited = n === longest || (n > 0 && lengths[n] >= INVITE_NAP && random() < 0.6)
    if (isInvited) move = move % 3 + 1
    add(NAP, lengths[n], isInvited ? { invite: { move, from: at + 700, to: Math.min(at + lengths[n], at + 700 + INVITE_MS) } } : {})
  }
  let n = 0
  looks.forEach((ms, i) => {
    nap(n++)
    if (i === dreamAt) { add(WAKE, WAKE_MS, { dream: true }); nap(n++) }
    add(WAKE, WAKE_MS)
    add(LOOK, ms)
    add(YAWN, YAWN_MS)
  })
  add(DEEP, DEEP_AT + DEEP_MS - at)
  add(WAKE, WAKE_MS)
  add(LOOK, LAST_LOOK_MS, { last: true })
  add(CHEER, SECONDS * 1_000 - at)
  return list
}

const phaseAt = (plan, at) => plan.find(({ to }) => at < to) ?? plan.at(-1)

// ---------------------------------------------------------------- who moves while it looks

// Not by `moved`: that's as high for a doubled trembling, or for two arms that sink within 2 s, as for a dance. But whoever
// trembles hardly gets anywhere, an arm that sinks goes one way only, and whoever dances goes back and forth. So: how often
// did a joint turn round after at least SWING? By the second busiest joint, because one alone can leap about.
//
// still.test.mjs plays looks of 3.6 s with the trembling of games/camera/recorded.json on made-up people. How many of them
// had two swings within 1.8 s:
//   standing, breathing, wobbling, one or both arms sinking, joints that leap away for 1 to 6 pictures   0 %
//   the same with twice the trembling                                                                    0 %
//   arms dancing, hopping, stepping from side to side, a wide wave, with 30, 15 or 10 pictures a second  100 %
// And the recorded people themselves: 0 swings while standing, 2 in every hop.
export const FREE_MS = 500 // After its eyes open, counted from when a picture was taken.
export const SWING = 56 // On the stage, where a torso is 125.
const LOOKS_BACK_MS = 1_800 // Whoever trembles for long enough gets somewhere in the end.
export const SWINGS = 2
const CALM_MS = 130 // The middle one of the pictures of so long takes out what leaps.
const FASTEST = 1.5 // Pixels per ms, 12 torsos a second. Quicker is the model putting a joint elsewhere.
const LIMIT = 40 // A thumb: this far from where it landed, for so long.
const THUMB_MS = 250
const TOGETHER_MS = 250 // Nobody laughs back quicker. After this the crab's laugh is free for the other one.
const LATE_MS = 600 // So long after a look its last pictures may still come.
const GONE_MS = 400
const BLIND = [NOBODY, DARK, TURNED]

const middle = list => {
  const sorted = list.toSorted((a, b) => a - b)
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
}

// How often it went on for at least SWING, and then the other way.
function turnsOf(values) {
  let [count, way, low, high] = [0, 0, Infinity, -Infinity]
  for (const value of values) {
    low = way > 0 ? low : Math.min(low, value)
    high = way < 0 ? high : Math.max(high, value)
    if (way <= 0 && value - low >= SWING) [count, way, high] = [count + 1, 1, value]
    else if (way >= 0 && high - value >= SWING) [count, way, low] = [count + 1, -1, value]
  }
  return count
}

// track: [{ at, points }], the pictures since it's allowed to look.
export function swingsIn(track) {
  const each = track[0]?.points.map((_, i) => {
    let most = 0
    let part = []
    const done = () => {
      const calm = part.map(({ at }) => part.filter(one => one.at <= at && one.at >= at - CALM_MS)).filter(near => near.length > 1)
      for (const k of [0, 1]) most = Math.max(most, turnsOf(calm.map(near => middle(near.map(({ point }) => point[k])))))
    }
    for (const { at, points } of track) {
      const point = points[i]
      if (!point) continue
      const before = part.at(-1)
      if (before && Math.hypot(point[0] - before.point[0], point[1] - before.point[1]) > FASTEST * Math.min(60, at - before.at)) { done(); part = [] }
      part.push({ at, point })
    }
    done()
    return most
  }) ?? [0, 0]
  return each.sort((a, b) => b - a)[1]
}

function judge(round, one, place, phase, ms) {
  const { seenAt } = place
  if (one.caughtIn === phase.from || seenAt > round.laughAt + TOGETHER_MS) return
  if (seenAt < Math.max(phase.from, one.clearAt) + FREE_MS) return
  // Whoever was gone for a moment in the middle of it starts anew.
  const since = Math.max(phase.from, one.clearAt)
  if (one.since !== since) Object.assign(one, { since, lookedIn: phase.from, watched: 0, posed: 0, held: 0, track: [] })
  one.watched += ms
  if (isPose(place)) one.posed += ms
  if (place.joints === null) {
    one.held = place.moved >= LIMIT ? one.held + ms : 0
    if (one.held < THUMB_MS) return
  } else {
    one.track = one.track.filter(({ at }) => at > seenAt - LOOKS_BACK_MS)
    one.track.push({ at: seenAt, points: place.points })
    const swings = swingsIn(one.track)
    one.eyed = swings > 0 ? 1 : 0
    if (swings < SWINGS) return
  }
  Object.assign(one, { caughtIn: phase.from, eyed: 0, near: 0, grab: 0 })
  one.caught += 1
  round.laughAt = Math.min(round.laughAt, round.at)
  if (one.mangoes > 0) { one.mangoes -= 1; round.heap += 1 }
}

const isPose = ({ joints, points, left, right, crouch, lean }) => {
  if (joints === null) return false
  const [a, b] = [points?.[LEFT_KNEE], points?.[RIGHT_KNEE]]
  return Math.max(left, right) >= 55 || crouch >= 45 || Math.abs(lean) >= 35 || Boolean(a && b && Math.abs(a[1] - b[1]) > 40)
}

// A look is over, and its last pictures are here: whoever stood still, in a funny pose or at the last look, gets something.
function settle(round, phase) {
  phase.settled = true
  round.laughAt = Infinity
  for (const one of round.each) {
    const stood = one.lookedIn === phase.from && one.caughtIn !== phase.from && one.watched >= 400
    one.eyed = 0
    if (!stood) continue
    if (phase.last) gold(one)
    else if (one.posed >= one.watched * 0.7) { one.mangoes += take(round, 1); one.poses += 1 }
  }
}
const GOLD = 3 // The golden one counts three.
const gold = one => { one.golds += 1 }

// ---------------------------------------------------------------- dancing

const DANCE_MS = 800 // It goes by the pictures of the last 0.8 s.
const TORSO = 125 // On the stage, as in games/body/people.mjs.
const TREMBLES = 0.18 // Of a torso, or 2.8 % of the picture's height for somebody small in it. Whoever stands stays under it.
export const LEAST = 0.06 // Torsos, after that. Less is standing.
const NEARER_MS = 2_400 // From the start to the heap, at full speed.
const MANGO_MS = 1_100
const INVITED = 2 // Mangoes for a wave when it says "Wave!".
const INVITED_MS = 600

// How far the second most moved joint got, in torsos. Not `moved`: that's 0 where a hand turns, for whoever stands far
// away and waves a little, and for a phone that sends under 13 pictures a second. Dancing mustn't depend on the phone.
export function danced(looks) {
  if (looks.length < 3 || looks.at(-1).at - looks[0].at < 150) return 0
  const ways = looks[0].points.map((_, i) => {
    const seen = looks.map(({ points }) => points[i]).filter(Boolean)
    if (seen.length < 3) return 0
    const calm = seen.slice(1).map(([x, y], n) => [(x + seen[n][0]) / 2, (y + seen[n][1]) / 2])
    const size = k => Math.max(...calm.map(at => at[k])) - Math.min(...calm.map(at => at[k]))
    return Math.hypot(size(0), size(1))
  })
  return Math.max(0, ways.sort((a, b) => b - a)[1] - Math.max(TREMBLES * TORSO, 2.8 * looks.at(-1).scale)) / TORSO
}

// Pixels of the stage for 1 % of the picture's height.
function scaleOf({ joints, points }) {
  const [top, low] = [LEFT_SHOULDER, joints[LEFT_HIP] ? LEFT_HIP : RIGHT_HIP]
  const high = joints[top] && joints[low] ? joints[low][1] - joints[top][1] : 0
  return high > 3 ? (points[low][1] - points[top][1]) / high : 8
}

const range = list => (list.length === 0 ? 0 : Math.max(...list) - Math.min(...list))
const all = (looks, i, k) => looks.map(({ points }) => points[i]).filter(Boolean).map(at => at[k])

// 0 to 1: how quickly it goes. Whoever moves a little gets on too, and nobody has to jump about.
function dancing(one, place) {
  if (place.joints === null) return clamp(place.moved / 100 * 0.35 + range(one.looks.map(({ side }) => side)) / 90, 0, 1)
  const way = danced(one.looks)
  return way < LEAST ? 0 : clamp(0.5 + way * 1.2, 0, 1)
}

// An invitation is kind too: about the right thing is right.
function does(move, one, place, level) {
  if (level === 0) return false
  if (place.joints === null) return level > 0.5
  const { looks } = one
  if (move === WAVE) return [LEFT_HAND, RIGHT_HAND].some((hand, i) => (i ? place.right : place.left) >= 55 && range(all(looks, hand, 0)) > 24)
  if (move === STOMP) return [LEFT_KNEE, RIGHT_KNEE, LEFT_FOOT, RIGHT_FOOT].some(i => range(all(looks, i, 1)) > 3 * looks.at(-1).scale + 8)
  const turns = range(looks.map(({ points }) => points[RIGHT_SHOULDER] && points[LEFT_SHOULDER] ? points[RIGHT_SHOULDER][0] - points[LEFT_SHOULDER][0] : null).filter(n => n !== null))
  const swings = [LEFT_HAND, RIGHT_HAND].every(hand => range(all(looks, hand, 0)) > 34)
  return turns > 26 || swings || range(all(looks, LEFT_SHOULDER, 0)) > 30
}
const hasLegs = ({ points }) => Boolean(points && (points[LEFT_KNEE] || points[RIGHT_KNEE]))

function take(round, count) {
  const got = Math.min(count, round.heap)
  round.heap -= got
  return got
}

function dance(round, one, place, phase, ms) {
  const level = dancing(one, place)
  one.level = level
  if (level === 0) return
  one.near = Math.min(1, one.near + level * ms / NEARER_MS)
  if (one.near === 1) one.grab += level * ms / MANGO_MS * (phase.kind === DEEP ? 2 : 1) * (round.little ? 1.2 : 1)
  if (one.grab >= 1) { one.grab -= 1; one.mangoes += take(round, 1) }
  const { invite } = phase
  if (!invite || invite.from !== round.invite?.from || place.seenAt < invite.from || place.seenAt >= invite.to || one.invitedIn === invite.from) return
  one.invited = does(round.invite.move, one, place, level) ? one.invited + ms : one.invited
  if (one.invited < INVITED_MS) return
  Object.assign(one, { invited: 0, invitedIn: invite.from })
  one.invites += 1
  one.mangoes += take(round, INVITED)
}

// ---------------------------------------------------------------- a round

const newOne = () => ({
  mangoes: 0, near: 0, grab: 0, level: 0, eyed: 0,
  caught: 0, poses: 0, invites: 0, golds: 0,
  here: false, hereAt: -Infinity, seenAt: -Infinity, clearAt: -Infinity, looks: [],
  caughtIn: null, lookedIn: null, since: null, watched: 0, posed: 0, held: 0, track: [],
  invited: 0, invitedIn: null,
})

function follow(round, one, place) {
  one.here = place.here && !BLIND.includes(place.sign) && (place.joints === null || place.points !== null)
  if (!one.here) {
    one.level = 0
    // One missed picture is nothing. But whoever was away and comes back walks, and that's free as well.
    if (round.at - one.hereAt > GONE_MS) Object.assign(one, { clearAt: round.at, looks: [], eyed: 0 })
    return
  }
  one.hereAt = round.at
  const since = place.seenAt - one.seenAt
  if (since < 5) return // The same picture once more, or an older one.
  one.seenAt = place.seenAt
  const ms = Math.min(since, 200)
  one.looks = one.looks.filter(({ at }) => at > place.seenAt - DANCE_MS)
  if (place.points) one.looks.push({ at: place.seenAt, points: place.points, scale: scaleOf(place) })
  else one.looks.push({ at: place.seenAt, side: place.side })
  const phase = phaseAt(round.plan, place.seenAt) // What it did when the picture was taken, not what it does now.
  one.level = 0
  if (phase.kind === LOOK) judge(round, one, place, phase, ms)
  else if ([NAP, WAKE, DEEP].includes(phase.kind)) dance(round, one, place, phase, ms)
}

const mangoesOf = ({ mangoes, golds }) => mangoes + golds * GOLD
const whole = n => Math.round(n)

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: SECONDS,
  unit: ['mango', 'mangoes'],
  thumb: true,

  begin: ({ people, little, random }) => ({
    people, little, at: 0,
    plan: planSleep(random),
    heap: HEAP[people],
    invite: null,
    laughAt: Infinity,
    emptyAt: null,
    each: Array.from({ length: people }, newOne),
  }),

  play(round, places, { at }) {
    round.at = at
    if (round.emptyAt !== null) return
    const { invite } = phaseAt(round.plan, at)
    if (!invite || at < invite.from || at >= invite.to) round.invite = null
    else if (round.invite?.from !== invite.from) {
      // Without anybody's legs in the picture there's nothing to stomp with.
      const canStomp = places.some(place => place.here && (place.joints === null || hasLegs(place)))
      round.invite = { ...invite, move: invite.move === STOMP && !canStomp ? TWIST : invite.move }
    }
    places.forEach((place, i) => follow(round, round.each[i], place))
    for (const phase of round.plan) {
      if (phase.kind !== LOOK || phase.settled || at < phase.to) continue
      if (at >= phase.to + LATE_MS || round.each.every(({ here, seenAt }) => !here || seenAt >= phase.to)) settle(round, phase)
    }
    if (round.heap > 0) return
    round.emptyAt = at
    round.each.filter(({ here }) => here).forEach(gold)
  },
  isDone: ({ emptyAt, at }) => emptyAt !== null && at >= emptyAt + 3_000,

  // [what it does, since when in ms, mangoes on the heap, move it asks for, 1 for the last look, 1 when the heap is empty,
  //  ...9 numbers for each place]. Of a warning that's only a dream it says nothing.
  show(round) {
    const { kind, from, last } = round.emptyAt === null ? phaseAt(round.plan, round.at) : { kind: CHEER, from: round.emptyAt }
    const each = round.each.map(one => [
      whole(one.near * 100), mangoesOf(one), whole(one.level * 10), one.eyed, one.caught, one.poses, one.invites, one.golds,
      whole(one.grab * 10),
    ])
    return [kind, whole(from), round.heap, round.invite?.move ?? 0, last ? 1 : 0, round.emptyAt === null ? 0 : 1, ...each.flat()]
  },

  result({ each, emptyAt }) {
    const all = [0, 1].map(i => (each[i] ? mangoesOf(each[i]) : 0))
    return { score: all[0] + all[1], each: all, caught: each.reduce((sum, one) => sum + one.caught, 0), golds: each.reduce((sum, one) => sum + one.golds, 0), empty: emptyAt !== null }
  },

  line(results) {
    const { score, caught, golds, empty } = results.at(-1)
    const before = results.slice(0, -1).map(one => one.score)
    if (empty) return 'Every single mango! Poor crab.'
    if (score === 0) return 'Dance while it snores!'
    if (before.length > 0 && score > Math.max(...before)) return 'Your best one yet!'
    if (caught === 0) return golds > 0 ? 'It never caught you. Gold!' : 'It never caught you!'
    return caught === 1 ? 'It caught you only once!' : `It caught you ${caught} times. Ha!`
  },
})
