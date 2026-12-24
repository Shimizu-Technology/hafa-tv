// How people play Coconut Catch, for the harness in games/try and for rules.test.mjs. No tests in here.

import { BOUNCE, KINDS, tv } from './rules.mjs'

const REACH = 432
const FULL_SLIDE = 0.8
const HANG = 13

// How far off their thumb is, in the picture's pixels, how far ahead they look, and how long until the next look, in steps.
const SKILL = {
  good: { off: 22, ahead: 60, look: 10 },
  normal: { off: 40, ahead: 48, look: 16 },
  wanders: { off: 40, ahead: 48, look: 16 },
  slow: { off: 46, ahead: 40, look: 24 },
  little: { off: 74, ahead: 40, look: 26 },
}

function things(frame, fall) {
  const list = []
  for (let i = 0; i < frame[2].length; i += 4) {
    const [kind, x, way, age] = frame[2].slice(i, i + 4)
    const left = (way === 0 ? fall + HANG : BOUNCE - 3) - age
    if (left > -2) list.push({ kind, at: x + way * Math.max(0, left), left })
  }
  return list
}

export default {
  length: [150, 195],
  slide: true, // The pad gives the place across it.

  // To the coconut that's worth the run and that nobody else is already under. A pale basket (2 or 16) catches nothing. A look, a moment to react, a move.
  steer({ frame, state, id, me }) {
    const baskets = frame[1]
    const mine = state.baskets.findIndex(basket => basket.id === id)
    const now = frame[0][2]
    const x = baskets[mine * 3]
    const { off, ahead, look } = SKILL[me.typeName] ?? SKILL.normal
    if (me.decideAt === undefined || now >= me.decideAt || now < me.lastSeen) {
      const all = things(frame, tv(state, { seats: [] }).fall)
      const worth = thing => {
        if (thing.kind === KINDS.giant) return 1000 // Everybody goes for it.
        const far = Math.abs(thing.at - x)
        if (thing.kind === KINDS.crab || thing.left > ahead || far / 14 > thing.left + 6) return -1
        const others = state.baskets.filter((_, i) => i !== mine && !(baskets[i * 3 + 1] & 18) && Math.abs(baskets[i * 3] - thing.at) < Math.min(far, 60)).length
        return (thing.kind === KINDS.golden ? 900 : 500) - far - others * 260 - thing.left * 3
      }
      const best = all.map(thing => ({ thing, good: worth(thing) })).filter(({ good }) => good > 0).sort((a, b) => b.good - a.good)[0]
      let goal = best ? best.thing.at + (me.pick(201) - 100) / 100 * off : me.goal ?? x
      // Out from under a crab, when they see it in time.
      const crab = all.find(thing => thing.kind === KINDS.crab && thing.left < 26 && Math.abs(thing.at - goal) < 66)
      if (crab && me.knows()) goal = crab.at + (goal >= crab.at ? 1 : -1) * 84
      // It takes a moment before the thumb follows the eye.
      me.next = { goal, from: now + 6 + me.pick(6) }
      me.decideAt = now + look + me.pick(look)
    }
    me.lastSeen = now
    if (me.next && now >= me.next.from) me.goal = me.next.goal
    const goal = me.goal ?? x
    return { x: Math.max(-1, Math.min(1, (goal - 480) / REACH * FULL_SLIDE)), y: 0, down: false }
  },
}
