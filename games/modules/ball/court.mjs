// The beach court: its shape, and how a ball and crabs move on it. Pure: no clock and no chance.
//
// The picture is 960 by 540. The court is a long rounded place with a goal in the middle of each end. Team 0,
// coral, has the goal on the left and team 1, lagoon, the one on the right.

export const COURT = { x: 480, y: 304, halfWide: 396, halfHigh: 206, corner: 100 }
export const DEEP = 46 // How deep a goal is.
export const CRAB = 23 // Half as wide as a crab, where it touches things. Its picture is bigger.
export const TURNS = 3 // The way of one step is gone in so many parts, so nothing jumps over anything.
export const FASTEST = 20 // Pixels a step. A part of that is far less than a ball is wide.

const SLOWS = 0.0065 // A beach ball: air slows it down fast when it's quick, and hardly when it rolls.
const AIR = 0.0014
const WALL_BOUNCE = 0.74
const CRAB_BOUNCE = 0.45
const OFF_WALL = 0.35 // A wall never keeps a ball: it rolls off again by itself.
const SETTLE = 6

export const goalLine = team => COURT.x + (team === 0 ? -1 : 1) * COURT.halfWide
export const clamp = (value, least, most) => Math.max(least, Math.min(most, value))

export const slower = speed => speed * (1 - SLOWS - AIR * speed)

// The nearest place inside the walls for something this big, and which way the wall pushes. null: it's inside.
export function wallAt(x, y, r) {
  const { corner } = COURT
  const [dx, dy] = [x - COURT.x, y - COURT.y]
  const [sx, sy] = [Math.sign(dx) || 1, Math.sign(dy) || 1]
  const overX = Math.abs(dx) - (COURT.halfWide - corner)
  const overY = Math.abs(dy) - (COURT.halfHigh - corner)
  if (overX > 0 && overY > 0) {
    const far = Math.hypot(overX, overY)
    const most = corner - r
    if (far <= most) return null
    const [nx, ny] = [overX / far * sx, overY / far * sy]
    return { x: x - nx * (far - most), y: y - ny * (far - most), nx: -nx, ny: -ny }
  }
  if (overX > corner - r) return { x: COURT.x + sx * (COURT.halfWide - r), y, nx: -sx, ny: 0 }
  if (overY > corner - r) return { x, y: COURT.y + sy * (COURT.halfHigh - r), nx: 0, ny: -sy }
  return null
}

// The same for a ball, which may go into a goal. `goals` is how far each one is open, up and down from its middle.
// `post`: it touched the side of a goal.
export function ballWall(ball, goals) {
  const { x, y, r } = ball
  const team = x < COURT.x ? 0 : 1
  const way = team === 0 ? -1 : 1
  const open = goals[team]
  const dy = y - COURT.y
  if (Math.abs(dy) >= open) return wallAt(x, y, r)
  const past = (x - goalLine(team)) * way // Over the line, more than 0
  if (past <= -r) return wallAt(x, y, r)
  if (past > 0) { // In the goal: a small box.
    const toX = Math.min(past, DEEP - r * 0.5)
    const toY = clamp(dy, -(open - r), open - r)
    if (toX === past && toY === dy) return null
    return toX !== past ? { x: goalLine(team) + way * toX, y: COURT.y + toY, nx: -way, ny: 0 }
      : { x, y: COURT.y + toY, nx: 0, ny: -Math.sign(dy) }
  }
  const side = Math.sign(dy) || 1
  const [px, py] = [goalLine(team), COURT.y + side * open]
  const far = Math.hypot(x - px, y - py)
  if (far >= r || far === 0) return null
  const [nx, ny] = [(x - px) / far, (y - py) / far]
  return { x: px + nx * r, y: py + ny * r, nx, ny, post: true }
}

export const inGoal = ball => (ball.x < goalLine(0) - 3 ? 0 : ball.x > goalLine(1) + 3 ? 1 : -1)

// Whose goal the ball is going into, if nobody touches it, or -1.
export function goingIn({ x, y, dx, dy, r }, goals, steps = 60) {
  if (Math.abs(dx) < 0.5) return -1
  const team = dx < 0 ? 0 : 1
  let speed = Math.hypot(dx, dy)
  const [ux, uy] = [dx / speed, dy / speed]
  for (let i = 0; i < steps && speed > 0.6; i++) {
    x += ux * speed
    y += uy * speed
    speed = slower(speed)
    if (Math.abs(y - COURT.y) > COURT.halfHigh - r) return -1
    if ((x - goalLine(team)) * (team === 0 ? -1 : 1) > 0) return Math.abs(y - COURT.y) < goals[team] - r * 0.6 ? team : -1
  }
  return -1
}

// One step for everything that moves. `crabs` is [{ x, y, dx, dy, over }]: with `over` more than 0 the
// ball goes over that one. `told` hears of each touch: touch(i, how hard), wall(how hard, whether it was the side of a goal).
export function move(ball, crabs, goals, told) {
  const reach = ball.r + CRAB
  for (let part = 0; part < TURNS; part++) {
    ball.x += ball.dx / TURNS
    ball.y += ball.dy / TURNS
    for (const crab of crabs) {
      crab.x += crab.dx / TURNS
      crab.y += crab.dy / TURNS
    }
    crabs.forEach((crab, i) => {
      const far = Math.hypot(ball.x - crab.x, ball.y - crab.y)
      if (far >= reach || crab.over > 0) return
      const [nx, ny] = far > 0 ? [(ball.x - crab.x) / far, (ball.y - crab.y) / far] : [1, 0]
      const into = (crab.dx - ball.dx) * nx + (crab.dy - ball.dy) * ny
      if (into > 0) {
        // Pressed against a wall it doesn't rattle between the two.
        const back = into > 3 ? 1 + CRAB_BOUNCE : 1
        ball.dx += nx * into * back
        ball.dy += ny * into * back
        crab.dx -= nx * into * 0.12
        crab.dy -= ny * into * 0.12
      }
      told.touch(i, Math.max(0, into))
    })
    bounce(ball, goals, told)
    settle(ball, crabs, goals, reach)
    const speed = Math.hypot(ball.dx, ball.dy)
    if (speed > FASTEST) {
      ball.dx *= FASTEST / speed
      ball.dy *= FASTEST / speed
    }
  }
  const speed = Math.hypot(ball.dx, ball.dy)
  if (speed > 0) {
    const after = speed < 0.08 ? 0 : slower(speed)
    ball.dx *= after / speed
    ball.dy *= after / speed
  }
}

function bounce(ball, goals, told) {
  const wall = ballWall(ball, goals)
  if (!wall) return
  const into = -(ball.dx * wall.nx + ball.dy * wall.ny)
  ball.x = wall.x
  ball.y = wall.y
  if (into > 0) {
    ball.dx += wall.nx * into * (1 + WALL_BOUNCE)
    ball.dy += wall.ny * into * (1 + WALL_BOUNCE)
    told.wall(into, Boolean(wall.post))
  }
  if (inGoal(ball) !== -1) return
  ball.dx += wall.nx * OFF_WALL
  ball.dy += wall.ny * OFF_WALL
}

// Nobody is inside anybody else or in a wall. The ball gives way to a crab, and a wall gives way to nothing: so a
// crab that presses the ball against a wall is the one that stops.
function settle(ball, crabs, goals, reach) {
  for (let again = 0; again < SETTLE; again++) {
    let moved = false
    const last = again >= SETTLE - 2
    for (const crab of crabs) {
      const far = Math.hypot(ball.x - crab.x, ball.y - crab.y)
      if (far >= reach - 0.01 || crab.over > 0) continue
      const [nx, ny] = far > 0 ? [(ball.x - crab.x) / far, (ball.y - crab.y) / far] : [1, 0]
      const apart = reach - far
      const give = last ? 0 : 0.7
      ball.x += nx * apart * give
      ball.y += ny * apart * give
      crab.x -= nx * apart * (1 - give)
      crab.y -= ny * apart * (1 - give)
      moved = true
    }
    const wall = ballWall(ball, goals)
    if (wall) {
      ball.x = wall.x
      ball.y = wall.y
      moved = true
    }
    for (let i = 0; i < crabs.length; i++) {
      for (let k = i + 1; k < crabs.length; k++) {
        const [a, b] = [crabs[i], crabs[k]]
        const far = Math.hypot(b.x - a.x, b.y - a.y)
        if (far >= CRAB * 2 - 0.01) continue
        const [nx, ny] = far > 0 ? [(b.x - a.x) / far, (b.y - a.y) / far] : [0, 1]
        const apart = (CRAB * 2 - far) / 2
        a.x -= nx * apart
        a.y -= ny * apart
        b.x += nx * apart
        b.y += ny * apart
        moved = true
      }
      const fence = wallAt(crabs[i].x, crabs[i].y, CRAB)
      if (fence) Object.assign(crabs[i], { x: fence.x, y: fence.y })
    }
    if (!moved) return
  }
}
