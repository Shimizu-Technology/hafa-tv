import { INTENT } from '../../camera/intent.mjs'
import { bodyGame, readMore, STOPS } from '../../body/body.mjs'
import { distanceAt } from './course.mjs'
import { begin, cueMotion, isDone, play, result, show, waitForRunner } from './run.mjs'
import { INTENT_REPEAT_MS, LATE_STEP_MS, MAX_AGE_MS, RETRY, RUN_MS, SWIPE_DISTANCE, THUMB_DUCK_MS, THUMB_FLARE_MS, THUMB_THRESHOLD } from './tuning.mjs'

export { demo } from './pilot.mjs'

// With a video on the TV, people see each moment later than the TV's own picture would show it, and move that much later.
// So the run is judged that much later too: what they do now meets what they see now. Everything that's still ahead of
// them is sent as early as ever (show in run.mjs).
function playLate(round, places, time) {
  const goal = round.lateGoal ?? 0
  // In small steps: a moment of the run is never judged twice, and none is left out.
  round.late = round.late === undefined ? goal : round.late + Math.max(-LATE_STEP_MS, Math.min(LATE_STEP_MS, goal - round.late))
  if (time.at >= RUN_MS) round.late = 0
  const { late } = round
  if (late === 0) return play(round, places, time)
  play(round, places.map(place => place && { ...place, seenAt: place.seenAt - late }), { ...time, at: Math.max(round.at, time.at - late) })
}

export function late(world, ms, isBlind) {
  if (world.kind === 'play') Object.assign(world.round, { lateGoal: ms, isBlind })
}

// All play modes use the same participant slots. The camera device owns neither one.
export function participants(options) {
  return options.people === 'two' ? 2 : 1
}

function farthest(state) {
  const distances = state.results.flatMap(round => round.runners.filter(one => !one.interrupted).map(one => one.distance))
  return Math.max(state.bestDistance ?? 0, ...distances)
}

const game = bodyGame({
  sit: true, seated: state => state.options.pace === 'easy', seconds: RUN_MS / 1000, unit: ['point', 'points'], thumb: true, retry: RETRY, begin,
  play(round, places, time) {
    const input = round.thumb
    if (input) {
      const [place] = places
      Object.assign(place, {
        thumb: true, jumped: place.jumped && input.y >= -THUMB_THRESHOLD / 100,
        left: input.y <= -THUMB_THRESHOLD / 100 ? 100 : 0, right: input.y <= -THUMB_THRESHOLD / 100 ? 100 : 0,
      })
    }
    playLate(round, places, time)
  },
  show, isDone, result, waitForBody: waitForRunner,
  lastRound: () => false,
  line(results) {
    const { runners } = results.at(-1)
    return runners.some(runner => runner.delivered) ? 'Lantern delivered!'
      : runners.some(runner => runner.almost) ? 'So close! Step, jump and duck to light the tower.'
        : runners.some(runner => runner.unseen) ? 'So close! The camera lost you at the very end.' : 'Lantern out!'
  },
  tv(state) {
    return { pace: state.options.pace, fixed: state.options.course === 'fixed', bestDistance: farthest(state), eveningBest: Math.max(0, ...state.results.flatMap(round => round.runners.map(runner => runner.score))), courseLength: Math.round(distanceAt(RUN_MS, state.options.pace)) }
  },
})

export const { body, actions, deadline, seat, tv, finished, world, scene, over } = game

export function phone(state, context) {
  const view = game.phone(state, context)
  if (view.body.role === 'camera') view.body.intent = true
  if (view.body.role === 'thumb') view.controls = { distance: SWIPE_DISTANCE, duck: THUMB_DUCK_MS, flare: THUMB_FLARE_MS }
  return view
}

export function frame(world) {
  const numbers = game.frame(world)
  if (world.kind !== 'play') return numbers

  const lantern = numbers[4]
  // Two courses use the frame budget. A solo frame has room for the camera outline.
  if (lantern[2].length === 2) numbers[3] = []
  return numbers
}

export function step(world, inputs, random, state) {
  if (world.kind === 'play' && world.crowd.by === 'thumb') world.round.thumb = inputs[world.who] ?? null
  return game.step(world, inputs, random, state)
}

// Send the immediate TV cue and give the next simulation tick the same gesture.
// Never preview a benched or unseen body.
export function intent(world, id, input, now) {
  if (world.kind !== 'play' || world.who !== id || world.clock < 0 || world.still || world.end !== null) return null
  if (world.crowd.by === 'thumb') {
    const last = world.lastThumb ?? { x: 0, y: 0, button: 0 }
    const x = input.x ?? 0, y = input.y ?? 0
    const pressed = input.button > Math.max(last.button, input.beforePause ?? 0)
    world.lastThumb = { x, y, button: input.button }
    const code = y < -THUMB_THRESHOLD && last.y >= -THUMB_THRESHOLD ? INTENT.arms
      : pressed && y >= -THUMB_THRESHOLD ? INTENT.jump
      : y > THUMB_THRESHOLD && last.y <= THUMB_THRESHOLD ? INTENT.duck
      : x !== last.x ? (x < last.x ? INTENT.left : INTENT.right) : INTENT.none
    cueMotion(world.round, 0, code)
    return world.round.runners[0].endedAt === null ? [code, 0] : null
  }
  const more = readMore(input.more)
  if (!more || more.age > MAX_AGE_MS) return null
  world.previews ??= [{ at: -Infinity, code: 0 }, { at: -Infinity, code: 0 }]
  return [input.x, input.y].map((code, i) => {
    const runner = world.round.runners[i]
    if (!runner || world.round.started && !runner.active || runner.endedAt !== null || STOPS.includes(more.both[i].sign) ||
        !Number.isInteger(code) || code < INTENT.left || code > INTENT.arms) return INTENT.none
    const last = world.previews[i]
    if (last.code === code && now - last.at < INTENT_REPEAT_MS) return INTENT.none
    Object.assign(last, { at: now, code })
    cueMotion(world.round, i, code)
    return code
  })
}

export function start(context) {
  const opening = game.start(context)
  const seed = context.kept?.seed ?? Math.floor(context.random() * 2 ** 32)
  const nextRun = context.kept?.nextRun ?? 0
  const people = participants(context.options)
  return { ...opening, state: { ...opening.state, people, eveningSeed: seed, nextRun,
    options: { ...opening.state.options, seed } }, keep: { seed, nextRun } }
}

function enterPlay(state, next) {
  if (state.step === 'play' || next.state?.step !== 'play' || state.options.course === 'fixed') return next
  const eveningSeed = state.eveningSeed ?? state.options.seed
  const nextRun = state.nextRun ?? 0
  return {
    ...next,
    state: { ...next.state, eveningSeed, nextRun: nextRun + 1, options: { ...next.state.options, seed: eveningSeed + nextRun } },
    keep: { seed: eveningSeed, nextRun: nextRun + 1 },
  }
}

export const act = (state, context) => enterPlay(state, game.act(state, context))
export const skip = (state, context) => enterPlay(state, game.skip(state, context))

export function advance(state, context) {
  const next = enterPlay(state, game.advance(state, context))
  // A session can retry until the room is done. Keep a bounded recent history and the best result.
  if (next.state.results.length > 8) {
    const results = next.state.results
    const best = results.slice(0, -7).reduce((a, b) => a.score >= b.score ? a : b)
    return { ...next, state: { ...next.state, bestDistance: farthest(next.state), results: [best, ...results.slice(-7)] } }
  }
  return next
}
