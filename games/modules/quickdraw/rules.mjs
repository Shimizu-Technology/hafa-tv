// Both players share one cue and one capture clock. The body base owns the camera, count-in, pauses and rest.
// Seven fixed slots keep a walk-out from extending a round indefinitely.
import { bodyGame, clamp, steps } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { already, calmPose, changedPlayer, CLAP, crossed, DUCK, DUELS, FISH, HOP, jumpedEarly, motion, openedClap, opensWider, OPPOSITE, progress, readPose, STRETCH, supported } from './moves.mjs'

export const SLOT_MS = 9_500
export const SECONDS = 69
export const [WAIT, FAKE, GO, REPLAY, END] = [0, 1, 2, 3, 4]
export const [RESET, READY, EARLY, TWICE, OUT, HIT, RETURNING] = [0, 1, 2, 3, 4, 5, 6]
export const [NO_POINT, LEFT, RIGHT, DRAW] = [0, 1, 2, 3]
export const TIE_MS = 60
export const TV_DELAY_MS = 100
const REACTION_MS = 2_040
const LAST_PICTURE_MS = 880 // 500 ms old plus two looks at 6/s and a server tick to confirm it.
const AMBIGUOUS_MS = 125 // Neither a foul nor a hit at the uncertain edge of the TV cue.
const BACK_MS = 1_300
const GONE_MS = 420
const QUIET_MS = 530
const AGREEMENT_MS = 525
const SAME_MS = 245
const MOST_CROSS_MS = 545
const PEEK_MS = 1_050
const WORLD_MS = 143_000
const OPENING_PACE = [1760, 1530]
const HOP_CREDIT_MS = 230

function paceOffsets(random) {
  const bag = [150, -145, -55, 130, -220]
  const easy = bag.splice(random() < 0.5 ? 0 : 3, 1)[0]
  const offsets = []
  while (bag.length) offsets.push(bag.splice(Math.floor(random() * bag.length), 1)[0])
  offsets.splice(random() < 0.5 ? 3 : 4, 0, easy)
  return offsets
}

function rivalTime(round, n) {
  const recent = round.pace.slice(-3).sort((a, b) => a - b)
  const middle = recent[Math.floor(recent.length / 2)]
  const aim = n < 2 || middle === undefined
    ? (OPENING_PACE[n] ?? 1390) + (round.little ? 235 : 0)
    : middle + round.offsets[n - 2]
  if (n === 1 && middle !== undefined) return Math.max(clamp(aim, 180, REACTION_MS), middle + 160)
  return clamp(aim, 180, REACTION_MS)
}

const tick = ms => steps(ms) * STEP_MS
const hundredths = ms => Math.round(ms / 10)
const newTrack = () => ({ at: -Infinity, first: Infinity, gone: null, pose: null, changedAt: null, stance: null, standing: false })
const newLane = () => ({
  rest: null, calm: null, armed: false, retry: false, clapOpen: null, strikes: 0, early: null, bad: null, last: null, candidate: null,
  hit: null, entered: false, observedAt: -Infinity, history: [],
})

export function beginRound({ people, little, random, best = null }) {
  const side = random() < 0.5 ? -1 : 1
  const gullFirst = random() < 0.5
  return {
    people, little, pace: [], tracks: Array.from({ length: people }, newTrack),
    plan: DUELS.map((kind, i) => ({
      kind, fake: i === 0 ? 0 : i < 3 ? 1 + Number((i === 1) !== gullFirst) : Math.floor(random() * 3), turn: tick(3_480 + random() * 1_185),
      fakeLead: tick(1160 + random() * 900),
      side: people === 1 ? [side * (i % 2 ? -1 : 1)] : [-1, 1],
    })),
    offsets: people === 1 ? paceOffsets(random) : [],
    n: -1, at: 0, duel: null, phase: WAIT, best, wet: [0, 0], score: [0, 0], recovered: false, over: false,
  }
}

function open(round, n, at) {
  const start = n * SLOT_MS
  const { kind, fake, turn, fakeLead, side } = round.plan[n]
  round.n = n
  round.phase = WAIT
  round.duel = {
    start, changed: at, kind, side: [...side], fake, bot: round.people === 1 ? rivalTime(round, n) : null,
    cue: start + turn, fakeAt: start + turn - fakeLead,
    // A leg move is decided once, before its preview. Until then show the seated version.
    peek: false, moves: round.tracks.map(() => kind === HOP ? STRETCH : kind),
    lanes: round.tracks.map(newLane), verdict: NO_POINT, times: [-1, -1], replay: [],
  }
}

function look(track, place, at, measureBefore) {
  if (!place.here) {
    track.gone ??= at
    if (at - track.gone >= GONE_MS) track.first = Infinity
    return null
  }
  if (at - place.seenAt > LAST_PICTURE_MS || place.seenAt <= track.at) return null
  const pose = readPose(place)
  if (pose === null) return null
  const time = place.seenAt
  const came = time - track.at > LAST_PICTURE_MS || track.first === Infinity
  track.gone = null
  if (came) {
    track.first = time
    track.pose = pose
    track.changedAt = null
    track.stance = null
    track.standing = false
  }
  const different = changedPlayer(track.pose, pose)
  if (!different) track.changedAt = null
  else track.changedAt ??= time
  const replaced = different && time - track.changedAt >= 330
  if (replaced) {
    // Drop the old person's size and neutral origin before any move is compared.
    Object.assign(track, { first: time, pose, changedAt: null, standing: false, stance: null })
  }
  track.at = time
  // Classify only during the warning and after a steady posture. A duck on "go" must not turn into a chair.
  if (!different && time < measureBefore) {
    const last = track.stance
    if (!last || last.stands !== pose.stands || Math.abs(last.top - pose.top) > pose.torso * 0.13) {
      track.stance = { at: time, stands: pose.stands, top: pose.top }
    } else if (time - last.at >= 500) track.standing = last.stands
  } else track.stance = null
  return { at: time, pose, points: place.points, newFace: came || replaced, uncertain: different }
}

function same(a, b) {
  return a === b || a.every((one, i) => one === b[i] || (one && b[i] && one[0] === b[i][0] && one[1] === b[i][1]))
}

function agrees(first, now) {
  const age = now.at - first.at
  return age >= 25 && age <= AGREEMENT_MS && (age >= SAME_MS || !same(first.pose.joints, now.pose.joints))
}

function getReady(lane, now, kind, way) {
  if (lane.armed) return
  if (!lane.calm || motion(now.pose, lane.calm.anchor.pose) > 0.24) lane.calm = { anchor: now, looks: [] }
  const { anchor, looks } = lane.calm
  looks.push(now)
  if (looks.length > 22) looks.shift()
  if (now.at - anchor.at < QUIET_MS) return
  const pose = calmPose(looks)
  if (already(kind, way, pose)) return
  lane.armed = true
  lane.rest = { ...anchor, pose }
  lane.retry = false
  lane.last = null
  lane.early = null
}

function resetLane(lane) {
  Object.assign(lane, { calm: null, armed: false, retry: false, clapOpen: null, early: null, bad: null, last: null, candidate: null })
}

function earlyStart(lane, now) {
  if (!lane.early || now.at - lane.early.at > AGREEMENT_MS) lane.early = now
  else if (agrees(lane.early, now)) {
    const bad = { before: lane.rest, after: lane.early }
    resetLane(lane)
    lane.bad = bad
    lane.strikes += 1
  }
}

function judge(lane, track, now, duel, i) {
  if (!now) return
  if (now.newFace && !lane.hit) {
    // Keep a confirmed hit, but never take a lift between two different people to be one person's move.
    resetLane(lane)
    lane.entered = false
    lane.observedAt = -Infinity
    lane.strikes = 0
  }
  if (now.uncertain || lane.hit) return

  const cue = duel.cue + TV_DELAY_MS
  const from = cue + AMBIGUOUS_MS
  const until = cue + REACTION_MS
  lane.entered ||= track.first <= duel.cue - BACK_MS && now.at >= duel.cue - 220 && now.at <= until
  if (lane.strikes >= 2) return
  const early = lane.armed && jumpedEarly(now.pose, lane.rest.pose)
  if (now.at < cue - AMBIGUOUS_MS) {
    if (early) earlyStart(lane, now)
    else lane.early = null
  } else if (now.at < from && early) {
    // There's no reliable order between this move and the cue. Let them lower their hands and try again.
    resetLane(lane)
    lane.retry = true
  }

  if (now.at <= cue - AMBIGUOUS_MS || (lane.retry && now.at >= from && now.at < until)) {
    getReady(lane, now, duel.moves[i], duel.side[i])
  }
  if (!lane.entered || !lane.armed) return
  const { pose } = now
  const kind = duel.moves[i]
  if (kind === CLAP && !lane.candidate && opensWider(pose, (lane.clapOpen ?? lane.rest).pose)) {
    lane.clapOpen = now
    lane.last = null
  }
  const reference = lane.clapOpen ?? lane.rest
  const value = progress(kind, duel.side[i], pose, reference.pose)
  if (value === null) return

  const sample = { ...now, value }
  const last = lane.last
  lane.last = sample
  const candidate = lane.candidate
  if (value < 1) {
    if (candidate && duel.moves[i] === CLAP && agrees(candidate.after, sample) && openedClap(candidate.after.pose, pose)) {
      lane.hit = candidate
    }
    lane.candidate = null
    return
  }
  if (candidate) {
    if (agrees(candidate.after, sample)) lane.hit = { ...candidate, after: sample }
    else if (sample.at - candidate.after.at > AGREEMENT_MS) lane.candidate = null
    return
  }
  if (!last || sample.at - last.at > MOST_CROSS_MS) return
  const time = crossed(last, sample)
  if (time === null || time < from || time > until) return
  const before = lane.history.find(look => look.at >= time - 270 && look.at <= last.at) ?? last
  const hit = { time, before, after: sample }
  // Body gestures already use independent landmarks. Allow a single well-supported look at a short hop or bow.
  if (kind === HOP || ((kind === DUCK || kind === OPPOSITE) && value >= 1.18) ||
    (sample.at - last.at >= 140 && supported(kind, duel.side[i], pose, reference.pose))) lane.hit = hit
  else lane.candidate = hit
}

const fresh = (track, at) => at - track.at <= LAST_PICTURE_MS && (track.gone === null || at - track.gone < GONE_MS)

const packed = points => points?.map(p => p ? clamp(Math.round(p[1] / 10), 0, 65) * 100 + clamp(Math.round(p[0] / 10), 0, 99) : -1) ?? []

export function winner(a, b) {
  if (a === null) return b === null ? NO_POINT : RIGHT
  if (b === null) return LEFT
  if (Math.abs(a - b) <= TIE_MS) return DRAW
  return a < b ? LEFT : RIGHT
}

function decide(round, at, cancelled = false) {
  const { duel } = round
  const { lanes, bot } = duel
  const cue = duel.cue + TV_DELAY_MS
  const hits = lanes.map(lane => lane.hit?.time ?? null)
  let timed = hits
  const active = (lane, i) => lane.entered && fresh(round.tracks[i], at)
  const forfeits = lanes.map((lane, i) => lane.strikes >= 2 && active(lane, i))
  const awarded = lanes.map((lane, i) => lane.strikes < 2 && lane.rest && active(lane, i))
  let verdict = NO_POINT
  if (!cancelled) {
    if (round.people === 1) {
      const [hit] = hits
      // A covered but unarmed lane (hands already up, for example) loses to the villager.
      const visible = active(lanes[0], 0) && lanes[0].observedAt >= cue + Math.max(1320, Math.min(1640, bot))
      if (hit !== null || forfeits[0] || visible) {
        hits[1] = cue + bot
        verdict = winner(hit, hits[1])
        if (hit !== null) round.pace.push(hit - cue)
      }
    } else {
      timed = hits.map((hit, i) => hit !== null && duel.moves[i] === HOP && duel.moves[1 - i] === STRETCH
        ? Math.max(cue, hit - HOP_CREDIT_MS) : hit)
      verdict = winner(...timed)
      if (verdict === NO_POINT && forfeits[0] !== forfeits[1]) {
        if (forfeits[0] && awarded[1]) verdict = RIGHT
        if (forfeits[1] && awarded[0]) verdict = LEFT
      }
    }
  }
  if (verdict === LEFT || verdict === RIGHT) {
    round.score[verdict - 1] += 1
    round.wet[2 - verdict] += 1
  } else if (verdict === DRAW) round.wet = round.wet.map(n => n + 1)

  const moment = Math.min(...hits.filter(Number.isFinite))
  const taken = Number.isFinite(moment) ? moment : at - LAST_PICTURE_MS
  duel.times = cancelled ? [-1, -1] : [0, 1].map(i => timed[i] == null ? -1 : hundredths(timed[i] - cue))
  if (round.people === 1 && duel.times[0] >= 0) round.best = Math.min(round.best ?? Infinity, duel.times[0])
  duel.replay = lanes.map(lane => {
    const before = lane.history.findLast(look => look.at <= taken) ?? lane.history[0]
    const after = lane.history.find(look => look.at >= taken) ?? lane.history.at(-1)
    const move = !cancelled && (lane.hit || lane.bad)
    return [packed((move?.before ?? before)?.points), packed((move?.after ?? after)?.points)]
  })
  duel.verdict = verdict
  duel.changed = at
  round.phase = REPLAY
}

export function playRound(round, places, { at }) {
  round.at = at
  if (round.over) return
  const n = Math.min(DUELS.length - 1, Math.floor(at / SLOT_MS))
  if (n !== round.n) open(round, n, at)
  const { duel } = round
  if (round.recovered) {
    round.recovered = false
    round.tracks = round.tracks.map(newTrack)
    if (round.phase !== REPLAY && round.phase !== END) {
      const nextCue = tick(Math.max(duel.cue, at + 1_820))
      if (nextCue > duel.start + SLOT_MS - REACTION_MS - LAST_PICTURE_MS - 1_800) decide(round, at, true)
      else {
        open(round, n, at)
        Object.assign(round.duel, { cue: nextCue, fakeAt: Infinity })
      }
    }
    return
  }

  const seen = places.map((place, i) => look(round.tracks[i], place, at, duel.cue - 220))
  if (at >= DUELS.length * SLOT_MS) {
    if (round.phase !== END) duel.changed = at
    round.phase = END
    return
  }
  if (round.phase === REPLAY) return
  if (!duel.peek && at >= duel.changed + PEEK_MS) {
    duel.peek = true
    duel.moves = round.tracks.map(track => duel.kind === HOP && !track.standing ? STRETCH : duel.kind)
    if (round.people === 1 && [FISH, STRETCH].includes(duel.moves[0])) {
      const visible = seen[0]?.pose.arms.filter(arm => arm.handX !== null)
      if (visible?.length === 1) duel.side[0] = Math.sign(visible[0].shoulderX)
    }
  }

  duel.lanes.forEach((lane, i) => {
    const now = seen[i]
    if (!now) return
    const track = round.tracks[i]
    // A missing wrist can't say the player refused to move. In a one-hand round a visible other arm is enough.
    const usable = progress(duel.moves[i], duel.side[i], now.pose, lane.rest?.pose ?? now.pose)
    judge(lane, track, now, duel, i)
    if (lane.entered && usable !== null && now.pose.arms.some(arm => arm.wrist !== null) && !now.uncertain && now.at <= duel.cue + TV_DELAY_MS + REACTION_MS) lane.observedAt = now.at
    // Keep only the pictures near a decision, and keep both of a confirmed move separately for slow motion.
    lane.history = lane.history.filter(look => look.at >= now.at - 1_100)
    lane.history.push(now)
  })

  const live = duel.lanes.some((lane, i) => round.tracks[i].first <= duel.cue - BACK_MS && fresh(round.tracks[i], at))
  if (at >= duel.cue + TV_DELAY_MS + REACTION_MS + LAST_PICTURE_MS) decide(round, at)
  else if (at >= duel.cue && (round.phase === GO || live)) round.phase = GO
  else if (at >= duel.fakeAt && at < duel.fakeAt + 680 && duel.fake && live) round.phase = FAKE
  else round.phase = WAIT
}

export function showRound(round) {
  if (!round.duel) return []
  const { duel, phase, tracks } = round
  const flags = duel.lanes.map((lane, i) => {
    const track = tracks[i]
    if (lane.hit) return HIT
    if (!fresh(track, round.at)) return OUT
    if (track.first > duel.cue - BACK_MS) return RETURNING
    if (lane.strikes >= 2) return TWICE
    if (lane.strikes === 1 && !lane.armed) return EARLY
    return lane.armed ? READY : RESET
  })
  return [round.n, phase, duel.moves, duel.side, flags, round.score, round.wet, duel.verdict,
    duel.times, round.best ?? -1, phase >= GO ? hundredths(duel.cue) : -1, hundredths(duel.changed),
    duel.replay, tracks.map(track => track.standing ? 0 : 1), phase === FAKE ? duel.fake : 0, duel.peek ? 1 : 0]
}

const game = bodyGame({
  sit: true,
  seconds: SECONDS,
  unit: ['duel', 'duels'],
  begin: beginRound,
  play: playRound,
  show: showRound,
  isDone: round => round.over,
  result: ({ people, score, best }) => ({ score: people === 1 ? score[0] : Math.max(...score), each: score, best, solo: people === 1 }),
  line(results) {
    const { each: [a, b], solo, best } = results.at(-1)
    const won = a === b ? 'A tie!' : solo ? (a > b ? 'You beat the village!' : 'The village wins!') : (a > b ? 'Left side wins!' : 'Right side wins!')
    return solo && best !== null ? won + ' Your best: ' + (best / 100).toFixed(2) + ' s' : won
  },
})

export const { body, actions, deadline, act, seat, skip, tv, phone, finished, frame, scene, over } = game

export function start(context) {
  const opening = game.start(context)
  return { ...opening, state: { ...opening.state, eveningBest: context.kept?.best ?? null } }
}

export function advance(state, context) {
  const next = game.advance(state, context)
  const result = state.step === 'play' ? context.outcome?.result : null
  if (!result?.solo || result.best === null) return next
  return { ...next, state: { ...next.state, eveningBest: result.best }, keep: { best: result.best } }
}

export function world(state, context) {
  const live = game.world(state, context)
  if (live?.round && live.round.people === 1) {
    live.round.best = state.eveningBest
  }
  return live
}

export function step(state, inputs, random, room) {
  if (state.kind === 'play') {
    if (state.step * STEP_MS >= WORLD_MS) state.round.over = true
    if (state.still) state.round.recovered = true
  }
  return game.step(state, inputs, random, room)
}
