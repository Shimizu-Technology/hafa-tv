import assert from 'node:assert/strict'
import test from 'node:test'
import { createLiveClock, MAX_FRAME_BYTES, STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { DODGE, DUCK, FREEZE, LEAN, MOVES, POP, lookAt } from './moves.mjs'
import { AWAY, BOSS, BOSS_AT, HIT, MAX_TURNS, MIN_TURNS, MISS, PARADE, PARADE_AT, PAYOFF_MS, SECONDS, WIPE_MS,
  begin, play, show } from './rules.mjs'

const folder = new URL('.', import.meta.url)

function roundAt(seed, speed) {
  const round = begin({ people: 2, random: mulberry32(seed) })
  for (let at = STEP_MS; at < SECONDS * 1000 + 10; at += STEP_MS) {
    const card = round.current
    if (card.resolved === null) for (const [i, lane] of card.lanes.entries()) {
      const took = card.kind === FREEZE ? 5150 : speed + i * 220
      if (speed !== Infinity && at >= card.since + took + 250) Object.assign(lane, { hit: true, took })
    }
    play(round, [], { at })
  }
  return round
}

test('quick rooms get extra cards and the boss calls four moves they played', () => {
  const covered = new Set(), orders = new Set(), pace = []
  for (let seed = 1; seed <= 30; seed++) {
    const rounds = [roundAt(seed, 2110), roundAt(seed, 3550), roundAt(seed, Infinity)]
    assert.ok(rounds[0].cards.length > rounds[2].cards.length)
    pace.push(rounds.map(round => round.cards.length))
    for (const round of rounds) {
      assert.ok(round.cards.length >= MIN_TURNS && round.cards.length <= MAX_TURNS, round.cards.length)
      for (const [i, card] of round.cards.entries()) {
        const previous = round.cards[i - 1]
        if (!previous) continue
        assert.notEqual(card.kind, previous.kind)
        assert.ok(card.since - previous.resolved <= PAYOFF_MS + WIPE_MS + STEP_MS + 0.01)
      }
      assert.equal(round.boss.length, 4)
      assert.equal(round.boss[0].since, BOSS_AT)
      assert.ok(round.boss.at(-1).until < PARADE_AT)
      const kinds = round.cards.map(card => card.kind)
      assert.equal(new Set(round.boss.map(card => card.kind)).size, 4)
      assert.ok(round.boss.every(card => kinds.includes(card.kind)))
      assert.equal(show(round)[1], PARADE)
      kinds.forEach(kind => covered.add(kind))
    }
    orders.add(rounds[2].cards.map(card => card.kind).join())
    assert.equal(rounds[2].shells, 5)
    assert.ok(rounds[2].cards.every(card => card.outcome === AWAY))
  }
  assert.equal(orders.size, 30)
  assert.equal(covered.size, MOVES.length)
  assert.ok(pace.some(([quick, slow]) => quick > slow))
})

test('a missed card returns slower in its other version, and the round never runs out of coconuts early', () => {
  const round = begin({ people: 1, random: mulberry32(2) })
  for (let at = STEP_MS; at <= 90_010; at += STEP_MS) {
    for (const lane of round.current.lanes) Object.assign(lane, { eligible: true, span: 700, at })
    play(round, [{ here: true, seenAt: -Infinity }], { at })
  }
  assert.ok(round.cards.length >= MIN_TURNS && round.cards.length <= MAX_TURNS)
  assert.equal(round.shells, 0)
  assert.equal(round.score, 0)
  assert.ok(round.cards.every(card => card.outcome === MISS))
  assert.equal(show(round)[1], PARADE)
  const retry = round.cards.find(card => card.retry)
  const first = round.cards.find(card => card.kind === retry.kind)
  assert.ok(retry.until - retry.since > first.until - first.since)
  assert.ok(retry.n - first.n > 1)
  assert.notEqual(retry.variant, first.variant)
  assert.ok(round.cards.filter(card => card.retry).length <= 3)
})

test('a late shared hit pays off at once and keeps the slowest player’s time for later cards', () => {
  const round = begin({ people: 2, random: mulberry32(63) })
  let last
  for (let at = STEP_MS; at <= 65_000; at += STEP_MS) {
    const card = round.current
    if (card.resolved === null) {
      const late = card.kind === FREEZE ? 5050 : card.n === 0 ? 3980 : 3760
      if (at >= card.since + late + 360) {
        Object.assign(card.lanes[0], { hit: true, took: 2150 })
        Object.assign(card.lanes[1], { hit: true, took: late })
      }
    }
    play(round, [], { at })
    if (card.resolved === at) last = card
    if (round.current !== card && round.current.n >= 6) {
      const next = round.current
      assert.ok(next.until - next.since >= 3760 + 670, next.until - next.since)
      assert.equal(last.outcome, HIT)
      assert.ok(next.since - last.resolved < PAYOFF_MS + WIPE_MS + STEP_MS + 0.01)
      return
    }
  }
  assert.fail('the later card did not start')
})

async function ready(people = 1) {
  const t = await startTable({ folder, players: 3, options: { people: people === 2 ? 'two' : 'one' } })
  openCamera(t)
  const hello = playBodyRound(t, { a: () => ({}), b: people === 2 ? () => ({ sits: true }) : null })
  assert.equal(hello.why, 'done')
  assert.equal(t.state().step, 'play')
  return t
}

test('live runner resumes after a TV reconnect, a server pause and 17 seconds with neither player seen', async t => {
  const table = await ready(2)
  const sends = newCamera({ count: 2, age: 500 })
  let now = 0, newest, ending, sent = 0, bytes = 0, reconnects = 0, startedAgain = false
  let tvHere = true, paused = false, resumed = false, boss = false
  const clock = createLiveClock({
    now: () => now, random: mulberry32(912), autoTimer: false,
    tv: {
      here: () => tvHere,
      unsent: () => 0,
      send(event, json) {
        if (event === 'scene') reconnects++
        if (event === 'frame') bytes = Math.max(bytes, Buffer.byteLength(json))
        newest = JSON.parse(json).f
        if (newest[1][1]) paused = true
        else if (paused) resumed = true
        boss ||= newest[4][1] === BOSS
        return true
      },
    },
    finish: outcome => { ending = outcome },
  })
  clock.sync(table.room)
  for (let tick = 0; !ending && tick < 4000; tick++) {
    const wall = tick * STEP_MS
    now += STEP_MS + 0.001
    if (tick === 430) now += 17_000 // Only the base's limited catch-up runs after a process standstill.
    tvHere = wall < 17_000 || wall >= 25_000
    if (tvHere && wall >= 25_000 && !startedAgain) { startedAgain = true; clock.newScreen() }
    if (tick % 2 === 0) {
      const a = wall >= 29_000 && wall < 46_000 ? null : {}
      const b = wall >= 15_000 && wall < 46_000 ? null : { sits: true }
      const more = sends(a, b)
      assert.equal(clock.input(table.state().camera, 'test', {
        round: table.room.getState().stageNumber, n: ++sent, x: null, y: null, button: 0, more,
      }, now), null)
    }
    clock.tick()
  }
  assert.ok(ending, 'the live runner ended')
  assert.equal(ending.error, undefined)
  assert.equal(ending.outcome.why, 'done')
  assert.equal(newest[1][0], SECONDS * 30)
  assert.equal(newest[4][1], PARADE)
  assert.ok(paused && resumed && boss)
  assert.ok(reconnects >= 2, reconnects)
  assert.ok(bytes > 0 && bytes <= MAX_FRAME_BYTES, bytes)
  t.diagnostic(`Live runner max frame with two people: ${bytes} bytes`)
})

test('camera Stop still exits promptly after play has begun', async () => {
  const t = await ready()
  const outcome = playBodyRound(t, {
    a: () => ({}),
    onStep(numbers) {
      if (numbers[1][0] === 60) assert.ok(t.act('p1', 'camera', { on: 'no' }).ok)
    },
  })
  assert.equal(outcome.why, 'closed')
  assert.ok(outcome.result)
})

test('a fresh TV draws every scene below budget, including two seen places and the finale', async t => {
  const table = await ready(2)
  const samples = []
  const added = new Set()
  let maxFrame = 0
  playBodyRound(table, {
    a: () => ({}), b: () => ({ sits: true }),
    onStep(numbers, tick, round) {
      const data = numbers[4]
      const key = `${data[0]}/${data[1]}`
      maxFrame = Math.max(maxFrame, Buffer.byteLength(round.frame(tick - 1).json))
      if (numbers[1][0] >= 1 && !added.has(key)) {
        samples.push(numbers)
        added.add(key)
      }
    },
  })
  assert.ok(maxFrame <= MAX_FRAME_BYTES)
  const during = await ready(2)
  let maxDrawn = 0
  for (const numbers of samples) {
    const page = await pretendBodyTv(folder)
    page.paint(during, numbers)
    maxDrawn = Math.max(maxDrawn, page.draws)
    assert.ok(page.draws < 1500, `${numbers[4][0]}/${numbers[4][1]}: ${page.draws}`)
    page.panel.unmount()
  }
  t.diagnostic(`First-frame drawing calls: ${maxDrawn}; largest two-person live frame: ${maxFrame} bytes`)
})

test('two places contribute to one score, and a place with no current pictures loses nothing', () => {
  const round = begin({ people: 2, random: mulberry32(217) })
  const first = round.cards[0]
  first.variant = 0
  first.lanes.forEach(lane => { lane.hit = true })
  play(round, [], { at: first.until + 650 })
  assert.equal(round.score, 1)
  assert.deepEqual(round.each, [1, 1])
  play(round, [], { at: first.resolved + PAYOFF_MS + WIPE_MS })
  const second = round.cards[1]
  second.variant = 0
  second.lanes[0].hit = true
  // The second player was seen but moved out before this card finished.
  Object.assign(second.lanes[1], { eligible: true, span: 800, at: second.until - 900 })
  play(round, [], { at: second.until + 650 })
  assert.equal(round.score, 2)
  assert.deepEqual(round.each, [2, 1])
  assert.equal(second.lanes[1].outcome, AWAY)
  assert.equal(round.shells, 5)
})

test('an unattended camera still reaches the base’s absence limit well before its hard round limit', async () => {
  const table = await ready()
  const outcome = playBodyRound(table, { a: ({ ms }) => (ms < 9000 ? {} : null) })
  assert.equal(outcome.why, 'lost')
  assert.ok(outcome.result)
})

test('many separate camera gaps still reach the base’s hard limit without a runaway live round', async () => {
  const t = await ready()
  let tick = 0
  const outcome = playBodyRound(t, {
    a: ({ ms }) => (ms < 9000 || (ms - 9000) % 15_000 < 4_000 ? {} : null),
    onStep: now => { tick = now[1][0] },
  })
  assert.equal(outcome.why, 'time')
  assert.ok(tick <= SECONDS * 30)
  assert.ok(outcome.result)
})

function duckPlace(seenAt, lower = 0) {
  const points = Array(13).fill(null)
  const joints = Array(13).fill(null)
  for (const [i, x, y] of [[0, 50, 27], [1, 44, 35], [2, 56, 35], [7, 46, 55], [8, 54, 55]]) {
    points[i] = [480 + (x - 50) * 7, 200 + (y - 35) * 6 + lower * 6]
    joints[i] = [x, y + lower]
  }
  return { here: true, seenAt, points, joints }
}

function duckRound(people = 1) {
  const round = begin({ people, random: mulberry32(441) })
  Object.assign(round.current, { kind: DUCK, until: 2700, contact: 1600 })
  for (let at = 100; at <= 1500; at += 100) play(round, Array(people).fill(duckPlace(at)), { at })
  return round
}

test('late looks belong to their captured window and the next card cannot borrow them', () => {
  const good = duckRound()
  for (let at = 1700; at <= 2300; at += 200) play(good, [duckPlace(at)], { at })
  play(good, [], { at: 2820 })
  assert.equal(good.current.resolved, null)
  play(good, [duckPlace(2520, 5)], { at: 3020 })
  play(good, [duckPlace(2640, 5)], { at: 3140 })
  assert.equal(good.current.outcome, HIT)
  const first = good.current
  play(good, [duckPlace(2640, 5)], { at: first.resolved + PAYOFF_MS + WIPE_MS })
  assert.notEqual(good.current, first)
  assert.equal(good.current.lanes[0].at, -Infinity)

  const expired = duckRound()
  for (let at = 1700; at <= 2600; at += 150) play(expired, [duckPlace(at)], { at })
  play(expired, [duckPlace(2710, 5)], { at: 3100 })
  play(expired, [duckPlace(2840, 5)], { at: 3220 })
  play(expired, [], { at: 3350 })
  assert.equal(expired.score, 0)
  assert.equal(expired.current.lanes[0].at, 2600)
})

test('a few glimpses or a lost second of the move cannot crack a coconut', () => {
  const scarce = duckRound()
  for (const at of [1980, 2460, 2670]) play(scarce, [duckPlace(at)], { at })
  play(scarce, [], { at: 3350 })
  assert.equal(scarce.current.lanes[0].outcome, AWAY)
  assert.equal(scarce.shells, 5)

  const gone = duckRound()
  gone.current.until = 4000
  for (let at = 2700; at <= 4000; at += 100) play(gone, [duckPlace(at)], { at })
  play(gone, [], { at: 4650 })
  assert.equal(gone.current.lanes[0].outcome, AWAY)
  assert.equal(gone.shells, 5)

  // The last look was fairly recent, but tracking was lost during the grace
  // period. Sparse frames alone do not describe this kind of absence.
  const lost = duckRound()
  for (let at = 1600; at <= 2700; at += 100) play(lost, [duckPlace(at)], { at })
  play(lost, [], { at: 2730 })
  play(lost, [], { at: 3350 })
  assert.equal(lost.current.lanes[0].outcome, AWAY)
  assert.equal(lost.shells, 5)
})

test('a known pose needs fresh confirmation after a gap and a paused card reads anew', () => {
  const round = duckRound()
  const lane = round.current.lanes[0]
  lookAt(lane, duckPlace(1600, 6), DUCK, 1600, 1)
  assert.equal(lane.hit, false)
  lookAt(lane, duckPlace(2130, 6), DUCK, 2130, 1)
  assert.equal(lane.hit, false)
  round.paused = true
  play(round, [duckPlace(2300)], { at: 2400 })
  assert.notEqual(round.current.lanes[0], lane)
  assert.equal(round.current.lanes[0].hit, false)
  assert.equal(round.current.lanes[0].anchor.rawShoulders[1], 35)
})

test('a golden Pop scores three for one good lane even when the other lane misses', () => {
  const round = duckRound(2)
  const card = round.current
  Object.assign(card, { kind: POP, variant: 1 })
  card.lanes[0].hit = true
  Object.assign(card.lanes[1], { eligible: true, span: 1400, at: card.until })
  play(round, [], { at: card.until + 650 })
  assert.equal(card.outcome, HIT)
  assert.deepEqual(card.lanes.map(lane => lane.outcome), [HIT, MISS])
  assert.equal(round.shells, 5)
  assert.equal(round.score, 3)
  assert.deepEqual(round.each, [3, 0])
})

test('the TV paints outward arrows on the two-person cue and a crack on the lost coconut', async () => {
  const table = await ready(2)
  const page = await pretendBodyTv(folder)
  const ctx = page.root.querySelector('.body-stage').children.find(node => node.tag === 'canvas').getContext()
  let x, y
  const arrows = [], cracks = []
  ctx.translate = (nextX, nextY) => { x = nextX; y = nextY }
  ctx.rotate = angle => { if (y > 145 && y < 168 && x > 420) arrows.push([x, angle]) }
  ctx.fill = () => { if (ctx.fillStyle === '#a87360') cracks.push(x) }
  for (const kind of [DODGE, LEAN]) {
    const round = begin({ people: 2, random: mulberry32(8) })
    round.current.kind = kind
    const packet = data => [2, [16, 0, 2700, 0], [[0, 4, 0, 0, 0, 0], [0, 4, 0, 0, 0, 0]], [], data]
    page.paint(table, packet(show(round)))
    assert.deepEqual(arrows.splice(0).map(([, angle]) => angle), [Math.PI, 0])
    assert.equal(cracks.length, 0)
    round.shells = 4
    page.paint(table, packet(show(round)))
    assert.equal(cracks.length, 1)
    cracks.length = 0
    arrows.length = 0
  }
  page.panel.unmount()
})
