// The water of Eel Feast, for the rules and the computer players: its shape, and how an eel turns in it.

export const STEPS = 30 // in a second

// The picture is 960 by 540. The lagoon is a rectangle with very round corners, and everybody's points are under it.
// `room` makes all of it smaller or bigger around the same middle, by how many eels are in it. The TV always shows the
// whole lagoon, so two eels are drawn bigger and eight a little smaller.
export const LAGOON = { x: 480, y: 246, halfWide: 462, halfHigh: 236, round: 150 }

export const SPEED = { gentle: 2.7, normal: 3.5 } // pixels a step
export const DASH = 1.75 // times as fast
const TURN = { gentle: 0.115, normal: 0.15 } // the most an eel turns in a step, in radians
const EASE = 0.4 // It comes out of a turn softly.
// Where the thumb points is what counts, and hardly how far out it is: everybody sets that way for themselves, and on
// a calm phone a push of 0.2 is already a thumb 38 pixels out. Only right at the middle a turn is softer.
const FULL_TURN = 0.2
const LEAST_TURN = 0.45
const BANK = 44 // This close to the rim it starts to turn an eel that swims toward it.

export const bodyOf = size => 7.5 + Math.min(5.5, size * 0.01) // Half as wide as the body.
export const headOf = size => bodyOf(size) * 1.3 + 1

const ROOMS = [1, 0.6, 0.6, 0.8, 1, 1, 1.12, 1.2, 1.28]
export const roomFor = eels => ROOMS[Math.min(eels, ROOMS.length - 1)]

// How far it is to the rim, and which way out that is.
export function rimAt(x, y, room) {
  const round = LAGOON.round * room
  const [dx, dy] = [x - LAGOON.x, y - LAGOON.y]
  const qx = Math.abs(dx) - (LAGOON.halfWide * room - round)
  const qy = Math.abs(dy) - (LAGOON.halfHigh * room - round)
  const [sx, sy] = [dx < 0 ? -1 : 1, dy < 0 ? -1 : 1]
  if (qx > 0 && qy > 0) {
    const far = Math.hypot(qx, qy)
    return { far: round - far, nx: sx * qx / far, ny: sy * qy / far }
  }
  return qx > qy ? { far: round - qx, nx: sx, ny: 0 } : { far: round - qy, nx: 0, ny: sy }
}

export const between = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

// One step of swimming: { x, y, way } after it. `want` is where the thumb points, or null, and `push` how far out it is.
export function swim({ x, y, way, head }, want, push, fast, speed, room) {
  const most = TURN[speed]
  const ease = (goal, limit) => Math.max(-limit, Math.min(limit, between(way, goal) * EASE))
  let turn = want === null ? 0 : ease(want, most * Math.min(1, LEAST_TURN + (1 - LEAST_TURN) * push / FULL_TURN))
  const rim = rimAt(x, y, room)
  const close = rim.far - head
  const next = way + turn
  const out = Math.cos(next) * rim.nx + Math.sin(next) * rim.ny
  if (close < BANK && out > 0) {
    // Along the rim, whichever way it was going already, and a little inward.
    const side = Math.cos(way) * -rim.ny + Math.sin(way) * rim.nx >= 0 ? 1 : -1
    const along = Math.atan2(rim.nx * side - rim.ny * 0.15, -rim.ny * side - rim.nx * 0.15)
    const near = 1 - Math.max(0, close) / BANK
    if (out > 1 - near) turn = ease(along, most * (1 + near * 1.6))
  }
  const to = { way: way + turn }
  const far = SPEED[speed] * (fast ? DASH : 1)
  to.x = x + Math.cos(to.way) * far
  to.y = y + Math.sin(to.way) * far
  const now = rimAt(to.x, to.y, room)
  if (now.far < head) {
    to.x -= now.nx * (head - now.far)
    to.y -= now.ny * (head - now.far)
  }
  return to
}
