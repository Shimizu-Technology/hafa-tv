// Pure rules for Photo Reveal (`photo`).
//
// Core invariants:
// - Photo list contract (shared with Guess the Year):
//   - `start({ seats, options, photos, used, now, random })` reads ONLY `photos`, an array of
//     `{ id, kind: 'person'|'place'|'event', name, year|null }` with random opaque `id`s (never `data.photos`).
//   - `checkPhotos(list, now)` returns `{ ok: true, reason: null }` or `{ ok: false, reason }`.
//   - With no usable list, `start` ends kindly instead of throwing.
//   - No duplicate in-game intro: the room's own how-to screen precedes start, so round 1 begins at once.
// - Secrecy before reveal:
//   - Four guessing steps (`photoStep` 0..3: longest side 12, 24, 48, 96 px). The sharp image (`photoStep` 4)
//     is requested ONLY at reveal.
//   - Before `phase === 'reveal'`, neither `name`, `year`, `rightIndex`, nor right/wrong leaves the server.
//   - During `blur`, `tv()` receives ONLY opaque `photoId`, `photoStep` (0..3), and kind-specific prompt
//     wording (`Who is it?`, `Where is it?`, `What’s the event?`); never any answer or choice text.
//   - During `blur`, `phone()` receives ONLY uniformly shuffled `choices` (4 for regular, 2 for Little)
//     and never `photoId`. Points are awarded ONLY on entering `reveal`.
//   - Little players are never marked on the TV (not even indirectly via capped per-round point badges).
//   - One spelling per name in the whole game (`normalizePhotos`), by the same comparison (`gameNameKey`) that
//     decides whether two photos show the same person, so how a choice is written says nothing.
// - Anti-gaming selection:
//   - Pick the answer evenly among names of a kind that still have unused photos (ignoring earlier answers
//     and ignoring how many photos each name has). Pick wrong choices from that same active group first.
//   - Prefer kinds with >= 4 active names (exact 25% blind odds); allow at most 1 grace round per kind
//     at 3 active names and cap rounds when few names exist so memory tricks never beat waiting until sure.
// - Live photo removal:
//   - `photos(state, { photos, seats, now, random })` (and optional `photos` on `advance`) drops the
//     active `blur` round without points and replaces it if the current photo is removed OR if a shown
//     wrong-choice name is completely removed from the pool; during `reveal` it advances immediately.

import { gameNameKey } from '../../../game-names.mjs'
import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const PHOTO_COUNTS = Object.freeze({
  p5: 5,
  p8: 8,
  p12: 12,
})
export const DEFAULT_PHOTOS = 8
export const KINDS = Object.freeze(['person', 'place', 'event'])
export const MIN_KIND_ANSWERS = 4
export const MAX_PHOTO_NAME_LETTERS = 80
export const GUESS_STEPS = 4 // Blur steps 0..3 (12, 24, 48, 96 px); step 4 (sharp) only at reveal.
export const REVEAL_STEP = 4
export const STEP_MS = 5_500 // 4 steps * 5.5 s = 22 s guessing window.
export const REVEAL_MS = 6_000

// Points per guessing step (0 = blurriest .. 3 = clearest blur).
// Waiting until step 3 (100% -> 2.00 pts) beats blind/trick step-0 tapping (25% * 5 = 1.25 pts;
// even on 4-people-1-photo-each capped to 2 rounds, 29.2% * 5 = 1.46 pts < 2.00).
// Little players get 2 choices and at most 3 points (50% * 3 = 1.50 blind < 2.00 waiting until sure).
export const POINTS = Object.freeze([5, 4, 3, 2])
export const LITTLE_POINTS = Object.freeze([3, 3, 2, 2])

export const KIND_PROMPTS = Object.freeze({
  person: 'Who is it?',
  place: 'Where is it?',
  event: 'What’s the event?',
})

export const actions = Object.freeze({
  pick: Object.freeze({
    from: 'any',
    fields: Object.freeze({
      choice: Object.freeze({ min: 0, max: 3 }),
    }),
  }),
})

function cleanPhotoName(raw) {
  if (typeof raw !== 'string') return ''
  const normalized = raw.normalize('NFC').trim().replace(/\s+/g, ' ')
  if (!normalized) return ''
  const chars = [...normalized]
  return chars.length <= MAX_PHOTO_NAME_LETTERS
    ? normalized
    : chars.slice(0, MAX_PHOTO_NAME_LETTERS).join('').trim()
}

const nameKey = name => gameNameKey(cleanPhotoName(name))

export function normalizePhotos(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  const spelling = new Map() // kind and nameKey -> how that name is written in the whole game
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const kind = typeof item.kind === 'string' ? item.kind : ''
    const name = cleanPhotoName(item.name)
    if (!id || !KINDS.includes(kind) || !name || seen.has(id)) continue
    seen.add(id)
    // One spelling for each name, whichever photo it comes from. A choice that's written as on one photo and
    // not as on another would say which photo is on the TV.
    const same = `${kind} ${nameKey(name)}`
    if (!spelling.has(same)) spelling.set(same, name)
    // Intentionally omit `year` from internal state so it can never appear in any byte sent out.
    out.push({ id, kind, name: spelling.get(same) })
  }
  return out
}

function kindStats(pool, usedIds) {
  const usedIdSet = new Set(usedIds)
  const result = {}
  for (const kind of KINDS) {
    const allNames = new Map() // key -> display name
    const unusedByName = new Map() // key -> photo[]
    for (const photo of pool) {
      if (photo.kind !== kind) continue
      const key = nameKey(photo.name)
      if (!allNames.has(key)) allNames.set(key, photo.name)
      if (!usedIdSet.has(photo.id)) {
        const bucket = unusedByName.get(key)
        if (bucket) bucket.push(photo)
        else unusedByName.set(key, [photo])
      }
    }
    result[kind] = { allNames, unusedByName }
  }
  return result
}

export function usablePhotos(raw) {
  const pool = normalizePhotos(raw)
  const stats = kindStats(pool, [])
  return pool.filter(photo => stats[photo.kind].allNames.size >= MIN_KIND_ANSWERS)
}

export function checkPhotos(list, _now) {
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, reason: 'no-photos' }
  }
  if (usablePhotos(list).length === 0) {
    return { ok: false, reason: 'too-few-answers' }
  }
  return { ok: true, reason: null }
}

const MORE = Object.freeze({
  person: Object.freeze(['person', 'people']),
  place: Object.freeze(['place', 'places']),
  event: Object.freeze(['event', 'events']),
})

// What's missing when checkPhotos says no: the kind that already has the most different names.
export function photosNeeded(list) {
  const stats = kindStats(normalizePhotos(list), [])
  const kind = KINDS.reduce((best, next) => (stats[next].allNames.size > stats[best].allNames.size ? next : best))
  const more = MIN_KIND_ANSWERS - stats[kind].allNames.size
  return { more, what: `photos of ${more} more ${MORE[kind][more === 1 ? 0 : 1]}` }
}

// Upper bound on remaining playable rounds without repeating photos or letting low-name elimination
// push blind odds near waiting-until-sure.
export function playableRoundsLeft(pool, usedIds, lowKindUsed) {
  const stats = kindStats(pool, usedIds)
  const usedLow = new Set(lowKindUsed)
  let total = 0
  for (const kind of KINDS) {
    const { allNames, unusedByName } = stats[kind]
    if (allNames.size < MIN_KIND_ANSWERS) continue
    const activeCount = unusedByName.size
    if (activeCount < 3) continue
    if (activeCount === 3) {
      if (!usedLow.has(kind)) total += 1
      continue
    }
    let unusedCount = 0
    for (const bucket of unusedByName.values()) unusedCount += bucket.length
    total += Math.max(0, unusedCount - 3) + (usedLow.has(kind) ? 0 : 1)
  }
  return total
}

export function drawNextPhoto(pool, usedIds, lowKindUsed, eveningUsed, random) {
  const stats = kindStats(pool, usedIds)
  const usedLow = new Set(lowKindUsed)
  const eveningSet = new Set(eveningUsed)
  const eveningOrder = new Map(eveningUsed.map((id, i) => [id, i]))

  // First try kinds where >= 4 names have photos not yet shown this evening: both the answer and
  // all 3 wrong choices come from that fresh group so Game 2 avoids repeats while staying un-gameable.
  const freshStats = {}
  for (const kind of KINDS) {
    const freshByName = new Map()
    for (const [key, bucket] of stats[kind].unusedByName.entries()) {
      const fresh = bucket.filter(photo => !eveningSet.has(photo.id))
      if (fresh.length > 0) freshByName.set(key, fresh)
    }
    freshStats[kind] = freshByName
  }

  const tier0Fresh = KINDS.filter(kind =>
    stats[kind].allNames.size >= MIN_KIND_ANSWERS && freshStats[kind].size >= MIN_KIND_ANSWERS)
  const tier1 = KINDS.filter(kind =>
    stats[kind].allNames.size >= MIN_KIND_ANSWERS && stats[kind].unusedByName.size >= MIN_KIND_ANSWERS)
  const tier2 = KINDS.filter(kind =>
    stats[kind].allNames.size >= MIN_KIND_ANSWERS &&
    stats[kind].unusedByName.size === 3 &&
    !usedLow.has(kind))

  const useFreshOnly = tier0Fresh.length > 0
  const eligibleKinds = useFreshOnly ? tier0Fresh : (tier1.length > 0 ? tier1 : tier2)
  if (eligibleKinds.length === 0) return null

  const kind = shuffle(eligibleKinds, random)[0]
  const usedLowRound = !useFreshOnly && tier1.length === 0
  const { allNames } = stats[kind]
  const activeMap = useFreshOnly ? freshStats[kind] : stats[kind].unusedByName
  const activeKeys = [...activeMap.keys()]

  // Pick the answer evenly among names that still have unused photos, ignoring earlier answers
  // and ignoring how many photos each name has.
  const answerKey = shuffle(activeKeys, random)[0]
  const answerPhotos = activeMap.get(answerKey)
  // Within the chosen name, prefer photos not seen this evening, then oldest-seen first.
  const freshInName = answerPhotos.filter(photo => !eveningSet.has(photo.id))
  let chosen
  if (freshInName.length > 0) {
    chosen = shuffle(freshInName, random)[0]
  } else {
    const oldestRank = Math.min(...answerPhotos.map(photo => eveningOrder.get(photo.id) ?? -1))
    const oldest = answerPhotos.filter(photo => (eveningOrder.get(photo.id) ?? -1) === oldestRank)
    chosen = shuffle(oldest, random)[0]
  }

  // Pick wrong names from the active group first, falling back to other names of the same kind
  // only when fewer than 3 other active names remain (the 1 grace round at 3 active names).
  const activeWrongKeys = shuffle(activeKeys.filter(key => key !== answerKey), random)
  const inactiveWrongKeys = shuffle([...allNames.keys()].filter(key => key !== answerKey && !activeMap.has(key)), random)
  const wrongKeys = [...activeWrongKeys, ...inactiveWrongKeys].slice(0, 3)

  const decoyNames = wrongKeys.map(key => allNames.get(key))
  const choices = shuffle([chosen.name, ...decoyNames], random)

  // Little player's 1 wrong name always comes from the round's 3 wrong choices (preferring active names).
  const activeDecoys = activeWrongKeys.slice(0, 3).map(key => allNames.get(key))
  const littlePool = activeDecoys.length > 0 ? activeDecoys : decoyNames
  const littleDecoy = shuffle(littlePool, random)[0]
  const littleChoices = shuffle([chosen.name, littleDecoy], random)

  return {
    photo: chosen,
    choices,
    littleChoices,
    nextLowKindUsed: usedLowRound ? [...lowKindUsed, kind] : lowKindUsed,
  }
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
  const drawn = drawNextPhoto(state.pool, state.usedIds, state.lowKindUsed, state.eveningUsed, random)
  if (!drawn) {
    const reason = state.doneRounds === 0 && !replaced ? 'no-photos' : 'out-of-photos'
    return finishGame(state, reason)
  }

  const nextUsedIds = [...state.usedIds, drawn.photo.id]
  const remainingAfter = playableRoundsLeft(state.pool, nextUsedIds, drawn.nextLowKindUsed)
  const total = Math.min(state.targetRounds, state.doneRounds + 1 + remainingAfter)
  const who = participantsForRound(seats)
  const little = littleOnes(seats).filter(id => who.includes(id))
  const rememberId = drawn.photo.id.length <= 40 ? [drawn.photo.id] : []

  return {
    state: {
      ...state,
      phase: 'blur',
      round: roundNumber,
      total,
      usedIds: nextUsedIds,
      lowKindUsed: drawn.nextLowKindUsed,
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
    ...(rememberId.length > 0 ? { used: rememberId } : {}),
  }
}

function enterReveal(state, seats, now, { skipped = false } = {}) {
  const round = state.roundData
  const seatOrder = new Map(seats.map((seat, index) => [seat.id, index]))
  const presentIds = new Set(seats.map(seat => seat.id))
  const points = {}
  const winners = []
  const nextStats = {}

  // Keep stats only for seats still in the room so leavers never shape the closing line.
  for (const [id, stat] of Object.entries(state.stats)) {
    if (presentIds.has(id)) nextStats[id] = stat
  }

  if (!skipped) {
    for (const id of round.who) {
      if (!presentIds.has(id)) continue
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
        clarity: REVEAL_STEP,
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

  const round = state.roundData
  const currentId = round?.photoId
  const currentMissing = Boolean(currentId && !allowedIds.has(currentId))

  // During blur, if a hidden photo was the ONLY photo with a name currently shown as a choice button,
  // also drop and replace the round so a hidden name does not linger on phones.
  let choiceNameGone = false
  if (state.phase === 'blur' && round && !currentMissing) {
    const survivingKindNames = new Set(
      nextPool.filter(p => p.kind === round.kind).map(p => nameKey(p.name)),
    )
    choiceNameGone = round.choices.some(label => !survivingKindNames.has(nameKey(label)))
  }

  if (!currentMissing && !choiceNameGone) {
    const remaining = playableRoundsLeft(nextPool, state.usedIds, state.lowKindUsed)
    const inProgress = state.phase === 'blur' ? 1 : 0
    return {
      state: {
        ...updated,
        total: Math.min(state.targetRounds, state.doneRounds + inProgress + remaining),
      },
    }
  }

  if (state.phase === 'blur') {
    // Drop this round without points and immediately replace it with another usable photo.
    return startRound(updated, seats, now, random, { roundNumber: state.round, replaced: true })
  }

  // Active photo removed during reveal: leave the photo immediately so it stops showing on the TV.
  if (state.doneRounds >= state.targetRounds) return finishGame(updated)
  return startRound(updated, seats, now, random)
}

export function start({ seats, options = {}, photos: livePhotos, used = [], now, random }) {
  const check = checkPhotos(livePhotos, now)
  const targetRounds = PHOTO_COUNTS[options.photos] ?? DEFAULT_PHOTOS
  const eveningUsed = Array.isArray(used) ? used.filter(id => typeof id === 'string') : []
  if (!check.ok) {
    return {
      state: {
        phase: 'over',
        targetRounds,
        total: 0,
        round: 0,
        doneRounds: 0,
        pool: [],
        usedIds: [],
        lowKindUsed: [],
        eveningUsed,
        stats: {},
        endedEarly: check.reason,
        dueAt: null,
        roundData: null,
      },
    }
  }

  const pool = normalizePhotos(livePhotos)
  const playable = playableRoundsLeft(pool, [], [])
  const base = {
    phase: 'blur',
    targetRounds,
    total: Math.min(targetRounds, playable),
    round: 0,
    doneRounds: 0,
    pool,
    usedIds: [],
    lowKindUsed: [],
    eveningUsed,
    stats: {},
    endedEarly: null,
    dueAt: null,
    roundData: null,
  }
  // Room-level how-to already ran before start, so start straight on Photo 1.
  return startRound(base, seats, now, random, { roundNumber: 1 })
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

  if (cur.phase === 'blur') {
    const round = cur.roundData
    if (round.clarity + 1 < GUESS_STEPS) {
      // Advance sharpness step (0..3) without bumping stageNumber so in-flight phone taps stay valid.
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

export function skip(state, { seats, now }) {
  if (state.phase === 'blur') return enterReveal(state, seats, now, { skipped: true })
  return { refuse: 'not-now' }
}

function visibleWinners(winners, seats) {
  const presentIds = new Set(seats.map(seat => seat.id))
  return winners.filter(entry => presentIds.has(entry.id))
}

export function tv(state, { seats }) {
  const round = state.roundData
  if (!round || state.phase === 'over') {
    return {
      pill: 'Photo Reveal',
      phase: 'over',
      total: state.total,
    }
  }

  const pill = `Photo ${state.round} of ${state.total}`
  const prompt = KIND_PROMPTS[round.kind] ?? KIND_PROMPTS.person

  if (state.phase === 'blur') {
    // Strictly NO name, year, or choice text sent to the TV before reveal.
    // photoStep is strictly 0..3 while guessing; step 4 (sharp) goes out only on reveal.
    return {
      pill,
      phase: 'blur',
      round: state.round,
      total: state.total,
      prompt,
      photoId: round.photoId,
      photoStep: round.clarity,
      stepCount: GUESS_STEPS,
      pointsNow: POINTS[round.clarity],
      pointsLadder: POINTS,
      replaced: round.replaced,
      done: Object.keys(round.answers),
      durationMs: STEP_MS,
    }
  }

  // On the TV, winners list ONLY who got it and when (never per-round point pills that would
  // single out a Little player who answered on the same step as another player).
  const winners = visibleWinners(round.winners, seats).map(({ id, step }) => ({ id, step }))
  return {
    pill,
    phase: 'reveal',
    round: state.round,
    total: state.total,
    prompt,
    photoId: round.photoId,
    photoStep: REVEAL_STEP,
    stepCount: GUESS_STEPS,
    name: round.name,
    kind: round.kind,
    skipped: round.skipped,
    winners,
    durationMs: REVEAL_MS,
  }
}

export function phone(state, { seats, player }) {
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
  const prompt = KIND_PROMPTS[round.kind] ?? KIND_PROMPTS.person
  const isLittle = round.little.includes(player.id)
  const choices = isLittle ? round.littleChoices : round.choices
  const ladder = isLittle ? LITTLE_POINTS : POINTS
  const mine = round.answers[player.id] ?? null

  if (state.phase === 'blur') {
    // Strictly NO photoId, answer name outside choices, year, rightIndex, or right/wrong flag before reveal.
    const activeCount = round.who.filter(id => seats.some(s => s.id === id && !s.away)).length
    return {
      pill,
      phase: 'blur',
      round: state.round,
      total: state.total,
      prompt,
      photoStep: round.clarity,
      stepCount: GUESS_STEPS,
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
  const winners = visibleWinners(round.winners, seats).map(({ id, step }) => ({ id, step }))
  return {
    pill,
    phase: 'reveal',
    round: state.round,
    total: state.total,
    prompt,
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

export function finished(state, { seats = null, early = false } = {}) {
  if (!early && state.phase !== 'over') return null
  const presentIds = Array.isArray(seats) ? new Set(seats.map(seat => seat.id)) : null
  const entries = Object.entries(state.stats).filter(([id]) => !presentIds || presentIds.has(id))
  if (early) {
    if (entries.length === 0) return null
    const bestEarly = Math.max(...entries.map(([, stat]) => stat.points))
    if (bestEarly === 0) return null
    const topEarly = entries.filter(([, stat]) => stat.points === bestEarly)
    return {
      moment: {
        text: topEarly.length > 1 ? 'Neck and neck so far!' : 'Sharpest eyes so far!',
      },
    }
  }
  if (state.endedEarly === 'out-of-photos') {
    return { moment: { text: 'The photos ran out!' } }
  }
  if (state.endedEarly === 'no-photos' || state.endedEarly === 'too-few-answers') {
    return { moment: { text: state.doneRounds > 0 ? 'The photos ran out!' : 'Not enough photos to play yet' } }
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
