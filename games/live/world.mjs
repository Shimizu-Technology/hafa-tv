// A live round, from thumbs to frames. It runs outside the room: no command, no view, no room state changes
// until the round is over, and then its outcome goes back in once.
//
//   openRound(roomState, seed)  one round with no clock, server or browser. The same seed and the same inputs
//                               give the same round, so a test or the harness can play thousands and replay any.
//   createSlots()               the newest thumb of each seat, turned into the `inputs` a world's step gets
//   createLiveClock({...})      what the server runs: 30 steps and frames a second
//
// What a game writes for all this is in games/modules/README.md.

import { phonesOf } from '../who.mjs'
import { HOUSE } from '../house-camera.mjs'

export const STEPS_PER_SECOND = 30
export const STEP_MS = 1000 / STEPS_PER_SECOND
export const FRAMES_PER_SECOND = STEPS_PER_SECOND
const FAR_FRAMES_PER_SECOND = 20 // Keep the relay's outgoing picture budget.
export const MAX_CATCH_UP_STEPS = 3
export const MAX_ROUND_STEPS = 150 * STEPS_PER_SECOND
const MAX_WAITING_ROUND_STEPS = 300 * STEPS_PER_SECOND
export const HANDS_OFF_MS = 500
export const MAX_STEP_MS = 500 // Of the processor, not of the clock: a server that stood still isn't the game's fault.
export const MAX_HEAVY_STEPS = 3 // In a row, each over that, and the game ends.
export const MAX_FRAME_BYTES = 1024
export const MAX_SCENE_BYTES = 32 * 1024
export const MAX_FRAME_GAP_STEPS = STEPS_PER_SECOND // Longer than this since the TV's last frame: a scene instead.
export const TV_BEHIND_MS = 2_000
export const TV_WAIT_MS = 10_000
export const MAX_NOTE_NUMBERS = 6
export const MAX_NOTE_NUMBER = 1_000_000 // and as far below 0
export const NOTE_GAP_MS = 200 // At most 5 notes a second for a phone.

const NUMBERS_ONLY = /^\[[-+\d.,e[\]]*\]$/

function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const liveGame = state => (state?.status === 'playing' ? state.games.get(state.game.kind)?.live ?? null : null)

// What a game's note(world, id) said, as JSON. Anything but null or a few whole numbers is an error.
function noteText(numbers) {
  if (numbers === null) return 'null'
  if (!Array.isArray(numbers) || numbers.length < 1 || numbers.length > MAX_NOTE_NUMBERS ||
      ![...numbers].every(n => Number.isInteger(n) && Math.abs(n) <= MAX_NOTE_NUMBER)) {
    throw new TypeError(`a live note is null, or 1 to ${MAX_NOTE_NUMBERS} whole numbers up to ${MAX_NOTE_NUMBER}`)
  }
  return JSON.stringify(numbers)
}

const sizeOf = text => Buffer.byteLength(text ?? '')

// null when this stage has no live round: a countdown, the results of a round, a game of turns.
export function openRound(roomState, seed) {
  const live = liveGame(roomState)
  if (!live) return null
  const random = seededRandom(seed)
  let world = live.world(roomState, random)
  if (world === null) return null
  let tick = 0
  const limit = Math.min(world.hardStepLimit ?? MAX_ROUND_STEPS, MAX_WAITING_ROUND_STEPS)

  const wrap = parts => `{"r":${roomState.stageNumber},"t":${tick},${parts}}`

  function numbers(since) {
    const text = JSON.stringify(live.frame(world, since))
    if (!NUMBERS_ONLY.test(text)) throw new TypeError('a live frame is a list of numbers')
    return text
  }

  // Everything, as the JSON the TV gets. With the numbers of the frame it stands in for, or of one with no changes.
  function scene(frameNumbers = numbers(tick)) {
    const text = JSON.stringify(live.scene(world))
    const json = wrap(`"f":${frameNumbers},"s":${text}`)
    if (text === undefined || sizeOf(json) > MAX_SCENE_BYTES) {
      throw new RangeError(`a live scene is ${sizeOf(json)} bytes with its numbers, and may be ${MAX_SCENE_BYTES}`)
    }
    return { event: 'scene', json }
  }

  // What changed after step `since`. When that's too much for a frame, everything instead: the TV missed a lot, or
  // the game drew more than it may. A family's game goes on, and in a test play.mjs stops.
  function frame(since) {
    const text = numbers(since)
    const json = wrap(`"f":${text}`)
    return sizeOf(json) <= MAX_FRAME_BYTES ? { event: 'frame', json } : scene(text)
  }

  return {
    stage: roomState.stageNumber,
    get tick() { return tick },
    // The outcome when this step ended the round, or null. `room`: the room as it is now, for a game that listens.
    step(inputs, room = roomState) {
      world = live.step(world, inputs, random, room.game?.state)
      tick += 1
      const outcome = live.over(world)
      if (outcome === null && tick >= limit) throw new Error(`a live round ran for ${tick} steps without ending`)
      return outcome
    },
    frame,
    scene,
    // How much later than the TV's own picture people see this one, and whether they see it at all just now.
    late: (ms, isBlind) => live.late?.(world, ms, isBlind),
    // This cue never steps or judges the world or enters the interpolation queue.
    intent(id, input, time) {
      const codes = live.intent?.(world, id, input, time)
      if (!Array.isArray(codes) || codes.length !== 2 ||
          !codes.every(code => Number.isInteger(code) && code >= 0 && code <= 5) || !codes.some(Boolean)) return null
      const age = input.more?.[0] === 2 && Number.isSafeInteger(input.more[1]) ? Math.max(0, Math.min(250, input.more[1])) : 0
      return wrap(`"i":${JSON.stringify(codes)},"a":${age}`)
    },
    // What this player's phone may know of the round right now, as JSON: 'null' or a few numbers. Throws on anything else.
    note: id => (live.note ? noteText(live.note(world, id)) : 'null'),
    // What the room has to hear now, in the middle of the round: a whole number, or null for nothing.
    tell() {
      const told = live.tell ? live.tell(world) : null
      if (told !== null && !Number.isInteger(told)) throw new TypeError('what a live round tells the room is null or a whole number')
      return told
    },
  }
}

export const MAX_VIDEO_DELAY_MS = 400
const MAX_BLIND_MS = 2_000 // The TV has its own picture back long before.
const MAX_SILENT_MS = 10_000
const FIND_AGAIN_MS = 1_000

const MOST_WAITING = 16 // Eight presses can pile up while a phone waits for a slow answer.
const AFTER_A_LEAP = 6 // A much bigger jump in the count only keeps the newest three.

// What a step sees of the button. Odd is down. A press and letting go fit in one step, and the next press comes after
// a step with the button up. So two thumbs that tap in turn are as many presses as taps, also when they overlap, and
// a game where letting go counts sees that too.
function nextOf(slot) {
  if (slot.button - slot.seen > MOST_WAITING) slot.seen = slot.button - AFTER_A_LEAP
  const wasDown = slot.seen % 2 === 1
  const pressed = !wasDown && slot.button > slot.seen
  slot.seen = Math.min(slot.button, slot.seen + (pressed ? 2 : 1))
  return { button: slot.seen % 2 === 1, pressed }
}

export function createSlots() {
  const slots = new Map() // seat id -> the newest input, and how many changes of its button the world has had

  // The next live packet may still carry the cumulative button or camera count.
  function suspend(slot) {
    slot.paused = true
    slot.seen = slot.button
    slot.beforePause = { button: slot.button, more: slot.more }
  }

  return {
    // input: { n, x, y, button }. x and y are -100 to 100, or null with no thumb down. `button` counts every
    // change since the phone began, so odd is down, and a quick press between two inputs is never lost.
    // Extra numbers come only from a local input. Their age counts real time, even when the world pauses.
    // Returns why it's refused, or null.
    put(id, connection, { n, x, y, button, more = null }, time, moreAt = time, paused = false) {
      const old = slots.get(id)
      const same = old?.connection === connection
      if (same && n <= old.n) return 'old-number'
      // A page closing over a shot may take back its count. See that even if it sends again before a step.
      const seen = same ? Math.min(old.seen, button) : 0
      const beforePause = same ? old.beforePause : null
      const slot = { connection, n, x, y, button, more, moreAt, at: time, seen, beforePause, paused }
      if (paused) suspend(slot)
      slots.set(id, slot)
      return null
    },
    pause: () => slots.forEach(suspend),
    beforePause: id => slots.get(id)?.beforePause,
    // Every seat in the room is in the answer. A seat that isn't there has left. No thumb is longer than 1.
    read(seats, time, moreTime = time) {
      const inputs = {}
      for (const { id, away } of seats) {
        const slot = slots.get(id)
        const fresh = slot !== undefined && !slot.paused && time - slot.at < HANDS_OFF_MS
        const held = fresh && slot.x !== null
        const size = held ? Math.max(100, Math.hypot(slot.x, slot.y)) : 100
        const { button, pressed } = fresh ? nextOf(slot) : { button: false, pressed: false }
        if (slot && !fresh) slot.seen = slot.button
        const moreMs = slot?.more && !slot.paused ? Math.max(0, Math.round(moreTime - slot.moreAt)) : null
        const hasMore = moreMs !== null && moreTime - slot.moreAt < HANDS_OFF_MS
        inputs[id] = {
          x: held ? slot.x / size : 0,
          y: held ? slot.y / size : 0,
          held,
          button: button && slot.button !== slot.beforePause?.button,
          pressed,
          away,
          more: hasMore ? slot.more.slice() : null,
          moreMs: hasMore ? moreMs : null, // The same list again from a new request is news: its time starts over.
        }
        if (hasMore && slot.beforePause?.more) {
          inputs[id].moreBeforePause = slot.beforePause.more
          slot.beforePause = null
        }
      }
      return inputs
    },
    clear: id => (id === undefined ? slots.clear() : slots.delete(id)),
  }
}

// What this whole process has used so far. A step has it to itself, but for a little cleaning up.
const processorMs = () => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}

// tv:     { here(), unsent(), send(event, json), drop() }   the one TV stream. unsent() is bytes still waiting here
// others: { here(), send(event, json) }   whoever watches besides the TV, all of them at once. No round waits for them
// show:   { here(), send(event, json) }   the page that draws the game for the TV's video (show.mjs): every frame and cue, like the TV
// phones: { send(id, json) }   a note for one player's phone. False when it can't be written now
// finish: takes the room's `world` command, at the end and when a game's tell() has something new
// noteProblem(game, error)     a game's note() threw or was no note: said once for each game, and the round goes on
export function createLiveClock({
  now, processorTime = processorMs, random, tv, others = { here: () => false }, show: painter = { here: () => false }, phones = { send: () => false }, finish, noteProblem = () => {}, autoTimer = true,
}) {
  const slots = createSlots()
  let room = null
  let stage = null
  let round = null
  let broken = null
  let timer = null
  let nextStepAt = 0
  let seenAt = 0
  let lost = 0
  let lastTickAt = 0
  let heavySteps = 0
  let told = null // What the room has heard of this round so far.
  let waited = 0
  let farFramesDue = 0
  let shown = null // The step the TV has seen. null: it needs a scene.
  let stuckSince = null
  let othersShown = null // The same for the others.
  let video = { delay: 0, until: -Infinity } // What the TV says of the picture on it, when that is a video.
  let silentUntil = -Infinity // And what the page that draws it says: that it hears nothing from the TV.
  let painterShown = null // And for the page that draws it.
  // seat id -> { text, at }: the last note its phone got, and when. No entry: it got none. A text of null: it was
  // away, and what it knows is old.
  const noted = new Map()
  const noteProblems = new Set() // The games whose note() went wrong.
  const known = new Set() // Every seat there has been in this round.
  let arrivals = [] // Those that came since the last step, in their order, and some may have left again by now.

  // The time without the server's own standstills (a backup, a disk that wakes up, a computer far too busy): of any
  // gap only as much as the world catches up on. What was held before one is held after it, and nobody is late
  // for what they couldn't say meanwhile.
  function lived(time) {
    lost += Math.max(0, time - seenAt - MAX_CATCH_UP_STEPS * STEP_MS)
    seenAt = time
    return time - lost
  }

  function schedule() {
    clearTimeout(timer)
    if (!autoTimer || (!round && !broken)) return
    timer = setTimeout(tick, broken ? 0 : Math.max(0, Math.ceil(nextStepAt - now())))
    timer.unref?.()
  }

  // Anything a game's own code throws ends the game at the next tick, through the room.
  function guard(run) {
    const { stage: playing } = round
    try {
      run()
    } catch (error) {
      broken = { type: 'world', stage: playing, error }
      round = null
    }
  }

  // What there is to see after step `since`, or everything for whoever has seen nothing yet.
  const pictureAfter = since => (since === null || round.tick - since > MAX_FRAME_GAP_STEPS ? round.scene() : round.frame(since))

  function showOthers() {
    if (!others.here()) return
    const { event, json } = pictureAfter(othersShown)
    othersShown = round.tick
    others.send(event, json)
  }

  function showPainter() {
    if (!painter.here()) return
    const { event, json } = pictureAfter(painterShown)
    painterShown = round.tick
    painter.send(event, json)
  }

  function show(time) {
    if (!tv.here()) {
      stuckSince = null
      return
    }
    if (tv.unsent() > 0) {
      stuckSince ??= time
      if (time - stuckSince >= TV_BEHIND_MS) {
        stuckSince = null
        tv.drop()
      }
      return
    }
    stuckSince = null
    const { event, json } = pictureAfter(shown)
    shown = round.tick
    tv.send(event, json)
  }

  // Each phone gets its own note when that changed, and nobody else's. The newest one only, and never too often.
  function tellPhones(time) {
    const telling = round
    if (!telling || !liveGame(room.getState())?.note) return
    for (const { id } of room.getState().players) {
      const last = noted.get(id) ?? { text: 'null', at: -Infinity }
      if (time - last.at < NOTE_GAP_MS) continue
      let text
      try {
        text = telling.note(id)
      } catch (error) {
        const { kind } = room.getState().game
        if (!noteProblems.has(kind)) noteProblem(kind, error)
        noteProblems.add(kind)
        continue
      }
      if (text === last.text) continue
      const sent = phones.send(id, `{"r":${telling.stage},"n":${text}}`)
      if (round !== telling) return // That phone was gone, and without it the round is over.
      if (sent) noted.set(id, { text, at: time })
    }
  }

  // Whose input a round hears. In front of a camera that may be a phone that's nobody's.
  const devicesOf = state => (liveGame(state)?.hasCamera ? phonesOf(state) : state.players)

  function sync(nextRoom) {
    const state = nextRoom?.getState() ?? null
    const nextStage = state?.status === 'playing' ? state.stageNumber : null
    if (nextRoom === room && nextStage === stage) {
      if (round) for (const { id } of devicesOf(state)) if (!known.has(id)) arrivals.push(id)
      for (const id of arrivals) known.add(id)
      return
    }
    if (nextRoom !== room) noted.clear()
    for (const last of noted.values()) last.text = 'null' // With a new stage the phone forgets it by itself.
    room = nextRoom
    stage = nextStage
    round = null
    broken = null
    slots.clear()
    known.clear()
    arrivals = []
    for (const { id } of state ? devicesOf(state) : []) known.add(id)
    if (liveGame(state)) {
      try {
        round = openRound(state, Math.floor(random() * 2 ** 32))
      } catch (error) {
        broken = { type: 'world', stage, error }
      }
    }
    if (round) {
      const time = now()
      nextStepAt = time + STEP_MS
      seenAt = time
      lost = 0
      lastTickAt = time
      heavySteps = 0
      told = null
      waited = 0
      farFramesDue = 0
      shown = null
      othersShown = null
      painterShown = null
      stuckSince = null
      guard(() => {
        show(time)
        showPainter()
        showOthers()
      })
      tellPhones(time)
    }
    schedule()
  }

  // Who the next step is for. Whoever came and left again since the last one is in it this once, as somebody away, so a
  // world and the room's own list never disagree about who came in which place.
  function seatsNow() {
    const state = room.getState()
    const { house } = state
    const players = devicesOf(state)
    const came = arrivals.map(id => players.find(player => player.id === id) ?? { id, away: true })
    const seats = [...players.filter(({ id }) => !arrivals.includes(id)), ...came]
    arrivals = []
    // The house's camera has no seat, and is heard like one: in a game in front of a camera, and nowhere else.
    return house && liveGame(state)?.hasCamera ? [...seats, { id: HOUSE, away: house.doing === 'asleep' }] : seats
  }

  function step(time, livedAt) {
    const due = Math.floor((time - nextStepAt) / STEP_MS) + 1
    nextStepAt += due * STEP_MS
    let outcome = null
    for (let i = 0; i < Math.min(due, MAX_CATCH_UP_STEPS) && outcome === null; i++) {
      const began = now()
      const usedBefore = processorTime()
      round.late(video.delay, time < Math.max(video.until, silentUntil))
      outcome = round.step(slots.read(seatsNow(), livedAt, time), room.getState())
      const used = processorTime() - usedBefore
      heavySteps = used > MAX_STEP_MS ? heavySteps + 1 : 0
      if (heavySteps >= MAX_HEAVY_STEPS && outcome === null) {
        throw new Error(`${heavySteps} steps in a row were too heavy, the last one used ${Math.round(used)} ms`)
      }
      if (now() - began >= STEP_MS) {
        // Too slow to catch up. The rest of the server gets a turn first, and the round goes on slower.
        nextStepAt = now() + STEP_MS
        break
      }
    }
    show(livedAt)
    showPainter()
    const farFrames = Math.floor(round.tick * FAR_FRAMES_PER_SECOND / STEPS_PER_SECOND)
    if (farFrames > farFramesDue || outcome !== null) showOthers()
    farFramesDue = farFrames
    return outcome
  }

  function tick() {
    const time = now()
    const { stage: playing } = round ?? {}
    let ending = null
    let news = null
    if (round) {
      const livedAt = lived(time)
      // The TV's stream is gone: the round waits for it, for so long in all, and then goes on without it.
      if (!tv.here() && waited < TV_WAIT_MS) {
        waited += livedAt - lastTickAt
        nextStepAt = time + STEP_MS
      }
      // The game stands still (standstill.mjs), and what's pressed meanwhile counts for nothing after it.
      const { pause } = room.getState()
      if (pause) {
        if (pause.why === 'choosing') shown = null // The TV shows the games meanwhile, and needs a scene again.
        slots.pause()
        nextStepAt = time + STEP_MS
      }
      lastTickAt = livedAt
      if (time >= nextStepAt) {
        guard(() => {
          const outcome = step(time, livedAt)
          if (outcome !== null) ending = { type: 'world', stage: playing, outcome }
          else news = round.tell()
        })
      }
    }
    if (broken) {
      ending = broken
      broken = null
    }
    if (ending) {
      round = null
      finish(ending)
    } else {
      if (news !== null && news !== told) {
        told = news
        finish({ type: 'world', stage: playing, told: news })
      }
      tellPhones(time)
    }
    schedule()
  }

  return {
    sync,
    tick,
    // Why an input isn't taken, or null.
    input(id, connection, input, time) {
      if (!round) return 'not-live'
      if (input.round !== round.stage) return 'old-round'
      const paused = Boolean(room.getState().pause)
      const refused = slots.put(id, connection, input, lived(time), time, paused)
      if (refused === null && !paused) {
        const beforePause = slots.beforePause(id)
        guard(() => {
          const cue = round.intent(id, beforePause ? { ...input, beforePause: beforePause.button } : input, time)
          if (cue === null) return
          if (tv.here() && tv.unsent() === 0) tv.send('intent', cue)
          if (painter.here()) painter.send('intent', cue)
        })
        if (broken) schedule()
      }
      return refused
    },
    // This player's phone is gone, or another page of theirs took over: it holds nothing, and it needs its note again.
    letGo(id) {
      slots.clear(id)
      const last = noted.get(id)
      if (last) last.text = null
    },
    newScreen() {
      shown = null
      stuckSince = null
      if (round) guard(() => show(lived(now())))
      schedule()
    },
    // Somebody new is among the others: the next picture is a whole one.
    newOther() {
      othersShown = null
    },
    // The page that draws it is there, maybe in the middle of a round: everything at once.
    newPainter() {
      painterShown = null
      if (round) guard(showPainter)
      if (broken) schedule()
    },
    // From the TV about its video: `delay` ms, `still` while it shows nothing new, or a `word`, and then it's gone or there.
    // Whoever plays can't be hit by what they couldn't see: from when it stands still until they've found their way again.
    // In a hole of the Wi-Fi the TV can't say so, and its own canvas hears of nothing either. So for as long as its line is `silent` it's the same.
    // False when it's about any other round than the one that's on: then nothing was done.
    video({ round: of, delay, still, word, silent }, time = now()) {
      if (silent !== undefined) silentUntil = silent ? time + MAX_SILENT_MS : Math.min(silentUntil, time + FIND_AGAIN_MS) // Whatever the round: it's the line.
      if (!round || of !== round.stage) return false
      if (delay !== undefined) video.delay = Math.max(0, Math.min(MAX_VIDEO_DELAY_MS, delay))
      if (still !== undefined) video.until = time + (still ? MAX_BLIND_MS : FIND_AGAIN_MS / 2)
      if (word !== undefined && word !== 'shown') video = { delay: 0, until: word === 'none' ? -Infinity : time + FIND_AGAIN_MS }
      return true
    },
    isOn: () => round !== null,
    stop: () => sync(null),
  }
}
