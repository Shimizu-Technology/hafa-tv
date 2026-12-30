// Splat!: paint balloons with an X on them come and stop around whoever stands there. A ring closes, 3, 2, 1, and who
// touches one then is splatted: paint, which stays on for the rest of the round. At the end there are photos of it, drawn
// ones. games/body/body.mjs does everything but the round itself, and patterns.mjs has the balloons.

import { CENTRES, LEFT_FOOT, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, MOST_SECONDS, NOBODY, RIGHT_SHOULDER, bodyGame, clamp, follow } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { BODY, HEAD, KINDS, NAMES, bodyOf, holds, pose, touches } from './patterns.mjs'

// ---------------------------------------------------------------- the round, all of it known when it begins

// What's new about a burst, and what the TV writes over it.
export const [PLAIN, SLIDES, GROWS, STAR, SWAP, GREAT] = Array(6).keys()
const FIRST_MS = 700
const AFTER_MS = 1_850 // From zero to the next balloons: to laugh, and to stand up again.
const [START_MS, SLOWER] = [5_000, 1.12] // Somebody little plays: fewer bursts, and slower ones.

// Each burst: how long from the first sight of it to zero, what's new, and which kinds it may be. `two`: for two of them,
// who always step the same way, so stepping mustn't be the answer too often.
const BURSTS = [
  { ms: START_MS, kinds: ['step'] },
  { ms: 4_800, kinds: ['duck'] },
  { ms: 4_300, kinds: ['arms'] },
  { ms: 4_300, twist: SLIDES, kinds: ['step'], two: ['arm'], turn: true },
  { ms: 4_000, twist: GROWS, kinds: ['foot', 'arm'] },
  { ms: 3_900, twist: STAR, kinds: ['arms', 'duck', 'lean'] },
  { ms: 3_800, kinds: ['gap'] },
  { ms: 3_500, twist: STAR, kinds: ['low'] },
  { ms: 3_400, twist: SLIDES, kinds: ['arm', 'lean'], brief: true },
  { ms: 3_100, twist: GROWS, kinds: ['narrow'] },
  { ms: 2_800, twist: STAR, kinds: ['step'], two: ['arm'] },
  { ms: 2_600, kinds: ['arms', 'duck', 'lean'], brief: true },
  { ms: 4_400, twist: GREAT, kinds: ['stretch', 'small'] },
]
// For whoever sits, or whose legs nobody sees: arms, head and leaning.
const SEATED = { step: 'lean', duck: 'arm', foot: 'lean', gap: 'tip', low: 'lean', stretch: 'reach', small: 'bend' }
const LATER = 4 // From this burst on somebody who sits gets a harder one for a duck.
const SWAPS = [[4, ['duck', 'arms']], [8, ['arm', 'step']]] // Two of them: from here each has a pattern of their own, and then the other's.

const pick = (list, random) => list[Math.floor(random() * list.length)]

// One of them goes to either side. Two go away from each other, always, so nobody bumps into anybody.
export function planRound({ people, little, random }) {
  const bursts = BURSTS.filter(({ brief }) => !(little && brief))
  let way = random() < 0.5 ? -1 : 1
  const list = bursts.map(({ ms, twist = PLAIN, kinds, two, turn }) => {
    way = turn || random() < 0.6 ? -way : way
    const kind = pick((people === 2 && two) || kinds, random)
    return { ms: Math.round(ms * (little ? SLOWER : 1)), twist, lanes: Array.from({ length: people }, (_, i) => ({ kind, way: people === 2 ? i * 2 - 1 : way })) }
  })
  if (people === 2) {
    for (const [n, kinds] of SWAPS) {
      const both = random() < 0.5 ? kinds : kinds.toReversed()
      for (const [k, names] of [both, both.toReversed()].entries()) {
        const burst = list[n + k]
        if (k === 1) burst.twist = SWAP
        burst.lanes.forEach((lane, i) => { lane.kind = names[i] })
      }
    }
  }
  return list
}

// ---------------------------------------------------------------- where somebody is

const FRESH_MS = 1_200 // Without a picture for so long, nobody knows where they are. And it may be somebody else who comes.
const GONE_MS = 500 // Whoever wasn't seen for so long has to find out again what's coming.
const LEGS_MS = 2_500
const LOWERED = 25 // Somebody who crouches says nothing about chairs.
const OTHER = 1.28 // So many times larger or smaller, their shoulders and their trunk, for OTHER_MS: that's somebody else.
const OTHER_MS = 400
const OUT = { 1: () => 240, 2: isOutward => (isOutward ? 225 : 130) } // So far from their middle is out of their place.
const LINE = 50 // Two of them share the picture, and that's where the other half begins, in % of it.
const NEAR_LINE = 7 // Nobody is painted so near to it.
const RISES = [0.8, 0.02, 0.3] // How much of the way the standing height follows in a second: up, down, and down between two bursts.

const newPlayer = () => ({
  points: 0, dry: 0, stars: 0, splats: 0, run: 0, bestRun: 0, streak: 0,
  paint: [], // [part, colour], the newest one last.
  seenAt: -Infinity, since: Infinity, last: null, legs: [], height: null, size: null, otherSince: null, scale: 8, rise: 0, x: 0,
  stoodStill: false, sat: false, isNew: false, // How they were at the hello, and that it's somebody else since then, or may be.
})

const between = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const trunkOf = points => {
  const [a, b, c, d] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, LEFT_HIP + 1].map(joint => points[joint])
  if (!a || !b || !c || !d) return null
  const [top, low] = [between(a, b), between(c, d)]
  return Math.max(1, Math.hypot(top[0] - low[0], top[1] - low[1]))
}

// How large somebody is in the picture: their trunk and how broad their shoulders are. A crouch or a turn changes one of
// them, a child in an adult's place both.
function isSomebodyElse(one, points, seenAt, ms) {
  const trunk = trunkOf(points)
  if (trunk === null) return false
  const [a, b] = [points[LEFT_SHOULDER], points[RIGHT_SHOULDER]]
  const now = [trunk, Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]))].map(size => size / one.scale)
  if (one.size === null) { one.size = now; return false }
  const more = now.map((size, i) => size / one.size[i])
  if (more.every(n => n > OTHER) || more.every(n => n < 1 / OTHER)) return seenAt - (one.otherSince ??= seenAt) >= OTHER_MS
  one.otherSince = null
  one.size = one.size.map((size, i) => size + (now[i] - size) * (1 - Math.exp(-0.5 * ms / 1000)))
  return false
}

// The stage follows how somebody stands, by 1 % a step: right for whoever walks nearer, but whoever ducks for 3 s would
// slowly stand up again on the TV, into the balloon over their head. So the game keeps their standing height itself. `rise`
// is how much lower they really are than where the base draws them, and the TV draws them there too.
function measure(one, { joints, points, seenAt }, ms, isBusy) {
  const [a, b] = [joints[LEFT_SHOULDER], joints[RIGHT_SHOULDER]]
  if (!a || !b) return
  const y = (a[1] + b[1]) / 2
  const other = joints.findIndex(at => at && Math.abs(at[1] - a[1]) >= 5)
  if (other >= 0) one.scale = (points[other][1] - points[LEFT_SHOULDER][1]) / (joints[other][1] - a[1])
  if (isSomebodyElse(one, points, seenAt, ms)) {
    // From here on as if they had just come. The stage takes some seconds more to get used to them.
    Object.assign(one, { height: y, size: null, otherSince: null, legs: [], since: seenAt, isNew: true })
  }
  const drawn = (points[LEFT_SHOULDER][1] + points[RIGHT_SHOULDER][1]) / 2
  const base = y - (drawn - 205) / one.scale
  one.height ??= base
  const share = y < one.height ? RISES[0] : RISES[isBusy ? 1 : 2]
  one.height += (y - one.height) * (1 - Math.exp(-share * ms / 1000))
  one.rise = Math.round(clamp((base - one.height) * one.scale, -160, 160))
}

// [when, how long their trunk is, and for each leg how far down the knee and the foot are from the hip, or null]
const legsOf = (points, at) => [at, trunkOf(points), ...[0, 1].map(side => {
  const [hip, knee, foot] = [LEFT_HIP, LEFT_KNEE, LEFT_FOOT].map(joint => points[joint + side]?.[1])
  return hip === undefined || knee === undefined || foot === undefined ? null : [knee - hip, foot - hip]
})]

// Do they stand? On a chair the thighs come towards the camera, and behind a table there are none. As strict as the base
// when it decides it (games/body/people.mjs), for every leg there is, and over some seconds: one picture trembles too much.
// Whoever may be sitting is taken to sit.
function stands({ legs, sat, isNew }) {
  if (sat && !isNew) return false
  const seen = [2, 3].map(side => legs.filter(one => one[1] !== null && one[side] !== null)).map((looks, i) => {
    const sum = of => looks.reduce((all, one) => all + of(one), 0)
    return { count: looks.length, trunk: sum(one => one[1]), knee: sum(one => one[2 + i][0]), foot: sum(one => one[2 + i][1]) }
  }).filter(({ count }) => count >= 5)
  return seen.length > 0 && seen.every(({ trunk, knee, foot }) => knee / trunk > 0.5 && foot / trunk > 1.35)
}

// What a new picture says, or null when there's none. The phone numbers what it sends, and the server (games/live/world.mjs,
// `put`) never takes an older one after a newer one. But when a picture was taken is partly a guess, so a newer one may seem
// to be a little older: it's judged by that, and measures nothing.
function look(round, one, i, place, isBusy) {
  one.isBack = false
  if (!place.here || !place.points || !place.joints) return null
  const isEarlier = place.seenAt <= one.seenAt
  if (isEarlier && (place.seenAt === one.seenAt || String(place.joints) === one.last)) return null
  one.last = String(place.joints)
  if (!isEarlier) {
    const gap = place.seenAt - one.seenAt
    // While nobody's there the clock stands still, so a long absence looks like a short one.
    if ((gap > FRESH_MS || one.stoodStill) && one.height !== null) {
      const [a, b] = [place.joints[LEFT_SHOULDER], place.joints[RIGHT_SHOULDER]]
      Object.assign(one, { height: a && b ? (a[1] + b[1]) / 2 : null, size: null, otherSince: null, legs: [], isNew: true })
    }
    one.stoodStill = false
    if (gap > GONE_MS) one.since = place.seenAt
    one.seenAt = place.seenAt
    measure(one, place, Math.min(gap, 200), isBusy)
    one.isBack = one.since === place.seenAt
  }
  const points = place.points.map(at => at && [Math.round(at[0] - CENTRES[round.people][i]), Math.round(at[1] + one.rise)])
  const parts = bodyOf(points)
  if (parts === null) return null
  one.x = (points[LEFT_SHOULDER][0] + points[RIGHT_SHOULDER][0]) / 2
  if (!isEarlier) {
    one.legs = one.legs.filter(([at]) => at > place.seenAt - LEGS_MS)
    if ((points[LEFT_SHOULDER][1] + points[RIGHT_SHOULDER][1]) / 2 < 205 + LOWERED) one.legs.push(legsOf(points, place.seenAt))
  }
  const outward = round.people === 1 || Math.sign(one.x) === i * 2 - 1
  // How far they are from the other one's half, in % of the picture. However large they are there.
  const room = round.people === 1 ? Infinity : (i * 2 - 1) * ((place.joints[LEFT_SHOULDER][0] + place.joints[RIGHT_SHOULDER][0]) / 2 - LINE)
  return { seenAt: place.seenAt, points, parts, joints: one.last, isEarlier, isOut: room <= 0 || Math.abs(one.x) > OUT[round.people](outward), isNear: room < NEAR_LINE }
}

// ---------------------------------------------------------------- a burst

const BEFORE_MS = 150
const WINDOW_MS = 300
const UNSURE_MS = 100 // When a picture was taken is known no better than this.
const LATEST_MS = 1_100 // After zero nobody waits any longer for a picture. games/body/people.mjs takes none older than 1 s.
const AGAIN_MS = 2_600 // The full warning, as long as the quickest burst. Whoever is alone and comes back gets it again, and who had less can win and never loses.
const AGREE_MS = 500 // Pictures from so long before zero still say whether a joint is really where one picture has it.
const PHOTO_MS = 1_100
const [PHOTOS_STAY_MS, STAY_LEAST_MS] = [3_400, 2_000]
const WORLD_MS = 143_000 // The whole live round with all its pauses. The base ends one at 145 s, and at 150 s the server stops the game.
const MOST_PHOTOS = 6
const COLOURS = 6
export const [WAITS, DRY, SPLAT, AWAY, LEFT] = Array(5).keys() // AWAY: nobody knows, so it's nothing. LEFT: not in their place.

const photosMs = count => count * PHOTO_MS + PHOTOS_STAY_MS
const END = MOST_SECONDS * 1000 - photosMs(MOST_PHOTOS) - 200
const lasts = burst => burst.ms + AFTER_MS
// After long pauses there's less, and still room for three photos.
const endOf = round => Math.min(END, round.until - photosMs(3) - 200)

function open(round, at) {
  const great = round.plan.length - 1
  round.n += 1
  // Pauses have eaten up the time: straight to the great one, or to the photos.
  if (round.n < great && at + lasts(round.plan[round.n]) + lasts(round.plan[great]) > endOf(round)) round.n = great
  if (round.n > great || at + lasts(round.plan[round.n]) > endOf(round) + 100) return takeOut(round, at)
  const { ms, twist, lanes } = round.plan[round.n]
  const colour = Math.floor(round.random * COLOURS) + round.n
  round.burst = {
    n: round.n, twist, opened: at, zero: at + ms, moved: false,
    lanes: lanes.map(({ kind, way }, i) => {
      const one = round.each[i]
      if (at - one.seenAt > FRESH_MS) return null // Nobody there: no balloons.
      const isUp = stands(one)
      const name = isUp || !KINDS[kind].legs ? kind : kind === 'duck' && round.n >= LATER ? 'tip' : SEATED[kind]
      const { how, balloons, star, slides } = KINDS[name]
      return {
        name, way,
        balloons: balloons(way).map(([x, y, r], k) => [x, y, r, (colour + k + i * 2) % COLOURS]),
        star: twist === STAR && star ? star(way) : null,
        comes: twist === SLIDES && slides ? SLIDES : twist === GROWS ? GROWS : PLAIN,
        // The first ones, and whoever was splatted twice in a row, see where they'd be dry.
        help: twist !== GREAT && (round.n < 3 || one.streak >= 2) ? pose(how(way), isUp ? BODY : { ...BODY, leg: null }) : null,
        out: WAITS, decided: 0, looks: [], touched: 0, isOut: false,
      }
    }),
  }
}

// Of the pictures around zero the best one counts, for whoever stands there.
const worth = ({ isOut, isNear, hit, star }) => (star ? 4 : hit.length === 0 && !isOut ? 3 : isOut || isNear ? 2 : 1)

function judge({ zero }, lane, seen) {
  if (lane === null || lane.out !== WAITS || seen === null) return
  const hit = touches(lane.balloons, seen.parts)
  if (!seen.isEarlier) {
    lane.touched = hit.reduce((bits, [n]) => bits | 1 << n, 0)
    lane.isOut = seen.isOut
  }
  if (seen.seenAt < zero - AGREE_MS || seen.seenAt > zero + LATEST_MS) return
  lane.looks.push({ ...seen, hit, star: lane.star !== null && hit.length === 0 && !seen.isOut && holds(seen.points, lane.star) })
}

// One joint alone may leap anywhere for a picture. So paint needs a second picture with the same limb in the same balloon,
// or a balloon that they'd touch whichever joint were wrong.
const LIMB = [0, 1, 1, 2, 3, 2, 3, 4, 5, 4, 5] // Of each part.
const SAME_MS = 300 // One picture may be sent twice, with another guess of its time. So long apart it's two of somebody who stands like a statue.
const isOther = (a, b) => Math.abs(a.seenAt - b.seenAt) >= (a.joints === b.joints ? SAME_MS : 25)
const SHOULDERS = 92
function without(points, joint) {
  const now = [...points]
  now[joint] = null
  // Without a shoulder there's nobody, so it's put where the other one says.
  if (joint === LEFT_SHOULDER) now[joint] = [points[RIGHT_SHOULDER][0] - SHOULDERS, points[RIGHT_SHOULDER][1]]
  if (joint === RIGHT_SHOULDER) now[joint] = [points[LEFT_SHOULDER][0] + SHOULDERS, points[LEFT_SHOULDER][1]]
  return now
}
function reallyHit(lane, seen) {
  if (seen.hit.length === 0) return seen.hit
  const others = lane.looks.filter(one => isOther(one, seen))
  const isAgreed = ([n, part]) => others.some(({ hit }) => hit.some(([m, theirs]) => m === n && LIMB[theirs] === LIMB[part]))
  const agreed = seen.hit.filter(isAgreed)
  if (agreed.length === seen.hit.length) return agreed
  const each = seen.points.flatMap((at, joint) => (at ? [touches(lane.balloons, bodyOf(without(seen.points, joint)))] : []))
  return seen.hit.filter(one => isAgreed(one) || each.every(hit => hit.some(([n]) => n === one[0])))
}

// The better one, and of two that are as good the one nearer to zero, for the photo. Splatted, the one that touches less.
function bestOf(looks, zero) {
  const far = one => Math.abs(one.seenAt - zero)
  return looks.reduce((best, one) => {
    const better = best === null ? 1 : worth(one) - worth(best)
    return better > 0 || (better === 0 && (one.hit.length > 0 ? one.hit.length < best.hit.length : far(one) < far(best))) ? one : best
  }, null)
}

function settle(round, burst, lane, i, at, sign) {
  if (lane === null || lane.out !== WAITS || at < burst.zero) return
  const one = round.each[i]
  const looks = lane.looks.filter(({ seenAt }) => seenAt >= burst.zero - BEFORE_MS && seenAt <= burst.zero + WINDOW_MS)
  let best = bestOf(looks, burst.zero)
  const first = best === null ? 0 : worth(best)
  const isLast = one.seenAt > burst.zero + WINDOW_MS + UNSURE_MS || at >= burst.zero + LATEST_MS
  if (!(first === 4 || (first === 3 && lane.star === null) || isLast)) return
  if (first < 3) best = bestOf(looks.map(seen => ({ ...seen, hit: reallyHit(lane, seen) })), burst.zero)
  const value = best === null ? 0 : worth(best)
  lane.decided = at
  if (value >= 3) {
    lane.out = DRY
    one.dry += 1
    one.run += 1
    one.streak = 0
    one.bestRun = Math.max(one.bestRun, one.run)
    if (value === 4) { one.stars += 1; lane.held = true }
    one.points += value === 4 ? 2 : 1
  } else if (value === 1 && looks.some(({ seenAt }) => seenAt >= burst.zero) && one.since <= burst.zero - AGAIN_MS) {
    lane.out = SPLAT
    one.splats += 1
    one.run = 0
    one.streak += 1
    lane.parts = splash(one, lane, best.hit)
  } else if (value === 2 || (value === 0 && sign === NOBODY)) {
    lane.out = LEFT // A friendly arrow, the way back.
    one.run = 0
  } else {
    lane.out = AWAY
    return
  }
  if (best !== null && lane.out !== LEFT) round.shots.push({ i, n: burst.n, out: lane.out, points: best.points, paint: one.paint.map(spot => [...spot]), said: captionOf(lane, one), fun: funOf(lane, best) })
}

// Paint in that balloon's colour, on the parts that were deepest in one.
function splash(one, lane, hit) {
  const parts = []
  for (const [n, part] of hit) {
    if (parts.length >= 3 || parts.includes(part)) continue
    parts.push(part)
    one.paint = [...one.paint.filter(([other]) => other !== part), [part, lane.balloons[n][3]]]
  }
  return parts
}

// ---------------------------------------------------------------- the photos on the string

// What makes somebody laugh: paint, most of all on a head, and arms and legs all over the place.
function funOf(lane, { points, hit }) {
  const reach = points.slice(5, 7).filter(Boolean).reduce((sum, [x, y]) => sum + Math.max(0, 205 - y) + Math.abs(x) * 0.3, 0)
  const bend = Math.abs(points[0]?.[0] - (points[7]?.[0] ?? points[0]?.[0]) || 0)
  return (lane.out === SPLAT ? 200 + new Set(hit.map(([, part]) => part)).size * 25 + (lane.parts.includes(HEAD) ? 80 : 0) : lane.held ? 120 : 0) + reach * 0.5 + bend
}

// What's written under one: Dry, Splat, On the head, Got the star, Work of art. As in screen.js.
const captionOf = (lane, one) => (lane.out === DRY ? (lane.held ? 3 : 0) : lane.parts.includes(HEAD) ? 2 : one.paint.length >= 6 ? 4 : 1)

// The funniest, and of two people both. A round with three bursts has three.
export function choosePhotos(shots, most = MOST_PHOTOS) {
  const best = shots.toSorted((a, b) => b.fun - a.fun || a.n - b.n)
  const list = best.slice(0, most)
  if (most >= 2) for (const i of [0, 1]) {
    const theirs = best.find(shot => shot.i === i)
    if (theirs && !list.includes(theirs)) list.splice(-1, 1, theirs)
  }
  return list
}

function takeOut(round, at) {
  round.burst = null
  // As many as there's time for, whatever the pauses took.
  const left = round.until - at
  const list = choosePhotos(round.shots, clamp(Math.floor((left - STAY_LEAST_MS) / PHOTO_MS), 0, MOST_PHOTOS))
  round.photos = { at, list, ends: list.length === 0 ? at : Math.min(at + photosMs(list.length), round.until) }
}

// All the paint on somebody as one number, a digit for each part of 7: 0 for none.
const paintNumber = paint => paint.reduce((all, [part, colour]) => all + (colour + 1) * (COLOURS + 1) ** part, 0)

const showing = ({ photos: { at, list } }, now) => Math.min(list.length, Math.floor((now - at) / PHOTO_MS))
const isOver = ({ photos, at }) => photos !== null && at >= photos.ends

// ---------------------------------------------------------------- step by step

export function beginRound({ people, little, random }) {
  return {
    people, little, at: 0, n: -1,
    plan: planRound({ people, little, random }),
    random: random(),
    each: Array.from({ length: people }, newPlayer),
    burst: null, shots: [], photos: null, paused: false,
    until: Infinity, // When all of it has to be over, on this round's own clock. Every pause brings it nearer.
  }
}

export function playRound(round, places, { at }) {
  round.at = at
  if (round.photos) return
  const { burst } = round
  const isBusy = burst !== null && at < burst.zero
  const seen = places.map((place, i) => look(round, round.each[i], i, place, isBusy))
  if (round.paused || (burst !== null && at < burst.zero && round.each.some((one, i) => one.isBack && isAlone(round, i)))) again(round, at)
  burst?.lanes.forEach((lane, i) => {
    judge(burst, lane, seen[i])
    settle(round, burst, lane, i, at, places[i].sign)
  })
  if (burst !== null && (at < burst.zero + AFTER_MS || burst.lanes.some(lane => lane?.out === WAITS))) return
  round.burst = null
  // Nothing comes while there's nobody.
  const isThere = round.each.some(one => at - one.seenAt <= FRESH_MS)
  if (at >= FIRST_MS && (isThere || round.n === round.plan.length - 1)) open(round, at)
}

// Was there nobody else either while this one was gone? Whoever stayed goes on as if nothing had happened, and the one who
// comes back can win and never loses.
const isAlone = ({ each }, i) => each.every((other, k) => k === i || other.isBack || other.seenAt < each[i].seenAt - GONE_MS)

// Somebody's back. They get time to see it, and the ring opens again, once in a burst.
function again(round, at) {
  round.paused = false
  const { burst } = round
  if (burst === null || burst.moved || burst.lanes.every(lane => lane === null || lane.out !== WAITS)) return
  const more = Math.min(at + Math.min(AGAIN_MS, burst.zero - burst.opened) - burst.zero, endOf(round) - AFTER_MS - burst.zero)
  if (more <= 0) return
  burst.moved = true
  burst.opened += more
  burst.zero += more
  for (const lane of burst.lanes) if (lane) lane.looks = []
}

const tenth = ms => Math.round(ms / 10)
const flat = points => points.flatMap(at => (at === null ? [-1, -1] : [clamp(Math.round(at[0]) + 400, 0, 800), clamp(Math.round(at[1]), 0, 700)]))
// For a photo every 8th pixel is enough: x and y as one number, so that all of them fit in a frame.
const small = points => points.map(at => (at === null ? -1 : clamp(Math.round(at[0] / 8) + 50, 0, 99) * 100 + clamp(Math.round(at[1] / 8), 0, 99)))

// Without photos: [number of the burst, what's new, seen since, zero, ...a list for each place]. Both times in 10 ms.
//   a place: [points, dry in a row, how much lower to draw them, paint as one number, and the rest only with balloons:
//     kind, way, 0 or how it ended, when, touched balloons as bits, 1 when out of their place, how they come,
//     star's x and y and 1 when it's held or [], balloons as x, y, radius and colour, the pose that helps or []]
// With them: [-2, how many there will be, how many are up, places, [whose, its caption, newest colour, paint, 13 joints] for each that has
// come]. All of them in every frame, so a TV that joins for the very last one has them too.
export function showRound(round) {
  const { burst, photos, at } = round
  const bodies = round.each.map(one => [one.points, one.run, one.rise, paintNumber(one.paint)])
  if (photos) {
    const { list } = photos
    const up = showing(round, at)
    return [-2, list.length, up, bodies, list.slice(0, up + 1).map(shot => [shot.i, shot.said, shot.paint.at(-1)?.[1] ?? 0, paintNumber(shot.paint), small(shot.points)])]
  }
  if (burst === null) return [-1, 0, 0, 0, ...bodies]
  return [burst.n, burst.twist, tenth(burst.opened), tenth(burst.zero), ...bodies.map((body, i) => {
    const lane = burst.lanes[i]
    if (lane === null) return body
    const { name, way, out, decided, touched, comes, star, held, balloons, help } = lane
    return [...body, NAMES.indexOf(name), way, out, tenth(decided), touched, lane.isOut ? 1 : 0, comes,
      star ? [...star, held ? 1 : 0] : [], balloons.flat(), help && out === WAITS ? flat(help) : []]
  })]
}

const sum = (list, key) => list.reduce((all, one) => all + one[key], 0)

const game = bodyGame({
  sit: true,
  seconds: MOST_SECONDS,
  unit: ['point', 'points'],
  begin: beginRound,
  play: playRound,
  isDone: isOver,
  show: showRound,
  result: ({ each }) => ({
    score: sum(each, 'points'), each: [0, 1].map(i => each[i]?.points ?? 0),
    dry: sum(each, 'dry'), splats: sum(each, 'splats'), stars: sum(each, 'stars'), run: Math.max(...each.map(one => one.bestRun)),
  }),
  line(results) {
    const { score, splats, stars, run } = results.at(-1)
    const before = results.slice(0, -1).map(one => one.score)
    if (score === 0) return splats > 0 ? 'What a work of art!' : 'Come and play!'
    if (splats === 0) return 'Not one drop of paint!'
    if (before.length > 0 && score > Math.max(...before)) return 'Your best one yet!'
    if (splats >= 7) return 'What a work of art!'
    if (stars >= 3) return `So brave: ${stars} stars!`
    if (run >= 3) return `Dry ${run} times in a row!`
    return splats === 1 ? 'Only one splat!' : `${splats} splats. Colourful!`
  },
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, scene, over } = game

// While the photos are up nobody has to stand anywhere: whoever comes near to look at them would stop everything.
export function step(state, inputs, random, room = null) {
  const { round } = state
  if (state.kind !== 'play' || !round.photos) {
    if (state.kind === 'play') {
      if (state.still) {
        round.paused = true
        for (const one of round.each) one.stoodStill = true
      }
      round.until = (state.clock - state.step) * STEP_MS + WORLD_MS
      // Whoever sat at the hello, or wasn't seen to stand.
      state.crowd.people.forEach(({ middle }, i) => { round.each[i].sat = middle?.stands === false })
    }
    return game.step(state, inputs, random, room)
  }
  state.step += 1
  if (room?.closed) { state.end = 'closed'; return state }
  follow(state.crowd, inputs[state.who], state.step * STEP_MS, false)
  state.clock += 1
  round.at = state.clock * STEP_MS
  if (isOver(round)) state.end = 'done'
  return state
}

// The bar at the top runs out with the last balloons, and the 90 s are only the most it can be.
const planned = ({ plan }) => plan.reduce((all, burst) => all + lasts(burst), FIRST_MS)
export function frame(state) {
  const numbers = game.frame(state)
  if (state.kind === 'play') {
    const { photos, burst, plan, n } = state.round
    const left = plan.slice(n + 1).reduce((all, next) => all + lasts(next), 0)
    const end = photos ? photos.at : burst ? Math.min(END, burst.zero + AFTER_MS + left) : planned(state.round)
    numbers[1][2] = Math.round(end / STEP_MS)
  }
  return numbers
}
