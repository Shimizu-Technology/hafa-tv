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
const ACROSS_MS = 1_000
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

function across(body) {
  const [left, right] = [body[11], body[12]]
  if (!(left?.[2] >= 0.65 && right?.[2] >= 0.65)) return false
  const x = (left[0] + right[0]) / 2
  const y = (left[1] + right[1]) / 2
  const points = [body[0], body[23], body[24]].filter(point => point?.[2] >= 0.65)
  return points.length > 0 && points.every(point =>
    Math.abs(point[0] - x) > Math.max(0.025, 1.7 * Math.abs(point[1] - y)))
}

export function createRotation(preferred = 0) {
  let active = TURNS.includes(preferred) ? preferred : 0
  let trial = active
  let tested = 0
  let found = 0
  let steady = 0
  let lastUprightAt = -Infinity
  let acrossAt = null
  let hunting = false
  let searchAt = 0

  function keepTrial() {
    active = trial
    steady = found
    found = tested = searchAt = 0
    acrossAt = null
    hunting = false
    return { turn: active, use: true }
  }

  function seeConfirmed(bodies, at) {
    const use = trial === active
    if (use && bodies.some(upright)) {
      lastUprightAt = at
      acrossAt = null
      hunting = false
      found = searchAt = 0
      return { turn: active, use: true }
    }
    if (use && bodies.length) {
      // Keep using these joints for play. Only sustained evidence changes where the model looks.
      acrossAt = bodies.every(across) ? acrossAt ?? at : null
      if (acrossAt !== null && at - acrossAt >= ACROSS_MS) hunting = true
    }
    if (!hunting && at - lastUprightAt < LOST_MS) return { turn: active, use }
    hunting = true

    if (!use && bodies.some(upright)) {
      if (++found >= 2) return keepTrial()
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
      if (steady >= CONFIRM_LOOKS) return seeConfirmed(bodies, at)

      const seen = bodies.some(upright)
      if (trial === active && seen) {
        steady++
        lastUprightAt = at
        found = tested = 0
        return { turn: active, use: true }
      }
      steady = 0
      if (trial !== active && seen) {
        if (++found >= 2) return keepTrial()
      } else found = 0
      if (++tested >= TRIAL_LOOKS) {
        trial = TURNS[(TURNS.indexOf(trial) + 1) % TURNS.length]
        tested = found = 0
      }
      return { turn: active, use: false }
    },
  }
}
