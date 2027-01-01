// A whole run through the game's own rules (run.mjs), played by a careful runner, as the list of frames the TV would get. For the studio only.
import { STEP_MS } from '../../../live/world.mjs'
import { begin, isDone, play, result, show } from '../run.mjs'
import { MOVE, RUN_MS } from '../tuning.mjs'

const { open, jump, duck } = MOVE
// `flare`: raises both arms at the arch. `miss`: row ids that are run into. `until`: when the last lamp goes out.
export function record({ people = 1, flare = false, miss = [], pace = 'standard', lanes: wish = [[303, 1]] } = {}) {
  const round = begin({ people, options: { pace, course: 'fixed', seed: 1 } }), frames = [], codes = []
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
      if (flare && at >= 36_160 && at < 36_800) { place.left = place.right = 96; if (!bot.hands) { bot.hands = true; sent(5) } }
      place.side = [-60, 0, 60][bot.lane]
      return place
    })
    play(round, places, { at })
    frames.push(show(round))
    if (isDone(round)) break
  }
  return { tick: STEP_MS, frames, codes, end: (frames.length - 1) * STEP_MS, result: result(round) }
}
