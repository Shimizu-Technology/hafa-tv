// How a ball rolls. Pure: no clock and no chance, so a computer golfer can try a putt before it plays it, and the
// same putt at the same step always ends in the same place.
//
// The ball is a dot, and every wall is a line as thick as the ball. A ball is moved to the first line it meets, not
// looked at now and then, so none goes through a wall, however fast it is.
//
// A step is 1/30 s and the picture is 960 by 540.

export const STEPS = 30
export const BALL = 10
// The cup, and the bigger ones for whoever needs some help: a ball's `wide` says which one is its own.
export const CUPS = [16, 22, 29, 37]
const CUP = CUPS[0]

const FRICTION = 0.19 // lost in a step
const SAND = 0.95
const BOUNCE = 0.78
const SLOWEST = 2 // of a putt,
const FASTEST = 19.5 // and the strongest rolls about 1,000 pixels.
export const NOTHING = 0.14 // A thumb pulled less than this far is no putt.
const FALLS_IN = [9.3, 11.5, 14, 16.5] // The fastest a ball may be to drop in over the middle of each cup.
const AFTER_LIP = 3.5 // and right after it was turned away by the lip.
const LIP = 0.6 // How far the lip turns one that's too fast, at most, in radians.
const TIRED = 5.5 * STEPS // From here on a ball slows down more and more,
const LONGEST = 7.6 * STEPS // and here it lies still, whatever happens.
const TUNNEL_STEPS = 14
const SKIN = 0.01
const MOVER = 5 // half as thick as driftwood
const KICK = 5 // A crab kicks at least this hard.
const THROUGH = 12 // A ball that's squeezed between something moving and a wall slips through for this long.

const TURN = Math.PI * 2

// --- Shapes ---

export function inside(points, x, y) {
  let yes = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[i]
    const [bx, by] = points[j]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) yes = !yes
  }
  return yes
}

// Sand and water: { oval: [x, y, half its width, half its height] } or { box: [x, y, width, height] }.
export function covers({ oval, box }, x, y) {
  if (oval) return ((x - oval[0]) / oval[2]) ** 2 + ((y - oval[1]) / oval[3]) ** 2 < 1
  return x > box[0] && x < box[0] + box[2] && y > box[1] && y < box[1] + box[3]
}

function lineOf([ax, ay], [bx, by]) {
  const long = Math.hypot(bx - ax, by - ay)
  return {
    ax, ay, bx, by, long, ux: (bx - ax) / long, uy: (by - ay) / long,
    left: Math.min(ax, bx) - BALL, right: Math.max(ax, bx) + BALL, top: Math.min(ay, by) - BALL, bottom: Math.max(ay, by) + BALL,
  }
}

const around = points => points.map((point, i) => lineOf(point, points[(i + 1) % points.length]))
const ringOf = ([x, y, r]) => Array.from({ length: 16 }, (_, i) => [x + Math.cos(i / 16 * TURN) * r, y + Math.sin(i / 16 * TURN) * r])

const grounds = new Map()

// A hole from holes.mjs with its walls worked out, once for each.
export function groundOf(hole) {
  if (!grounds.has(hole.id)) {
    const blocks = [...hole.blocks ?? [], ...(hole.rocks ?? []).map(ringOf)]
    grounds.set(hole.id, { hole, blocks, lines: [...hole.floors, ...blocks].flatMap(around), field: null })
  }
  return grounds.get(hole.id)
}

// Whether a ball may lie here: on a floor, in no block, and nowhere closer to a wall than it's thick.
export function isOn({ hole, blocks, lines }, x, y, slack = 0.1) {
  return hole.floors.some(floor => inside(floor, x, y)) && !blocks.some(block => inside(block, x, y)) &&
    lines.every(line => x < line.left || x > line.right || y < line.top || y > line.bottom || farFrom(line, x, y) >= BALL - slack)
}

function farFrom({ ax, ay, ux, uy, long }, x, y) {
  const along = Math.max(0, Math.min(long, (x - ax) * ux + (y - ay) * uy))
  return Math.hypot(x - ax - ux * along, y - ay - uy * along)
}

// --- What moves ---

// Where it is at a step: the two ends of a piece of driftwood, or twice the same place for a crab.
//   gate:  { gate: [x, y, x2, y2], by: [x, y], every }   slides that far and back
//   crab:  { crab: [x, y], by: [x, y], every }           walks there, waits a moment, and back
//   spin:  { spin: [x, y, half its length], every }      turns round and round
// `late` is the part of its way it starts with. screen.js has the same sums.
export function moverAt(mover, step) {
  const t = (step / STEPS / mover.every + (mover.late ?? 0)) % 1
  if (mover.spin) {
    const [x, y, half] = mover.spin
    const [dx, dy] = [Math.cos(t * TURN) * half, Math.sin(t * TURN) * half]
    return [x - dx, y - dy, x + dx, y + dy]
  }
  const there = mover.crab
    ? Math.max(0, Math.min(1, (t < 0.5 ? t : 1 - t) * 2.5 - 0.125))
    : (1 - Math.cos(t * TURN)) / 2
  const [mx, my] = [mover.by[0] * there, mover.by[1] * there]
  const [x, y, x2 = x, y2 = y] = mover.crab ?? mover.gate
  return [x + mx, y + my, x2 + mx, y2 + my]
}

export const CRAB = 19
const thickOf = mover => (mover.crab ? CRAB : MOVER) + BALL

// --- A ball ---

export const newBall = (x, y) => ({
  x, y, dx: 0, dy: 0, rolling: false, in: false, wet: false, since: 0, air: 0, fly: 0, tunnel: null, through: 0, lipped: false, wide: 0,
})

export const speedOf = power => (power < NOTHING ? 0 : SLOWEST + (FASTEST - SLOWEST) * (power - NOTHING) / (1 - NOTHING))

export function putt(ball, turn, power) {
  const speed = speedOf(power)
  Object.assign(ball, { dx: Math.cos(turn) * speed, dy: Math.sin(turn) * speed, rolling: true, since: 0, lipped: false })
}

// The first wall on the way (dx, dy) from here, as { part, nx, ny }, or null.
function firstWall(lines, x, y, dx, dy) {
  let part = 1
  let hit = null
  const left = Math.min(x, x + dx)
  const right = Math.max(x, x + dx)
  const top = Math.min(y, y + dy)
  const bottom = Math.max(y, y + dy)
  for (const line of lines) {
    if (line.left > right || line.right < left || line.top > bottom || line.bottom < top) continue
    const { ax, ay, ux, uy, long } = line
    // Its long side, seen from where the ball is.
    let [nx, ny] = [-uy, ux]
    let off = (x - ax) * nx + (y - ay) * ny
    if (off < 0) [nx, ny, off] = [-nx, -ny, -off]
    const into = -(dx * nx + dy * ny)
    if (into > 1e-9) {
      const at = Math.max(0, (off - BALL) / into)
      const along = (x + dx * at - ax) * ux + (y + dy * at - ay) * uy
      if (at < part && along >= 0 && along <= long) {
        part = at
        hit = { nx, ny }
      }
    }
    // Its two ends.
    const all = dx * dx + dy * dy
    for (let end = 0; end < 2; end++) {
      const ex = x - (end ? line.bx : ax)
      const ey = y - (end ? line.by : ay)
      const near = ex * dx + ey * dy
      if (near >= 0) continue
      const c = ex * ex + ey * ey - BALL * BALL
      const root = near * near - all * c
      if (root < 0) continue
      const at = Math.max(0, (-near - Math.sqrt(root)) / all)
      if (at >= part) continue
      const [hx, hy] = [ex + dx * at, ey + dy * at]
      const far = Math.hypot(hx, hy) || 1
      part = at
      hit = { nx: hx / far, ny: hy / far }
    }
  }
  return hit && { ...hit, part }
}

// Turns the speed of a ball that runs into something. `sx, sy` is how fast that itself moves.
function bounce(ball, nx, ny, sx = 0, sy = 0) {
  const into = (ball.dx - sx) * nx + (ball.dy - sy) * ny
  if (into >= 0) return 0
  ball.dx -= (1 + BOUNCE) * into * nx
  ball.dy -= (1 + BOUNCE) * into * ny
  return -into
}

// Rolls a part of a step, from wall to wall. When it's caught in a corner it stays there for the rest of it.
function roll(ground, ball, part, tell) {
  let left = part
  for (let i = 0; i < 8 && left > 1e-6; i++) {
    const { x, y } = ball
    const hit = firstWall(ground.lines, x, y, ball.dx * left, ball.dy * left)
    const go = hit ? hit.part * left : left
    ball.x += ball.dx * go
    ball.y += ball.dy * go
    if (ball.air === 0 && passes(ground, ball, x, y, tell)) return
    if (!hit) return
    ball.x += hit.nx * SKIN
    ball.y += hit.ny * SKIN
    const hard = bounce(ball, hit.nx, hit.ny)
    if (hard > 1.5) tell('bump', hard)
    left -= go
  }
}

// The cup and the tunnel, anywhere on the way from (x, y) to where the ball is now. True when it's gone from here.
function passes({ hole }, ball, x, y, tell) {
  const [dx, dy] = [ball.x - x, ball.y - y]
  const all = dx * dx + dy * dy
  const nearest = ([cx, cy]) => {
    const at = all === 0 ? 0 : Math.max(0, Math.min(1, ((cx - x) * dx + (cy - y) * dy) / all))
    return Math.hypot(x + dx * at - cx, y + dy * at - cy)
  }
  if (hole.tunnel && nearest(hole.tunnel.from) < CUP) {
    ball.tunnel = { left: TUNNEL_STEPS, speed: Math.min(12, Math.max(5, Math.hypot(ball.dx, ball.dy) * 0.85)) }
    tell('tunnel')
    return true
  }
  const cup = CUPS[ball.wide]
  const fallsIn = FALLS_IN[ball.wide]
  const off = nearest(hole.cup)
  if (off >= cup) {
    ball.lipped = false
    return false
  }
  const speed = Math.hypot(ball.dx, ball.dy)
  const most = fallsIn * Math.sqrt(1 - (off / cup) ** 2)
  if (speed <= Math.max(1.2, ball.lipped ? Math.min(most, AFTER_LIP) : most)) {
    Object.assign(ball, { in: true, rolling: false, dx: 0, dy: 0, x: hole.cup[0], y: hole.cup[1] })
    tell('in')
    return true
  }
  // Too fast. The lip turns it toward the cup's middle a little, more so at the side, and slows it down.
  if (!ball.lipped && off < cup * 0.92) {
    ball.lipped = true
    const side = Math.sign((hole.cup[0] - x) * ball.dy - (hole.cup[1] - y) * ball.dx) || 1
    const turn = -side * LIP * (off / cup) * Math.min(1, fallsIn / speed)
    const [c, s] = [Math.cos(turn), Math.sin(turn)]
    const { dx: vx, dy: vy } = ball
    ball.dx = (vx * c - vy * s) * 0.86
    ball.dy = (vx * s + vy * c) * 0.86
    tell('lip')
  }
  return false
}

// How far a slope pushes a ball here: { box, push: [x, y] }, or a hill { hill: [x, y, its flat top, its foot], push }.
function slopeAt(hole, x, y) {
  let [px, py] = [0, 0]
  for (const slope of hole.slopes ?? []) {
    if (slope.box) {
      if (covers(slope, x, y)) [px, py] = [px + slope.push[0], py + slope.push[1]]
      continue
    }
    const [cx, cy, top, foot] = slope.hill
    const far = Math.hypot(x - cx, y - cy)
    if (far > top && far < foot) [px, py] = [px + (x - cx) / far * slope.push, py + (y - cy) / far * slope.push]
  }
  return px === 0 && py === 0 ? null : [px, py]
}

// Where a piece of driftwood or a crab is in the way: pushes the ball off it, and gives it some of its speed.
function meetMovers(ground, ball, time, tell) {
  for (const mover of ground.hole.movers ?? []) {
    const now = moverAt(mover, time)
    const [ax, ay, bx, by] = now
    const long = (bx - ax) ** 2 + (by - ay) ** 2
    const at = long === 0 ? 0 : Math.max(0, Math.min(1, ((ball.x - ax) * (bx - ax) + (ball.y - ay) * (by - ay)) / long))
    const [ox, oy] = [ball.x - ax - (bx - ax) * at, ball.y - ay - (by - ay) * at]
    const far = Math.hypot(ox, oy)
    const deep = thickOf(mover) - far
    if (deep <= 0) continue
    const [nx, ny] = far > 0 ? [ox / far, oy / far] : [0, 1]
    const before = moverAt(mover, time - 1)
    const [sx, sy] = [0, 1].map(i => (now[i] - before[i]) * (1 - at) + (now[i + 2] - before[i + 2]) * at)
    let hard = bounce(ball, nx, ny, sx, sy)
    if (mover.crab) {
      const out = ball.dx * nx + ball.dy * ny
      if (out < KICK) {
        ball.dx += nx * (KICK - out)
        ball.dy += ny * (KICK - out)
        hard = KICK
      }
    }
    // Off it, but never through a wall.
    const wall = firstWall(ground.lines, ball.x, ball.y, nx * deep, ny * deep)
    const go = deep * (wall?.part ?? 1)
    ball.x += nx * go
    ball.y += ny * go
    if (wall && deep - go > 2) ball.through = THROUGH
    if (!ball.rolling) Object.assign(ball, { rolling: true, since: 0, lipped: false })
    if (hard > 1) tell(mover.crab ? 'kick' : 'bump', hard)
    return
  }
}

// One step of one ball. `tell(what, how hard)` hears of everything somebody could see or hear.
export function stepBall(ground, ball, step, tell = () => {}) {
  if (ball.in || ball.wet) return
  const { hole } = ground
  if (ball.tunnel) {
    ball.tunnel.left -= 1
    if (ball.tunnel.left > 0) return
    const turn = hole.tunnel.way * Math.PI / 180
    const { speed } = ball.tunnel
    Object.assign(ball, { x: hole.tunnel.to[0], y: hole.tunnel.to[1], dx: Math.cos(turn) * speed, dy: Math.sin(turn) * speed, tunnel: null })
    tell('out')
  }
  if (ball.through > 0) ball.through -= 1
  const movers = hole.movers && ball.through === 0 && ball.air === 0
  if (!ball.rolling) {
    if (movers) meetMovers(ground, ball, step, tell)
    return
  }
  ball.since += 1
  if (ball.air > 0) {
    ball.air -= 1
    if (ball.air === 0) tell('land')
  } else {
    const slope = slopeAt(hole, ball.x, ball.y)
    if (slope) {
      ball.dx += slope[0]
      ball.dy += slope[1]
    }
    const tired = Math.max(0, ball.since - TIRED) * 0.03
    const lost = ((hole.sand ?? []).some(area => covers(area, ball.x, ball.y)) ? SAND : FRICTION) + tired
    const speed = Math.hypot(ball.dx, ball.dy)
    const kept = Math.max(0, speed - lost)
    ball.dx *= speed > 0 ? kept / speed : 0
    ball.dy *= speed > 0 ? kept / speed : 0
    if (ball.since >= LONGEST || (kept === 0 && (!slope || tired > 0))) {
      Object.assign(ball, { rolling: false, dx: 0, dy: 0 })
      return
    }
  }
  // Near something that moves, in parts so short that nothing is jumped over.
  const parts = movers ? Math.max(1, Math.ceil(Math.hypot(ball.dx, ball.dy) / 5)) : 1
  for (let i = 1; i <= parts && ball.rolling && !ball.tunnel; i++) {
    roll(ground, ball, 1 / parts, tell)
    if (movers && ball.rolling && !ball.tunnel && ball.through === 0) meetMovers(ground, ball, step - 1 + i / parts, tell)
  }
  if (!ball.rolling || ball.tunnel || ball.air > 0) return
  if ((hole.water ?? []).some(area => covers(area, ball.x, ball.y))) {
    Object.assign(ball, { wet: true, rolling: false, dx: 0, dy: 0 })
    tell('splash')
    return
  }
  for (const { box, way } of hole.jumps ?? []) {
    const turn = way * Math.PI / 180
    const along = ball.dx * Math.cos(turn) + ball.dy * Math.sin(turn)
    if (along > 3 && covers({ box }, ball.x, ball.y)) {
      ball.air = ball.fly = Math.max(4, Math.round(along * 1.25))
      tell('jump')
    }
  }
}

// Where a putt ends: the ball afterwards, and how many steps it took. A crab that kicks it later isn't waited for.
export function tryPutt(ground, { x, y, wide = 0 }, turn, power, step, path = null) {
  const ball = { ...newBall(x, y), wide }
  putt(ball, turn, power)
  let steps = 0
  while (ball.rolling || ball.tunnel) {
    steps += 1
    stepBall(ground, ball, step + steps)
    if (path) path.push(ball.x, ball.y)
    if (steps > LONGEST * 3) break
  }
  return { ball, steps }
}

// --- How far it still is ---

const CELL = 12
const WIDE = 960 / CELL
const HIGH = 540 / CELL

// The way a ball has to roll from anywhere to the cup, round the walls and the water, and through the tunnel. In pixels.
export function wayToCup(ground, x, y) {
  ground.field ??= makeField(ground)
  const column = Math.max(0, Math.min(WIDE - 1, Math.floor(x / CELL)))
  const row = Math.max(0, Math.min(HIGH - 1, Math.floor(y / CELL)))
  let least = Infinity
  // The nearest open cell: a ball at a wall may be in one that isn't.
  for (let r = Math.max(0, row - 1); r <= Math.min(HIGH - 1, row + 1); r++) {
    for (let c = Math.max(0, column - 1); c <= Math.min(WIDE - 1, column + 1); c++) {
      least = Math.min(least, ground.field[r * WIDE + c] + Math.hypot(x - (c + 0.5) * CELL, y - (r + 0.5) * CELL))
    }
  }
  return least
}

function makeField(ground) {
  const { hole } = ground
  const free = Array.from({ length: WIDE * HIGH }, (_, i) => {
    const [x, y] = [(i % WIDE + 0.5) * CELL, (Math.floor(i / WIDE) + 0.5) * CELL]
    return isOn(ground, x, y, 2) && !(hole.water ?? []).some(area => covers(area, x, y) && !hole.jumps)
  })
  const far = new Array(WIDE * HIGH).fill(Infinity)
  const cell = ([x, y]) => Math.floor(y / CELL) * WIDE + Math.floor(x / CELL)
  let edge = [cell(hole.cup)]
  far[edge[0]] = 0
  while (edge.length > 0) {
    const next = new Set()
    for (const from of edge) {
      const [column, row] = [from % WIDE, Math.floor(from / WIDE)]
      for (let r = -1; r <= 1; r++) {
        for (let c = -1; c <= 1; c++) {
          if (column + c < 0 || column + c >= WIDE || row + r < 0 || row + r >= HIGH) continue
          const to = from + r * WIDE + c
          const way = far[from] + Math.hypot(r, c) * CELL
          if (!free[to] || way >= far[to] - 1e-6) continue
          far[to] = way
          next.add(to)
        }
      }
      if (hole.tunnel && next.has(cell(hole.tunnel.to))) {
        const mouth = cell(hole.tunnel.from)
        const way = far[cell(hole.tunnel.to)] + 30
        if (way < far[mouth]) {
          far[mouth] = way
          next.add(mouth)
        }
      }
    }
    edge = [...next]
  }
  return far
}
