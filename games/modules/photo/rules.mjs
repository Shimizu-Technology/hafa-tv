// Pure rules for Photo Reveal (`photo`).
//
// Core invariants:
// - The photo list shape is [{ id, kind: 'person'|'place'|'event', name, year|null }] with random ids.
//   The rules never see image bytes; the TV asks for photo(id, step) with step 0..4 only as far as the
//   current round has reached.
// - Secrecy before reveal:
//   - Neither `name`, `year`, `kind`, `rightIndex`, nor whether an answer was right leaves the server
//     before `phase === 'reveal'`.
//   - During `phase === 'blur'`, `tv()` receives ONLY the opaque `photoId` and current `photoStep`
//     (0..4), never `name` or any choice text.
//   - During `phase === 'blur'`, `phone()` receives ONLY the shuffled `choices` (4 strings for regular
//     players, 2 for Little players) with nothing marking the right one, and NEVER receives `photoId`.
//   - Points are awarded ONLY upon entering `phase === 'reveal'`, never on `act()`, so live scores on
//     screen can never give away whether an answer was right.
// - Usability:
//   - Distractors always come from other distinct answers of the same `kind` (person with person,
//     place with place, event with event). Any kind with fewer than 4 distinct names is skipped.
// - Live photo removal:
//   - `photos(state, { photos, seats, now, random })` (and optional `photos` on `advance`) immediately
//     removes hidden/deleted photos from the pool. If the active round's photo is removed during `blur`,
//     that round is dropped without points and replaced by another usable photo; if removed during
//     `reveal`, the game moves straight on so the removed photo leaves the TV at once.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const PHOTO_COUNTS = Object.freeze({
  p5: 5,
  p8: 8,
  p12: 12,
})
export const DEFAULT_PHOTOS = 8
export const KINDS = Object.freeze(['person', 'place', 'event'])
export const MIN_KIND_ANSWERS = 4
export const STEP_COUNT = 5
export const INTRO_MS = 5_000
// 4.5 s per clarity step (22.5 s total) + 6 s reveal keeps 3-8 player games 99-100% inside the
// 2:45-4:00 target band (max 233 s) while giving families an extra beat to enjoy the sharp photo.
export const STEP_MS = 4_500
export const REVEAL_MS = 6_000

// Points per clarity step (0 = blurriest .. 4 = clearest).
// 6 down to 2 (instead of 5 down to 1) ensures even a cautious player waiting all the way to step 4
// (100% accuracy -> 2.00 pts/round) beats a blind step-0 button-masher (25% * 6 = 1.50 pts/round).
// Little players get 2 choices and at most 3 points (3, 3, 3, 2, 2), so patient play (2.00) also beats
// blind step-0 guessing (50% * 3 = 1.50).
export const POINTS = Object.freeze([6, 5, 4, 3, 2])
export const LITTLE_POINTS = Object.freeze([3, 3, 3, 2, 2])

export const actions = Object.freeze({
  pick: Object.freeze({
    from: 'any',
    fields: Object.freeze({
      choice: Object.freeze({ min: 0, max: 3 }),
    }),
  }),
})

function nameKey(name) {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function normalizePhotos(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const kind = typeof item.kind === 'string' ? item.kind : ''
    const name = typeof item.name === 'string' ? item.name.trim().replace(/\s+/g, ' ') : ''
    if (!id || !KINDS.includes(kind) || !name || seen.has(id)) continue
    seen.add(id)
    // Intentionally omit `year` from internal state so it can never appear in any byte sent out.
    out.push({ id, kind, name })
  }
  return out
}

function distinctNamesByKind(pool) {
  const map = { person: new Map(), place: new Map(), event: new Map() }
  for (const photo of pool) {
    const key = nameKey(photo.name)
    if (!map[photo.kind].has(key)) map[photo.kind].set(key, photo.name)
  }
  return map
}

export function usablePhotos(raw) {
  const pool = normalizePhotos(raw)
  const byKind = distinctNamesByKind(pool)
  return pool.filter(photo => byKind[photo.kind].size >= MIN_KIND_ANSWERS)
}

function drawNextPhoto(pool, usedIds, usedNames, random) {
  const usedIdSet = new Set(usedIds)
  const usedNameSet = new Set(usedNames)
  const byKind = distinctNamesByKind(pool)
  const candidates = pool.filter(photo => !usedIdSet.has(photo.id) && byKind[photo.kind].size >= MIN_KIND_ANSWERS)
  if (candidates.length === 0) return null
  const freshNames = candidates.filter(photo => !usedNameSet.has(nameKey(photo.name)))
  const pickFrom = freshNames.length > 0 ? freshNames : candidates
  const chosen = shuffle(pickFrom, random)[0]
  const otherNames = [...byKind[chosen.kind].entries()]
    .filter(([key]) => key !== nameKey(chosen.name))
    .map(([, label]) => label)
  const decoys = shuffle(otherNames, random).slice(0, 3)
  const choices = shuffle([chosen.name, ...decoys], random)
  const littleDecoy = shuffle(decoys, random)[0]
  const littleChoices = shuffle([chosen.name, littleDecoy], random)
  return { photo: chosen, choices, littleChoices }
}

function remainingUsableCount(pool, usedIds) {
  const usedIdSet = new Set(usedIds)
  const byKind = distinctNamesByKind(pool)
  return pool.filter(photo => !usedIdSet.has(photo.id) && byKind[photo.kind].size >= MIN_KIND_ANSWERS).length
}

function participantsForRound(seats) {
  const active = whoPlays(seats)
  return active.length > 0 ? active : seats.map(seat => seat.id)
}

function finishGame(state, endedEarly = null) {
  return {
    state: {
      ...state,
      phase: 'over',
      endedEarly,
      dueAt: null,
    },
  }
}

function startRound(state, seats, now, random, { roundNumber = state.round + 1, replaced = false } = {}) {
  const drawn = drawNextPhoto(state.pool, state.usedIds, state.usedNames, random)
  if (!drawn) return finishGame(state, state.doneRounds === 0 ? 'no-photos' : 'out-of-photos')

  const remainingAfter = remainingUsableCount(state.pool, [...state.usedIds, drawn.photo.id])
  const total = Math.min(state.targetRounds, state.doneRounds + 1 + remainingAfter)
  const who = participantsForRound(seats)
  const little = littleOnes(seats).filter(id => who.includes(id))

  return {
    state: {
      ...state,
      phase: 'blur',
      round: roundNumber,
      total,
      usedIds: [...state.usedIds, drawn.photo.id],
      usedNames: [...state.usedNames, nameKey(drawn.photo.name)],
      dueAt: now + STEP_MS,
      roundData: {
        photoId: drawn.photo.id,
        kind: drawn.photo.kind,
        name: drawn.photo.name,
        choices: drawn.choices,
        littleChoices: drawn.littleChoices,
        who,
        little,
        clarity: 0,
        answers: {}, // playerId -> { choice, step, right }
        skipped: false,
        replaced,
        winners: [],
        roundPoints: {},
      },
    },
    window: true,
  }
}

function enterReveal(state, seats, now, { skipped = false } = {}) {
  const round = state.roundData
  const seatOrder = new Map(seats.map((seat, index) => [seat.id, index]))
  const points = {}
  const winners = []
  const nextStats = { ...state.stats }

  if (!skipped) {
    for (const id of round.who) {
      const ans = round.answers[id]
      if (!ans || !ans.right) continue
      const isLittle = round.little.includes(id)
      const pts = (isLittle ? LITTLE_POINTS : POINTS)[ans.step]
      points[id] = pts
      winners.push({ id, step: ans.step, points: pts })
      const prev = nextStats[id] ?? { right: 0, earlyHits: 0, points: 0, fastestStep: null }
      nextStats[id] = {
        right: prev.right + 1,
        earlyHits: prev.earlyHits + (ans.step <= 1 ? 1 : 0),
        points: prev.points + pts,
        fastestStep: prev.fastestStep === null ? ans.step : Math.min(prev.fastestStep, ans.step),
      }
    }
    winners.sort((a, b) => {
      if (a.step !== b.step) return a.step - b.step
      return (seatOrder.get(a.id) ?? 99) - (seatOrder.get(b.id) ?? 99)
    })
  }

  return {
    state: {
      ...state,
      phase: 'reveal',
      doneRounds: state.doneRounds + 1,
      stats: nextStats,
      dueAt: now + REVEAL_MS,
      roundData: {
        ...round,
        clarity: STEP_COUNT - 1,
        skipped,
        winners,
        roundPoints: points,
      },
    },
    ...(skipped ? {} : { points }),
    window: true,
  }
}

function reconcilePhotos(state, rawPhotos, seats, now, random) {
  if (state.phase === 'over') return { state }
  const nextPool = normalizePhotos(rawPhotos)
  const allowedIds = new Set(nextPool.map(photo => photo.id))
  const updated = { ...state, pool: nextPool }

  if (state.phase === 'intro') {
    const available = remainingUsableCount(nextPool, state.usedIds)
    if (available === 0) return finishGame(updated, 'no-photos')
    return {
      state: {
        ...updated,
        total: Math.min(state.targetRounds, available),
      },
    }
  }

  const currentId = state.roundData?.photoId
  if (!currentId || allowedIds.has(currentId)) {
    const remaining = remainingUsableCount(nextPool, state.usedIds)
    const inProgress = state.phase === 'blur' ? 1 : 0
    return {
      state: {
        ...updated,
        total: Math.min(state.targetRounds, state.doneRounds + inProgress + remaining),
      },
    }
  }

  // The active photo was hidden or deleted.
  if (state.phase === 'blur') {
    // Drop this round without points and immediately replace it with another usable photo.
    return startRound(updated, seats, now, random, { roundNumber: state.round, replaced: true })
  }

  // Removed during reveal: leave the photo immediately so it stops showing on the TV.
  if (state.doneRounds >= state.targetRounds) return finishGame(updated)
  return startRound(updated, seats, now, random)
}

export function start({ seats, options = {}, data = {}, photos: livePhotos, now, random }) {
  const source = Array.isArray(livePhotos) ? livePhotos : data.photos
  const pool = normalizePhotos(source)
  const usable = usablePhotos(pool)
  if (usable.length === 0) {
    throw new Error('photo: needs at least 4 distinct answers of the same kind')
  }
  const targetRounds = PHOTO_COUNTS[options.photos] ?? DEFAULT_PHOTOS
  const total = Math.min(targetRounds, usable.length)
  return {
    state: {
      phase: 'intro',
      targetRounds,
      total,
      round: 0,
      doneRounds: 0,
      pool,
      usedIds: [],
      usedNames: [],
      stats: {},
      endedEarly: null,
      dueAt: now + INTRO_MS,
      roundData: null,
    },
  }
}

export const deadline = state => state.dueAt

export function photos(state, { photos: livePhotos, seats, now, random }) {
  return reconcilePhotos(state, livePhotos, seats, now, random)
}

export function advance(state, { seats, now, random, photos: livePhotos }) {
  let cur = state
  if (Array.isArray(livePhotos)) {
    const sync = reconcilePhotos(cur, livePhotos, seats, now, random)
    if (sync.window || sync.state.phase === 'over') return sync
    cur = sync.state
  }

  if (cur.phase === 'intro') {
    return startRound(cur, seats, now, random, { roundNumber: 1 })
  }

  if (cur.phase === 'blur') {
    const round = cur.roundData
    if (round.clarity + 1 < STEP_COUNT) {
      // Advance sharpness step without bumping stageNumber so in-flight phone taps stay valid.
      return {
        state: {
          ...cur,
          dueAt: now + STEP_MS,
          roundData: {
            ...round,
            clarity: round.clarity + 1,
          },
        },
      }
    }
    return enterReveal(cur, seats, now)
  }

  if (cur.phase === 'reveal') {
    if (cur.doneRounds >= cur.targetRounds) return finishGame(cur)
    return startRound(cur, seats, now, random)
  }

  return { state: cur }
}

export function act(state, { seats, player, action, now }) {
  if (action.type !== 'pick') return { refuse: 'unknown' }
  if (state.phase !== 'blur' || !state.roundData) return { refuse: 'not-now' }

  const round = state.roundData
  if (!round.who.includes(player.id)) return { refuse: 'not-you' }
  if (Object.hasOwn(round.answers, player.id)) return { refuse: 'already' }

  const isLittle = round.little.includes(player.id)
  const choices = isLittle ? round.littleChoices : round.choices
  if (action.choice < 0 || action.choice >= choices.length) return { refuse: 'bad-choice' }

  const pickedName = choices[action.choice]
  const right = nameKey(pickedName) === nameKey(round.name)
  const answers = {
    ...round.answers,
    [player.id]: { choice: action.choice, step: round.clarity, right },
  }
  const next = {
    ...state,
    roundData: { ...round, answers },
  }

  // Reply never says whether the pick was right or wrong.
  const reply = { choice: action.choice, step: round.clarity }
  if (allDone(seats, round.who, id => Object.hasOwn(answers, id))) {
    return { ...enterReveal(next, seats, now), reply }
  }
  return { state: next, reply }
}

export function seat(state, { seats, player, change, now }) {
  let cur = state
  if ((change === 'left' || change === 'removed') && Object.hasOwn(cur.stats, player.id)) {
    const nextStats = { ...cur.stats }
    delete nextStats[player.id]
    cur = { ...cur, stats: nextStats }
  }
  if (cur.phase !== 'blur' || !cur.roundData) return { state: cur }
  const round = cur.roundData
  if (allDone(seats, round.who, id => Object.hasOwn(round.answers, id))) {
    return enterReveal(cur, seats, now)
  }
  return { state: cur }
}

export function skip(state, { seats, now, random }) {
  if (state.phase === 'intro') return startRound(state, seats, now, random, { roundNumber: 1 })
  if (state.phase === 'blur') return enterReveal(state, seats, now, { skipped: true })
  return { refuse: 'not-now' }
}

function visibleWinners(winners, seats) {
  const presentIds = new Set(seats.map(seat => seat.id))
  return winners.filter(entry => presentIds.has(entry.id))
}

export function tv(state, { seats }) {
  if (state.phase === 'intro') {
    return {
      pill: `${state.total} photos`,
      phase: 'intro',
      total: state.total,
      pointsLadder: POINTS,
      durationMs: INTRO_MS,
    }
  }

  const round = state.roundData
  if (!round || state.phase === 'over') {
    return {
      pill: 'Photo Reveal',
      phase: 'over',
      total: state.total,
    }
  }

  const pill = `Photo ${state.round} of ${state.total}`
  if (state.phase === 'blur') {
    // Strictly NO name, kind, year, or choice text sent to the TV before reveal.
    return {
      pill,
      phase: 'blur',
      round: state.round,
      total: state.total,
      photoId: round.photoId,
      photoStep: round.clarity,
      stepCount: STEP_COUNT,
      pointsNow: POINTS[round.clarity],
      pointsLadder: POINTS,
      replaced: round.replaced,
      done: Object.keys(round.answers),
      durationMs: STEP_MS,
    }
  }

  const winners = visibleWinners(round.winners, seats)
  const points = Object.fromEntries(winners.map(entry => [entry.id, entry.points]))
  return {
    pill,
    phase: 'reveal',
    round: state.round,
    total: state.total,
    photoId: round.photoId,
    photoStep: STEP_COUNT - 1,
    stepCount: STEP_COUNT,
    name: round.name,
    kind: round.kind,
    skipped: round.skipped,
    winners,
    points,
    durationMs: REVEAL_MS,
  }
}

export function phone(state, { seats, player }) {
  if (state.phase === 'intro') {
    return {
      pill: `${state.total} photos`,
      phase: 'intro',
      total: state.total,
      pointsLadder: player.little ? LITTLE_POINTS : POINTS,
      durationMs: INTRO_MS,
    }
  }

  const round = state.roundData
  if (!round || state.phase === 'over') {
    return {
      pill: 'Photo Reveal',
      phase: 'over',
      total: state.total,
    }
  }

  if (!round.who.includes(player.id)) return null

  const pill = `Photo ${state.round} of ${state.total}`
  const isLittle = round.little.includes(player.id)
  const choices = isLittle ? round.littleChoices : round.choices
  const ladder = isLittle ? LITTLE_POINTS : POINTS
  const mine = round.answers[player.id] ?? null

  if (state.phase === 'blur') {
    // Strictly NO photoId, name, kind, year, rightIndex, or right/wrong flag before reveal.
    const activeCount = round.who.filter(id => seats.some(s => s.id === id && !s.away)).length
    return {
      pill,
      phase: 'blur',
      round: state.round,
      total: state.total,
      photoStep: round.clarity,
      stepCount: STEP_COUNT,
      pointsNow: ladder[round.clarity],
      pointsLadder: ladder,
      choices,
      picked: mine ? mine.choice : null,
      pickedStep: mine ? mine.step : null,
      answeredCount: Object.keys(round.answers).length,
      playerCount: activeCount,
      replaced: round.replaced,
      durationMs: STEP_MS,
    }
  }

  const rightIndex = choices.findIndex(choice => nameKey(choice) === nameKey(round.name))
  const winners = visibleWinners(round.winners, seats)
  return {
    pill,
    phase: 'reveal',
    round: state.round,
    total: state.total,
    name: round.name,
    kind: round.kind,
    skipped: round.skipped,
    choices,
    rightIndex,
    picked: mine ? mine.choice : null,
    pickedStep: mine ? mine.step : null,
    gotRight: Boolean(mine && mine.right && !round.skipped),
    earned: round.roundPoints[player.id] ?? 0,
    winners,
    durationMs: REVEAL_MS,
  }
}

export function finished(state) {
  if (state.phase !== 'over') return null
  const entries = Object.entries(state.stats)
  if (state.endedEarly === 'no-photos' && entries.length === 0) {
    return { moment: { text: 'No more photos left to play' } }
  }
  if (entries.length === 0) {
    return { moment: { text: 'Tough photos this round!' } }
  }
  const bestPoints = Math.max(...entries.map(([, stat]) => stat.points))
  if (bestPoints === 0) {
    return { moment: { text: 'Tough photos this round!' } }
  }
  const top = entries.filter(([, stat]) => stat.points === bestPoints)
  if (top.length > 1) {
    return { moment: { text: 'Neck and neck to the last photo!' } }
  }
  const [, best] = top[0]
  if (state.doneRounds > 0 && best.right === state.doneRounds) {
    return { moment: { text: 'Didn’t miss a single photo!' } }
  }
  if (best.earlyHits >= 2) {
    return { moment: { text: 'Spotted them right in the blur!' } }
  }
  return { moment: { text: 'Sharpest eyes in the room!' } }
}
