// How people play Island Mini Golf, for the harness in games/try and for rules.test.mjs. No tests in here.
//
// They look for a putt as a person would: a few ways and strengths, the best of those, and a hand that shakes.

import { HOLES } from './holes.mjs'
import { NOTHING, groundOf, tryPutt, wayToCup } from './ground.mjs'

const FIELDS = 6
const PULL = 130 // Points on the phone for a full pull: phone.js has the same. In real pages the harness moves one by 72 at most.
const DEAD = 14 // This far is no putt yet, and full - nothing is on the rest of the way.
const pointsOf = power => DEAD + (power - NOTHING) / (1 - NOTHING) * (PULL - DEAD)
const REACH = NOTHING + (1 - NOTHING) * (72 - DEAD) / (PULL - DEAD)
// How many putts they think of, how far off they aim (in radians), how wrong the strength is, seconds to think.
const HANDS = {
  good: [160, 0.03, 0.06, 1], normal: [70, 0.11, 0.2, 1.4], slow: [50, 0.13, 0.22, 3], wanders: [50, 0.14, 0.25, 1.8], little: [22, 0.3, 0.45, 1.6],
}

export default {
  length: [45, 330],

  // `step` is only there in real pages, where a thumb is moved in points and lifted, which is the putt.
  steer({ frame, state, id, me, step }) {
    if (state.step !== 'play' || !frame) return null
    const [[now, phase], golfers] = frame
    const i = state.golfers.findIndex(golfer => golfer.id === id)
    if (i === -1 || golfers.length < i * FIELDS) return null
    const [x2, y2, doing] = golfers.slice(i * FIELDS)
    const [tries, off, wrong, think] = HANDS[me.typeName] ?? HANDS.normal
    if (doing !== 0 || phase !== 1) {
      me.plan = null
      return null
    }
    const ball = { x: x2 / 2, y: y2 / 2 }
    if (me.plan && me.plan.done && now < me.plan.done + 45) return null
    if (!me.plan || me.plan.done) {
      const ground = groundOf(HOLES.find(hole => hole.id === state.holes[state.at]))
      const number = () => me.pick(10_000) / 10_000
      const shake = () => number() + number() - 1
      const at = now + Math.round((think + number()) * 30)
      let best = null
      for (let n = 0; n < tries; n++) {
        const straight = Math.atan2(ground.hole.cup[1] - ball.y, ground.hole.cup[0] - ball.x)
        const turn = me.chance(0.4) ? straight + shake() * 0.35 : number() * Math.PI * 2
        const power = (0.2 + number() * 0.8) * (step === undefined ? 1 : REACH)
        const { ball: end } = tryPutt(ground, ball, turn, power, at)
        const worth = end.in ? 0 : 20 + wayToCup(ground, end.x, end.y) + (end.wet ? 260 : 0)
        if (!best || worth < best.worth) best = { worth, turn, power }
      }
      me.plan = { at, turn: best.turn + shake() * off, power: Math.max(NOTHING + 0.03, Math.min(1, best.power * (1 + shake() * wrong))), done: null }
    }
    const { at, turn, power } = me.plan
    if (now < at - 15) return null
    // The harness turns a wish into points as the shared pad does at Normal: this is that the other way round.
    const { pushOf, FEELS, NORMAL } = globalThis.HafaInput ?? {}
    const far = step === undefined ? 1 : pushOf(pointsOf(Math.min(power, REACH)), FEELS[NORMAL]) / power
    const thumb = { x: -Math.cos(turn) * power * far, y: -Math.sin(turn) * power * far }
    if (now < at) return { ...thumb, down: false }
    me.plan.done = now
    return step === undefined ? { ...thumb, down: true } : null
  },
}

// One made-up person, for a test without the harness.
export function person(random, typeName = 'normal') {
  return { typeName, chance: share => random() < share, pick: n => Math.floor(random() * n), knows: () => random() < 0.75 }
}
