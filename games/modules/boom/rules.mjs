// Coconut Boom: crabs drop coconuts in a 15x9 maze of sandcastles and glide out of the way.
//
// ready -> play, a live round -> count, the points -> play again or over.
// wait: nobody is here to play right now (e.g. phone locked). The room ends the game after a while.
//
// Alone: you play against 3 computer crabs. With 2+ people they go away unless Computer players is Always.

import {
  REACT_STEPS, RIVAL_NAMES, aloneEnding, byStrength, computerPlayers, firstAgainst, keepAgainst, nextAgainst, nextStrength, roundsAgainst, seeLate,
} from '../../rivals.mjs'
import { littleOnes, whoPlays } from '../../rounds.mjs'

const READY_MS = 6_000
const COUNT_MS = 3_800
const ROUNDS = { three: 3, five: 5 }
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7]

const PLACE_POINTS = [30, 20, 12]
const HIT_POINTS = 8
const CASTLE_POINTS = 1

export const actions = {}

// Somebody alone goes on with the strength of their last game, and starts no lower than this. Even against these,
// somebody who only walks around and never drops a coconut hardly ever wins.
const KEPT = { least: 0.2 }

// A quarter of the rounds against the computer end level, both still there or both out at once. For whoever is weak that
// feels like another one not won, so here the computers get weaker after it as well.
function afterLevel(before, against, crabs) {
  if (!crabs.some(({ id }) => id === null) || against === before || against.won > before.won || against.lost > before.lost) return against
  return { ...against, strength: nextStrength(before.strength, false, crabs.some(({ little }) => little)) }
}

export const start = ({ seats, options, kept, now }) => {
  const anyLittle = littleOnes(seats).length > 0
  return {
    state: withPlayers({
      step: 'ready',
      round: 0,
      rounds: ROUNDS[options.rounds] ?? 3,
      rivals: options.rivals ?? 'alone',
      speed: options.speed ?? 'normal',
      slots: {},
      crabs: [],
      against: firstAgainst(anyLittle, seats, kept, KEPT),
      totals: {},
      before: {},
      wins: {},
      botWins: 0,
      hits: {},
      castles: {},
      comebacks: {},
      result: null,
      moment: null,
      playedAt: null,
      dueAt: now + READY_MS,
    }, seats),
  }
}

// Who plays the next round and in which colour. Computer players fill in when alone or when Always is set.
function withPlayers(state, seats) {
  const active = whoPlays(seats)
  const little = littleOnes(seats)
  const used = new Set()
  const crabs = seats.map((seat, i) => {
    const slot = typeof seat.colorSlot === 'number'
      ? seat.colorSlot
      : (state.slots[seat.id] ?? SLOTS.find(s => !used.has(s)) ?? (i % SLOTS.length))
    used.add(slot)
    return {
      id: seat.id,
      slot,
      little: little.includes(seat.id),
      off: !active.includes(seat.id),
      name: null,
    }
  })
  const slots = Object.fromEntries(crabs.map(({ id, slot }) => [id, slot]))
  const free = SLOTS.filter(slot => !used.has(slot))
  const bots = computerPlayers({ people: active.length, rivals: state.rivals, free: free.length, alone: 3, room: 4 })
  for (let i = 0; i < bots; i++) {
    crabs.push({ id: null, slot: free[i], little: false, off: false, name: RIVAL_NAMES[i] })
  }
  return { ...state, slots, crabs }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats, now)
  if (state.step === 'play') return count(state, seats, outcome, now)
  return next(state, seats, now)
}

function play(state, seats, now) {
  const active = whoPlays(seats)
  if (active.length === 0) {
    return { state: withPlayers({ ...state, step: 'wait', result: null, dueAt: null }, seats), window: true }
  }
  const nextState = withPlayers({
    ...state,
    step: 'play',
    round: state.round + 1,
    result: null,
    playedAt: now,
    dueAt: null,
  }, seats)
  return { state: nextState, window: true }
}

function addMap(base, more) {
  const keys = new Set([...Object.keys(base), ...Object.keys(more)])
  return Object.fromEntries([...keys].map(id => [id, (base[id] ?? 0) + (more[id] ?? 0)]))
}

// Placement points for a group of tied ranks starting at `rank` (0-indexed).
function placeShare(rank, count) {
  let sum = 0
  for (let k = 0; k < count; k++) sum += PLACE_POINTS[rank + k] ?? 0
  return Math.round(sum / count)
}

function count(state, seats, outcome, now) {
  const { order, hits, castles, comebacks } = outcome
  const participants = state.crabs.map((crab, i) => ({ ...crab, i, rankVal: order[i] })).filter(c => !c.off)
  // Higher rankVal survived longer (Infinity-like sentinel = survived to end).
  const sorted = [...participants].sort((a, b) => b.rankVal - a.rankVal)
  const placePts = new Array(state.crabs.length).fill(0)
  const places = new Array(state.crabs.length).fill(participants.length)
  let idx = 0
  while (idx < sorted.length) {
    let end = idx + 1
    while (end < sorted.length && sorted[end].rankVal === sorted[idx].rankVal) end++
    const share = placeShare(idx, end - idx)
    for (let k = idx; k < end; k++) {
      placePts[sorted[k].i] = share
      places[sorted[k].i] = idx + 1
    }
    idx = end
  }

  const topVal = sorted.length > 0 ? sorted[0].rankVal : -1
  const winnerIndices = sorted.filter(c => c.rankVal === topVal).map(c => c.i)

  const points = {}
  const roundHits = {}
  const roundCastles = {}
  const roundComebacks = {}
  const wins = {}
  const roundScores = state.crabs.map((crab, i) => {
    if (crab.off) return 0
    const total = placePts[i] + (hits[i] ?? 0) * HIT_POINTS + (castles[i] ?? 0) * CASTLE_POINTS
    if (crab.id !== null) {
      points[crab.id] = total
      roundHits[crab.id] = hits[i] ?? 0
      roundCastles[crab.id] = castles[i] ?? 0
      roundComebacks[crab.id] = comebacks[i] ?? 0
      if (winnerIndices.length === 1 && winnerIndices[0] === i) wins[crab.id] = 1
    }
    return total
  })

  const against = afterLevel(state.against, nextAgainst(
    state.against,
    state.crabs.flatMap(({ id, little, off }, i) => (off ? [] : [{ id, little, score: order[i] }])),
  ), state.crabs)

  const result = {
    winners: winnerIndices,
    places,
    scores: roundScores,
    points,
    hits: roundHits,
    castles: roundCastles,
  }

  const botWon = winnerIndices.length > 0 && winnerIndices.every(i => state.crabs[i].id === null)

  return {
    state: {
      ...state,
      step: 'count',
      against,
      result,
      before: state.totals,
      totals: addMap(state.totals, points),
      wins: addMap(state.wins, wins),
      botWins: (state.botWins ?? 0) + (botWon ? 1 : 0),
      hits: addMap(state.hits, roundHits),
      castles: addMap(state.castles, roundCastles),
      comebacks: addMap(state.comebacks, roundComebacks),
      dueAt: now + COUNT_MS,
    },
    points,
    keep: keepAgainst(against),
    window: true,
  }
}

function next(state, seats, now) {
  if (state.round < state.rounds) return play(state, seats, now)
  return { state: { ...state, step: 'over', moment: momentOf(state, seats), dueAt: null }, window: true }
}

const mostOf = (seats, totals) => Math.max(0, ...seats.map(({ id }) => totals[id] ?? 0))

function momentOf(state, seats, early = false) {
  const { totals, before, wins, hits, comebacks, result } = state
  const played = !early && result !== null
  const most = mostOf(seats, totals)
  if (seats.length === 0 || most === 0) return null
  const winners = seats.map(({ id }) => id).filter(id => (totals[id] ?? 0) === most)
  if (winners.length > 1) return { text: early ? 'Level when the game stopped!' : 'They share the beach!' }
  const [id] = winners
  if (played && (before[id] ?? 0) < mostOf(seats, before)) return { text: 'Came from behind in the last round!' }
  if ((comebacks[id] ?? 0) > 0 && (wins[id] ?? 0) > 0) return { text: 'Came back as a ghost and won!' }
  if ((wins[id] ?? 0) > 1) return { text: `Last crab standing ${wins[id]} times!` }
  if ((hits[id] ?? 0) > 1) return { text: `Splashed ${hits[id]} crabs with coconut milk!` }
  if ((hits[id] ?? 0) === 1) return { text: 'Splashed a rival and took the win!' }
  return { text: 'Outlasted everyone in the sandcastles!' }
}

// When 2+ people play with computer players (Always) and computers won every single round, crown nobody.
function computerSweepEnding(state) {
  const { botWins = 0, round = 0 } = state
  if (!state.against?.alone && round > 0 && botWins === round) {
    return {
      moment: {
        title: 'The computer won!',
        text: round > 1 ? 'The computer won every round!' : 'The computer won!',
        ids: [],
      },
      standings: [],
    }
  }
  return null
}

export const act = () => ({ refuse: 'unknown' })

export function seat(state, { seats, now }) {
  if (state.step === 'ready') return { state: withPlayers(state, seats) }
  if (state.step === 'wait' && whoPlays(seats).length > 0) return play(state, seats, now)
  return { state }
}

export function skip(state, { seats, now }) {
  if (state.step === 'wait') return { refuse: 'not-now' }
  if (state.step === 'ready') return play(state, seats, now)
  return next(state, seats, now)
}

export function finished(state, { seats, early }) {
  if (state.step === 'over') {
    return aloneEnding(state.against, seats) ?? computerSweepEnding(state) ?? { moment: state.moment }
  }
  if (!early) return null
  return aloneEnding(state.against, seats) ?? computerSweepEnding(state) ?? (momentOf(state, seats, true) ? { moment: momentOf(state, seats, true) } : null)
}

const pill = state => (state.step === 'ready' ? '' : `Round ${Math.max(1, state.round)} of ${state.rounds}`)

export const tv = state => ({
  step: state.step,
  crabs: state.crabs.map(({ id, slot, off, name }) => ({ id, slot, off, name })),
  winners: state.result?.winners ?? [],
  places: state.result?.places ?? [],
  scores: state.result?.scores ?? [],
  points: state.result?.points ?? {},
  against: state.step === 'count' ? roundsAgainst(state.against) : null,
  solo: state.against.alone || null, // Whose rounds those are.
  pill: pill(state),
})

export function phone(state, { player, now }) {
  const idx = state.crabs.findIndex(({ id }) => id === player.id)
  if (idx === -1) return null
  const me = state.crabs[idx]
  if (state.step === 'play' && me.off) return null
  const { result } = state
  return {
    step: state.step,
    slot: me.slot,
    off: me.off,
    little: me.little,
    won: result ? result.winners.includes(idx) : false,
    shared: result ? result.winners.length > 1 : false,
    place: result ? result.places[idx] : null,
    hits: result?.hits[player.id] ?? 0,
    points: result?.points[player.id] ?? null,
    lastRound: state.round >= state.rounds,
    goMs: state.playedAt === null ? 0 : Math.max(0, state.playedAt + WAIT_STEPS * 1000 / STEPS - now),
    fuseMs: FUSE_STEPS * 1000 / STEPS,
    ghostCooldownMs: GHOST_COOLDOWN * 1000 / STEPS,
    pill: pill(state),
  }
}

// --- The live round ---

export const COLS = 15
export const ROWS = 9
export const CELLS = COLS * ROWS
export const CELL_PX = 42
export const BOARD_X = 165
export const BOARD_Y = 81
export const RIM_PAD = 0.65
export const RIM_PERIM = 2 * (COLS + ROWS) // 48 grid units around the perimeter

export const TILE_OPEN = 0
export const TILE_ROCK = 1
export const TILE_CASTLE = 2
export const TILE_TIDE = 3

export const STEPS = 30
export const WAIT_STEPS = 3 * STEPS
export const PLAY_STEPS = 75 * STEPS
export const TIDE_START_LEFT = 25 * STEPS // Last 25 s: ring by ring, announced 4 s before
export const TIDE_WARN_STEPS = 4 * STEPS
export const TIDE_RING_INTERVAL = 6 * STEPS // Rings 0, 1, 2, 3 at 21s, 15s, 9s, 3s left
const END_STEPS = 60
const REMEMBER_STEPS = 31

export const FUSE_STEPS = 75 // 2.5 seconds
export const GHOST_FUSE_STEPS = 69 // 2.3 seconds after landing
export const THROW_AIR_STEPS = 9 // 0.3 seconds arc from rim into lane
export const CHAIN_STEPS = 2
export const SPLASH_STEPS = 12
export const SPLASH_CONFIRM_STEPS = 8 // ~267 ms (~250 ms) grace window during splash so an in-flight 300 ms thumb arrives and dodges
export const GHOST_COOLDOWN = 5 * STEPS // 5 seconds between ghost throws
export const INVULN_STEPS = 45 // 1.5 seconds shimmer after helmet pop or comeback
export const LITTLE_OWN_FORGIVE = 4 // Little players get 4 own-coconut forgives per round (shown by helmet)
const LITTLE_OWN_INVULN = 88 // ~2.9 s breathing room after an own-coconut save so rapid tapping lasts >= 30 s median
export const FORGIVE_STEPS = 8 // ~267 ms (~250 ms) splash & tide lag forgiveness
const OWN_BOMB_GRACE_STEPS = 24 // 0.8 s grace to reverse past your own freshly dropped coconut (saves 300 ms lag dead-ends)
const WISH_STEPS = 8 // Remember a quick button press for 266 ms (helps high-latency phones too)

export const MAX_BOMBS_CAP = 4
export const MAX_RANGE_CAP = 5
export const MAX_FEET_CAP = 3
const MAX_PICKUPS_ON_BOARD = 12

const SPEEDS = { gentle: 0.084, normal: 0.102 } // Grid cells per step (~3.06 cells/s normal: snappy, never overshoots a 1-cell turn at 300 ms)
const FEET_BONUS = 0.12 // +12% per quicker-feet pickup (up to +36%)
const GHOST_SPEED = 0.155 // Brisk glide along the rim
const DEADZONE = 0.06
const FULL_PUSH = 0.7

export const PICKUPS = { bomb: 0, range: 1, feet: 2 }
export const EVENTS = { hop: 0, drop: 1, pop: 2, pickup: 3, hit: 4, helmet: 5, comeback: 6, tide: 7, throwBomb: 8 }
export const FLAGS = { ghost: 1, helmet: 2, invuln: 4, small: 8, gone: 16, readyThrow: 32, moving: 64 }

const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]] // up, right, down, left

// 8 mirrored spawns: 4 corners first, then left/right mids, then top/bottom mids.
export const SPAWNS = Object.freeze([
  [0, 0], [14, 8], [14, 0], [0, 8],
  [0, 4], [14, 4], [7, 0], [7, 8],
])

export const cellOf = (c, r) => r * COLS + c
export const colOf = cell => cell % COLS
export const rowOf = cell => Math.floor(cell / COLS)
export const inBounds = (c, r) => c >= 0 && c < COLS && r >= 0 && r < ROWS

// Safe clear cells around each active spawn so every spawn has >= 2 free cells and a safe corner escape.
function safeZoneFor(count) {
  const safe = new Set()
  const addMirrored = (c, r) => {
    safe.add(cellOf(c, r))
    safe.add(cellOf(COLS - 1 - c, r))
    safe.add(cellOf(c, ROWS - 1 - r))
    safe.add(cellOf(COLS - 1 - c, ROWS - 1 - r))
  }
  // Corners: L-turn around rock (1,1) so even a tick-1 drop on (0,0) escapes to (2,1).
  for (const [c, r] of [[0, 0], [1, 0], [0, 1], [2, 0], [2, 1]]) addMirrored(c, r)
  if (count >= 5) {
    // Mid-sides (0,4) and (14,4): safe escape into (2,3)/(2,5).
    for (const [c, r] of [[0, 4], [0, 3], [1, 4], [2, 4], [2, 3]]) addMirrored(c, r)
  }
  if (count >= 7) {
    // Mid-top/bottom (7,0) and (7,8): safe escape around rock (7,1) via (6,0)->(6,1).
    for (const [c, r] of [[7, 0], [6, 0], [6, 1]]) addMirrored(c, r)
  }
  return safe
}

// 15x9 mirrored board made purely from `random`. Every active spawn has a guaranteed safe way out.
export function makeBoard(count, random) {
  const tiles = new Uint8Array(CELLS)
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (c % 2 === 1 && r % 2 === 1) tiles[cellOf(c, r)] = TILE_ROCK
    }
  }
  const safe = safeZoneFor(count)
  const setSym = (c, r, val) => {
    tiles[cellOf(c, r)] = val
    tiles[cellOf(COLS - 1 - c, r)] = val
    tiles[cellOf(c, ROWS - 1 - r)] = val
    tiles[cellOf(COLS - 1 - c, ROWS - 1 - r)] = val
  }
  // When 5+ crabs play, always place a sandcastle buffer at (0,2) and its mirrors so edge spawns don't blast each other on step 1.
  if (count >= 5) setSym(0, 2, TILE_CASTLE)

  const eligible = []
  for (let r = 0; r <= Math.floor(ROWS / 2); r++) {
    for (let c = 0; c <= Math.floor(COLS / 2); c++) {
      const idx = cellOf(c, r)
      if (tiles[idx] !== TILE_OPEN || safe.has(idx)) continue
      eligible.push([c, r])
      const inner = c >= 3 && r >= 2
      if (random() < (inner ? 0.60 : 0.50)) setSym(c, r, TILE_CASTLE)
    }
  }
  // Guarantee a rich maze even on an extreme seed.
  let castleCount = 0
  for (let i = 0; i < CELLS; i++) if (tiles[i] === TILE_CASTLE) castleCount++
  for (const [c, r] of eligible) {
    if (castleCount >= 24) break
    if (tiles[cellOf(c, r)] === TILE_OPEN) {
      setSym(c, r, TILE_CASTLE)
      castleCount += 4
    }
  }
  return tiles
}

export function spawnPositions(count, random) {
  const poolSize = count <= 4 ? 4 : count <= 6 ? 6 : 8
  const picks = SPAWNS.slice(0, poolSize).map(([c, r]) => [c, r])
  for (let i = picks.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[picks[i], picks[j]] = [picks[j], picks[i]]
  }
  return picks.slice(0, count)
}

export function rimToGrid(pos) {
  const p = ((pos % RIM_PERIM) + RIM_PERIM) % RIM_PERIM
  if (p < COLS) return { x: p, y: -RIM_PAD, tx: 1, ty: 0, inDx: 0, inDy: 1, lane: Math.min(COLS - 1, Math.floor(p)), edge: 0 }
  if (p < COLS + ROWS) return { x: COLS + RIM_PAD, y: p - COLS, tx: 0, ty: 1, inDx: -1, inDy: 0, lane: Math.min(ROWS - 1, Math.floor(p - COLS)), edge: 1 }
  if (p < 2 * COLS + ROWS) return { x: COLS - (p - COLS - ROWS), y: ROWS + RIM_PAD, tx: -1, ty: 0, inDx: 0, inDy: -1, lane: Math.min(COLS - 1, Math.max(0, Math.floor(COLS - (p - COLS - ROWS)))), edge: 2 }
  return { x: -RIM_PAD, y: ROWS - (p - 2 * COLS - ROWS), tx: 0, ty: -1, inDx: 1, inDy: 0, lane: Math.min(ROWS - 1, Math.max(0, Math.floor(ROWS - (p - 2 * COLS - ROWS)))), edge: 3 }
}

// Nearest point on the rim from grid position (x, y).
function nearestRimPos(x, y) {
  const dTop = y
  const dBot = ROWS - y
  const dLeft = x
  const dRight = COLS - x
  const m = Math.min(dTop, dBot, dLeft, dRight)
  const cx = Math.max(0.5, Math.min(COLS - 0.5, x))
  const cy = Math.max(0.5, Math.min(ROWS - 0.5, y))
  if (m === dTop) return cx
  if (m === dRight) return COLS + cy
  if (m === dBot) return COLS + ROWS + (COLS - cx)
  return 2 * COLS + ROWS + (ROWS - cy)
}

export function gridToPx(x, y) {
  return [BOARD_X + x * CELL_PX, BOARD_Y + y * CELL_PX]
}

export function ringOf(c, r) {
  return Math.min(c, COLS - 1 - c, r, ROWS - 1 - r)
}

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const active = state.crabs.filter(c => !c.off)
  const duel = active.length === 2
  const tiles = makeBoard(active.length, random)
  const spawns = spawnPositions(active.length, random)
  let spawnIdx = 0
  const baseSpeed = SPEEDS[state.speed] ?? SPEEDS.normal
  const crabs = state.crabs.map(({ id, slot, little, off }, idx) => {
    if (off) {
      const rp = nearestRimPos(7.5, 0.5)
      const g = rimToGrid(rp)
      return {
        idx, id, slot, little, off: true, gone: true, ghost: true, revived: true, small: false,
        helmet: false, invuln: 0, x: g.x, y: g.y, rimPos: rp, faceX: 0, faceY: 1,
        moving: false, wish: 0, ghostRest: 0, maxBombs: 1, range: 2, feet: 0,
        passBombs: [], trail: [], lastThumb: null, outAt: 0, hits: 0, castles: 0, comebacks: 0, ai: {},
      }
    }
    const [c, r] = spawns[spawnIdx++]
    const fx = c < COLS / 2 ? 1 : -1
    return {
      idx, id, slot, little, off: false, gone: false, ghost: false, revived: false, small: false,
      helmet: Boolean(little || duel), ownSafe: little ? LITTLE_OWN_FORGIVE : 0, invuln: 0, x: c + 0.5, y: r + 0.5, rimPos: nearestRimPos(c + 0.5, r + 0.5),
      faceX: fx, faceY: 0, moving: false, wish: 0, ghostRest: 0,
      maxBombs: 1, range: 2, feet: 0, passBombs: [], trail: [[c + 0.5, r + 0.5]], lastThumb: null, thumbs: [],
      outAt: null, hits: 0, castles: 0, comebacks: 0, ai: {},
    }
  })

  return {
    step: 0,
    left: PLAY_STEPS,
    ended: null,
    baseSpeed,
    strength: state.against?.strength ?? state.strength ?? 0.35,
    tiles,
    tideRing: -1, // Rings <= tideRing are flooded
    tideWarnRing: -1, // Ring currently showing 2s warning
    nextBombId: 1,
    bombs: [], // { id, c, r, fuse, air, range, owner, slot, small, fromX, fromY }
    splashes: [], // { step, c, r, arms: [u,r,d,l], owner, slot, left, cells: [[c,r],...] }
    pickups: [], // { c, r, kind }
    broken: [], // [step, cell]
    events: [], // [step, kind, crab, by]
    seen: [], // Delayed snapshots for computer players (REACT_STEPS = 8 steps late)
    crabs,
    winners: [],
  }
}

// Compute the cells reached by a coconut at (c, r) with `range`. Stops at rock, tide, edge, or 1 sandcastle.
export function blastArms(tiles, c, r, range) {
  const arms = [0, 0, 0, 0]
  const cells = [[c, r]]
  const castles = []
  for (let d = 0; d < 4; d++) {
    const [dx, dy] = DIRS[d]
    for (let k = 1; k <= range; k++) {
      const nc = c + dx * k
      const nr = r + dy * k
      if (!inBounds(nc, nr)) break
      const t = tiles[cellOf(nc, nr)]
      if (t === TILE_ROCK || t === TILE_TIDE) break
      arms[d] = k
      cells.push([nc, nr])
      if (t === TILE_CASTLE) {
        castles.push([nc, nr])
        break
      }
    }
  }
  return { arms, cells, castles }
}

// Snapshot of only what is visible on the TV screen, for computer players 250 ms later.
function makePicture(w) {
  return {
    step: w.step,
    left: w.left,
    tiles: Uint8Array.from(w.tiles),
    tideRing: w.tideRing,
    tideWarnRing: w.tideWarnRing,
    bombs: w.bombs.map(b => ({ c: b.c, r: b.r, fuse: b.fuse + b.air, range: b.range, owner: b.owner })),
    splashes: w.splashes.filter(s => s.left > SPLASH_STEPS - SPLASH_CONFIRM_STEPS).map(s => ({ cells: s.cells })),
    pickups: w.pickups.map(p => ({ c: p.c, r: p.r, kind: p.kind })),
    crabs: w.crabs.map(c => ({
      x: c.x, y: c.y, rimPos: c.rimPos, ghost: c.ghost, gone: c.gone, off: c.off, person: c.id !== null,
      helmet: c.helmet, range: c.range, maxBombs: c.maxBombs, ghostRest: c.ghostRest,
    })),
  }
}

// --- Smooth Grid-Assisted Corner-Rounding Movement ---

function isSolidFor(w, crab, c, r) {
  if (!inBounds(c, r)) return true
  if (w.tiles[cellOf(c, r)] !== TILE_OPEN) return true
  for (const b of w.bombs) {
    if (b.air !== 0 || b.c !== c || b.r !== r) continue
    if (crab.passBombs.includes(b.id)) continue
    if (b.owner === crab.idx && w.step - b.born <= OWN_BOMB_GRACE_STEPS) continue
    return true
  }
  return false
}

export function moveCrab(w, crab, thumb, speed) {
  // Update bomb pass-through list: once you walk off a coconut you dropped, it becomes solid.
  if (crab.passBombs.length > 0) {
    crab.passBombs = crab.passBombs.filter(id => {
      const b = w.bombs.find(bomb => bomb.id === id)
      return b && Math.hypot(crab.x - (b.c + 0.5), crab.y - (b.r + 0.5)) < 0.92
    })
  }
  crab.moving = false
  if (!thumb || !thumb.held) return
  const mag = Math.hypot(thumb.x, thumb.y)
  if (mag < DEADZONE) return
  const tx = thumb.x / mag
  const ty = thumb.y / mag
  const push = Math.min(1, (mag - DEADZONE) / (FULL_PUSH - DEADZONE))
  const dist = speed * push
  if (dist <= 0) return

  const prevX = crab.x
  const prevY = crab.y
  const primaryX = Math.abs(tx) >= Math.abs(ty)

  const attempt = (axisX, dir, latThumb) => {
    const cx = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
    const cy = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
    const fwdPos = axisX ? crab.x : crab.y
    const latPos = axisX ? crab.y : crab.x
    const fwdCenter = (axisX ? cx : cy) + 0.5
    const latCenter = (axisX ? cy : cx) + 0.5
    const offLat = latPos - latCenter

    const solid = (df, dl) => axisX ? isSolidFor(w, crab, cx + df, cy + dl) : isSolidFor(w, crab, cx + dl, cy + df)
    const aheadBlocked = solid(dir, 0)

    if (!aheadBlocked) {
      // Lane ahead is open! Gently pull toward lane center while advancing forward.
      const latSign = offLat > 0 ? 1 : offLat < 0 ? -1 : 0
      const diagBlocked = latSign !== 0 && solid(dir, latSign)
      const pullRate = diagBlocked ? 0.95 : 0.78
      const pull = Math.min(Math.abs(offLat), dist * pullRate)
      let newLat = latPos - latSign * pull
      // Keep constant feel around corners without diagonal boost or rock clipping.
      let fwdStep = Math.sqrt(Math.max(0, dist * dist - pull * pull * 0.55))
      let newFwd = fwdPos + dir * fwdStep

      // If turning sharply around a corner rock, finish centering enough before crossing cell boundary.
      if (diagBlocked && Math.abs(newLat - latCenter) > 0.28) {
        const edge = dir > 0 ? fwdCenter + 0.45 : fwdCenter - 0.45
        if ((dir > 0 && newFwd > edge) || (dir < 0 && newFwd < edge)) {
          newFwd = dir > 0 ? Math.min(newFwd, Math.max(fwdPos, edge)) : Math.max(newFwd, Math.min(fwdPos, edge))
          const extraPull = Math.min(Math.abs(newLat - latCenter), dist * 0.4)
          newLat -= latSign * extraPull
        }
      }

      // Clamp if we entered the next cell and the one beyond it is blocked.
      const nextF = Math.floor(newFwd)
      const nextCenter = nextF + 0.5
      if (nextF !== (axisX ? cx : cy) && solid(dir * 2, 0)) {
        if (dir > 0 && newFwd > nextCenter) newFwd = nextCenter
        if (dir < 0 && newFwd < nextCenter) newFwd = nextCenter
      }

      if (axisX) { crab.x = newFwd; crab.y = newLat }
      else { crab.y = newFwd; crab.x = newLat }
      return true
    }

    // Ahead cell is blocked! Find the nearest adjacent open perpendicular junction (never slide 2 squares away).
    // Pushing at a sandcastle within ~25 deg of straight while centered stays put so you can drop a coconut next to it.
    // Otherwise, the nearest open junction wins unless the thumb leans sideways by >= 35 degrees (~0.574).
    const CASTLE_HOLD = 0.423 // sin(25 deg)
    const LEAN_35 = 0.574
    const baseLat = axisX ? cy : cx
    const aheadC = axisX ? cx + dir : cx
    const aheadR = axisX ? cy : cy + dir
    const aheadIsCastle = inBounds(aheadC, aheadR) && w.tiles[cellOf(aheadC, aheadR)] === TILE_CASTLE
    const holdOnCastle = aheadIsCastle && Math.abs(latThumb) < CASTLE_HOLD && Math.abs(offLat) < 0.30
    const findJunction = s => (!solid(0, s) && !solid(dir, s)
      ? { dir: s, dist: Math.abs((baseLat + s + 0.5) - latPos) }
      : null)
    const jNeg = findJunction(-1)
    const jPos = findJunction(1)
    let slideDir = 0
    const canSlide = s => !solid(0, s)

    if (holdOnCastle) {
      slideDir = 0
    } else if (Math.abs(latThumb) >= LEAN_35) {
      const want = latThumb > 0 ? 1 : -1
      const jWant = want < 0 ? jNeg : jPos
      if (jWant) slideDir = want
      else if (canSlide(want)) slideDir = want
      else if (jNeg || jPos) slideDir = (jNeg ?? jPos).dir
    } else if (jNeg && jPos) {
      if (Math.abs(jNeg.dist - jPos.dist) > 0.02) slideDir = jNeg.dist < jPos.dist ? -1 : 1
      else if (Math.abs(latThumb) > 0.05) slideDir = latThumb > 0 ? 1 : -1
      else slideDir = offLat >= 0 ? 1 : -1
    } else if (jNeg || jPos) {
      slideDir = (jNeg ?? jPos).dir
    }

    let moved = false
    let newFwd = fwdPos
    let newLat = latPos

    // Advance up to current cell center if not there yet.
    const toCenter = fwdCenter - fwdPos
    if (dir * toCenter > 0.001) {
      const stepF = Math.min(Math.abs(toCenter), slideDir !== 0 ? dist * 0.72 : dist)
      newFwd = fwdPos + dir * stepF
      moved = true
    } else if (slideDir !== 0 && Math.abs(toCenter) > 0.001) {
      // Gently align to cell center while rounding the corner so we don't snag behind us.
      const align = Math.min(Math.abs(toCenter), dist * 0.5)
      newFwd = fwdPos + Math.sign(toCenter) * align
    }

    if (slideDir !== 0) {
      const stepL = moved ? dist * 0.82 : dist
      newLat = latPos + slideDir * stepL
      // Clamp if we entered the lateral cell and the one beyond it is blocked.
      const nextL = Math.floor(newLat)
      const nextLCenter = nextL + 0.5
      if (nextL !== (axisX ? cy : cx) && solid(0, slideDir * 2)) {
        if (slideDir > 0 && newLat > nextLCenter) newLat = nextLCenter
        if (slideDir < 0 && newLat < nextLCenter) newLat = nextLCenter
      }
      moved = true
    }

    if (moved) {
      if (axisX) { crab.x = newFwd; crab.y = newLat }
      else { crab.y = newFwd; crab.x = newLat }
    }
    return holdOnCastle ? 'hold' : moved
  }

  const first = primaryX
    ? attempt(true, tx > 0 ? 1 : -1, ty)
    : attempt(false, ty > 0 ? 1 : -1, tx)
  const moved = first === true || (first !== 'hold' && (primaryX
    ? (Math.abs(ty) > 0.14 && attempt(false, ty > 0 ? 1 : -1, tx) === true)
    : (Math.abs(tx) > 0.14 && attempt(true, tx > 0 ? 1 : -1, ty) === true)))

  // Safety clamp inside board bounds.
  crab.x = Math.max(0.5, Math.min(COLS - 0.5, crab.x))
  crab.y = Math.max(0.5, Math.min(ROWS - 0.5, crab.y))

  const dx = crab.x - prevX
  const dy = crab.y - prevY
  if (moved && Math.hypot(dx, dy) > 0.001) {
    crab.moving = true
    const far = Math.hypot(dx, dy)
    crab.faceX = dx / far
    crab.faceY = dy / far
  } else {
    crab.faceX = tx
    crab.faceY = ty
  }
}

function moveGhost(crab, thumb) {
  crab.moving = false
  const g = rimToGrid(crab.rimPos)
  crab.faceX = g.inDx
  crab.faceY = g.inDy
  if (!thumb || !thumb.held) return
  const mag = Math.hypot(thumb.x, thumb.y)
  if (mag < DEADZONE) return
  const tx = thumb.x / mag
  const ty = thumb.y / mag
  const push = Math.min(1, (mag - DEADZONE) / (FULL_PUSH - DEADZONE))

  // Tangent projection, plus smooth corner-blend near the 4 corners so pushing toward the next edge rounds cleanly.
  let along = tx * g.tx + ty * g.ty
  const corners = [0, COLS, COLS + ROWS, 2 * COLS + ROWS]
  const nextTangent = [[0, -1, 1, 0], [1, 0, 0, 1], [0, 1, -1, 0], [-1, 0, 0, -1]]
  for (let k = 0; k < 4; k++) {
    let diff = ((crab.rimPos - corners[k] + RIM_PERIM * 1.5) % RIM_PERIM) - RIM_PERIM * 0.5
    if (Math.abs(diff) < 1.35) {
      const [prevTx, prevTy, nextTx, nextTy] = nextTangent[k]
      const wantNext = tx * nextTx + ty * nextTy
      const wantPrev = tx * prevTx + ty * prevTy
      if (diff <= 0 && wantNext > 0.35 && Math.abs(along) < 0.55) along = Math.max(along, wantNext)
      if (diff >= 0 && wantPrev < -0.35 && Math.abs(along) < 0.55) along = Math.min(along, wantPrev)
    }
  }
  if (Math.abs(along) < 0.08) return
  crab.rimPos = ((crab.rimPos + Math.sign(along) * Math.min(1, Math.abs(along) * 1.35) * push * GHOST_SPEED) % RIM_PERIM + RIM_PERIM) % RIM_PERIM
  const next = rimToGrid(crab.rimPos)
  crab.x = next.x
  crab.y = next.y
  crab.faceX = next.inDx
  crab.faceY = next.inDy
  crab.moving = true
}

function activeBombsOf(w, idx) {
  let n = 0
  for (const b of w.bombs) if (b.owner === idx) n++
  return n
}

function tryDropBomb(w, crab, i) {
  if (activeBombsOf(w, i) >= crab.maxBombs) return false
  const c = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
  const r = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
  if (w.tiles[cellOf(c, r)] !== TILE_OPEN) return false
  if (w.bombs.some(b => b.c === c && b.r === r)) return false
  const id = w.nextBombId++
  w.bombs.push({ id, c, r, fuse: FUSE_STEPS, air: 0, born: w.step, range: crab.range, owner: i, slot: crab.slot, small: false })
  // Every crab currently overlapping this cell can walk off it smoothly.
  for (const other of w.crabs) {
    if (!other.ghost && !other.gone && Math.hypot(other.x - (c + 0.5), other.y - (r + 0.5)) < 0.88) {
      other.passBombs.push(id)
    }
  }
  w.events.push([w.step, EVENTS.drop, i, -1])
  return true
}

function tryGhostThrow(w, crab, i) {
  if (crab.ghostRest > 0) return false
  const g = rimToGrid(crab.rimPos)
  // Find a landing cell in the lane directly in front of the ghost, skipping flooded tide cells.
  let c = g.edge === 0 ? g.lane : g.edge === 2 ? g.lane : g.edge === 3 ? 0 : COLS - 1
  let r = g.edge === 1 ? g.lane : g.edge === 3 ? g.lane : g.edge === 0 ? 0 : ROWS - 1
  let target = null
  let openSeen = 0
  for (let k = 0; k < Math.max(COLS, ROWS); k++) {
    const nc = c + g.inDx * k
    const nr = r + g.inDy * k
    if (!inBounds(nc, nr)) break
    const t = w.tiles[cellOf(nc, nr)]
    if (t === TILE_TIDE) continue
    if (t === TILE_ROCK || t === TILE_CASTLE) {
      if (target) break
      continue
    }
    if (!w.bombs.some(b => b.c === nc && b.r === nr)) {
      target = [nc, nr]
      openSeen++
      if (openSeen >= 2) break // Land 1-2 open cells into the lane!
    }
  }
  if (!target) return false
  const [tc, tr] = target
  const id = w.nextBombId++
  w.bombs.push({
    id, c: tc, r: tr, fuse: GHOST_FUSE_STEPS, air: THROW_AIR_STEPS, born: w.step, range: 1,
    owner: i, slot: crab.slot, small: true,
  })
  crab.ghostRest = GHOST_COOLDOWN
  w.events.push([w.step, EVENTS.throwBomb, i, -1])
  return true
}

function explodeBomb(w, bomb, random) {
  const { arms, cells, castles } = blastArms(w.tiles, bomb.c, bomb.r, bomb.range)
  const splashSet = new Set(cells.map(([sc, sr]) => cellOf(sc, sr)))
  // Record everyone in the blast at burst; anyone still in the blast when the ~267 ms grace ends is hit.
  // Anyone who steps out during the grace stays forgiven (protecting 150-300 ms phones without letting crabs stand in milk).
  const caught = []
  w.crabs.forEach((crab, i) => {
    if (crab.ghost || crab.gone || crab.invuln > 0) return
    const cc = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
    const cr = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
    if (splashSet.has(cellOf(cc, cr))) caught.push(i)
  })
  w.splashes.push({
    step: w.step, c: bomb.c, r: bomb.r, arms, owner: bomb.owner, slot: bomb.slot,
    left: SPLASH_STEPS, cells, caught,
  })
  w.events.push([w.step, EVENTS.pop, bomb.owner, -1])

  // Break sandcastles & optionally drop powerups.
  for (const [cc, cr] of castles) {
    const idx = cellOf(cc, cr)
    if (w.tiles[idx] !== TILE_CASTLE) continue
    w.tiles[idx] = TILE_OPEN
    w.broken.push([w.step, idx])
    if (bomb.owner >= 0 && bomb.owner < w.crabs.length) w.crabs[bomb.owner].castles += 1
    if (w.pickups.length < MAX_PICKUPS_ON_BOARD && random() < 0.36) {
      const roll = random()
      const kind = roll < 0.38 ? PICKUPS.bomb : roll < 0.76 ? PICKUPS.range : PICKUPS.feet
      w.pickups.push({ c: cc, r: cr, kind })
    }
  }

  // Chain reaction: any other bomb caught in this splash detonates shortly after!
  for (const other of w.bombs) {
    if (other.id === bomb.id || other.air > 0) continue
    if (cells.some(([sc, sr]) => sc === other.c && sr === other.r)) {
      other.fuse = Math.min(other.fuse, CHAIN_STEPS)
    }
  }
}

function turnIntoGhost(w, crab, i, by) {
  // Lose half of collected upgrades (above base values).
  crab.maxBombs = 1 + Math.floor((crab.maxBombs - 1) / 2)
  crab.range = 2 + Math.floor((crab.range - 2) / 2)
  crab.feet = Math.floor(crab.feet / 2)
  crab.ghost = true
  crab.invuln = 0
  crab.wish = 0
  crab.ghostRest = Math.round(GHOST_COOLDOWN * 0.4) // Brief settle before first ghost throw
  crab.passBombs = []
  crab.outAt = w.step
  crab.rimPos = nearestRimPos(crab.x, crab.y)
  const g = rimToGrid(crab.rimPos)
  crab.x = g.x
  crab.y = g.y
  crab.faceX = g.inDx
  crab.faceY = g.inDy
  const credit = by !== -1 && by !== i ? by : -1
  if (credit !== -1) w.crabs[credit].hits += 1
  w.events.push([w.step, EVENTS.hit, i, credit])

  // Ghost comeback: if a ghost hit somebody and hasn't come back yet, bring them back in once, small!
  if (credit !== -1) {
    const shooter = w.crabs[credit]
    if (shooter.ghost && !shooter.revived && !shooter.gone && !shooter.off) {
      reviveGhost(w, shooter, credit)
    }
  }
}

function reviveGhost(w, shooter, idx) {
  // Pick the safest open dry cell (not in active splashes, farthest from active bombs).
  const splashSet = new Set()
  for (const s of w.splashes) for (const [sc, sr] of s.cells) splashSet.add(cellOf(sc, sr))
  const bombSet = new Set(w.bombs.map(b => cellOf(b.c, b.r)))
  let best = null
  let bestScore = -Infinity
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cell = cellOf(c, r)
      if (w.tiles[cell] !== TILE_OPEN || splashSet.has(cell) || bombSet.has(cell)) continue
      let minBomb = 99
      for (const b of w.bombs) minBomb = Math.min(minBomb, Math.abs(b.c - c) + Math.abs(b.r - r))
      const centerBonus = ringOf(c, r) * 2
      const score = minBomb * 3 + centerBonus
      if (score > bestScore) { bestScore = score; best = [c, r] }
    }
  }
  if (!best) return
  shooter.ghost = false
  shooter.revived = true
  shooter.small = true
  shooter.invuln = INVULN_STEPS
  shooter.outAt = null
  shooter.x = best[0] + 0.5
  shooter.y = best[1] + 0.5
  shooter.passBombs = []
  shooter.trail = [[shooter.x, shooter.y]]
  shooter.comebacks += 1
  w.events.push([w.step, EVENTS.comeback, idx, -1])
}

function nudgeInward(w, crab) {
  // Move a Little player whose helmet absorbed the tide 1 cell inward onto dry ground.
  const c = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
  const r = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
  let best = null
  let bestDist = Infinity
  for (let nr = 0; nr < ROWS; nr++) {
    for (let nc = 0; nc < COLS; nc++) {
      if (w.tiles[cellOf(nc, nr)] !== TILE_OPEN) continue
      const d = Math.abs(nc - c) + Math.abs(nr - r)
      if (d < bestDist) { bestDist = d; best = [nc, nr] }
    }
  }
  if (best) {
    crab.x = best[0] + 0.5
    crab.y = best[1] + 0.5
  }
}

function hitCrab(w, crab, i, by, fromTide = false) {
  if (crab.ghost || crab.gone) return
  if (crab.invuln > 0) {
    if (fromTide) nudgeInward(w, crab)
    return
  }
  if (crab.little && !fromTide && by === i && crab.ownSafe > 0) {
    crab.ownSafe -= 1
    crab.invuln = LITTLE_OWN_INVULN
    if (crab.ownSafe === 0) crab.helmet = false
    w.events.push([w.step, EVENTS.helmet, i, -1])
    return
  }
  if (crab.helmet) {
    crab.helmet = false
    crab.ownSafe = 0
    crab.invuln = INVULN_STEPS
    if (!crab.little) {
      crab.maxBombs = 1 + Math.floor((crab.maxBombs - 1) / 2)
      crab.range = 2 + Math.floor((crab.range - 2) / 2)
      crab.feet = Math.floor(crab.feet / 2)
      const credit = by !== -1 && by !== i ? by : -1
      if (credit !== -1) w.crabs[credit].hits += 1
    }
    if (fromTide) nudgeInward(w, crab)
    w.events.push([w.step, EVENTS.helmet, i, by === i ? -1 : by])
    return
  }
  turnIntoGhost(w, crab, i, by)
}

function updateTide(w) {
  if (w.left > TIDE_START_LEFT) return
  const elapsed = TIDE_START_LEFT - w.left
  const ring = Math.min(3, Math.floor(elapsed / TIDE_RING_INTERVAL))
  const inRing = elapsed % TIDE_RING_INTERVAL
  const wantWarn = elapsed < 4 * TIDE_RING_INTERVAL && inRing < TIDE_WARN_STEPS ? ring : -1
  if (wantWarn !== -1 && w.tideWarnRing !== wantWarn) {
    w.tideWarnRing = wantWarn
    // Wash away sandcastles on BOTH the warned ring and the next ring inward so every crab has an open way in!
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        const rg = ringOf(col, row)
        if (rg !== wantWarn && rg !== wantWarn + 1) continue
        const idx = cellOf(col, row)
        if (w.tiles[idx] === TILE_CASTLE) {
          w.tiles[idx] = TILE_OPEN
          w.broken.push([w.step, idx])
        }
      }
    }
    w.events.push([w.step, EVENTS.tide, wantWarn, -1])
  } else if (wantWarn === -1) {
    w.tideWarnRing = -1
  }
  const shouldFlood = elapsed >= TIDE_WARN_STEPS
    ? Math.min(3, Math.floor((elapsed - TIDE_WARN_STEPS) / TIDE_RING_INTERVAL))
    : -1
  while (w.tideRing < shouldFlood) {
    w.tideRing += 1
    const r = w.tideRing
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        if (ringOf(col, row) !== r) continue
        const idx = cellOf(col, row)
        if (w.tiles[idx] === TILE_CASTLE) w.broken.push([w.step, idx])
        w.tiles[idx] = TILE_TIDE
      }
    }
    w.pickups = w.pickups.filter(p => ringOf(p.c, p.r) > r)
    w.bombs = w.bombs.filter(b => ringOf(b.c, b.r) > r)
    w.crabs.forEach((crab, i) => {
      if (crab.ghost || crab.gone) return
      const cc = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
      const cr = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
      if (ringOf(cc, cr) <= r) {
        // Same ~250 ms lag forgiveness on the tide ring boundary:
        // 1) If you were on dry inner sand ~250 ms ago and only overshot onto the edge, step back onto dry sand.
        const old = crab.trail.length > 0 ? crab.trail[0] : null
        if (old) {
          const oc = Math.max(0, Math.min(COLS - 1, Math.floor(old[0])))
          const or = Math.max(0, Math.min(ROWS - 1, Math.floor(old[1])))
          if (ringOf(oc, or) > r && w.tiles[cellOf(oc, or)] === TILE_OPEN) {
            crab.x = oc + 0.5
            crab.y = or + 0.5
            return
          }
        }
        // 2) If actively steering onto dry sand within ~250 ms, let them step across!
        if (crab.lastThumb?.held) {
          const probe = { idx: crab.idx, x: crab.x, y: crab.y, faceX: crab.faceX, faceY: crab.faceY, moving: false, passBombs: [...crab.passBombs] }
          const spd = w.baseSpeed * (1 + crab.feet * FEET_BONUS)
          for (let f = 0; f < FORGIVE_STEPS; f++) {
            const nx = Math.max(0.5, Math.min(COLS - 0.5, probe.x + crab.lastThumb.x * spd))
            const ny = Math.max(0.5, Math.min(ROWS - 0.5, probe.y + crab.lastThumb.y * spd))
            const nc = Math.max(0, Math.min(COLS - 1, Math.floor(nx)))
            const nr = Math.max(0, Math.min(ROWS - 1, Math.floor(ny)))
            if (w.tiles[cellOf(nc, nr)] === TILE_OPEN && ringOf(nc, nr) > r) {
              crab.x = nc + 0.5
              crab.y = nr + 0.5
              return
            }
            // Try corner-assisted glide toward dry inner cells as well.
            for (const [dc, dr] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
              if (dc * crab.lastThumb.x + dr * crab.lastThumb.y <= 0.15) continue
              const ac = Math.max(0, Math.min(COLS - 1, Math.floor(probe.x) + dc))
              const ar = Math.max(0, Math.min(ROWS - 1, Math.floor(probe.y) + dr))
              if (ringOf(ac, ar) > r && w.tiles[cellOf(ac, ar)] === TILE_OPEN) {
                crab.x = ac + 0.5
                crab.y = ar + 0.5
                return
              }
            }
            probe.x = nx
            probe.y = ny
          }
        }
        hitCrab(w, crab, i, -1, true)
      }
    })
  }
  // Also never leave a shimmering live crab standing on a flooded tide cell.
  if (w.tideRing >= 0) {
    for (const crab of w.crabs) {
      if (crab.ghost || crab.gone || crab.off) continue
      const cc = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
      const cr = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
      if (w.tiles[cellOf(cc, cr)] === TILE_TIDE) nudgeInward(w, crab)
    }
  }
}

// --- Computer Player Brain (operates strictly on `lateView` from 250 ms ago) ---

// Steps until the ring that was announced is under water. 2 at least: 1 is a splash that's there now.
// A weak computer often starts on its way this late. Not when nobody has dropped a coconut for so long: then somebody
// who only walks around would be the last one left.
const LATE_STEPS = 24
const PEACE_STEPS = 12 * STEPS
const tideTime = left => Math.max(2, TIDE_WARN_STEPS - (TIDE_START_LEFT - left) % TIDE_RING_INTERVAL)

function computeDanger(view) {
  // Returns Uint16Array of length CELLS: 0 = safe, otherwise urgency (1 = active splash, 2..100 = fuse ticks left).
  const danger = new Uint16Array(CELLS)
  for (const s of view.splashes) {
    for (const [c, r] of s.cells) danger[cellOf(c, r)] = 1
  }
  if (view.tideWarnRing >= 0) {
    const tideIn = tideTime(view.left)
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (ringOf(c, r) <= view.tideWarnRing && view.tiles[cellOf(c, r)] !== TILE_TIDE) {
          const idx = cellOf(c, r)
          if (danger[idx] === 0 || danger[idx] > tideIn) danger[idx] = tideIn
        }
      }
    }
  }
  // Propagate bomb blasts + simple 2-pass chain awareness.
  const bombFuse = view.bombs.map(b => Math.max(2, b.fuse))
  const bombCells = view.bombs.map(b => blastArms(view.tiles, b.c, b.r, b.range).cells)
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < view.bombs.length; i++) {
      for (let j = 0; j < view.bombs.length; j++) {
        if (i === j) continue
        if (bombCells[i].some(([c, r]) => c === view.bombs[j].c && r === view.bombs[j].r)) {
          bombFuse[j] = Math.min(bombFuse[j], bombFuse[i] + CHAIN_STEPS)
        }
      }
    }
  }
  for (let i = 0; i < view.bombs.length; i++) {
    const f = bombFuse[i]
    for (const [c, r] of bombCells[i]) {
      const idx = cellOf(c, r)
      if (danger[idx] === 0 || f < danger[idx]) danger[idx] = f
    }
  }
  return danger
}

function bfsEscape(view, startC, startR, danger, extraBlockedCell = -1, extraDanger = null) {
  const bombCells = new Set(view.bombs.map(b => cellOf(b.c, b.r)))
  const startCell = cellOf(startC, startR)
  const visited = new Uint8Array(CELLS)
  const parent = new Int16Array(CELLS).fill(-1)
  const dist = new Uint8Array(CELLS)
  const queue = [startCell]
  visited[startCell] = 1
  let head = 0
  let bestSafe = -1
  let bestLeastDanger = -1
  let bestDangerVal = danger[startCell] || 999

  while (head < queue.length) {
    const cur = queue[head++]
    const d = dist[cur]
    const curD = extraDanger ? (extraDanger[cur] || danger[cur]) : danger[cur]
    if (curD === 0 && cur !== extraBlockedCell) {
      bestSafe = cur
      break
    }
    if (cur !== startCell && curD > bestDangerVal) {
      bestDangerVal = curD
      bestLeastDanger = cur
    }
    if (d >= 8) continue
    const cc = colOf(cur)
    const cr = rowOf(cur)
    for (const [dx, dy] of DIRS) {
      const nc = cc + dx
      const nr = cr + dy
      if (!inBounds(nc, nr)) continue
      const next = cellOf(nc, nr)
      if (visited[next]) continue
      if (view.tiles[next] !== TILE_OPEN) continue
      if (next !== startCell && (bombCells.has(next) || next === extraBlockedCell)) continue
      if (danger[next] === 1) continue // Don't walk into active splash!
      // Can we cross `next` before it explodes? (~8.5 steps/cell + reaction & corner margin)
      if (danger[next] > 0 && danger[next] < (d + 1) * 11 + REACT_STEPS) continue
      visited[next] = 1
      parent[next] = cur
      dist[next] = d + 1
      queue.push(next)
    }
  }

  let target = bestSafe !== -1 ? bestSafe : bestLeastDanger
  if (target === -1 || target === startCell) return { safe: bestSafe !== -1, nextCell: -1, dist: 99, target: -1 }
  let stepCell = target
  while (parent[stepCell] !== startCell && parent[stepCell] !== -1) stepCell = parent[stepCell]
  return { safe: bestSafe !== -1, nextCell: stepCell, dist: dist[target], target }
}

function steerToCell(x, y, targetCell, jitter, random, mag = 0.9) {
  const tx = colOf(targetCell) + 0.5 - x
  const ty = rowOf(targetCell) + 0.5 - y
  const angle = Math.atan2(ty, tx) + (random() - 0.5) * jitter * 2
  return { x: Math.cos(angle) * mag, y: Math.sin(angle) * mag, held: true, pressed: false }
}

// Pure decision function for computer players: sees ONLY `view` (250 ms late), never `world`.
export function think(view, myIndex, strength, mem, random) {
  const me = view.crabs[myIndex]
  if (!me || me.gone || me.off) return { x: 0, y: 0, held: false, pressed: false }
  if (view.step <= WAIT_STEPS) return { x: 0, y: 0, held: false, pressed: false }

  // Map strength onto a smooth power curve so weak/medium bots stay catchable by human coconuts
  // while strong bots (0.5..1.0) ramp up steeply. Speed stays constant (full thumb push 0.85).
  // Weak computers aim loosely, attack less, and spot fewer rival bombs, but ALWAYS run from their OWN coconut!
  const eff = Math.min(1, Math.max(0, strength * strength))
  const jitter = byStrength(eff, 0.42, 0.03)
  const firstTenSec = view.step < WAIT_STEPS + 10 * STEPS
  const moveMag = 0.85

  // Ghost computer player: glide along the rim to line up with an opponent or castle and throw!
  if (me.ghost) {
    const cadence = Math.round(byStrength(eff, 42, 7))
    if (mem.ghostTarget === undefined || view.step % cadence === 0) {
      const live = view.crabs.filter((c, i) => i !== myIndex && !c.ghost && !c.gone && !c.off)
      if (live.length > 0) {
        const pick = live[Math.floor(random() * live.length)]
        const aim = nearestRimPos(pick.x, pick.y) + (random() - 0.5) * byStrength(eff, 6.2, 0.35)
        mem.ghostTarget = ((aim % RIM_PERIM) + RIM_PERIM) % RIM_PERIM
      } else {
        mem.ghostTarget = (me.rimPos + 4) % RIM_PERIM
      }
    }
    let diff = ((mem.ghostTarget - me.rimPos + RIM_PERIM * 1.5) % RIM_PERIM) - RIM_PERIM * 0.5
    const g = rimToGrid(me.rimPos)
    const dir = Math.abs(diff) < 0.45 ? 0 : diff > 0 ? 1 : -1
    const fire = Math.abs(diff) < 0.85 && me.ghostRest === 0 && random() < byStrength(eff * eff, 0.002, 0.16)
    return {
      x: dir * g.tx * 0.85,
      y: dir * g.ty * 0.85,
      held: dir !== 0,
      pressed: fire,
    }
  }

  const cx = Math.max(0, Math.min(COLS - 1, Math.floor(me.x)))
  const cy = Math.max(0, Math.min(ROWS - 1, Math.floor(me.y)))
  const myCell = cellOf(cx, cy)
  const movedSinceLast = mem.prevX !== undefined ? Math.hypot(me.x - mem.prevX, me.y - mem.prevY) : 1
  mem.prevX = me.x
  mem.prevY = me.y
  const danger = computeDanger(view)

  // Track cells in our OWN bombs' blasts so a bot never stands in or drops a second bomb inside its own blast.
  const ownDanger = new Uint8Array(CELLS)
  for (const b of view.bombs) {
    if (b.owner !== myIndex) continue
    for (const [bc, br] of blastArms(view.tiles, b.c, b.r, b.range).cells) ownDanger[cellOf(bc, br)] = 1
  }

  // Remember a coconut this bot itself just pressed Drop on (before it appears in the 250 ms late screen view).
  if (mem.ownDrop && view.step - mem.ownDrop.at <= REACT_STEPS + 4) {
    const own = mem.ownDrop
    const ownBlast = blastArms(view.tiles, own.c, own.r, own.range)
    const ownFuse = Math.max(2, FUSE_STEPS - (view.step - own.at))
    for (const [bc, br] of ownBlast.cells) {
      const idx = cellOf(bc, br)
      ownDanger[idx] = 1
      if (danger[idx] === 0 || ownFuse < danger[idx]) danger[idx] = ownFuse
    }
  } else {
    mem.ownDrop = null
  }

  // Priority 1: ALWAYS flee our OWN bomb and imminent tide cleanly!
  // For OTHER crabs' bombs, decide ONCE per bomb whether this bot spotted it (based on strength),
  // rather than re-rolling 30 times/s — weak bots miss more rival bombs and get caught by human drops,
  // while still running cleanly from their own coconut!
  mem.noticed ??= {}
  const activeRivalKeys = new Set()
  const noticedDanger = new Uint16Array(CELLS)
  for (const s of view.splashes) {
    for (const [c, r] of s.cells) noticedDanger[cellOf(c, r)] = 1
  }
  mem.dropped ??= {}
  for (const b of view.bombs) mem.dropped[b.owner] = view.step
  if (view.tideWarnRing >= 0 && mem.tideRing !== view.tideWarnRing) {
    const peace = !view.crabs.some((c, i) => c.person && !c.ghost && !c.gone && view.step - (mem.dropped[i] ?? -Infinity) < PEACE_STEPS)
    mem.tideRing = view.tideWarnRing
    mem.tideFrom = peace || random() < strength ? TIDE_WARN_STEPS : LATE_STEPS
  }
  if (view.tideWarnRing >= 0 && tideTime(view.left) <= mem.tideFrom) {
    const tideIn = tideTime(view.left)
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (ringOf(c, r) <= view.tideWarnRing && view.tiles[cellOf(c, r)] !== TILE_TIDE) {
          const idx = cellOf(c, r)
          if (noticedDanger[idx] === 0 || noticedDanger[idx] > tideIn) noticedDanger[idx] = tideIn
        }
      }
    }
  }
  const spotChance = firstTenSec ? 1 : byStrength(eff, 0.02, 0.96)
  const rivalReact = firstTenSec ? FUSE_STEPS : Math.round(byStrength(eff, 8, FUSE_STEPS))
  for (const b of view.bombs) {
    const isOwn = b.owner === myIndex
    const bDist = Math.abs(b.c - cx) + Math.abs(b.r - cy)
    let spotted = isOwn
    if (!isOwn) {
      // Bots don't blindly wander into another crab's flashing bomb from far across the room,
      // while a person's coconut, and any within blast distance (dist <= 3), is spotted according to strength!
      if (bDist >= 4 && b.fuse <= 35 && !view.crabs[b.owner]?.person) {
        spotted = true
      } else {
        const key = `${b.c},${b.r},${b.owner}`
        activeRivalKeys.add(key)
        if (!(key in mem.noticed)) mem.noticed[key] = random() < spotChance
        spotted = mem.noticed[key]
      }
    }
    if (!spotted) continue
    const f = Math.max(2, b.fuse)
    if (!isOwn && bDist <= 3 && f > rivalReact) continue
    for (const [bc, br] of blastArms(view.tiles, b.c, b.r, b.range).cells) {
      const idx = cellOf(bc, br)
      if (noticedDanger[idx] === 0 || f < noticedDanger[idx]) noticedDanger[idx] = f
    }
  }
  for (const key of Object.keys(mem.noticed)) {
    if (!activeRivalKeys.has(key)) delete mem.noticed[key]
  }
  if (mem.ownDrop && view.step - mem.ownDrop.at <= REACT_STEPS + 4) {
    const own = mem.ownDrop
    const ownFuse = Math.max(2, FUSE_STEPS - (view.step - own.at))
    for (const [bc, br] of blastArms(view.tiles, own.c, own.r, own.range).cells) {
      const idx = cellOf(bc, br)
      if (noticedDanger[idx] === 0 || ownFuse < noticedDanger[idx]) noticedDanger[idx] = ownFuse
    }
  }

  if (noticedDanger[myCell] > 0) {
    mem.goal = null
    mem.pauseUntil = 0
    mem.wantDrop = null
    const extraBlocked = mem.ownDrop && cellOf(mem.ownDrop.c, mem.ownDrop.r) !== myCell ? cellOf(mem.ownDrop.c, mem.ownDrop.r) : -1
    const esc = bfsEscape(view, cx, cy, noticedDanger, extraBlocked)
    if (esc.nextCell !== -1) {
      // Guard against 250 ms overshoot right through a 1-cell safe pocket into a danger cell beyond it.
      const ndx = colOf(esc.nextCell) - cx
      const ndy = rowOf(esc.nextCell) - cy
      const beyondC = colOf(esc.nextCell) + ndx
      const beyondR = rowOf(esc.nextCell) + ndy
      const beyondDanger = inBounds(beyondC, beyondR) && view.tiles[cellOf(beyondC, beyondR)] === TILE_OPEN && noticedDanger[cellOf(beyondC, beyondR)] > 0
      if (esc.dist === 1 && beyondDanger) {
        if (mem.escFor === esc.nextCell && mem.escTicks >= 6) {
          return { x: 0, y: 0, held: false, pressed: false }
        }
        mem.escTicks = mem.escFor === esc.nextCell ? (mem.escTicks ?? 0) + 1 : 1
        mem.escFor = esc.nextCell
      } else {
        mem.escFor = null
        mem.escTicks = 0
      }
      return steerToCell(me.x, me.y, esc.nextCell, firstTenSec ? 0 : jitter * 0.45, random, moveMag)
    }
    return { x: 0, y: 0, held: false, pressed: false }
  }
  mem.escFor = null
  mem.escTicks = 0

  // Brief natural pause upon arriving at a destination (never freezing in corners, never pausing in own bomb or tide!).
  if (mem.pauseUntil && view.step < mem.pauseUntil) return { x: 0, y: 0, held: false, pressed: false }
  if (noticedDanger[myCell] === 0 && !mem.wantDrop && myCell === mem.goal && random() < byStrength(strength, 0.95, 0.0)) {
    mem.goal = null
    mem.pauseUntil = view.step + Math.round(byStrength(strength, 62, 0))
    return { x: 0, y: 0, held: false, pressed: false }
  }

  // Check if we can safely drop a coconut right here (never drop while already in danger or right beside another bomb!).
  const myActiveBombs = view.bombs.filter(b => b.owner === myIndex).length + (mem.ownDrop ? 1 : 0)
  const nearbyBombs = view.bombs.filter(b => Math.abs(b.c - cx) + Math.abs(b.r - cy) <= 2).length
  const canDropHere = danger[myCell] === 0 && myActiveBombs < me.maxBombs && nearbyBombs === 0 && !view.bombs.some(b => b.c === cx && b.r === cy)

  if (canDropHere) {
    const blast = blastArms(view.tiles, cx, cy, me.range)
    const hitsCastle = blast.castles.length > 0
    const hitsRival = view.crabs.some((other, idx) => {
      if (idx === myIndex || other.ghost || other.gone || other.off) return false
      const oc = Math.floor(other.x)
      const or = Math.floor(other.y)
      return blast.cells.some(([bc, br]) => bc === oc && br === or)
    })

    if (hitsRival || hitsCastle) {
      // Simulate our new bomb's danger (against FULL danger map so bots never drop into an unspotted bomb!)
      const hypo = Uint16Array.from(danger)
      for (const [bc, br] of blast.cells) {
        const idx = cellOf(bc, br)
        if (hypo[idx] === 0 || FUSE_STEPS < hypo[idx]) hypo[idx] = FUSE_STEPS
      }
      const esc = bfsEscape(view, cx, cy, danger, myCell, hypo)
      const cleanOut = esc.safe && esc.dist <= 3
      if (cleanOut) {
        if (!mem.wantDrop) {
          const dropChance = hitsRival ? byStrength(eff, 0.02, 0.45) : byStrength(eff, 0.14, 0.28)
          if (random() < dropChance) mem.wantDrop = { cell: myCell, at: view.step }
        }
        if (mem.wantDrop) {
          // Wait until our crab has settled in `myCell` (stopped moving for 250 ms) so the bomb lands right where we checked!
          if (movedSinceLast > 0.015 && view.step - mem.wantDrop.at < REACT_STEPS + 2) {
            return { x: 0, y: 0, held: false, pressed: false }
          }
          mem.wantDrop = null
          mem.goal = null
          mem.ownDrop = { c: cx, r: cy, range: me.range, at: view.step }
          const move = esc.nextCell !== -1 ? steerToCell(me.x, me.y, esc.nextCell, jitter * 0.25, random, moveMag) : { x: 0, y: 0, held: false }
          return { ...move, pressed: true }
        }
      } else {
        mem.wantDrop = null
      }
    } else {
      mem.wantDrop = null
    }
  } else {
    mem.wantDrop = null
  }

  // When safe while our own bomb is still ticking (or a fresh milk splash is still clearing) in the first 10 s, wait calmly instead of pacing back into it.
  if (firstTenSec && noticedDanger[myCell] === 0 && (myActiveBombs > 0 || view.splashes.length > 0)) {
    return { x: 0, y: 0, held: false, pressed: false }
  }

  // Priority 2: Roam toward powerups, live crabs, and sandcastles; ALWAYS avoid own bombs and spotted rival bombs!
  const thinkEvery = Math.round(byStrength(strength, 32, 5))
  const bombCells = new Set(view.bombs.map(b => cellOf(b.c, b.r)))
  if (!mem.goal || view.step >= mem.rethinkAt || myCell === mem.goal || noticedDanger[mem.goal] > 0) {
    mem.rethinkAt = view.step + thinkEvery
    const visited = new Uint8Array(CELLS)
    const parent = new Int16Array(CELLS).fill(-1)
    const dist = new Uint8Array(CELLS)
    const queue = [myCell]
    visited[myCell] = 1
    let head = 0
    let bestCell = -1
    let bestScore = -Infinity

    const pickupMap = new Set(view.pickups.map(p => cellOf(p.c, p.r)))
    const liveRivals = view.crabs.filter((c, i) => i !== myIndex && !c.ghost && !c.gone && !c.off)

    while (head < queue.length) {
      const cur = queue[head++]
      const d = dist[cur]
      const cc = colOf(cur)
      const cr = rowOf(cur)

      if (cur !== myCell) {
        let score = -d * 1.1 + random() * byStrength(eff, 4.0, 0.4)
        if (pickupMap.has(cur)) score += byStrength(eff, 2, 16)
        // Prefer dry inner cells when tide is active or approaching.
        if (view.left <= TIDE_START_LEFT + 6 * STEPS) score += ringOf(cc, cr) * 5
        // Adjacent to a breakable castle?
        for (const [dx, dy] of DIRS) {
          if (inBounds(cc + dx, cr + dy) && view.tiles[cellOf(cc + dx, cr + dy)] === TILE_CASTLE) {
            score += 4.5
            break
          }
        }
        // Always roam toward live crabs so bots engage instead of hiding in corners! The weaker, the more toward people:
        // so a beginner has somebody to hit, and somebody who only walks around gets no peace.
        for (const rival of liveRivals) {
          const rd = Math.abs(Math.floor(rival.x) - cc) + Math.abs(Math.floor(rival.y) - cr)
          if (rd <= me.range + 1) score += byStrength(eff, 3.5, 10)
          else score += Math.max(0, 8 - rd) * byStrength(eff, 0.45, 1.1)
          if (rival.person) score += Math.max(0, 10 - rd) * byStrength(eff, 1.5, 0)
        }
        if (score > bestScore) { bestScore = score; bestCell = cur }
      }

      if (d >= 7) continue
      for (const [dx, dy] of DIRS) {
        const nc = cc + dx
        const nr = cr + dy
        if (!inBounds(nc, nr)) continue
        const next = cellOf(nc, nr)
        if (visited[next] || view.tiles[next] !== TILE_OPEN || bombCells.has(next)) continue
        if (noticedDanger[next] > 0) continue // Stay out of own bombs and spotted rival bombs!
        if (d === 0 && inBounds(nc + dx, nr + dy) && view.tiles[cellOf(nc + dx, nr + dy)] === TILE_OPEN && noticedDanger[cellOf(nc + dx, nr + dy)] > 0) continue
        visited[next] = 1
        parent[next] = cur
        dist[next] = d + 1
        queue.push(next)
      }
    }

    if (bestCell !== -1) {
      let stepCell = bestCell
      while (parent[stepCell] !== myCell && parent[stepCell] !== -1) stepCell = parent[stepCell]
      mem.goal = bestCell
      mem.next = stepCell
    } else {
      mem.goal = null
      mem.next = -1
    }
  }

  if (mem.next !== undefined && mem.next !== -1 && noticedDanger[mem.next] === 0 && !bombCells.has(mem.next)) {
    const ndx = colOf(mem.next) - cx
    const ndy = rowOf(mem.next) - cy
    const beyondC = colOf(mem.next) + ndx
    const beyondR = rowOf(mem.next) + ndy
    if (inBounds(beyondC, beyondR) && view.tiles[cellOf(beyondC, beyondR)] === TILE_OPEN && noticedDanger[cellOf(beyondC, beyondR)] > 0) {
      return { x: 0, y: 0, held: false, pressed: false }
    }
    return steerToCell(me.x, me.y, mem.next, jitter, random, moveMag)
  }
  return { x: 0, y: 0, held: false, pressed: false }
}

// --- Step Loop ---

export function step(w, inputs, random) {
  w.step += 1
  const waiting = w.step <= WAIT_STEPS
  const playing = !waiting && w.ended === null

  // Record visible screen snapshot for computer players 250 ms from now.
  const lateView = seeLate(w.seen, makePicture(w), REACT_STEPS)

  if (playing) {
    w.left -= 1
    updateTide(w)
  }

  // 1) Process player & computer thumbs.
  w.crabs.forEach((crab, i) => {
    if (crab.off) return
    const isBot = crab.id === null
    const thumb = isBot ? think(lateView, i, w.strength, crab.ai, random) : inputs[crab.id]

    if (!isBot) {
      const awayNow = !thumb || Boolean(thumb.away)
      if (awayNow && !crab.gone) {
        crab.gone = true
        if (!crab.ghost && playing) turnIntoGhost(w, crab, i, -1)
        else if (w.ended === null) { crab.ghost = true; crab.outAt ??= w.step }
      } else if (!awayNow && crab.gone) {
        crab.gone = false
      }
    }

    if (crab.gone) return
    crab.invuln = Math.max(0, crab.invuln - 1)
    crab.wish = Math.max(0, crab.wish - 1)
    crab.ghostRest = Math.max(0, crab.ghostRest - 1)
    if (thumb.pressed) crab.wish = WISH_STEPS

    if (waiting) {
      if (thumb.held && Math.hypot(thumb.x, thumb.y) > DEADZONE) {
        const far = Math.hypot(thumb.x, thumb.y)
        crab.faceX = thumb.x / far
        crab.faceY = thumb.y / far
      }
      if (crab.wish === WISH_STEPS) {
        crab.wish = 0
        w.events.push([w.step, EVENTS.hop, i, -1])
      }
      return
    }

    if (!playing) {
      crab.moving = false
      return
    }

    if (crab.ghost) {
      moveGhost(crab, thumb)
      if (crab.wish > 0 && tryGhostThrow(w, crab, i)) crab.wish = 0
    } else {
      const spd = w.baseSpeed * (1 + crab.feet * FEET_BONUS)
      crab.lastThumb = thumb ? { x: thumb.x, y: thumb.y, held: Boolean(thumb.held) } : null
      crab.thumbs ??= []
      crab.thumbs.push(crab.lastThumb)
      while (crab.thumbs.length > FORGIVE_STEPS + 1) crab.thumbs.shift()
      moveCrab(w, crab, thumb, spd)
      crab.trail.push([crab.x, crab.y])
      while (crab.trail.length > FORGIVE_STEPS + 1) crab.trail.shift()
      if (crab.wish > 0 && tryDropBomb(w, crab, i)) crab.wish = 0
    }
  })

  if (playing) {
    // 2) Collect powerups.
    w.crabs.forEach((crab, i) => {
      if (crab.ghost || crab.gone || crab.off) return
      const cc = Math.floor(crab.x)
      const cr = Math.floor(crab.y)
      const idx = w.pickups.findIndex(p => p.c === cc && p.r === cr)
      if (idx === -1) return
      const [item] = w.pickups.splice(idx, 1)
      if (item.kind === PICKUPS.bomb) crab.maxBombs = Math.min(MAX_BOMBS_CAP, crab.maxBombs + 1)
      else if (item.kind === PICKUPS.range) crab.range = Math.min(MAX_RANGE_CAP, crab.range + 1)
      else if (item.kind === PICKUPS.feet) crab.feet = Math.min(MAX_FEET_CAP, crab.feet + 1)
      w.events.push([w.step, EVENTS.pickup, i, item.kind])
    })

    // 3) Advance bombs & explode due ones (bombs dropped on this exact step start ticking next step).
    const exploding = []
    for (const b of w.bombs) {
      if (b.born === w.step) continue
      if (b.air > 0) {
        b.air -= 1
      } else {
        b.fuse -= 1
        if (b.fuse <= 0) exploding.push(b)
      }
    }
    if (exploding.length > 0) {
      const popIds = new Set(exploding.map(b => b.id))
      w.bombs = w.bombs.filter(b => !popIds.has(b.id))
      for (const b of exploding) explodeBomb(w, b, random)
    }

    // 4) Advance splashes & confirm hits after SPLASH_CONFIRM_STEPS (~233 ms):
    //    A splash hits a crab only if it was in the blast ~233 ms before pop, at pop, AND is still in it
    //    ~233 ms after pop (letting an in-flight 300 ms thumb arrive and escape the edge cleanly!).
    for (const s of w.splashes) s.left -= 1
    const confirm = w.splashes.filter(s => s.left === SPLASH_STEPS - SPLASH_CONFIRM_STEPS)
    if (confirm.length > 0) {
      const n = w.crabs.length
      for (let k = 0; k < n; k++) {
        const i = (k + w.step) % n
        const crab = w.crabs[i]
        if (crab.ghost || crab.gone || crab.invuln > 0) continue
        const cc = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
        const cr = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
        const hitter = confirm.find(s =>
          s.caught.includes(i) && s.cells.some(([sc, sr]) => sc === cc && sr === cr))
        if (hitter) hitCrab(w, crab, i, hitter.owner, false)
      }
    }
    w.splashes = w.splashes.filter(s => s.left > 0)

    // 5) Check round end: <= 1 live crab left, or clock hits 0.
    const alive = []
    w.crabs.forEach((crab, i) => { if (!crab.ghost && !crab.gone && !crab.off) alive.push(i) })
    if (alive.length <= 1 || w.left <= 0) {
      w.ended = w.step
      if (alive.length > 0) {
        w.winners = alive
      } else {
        // Simultaneous last knockouts: whoever lasted longest shares it.
        const maxOut = Math.max(...w.crabs.filter(c => !c.off).map(c => c.outAt ?? 0))
        w.winners = w.crabs.map((c, i) => (!c.off && (c.outAt ?? 0) === maxOut ? i : -1)).filter(i => i !== -1)
      }
    }
  }

  // Trim old delta buffers.
  for (const list of [w.broken, w.events]) {
    while (list.length > 0 && list[0][0] <= w.step - REMEMBER_STEPS) list.shift()
  }
  return w
}

// Compact numeric frame (<= 1 KiB even with 8 players and full chaos):
// [
//   [phase (0 wait, 1 play, 2 end), secsLeft, tideRing, tideWarnRing],
//   crabs: [px, py, dir (0..35), flags] * N,
//   bombs: [cell, fuseAndAir, range, slot + (small?8:0) + (air>0?16:0)] * M,
//   pickups: [cell, kind] * K,
//   newSplashes: [cell, up, right, down, left, slot] * S,
//   brokenCells: [cell, ...],
//   newEvents: [kind, crab, by] * E,
//   winners: [i, ...]
// ]
export function frame(w, since) {
  const clock = w.step < WAIT_STEPS
    ? [0, Math.ceil((WAIT_STEPS - w.step) / STEPS), w.tideRing, w.tideWarnRing]
    : w.ended === null
      ? [1, Math.ceil(w.left / STEPS), w.tideRing, w.tideWarnRing]
      : [2, 0, w.tideRing, w.tideWarnRing]

  const crabs = w.crabs.flatMap(crab => {
    const [px, py] = gridToPx(crab.x, crab.y)
    const dir = (Math.round(Math.atan2(crab.faceY, crab.faceX) / Math.PI * 18) + 36) % 36
    const flags = (crab.ghost ? FLAGS.ghost : 0)
      + (crab.helmet ? FLAGS.helmet : 0)
      + (crab.invuln > 0 ? FLAGS.invuln : 0)
      + (crab.small ? FLAGS.small : 0)
      + (crab.gone ? FLAGS.gone : 0)
      + (crab.ghost && crab.ghostRest === 0 ? FLAGS.readyThrow : 0)
      + (crab.moving ? FLAGS.moving : 0)
    return [Math.round(px), Math.round(py), dir, flags]
  })

  const bombs = w.bombs.flatMap(b => [
    cellOf(b.c, b.r),
    b.air > 0 ? b.air : b.fuse,
    b.range,
    b.slot + (b.small ? 8 : 0) + (b.air > 0 ? 16 : 0),
  ])

  const pickups = w.pickups.flatMap(p => [cellOf(p.c, p.r), p.kind])

  const newSplashes = w.splashes
    .filter(s => s.step > since)
    .flatMap(s => [cellOf(s.c, s.r), s.arms[0], s.arms[1], s.arms[2], s.arms[3], s.slot])

  const broken = w.broken.filter(([at]) => at > since).map(([, cell]) => cell)
  const events = w.events.filter(([at]) => at > since).flatMap(([, kind, crab, by]) => [kind, crab, by])

  return [clock, crabs, bombs, pickups, newSplashes, broken, events, w.winners]
}

export const scene = w => ({
  cols: COLS,
  rows: ROWS,
  tiles: Array.from(w.tiles).join(''),
  tideRing: w.tideRing,
})

// Live note pushed to one player's phone only when it changes: [ghost (0/1), small/comeback (0/1), helmet (0/1), ownSafe (0..4)].
export function note(w, id) {
  const crab = w.crabs.find(c => c.id === id)
  if (!crab || crab.off) return null
  return [crab.ghost ? 1 : 0, crab.small ? 1 : 0, crab.helmet ? 1 : 0, crab.ownSafe ?? 0]
}

const SURVIVED_SENTINEL = 1_000_000

export const over = w => {
  if (w.ended === null || w.step < w.ended + END_STEPS) return null
  return {
    order: w.crabs.map(c => (c.off ? -1 : !c.ghost ? SURVIVED_SENTINEL : (c.outAt ?? 0))),
    hits: w.crabs.map(c => c.hits),
    castles: w.crabs.map(c => c.castles),
    comebacks: w.crabs.map(c => c.comebacks),
  }
}
