import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createIntent } from '../../camera/intent.mjs'
import { race } from './replay.test.mjs'
import { course, distanceAt } from './course.mjs'
import { FAR_MS, LAST_LEVEL, levelCourse, levelOf } from './levels.mjs'
import { show } from './run.mjs'
import { MOVE, RUN_MS, STAGES, TIERS } from './tuning.mjs'

const realm = { window: {} }
runInNewContext(readFileSync(new URL('world.js', import.meta.url), 'utf8'), realm)
const { create, course: courseOf, laneOf, roadAt, motion } = realm.window.HafaLanternWorld
const FPS = 60
const FRAME = 1000 / FPS

test('opening a finished run applies the result without playing its transition sounds', () => {
  const sounds = []
  const world = create({ sound: name => sounds.push(name) })
  world.view({
    step: 'rest', people: 2, pace: 'standard',
    result: { runners: [{ seat: 1, score: 1234, distance: 620, health: 0, endedAt: 45_200 }] },
  })
  const frame = world.draw({ at: 16, ms: 0, mix: 0 })
  assert.deepEqual([frame.ended, frame.metres, frame.place], [true, 620, 2])
  assert.equal(frame.views.length, 1)
  const [view] = frame.views
  assert.deepEqual([view.seat, view.hud.score, view.hud.pips], [1, 1234, 0])
  assert.ok(Math.abs(view.distance - 620) < 2, 'the runner sits where the run ended')
  assert.deepEqual(sounds, [])
})

test('Lantern Run presents consistent contact, movement and scoring for 36 bots at each pace', t => {
  const failures = Object.fromEntries(['vertical speed', 'side speed', 'road attachment', 'obstacle motion', 'blocked picture',
    'solid overlap', 'run through', 'broken behind', 'late hit', 'score without contact', 'streak without a miss', 'flashed hint'].map(name => [name, 0]))
  const examples = {}
  const coverage = { runs: 0, frames: 0, hits: 0, pickupsOrClears: 0, solidContacts: 0 }
  for (const tier of TIERS) for (let seed = 1; seed <= 36; seed++) {
    const profile = ['clumsy', 'ordinary', 'good', 'exact'][seed % 4]
    const strategy = ['plan', 'safe', 'natural'][seed % 3]
    const snapshots = []
    const intent = createIntent()
    const level = seed % 2 ? (seed - 1) / 2 % LAST_LEVEL + 1 : null // All the levels, and the course for measuring.
    const { round } = race({ tier, seed, level, profile, strategy, every: seed % 6 === 0 ? 5 : 2,
      sample(round, [pose], at) {
        const cue = pose?.here ? intent({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt) : intent(null, at)
        snapshots.push({ data: show(round), cue, age: pose?.here ? at - pose.seenAt : 0 })
      },
    })
    const world = create()
    world.view({ step: 'play', stageNumber: 1, people: 1, pace: round.pace, level, calm: round.calm, sight: tier !== 'easy' && level ? round.level.sight : FAR_MS })
    let previous = null, tick = -1
    const contacts = new Map(), overlaps = new Map(), shownHits = []
    let lastObstacles = new Map(), hintAt = -1e6
    function fail(kind, at, detail) {
      failures[kind]++
      examples[kind] ??= { tier, seed, level, at: Math.round(at), detail }
    }
    for (let index = 0; index < snapshots.length * 2 - 1; index++) {
      const at = index * FRAME
      const i = index >> 1
      const from = snapshots[i], to = snapshots[Math.min(i + 1, snapshots.length - 1)]
      if (tick !== i && from.cue) world.intent([from.cue], at, [from.age])
      tick = i
      const blend = (index % 2) * 0.5
      const frame = world.draw({ from: from.data, to: to.data, newest: snapshots[Math.min(i + (seed % 3), snapshots.length - 1)].data, mix: blend, ms: at, at })
      const view = frame.views[0]
      const { pose, obstacles, pickups, hud, distance } = view
      const pipsLost = previous && hud.pips < previous.hud.pips
      const impacts = frame.events.filter(event => event.kind === 'contact')
      const hit = impacts.length > 0
      const booked = frame.events.filter(event => event.kind === 'hit' || event.kind === 'shieldHit')
      for (const event of booked) {
        const isWater = from.data[2][0][9].find(row => row[0] === event.rowId)?.[14]
        if (!isWater && !obstacles.some(item => item.id === event.rowId && item.breakAmount > 0)) fail('broken behind', at, event.rowId)
        const touch = shownHits.find(item => item.id === event.rowId)
        if (!touch || at - touch.at > 300) fail('late hit', at, event.rowId)
      }
      for (const event of impacts) {
        shownHits.push({ at, id: event.rowId })
        coverage.hits++
      }

      const nearby = obstacles.some(item => Math.abs(item.z) <= 2 &&
        (item.kind !== 'open' || item.pickup) &&
        Math.hypot(Math.max(0, Math.abs(item.x - pose.x) - (item.kind === 'open' ? 0 : 0.65)), item.z) <= 2) || view.wave.wetEdge < 2.62 && view.wave.wetEdge < pose.x + 2 ||
        pickups.some(item => Math.abs(item.z) <= 2 && Math.abs(item.x - pose.x) < 1.18)
      // A hint stays long enough to be read: no word on the row before may push it away right after it came.
      if (hud.lesson && hud.lesson !== previous?.hud.lesson) hintAt = at
      const word = Math.max(view.actor.brush, view.actor.verdictAt)
      if (word === at && at - hintAt < 300 && hud.lesson || previous?.hud.lesson && hud.lesson !== previous.hud.lesson && at - hintAt < 300 && at !== hintAt) fail('flashed hint', at, [previous?.hud.lesson, hud.lesson, Math.round(at - hintAt), word === at])
      if (previous) {
        const dx = Math.abs(pose.x - previous.pose.x)
        const dy = Math.max(Math.abs(pose.hop - previous.pose.hop), Math.abs(pose.short - previous.pose.short))
        if (dy > 0.38) fail('vertical speed', at, dy.toFixed(3))
        if (dx > 0.47) fail('side speed', at, dx.toFixed(3))
        if (hud.score > previous.hud.score) {
          coverage.pickupsOrClears++
          if (!nearby) fail('score without contact', at, hud.score - previous.hud.score)
        }
        if (hud.streak < previous.hud.streak && !hit && !pipsLost &&
            !frame.events.some(event => event.kind === 'miss') &&
            !obstacles.some(item => (item.outcome === 2 || item.outcome === 4) && Math.abs(at - item.contactMs) <= 850)) {
          fail('streak without a miss', at, previous.hud.streak)
        }
      }

      let occlusion = 0
      const currentObstacles = new Map()
      for (const item of obstacles) {
        const key = item.id + ':' + item.lane
        currentObstacles.set(key, item)
        const prior = lastObstacles.get(key)
        if (prior && (Math.abs(item.fold - prior.fold) > 0.27 || Math.abs(item.breakAmount - prior.breakAmount) > 0.15 ||
            item.pending && item.breakAmount > 0)) fail('obstacle motion', at, [key, prior.fold, item.fold, prior.breakAmount, item.breakAmount, item.outcome])
        const depth = item.z - view.camera.z
        if (item.kind !== 'open' && depth < 3.2 && item.lensFade > 0) {
          // Conservative projected area of the solid near the player, before viewport clipping.
          const height = item.kind === 'wall' ? 2.1 * (1 - item.vanishing) : item.kind === 'barrel' ? 1.52 : 0.61
          const lens = 2 * Math.max(0.4, depth) * Math.tan(view.camera.fov / 2)
          occlusion += Math.min(1, 1.76 / (lens * 16 / 9)) * Math.min(1, height / lens) * item.lensFade
        }
        const row = from.data[2][0][9].find(row => row[0] === item.id)
        const spot = (row ?? item.row)[10] / 100 // What was touched stays until its pieces have landed.
        // What was touched is pushed along before the runner until the camera's word, then it breaks there or is tossed aside. All else stays where the course put it.
        if (!item.touch && Math.abs(item.z + distance - spot) > 0.025 || item.touch && Math.abs(item.home.z + distance - spot) > 0.025) fail('road attachment', at, key)
        if (item.kind === 'open') continue
        if (item.touch) {
          coverage.solidContacts += item.touch.age === 0
          const half = { wall: 0.46, barrel: 0.66, rail: 0.14, boom: 0.19 }[item.kind], answered = item.touch.answered
          if (!answered || item.breakAmount) { if (item.z - half < 0.3) fail(item.breakAmount ? 'broken behind' : 'run through', at, [key, item.z.toFixed(2)]) }
          // Tossed: it has left the runner's way before it falls back.
          else if (item.z - half < 0.3 && Math.abs(item.x - pose.x) < 1.2 && item.y - pose.y < 1.9 && item.y > -1.4) fail('run through', at, [key, item.x.toFixed(2), item.z.toFixed(2)])
          if ((answered === 2 || answered === 4) !== item.breakAmount > 0) fail('broken behind', at, [key, answered])
          continue
        }
        const x = roadAt(spot) - roadAt(distance) + laneOf(item.lane)
        const z = spot - distance - pose.z
        const dx = Math.abs(pose.x - (item.kind === 'barrel' ? item.barrelX : x))
        const intact = !item.open && !item.breakAmount
        const inLane = dx < (item.kind === 'wall' ? 0.66 : 0.71)
        if (intact && inLane && z <= 0.64 && z >= -0.21) {
          coverage.solidContacts++
          const solid = item.kind === 'boom' ? pose.y + 1.78 * pose.short > item.y + 1.33
            : item.kind === 'rail' ? pose.y < item.y + 0.49 : pose.y < item.y + 1.36
          if (solid && !overlaps.has(key)) overlaps.set(key, at)
        }
        if (inLane && z <= 0.67 && z >= -0.21 && !contacts.has(item.id)) contacts.set(item.id, at)
        if (item.outcome === 2 && contacts.has(item.id)) {
          const contact = contacts.get(item.id)
          if (at - contact <= 800 && !shownHits.some(event => (event.id === null || event.id === item.id) && Math.abs(contact - event.at) <= 50) && !contacts.has(-item.id)) {
            contacts.set(-item.id, at)
            fail('late hit', at, Math.round(at - contact))
          }
        }
      }
      if (occlusion > 0.20) fail('blocked picture', at, occlusion.toFixed(3))
      lastObstacles = currentObstacles
      previous = view
      coverage.frames++
    }
    for (const [key, at] of overlaps) {
      const id = Number(key.split(':')[0])
      if (!shownHits.some(event => (event.id === null || event.id === id) && Math.abs(event.at - at) <= 50)) fail('solid overlap', at, key)
    }
    coverage.runs++
  }
  t.diagnostic(JSON.stringify({ coverage, failures, examples }))
  assert.equal(coverage.runs, 108)
  assert.ok(coverage.frames > 150_000 && coverage.hits > 30 && coverage.pickupsOrClears > 100 && coverage.solidContacts > 100)
  assert.deepEqual(Object.entries(failures).filter(([, count]) => count > 0), [])
})

test('with two, each half picture keeps its own runner whole, also in the bends, and teaches each seat', () => {
  for (const tier of TIERS) {
    const world = create(), frames = [], told = [new Set(), new Set()]
    race({ people: 2, tier, seed: 2, profile: 'good', sample: round => frames.push(show(round)) })
    world.view({ step: 'play', stageNumber: 1, people: 2, pace: tier })
    let yaw = null
    for (let index = 0; index < frames.length * 2 - 2; index++) {
      const at = index * FRAME, i = index >> 1
      const { views } = world.draw({ from: frames[i], to: frames[i + 1], newest: frames[i], mix: (index % 2) * 0.5, ms: at, at })
      for (const [seat, { camera, pose, distance, hud }] of views.entries()) {
        const half = Math.tan(camera.fov / 2) * 960 / 1080
        const across = x => Math.tan(Math.atan2(x - camera.x, pose.z - camera.z) - camera.yaw) / half
        assert.ok(across(pose.x - 0.55) > -0.8 && across(pose.x + 0.55) < 0.8, `${tier} ${Math.round(at)}: seat ${seat} at ${across(pose.x).toFixed(2)}`)
        const middle = roadAt(distance + camera.z) - roadAt(distance)
        assert.ok(Math.abs(camera.x - middle) < 2.2, `${tier} ${Math.round(at)}: the camera left the road`)
        if (hud.lesson) told[seat].add(hud.lesson)
      }
      if (yaw !== null) assert.ok(Math.abs(views[0].camera.yaw - yaw) < 0.035, `${tier} ${Math.round(at)}: the camera jerks`)
      yaw = views[0].camera.yaw
    }
    for (const lessons of told) assert.ok(lessons.has('Move aside') && lessons.has('Duck'), [...lessons].join())
  }
})

// Every picture of a level, as the TV draws it.
function watch(level, each) {
  const world = create(), frames = []
  const { round } = race({ level, profile: 'exact', sample: round => frames.push(show(round)) })
  world.view({ step: 'play', stageNumber: 1, people: 1, pace: round.pace, level, sight: round.level.sight })
  for (let i = 0; i < frames.length - 1; i++) each(world.draw({ from: frames[i], to: frames[i + 1], newest: frames[i], mix: 0, ms: i * 1000 / 30, at: i * 1000 / 30 }).views[0])
}

test('the sign of a high road says what its own gates ask for', () => {
  let roads = 0
  for (let level = 1; level <= LAST_LEVEL; level++) {
    const signs = new Set()
    watch(level, ({ hud }) => { if (hud.lesson.startsWith('High road')) signs.add(hud.lesson) })
    const rows = levelCourse(level)
    const said = [[0, 30_000], [40_000, RUN_MS]].map(([from, to]) => { // The one in the mangroves, and the one in the town.
      const own = rows.filter(row => row.high < 0 && row.at > from && row.at < to)
      return ['duck', 'jump'].filter(move => own.some(row => row.lanes[-row.high - 1] === MOVE[move])).join()
    })
    for (const sign of signs) assert.ok(said.includes(['duck', 'jump'].filter(word => sign.includes(word)).join()), `level ${level}: ${sign}, and not ${said.join(' or ')}`)
    roads += signs.size
  }
  assert.ok(roads >= LAST_LEVEL, `only ${roads} signs`)
})

test('in the mist a gate comes out at the distance of its level, and on a clear evening all of them are there', () => {
  for (const level of [1, 10, 12]) {
    const seen = { far: 0, near: 0 }, { sight } = levelOf(level)
    watch(level, ({ camera, obstacles }) => {
      for (const { ageMs, z, lensFade } of obstacles) {
        if (z - camera.z < 5) continue // Right before the lens they fade for another reason.
        if (-ageMs > sight + 420) { seen.far++; assert.equal(lensFade, 0, `level ${level}: seen ${-ageMs} ms ahead`) }
        else if (-ageMs <= sight) { seen.near++; assert.equal(lensFade, 1, `level ${level}: hidden ${-ageMs} ms ahead`) }
      }
    })
    assert.ok(seen.near > 100 && (level === 1 ? seen.far === 0 : seen.far > 100), `level ${level}: ${JSON.stringify(seen)}`)
  }
})

test('a released early duck stays low through the beam and rises in one motion', () => {
  const state = motion.initial()
  motion.update(state, 0, 1, true, 1300, false, 0)
  motion.update(state, 140, 1, false, 1300, false, 0)
  assert.equal(motion.at(state, 0).tuck, 0)
  assert.equal(motion.at(state, 90).tuck, 1)
  assert.equal(motion.at(state, 1300).tuck, 1)
  let last = 1
  for (let at = 1300; at <= 1430; at += 10) {
    const { tuck } = motion.at(state, at)
    assert.ok(tuck <= last)
    last = tuck
  }
  assert.equal(last, 0)
})

test('a stretched jump has one takeoff and ignores an airborne step or duplicate jump', () => {
  const state = motion.initial()
  motion.update(state, 0, 1, false, 0, true, 580)
  motion.update(state, 250, 2, false, 0, true, 580)
  assert.equal(motion.at(state, 70).airborne, true)
  assert.equal(motion.at(state, 580).airborne, true)
  let landed = false
  for (let at = 70; at <= 750; at += 10) {
    const { x, hop, airborne } = motion.at(state, at)
    assert.equal(x, 0)
    assert.ok(!landed || hop === 0)
    landed ||= !airborne
  }
  assert.equal(landed, true)
  motion.update(state, 750, 2, false, 0, false, 0)
  assert.equal(motion.at(state, 930).x, laneOf(2))

  const tooEarly = motion.initial()
  motion.update(tooEarly, 0, 1, false, 0, true, 820)
  assert.equal(motion.at(tooEarly, 820).hop, 0)
})

test('water reaches the right boards before the middle and drains before the barrel', () => {
  const { waterEdge } = realm.window.HafaLanternWorld
  assert.equal(waterEdge(36499, null, false), 2.62)
  assert.ok(waterEdge(37700, null, false) < laneOf(2))
  assert.ok(waterEdge(37700, null, false) > laneOf(1))
  assert.ok(waterEdge(39900, null, false) < laneOf(1))
  assert.equal(waterEdge(41800, null, false), 2.62)
  assert.ok(waterEdge(39900, null, true) > laneOf(1))
  assert.ok(waterEdge(36670, 36670, false) < 2.62)
  assert.equal(waterEdge(37100, 36670, false), 2.62)
  for (const flare of [null, 36670]) {
    for (let at = 36500; at < 41800; at += FRAME) {
      const step = Math.abs(waterEdge(at + FRAME, flare, false) - waterEdge(at, flare, false))
      assert.ok(step <= 0.2, `${at}: ${step}`)
    }
  }
})

test('the places of each pace stand where the course reaches them', () => {
  for (const tier of TIERS) {
    const { places, high, real, standard, goal } = courseOf(tier)
    assert.deepEqual(Array.from(places), [...STAGES, RUN_MS].map(at => distanceAt(at, tier)))
    const forks = STAGES.flatMap((_, place) => course(tier, place).filter(row => row.high > 0)).map(row => [Math.round(distanceAt(row.at, tier) * 100), Math.round(distanceAt(row.joinAt, tier) * 100), row.high])
    assert.deepEqual(JSON.parse(JSON.stringify(high)), forks)
    for (let d = -12, before = -Infinity; d < goal + 60; d += 7.3) {
      assert.ok(Math.abs(real(standard(d)) - d) < 1e-9 && standard(d) > before); before = standard(d)
    }
    assert.ok(Math.abs(standard(goal) - 907) < 1e-9)
  }
})

test('a touch is only heard when the game has booked it', () => {
  const heard = [], counts = { heard: 0, silent: 0 }
  for (const isBooked of [true, false]) {
    const frames = [], world = create({ sound: name => heard.push(name) })
    const { round } = race({ seed: 5, profile: 'clumsy', sample: round => frames.push(show(round)) })
    // The same run again, as if the game never booked any of it.
    if (!isBooked) for (const row of frames.flatMap(frame => frame[2][0][9])) if (row[15]) row[15] = []
    world.view({ step: 'play', stageNumber: 1, people: 1, pace: round.pace })
    for (let i = 0; i < frames.length - 1; i++) {
      const at = i * FRAME * 2; heard.length = 0
      const { events } = world.draw({ from: frames[i], to: frames[i + 1], newest: frames[i + 1], mix: 0, ms: at, at })
      const touch = events.find(event => event.kind === 'contact'), row = touch && frames[i][2][0][9].find(row => row[0] === touch.rowId)
      const booked = Boolean(row?.[15]?.length)
      assert.equal(heard.includes('scrape'), booked, `${Math.round(at)} ms`)
      if (touch) counts[booked ? 'heard' : 'silent']++
    }
  }
  assert.ok(counts.heard && counts.silent, JSON.stringify(counts))
})
