// Pier Run: somebody in front of the TV jumps, ducks and steps to the side, and a figure on a pier does the same. A phone
// or iPad under the TV is the camera and sends what it sees as a few numbers (`more`). Without one a thumb steers.
//
// ready (the three moves) -> camera (who's the camera?) -> meet (find your place, each move once) -> run (3-2-1 and 75 s)
//   -> rest -> run -> ... six runs at the most. A thumb goes from `camera` straight to `run`.
// With a `person` in (module-game.mjs) everybody gets their turns (../../turns.mjs), a best run and a place of their own.
// The next one goes through `meet` first.
// The house's own camera (`house`: ../../house-camera.mjs) turns itself on while `ready` still shows the moves, and then
// it's `meet`. While there is one, no player's device can be the camera, and a thumb can take the game from it.
//
// `meet`, `run` and `rest` are live rounds, so the figure always moves with whoever stands there. None may last over
// 150 s, so each of them ends itself. A camera that goes away never ends one through `seat`: the world sees it.
//
// Everything is late: a picture has to be taken, looked at and sent. So a move counts from when it was made (`age`), and
// an obstacle only becomes a hit when a picture from after its last chance has come and shows nobody who did it.
//
// Nothing ever goes through the figure: an obstacle is cleared, or it bumps them, or it goes away. It only bumps somebody
// who was seen not doing the move. When the pictures that would have shown it are missing, it goes away, and a move
// that's told late still counts then.

import { isLastOf, isNobodys, lateTurns, newTurns, nextAfter, placesOf, roundsFor, tookTurn, upNow, whose, withOne, withThumb, without } from '../../turns.mjs'

export const RUNS = 6
export const RUN_STEPS = 75 * 30
export const GOAL_STEP = 73 * 30 // The arch at the end. The last obstacle comes 2 s before it, at the latest.
const COUNT_STEPS = 3 * 30 // 3, 2, 1
const READY_MS = 6_000
const CAMERA_MS = 180_000
const SOON_MS = 90_000 // A camera that's getting ready keeps the others out for this long.
const CAMERA_BREATH_MS = 10_000
const THUMB_BREATH_MS = 4_000

const STEP_MS = 1000 / 30
const steps = ms => Math.round(ms / STEP_MS)
const MEET_MOST = steps(120_000)
const RUN_MOST = steps(140_000)
const REST_MOST = steps(45_000)
const GONE = steps(25_000) // Nobody there for so long, in one go.
const OUT_MS = 1_200 // Not seen, too near, too dark or not a word, for so long: everything stands still.
const OUT = steps(OUT_MS)
const BACK = steps(700)
const GLIMPSE = steps(300) // Seen again for so long, and those 25 s start over.
const GLANCE = steps(200) // Not seen for so long, and what is about to be there begins to go away.
const SILENT = steps(3_000) // In the last rest: no word from the camera for so long, and it isn't on any more.
const KEEPS_POSE = steps(400)
const ASK_MOST = steps(6_000) // What only makes it nicer is asked for this long, and then it's good enough.
const SAY = steps(500) // A sign stays for so long before the TV says it: a step to the side isn't "To the middle".
const SHAKY_MS = 200 // A camera speaks 30 times a second. Quiet for longer than this, and the line isn't good.
const SHAKY = steps(3_000) // How long that's remembered.

// The camera's signs: 0 good, 1 too near, 2 too far, 3 to the middle, 4 nobody seen, 5 too dark, 7 feet and 8 head not
// in the picture, 10 turned away or side on.
const SENT = [0, 1, 2, 3, 4, 5, 7, 8, 10]
const NOBODY = 4
const DARK = 5
const TURNED = 10 // Somebody is there, but how they stand can't be told. For the game that's nobody, with other words.
const BACK_AGAIN = 6 // On the TV only.
const EDGE = 12 // For the TV only: about to leave the picture at the side. The mirror's frame says so, and no words.
const SLOW = 9 // Not a word from the phone. Only made here: a camera that sees nobody does say so.
const STOPS = [1, NOBODY, DARK, SLOW, TURNED]
const BLIND = [NOBODY, DARK, TURNED] // Nobody can be told anything about how they stand.
const NICER = [2, 3, 7, 8]
const MIDDLE = 3
const OFF = 35 // Further from the middle than this, for as long as a sign has to stay, and the TV asks them back.
const WAITS_MOST = steps(5_000) // The 3-2-1 waits for them no longer than this.

// In sight for `sight` ms. From one to the next `first` ms at the beginning and `last` ms at the end.
export const SPEEDS = Object.freeze({
  easy: Object.freeze({ sight: 3_300, first: 6_500, last: 5_000 }),
  normal: Object.freeze({ sight: 2_600, first: 4_500, last: 3_000 }),
  fast: Object.freeze({ sight: 1_900, first: 2_600, last: 1_900 }),
})

export const LOG = 1 // Jump.
export const BRANCH = 2 // Duck.
export const BARREL = 3 // Step to the side it leaves free.
const KINDS = [LOG, BRANCH, BARREL]

// An obstacle's `state`.
export const COMING = 0
export const CLEARED = 1
export const HIT = 2
export const LET_GO = 3 // Nobody was seen in its moment, so it goes away.
export const COUNTED = 4 // Cleared, and nothing can change that any more.
export const CREDITED = 5 // Only in a frame: it was going away already, and then a picture came that showed the move.

// When a move counts, around the step the obstacle reaches the figure. A step is 33 ms, so nothing is measured finer.
export const JUMP_EARLY_MS = 600
export const EARLY_MS = 250
export const LATE_MS = 270
const NEWS_MS = 500 // How long after that a hit waits for a picture that's still on its way.
export const AIR_MS = 650 // One jump on the TV. A press in the air does nothing, and nobody ducks there.
// Everybody dips for 110 to 170 ms before they jump, and a camera calls that a duck. So a duck this short with a jump so
// soon after it is a part of the jump.
export const DIP_MS = 230
export const DIP_GAP_MS = 250
export const LEAVE_MS = 300 // Sooner than this before it's there an obstacle never begins to go away. The TV takes as long to show it.
// A jump may show in two pictures only, and a small one in one. So this long without a picture hides a move, and a single
// lost picture does when they stand differently after it. Pictures that only come seldom are no lost ones.
const HIDES_MS = 90
const SELDOM_MS = 160
const MOVED = 15
const MOST_AGE_MS = 250
// What a camera sends: sign, side, crouch, lean, one arm, the other arm, age, the picture's width in % of its height. Then
// maybe the outline: 13 joints as x and y in % of the picture, -1 and -1 for one that isn't seen. Anything else is as if
// nothing had come.
const POSE = [[0, TURNED], [-100, 100], [0, 100], [-100, 100], [0, 100], [0, 100], [0, 1000], [20, 400]]
const WIDE = POSE.length - 1
const JOINTS = 13
const THUMB_AGE_MS = 40
export const DUCK = 60
export const SIDE = 50
const ARMS_UP = 75
const ARMS_STEPS = 30
const RESUME_STEPS = 60 // After standing still nothing is nearer than 2 s.
const PRACTICE = 2 // The first ones bump like all the others, but they don't count. Four for a little thumb.

const FULL = 0.7 // Full speed on everybody's pad: games/live/phone.js.
const THUMB_DOWN = 0.42
const THUMB_UP = 0.28

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const isPlayer = ({ remote }) => !remote
const slotOf = (seats, id) => seats.find(seat => seat.id === id)?.colorSlot
const isHere = ({ seats, house }, id) => (house && house.id === id ? !house.away : seats.some(seat => seat.id === id && !seat.away))
const HOUSE = 'house' // The id of the house's camera, also when it's gone and `house` is null.
const isHouse = (house, id) => Boolean(house) && house.id === id

// ---------------------------------------------------------------- the room's part

export const actions = {
  camera: { from: 'any', fields: { on: { words: ['soon', 'yes', 'no'] } } },
  thumb: { from: 'any', fields: {} },
  again: { from: 'any', fields: {} },
}

export const start = ({ seats, options, now, first = false }) => ({
  state: {
    step: 'ready',
    first, // Somebody has to see the moves, so a camera that's quicker waits for that.
    moves: options.moves,
    speed: options.speed,
    camera: null, // Whose device is the camera.
    on: false, // Its first picture has come. Until then the TV says that it's getting ready.
    off: false, // There was one, and it's gone.
    closed: false, // The house's one, in the middle of a run: the world hears it, and ends with what they have.
    turning: false, // From the front camera to the back one, or the other way. A few seconds without a word.
    thumb: null, // Who steers with a thumb.
    little: false,
    turns: seats.some(({ person }) => person) ? newTurns(seats.filter(isPlayer).map(({ id }) => id), 1) : null,
    up: [], // Who runs, and in the rest who just has.
    slot: seats.find(isPlayer)?.colorSlot ?? 0,
    meets: 0,
    run: 0,
    runs: [], // { by, who, camera, cleared, of, hits, kinds: [done, came] for a log, a branch and a barrel }
    shown: false, // `rest` has a run to talk about: a skipped one has nothing to say.
    breathAt: 0,
    breathMs: 0, // How long that breath was from the start of this rest.
    dueAt: now + READY_MS,
  },
})

export const deadline = state => state.dueAt

const toCamera = (state, now, off = false) => ({ ...state, step: 'camera', camera: null, on: false, off, closed: false, turning: false, thumb: null, dueAt: now + CAMERA_MS })
const toMeet = (state, meets = 1) => ({ ...state, step: 'meet', on: true, off: false, thumb: null, meets, dueAt: null })
const toEnd = state => ({ ...state, step: 'over', dueAt: null })
const isLast = state => (state.turns ? isLastOf(state.turns, state.run, RUNS) : state.run >= RUNS)
// The only way into a run, so there's never one too many.
const toRun = (state, seats, took) => (isLast(state) ? toEnd(state) : { ...state, step: 'run', run: state.run + 1, ...runsNext(state, seats, took), shown: false, dueAt: null })
function runsNext({ turns, thumb, little }, seats, took) {
  if (!turns || thumb === null) return { up: turns ? upNow(turns) : [] }
  const now = withThumb(turns, seats, thumb, took)
  return { ...now, little: seats.find(({ id }) => id === now.up[0])?.little ?? little }
}
const hadTurn = ({ turns, up }) => (turns ? { turns: tookTurn(turns, up) } : {})
// Somebody else finds their place first.
const toNext = (state, seats) => (state.turns && state.camera !== null && !isLast(state) && upNow(state.turns).join() !== state.up.join() ? toMeet(state) : toRun(state, seats))
const toRest = (state, now, breathMs = state.camera ? CAMERA_BREATH_MS : THUMB_BREATH_MS) => ({ ...state, step: 'rest', breathAt: now + breathMs, breathMs, dueAt: null })
// After the last run nobody needs a camera any more, so the rest just goes on without one.
const withoutCamera = (state, now) => toRest({ ...state, camera: null, on: false }, now, Math.max(1_000, state.breathAt - now))
// In a rest its phone went to sleep or lost the Wi-Fi. It may come back, and nobody has to wait for it.
const isLost = (state, room) => state.step === 'rest' && state.camera !== null && !isHere(room, state.camera)
const hasRunner = (state, room) => isHere(room, state.camera) || isHere(room, state.thumb)
// The moves have been seen. The house's camera may be on by now, or on its way.
const pastReady = (state, now) => (state.camera === null ? toCamera(state, now)
  : state.on ? toMeet(state) : { ...state, step: 'camera', dueAt: now + SOON_MS })

export function advance(state, { seats, now, outcome, house = null }) {
  const room = { seats, house }
  if (state.step === 'ready') return { state: pastReady(state, now), window: true }
  // Somebody began to set up a camera and never got there: everybody can choose again.
  if (state.step === 'camera') return { state: state.camera === null ? toEnd(state) : toCamera(state, now, true), window: true }
  // A camera that isn't there any more, or says nothing, and nobody just walked out of its picture.
  const gone = state.camera !== null && (outcome.quiet || state.closed || !isHere(room, state.camera))
  if (state.step === 'meet') {
    if (gone) return { state: toCamera(state, now, true), window: true }
    if (outcome.why === 'done') return { state: toRun(state, seats), window: true }
    return { state: state.meets < 2 ? toMeet(state, state.meets + 1) : toEnd(state), window: true }
  }
  if (state.step === 'run') {
    const { cleared, of, hits, kinds } = outcome
    if (state.closed && of === 0) return { state: { ...toCamera(state, now, true), run: state.run - 1 }, window: true } // Nothing had come yet, so it's no run.
    const next = { ...state, shown: true, ...hadTurn(state), runs: [...state.runs, { by: state.thumb ?? state.camera, ...(state.turns ? { who: state.up } : {}), camera: state.camera !== null, cleared, of, hits, kinds }] }
    if (gone) Object.assign(next, { camera: null, on: false })
    if (gone && !isLast(state)) return { state: toCamera(next, now, true), window: true }
    return { state: toRest({ ...next, thumb: isHere(room, state.thumb) ? state.thumb : null }, now), window: true }
  }
  if (gone && !isLast(state)) return { state: toCamera(state, now, true), window: true }
  if (outcome.why === 'gone') return { state: withoutCamera(state, now), window: true }
  return { state: outcome.why === 'again' ? toNext(state, seats) : toEnd(state), window: true }
}

// A player's own device that becomes the camera lies under the TV, and isn't somebody who's waiting for a turn.
const notCamera = (state, { id, person }) => (state.turns && !person ? { ...state, turns: without(state.turns, id) } : state)

export function act(before, { seats, player, action, now, house = null }) {
  const state = action.type === 'camera' && action.on !== 'no' ? notCamera(before, player) : before
  const isChoosing = state.step === 'ready' || state.step === 'camera'
  const lost = isLost(state, { seats, house })
  if (action.type === 'camera') {
    const mine = state.camera === player.id
    if (action.on === 'no') {
      // Refused and not just ignored: what's taken once, the room answers from memory, also when it would work later.
      if (!mine && !lost) return state.step === 'rest' ? { refuse: 'not-now' } : { state }
      if (state.step === 'rest' && isLast(state)) return { state: withoutCamera(state, now), window: true }
      if (state.step === 'run' && player.id === HOUSE) return { state: { ...state, closed: true } } // Only the world knows what they have.
      // The run it cuts off doesn't count as one of the six.
      const run = state.step === 'run' ? state.run - 1 : state.run
      // Always a new window: within one, the room answers the same tap from memory, and the next "soon" would do nothing.
      return { state: { ...toCamera(state, now, true), run }, window: true }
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
  if (action.type === 'thumb') {
    const isNext = state.step === 'rest' && (state.camera === null || lost) && !isLast(state) && now >= state.breathAt
    const waits = isHouse(house, state.camera) && (isChoosing || state.step === 'meet') // The house's camera stands there for everybody.
    if (!isChoosing && !isNext && !waits) return { refuse: 'not-now' }
    if (state.camera !== null && state.camera !== player.id && !lost && !waits) return { refuse: 'already' } // Somebody is just setting it up.
    return { state: toRun({ ...state, camera: null, on: false, off: false, thumb: player.id, little: player.little, slot: player.colorSlot ?? state.slot }, seats, true), window: true }
  }
  if (action.type === 'again') {
    const isReady = state.step === 'rest' && !isLast(state) && now >= state.breathAt && hasRunner(state, { seats, house })
    return isReady ? { state: toNext(state, seats), window: true } : { refuse: 'not-now' }
  }
  return { refuse: 'unknown' }
}

export function seat(before, { seats, player, change, now }) {
  let state = before
  if (state.turns && isPlayer(player) && player.id !== HOUSE) {
    if (change === 'joined') state = { ...state, turns: withOne(state.turns, player.id) }
    if (change === 'left' || change === 'removed') state = { ...state, turns: without(state.turns, player.id) }
  } else if (change === 'joined' && player.person) {
    const turns = lateTurns(seats, player, state.camera, 1)
    state = { ...state, turns, up: turns.order.filter(id => id === state.thumb) } // Whoever runs right now goes on.
  }
  if (!['left', 'removed', 'away'].includes(change)) return { state }
  if (state.step === 'ready' && state.camera === player.id) return { state: { ...state, camera: null, on: false } }
  // The house's one is only called away when its page had time to come back. It says nothing more, so nobody waits.
  if (state.step === 'meet' && state.camera === HOUSE && player.id === HOUSE) return { state: toCamera(state, now, true), window: true }
  if (state.step === 'run' && state.camera === HOUSE && player.id === HOUSE) return { state: { ...state, closed: true } }
  if (state.step === 'camera' && state.camera === player.id) return { state: toCamera(state, now, true), window: true }
  if (state.step === 'rest' && isLast(state) && state.camera === player.id) return { state: withoutCamera(state, now), window: true }
  // Whoever is still here gets the buttons at once.
  if (state.step === 'rest' && state.camera === player.id && change !== 'away') return { state: toCamera(state, now, true), window: true }
  if (state.step === 'rest' && state.thumb === player.id && change !== 'away') return { state: { ...state, thumb: null } }
  return { state } // In a live round the world sees who's gone.
}

export function skip(state, { seats, by, now, house = null }) {
  // The first screen goes by with OK on the remote. A phone has its buttons there.
  if (state.step === 'ready') return by === 'crown' ? { refuse: 'not-now' } : { state: pastReady(state, now), window: true }
  if (state.step === 'meet') return { state: toRun(state, seats), window: true }
  if (state.step === 'run') return { state: toRest({ ...state, ...hadTurn(state) }, now), window: true }
  // With nobody to run, the phones have "My turn!".
  if (state.step === 'rest' && (isLast(state) || hasRunner(state, { seats, house }))) return { state: toNext(state, seats), window: true }
  return { refuse: 'not-now' }
}

const bestOf = runs => (runs.length === 0 ? null : Math.max(...runs.map(run => run.cleared)))
const lastRun = state => (state.shown ? state.runs.at(-1) : null)

// One friendly line, and it has to be true.
export function lineFor(runs, moves = 'jump') {
  const { cleared, of, hits, kinds, camera } = runs.at(-1)
  // `hits` has those of the practice too.
  if (of > 0 && cleared === of) return hits > 0 ? 'Practice worked!' : 'Nothing stopped you!'
  if (runs.length > 1 && cleared > bestOf(runs.slice(0, -1))) return 'Your best run yet!'
  const shares = kinds.map(([done, came]) => (came > 0 ? done / came : 0))
  const top = Math.max(...shares)
  if (top < 0.5) return cleared > 0 ? `You got past ${cleared}!` : 'Brave runner!'
  const lines = camera && moves === 'arms' ? ['Strong arms!', 'Best bow!', 'Great leaning!'] : ['Super jumper!', 'Best ducker!', 'Quick stepper!']
  return lines[shares.indexOf(top)]
}

const counted = n => `Best run: ${n}`
function withPlaces(runs, all, most) {
  const seats = all.filter(isPlayer)
  const reached = Object.fromEntries(seats.map(({ id }) => [id, bestOf(runs.filter(run => whose(run).includes(id)))]).filter(([, best]) => best !== null))
  const places = placesOf(reached)
  const top = Math.max(places[0]?.score ?? -1, bestOf(runs.filter(run => isNobodys(all, run))) ?? -1)
  return {
    moment: {
      title: `${counted(top < 0 ? most : top)}!`,
      text: runs.length === 1 ? 'One run on the pier' : `${runs.length} runs on the pier`,
      ids: places.filter(({ place, score }) => place === 1 && score === top).map(({ id }) => id),
    },
    standings: [
      ...places.map(one => ({ ...one, note: counted(one.score) })),
      ...seats.filter(({ id }) => !Object.hasOwn(reached, id)).map(({ id }) => ({ id, place: null, note: 'No turn this time' })),
    ],
  }
}

export function finished(state, { seats, early }) {
  if (state.step !== 'over' && !(early && state.runs.length > 0)) return null
  const { runs } = state
  const best = bestOf(runs)
  if (state.turns && best !== null) return withPlaces(runs, seats, best)
  const camera = runs.findLast(run => run.camera)?.by
  const note = ({ id }) => {
    const mine = runs.filter(run => run.by === id && !run.camera)
    if (mine.length > 0) return `Best run: ${bestOf(mine)}`
    return id === camera ? 'Was the camera' : runs.length > 0 ? 'Cheered along' : 'Ready for next time'
  }
  return {
    moment: best === null
      ? { title: 'See you on the pier!', text: 'Nobody ran this time', ids: [] }
      : { title: `Best run: ${best}!`, text: runs.length === 1 ? 'One run on the pier' : `${runs.length} runs on the pier`, ids: [...new Set(runs.filter(run => run.cleared === best).map(run => run.by))].filter(id => seats.some(seat => seat.id === id)) },
    standings: seats.filter(isPlayer).map(player => ({ id: player.id, place: null, note: note(player) })),
  }
}

const upIn = state => (!state.turns ? [] : ['run', 'rest'].includes(state.step) ? state.up : upNow(state.turns))
// As in games/body/body.mjs: `up` runs now or just has, and `next` comes after them.
function turnsView(state) {
  if (!state.turns) return {}
  const up = upIn(state)
  const after = state.step === 'rest' ? state.turns : tookTurn(state.turns, up)
  return { up, next: nextAfter(after, up, state.run + (['run', 'rest'].includes(state.step) ? 0 : 1), RUNS) }
}

function common(state, seats, house) {
  const last = lastRun(state)
  return {
    slot: slotOf(seats, upIn(state)[0]) ?? slotOf(seats, state.camera ?? state.thumb) ?? state.slot,
    ...turnsView(state),
    // Who runs with a thumb. The phone may be somebody else's.
    actorId: state.thumb !== null && upIn(state).length > 0 ? upIn(state)[0] : seats.some(seat => seat.id === state.thumb && isPlayer(seat)) ? state.thumb : null,
    run: state.run,
    cleared: last?.cleared ?? null,
    best: bestOf(state.runs),
    line: last ? lineFor(state.runs, state.moves) : null,
    last: isLast(state),
    off: state.off,
    lost: isLost(state, { seats, house }),
    house: house && { rev: house.rev, name: house.name, doing: house.doing, ...(house.isNew ? { isNew: true } : {}) },
    pill: ['run', 'rest'].includes(state.step) ? `Run ${state.run} of ${Math.max(state.run, state.turns ? roundsFor(state.turns, RUNS) : RUNS)}` : '',
  }
}

export function tv(state, { seats, house = null }) {
  const view = common(state, seats, house)
  return {
    step: state.step,
    // For the line at the top.
    ...(state.step !== 'run' ? {} : view.actorId !== null ? { phase: 'thumb-run' } : state.moves === 'arms' && state.camera !== null ? { phase: 'arms-run' } : {}),
    ...view,
    who: seats.filter(isPlayer).map(({ id, colorSlot }) => ({ id, slot: colorSlot })),
    camera: state.camera !== null && state.on, // The small sign that it's on.
    soon: state.camera !== null && !state.on,
    turning: state.turning,
    moves: state.thumb === null ? state.moves : 'jump', // Arms and leaning are for a camera. A thumb jumps.
    sight: steps(SPEEDS[state.speed].sight),
    goal: GOAL_STEP,
    breath: steps(state.breathMs),
  }
}

// For the camera page (games/camera/) too. `step` is never 'ready' here: the buttons are there from the first moment.
export function phone(state, { seats, player, now, house = null }) {
  const isChoosing = state.step === 'ready' || state.step === 'camera'
  const role = state.camera === player.id ? 'camera' : state.thumb === player.id ? 'thumb' : isChoosing ? null : 'watch'
  return {
    step: isChoosing ? 'camera' : state.step,
    role,
    moves: state.moves,
    ...common(state, seats, house),
    camera: state.camera !== null && state.on,
    cameraId: seats.some(({ id }) => id === state.camera) ? state.camera : null,
    waitMs: state.step === 'rest' ? Math.max(0, state.breathAt - now) : 0,
  }
}

// ---------------------------------------------------------------- whoever stands there

// What the last numbers said, and how long that's been so. `by` is 'camera' or 'thumb'.
const newBody = by => ({
  by, side: 0, crouch: 0, lean: 0, left: 0, right: 0,
  sign: 0, // The last one it sent, or SLOW.
  says: 0, // The same, but calm: what the TV writes under the small mirror.
  wrong: 0, // Steps in a row with a sign that isn't good, all of them about the same: it can go on, or it can't.
  stops: false,
  mirror: [], // What the TV draws of the picture: its width and the outline. Only frames have it, and they only go to the TV.
  word: false, // Is there news from the device?
  heard: false, // Was there ever any?
  seen: by === 'thumb',
  quiet: 0, // Steps without a word from the device. Nobody in the picture is something else.
  quietMs: 0, // How long its last word is ago.
  shaky: 0,
  unseen: 0,
  out: 0, // Steps in a row not seen, too near or too dark.
  inPlace: 0,
  aside: 0, // Steps in a row away from the middle. Only for a camera: a thumb goes back to it by itself.
  jumps: 0,
  airUntil: -Infinity, // By the steps of the world, in ms.
  age: 0,
  moreMs: 0,
})

const isIn = (n, [low, high]) => Number.isInteger(n) && n >= low && n <= high
function poseOf(more) {
  if (more?.length !== POSE.length && more?.length !== POSE.length + JOINTS * 2) return null
  if (!SENT.includes(more[0]) || !POSE.every((range, i) => isIn(more[i], range))) return null
  for (let i = POSE.length; i < more.length; i += 2) {
    const [x, y] = [more[i], more[i + 1]]
    if (!(x === -1 && y === -1) && !(isIn(x, [0, 100]) && isIn(y, [0, 100]))) return null
  }
  return more
}

// How the device is doing: when it last said something, and what the TV says about it.
function listen(body) {
  body.quiet = body.word ? 0 : body.quiet + 1
  body.quietMs = body.word ? body.moreMs : body.quietMs + STEP_MS
  if (body.quietMs >= OUT_MS) body.sign = SLOW
  body.heard ||= body.word
  body.shaky = body.heard && body.quietMs > SHAKY_MS ? SHAKY : Math.max(0, body.shaky - 1)
  if (!body.word && body.sign !== SLOW) return // Too short to say anything about.
  const stops = STOPS.includes(body.sign)
  body.wrong = body.sign === 0 ? 0 : stops === body.stops ? body.wrong + 1 : 1
  body.stops = stops
  if (body.sign === 0 || body.sign === SLOW || body.wrong >= SAY) body.says = body.sign
}

// Takes the input of this step. Returns true when a jump has begun.
function follow(body, input, time) {
  let { pressed = false } = input ?? {}
  if (body.by === 'thumb') {
    body.age = THUMB_AGE_MS
    body.seen = Boolean(input) && !input.away
    if (body.seen) {
      body.side = Math.round(clamp(input.x / FULL, -1, 1) * 100)
      body.crouch = input.y >= (body.crouch > 0 ? THUMB_UP : THUMB_DOWN) ? 100 : 0
      body.lean = Math.round(body.side * 0.3)
    }
    body.word = body.seen
    if (body.word) body.sign = 0
  } else {
    const more = poseOf(input?.more)
    body.word = more !== null
    pressed &&= body.word
    body.moreMs = input?.moreMs ?? 0
    body.mirror = body.word ? more.slice(WIDE) : []
    if (body.word) [body.sign] = more
    body.seen = body.word && !BLIND.includes(body.sign)
    if (body.seen) [, body.side, body.crouch, body.lean, body.left, body.right, body.age] = more
  }
  listen(body)
  const isGood = body.seen && !STOPS.includes(body.sign)
  body.unseen = body.seen ? 0 : body.unseen + 1
  body.out = isGood ? 0 : body.out + 1
  body.inPlace = isGood ? body.inPlace + 1 : 0
  body.aside = isGood && body.by === 'camera' && Math.abs(body.side) > OFF ? body.aside + 1 : 0
  if (body.unseen > KEEPS_POSE) Object.assign(body, { side: 0, crouch: 0, lean: 0, left: 0, right: 0 })
  if (!pressed || time < body.airUntil) return false
  body.jumps += 1
  body.airUntil = time + AIR_MS
  return true
}

const isAside = body => body.aside >= SAY

const shape = (body, time) => [
  body.side, body.crouch, body.lean, body.left, body.right, body.jumps,
  body.jumps === 0 ? 99 : clamp(Math.round((time - body.airUntil + AIR_MS) / STEP_MS), 0, 99), body.seen ? 1 : 0,
]

// ---------------------------------------------------------------- the live rounds

export function world(state, { seats, random }) {
  const who = state.camera ?? state.thumb
  const by = state.camera !== null ? 'camera' : 'thumb'
  const base = { kind: state.step, who, step: 0, body: newBody(by), sits: state.moves === 'arms', end: null }
  if (state.step === 'meet') return { ...base, part: 0, inPart: 0, done: 0, low: null, sign: 0, asked: 0 }
  if (state.step === 'run') {
    const little = by === 'thumb' && state.little // Whose turn it is, and not whose phone.
    return {
      ...base,
      clock: -COUNT_STEPS, // Stands still while nobody's there.
      still: false,
      waited: 0, // How long the 3-2-1 has waited for them to come to the middle.
      away: 0,
      knows: -Infinity, // When the newest picture of them was taken.
      stood: [0, 0], // Side and crouch in it.
      lost: false, // Was there one without them since?
      gaps: [], // The last few times in which they may have done something nobody saw: { from, to, of }. of: only that kind.
      ducks: [], // The last few: { from, to, on }. `to` is the last picture that showed it.
      leaps: [], // When the last few jumps began.
      aside: { '-1': null, 1: null }, // The last time on each side, the same way.
      things: layOut(SPEEDS[state.speed], random, little ? PRACTICE * 2 : PRACTICE),
      sight: steps(SPEEDS[state.speed].sight),
      cleared: 0,
      of: 0,
      streak: 0,
      kinds: KINDS.map(() => [0, 0]),
      hit: { kind: 0, clock: -Infinity, n: 0 },
      hits: 0,
    }
  }
  if (state.step === 'rest') return { ...base, hold: 0, breath: steps(state.breathMs), last: isLast(state) }
  return null
}

function shuffled(list, random) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// Everything that comes in one run. Out of a bag with each move twice and a barrel on either side, so nobody gets past
// them all by hopping, by staying down or by standing on one side, and never three of the same in a row.
export function layOut({ sight, first, last }, random, practice = PRACTICE) {
  const bag = [[LOG, 0], [BRANCH, 0], [BARREL, -1], [LOG, 0], [BRANCH, 0], [BARREL, 1]]
  const things = []
  let next = []
  for (let at = steps(sight) + 20; at <= GOAL_STEP - 60; at += steps(first + (last - first) * (at / GOAL_STEP))) {
    if (next.length === 0) {
      do next = shuffled(bag, random)
      while (next[0][0] === things.at(-1)?.kind || next.some(([kind], i) => i > 1 && kind === next[i - 1][0] && kind === next[i - 2][0]))
      // The first two are two different moves.
      if (things.length === 0 && next[0][0] === next[1][0]) next = [next[0], ...next.slice(2), next[1]]
    }
    const [kind, block] = next.shift()
    things.push({ n: things.length + 1, kind, block, at, practice: things.length < practice, state: COMING, decided: 0, left: null, shown: false })
  }
  return things
}

// `room` is this game's state in the room as it is now: a camera that's gone can't tell the world itself.
export function step(world, inputs, random, room = null) {
  world.step += 1
  if (world.kind === 'run' && room?.closed) { world.end = 'closed'; return world }
  const time = world.step * STEP_MS
  const { body } = world
  const jumped = follow(body, inputs[world.who], time)
  if (world.kind === 'meet') meetStep(world, jumped)
  if (world.kind === 'run') runStep(world, jumped)
  if (world.kind === 'rest') restStep(world)
  return world
}

const PLACE = 0
const HELLO = 1
const JUMP_ONCE = 2
const DUCK_ONCE = 3
const SIDE_ONCE = 4

// When the newest picture was taken. Somebody who holds still sends the same numbers again and again, and a list that
// stays because nothing came looks the same: but `moreMs` grows then, and so its time stays where it was.
const takenAt = (body, now) => now - body.age - body.moreMs
// The same for when a move began, with not too much of the delay believed.
const madeAt = (body, now) => now - Math.min(body.age, MOST_AGE_MS) - body.moreMs

// From when to when somebody held something, by the pictures that showed it. While nobody is seen nothing goes on.
function held(span, body, isSo, now) {
  if (!body.seen || !isSo) return span && { ...span, on: false }
  const at = madeAt(body, now) // For both ends, or a slow picture would make it shorter than it was.
  return span?.on ? { ...span, to: Math.max(span.to, at) } : { from: at, to: at, on: true }
}

function meetStep(world, jumped) {
  const { body } = world
  if (world.step >= MEET_MOST) { world.end = 'late'; return }
  if (body.quiet >= GONE) { world.end = 'gone'; return }
  if (world.part === PLACE) {
    // Feet that stay behind a table are no reason to stand there for ever: after 6 s it goes on with whoever is seen.
    const sign = body.sign === 0 && isAside(body) ? MIDDLE : body.sign
    if (body.word && NICER.includes(sign)) world.asked += 1
    const isFine = body.word && !STOPS.includes(sign) && (sign === 0 || world.asked > ASK_MOST)
    if (body.word || sign === SLOW) world.sign = isFine ? 0 : sign
    world.inPart = isFine ? world.inPart + 1 : 0
    if (world.inPart >= BACK) Object.assign(world, { part: HELLO, inPart: 0 })
    return
  }
  world.sign = STOPS.includes(body.says) ? body.says : 0
  if (world.sign !== 0) return // The clock of a move waits until they're back.
  world.inPart += 1
  const go = () => Object.assign(world, { part: world.part + 1, inPart: 0, done: 0, low: null })
  world.low = held(world.low, body, body.crouch >= DUCK, world.step * STEP_MS)
  if (world.part === HELLO) { if (world.inPart >= 45) go() }
  else {
    const did = world.part === JUMP_ONCE ? jumped : world.part === DUCK_ONCE ? world.low !== null && world.low.to - world.low.from >= DIP_MS : Math.abs(body.side) >= SIDE
    if (world.done > 0 || did) world.done += 1
    if (world.done > 30 || (world.done === 0 && world.inPart >= steps(8_000))) go()
  }
  if (world.part > SIDE_ONCE) Object.assign(world, { part: SIDE_ONCE, end: 'done' })
}

function runStep(world, jumped) {
  const { body } = world
  if (world.step >= RUN_MOST) { world.end = 'time'; return }
  if (body.out > 0) world.away += 1
  if (world.still) {
    if (world.away >= GONE) { world.end = 'lost'; return }
    if (body.inPlace >= GLIMPSE) world.away = 0
    if (body.inPlace < BACK) return
    world.still = false
  } else if (body.out >= OUT || body.quietMs >= OUT_MS) {
    standStill(world)
    return
  }
  if (body.out === 0) world.away = 0
  if (isWaiting(world)) { world.waited += 1; return }
  world.clock += 1
  const now = world.clock * STEP_MS
  const made = madeAt(body, now)
  const inAir = world.step * STEP_MS < body.airUntil
  if (jumped) world.leaps = [...world.leaps.slice(-3), made]
  watch(world, now, jumped)
  const last = world.ducks.at(-1) ?? null
  const duck = held(last, body, body.crouch >= DUCK && !inAir, now)
  if (duck !== null) world.ducks = [...(last?.on || !duck.on ? world.ducks.slice(0, -1) : world.ducks.slice(-3)), duck]
  for (const way of [-1, 1]) world.aside[way] = held(world.aside[way], body, body.side * way >= SIDE, now)

  for (const thing of world.things) {
    thing.shown ||= thing.at - world.clock <= world.sight
    if (thing.state === COMING && now > thing.at * STEP_MS - JUMP_EARLY_MS - STEP_MS) judge(world, thing, { jumped, made, now })
    if (thing.state === CLEARED && now >= thing.at * STEP_MS) settle(world, thing, now)
  }
  while (world.things.length > 0 && world.clock > world.things[0].at + 45) world.things.shift()
  if (world.clock >= RUN_STEPS) world.end = 'done'
}

function watch(world, now, jumped) {
  const { body } = world
  if (!body.seen) world.lost = true
  const at = takenAt(body, now)
  if (!body.seen || at <= world.knows) return
  const long = at - world.knows
  const hasMoved = Math.abs(body.side - world.stood[0]) + Math.abs(body.crouch - world.stood[1]) >= MOVED
  const isLong = long > SELDOM_MS || (world.lost && (long > HIDES_MS || hasMoved))
  // A jump that shows right after a lost picture may have begun in it.
  if (isLong || (world.lost && jumped)) world.gaps = [...world.gaps.slice(-9), { from: world.knows, to: at, of: isLong ? null : LOG }]
  Object.assign(world, { knows: at, stood: [body.side, body.crouch], lost: false })
}

// Could they have done it without anybody seeing it? What's lost lies a little inside the gap.
const isHidden = ({ gaps, knows }, kind, from, end) => knows <= end || gaps.some(gap => (gap.of ?? kind) === kind && gap.from + STEP_MS < end && gap.to - STEP_MS > from)

const isWaiting = ({ clock, waited, body }) => clock < 0 && waited < WAITS_MOST && isAside(body)
// From when the first obstacle is in sight, it may be right to stand at the side.
const beforeFirst = ({ things: [first], clock, sight }) => first?.n === 1 && clock < first.at - sight

const isUp = (world, at) => world.leaps.some(began => began <= at && at < began + AIR_MS)

// 'yes', 'no', or 'wait' while it may still turn out to be the dip before a jump.
function isDuck(world, { from, to, on }) {
  if (to - from >= DIP_MS) return 'yes'
  // Two steps more: the pictures may show the end of the duck one too early, and the jump one too late.
  const jumpBy = to + DIP_GAP_MS + STEP_MS * 2
  if (world.leaps.some(began => began >= from && began <= jumpBy)) return 'no'
  return !on && world.knows > jumpBy ? 'yes' : 'wait'
}

// Whether they were in the air when it came is for `settle`.
function duckedFor(world, at, end) {
  const all = world.ducks.filter(({ from, to }) => to >= at - EARLY_MS - STEP_MS && from <= end).map(duck => isDuck(world, duck))
  return ['yes', 'wait'].find(answer => all.includes(answer)) ?? 'no'
}

function judge(world, thing, { jumped, made, now }) {
  const at = thing.at * STEP_MS
  const { body } = world
  const from = at - (thing.kind === LOG ? JUMP_EARLY_MS : EARLY_MS) - STEP_MS
  const end = at + LATE_MS + STEP_MS
  const aside = world.aside[-thing.block]
  const did = thing.kind === LOG ? (jumped && made >= from && made <= end ? 'yes' : 'no')
    : thing.kind === BRANCH ? duckedFor(world, at, end)
      : aside && aside.to >= from && aside.from <= end ? 'yes' : 'no'
  if (did === 'yes') return decide(world, thing, CLEARED)
  if (body.unseen >= GLANCE && now >= at - LEAVE_MS) goAway(world, thing)
  if (now <= end) return undefined
  // Later pictures can still tell.
  if (did === 'wait' && (body.unseen > 0 || now < end + DIP_MS + DIP_GAP_MS + STEP_MS * 2 + NEWS_MS)) return undefined
  if (world.knows <= end && (body.unseen > 0 || now < end + NEWS_MS)) return undefined
  if (did === 'wait' || isHidden(world, thing.kind, from, end)) goAway(world, thing)
  return miss(world, thing)
}

const decide = (world, thing, state) => Object.assign(thing, { state, decided: world.clock })
// Only what's seen of it. Whether it counts is for `judge`.
const goAway = (world, thing) => { thing.left ??= world.clock }

function miss(world, thing) {
  if (thing.left !== null) return decide(world, thing, LET_GO)
  world.hit = { kind: thing.kind, clock: world.clock, n: thing.n }
  world.hits += 1
  count(world, thing, false)
  return decide(world, thing, HIT)
}

// The star. A branch waits for a picture from after it came: whoever jumped up into it at the last moment didn't duck.
function settle(world, thing, now) {
  const at = thing.at * STEP_MS
  if (thing.kind === BRANCH) {
    if (isUp(world, at)) return miss(world, thing)
    if (world.knows < at && now < at + NEWS_MS) return undefined
  }
  thing.state = COUNTED
  return count(world, thing, true)
}

function count(world, thing, done) {
  if (thing.practice) return
  const kind = world.kinds[thing.kind - 1]
  kind[1] += 1
  world.of += 1
  world.streak = done ? world.streak + 1 : 0
  if (!done) return
  kind[0] += 1
  world.cleared += 1
}

// What was about to come goes back, so that whoever returns has 2 s before the next one. What had come goes away, and
// what was going away already stays gone.
function standStill(world) {
  world.still = true
  Object.assign(world, { ducks: [], leaps: [], aside: { '-1': null, 1: null } })
  for (const thing of world.things) if (thing.at <= world.clock && thing.state === COMING) goAway(world, thing)
  const gone = world.things.filter(thing => thing.left !== null)
  for (const thing of gone) if (thing.state !== COUNTED) thing.state = LET_GO
  const coming = world.things.filter(thing => thing.left === null && thing.at > world.clock)
  const later = Math.max(0, world.clock + RESUME_STEPS - (coming[0]?.at ?? Infinity))
  for (const thing of coming) Object.assign(thing, { at: thing.at + later, state: COMING, decided: 0 })
  world.things = [...gone, ...coming.filter(thing => thing.at <= GOAL_STEP - 45)]
}

function restStep(world) {
  const { body } = world
  if (body.by === 'camera' && body.quiet >= (world.last ? SILENT : GONE)) { world.end = 'gone'; return }
  const up = body.seen && body.left >= ARMS_UP && body.right >= ARMS_UP
  world.hold = up && !world.last && world.step > world.breath ? world.hold + 1 : 0
  if (world.hold >= ARMS_STEPS) world.end = 'again'
  else if (world.step >= (world.last ? world.breath : REST_MOST)) world.end = 'enough'
}

export function over(world) {
  if (world.end === null) return null
  const quiet = world.body.by === 'camera' && world.body.quiet >= OUT
  if (world.kind !== 'run') return { why: world.end, quiet }
  return { why: world.end, quiet, cleared: world.cleared, of: world.of, hits: world.hits, kinds: world.kinds }
}

// [1, [part, steps in it, steps since it was done, what it asks for, calm sign, 1 when the line isn't good], figure, [], mirror]
// [2, [clock, 0 or the sign while it stands still (6: somebody's back, and it's about to go on; 3: the 3-2-1 waits for them to come to the middle),
//     how many, in a row, 0 or what hit, steps since, its number, calm sign (12: at the edge of the picture), the number of the last one for practice until that's over, then 0], figure,
//     [number, kind, blocked side, step it's here, state, step that was decided or it began to go away] for each one in sight, mirror]
// [3, [steps, steps with both arms up, steps to breathe, calm sign], figure, [], mirror]
// The figure: [side, crouch, lean, left arm, right arm, jumps so far, steps since the last one, 0 when nobody's seen]
// The mirror: [the picture's width in % of its height, ...13 joints], the width alone without a body, [] without a camera or a word from it
export function frame(world) {
  const { body } = world
  const figure = shape(body, world.step * STEP_MS)
  // "To the middle" only while they should be there. In a run the side may be right, and who sits is where their chair is.
  const says = isAsked => (body.says !== MIDDLE ? body.says : 0) || (isAsked && (isAside(body) || (body.says === MIDDLE && !world.sits)) ? MIDDLE : 0)
  if (world.kind === 'meet') return [1, [world.part, world.inPart, world.done, world.sign, world.part <= HELLO ? body.says : says(world.part < SIDE_ONCE), body.shaky > 0 ? 1 : 0], figure, [], body.mirror]
  if (world.kind === 'rest') return [3, [world.step, world.hold, Math.max(0, world.breath - world.step), says(!world.last)], figure, [], body.mirror]
  const since = world.clock - world.hit.clock
  const isHurt = since < 45
  // It stands still and there's no word just now: until that's long enough to say so, it's the line all the same.
  const why = STOPS.includes(body.sign) ? body.sign : SLOW
  return [
    2,
    [
      world.clock, world.still ? (body.out === 0 ? BACK_AGAIN : why) : isWaiting(world) ? MIDDLE : 0, world.cleared, world.streak,
      isHurt ? world.hit.kind : 0, isHurt ? since : 0, isHurt ? world.hit.n : 0, says(beforeFirst(world)) || (isAtEdge(world) ? EDGE : 0), practiceUntil(world),
    ],
    figure,
    world.things.filter(thing => thing.shown).flatMap(({ n, kind, block, at, state, decided, left }) => [
      n, kind, block, at, left === null ? state : state === COUNTED ? CREDITED : LET_GO, left ?? decided,
    ]),
    body.mirror,
  ]
}

// Nearly out of the picture, away from their place and not because a barrel sends them there.
const isAtEdge = ({ body: { says, side }, things }) => says === MIDDLE && Math.abs(side) > OFF && !things.some(({ kind, block, shown }) => kind === BARREL && shown && block * side < 0)

// What has passed stays in the list for a moment, so the last one for practice is still that while it bumps somebody.
const practiceUntil = world => world.things.findLast(thing => thing.practice)?.n ?? 0

export const scene = () => ({}) // Every frame has everything.

// For the thumb that steers: [how many, hits, what to press now: 0 nothing yet, 1 jump, 2 duck, 3 and 4 a side, 5 when
// the practice is over on the TV too and they know].
const KNOWS = 5
export function note(world, id) {
  if (world.kind !== 'run' || world.body.by !== 'thumb' || world.who !== id) return null
  const next = world.things.find(thing => thing.practice && thing.state === COMING)
  const hint = practiceUntil(world) === 0 ? KNOWS : !next ? 0 : next.at - world.clock > world.sight ? 0 : next.kind === BARREL ? (next.block > 0 ? 3 : 4) : next.kind
  return [world.cleared, world.hits, hint]
}
