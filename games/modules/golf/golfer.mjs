// A computer golfer. It sees what's on the picture: the hole, and where everything is now. It thinks for 1 to 2 s,
// turns over some putts in its head, takes the best of them, and its hand isn't quite steady.
// `strength` goes from 0 to 1: more putts thought of and a steadier hand. The ball and the speed are everybody's.

import { byStrength } from '../../rivals.mjs'
import { NOTHING, STEPS, tryPutt, wayToCup } from './ground.mjs'

const AIM_STEPS = 16 // The arrow is seen for this long before it lets go.
const WET = 260 // As bad as being this much farther away.
const TRIES = 9 // in one step, at most

// Two chances make one that's mostly near the middle.
const shake = random => random() + random() - 1

export function think(strength, step, random) {
  return {
    at: step + Math.round((1 + random()) * STEPS), // when it lets go
    tries: Math.round(byStrength(strength, 10, 200)),
    best: null,
  }
}

// Its thumb in this step, like anybody's: { x, y, held, pressed }. Pulled back as an arrow grows, and then let go.
export function thumbOf(plan, ground, ball, strength, step, random) {
  for (let i = 0; i < TRIES && plan.tries > 0; i++) {
    plan.tries -= 1
    const straight = Math.atan2(ground.hole.cup[1] - ball.y, ground.hole.cup[0] - ball.x)
    const turn = random() < 0.4 ? straight + shake(random) * 0.35 : random() * Math.PI * 2
    const power = NOTHING + 0.06 + random() * (0.94 - NOTHING)
    const { ball: end } = tryPutt(ground, ball, turn, power, plan.at)
    const worth = end.in ? 0 : 20 + wayToCup(ground, end.wet ? ball.x : end.x, end.wet ? ball.y : end.y) + (end.wet ? WET : 0)
    if (plan.best === null || worth < plan.best.worth) plan.best = { worth, turn, power }
  }
  if (step < plan.at - AIM_STEPS) return { x: 0, y: 0, held: false, pressed: false }
  if (!plan.aim) {
    plan.tries = 0
    plan.aim = [
      plan.best.turn + shake(random) * byStrength(strength, 0.55, 0.01),
      Math.max(NOTHING + 0.02, Math.min(1, plan.best.power * (1 + shake(random) * byStrength(strength, 0.7, 0.03)))),
    ]
  }
  const pull = plan.aim[1] * Math.min(1, (AIM_STEPS - (plan.at - step)) / (AIM_STEPS * 0.7))
  const whole = value => Math.round(value * 100) / 100 // A phone doesn't say it any finer.
  return { x: whole(-Math.cos(plan.aim[0]) * pull), y: whole(-Math.sin(plan.aim[0]) * pull), held: true, pressed: step >= plan.at }
}
