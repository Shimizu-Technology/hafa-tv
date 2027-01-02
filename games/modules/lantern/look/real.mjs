// A whole run through the game's own rules (run.mjs), played by a careful runner, as the list of frames the TV would get. For the studio only.
import { STEP_MS } from '../../../live/world.mjs'
import { begin, isDone, play, result, show } from '../run.mjs'
import { MOVE, PACE, RUN_MS } from '../tuning.mjs'
import { createIntent } from '../../../camera/intent.mjs'
import { cueMotion } from '../run.mjs'
import { PROFILES, pilot } from '../bot.test.mjs'
import { distanceAt, randomFor } from '../course.mjs'

const { open, jump, duck } = MOVE
// `gone`: [seat, ms] when that runner walks out of the camera's view. `flare`: raises both arms at the arch; [0] when only the first one does. `wet`: seats that stay on the right when the water comes. `miss`: row ids that are run into. `until`: when the last lamp goes out.
export function record({ people = 1, flare = false, miss = [], pace = 'standard', lanes: wish = [[303, 1]], gone = null, wet = [] } = {}) {
  const round = begin({ people, options: { pace } }), frames = [], codes = []
  const bots = Array.from({ length: people }, (_, i) => ({ i, lane: 1, done: new Set(), crouch: 0, hands: false }))
  for (let at = 0; at <= RUN_MS + 1; at += STEP_MS) {
    const places = bots.map(bot => {
      const runner = round.runners[bot.i], row = runner.rows.find(one => one.at > at - 260), sent = code => codes.push([at, bot.i, code]), place = { here: true, seenAt: at, side: 0, crouch: 0, left: 0, right: 0, jumped: false }
      if (row) {
        const skip = miss.includes(row.id), before = runner.rows[runner.rows.indexOf(row) - 1]
        if (!bot.done.has(row.id) && at > Math.max(row.at - 620 - bot.i * 90, (before?.at ?? 0) + 170)) {
          bot.done.add(row.id)
          const fits = lane => Math.abs(lane - bot.lane) <= 1 && !(runner.route > 0 && lane !== runner.route - 1) && !(runner.route < 0 && lane === -runner.route - 1)
          const good = lane => row.lanes[lane] === open || (row.lanes[lane] !== MOVE.block && lane === bot.lane), list = [0, 1, 2].filter(fits), want = bot.i === 0 ? wish.find(one => one[0] === row.id)?.[1] : bot.i === 1 && row.id === 201 ? 1 : undefined
          const next = skip ? list.find(lane => !good(lane)) ?? bot.lane : list.includes(want) && good(want) ? want : list.includes(row.reward) && good(row.reward) ? row.reward : good(bot.lane) ? bot.lane : list.find(good) ?? bot.lane
          if (next !== bot.lane) sent(next < bot.lane ? 1 : 2)
          bot.lane = next
        }
        const move = row.lanes[bot.lane]
        if (!skip && move === jump && at >= row.at - 190 && at < row.at - 190 + STEP_MS) { place.jumped = true; sent(3) }
        if (!skip && move === duck && at >= row.at - 330 && at < row.at + 250) { place.crouch = 90; if (!bot.crouch) sent(4); bot.crouch = 1 } else bot.crouch = 0
      }
      if ((flare === true || flare && flare.includes(bot.i)) && at >= 36_160 && at < 36_800) { place.left = place.right = 96; if (!bot.hands) { bot.hands = true; sent(5) } }
      place.side = [-60, 0, 60][wet.includes(bot.i) && at > 35_900 && at < 38_300 ? 2 : bot.lane]
      return gone && gone[0] === bot.i && at >= gone[1] ? null : place
    })
    play(round, places, { at })
    frames.push(show(round))
    if (isDone(round)) break
  }
  return { pace, courseLength: Math.round(distanceAt(RUN_MS, pace)), tick: STEP_MS, frames, codes, end: (frames.length - 1) * STEP_MS, result: result(round) }
}

// The run of evidence/p30.1/lantern-run.mp4, picture by picture: the same bot, the same mistakes, the same gestures read by the same camera code (race() in replay.test.mjs).
// `centre`: from when to when it's led into the crate at the first fork. `level`: the course of that one.
export function judged({ people = 1, seed = 17, profile = 'ordinary', strategy = 'plan', pace = 'standard', level = null, centre = level ? null : [14600, 21650] } = {}) {
  const round = begin({ people, options: { pace, run: level && { level, kind: 0 } } }), rng = randomFor(seed + 100), frames = [], codes = []
  const bots = Array.from({ length: people }, (_, i) => pilot(PROFILES[i === 0 ? profile : 'good'], seed * 137 + i, strategy, Boolean(level))), last = Array(people).fill(null), rising = Array(people).fill(false), sees = Array.from({ length: people }, createIntent), seen = Array.from({ length: people }, createIntent)
  for (let tick = 0; tick <= 1800 && !isDone(round); tick++) {
    const at = tick * STEP_MS
    const places = round.runners.map((runner, i) => {
      if (tick % 2 !== 0) return last[i] && { ...last[i], jumped: false }
      const age = Math.round(115 + rng() * 40), seenAt = at - age
      const visible = runner.rows.filter(row => row.at - seenAt <= PACE[row.tier].lead + age && row.at >= seenAt - 120 && row.at - seenAt <= PACE[row.tier].lead + 750)
      let action = bots[i](visible, seenAt, runner.route)
      if (centre && seenAt > centre[0] && seenAt < centre[1]) action = { ...action, side: 0 }
      const jumped = !rising[i] && Boolean(action.jump); rising[i] = Boolean(action.jump)
      const flare = strategy === 'plan' && runner.sparks === 2 && runner.rows.some(row => row.archAt && seenAt >= row.archAt - 440 && seenAt <= row.archAt + 260)
      return last[i] = { here: true, seenAt, side: action.side * 100, crouch: action.duck * 100, left: flare ? 95 : 0, right: flare ? 95 : 0, jumped }
    })
    places.forEach((pose, i) => cueMotion(round, i, pose?.here ? sees[i]({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt) : sees[i](null, at)))
    play(round, places, { at })
    frames.push(show(round))
    codes.push([at, places.map((pose, i) => !pose?.here ? seen[i](null, at) : seen[i]({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt)), places[0]?.here ? Math.round(at - places[0].seenAt) : 0])
  }
  return { pace, courseLength: Math.round(distanceAt(RUN_MS, pace)), tick: STEP_MS, frames, codes, end: (frames.length - 1) * STEP_MS, result: result(round) }
}
