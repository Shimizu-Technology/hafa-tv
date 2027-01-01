// The rules of Pier Run: when a move counts, what nobody gets away with, and every way a run can go wrong.
//
// A camera is made up here: a person does something at a moment, and pictures of it come `late` ms later, 30 a second.
// Somebody who holds still sends the very same numbers each time.

import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveRound } from '../../live/play.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { pictureFrom } from '../../far/pictures.mjs'
import {
  BARREL, BRANCH, CLEARED, COMING, COUNTED, CREDITED, GOAL_STEP, HIT, LET_GO, LOG, RUNS, SPEEDS,
  actions, act, advance, deadline, finished, frame, layOut, lineFor, note, over, phone, seat, skip, start, step, tv, world,
} from './rules.mjs'

const STEP = 1000 / 30
const SEATS = ['p1', 'p2', 'p3'].map((id, i) => ({ id, colorSlot: i + 2, avatar: 'crab', little: false, away: false }))
const NAMES = Object.keys(SPEEDS)
const folder = new URL('.', import.meta.url)
const base = (more = {}) => ({ ...start({ seats: SEATS, options: { moves: 'jump', speed: 'easy' }, now: 0 }).state, ...more })
const running = (more = {}) => base({ step: 'run', run: 1, camera: 'p1', on: true, breathMs: 10_000, ...more })
const open = (state, seed = 1) => world(state, { seats: SEATS, random: mulberry32(seed) })

const GOOD = { sign: 0, side: 0, crouch: 0, lean: 0, left: 0, right: 0 }
const listOf = (pose, age) => [pose.sign, pose.side, pose.crouch, pose.lean, pose.left, pose.right, Math.round(age), 75, ...(pose.joints ?? [])]

// Steps the world until it's over or `until` says so. who(time) is how the person is then: a pose, `null` for nobody
// there, 'silent' for a device that says nothing, or 'old' while the last picture stays the last one. jumps: the times
// somebody takes off.
function play(w, { who = () => ({}), jumps = [], late = 150, until = () => false, each = () => {} } = {}) {
  let next = 0
  let last = { more: null, moreMs: null }
  for (let n = 1; n <= 150 * 30 && over(w) === null && !until(w); n++) {
    const now = n * STEP
    const seen = now - late
    const pose = who(seen)
    const isPress = next < jumps.length && jumps[next] <= seen
    if (isPress) next += 1
    const more = pose === 'silent' ? null : pose === null ? [4, 0, 0, 0, 0, 0, Math.min(1000, late), 75] : listOf({ ...GOOD, ...pose }, Math.min(1000, late))
    last = pose === 'old' ? { ...last, moreMs: last.moreMs + STEP } : { more, moreMs: more && 0 }
    step(w, { [w.who]: { x: 0, y: 0, held: false, button: isPress, pressed: isPress, away: false, ...last } })
    each(w, now)
  }
  assert.ok(w.step < 150 * 30, 'the engine calls a longer round an error')
  return w
}

const AT = 200
const clockAt = at => (at + 90) * STEP // The clock begins at -90 with the first step.

// One obstacle, and one move at `offset` ms from when it's here.
function meetOne(kind, offset, { late, speed = 'easy', block = 1, long = 1, thumb = false }) {
  const w = open(running({ speed, ...(thumb ? { camera: null, thumb: 'p1' } : {}) }))
  w.things = [{ n: 1, kind, block: kind === BARREL ? block : 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
  const moveAt = clockAt(AT) + offset
  const during = time => time >= moveAt && time <= moveAt + long
  let state = COMING
  play(w, {
    late,
    who: time => (!during(time) ? {} : kind === BRANCH ? { crouch: 100 } : kind === BARREL ? { side: -block * 50 } : {}),
    jumps: kind === LOG ? [moveAt] : [],
    until: () => state === HIT || state === LET_GO || state === COUNTED,
    each: () => { state = w.things[0]?.state ?? state },
  })
  return { state: state === COUNTED ? CLEARED : state, decided: w.clock }
}

test('a move counts from when it was made: both edges, for every obstacle, speed and delay', () => {
  for (const speed of NAMES) {
    for (const late of [150, 200, 300]) {
      // At most 250 ms of the delay is believed: from there on a late move is as late as it looks.
      const lost = Math.max(0, late - 250)
      const cases = [
        [LOG, -600, 270 - lost, 0],
        [BRANCH, -250, 270 - lost, 40],
        [BARREL, -250, 270 - lost, 40],
      ]
      for (const [kind, first, last, long] of cases) {
        for (const block of kind === BARREL ? [-1, 1] : [0]) {
          const at = offset => meetOne(kind, offset, { late, speed, block, long }).state
          const name = `${speed}, kind ${kind}, ${late} ms`
          assert.equal(at(first), CLEARED, `${name}: just early enough`)
          assert.equal(at(-20), CLEARED, `${name}: in the middle`)
          assert.equal(at(last), CLEARED, `${name}: just in time`)
          assert.equal(at(first - 110 - long), HIT, `${name}: too early`)
          assert.equal(at(last + 110), HIT, `${name}: too late`)
        }
      }
    }
  }
})

test('a hit is known soon, also when the news is slow, and never before the last chance is over', () => {
  for (const late of [40, 150, 300]) {
    const { state, decided } = meetOne(LOG, 5_000, { late })
    assert.equal(state, HIT)
    const after = (decided - AT) * STEP
    assert.ok(after > 270 && after < 270 + Math.max(late, 60) + 110, `${late}: ${after}`)
  }
})

test('nobody is believed more than 250 ms, whatever a device says', () => {
  assert.equal(meetOne(LOG, 200, { late: 250 }).state, CLEARED)
  assert.equal(meetOne(LOG, 200, { late: 450 }).state, HIT)
})

test('a barrel: the middle hits it, 49 is the middle, 50 is past it, and the blocked side is no help', () => {
  const stand = side => {
    const w = open(running())
    w.things = [{ n: 1, kind: BARREL, block: 1, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    let state
    play(w, { who: () => ({ side }), until: () => w.things[0] === undefined, each: () => { state = w.things[0]?.state ?? state } })
    return state === COUNTED ? CLEARED : state
  }
  assert.deepEqual([0, -49, -50, -100, 50, 100].map(stand), [HIT, HIT, CLEARED, CLEARED, HIT, HIT])
})

test('a duck: 59 is standing, 60 is down, and nobody ducks in the air', () => {
  const duck = (crouch, jumps = []) => {
    const w = open(running())
    w.things = [{ n: 1, kind: BRANCH, block: 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    let state
    play(w, { who: () => ({ crouch }), jumps, until: () => w.things[0] === undefined, each: () => { state = w.things[0]?.state ?? state } })
    return state === COUNTED ? CLEARED : state
  }
  assert.equal(duck(59), HIT)
  assert.equal(duck(60), CLEARED)
  // In the air through the whole window of the branch.
  assert.equal(duck(100, [clockAt(AT) - 320]), HIT)
})

test('a jump is no duck: under a branch it hits, whatever dip came before it', () => {
  // Down for `dip` ms, and up `gap` ms after that. `offset` is when they go up, from when the branch is here.
  const leap = (offset, { dip = 140, gap = 30, late = 150, stays = 0 } = {}) => {
    const w = open(running())
    w.things = [{ n: 1, kind: BRANCH, block: 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    const up = clockAt(AT) + offset
    let state
    play(w, {
      late, jumps: [up], until: () => w.things[0] === undefined,
      who: time => ({ crouch: (time >= up - gap - dip && time < up - gap) || (stays && time > up + 700 && time < up + 700 + stays) ? 100 : 0 }),
      each: () => { state = w.things[0]?.state ?? state },
    })
    return [state, w.cleared]
  }
  for (const late of [40, 150, 200, 300]) {
    for (const dip of [110, 140, 170]) {
      for (const gap of [0, 30, 100, 200]) {
        for (let offset = -600; offset <= 600; offset += 50) assert.deepEqual(leap(offset, { dip, gap, late }), [HIT, 0], `${late}, ${dip}, ${gap}, ${offset}`)
      }
    }
  }
  // Down for long, and up into it at the last moment: in the air is in the air.
  assert.deepEqual(leap(-60, { dip: 500 }), [HIT, 0])
  // A real duck that goes over into a jump once the branch is past, and one after a jump that is over: both count.
  assert.deepEqual(leap(200, { dip: 500 }), [COUNTED, 1])
  assert.deepEqual(leap(-800, { stays: 400 }), [COUNTED, 1])
  // Down for a moment, and no jump.
  assert.equal(meetOne(BRANCH, 0, { late: 150, long: 100 }).state, CLEARED)
})

test('a duck in a slow picture is as long as it was', () => {
  const here = clockAt(AT)
  for (const late of [0, 100, 250, 275, 300]) {
    const w = open(running())
    w.things = [{ n: 1, kind: BRANCH, block: 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    play(w, { late, who: time => ({ crouch: time >= here - 150 && time <= here + 110 ? 80 : 0 }), jumps: [here + 250], until: () => w.things[0] === undefined })
    assert.deepEqual([w.cleared, w.hits], [1, 0], `${late} ms`)
  }
})

test('a dip is a part of a jump up to 250 ms before it, and a short duck of its own from there on', () => {
  // Down for 140 ms well inside the window, then up `gap` ms later, which is after the branch has passed.
  const starOf = (gap, late) => {
    const w = open(running())
    w.things = [{ n: 1, kind: BRANCH, block: 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    const from = clockAt(AT) - 60
    let state
    play(w, {
      late, jumps: [from + 140 + gap], until: () => w.things[0] === undefined,
      who: time => ({ crouch: time >= from && time < from + 140 ? 100 : 0 }),
      each: () => { state = w.things[0]?.state ?? state },
    })
    return state
  }
  for (const late of [40, 150, 200]) {
    for (const gap of [200, 215, 230, 250]) assert.equal(starOf(gap, late), HIT, `${late}, ${gap}`)
    for (const gap of [320, 340, 400]) assert.equal(starOf(gap, late), COUNTED, `${late}, ${gap}`)
  }
})

// ---------------------------------------------------------------- what the camera sends

// Somebody upright in the middle, in the order the camera sends: nose, shoulders, elbows, wrists, hips, knees, ankles.
const BODY = [50, 15, 58, 28, 42, 28, 62, 40, 38, 40, 63, 52, 37, 52, 55, 55, 45, 55, 55, 73, 45, 73, 55, 92, 45, 92]

test('a camera that sends anything but its eight numbers, in their ranges, and a whole outline or none, sends nothing', () => {
  const good = [0, 10, 0, 0, 0, 0, 100, 75]
  const bad = [
    null, [], [0], good.slice(0, 7), [...good, 0], [...good, ...BODY.slice(2)], [...good, ...BODY, 1, 1],
    ...[-1, 6, 9, 11].map(sign => [sign, ...good.slice(1)]), // 6 and 9 are the server's own.
    [0, 101, 0, 0, 0, 0, 100, 75], [0, 0, -1, 0, 0, 0, 100, 75],
    [0, 0, 101, 0, 0, 0, 100, 75], [0, 0, 0, -101, 0, 0, 100, 75], [0, 0, 0, 0, 101, 0, 100, 75], [0, 0, 0, 0, 0, -1, 100, 75], [0, 0, 0, 0, 0, 0, -1, 75],
    [0, 0, 0, 0, 0, 0, 1001, 75], [0, 0.5, 0, 0, 0, 0, 100, 75], [0, NaN, 0, 0, 0, 0, 100, 75], [0, null, 0, 0, 0, 0, 100, 75],
    [0, 0, 0, 0, 0, 0, 100, 0], [0, 0, 0, 0, 0, 0, 100, 401],
    ...[[101, 5], [5, -2], [-1, 5], [5, -1], [0.5, 5]].map(joint => [...good, ...joint, ...BODY.slice(2)]),
  ]
  for (const name of ['meet', 'run', 'rest']) {
    for (const more of bad) {
      const w = open(running({ step: name }))
      const say = (list, pressed) => step(w, { p1: { pressed, more: list, moreMs: list && 0 } })
      for (let i = 0; i < 100; i++) say(good, false)
      for (let i = 0; i < 5; i++) say(more, i === 0)
      assert.deepEqual([w.body.jumps, w.body.quiet, w.body.seen, frame(w)[4]], [0, 5, false, []], `${name}: ${more}`)
      assert.doesNotMatch(JSON.stringify(frame(w)), /null|\./, `${name}: ${more}`)
      say(good, true)
      assert.equal(w.body.jumps, 1)
    }
  }
})

test('a broken camera packet through the real engine: the game goes on, and a press without a picture is no jump', async () => {
  const t = await startTable({ folder, players: 2, options: { speed: 'normal' } })
  t.act('p1', 'camera', { on: 'yes' })
  const [steer, more] = camera(t)
  playLiveRound(t, (id, tick) => (id === 'p1' && tick % 40 === 0 ? { more: [0] } : steer(id, tick)), more)
  assert.equal(t.state().step, 'run')
  let jumps = 0
  playLiveRound(t, (id, tick) => (id === 'p1' ? { down: tick % 40 < 5, ...(tick % 40 < 20 ? {} : { more: [0, 0, 0, 0, 0, 0, 30, 75] }) } : null), {
    onStep(tick, round) { t.wait(STEP); jumps = JSON.parse(round.frame(0).json).f[2][5] },
  })
  assert.equal(jumps, 0)
})

test('a duck that is held, with the very same numbers each time, counts all the while', () => {
  for (const late of [40, 150, 300]) {
    for (const stay of [1_200, 2_400]) assert.equal(meetOne(BRANCH, -stay / 2, { late, long: stay }).state, CLEARED, `${late}, ${stay}`)
    for (const block of [-1, 1]) assert.equal(meetOne(BARREL, -1_200, { late, block, long: 2_400 }).state, CLEARED)
  }
})

test('an old picture gets no newer: a duck in the last one before the news stops counts to where it was taken', () => {
  const last = (kind, before) => {
    const w = open(running())
    w.things = [{ n: 1, kind, block: kind === BARREL ? 1 : 0, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    const until = clockAt(AT) - before
    let state
    play(w, {
      late: 0, until: () => w.things[0] === undefined, each: () => { state = w.things[0]?.state ?? state },
      who: time => (time < until - 400 ? {} : time < until ? { crouch: 100, side: -80 } : time < until + 450 ? 'old' : {}),
    })
    return state
  }
  for (const kind of [BRANCH, BARREL]) {
    assert.equal(last(kind, 150), COUNTED)
    assert.equal(last(kind, 400), LET_GO, 'and what they did after it nobody saw')
  }
})

test('when a picture was taken: its age and how long it has been here, and a later one never takes anything back', () => {
  const w = open(running())
  const say = (list, moreMs, pressed = false) => { step(w, { p1: { pressed, more: list, moreMs } }); return w.clock * STEP }
  const now = say([0, 0, 0, 0, 0, 0, 100, 75], 200, true)
  assert.ok(Math.abs(w.leaps[0] - (now - 300)) < 1e-6 && Math.abs(w.knows - (now - 300)) < 1e-6)
  for (let i = 0; i < 30; i++) say([0, 80, 0, 0, 0, 0, 50, 75], 0)
  const { knows, aside: { 1: { to } } } = w
  say([0, 80, 0, 0, 0, 0, 200, 75], 0) // Older than what we know: a jump is sent with the picture it began in.
  assert.deepEqual([w.knows, w.aside[1].to], [knows, to])
  say([4, 0, 0, 0, 0, 0, 0, 75], 0)
  assert.equal(w.knows, knows, 'a picture without them says nothing about them')
})

test('down before they were gone and down after is not down in between', () => {
  for (const [kind, pose] of [[BRANCH, { crouch: 100 }], [BARREL, { side: -80 }]]) {
    const w = open(running())
    w.things = [{ n: 1, kind, block: 1, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    let state
    play(w, {
      late: 0, until: () => w.things[0] === undefined, each: () => { state = w.things[0]?.state ?? state },
      who: time => (Math.abs(time - clockAt(AT)) < 450 ? null : Math.abs(time - clockAt(AT)) < 800 ? pose : {}),
    })
    assert.equal(state, LET_GO)
  }
})

test('while nobody is seen the figure keeps its pose, and that earns nothing: a short duck that ended too early', () => {
  for (const pose of [{ crouch: 100 }, { side: -80 }]) {
    const w = open(running())
    w.things = [{ n: 1, kind: pose.crouch ? BRANCH : BARREL, block: 1, at: AT, practice: false, state: COMING, decided: 0, left: null, shown: true }]
    const end = clockAt(AT) - 360
    let state
    play(w, {
      late: 0, until: () => w.things[0] === undefined, each: () => { state = w.things[0]?.state ?? state },
      who: time => (time < end - 100 ? {} : time < end ? pose : time < end + 350 ? null : {}),
    })
    assert.notEqual(state, COUNTED, JSON.stringify(pose))
    assert.equal(w.cleared, 0)
  }
})

test('hopping at everything, with a dip before each hop, clears no branch at all', () => {
  for (const speed of NAMES) {
    for (const every of [700, 900, 1_100, 1_400]) {
      let [cleared, came] = [0, 0]
      for (let seed = 1; seed <= 8; seed++) {
        const w = play(open(running({ speed }), seed), {
          jumps: Array.from({ length: Math.ceil(85_000 / every) }, (_, i) => (i + 1) * every),
          who: time => ({ crouch: every - time % every < 170 ? 100 : 0 }),
        })
        cleared += w.kinds[BRANCH - 1][0]
        came += w.kinds[BRANCH - 1][1]
      }
      assert.ok(came > 10)
      assert.equal(cleared, 0, `${speed}, every ${every} ms`)
    }
  }
})

test('a press in the air does nothing: the jump goes on from its first press', () => {
  const w = open(running())
  play(w, { jumps: [1000, 1200, 1500, 1720], until: () => w.step > 90 })
  assert.equal(w.body.jumps, 2)
})

test('what comes in a run: far enough apart, mixed, never three alike, and the first two for practice', () => {
  const least = { easy: 5_000, normal: 3_000, fast: 1_900 }
  for (const speed of NAMES) {
    const counts = new Set()
    for (let seed = 1; seed <= 200; seed++) {
      const things = layOut(SPEEDS[speed], mulberry32(seed))
      counts.add(things.length)
      assert.deepEqual(things.map(({ practice }) => practice), things.map((_, i) => i < 2))
      assert.notEqual(things[0].kind, things[1].kind)
      assert.ok(things[0].at * STEP >= SPEEDS[speed].sight)
      assert.ok(things.at(-1).at <= GOAL_STEP - 60)
      for (let i = 1; i < things.length; i++) {
        const gap = (things[i].at - things[i - 1].at) * STEP
        assert.ok(gap >= least[speed] - STEP, `${speed}: ${gap}`)
        assert.ok(!(i > 1 && things[i].kind === things[i - 1].kind && things[i].kind === things[i - 2].kind))
      }
      // One of the two sides alone is never enough.
      assert.ok(things.some(({ block }) => block === 1) && things.some(({ block }) => block === -1))
    }
    assert.equal(counts.size, 1, 'every run is as long as the others')
  }
  assert.ok(layOut(SPEEDS.easy, mulberry32(1), 4).filter(({ practice }) => practice).length === 4)
})

// How much of what comes somebody gets past who does the same thing all the time.
function shareOf(speed, how) {
  let [cleared, came] = [0, 0]
  for (let seed = 1; seed <= 12; seed++) {
    const w = play(open(running({ speed }), seed), { late: 150, ...how })
    cleared += w.cleared
    came += w.of
  }
  return cleared / came
}

test('nobody gets past everything by hopping, by staying down, or on one side', () => {
  const hops = every => Array.from({ length: Math.ceil(85_000 / every) }, (_, i) => i * every)
  for (const speed of NAMES) {
    const shares = {
      hop: shareOf(speed, { jumps: hops(660) }),
      'hop on one side': shareOf(speed, { jumps: hops(660), who: () => ({ side: 100 }) }),
      down: shareOf(speed, { who: () => ({ crouch: 100 }) }),
      'down on one side': shareOf(speed, { who: () => ({ crouch: 100, side: -100 }) }),
      'one side': shareOf(speed, { who: () => ({ side: 100 }) }),
      nothing: shareOf(speed, {}),
    }
    for (const [name, share] of Object.entries(shares)) assert.ok(share <= 0.62, `${speed}, ${name}: ${share}`)
    assert.equal(shares.nothing, 0)
    // Even somebody who hops, ducks between two hops and stays on one side meets the other side's barrels.
    const everything = shareOf(speed, { jumps: hops(1000), who: time => ({ side: 100, crouch: time % 1000 > 700 ? 100 : 0 }) })
    assert.ok(everything <= 0.92, `${speed}, everything at once: ${everything}`)
  }
})

// Somebody who does each move in time.
const does = w => {
  const plan = w.things.map(({ kind, block, at }) => ({ kind, block, at: clockAt(at) }))
  return {
    jumps: plan.filter(({ kind }) => kind === LOG).map(({ at }) => at - 150),
    who(time) {
      const next = plan.find(({ at }) => Math.abs(time - at) < 400)
      return !next ? {} : next.kind === BRANCH ? { crouch: 100 } : next.kind === BARREL ? { side: -next.block * 80 } : {}
    },
  }
}

test('somebody who does every move gets past everything, at every speed, with a frame that always fits', () => {
  for (const speed of NAMES) {
    for (const late of [150, 300]) {
      const w = open(running({ speed }), 3)
      let most = 0
      play(w, { ...does(w), late, each: () => { most = Math.max(most, JSON.stringify({ f: frame(w) }).length) } })
      const { why, cleared, of } = over(w)
      assert.equal(why, 'done')
      assert.ok(of >= 10)
      assert.equal(cleared, of)
      assert.ok(most < 400, `${most} bytes`)
      assert.ok(Math.abs(w.step * STEP - 78_000) < 200, 'three seconds to count, and 75')
    }
  }
})

test('the same seed and the same moves are the same run', () => {
  const once = () => { const w = open(running({ speed: 'fast' }), 9); return JSON.stringify(over(play(w, does(w)))) }
  assert.equal(once(), once())
})

// ---------------------------------------------------------------- practice, letting go, and the middle

test('the first two bump whoever does nothing, like all the others, and count neither for nor against', () => {
  for (const speed of NAMES) {
    for (let seed = 1; seed <= 12; seed++) {
      const w = open(running({ speed }), seed)
      const all = w.things.length
      const until = new Set()
      const ends = new Map()
      play(w, { each: () => {
        until.add(frame(w)[1][8])
        for (const { n, state } of w.things) if (state !== COMING) ends.set(n, state)
      } })
      assert.deepEqual([[...ends.values()].every(state => state === HIT), ends.size, w.hits], [true, all, all])
      const { cleared, of, hits, kinds } = over(w)
      assert.deepEqual([cleared, of, hits, kinds.reduce((sum, [, came]) => sum + came, 0)], [0, all - 2, all, all - 2])
      assert.deepEqual([...until], [2, 0], 'what the TV calls practice')
    }
  }
  // Done well they don't count either.
  const w = open(running(), 3)
  const all = w.things.length
  play(w, does(w))
  assert.deepEqual([w.cleared, w.of, w.hits, w.streak], [all - 2, all - 2, 0, all - 2])
})

// One obstacle of the real run with seed 1 on Easy, and a camera that looks 25 times a second: look(ms from when it's
// here) is what it sees, `null` for nobody, `undefined` for a picture that never comes. What came last stays, and gets older.
function watched(kind, age, look, { speed = 'easy', practice = false } = {}) {
  const w = open(running({ speed }))
  const thing = w.things.find(one => one.kind === kind && !one.practice)
  Object.assign(thing, { practice, shown: true })
  w.things = [thing]
  w.clock = thing.at - 60
  const heres = []
  let ms = -1_480
  let last = { more: null, moreMs: null }
  let state
  while (w.things.length > 0 && !w.still) {
    const now = (w.clock + 1 - thing.at) * STEP
    let pressed = false
    last = { ...last, moreMs: last.more && last.moreMs + STEP }
    for (; ms + age <= now + 1e-6; ms += 40) {
      const pose = look(ms, -thing.block)
      if (pose === undefined) continue
      last = { more: pose === null ? [NOBODY, 0, 0, 0, 0, 0, age, 75] : listOf({ ...GOOD, ...pose }, age), moreMs: now - ms - age }
      pressed ||= Boolean(pose?.jump)
    }
    step(w, { p1: { x: 0, y: 0, held: false, button: false, away: false, pressed, ...last } })
    const [, , , at, looks] = frame(w)[3]
    if (at !== undefined && heres.at(-1) !== looks) heres.push(looks)
    state = thing.state
  }
  assert.equal(state === HIT ? 1 : 0, w.hits)
  return { state, heres, at: thing.at, left: thing.left, cleared: w.cleared }
}
const NOBODY = 4
const isIn = (ms, from, to) => ms >= from && ms <= to

test('a move that was made counts, also when the thing is going away already', () => {
  // Five looks lost, and the first one after them has the jump.
  const jump = watched(LOG, 250, ms => (isIn(ms, -320, -160) ? null : { jump: ms === -120 }))
  assert.deepEqual([jump.state, jump.cleared, jump.heres], [COUNTED, 1, [COMING, LET_GO, CREDITED]])
  // A short duck: whether it was one is only known later.
  const duck = watched(BRANCH, 167, ms => (isIn(ms, -160, 40) ? null : { crouch: isIn(ms, -280, -240) ? 100 : 0 }))
  assert.deepEqual([duck.state, duck.cleared], [COUNTED, 1])
  const aside = watched(BARREL, 250, (ms, free) => (isIn(ms, -400, 120) ? null : { side: ms > 0 ? free * 80 : 0 }))
  assert.deepEqual([aside.state, aside.cleared, aside.heres], [COUNTED, 1, [COMING, LET_GO, CREDITED]])
})

test('a bump needs somebody who was seen not doing it: when the looks around the move are lost, it goes away', () => {
  assert.equal(watched(LOG, 250, ms => ({ jump: ms === 200 })).state, COUNTED)
  assert.equal(watched(LOG, 250, ms => (isIn(ms, 200, 240) ? null : {})).state, LET_GO, 'two that nobody was in')
  assert.equal(watched(LOG, 250, ms => (isIn(ms, 142, 701) ? undefined : {})).state, LET_GO, 'none that came')
  for (const kind of [LOG, BRANCH, BARREL]) {
    for (const practice of [true, false]) {
      for (const age of [0, 83, 167, 250]) {
        const end = (from, to, how = null) => watched(kind, age, ms => (isIn(ms, from, to) ? how : {}), { practice }).state
        const name = `${kind}, ${age} ms`
        assert.equal(end(5_000, 5_000), HIT, name)
        for (const how of [null, undefined]) {
          assert.equal(end(-200, 120, how), LET_GO, name)
          // Well before the move or after it: whoever was seen standing there gets it.
          assert.equal(end(-1_240, -720, how), HIT, `${name}, before`)
          assert.equal(end(340, 480, how), HIT, `${name}, after`)
          // One picture that didn't turn out, between two of somebody who just stands.
          assert.equal(end(-80, -80, how), HIT, `${name}, one`)
        }
      }
    }
  }
  // The camera saw a jump right after one lost look, too late for the log: it may have begun in that look. By itself
  // such a look hides nothing, a jump without one is just late, and none of it is a duck or a step to the side.
  const late = (kind, isLost) => watched(kind, 250, ms => (ms === 280 && isLost ? null : { jump: ms === 320 })).state
  assert.deepEqual([late(LOG, true), late(LOG, false), late(BRANCH, true), late(BARREL, true)], [LET_GO, HIT, HIT, HIT])
  assert.equal(watched(LOG, 250, ms => (ms === 280 ? null : {})).state, HIT)
  // One lost look is enough for a small jump when they stand differently after it.
  assert.equal(watched(LOG, 83, ms => (ms === -80 ? null : { crouch: isIn(ms, -160, -120) ? 40 : 0 })).state, LET_GO)
})

test('too near is seen: whoever stands there without the move is bumped', () => {
  for (const kind of [LOG, BRANCH, BARREL]) {
    const { state, heres } = watched(kind, 0, ms => ({ sign: isIn(ms, -280, -80) ? 1 : 0 }))
    assert.deepEqual([state, heres], [HIT, [COMING, HIT]])
  }
})

test('nobody seen for 0.2 s: it begins to go away 300 ms before it is here, and never sooner', () => {
  for (const kind of [LOG, BRANCH, BARREL]) {
    for (const from of [-1_000, -800, -600]) {
      const { state, at, left } = watched(kind, 0, ms => (isIn(ms, from, 60) ? null : {}))
      assert.deepEqual([state, at - left], [LET_GO, 9], `${kind}, ${from}`)
    }
  }
})

test('what has begun to go away never comes back, and what had not is 2 s away after the pause', () => {
  const w = open(running({ speed: 'fast' }))
  const [first, second] = w.things
  const shows = n => { const at = frame(w)[3].findIndex((one, i) => i % 6 === 0 && one === n); return at < 0 ? null : frame(w)[3].slice(at + 3, at + 5) }
  const looks = []
  for (let i = 0; i < 900 && second.state === COMING; i++) {
    const until = first.at - w.clock - 1
    step(w, { p1: { pressed: false, moreMs: 0, more: listOf({ ...GOOD, sign: !w.still && until <= 39 && until >= -35 && looks.length < 75 ? 4 : 0 }, 0) } })
    if (until <= 39) looks.push(shows(first.n))
  }
  const states = looks.filter(Boolean).map(([, state]) => state)
  assert.ok(states.lastIndexOf(COMING) < states.indexOf(LET_GO), `${states}`)
  assert.equal(new Set(looks.filter(Boolean).map(([at]) => at)).size, 1, 'nor does it go anywhere else')
  assert.deepEqual([first.state, first.left], [LET_GO, first.at - 9])
})

test('the 3-2-1 waits for somebody who is not in the middle, for 5 s at the most, and says so after half a second', () => {
  const says = w => frame(w)[1][1]
  for (const side of [36, -36, 100]) {
    const w = open(running())
    const told = []
    play(w, { late: 0, who: time => ({ side: time < 3_000 ? side : 35 }), until: () => w.clock === 0, each: () => { if (says(w) !== (told.at(-1)?.[0] ?? 0)) told.push([says(w), w.step * STEP]) } })
    assert.deepEqual(told.map(([sign]) => sign), [3, 0])
    assert.ok(Math.abs(told[0][1] - 500) < 70 && Math.abs(told[1][1] - 3_000) < 70, `${told}`)
    assert.ok(Math.abs(w.step * STEP - 5_500) < 100, `${w.step * STEP}`)
  }
  const stays = open(running({ speed: 'fast' }))
  play(stays, { late: 0, who: () => ({ side: 80 }), until: () => stays.clock === 0 })
  assert.ok(Math.abs(stays.step * STEP - 8_000) < 100, `${stays.step * STEP}`)
  // Then it's only said small, and no more once the first one is in sight: the side may be right for that.
  assert.deepEqual([says(stays), frame(stays)[1][7]], [0, 3])
  play(stays, { late: 0, who: () => ({ side: 80 }), until: () => frame(stays)[3].length > 0 })
  assert.equal(frame(stays)[1][7], 0)
  // 35 is the middle, a sway is no step, and a thumb is never waited for.
  for (const who of [() => ({ side: 35 }), time => ({ side: time % 700 < 400 ? 90 : 0 })]) {
    const w = open(running())
    play(w, { late: 0, who, until: () => w.clock === 0, each: () => assert.equal(says(w), 0) })
    assert.equal(w.step, 90)
  }
  const thumb = open(running({ camera: null, thumb: 'p1' }))
  for (let i = 0; i < 90; i++) step(thumb, { p1: { x: 1, y: 0, held: true, button: false, pressed: false, away: false } })
  assert.deepEqual([thumb.clock, thumb.waited, thumb.body.side], [0, 0, 100])
  // Whoever walks out of the picture while it waits is somebody who isn't there.
  const gone = open(running())
  play(gone, { late: 0, who: time => (time < 2_000 ? { side: 90 } : null), until: () => gone.still })
  assert.equal(says(gone), 4)
})

test('in a rest somebody at the side hears it too, unless no run comes after it, and both arms up still count', () => {
  const says = w => frame(w)[1][3]
  const w = open(running({ step: 'rest' }))
  play(w, { late: 0, who: () => ({ side: -50 }), until: () => says(w) === 3 })
  assert.ok(Math.abs(w.step * STEP - 500) < 70)
  play(w, { late: 0, until: () => says(w) === 0 })
  const last = open(running({ step: 'rest', run: RUNS }))
  play(last, { late: 0, who: () => ({ side: -50 }), each: () => assert.equal(says(last), 0) })
  const up = play(open(running({ step: 'rest' })), { late: 0, who: () => ({ side: 60, left: 90, right: 90 }) })
  assert.equal(over(up).why, 'again')
})

test('meet: whoever is seen away from the middle is asked there first, for 6 s at the most', () => {
  const w = open(running({ step: 'meet' }))
  play(w, { late: 0, who: time => ({ side: time < 2_000 ? 70 : 10 }), until: () => w.part === 1, each: () => { if (w.step === 30) assert.equal(frame(w)[1][3], 3) } })
  assert.ok(Math.abs(w.step * STEP - 2_700) < 100, `${w.step * STEP}`)
  const stays = open(running({ step: 'meet' }))
  play(stays, { late: 0, who: () => ({ side: 70 }), until: () => stays.part === 1 })
  assert.ok(stays.step * STEP > 6_000 && stays.step * STEP < 7_500, `${stays.step * STEP}`)
})

// ---------------------------------------------------------------- when something's wrong

test('nobody seen for 0.4 s: the figure keeps its pose, and then stands as if nothing were', () => {
  const w = open(running())
  play(w, { late: 0, who: time => (time < 2_000 ? { side: 70, crouch: 100 } : null), until: () => w.step === Math.round(2_350 / STEP) })
  assert.deepEqual(frame(w)[2].slice(0, 2), [70, 100])
  assert.equal(frame(w)[2][7], 0)
  play(w, { late: 0, who: () => null, until: () => w.body.unseen > 14 })
  assert.deepEqual(frame(w)[2].slice(0, 2), [0, 0])
})

test('nobody seen for 1.2 s, turned away, too near, too dark, or not a word from the phone: the run stands still, nothing unseen is a hit, and there are 2 s after coming back', () => {
  for (const [away, sign] of [[() => null, 4], [() => ({ sign: 1 }), 1], [() => ({ sign: 5 }), 5], [() => ({ sign: 10 }), 10], [() => 'silent', 9]]) {
    // Gone just before each of the obstacles there are, so that it was on its way.
    for (const before of [1_300, 900, 500, 100, -100]) {
      const w = open(running(), 5)
      w.things.forEach(thing => { thing.practice = false })
      const goneAt = clockAt(w.things[0].at) - before
      const backAt = goneAt + 5_000
      const doing = does(w)
      let stoodAt = null
      let wentAt = null
      play(w, {
        late: 0,
        jumps: before < 0 ? doing.jumps : [],
        who: time => (time >= goneAt && time < backAt ? away() : time < goneAt ? doing.who(time) : {}),
        until: () => wentAt !== null,
        each(_, now) {
          if (w.still && stoodAt === null) {
            stoodAt = now
            assert.equal(frame(w)[1][1], sign)
            assert.ok(w.things.every(({ at, left }) => at > w.clock || left !== null), 'nothing lies on the figure while it waits')
          }
          if (w.still && now > backAt + 100) assert.equal(frame(w)[1][1], 6, 'back, and no longer asked for')
          if (stoodAt !== null && !w.still) wentAt ??= now
        },
      })
      assert.ok(Math.abs(stoodAt - goneAt - 1_200) < 100, `${stoodAt - goneAt}`)
      assert.ok(Math.abs(wentAt - backAt - 700) < 100, `${wentAt - backAt}`)
      if (sign !== 1) assert.equal(w.hits, 0)
      const next = w.things.find(({ state, at }) => state === COMING && at > w.clock)
      assert.ok((next.at - w.clock) * STEP >= 2_000 - 2 * STEP, `${(next.at - w.clock) * STEP}`)
    }
  }
})

test('gone for less than 1.2 s goes on, and whatever came meanwhile is let go', () => {
  const w = open(running(), 5)
  w.things.forEach(thing => { thing.practice = false })
  const first = clockAt(w.things[0].at)
  let state
  play(w, { late: 0, who: time => (Math.abs(time - first) < 450 ? null : {}), until: () => w.clock > w.things[0].at + 20, each: () => { state = w.things[0].state; assert.equal(w.still, false) } })
  assert.equal(state, LET_GO)
  assert.equal(w.hits, 0)
})

test('nearer, to the middle, feet or head not in the picture: no reason to stop a run, and said once it has stayed', () => {
  for (const sign of [2, 7, 8]) {
    const w = open(running())
    const says = () => frame(w)[1][7]
    play(w, { late: 0, who: time => ({ sign: time < 3_000 ? 0 : sign }), until: () => w.step * STEP > 3_400 })
    assert.equal(says(), 0, 'not for a moment only')
    play(w, { late: 0, who: () => ({ sign }), until: () => w.step > 300 })
    assert.deepEqual([w.still, says(), frame(w)[1][1]], [false, sign, 0])
    play(w, { late: 0, until: () => says() === 0 })
    assert.ok(w.step < 305, 'gone at once')
  }
})

test('nobody is sent to the middle in a run: at the edge of the picture only the frame of the mirror says so', () => {
  // The calm sign of each step in which a barrel is in sight that leaves `side` free, and in which none is.
  const said = (side, more = {}) => {
    const w = open(running({ speed: 'fast', ...more }))
    const signs = { barrel: new Set(), none: new Set(), before: new Set() }
    play(w, { late: 0, who: () => ({ sign: 3, side }), until: () => w.clock > 900, each: () => {
      const sign = frame(w)[1][7]
      if (w.clock < w.things[0]?.at - w.sight && w.things[0]?.n === 1) return signs.before.add(sign)
      const isBarrel = w.things.some(({ kind, block, at }) => kind === BARREL && block * side < 0 && at - w.clock <= w.sight)
      return signs[isBarrel ? 'barrel' : 'none'].add(sign)
    } })
    return Object.values(signs).map(set => [...set].sort((a, b) => a - b))
  }
  for (const side of [100, -100]) assert.deepEqual(said(side), [[0], [12], [0, 3]])
  // Where they sit is their middle, wherever that is in the picture.
  assert.deepEqual(said(0, { moves: 'arms' }), [[], [0], [0]])
  assert.deepEqual(said(0), [[], [0], [0, 3]], 'before a run it is the middle of the picture')
})

test('a dark moment is like nobody in the picture: what passed in it is let go', () => {
  const ends = [null, { sign: 5 }, { sign: 10 }].map(who => {
    const w = open(running())
    const { n, at } = w.things.find(({ practice }) => !practice)
    let state = COMING
    play(w, {
      late: 0, who: () => (Math.abs(w.clock - at) < 11 ? who : {}), until: () => w.clock > at + 40,
      each: () => { state = w.things.find(thing => thing.n === n)?.state ?? state; assert.ok(!w.still) },
    })
    return state
  })
  assert.deepEqual(ends, [LET_GO, LET_GO, LET_GO])
})

test('one bad look doesn’t stop anybody whose feet are behind a table', () => {
  const w = open(running({ step: 'meet' }))
  let isOnce = false
  play(w, { late: 0, who: () => (isOnce ? null : { sign: 7 }), until: () => w.step === 400, each: () => {
    assert.equal(w.part > 0 ? w.sign : 0, 0, `${w.step}`)
    isOnce = w.part > 0 && w.step % 50 < 5
  } })
})

test('from one camera to the other in the middle of it: the TV knows, until the new one is there', () => {
  const run = running()
  const { state, window } = tap(run, 0, 'camera', { on: 'soon' })
  assert.deepEqual([state.step, state.camera, tv(state, { seats: SEATS }).turning, Boolean(window)], ['run', 'p1', true, false])
  assert.equal(tap(run, 1, 'camera', { on: 'soon' }).refuse, 'already')
  const { turning, ...rest } = tap(state, 0, 'camera', { on: 'yes' }).state
  const { turning: before, ...same } = run
  assert.deepEqual([turning, rest], [false, same])
  assert.equal(tap(state, 0, 'camera', { on: 'no' }).state.turning, false)
})

test('a phone without a word is slow, and a camera without a body says so: never the one for the other', () => {
  for (const [who, sign] of [['silent', 9], [null, 4], [{ sign: 10 }, 10]]) {
    for (const name of ['meet', 'run', 'rest']) {
      const w = open(running({ step: name }))
      const signs = new Set()
      const says = () => (name === 'meet' ? frame(w)[1][4] : name === 'run' ? frame(w)[1][7] : frame(w)[1][3])
      play(w, { late: 0, who: time => (time < 5_000 ? {} : who), until: () => w.step * STEP > 12_000, each: () => signs.add(says()) })
      assert.deepEqual([...signs], [0, sign], name)
    }
  }
  // Three quarters of a second is a hiccup. Nothing stops and nothing is said.
  const w = open(running())
  play(w, { late: 0, who: time => (time % 3_000 > 2_250 ? 'silent' : {}), until: () => w.step > 600, each: () => assert.deepEqual([w.still, frame(w)[1][7]], [false, 0]) })
})

test('the half second for which the engine keeps the last list is a part of the 1.2 s', async () => {
  const t = await startTable({ folder, players: 1 })
  t.act('p1', 'camera', { on: 'yes' })
  playLiveRound(t, ...camera(t))
  let stood = null
  playLiveRound(t, (id, tick) => (tick < 300 ? { more: [0, 0, 0, 0, 0, 0, 30, 75] } : { more: undefined }), {
    onStep(tick, round) {
      t.wait(STEP)
      const [, [, still]] = JSON.parse(round.frame(0).json).f
      if (still && stood === null) stood = tick
      if (still) assert.equal(still, 9)
      if (tick === 400) t.act('p1', 'camera', { on: 'no' })
    },
  })
  assert.ok(Math.abs((stood - 299) * STEP - 1_200) < 120, `${(stood - 299) * STEP}`)
})

test('nobody for 25 s in one go: the run ends with what was cleared, and goes on to the rest', () => {
  const w = open(running(), 2)
  const { jumps, who } = does(w)
  play(w, { late: 0, jumps, who: time => (time < 30_000 ? who(time) : null) })
  const outcome = over(w)
  assert.equal(outcome.why, 'lost')
  assert.ok(Math.abs(w.step * STEP - 55_000) < 200)
  assert.ok(outcome.cleared >= 2)
  const { state } = advance(running(), { seats: SEATS, now: 0, outcome })
  assert.equal(state.step, 'rest')
  assert.equal(state.runs[0].cleared, outcome.cleared)
})

test('seen again for 0.3 s, the 25 s start over, and a picture that only flickers ends by the 140 s', () => {
  // Never there for long enough to go on.
  const flicker = (gone, there) => play(open(running(), 2), { late: 0, who: time => (time < 5_000 || (time > 7_000 && (time - 7_000) % (gone + there) < there) ? {} : null) })
  const slow = flicker(900, 500)
  assert.equal(over(slow).why, 'time')
  assert.ok(Math.abs(slow.step * STEP - 140_000) < 100)
  assert.equal(over(flicker(2_000, 200)).why, 'lost', 'too short to be somebody')
})

test('coming back for a moment starts the 25 s again', () => {
  const w = open(running(), 2)
  play(w, { late: 0, who: time => (time < 5_000 || (time > 24_000 && time < 26_000) ? {} : null), until: () => w.step * STEP > 45_000 })
  assert.equal(over(w), null)
})

test('the camera is turned off: the pictures again, the runs so far are kept, and the run cut off is no run', () => {
  const runs = [{ by: 'p1', camera: true, cleared: 4, of: 9, kinds: [[2, 3], [1, 3], [1, 3]] }]
  for (const name of ['meet', 'run', 'rest']) {
    const before = running({ step: name, run: 2, runs })
    const { state, window } = act(before, { seats: SEATS, player: SEATS[0], action: { type: 'camera', on: 'no' }, now: 5_000 })
    assert.equal(window, true)
    assert.deepEqual([state.step, state.camera, state.off, state.runs, state.run], ['camera', null, true, runs, name === 'run' ? 1 : 2])
    assert.equal(tv(state, { seats: SEATS }).off, true)
    assert.equal(deadline(state), 185_000)
  }
  const other = act(running(), { seats: SEATS, player: SEATS[1], action: { type: 'camera', on: 'no' }, now: 5_000 })
  assert.equal(other.state.step, 'run', 'nobody turns off somebody else\'s')
})

test("the house's camera is asleep, taken away or turned off in a run: it ends at once, with what was cleared", () => {
  const player = { id: 'house' }
  const before = running({ camera: 'house', run: 2 })
  const ways = {
    away: () => seat(before, { player, change: 'away', now: 0 }),
    removed: () => seat(before, { player, change: 'removed', now: 0 }),
    off: () => act(before, { seats: SEATS, player, action: { type: 'camera', on: 'no' }, now: 0, house: player }),
  }
  for (const [name, how] of Object.entries(ways)) {
    const { state, window } = how()
    assert.deepEqual([state.step, state.closed, window], ['run', true, undefined], `${name}: only the world knows what they have`)
    const w = open(before, 2)
    play(w, { late: 0, ...does(w), until: () => w.cleared >= 2 })
    step(w, {}, () => 0.5, state)
    const outcome = over(w)
    assert.deepEqual([outcome.why, outcome.cleared], ['closed', 2], name)
    const { state: next } = advance(state, { seats: SEATS, now: 5_000, outcome, house: name === 'removed' ? null : { ...player, away: true } })
    assert.deepEqual([next.step, next.camera, next.off, next.closed, next.run, next.runs.at(-1).cleared], ['camera', null, true, false, 2, 2], name)
    // Before the first of them came there's nothing to keep.
    const early = open(before, 2)
    step(early, {}, () => 0.5, state)
    const again = advance(state, { seats: SEATS, now: 5_000, outcome: over(early) }).state
    assert.deepEqual([again.step, again.run, again.runs.length], ['camera', 1, before.runs.length], name)
  }
  const meets = seat(running({ step: 'meet', camera: 'house' }), { player, change: 'away', now: 5_000 })
  assert.deepEqual([meets.state.step, meets.state.off, meets.window], ['camera', true, true])
})

test("a camera that's asleep in the rest: anybody goes on with a thumb, or chooses again", () => {
  const before = running({ step: 'rest', camera: 'house', breathAt: 1_000 })
  const house = { id: 'house', name: 'iPad', doing: 'asleep', away: true }
  const may = (type, fields = {}) => act(before, { seats: SEATS, player: SEATS[1], action: { type, ...fields }, now: 2_000, house })
  assert.equal(phone(before, { seats: SEATS, player: SEATS[1], now: 2_000, house }).lost, true)
  assert.equal(may('again').refuse, 'not-now')
  assert.deepEqual([may('thumb').state.step, may('thumb').state.thumb], ['run', SEATS[1].id])
  assert.equal(may('camera', { on: 'no' }).state.step, 'camera')
  const awake = { ...house, away: false }
  assert.equal(phone(before, { seats: SEATS, player: SEATS[1], now: 2_000, house: awake }).lost, false)
  assert.equal(act(before, { seats: SEATS, player: SEATS[1], action: { type: 'thumb' }, now: 2_000, house: awake }).refuse, 'not-now')
})

test("a house's camera that's added while a player's is on: that one stays for this game, and may still turn", () => {
  const house = { id: 'house', name: 'iPad', doing: 'ready', away: false }
  const turn = (player, on) => act(running(), { seats: SEATS, player, action: { type: 'camera', on }, now: 0, house })
  assert.equal(turn(SEATS[0], 'soon').state.turning, true)
  assert.equal(turn(house, 'soon').refuse, 'already')
  const gone = { ...running(), step: 'camera', camera: null }
  const next = on => act(gone, { seats: SEATS, player: on, action: { type: 'camera', on: 'soon' }, now: 0, house })
  assert.equal(next(SEATS[0]).refuse, 'already', 'then it is the house’s')
  assert.equal(next(house).state.camera, 'house')
})

test("the camera's device is gone: like nobody there, then the pictures, with the run kept", () => {
  const w = open(running(), 2)
  play(w, { late: 0, ...does(w), who: time => (time < 20_000 ? does(w).who(time) : 'silent') })
  const outcome = over(w)
  assert.deepEqual([outcome.why, outcome.quiet], ['lost', true])
  const { state } = advance(running(), { seats: SEATS, now: 0, outcome })
  assert.deepEqual([state.step, state.off, state.runs.length, state.camera], ['camera', true, 1, null])
  for (const name of ['meet', 'rest']) {
    const quiet = play(open(running({ step: name })), { who: () => 'silent' })
    assert.deepEqual(over(quiet), { why: 'gone', quiet: true })
    assert.ok(Math.abs(quiet.step * STEP - 25_000) < 100)
    assert.equal(advance(running({ step: name }), { seats: SEATS, now: 0, outcome: over(quiet) }).state.step, 'camera')
  }
})

test('the camera leaves or goes away in a live step: the round never ends through `seat`', () => {
  for (const name of ['meet', 'run', 'rest']) {
    for (const change of ['left', 'removed', 'away', 'back', 'came']) {
      if (name === 'rest' && ['left', 'removed'].includes(change)) continue // The next test.
      const before = running({ step: name })
      const result = seat(before, { player: SEATS[0], change, seats: SEATS, now: 0 })
      assert.equal(result.window, undefined)
      assert.equal(result.state.step, name)
    }
  }
  // Setting it up, there is nothing running: the buttons are free again.
  const setting = base({ step: 'camera', camera: 'p1' })
  for (const change of ['left', 'removed', 'away']) {
    const { state, window } = seat(setting, { player: SEATS[0], change, now: 7_000 })
    assert.deepEqual([state.camera, state.off, deadline(state), window], [null, true, 187_000, true])
  }
  assert.equal(seat(setting, { player: SEATS[1], change: 'left' }).state.camera, 'p1')
})

test('the camera leaves for good in a rest: the others get the buttons at once, and the runs are kept', async () => {
  const t = await startTable({ folder, players: 2, options: { speed: 'normal' } })
  t.act('p1', 'camera', { on: 'yes' })
  for (let n = 1; t.state().step !== 'rest'; n++) {
    const [steer, more] = camera(t)
    playLiveRound(t, steer, { seed: n, ...more })
  }
  let ticks = 0
  playLiveRound(t, () => null, { onStep: tick => { ticks = tick; if (tick === 60) t.leave('p1') } })
  assert.ok(ticks < 70, `${ticks}`)
  assert.deepEqual([t.state().step, t.state().camera, t.state().runs.length], ['camera', null, 1])
  assert.equal(t.tv().camera, false)
  assert.equal(t.phone('p2').role, null)
  t.act('p2', 'thumb')
  assert.deepEqual([t.state().step, t.state().run], ['run', 2])
})

test('nobody uses a camera for 3 minutes: the game ends, with a true sentence', () => {
  const { state } = advance(base(), { seats: SEATS, now: 1_000 })
  assert.equal(deadline(state), 181_000)
  const after = advance(state, { seats: SEATS, now: 181_000 }).state
  const { moment, standings } = finished(after, { seats: SEATS, early: false })
  assert.equal(moment.text, 'Nobody ran this time')
  assert.deepEqual(standings.map(({ note: text }) => text), SEATS.map(() => 'Ready for next time'))
})

test('no live round lasts 150 s, whatever somebody does', () => {
  // Nobody finds their place.
  const lost = play(open(running({ step: 'meet' })), { who: () => ({ sign: 1 }) })
  assert.equal(over(lost).why, 'late')
  assert.ok(Math.abs(lost.step * STEP - 120_000) < 100)
  // Away for 20 s, back for one, again and again.
  const w = play(open(running(), 4), { late: 0, who: time => (time % 21_000 < 20_000 && time > 5_000 ? null : {}) })
  assert.equal(over(w).why, 'time')
  assert.ok(Math.abs(w.step * STEP - 140_000) < 100)
  assert.equal(advance(running(), { seats: SEATS, now: 0, outcome: over(w) }).state.step, 'rest')
  const rests = play(open(running({ step: 'rest' })), {})
  assert.ok(Math.abs(rests.step * STEP - 45_000) < 100)
  assert.equal(advance(running({ step: 'rest' }), { seats: SEATS, now: 0, outcome: over(rests) }).state.step, 'over')
})

// ---------------------------------------------------------------- meet and rest

test('meet: the place first, then each move once, and none of them is waited for longer than 8 s', () => {
  const quick = open(running({ step: 'meet' }))
  const parts = []
  play(quick, {
    late: 0, jumps: [4_500],
    who: time => (time < 1_000 ? null : time < 2_000 ? { sign: 2 } : quick.part === 3 ? { crouch: 100 } : quick.part === 4 ? { side: 60 } : {}),
    each: () => { if (parts.at(-1) !== quick.part) parts.push(quick.part) },
  })
  assert.deepEqual(parts, [0, 1, 2, 3, 4])
  assert.equal(over(quick).why, 'done')
  assert.ok(quick.step * STEP < 10_000)
  const slow = play(open(running({ step: 'meet' })), {})
  assert.equal(over(slow).why, 'done')
  assert.ok(slow.step * STEP > 24_000 && slow.step * STEP < 28_000, `${slow.step * STEP}`)
})

test('meet: down before "Duck!" is said is no "Duck!"', () => {
  const w = open(running({ step: 'meet' }))
  let waited = 0
  play(w, { late: 0, who: () => (w.part === 1 && w.inPart < 20 ? { crouch: 100 } : {}), until: () => w.part === 4, each: () => { if (w.part === 3 && w.done === 0) waited += STEP } })
  assert.ok(waited > 7_500, `${waited}`)
})

test('meet: the dip before a jump is no "Duck!"', () => {
  const w = open(running({ step: 'meet' }))
  let wasDone = false
  play(w, { late: 0, who: time => ({ crouch: w.part === 3 && time % 1_000 < 170 ? 100 : 0 }), each: () => { wasDone ||= w.part === 3 && w.done > 0 } })
  assert.equal(wasDone, false)
})

test('meet: a step to the side is no reason for "Step to the middle", and the clock waits for somebody who left', () => {
  const w = open(running({ step: 'meet' }))
  play(w, { late: 0, who: () => ({ sign: w.part === 0 ? 0 : 3 }), each: () => assert.ok(w.part === 0 || w.sign === 0) })
  const away = open(running({ step: 'meet' }))
  play(away, { late: 0, who: time => (time < 3_000 ? {} : null), until: () => away.step * STEP > 20_000 })
  assert.equal(away.part, 2)
  assert.equal(frame(away)[1][3], 4)
})

test('meet: feet, head, nearer and the middle are asked for 6 s at the most, and whoever is seen then goes on', () => {
  for (const sign of [2, 3, 7, 8]) {
    const w = open(running({ step: 'meet' }))
    play(w, { late: 0, who: () => ({ sign }), until: () => w.part === 1, each: () => { if (w.step === 30) assert.equal(frame(w)[1][3], sign) } })
    assert.ok(Math.abs(w.step * STEP - 6_700) < 100, `${sign}: ${w.step * STEP}`)
    assert.deepEqual([frame(w)[1][3], frame(w)[1][4]], [0, sign], 'not asked for any more, and still said to be so')
    assert.equal(over(play(w, { who: () => ({ sign }) })).why, 'done')
  }
  // One after the other: 6 s for all of them together.
  const w = open(running({ step: 'meet' }))
  play(w, { late: 0, who: time => ({ sign: [2, 3, 7, 8][Math.floor(time / 1_000) % 4] }), until: () => w.part === 1 })
  assert.ok(Math.abs(w.step * STEP - 6_700) < 100)
  // What makes it impossible waits for as long as it takes.
  for (const [who, sign] of [[{ sign: 1 }, 1], [null, 4], [{ sign: 5 }, 5], [{ sign: 10 }, 10], ['silent', 9]]) {
    const waits = open(running({ step: 'meet' }))
    play(waits, { late: 0, who: () => who, until: () => waits.step * STEP > 20_000 })
    assert.deepEqual([waits.part, frame(waits)[1][3]], [0, sign])
  }
})

test('whoever is turned away steers nothing, whatever the numbers say, and is still in the mirror', () => {
  const turned = { sign: 10, side: 90, crouch: 100, lean: 60, left: 80, right: 80, joints: BODY }
  for (const name of ['meet', 'run', 'rest']) {
    const w = open(running({ step: name }))
    play(w, { late: 0, who: time => (time < 1_000 ? {} : turned), until: () => w.step * STEP > 4_000, each: () => assert.deepEqual(frame(w)[2].slice(0, 5), [0, 0, 0, 0, 0], name) })
    assert.equal(frame(w)[2][7], 0, name)
    assert.deepEqual(frame(w)[4], [75, ...BODY], name)
  }
  // Both arms up with the back to the TV don't start the next run.
  const rest = open(running({ step: 'rest' }))
  play(rest, { late: 0, who: () => ({ ...turned, side: 0, crouch: 0, left: 100, right: 100 }), until: () => rest.step * STEP > 14_000, each: () => assert.equal(rest.hold, 0) })
})

test('meet: before the first word nothing is wrong yet, and a line with gaps is not called good', () => {
  const w = open(running({ step: 'meet' }))
  play(w, { late: 0, who: () => 'silent', until: () => w.step === 30 })
  assert.deepEqual([frame(w)[1].slice(3), frame(w)[4]], [[0, 0, 0], []])
  play(w, { late: 0, until: () => w.part === 1 })
  assert.equal(frame(w)[1][5], 0)
  const gaps = open(running({ step: 'meet' }))
  play(gaps, { late: 0, who: time => (time > 500 && time < 1_000 ? 'silent' : {}), until: () => gaps.part === 1 })
  assert.equal(frame(gaps)[1][5], 1)
  play(gaps, { late: 0, until: () => gaps.part === 2 && gaps.inPart > 60 })
  assert.equal(frame(gaps)[1][5], 0, 'three good seconds later it is')
})

test('the mirror: every live frame ends with the picture’s width and the outline, and nobody but the TV gets it', async () => {
  for (const name of ['meet', 'run', 'rest']) {
    const w = open(running({ step: name }))
    const mirror = () => frame(w)[4]
    assert.deepEqual(mirror(), [])
    play(w, { late: 0, who: () => ({ joints: BODY }), until: () => w.step === 10 })
    assert.deepEqual(mirror(), [75, ...BODY], name)
    play(w, { late: 0, who: () => null, until: () => w.step === 20 })
    assert.deepEqual(mirror(), [75], 'nobody in it')
    play(w, { late: 0, who: () => 'silent', until: () => w.step === 30 })
    assert.deepEqual(mirror(), [], 'not a word')
    assert.equal(over(w), null)
  }
  assert.deepEqual(frame(open(running({ camera: null, thumb: 'p1' })))[4], [])

  // The real room, with somebody whose outline is easy to find again.
  const t = await startTable({ folder, players: 2 })
  t.act('p1', 'camera', { on: 'yes' })
  const mark = [87, 91]
  const joints = [...mark, ...BODY.slice(2)]
  let frames = 0
  playLiveRound(t, () => ({ more: [0, 0, 0, 0, 0, 0, 30, 75, ...joints] }), {
    onStep(tick, round) {
      const { json } = round.frame(0)
      if (json.includes(mark.join())) frames += 1
      assert.equal(pictureFrom(t.room.getState(), 'frame', json), null, 'off the island')
      for (const said of [round.note('p1'), round.note('p2'), JSON.stringify([t.phone('p1'), t.phone('p2'), t.tv()])]) assert.doesNotMatch(said, /87,91/)
    },
  })
  assert.ok(frames > 100)
  assert.doesNotMatch(JSON.stringify([...t.state().runs, t.state()]), /87,91/)
})

test('meet that takes too long comes once more, and then the game ends', () => {
  const outcome = { why: 'late', quiet: false }
  const again = advance(running({ step: 'meet', meets: 1 }), { seats: SEATS, now: 0, outcome }).state
  assert.deepEqual([again.step, again.meets], ['meet', 2])
  assert.equal(advance(again, { seats: SEATS, now: 0, outcome }).state.step, 'over')
})

test('rest: both arms up for a second begins the next run, but not before 10 s, with one arm, or after the last', () => {
  const up = (pose, more = {}) => over(play(open(running({ step: 'rest', ...more })), { late: 0, who: () => pose }))
  const w = play(open(running({ step: 'rest' })), { late: 0, who: () => ({ left: 80, right: 75 }) })
  assert.equal(over(w).why, 'again')
  assert.ok(Math.abs(w.step * STEP - 11_000) < 100)
  assert.equal(up({ left: 100 }).why, 'enough')
  assert.equal(up({ left: 74, right: 100 }).why, 'enough')
  assert.equal(up({ left: 100, right: 100 }, { run: RUNS }).why, 'enough')
  const short = play(open(running({ step: 'rest' })), { late: 0, who: time => (time % 1_400 < 900 ? { left: 99, right: 99 } : {}) })
  assert.equal(over(short).why, 'enough', 'a second in one go')
})

// ---------------------------------------------------------------- taps, skips, words

const tap = (state, i, type, fields = {}, now = 0) => act(state, { seats: SEATS, player: SEATS[i], action: { type, ...fields }, now })

test('the first device is the camera: getting ready, then meet, and nobody else gets in between', () => {
  const soon = tap(base(), 1, 'camera', { on: 'soon' }).state
  assert.deepEqual([soon.step, tv(soon, { seats: SEATS }).soon, tv(soon, { seats: SEATS }).camera], ['camera', true, false])
  assert.equal(tap(soon, 0, 'camera', { on: 'soon' }).refuse, 'already')
  assert.equal(tap(soon, 0, 'camera', { on: 'yes' }).refuse, 'already')
  assert.equal(tap(soon, 0, 'thumb').refuse, 'already')
  assert.equal(phone(soon, { seats: SEATS, player: SEATS[1], now: 0 }).role, 'camera')
  assert.equal(phone(soon, { seats: SEATS, player: SEATS[0], now: 0 }).cameraId, 'p2')
  const yes = tap(soon, 1, 'camera', { on: 'yes' })
  assert.deepEqual([yes.state.step, yes.window], ['meet', true])
  assert.equal(tv(yes.state, { seats: SEATS }).camera, true)
  assert.equal(tap(yes.state, 1, 'camera', { on: 'yes' }).state, yes.state, 'said twice')
  const no = tap(soon, 1, 'camera', { on: 'no' })
  assert.deepEqual([no.state.camera, no.window], [null, true], 'and a "soon" that comes twice is too late now')
  assert.deepEqual(actions.camera.fields.on.words, ['soon', 'yes', 'no'])
})

test('a thumb goes straight to 3-2-1, and in a rest it is whoever taps that runs next', () => {
  const run = tap(base(), 0, 'thumb').state
  assert.deepEqual([run.step, run.thumb, run.run], ['run', 'p1', 1])
  const resting = { ...run, step: 'rest', breathAt: 4_000 }
  assert.equal(tap(resting, 1, 'thumb', {}, 3_900).refuse, 'not-now')
  assert.deepEqual([tap(resting, 1, 'thumb', {}, 4_000).state.thumb, tap(resting, 1, 'thumb', {}, 4_000).state.run], ['p2', 2])
  assert.equal(tap(resting, 1, 'again', {}, 4_000).state.thumb, 'p1', 'the same one again, from any phone')
  assert.equal(tap(resting, 0, 'again', {}, 3_900).refuse, 'not-now', 'a breath first')
  assert.equal(tap(running({ step: 'rest' }), 1, 'thumb', {}, 60_000).refuse, 'not-now', 'a camera runs on')
  assert.equal(tap(running({ step: 'rest' }), 1, 'again', {}, 60_000).state.step, 'run')
  for (const type of ['thumb', 'again']) assert.equal(tap({ ...resting, run: RUNS }, 0, type, {}, 60_000).refuse, 'not-now')
  for (const type of ['thumb', 'again']) assert.equal(tap(run, 0, type).refuse, 'not-now')
})

test('a little thumb gets four to practise with', () => {
  const many = (state, seats) => world(state, { seats, random: mulberry32(1) }).things.filter(({ practice }) => practice).length
  const tap = (state, seats, type) => act(state, { seats, player: seats[0], action: { type }, now: 60_000 }).state
  const little = SEATS.map(one => ({ ...one, little: true }))
  assert.equal(many(tap({ ...base(), step: 'camera' }, little, 'thumb'), little), 4)

  // One phone from hand to hand: what counts is whose turn it is, and not whose phone it is.
  const house = [{ ...SEATS[0], person: 'h0', phone: true }, { ...SEATS[1], person: 'h1', phone: false, little: true }]
  const first = tap({ ...start({ seats: house, options: { moves: 'jump', speed: 'easy' }, now: 0 }).state, step: 'camera' }, house, 'thumb')
  const second = tap({ ...first, step: 'rest', breathAt: 0, turns: { ...first.turns, had: { p1: 1, p2: 0 } } }, house, 'again')
  const third = tap({ ...second, step: 'rest', breathAt: 0, turns: { ...second.turns, had: { p1: 1, p2: 1 } } }, house, 'again')
  assert.deepEqual([first, second, third].map(state => [state.thumb, state.up[0], many(state, house)]), [['p1', 'p1', 2], ['p1', 'p2', 4], ['p1', 'p1', 2]])
})

test('Skip goes on from everywhere, and only where there is somewhere to go', () => {
  const next = (state, by = 'operator') => { const result = skip(state, { by, now: 0, seats: SEATS }); return result.refuse ?? result.state.step }
  assert.equal(next(base()), 'camera')
  assert.equal(next(base({ step: 'camera' })), 'not-now')
  assert.equal(next(base({ step: 'camera', camera: 'p1' })), 'not-now', 'its first picture has not come')
  assert.equal(next(running({ step: 'meet' })), 'run')
  assert.equal(next(running()), 'rest')
  assert.equal(next(running({ step: 'rest' })), 'run')
  assert.equal(next(running({ step: 'rest', run: RUNS })), 'over')
  // Nobody to run.
  const alone = { step: 'rest', camera: null, thumb: null }
  assert.equal(next(running(alone)), 'not-now')
  assert.equal(next(running({ ...alone, thumb: 'gone' })), 'not-now')
  assert.equal(next(running({ ...alone, thumb: 'p2' })), 'run')
  assert.equal(next(running({ ...alone, run: RUNS })), 'over')
  const away = SEATS.map(one => ({ ...one, away: true }))
  assert.equal(skip(running({ step: 'rest' }), { by: 'crown', now: 0, seats: away }).refuse, 'not-now')
  assert.equal(act(running({ ...alone, thumb: 'p2' }), { seats: away, player: SEATS[0], action: { type: 'again' }, now: 60_000 }).refuse, 'not-now')
})

test('a camera that never gets ready lets go after 90 s, and everybody can choose for 3 minutes again', () => {
  const soon = tap(base(), 1, 'camera', { on: 'soon' }, 10_000).state
  assert.equal(deadline(soon), 100_000)
  assert.equal(deadline(tap(soon, 1, 'camera', { on: 'soon' }, 60_000).state), 100_000, 'said again, it gets no longer')
  assert.equal(tap(soon, 1, 'thumb', {}, 20_000).state.step, 'run', 'whoever set it up may change their mind')
  const { state, window } = advance(soon, { seats: SEATS, now: 100_000 })
  assert.deepEqual([state.step, state.camera, state.off, deadline(state), window], ['camera', null, true, 280_000, true])
  assert.equal(advance(state, { seats: SEATS, now: 280_000 }).state.step, 'over')
})

test('after a "soon" that was let go, the same phone can say "soon" again in the real room', async () => {
  const letGo = {
    'it went away': t => { t.lock('p1'); t.wait(11_000); t.unlock('p1') },
    'it said no': t => t.act('p1', 'camera', { on: 'no' }),
    '90 s were over': t => t.wait(91_000),
  }
  for (const [name, how] of Object.entries(letGo)) {
    const t = await startTable({ folder, players: 2 })
    for (let i = 0; i < 3; i++) {
      assert.ok(t.act('p1', 'camera', { on: 'soon' }).ok)
      assert.equal(t.state().camera, 'p1', `${name}, ${i + 1}`)
      how(t)
      assert.deepEqual([t.state().step, t.state().camera], ['camera', null], name)
    }
  }
})

test('a camera that is there is ended by nobody else, and "Choose the camera again" works once it is away', async () => {
  const t = await startTable({ folder, players: 2 })
  assert.ok(t.act('p1', 'camera', { on: 'soon' }).ok)
  assert.ok(t.act('p1', 'camera', { on: 'yes' }).ok)
  t.skip()
  t.skip()
  assert.deepEqual([t.state().step, t.act('p2', 'camera', { on: 'no' }).code], ['rest', 'not-now'])
  t.lock('p1')
  t.wait(11_000)
  assert.ok(t.act('p2', 'camera', { on: 'no' }).ok)
  assert.deepEqual([t.state().step, t.state().camera], ['camera', null])
})

test('after the last run a camera is turned off or lost: the rest goes on without it, and nothing runs a seventh time', () => {
  const runs = Array.from({ length: RUNS }, () => ({ by: 'p1', camera: true, cleared: 4, of: 9, kinds: [[2, 3], [1, 3], [1, 3]] }))
  const last = running({ step: 'rest', run: RUNS, runs, shown: true, breathAt: 20_000 })
  const isQuiet = ({ state, window }, name) => {
    assert.deepEqual([state.step, state.camera, state.on, state.runs.length, window], ['rest', null, false, RUNS, true], name)
    assert.deepEqual([tv(state, { seats: SEATS }).camera, tv(state, { seats: SEATS }).last], [false, true])
    for (const type of ['thumb', 'again']) for (const i of [0, 1]) assert.equal(tap(state, i, type, {}, 99_000).refuse, 'not-now')
    assert.equal(tap(state, 1, 'camera', { on: 'soon' }, 99_000).refuse, 'not-now')
    assert.equal(skip(state, { seats: SEATS, by: 'crown', now: 99_000 }).state.step, 'over')
    return state
  }
  const off = isQuiet(tap(last, 0, 'camera', { on: 'no' }, 14_000), 'no')
  assert.equal(off.breathAt, 20_000, 'as long as it was')
  const w = play(open(off), {})
  assert.ok(Math.abs(w.step * STEP - 6_000) < 100)
  assert.equal(advance(off, { seats: SEATS, now: 20_000, outcome: over(w) }).state.step, 'over')
  for (const change of ['left', 'removed', 'away']) isQuiet(seat(last, { player: SEATS[0], change, now: 14_000 }), change)
  // Not a word from it in the rest, or at the end of the run before.
  const silent = play(open(last), { who: time => (time < 2_000 ? {} : 'silent') })
  assert.ok(Math.abs(silent.step * STEP - 5_100) < 200, `${silent.step * STEP}`)
  isQuiet(advance(last, { seats: SEATS, now: 15_000, outcome: over(silent) }), 'silent')
  const cut = running({ run: RUNS, runs: runs.slice(1) })
  isQuiet(advance(cut, { seats: SEATS, now: 0, outcome: { why: 'lost', quiet: true, cleared: 1, of: 2, kinds: [[1, 1], [0, 1], [0, 0]] } }), 'lost')
  // Whatever says "run" there, there isn't one.
  assert.equal(advance(last, { seats: SEATS, now: 0, outcome: { why: 'again', quiet: false } }).state.step, 'over')
})

test('"Arms and leaning" has its own words with a camera, and a thumb keeps the usual ones', () => {
  const view = more => tv(running({ moves: 'arms', ...more }), { seats: SEATS })
  assert.deepEqual([view().moves, view().phase], ['arms', 'arms-run'])
  assert.deepEqual([view({ camera: null, thumb: 'p1' }).moves, view({ camera: null, thumb: 'p1' }).phase], ['jump', 'thumb-run'])
  assert.equal(tv(running(), { seats: SEATS }).phase, undefined)
  const run = (camera, ...kinds) => [{ camera, cleared: 6, of: 9, kinds }]
  assert.equal(lineFor(run(true, [3, 3], [2, 3], [1, 3]), 'arms'), 'Strong arms!')
  assert.equal(lineFor(run(true, [1, 3], [3, 3], [2, 3]), 'arms'), 'Best bow!')
  assert.equal(lineFor(run(true, [1, 3], [2, 3], [3, 3]), 'arms'), 'Great leaning!')
  assert.equal(lineFor(run(false, [3, 3], [2, 3], [1, 3]), 'arms'), 'Super jumper!')
})

test('one friendly line, and it is true', () => {
  const run = (cleared, of, ...kinds) => ({ cleared, of, kinds })
  assert.equal(lineFor([run(12, 12, [4, 4], [4, 4], [4, 4])]), 'Nothing stopped you!')
  assert.equal(lineFor([{ ...run(12, 12, [4, 4], [4, 4], [4, 4]), hits: 1 }]), 'Practice worked!', 'one of those did')
  // Somebody who stood still under everything, in a run as it is.
  const still = over(play(open(running())))
  assert.equal(lineFor(advance(running(), { seats: SEATS, now: 0, outcome: still }).state.runs), 'Brave runner!')
  assert.equal(lineFor([run(3, 9, [1, 3], [1, 3], [1, 3]), run(5, 9, [1, 3], [3, 3], [1, 3])]), 'Your best run yet!')
  assert.equal(lineFor([run(6, 9, [3, 3], [2, 3], [1, 3])]), 'Super jumper!')
  assert.equal(lineFor([run(6, 9, [1, 3], [3, 3], [2, 3])]), 'Best ducker!')
  assert.equal(lineFor([run(6, 9, [1, 3], [2, 3], [3, 3])]), 'Quick stepper!')
  assert.equal(lineFor([run(1, 9, [1, 3], [0, 3], [0, 3])]), 'You got past 1!')
  assert.equal(lineFor([run(0, 9, [0, 3], [0, 3], [0, 3])]), 'Brave runner!')
  assert.equal(lineFor([run(0, 0, [0, 0], [0, 0], [0, 0])]), 'Brave runner!')
})

test('a note for everybody at the end, also for somebody who left and somebody who only watched', () => {
  const runs = [
    { by: 'p1', camera: true, cleared: 7, of: 9, kinds: [] },
    { by: 'p2', camera: false, cleared: 9, of: 12, kinds: [] },
    { by: 'p2', camera: false, cleared: 4, of: 12, kinds: [] },
  ]
  const { moment, standings } = finished(running({ step: 'over', runs }), { seats: SEATS, early: false })
  assert.deepEqual(standings.map(({ note: text }) => text), ['Was the camera', 'Best run: 9', 'Cheered along'])
  assert.deepEqual(moment, { title: 'Best run: 9!', text: '3 runs on the pier', ids: ['p2'] })
  assert.deepEqual(finished(running({ runs }), { seats: SEATS.slice(0, 1), early: true }).moment.ids, [])
  assert.equal(finished(running(), { seats: SEATS, early: true }), null, 'stopped before anybody ran')
})

test('what the thumb hears: how many, hits, what to do in the practice, and that it is over', () => {
  for (const [little, many] of [[false, 2], [true, 4]]) {
    const seats = SEATS.map(one => ({ ...one, little }))
    const w = world(running({ camera: null, thumb: 'p1', little }), { seats, random: mulberry32(3) })
    const heard = []
    const asked = new Set()
    // They only look: every one of the practice bumps, and none of them counts.
    play(w, { until: () => heard.at(-1) === 5, each: () => {
      const [cleared, hits, hint] = note(w, 'p1')
      assert.equal(hint === 5, frame(w)[1][8] === 0, 'at the same moment as on the TV')
      if (heard.at(-1) !== hint) heard.push(hint)
      if (hint > 0 && hint < 5) asked.add(w.things.find(({ state }) => state === COMING).n)
      assert.deepEqual([cleared, hits], [0, w.hits])
    } })
    assert.deepEqual([w.hits, w.of, asked.size, heard[0], heard.at(-1)], [many, 0, many, 0, 5], `${heard}`)
    assert.ok(heard.slice(0, -1).every(hint => hint < 5), `${heard}`)
    assert.equal(note(w, 'p2'), null)
  }
  assert.equal(note(open(running()), 'p1'), null, 'a camera has its own page')
})

// ---------------------------------------------------------------- whole games in the real room

// The table's clock stands still during a live round, and a rest needs it.
const tapsOn = (t, who, type) => tick => {
  t.wait(STEP)
  if (t.state()?.step === 'rest' && tick > 130) t.act(who, type)
}

test('a whole game by thumb: six runs, whoever wants, and then it ends by itself', async () => {
  const t = await startTable({ folder, players: 3, options: { speed: 'fast' } })
  assert.equal(t.phone('p2').step, 'camera', 'the buttons are there from the first moment')
  assert.ok(t.act('p2', 'thumb').ok)
  const runners = []
  for (let n = 0; t.room.getState().status === 'playing'; n++) {
    assert.ok(n < 20)
    if (t.state().step === 'run') runners.push(t.state().thumb)
    const taps = n % 4 === 1 ? tapsOn(t, 'p3', 'thumb') : tapsOn(t, 'p1', 'again')
    playLiveRound(t, () => ({ x: 0, y: 0.9, down: false }), { seed: n + 1, onStep: taps })
  }
  assert.equal(runners.length, RUNS)
  assert.deepEqual([...new Set(runners)].sort(), ['p2', 'p3'])
  assert.equal(t.view().standings.every(({ note: text }) => typeof text === 'string' && text.length > 0), true)
})

// What the camera page sends, through the real engine: it looks at the TV's frame and does each move.
function camera(t, { stopsAt = Infinity } = {}) {
  let round = null
  const steer = (id, tick) => {
    if (id !== 'p1' || tick > stopsAt) return null
    const f = round ? JSON.parse(round.frame(0).json).f : null
    const pose = [0, 0, 0, 0, 10, 10, 30, 75, ...BODY]
    let down = false
    if (f?.[0] === 1 && f[1][1] > 20) {
      down = f[1][0] === 2 && f[1][1] < 26
      if (f[1][0] === 3) pose[2] = 100
      if (f[1][0] === 4) pose[1] = 80
    }
    for (let i = 0; f?.[0] === 2 && i < f[3].length; i += 6) {
      const [, kind, block, at] = f[3].slice(i)
      const until = at - f[1][0]
      if (kind === LOG && until > 2 && until <= 6) down = true
      if (kind === BRANCH && Math.abs(until) < 12) pose[2] = 100
      if (kind === BARREL && Math.abs(until) < 14) pose[1] = -block * 90
    }
    if (f?.[0] === 3) pose[4] = pose[5] = 95
    return { more: pose, down }
  }
  return [steer, { onStep(tick, now) { round = now; t.wait(STEP) } }]
}

test('a whole game by camera through the real engine: every move counts, and both arms up begins each run', async () => {
  const t = await startTable({ folder, players: 2, options: { speed: 'normal' } })
  t.act('p1', 'camera', { on: 'soon' })
  t.act('p1', 'camera', { on: 'yes' })
  const steps = []
  for (let n = 1; t.room.getState().status === 'playing'; n++) {
    assert.ok(n < 20)
    steps.push(t.state().step)
    const [steer, more] = camera(t)
    const outcome = playLiveRound(t, steer, { seed: n, ...more })
    if (steps.at(-1) === 'run') assert.deepEqual([outcome.why, outcome.cleared], ['done', outcome.of])
  }
  assert.deepEqual(steps, ['meet', ...Array.from({ length: RUNS }, () => ['run', 'rest']).flat()])
})

test('the camera falls silent in the middle: 25 s later the pictures are back, and the run is kept', async () => {
  const t = await startTable({ folder, players: 2 })
  t.act('p1', 'camera', { on: 'yes' })
  playLiveRound(t, ...camera(t))
  const [steer, more] = camera(t, { stopsAt: 900 })
  const outcome = playLiveRound(t, steer, more)
  assert.deepEqual([outcome.why, outcome.quiet], ['lost', true])
  assert.deepEqual([t.state().step, t.state().off, t.state().runs.length], ['camera', true, 1])
})

test('the runner leaves in the middle: the run goes on without anybody, ends, and somebody else can run', async () => {
  const t = await startTable({ folder, players: 2 })
  t.act('p2', 'thumb')
  const outcome = playLiveRound(t, () => null, { onStep: tick => { if (tick === 200) t.leave('p2') } })
  assert.equal(outcome.why, 'lost')
  assert.deepEqual([t.state().step, t.state().thumb], ['rest', null])
  assert.equal(t.phone('p1').role, 'watch')
  playLiveRound(t, () => null, { onStep: tapsOn(t, 'p1', 'thumb') })
  assert.deepEqual([t.state().step, t.state().thumb], ['run', 'p1'])
})

test('a pause in the middle of a run by thumb: a phone that is gone for a while', async () => {
  const t = await startTable({ folder, players: 1 })
  t.act('p1', 'thumb')
  let stood = false
  const outcome = playLiveRound(t, () => ({ x: 0, y: 0, down: false }), {
    onStep(tick, round) {
      t.wait(STEP)
      if (tick === 300) t.lock('p1')
      if (tick === 900) t.unlock('p1')
      stood ||= JSON.parse(round.frame(0).json).f[1][1] === 9
    },
  })
  assert.equal(outcome.why, 'done')
  assert.ok(stood)
})

test('somebody who comes late sees the button before a run, and watches in one', async () => {
  const t = await startTable({ folder, players: 1 })
  const late = t.join()
  assert.deepEqual([t.phone(late).step, t.phone(late).role], ['camera', null])
  t.act('p1', 'thumb')
  const later = t.join()
  assert.deepEqual([t.phone(later).step, t.phone(later).role], ['run', 'watch'])
})
