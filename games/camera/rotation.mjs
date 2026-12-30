// The model and JPEG encoder use the same quarter turns. The phone reflects the result only for display.
export function drawPicture(context, picture, width, height, turn) {
  context.save()
  context.translate(width / 2, height / 2)
  context.rotate(turn * Math.PI / 180)
  const w = turn ? height : width
  const h = turn ? width : height
  context.drawImage(picture, -w / 2, -h / 2, w, h)
  context.restore()
}

const TURNS = [0, 90, -90]
const TRIAL_LOOKS = 3
const CONFIRM_LOOKS = 10
const LOST_MS = 3_000
const WRONG_WAY_MS = 1_000
const RECENT_UPRIGHT_MS = 1_000
// A long absence still gives most looks to the last confirmed angle.
const SEARCH = [0, 0, 0, 1, 1, 0, 0, 0, 2, 2]

// A sideways detection can have shoulders even when its head and hips run across the picture.
function upright(body) {
  const [left, right] = [body[11], body[12]]
  if (left?.[2] < 0.5 || right?.[2] < 0.5 || !left || !right) return false
  const x = (left[0] + right[0]) / 2
  const y = (left[1] + right[1]) / 2
  const axis = [[body[0], -1], [body[23], 1], [body[24], 1]].filter(([point]) =>
    point?.[2] >= 0.5 && Math.hypot(point[0] - x, point[1] - y) > 0.013)
  if (!axis.length) return Math.abs(left[0] - right[0]) > 2 * Math.abs(left[1] - right[1])
  return axis.some(([point, down]) => (point[1] - y) * down > Math.abs(point[0] - x))
}

function wrongWay(body) {
  const [left, right] = [body[11], body[12]]
  if (!(left?.[2] >= 0.65 && right?.[2] >= 0.65)) return false
  const x = (left[0] + right[0]) / 2
  const y = (left[1] + right[1]) / 2
  const points = [body[0], body[23], body[24]].filter(point => point?.[2] >= 0.65)
  const hips = [body[23], body[24]].filter(point => point?.[2] >= 0.65)
  const sideways = points.length > 0 && points.every(point =>
    Math.abs(point[0] - x) > Math.max(0.025, 1.7 * Math.abs(point[1] - y)))
  const upsideDown = hips.length > 0 && hips.every(point =>
    y - point[1] > Math.max(0.025, 1.5 * Math.abs(point[0] - x)))
  return sideways || upsideDown
}

export function createRotation(preferred = 0) {
  let active = TURNS.includes(preferred) ? preferred : 0
  let trial = active
  let tested = 0
  let nextAlternate = 1
  let found = 0
  let uprightLooks = 0
  let lastUprightAt = -Infinity
  let wrongAt = null
  let hunting = false
  let searchAt = 0

  function keepTrial(at) {
    active = trial
    uprightLooks = found
    lastUprightAt = at
    found = tested = searchAt = 0
    nextAlternate = 1
    wrongAt = null
    hunting = false
    return { turn: active, use: true }
  }

  function seeConfirmed(bodies, at) {
    const use = trial === active
    if (use && bodies.some(upright)) {
      lastUprightAt = at
      wrongAt = null
      hunting = false
      found = searchAt = 0
      return { turn: active, use: true }
    }
    if (use && bodies.length) {
      // Keep using these joints for play. Only sustained evidence changes where the model looks.
      wrongAt = bodies.every(wrongWay) ? wrongAt ?? at : null
      if (wrongAt !== null && at - wrongAt >= WRONG_WAY_MS) hunting = true
    }
    if (!hunting && at - lastUprightAt < LOST_MS) return { turn: active, use }
    hunting = true

    if (!use && bodies.some(upright)) {
      if (++found >= 2) return keepTrial(at)
      // The model can spend its first look at the new angle dropping the old tracks.
      if (SEARCH[searchAt] === 0) return { turn: active, use: false }
    } else found = 0

    const next = SEARCH[searchAt]
    searchAt = (searchAt + 1) % SEARCH.length
    trial = TURNS[(TURNS.indexOf(active) + next) % TURNS.length]
    return { turn: active, use }
  }

  return {
    next: () => trial,
    see(bodies, at) {
      if (uprightLooks >= CONFIRM_LOOKS) return seeConfirmed(bodies, at)

      const seen = bodies.some(upright)
      const use = trial === active
      if (use && seen) {
        uprightLooks++
        lastUprightAt = at
        found = tested = 0
        return { turn: active, use: true }
      }
      if (use && at - lastUprightAt < RECENT_UPRIGHT_MS) return { turn: active, use }
      if (!use && seen) {
        if (++found >= 2) return keepTrial(at)
      } else found = 0
      if (++tested >= TRIAL_LOOKS) {
        if (use) {
          trial = TURNS[(TURNS.indexOf(active) + nextAlternate) % TURNS.length]
          nextAlternate = nextAlternate === 1 ? 2 : 1
        } else trial = active
        tested = found = 0
      }
      return { turn: active, use }
    },
  }
}
