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
const LOOKS = 3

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

export function createRotation(preferred = 0) {
  let active = TURNS.includes(preferred) ? preferred : 0
  let trial = active
  let missed = 0
  let found = 0
  return {
    next: () => trial,
    see(bodies) {
      const seen = bodies.some(upright)
      const isActive = trial === active
      if (isActive && seen) {
        missed = found = 0
      } else if (!isActive && seen) {
        if (++found >= 2) {
          active = trial
          missed = found = 0
        }
      } else {
        found = 0
      }
      const use = trial === active && seen
      if (!(seen && use) && ++missed >= LOOKS) {
        trial = TURNS[(TURNS.indexOf(trial) + 1) % TURNS.length]
        missed = found = 0
      }
      return { turn: active, use }
    },
  }
}
