// Whoever stands in front of the TV, from the numbers a camera page sends. games/body/body.mjs gives them to a game.
//
// `more` is always 69 whole numbers: [2, age, wide, ...A, ...B]. A stands on the left of the TV as they see themselves, B
// on the right. Each is 33: [sign, side, crouch, lean, left arm, right arm, jumps, ...13 joints as x and y in % of the
// picture, not mirrored, -1 -1 for one that isn't seen]. `age`: how many ms ago the picture was taken. `wide`: its width in %
// of its height. `jumps` goes from 0 to 99 and starts over. Anything else is as if nothing had come.

import { STEP_MS } from '../live/world.mjs'

export const steps = ms => Math.round(ms / STEP_MS)
export const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

// The joints, in their order. Left and right are the person's own.
export const [NOSE, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_ELBOW, RIGHT_ELBOW, LEFT_HAND, RIGHT_HAND, LEFT_HIP, RIGHT_HIP, LEFT_KNEE, RIGHT_KNEE, LEFT_FOOT, RIGHT_FOOT] = Array(13).keys()
export const JOINTS = 13

// The signs: 0 good, 1 too near, 2 too far, 3 to the middle, 4 nobody seen, 5 too dark, 7 feet and 8 head not in the
// picture, 10 turned away or side on. 6 and 9 are only made here.
export const [GOOD, NEAR, FAR, MIDDLE, NOBODY, DARK, BACK_AGAIN, FEET, HEAD, SLOW, TURNED] = Array(11).keys()
const SENT = [GOOD, NEAR, FAR, MIDDLE, NOBODY, DARK, FEET, HEAD, TURNED]
export const STOPS = [NEAR, NOBODY, DARK, SLOW, TURNED] // Nobody can play like that.
const BLIND = [NOBODY, DARK, TURNED] // Nobody can be told anything about how they stand.

export const OUT_MS = 1_200 // Not seen, too near, too dark or not a word, for so long: everything stands still.
const SAY = steps(500) // A sign stays for so long before the TV says it: a step to the side isn't "To the middle".
const OFF = 35 // Further from the middle than this is "To the middle".
const SHAKY_MS = 200 // A camera speaks 30 times a second. Quiet for longer than this, and the line isn't good.
const SHAKY = steps(3_000)
const KEEPS_POSE = steps(400)

const FORM = 2
const HEAD_NUMBERS = 3
const EACH = 33
const POSE = [null, [-100, 100], [0, 100], [-100, 100], [0, 100], [0, 100], [0, 99]] // The sign has its own list.
export const MORE_NUMBERS = HEAD_NUMBERS + EACH * 2

const isIn = (n, [low, high]) => Number.isInteger(n) && n >= low && n <= high

function readOne(list) {
  if (!SENT.includes(list[0]) || !POSE.every((range, i) => range === null || isIn(list[i], range))) return null
  const joints = []
  for (let i = POSE.length; i < EACH; i += 2) {
    const [x, y] = [list[i], list[i + 1]]
    if (x === -1 && y === -1) joints.push(null)
    else if (isIn(x, [0, 100]) && isIn(y, [0, 100])) joints.push([100 - x, y]) // From here on as the TV shows it.
    else return null
  }
  const [sign, side, crouch, lean, left, right, jumps] = list
  return { sign, side, crouch, lean, left, right, jumps, joints }
}

export function readMore(more) {
  if (more?.length !== MORE_NUMBERS || more[0] !== FORM || !isIn(more[1], [0, 1000]) || !isIn(more[2], [20, 400])) return null
  const both = [0, 1].map(i => readOne(more.slice(HEAD_NUMBERS + EACH * i, HEAD_NUMBERS + EACH * (i + 1))))
  return both.includes(null) ? null : { age: more[1], wide: more[2], both }
}

// ---------------------------------------------------------------- how much somebody moves

const LOOK_BACK_MS = 300
const TREMBLE = 2 // In % of the picture's height. Somebody who stands still trembles by up to 1.8 in games/camera/recorded.json.

const middleOf = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// Shoulders to hips, in % of the picture's height. Without hips, from how broad the shoulders are.
export function torsoOf(joints, wide) {
  const flat = i => joints[i] && [joints[i][0] * wide / 100, joints[i][1]]
  const [a, b, c, d] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP].map(flat)
  if (!a || !b) return null
  return Math.max(4, c && d ? far(middleOf(a, b), middleOf(c, d)) : far(a, b) * 1.4)
}

// 0 to 100: how much of a torso the body moved per second in the last 300 ms. By the second most moved joint, because a
// single one can leap about while its owner holds still, and an arm that waves moves the hand and the elbow.
export function movedIn(looks, wide) {
  const newest = looks.at(-1)
  const torso = newest && torsoOf(newest.joints, wide)
  if (!torso || newest.at - looks[0].at < LOOK_BACK_MS / 2) return 0
  const ways = newest.joints.map((_, i) => {
    const seen = looks.map(({ joints }) => joints[i]).filter(Boolean)
    if (seen.length < 3) return 0
    // Three in a row together, which takes out most of the trembling.
    const calm = seen.slice(2).map((at, n) => [0, 1].map(k => (seen[n][k] + seen[n + 1][k] + at[k]) / 3))
    const size = k => Math.max(...calm.map(at => at[k])) - Math.min(...calm.map(at => at[k]))
    return Math.hypot(size(0) * wide / 100, size(1))
  })
  const way = Math.max(0, ways.sort((a, b) => b - a)[1] - TREMBLE)
  return Math.round(clamp(way / torso / (LOOK_BACK_MS / 1000) * 100, 0, 100))
}

// ---------------------------------------------------------------- how large somebody is on the TV

// Everybody is about as large on the stage of 960 by 540, however far away they stand: this is where their shoulders are,
// and how long their torso is. `at` is [pixels for 1 % of the picture's height, the x of their middle, the y of their
// shoulders], both in % of the picture.
const TORSO = 125
const SHOULDERS_Y = 205
const MOST_SCALE = 12 // Further away the whole % of the joints would show.
export const CENTRES = { 1: [480], 2: [270, 690] }

function sizeUp(person, wide, quick) {
  const { joints } = person
  const torso = torsoOf(joints, wide)
  if (torso === null) return
  const now = [Math.min(TORSO / torso, MOST_SCALE), person.middle.x, (joints[LEFT_SHOULDER][1] + joints[RIGHT_SHOULDER][1]) / 2]
  const share = person.size === null ? 1 : quick ? 0.15 : 0.01 // Slowly: a jump has to look like one.
  person.size = now.map((value, i) => (person.size === null ? value : person.size[i] + (value - person.size[i]) * share))
}

const onStage = ({ size, joints, centre }, wide) =>
  joints.map(at => at && [centre + (at[0] - size[1]) * wide / 100 * size[0], SHOULDERS_Y + (at[1] - size[2]) * size[0]])

// ---------------------------------------------------------------- one or two of them, step by step

const STILL = { side: 0, crouch: 0, lean: 0, left: 0, right: 0, joints: null, moved: 0 }

// Where somebody's middle is, in the numbers of the page. `own`: the place is theirs, and nobody asks for another.
const middleFor = (count, i) => ({ side: 0, x: count === 1 ? 50 : 25 + 50 * i, own: false, stands: true })

const newPerson = (centre, fixed, middle) => ({
  ...STILL,
  here: false,
  sign: NOBODY, // The last one, or SLOW.
  says: GOOD, // The same, but calm: what the TV writes.
  wrong: 0, // Steps in a row with a sign that isn't good, all of them about the same: it can go on, or it can't.
  stops: false,
  unseen: 0,
  late: Infinity, // How old the newest picture with them is by now, in ms.
  inPlace: 0,
  jumped: false,
  jumps: 0, // All of them so far.
  count: null, // The page's own.
  looks: [],
  said: 0, // The page's own `side`.
  middle, // null until they're seen, in a game one can sit in.
  otherSince: null, // Since when they look as if they had stood up or sat down.
  spot: null, // Where they stay although they're asked to come to the middle, how large they are, and since when.
  lookedAt: -Infinity, // When the last picture was taken with them in it.
  fixed,
  centre,
  size: null,
  points: null,
})

// by: 'camera' or 'thumb'. middles: where each one's middle is, from the last hello of a game one can sit in, or null.
export function newCrowd({ by, count, sit = false, middles = null }) {
  return {
    by, sit, count,
    people: CENTRES[count].map((centre, i) => newPerson(centre, middleFor(count, i), sit ? middles?.[i] ?? null : middleFor(count, i))),
    word: false, // Is there news from the device?
    heard: false, // Was there ever any?
    quietMs: 0, // How long its last word is ago.
    shaky: 0,
    moreMs: Infinity,
    wide: 0,
    late: 0, // How old the picture is by now, in ms.
    out: 0, // Steps in a row with nobody who can play.
    inPlace: 0,
  }
}

const FULL = 0.7 // Full speed on everybody's pad: games/live/phone.js.
const THUMB_DOWN = 0.42
const THUMB_UP = 0.28
const THUMB_LATE_MS = 40

function followThumb(crowd, input) {
  const [person] = crowd.people
  person.here = Boolean(input) && !input.away
  person.sign = person.here ? GOOD : NOBODY
  person.jumped = person.here && input.pressed
  if (person.jumped) person.jumps += 1
  crowd.word = person.here
  crowd.late = THUMB_LATE_MS
  person.late = person.here ? THUMB_LATE_MS : person.late + STEP_MS
  if (!person.here) return Object.assign(person, STILL)
  person.side = Math.round(clamp(input.x / FULL, -1, 1) * 100)
  person.crouch = input.y >= (person.crouch > 0 ? THUMB_UP : THUMB_DOWN) ? 100 : 0
  person.lean = Math.round(person.side * 0.3)
  person.moved = Math.round(clamp(Math.hypot(input.x, input.y) / FULL, 0, 1) * 100)
  return person
}

function followCamera(crowd, input, time, quick) {
  const more = readMore(input?.more)
  const beforePause = readMore(input?.moreBeforePause)
  crowd.word = more !== null
  // Without news the time of the last list grows by a step. With news it hardly does.
  const isNew = more !== null && input.moreMs - crowd.moreMs < STEP_MS / 2
  crowd.moreMs = more ? input.moreMs : Infinity
  if (more) Object.assign(crowd, { wide: more.wide, late: more.age + input.moreMs })
  else crowd.late += STEP_MS
  crowd.people.forEach((person, i) => {
    person.jumped = false
    person.late += STEP_MS
    if (!more) { person.here = false; forget(person); return }
    const { joints, jumps, ...pose } = more.both[i]
    person.sign = pose.sign
    person.here = !BLIND.includes(pose.sign)
    if (!person.here) { person.count = null; forget(person); return }
    person.late = crowd.late
    if (crowd.sit) settle(crowd, person, pose.side, joints, time - crowd.late, quick)
    person.said = pose.side
    Object.assign(person, pose, { joints, side: sideOf(pose.side, person.middle, joints, crowd.wide) })
    const previous = beforePause?.both[i].jumps ?? person.count
    const leaps = previous === null ? 0 : (jumps - previous + 100) % 100
    person.count = jumps
    person.jumped = leaps > 0 && leaps < 50 // More than that is a page that began to count again.
    if (person.jumped) person.jumps += 1
    if (isNew || person.looks.length === 0) {
      const at = time - crowd.late
      person.looks = [...person.looks.filter(look => look.at > at - LOOK_BACK_MS && look.at < at), { at, joints }]
      person.moved = movedIn(person.looks, crowd.wide)
    }
    sizeUp(person, crowd.wide, quick)
    person.points = person.size && onStage(person, crowd.wide)
  })
}

// The page counts from the middle of the picture and stops at 100, which would cut off somebody who sits far beside it. So
// for them it's how far their shoulders are from where they sat, in torsos.
function sideOf(said, middle, joints, wide) {
  const [x, torso] = [shouldersX(joints), torsoOf(joints, wide)]
  const side = middle.own && x !== null && torso !== null ? (x - middle.x) * wide / torso : said - middle.side
  return Math.round(clamp(side, -100, 100))
}

const shouldersX = joints => (joints[LEFT_SHOULDER] && joints[RIGHT_SHOULDER] ? middleOf(joints[LEFT_SHOULDER], joints[RIGHT_SHOULDER])[0] : null)

// Does this look like somebody who stands? true, false, or null when it isn't clear: on a chair the thighs come towards the
// camera, and feet to hips is about one torso, but a high stool, a table or a phone on the floor make it a guess.
function looksStanding(joints, wide) {
  const torso = torsoOf(joints, wide)
  const legs = [[LEFT_HIP, LEFT_KNEE, LEFT_FOOT], [RIGHT_HIP, RIGHT_KNEE, RIGHT_FOOT]]
    .map(leg => leg.map(i => joints[i]?.[1])).filter(leg => torso !== null && !leg.includes(undefined))
    .map(([hip, knee, foot]) => [(knee - hip) / torso, (foot - hip) / torso])
  if (legs.some(([thigh, leg]) => thigh > 0.5 && leg > 1.35)) return true
  return legs.length > 0 && legs.every(([thigh, leg]) => thigh < 0.4 || leg < 1.2) ? false : null
}

const READ_AGAIN_MS = 500 // They stand up or sit down.
const STAYS_MS = 3_000 // So long at one place although the TV says "To the middle": then that's where they are.
const AT_ONE_PLACE = 0.25 // In torsos.
const AS_LARGE = 1.15 // More than so many times larger or smaller, and they walk towards the camera or away.
const LONG_GAP_MS = 400 // Between two pictures. Nobody knows what they did in between.
const ARMS = 1.5 // From somebody's middle to an outstretched hand, in torsos.

const forget = person => Object.assign(person, { otherSince: null, spot: null })

// A place is only somebody's own when their arms fit in the picture, or in their half of it.
function fits(crowd, person, joints) {
  const [x, torso] = [shouldersX(joints), torsoOf(joints, crowd.wide)]
  const room = 50 / crowd.count - Math.abs(x - person.fixed.x)
  return x !== null && torso !== null && room * crowd.wide / 100 / torso >= ARMS
}

// Only in a game one can sit in, and only before "go". Whoever stands has the middle everybody has, and whoever sits, or
// stands behind a table, has their own place. The reading may be wrong, so nobody is asked to move for long.
function settle(crowd, person, side, joints, takenAt, quick) {
  const [x, torso] = [shouldersX(joints), torsoOf(joints, crowd.wide)]
  const own = stands => (fits(crowd, person, joints) ? { side, x, own: true, stands } : { ...person.fixed, stands })
  const read = stands => { person.middle = stands ? { ...person.fixed, stands } : own(stands) }
  const looks = looksStanding(joints, crowd.wide)
  // Without shoulders nobody knows yet.
  if (person.middle === null || person.middle.stands === null) read(x === null ? null : looks === true)
  if (!quick) return
  if (takenAt - person.lookedAt > LONG_GAP_MS) forget(person)
  person.lookedAt = takenAt
  if (looks === null || looks === person.middle.stands) person.otherSince = null
  else if (takenAt - (person.otherSince ??= takenAt) >= READ_AGAIN_MS) read(looks)

  if (person.middle.own || x === null || torso === null || (Math.abs(side) <= OFF && person.sign !== MIDDLE)) { person.spot = null; return }
  const isThere = ({ spot }) => spot !== null && Math.abs(x - spot.x) * crowd.wide / 100 / torso <= AT_ONE_PLACE &&
    Math.max(torso / spot.torso, spot.torso / torso) <= AS_LARGE
  if (!isThere(person)) person.spot = { x, torso, since: takenAt }
  if (takenAt - person.spot.since >= STAYS_MS) person.middle = own(person.middle.stands)
}

// The hello: here is the middle of whoever has a place of their own, until the next one.
export function takeMiddles(crowd) {
  if (!crowd.sit) return null
  for (const person of crowd.people) {
    if (!person.here || !person.joints || !person.middle.own || !fits(crowd, person, person.joints)) continue
    person.middle = { ...person.middle, side: person.said, x: shouldersX(person.joints) }
    person.side = 0
  }
  return crowd.people.map(({ middle }) => middle)
}

// The input of this step. `quick`: nobody plays yet, so how large they are may change fast.
export function follow(crowd, input, time, quick) {
  if (crowd.by === 'thumb') followThumb(crowd, input)
  else followCamera(crowd, input, time, quick)

  crowd.quietMs = crowd.word ? input.moreMs ?? 0 : crowd.quietMs + STEP_MS
  crowd.heard ||= crowd.word
  crowd.shaky = crowd.heard && crowd.quietMs > SHAKY_MS ? SHAKY : Math.max(0, crowd.shaky - 1)
  const isSlow = crowd.quietMs >= OUT_MS
  for (const person of crowd.people) {
    if (isSlow) Object.assign(person, { sign: SLOW, here: false })
    person.unseen = person.here ? 0 : person.unseen + 1
    if (person.unseen > KEEPS_POSE) Object.assign(person, STILL, { looks: [], points: null })
    person.inPlace = canPlay(person) ? person.inPlace + 1 : 0
    if (crowd.word || isSlow) calm(crowd, person)
  }
  const inPlace = crowd.people.some(canPlay)
  // Counted from the last live look: a phone's last word stands for half a second before it's known that no other came.
  crowd.out = inPlace ? 0 : Math.max(crowd.out + 1, crowd.word ? 0 : steps(crowd.quietMs))
  crowd.inPlace = inPlace ? crowd.inPlace + 1 : 0
}

export const canPlay = person => person.here && !STOPS.includes(person.sign)

function calm(crowd, person) {
  if (canPlay(person)) {
    // The middle is the middle of the picture, or of their half of it. The page says so itself too, or it doesn't.
    const isFixed = crowd.by === 'camera' && !person.middle?.own
    if (person.sign === GOOD && isFixed && Math.abs(person.side) > OFF) person.sign = MIDDLE
    if (crowd.sit && (person.sign === FEET || (person.sign === MIDDLE && !isFixed))) person.sign = GOOD
  }
  const stops = STOPS.includes(person.sign)
  person.wrong = person.sign === GOOD ? 0 : stops === person.stops ? person.wrong + 1 : 1
  person.stops = stops
  if (person.sign === GOOD || person.sign === SLOW || person.wrong >= SAY) person.says = person.sign
}

// What a game gets for each place. `at` is the time of the round. Without them in the picture `here` is false at once. The
// rest keeps their last pose for a moment longer, for drawing.
export const placeOf = (crowd, person, at) => ({
  here: canPlay(person),
  sign: person.sign,
  side: person.side, crouch: person.crouch, lean: person.lean, left: person.left, right: person.right,
  jumped: person.jumped,
  joints: person.joints,
  points: person.points,
  moved: person.moved,
  seenAt: Math.round(at - person.late),
})
