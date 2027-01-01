import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES } from '../../live/world.mjs'
import { REACT_STEPS, RIVAL_NAMES, firstStrength, nextStrength } from '../../rivals.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { person } from './bot.test.mjs'
import {
  CELLS, CHAIN_STEPS, COLS, EVENTS, FLAGS, FUSE_STEPS, GHOST_COOLDOWN, INVULN_STEPS, LITTLE_OWN_FORGIVE,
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
    ['early diagonal down-right (in cell 1, >=35 deg)', 1.25, go(0.60, 0.80)],
    ['late pure down (in cell 3, before center)', 3.28, go(0, 1)],
    ['late diagonal down-left (in cell 3, >=35 deg)', 3.75, go(-0.60, 0.80)],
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

test('sloppy thumb junction capture: nearest open junction wins unless leaning sideways >= 35 deg', () => {
  // Row 0 open, rocks at (1,1), (3,1), (5,1); open downward lanes at c = 0, 2, 4, 6.
  const runTurn = (startX, tx, ty) => {
    const round = openWorld(2)
    clearBoard(round.world)
    const [a, b] = round.crabs
    a.x = startX; a.y = 0.5
    b.x = 12.5; b.y = 6.5
    round.run(22, id => (id === 'a' ? go(tx, ty) : nobody))
    return a
  }
  // 0.55 and 0.80 squares past junction c=2 (2.5 -> 3.05, 3.30) with sloppy +20 deg right lean -> takes nearest c=2!
  const late1 = runTurn(3.05, Math.sin(20 * Math.PI / 180), Math.cos(20 * Math.PI / 180))
  assert.ok(late1.y > 1.2 && Math.floor(late1.x) === 2, `0.55 past c=2 with +20deg lean should take c=2, got (${late1.x.toFixed(2)}, ${late1.y.toFixed(2)})`)
  const late2 = runTurn(3.30, Math.sin(20 * Math.PI / 180), Math.cos(20 * Math.PI / 180))
  assert.ok(late2.y > 1.2 && Math.floor(late2.x) === 2, `0.80 past c=2 with +20deg lean should take c=2, got (${late2.x.toFixed(2)}, ${late2.y.toFixed(2)})`)

  // 0.60 and 0.80 squares early before junction c=4 (4.5 -> 3.90, 3.70) with sloppy -20 deg left lean -> takes nearest c=4!
  const early1 = runTurn(3.90, -Math.sin(20 * Math.PI / 180), Math.cos(20 * Math.PI / 180))
  assert.ok(early1.y > 1.2 && Math.floor(early1.x) === 4, `0.60 early before c=4 with -20deg lean should take c=4, got (${early1.x.toFixed(2)}, ${early1.y.toFixed(2)})`)
  const early2 = runTurn(3.70, -Math.sin(20 * Math.PI / 180), Math.cos(20 * Math.PI / 180))
  assert.ok(early2.y > 1.2 && Math.floor(early2.x) === 4, `0.80 early before c=4 with -20deg lean should take c=4, got (${early2.x.toFixed(2)}, ${early2.y.toFixed(2)})`)

  // Deliberate 40 deg sideways lean (>= 35 deg) from 3.05 overrides nearest c=2 and runs on to c=4!
  const angled = runTurn(3.05, Math.sin(40 * Math.PI / 180), Math.cos(40 * Math.PI / 180))
  assert.ok(angled.y > 1.2 && Math.floor(angled.x) === 4, `40deg right lean from 3.05 should run on to c=4, got (${angled.x.toFixed(2)}, ${angled.y.toFixed(2)})`)
})

test('m1: pushing at a sandcastle stays put up to ~25 deg off straight, and slides around past 25 deg', () => {
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  b.x = 12.5; b.y = 2.5; c.x = 12.5; c.y = 6.5
  round.world.tiles[cellOf(3, 2)] = TILE_CASTLE
  // Straight (0 deg), 9 deg, and 22 deg off straight into sandcastle at (3, 2) must stay put!
  for (const deg of [0, 9, 22]) {
    a.x = 2.5; a.y = 2.5
    const rad = deg * Math.PI / 180
    round.run(20, id => (id === 'a' ? go(Math.cos(rad), Math.sin(rad)) : nobody))
    assert.ok(Math.abs(a.y - 2.5) < 0.05 && Math.abs(a.x - 2.5) < 0.05, `${deg} deg push at castle slid to (${a.x.toFixed(2)}, ${a.y.toFixed(2)})`)
  }
  // At 30 deg (>= 25 deg), crab slides cleanly past the sandcastle!
  a.x = 2.5; a.y = 2.5
  round.run(20, id => (id === 'a' ? go(Math.cos(30 * Math.PI / 180), Math.sin(30 * Math.PI / 180)) : nobody))
  assert.ok(a.y > 3.2, `30 deg push should slide past sandcastle, got (${a.x.toFixed(2)}, ${a.y.toFixed(2)})`)

  // Also pushing straight down (or 15 deg off) into castle at (2, 1) stays put!
  round.world.tiles[cellOf(2, 1)] = TILE_CASTLE
  a.x = 2.5; a.y = 0.5
  round.run(20, id => (id === 'a' ? go(Math.sin(15 * Math.PI / 180), Math.cos(15 * Math.PI / 180)) : nobody))
  assert.ok(Math.abs(a.x - 2.5) < 0.05 && Math.abs(a.y - 0.5) < 0.05, `15 deg push down at castle slid to (${a.x.toFixed(2)}, ${a.y.toFixed(2)})`)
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

test('Little player own coconuts forgive up to helmet limit (helmet pops off on last), next knocks out, and rival hit breaks helmet', () => {
  const round = openWorld([{ little: true }, {}, {}])
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  assert.equal(a.helmet, true)
  assert.equal(b.helmet, false)
  assert.ok((frame(round.world, 0)[1][3] & FLAGS.helmet) !== 0, 'helmet flag is visible to TV')
  a.x = 2.5; a.y = 2.5; a.trail = [[2.5, 2.5]]
  b.x = 8.5; b.y = 4.5
  c.x = 12.5; c.y = 6.5

  // Own coconuts forgiven up to LITTLE_OWN_FORGIVE (helmet pops off on last); next own coconut knocks out!
  for (let hit = 1; hit <= LITTLE_OWN_FORGIVE; hit++) {
    round.run(1, id => (id === 'a' ? press : nobody))
    round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
    assert.equal(a.ghost, false, `own coconut #${hit} forgiven for Little player`)
    assert.equal(a.helmet, hit < LITTLE_OWN_FORGIVE, `helmet should be ${hit < LITTLE_OWN_FORGIVE ? 'on' : 'gone'} after own coconut #${hit}`)
    round.run(95)
  }
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true, 'own coconut after helmet is used up knocks Little player out')

  // Fresh round: rival splash breaks helmet in 1 hit, 2nd rival hit knocks out!
  const r2 = openWorld([{ little: true }, {}, {}])
  clearBoard(r2.world)
  const [a2, b2, c2] = r2.crabs
  a2.x = 2.5; a2.y = 2.5
  c2.x = 12.5; c2.y = 6.5
  b2.x = 2.5; b2.y = 3.5
  r2.run(1, id => (id === 'b' ? press : nobody))
  b2.x = 10.5; b2.y = 6.5
  r2.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a2.ghost, false, 'first rival hit forgiven by helmet!')
  assert.equal(a2.helmet, false, 'helmet is now gone')
  assert.ok(a2.invuln > 0)
  assert.ok(r2.events.some(([, k, who]) => k === EVENTS.helmet && who === 0))

  r2.run(INVULN_STEPS + 2)
  b2.x = 2.5; b2.y = 3.5
  r2.run(1, id => (id === 'b' ? press : nobody))
  b2.x = 10.5; b2.y = 6.5
  r2.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a2.ghost, true, 'second rival hit knocks them out')
})

test('2-player head-to-head gives both crabs a helmet so the first hit does not end the round early', () => {
  const round = openWorld(2)
  clearBoard(round.world)
  const [a, b] = round.crabs
  assert.equal(a.helmet, true)
  assert.equal(b.helmet, true)
  a.x = 2.5; a.y = 2.5; a.trail = [[2.5, 2.5]]
  b.x = 2.5; b.y = 3.5
  round.run(1, id => (id === 'b' ? press : nobody))
  b.x = 12.5; b.y = 6.5
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.helmet, false, 'first hit cracks helmet')
  assert.equal(a.ghost, false, 'round keeps going after first hit')
  assert.equal(round.world.ended, null)
  assert.equal(b.hits, 1, 'hitter still earns hit credit')
})

test('live note(world, id) reports helmet, ghost, comeback, and ownSafe transitions for one phone', () => {
  const round = openWorld([{ little: true }, {}, {}])
  clearBoard(round.world)
  assert.deepEqual(note(round.world, 'a'), [0, 0, 1, LITTLE_OWN_FORGIVE])
  assert.deepEqual(note(round.world, 'b'), [0, 0, 0, 0])
  assert.equal(note(round.world, 'nobody'), null)

  // Rival b drops bomb hitting Little crab a: helmet absorbs first hit -> [0, 0, 0, 0]
  const [a, b, c] = round.crabs
  a.x = 2.5; a.y = 2.5; a.trail = [[2.5, 2.5]]
  b.x = 2.5; b.y = 3.5
  c.x = 12.5; c.y = 6.5
  round.run(1, id => (id === 'b' ? press : nobody))
  b.x = 12.5; b.y = 2.5
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 1)
  assert.deepEqual(note(round.world, 'a'), [0, 0, 0, 0])

  // Wait invuln out, rival b drops second bomb on a -> becomes ghost [1, 0, 0, 0]
  round.run(INVULN_STEPS + 2)
  a.trail = [[2.5, 2.5]]
  b.x = 2.5; b.y = 3.5
  round.run(1, id => (id === 'b' ? press : nobody))
  b.x = 12.5; b.y = 2.5
  round.run(FUSE_STEPS + SPLASH_CONFIRM_STEPS + 1)
  assert.deepEqual(note(round.world, 'a'), [1, 0, 0, 0])

  // Ghost a throws a coconut and splashes b -> comeback! [0, 1, 0, 0]
  a.ghostRest = 0
  a.rimPos = 6.5
  round.run(1, id => (id === 'a' ? press : nobody))
  const bomb = round.world.bombs[0]
  b.x = bomb.c + 0.5
  b.y = bomb.r + 0.5
  b.trail = [[b.x, b.y]]
  round.run(THROW_AIR_STEPS + FUSE_STEPS + SPLASH_CONFIRM_STEPS + 2)
  assert.deepEqual(note(round.world, 'a'), [0, 1, 0, 0])
  assert.deepEqual(note(round.world, 'b'), [1, 0, 0, 0])
})

// --- 6. Last 25 s tide ---

test('last 25 s: tide announces each outer ring 4 s before flooding and washes away castles in that ring', () => {
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  a.x = 0.5; a.y = 0.5 // On ring 0!
  b.x = 7.5; b.y = 4.5 // Safe in the center!
  c.x = 8.5; c.y = 4.5
  round.world.tiles[cellOf(1, 0)] = TILE_CASTLE
  round.world.left = TIDE_START_LEFT + 2
  round.run(2)
  assert.equal(round.world.tideWarnRing, 0, 'ring 0 announced at 25 s left')
  assert.equal(round.world.tideRing, -1, 'not flooded yet during 4 s warning')
  assert.equal(round.world.tiles[cellOf(1, 0)], TILE_OPEN, 'sandcastle on warned ring cleared so nobody gets boxed in')
  assert.equal(a.ghost, false)
  round.run(TIDE_WARN_STEPS)
  assert.equal(round.world.tideRing, 0, 'ring 0 flooded after 4 s warning')
  assert.equal(round.world.tiles[cellOf(0, 0)], TILE_TIDE)
  assert.equal(a.ghost, true, 'crab left on ring 0 was washed off into ghost')
  assert.equal(b.ghost, false)
})

test('no computer is caught by the tide: it counts with the time that is left, not with a splash that is there soon', () => {
  let caught = 0
  for (let seed = 1; seed <= 40; seed++) {
    const round = openWorld([{ id: 'p1' }, { id: null }, { id: null }, { id: null }], { seed })
    while (!over(round.world)) {
      const [before, ring] = [round.crabs.map(({ ghost }) => ghost), round.world.tideRing]
      round.run(1)
      if (round.world.tideRing !== ring) caught += round.crabs.filter(({ id, ghost }, i) => id === null && ghost && !before[i]).length
    }
  }
  assert.equal(caught, 0, `${caught} of 120 were caught`)
})

test('a weak computer often leaves for the tide too late, but not for somebody who only walks around', () => {
  const late = (strength, drops) => {
    const round = openWorld([{ id: 'p1' }, { id: null }])
    clearBoard(round.world)
    round.world.left = TIDE_START_LEFT + 2
    if (drops) round.run(1, () => press)
    round.run(REACT_STEPS + 4)
    const seen = round.world.seen[0]
    assert.equal(seen.tideWarnRing, 0)
    let n = 0
    for (let seed = 1; seed <= 200; seed++) {
      const mem = { dropped: drops ? { 0: seen.step } : {} }
      think(seen, 1, strength, mem, mulberry32(seed))
      if (mem.tideFrom < TIDE_WARN_STEPS) n += 1
    }
    return n / 200
  }
  assert.ok(late(0.2, true) > 0.7 && late(0.2, true) < 0.9, `${late(0.2, true)}`)
  assert.deepEqual([late(1, true), late(0, false)], [0, 0])
})

test('m4: a shimmering (invulnerable) crab in a flooding tide ring is immediately nudged inward onto dry sand', () => {
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  a.x = 0.5; a.y = 0.5; a.invuln = 60 // Shimmering on ring 0!
  b.x = 7.5; b.y = 4.5
  c.x = 8.5; c.y = 4.5
  round.world.left = TIDE_START_LEFT - TIDE_WARN_STEPS + 2
  round.run(3)
  assert.equal(round.world.tideRing, 0)
  assert.equal(a.ghost, false, 'shimmering crab survives tide')
  assert.ok(ringOf(Math.floor(a.x), Math.floor(a.y)) > 0, `shimmering crab must be nudged onto dry sand, still at (${a.x}, ${a.y})`)
})

test('M2: tide warning always leaves an open way inward (including crab at (11,4) with castle at (10,4))', () => {
  const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]]
  const hasWayIn = (tiles, sc, sr, floodRing) => {
    if (ringOf(sc, sr) > floodRing) return true
    const seen = new Uint8Array(CELLS)
    const q = [cellOf(sc, sr)]
    seen[q[0]] = 1
    for (let h = 0; h < q.length; h++) {
      const cur = q[h]
      const cc = colOf(cur), cr = rowOf(cur)
      if (ringOf(cc, cr) > floodRing && tiles[cur] === TILE_OPEN) return true
      for (const [dx, dy] of dirs) {
        const nc = cc + dx, nr = cr + dy
        if (!inBounds(nc, nr)) continue
        const idx = cellOf(nc, nr)
        if (!seen[idx] && tiles[idx] === TILE_OPEN) { seen[idx] = 1; q.push(idx) }
      }
    }
    return false
  }

  // Exact reported trap: crab at (11,4), sandcastle at (10,4), rocks at (11,3)/(11,5), water behind at (12,4), ring 3 announced!
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  a.x = 11.5; a.y = 4.5
  b.x = 7.5; b.y = 4.5
  c.x = 6.5; c.y = 4.5
  round.world.tiles[cellOf(10, 4)] = TILE_CASTLE
  round.world.tideRing = 2
  for (let r = 0; r < ROWS; r++) for (let col = 0; col < COLS; col++) if (ringOf(col, r) <= 2) round.world.tiles[cellOf(col, r)] = TILE_TIDE
  round.world.left = TIDE_START_LEFT - 3 * TIDE_RING_INTERVAL + 2
  round.run(2)
  assert.equal(round.world.tideWarnRing, 3)
  assert.equal(round.world.tiles[cellOf(10, 4)], TILE_OPEN, 'inner castle at (10,4) cleared when ring 3 is warned')
  assert.ok(hasWayIn(round.world.tiles, 11, 4, 3), 'crab at (11,4) must have an open way inward')

  // Search over 60 slow 2-player rounds: 0 shut-in crabs at every tide warning!
  let shutIn = 0
  for (let seed = 1; seed <= 60; seed++) {
    const r = openWorld(2, { seed: seed * 17 })
    const rand = mulberry32(seed * 31)
    const meA = person(rand, 'slow'), meB = person(rand, 'slow')
    const sc = scene(r.world)
    let lastFrame = frame(r.world, 0), curA = nobody, curB = nobody, prevWarn = -1
    while (!over(r.world)) {
      if (r.world.step % 2 === 0) {
        const toT = inp => inp ? { x: inp.x, y: inp.y, held: Math.hypot(inp.x, inp.y) > 0.05, button: Boolean(inp.down), pressed: Boolean(inp.down), away: false } : nobody
        curA = toT(bot.steer({ frame: lastFrame, scene: sc, state: { crabs: r.crabs }, id: 'a', me: meA }))
        curB = toT(bot.steer({ frame: lastFrame, scene: sc, state: { crabs: r.crabs }, id: 'b', me: meB }))
      } else { curA = { ...curA, pressed: false }; curB = { ...curB, pressed: false } }
      r.run(1, id => (id === 'a' ? curA : curB))
      if (r.world.tideWarnRing !== -1 && r.world.tideWarnRing !== prevWarn) {
        prevWarn = r.world.tideWarnRing
        for (const crab of r.crabs) {
          if (crab.ghost || crab.gone) continue
          const cc = Math.max(0, Math.min(COLS - 1, Math.floor(crab.x)))
          const cr = Math.max(0, Math.min(ROWS - 1, Math.floor(crab.y)))
          if (ringOf(cc, cr) <= r.world.tideWarnRing && !hasWayIn(r.world.tiles, cc, cr, r.world.tideWarnRing)) shutIn++
        }
      }
      if (r.world.step % 3 !== 1) lastFrame = frame(r.world, r.world.step - 2)
    }
  }
  assert.equal(shutIn, 0, `tide shut in ${shutIn} crabs across 60 slow rounds`)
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

test('computer player balance at 15 Hz phone rate: slow ~30%+, normal ~50%, good ~60%+', () => {
  const runRounds = (typeName, rounds = 30, adapt = true) => {
    let humanWins = 0
    let strength = firstStrength(false)
    for (let seed = 1; seed <= rounds; seed++) {
      const round = openWorld([{ id: 'p1' }, { id: null }, { id: null }, { id: null }], { seed: seed * 13, strength })
      const rand = mulberry32(seed * 29)
      const me = person(rand, typeName)
      const sc = scene(round.world)
      let lastFrame = frame(round.world, 0)
      let curThumb = nobody
      let outcome = null
      while (!outcome) {
        // Real phones send at ~15 Hz (every 2 world steps); pressed only fires on the send tick.
        if (round.world.step % 2 === 0) {
          const inp = bot.steer({
            frame: lastFrame,
            scene: sc,
            state: { crabs: round.crabs },
            id: 'p1',
            me,
          })
          curThumb = inp ? { x: inp.x, y: inp.y, held: Math.hypot(inp.x, inp.y) > 0.05, button: Boolean(inp.down), pressed: Boolean(inp.down), away: false } : nobody
        } else {
          curThumb = { ...curThumb, pressed: false }
        }
        round.run(1, () => curThumb)
        if (round.world.step % 3 !== 1) lastFrame = frame(round.world, round.world.step - 2)
        outcome = over(round.world)
      }
      const p1Rank = outcome.order[0]
      const bestBotRank = Math.max(...outcome.order.slice(1))
      const won = p1Rank > bestBotRank ? true : bestBotRank > p1Rank ? false : null
      if (won === true) humanWins++
      if (adapt) strength = nextStrength(strength, won, false)
    }
    return { rate: humanWins / rounds, endStrength: strength }
  }
  const weak = runRounds('slow', 30, false)
  const mid = runRounds('normal', 30, false)
  const strong = runRounds('good', 30, false)
  const midAdapt = runRounds('normal', 30, true)
  console.log(`15 Hz AI calibration (str=0.35) -> slow: ${(weak.rate * 100).toFixed(0)}%, normal: ${(mid.rate * 100).toFixed(0)}%, good: ${(strong.rate * 100).toFixed(0)}% | normal adapting: ${(midAdapt.rate * 100).toFixed(0)}% (str ${midAdapt.endStrength})`)
  assert.ok(weak.rate >= 0.26, `slow player at 15 Hz should win ~30%+: ${weak.rate}`)
  assert.ok(mid.rate >= 0.40 && mid.rate <= 0.67, `normal player at 15 Hz should win ~50%: ${mid.rate}`)
  assert.ok(strong.rate >= 0.53, `good player at 15 Hz should win ~65%: ${strong.rate}`)
  assert.ok(midAdapt.rate >= 0.36 && midAdapt.rate <= 0.70, `normal adapting should stay around half: ${midAdapt.rate}`)
})

test('M2: computer players run from their own coconut (idle < 5%, pacifist < 20%) and scale across strength', () => {
  const runProfile = (kind, strength = 0.35, rounds = 30) => {
    let wins = 0
    for (let seed = 1; seed <= rounds; seed++) {
      const round = openWorld([{ id: 'p1' }, { id: null }, { id: null }, { id: null }], { seed: seed * 17, strength })
      const rand = mulberry32(seed * 31)
      const me = person(rand, kind === 'pacifist' ? 'normal' : kind)
      const sc = scene(round.world)
      let lastFrame = frame(round.world, 0), cur = nobody
      while (!over(round.world)) {
        if (kind === 'idle') {
          cur = nobody
        } else if (round.world.step % 2 === 0) {
          const inp = bot.steer({ frame: lastFrame, scene: sc, state: { crabs: round.crabs }, id: 'p1', me })
          const down = kind === 'pacifist' ? false : Boolean(inp?.down)
          cur = inp ? { x: inp.x, y: inp.y, held: Math.hypot(inp.x, inp.y) > 0.05, button: down, pressed: down, away: false } : nobody
        } else cur = { ...cur, pressed: false }
        round.run(1, () => cur)
        if (round.world.step % 3 !== 1) lastFrame = frame(round.world, round.world.step - 2)
      }
      const o = over(round.world)
      if (o.order[0] > Math.max(...o.order.slice(1))) wins++
    }
    return wins / rounds
  }
  const rIdle = runProfile('idle', 0.35, 30)
  const rPac = runProfile('pacifist', 0.35, 30)
  const rLow = runProfile('normal', 0.11, 25)
  const rMid = runProfile('normal', 0.35, 25)
  const rHigh = runProfile('normal', 0.59, 25)
  const rMax = runProfile('normal', 0.85, 25)
  console.log(`M2 idle/pacifist/scale -> idle: ${(rIdle * 100).toFixed(0)}%, pacifist: ${(rPac * 100).toFixed(0)}% | str 0.11/0.35/0.59/0.85: ${(rLow * 100).toFixed(0)}% / ${(rMid * 100).toFixed(0)}% / ${(rHigh * 100).toFixed(0)}% / ${(rMax * 100).toFixed(0)}%`)
  assert.ok(rIdle < 0.05, `never touching the phone must win < 5%: ${rIdle}`)
  assert.ok(rPac < 0.20, `never dropping a coconut must win < 20%: ${rPac}`)
  assert.ok(rMid > rMax, `str=0.35 (${rMid}) should be easier than str=0.85 (${rMax})`)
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

test('whoever leaves once it is over keeps the place they had', () => {
  for (const later of [undefined, { ...nobody, away: true }]) {
    const round = openWorld([{ id: 'p1' }, { id: 'p2' }])
    clearBoard(round.world)
    Object.assign(round.crabs[1], { ghost: true, outAt: round.world.step })
    round.run(1)
    assert.notEqual(round.world.ended, null)
    round.run(1, id => (id === 'p1' ? later : nobody))
    while (!over(round.world)) round.run(1, id => (id === 'p1' ? later : nobody))
    const { order } = over(round.world)
    assert.equal(order[0], 1_000_000)
    assert.ok(order[1] < order[0])
  }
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

test('a round that ends level makes the computers weaker too, and is nobody\'s', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  endRound(t, [1_000_000, 1_000_000, 400, 300])
  assert.deepEqual([t.state().against.strength, t.tv().against], [0.23, [0, 0]])
  const two = await table({ players: 2 })
  two.waitForDeadline()
  const { strength } = two.state().against
  endRound(two, [1_000_000, 1_000_000])
  assert.equal(two.state().against.strength, strength, 'no computer in it, so nothing changes')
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

test('crabs keep room colorSlot after a player leaves, locked phone gets null mid-round, and 2p computer sweep says computer won', async () => {
  // 1) colorSlot persists when p1 leaves and a new round starts!
  const t1 = await table({ players: 3 })
  const p2Color = t1.view().players.find(p => p.id === 'p2').colorSlot
  const p3Color = t1.view().players.find(p => p.id === 'p3').colorSlot
  assert.equal(p2Color, 1)
  assert.equal(p3Color, 2)
  t1.leave('p1')
  t1.waitForDeadline()
  assert.equal(t1.state().crabs.find(c => c.id === 'p2').slot, p2Color, 'p2 keeps colorSlot 1 after p1 leaves')
  assert.equal(t1.state().crabs.find(c => c.id === 'p3').slot, p3Color, 'p3 keeps colorSlot 2 after p1 leaves')

  // 2) Phone locked when round 2 begins returns null on unlock mid-round ("You're in next")!
  const t2 = await table({ players: 3 })
  t2.waitForDeadline() // Round 1 starts
  t2.lock('p3')
  t2.wait(11_000) // Passes AWAY_MS so p3 is away when Round 2 begins
  endRound(t2, [1_000_000, 500, 100])
  t2.waitForDeadline() // Round 2 starts with p3 off!
  assert.equal(t2.tv().step, 'play')
  assert.equal(t2.state().crabs.find(c => c.id === 'p3').off, true)
  t2.unlock('p3')
  assert.equal(t2.phone('p3'), null, 'locked phone returning mid-round gets null so shell shows You are in next')

  // 3) M1: 2+ people with Always computer players: ONLY crown the computer when it won EVERY round!
  const t3 = await table({ players: 2, options: { rivals: 'friends', rounds: 'three' } })
  t3.waitForDeadline()
  for (let r = 0; r < 3; r++) {
    endRound(t3, [400, 200, 1_000_000, 600], [0, 0, 2, 1], [1, 0, 3, 1])
    t3.waitForDeadline()
  }
  assert.equal(t3.view().stage, 'results')
  assert.equal(t3.view().moment.title, 'The computer won!')
  assert.equal(t3.view().moment.text, 'The computer won every round!')
  assert.deepEqual(t3.view().moment.ids, [])
  assert.ok(t3.view().standings.every(s => s.place === null), 'nobody crowned 1st when computer swept all rounds')

  // 4) M1 edge case A: Salty wins round 1, people share rounds 2 & 3 -> must NOT say computer won!
  const t4 = await table({ players: 2, options: { rivals: 'friends', rounds: 'three' } })
  t4.waitForDeadline()
  endRound(t4, [400, 200, 1_000_000, 600], [0, 0, 2, 0], [1, 0, 2, 0]) // Salty wins round 1
  t4.waitForDeadline()
  endRound(t4, [1_000_000, 1_000_000, 300, 200], [1, 1, 0, 0], [2, 1, 0, 0]) // People share round 2
  t4.waitForDeadline()
  endRound(t4, [1_000_000, 1_000_000, 300, 200], [1, 1, 0, 0], [2, 1, 0, 0]) // People share round 3
  t4.waitForDeadline()
  assert.equal(t4.view().stage, 'results')
  assert.notEqual(t4.view().moment?.title, 'The computer won!')
  assert.equal(t4.view().standings[0].place, 1, 'person is still crowned 1st when people shared 2 of 3 rounds')

  // 5) M1 edge case B: Two share round 1, one leaves, the other loses round 2 and ties round 3 -> NOT computer sweep!
  const t5 = await table({ players: 2, options: { rivals: 'friends', rounds: 'three' } })
  t5.waitForDeadline()
  endRound(t5, [1_000_000, 1_000_000, 300, 200], [1, 0, 0, 0], [2, 1, 0, 0]) // Two share round 1
  t5.leave('p2')
  t5.waitForDeadline()
  endRound(t5, [200, 1_000_000, 500, 300], [0, 1, 0, 0], [0, 2, 0, 0]) // Remaining player loses round 2
  t5.waitForDeadline()
  endRound(t5, [1_000_000, 1_000_000, 400, 300], [1, 1, 0, 0], [1, 1, 0, 0]) // Remaining player ties round 3
  t5.waitForDeadline()
  assert.equal(t5.view().stage, 'results')
  assert.notEqual(t5.view().moment?.title, 'The computer won!')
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
  // Everyone locks phone -> the game stands still until someone returns.
  t.lock('p1'); t.lock('p2')
  t.wait(60_000)
  assert.deepEqual([t.tv().step, t.view().paused], ['play', 'away'])
  t.unlock('p1')
  endRound(t, [1_000_000, 500])
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
})

test('M4: walking into a marked square just before burst and staying there hits; leaving during grace is forgiven', () => {
  const round = openWorld(3)
  clearBoard(round.world)
  const [a, b, c] = round.crabs
  a.x = 2.5; a.y = 2.5; a.trail = [[2.5, 2.5]]
  b.x = 2.5; b.y = 3.5; b.trail = [[2.5, 3.5]]
  c.x = 12.5; c.y = 6.5

  // 1) Crab `a` walks into (3, 2) just 4 steps (~0.13 s) before the burst and STANDS THERE -> MUST be hit!
  round.run(1, id => (id === 'a' ? press : nobody))
  a.x = 3.5; a.y = 3.5; a.trail = Array.from({ length: 8 }, () => [3.5, 3.5])
  b.x = 12.5; b.y = 2.5
  round.run(FUSE_STEPS - 5)
  a.x = 3.5; a.y = 2.5 // Steps into marked blast square 4 steps before pop and stays there!
  round.run(5 + SPLASH_CONFIRM_STEPS + 2)
  assert.equal(a.ghost, true, 'walking in <=0.26s before burst and standing in the milk must hit')

  // 2) Crab `b` is in the blast at burst, then leaves within the grace window (~267 ms) -> FORGIVEN!
  b.x = 2.5; b.y = 2.5; b.trail = Array.from({ length: 9 }, () => [2.5, 2.5])
  round.run(1, id => (id === 'b' ? press : nobody))
  round.run(FUSE_STEPS - 1)
  // Still in (3, 2) on burst tick, then steps out to (3, 3) during grace window!
  b.x = 3.5; b.y = 2.5
  round.run(1) // Burst!
  b.x = 3.5; b.y = 3.5 // Left before SPLASH_CONFIRM_STEPS grace ends!
  round.run(SPLASH_CONFIRM_STEPS + 2)
  assert.equal(b.ghost, false, 'leaving the blast within the grace window stays forgiven')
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

test('the strength goes on in the next game of somebody alone, and starts no lower than 0.2', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  for (let n = 0; n < 3; n++) {
    endRound(t, [1_000_000, 500, 400, 300])
    t.waitForDeadline()
  }
  t.again()
  assert.equal(t.state().against.strength, 0.71)
  t.waitForDeadline()
  for (let n = 0; n < 3; n++) {
    endRound(t, [300, 1_000_000, 500, 400])
    t.waitForDeadline()
  }
  t.again()
  assert.equal(t.state().against.strength, 0.35)
  t.waitForDeadline()
  for (let n = 0; n < 2; n++) {
    endRound(t, [300, 1_000_000, 500, 400])
    t.waitForDeadline()
  }
  assert.equal(t.state().against.strength, 0.11, 'in the middle of a game it does go lower')
  while (t.view().stage !== 'results') t.skip()
  t.again()
  assert.equal(t.state().against.strength, 0.2, 'somebody who lost starts the next one against weaker ones')
})
