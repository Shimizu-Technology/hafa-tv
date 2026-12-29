// Joints in, presses out. No clock, page or camera in here: a test plays it a list of joints, and gets the same answer
// every time.
//
//   const jumps = createJumps()
//   jumps.see({ at, joints })      { at } when this look is the one that shows a take-off, or null
//
// `at` is when the picture was taken, in ms. `joints` are the 33 points of MediaPipe's pose, each [x, y, seen], in
// heights of the picture (so x goes to 0.75 in an upright 3:4 picture), y down, `seen` 0 to 1. null: nobody there.
//
// All lengths are in torsos, from the middle of the shoulders to the middle of the hips, so a small child and an
// adult, near and far, go by the same numbers.

export const RULES = Object.freeze({
  speed: 2.2, // Torsos a second, up, hips and shoulders both. An adult walking makes about 0.6, a 10 cm jump 2.8.
  hips: 0.12, // How far above standing they are by then.
  shoulders: 0.1,
  feet: 0.1, // The two ankles together. Standing up from a squat is fast too, and leaves the feet where they are.
  eachFoot: 0.06,
  legs: 0.1, // Hips above the ground: this much more than with the legs straight, also after sitting for a while.
  uneven: 0.4, // One ankle this much higher than the other is a step or a hop on one leg.
  fastMs: 150, // That fast now or this shortly before: in a low jump the feet show it a moment after the hips.
  slopeMs: 110, // Speed is measured over the looks of this time.
  down: 0.06, // Back on the ground. The next jump can come.
  falling: -1, // Torsos a second. Whoever fell this fast and then stopped is down too, wherever that is.
  stopped: -0.3,
  leastAirMs: 200,
  mostAirMs: 1200, // Nobody is in the air this long: the person moved, so learn anew how they stand.
  learnMs: 1200, // How they stand, from this long before now...
  notNowMs: 120, // ...but not from the very last moment, which may be the take-off.
  leastLearnMs: 400,
  legsMs: 6000, // How long the legs are, from this long.
  lostMs: 250, // Not seen for longer than this: start again.
  seen: 0.5,
  feetSeen: 0.3,
})

const LEFT = { shoulder: 11, hip: 23, ankle: 27 }
const RIGHT = { shoulder: 12, hip: 24, ankle: 28 }

export function readBody(joints, rules = RULES) {
  if (!joints) return null
  const points = side => [joints[side.shoulder], joints[side.hip], joints[side.ankle]]
  const [ls, lh, la] = points(LEFT)
  const [rs, rh, ra] = points(RIGHT)
  if ([ls, rs, lh, rh].some(point => !point || !point.every(Number.isFinite) || point[2] < rules.seen)) return null
  const hipX = (lh[0] + rh[0]) / 2
  const hipY = (lh[1] + rh[1]) / 2
  const shoulderY = (ls[1] + rs[1]) / 2
  const torso = Math.hypot((ls[0] + rs[0]) / 2 - hipX, shoulderY - hipY)
  if (torso < 0.03) return null // Too far away to tell a jump from the model's own shaking.
  const feet = [la, ra].every(point => point && point.every(Number.isFinite) && point[2] >= rules.feetSeen)
  // Heights from here on go up.
  return { x: hipX, hips: -hipY, shoulders: -shoulderY, torso, left: feet ? -la[1] : null, right: feet ? -ra[1] : null }
}

// The value that `part` of them are below.
function part(values, share) {
  const sorted = values.toSorted ? values.toSorted((a, b) => a - b) : [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
}

export function speedOf(looks, key) {
  const n = looks.length
  const at = looks.reduce((sum, look) => sum + look.at, 0) / n
  const mean = looks.reduce((sum, look) => sum + look[key], 0) / n
  let over = 0
  let under = 0
  for (const look of looks) {
    over += (look.at - at) * (look[key] - mean)
    under += (look.at - at) ** 2
  }
  return under === 0 ? 0 : over / under * 1000
}

export function createJumps(changes = {}) {
  const rules = { ...RULES, ...changes }
  let looks = [] // { at, resting, ...body }
  let air = null // Since when, or null.
  let fell = false
  let odd = null // One look that can't be the same person. A second one says that it's somebody else.
  let standing = null
  let beforeDuck = null
  let fastAt = -Infinity

  function reset() {
    looks = []
    air = null
    odd = null
    standing = null
    beforeDuck = null
    fastAt = -Infinity
  }

  function samePerson(body, at) {
    const last = looks.at(-1)
    if (!last) return true
    const far = Math.hypot(body.x - last.x, body.hips - last.hips) / last.torso
    const size = body.torso / last.torso
    return far < 0.35 + 6 * (at - last.at) / 1000 && size < 1.45 && size > 0.65
  }

  function learn(at) {
    const known = looks.filter(look => look.resting && look.at <= at - rules.notNowMs && look.at >= at - rules.learnMs)
    const feet = known.filter(look => look.left !== null)
    if (feet.length < 4 || feet.at(-1).at - feet[0].at < rules.leastLearnMs) return null
    const torso = part(known.map(look => look.torso), 0.7) // Bending down makes it shorter in the picture.
    return {
      torso,
      // Under the middle: whoever hops on and on is up for half of the time.
      hips: part(known.map(look => look.hips), 0.4),
      shoulders: part(known.map(look => look.shoulders), 0.4),
      left: part(feet.map(look => look.left), 0.35), // The ground, also for somebody who's walking.
      right: part(feet.map(look => look.right), 0.35),
    }
  }

  // From the ground to the hips with the legs straight. Somebody who sat for a while learned another way to stand.
  function legsOf(at) {
    const known = looks.filter(look => look.resting && look.left !== null && look.at <= at - rules.notNowMs)
    return part(known.map(look => (look.hips - Math.min(look.left, look.right)) / look.torso), 0.8)
  }

  function see({ at, joints, duck = false }) {
    const last = looks.at(-1)
    if (last && at <= last.at) return null
    if (last && at - last.at > rules.lostMs) reset()
    const body = readBody(joints, rules)
    if (!body) return null
    if (!samePerson(body, at)) {
      if (odd === null) { odd = at; return null }
      reset()
    }
    odd = null
    const look = { at, resting: air === null && !duck, ...body }
    looks.push(look)
    while (looks[0].at < at - rules.legsMs) looks.shift()

    // Three looks at 24 a second. A slow device has two, or the last two however far apart.
    let recent = looks.filter(({ at: then }) => then >= at - rules.slopeMs)
    if (recent.length < 2) recent = looks.slice(-2)

    if (air !== null) {
      const { torso, hips, left, right } = standing
      const down = speedOf(recent, 'hips') / torso
      if (down <= rules.falling) fell = true
      const low = (body.hips - hips) / torso <= rules.down &&
        (body.left === null || Math.min(body.left - left, body.right - right) / torso <= rules.down)
      if (at - air >= rules.leastAirMs && (low || (fell && down >= rules.stopped))) {
        air = null
        // They came down nearer or further away: the ground is where the feet are now.
        const moved = body.left === null ? 0 : (body.left - left + body.right - right) / 2
        if (Math.abs(moved) / torso > rules.down) for (const other of looks) for (const key of ['hips', 'shoulders', 'left', 'right']) if (other[key] !== null) other[key] += moved
      } else if (at - air >= rules.mostAirMs) reset()
      return null
    }

    if (duck) {
      if (standing && !beforeDuck) beforeDuck = standing
      return null // A squat isn't a new way to stand. Keep the take-off baseline through it.
    }
    const learned = learn(at)
    if (learned) {
      standing = { ...learned, legs: legsOf(at) }
      beforeDuck = null
    } else standing = beforeDuck
    if (!standing || body.left === null) return null
    const { torso } = standing
    const up = key => (body[key] - standing[key]) / torso
    const speed = Math.min(speedOf(recent, 'hips'), speedOf(recent, 'shoulders')) / torso
    if (speed >= rules.speed) fastAt = at
    if (speed <= 0 || at - fastAt > rules.fastMs) return null
    if (up('hips') < rules.hips || up('shoulders') < rules.shoulders) return null
    if (Math.min(up('left'), up('right')) < rules.eachFoot || up('left') + up('right') < 2 * rules.feet) return null
    if (Math.abs(body.left - body.right) / torso > rules.uneven) return null
    if ((body.hips - Math.min(standing.left, standing.right)) / Math.max(torso, body.torso) < standing.legs + rules.legs) return null
    air = at
    fell = false
    look.resting = false
    for (const other of recent) other.resting = false
    return { at }
  }

  return { see, reset, isReady: () => standing !== null, inAir: () => air !== null }
}
