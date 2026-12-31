const HEAD_PIN = 8.4
const GUTTER = 2.02
const PIN_RADIUS = 0.228
const BALL_RADIUS = 0.302
const FULL = (1 << 10) - 1
const DT = 1 / 60

export const rack = Array.from({ length: 4 }, (_, row) => Array.from({ length: row + 1 }, (_, col) => [
  (col - row / 2) * 0.76, HEAD_PIN + row * 0.67,
])).flat()

export function lane(mask = FULL) {
  return {
    ball: null, struck: false, splash: 0, steps: 0, slow: 0, down: 0, mask,
    pins: rack.map(([x, z], i) => ({ x, z, dx: 0, dz: 0, angle: 0, tilt: 0, down: !(mask & (1 << i)) })),
  }
}

export function roll(lane, { aim, steer, power }, random) {
  const speed = 4.65 + power * 3.25
  // A little pull towards the rack, strongest in the middle. Faster, well-aimed rolls carry into the pocket.
  const target = aim * 0.90 + steer * 1.04 + (random() - 0.5) * 0.21
  const x = aim * 0.42
  lane.ball = { x, z: 0, dx: speed * (target - x) / HEAD_PIN, dz: speed, gutter: 0, saved: false, chance: random() }
}

function topple(pin, dx, dz) {
  if (pin.down) return
  pin.down = true
  pin.angle = Math.atan2(dz, dx)
}

function knockPins(lane) {
  const { ball, pins, mask } = lane
  for (const [i, pin] of pins.entries()) {
    if (!(mask & (1 << i))) continue
    pin.x += pin.dx * DT
    pin.z += pin.dz * DT
    pin.dx *= pin.tilt > 0.7 ? 0.945 : 0.965
    pin.dz *= pin.tilt > 0.7 ? 0.945 : 0.965
    if (pin.down) pin.tilt = Math.min(1, pin.tilt + 0.063)
    if (ball.gutter || ball.z > 11.4) continue
    const dx = pin.x - ball.x
    const dz = pin.z - ball.z
    const d = Math.hypot(dx, dz)
    if (d >= BALL_RADIUS + PIN_RADIUS || d < 0.001) continue
    const force = ((ball.dx - pin.dx) * dx + (ball.dz - pin.dz) * dz) / d
    if (force < 0.15) continue
    const x = force * dx / d
    const z = force * dz / d
    pin.dx += x * 0.85
    pin.dz += z * 0.85
    ball.dx -= x * 0.23
    ball.dz -= z * 0.19
    lane.struck = true
    if (force > 0.55) topple(pin, x, z)
  }

  for (let i = 0; i < pins.length; i++) {
    if (!(mask & (1 << i))) continue
    const a = pins[i]
    for (let j = i + 1; j < pins.length; j++) {
      if (!(mask & (1 << j))) continue
      const b = pins[j]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const d = Math.hypot(dx, dz)
      // The falling length extends the contact area as a pin tips into its neighbours.
      const overlap = 2 * PIN_RADIUS + (a.tilt + b.tilt) * 0.111 - d
      if (overlap <= 0 || d < 0.001) continue
      const nx = dx / d, nz = dz / d
      const force = ((a.dx - b.dx) * nx + (a.dz - b.dz) * nz) * 0.86
      a.x -= nx * overlap * 0.52; a.z -= nz * overlap * 0.52
      b.x += nx * overlap * 0.52; b.z += nz * overlap * 0.52
      if (force <= 0) continue
      a.dx -= nx * force; a.dz -= nz * force
      b.dx += nx * force; b.dz += nz * force
      if (force > 1.22) {
        topple(a, -nx, -nz)
        topple(b, nx, nz)
      }
    }
  }
}

function moveBall(lane) {
  const b = lane.ball
  b.z += b.dz * DT
  b.x += b.dx * DT
  if (!b.gutter && Math.abs(b.x) > GUTTER) {
    b.gutter = Math.sign(b.x)
    b.x = b.gutter * GUTTER
    b.dx = 0
  }
  if (b.gutter && !b.saved && b.z > 6.65 && b.z < 8.05 && b.chance < 0.45) {
    b.dx = -b.gutter * 3.2
    lane.splash = b.gutter
    b.gutter = 0
    b.saved = true
  }
  knockPins(lane)
}

export function tickLane(lane) {
  const { ball } = lane
  lane.steps++
  const slow = lane.struck || ball.z > 8.2
  if (slow) lane.slow++
  moveBall(lane)
  if (!slow) moveBall(lane)
  lane.down = lane.pins.reduce((mask, pin, i) => mask | (pin.down ? 1 << i : 0), 0) & lane.mask
  const moving = lane.pins.some((pin, i) => (lane.down & (1 << i)) && (pin.tilt < 1 || Math.hypot(pin.dx, pin.dz) > 0.43))
  return lane.steps >= 132 || lane.slow >= 40 && !moving
}

export const countPins = mask => rack.reduce((sum, _, i) => sum + ((mask >> i) & 1), 0)

export function picture(lane) {
  const { ball, pins, mask } = lane
  const cm = n => Math.round(n * 100)
  return [
    ball ? [cm(ball.x), cm(ball.z), ball.gutter || (ball.saved ? 2 : 0)] : [],
    pins.flatMap((p, i) => (mask & (1 << i)) ? [cm(p.x), cm(p.z), cm(p.tilt), cm(p.angle)] : []),
  ]
}
