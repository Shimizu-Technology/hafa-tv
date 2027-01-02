// A game whose levels go on from one evening to the next: whose level is on, what a round changes, and what comes after it. Lantern Run and Shape Up
// have it. What's kept and by whom is in module-game.mjs (`progress`), and the choice on the screens is a row with `"reached": true`.
//
//   const { start, act, skip, seat, advance } = withLevels(game, { losses, isDone, isLost, isFree, extra, before })
//
//   game      what bodyGame made: its state has `options`, `up`, `turns`, `step` and `results`
//   losses    [3, 5]: after so many lost rounds on one level it gets a little kinder, and once more
//   isDone(result)                          it's done, for everybody who played
//   isLost(result, places)                  whoever stood in these places has really lost it, and wasn't just lost to the camera
//   isFree(state)                           optional: a round that counts nothing
//   extra(was, { level, result, places })   optional: more numbers to keep for one of them
//   before(level, all)                      optional: more for the state when a round begins, from what each of them has
//
// The rules then find `options.run`, { level, kind }, while somebody plays and in the rest after it, `ahead`, the level of who comes next, and in the
// last result its `level` and `next`. Nothing takes a level away from anybody.
import { upNow } from './turns.mjs'

const HOUSE = 'house' // Whoever plays where nobody said who.
// Gentle counts apart, so a child there is never on the level of whoever plays Regular.
const paceOf = ({ pace }) => (pace === 'easy' ? 'easy' : 'standard')
const own = (progress, who, options) => progress[who]?.[paceOf(options)] ?? { level: 1, lost: [1, 0] }

// How far somebody is: every game with levels exports this.
export const reached = (one, options) => own({ one }, 'one', options).level

const whoOf = (ids, progress) => [...new Set(ids.length > 0 ? ids.map(id => (Object.hasOwn(progress, id) ? id : HOUSE)) : [HOUSE])]
// Two play the level of the one who's less far, unless somebody chose one. Then it goes on from there for everybody.
const levelFor = ({ from, options }, who, progress) => Math.min(...who.map(one => from[one] ?? from.all ?? own(progress, one, options).level))
const upcoming = state => (state.turns ? upNow(state.turns) : [])

export function withLevels(game, { losses, isDone, isLost, isFree = () => false, extra = () => ({}), before: more = () => ({}) }) {
  function begun(state, progress) {
    const who = whoOf(state.up, progress), level = levelFor(state, who, progress), all = who.map(one => own(progress, one, state.options))
    const lost = Math.max(...all.map(({ lost: [at, times] }) => (at === level ? times : 0)))
    return { ...state, ...more(level, all), options: { ...state.options, run: { level, kind: losses.filter(n => lost >= n).length } } }
  }

  // A round is over. One of two who has done it is enough for both.
  function counted(state, progress) {
    const { level } = state.options.run, result = state.results.at(-1), done = isDone(result)
    const who = whoOf(state.up, progress), changes = {}, from = { ...state.from }
    for (const one of who) {
      const was = own(progress, one, state.options), times = was.lost[0] === level ? was.lost[1] : 0
      const places = [0, 1].filter(place => who.length === 1 || whoOf([state.up[place]], progress)[0] === one)
      const lost = done ? [level, 0] : isLost(result, places) ? [level, Math.min(times + 1, 99)] : was.lost
      changes[one] = { ...progress[one], [paceOf(state.options)]: { level: done ? Math.max(was.level, level + 1) : was.level, lost, ...extra(was, { level, result, places }) } }
      if (done && (from[one] ?? from.all)) from[one] = level + 1
    }
    return { changes, state: { ...state, from, results: [...state.results.slice(0, -1), { ...result, level }] } }
  }

  // What the game itself does comes first. Here it hears which level that is, and what comes next.
  function heard(was, next, { progress }) {
    if (next.refuse || isFree(next.state)) return next
    let { state } = next, changes = null
    if (was.step === 'play' && state.results.length > was.results.length) ({ state, changes } = counted(state, progress))
    const now = { ...progress, ...changes }
    if (was.step !== 'play' && state.step === 'play') state = begun(state, now)
    // `next` is for who has just played, and `ahead` for who comes now: with turns that's somebody else.
    const mine = levelFor(state, whoOf(state.up, now), now)
    state = { ...state, ahead: levelFor(state, whoOf(upcoming(state), now), now) }
    if (changes) state = { ...state, results: [...state.results.slice(0, -1), { ...state.results.at(-1), next: mine }] }
    return { ...next, state, ...(changes ? { progress: changes } : {}) }
  }

  return {
    start(context) {
      const { state } = game.start(context), chosen = Number(/^level-(\d+)$/.exec(context.options.level)?.[1] ?? 0)
      // `from`: where somebody chose to begin, and how far each of them has come from there.
      return heard(state, { state: { ...state, from: chosen ? { all: chosen } : {} } }, context)
    },
    ...Object.fromEntries(['act', 'skip', 'seat', 'advance'].map(name => [name, (state, context) => heard(state, game[name](state, context), context)])),
  }
}

// The level that's on, or the next one while nobody plays.
export const levelNow = state => (['play', 'rest'].includes(state.step) && state.options.run ? state.options.run.level : state.ahead ?? 1)
