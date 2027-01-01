import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createIntent } from '../../camera/intent.mjs'
import { race } from './replay.test.mjs'
import { show } from './run.mjs'
import { TIERS } from './tuning.mjs'

const realm = { window: {} }
runInNewContext(readFileSync(new URL('world.js', import.meta.url), 'utf8'), realm)
const { create, laneOf, roadAt, motion } = realm.window.HafaLanternWorld
const FPS = 60
const FRAME = 1000 / FPS

test('Lantern Run presents consistent contact, movement and scoring for 36 bots at each pace', t => {
  const failures = Object.fromEntries(['vertical speed', 'side speed', 'road attachment',
    'solid overlap', 'late hit', 'score without contact', 'streak without a miss'].map(name => [name, 0]))
  const examples = {}
  const coverage = { runs: 0, frames: 0, hits: 0, pickupsOrClears: 0, solidContacts: 0 }
  for (const tier of TIERS) for (let seed = 1; seed <= 36; seed++) {
    const profile = ['clumsy', 'ordinary', 'good', 'exact'][seed % 4]
    const strategy = ['plan', 'safe', 'natural'][seed % 3]
    const snapshots = []
    const intent = createIntent()
    race({ tier, seed, profile, strategy, fixed: seed % 2 === 0, every: seed % 6 === 0 ? 5 : 2,
      sample(round, [pose], at) {
        const cue = pose?.here ? intent({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt) : intent(null, at)
        snapshots.push({ data: show(round), cue, age: pose?.here ? at - pose.seenAt : 0 })
      },
    })
    const world = create()
    world.view({ step: 'play', stageNumber: 1, people: 1 })
    let previous = null, tick = -1
    const contacts = new Map(), overlaps = new Map(), shownHits = []
    function fail(kind, at, detail) {
      failures[kind]++
      examples[kind] ??= { tier, seed, at: Math.round(at), detail }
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
      const impacts = frame.events.filter(event => event.kind === 'hit' || event.kind === 'shieldHit')
      const hit = impacts.length > 0
      for (const event of impacts) {
        shownHits.push({ at, id: event.rowId })
        coverage.hits++
      }

      const nearby = obstacles.some(item => Math.abs(item.z) <= 2 &&
        (item.kind !== 'open' || item.pickup) &&
        Math.hypot(item.x - pose.x, item.z) <= 2) ||
        pickups.some(item => Math.abs(item.z) <= 2 && Math.abs(item.x - pose.x) < 1.18)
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

      for (const item of obstacles) {
        const key = item.id + ':' + item.lane
        const row = from.data[2][0][9].find(row => row[0] === item.id)
        const spot = row[10] / 100
        if (Math.abs(item.z + distance - spot) > 0.025) fail('road attachment', at, key)
        if (item.kind === 'open') continue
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
