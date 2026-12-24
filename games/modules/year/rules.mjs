// Guess the Year (`year`): look at a sharp photo on the TV, dial the year on your phone, and lock in.
// Closest wins!
//
// The room shows its own how-to before the game, so Guess the Year starts straight on Photo 1:
// [guess (25 s) -> slide (1.5 s, suspense with no answer or points) -> show (10.5 s)] x N -> over.
//
// Calendar year contract:
// - `server.mjs` runs on a monotonic uptime clock, so the server passes the real calendar year as
//   `year` (4-digit integer in local time, e.g. 2027) to `start({ ..., photos, year })`,
//   `photos(state, { ..., photos, year })`, and `checkPhotos(list, year)`.
// - When `year` is omitted, `resolveYear` uses `new Date(now).getFullYear()` for wall-clock epochs
//   (>= 2000-01-01) and otherwise `new Date().getFullYear()` (never a fixed hardcoded year).
//
// Anti-leak guarantees:
// - Neither the photo's true year nor its name/caption ever leaves the server before `show`.
// - `photoId` is sent ONLY to the TV, never to any phone.
// - The wheel's lower bound `minYear` is strictly at least 5 years below the oldest usable photo
//   in the full pool, plus a random extra 0, 5, or 10 years, rounded to a multiple of 5.
// - Before `show`, views carry `minYear` and `span` (not `maxYear`), and a player's own locked-in
//   guess is echoed as `guessOffset = year - minYear`.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const PHOTO_COUNTS = Object.freeze({ four: 4, six: 6, ten: 10 })
export const GUESS_MS = 25_000
export const SLIDE_MS = 1_500
export const SHOW_MS = 10_500
export const BAND_SIZE = 5
export const LITTLE_MAX_POINTS = 3
export const SOLO_CLOSE_DIFF = 3
export const MIN_SPREAD_YEARS = 3 // Sets where all photos fall within 2 years (max - min <= 2) are not used.

const EARLIEST_PHOTO_YEAR = 1850
const WHEEL_FLOOR_MIN = 1800
const EPOCH_2000_MS = new Date(2000, 0, 1).getTime()
const VALID_KINDS = new Set(['person', 'place', 'event'])
const MAX_CAPTION_LETTERS = 80

export const actions = {
  guess: { from: 'any', fields: { year: { min: WHEEL_FLOOR_MIN, max: 2150 } } },
}

// Resolves the real calendar year from an explicit `year` integer, a wall-clock epoch `now`,
// or the machine's local date when `now` is a monotonic uptime counter.
export function resolveYear(year, now) {
  if (Number.isInteger(year) && year >= EARLIEST_PHOTO_YEAR && year <= 9999) return year
  if (Number.isFinite(now) && now >= EPOCH_2000_MS) return new Date(now).getFullYear()
  return new Date().getFullYear()
}

export function currentYearOf(yearOrNow) {
  if (Number.isInteger(yearOrNow) && yearOrNow >= EARLIEST_PHOTO_YEAR && yearOrNow <= 9999) return yearOrNow
  return resolveYear(undefined, yearOrNow)
}

function cleanCaption(name) {
  const trimmed = name.trim()
  const chars = [...trimmed]
  return chars.length <= MAX_CAPTION_LETTERS ? trimmed : `${chars.slice(0, MAX_CAPTION_LETTERS - 1).join('')}…`
}

// Filters a raw photo list to usable entries: valid id, kind, name, and a sure integer year up to this year.
export function usablePhotos(list, yearOrNow) {
  if (!Array.isArray(list)) return []
  const maxYear = currentYearOf(yearOrNow)
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const { id, kind, name, year } = item
    if (typeof id !== 'string' || id.trim() === '' || seen.has(id)) continue
    if (!VALID_KINDS.has(kind)) continue
    if (typeof name !== 'string' || name.trim() === '') continue
    if (!Number.isInteger(year) || year < EARLIEST_PHOTO_YEAR || year > maxYear) continue
    seen.add(id)
    out.push({ id, kind, name: cleanCaption(name), year })
  }
  return out
}

function spreadOf(photos) {
  if (photos.length < 2) return 0
  let lo = photos[0].year
  let hi = photos[0].year
  for (const photo of photos) {
    if (photo.year < lo) lo = photo.year
    if (photo.year > hi) hi = photo.year
  }
  return hi - lo
}

function oldestOf(photos) {
  let oldest = photos[0].year
  for (const photo of photos) if (photo.year < oldest) oldest = photo.year
  return oldest
}

// Shared pre-start gate shape for photo games: returns `{ ok, reason }`.
export function checkPhotos(list, yearOrNow) {
  const usable = usablePhotos(list, yearOrNow)
  if (usable.length === 0) return { ok: false, reason: 'no-photos' }
  if (spreadOf(usable) < MIN_SPREAD_YEARS) return { ok: false, reason: 'narrow-span' }
  return { ok: true, reason: null }
}

// What's missing when checkPhotos says no.
export function photosNeeded(list, yearOrNow) {
  const usable = usablePhotos(list, yearOrNow)
  if (usable.length === 0) return { more: 2, what: '2 photos with a year' }
  if (usable.length === 1) return { more: 1, what: '1 more photo with a year' }
  return { more: 1, what: '1 photo from another time' }
}

// Computes the wheel range [minYear, maxYear] without leaking the oldest photo's year or matching any true year.
export function computeWheelRange(oldest, currentYear, random) {
  const base = Math.floor((oldest - 5) / 5) * 5
  const extra = [0, 5, 10][Math.floor(random() * 3)]
  const minYear = Math.max(WHEEL_FLOOR_MIN, base - extra)
  const maxYear = Math.max(currentYear, oldest)
  return { minYear, maxYear }
}

// Draws `wanted` photos preferring distinct years first, repeating a year only when fewer than
// `wanted` distinct years exist. Guarantees spread >= MIN_SPREAD_YEARS when the pool allows it.
export function drawDeck(usable, wanted, random, existingYears = new Set()) {
  const byYear = new Map()
  for (const photo of usable) {
    const bucket = byYear.get(photo.year) ?? []
    bucket.push(photo)
    byYear.set(photo.year, bucket)
  }
  for (const [year, bucket] of byYear) byYear.set(year, shuffle(bucket, random))

  const count = Math.min(wanted, usable.length)
  const freshYears = shuffle([...byYear.keys()].filter(y => !existingYears.has(y)), random)
  const repeatYears = shuffle([...byYear.keys()].filter(y => existingYears.has(y)), random)
  const yearOrder = [...freshYears, ...repeatYears]

  const deck = []
  let active = yearOrder
  while (deck.length < count && active.length > 0) {
    const nextRound = []
    for (const year of active) {
      if (deck.length >= count) break
      const bucket = byYear.get(year)
      if (bucket.length > 0) {
        deck.push(bucket.pop())
        if (bucket.length > 0) nextRound.push(year)
      }
    }
    active = shuffle(nextRound, random)
  }

  const reserve = []
  for (const bucket of byYear.values()) {
    for (const photo of bucket) reserve.push(photo)
  }
  const shuffledReserve = shuffle(reserve, random)

  if (deck.length >= 2 && spreadOf(deck) < MIN_SPREAD_YEARS && shuffledReserve.length > 0) {
    const baseYear = deck[0].year
    const idx = shuffledReserve.findIndex(photo => Math.abs(photo.year - baseYear) >= MIN_SPREAD_YEARS)
    if (idx !== -1) {
      const swapped = deck[deck.length - 1]
      deck[deck.length - 1] = shuffledReserve[idx]
      shuffledReserve[idx] = swapped
    }
  }
  return { deck: shuffle(deck, random), reserve: shuffledReserve }
}

// Computes distance and points for a round from scratch.
// - Multi-player: exact 5 down to 1 at 4 off; closest player(s) always get at least 2 (ties share it).
// - Solo: pure distance points (exact 5 down to 1 at 4 off, 0 beyond); `closest` only if diff <= 3.
// - Little player: 5-year band, capped at LITTLE_MAX_POINTS (3) so an equally good normal player stays ahead.
export function scoreGuesses(guesses, trueYear, { solo = false, little = [] } = {}) {
  const ids = Object.keys(guesses)
  if (ids.length === 0) return { points: {}, closestIds: [], rows: [] }
  const littleSet = new Set(little)
  const rows = ids.map(id => {
    const { year, bandEnd } = guesses[id]
    const effective = Math.max(year, Math.min(bandEnd, trueYear))
    const diff = Math.abs(effective - trueYear)
    return { id, year, bandEnd, effective, diff }
  })
  const minDiff = Math.min(...rows.map(row => row.diff))
  const points = {}
  const closestIds = []
  const scored = rows.map(row => {
    const base = Math.max(0, 5 - row.diff)
    const isLittle = littleSet.has(row.id)
    const closest = solo ? row.diff <= SOLO_CLOSE_DIFF : row.diff === minDiff
    const rawPts = solo ? base : (closest ? Math.max(base, 2) : base)
    const pts = isLittle ? Math.min(LITTLE_MAX_POINTS, rawPts) : rawPts
    if (closest) closestIds.push(row.id)
    if (pts > 0) points[row.id] = pts
    return { ...row, closest, points: pts }
  })
  return { points, closestIds, rows: scored }
}

// Takes ONLY `photos` (array of { id, kind, name, year|null }). Never falls back to sample pictures.
// Reads calendar year from `year` (fallback: wall-clock `now`, then machine's local year).
// Prefers photos not seen earlier this evening (`used`), falling back to oldest used only if needed.
export function start({ seats, options, photos, used = [], year, now, random }) {
  const targetCount = PHOTO_COUNTS[options?.photos] ?? PHOTO_COUNTS.six
  const currentYear = resolveYear(year, now)
  const checked = checkPhotos(photos, currentYear)
  const seated = seats.map(seat => seat.id)
  if (!checked.ok) {
    return {
      state: {
        step: 'over',
        noPhotos: true,
        deck: [],
        reserve: [],
        playedIds: [],
        targetCount,
        round: 0,
        minYear: currentYear - 20,
        maxYear: currentYear,
        players: [],
        little: [],
        guesses: {},
        roundPoints: {},
        closestIds: [],
        skipped: false,
        replaced: false,
        seated,
        scores: {},
        stats: {},
        dueAt: null,
      },
    }
  }
  const usable = usablePhotos(photos, currentYear)
  const { minYear, maxYear } = computeWheelRange(oldestOf(usable), currentYear, random)
  const usedList = Array.isArray(used) ? used : []
  const usedSet = new Set(usedList)
  const freshPool = usable.filter(photo => !usedSet.has(photo.id))
  const staleByAge = usedList.map(id => usable.find(photo => photo.id === id)).filter(Boolean)
  let deck, reserve
  if (freshPool.length >= targetCount && spreadOf(freshPool) >= MIN_SPREAD_YEARS) {
    const drawn = drawDeck(freshPool, targetCount, random)
    deck = drawn.deck
    reserve = [...drawn.reserve, ...staleByAge]
  } else if (freshPool.length > 0) {
    const drawnFresh = drawDeck(freshPool, Math.min(targetCount, freshPool.length), random)
    const needMore = Math.min(targetCount, usable.length) - drawnFresh.deck.length
    const existingYears = new Set(drawnFresh.deck.map(p => p.year))
    const drawnStale = needMore > 0
      ? drawDeck(staleByAge, needMore, random, existingYears)
      : { deck: [], reserve: staleByAge }
    deck = shuffle([...drawnFresh.deck, ...drawnStale.deck], random)
    reserve = [...drawnFresh.reserve, ...drawnStale.reserve]
    if (deck.length >= 2 && spreadOf(deck) < MIN_SPREAD_YEARS && reserve.length > 0) {
      const baseYear = deck[0].year
      const idx = reserve.findIndex(photo => Math.abs(photo.year - baseYear) >= MIN_SPREAD_YEARS)
      if (idx !== -1) {
        const swapped = deck[deck.length - 1]
        deck[deck.length - 1] = reserve[idx]
        reserve[idx] = swapped
        deck = shuffle(deck, random)
      }
    }
  } else {
    const drawn = drawDeck(usable, targetCount, random)
    deck = drawn.deck
    reserve = drawn.reserve
  }
  const baseState = {
    step: 'guess',
    noPhotos: false,
    deck,
    reserve,
    playedIds: [],
    targetCount: deck.length,
    round: 0,
    minYear,
    maxYear,
    players: [],
    little: [],
    guesses: {},
    roundPoints: {},
    closestIds: [],
    skipped: false,
    replaced: false,
    seated,
    scores: Object.fromEntries(seated.map(id => [id, 0])),
    stats: {},
    dueAt: null,
  }
  return startRound(baseState, seats, now, false)
}

function startRound(state, seats, now, replaced = false) {
  if (state.deck.length === 0 || state.round >= state.deck.length) {
    return { state: { ...state, step: 'over', dueAt: null } }
  }
  const nextRound = state.round + 1
  const current = state.deck[nextRound - 1]
  const playedIds = state.playedIds.includes(current.id) ? state.playedIds : [...state.playedIds, current.id]
  const present = whoPlays(seats)
  // If everyone is briefly away when a round starts (e.g., solo player locked during reveal),
  // include all seated players so returning doesn't lock them out for 25 s.
  const players = present.length > 0 ? present : seats.map(seat => seat.id)
  const used = [...current.id].length <= 40 ? [current.id] : undefined
  return {
    state: {
      ...state,
      step: 'guess',
      round: nextRound,
      playedIds,
      players,
      little: littleOnes(seats),
      guesses: {},
      roundPoints: {},
      closestIds: [],
      skipped: false,
      replaced,
      dueAt: now + GUESS_MS,
    },
    window: true,
    ...(used ? { used } : {}),
  }
}

function startSlide(state, now) {
  return {
    state: {
      ...state,
      step: 'slide',
      roundPoints: {},
      closestIds: [],
      skipped: false,
      replaced: false,
      dueAt: now + SLIDE_MS,
    },
    window: true,
  }
}

function showRound(state, now) {
  const current = state.deck[state.round - 1]
  const solo = state.players.length === 1
  const { points, closestIds, rows } = scoreGuesses(state.guesses, current.year, { solo, little: state.little })
  const scores = { ...state.scores }
  const stats = { ...state.stats }
  for (const row of rows) {
    scores[row.id] = (scores[row.id] ?? 0) + row.points
    const prev = stats[row.id] ?? { exact: 0, closest: 0, totalDiff: 0, rounds: 0 }
    stats[row.id] = {
      exact: prev.exact + (row.diff === 0 ? 1 : 0),
      closest: prev.closest + (row.closest ? 1 : 0),
      totalDiff: prev.totalDiff + row.diff,
      rounds: prev.rounds + 1,
    }
  }
  return {
    state: {
      ...state,
      step: 'show',
      roundPoints: points,
      closestIds,
      skipped: false,
      replaced: false,
      scores,
      stats,
      dueAt: now + SHOW_MS,
    },
    points,
    window: true,
  }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random, photos: livePhotos, year }) {
  const base = Array.isArray(livePhotos) ? reconcilePhotos(state, livePhotos, seats, year, now, random) : { state }
  if (base.window || base.state.step === 'over') return base
  const cur = base.state
  if (cur.step === 'guess') return startSlide(cur, now)
  if (cur.step === 'slide') return showRound(cur, now)
  if (cur.step === 'show') {
    if (cur.round >= cur.deck.length) return { state: { ...cur, step: 'over', dueAt: null } }
    return startRound(cur, seats, now, false)
  }
  return { state: cur }
}

export function act(state, { seats, player, action, now }) {
  if (action.type !== 'guess') return { refuse: 'unknown' }
  if (state.step !== 'guess') return { refuse: 'not-now' }
  if (!state.players.includes(player.id)) return { refuse: 'not-you' }
  if (Object.hasOwn(state.guesses, player.id)) return { refuse: 'already' }
  if (action.year < state.minYear || action.year > state.maxYear) return { refuse: 'bad-choice' }

  const isLittle = state.little.includes(player.id)
  const bandStart = state.minYear + Math.floor((action.year - state.minYear) / BAND_SIZE) * BAND_SIZE
  const picked = isLittle
    ? { year: bandStart, bandEnd: Math.min(bandStart + BAND_SIZE - 1, state.maxYear) }
    : { year: action.year, bandEnd: action.year }

  const guessOffset = picked.year - state.minYear
  const next = { ...state, guesses: { ...state.guesses, [player.id]: picked } }
  const reply = { locked: true, guessOffset }
  if (allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
    return { ...startSlide(next, now), reply }
  }
  return { state: next, reply }
}

export function seat(state, { seats, player, change, now }) {
  const seated = seats.map(entry => entry.id)
  let next = { ...state, seated }
  if (change === 'joined') {
    next = {
      ...next,
      scores: Object.hasOwn(next.scores, player.id) ? next.scores : { ...next.scores, [player.id]: 0 },
    }
    return { state: next }
  }
  if (change === 'left' || change === 'removed') {
    if (next.step === 'guess' || next.step === 'slide') {
      const players = next.players.filter(id => id !== player.id)
      const guesses = { ...next.guesses }
      delete guesses[player.id]
      next = { ...next, players, guesses }
      if (next.step === 'guess' && allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
        return startSlide(next, now)
      }
      return { state: next }
    }
    return { state: next }
  }
  if (change === 'away' && next.step === 'guess') {
    if (allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
      return startSlide(next, now)
    }
  }
  return { state: next }
}

export function skip(state, { now }) {
  if (state.step !== 'guess') return { refuse: 'not-now' }
  return {
    state: {
      ...state,
      step: 'show',
      guesses: {},
      roundPoints: {},
      closestIds: [],
      skipped: true,
      replaced: false,
      dueAt: now + SHOW_MS,
    },
  }
}

// Handles live changes to the photo list (e.g., an owner hides, deletes, adds, or edits a photo mid-game).
// Photos outside the active wheel [minYear, maxYear] are excluded. If removing photos drops the remaining
// library spread to <= 2 years, the game ends kindly with scores so far. A removed current photo is dropped
// without points during `guess` (with `replaced: true` -> "Fresh photo") or hidden immediately during `show`.
function reconcilePhotos(state, list, seats, year, now, random) {
  if (state.step === 'over') return { state }
  const currentYear = resolveYear(year, now)
  const inWheel = usablePhotos(list, currentYear).filter(photo => photo.year >= state.minYear && photo.year <= state.maxYear)
  const narrowNow = inWheel.length === 0 || spreadOf(inWheel) < MIN_SPREAD_YEARS
  const byId = new Map(inWheel.map(photo => [photo.id, photo]))
  const currentIdx = state.round - 1
  const current = currentIdx >= 0 ? state.deck[currentIdx] : null
  const currentGone = current !== null && !byId.has(current.id)

  const past = currentIdx > 0 ? state.deck.slice(0, currentIdx) : []
  const upcoming = state.deck
    .slice(Math.max(0, currentIdx + (current ? 1 : 0)))
    .filter(photo => byId.has(photo.id))
    .map(photo => byId.get(photo.id))

  const usedIds = new Set([
    ...state.playedIds,
    ...past.map(p => p.id).filter(Boolean),
    ...upcoming.map(p => p.id),
    ...(current && !currentGone ? [current.id] : []),
  ])
  const existingYears = new Set([
    ...past.map(p => p.year).filter(Number.isInteger),
    ...upcoming.map(p => p.year),
    ...(current && !currentGone ? [byId.get(current.id).year] : []),
  ])
  const poolForRefill = inWheel.filter(photo => !usedIds.has(photo.id))

  const keepCurrent = current && !currentGone
    ? [byId.get(current.id)]
    : current && currentGone && state.step === 'show'
      ? [{ id: null, kind: null, name: null, year: null, removed: true }]
      : []

  if (narrowNow) {
    if (state.step === 'show' && !currentGone) {
      return { state: { ...state, deck: [...past, ...keepCurrent], reserve: [] } }
    }
    return { state: { ...state, deck: past, reserve: [], step: 'over', dueAt: null }, window: true }
  }

  const needed = Math.max(0, state.targetCount - (past.length + keepCurrent.length + upcoming.length))
  const { deck: additions, reserve } = needed > 0
    ? drawDeck(poolForRefill, needed, random, existingYears)
    : { deck: [], reserve: shuffle(poolForRefill, random) }
  const deck = [...past, ...keepCurrent, ...upcoming, ...additions]

  if (currentGone) {
    if (state.step === 'show') {
      if (state.round >= deck.length) return { state: { ...state, deck, reserve, step: 'over', dueAt: null }, window: true }
      return startRound({ ...state, deck, reserve }, seats, now, false)
    }
    const nextRoundIdx = past.length
    if (nextRoundIdx >= deck.length) {
      return { state: { ...state, deck, reserve, step: 'over', dueAt: null }, window: true }
    }
    return startRound({ ...state, deck, reserve, round: nextRoundIdx }, seats, now, true)
  }

  return { state: { ...state, deck, reserve } }
}

export function photos(state, { seats, photos: list, year, now, random }) {
  return reconcilePhotos(state, list, seats, year, now, random)
}

function pillOf(state) {
  return `Photo ${Math.min(Math.max(1, state.round), Math.max(1, state.deck.length))} of ${state.deck.length}`
}

// What the TV sees. Photo IDs go ONLY here, never to phones. True year, caption, and round points stay hidden until `show`.
export function tv(state) {
  const span = state.maxYear - state.minYear
  const current = state.deck[state.round - 1]
  if (state.step === 'guess') {
    return {
      pill: pillOf(state),
      step: 'guess',
      durationMs: GUESS_MS,
      photoId: current.id,
      photoStep: 4,
      minYear: state.minYear,
      span,
      done: Object.keys(state.guesses),
      totalPlayers: state.players.length,
      ...(state.replaced ? { freshPhoto: true } : {}),
    }
  }
  if (state.step === 'slide') {
    // Picks are encoded as offsets from `minYear` (using each player's own midpoint, never the true year)
    // so neither the answer nor any player's exact guess ever puts the true year on the wire before `show`.
    const picks = Object.entries(state.guesses).map(([id, g]) => ({
      id,
      offset: Math.floor((g.year + g.bandEnd) / 2) - state.minYear,
    }))
    return {
      pill: pillOf(state),
      step: 'slide',
      durationMs: SLIDE_MS,
      photoId: current.id,
      photoStep: 4,
      minYear: state.minYear,
      span,
      picks,
    }
  }
  if (state.step === 'show') {
    const solo = state.players.length === 1
    const { rows } = scoreGuesses(state.guesses, current.year, { solo, little: state.little })
    return {
      pill: pillOf(state),
      step: 'show',
      durationMs: SHOW_MS,
      photoId: current.id,
      photoStep: 4,
      minYear: state.minYear,
      span,
      year: current.year,
      caption: current.name,
      skipped: state.skipped,
      solo,
      guesses: rows.map(row => ({
        id: row.id,
        year: row.effective,
        diff: row.diff,
        points: row.points,
        closest: row.closest,
      })),
      points: state.roundPoints,
    }
  }
  return {
    pill: pillOf(state),
    step: 'over',
    minYear: state.minYear,
    span,
  }
}

// What one phone sees. Never carries `photoId`, `maxYear`, `caption`, or true `year` before `show`.
export function phone(state, { player }) {
  if (!state.players.includes(player.id)) return null
  const span = state.maxYear - state.minYear
  const band = state.little.includes(player.id)
  const mine = state.guesses[player.id] ?? null
  if (state.step === 'guess') {
    return {
      pill: pillOf(state),
      step: 'guess',
      durationMs: GUESS_MS,
      minYear: state.minYear,
      span,
      band,
      guessOffset: mine ? mine.year - state.minYear : null,
      done: Object.keys(state.guesses),
      lockedCount: Object.keys(state.guesses).length,
      totalCount: state.players.length,
      ...(state.replaced ? { freshPhoto: true } : {}),
    }
  }
  if (state.step === 'slide') {
    return {
      pill: pillOf(state),
      step: 'slide',
      durationMs: SLIDE_MS,
      minYear: state.minYear,
      span,
      band,
    }
  }
  if (state.step === 'show') {
    const current = state.deck[state.round - 1]
    const solo = state.players.length === 1
    const { rows } = scoreGuesses(state.guesses, current.year, { solo, little: state.little })
    const row = rows.find(entry => entry.id === player.id) ?? null
    return {
      pill: pillOf(state),
      step: 'show',
      durationMs: SHOW_MS,
      minYear: state.minYear,
      span,
      band,
      solo,
      year: current.year,
      caption: current.name,
      skipped: state.skipped,
      mine: row
        ? {
            year: row.year,
            ...(band ? { bandEnd: row.bandEnd } : {}),
            diff: row.diff,
            points: row.points,
            closest: row.closest,
          }
        : null,
      closestIds: state.closestIds,
    }
  }
  return { pill: pillOf(state), step: 'over', minYear: state.minYear, span, band }
}

function buildMoment(state, seats) {
  if (state.noPhotos) return { text: 'Needs photos from different years' }
  const active = Array.isArray(seats) && seats.length > 0
    ? seats.map(seat => seat.id)
    : (state.seated.length > 0 ? state.seated : Object.keys(state.scores))
  if (active.length === 0) return { text: 'A quick flip through the album!' }
  const bestScore = Math.max(...active.map(id => state.scores[id] ?? 0))
  if (bestScore === 0) return { text: 'A quick flip through the album!' }
  const leaders = active.filter(id => (state.scores[id] ?? 0) === bestScore)
  const exactTotal = leaders.reduce((max, id) => Math.max(max, state.stats[id]?.exact ?? 0), 0)
  if (active.length === 1) {
    const st = state.stats[active[0]]
    if (exactTotal >= 2) return { text: `Sharp eye: ${exactTotal} exact years!` }
    if (exactTotal === 1) return { text: 'Nailed an exact year on the dot!' }
    if (st && st.rounds > 0) {
      const avg = Math.round((st.totalDiff / st.rounds) * 10) / 10
      return { text: `Average ${avg} yr${avg === 1 ? '' : 's'} from the mark!` }
    }
    return { text: 'Great trip down memory lane!' }
  }
  if (leaders.length > 1) return { text: 'Shared the crown on the timeline!' }
  const winnerStat = state.stats[leaders[0]]
  if (exactTotal >= 2) return { text: `Sharp eye: ${exactTotal} exact years!` }
  if (exactTotal === 1) return { text: 'Nailed an exact year on the dot!' }
  if (winnerStat && winnerStat.closest >= 2) return { text: `Closest on ${winnerStat.closest} photos!` }
  return { text: 'Closest eye on the timeline!' }
}

export function finished(state, { seats, early = false } = {}) {
  if (state.step !== 'over' && !early) return null
  return { moment: buildMoment(state, seats) }
}
