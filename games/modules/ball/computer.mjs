// The computer's crabs. They play with a thumb and a button like everybody: what they return goes through the same
// code as a person's. They see the ball and the crabs as they were on the TV a quarter of a second ago, and guess
// the rest. `strength`, 0 to 1, is how often they look, how well they guess and aim, and how often they dream.
// It's never speed, size or luck.

import { REACT_STEPS, byStrength } from '../../rivals.mjs'
import { COURT, CRAB, clamp, goalLine } from './court.mjs'

export const newMind = () => ({ next: 0, seen: null, chasing: false, aim: 0, dream: 0, press: 0, x: 0, y: 0 })

const between = (random, least, most) => least + random() * (most - least)
const HANDS_OFF = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }

// What's on the screen, as numbers of its own. The world's own things never get in here.
export const pictureOf = ({ step, ball, crabs, goals }) => ({
  step, x: ball.x, y: ball.y, r: ball.r, goals: [...goals],
  crabs: crabs.map(({ x, y, team, gone }) => ({ x, y, team, gone })),
})

// This step's thumb for crab `i`. `picture` is what it sees, and `mind` is its own.
export function computerThumb(mind, i, picture, step, strength, random) {
  if (step >= mind.next) {
    mind.next = step + Math.round(byStrength(strength, 13, 3) * between(random, 0.7, 1.3))
    look(mind, i, picture, strength, random)
  }
  mind.press = Math.max(0, mind.press - 1)
  if (mind.dream > 0) {
    mind.dream -= 1
    return HANDS_OFF
  }
  const far = Math.hypot(mind.x, mind.y)
  return { x: mind.x, y: mind.y, held: far > 0.05, button: mind.press > 0, pressed: false, away: false }
}

function look(mind, i, picture, strength, random) {
  const me = picture.crabs[i]
  const before = mind.seen
  mind.seen = { step: picture.step, x: picture.x, y: picture.y }
  // How the ball rolls, from two looks. After a kick-off it only knows where it lies.
  const steps = before ? picture.step - before.step : 0
  const [vx, vy] = steps > 0 && steps < 30 ? [(picture.x - before.x) / steps, (picture.y - before.y) / steps] : [0, 0]
  // Where it'll be by now, and for a good one where they meet.
  const away = Math.hypot(picture.x - me.x, picture.y - me.y)
  const ahead = REACT_STEPS * byStrength(strength, 0.1, 1) + Math.max(0, strength - 0.3) * Math.min(24, away / 11)
  const ball = {
    x: clamp(picture.x + vx * ahead, goalLine(0), goalLine(1)),
    y: clamp(picture.y + vy * ahead, COURT.y - COURT.halfHigh, COURT.y + COURT.halfHigh),
    vx, vy,
  }
  if (random() < (1 - strength) ** 2 * 0.16) mind.dream = Math.round(between(random, 8, 26))

  const mates = picture.crabs.map((crab, n) => ({ ...crab, n })).filter(crab => crab.team === me.team && !crab.gone)
  const way = me.team === 0 ? 1 : -1 // Where the others' goal is.
  // Who's nearest goes, counting the way round for whoever stands on the wrong side. The rest stay back.
  const cost = ({ x, y, n }) => Math.hypot(ball.x - x, ball.y - y) + Math.max(0, (x - ball.x) * way) * 0.6 -
    (n === i && mind.chasing ? 40 : 0)
  const order = [...mates].sort((a, b) => cost(a) - cost(b) || a.n - b.n)
  mind.chasing = order[0].n === i
  const to = mind.chasing ? chase(mind, me, ball, picture, mates, way, strength, random)
    : keep(me, ball, way, order.findIndex(({ n }) => n === i) - 1, mates.length - 1)
  const far = Math.hypot(to.x - me.x, to.y - me.y)
  if (far < 9 && !to.through) return Object.assign(mind, { x: 0, y: 0 })
  const turn = Math.atan2(to.y - me.y, to.x - me.x) + (random() - 0.5) * (1 - strength) * 1.1
  const push = to.through ? 1 : clamp(far / 40, 0.35, 1)
  Object.assign(mind, { x: Math.cos(turn) * push, y: Math.sin(turn) * push })
}

// Get behind the ball, seen from their goal, then run at it and kick.
function chase(mind, me, ball, { r, goals }, mates, way, strength, random) {
  const touch = r + CRAB
  if (random() < 0.12) mind.aim = (random() - 0.5) * byStrength(strength, 3, 1.2)
  const line = goalLine(way === 1 ? 1 : 0)
  let goal = { x: line + way * 20, y: COURT.y + mind.aim * goals[way === 1 ? 1 : 0] }
  // Sometimes it plays to somebody in front, and not very well.
  const free = mates.find(mate => (mate.x - ball.x) * way > 60)
  if (free && random() < byStrength(strength, 0.3, 0.08)) goal = { x: free.x + (random() - 0.5) * 120, y: free.y + (random() - 0.5) * 120 }
  const long = Math.hypot(goal.x - ball.x, goal.y - ball.y) || 1
  const [gx, gy] = [(goal.x - ball.x) / long, (goal.y - ball.y) / long]
  const [bx, by] = [ball.x - me.x, ball.y - me.y]
  const near = Math.hypot(bx, by) || 1
  const straight = (bx * gx + by * gy) / near
  // Just before their own goal anything that sends it away is good enough.
  const deep = (ball.x - goalLine(way === 1 ? 0 : 1)) * way < 150
  if (straight > (deep ? 0.15 : byStrength(strength, 0.45, 0.8))) {
    if (near < touch + 34 && mind.press === 0 && random() < byStrength(strength, 0.25, 1)) {
      const hard = clamp((long - 60) / 420, 0.15, 1)
      mind.press = Math.max(2, Math.round((deep ? 5 : hard * 22) * between(random, 0.6, 1.2)))
    }
    return { x: ball.x + gx * 30, y: ball.y + gy * 30, through: true }
  }
  // Round the ball and not through it, on the side it's on already.
  const behind = { x: ball.x - gx * (touch + 14), y: ball.y - gy * (touch + 14) }
  if (straight < 0.1 && near < touch + 90) {
    const side = Math.sign(gx * -by - gy * -bx) || 1
    const walled = Math.abs(ball.y - gx * side * -1 * (touch + 26) - COURT.y) > COURT.halfHigh - CRAB
    const turn = walled ? -side : side
    return { x: ball.x - gy * turn * (touch + 26) - gx * 18, y: ball.y + gx * turn * (touch + 26) - gy * 18, through: true }
  }
  return behind
}

// Stay between the ball and their own goal, each at a place of their own.
function keep(me, ball, way, place, many) {
  const own = goalLine(way === 1 ? 0 : 1)
  const coming = ball.vx * way < -3
  const deep = coming ? 0.3 : 0.52
  const x = own + (ball.x - own) * deep
  const spread = many > 1 ? (place - (many - 1) / 2) * 120 : 0
  const y = COURT.y + (ball.y - COURT.y) * (coming ? 0.75 : 0.6) + spread
  const back = clamp((x - own) * way, 42, 330)
  return { x: own + back * way, y: clamp(y, COURT.y - 160, COURT.y + 160) }
}
