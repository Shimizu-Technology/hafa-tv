import { INTENT } from '../../camera/intent.mjs'
import { bodyGame, readMore, STOPS } from '../../body/body.mjs'
import { upNow } from '../../turns.mjs'
import { distanceAt } from './course.mjs'
import { FAR_MS, levelOf } from './levels.mjs'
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

// The level that's on, or the next one while nobody runs. Null on the course for measuring.
const levelNow = state => (isFixed(state) ? null : ['play', 'rest'].includes(state.step) && state.options.run ? state.options.run.level : state.ahead ?? 1)
// How far they've been on it in this game. `far` is from the results that are gone.
const farthest = state => Math.max(state.far?.level === levelNow(state) ? state.far.metres : 0, ...state.results.filter(({ level = null }) => level === levelNow(state))
  .flatMap(({ runners }) => runners.filter(one => !one.interrupted).map(one => one.distance)))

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
    const { runners, level, next } = results.at(-1)
    const isHome = runners.some(runner => runner.delivered)
    const line = isHome ? (level ? `Level ${level} done!` : 'Lantern delivered!')
      : runners.some(runner => runner.almost) ? 'So close! Step, jump and duck to light the tower.'
        : runners.some(runner => runner.unseen) ? 'So close! The camera lost you at the very end.' : 'Lantern out!'
    return next ? `${line} Next: level ${next}${next === level ? ' again' : ''}.` : line
  },
  pill: state => (levelNow(state) ? `Level ${levelNow(state)}` : null),
  tv(state) {
    const number = levelNow(state), level = number && levelOf(number), isGentle = state.options.pace === 'easy'
    const pace = !level || isGentle ? state.options.pace : level.fast ? 'fast' : 'standard'
    return {
      pace, bestDistance: farthest(state), courseLength: Math.round(distanceAt(RUN_MS, pace)),
      levelBest: Math.max(number ? state.best ?? 0 : 0, ...state.results.filter(one => (one.level ?? null) === number).flatMap(round => round.runners.map(runner => runner.score))),
      level: number, levelNext: isFixed(state) ? null : state.ahead ?? null, news: isGentle ? null : level?.news ?? null,
      calm: isGentle || Boolean(level) && !level.storm, sight: isGentle ? FAR_MS : level?.sight ?? FAR_MS,
    }
  },
})

export const { body, actions, deadline, tv, finished, world, scene, over } = game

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

// ---- The levels

const HOUSE = 'house' // Whoever plays where nobody said who.
const LOSSES = [3, 5] // After so many on one level it gets a little kinder, and once more.
const MOST_BESTS = 20
const own = (progress, who, options) => progress[who]?.[options.pace === 'easy' ? 'easy' : 'standard'] ?? { level: 1, lost: [1, 0], best: [] }

// How far somebody is. Gentle counts apart, so a child there is never on the level of whoever plays Regular.
export const reached = (one, options) => own({ one }, 'one', options).level

const isFixed = ({ options }) => options.level === 'fixed'
const whoOf = (ids, progress) => [...new Set(ids.length > 0 ? ids.map(id => (Object.hasOwn(progress, id) ? id : HOUSE)) : [HOUSE])]
// Two play the level of the one who's less far, unless somebody chose one. Then it goes on from there for everybody.
const levelFor = ({ from, options }, who, progress) => Math.min(...who.map(one => from[one] ?? from.all ?? own(progress, one, options).level))
const upcoming = state => (state.turns ? upNow(state.turns) : [])

function begun(state, progress) {
  const who = whoOf(state.up, progress), level = levelFor(state, who, progress)
  const lost = Math.max(...who.map(one => { const [at, times] = own(progress, one, state.options).lost; return at === level ? times : 0 }))
  const best = Math.max(0, ...who.map(one => own(progress, one, state.options).best[level - 1] ?? 0))
  return { ...state, best, options: { ...state.options, run: { level, kind: LOSSES.filter(n => lost >= n).length } } }
}

// A run is over. One of two at home is enough for both, and who was lost to the camera hasn't lost.
function counted(state, progress) {
  const { run, pace } = state.options, { level } = run, result = state.results.at(-1)
  const who = whoOf(state.up, progress), isHome = result.runners.some(one => one.delivered)
  const isLost = !isHome && result.runners.some(one => !one.left && !one.unseen)
  const changes = {}, from = { ...state.from }
  for (const one of who) {
    const before = own(progress, one, state.options), best = [...before.best]
    const score = Math.max(0, ...result.runners.filter(({ seat }) => who.length === 1 || whoOf([state.up[seat]], progress)[0] === one).map(({ score }) => score))
    if (level <= MOST_BESTS) {
      while (best.length < level) best.push(0)
      best[level - 1] = Math.max(best[level - 1], score)
    }
    const times = before.lost[0] === level ? before.lost[1] : 0
    const lost = isHome ? [level, 0] : isLost ? [level, Math.min(times + 1, 99)] : before.lost
    changes[one] = { ...progress[one], [pace === 'easy' ? 'easy' : 'standard']: { level: isHome ? Math.max(before.level, level + 1) : before.level, lost, best } }
    if (isHome && (from[one] ?? from.all)) from[one] = level + 1
  }
  return { changes, state: { ...state, from, results: [...state.results.slice(0, -1), { ...result, level }] } }
}

// What the game itself does comes first. Here it hears which level that is, and what comes next.
function withLevels(before, next, { progress }) {
  if (next.refuse || isFixed(next.state)) return next
  let { state } = next, changes = null
  if (before.step === 'play' && state.results.length > before.results.length) ({ state, changes } = counted(state, progress))
  const now = { ...progress, ...changes }
  if (before.step !== 'play' && state.step === 'play') state = begun(state, now)
  // `next` is for who has just run, and `ahead` for who comes now: with turns that's somebody else.
  const mine = levelFor(state, whoOf(state.up, now), now)
  state = { ...state, ahead: levelFor(state, whoOf(upcoming(state), now), now) }
  if (changes) state = { ...state, results: [...state.results.slice(0, -1), { ...state.results.at(-1), next: mine }] }
  return { ...next, state, ...(changes ? { progress: changes } : {}) }
}

export function start(context) {
  const { state } = game.start(context), chosen = Number(/^level-(\d+)$/.exec(context.options.level)?.[1] ?? 0)
  // `from`: where somebody chose to begin, and how far each of them has come from there.
  return withLevels(state, { state: { ...state, from: chosen ? { all: chosen } : {} } }, context)
}

export const act = (state, context) => withLevels(state, game.act(state, context), context)
export const skip = (state, context) => withLevels(state, game.skip(state, context), context)
export const seat = (state, context) => withLevels(state, game.seat(state, context), context)

export function advance(state, context) {
  const next = withLevels(state, game.advance(state, context), context)
  // A session can retry until the room is done. Keep a bounded recent history and the best result.
  if (next.state.results.length > 8) {
    const results = next.state.results
    const best = results.slice(0, -7).reduce((a, b) => a.score >= b.score ? a : b)
    return { ...next, state: { ...next.state, far: { level: levelNow(next.state), metres: farthest(next.state) }, results: [best, ...results.slice(-7)] } }
  }
  return next
}
