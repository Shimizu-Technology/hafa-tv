// Star Reach: a star hangs in the sky, and whoever touches it with a hand gets it. The smallest body game there is, to copy
// from: games/body/body.mjs does everything but the round itself.

import { LEFT_HAND, RIGHT_HAND, bodyGame } from '../../body/body.mjs'

const NEAR = 70 // So near counts, in pixels of the stage.
const SPOTS = { 1: [330, 480, 630], 2: [130, 270, 410, 550, 690, 830] } // Within everybody's reach.
const newStar = (round, random) => {
  const spots = SPOTS[round.people].filter(x => x !== round.star?.x)
  return { x: spots[Math.floor(random() * spots.length)], y: 100 + Math.floor(random() * 120) }
}

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: 30,
  unit: ['star', 'stars'],
  thumb: true,

  begin({ people, random }) {
    const round = { people, star: null, each: [0, 0] }
    round.star = newStar(round, random)
    return round
  },
  play(round, places, { random }) {
    places.forEach((place, i) => {
      if (!place.here) return
      // A thumb has no hands: it steps to the side, as far as a body reaches.
      const hands = place.points ? [place.points[LEFT_HAND], place.points[RIGHT_HAND]].filter(Boolean) : [[480 + place.side * 1.6, round.star.y]]
      if (!hands.some(([x, y]) => Math.hypot(x - round.star.x, y - round.star.y) < NEAR)) return
      round.each[i] += 1
      round.star = newStar(round, random)
    })
  },
  show: ({ star, each }) => [star.x, star.y, ...each],
  result: ({ each: [a, b] }) => ({ score: a + b, each: [a, b] }),
  line: results => (results.at(-1).score > 9 ? 'What long arms!' : 'Nice reaching!'),
})
