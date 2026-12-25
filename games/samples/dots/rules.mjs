// Dots: everyone is a dot that goes where the thumb points and paints the floor behind it. The button splashes.
// It's the smallest whole live game: the one to copy, and the first one tried on a new TV.
//
// ready (3 s) -> play, a live round -> ready again or over.

import { whoPlays } from '../../rounds.mjs'

const READY_MS = 3_000
const LENGTHS = { short: { rounds: 1, seconds: 30 }, long: { rounds: 5, seconds: 120 } }

// The picture is 960 by 540, and a floor cell is 20 by 20.
export const COLUMNS = 48
export const ROWS = 27
const CELL = 20
const SPEED = 9 // Per step, and there are 30 steps a second.
const EDGE = 22
const STARTS = [[160, 135], [800, 405], [800, 135], [160, 405], [480, 100], [480, 440], [300, 270], [660, 270]]
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.

export const actions = {}

export const start = ({ seats, options, now }) => ({
  state: ready({ ...LENGTHS[options.length], numbers: options.numbers === 'on', round: 0, played: false }, seats, now),
})
const ready = (state, seats, now) => ({ ...state, step: 'ready', round: state.round + 1, players: whoPlays(seats), dueAt: now + READY_MS })

// While a round is being played there's no deadline: the world says when it's over.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return { state: { ...state, step: 'play', dueAt: null }, window: true }
  return { ...afterRound({ ...state, played: true }, seats, now), points: outcome.points }
}
const afterRound = (state, seats, now) => ({
  state: state.round < state.rounds ? ready(state, seats, now) : { ...state, step: 'over', dueAt: null },
  window: true,
})

export const act = () => ({ refuse: 'unknown' })
export const seat = state => ({ state })
export const skip = (state, { seats, now }) => afterRound(state, seats, now)
// `early`: too few players are left. Then it says so for the rounds played, if there was one. A skipped one wasn't.
export const finished = (state, { early }) => (state.step === 'over' || (early && state.played) ? { moment: { text: 'Painted the most floor' } } : null)

const pill = state => (state.rounds > 1 ? `Round ${state.round} of ${state.rounds}` : '')
export const tv = ({ step, round, rounds, players, numbers }) => ({ step, who: players, numbers, pill: pill({ round, rounds }) })
export const phone = ({ step, round, rounds, players, numbers }, { player }) =>
  (players.includes(player.id) ? { step, me: players.indexOf(player.id), numbers, pill: pill({ round, rounds }) } : null)

// --- The live round ---

export function world(state) {
  if (state.step !== 'play') return null
  return {
    step: 0,
    left: state.seconds * 30,
    dots: state.players.map((id, i) => ({ id, x: STARTS[i][0], y: STARTS[i][1], dx: 0, dy: 0, held: false })),
    floor: new Uint8Array(COLUMNS * ROWS), // 0 is bare, 1 is the first player
    painted: [], // [step, column, row, radius, who], the newest last
  }
}

export function step(world, inputs) {
  world.step += 1
  world.left -= 1
  world.dots.forEach((dot, i) => {
    const thumb = inputs[dot.id] // Nothing here means this player has left.
    dot.held = Boolean(thumb?.held)
    dot.dx += ((thumb?.x ?? 0) * SPEED - dot.dx) * 0.6
    dot.dy += ((thumb?.y ?? 0) * SPEED - dot.dy) * 0.6
    dot.x = Math.min(960 - EDGE, Math.max(EDGE, dot.x + dot.dx))
    dot.y = Math.min(540 - EDGE, Math.max(EDGE, dot.y + dot.dy))
    paint(world, dot, i + 1, thumb?.pressed ? 4 : 1)
  })
  while (world.painted.length > 0 && world.painted[0][0] <= world.step - REMEMBER_STEPS) world.painted.shift()
  return world
}

// A round patch of floor. The TV gets the circle and fills the same cells.
function paint(world, dot, who, radius) {
  const column = Math.floor(dot.x / CELL)
  const row = Math.floor(dot.y / CELL)
  let changed = false
  for (let r = Math.max(0, row - radius); r <= Math.min(ROWS - 1, row + radius); r++) {
    const half = Math.floor(Math.sqrt((radius + 0.5) ** 2 - (r - row) ** 2))
    const first = Math.max(0, column - half)
    const last = Math.min(COLUMNS - 1, column + half)
    const cells = world.floor.subarray(r * COLUMNS + first, r * COLUMNS + last + 1)
    if (cells.every(cell => cell === who)) continue
    cells.fill(who)
    changed = true
  }
  if (changed) world.painted.push([world.step, column, row, radius, who])
}

// [seconds left, [x, y, thumb down, for each dot], [column, row, radius, who, for each new patch]]
export const frame = (world, since) => [
  Math.ceil(world.left / 30),
  world.dots.flatMap(dot => [Math.round(dot.x), Math.round(dot.y), dot.held ? 1 : 0]),
  world.painted.filter(patch => patch[0] > since).flatMap(patch => patch.slice(1)),
]

export const scene = world => ({ columns: COLUMNS, rows: ROWS, floor: world.floor.join('') })

const cellsOf = (world, who) => world.floor.reduce((sum, cell) => sum + (cell === who ? 1 : 0), 0)

// For one player's phone, and nobody else's: [how much of the floor is theirs, in %]. null for whoever isn't in it.
export function note(world, id) {
  const i = world.dots.findIndex(dot => dot.id === id)
  return i === -1 ? null : [Math.round(cellsOf(world, i + 1) / world.floor.length * 100)]
}

export function over(world) {
  if (world.left > 0) return null
  return { points: Object.fromEntries(world.dots.map((dot, i) => [dot.id, cellsOf(world, i + 1)])) }
}
