import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES } from '../../live/world.mjs'
import { REACT_STEPS, RIVAL_NAMES, firstStrength, nextStrength } from '../../rivals.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { person } from './bot.test.mjs'
import {
  CELLS, CHAIN_STEPS, COLS, EVENTS, FLAGS, FUSE_STEPS, GHOST_COOLDOWN, INVULN_STEPS,
  MAX_BOMBS_CAP, MAX_FEET_CAP, MAX_RANGE_CAP, PICKUPS, PLAY_STEPS, ROWS, SPAWNS, SPLASH_CONFIRM_STEPS, SPLASH_STEPS,
  THROW_AIR_STEPS, TIDE_RING_INTERVAL, TIDE_START_LEFT, TIDE_WARN_STEPS, TILE_CASTLE, TILE_OPEN,
  TILE_ROCK, TILE_TIDE, WAIT_STEPS, blastArms, cellOf, colOf, frame, inBounds, makeBoard,
  moveCrab, note, over, ringOf, rowOf, scene, step, think, world,
} from './rules.mjs'

const nobody = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const go = (x, y, pressed = false) => ({ ...nobody, x, y, held: true, pressed })
const press = { ...nobody, pressed: true }
const names = 'abcdefgh'

function openWorld(crabs, { speed = 'normal', strength = 0.35, seed = 1, wait = false } = {}) {
  const list = typeof crabs === 'number' ? Array.from({ length: crabs }, () => ({})) : crabs
  const random = mulberry32(seed)
  const made = world({
    step: 'play',
    speed,
    strength,
    crabs: list.map((crab, i) => ({
      id: crab.id === undefined ? names[i] : crab.id,
      slot: i,
      little: false,
      off: false,
      name: crab.id === null ? RIVAL_NAMES[i] : null,
      ...crab,
    })),
  }, { random })
  const round = {
    world: made,
    crabs: made.crabs,
    events: [],
    run(steps, thumb = () => nobody) {
      for (let i = 0; i < steps; i++) {
        const inputs = Object.fromEntries(
          made.crabs.filter(c => c.id !== null).map(({ id }) => [id, thumb(id, i)]).filter(([, inp]) => inp),
        )
        step(made, inputs, random)
        round.events.push(...made.events.filter(([at]) => at === made.step))
      }
      return round
    },
  }
  return wait ? round : round.run(WAIT_STEPS)
}

function clearBoard(w) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      w.tiles[cellOf(c, r)] = (c % 2 === 1 && r % 2 === 1) ? TILE_ROCK : TILE_OPEN
    }
  }
}

// --- 1. Board generation: 2,000 boards ---

test('2,000 made boards: mirrored, nobody walled in, every spawn safe even on tick-1 drop', () => {
  const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]]
  for (let seed = 1; seed <= 2000; seed++) {
    const count = 2 + (seed % 7) // 2..8 players
    const tiles = makeBoard(count, mulberry32(seed))
    assert.equal(tiles.length, CELLS)

    // 4-way mirror symmetry
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const t = tiles[cellOf(c, r)]
        assert.equal(t, tiles[cellOf(COLS - 1 - c, r)], `seed ${seed} H-mirror (${c},${r})`)
        assert.equal(t, tiles[cellOf(c, ROWS - 1 - r)], `seed ${seed} V-mirror (${c},${r})`)
      }
    }

    // All non-rock cells are mutually reachable (nobody walled in by rocks)
    const seenAll = new Uint8Array(CELLS)
    const qAll = [cellOf(0, 0)]
    seenAll[cellOf(0, 0)] = 1
    let nonRock = 0
    for (let i = 0; i < CELLS; i++) if (tiles[i] !== TILE_ROCK) nonRock++
    for (let h = 0; h < qAll.length; h++) {
      const cur = qAll[h]
      for (const [dx, dy] of dirs) {
        const nc = colOf(cur) + dx
        const nr = rowOf(cur) + dy
        if (!inBounds(nc, nr)) continue
        const nxt = cellOf(nc, nr)
        if (!seenAll[nxt] && tiles[nxt] !== TILE_ROCK) { seenAll[nxt] = 1; qAll.push(nxt) }
      }
    }
    assert.equal(qAll.length, nonRock, `seed ${seed}: walled-in non-rock cell`)

    // Every active spawn has >= 2 free adjacent cells AND a safe escape outside a tick-1 range-2 bomb on spawn!
    const poolSize = count <= 4 ? 4 : count <= 6 ? 6 : 8
    for (let s = 0; s < poolSize; s++) {
      const [sc, sr] = SPAWNS[s]
      assert.equal(tiles[cellOf(sc, sr)], TILE_OPEN, `seed ${seed} spawn (${sc},${sr})`)
      const adjOpen = dirs.filter(([dx, dy]) => inBounds(sc + dx, sr + dy) && tiles[cellOf(sc + dx, sr + dy)] === TILE_OPEN)
      assert.ok(adjOpen.length >= 2, `seed ${seed} spawn (${sc},${sr}) only ${adjOpen.length} free neighbors`)

      const blast = new Set(blastArms(tiles, sc, sr, 2).cells.map(([c, r]) => cellOf(c, r)))
      const seen = new Uint8Array(CELLS)
      const q = [[cellOf(sc, sr), 0]]
      seen[cellOf(sc, sr)] = 1
      let safeEscape = false
      for (let h = 0; h < q.length; h++) {
        const [cur, d] = q[h]
        if (!blast.has(cur) && d <= 4) { safeEscape = true; break }
        if (d >= 4) continue
        for (const [dx, dy] of dirs) {
          const nc = colOf(cur) + dx
          const nr = rowOf(cur) + dy
          if (!inBounds(nc, nr)) continue
          const nxt = cellOf(nc, nr)
          if (!seen[nxt] && tiles[nxt] === TILE_OPEN) { seen[nxt] = 1; q.push([nxt, d + 1]) }
        }
      }
      assert.ok(safeEscape, `seed ${seed} count ${count} spawn (${sc},${sr}) has no tick-1 safe escape`)
    }
  }
})

// --- 2. Smooth thumb gliding & corner rounding (the #1 make-or-break mechanic!) ---

test('sloppy thumb glides smoothly down corridors without snagging', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a] = round.crabs
  a.x = 0.5
  a.y = 0.5
  // Walk right along row 0 with +/- 28 degrees of thumb wobble!
  const rand = mulberry32(42)
  for (let i = 0; i < 95; i++) {
    const wobble = (rand() - 0.5) * 0.96 // up to +/- 27.5 deg
    moveCrab(round.world, a, go(Math.cos(wobble), Math.sin(wobble)), round.world.baseSpeed)
  }
  const expectedMin = 0.5 + 95 * round.world.baseSpeed * 0.95
  assert.ok(a.x >= expectedMin, `sloppy right thumb should glide at >=95% speed along row 0, reached x=${a.x.toFixed(2)} (min ${expectedMin.toFixed(2)})`)
  assert.ok(Math.abs(a.y - 0.5) < 0.25, `should stay cleanly in row 0, y=${a.y.toFixed(2)}`)
})

test('sloppy thumb rounds corners automatically when pressing early OR late', () => {
  // Test early turn (0.35 tiles before col 2 center, while still in cell 1 above rock (1,1))
  for (const [label, startX, thumb] of [
    ['early pure down (in cell 1, past center)', 1.72, go(0, 1)],
    ['early diagonal down-right (in cell 1)', 1.25, go(0.45, 0.89)],
    ['late pure down (in cell 3, before center)', 3.28, go(0, 1)],
    ['late diagonal down-left (in cell 3)', 3.75, go(-0.45, 0.89)],
    ['off-center in col 2 (left edge of col 2)', 2.08, go(0, 1)],
    ['off-center in col 2 (right edge of col 2)', 2.92, go(0, 1)],
  ]) {
    const round = openWorld(2)
    clearBoard(round.world)
    const [a] = round.crabs
    a.x = startX
    a.y = 0.5
    for (let i = 0; i < 30; i++) moveCrab(round.world, a, thumb, round.world.baseSpeed)
    assert.ok(a.y > 2.0, `${label}: failed to round corner into col 2 (x=${a.x.toFixed(2)}, y=${a.y.toFixed(2)})`)
    assert.ok(Math.abs(a.x - 2.5) < 0.2, `${label}: should center in col 2 (x=${a.x.toFixed(2)})`)
  }
})

test('zig-zagging round multiple rocks with sloppy diagonal thumbs never catches', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a] = round.crabs
  a.x = 0.5
  a.y = 0.5
  // Right along row 0 -> Down col 2 -> Right row 2 -> Down col 4 with sloppy angles!
  const steps = [
    [16, go(0.92, 0.38)],
    [22, go(0.32, 0.94)],
    [22, go(0.91, -0.41)],
    [22, go(-0.28, 0.96)],
  ]
  for (const [n, thumb] of steps) {
    for (let i = 0; i < n; i++) moveCrab(round.world, a, thumb, round.world.baseSpeed)
  }
  assert.ok(a.x > 3.5 && a.y > 3.5, `expected smooth zig-zag to near (4.5, 4.5), got (${a.x.toFixed(2)}, ${a.y.toFixed(2)})`)
})

test('crab walks cleanly off its own newly dropped coconut, then cannot walk back onto it', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a] = round.crabs
  a.x = 2.5
  a.y = 2.5
  round.run(1, id => (id === 'a' ? press : nobody))
  assert.equal(round.world.bombs.length, 1)
  // Walk right off the coconut, wait past the brief own-bomb grace window, then verify it blocks!
  round.run(14, id => (id === 'a' ? go(1, 0) : nobody))
  assert.ok(a.x > 3.5, `should walk freely off own coconut, x=${a.x.toFixed(2)}`)
  round.run(12)
  // Now try walking back left onto the coconut: it must block!
  round.run(14, id => (id === 'a' ? go(-1, 0) : nobody))
  assert.ok(a.x >= 3.45, `coconut should be solid after leaving it, x=${a.x.toFixed(2)}`)
})

// --- 3. Coconuts, milk splash, chain reactions, sandcastles & powerups ---

test('coconut wobbles for 2.5 s, splashes along 4 dirs stopping at rock or 1 sandcastle, and chains another', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a, b] = round.crabs
  a.x = 2.5; a.y = 2.5
  b.x = 12.5; b.y = 6.5
  // Place two sandcastles in a row to the right: (3,2) and (4,2). Splash must break ONLY (3,2)!
  round.world.tiles[cellOf(3, 2)] = TILE_CASTLE
  round.world.tiles[cellOf(4, 2)] = TILE_CASTLE
  // Drop coconut at (2,2), walk down to (2,4) and drop second coconut at (2,4) (within range 2).
  round.run(1, id => (id === 'a' ? press : nobody))
  a.maxBombs = 2
  a.x = 2.5; a.y = 4.5
  round.run(1, id => (id === 'a' ? press : nobody))
  a.x = 0.5; a.y = 4.5 // Move out of harm's way (around corner at (0,4))
  // Wait until first bomb pops (dropped on step T, bomb 2 on T+1, so FUSE_STEPS - 2 more steps = 1 tick before pop).
  round.run(FUSE_STEPS - 2)
  assert.equal(round.world.bombs.length, 2, 'still wobbling just before 2.5 s')
  round.run(1)
  assert.equal(round.world.bombs.length, 1, 'first coconut popped at 2.5 s')
  assert.equal(round.world.tiles[cellOf(3, 2)], TILE_OPEN, 'first sandcastle broke')
  assert.equal(round.world.tiles[cellOf(4, 2)], TILE_CASTLE, 'second sandcastle behind it stayed intact')
  assert.ok(round.world.bombs[0].fuse <= CHAIN_STEPS, 'second coconut triggered by chain reaction!')
  round.run(CHAIN_STEPS)
  assert.equal(round.world.bombs.length, 0, 'chained coconut popped right after')
})

test('powerups cap properly and are halved when hit', () => {
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  a.x = 2.5; a.y = 2.5
  b.x = 12.5; b.y = 2.5
  c.x = 12.5; c.y = 6.5
  // Give a lots of pickups past cap.
  for (let k = 0; k < 6; k++) {
    round.world.pickups.push({ c: 2, r: 2, kind: PICKUPS.bomb })
    round.run(1)
    round.world.pickups.push({ c: 2, r: 2, kind: PICKUPS.range })
    round.run(1)
    round.world.pickups.push({ c: 2, r: 2, kind: PICKUPS.feet })
    round.run(1)
  }
  assert.equal(a.maxBombs, MAX_BOMBS_CAP)
  assert.equal(a.range, MAX_RANGE_CAP)
  assert.equal(a.feet, MAX_FEET_CAP)
  // Drop a coconut on a so a gets hit -> upgrades halved!
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true)
  assert.equal(a.maxBombs, 1 + Math.floor((MAX_BOMBS_CAP - 1) / 2))
  assert.equal(a.range, 2 + Math.floor((MAX_RANGE_CAP - 2) / 2))
  assert.equal(a.feet, Math.floor(MAX_FEET_CAP / 2))
})

// --- 4. Ghost crabs, rim throws, and one-time comeback ---

test('ghost glides along rim, throws a small coconut every 5 s, and comes back ONCE when hitting somebody', () => {
  const round = openWorld(4)
  clearBoard(round.world)
  const [a, b, c, d] = round.crabs
  a.x = 2.5; a.y = 0.5
  b.x = 6.5; b.y = 0.5
  c.x = 10.5; c.y = 0.5
  d.x = 12.5; d.y = 8.5
  // Knock out `a` into a ghost on the top rim.
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true)
  // Wait for ghost throw cooldown to clear, glide right to column 6, and throw!
  a.ghostRest = 0
  a.rimPos = 6.5
  round.run(1, id => (id === 'a' ? go(1, 0, true) : nobody))
  assert.equal(a.ghostRest, GHOST_COOLDOWN, '5 second cooldown after throw')
  assert.equal(round.world.bombs.length, 1)
  assert.equal(round.world.bombs[0].small, true)
  assert.equal(round.world.bombs[0].range, 1)
  // Position `b` right on the landing cell of `a`'s thrown coconut so `b` gets splashed!
  b.x = round.world.bombs[0].c + 0.5
  b.y = round.world.bombs[0].r + 0.5
  round.run(THROW_AIR_STEPS + 75 + SPLASH_CONFIRM_STEPS)
  assert.equal(b.ghost, true, 'b was hit by ghost coconut')
  assert.equal(a.ghost, false, 'a came back onto the board!')
  assert.equal(a.revived, true)
  assert.equal(a.small, true)
  assert.equal(a.hits, 1)
  assert.equal(a.comebacks, 1)
  assert.ok(a.invuln > 0, 'brief invulnerability on comeback')

  // Knock `a` out a SECOND time and hit `c` from the rim: must NOT come back a second time!
  a.invuln = 0
  a.x = 4.5; a.y = 0.5
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true)
  a.ghostRest = 0
  a.rimPos = 8.5
  round.run(1, id => (id === 'a' ? press : nobody))
  const bomb = round.world.bombs[0]
  c.x = bomb.c + 0.5; c.y = bomb.r + 0.5
  round.run(THROW_AIR_STEPS + 75 + SPLASH_CONFIRM_STEPS)
  assert.equal(a.ghost, true, 'only comes back once per round')
})

// --- 5. Little player helmet ---

test('Little player starts with a coconut-shell helmet that forgives one hit per round', () => {
  const round = openWorld([{ little: true }, {}])
  clearBoard(round.world)
  const [a, b] = round.crabs
  assert.equal(a.helmet, true)
  assert.equal(b.helmet, false)
  assert.ok((frame(round.world, 0)[1][3] & FLAGS.helmet) !== 0, 'helmet flag is visible to TV')
  a.x = 2.5; a.y = 2.5
  b.x = 12.5; b.y = 6.5
  // First splash breaks helmet, keeps `a` alive!
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, false, 'first hit forgiven!')
  assert.equal(a.helmet, false, 'helmet is now gone')
  assert.ok(a.invuln > 0)
  assert.ok(round.events.some(([, k, who]) => k === EVENTS.helmet && who === 0))
  // Second splash after invuln turns `a` into a ghost.
  round.run(INVULN_STEPS + 2)
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true, 'second hit knocks them out')
})

test('live note(world, id) reports helmet, ghost, and comeback transitions for one phone', () => {
  const round = openWorld([{ little: true }, {}, {}])
  clearBoard(round.world)
  assert.deepEqual(note(round.world, 'a'), [0, 0, 1])
  assert.deepEqual(note(round.world, 'b'), [0, 0, 0])
  assert.equal(note(round.world, 'nobody'), null)

  // Drop bomb on crab a: helmet absorbs first hit -> [0, 0, 0]
  const [a, b, c] = round.crabs
  a.x = 2.5; a.y = 2.5
  a.trail = [[2.5, 2.5]]
  b.x = 12.5; b.y = 2.5
  c.x = 12.5; c.y = 6.5
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 1)
  assert.deepEqual(note(round.world, 'a'), [0, 0, 0])

  // Wait invuln out, drop second bomb on a -> becomes ghost [1, 0, 0]
  round.run(INVULN_STEPS + 2)
  a.trail = [[2.5, 2.5]]
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 1)
  assert.deepEqual(note(round.world, 'a'), [1, 0, 0])

  // Ghost a throws a coconut and splashes b -> comeback! [0, 1, 0]
  a.ghostRest = 0
  a.rimPos = 6.5
  round.run(1, id => (id === 'a' ? press : nobody))
  const bomb = round.world.bombs[0]
  b.x = bomb.c + 0.5
  b.y = bomb.r + 0.5
  b.trail = [[b.x, b.y]]
  round.run(THROW_AIR_STEPS + FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.deepEqual(note(round.world, 'a'), [0, 1, 0])
  assert.deepEqual(note(round.world, 'b'), [1, 0, 0])
})

// --- 6. Last 25 s tide ---

test('last 25 s: tide announces each outer ring 2 s before flooding it', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a, b] = round.crabs
  a.x = 0.5; a.y = 0.5 // On ring 0!
  b.x = 7.5; b.y = 4.5 // Safe in the center!
  round.world.left = TIDE_START_LEFT + 2
  round.run(2)
  assert.equal(round.world.tideWarnRing, 0, 'ring 0 announced at 25 s left')
  assert.equal(round.world.tideRing, -1, 'not flooded yet during 2 s warning')
  assert.equal(a.ghost, false)
  round.run(TIDE_WARN_STEPS)
  assert.equal(round.world.tideRing, 0, 'ring 0 flooded after 2 s warning')
  assert.equal(round.world.tiles[cellOf(0, 0)], TILE_TIDE)
  assert.equal(a.ghost, true, 'crab left on ring 0 was washed off into ghost')
  assert.equal(b.ghost, false)
})

// --- 7. Computer players: 250 ms late, never read secrets, flee visible splashes, never self-trap in first 10 s ---

test('computer players see 250 ms late and never depend on unseen current world state', () => {
  const round = openWorld([{ id: 'a' }, { id: null }])
  clearBoard(round.world)
  round.run(REACT_STEPS + 2)
  const snap = round.world.seen[0]
  // Decide twice with identical late snapshot & RNG seed: must be bit-identical even if live world changes!
  const d1 = think(snap, 1, 0.5, {}, mulberry32(7))
  round.world.bombs.push({ id: 99, c: 2, r: 2, fuse: 5, air: 0, range: 5, owner: 0, slot: 0, small: false })
  const d2 = think(snap, 1, 0.5, {}, mulberry32(7))
  assert.deepEqual(d1, d2)
})

test('computer players flee splashes they saw 250 ms ago and do not trap themselves in the first 10 s', () => {
  // 1) Direct flee check: place a bomb right next to a computer crab; it must flee after 250 ms and survive!
  const fleeRound = openWorld([{ id: 'p1' }, { id: null }], { seed: 7, strength: 0 })
  clearBoard(fleeRound.world)
  const [human, botCrab] = fleeRound.crabs
  human.x = 12.5; human.y = 8.5
  botCrab.x = 2.5; botCrab.y = 2.5
  fleeRound.world.bombs.push({ id: 99, c: 2, r: 3, fuse: FUSE_STEPS, air: 0, born: fleeRound.world.step, range: 2, owner: 0, slot: 0, small: false })
  fleeRound.run(FUSE_STEPS + 5)
  assert.equal(botCrab.ghost, false, 'even at strength 0, computer crab flees a visible bomb and survives')

  // 2) Never trap themselves in the first 10 s across 100 boards (100% self-trap check without rival pinching).
  let trappedEarly = 0
  for (let seed = 1; seed <= 100; seed++) {
    const round = openWorld([{ id: 'p1' }, { id: null }], { seed, strength: 0.35 })
    round.run(10 * 30, () => nobody)
    if (round.crabs[1].ghost) trappedEarly++
  }
  assert.equal(trappedEarly, 0, `computer crab trapped itself ${trappedEarly} times in first 10 s across 100 boards`)
})

test('computer player balance: weak, middling, and strong made-up thumbs with strength following the player', () => {
  const runSession = (typeName, rounds = 30) => {
    let humanWins = 0
    let strength = firstStrength(false)
    for (let seed = 1; seed <= rounds; seed++) {
      const round = openWorld([{ id: 'p1' }, { id: null }, { id: null }, { id: null }], { seed: seed * 13, strength })
      const rand = mulberry32(seed * 29)
      const me = person(rand, typeName)
      const sc = scene(round.world)
      let lastFrame = frame(round.world, 0)
      let outcome = null
      while (!outcome) {
        const inp = bot.steer({
          frame: lastFrame,
          scene: sc,
          state: { crabs: round.crabs },
          id: 'p1',
          me,
        })
        const thumb = inp ? { x: inp.x, y: inp.y, held: Math.hypot(inp.x, inp.y) > 0.05, button: Boolean(inp.down), pressed: Boolean(inp.down), away: false } : nobody
        round.run(1, () => thumb)
        if (round.world.step % 2 === 0) lastFrame = frame(round.world, round.world.step - 2)
        outcome = over(round.world)
      }
      const p1Rank = outcome.order[0]
      const bestBotRank = Math.max(...outcome.order.slice(1))
      const won = p1Rank > bestBotRank ? true : bestBotRank > p1Rank ? false : null
      if (won === true) humanWins++
      strength = nextStrength(strength, won, false)
    }
    return { rate: humanWins / rounds, endStrength: strength }
  }
  const weak = runSession('slow', 30)
  const mid = runSession('normal', 30)
  const strong = runSession('good', 30)
  console.log(`AI adapting calibration -> slow: ${(weak.rate * 100).toFixed(0)}% (str ${weak.endStrength}), normal: ${(mid.rate * 100).toFixed(0)}% (str ${mid.endStrength}), good: ${(strong.rate * 100).toFixed(0)}% (str ${strong.endStrength})`)
  assert.ok(weak.rate >= 0.30, `slow player should win at least 30% with adapting strength: ${weak.rate}`)
  assert.ok(mid.rate >= 0.38 && mid.rate <= 0.72, `normal player should win about half: ${mid.rate}`)
  assert.ok(strong.rate >= 0.38, `good player should stay competitive as strength climbs: ${strong.rate}`)
})

// --- 8. Frame size budget <= 1 KiB at 8 players and maximum chaos ---

test('frame stays under 1 KiB even with 8 players, 16 coconuts, 12 pickups, 6 splashes, 16 broken castles, and 8 events', () => {
  const round = openWorld(8)
  const w = round.world
  for (let i = 0; i < 16; i++) {
    w.bombs.push({ id: 100 + i, c: (i * 2) % COLS, r: Math.floor(i / 2) % ROWS, fuse: 55, air: 0, range: 5, owner: i % 8, slot: i % 8, small: i % 2 === 0 })
  }
  for (let i = 0; i < 12; i++) w.pickups.push({ c: i % COLS, r: (i * 2) % ROWS, kind: i % 3 })
  for (let i = 0; i < 6; i++) w.splashes.push({ step: w.step, c: i * 2, r: 4, arms: [4, 4, 4, 4], owner: i, slot: i, left: SPLASH_STEPS, cells: [[i * 2, 4]] })
  for (let i = 0; i < 16; i++) w.broken.push([w.step, i * 5])
  for (let i = 0; i < 8; i++) w.events.push([w.step, EVENTS.hit, i, (i + 1) % 8])
  w.winners = [0, 1, 2, 3, 4, 5, 6, 7]

  const payload = JSON.stringify({ r: 99, t: 2850, f: frame(w, w.step - 1) })
  const bytes = Buffer.byteLength(payload, 'utf8')
  console.log(`Worst-case 8-player chaos frame size: ${bytes} bytes (limit ${MAX_FRAME_BYTES})`)
  assert.ok(bytes <= MAX_FRAME_BYTES, `frame too big: ${bytes} > ${MAX_FRAME_BYTES}`)
})

// --- 9. Full room / table tests: scoring, rivals, leavers, latecomers, away, skip, 300 ms lag, 40 games ---

const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

function endRound(t, order, hits = [], castles = [], comebacks = []) {
  const n = t.state().crabs.length
  const outcome = {
    order,
    hits: Array.from({ length: n }, (_, i) => hits[i] ?? 0),
    castles: Array.from({ length: n }, (_, i) => castles[i] ?? 0),
    comebacks: Array.from({ length: n }, (_, i) => comebacks[i] ?? 0),
  }
  const res = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome }, t.room.getState().lastNow)
  assert.ok(res.ok, res.code)
}

test('three rounds with 4 people: 30/20/12 placement + 8 per hit + 1 per castle, and clear end moment', async () => {
  const t = await table({ players: 4 })
  assert.deepEqual([t.tv().step, t.phone('p1').step], ['ready', 'ready'])
  assert.equal(t.state().crabs.length, 4, 'no computer players when 4 people play with When alone')
  t.waitForDeadline()
  for (let round = 1; round <= 3; round++) {
    assert.deepEqual([t.tv().step, t.tv().pill], ['play', `Round ${round} of 3`])
    // p1 survives (30), p2 2nd (20), p3 3rd (12), p4 4th (0); p1 gets 2 hits (16) + 3 castles (3) = 49
    endRound(t, [1_000_000, 800, 500, 200], [2, 1, 0, 0], [3, 2, 1, 0])
    assert.equal(t.tv().step, 'count')
    assert.deepEqual(t.tv().points, { p1: 49, p2: 30, p3: 13, p4: 0 })
    t.waitForDeadline()
  }
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment.text, 'Last crab standing 3 times!')
})

test('alone against 3 computer players: strength adapts, bots get no room points, endAgainst states winner', async () => {
  const t = await table({ players: 1 })
  assert.equal(t.state().crabs.length, 4)
  assert.equal(t.state().crabs.filter(c => c.id === null).length, 3)
  assert.equal(t.state().against.strength, 0.35)
  t.waitForDeadline()
  // Round 1: human wins -> strength 0.35 -> 0.47
  endRound(t, [1_000_000, 500, 400, 300], [2, 0, 0, 0], [4, 0, 0, 0])
  assert.equal(t.state().against.strength, 0.47)
  assert.deepEqual(t.tv().against, [1, 0])
  assert.deepEqual(Object.keys(t.tv().points), ['p1'], 'computer players never appear in room points')
  t.waitForDeadline()
  // Round 2: computer wins -> strength 0.47 -> 0.35
  endRound(t, [300, 1_000_000, 500, 400], [0, 2, 0, 0], [1, 3, 0, 0])
  assert.equal(t.state().against.strength, 0.35)
  t.waitForDeadline()
  // Round 3: computer wins -> overall computer wins 2 to 1 -> human gets place: null!
  endRound(t, [200, 1_000_000, 600, 300], [0, 1, 0, 0], [0, 2, 0, 0])
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment.text, 'The computer won 2 to 1.')
  assert.equal(t.view().standings[0].place, null, 'lost to computer so no 1st place trophy')
})

test('computer players leave when a second person joins (When alone), or fill to 4 with Always', async () => {
  const t1 = await table({ players: 1, options: { rivals: 'alone' } })
  t1.waitForDeadline()
  assert.equal(t1.state().crabs.filter(c => c.id === null).length, 3)
  const late = t1.join()
  assert.equal(t1.phone(late), null, 'latecomer waits for next round')
  endRound(t1, [1_000_000, 500, 400, 300])
  t1.waitForDeadline()
  assert.equal(t1.state().crabs.filter(c => c.id === null).length, 0, 'computer players left on next round')
  assert.ok(t1.phone(late) !== null, 'latecomer plays now')

  const t2 = await table({ players: 2, options: { rivals: 'friends', rounds: 'five' } })
  t2.waitForDeadline()
  assert.equal(t2.state().crabs.length, 4)
  assert.equal(t2.state().crabs.filter(c => c.id === null).length, 2)
})

test('Little player caps computer strength at 0.5 and starts at 0.15', async () => {
  const t = await table({ players: 1, little: ['p1'], options: { rounds: 'five' } })
  assert.equal(t.state().against.strength, 0.15)
  t.waitForDeadline()
  let lastStrength = t.state().against.strength
  for (let r = 0; r < 5; r++) {
    endRound(t, [1_000_000, 300, 200, 100])
    lastStrength = t.state().against.strength
    assert.ok(lastStrength <= 0.5)
    t.waitForDeadline()
  }
  assert.equal(lastStrength, 0.5)
  assert.equal(t.view().moment.text, 'You beat the computer 5 to 0.')
  assert.equal(t.view().standings[0].place, 1)
})

test('ties, skip, away/back, leaver, and early ending all work cleanly', async () => {
  const t = await table({ players: 3 })
  t.skip()
  assert.equal(t.tv().step, 'play', 'skip from ready starts round 1')
  // Simultaneous tie for 1st between p1 and p2 -> share (30 + 20) / 2 = 25 each!
  endRound(t, [1_000_000, 1_000_000, 300])
  assert.deepEqual(t.tv().points, { p1: 25, p2: 25, p3: 12 })
  t.skip() // Skip from count starts round 2
  assert.equal(t.tv().step, 'play')
  t.leave('p3')
  t.skip() // Skip round 2 -> goes to round 3 with no points added
  assert.equal(t.tv().step, 'play')
  assert.equal(t.tv().pill, 'Round 3 of 3')
  // Everyone locks phone -> wait state until someone returns.
  t.lock('p1'); t.lock('p2')
  t.wait(11_000)
  endRound(t, [1_000_000, 500])
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
})

test('250 ms splash forgiveness: clipping the edge right as a coconut pops is forgiven, staying in it hits', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a, b] = round.crabs
  a.x = 2.5; a.y = 2.5; a.trail = [[2.5, 2.5]]
  b.x = 12.5; b.y = 6.5
  // Drop a coconut at (2, 2), run `a` safely out to (3, 3) around the corner, then step barely into (3, 2) on pop tick!
  round.run(1, id => (id === 'a' ? press : nobody))
  a.x = 3.5; a.y = 3.5; a.trail = Array.from({ length: 8 }, () => [3.5, 3.5])
  round.run(FUSE_STEPS - 2)
  // Step right onto edge of (3, 2) 1 tick before pop (safe ~267 ms ago at (3, 3)) -> forgiven!
  a.x = 3.5; a.y = 2.9
  round.run(SPLASH_CONFIRM_STEPS + 3)
  assert.equal(a.ghost, false, 'brief edge clip when safe ~250 ms ago is forgiven')
  // Standing in (2, 2) through pop & confirm window hits cleanly.
  a.x = 2.5; a.y = 2.5; a.trail = Array.from({ length: 9 }, () => [2.5, 2.5])
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true, 'staying in the blast zone hits')
})

test('300 ms latency on one phone stays fair and playable (>= 8 of 20 wins/ties)', () => {
  let lagWins = 0
  const trials = 20
  for (let seed = 1; seed <= trials; seed++) {
    const round = openWorld([{ id: 'lag' }, { id: 'fast' }], { seed: seed * 17 })
    const randA = mulberry32(seed * 31)
    const randB = mulberry32(seed * 47)
    const meA = person(randA, 'normal')
    const meB = person(randB, 'normal')
    const sc = scene(round.world)
    const queue = [] // 9 steps = 300 ms delay on `lag`!
    let lastFrame = frame(round.world, 0)
    let curA = nobody
    let curB = nobody
    while (!over(round.world)) {
      if (round.world.step % 2 === 0) {
        const inpA = bot.steer({ frame: lastFrame, scene: sc, state: { crabs: round.crabs }, id: 'lag', me: meA })
        const inpB = bot.steer({ frame: lastFrame, scene: sc, state: { crabs: round.crabs }, id: 'fast', me: meB })
        const toThumb = inp => (inp ? { x: inp.x, y: inp.y, held: Math.hypot(inp.x, inp.y) > 0.05, button: Boolean(inp.down), pressed: Boolean(inp.down), away: false } : nobody)
        curA = toThumb(inpA)
        curB = toThumb(inpB)
      } else {
        curA = { ...curA, pressed: false }
        curB = { ...curB, pressed: false }
      }
      queue.push(curA)
      const delayedA = queue.length > 9 ? queue.shift() : nobody
      round.run(1, id => (id === 'lag' ? delayedA : curB))
      if (round.world.step % 2 === 0) lastFrame = frame(round.world, round.world.step - 2)
    }
    const o = over(round.world)
    if (o.order[0] >= o.order[1]) lagWins++
  }
  console.log(`300 ms latency test: delayed phone won/tied ${lagWins}/${trials} rounds`)
  assert.ok(lagWins >= 8, `300 ms delayed phone should win/tie at least 8/20: ${lagWins}/${trials}`)
})

test('seeded live games finish cleanly for 1, 2, 5, and 8 players with frames <= 1 KiB', async () => {
  const count = Number(process.env.BOOM_GAMES ?? 40)
  for (const players of [1, 2, 5, 8]) {
    for (let seed = 1; seed <= count; seed++) {
      const t = await startTable({ folder: new URL('.', import.meta.url), players, seed })
      const rand = mulberry32(seed * 97 + players)
      const people = {}
      let sc = null
      let lastFrame = null
      playLiveGame(t, id => {
        const state = t.state()
        if (!lastFrame || !state.crabs.some(c => c.id === id)) return null
        people[id] ??= person(rand, 'normal')
        return bot.steer({ frame: lastFrame, scene: sc, state, id, me: people[id] })
      }, {
        seed: seed * 13 + players,
        onStep(tick, round) {
          if (tick === 1) sc = JSON.parse(round.scene().json).s
          if (tick % 3 !== 1) lastFrame = JSON.parse(round.frame(tick - 2).json).f
        },
      })
      assert.equal(t.view().stage, 'results', `players=${players} seed=${seed}`)
    }
  }
})
