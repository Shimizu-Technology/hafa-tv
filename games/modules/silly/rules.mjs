import { bodyGame } from '../../body/body.mjs'
import { shuffle } from '../../packs.mjs'

export const TRICK_MS = 10_000
export const TRICKS = Object.freeze(['costume', 'stretch', 'waves', 'light', 'echo', 'sea', 'twins', 'parrot'])
const [COSTUME, STRETCH, WAVES, LIGHT, ECHO, SEA, TWINS, PARROT] = TRICKS.map((_, i) => i)
const GIGGLES = [3, 2, 1, 1, 1, 1, 1, 3]
const handTrack = () => ({ base: null, recent: [], calm: null, anchor: null, held: 0, moved: false })
const fresh = () => ({ seen: -Infinity, movedAt: -Infinity, changedAt: -Infinity, clapAt: -Infinity, high: false, clap: false,
  raised: false, charge: 0, costume: 0, parrot: 0, hands: [handTrack(), handTrack()], active: false })

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

function followHand(hand, wrist, shoulder, torso, at, dt) {
  if (!wrist || !shoulder) {
    Object.assign(hand, handTrack())
    return { lift: 0, sweep: false, held: 0 }
  }
  const local = [wrist[0] - shoulder[0], wrist[1] - shoulder[1]]
  hand.base ??= local
  const use = Math.max(2.1, torso * 0.15)
  const lift = Math.max(0, hand.base[1] - local[1])
  while (hand.recent.length && at - hand.recent[0].at > 420) hand.recent.shift()
  const sweep = hand.recent.some(sample => distance(local, sample.local) >= use)
  hand.recent.push({ at, local })
  // A new wrist position stays for a beat. A little tremble doesn't disturb a perched bird.
  const blend = Math.min(1, dt / 115)
  hand.calm = hand.calm ? local.map((n, i) => hand.calm[i] + (n - hand.calm[i]) * blend) : local
  if (!hand.anchor || distance(hand.calm, hand.anchor) > Math.max(2.8, torso * 0.13)) {
    hand.anchor = hand.calm
    hand.held = 0
  } else hand.held += dt
  hand.moved ||= distance(hand.calm, hand.base) >= use
  // The first resting height is personal. Only follow it down so a slow lift doesn't have to race a baseline.
  if (local[1] > hand.base[1] + 1.5) hand.base = local
  return { lift, sweep, held: hand.held }
}

function begin({ people, random }) {
  return { order: shuffle(TRICKS.map((_, i) => i), random), people, step: 0, track: Array.from({ length: people }, fresh),
    each: [0, 0], payAt: 500 }
}

function play(round, places, { at }) {
  const index = Math.min(TRICKS.length - 1, Math.floor(at / TRICK_MS))
  const trick = round.order[index]
  if (index !== round.step) {
    round.step = index
    round.track = Array.from({ length: round.people }, fresh)
    round.payAt = at + 500
  }
  const pay = at >= round.payAt
  if (pay) round.payAt = at + 500
  places.forEach((place, i) => {
    const one = round.track[i]
    if (!place.here || !place.joints || place.seenAt < index * TRICK_MS) {
      one.active = false
      one.parrot = 0
      one.hands = [handTrack(), handTrack()]
      return
    }
    if (place.seenAt > one.seen) {
      const dt = Math.min(200, place.seenAt - one.seen)
      one.seen = place.seenAt
      const [head, a, b, leftElbow, rightElbow, left, right, hipA, hipB] = place.joints
      const torso = a && b && hipA && hipB ? (distance(a, hipA) + distance(b, hipB)) / 2 : 16
      const arms = [left, right]
      const bend = [leftElbow, rightElbow]
      const hands = [a, b].map((shoulder, n) => followHand(one.hands[n], arms[n], shoulder, torso, place.seenAt, dt))
      const lift = Math.max(hands[0].lift, hands[1].lift)
      const sweep = hands.some(hand => hand.sweep)
      const rise = Math.max(place.left, place.right)
      const raised = lift >= Math.max(2.5, torso * 0.16) || rise > 58
      const close = left && right && distance(left, right) < Math.max(8, torso * 0.5)
      // A gentle clap at chest height works too. With one arm, a lift or a small sweep changes the hat.
      const clap = Boolean(close && ((head && left[1] < head[1] && right[1] < head[1]) || sweep))
      const handMoves = hands.filter(hand => hand.sweep || hand.lift >= Math.max(2.5, torso * 0.16))
      const high = handMoves.length === 1
      const newClap = clap && !one.clap && place.seenAt - one.clapAt >= 335
      const newWave = high && !one.high && place.seenAt - one.changedAt >= 500
      if (trick === COSTUME && (newClap || newWave)) {
        one.costume = (one.costume + 1) % 6
        one.changedAt = place.seenAt
        if (newClap) one.clapAt = place.seenAt
      }
      one.clap = clap
      one.high = high
      if (raised !== one.raised) one.movedAt = place.seenAt
      one.raised = raised
      one.charge = trick === STRETCH ? Math.round(Math.max(rise, Math.min(100, lift * 6)) / 5) * 5
        : Math.max(place.moved, sweep ? 25 : 0)
      one.parrot = 0
      if (trick === PARROT) {
        arms.forEach((wrist, n) => {
          if (!wrist || head && wrist[1] < head[1] + 3 || hands[n].held < 280) return
          if (bend[n] && distance(wrist, bend[n]) < 2) return
          if (!one.parrot || one.hands[n].moved) one.parrot = n + 1
        })
      }
      const wave = place.moved >= 7 || sweep
      const rising = raised && place.seenAt - one.movedAt < 720
      one.active = [
        place.seenAt - one.changedAt < 650, rising, place.moved >= 9 || sweep, wave, wave,
        rising || wave, wave, one.parrot > 0 && one.hands[one.parrot - 1].moved,
      ][trick]
    }
    if (pay && one.active) round.each[i] += GIGGLES[trick]
  })
}

const score = each => each[0] + each[1]
const show = ({ order, step, each, track }) => [step, order[step], score(each),
  track.map(({ costume, charge, parrot }) => [costume, charge, parrot])]

const game = bodyGame({
  sit: true, seconds: TRICKS.length * TRICK_MS / 1000, unit: ['giggle', 'giggles'],
  begin, play, show,
  result: ({ each }) => ({ score: score(each), each }),
  line: results => results.at(-1)?.score ? 'What a show!' : 'Thanks for joining in!',
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = game
