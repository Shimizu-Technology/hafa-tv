// Quick Hands: ten tiny challenges on the phone, five seconds each, called by the TV.
//
// Flow:
//   ready (up to 4.5s while phones preload upcoming pictures) -> [play -> reveal] x N -> over
//
// Time is measured on the phone from when it showed the challenge, then verified here
// against sane limits (never before it was sent, never faster than a hand can be, and
// within a fair network allowance so 300 ms delay never penalises a player).

import { allDone, littleOnes, whoPlays } from '../../rounds.mjs'
import {
  RIVAL_NAMES,
  aloneEnding,
  byStrength,
  computerPlayers,
  endAgainst,
  firstAgainst,
  nextAgainst,
  nextStrength,
  roundsAgainst,
} from '../../rivals.mjs'
import { BY_ID, artKeysOf, pickDeck, rivalFloorMs } from './challenges.mjs'

export const HOW_MANY = Object.freeze({ seven: 7, ten: 10, fifteen: 15 })

// Normal starts right around 5 s and gently speeds up toward the end; Relaxed adds 2 s.
// Little players get 8 s (10 s relaxed) on active challenges.
export const TIME_MODES = Object.freeze({
  normal: Object.freeze({ start: 5400, end: 4400, little: 8000, dontTouch: 4600, littleDontTouch: 4200 }),
  relaxed: Object.freeze({ start: 7400, end: 6400, little: 10000, dontTouch: 5600, littleDontTouch: 5000 }),
})

// Ready card waits up to 4.5 s while phones preload the first jobs' pictures, and moves on
// as soon as every connected phone reports its pictures are loaded.
export const READY_MS = 4500
export const REVEAL_MS = 2400
export const FINAL_REVEAL_MS = 2800

// Network grace keeps the server stage open slightly past the player's local limit so a
// 300 ms one-way delay (600 ms round-trip) still lands before the stage closes.
export const NET_GRACE_MS = 1000
export const MAX_NET_ALLOW_MS = 1500
const CLOCK_SLOP_MS = 200

const BASE_POINTS = 5
const MAX_SPEED_POINTS = 5
const STREAK_BONUS = 2
const STREAK_STEP = 3

export const actions = {
  ready: { from: 'any', fields: {} },
  done: { from: 'any', fields: { ms: { min: 0, max: 15_000 } } },
  fail: { from: 'any', fields: { ms: { min: 0, max: 15_000 } } },
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
const here = (ids, seats) => ids.filter(id => seats.some(seat => seat.id === id))

// Challenge time limit for one player (ms).
export function limitFor(mode, round, total, { little = false, dontTouch = false } = {}) {
  const cfg = TIME_MODES[mode] ?? TIME_MODES.normal
  if (dontTouch) return little ? cfg.littleDontTouch : cfg.dontTouch
  if (little) return cfg.little
  const frac = total <= 1 ? 0 : round / (total - 1)
  return Math.round(cfg.start - (cfg.start - cfg.end) * frac)
}

// Verify a phone-measured completion time against sane server limits.
// - Never before the challenge was sent (`now < startedAt`).
// - Never faster than a human hand can complete this challenge (`elapsed < minMs`).
// - Within the player's time limit (`ms <= limitMs`).
// - Allows up to MAX_NET_ALLOW_MS of network round-trip so 300 ms lag never loses points,
//   while preventing a spoofed tiny `ms` long after the challenge started.
export function verifyTime({ ms, startedAt, now, minMs, limitMs, dontTouch = false }) {
  if (now < startedAt) return { ok: false, reason: 'before-sent' }
  const elapsed = now - startedAt
  if (dontTouch) {
    if (elapsed < limitMs - 450) return { ok: false, reason: 'too-early' }
    return { ok: true, ms: limitMs }
  }
  if (elapsed < minMs) return { ok: false, reason: 'too-fast' }
  if (ms > limitMs + 50) return { ok: false, reason: 'too-late' }
  const floor = Math.max(minMs, elapsed - MAX_NET_ALLOW_MS)
  const ceiling = Math.min(limitMs, elapsed + CLOCK_SLOP_MS)
  const trusted = ms >= minMs && ms <= ceiling ? Math.max(ms, floor) : Math.min(limitMs, Math.max(minMs, elapsed))
  return { ok: true, ms: Math.round(clamp(trusted, minMs, limitMs)) }
}

// Points for a single challenge outcome.
// `speedWindowMs` is the round's normal time window so a Little player gets 8 s to finish
// and earn full completion + streak points without earning MORE speed points for the same ms.
export function scoreResult({ ok, ms, minMs, limitMs, speedWindowMs = limitMs, dontTouch, streakAfter, isLast }) {
  if (!ok) return { pts: 0, base: 0, speed: 0, streakBonus: 0 }
  const base = BASE_POINTS
  const speed = dontTouch
    ? 0
    : Math.round(clamp(1 - (ms - minMs) / Math.max(1, speedWindowMs - minMs), 0, 1) * MAX_SPEED_POINTS)
  const streakBonus = streakAfter > 0 && streakAfter % STREAK_STEP === 0 ? STREAK_BONUS : 0
  const mult = isLast ? 2 : 1
  return {
    pts: (base + speed + streakBonus) * mult,
    base: base * mult,
    speed: speed * mult,
    streakBonus: streakBonus * mult,
  }
}

// Build or update the computer player roster for a round.
// Keeps existing computer players' names/slots/scores stable while their colour stays free.
function syncRivals(prevRivals, seats, playingCount, rivalsMode) {
  const taken = new Set(seats.map(s => s.colorSlot))
  const free = [0, 1, 2, 3, 4, 5, 6, 7].filter(slot => !taken.has(slot))
  const wanted = computerPlayers({ people: playingCount, rivals: rivalsMode, free: free.length })
  if (wanted === 0) return []
  const kept = prevRivals.filter(r => !taken.has(r.colorSlot)).slice(0, wanted)
  const usedSlots = new Set(kept.map(r => r.colorSlot))
  const usedNames = new Set(kept.map(r => r.name))
  const out = [...kept]
  for (const slot of free) {
    if (out.length >= wanted) break
    if (usedSlots.has(slot)) continue
    const name = RIVAL_NAMES.find(n => !usedNames.has(n)) ?? `Bot ${out.length + 1}`
    usedSlots.add(slot)
    usedNames.add(name)
    out.push({ name, colorSlot: slot, score: 0, streak: 0 })
  }
  return out
}

// Simulate each computer player's result for this challenge from current strength.
// Every computer player respects `floorMs` (shortest physically possible time + human reaction)
// and rounds compare honestly against the BEST computer player (what the TV shows).
// Converts target team success rate `pTeam` across `n` rivals into per-rival `chance = 1 - (1 - pTeam)^(1/n)`
// so best-of-3 scales smoothly across very slow, slow, normal, strong, and little players.
function runRivals(rivals, ch, spec, limitMs, strength, random, isLittle = false) {
  const s = clamp(strength, 0, 1)
  const floorMs = ch.dontTouch ? limitMs : Math.min(limitMs - 120, rivalFloorMs(ch, spec, isLittle))
  const span = Math.max(120, (limitMs - 60) - floorMs)
  const n = Math.max(1, rivals.length)
  // For `allLittle` (strength capped at 0.50 by games/rivals.mjs), map [0, 0.50] across a tailored band.
  const t = isLittle ? clamp(s / 0.5, 0, 1) : s
  const pTeam = isLittle
    ? byStrength(t, 0.12, 0.86)
    : s <= 0.24
      ? byStrength(s / 0.24, 0.03, 0.24)
      : s <= 0.60
        ? byStrength((s - 0.24) / 0.36, 0.24, 0.93)
        : byStrength((s - 0.60) / 0.40, 0.93, 0.996)
  const perRivalChance = 1 - Math.pow(1 - clamp(pTeam, 0.01, 0.998), 1 / n)
  const baseShare = isLittle
    ? byStrength(t, 0.97, 0.38)
    : s <= 0.24
      ? byStrength(s / 0.24, 0.98, 0.80)
      : s <= 0.48
        ? byStrength((s - 0.24) / 0.24, 0.80, 0.32)
        : s <= 0.72
          ? byStrength((s - 0.48) / 0.24, 0.32, 0.14)
          : byStrength((s - 0.72) / 0.28, 0.14, 0.05)
  return rivals.map(rival => {
    const chance = ch.dontTouch
      ? byStrength(s, ch.weakChance, ch.strongChance)
      : perRivalChance
    const ok = random() < chance
    if (!ok) return { name: rival.name, colorSlot: rival.colorSlot, ok: false, ms: null }
    if (ch.dontTouch) return { name: rival.name, colorSlot: rival.colorSlot, ok: true, ms: limitMs }
    const spread = isLittle ? 0.14 : byStrength(s, 0.10, 0.08)
    const share = baseShare + (random() * 2 - 1) * spread
    const rawMs = Math.round(floorMs + span * clamp(share, 0, 1))
    const ms = clamp(rawMs, floorMs, limitMs - 60)
    return { name: rival.name, colorSlot: rival.colorSlot, ok: true, ms }
  })
}

// Unique sorted art keys needed by the next `count` challenges starting at `fromIndex`.
// Sorted alphabetically so it tells phones which pictures to fetch without revealing job order.
function upcomingArt(specs, fromIndex, count) {
  const keys = new Set()
  const end = Math.min(specs.length, fromIndex + count)
  for (let i = fromIndex; i < end; i++) {
    for (const k of artKeysOf(specs[i])) keys.add(k)
  }
  return [...keys].sort()
}

// ---- Lifecycle

export function start({ seats, options, used, now, random }) {
  const total = HOW_MANY[options.challenges] ?? HOW_MANY.ten
  const timeMode = Object.hasOwn(TIME_MODES, options.time) ? options.time : 'normal'
  const rivalsMode = options.rivals === 'friends' ? 'friends' : 'alone'
  const deck = pickDeck(used ?? [], total, random).map(c => c.id)
  const specs = deck.map(id => BY_ID[id].build(random))
  const who = whoPlays(seats)
  const hasLittle = seats.some(s => s.little)
  const rivals = syncRivals([], seats, who.length, rivalsMode)
  const gameId = `${now.toString(36)}-${Math.floor(random() * 1e6).toString(36)}`
  return {
    window: true,
    state: {
      phase: 'ready',
      gameId,
      deck,
      specs,
      total,
      q: -1,
      who,
      readyBy: [],
      timeMode,
      rivalsMode,
      against: firstAgainst(hasLittle),
      rivals,
      playedRounds: 0,
      tally: {},
      streaks: {},
      dueAt: now + READY_MS,
    },
  }
}

function nextChallenge(before, seats, now, _random) {
  const q = before.q + 1
  if (q >= before.total) return { state: { ...before, phase: 'over', dueAt: null } }

  const who = whoPlays(seats)
  const little = littleOnes(seats).filter(id => who.includes(id))
  const rivals = syncRivals(before.rivals, seats, who.length, before.rivalsMode)
  const ch = BY_ID[before.deck[q]]
  const spec = before.specs[q]

  const normalLimit = limitFor(before.timeMode, q, before.total, { little: false, dontTouch: Boolean(ch.dontTouch) })
  const littleLimit = limitFor(before.timeMode, q, before.total, { little: true, dontTouch: Boolean(ch.dontTouch) })
  const limits = Object.fromEntries(who.map(id => [id, little.includes(id) ? littleLimit : normalLimit]))
  const maxLimit = who.length > 0 ? Math.max(...Object.values(limits)) : normalLimit
  // Show the normal time on the TV unless every playing seat is a Little player;
  // when mixed, the Little player's longer time runs on quietly after the TV hits 0.
  const allLittle = who.length > 0 && little.length === who.length
  const tvLimit = allLittle ? littleLimit : normalLimit

  return {
    window: true,
    used: [ch.id], // Marked used only when shown, so an early end saves the rest.
    state: {
      ...before,
      phase: 'play',
      q,
      who,
      little,
      rivals,
      challengeId: ch.id,
      spec,
      limits,
      normalLimit,
      tvLimit,
      maxLimit,
      allLittle,
      startedAt: now,
      results: {},
      reveal: null,
      dueAt: now + maxLimit + NET_GRACE_MS,
    },
  }
}

function settleRound(state, seats, now, random) {
  const ch = BY_ID[state.challengeId]
  const isLast = state.q === state.total - 1
  const tally = { ...state.tally }
  const streaks = { ...state.streaks }
  const points = {}
  const rows = []
  const roundPlayers = []

  const activeWho = here(state.who, seats)

  for (const id of activeWho) {
    const seat = seats.find(s => s.id === id)
    const limitMs = state.limits[id] ?? state.normalLimit
    let res = state.results[id]
    // For "Don't touch!", anyone who stayed connected, wasn't away, and didn't touch succeeds!
    if (!res && ch.dontTouch && seat?.connected && !seat.away) {
      res = { ok: true, ms: limitMs }
    }
    const ok = Boolean(res?.ok)
    const ms = ok ? res.ms : null
    const nextStreak = ok ? (streaks[id] ?? 0) + 1 : 0
    streaks[id] = nextStreak
    const scored = scoreResult({
      ok, ms, minMs: ch.minMs, limitMs, speedWindowMs: state.normalLimit,
      dontTouch: Boolean(ch.dontTouch), streakAfter: nextStreak, isLast,
    })
    const prev = tally[id] ?? { done: 0, totalMs: 0, timedDone: 0, bestStreak: 0, points: 0 }
    tally[id] = {
      done: prev.done + (ok ? 1 : 0),
      totalMs: prev.totalMs + (ok && !ch.dontTouch ? ms : 0),
      timedDone: (prev.timedDone ?? 0) + (ok && !ch.dontTouch ? 1 : 0),
      bestStreak: Math.max(prev.bestStreak, nextStreak),
      points: prev.points + scored.pts,
    }
    if (scored.pts > 0) points[id] = scored.pts
    roundPlayers.push({ id, score: scored.pts, little: Boolean(seat.little) })
    rows.push({
      id,
      colorSlot: seat.colorSlot,
      rival: false,
      ok,
      ms,
      pts: scored.pts,
      base: scored.base,
      speed: scored.speed,
      streakBonus: scored.streakBonus,
      streak: nextStreak,
    })
  }

  // Resolve computer players for this round. Every rival respects the physical floor + reaction time.
  const rivalLimit = state.normalLimit
  const rivalOutcomes = runRivals(state.rivals, ch, state.spec, rivalLimit, state.against.strength, random, Boolean(state.allLittle))
  const nextRivals = state.rivals.map((rival, i) => {
    const out = rivalOutcomes[i]
    const nextStreak = out.ok ? rival.streak + 1 : 0
    const scored = scoreResult({
      ok: out.ok, ms: out.ms, minMs: ch.minMs, limitMs: rivalLimit, speedWindowMs: state.normalLimit,
      dontTouch: Boolean(ch.dontTouch), streakAfter: nextStreak, isLast,
    })
    const nextScore = rival.score + scored.pts
    roundPlayers.push({ id: null, score: scored.pts, little: false })
    rows.push({
      id: null,
      name: rival.name,
      colorSlot: rival.colorSlot,
      rival: true,
      ok: out.ok,
      ms: out.ms,
      pts: scored.pts,
      base: scored.base,
      speed: scored.speed,
      streakBonus: scored.streakBonus,
      streak: nextStreak,
      total: nextScore,
    })
    return { ...rival, score: nextScore, streak: nextStreak }
  })

  // Sort fastest finishers first, then by points descending, then non-finishers.
  rows.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1
    if (a.ok && b.ok) {
      if (a.pts !== b.pts) return b.pts - a.pts
      return (a.ms ?? Infinity) - (b.ms ?? Infinity)
    }
    return 0
  })

  // Honest comparison against the BEST computer player (matches what the TV shows).
  // In the first two rounds, let strength move faster via games/rivals.mjs' nextStrength
  // so it settles quickly for both very slow players and strong players.
  let against = nextAgainst(state.against, roundPlayers)
  if (state.playedRounds < 2 && state.rivals.length > 0 && activeWho.length > 0) {
    const wonDelta = against.won - state.against.won
    const lostDelta = against.lost - state.against.lost
    const won = wonDelta > 0 ? true : lostDelta > 0 ? false : null
    if (won !== null) {
      const hasLittle = roundPlayers.some(p => p.id !== null && p.little)
      let stepped = nextStrength(against.strength, won, hasLittle)
      stepped = nextStrength(stepped, won, hasLittle)
      against = { ...against, strength: stepped }
    }
  }

  return {
    window: true,
    points,
    state: {
      ...state,
      phase: 'reveal',
      rivals: nextRivals,
      against,
      playedRounds: state.playedRounds + 1,
      tally,
      streaks,
      reveal: { rows, gains: points },
      dueAt: now + (isLast ? FINAL_REVEAL_MS : REVEAL_MS),
    },
  }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random }) {
  if (state.phase === 'ready') return nextChallenge(state, seats, now, random)
  if (state.phase === 'play') return settleRound(state, seats, now, random)
  return nextChallenge(state, seats, now, random)
}

function maybeSettle(state, seats, now, random) {
  if (state.phase === 'ready') {
    if (allDone(seats, state.who, id => state.readyBy.includes(id))) {
      return nextChallenge(state, seats, now, random)
    }
    return { state }
  }
  if (state.phase !== 'play') return { state }
  if (allDone(seats, state.who, id => Object.hasOwn(state.results, id))) {
    return settleRound(state, seats, now, random)
  }
  return { state }
}

export function act(state, { seats, player, action, now, random }) {
  const { id } = player
  if (action.type === 'ready') {
    if (state.phase !== 'ready') return { refuse: 'not-now' }
    if (!state.who.includes(id)) return { refuse: 'not-you' }
    if (state.readyBy.includes(id)) return { state, reply: { ok: true } }
    const readyBy = [...state.readyBy, id]
    return { ...maybeSettle({ ...state, readyBy }, seats, now, random), reply: { ok: true } }
  }
  if (state.phase !== 'play') return { refuse: 'not-now' }
  if (!state.who.includes(id)) return { refuse: 'not-you' }
  if (Object.hasOwn(state.results, id)) return { refuse: 'already' }

  const ch = BY_ID[state.challengeId]
  const limitMs = state.limits[id] ?? state.normalLimit

  if (action.type === 'fail') {
    if (now < state.startedAt) return { refuse: 'bad-choice' }
    const elapsed = clamp(now - state.startedAt, 0, limitMs)
    const ms = clamp(action.ms, 0, elapsed + CLOCK_SLOP_MS)
    const results = { ...state.results, [id]: { ok: false, ms: Math.min(ms, limitMs) } }
    return { ...maybeSettle({ ...state, results }, seats, now, random), reply: { ok: false } }
  }

  if (action.type === 'done') {
    const check = verifyTime({
      ms: action.ms,
      startedAt: state.startedAt,
      now,
      minMs: ch.minMs,
      limitMs,
      dontTouch: Boolean(ch.dontTouch),
    })
    if (!check.ok) return { refuse: check.reason === 'too-early' ? 'not-now' : 'bad-choice' }
    const results = { ...state.results, [id]: { ok: true, ms: check.ms } }
    return { ...maybeSettle({ ...state, results }, seats, now, random), reply: { ok: true, ms: check.ms } }
  }

  return { refuse: 'unknown' }
}

export function seat(state, { seats, player, change, now, random }) {
  if (change === 'joined' || change === 'back') {
    return { state }
  }
  if (change === 'left' || change === 'removed') {
    const { [player.id]: _gone, ...tally } = state.tally
    const { [player.id]: _s, ...streaks } = state.streaks
    return maybeSettle({ ...state, tally, streaks }, seats, now, random)
  }
  // 'away'
  return maybeSettle(state, seats, now, random)
}

export function skip(state, { seats, now, random }) {
  if (state.phase === 'reveal') return { refuse: 'not-now' }
  return nextChallenge(state, seats, now, random)
}

// ---- Views

const isLast = state => state.q === state.total - 1
const isNextLast = state => state.q === state.total - 2

export function tv(state, { seats }) {
  if (state.phase === 'ready') {
    return {
      phase: 'ready',
      pill: 'Get ready!',
      total: state.total,
      durationMs: READY_MS,
      preload: upcomingArt(state.specs, 0, 5),
      rivals: state.rivals.map(({ name, colorSlot }) => ({ name, colorSlot })),
    }
  }
  const pill = `${state.q + 1} of ${state.total}`
  if (state.phase === 'play') {
    // Only players who SUCCEEDED get a green tick on the TV (never someone who touched in "Hands off!").
    const done = here(Object.keys(state.results).filter(id => state.results[id].ok), seats)
    return {
      phase: 'play',
      gameId: state.gameId,
      pill,
      round: state.q + 1,
      total: state.total,
      double: isLast(state),
      showLimitMs: state.tvLimit ?? state.normalLimit,
      challenge: state.spec.tv,
      done,
      rivals: state.rivals.map(({ name, colorSlot }) => ({ name, colorSlot })),
    }
  }
  if (state.phase === 'reveal') {
    const rows = state.reveal.rows
      .filter(row => row.rival || seats.some(s => s.id === row.id))
      .map(({ id, name, colorSlot, rival, ok, ms, pts, streak, total }) => (
        rival
          ? { name, colorSlot, rival: true, ok, ms, pts, streak, total }
          : { id, colorSlot, ok, ms, pts, streak }
      ))
    const gains = Object.fromEntries(
      Object.entries(state.reveal.gains).filter(([id, n]) => n > 0 && seats.some(s => s.id === id)),
    )
    const against = roundsAgainst(state.against)
      ?? (seats.length === 1 && (state.against.won > 0 || state.against.lost > 0)
        ? [state.against.won, state.against.lost]
        : null)
    return {
      phase: 'reveal',
      pill,
      round: state.q + 1,
      total: state.total,
      double: isLast(state),
      nextDouble: isNextLast(state),
      preload: upcomingArt(state.specs, state.q + 1, 3),
      challenge: state.spec.tv,
      results: rows,
      gains,
      ...(against ? { against } : {}),
    }
  }
  return { phase: 'over', pill: `${state.total} of ${state.total}` }
}

export function phone(state, { seats, player }) {
  const { id } = player
  if (state.phase === 'ready') {
    return {
      phase: 'ready',
      pill: 'Get ready!',
      total: state.total,
      durationMs: READY_MS,
      preload: upcomingArt(state.specs, 0, 5),
      little: Boolean(player.little),
      rivals: state.rivals.length,
    }
  }
  if (!state.who.includes(id)) return null
  const pill = `${state.q + 1} of ${state.total}`
  if (state.phase === 'play') {
    const isLittle = state.little.includes(id)
    const limitMs = state.limits[id] ?? state.normalLimit
    const ch = BY_ID[state.challengeId]
    const waiting = state.who.filter(other => !Object.hasOwn(state.results, other) && seats.some(s => s.id === other && !s.away))
    const mine = state.results[id] ?? null
    return {
      phase: 'play',
      gameId: state.gameId,
      pill,
      round: state.q + 1,
      total: state.total,
      double: isLast(state),
      limitMs,
      minMs: ch.minMs,
      roundGraceMs: (state.maxLimit - limitMs) + NET_GRACE_MS,
      little: isLittle,
      streak: state.streaks[id] ?? 0,
      challenge: isLittle ? state.spec.little : state.spec.normal,
      mine,
      waiting,
    }
  }
  if (state.phase === 'reveal') {
    const myRow = state.reveal.rows.find(row => row.id === id) ?? { ok: false, ms: null, pts: 0, base: 0, speed: 0, streakBonus: 0, streak: 0 }
    const fastest = state.reveal.rows
      .filter(row => row.ok)
      .sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity))[0] ?? null
    return {
      phase: 'reveal',
      pill,
      round: state.q + 1,
      total: state.total,
      double: isLast(state),
      nextDouble: isNextLast(state),
      preload: upcomingArt(state.specs, state.q + 1, 3),
      challenge: { id: state.spec.tv.id, shout: state.spec.tv.shout, art: state.spec.tv.art ?? null },
      mine: {
        ok: myRow.ok,
        ms: myRow.ms,
        pts: myRow.pts,
        base: myRow.base,
        speed: myRow.speed,
        streakBonus: myRow.streakBonus,
        streak: myRow.streak,
      },
      fastest: fastest ? { id: fastest.id, name: fastest.name ?? null, rival: Boolean(fastest.rival), ms: fastest.ms } : null,
    }
  }
  return { phase: 'over', pill: `${state.total} of ${state.total}` }
}

// ---- The end

export function finished(state, { seats, early }) {
  if (state.phase !== 'over' && !early) return null
  if (early && state.playedRounds === 0) return null

  const solo = aloneEnding(state.against, seats)
  if (solo) return solo
  // If a friend left mid-game and the remaining player finished against computer players,
  // still report the head-to-head against the computer instead of handing out an empty solo win.
  if (seats.length === 1 && (state.against.won > 0 || state.against.lost > 0)) {
    return endAgainst(seats[0].id, state.against.won, state.against.lost)
  }

  const entries = seats.map(({ id }) => ({
    id,
    ...(state.tally[id] ?? { done: 0, totalMs: 0, timedDone: 0, bestStreak: 0, points: 0 }),
  }))
  const best = Math.max(0, ...entries.map(e => e.points))
  if (best === 0) {
    if (early) return null
    return {
      moment: { text: 'No points this time. Rematch!', ids: [] },
      standings: seats.map(({ id }) => ({ id, place: null })),
    }
  }
  const winners = entries.filter(e => e.points === best)
  if (winners.length > 1) {
    return { moment: { text: 'Dead heat — lightning hands!', ids: winners.map(w => w.id) } }
  }
  const [winner] = winners
  if (winner.bestStreak >= 5) {
    return { moment: { text: `${winner.bestStreak} challenges in a row!`, ids: [winner.id] } }
  }
  // Only say "Fastest hands" when the winner ACTUALLY has the lowest average completion time!
  const timedEntries = entries.filter(e => e.timedDone >= 3)
  const lowestAvg = timedEntries.length > 0
    ? Math.min(...timedEntries.map(e => e.totalMs / e.timedDone))
    : Infinity
  if (winner.timedDone >= 3 && (winner.totalMs / winner.timedDone) <= lowestAvg + 0.5) {
    const avg = (winner.totalMs / winner.timedDone / 1000).toFixed(1)
    return { moment: { text: `Fastest hands: ${avg} s average!`, ids: [winner.id] } }
  }
  return { moment: { text: `Nailed ${winner.done} of ${state.playedRounds}!`, ids: [winner.id] } }
}
