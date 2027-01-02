// The rules every game for somebody in front of the TV shares: a phone or iPad under the TV is the camera, and a game
// writes only its own round. games/modules/README.md, "Body games", says how. games/samples/reach/ is one to copy.
//
// ready (what it is) -> camera (who's the camera?) -> meet (find your place) -> play (3-2-1 and the round) -> rest -> play
//   -> ... six rounds at the most. A thumb, in a game that has one, goes from `camera` straight to `play`.
// The house's own camera (`house`: ../house-camera.mjs) turns itself on while `ready` still shows what the game is, and
// then it's `meet`. While there is one, no player's device can be the camera, and a thumb can take the game from it.
//
// WHO PLAYS. As soon as a `person` is in (module-game.mjs), everybody who's in gets their turns (`turns`: ../turns.mjs), a
// result of their own and a place. The option `people` then says whether they stand side by side. Whoever is next comes
// through `meet`, so nobody begins where the one before them stood. Without a person it's whoever stands there.
//
// `meet`, `play` and `rest` are live rounds, so the outline always moves with whoever stands there. None may last over
// 150 s, so each of them ends itself. A camera that goes away never ends one through `seat`: the world sees it.

import { BACK_AGAIN, FAR, FEET, HEAD, LEFT_HAND, MIDDLE, OUT_MS, RIGHT_HAND, SLOW, STOPS, canPlay, follow, newCrowd, placeOf, steps, takeMiddles } from './people.mjs'
import { HOUSE } from '../house-camera.mjs'
import { STEP_MS } from '../live/world.mjs'
import { isLastOf, isNobodys, lateTurns, newTurns, nextAfter, placesOf, roundsFor, tookTurn, upNow, whose, withOne, withThumb, without } from '../turns.mjs'

export * from './people.mjs'

// The same row in every game for one or two, word for word: modules.mjs checks it. Put it first in `options`.
export const PEOPLE_ROW = Object.freeze({
  key: 'people',
  label: 'Who plays',
  value: 'one',
  values: Object.freeze([
    Object.freeze({ value: 'one', label: 'One at a time' }),
    Object.freeze({ value: 'two', label: 'Two side by side' }),
  ]),
})

export const ROUNDS = 6
const COUNT_STEPS = 3 * 30 // 3, 2, 1
const READY_MS = 6_000
const CAMERA_MS = 180_000
const SOON_MS = 90_000 // A camera that's getting ready keeps the others out for this long.
const CAMERA_BREATH_MS = 10_000
const THUMB_BREATH_MS = 4_000

const MEET_MOST = steps(120_000)
const PLAY_MOST = steps(145_000)
const REST_MOST = steps(45_000)
const GONE_MS = 25_000 // Nobody there for so long, in one go.
const GONE = steps(GONE_MS)
const SILENT_MS = 3_000 // In the last rest: no word from the camera for so long, and it isn't on any more.
const OUT = steps(OUT_MS)
const BACK = steps(700)
const GLIMPSE = steps(300) // Seen again for so long, and those 25 s start over.
const NICER = [FAR, MIDDLE, FEET, HEAD]
const ASK_MOST = steps(6_000) // What only makes it nicer is asked for this long, and then it's good enough.
const SECOND = steps(8_000) // The first of two waits this long for the other one.
const HELLO_STEPS = 45
const MIDDLE_MOST = steps(5_000) // The 3-2-1 waits this long for somebody who isn't in the middle.
const ARMS_UP = 75
const ARMS_STEPS = 30
export const MOST_SECONDS = 90

const isHere = ({ seats, house }, id) => (house && house.id === id ? !house.away : seats.some(seat => seat.id === id && !seat.away))
const isHouse = (house, id) => Boolean(house) && house.id === id
const isPlayer = ({ remote }) => !remote
const slotOf = (seats, id) => seats.find(seat => seat.id === id)?.colorSlot
const clean = value => JSON.parse(JSON.stringify(value))

// Returns everything a rules.mjs must export. The game's own part:
//
//   sit       true when somebody on a chair can play. The same as "body": { "sit" } in game.json.
//   seated    optional state predicate for games whose seated calibration depends on a setting
//   seconds   how long a round is, 30 to 90
//   unit      ['bubble', 'bubbles'], what the score counts
//   thumb     true when it can be played with a thumb too
//   begin({ people, little, options, random })           -> the round, which `play` may change. `people` is 1 or 2
//   play(round, places, { at, left, random })            30 times a second while somebody is there. ms since the start, ms left
//   show(round)                                          -> the numbers the TV's panel gets, lists in lists
//   isDone(round)                                        optional: true ends the round before its time
//   lastRound(state)                                     optional: a game with a scorecard spanning rounds ends when it's full
//   continuous                                           optional: keep playing across round boundaries, without a rest
//   waitForBody(round, places, at, wallAt)              optional: 0 to run, -1 to wait, 1–3 for a resume count
//   settling(round)                                      optional: an action already made plays out through camera gaps
//   result(round)                                        -> { score, each: [a, b], ... } plain data for `line` and the TV
//   line(results)                                        -> one friendly, true line about the last one of them
//   tv(state)                                            optional: more for the TV's view, such as an option
//   pill(state)                                          optional: what the small sign says in a round and its rest, or null
export function bodyGame({ sit, seated = () => true, seconds, unit, thumb = false, begin, play, show, isDone = () => false, lastRound = state => state.round >= ROUNDS, settling = () => false, waitForBody = null, continuous = false, result, line, retry = null, pill = null, tv: own = () => ({}) }) {
  const canSit = state => sit && Boolean(seated(state))
  if (typeof sit !== 'boolean' || !(seconds >= 30 && seconds <= MOST_SECONDS)) throw new TypeError(`a body game needs sit and 30 to ${MOST_SECONDS} seconds`)
  const PLAY_STEPS = seconds * 30

  // ---------------------------------------------------------------- the room's part

  const actions = {
    camera: { from: 'any', fields: { on: { words: ['soon', 'yes', 'no'] } } },
    ...(thumb ? { thumb: { from: 'any', fields: {} } } : {}),
    again: { from: 'any', fields: {} },
  }

  const start = ({ seats, options, now, first = false }) => ({
    state: {
      step: 'ready',
      first, // Somebody has to read what it is, so a camera that's quicker waits for that.
      options: { ...options },
      people: options.people === 'two' ? 2 : 1,
      turns: !continuous && seats.some(({ person }) => person) ? newTurns(seats.filter(isPlayer).map(({ id }) => id), options.people === 'two' ? 2 : 1) : null,
      up: [], // Who plays this round, and in its rest who just has.
      camera: null, // Whose device is the camera.
      on: false, // Its first picture has come. Until then the TV says that it's getting ready.
      off: false, // There was one, and it's gone.
      closed: false, // Said in the middle of a round: the world hears it, and ends with what they have.
      turning: false, // To another lens. A few seconds without a word.
      thumb: null, // Who plays with a thumb.
      little: false,
      slot: seats.find(isPlayer)?.colorSlot ?? 0,
      slots: null, // The colours of a round and its rest, whoever comes or goes meanwhile.
      middles: null, // Only sitting: where each of them sat at the last hello.
      meets: 0,
      round: 0,
      results: [], // { by, camera, ...what the game's `result` said }
      shown: false, // `rest` has a round to talk about: a skipped one has nothing to say.
      breathAt: 0,
      breathMs: 0,
      dueAt: now + READY_MS,
    },
  })

  const deadline = state => state.dueAt

  // Whoever has the phone gives the first colour. The second is somebody else's in the room, or one that looks different.
  function slotsNow(state, seats) {
    const [one, two] = upIn(state).map(id => slotOf(seats, id) ?? state.slot)
    if (one !== undefined) return [one, two ?? (one + 4) % 8]
    const first = slotOf(seats, state.camera ?? state.thumb) ?? state.slot
    return [first, seats.find(seat => isPlayer(seat) && seat.colorSlot !== first)?.colorSlot ?? (first + 4) % 8]
  }

  const upIn = state => (!state.turns ? [] : ['play', 'rest'].includes(state.step) ? state.up : upNow(state.turns))
  const isLast = state => (continuous && Boolean(state.stopping)) || (state.turns ? isLastOf(state.turns, state.round, ROUNDS) : lastRound(state))
  const toCamera = (state, now, off = false) => ({ ...state, step: 'camera', camera: null, on: false, off, closed: false, turning: false, thumb: null, dueAt: now + CAMERA_MS })
  const toMeet = (state, meets = 1) => ({ ...state, ...sideBySide(state), step: 'meet', on: true, off: false, thumb: null, middles: null, meets, dueAt: null })
  const sideBySide = ({ turns, people }) => (turns ? { turns: { ...turns, sides: people } } : {}) // Again, after a thumb.
  const toEnd = state => ({ ...state, step: 'over', dueAt: null })
  // The only way into a round, so the game stops at its round limit.
  const toPlay = (state, seats, took) => (isLast(state) ? toEnd(state) : {
    ...state, step: 'play', round: state.round + 1, ...whoPlays(state, seats, took), shown: false, dueAt: null,
    ...(continuous ? { continued: state.step === 'play' } : {}),
  })
  function whoPlays(state, seats, took) {
    const { turns, thumb } = state
    const now = !turns ? { up: [] } : thumb === null ? { up: upNow(turns) } : withThumb(turns, seats, thumb, took)
    const one = thumb === null || !turns ? null : seats.find(({ id }) => id === now.up[0])
    return { ...now, ...(one ? { little: one.little } : {}), slots: slotsNow({ ...state, step: 'play', ...now }, seats) }
  }
  // The next round. Somebody else comes to the camera first and finds their place.
  const toNext = (state, seats) => (state.turns && state.camera !== null && !isLast(state) && upNow(state.turns).join() !== state.up.join()
    ? toMeet(state) : toPlay(state, seats))
  const toRest = (state, now, breathMs = (state.camera ? retry?.cameraMs : retry?.thumbMs) ?? (state.camera ? CAMERA_BREATH_MS : THUMB_BREATH_MS)) => ({ ...state, step: 'rest', breathAt: now + breathMs, breathMs, dueAt: null })
  // After the last round nobody needs a camera any more, so the rest just goes on without one.
  const withoutCamera = (state, now) => toRest({ ...state, camera: null, on: false }, now, Math.max(1_000, state.breathAt - now))
  // In a rest its phone went to sleep or lost the Wi-Fi. It may come back, and nobody has to wait for it.
  const isLost = (state, room) => state.step === 'rest' && state.camera !== null && !isHere(room, state.camera)
  const hasPlayer = (state, room) => isHere(room, state.camera) || isHere(room, state.thumb)
  // What it is has been seen. The house's camera may be on by now, or on its way.
  const pastReady = (state, now) => (state.camera === null ? toCamera(state, now)
    : state.on ? toMeet(state) : { ...state, step: 'camera', dueAt: now + SOON_MS })

  const hadTurn = ({ turns, up }) => (turns ? { turns: tookTurn(turns, up) } : {})

  function advance(state, { seats, now, outcome, house = null }) {
    const room = { seats, house }
    const to = next => ({ state: next, window: true })
    if (state.step === 'ready') return to(pastReady(state, now))
    // Somebody began to set up a camera and never got there: everybody can choose again.
    if (state.step === 'camera') return to(state.camera === null ? toEnd(state) : toCamera(state, now, true))
    // A camera that isn't there any more, or says nothing, and nobody just walked out of its picture.
    const gone = state.camera !== null && (outcome.quiet || state.closed || !isHere(room, state.camera))
    if (state.step === 'meet') {
      if (gone) return to(toCamera(state, now, true))
      if (outcome.why === 'done') return to(toPlay({ ...state, middles: outcome.middles }, seats))
      return to(state.meets < 2 ? toMeet(state, state.meets + 1) : toEnd(state))
    }
    if (state.step === 'play') {
      // From "go" on what they have counts. A round that never got there is none of the six, and there's nothing to say.
      const next = outcome.result === null ? { ...state, round: state.round - 1 }
        : { ...state, shown: true, ...hadTurn(state), results: [...state.results, { ...outcome.result, by: state.thumb ?? state.camera, camera: state.camera !== null, ...(state.turns ? { who: state.up } : {}) }] }
      if (gone) Object.assign(next, { camera: null, on: false, closed: false })
      if (gone && !isLast(next)) return to(toCamera(next, now, true))
      if (continuous && !isLast(next)) return to(outcome.why === 'lost' ? toMeet(next) : toPlay(next, seats))
      return to(toRest({ ...next, thumb: isHere(room, state.thumb) ? state.thumb : null }, now))
    }
    if (gone && !isLast(state)) return to(toCamera(state, now, true))
    if (outcome.why === 'gone') return to(withoutCamera(state, now))
    return to(outcome.why === 'again' ? toNext(state, seats) : toEnd(state))
  }

  // A player's own device that becomes the camera lies under the TV, and isn't somebody who's waiting for a turn.
  const notCamera = (state, { id, person }) => (state.turns && !person ? { ...state, turns: without(state.turns, id) } : state)

  function act(before, { seats, player, action, now, house = null }) {
    const state = action.type === 'camera' && action.on !== 'no' ? notCamera(before, player) : before
    const room = { seats, house }
    const isChoosing = state.step === 'ready' || state.step === 'camera'
    if (action.type === 'camera') {
      const mine = state.camera === player.id
      if (action.on === 'no') {
        // Refused and not just ignored: what's taken once, the room answers from memory, also when it would work later.
        if (!mine && !isLost(state, room)) return state.step === 'rest' ? { refuse: 'not-now' } : { state }
        if (state.step === 'rest' && isLast(state)) return { state: withoutCamera(state, now), window: true }
        if (state.step === 'play') return { state: { ...state, closed: true } } // Only the world knows what they have.
        // Always a new window: within one, the room answers the same tap from memory, and the next "soon" would do nothing.
        return { state: toCamera(state, now, true), window: true }
      }
      if (state.camera !== null && !mine) return { refuse: 'already' }
      if (house && player.id !== house.id && !mine) return { refuse: 'already' } // Another one is added first. A player's that was on before it stays on.
      if (!isChoosing) return !mine ? { refuse: 'not-now' } : { state: state.turning === (action.on === 'soon') ? state : { ...state, turning: !state.turning } }
      if (mine && action.on === 'soon') return { state } // Said twice: its time doesn't start over.
      const next = { ...state, camera: player.id, slot: player.colorSlot ?? state.slot }
      if (state.step === 'ready' && isHouse(house, player.id) && (action.on === 'soon' || state.first)) {
        return { state: { ...next, on: action.on === 'yes', off: false, thumb: null } }
      }
      if (action.on === 'yes') return { state: toMeet(next), window: true }
      return { state: { ...next, step: 'camera', on: false, off: false, thumb: null, dueAt: now + SOON_MS }, window: state.step === 'ready' }
    }
    if (thumb && action.type === 'thumb') {
      const lost = isLost(state, room)
      const waits = isHouse(house, state.camera) && (isChoosing || state.step === 'meet') // The house's camera stands there for everybody.
      const isNext = state.step === 'rest' && (state.camera === null || lost) && !isLast(state) && now >= state.breathAt
      if (!isChoosing && !isNext && !waits) return { refuse: 'not-now' }
      if (state.camera !== null && state.camera !== player.id && !lost && !waits) return { refuse: 'already' } // Somebody is just setting it up.
      return { state: toPlay({ ...state, camera: null, on: false, off: false, thumb: player.id, little: player.little, slot: player.colorSlot ?? state.slot }, seats, true), window: true }
    }
    if (action.type === 'again') {
      const isReady = state.step === 'rest' && !isLast(state) && now >= state.breathAt && hasPlayer(state, room)
      return isReady ? { state: toNext(state, seats), window: true } : { refuse: 'not-now' }
    }
    return { refuse: 'unknown' }
  }

  function seat(before, { seats, player, change, now }) {
    let state = before
    if (state.turns && isPlayer(player) && player.id !== HOUSE) {
      if (change === 'joined') state = { ...state, turns: withOne(state.turns, player.id) }
      if (change === 'left' || change === 'removed') state = { ...state, turns: without(state.turns, player.id) }
    } else if (change === 'joined' && player.person && !continuous) { // No turns yet.
      // The first who says that they're in, while whoever stood there plays. That round stays theirs.
      const turns = lateTurns(seats, player, state.camera, state.people)
      state = { ...state, turns, up: turns.order.filter(id => id === state.thumb) }
    }
    if (!['left', 'removed', 'away'].includes(change)) return { state }
    // The house's camera is only called away when its page had time to come back. So that's as good as gone.
    const isGone = change !== 'away' || player.id === HOUSE
    if (state.step === 'ready' && state.camera === player.id) return { state: { ...state, camera: null, on: false } }
    // It says nothing more, so nobody waits for its next word.
    if (state.step === 'meet' && state.camera === player.id && isGone && change !== 'left') return { state: toCamera(state, now, true), window: true }
    if (state.step === 'camera' && state.camera === player.id) return { state: toCamera(state, now, true), window: true }
    if (state.step === 'rest' && isLast(state) && state.camera === player.id) return { state: withoutCamera(state, now), window: true }
    // Whoever is still here gets the buttons at once.
    if (state.step === 'rest' && state.camera === player.id && change !== 'away') return { state: toCamera(state, now, true), window: true }
    if (state.step === 'rest' && state.thumb === player.id && change !== 'away') return { state: { ...state, thumb: null } }
    if (state.step === 'play' && state.camera === player.id && isGone) return { state: { ...state, closed: true } }
    return { state } // In a live round the world sees who's gone.
  }

  function skip(state, { seats, by, now, house = null }) {
    // The first screen goes by with OK on the remote. A phone has its buttons there.
    if (state.step === 'ready') return by === 'crown' ? { refuse: 'not-now' } : { state: pastReady(state, now), window: true }
    if (state.step === 'meet') return { state: toPlay(state, seats), window: true }
    if (state.step === 'play') {
      if (continuous) return state.stopping ? { refuse: 'not-now' } : { state: { ...state, stopping: true }, window: false }
      return { state: toRest({ ...state, ...hadTurn(state) }, now), window: true }
    }
    // With nobody to play, the phones have their buttons.
    if (state.step === 'rest' && (isLast(state) || hasPlayer(state, { seats, house }))) return { state: toNext(state, seats), window: true }
    return { refuse: 'not-now' }
  }

  const bestOf = results => (results.length === 0 ? null : Math.max(...results.map(({ score }) => score)))
  const counted = n => `${n} ${n === 1 ? unit[0] : unit[1]}`

  // What each of them reached in their best turn. In a game where two do it together that's what the two of them did.
  function withPlaces({ results }, seats, best) {
    const mine = id => results.filter(one => whose(one).includes(id))
      .map(({ who = [], each, score }) => (who.length > 1 && Number.isInteger(each?.[who.indexOf(id)]) ? each[who.indexOf(id)] : score))
    const reached = Object.fromEntries(seats.filter(isPlayer).map(({ id }) => [id, mine(id)]).filter(([, all]) => all.length > 0).map(([id, all]) => [id, Math.max(...all)]))
    const places = placesOf(reached)
    const top = Math.max(places[0]?.score ?? -1, bestOf(results.filter(one => isNobodys(seats, one))) ?? -1)
    return {
      moment: {
        title: `Best: ${counted(top < 0 ? best : top)}!`,
        text: results.length === 1 ? 'One round together' : `${results.length} rounds together`,
        ids: places.filter(({ place, score }) => place === 1 && score === top).map(({ id }) => id),
      },
      standings: [
        ...places.map(one => ({ ...one, note: counted(one.score) })),
        ...seats.filter(seat => isPlayer(seat) && !Object.hasOwn(reached, seat.id)).map(({ id }) => ({ id, place: null, note: 'No turn this time' })),
      ],
    }
  }

  function finished(state, { seats, early }) {
    if (state.step !== 'over' && !(early && state.results.length > 0)) return null
    const { results } = state
    const best = bestOf(results)
    if (state.turns && best !== null) return withPlaces(state, seats, best)
    const camera = results.findLast(one => one.camera)?.by
    const note = ({ id }) => {
      const mine = results.filter(one => one.by === id && !one.camera)
      if (mine.length > 0) return `Best: ${counted(bestOf(mine))}`
      return id === camera ? 'Was the camera' : results.length > 0 ? 'Played or cheered' : 'Ready for next time'
    }
    return {
      moment: best === null
        ? { title: 'See you next time!', text: 'Nobody played this time', ids: [] }
        : { title: `Best: ${counted(best)}!`, text: results.length === 1 ? 'One round together' : `${results.length} rounds together`, ids: [] },
      standings: seats.filter(isPlayer).map(player => ({ id: player.id, place: null, note: note(player) })),
    }
  }

  // What the TV and the phones both know.
  function common(state, seats, house) {
    const last = state.shown ? state.results.at(-1) : null
    return {
      slot: slotOf(seats, state.camera ?? state.thumb) ?? state.slot,
      // Who plays with a thumb. The phone may be somebody else's.
      actorId: state.thumb !== null && upIn(state).length > 0 ? upIn(state)[0] : seats.some(seat => seat.id === state.thumb && isPlayer(seat)) ? state.thumb : null,
      round: state.round,
      score: last?.score ?? null,
      best: bestOf(state.results),
      line: last ? line(state.results) : null,
      last: isLast(state),
      off: state.off,
      lost: isLost(state, { seats, house }),
      house: house && { rev: house.rev, name: house.name, doing: house.doing, ...(house.isNew ? { isNew: true } : {}) },
      unit,
      pill: ['play', 'rest'].includes(state.step) ? pill?.(state) ?? (retry ? `Run ${state.round}` : `Round ${state.round} of ${Math.max(state.round, state.turns ? roundsFor(state.turns, ROUNDS) : ROUNDS)}`) : '',
      ...turnsView(state),
    }
  }
  // `up` is who plays now, and in a rest who just has. `next` comes after them, and is nobody when it's the same again.
  function turnsView(state) {
    if (!state.turns) return {}
    const up = upIn(state)
    if (continuous && state.stopping) return { up, next: [] }
    const after = state.step === 'rest' ? state.turns : tookTurn(state.turns, up)
    return { up, next: nextAfter(after, up, state.round + (['play', 'rest'].includes(state.step) ? 0 : 1), ROUNDS) }
  }
  const peopleOf = state => (state.thumb !== null ? 1 : state.turns ? Math.max(1, upIn(state).length) : state.people)

  // For the line at the top: `doing` in game.json has one of its own for a thumb, and for two who play together.
  function phaseOf(state) {
    if (state.step === 'play' && state.thumb !== null) return { phase: 'thumb-play' }
    return ['meet', 'play'].includes(state.step) && peopleOf(state) === 2 ? { phase: `${state.step}-two` } : {}
  }

  function tv(state, { seats, house = null }) {
    const isRound = state.slots !== null && ['play', 'rest'].includes(state.step)
    return {
      ...own(state),
      step: state.step,
      ...phaseOf(state),
      ...common(state, seats, house),
      slots: isRound ? state.slots : slotsNow(state, seats),
      who: seats.filter(isPlayer).map(({ id, colorSlot }) => ({ id, slot: colorSlot })),
      result: state.shown ? state.results.at(-1) : null,
      camera: state.camera !== null && state.on, // The small sign that it's on.
      soon: state.camera !== null && !state.on,
      turning: state.turning,
      byThumb: state.thumb !== null,
      people: peopleOf(state),
      sit: canSit(state),
      thumb,
      breath: steps(state.breathMs),
    }
  }

  // For the camera page (games/camera/) too: `body` is what it goes by. Its `step` is never 'ready', because the buttons
  // are there from the first moment.
  function phone(state, { seats, player, now, house = null }) {
    const isChoosing = state.step === 'ready' || state.step === 'camera'
    const role = state.camera === player.id ? 'camera' : state.thumb === player.id ? 'thumb' : isChoosing ? null : 'watch'
    const step = isChoosing ? 'camera' : state.step
    return {
      step,
      body: { step, role, people: peopleOf(state), sit: canSit(state), ...(retry ? { retry } : {}) },
      ...common(state, seats, house),
      thumb,
      camera: state.camera !== null && state.on,
      cameraId: seats.some(({ id }) => id === state.camera) ? state.camera : null,
      waitMs: state.step === 'rest' ? Math.max(0, state.breathAt - now) : 0,
    }
  }

  // ---------------------------------------------------------------- the live rounds

  function world(state, { seats, random }) {
    if (!['meet', 'play', 'rest'].includes(state.step)) return null
    const who = state.camera ?? state.thumb
    const by = state.camera === null ? 'thumb' : 'camera'
    const count = peopleOf(state)
    const base = { kind: state.step, who, step: 0, crowd: newCrowd({ by, count, sit: canSit(state), middles: state.middles }), end: null }
    if (state.step === 'meet') return { ...base, part: 0, inPart: 0, first: 0, asked: Array(count).fill(0), middles: null }
    if (state.step === 'rest') return { ...base, hold: 0, breath: steps(state.breathMs), last: isLast(state), neutral: Array(count).fill(!retry?.neutral) }
    const little = by === 'thumb' ? state.little : seats.some(({ id, little }) => little && (!state.turns || state.up.includes(id)))
    const countIn = retry && state.round > 1 ? steps(retry.countdownMs) : COUNT_STEPS
    return {
      ...base, countIn, waitSteps: 0,
      ...(waitForBody ? { hardStepLimit: steps(300_000) } : {}),
      clock: continuous && state.continued ? 0 : -countIn, // Stands still while nobody's there.
      waited: 0,
      still: false,
      away: 0,
      wentAt: continuous && state.continued ? 0 : null, // "Go", on the world's own clock, which never stands still.
      begun: false, // Somebody was seen in a picture from after "go". Without that a round counts for nothing.
      round: begin({ people: count, little, options: state.options, random }),
    }
  }

  // `room` is this game's state in the room as it is now: a camera that says it's off can't tell the world itself.
  function step(world, inputs, random, room = null) {
    world.step += 1
    if (world.kind === 'play' && continuous && room?.stopping && !settling(world.round)) { world.end = 'stopped'; return world }
    if (world.kind === 'play' && room?.closed && !settling(world.round)) { world.end = 'closed'; return world }
    follow(world.crowd, inputs[world.who], world.step * STEP_MS, world.kind !== 'play' || world.clock < 0)
    if (world.kind === 'meet') meetStep(world)
    if (world.kind === 'play') playStep(world, random)
    if (world.kind === 'rest') restStep(world)
    return world
  }

  function meetStep(world) {
    const { crowd } = world
    if (world.step >= MEET_MOST) { world.end = 'late'; return }
    if (crowd.quietMs >= GONE_MS) { world.end = 'gone'; return }
    if (world.part === 0) {
      // Feet that stay behind a table are no reason to stand there for ever: after 6 s it goes on with whoever is seen.
      if (!crowd.word) { world.inPart = 0; return }
      const fine = crowd.people.filter((person, i) => {
        if (NICER.includes(person.sign)) world.asked[i] += 1
        return canPlay(person) && (!NICER.includes(person.sign) || world.asked[i] > ASK_MOST)
      }).length
      // Whoever came alone plays alone, but not before the other one had time to come too.
      world.first = fine > 0 ? world.first + 1 : 0
      world.inPart = fine === crowd.count || world.first > SECOND ? world.inPart + 1 : 0
      if (world.inPart >= BACK) Object.assign(world, { part: 1, inPart: 0 })
      return
    }
    if (crowd.out >= OUT) { Object.assign(world, { part: 0, inPart: 0, first: 0 }); return }
    world.inPart += 1
    if (world.inPart >= HELLO_STEPS) Object.assign(world, { end: 'done', middles: takeMiddles(crowd) })
  }

  function playStep(world, random) {
    const { crowd } = world
    if (world.step - world.waitSteps >= PLAY_MOST || world.step >= world.hardStepLimit) {
      world.end = 'time'
      return
    }
    if (world.wentAt !== null) world.begun ||= crowd.people.some(person => canPlay(person) && world.step * STEP_MS - person.late >= world.wentAt)
    const at = (world.clock + 1) * STEP_MS
    let places
    if (waitForBody) {
      places = crowd.people.map(person => placeOf(crowd, person, at))
      world.waitCount = waitForBody(world.round, places, at, world.step * STEP_MS)
      world.still = world.waitCount !== 0
      if (world.still) { world.waitSteps += 1; return }
    } else {
      if (crowd.out > 0) world.away += 1
      if (world.still) {
        if (world.away >= GONE) { world.end = 'lost'; return }
        if (crowd.inPlace >= GLIMPSE) world.away = 0
        if (crowd.inPlace < BACK) return
        world.still = false
      } else if (crowd.out >= OUT && !settling(world.round)) {
        world.still = true
        return
      }
      if (crowd.out === 0) world.away = 0
    }
    if (world.clock === -world.countIn && world.waited < MIDDLE_MOST && crowd.people.some(person => person.sign === MIDDLE)) { world.waited += 1; return }
    world.clock += 1
    if (world.clock === 0) world.wentAt = world.step * STEP_MS
    if (world.clock <= 0) return
    play(world.round, places ?? crowd.people.map(person => placeOf(crowd, person, at)), { at, wallAt: world.step * STEP_MS, left: (PLAY_STEPS - world.clock) * STEP_MS, random })
    if (world.clock >= PLAY_STEPS || isDone(world.round)) world.end = 'done'
  }

  function restStep(world) {
    const { crowd } = world
    if (crowd.by === 'camera' && crowd.quietMs >= (world.last ? SILENT_MS : GONE_MS)) { world.end = 'gone'; return }
    const up = crowd.people.some((person, i) => {
      if (!(retry ? canPlay(person) : person.here)) return false
      const { joints, left, right } = person
      if (retry?.neutral && !(joints?.[LEFT_HAND] && joints?.[RIGHT_HAND])) return false
      if (left < 60 && right < 60) world.neutral[i] = true
      return world.neutral[i] && left >= ARMS_UP && right >= ARMS_UP
    })
    const ready = retry ? world.step + steps(retry.holdMs) > world.breath : world.step > world.breath
    world.hold = up && !world.last && ready ? world.hold + 1 : 0
    if (world.hold >= (retry ? steps(retry.holdMs) : ARMS_STEPS)) world.end = 'again'
    else if (world.step >= (world.last ? world.breath : REST_MOST)) world.end = 'enough'
  }

  function over(world) {
    if (world.end === null) return null
    const { crowd } = world
    const quiet = crowd.by === 'camera' && crowd.quietMs >= OUT_MS
    if (world.kind === 'meet') return { why: world.end, quiet, middles: world.middles }
    return world.kind === 'play' ? { why: world.end, quiet, result: world.begun ? clean(result(world.round)) : null } : { why: world.end, quiet }
  }

  // [kind, head, a list for each place, mirror, what the game shows]
  //   kind 1, meet: head is [0 looking for the place or 1 hello, steps in it]
  //   kind 2, play: [clock, 0 or the sign while it stands still (6: somebody's back, and it's about to go on), steps of a round]
  //   kind 3, rest: [steps, steps with both arms up, steps to breathe]
  //     and last in each head: 1 when the line to the camera isn't good
  //   a place: [1 when seen, calm sign, side, crouch, jumps so far, moved, ...size: 3 numbers, none before anybody was seen]
  //   mirror: [the picture's width in % of its height, 13 joints of A, 13 of B] as the TV shows them, or [] without a word
  // The TV's panel makes it all into what `draw` gets: games/body/screen.js.
  function frame(world) {
    const { crowd } = world
    const places = crowd.people.map(person => [
      person.here ? 1 : 0, person.says, person.side, person.crouch, person.jumps % 100, person.moved,
      ...(person.size ?? []).map(n => Math.round(n * 100) / 100),
    ])
    const mirror = crowd.by === 'camera' && crowd.word
      ? [crowd.wide, ...crowd.people.map(({ here, joints }) => (here && joints ? joints.flatMap(at => at ?? [-1, -1]) : []))] : []
    const rest = [places, mirror]
    const shaky = crowd.shaky > 0 ? 1 : 0
    if (world.kind === 'meet') return [1, [world.part, world.inPart, shaky], ...rest, []]
    if (world.kind === 'rest') return [3, [world.step, world.hold, Math.max(0, world.breath - world.step), shaky], ...rest, []]
    // It stands still and there's no word just now: until that's long enough to say so, it's the line all the same.
    const why = crowd.people.map(({ sign }) => sign).find(sign => STOPS.includes(sign)) ?? SLOW
    const head = [world.clock, world.still ? (crowd.out === 0 ? BACK_AGAIN : why) : 0, PLAY_STEPS, shaky]
    if (world.waitCount) head.push(world.waitCount)
    return [2, head, ...rest, show(world.round)]
  }

  const scene = () => ({}) // Every frame has everything.

  return { body: { sit, thumb }, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over }
}
