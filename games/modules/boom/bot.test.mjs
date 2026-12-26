// How made-up people play Coconut Boom, for games/try and rules.test.mjs. No tests in here.

const COLS = 15
const ROWS = 9
const CELLS = COLS * ROWS
const CELL_PX = 42
const BOARD_X = 165
const BOARD_Y = 81
const TILE_OPEN = 0
const TILE_ROCK = 1
const TILE_CASTLE = 2
const TILE_TIDE = 3
const FLAG_GHOST = 1
const FLAG_READY_THROW = 32
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]

const cellOf = (c, r) => r * COLS + c
const inBounds = (c, r) => c >= 0 && c < COLS && r >= 0 && r < ROWS

function tilesFrom(scene, frame) {
  const tiles = new Uint8Array(CELLS)
  if (scene?.tiles) {
    for (let i = 0; i < CELLS; i++) tiles[i] = Number(scene.tiles[i])
  } else {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (c % 2 === 1 && r % 2 === 1) tiles[cellOf(c, r)] = TILE_ROCK
      }
    }
  }
  const tideRing = frame?.[0]?.[2] ?? -1
  if (tideRing >= 0) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const ring = Math.min(c, COLS - 1 - c, r, ROWS - 1 - r)
        if (ring <= tideRing) tiles[cellOf(c, r)] = TILE_TIDE
      }
    }
  }
  return tiles
}

function blastCells(tiles, c, r, range) {
  const out = [[c, r]]
  for (const [dx, dy] of DIRS) {
    for (let k = 1; k <= range; k++) {
      const nc = c + dx * k
      const nr = r + dy * k
      if (!inBounds(nc, nr)) break
      const t = tiles[cellOf(nc, nr)]
      if (t === TILE_ROCK || t === TILE_TIDE) break
      out.push([nc, nr])
      if (t === TILE_CASTLE) break
    }
  }
  return out
}

function dangerMap(tiles, bombs, tideWarnRing, splashes = []) {
  const danger = new Uint8Array(CELLS)
  for (const sp of splashes) {
    for (const [c, r] of sp.cells) danger[cellOf(c, r)] = 1
  }
  if (tideWarnRing >= 0) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (Math.min(c, COLS - 1 - c, r, ROWS - 1 - r) <= tideWarnRing) danger[cellOf(c, r)] = 1
      }
    }
  }
  for (let i = 0; i < bombs.length; i += 4) {
    const cell = bombs[i]
    const range = bombs[i + 2]
    for (const [c, r] of blastCells(tiles, cell % COLS, Math.floor(cell / COLS), range)) {
      danger[cellOf(c, r)] = 1
    }
  }
  return danger
}

function nearestSafe(tiles, danger, bombSet, startC, startR, maxDist = 5) {
  const start = cellOf(startC, startR)
  const seen = new Uint8Array(CELLS)
  const parent = new Int16Array(CELLS).fill(-1)
  const dist = new Uint8Array(CELLS)
  const queue = [start]
  seen[start] = 1
  let head = 0
  let found = -1
  while (head < queue.length) {
    const cur = queue[head++]
    if (danger[cur] === 0 && !bombSet.has(cur)) { found = cur; break }
    if (dist[cur] >= maxDist) continue
    const cc = cur % COLS
    const cr = Math.floor(cur / COLS)
    for (const [dx, dy] of DIRS) {
      const nc = cc + dx
      const nr = cr + dy
      if (!inBounds(nc, nr)) continue
      const next = cellOf(nc, nr)
      if (seen[next] || tiles[next] !== TILE_OPEN || bombSet.has(next)) continue
      seen[next] = 1
      parent[next] = cur
      dist[next] = dist[cur] + 1
      queue.push(next)
    }
  }
  if (found === -1 || found === start) return -1
  let stepCell = found
  while (parent[stepCell] !== start && parent[stepCell] !== -1) stepCell = parent[stepCell]
  return stepCell
}

function safeStepToward(tiles, danger, bombSet, startC, startR, goalSet) {
  const start = cellOf(startC, startR)
  const seen = new Uint8Array(CELLS)
  const parent = new Int16Array(CELLS).fill(-1)
  const dist = new Uint8Array(CELLS)
  const queue = [start]
  seen[start] = 1
  let head = 0
  let found = -1
  while (head < queue.length) {
    const cur = queue[head++]
    if (cur !== start && goalSet.has(cur)) { found = cur; break }
    if (dist[cur] >= 8) continue
    const cc = cur % COLS
    const cr = Math.floor(cur / COLS)
    for (const [dx, dy] of DIRS) {
      const nc = cc + dx
      const nr = cr + dy
      if (!inBounds(nc, nr)) continue
      const next = cellOf(nc, nr)
      if (seen[next] || tiles[next] !== TILE_OPEN || bombSet.has(next) || danger[next]) continue
      seen[next] = 1
      parent[next] = cur
      dist[next] = dist[cur] + 1
      queue.push(next)
    }
  }
  if (found === -1) return -1
  let stepCell = found
  while (parent[stepCell] !== start && parent[stepCell] !== -1) stepCell = parent[stepCell]
  return stepCell
}

export default {
  length: [50, 260],
  button: '.boom-drop',
  secrets: () => [],
  points: state => (state?.step === 'count' ? state.result?.points ?? {} : null),

  steer({ frame, scene, state, id, me }) {
    if (!frame || !state?.crabs) return null
    const i = state.crabs.findIndex(crab => crab.id === id)
    if (i === -1) return null
    me.turns = (me.turns ?? 0) + 1
    const [clock, crabs, bombs, pickups, newSplashes, broken] = frame
    const phase = clock[0]

    // Track active milk splashes briefly so bots don't sprint straight into a fresh splash.
    me.splashes ??= []
    if (newSplashes && newSplashes.length > 0 && me.lastSplashRef !== newSplashes) {
      me.lastSplashRef = newSplashes
      for (let s = 0; s < newSplashes.length; s += 6) {
        const sc = newSplashes[s] % COLS
        const sr = Math.floor(newSplashes[s] / COLS)
        const cells = [[sc, sr]]
        const arms = [newSplashes[s + 1], newSplashes[s + 2], newSplashes[s + 3], newSplashes[s + 4]]
        for (let d = 0; d < 4; d++) {
          for (let k = 1; k <= arms[d]; k++) cells.push([sc + DIRS[d][0] * k, sr + DIRS[d][1] * k])
        }
        me.splashes.push({ until: me.turns + 14, cells })
      }
    }
    me.splashes = me.splashes.filter(sp => sp.until > me.turns)

    // Track current tile map across frames.
    if (scene?.tiles && me.sceneTiles !== scene.tiles) {
      me.sceneTiles = scene.tiles
      me.tiles = tilesFrom(scene, frame)
    } else if (!me.tiles) {
      me.tiles = tilesFrom(scene, frame)
    }
    if (broken) for (const cell of broken) if (me.tiles[cell] === TILE_CASTLE) me.tiles[cell] = TILE_OPEN
    const tideRing = clock[2]
    if (tideRing >= 0 && me.tideRing !== tideRing) {
      me.tideRing = tideRing
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          if (Math.min(c, COLS - 1 - c, r, ROWS - 1 - r) <= tideRing) me.tiles[cellOf(c, r)] = TILE_TIDE
        }
      }
    }

    const px = crabs[i * 4]
    const py = crabs[i * 4 + 1]
    const flags = crabs[i * 4 + 3]
    const gx = (px - BOARD_X) / CELL_PX
    const gy = (py - BOARD_Y) / CELL_PX
    const cx0 = Math.max(0, Math.min(COLS - 1, Math.floor(gx)))
    const cy0 = Math.max(0, Math.min(ROWS - 1, Math.floor(gy)))
    const cellChanged = me.lastCell !== cellOf(cx0, cy0)
    me.lastCell = cellOf(cx0, cy0)

    const every = { good: 3, normal: 5, slow: 8, little: 8 }[me.typeName] ?? 5
    if (me.thumb && !cellChanged && me.turns % every !== 0) return { ...me.thumb, down: false }
    const shake = { good: 0.08, normal: 0.28, slow: 0.48, little: 0.65 }[me.typeName] ?? 0.28
    const aim = (dx, dy, down = false) => {
      if (Math.hypot(dx, dy) < 0.05) { me.thumb = { x: 0, y: 0 }; return { x: 0, y: 0, down } }
      const turn = Math.atan2(dy, dx) + (me.pick(1000) / 1000 - 0.5) * shake * 2
      me.thumb = { x: Math.cos(turn) * 0.9, y: Math.sin(turn) * 0.9 }
      return { ...me.thumb, down }
    }

    if (phase === 0) return aim(7.5 - gx, 4.5 - gy, me.chance(0.05))
    if (phase === 2) return null

    // Ghost on the rim: glide toward an active player and throw!
    if (flags & FLAG_GHOST) {
      const ready = (flags & FLAG_READY_THROW) !== 0
      const targets = []
      for (let k = 0; k < crabs.length / 4; k++) {
        if (k !== i && !(crabs[k * 4 + 3] & FLAG_GHOST)) {
          targets.push([(crabs[k * 4] - BOARD_X) / CELL_PX, (crabs[k * 4 + 1] - BOARD_Y) / CELL_PX])
        }
      }
      if (targets.length === 0) return aim(1, 0, false)
      // Good players target the closest live crab on the rim; slower players pick loosely.
      targets.sort((a, b) => Math.hypot(a[0] - gx, a[1] - gy) - Math.hypot(b[0] - gx, b[1] - gy))
      const [tx, ty] = me.typeName === 'good' ? targets[0] : targets[me.pick(targets.length)]
      const onHoriz = gy < 0 || gy > ROWS
      const dx = onHoriz ? tx - gx : 0
      const dy = onHoriz ? 0 : ty - gy
      const lined = onHoriz ? Math.abs(tx - gx) < 0.9 : Math.abs(ty - gy) < 0.9
      const wild = { good: 0.05, normal: 0.2, slow: 0.35, little: 0.4 }[me.typeName] ?? 0.2
      return aim(dx || 1, dy, ready && (lined || me.chance(wild)))
    }

    const cx = Math.max(0, Math.min(COLS - 1, Math.floor(gx)))
    const cy = Math.max(0, Math.min(ROWS - 1, Math.floor(gy)))
    const myCell = cellOf(cx, cy)
    const danger = dangerMap(me.tiles, bombs, clock[3], me.splashes)
    const bombSet = new Set()
    for (let b = 0; b < bombs.length; b += 4) bombSet.add(bombs[b])

    // Remember a coconut we just dropped until it shows up in the next frame (even under 300 ms delay).
    if (me.ownDrop && me.turns - me.ownDrop.at <= 14) {
      for (const [bc, br] of blastCells(me.tiles, me.ownDrop.c, me.ownDrop.r, 5)) danger[cellOf(bc, br)] = 1
      bombSet.add(cellOf(me.ownDrop.c, me.ownDrop.r))
    } else {
      me.ownDrop = null
    }

    // Escape danger! Real players notice a bomb they just dropped or is about to pop.
    const fleeProb = { good: 1, normal: 0.92, slow: 0.65, little: 0.65 }[me.typeName] ?? 0.92
    if (danger[myCell] && me.chance(fleeProb)) {
      let next = nearestSafe(me.tiles, danger, bombSet, cx, cy, 5)
      // If boxed into a 1-cell pocket behind our own freshly dropped coconut, step back through it during the 0.6 s grace window.
      if (next === -1) {
        const mySlot = state.crabs[i]?.slot
        const solidBombs = new Set()
        for (let b = 0; b < bombs.length; b += 4) {
          const isOwnFresh = (bombs[b + 3] & 7) === mySlot && bombs[b + 1] >= 52
          if (!isOwnFresh) solidBombs.add(bombs[b])
        }
        next = nearestSafe(me.tiles, danger, solidBombs, cx, cy, 5)
      }
      if (next !== -1) return aim((next % COLS) + 0.5 - gx, Math.floor(next / COLS) + 0.5 - gy, false)
      if (clock[3] >= 0) return aim(7.5 - gx, 4.5 - gy, false)
    }

    // Look for a safe move or bomb opportunity.
    const openDirs = DIRS.filter(([dx, dy]) => {
      const nc = cx + dx
      const nr = cy + dy
      return inBounds(nc, nr) && me.tiles[cellOf(nc, nr)] === TILE_OPEN && !bombSet.has(cellOf(nc, nr)) && !danger[cellOf(nc, nr)]
    })

    // Check if dropping here hits a castle or rival AND we have a crisp short escape.
    const blast = blastCells(me.tiles, cx, cy, 2)
    const wideBlast = blastCells(me.tiles, cx, cy, 5)
    const hitsCastle = blast.some(([bc, br]) => me.tiles[cellOf(bc, br)] === TILE_CASTLE)
    let hitsRival = false
    for (let k = 0; k < crabs.length / 4; k++) {
      if (k === i || (crabs[k * 4 + 3] & FLAG_GHOST)) continue
      const rc = Math.floor((crabs[k * 4] - BOARD_X) / CELL_PX)
      const rr = Math.floor((crabs[k * 4 + 1] - BOARD_Y) / CELL_PX)
      if (blast.some(([bc, br]) => bc === rc && br === rr)) hitsRival = true
    }
    const maxEsc = me.typeName === 'good' ? 3 : 4
    if (!danger[myCell] && !me.ownDrop && (hitsRival || hitsCastle) && !bombSet.has(myCell) && openDirs.length > 0 &&
        Math.abs(gx - (cx + 0.5)) < 0.25 && Math.abs(gy - (cy + 0.5)) < 0.25) {
      const hypo = Uint8Array.from(danger)
      for (const [bc, br] of wideBlast) hypo[cellOf(bc, br)] = 1
      const hypoBombs = new Set([...bombSet, myCell])
      const esc = nearestSafe(me.tiles, hypo, hypoBombs, cx, cy, maxEsc)
      const dropRate = { good: 0.55, normal: 0.34, slow: 0.22, little: 0.2 }[me.typeName] ?? 0.34
      if (esc !== -1 && me.chance(hitsRival ? Math.min(0.95, dropRate + 0.35) : dropRate)) {
        me.ownDrop = { c: cx, r: cy, at: me.turns }
        return aim((esc % COLS) + 0.5 - gx, Math.floor(esc / COLS) + 0.5 - gy, true)
      }
    }

    // Walk safely via BFS toward a pickup, center (during tide), or rival/castle.
    const safeDirs = openDirs.filter(([dx, dy]) => {
      const bc = cx + dx * 2
      const br = cy + dy * 2
      return !(inBounds(bc, br) && me.tiles[cellOf(bc, br)] === TILE_OPEN && danger[cellOf(bc, br)])
    })
    const pickupChance = { good: 0.95, normal: 0.68, slow: 0.35, little: 0.4 }[me.typeName] ?? 0.65
    if (pickups.length > 0 && me.chance(pickupChance)) {
      const goals = new Set()
      for (let p = 0; p < pickups.length; p += 2) if (!danger[pickups[p]]) goals.add(pickups[p])
      const stepCell = safeStepToward(me.tiles, danger, bombSet, cx, cy, goals)
      if (stepCell !== -1) return aim((stepCell % COLS) + 0.5 - gx, Math.floor(stepCell / COLS) + 0.5 - gy, false)
    }
    if (clock[1] <= 32) {
      const wantRing = Math.min(4, Math.max(2, clock[2] + 2))
      const curRing = Math.min(cx, COLS - 1 - cx, cy, ROWS - 1 - cy)
      if (curRing < wantRing) {
        const innerGoals = new Set()
        for (let r = 0; r < ROWS; r++) {
          for (let c = 0; c < COLS; c++) {
            const idx = cellOf(c, r)
            if (Math.min(c, COLS - 1 - c, r, ROWS - 1 - r) >= wantRing && me.tiles[idx] === TILE_OPEN && !danger[idx]) innerGoals.add(idx)
          }
        }
        const inward = safeStepToward(me.tiles, danger, bombSet, cx, cy, innerGoals)
        if (inward !== -1) return aim((inward % COLS) + 0.5 - gx, Math.floor(inward / COLS) + 0.5 - gy, false)
      }
    }
    // Good players actively navigate via BFS to safe attack cells near rivals or sandcastles (keeping an exit open).
    if (me.typeName === 'good') {
      const attackGoals = new Set()
      for (let k = 0; k < crabs.length / 4; k++) {
        if (k === i || (crabs[k * 4 + 3] & FLAG_GHOST)) continue
        const rc = Math.floor((crabs[k * 4] - BOARD_X) / CELL_PX)
        const rr = Math.floor((crabs[k * 4 + 1] - BOARD_Y) / CELL_PX)
        for (const [dx, dy] of DIRS) {
          for (let d = 1; d <= 2; d++) {
            const tc = rc + dx * d
            const tr = rr + dy * d
            if (!inBounds(tc, tr)) break
            const tidx = cellOf(tc, tr)
            if (me.tiles[tidx] !== TILE_OPEN) break
            if (!danger[tidx] && !bombSet.has(tidx)) attackGoals.add(tidx)
          }
        }
      }
      if (attackGoals.size > 0) {
        const hunt = safeStepToward(me.tiles, danger, bombSet, cx, cy, attackGoals)
        if (hunt !== -1) return aim((hunt % COLS) + 0.5 - gx, Math.floor(hunt / COLS) + 0.5 - gy, false)
      }
    }
    if (safeDirs.length > 0) {
      if (me.typeName === 'good' || (me.typeName === 'normal' && me.chance(0.65))) {
        let best = safeDirs[0]
        let bestScore = -Infinity
        for (const [dx, dy] of safeDirs) {
          const nc = cx + dx
          const nr = cy + dy
          let s = me.pick(100) / 100
          // Prefer open intersections with >= 2 exits so we don't walk into dead ends.
          let exits = 0
          for (const [adx, ady] of DIRS) {
            if (inBounds(nc + adx, nr + ady)) {
              const t = me.tiles[cellOf(nc + adx, nr + ady)]
              if (t === TILE_OPEN && !danger[cellOf(nc + adx, nr + ady)]) exits++
              else if (t === TILE_CASTLE) s += 2
            }
          }
          s += exits * (me.typeName === 'good' ? 1.5 : 0.6)
          for (let k = 0; k < crabs.length / 4; k++) {
            if (k === i || (crabs[k * 4 + 3] & FLAG_GHOST)) continue
            const rc = Math.floor((crabs[k * 4] - BOARD_X) / CELL_PX)
            const rr = Math.floor((crabs[k * 4 + 1] - BOARD_Y) / CELL_PX)
            const dist = Math.abs(rc - nc) + Math.abs(rr - nr)
            s += Math.max(0, 8 - dist) * 0.45
          }
          if (s > bestScore) { bestScore = s; best = [dx, dy] }
        }
        return aim(best[0], best[1], false)
      }
      const [dx, dy] = safeDirs[me.pick(safeDirs.length)]
      return aim(dx, dy, false)
    }
    return aim(0, 0, false)
  },
}

export function person(random, typeName = 'normal') {
  const chance = share => random() < share
  return {
    typeName,
    chance,
    pick: n => Math.floor(random() * n),
    knows: () => chance({ good: 0.96, normal: 0.78, slow: 0.55, little: 0.45 }[typeName] ?? 0.78),
  }
}
