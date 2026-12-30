// The window of Foggy Photo: where on the glass a hand wipes, and where there's fog. screen.js has the same numbers, so
// that a cloth on the TV is where it wipes.
//
// The glass is 600 by 380 for everybody, whatever the shape of the photo behind it: the TV draws it as wide and as high as
// the photo is. Fog is 30 by 19 cells.

import { LEFT_ELBOW, LEFT_HAND, LEFT_HIP, LEFT_SHOULDER, NOSE, RIGHT_HIP, RIGHT_SHOULDER, clamp } from '../../body/body.mjs'

export const [WIDE, HIGH, CELL, COLUMNS, ROWS] = [600, 380, 20, 30, 19]
export const CELLS = COLUMNS * ROWS

export const TORSO = 125 // Everybody's, once they're measured.
// An arm that's stretched out as far as it goes comfortably is at the edge, for a child and on a chair too.
const STRETCH = { 1: 2.15, 2: 1.15 }
const MIDDLES = { 1: [300], 2: [150, 450] }
const HALVES = { 1: [[0, 600]], 2: [[0, 315], [285, 600]] } // Two of them never reach over the middle.
const TOP = -128 // So far over the shoulders is the top,
const LOW = 104 // and so far under them the bottom.

const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const between = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]

export const shouldersOf = points => (points[LEFT_SHOULDER] && points[RIGHT_SHOULDER] ? between(points[LEFT_SHOULDER], points[RIGHT_SHOULDER]) : null)

// How long somebody's trunk is on the stage. The base gets used to somebody else only slowly, and a bow is no small child.
export function torsoOf(points) {
  const shoulders = shouldersOf(points)
  if (shoulders === null) return null
  const wide = far(points[LEFT_SHOULDER], points[RIGHT_SHOULDER]) * 1.25
  const hips = points[LEFT_HIP] && points[RIGHT_HIP] ? far(shoulders, between(points[LEFT_HIP], points[RIGHT_HIP])) : 0
  return clamp(Math.max(wide, hips), 40, 280)
}

// Where a hand is, or where it must be when it's lost or somewhere no arm reaches: at the end of its elbow. `side`: 0 or 1.
export function handOf(points, side, torso) {
  const [shoulder, elbow, hand] = [LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND].map(joint => points[joint + side])
  if (hand && (elbow ? far(hand, elbow) <= torso * 1.05 : shoulder && far(hand, shoulder) <= torso * 1.7)) return hand
  if (!elbow || !shoulder || far(elbow, shoulder) > torso * 1.05) return null
  return [elbow[0] * 1.9 - shoulder[0] * 0.9, elbow[1] * 1.9 - shoulder[1] * 0.9]
}

// From the stage to the glass, around somebody's own shoulders. A step to the side takes all of it along.
export function onGlass(at, { shoulders, torso, centre, people, i }) { // `centre`: where their place is on the stage.
  const by = TORSO / torso
  const [from, to] = HALVES[people][i]
  const x = MIDDLES[people][i] + clamp(shoulders[0] - centre, -130, 130) + (at[0] - shoulders[0]) * by * STRETCH[people]
  const y = ((at[1] - shoulders[1]) * by - TOP) / (LOW - TOP) * HIGH
  return [clamp(x, from, to), clamp(y, 0, HIGH)]
}

// What wipes: two hands, a head and a behind. [joint or side, how wide, how far it has to move for it, on the glass]: somebody
// who only stands there and trembles wipes nothing.
export const WIPERS = [
  { of: (points, torso) => handOf(points, 0, torso), wide: 30, least: 32 },
  { of: (points, torso) => handOf(points, 1, torso), wide: 30, least: 32 },
  { of: points => points[NOSE], wide: 30, least: 46 },
  { of: points => (points[LEFT_HIP] && points[RIGHT_HIP] ? between(points[LEFT_HIP], points[RIGHT_HIP]) : null), wide: 40, least: 46 },
]

// clear: since when each cell is, or 0. ever: 1 for each that has been.
export const newGlass = () => ({ clear: Array(CELLS).fill(0), ever: Array(CELLS).fill(0), count: 0 })
export const shareOf = glass => glass.count / CELLS

// A cloth goes from one place to another. Returns how many cells were wiped for the first time.
export function wipe(glass, from, to, wide, at) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  const long = dx * dx + dy * dy
  let fresh = 0
  const cells = (a, b, most) => [clamp(Math.floor((Math.min(a, b) - wide) / CELL), 0, most), clamp(Math.floor((Math.max(a, b) + wide) / CELL), 0, most)]
  const [left, right] = cells(from[0], to[0], COLUMNS - 1)
  const [top, low] = cells(from[1], to[1], ROWS - 1)
  for (let row = top; row <= low; row++) for (let column = left; column <= right; column++) {
    const [n, x, y] = [row * COLUMNS + column, (column + 0.5) * CELL, (row + 0.5) * CELL]
    const t = long === 0 ? 0 : clamp(((x - from[0]) * dx + (y - from[1]) * dy) / long, 0, 1)
    if (Math.hypot(x - from[0] - dx * t, y - from[1] - dy * t) > wide) continue
    glass.clear[n] = Math.max(1, at)
    if (glass.ever[n]) continue
    glass.ever[n] = 1
    fresh += 1
  }
  glass.count += fresh
  return fresh
}

// It creeps back from where there's still some, and from the edges of the window.
const STAYS_MS = 3_200
export function fogUp(glass, at, random, most = 4) {
  const isFog = (column, row) => column < 0 || row < 0 || column >= COLUMNS || row >= ROWS || glass.clear[row * COLUMNS + column] === 0
  const old = []
  for (let n = 0; n < CELLS; n++) {
    if (glass.clear[n] === 0 || at - glass.clear[n] < STAYS_MS) continue
    const [column, row] = [n % COLUMNS, Math.floor(n / COLUMNS)]
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => isFog(column + a, row + b)).length >= (column % 2 ? 2 : 1)) old.push(n)
  }
  for (let k = 0; k < most && old.length > 0; k++) glass.clear[old.splice(Math.floor(random() * old.length), 1)[0]] = 0
}

// A number for each column, a bit for each cell without fog, the top one first.
export const bitsOf = glass => Array.from({ length: COLUMNS }, (_, column) => {
  let bits = 0
  for (let row = 0; row < ROWS; row++) if (glass.clear[row * COLUMNS + column] > 0) bits |= 1 << row
  return bits
})
