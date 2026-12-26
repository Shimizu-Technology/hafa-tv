import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, MAX_FRAME_GAP_STEPS, MAX_SCENE_BYTES, STEP_MS, createSlots } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import { makePerson } from '../../try/bots.mjs'
import bot from './bot.test.mjs'
import {
  COYOTE_STEPS, EVENTS, GRACE_STEPS, GROUND_Y, HAZARDS, RUN_STEPS, STEPS, TURTLE_Y, WAIT_STEPS,
  advance, buildCourse, canClearCourse, computerPlayers, finished, frame, over, scene, screenPicture,
  speedAt, start, step, thinkBot, waveX, world,
} from './rules.mjs'

const GAMES = Number(process.env.REEF_GAMES ?? 40)
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

const idle = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const tap = (hold = true) => ({ x: 0, y: 0, held: true, button: hold, pressed: true, away: false })
const holdInput = { x: 0, y: 0, held: true, button: true, pressed: false, away: false }

function openWorld(runners, { speed = 'normal', strength = 0.35, seed = 1, course = null } = {}) {
  const random = mulberry32(seed)
  const w = world({
    step: 'play',
    speed,
    strength,
    runners: runners.map((r, i) => ({ slot: i, little: false, bot: r.id === null, ...r })),
  }, { random })
  if (course) {
    Object.assign(w.course, course)
    for (const r of w.runners) r.collected = new Uint8Array(w.course.shells.length)
  }
  return {
    world: w,
    random,
    run(steps, inputOf = () => idle) {
      for (let i = 0; i < steps; i++) {
        const inputs = {}
        for (const r of w.runners) {
          if (r.id === null) continue
          const inp = inputOf(r.id, i, w)
          if (inp) inputs[r.id] = inp
        }
        step(w, inputs, random)
      }
    },
  }
}

// Helper: make a steer function for playLiveRound/playLiveGame with configurable skill & optional delay (steps).
function makeSteer(skillById, { delaySteps = 0, seed = 1 } = {}) {
  const random = mulberry32(seed)
  const queues = new Map()
  const holdLeft = new Map()
  return (id, tick, round) => {
    const skill = typeof skillById === 'function' ? skillById(id) : (skillById[id] ?? 0.5)
    // Simple reactive jumper when no round access (random rhythm) or exact obstacle sensing when available.
    let down = false
    if (holdLeft.get(id) > 0) {
      holdLeft.set(id, holdLeft.get(id) - 1)
      down = true
    } else if (round) {
      const f = JSON.parse(round.frame(tick).json).f
      const s = JSON.parse(round.scene().json).s
      const [phase, , dist] = f[0]
      if (phase === 1) {
        const idx = 0
        const wx = dist + f[1][idx * 5]
        for (let g = 0; g < s.gaps.length; g += 2) {
          if (s.gaps[g] - wx > -6 && s.gaps[g] - wx < 85 && random() < skill) {
            down = true
            holdLeft.set(id, 3)
          }
        }
      }
    } else {
      // Rhythm jumper for general live tests.
      if (tick > WAIT_STEPS && random() < 0.08 + skill * 0.14) {
        down = true
        holdLeft.set(id, random() < 0.5 ? 2 : 0)
      }
    }
    if (delaySteps > 0) {
      const q = queues.get(id) ?? Array.from({ length: delaySteps }, () => false)
      q.push(down)
      const out = q.shift()
      queues.set(id, q)
      down = out
    }
    return down ? { x: 0, y: 0, down: true } : null
  }
}

// Accurate obstacle-reading thumb for fairness/skill tests directly on a world.
// Never shifts its lead by delaySteps: a delayed phone uses the exact same jump lead as a quick phone.
function smartThumb(w, r, { skill = 0.7, delaySteps = 0, leadSteps = 12, random }) {
  r._q ??= Array.from({ length: delaySteps }, () => ({ pressed: false, button: false }))
  r._hold ??= 0
  r._cool ??= 0
  r._skip ??= -1

  let wantPress = false
  let wantHold = false
  const playing = w.step > WAIT_STEPS && w.ending === null
  if (playing) {
    if (r._cool > 0) r._cool -= 1
    if (r._hold > 0) { r._hold -= 1; wantHold = true }
    const speed = speedAt(w.step + 1, w.speedSpec)
    const wx = w.dist + r.x
    const leadPx = speed * leadSteps
    const missChance = Math.max(0, (1 - skill) * 0.36)
    let threatDist = Infinity
    let threatId = -1
    let needHigh = false

    for (let g = 0; g < w.course.gaps.length; g++) {
      const gap = w.course.gaps[g]
      const d = gap.x - wx
      if (d > -8 && d < threatDist) { threatDist = d; threatId = 1000 + g; needHigh = gap.w > 95 }
    }
    for (let h = 0; h < w.course.hazards.length; h++) {
      const haz = w.course.hazards[h]
      const hx = haz.kind === HAZARDS.wave ? haz.x - Math.max(0, w.dist - (haz.x - 980)) * w.speedSpec.waveRatio : haz.x
      const rel = haz.kind === HAZARDS.wave ? speed * (1 + w.speedSpec.waveRatio) : speed
      const d = (hx - wx) * (speed / rel)
      if (d > -10 && d < threatDist) { threatDist = d; threatId = h; needHigh = haz.kind !== HAZARDS.crab }
    }
    if (r.hearts === 0) {
      if (r.y >= TURTLE_Y - 2 && r._cool === 0) {
        const sh = w.course.shells.find((s, i) => !r.collected[i] && s.x - wx > 15 && s.x - wx < 115)
        if (sh && random() < skill) { wantPress = true; r._hold = 4; r._cool = 12 }
      }
    } else if (threatDist <= leadPx && r._cool === 0 && r._skip !== threatId) {
      if (random() < missChance) {
        r._skip = threatId
      } else if (r.onGround || r.coyote > 0) {
        wantPress = true
        wantHold = needHigh
        r._hold = needHigh ? 10 : 4
        r._cool = 10
      } else if (r.flutterLeft > 0 && r.vy > 0 && threatDist < 70 && random() < skill) {
        wantPress = true
        r._cool = 10
      }
    }
  }
  const next = { x: 0, y: 0, held: wantPress || wantHold, button: wantPress || wantHold, pressed: wantPress, away: false }
  if (delaySteps === 0) return next
  r._q.push(next)
  return r._q.shift()
}

test('computerPlayers follows the shared design-11 rule', () => {
  assert.equal(computerPlayers({ people: 1, rivals: 'alone', free: 7 }), 3)
  assert.equal(computerPlayers({ people: 2, rivals: 'alone', free: 6 }), 0)
  assert.equal(computerPlayers({ people: 2, rivals: 'friends', free: 6 }), 2)
  assert.equal(computerPlayers({ people: 4, rivals: 'friends', free: 4 }), 0)
  assert.equal(computerPlayers({ people: 1, rivals: 'alone', free: 2 }), 2)
})

test('every seeded course can be run through cleanly across all starting lanes with the jump physics as they are', () => {
  for (const speed of ['normal', 'gentle']) {
    for (let seed = 1; seed <= 120; seed++) {
      const startX = [96, 240, 476][seed % 3]
      const result = canClearCourse(speed, mulberry32(seed * 97 + (speed === 'gentle' ? 1 : 0)), startX)
      assert.equal(result.ok, true, `${speed} seed ${seed} (x=${startX}) failed at step ${result.step} dist ${result.dist}`)
    }
  }
})

test('eight runners spread across half the screen width and three depth lanes', () => {
  const round = openWorld(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })), { seed: 7 })
  const xs = round.world.runners.map(r => r.baseX)
  const lanes = scene(round.world).lanes
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 350, `spread too narrow: ${xs}`)
  assert.deepEqual([...new Set(lanes)].sort(), [0, 1, 2], 'uses all three depth lanes')
})

test('first 5 seconds are easy: welcoming shells and only one gentle obstacle', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const course = buildCourse('normal', mulberry32(seed))
    const fiveSecDist = 5.6 * 150 + 250
    const earlyHazards = course.hazards.filter(h => h.x < fiveSecDist)
    const earlyGaps = course.gaps.filter(g => g.x < fiveSecDist)
    assert.ok(earlyHazards.length <= 1, `seed ${seed}: ${earlyHazards.length} early hazards`)
    assert.equal(earlyGaps.length, 0, `seed ${seed}: no gaps in first 5 s`)
    assert.ok(course.shells.filter(s => s.x < fiveSecDist).length >= 3, 'welcoming shells early')
  }
})

test('one button: tap jumps, hold jumps higher, second tap in air flutters', () => {
  const flat = { gaps: [], hazards: [], jellies: [], shells: [] }

  // Short tap
  const shortRun = openWorld([{ id: 'a' }], { course: flat })
  shortRun.run(WAIT_STEPS)
  let shortMinY = GROUND_Y
  shortRun.run(45, (_, i) => {
    shortMinY = Math.min(shortMinY, shortRun.world.runners[0].y)
    return i === 0 ? tap(false) : idle
  })

  // Held jump
  const highRun = openWorld([{ id: 'a' }], { course: flat })
  highRun.run(WAIT_STEPS)
  let highMinY = GROUND_Y
  highRun.run(55, (_, i) => {
    highMinY = Math.min(highMinY, highRun.world.runners[0].y)
    return i === 0 ? tap(true) : i < 12 ? holdInput : idle
  })

  // Tap + air flutter
  const flutterRun = openWorld([{ id: 'a' }], { course: flat })
  flutterRun.run(WAIT_STEPS)
  let flutterMinY = GROUND_Y
  let flutterEvents = 0
  flutterRun.run(65, (_, i, w) => {
    flutterMinY = Math.min(flutterMinY, w.runners[0].y)
    if (w.events.some(([st, kind]) => st === w.step && kind === EVENTS.flutter)) flutterEvents += 1
    if (i === 0) return tap(true)
    if (i < 12) return holdInput
    if (i === 15) return tap(true) // second tap in air right at apex!
    if (i === 16) return holdInput
    if (i === 24) return tap(false) // third tap in air: should NOT flutter twice!
    return idle
  })

  assert.ok(shortMinY < GROUND_Y - 35, `tap jumped: ${shortMinY}`)
  assert.ok(highMinY < shortMinY - 40, `hold jumped higher: hold ${highMinY} vs tap ${shortMinY}`)
  assert.ok(flutterMinY < highMinY - 5, `flutter went even higher: flutter ${flutterMinY} vs hold ${highMinY}`)
  assert.equal(flutterEvents, 1, 'only one flutter per airtime')
})

test('bouncing jellyfish throws runner high and resets flutter', () => {
  const round = openWorld([{ id: 'a' }], {
    course: { gaps: [], hazards: [], jellies: [{ x: 380, y: GROUND_Y - 58 }], shells: [{ x: 470, y: 215 }] },
  })
  round.run(WAIT_STEPS)
  const r = round.world.runners[0]
  r.x = 240
  let minY = GROUND_Y
  let bounced = false
  round.run(80, (_, i, w) => {
    minY = Math.min(minY, r.y)
    if (w.events.some(([st, kind]) => st === w.step && kind === EVENTS.jelly)) bounced = true
    return i === 18 ? tap(false) : idle // small hop into the jellyfish
  })
  assert.equal(bounced, true, 'hit jellyfish')
  assert.ok(minY < 245, `bounced high: ${minY}`)
  assert.equal(r.flutterLeft, 1, 'flutter reset after jellyfish')
})

test('three tumbles shift runner back and then put them on a turtle that still collects shells', () => {
  const round = openWorld([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {
    course: {
      gaps: [],
      hazards: [
        { kind: HAZARDS.crab, x: 420 },
        { kind: HAZARDS.wood, x: 860 },
        { kind: HAZARDS.crab, x: 1320 },
      ],
      jellies: [],
      shells: [
        { x: 1650, y: TURTLE_Y - 24 },
        { x: 1740, y: TURTLE_Y - 24 },
        { x: 1830, y: TURTLE_Y - 70 },
      ],
    },
  })
  round.run(WAIT_STEPS)
  const [a, b, c] = round.world.runners
  a.x = a.baseX = 260
  b.x = b.baseX = 260
  c.x = c.baseX = 280
  const startX = a.x

  // Runner 'a' never jumps -> takes 3 hits; 'b' and 'c' jump cleanly so the run continues while 'a' rides the turtle!
  let turtleEvent = false
  round.run(360, (id, i, w) => {
    if (w.events.some(([st, kind, who]) => st === w.step && kind === EVENTS.turtle && who === 0)) turtleEvent = true
    if (id === 'b') return smartThumb(w, b, { skill: 1, random: round.random })
    if (id === 'c') return smartThumb(w, c, { skill: 1, random: round.random })
    // Once on turtle, 'a' taps when near the high shell!
    const wx = w.dist + a.x
    if (a.hearts === 0 && Math.abs(wx - 1780) < 12) return tap(true)
    return idle
  })

  assert.equal(a.hearts, 0)
  assert.equal(a.tumbles, 3)
  assert.equal(turtleEvent, true)
  assert.ok(a.x < startX - 80, `turtle rides at back: ${a.x} vs ${startX}`)
  assert.ok(a.shells >= 1, `turtle rider still collects shells: ${a.shells}`)
})

test('100 ms edge forgiveness rescues a late tap at a crab and off a gap ledge', () => {
  // 1) Late tap after stepping into crab hitbox (within 3 steps = 100 ms)
  const crabRun = openWorld([{ id: 'a' }], {
    course: { gaps: [], hazards: [{ kind: HAZARDS.crab, x: 350 }], jellies: [], shells: [] },
  })
  crabRun.run(WAIT_STEPS)
  const r1 = crabRun.world.runners[0]
  r1.x = 240
  let graceSeen = false
  crabRun.run(50, (_, _i, w) => {
    if (r1.grace > 0 && !graceSeen) {
      graceSeen = true
      return tap(true) // Tap arrives 1 step AFTER touching the crab!
    }
    return idle
  })
  assert.equal(graceSeen, true, 'entered 100 ms grace window')
  assert.equal(r1.tumbles, 0, 'late tap rescued cleanly with 0 tumbles')

  // 2) Coyote jump 2 steps after stepping off a gap edge
  const gapRun = openWorld([{ id: 'a' }], {
    course: { gaps: [{ x: 320, w: 95 }], hazards: [], jellies: [], shells: [] },
  })
  gapRun.run(WAIT_STEPS)
  const r2 = gapRun.world.runners[0]
  r2.x = 240
  let jumpedInCoyote = false
  gapRun.run(60, () => {
    if (!r2.onGround && r2.coyote > 0 && r2.coyote < COYOTE_STEPS && !jumpedInCoyote) {
      jumpedInCoyote = true
      return tap(true)
    }
    return jumpedInCoyote && r2.vy < 0 ? holdInput : idle
  })
  assert.equal(jumpedInCoyote, true, 'jumped during coyote window')
  assert.equal(r2.tumbles, 0, 'cleared gap from coyote time')
  assert.equal(GRACE_STEPS, 3, '100 ms at 30 Hz')
})

test('little player gets longer reaction grace and gap assist, and is never marked on TV', async () => {
  const t = await table({ players: 2, little: ['p2'] })
  assert.equal(JSON.stringify(t.tv()).includes('little'), false)

  // Compare late tap arriving 4 steps (133 ms) after touching hazard: normal tumbles, little rescues!
  const testGrace = little => {
    const round = openWorld([{ id: 'a', little }], {
      course: { gaps: [], hazards: [{ kind: HAZARDS.crab, x: 350 }], jellies: [], shells: [] },
    })
    round.run(WAIT_STEPS)
    const r = round.world.runners[0]
    r.x = 240
    let waited = 0
    round.run(50, () => {
      if (r.grace > 0) {
        waited += 1
        if (waited === 4) return tap(true)
      }
      return idle
    })
    return r.tumbles
  }
  assert.equal(testGrace(false), 1, 'normal player misses after 100 ms')
  assert.equal(testGrace(true), 0, 'little player rescued at 133 ms')
})

test('alone starts with 3 computer players, adaptive strength adjusts, and ends with clear score line', async () => {
  const t = await table({ players: 1, options: { runs: 'five', rivals: 'alone', speed: 'normal' } })
  assert.equal(t.tv().step, 'ready')
  assert.equal(t.tv().runners.length, 4)
  assert.equal(t.tv().runners.filter(r => r.bot).length, 3)
  assert.equal(t.room.getState().game.state.against.strength, 0.35)

  // Play all 5 runs: force outcomes so human wins 3 and computer wins 2!
  t.waitForDeadline() // ready -> run 1
  const scripts = [
    // human wins (3 hearts, 5 shells) vs bots (turtle)
    [{ hearts: 3, shells: 5, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 2, survivedSteps: 400, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 300, gone: false, everActive: true },
      { hearts: 0, shells: 0, survivedSteps: 200, gone: false, everActive: true }],
    // computer wins
    [{ hearts: 0, shells: 2, survivedSteps: 300, gone: false, everActive: true },
      { hearts: 3, shells: 4, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 2, shells: 3, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true }],
    // human wins
    [{ hearts: 3, shells: 6, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 1, shells: 2, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 2, survivedSteps: 500, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 300, gone: false, everActive: true }],
    // computer wins
    [{ hearts: 0, shells: 3, survivedSteps: 450, gone: false, everActive: true },
      { hearts: 2, shells: 5, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 150, gone: false, everActive: true }],
    // human wins (last run double!)
    [{ hearts: 3, shells: 4, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 2, survivedSteps: 500, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 400, gone: false, everActive: true },
      { hearts: 0, shells: 0, survivedSteps: 200, gone: false, everActive: true }],
  ]
  for (let i = 0; i < 5; i++) {
    const res = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome: { runners: scripts[i] } }, t.room.getState().lastNow)
    assert.ok(res.ok)
    assert.equal(t.tv().step, 'count')
    // Computer players never get room scores.
    assert.deepEqual(Object.keys(t.scores()), ['p1'])
    t.waitForDeadline()
  }
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment.text, 'You beat the computer 3 to 2.')
  assert.equal(t.view().standings.length, 1)
  assert.equal(t.view().standings[0].place, 1, 'gets 1st place when beating the computer')

  // And when the computer wins more runs, solo standings place is null so results do not say "You won!"
  const lost = await table({ players: 1, options: { runs: 'three', rivals: 'alone', speed: 'normal' } })
  lost.waitForDeadline()
  for (let i = 0; i < 3; i++) {
    const botWin = [
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true },
      { hearts: 3, shells: 5, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 2, shells: 3, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 300, gone: false, everActive: true },
    ]
    assert.ok(lost.room.dispatch({ type: 'world', stage: lost.room.getState().stageNumber, outcome: { runners: botWin } }, lost.room.getState().lastNow).ok)
    lost.waitForDeadline()
  }
  assert.equal(lost.view().moment.text, 'The computer won 3 to 0.')
  assert.equal(lost.view().standings[0].place, null)
})

test('computer players see only what is on screen a quarter second late, never off-screen secrets', () => {
  const r1 = openWorld([{ id: 'p1' }, { id: null }], {
    course: { gaps: [], hazards: [{ kind: HAZARDS.crab, x: 420 }, { kind: HAZARDS.wood, x: 2400 }], jellies: [], shells: [] },
  })
  const r2 = openWorld([{ id: 'p1' }, { id: null }], {
    course: { gaps: [{ x: 2200, w: 120 }], hazards: [{ kind: HAZARDS.crab, x: 420 }, { kind: HAZARDS.wave, x: 2500 }], jellies: [], shells: [] },
  })
  r1.run(WAIT_STEPS + 20)
  r2.run(WAIT_STEPS + 20)
  const pic1 = screenPicture(r1.world)
  const pic2 = screenPicture(r2.world)
  assert.deepEqual(pic1, pic2, 'off-screen obstacles are not in the visible screen picture')
  const a1 = thinkBot(pic1, 1, { botCooldown: 0, botHoldLeft: 0, botSkipId: -1 }, 0.5, mulberry32(9))
  const a2 = thinkBot(pic2, 1, { botCooldown: 0, botHoldLeft: 0, botSkipId: -1 }, 0.5, mulberry32(9))
  assert.deepEqual(a1, a2, 'same decision regardless of off-screen course data')
})

test('little player starts computer strength at 0.15 and caps at 0.5', async () => {
  const t = await table({ players: 1, little: ['p1'], options: { runs: 'five', rivals: 'alone', speed: 'normal' } })
  assert.equal(t.room.getState().game.state.against.strength, 0.15)
  t.waitForDeadline()
  for (let i = 0; i < 5; i++) {
    const win = [
      { hearts: 3, shells: 6, survivedSteps: RUN_STEPS, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 200, gone: false, everActive: true },
    ]
    assert.ok(t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome: { runners: win } }, t.room.getState().lastNow).ok)
    assert.ok(t.room.getState().game.state.against.strength <= 0.5, `capped at 0.5, got ${t.room.getState().game.state.against.strength}`)
    t.waitForDeadline()
  }
})

test('rivals setting: second person removes computers when alone, keeps up to 4 when Always', async () => {
  const alone = await table({ players: 2, options: { rivals: 'alone' } })
  assert.equal(alone.tv().runners.length, 2)
  assert.equal(alone.tv().runners.every(r => !r.bot), true)

  const friends = await table({ players: 2, options: { rivals: 'friends' } })
  assert.equal(friends.tv().runners.length, 4)
  assert.equal(friends.tv().runners.filter(r => r.bot).length, 2)

  // Someone joins during ready while 1 player is alone -> computers vanish at once!
  const one = await table({ players: 1, options: { rivals: 'alone' } })
  assert.equal(one.tv().runners.length, 4)
  one.join()
  assert.equal(one.tv().runners.length, 2)
  assert.equal(one.tv().runners.every(r => !r.bot), true)
})

test('computer players adapt to weak, middling, and strong made-up thumbs (fairness & 250ms reaction)', () => {
  const measure = (skill, rounds = 60, little = false) => {
    let strength = little ? 0.15 : 0.35
    const maxS = little ? 0.5 : 1
    let humanWins = 0
    let strengthSum = 0
    for (let r = 0; r < rounds; r++) {
      strengthSum += strength
      const round = openWorld(
        [{ id: 'p1', little }, { id: null }, { id: null }, { id: null }],
        { speed: 'normal', strength, seed: 1000 + r * 37 },
      )
      while (over(round.world) === null) {
        const inp = smartThumb(round.world, round.world.runners[0], { skill, delaySteps: 7, random: round.random })
        step(round.world, { p1: inp }, round.random)
      }
      const out = over(round.world).runners
      const score = e => (e.hearts > 0 ? 10000 + e.hearts * 1000 : e.survivedSteps) + e.shells * 0.01
      const humanWon = score(out[0]) >= Math.max(score(out[1]), score(out[2]), score(out[3]))
      if (humanWon) humanWins += 1
      strength = Math.max(0, Math.min(maxS, strength + (humanWon ? 0.12 : -0.12)))
    }
    return { winRate: humanWins / rounds, avgStrength: strengthSum / rounds }
  }

  const weak = measure(0.35, 60)
  const mid = measure(0.72, 60)
  const strong = measure(0.96, 60)
  const kid = measure(0.55, 60, true)

  assert.ok(strong.winRate >= weak.winRate, `strong ${strong.winRate} >= weak ${weak.winRate}`)
  assert.ok(mid.winRate >= 0.25 && mid.winRate <= 0.85, `middling player wins around half: ${mid.winRate}`)
  assert.ok(kid.winRate >= 0.3, `five-year-old little player can win rounds: ${kid.winRate}`)
  assert.ok(strong.avgStrength > weak.avgStrength + 0.08, `strength adapts: strong ${strong.avgStrength.toFixed(2)} vs weak ${weak.avgStrength.toFixed(2)}`)
})

test('same 400 ms-lead thumb keeps >=80% clean runs at 300 ms delay with zero heart-undo, zero vertical snap, and last-heart window wait', () => {
  const measureDelay = (delaySteps, { lastHeart = false } = {}) => {
    let clean = 0
    let heartRestores = 0
    let maxSnapUp = 0
    for (let seed = 1; seed <= 30; seed++) {
      const runners = lastHeart ? [{ id: 'p1' }, { id: 'p2' }] : [{ id: 'p1' }]
      const round = openWorld(runners, { seed: seed * 131 + 7 })
      if (lastHeart) round.world.runners[0].hearts = 1
      while (over(round.world) === null) {
        const me = round.world.runners[0]
        const prevH = me.hearts
        const prevY = me.y
        const inp = smartThumb(round.world, me, { skill: 1, delaySteps, leadSteps: 12, random: round.random })
        const inputs = { p1: inp }
        if (lastHeart) {
          const p2 = round.world.runners[1]
          p2.hearts = 3
          p2.invuln = 5
          inputs.p2 = holdInput
        }
        step(round.world, inputs, round.random)
        if (me.hearts > prevH) heartRestores += 1
        if (prevY - me.y > maxSnapUp && !me.fromJelly) maxSnapUp = prevY - me.y
      }
      if (round.world.runners[0].tumbles === 0) clean += 1
    }
    return { clean, heartRestores, maxSnapUp }
  }
  const quick = measureDelay(0)
  const slow100 = measureDelay(3)
  const slow200 = measureDelay(6, { lastHeart: true })
  const slow300 = measureDelay(9, { lastHeart: true })
  assert.ok(quick.clean >= 28, `quick phone clean runs ${quick.clean}/30`)
  assert.ok(slow100.clean >= quick.clean * 0.9, `100 ms clean runs ${slow100.clean}/${quick.clean}`)
  assert.ok(slow200.clean >= quick.clean * 0.85, `200 ms last-heart clean runs ${slow200.clean}/${quick.clean}`)
  assert.ok(slow300.clean >= quick.clean * 0.8, `300 ms last-heart clean runs ${slow300.clean}/${quick.clean}`)
  for (const [label, m] of [['0ms', quick], ['100ms', slow100], ['200ms', slow200], ['300ms', slow300]]) {
    assert.equal(m.heartRestores, 0, `${label}: never restore a lost heart`)
    assert.ok(m.maxSnapUp <= 15, `${label}: no upward snap (max single-step rise ${m.maxSnapUp.toFixed(1)} px)`)
  }
})

test('no forgiveness hole before late-run driftwood (every press 0..200 ms before contact clears)', () => {
  for (let lead = 0; lead <= 6; lead++) {
    const round = openWorld([{ id: 'p1' }], { speed: 'normal', seed: 42 })
    const w = round.world
    w.step = WAIT_STEPS + 600
    const sp = speedAt(w.step + 1, w.speedSpec)
    const me = w.runners[0]
    w.course.gaps = []
    w.course.jellies = []
    const contactAt = w.step + 20
    w.course.hazards = [{ kind: HAZARDS.wood, x: w.dist + sp * 20 + me.x - 10 }]
    for (let s = 0; s < 35; s++) {
      const pressNow = (w.step + 1) === (contactAt - lead)
      const holdNow = (w.step + 1) >= (contactAt - lead) && (w.step + 1) < (contactAt - lead + 8)
      step(w, { p1: { x: 0, y: 0, held: holdNow, button: holdNow, pressed: pressNow, away: false } }, round.random)
    }
    assert.equal(me.tumbles, 0, `press ${Math.round(lead * 33.3)} ms before late driftwood should clear cleanly`)
  }
})

test('a locked/away phone does not count away time as surviving or earn place points above active riders', () => {
  const round = openWorld([{ id: 'locked' }, { id: 'rider' }], { seed: 7 })
  // Let both be active briefly during start, then lock p1 for the rest of the run while p2 runs & tumbles onto turtle.
  round.run(WAIT_STEPS + 20, () => idle)
  const activeBeforeLock = round.world.runners[0].activeSteps
  while (over(round.world) === null) {
    step(round.world, {
      locked: { x: 0, y: 0, held: false, button: false, pressed: false, away: true },
      rider: idle,
    }, round.random)
  }
  const out = over(round.world)
  assert.equal(out.runners[0].gone, true)
  assert.equal(out.runners[0].survivedSteps, activeBeforeLock, 'away time never adds to survivedSteps')
  assert.ok(out.runners[1].survivedSteps > out.runners[0].survivedSteps, 'active rider survives longer than away phone')

  const seats = [
    { id: 'locked', name: 'Locked', colorSlot: 0, little: false },
    { id: 'rider', name: 'Rider', colorSlot: 1, little: false },
  ]
  let st = start({ seats, options: { runs: 'five', rivals: 'alone', speed: 'normal' }, now: 0 }).state
  st = advance(st, { seats, now: 6000 }).state
  const counted = advance(st, { seats, now: 30000, outcome: out }).state
  assert.equal(counted.results[0].place, null, 'away phone gets no place')
  assert.equal(counted.results[0].basePoints, out.runners[0].shells, 'away phone gets 0 place points')
  assert.equal(counted.results[1].place, 1, 'active rider ranks 1st above locked phone')
})

test('two quick taps: the second one flutters, however soon it comes', () => {
  const flat = { gaps: [], hazards: [], jellies: [], shells: [] }
  for (let gap = 2; gap <= 12; gap++) {
    const round = openWorld([{ id: 'a' }], { course: flat })
    round.run(WAIT_STEPS)
    let flutters = 0
    round.run(30, (_, i, w) => {
      if (w.events.some(([at, kind]) => at === w.step && kind === EVENTS.flutter)) flutters += 1
      return i === 0 || i === gap ? tap(true) : idle
    })
    assert.equal(flutters, 1, `${gap} steps after the first`)
  }
})

test('solo balance: normal wins about half, slow at least 30%, random tapping never beats trying', () => {
  const playSolo = (kind, games = 30) => {
    let gameWins = 0
    let runWins = 0
    let totalRuns = 0
    for (let g = 1; g <= games; g++) {
      const r = mulberry32(g * 104729 + 7)
      const person = makePerson(kind.startsWith('rand') ? 'normal' : kind, r)
      const seats = [{ id: 'p1', name: 'Kid', colorSlot: 0, little: false, connected: true }]
      let now = 1000
      let st = start({ seats, options: { runs: 'five', rivals: 'alone', speed: 'normal' }, now }).state
      st = advance(st, { seats, now: (now += 6000) }).state
      while (st.step !== 'over') {
        const w = world(st, { random: r })
        const sc = scene(w)
        const slots = createSlots()
        let btn = 0
        let tick = 0
        let fr = frame(w, 0)
        let outcome = null
        while (outcome === null) {
          if (tick % 2 === 0) {
            const thumb = kind.startsWith('rand')
              ? (r() < Number(kind.slice(4)) ? { x: 0, y: 0, down: true } : null)
              : bot.steer({ view: null, state: st, scene: sc, frame: fr, id: 'p1', me: person })
            const down = Boolean(thumb?.down)
            if (down !== (btn % 2 === 1)) btn += 1
            slots.put('p1', 'one', { n: tick + 1, x: 0, y: 0, button: btn }, now)
          }
          now += STEP_MS
          step(w, slots.read(seats, now), r)
          tick += 1
          outcome = over(w)
          if (tick % 3 !== 1) fr = frame(w, tick - 1)
        }
        const before = st.against.won
        st = advance(st, { seats, now, outcome }).state
        if (st.against.won > before) runWins += 1
        totalRuns += 1
        st = advance(st, { seats, now: (now += 3000) }).state
      }
      if (st.against.won > st.against.lost) gameWins += 1
    }
    return { gameWins, runRate: runWins / totalRuns }
  }

  const normal = playSolo('normal', 30)
  const slow = playSolo('slow', 30)
  const randLow = playSolo('rand0.08', 30)
  const randMid = playSolo('rand0.15', 30)
  const randFast = playSolo('rand0.25', 30)

  assert.ok(normal.gameWins >= 10 && normal.gameWins <= 24, `normal wins ~half: ${normal.gameWins}/30`)
  assert.ok(slow.gameWins >= 9, `slow wins at least 30%: ${slow.gameWins}/30`)
  for (const [label, res] of [['rand0.08', randLow], ['rand0.15', randMid], ['rand0.25', randFast]]) {
    assert.ok(res.gameWins < slow.gameWins, `${label} (${res.gameWins}/30) < slow (${slow.gameWins}/30)`)
    assert.ok(res.runRate < slow.runRate, `${label} runRate (${res.runRate.toFixed(2)}) < slow (${slow.runRate.toFixed(2)})`)
  }
})

test('even blind beats (1.5-5 Hz brief & held) and Little blind tapping win clearly less than trying', () => {
  const playBeat = (thumbFn, { little = false, games = 40 } = {}) => {
    let gameWins = 0
    for (let g = 1; g <= games; g++) {
      const r = mulberry32(g * 104729 + 19)
      const seats = [{ id: 'p1', name: 'Kid', colorSlot: 0, little, connected: true }]
      let now = 1000
      let st = start({ seats, options: { runs: 'five', rivals: 'alone', speed: 'normal' }, now }).state
      st = advance(st, { seats, now: (now += 6000) }).state
      while (st.step !== 'over') {
        const w = world(st, { random: r })
        const slots = createSlots()
        let btn = 0
        let tick = 0
        let outcome = null
        while (outcome === null) {
          if (tick % 2 === 0) {
            const down = Boolean(thumbFn(tick, r))
            if (down !== (btn % 2 === 1)) btn += 1
            slots.put('p1', 'one', { n: tick + 1, x: 0, y: 0, button: btn }, now)
          }
          now += STEP_MS
          step(w, slots.read(seats, now), r)
          tick += 1
          outcome = over(w)
        }
        st = advance(st, { seats, now, outcome }).state
        st = advance(st, { seats, now: (now += 3000) }).state
      }
      if (st.against.won > st.against.lost) gameWins += 1
    }
    return gameWins / games
  }
  for (const hz of [1.5, 1.875, 2.5, 3.75, 5]) {
    const period = 15 / hz
    const brief = playBeat(tick => (tick / 2) % period < 1)
    const held = playBeat(tick => (tick / 2) % period < Math.max(1, period * 0.45))
    assert.ok(brief <= 0.25, `blind ${hz} Hz brief wins <= 25% (got ${(brief * 100).toFixed(0)}%)`)
    assert.ok(held <= 0.25, `blind ${hz} Hz held wins <= 25% (got ${(held * 100).toFixed(0)}%)`)
  }
  for (const [pSec, hSec] of [[1.2, 0.6], [1.5, 0.75], [1.8, 0.9]]) {
    const slowLong = playBeat(tick => (tick % Math.round(pSec * 30)) < Math.round(hSec * 30), { games: 50 })
    assert.ok(slowLong <= 0.25, `slow blind hold ${pSec}s/${hSec}s wins <= 25% (got ${(slowLong * 100).toFixed(0)}%)`)
  }
  const littleBlind = playBeat(tick => Math.floor(tick / 2) % 4 === 0, { little: true })
  assert.ok(littleBlind <= 0.35, `Little blind 3.75 Hz wins <= 35% (got ${(littleBlind * 100).toFixed(0)}%)`)
})

test('Gentle speed is never harder than Normal for short (0.1 s) or long (0.33 s) taps across all obstacles', () => {
  const clearWindowMs = (speedKey, kind, holdSteps, atStep) => {
    let ok = 0
    for (let lead = -2; lead <= 24; lead++) {
      const round = openWorld([{ id: 'p1' }], { speed: speedKey, seed: 42 })
      const w = round.world
      w.step = WAIT_STEPS + atStep
      const sp = speedAt(w.step + 1, w.speedSpec)
      const wr = w.speedSpec.waveRatio
      const me = w.runners[0]
      w.course.gaps = []
      w.course.jellies = []
      w.course.hazards = []
      const contactAt = w.step + 30
      const distAtContact = w.dist + sp * 30
      const contactX = distAtContact + me.x
      if (kind === 'gap') {
        w.course.gaps = [{ x: contactX, w: Math.round(sp * 13) }]
      } else if (kind === 'wave') {
        const baseX = (contactX + (distAtContact + 980) * wr) / (1 + wr)
        w.course.hazards = [{ kind: HAZARDS.wave, x: baseX }]
      } else {
        w.course.hazards = [{ kind: HAZARDS[kind], x: contactX }]
      }
      for (let s = 0; s < 75; s++) {
        const pStep = contactAt - lead
        const pressNow = (w.step + 1) === pStep
        const holdNow = (w.step + 1) >= pStep && (w.step + 1) < (pStep + holdSteps)
        step(w, { p1: { x: 0, y: 0, held: holdNow, button: holdNow, pressed: pressNow, away: false } }, round.random)
      }
      if (me.tumbles === 0) ok += 1
    }
    return Math.round(ok * 33.33)
  }

  for (const atStep of [60, 550]) {
    for (const kind of ['crab', 'wood', 'wave', 'gap']) {
      for (const holdSteps of [3, 10]) {
        const gentleMs = clearWindowMs('gentle', kind, holdSteps, atStep)
        const normalMs = clearWindowMs('normal', kind, holdSteps, atStep)
        assert.ok(
          gentleMs >= normalMs,
          `Gentle (${gentleMs} ms) must be >= Normal (${normalMs} ms) for ${kind} hold=${holdSteps} at step ${atStep}`,
        )
      }
    }
  }
})

test('a friend joining at the very end does not turn a 0-5 solo loss into "Fastest feet on the reef!"', async () => {
  const t = await table({ players: 1, options: { runs: 'five', rivals: 'alone' } })
  t.skip() // ready -> run 1
  for (let run = 1; run <= 5; run++) {
    // Player stands idle (loses every run to computer)
    playLiveRound(t, () => null)
    if (run === 5) t.join() // Friend joins during final run count without ever playing!
    t.skip()
  }
  assert.equal(t.view().stage, 'results')
  // The words fit both of them: the friend never lost to anybody.
  assert.deepEqual([t.view().moment?.title, t.view().moment?.text], [undefined, 'The computer won 5 to 0.'])
})

test('a runner who locks or leaves mid-jump falls cleanly to the ground instead of hanging in the air', () => {
  const round = openWorld([{ id: 'p1' }, { id: 'p2' }], {
    course: { gaps: [], hazards: [], jellies: [], shells: [] },
  })
  round.run(WAIT_STEPS)
  // Jump high into the air
  round.run(8, (id, i) => (id === 'p1' ? (i === 0 ? tap(true) : holdInput) : idle))
  assert.ok(round.world.runners[0].y < GROUND_Y - 50, 'jumped high before locking')
  // Lock phone mid-jump: gravity must settle them back to GROUND_Y
  round.run(35, id => (id === 'p1' ? { x: 0, y: 0, held: false, button: false, pressed: false, away: true } : idle))
  assert.equal(round.world.runners[0].y, GROUND_Y, 'locked runner lands smoothly on the ground')
  assert.equal(round.world.runners[0].onGround, true)
})

test('turtle riders spread out horizontally across distinct spots so children can find their own', () => {
  const round = openWorld(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })), {
    course: { gaps: [], hazards: [], jellies: [], shells: [] },
  })
  round.run(WAIT_STEPS)
  for (const r of round.world.runners) {
    r.hearts = 0
    r.y = TURTLE_Y
  }
  round.run(45, () => idle)
  const xs = round.world.runners.map(r => Math.round(r.x)).sort((a, b) => a - b)
  assert.ok(xs[xs.length - 1] - xs[0] >= 280, `8 turtles spread widely: ${xs.join(', ')}`)
  for (let i = 1; i < xs.length; i++) {
    assert.ok(xs[i] - xs[i - 1] >= 36, `turtles don't pile on top of each other: ${xs.join(', ')}`)
  }
})

test('shells break remaining ties and four decent players mostly end with a single winner', () => {
  // Unit tie-break check: equal hearts & survival -> more shells takes 1st!
  const seats = [0, 1, 2, 3].map(i => ({ id: `p${i}`, name: `P${i}`, colorSlot: i, little: false, connected: true }))
  let st = start({ seats, options: { runs: 'five', rivals: 'alone', speed: 'normal' }, now: 0 }).state
  st = advance(st, { seats, now: 6000 }).state
  const tiedOutcome = {
    runners: [
      { hearts: 3, shells: 5, survivedSteps: 750, gone: false, wasAway: false, everActive: true },
      { hearts: 3, shells: 3, survivedSteps: 750, gone: false, wasAway: false, everActive: true },
      { hearts: 2, shells: 6, survivedSteps: 750, gone: false, wasAway: false, everActive: true },
      { hearts: 0, shells: 4, survivedSteps: 400, gone: false, wasAway: false, everActive: true },
    ],
  }
  const counted = advance(st, { seats, now: 30000, outcome: tiedOutcome }).state
  assert.deepEqual(counted.results.map(r => r.place), [1, 2, 3, 4], 'shells break hearts tie')

  // 40 runs with four decent (normal) players: most runs produce a single 1st place.
  let shared = 0
  for (let i = 1; i <= 40; i++) {
    const r = mulberry32(i * 4099 + 17)
    const people = seats.map(s => ({ id: s.id, person: makePerson('normal', r), btn: 0 }))
    let now = 1000
    let runState = start({ seats, options: { runs: 'five', rivals: 'alone', speed: 'normal' }, now }).state
    runState = advance(runState, { seats, now: (now += 6000) }).state
    const w = world(runState, { random: r })
    const sc = scene(w)
    const slots = createSlots()
    let tick = 0
    let fr = frame(w, 0)
    let outcome = null
    while (outcome === null) {
      if (tick % 2 === 0) {
        for (const p of people) {
          const thumb = bot.steer({ view: null, state: runState, scene: sc, frame: fr, id: p.id, me: p.person })
          const down = Boolean(thumb?.down)
          if (down !== (p.btn % 2 === 1)) p.btn += 1
          slots.put(p.id, 'one', { n: tick + 1, x: 0, y: 0, button: p.btn }, now)
        }
      }
      now += STEP_MS
      step(w, slots.read(seats, now), r)
      tick += 1
      outcome = over(w)
      if (tick % 3 !== 1) fr = frame(w, tick - 1)
    }
    const after = advance(runState, { seats, now, outcome }).state
    if (after.results.filter(x => x.place === 1).length > 1) shared += 1
  }
  assert.ok(shared <= 14, `most 4-player runs end with one winner (shared 1st: ${shared}/40)`)
})

test('when a friend leaves mid-game, the end does not give a solo score against the computer', async () => {
  for (const rivals of ['alone', 'friends']) {
    const t = await table({ players: 2, options: { runs: 'three', rivals } })
    t.skip() // ready -> run 1
    playLiveRound(t, makeSteer({ p1: 0.7, p2: 0.7 }))
    t.skip() // count -> run 2
    t.leave('p2')
    playLiveRound(t, makeSteer({ p1: 0.7 }))
    t.skip() // count -> run 3
    playLiveRound(t, makeSteer({ p1: 0.7 }))
    t.skip() // count -> over
    assert.equal(t.view().stage, 'results')
    const moment = t.view().moment?.text ?? ''
    assert.doesNotMatch(moment, /computer/i, `shared game (${rivals}) must not show computer score: "${moment}"`)
  }
})

test('an untouched phone does not win against playing players', () => {
  let untouchedWins = 0
  for (let seed = 1; seed <= 40; seed++) {
    const round = openWorld([{ id: 'idle' }, { id: 'p2' }, { id: 'p3' }], { seed: seed * 19 })
    while (over(round.world) === null) {
      step(round.world, {
        idle,
        p2: smartThumb(round.world, round.world.runners[1], { skill: 0.7, delaySteps: 6, random: round.random }),
        p3: smartThumb(round.world, round.world.runners[2], { skill: 0.7, delaySteps: 6, random: round.random }),
      }, round.random)
    }
    const out = over(round.world).runners
    if (out[0].hearts >= out[1].hearts && out[0].hearts >= out[2].hearts && out[0].survivedSteps >= out[1].survivedSteps) {
      untouchedWins += 1
    }
  }
  assert.equal(untouchedWins, 0, 'untouched phone never wins')
})

test('latecomer, leaver, away/back, Skip, and early end all work cleanly', async () => {
  const t = await table({ players: 2, options: { runs: 'three', rivals: 'alone' } })
  t.skip() // skip ready -> run 1
  assert.equal(t.tv().step, 'play')

  let late
  playLiveRound(t, makeSteer({ p1: 0.7, p2: 0.7 }), {
    onStep(tick) {
      if (tick === 120) late = t.join()
      if (tick === 240) t.lock('p2')
      if (tick === 360) t.unlock('p2')
    },
  })
  assert.equal(t.phone(late), null, 'latecomer waits during run 1 count')
  assert.equal(t.tv().step, 'count')
  t.skip() // skip count -> run 2
  assert.equal(t.phone(late).step, 'play', 'latecomer plays in run 2')
  assert.equal(new Set(t.tv().runners.map(r => r.slot)).size, 3, 'distinct colorSlots')

  // Skip run 2 -> run 3, then leave so early end still produces clean results
  t.skip()
  assert.equal(t.tv().pill, 'Last run: double!')
  t.leave('p2')
  t.leave(late)
  t.skip()
  assert.equal(t.view().stage, 'results')
})

test('frame stays under 1 KiB and scene under 32 KiB with 8 players and everything happening at once', () => {
  const round = openWorld(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` })), { seed: 42 })
  let maxFrame = 0
  let maxScene = 0
  while (over(round.world) === null) {
    const inputs = {}
    for (const r of round.world.runners) {
      inputs[r.id] = smartThumb(round.world, r, { skill: 0.65, delaySteps: 5, random: round.random })
    }
    step(round.world, inputs, round.random)
    const fBytes = Buffer.byteLength(JSON.stringify(frame(round.world, round.world.step - 4)))
    const sBytes = Buffer.byteLength(JSON.stringify([scene(round.world), frame(round.world, round.world.step - MAX_FRAME_GAP_STEPS)]))
    maxFrame = Math.max(maxFrame, fBytes)
    maxScene = Math.max(maxScene, sBytes)
  }
  assert.ok(maxFrame <= MAX_FRAME_BYTES, `max frame ${maxFrame} > ${MAX_FRAME_BYTES}`)
  assert.ok(maxScene <= MAX_SCENE_BYTES / 4, `max scene ${maxScene} > ${MAX_SCENE_BYTES / 4}`)
})

test(`${GAMES} seeded games for each player count end cleanly with valid whole points`, async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const t = await table({
        players,
        seed,
        little: seed % 4 === 0 ? ['p1'] : [],
        options: { runs: seed % 3 === 0 ? 'three' : 'five', rivals: seed % 2 === 0 ? 'friends' : 'alone', speed: seed % 2 === 0 ? 'gentle' : 'normal' },
      })
      const random = mulberry32(seed * 31 + players)
      playLiveGame(t, makeSteer({}, { seed }), {
        seed,
        onStep() {
          if (random() > 0.0008) return
          const ids = t.players()
          const id = ids[Math.floor(random() * ids.length)]
          const what = random()
          if (what < 0.3) t.lock(id)
          else if (what < 0.6) t.unlock(id)
          else if (what < 0.75 && ids.length < 8) t.join()
          else if (what < 0.85 && ids.length > 1) t.leave(id)
          else if (what < 0.9) t.skip()
        },
      })
      assert.equal(t.view().stage, 'results')
      for (const score of Object.values(t.scores())) {
        assert.ok(Number.isInteger(score) && score >= 0 && score <= 1000, `bad score ${score}`)
      }
    }
  }
})

test('the strength goes on in the next game of somebody alone, between 0.22 and 0.43', async () => {
  const t = await table({ players: 1, options: { runs: 'three' } })
  const game = won => {
    t.waitForDeadline()
    for (let n = 0; n < 3; n++) {
      const runners = (won ? [3, 0, 0, 0] : [0, 3, 0, 0]).map(hearts => ({ hearts, shells: 1, survivedSteps: 300, gone: false, everActive: true }))
      const { stageNumber, lastNow } = t.room.getState()
      assert.ok(t.room.dispatch({ type: 'world', stage: stageNumber, outcome: { runners } }, lastNow).ok)
      t.waitForDeadline()
    }
    t.again()
    return t.state().against.strength
  }
  assert.deepEqual([game(true), game(false)], [0.43, 0.22])
})
