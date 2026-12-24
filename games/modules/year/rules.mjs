// Guess the Year (`year`): look at a sharp photo on the TV, dial the year on your phone, and lock in.
// Closest wins!
//
// A game goes: ready (4 s) -> [guess (25 s) -> show (10 s)] x N -> over.
//
// Anti-leak guarantees:
// - Neither the photo's true year nor its name/caption ever leaves the server before `show`.
// - `photoId` is sent ONLY to the TV, never to any phone.
// - The wheel's lower bound `minYear` is strictly at least 5 years below the oldest usable photo
//   in the full pool, plus a random extra 0, 5, or 10 years, rounded to a multiple of 5. So knowing
//   `minYear` never equals any photo's year and leaves the oldest photo in a 15-year window.
// - Before `show`, views carry `minYear` and `span` (not `maxYear`), and a player's own locked-in
//   guess is echoed as `guessOffset = year - minYear`, so even a photo from this year or an exact
//   guess never puts the true 4-digit year into wire bytes before the reveal.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const PHOTO_COUNTS = Object.freeze({ four: 4, six: 6, ten: 10 })
export const READY_MS = 5_000
export const GUESS_MS = 25_000
export const SHOW_MS = 11_000
export const BAND_SIZE = 5
export const MIN_SPREAD_YEARS = 3 // Sets where all photos fall within 2 years (max - min <= 2) are not used.

const EARLIEST_PHOTO_YEAR = 1850
const WHEEL_FLOOR_MIN = 1800
const DEFAULT_CURRENT_YEAR = 2026
const EPOCH_2000_MS = Date.UTC(2000, 0, 1)
const VALID_KINDS = new Set(['person', 'place', 'event'])
const MAX_CAPTION_LETTERS = 80

export const actions = {
  guess: { from: 'any', fields: { year: { min: WHEEL_FLOOR_MIN, max: 2150 } } },
}

export function currentYearOf(now) {
  return Number.isFinite(now) && now >= EPOCH_2000_MS
    ? new Date(now).getUTCFullYear()
    : DEFAULT_CURRENT_YEAR
}

function cleanCaption(name) {
  const trimmed = name.trim()
  const chars = [...trimmed]
  return chars.length <= MAX_CAPTION_LETTERS ? trimmed : `${chars.slice(0, MAX_CAPTION_LETTERS - 1).join('')}…`
}

// Filters a raw photo list to usable entries: valid id, kind, name, and a sure integer year up to this year.
export function usablePhotos(list, now) {
  if (!Array.isArray(list)) return []
  const maxYear = currentYearOf(now)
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

// Checks whether a photo list is usable for Guess the Year (at least 1 usable photo, not all within 2 years).
export function checkPhotos(list, now) {
  const usable = usablePhotos(list, now)
  if (usable.length === 0) return { ok: false, reason: 'no-photos', usable: [] }
  let oldest = usable[0].year
  let newest = usable[0].year
  for (const photo of usable) {
    if (photo.year < oldest) oldest = photo.year
    if (photo.year > newest) newest = photo.year
  }
  if (newest - oldest < MIN_SPREAD_YEARS) return { ok: false, reason: 'narrow-span', usable, oldest, newest }
  return { ok: true, usable, oldest, newest }
}

// Computes the wheel range [minYear, maxYear] without leaking the oldest photo's year or matching any true year.
export function computeWheelRange(oldest, currentYear, random) {
  const base = Math.floor((oldest - 5) / 5) * 5
  const extra = [0, 5, 10][Math.floor(random() * 3)]
  const minYear = Math.max(WHEEL_FLOOR_MIN, base - extra)
  const maxYear = Math.max(currentYear, oldest)
  return { minYear, maxYear }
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

// Draws `wanted` photos from a usable pool, ensuring the drawn set itself is not all within 2 years.
function drawDeck(usable, wanted, random) {
  const shuffled = shuffle(usable, random)
  const count = Math.min(wanted, shuffled.length)
  const deck = shuffled.slice(0, count)
  const reserve = shuffled.slice(count)
  if (deck.length >= 2 && spreadOf(deck) < MIN_SPREAD_YEARS && reserve.length > 0) {
    const baseYear = deck[0].year
    const idx = reserve.findIndex(photo => Math.abs(photo.year - baseYear) >= MIN_SPREAD_YEARS)
    if (idx !== -1) {
      const swapped = deck[deck.length - 1]
      deck[deck.length - 1] = reserve[idx]
      reserve[idx] = swapped
      return { deck: shuffle(deck, random), reserve }
    }
  }
  return { deck, reserve }
}

// Computes distance and points for a round from scratch.
export function scoreGuesses(guesses, trueYear) {
  const ids = Object.keys(guesses)
  if (ids.length === 0) return { points: {}, closestIds: [], rows: [] }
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
    const closest = row.diff === minDiff
    const pts = closest ? Math.max(base, 2) : base
    if (closest) closestIds.push(row.id)
    if (pts > 0) points[row.id] = pts
    return { ...row, closest, points: pts }
  })
  return { points, closestIds, rows: scored }
}

function photoListFrom(data) {
  if (Array.isArray(data?.photos)) return data.photos
  if (Array.isArray(data?.sample)) return data.sample
  return []
}

export function start({ seats, options, data, now, random }) {
  const targetCount = PHOTO_COUNTS[options?.photos] ?? PHOTO_COUNTS.six
  const checked = checkPhotos(photoListFrom(data), now)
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
        minYear: DEFAULT_CURRENT_YEAR - 20,
        maxYear: DEFAULT_CURRENT_YEAR,
        players: [],
        little: [],
        guesses: {},
        roundPoints: {},
        closestIds: [],
        skipped: false,
        seated,
        scores: {},
        stats: {},
        dueAt: null,
      },
    }
  }
  const currentYear = currentYearOf(now)
  const { minYear, maxYear } = computeWheelRange(checked.oldest, currentYear, random)
  const { deck, reserve } = drawDeck(checked.usable, targetCount, random)
  return {
    state: {
      step: 'ready',
      noPhotos: false,
      deck,
      reserve,
      playedIds: [],
      targetCount: deck.length,
      round: 0,
      minYear,
      maxYear,
      players: whoPlays(seats),
      little: littleOnes(seats),
      guesses: {},
      roundPoints: {},
      closestIds: [],
      skipped: false,
      seated,
      scores: Object.fromEntries(seated.map(id => [id, 0])),
      stats: {},
      dueAt: now + READY_MS,
    },
  }
}

function startRound(state, seats, now) {
  if (state.deck.length === 0 || state.round >= state.deck.length) {
    return { state: { ...state, step: 'over', dueAt: null } }
  }
  const nextRound = state.round + 1
  const current = state.deck[nextRound - 1]
  const playedIds = state.playedIds.includes(current.id) ? state.playedIds : [...state.playedIds, current.id]
  return {
    state: {
      ...state,
      step: 'guess',
      round: nextRound,
      playedIds,
      players: whoPlays(seats),
      little: littleOnes(seats),
      guesses: {},
      roundPoints: {},
      closestIds: [],
      skipped: false,
      dueAt: now + GUESS_MS,
    },
    window: true,
  }
}

function showRound(state, now) {
  const current = state.deck[state.round - 1]
  const { points, closestIds, rows } = scoreGuesses(state.guesses, current.year)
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
      scores,
      stats,
      dueAt: now + SHOW_MS,
    },
    points,
    window: true,
  }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random, photos: livePhotos }) {
  const base = Array.isArray(livePhotos) ? reconcilePhotos(state, livePhotos, seats, now, random) : { state }
  if (base.window || base.state.step === 'over') return base
  const cur = base.state
  if (cur.step === 'ready') return startRound(cur, seats, now)
  if (cur.step === 'guess') return showRound(cur, now)
  if (cur.step === 'show') {
    if (cur.round >= cur.deck.length) return { state: { ...cur, step: 'over', dueAt: null } }
    return startRound(cur, seats, now)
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
  const picked = isLittle
    ? {
        year: state.minYear + Math.floor((action.year - state.minYear) / BAND_SIZE) * BAND_SIZE,
        bandEnd: Math.min(state.minYear + Math.floor((action.year - state.minYear) / BAND_SIZE) * BAND_SIZE + BAND_SIZE - 1, state.maxYear),
      }
    : { year: action.year, bandEnd: action.year }

  const guessOffset = picked.year - state.minYear
  const next = { ...state, guesses: { ...state.guesses, [player.id]: picked } }
  const reply = { locked: true, guessOffset }
  if (allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
    return { ...showRound(next, now), reply }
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
    if (next.step === 'ready') {
      next = { ...next, players: whoPlays(seats), little: littleOnes(seats) }
    }
    return { state: next }
  }
  if (change === 'left' || change === 'removed') {
    if (next.step === 'ready') {
      return { state: { ...next, players: whoPlays(seats), little: littleOnes(seats) } }
    }
    if (next.step === 'guess') {
      const players = next.players.filter(id => id !== player.id)
      const guesses = { ...next.guesses }
      delete guesses[player.id]
      next = { ...next, players, guesses }
      if (allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
        return showRound(next, now)
      }
      return { state: next }
    }
    return { state: next }
  }
  if (change === 'away' && next.step === 'guess') {
    if (allDone(seats, next.players, id => Object.hasOwn(next.guesses, id))) {
      return showRound(next, now)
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
      dueAt: now + SHOW_MS,
    },
  }
}

// Handles live changes to the photo list (e.g., an owner hides or deletes a photo mid-game).
// A removed photo is dropped immediately without points or revealing its name/year, and replaced
// from the remaining pool if one is available.
function reconcilePhotos(state, list, seats, now, random) {
  if (state.step === 'over') return { state }
  const usable = usablePhotos(list, now)
  const byId = new Map(usable.map(photo => [photo.id, photo]))
  const currentIdx = state.round - 1
  const current = currentIdx >= 0 ? state.deck[currentIdx] : null
  const currentGone = current !== null && !byId.has(current.id)

  const past = currentIdx > 0 ? state.deck.slice(0, currentIdx) : []
  const upcoming = state.deck.slice(Math.max(0, currentIdx + (current ? 1 : 0))).filter(photo => byId.has(photo.id)).map(photo => byId.get(photo.id))
  const usedIds = new Set([
    ...state.playedIds,
    ...past.map(p => p.id).filter(Boolean),
    ...upcoming.map(p => p.id),
    ...(current && !currentGone ? [current.id] : []),
  ])
  const freshReserve = shuffle(usable.filter(photo => !usedIds.has(photo.id)), random)

  const keepCurrent = current && !currentGone
    ? [byId.get(current.id)]
    : current && currentGone && state.step === 'show'
      ? [{ id: null, kind: null, name: null, year: null, removed: true }]
      : []
  const needed = Math.max(0, state.targetCount - (past.length + keepCurrent.length + upcoming.length))
  const additions = freshReserve.slice(0, needed)
  const reserve = freshReserve.slice(needed)
  const deck = [...past, ...keepCurrent, ...upcoming, ...additions]

  if (state.step === 'ready') {
    if (deck.length === 0) return { state: { ...state, deck, reserve, step: 'over', dueAt: null }, window: true }
    return { state: { ...state, deck, reserve, targetCount: Math.min(state.targetCount, deck.length) } }
  }

  if (currentGone) {
    // During `show`, this round was already scored: hide the removed photo immediately and move to the next round.
    if (state.step === 'show') {
      if (state.round >= deck.length) return { state: { ...state, deck, reserve, step: 'over', dueAt: null }, window: true }
      return startRound({ ...state, deck, reserve }, seats, now)
    }
    // During `guess`, drop this round without points and play a replacement photo in its slot.
    const nextRoundIdx = past.length
    if (nextRoundIdx >= deck.length) {
      return { state: { ...state, deck, reserve, step: 'over', dueAt: null }, window: true }
    }
    return startRound({ ...state, deck, reserve, round: nextRoundIdx }, seats, now)
  }

  return { state: { ...state, deck, reserve } }
}

export function photos(state, { seats, photos: list, now, random }) {
  return reconcilePhotos(state, list, seats, now, random)
}

function pillOf(state) {
  if (state.step === 'ready') return `Photo 1 of ${state.deck.length}`
  return `Photo ${Math.min(state.round, state.deck.length)} of ${state.deck.length}`
}

// What the TV sees. Photo IDs go ONLY here, never to phones. True year and caption stay hidden until `show`.
export function tv(state) {
  const span = state.maxYear - state.minYear
  if (state.step === 'ready') {
    return {
      pill: pillOf(state),
      step: 'ready',
      durationMs: READY_MS,
      totalPhotos: state.deck.length,
      minYear: state.minYear,
      span,
    }
  }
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
    }
  }
  if (state.step === 'show') {
    const { rows } = scoreGuesses(state.guesses, current.year)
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
  if (state.step === 'ready') {
    return {
      pill: pillOf(state),
      step: 'ready',
      durationMs: READY_MS,
      totalPhotos: state.deck.length,
      band: state.little.includes(player.id),
    }
  }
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
      lockedCount: Object.keys(state.guesses).length,
      totalCount: state.players.length,
    }
  }
  if (state.step === 'show') {
    const current = state.deck[state.round - 1]
    const { rows } = scoreGuesses(state.guesses, current.year)
    const row = rows.find(entry => entry.id === player.id) ?? null
    return {
      pill: pillOf(state),
      step: 'show',
      durationMs: SHOW_MS,
      minYear: state.minYear,
      span,
      band,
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

function buildMoment(state) {
  if (state.noPhotos) return { text: 'Needs photos from different years' }
  const active = state.seated.length > 0 ? state.seated : Object.keys(state.scores)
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

export function finished(state) {
  if (state.step !== 'over') return null
  return { moment: buildMoment(state) }
}
