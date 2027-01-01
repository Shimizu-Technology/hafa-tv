import { bodyGame } from '../../body/body.mjs'
import { begin, isDone, play, result, show } from './run.mjs'
import { RUN_MS } from './tuning.mjs'

// All play modes use the same participant slots. The camera device owns neither one.
export function participants(options) {
  return options.people === 'two' ? 2 : 1
}

const game = bodyGame({
  sit: false, seconds: RUN_MS / 1000, unit: ['point', 'points'], begin, play, show, isDone, result,
  lastRound: () => false,
  line(results) {
    const { runners } = results.at(-1)
    return runners.some(runner => runner.delivered) ? 'Lantern delivered!' : 'Lantern out!'
  },
  tv(state) { return { pace: state.options.pace, fixed: state.options.course === 'fixed' } },
})

export const { body, actions, deadline, act, seat, skip, tv, phone, finished, world, step, scene, frame, over } = game

export function start(context) {
  const opening = game.start(context)
  const seed = context.kept?.seed ?? Math.floor(context.random() * 2 ** 32)
  const people = participants(context.options)
  return { ...opening, state: { ...opening.state, people, options: { ...opening.state.options, seed } }, keep: { seed } }
}

export function advance(state, context) {
  const next = game.advance(state, context)
  // A session can retry until the room is done. Keep a bounded recent history and the best result.
  if (next.state.results.length > 8) {
    const results = next.state.results
    const best = results.slice(0, -7).reduce((a, b) => a.score >= b.score ? a : b)
    return { ...next, state: { ...next.state, results: [best, ...results.slice(-7)] } }
  }
  return next
}
