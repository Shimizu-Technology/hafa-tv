import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_HAND, RIGHT_HAND } from '../../body/body.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, jointsOf, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { movePose, person } from './bot.test.mjs'
import { BOTH, CLAP, DUELS, HAND, HOP, STRETCH } from './moves.mjs'
import { beginRound, DRAW, END, FAKE, GO, LEFT, NO_POINT, playRound, REPLAY, RIGHT, SECONDS, showRound, SLOT_MS, TV_DELAY_MS, WAIT, winner } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const STEP = 1000 / 30

function poseAt(x, how, time) {
  if (how === null) return { here: false }
  const points = jointsOf(how, x)
  if (how.chair) for (let i = 0; i < 2; i += 1) {
    const hip = points[7 + i]
    points[9 + i] = [hip[0], hip[1] + 28]
    points[11 + i] = [hip[0], hip[1] + 112]
  }
  const scale = how.scale ?? 1
  if (how.wild) points[LEFT_HAND] = [x - 142, 76]
  if (how.lost !== undefined) points[how.lost] = null
  const joints = points.map((p, i) => p && [
    Math.round(x / 10 + (p[0] - x) * 0.13 * scale + (how.jitter?.(i) ?? 0)),
    Math.round(32 + (p[1] - 205) * 0.16 * scale + (how.jitter?.(i + 7) ?? 0)),
  ])
  return { here: true, seenAt: time, joints, points }
}

function constPose(how = {}) {
  return () => how
}

function reacts(reaction, opts = {}) {
  return ({ x, kind, way, t, cue, n }) => {
    const phase = t - cue - TV_DELAY_MS - reaction
    if (kind === HOP && opts.hop) return opts.hop(phase)
    const amount = Math.max(0, Math.min(1, phase / 240, (930 - phase) / 250))
    return movePose(x, kind, way, amount, opts.changes !== undefined && n >= opts.changes ? { ...opts, scale: 0.61 } : opts)
  }
}

// A capture clock and an independent delivery clock. Multiple deliveries can be due in a tick, so keep only the newest
// one to arrive, as the real server does. Test both small reorderings and the ordinary repeat of one look between frames.
function play({ cast, fps = 15, lag = 220, skew = () => 0, start = 0, until = SECONDS * 1000, little = false, onStep = () => {}, setup = () => {} }) {
  const round = beginRound({ people: cast.length, little, random: () => 0.58 })
  setup(round)
  const [first] = CENTRES[cast.length]
  const arrivals = []
  let packet = cast.map(() => ({ here: false }))
  let next = start
  const results = []
  for (let at = start; at <= until + 0.1; at += STEP) {
    while (next <= at + 0.001) {
      const t = next
      const n = Math.min(DUELS.length - 1, Math.floor(t / SLOT_MS))
      const plan = round.plan[n]
      const duel = round.n === n ? round.duel : null
      const cue = duel?.cue ?? n * SLOT_MS + plan.turn
      const capture = Math.round(t + skew(t))
      const places = cast.map((actor, who) => {
        const x = CENTRES[cast.length][who] ?? first
        return poseAt(x, actor({ x, n, t, cue, kind: duel?.moves[who] ?? plan.kind, way: plan.side[who] }), capture)
      })
      arrivals.push({ deliver: t + (typeof lag === 'function' ? lag(t) : lag), places })
      next += 1000 / fps
    }
    arrivals.sort((a, b) => a.deliver - b.deliver)
    while (arrivals[0]?.deliver <= at + 0.001) packet = arrivals.shift().places
    playRound(round, packet, { at })
    if (round.phase === REPLAY && results.length === round.n) {
      results.push({ verdict: round.duel.verdict, times: round.duel.times, hits: round.duel.lanes.map(lane => lane.hit?.time ?? null), strikes: round.duel.lanes.map(lane => lane.strikes) })
    }
    onStep(round)
  }
  return { round, results }
}

test('honest adults and children can make all seven moves through a late camera', () => {
  for (const fps of [6, 15, 30]) {
    const { results, round } = play({ cast: [reacts(230, { scale: 0.61 }), reacts(405)], fps, lag: 500 })
    assert.equal(results.length, 7)
    assert.deepEqual(results.map(result => result.verdict), Array(7).fill(LEFT), JSON.stringify({ fps, results }))
    assert.ok(results.every(({ hits }) => hits.every(Number.isFinite)), JSON.stringify({ fps, results }))
    assert.equal(round.phase, END)
  }
})

test('shared timing is interpolated at 6, 15 and 30 looks/s, with a 60 ms tie', t => {
  const truth = 250 + 240 * ((327 - (205 + 0.15 * 125)) / (327 - 75))
  for (const fps of [6, 15, 30]) {
    const errors = []
    for (let start = 0; start < 1000 / fps; start += 7) {
      const { results: [decision] } = play({ cast: [reacts(250), reacts(270)], fps, start, until: SLOT_MS - STEP, lag: 250 })
      assert.equal(decision.verdict, DRAW)
      errors.push(Math.abs(decision.times[0] * 10 - truth))
    }
    t.diagnostic(`${fps}/s: maximum error ${Math.max(...errors).toFixed(1)} ms for this sampled raise (${errors.length} phases)`)
  }
  assert.equal(winner(480, 540), DRAW)
  assert.equal(winner(480, 541), LEFT)
  assert.equal(winner(541, 480), RIGHT)
})

test('quiet neutral, half-raised hands, jump spam and several speeds of waving lose to an attentive player', t => {
  const styles = {
    still: constPose(),
    up: constPose({ left: 'up', right: 'up' }),
    half: ({ x }) => ({ left: [x - 92, 215], right: [x + 92, 215] }),
    jumping: ({ t }) => ({ jump: Math.max(0, Math.sin(t / 160)) }),
    'jump on every cue': ({ t, cue }) => {
      const elapsed = t - cue - TV_DELAY_MS - 240
      return { jump: Math.max(0, Math.min(0.85, elapsed / 200, (550 - elapsed) / 210)) }
    },
  }
  for (const period of [250, 500, 900, 1500, 2450, 4000]) {
    styles[`wave ${period} ms`] = ({ t, x }) => movePose(x, HAND, 1, (1 + Math.sin(t * Math.PI * 2 / period)) / 2)
  }
  for (const [name, lazy] of Object.entries(styles)) {
    const points = [0, 0]
    for (const fps of [6, 15, 30]) {
      const { round } = play({ cast: [lazy, reacts(340)], fps, lag: 250 })
      round.score.forEach((score, i) => { points[i] += score })
    }
    t.diagnostic(`${name}: ${points[0]}–${points[1]} across three 7-duel matches`)
    assert.ok(points[0] < points[1] && points[0] <= 3, name)
  }
})

test('the wrong animal and fake word never fire the sign and two well-separated starts forfeit a point', () => {
  const lurch = ({ x, n, t, cue }) => {
    const elapsed = t - n * SLOT_MS
    if ((elapsed > 760 && elapsed < 1280) || (elapsed > 2350 && elapsed < 2870)) return movePose(x, HAND, -1, 1)
    return reacts(400)({ x, kind: HAND, way: -1, t, cue })
  }
  const phases = new Set()
  const { results: [twice] } = play({ cast: [lurch, constPose()], until: SLOT_MS - STEP, onStep: r => phases.add(r.phase) })
  assert.deepEqual(twice.strikes, [2, 0])
  assert.equal(twice.verdict, RIGHT)
  const once = now => now.t < 1500 ? lurch(now) : null
  const { results: [first] } = play({ cast: [now => once(now) ?? {}, constPose()], until: SLOT_MS - STEP })
  assert.deepEqual(first.strikes, [1, 0])
  assert.equal(first.verdict, NO_POINT)
  const decoys = new Set()
  play({ cast: [constPose(), constPose()], onStep(round) {
    if (round.phase === FAKE) {
      const show = showRound(round)
      decoys.add(show[14])
      assert.equal(show[10], -1)
    }
  } })
  assert.deepEqual([...decoys].sort(), [1, 2])
})

test('one bad wrist, a missing wrist, duplicate timestamps and slightly older pictures cannot decide a duel', () => {
  let lastAt = -Infinity
  const dodgy = ({ t, cue }) => ({
    wild: t >= cue + 430 && t < cue + 490,
    lost: t >= cue + 600 && t < cue + 1050 ? RIGHT_HAND : undefined,
    jitter: i => Math.round(Math.sin(i + t / 93)),
  })
  const { results: [result] } = play({
    cast: [dodgy, reacts(320)], lag: 500, fps: 30, until: SLOT_MS - STEP,
    skew: t => Math.round(t / STEP) % 5 === 3 ? -52 : Math.round(t / STEP) % 5 === 2 ? -STEP : 0,
    onStep(round) {
      assert.ok(round.tracks[0].at >= lastAt)
      lastAt = round.tracks[0].at
    },
  })
  assert.equal(result.verdict, RIGHT)
  assert.equal(result.hits[0], null)
  assert.equal(result.strikes[0], 0)
})

test('at six looks per second a clap can reopen on the next picture, but one wrist cannot mimic it', () => {
  const clap = real => ({ x, t, cue, kind }) => {
    if (kind !== CLAP) return {}
    const at = t - cue - TV_DELAY_MS
    const amount = Math.max(0, Math.min(1, (at - 220) / 240, (1190 - at) / 200))
    if (at >= 530 && at < 630) {
      if (real) return movePose(x, CLAP, 1, 1)
      return { ...movePose(x, BOTH, 1, 1), left: [x + 48, 75] }
    }
    return movePose(x, BOTH, 1, amount)
  }
  const { results } = play({ cast: [clap(true), clap(false)], fps: 6, lag: 500 })
  assert.deepEqual(results[3].hits.map(Number.isFinite), [true, false])
})

test('a large replacement gets a new quiet origin, and a chair with visible legs gets Stretch', () => {
  const replaced = reacts(310, { changes: 3 })
  const { results } = play({
    cast: [replaced, reacts(480, { chair: true })],
    onStep(round) {
      if (round.n === 4 && round.duel.peek) assert.deepEqual(round.duel.moves, [HOP, STRETCH])
      if (round.n === 2 && round.phase === GO) assert.deepEqual(showRound(round)[13], [0, 1])
    },
  })
  assert.ok(results.every(({ hits }) => hits.every(Number.isFinite)), JSON.stringify(results))
})

test('the player who stays can still take all seven, and a late arrival gets a new warning', () => {
  const steady = reacts(240)
  const { results, round } = play({
    cast: [steady, now => (now.t < now.cue + 275 || now.t >= now.cue + 730 ? null : steady(now))],
    lag: 500, fps: 6,
  })
  assert.deepEqual(round.score, [7, 0])
  assert.ok(results.every(({ hits }) => hits[1] === null))
  let warning = false, restarted = false
  play({ cast: [steady, steady], onStep(round) {
    if (round.n === 2 && round.at > 20_200 && !warning) {
      warning = true
      round.recovered = true
    }
    if (round.n === 2 && round.recovered === false && warning && round.at < 22_000) {
      assert.equal(round.phase, WAIT)
      assert.ok(round.duel.cue >= 22_000)
      restarted = true
    }
  } })
  assert.ok(restarted)
})

test('obscured pictures never give the computer a free point, and a solo best stays in hundredths', () => {
  const { round: blind } = play({ cast: [({ t, cue }) => t > cue - 50 ? null : {}] })
  assert.deepEqual(blind.score, [0, 0])
  const { round, results } = play({ cast: [reacts(240)], little: true })
  assert.ok(round.score[0] >= 3 && round.score[0] <= 5)
  assert.equal(round.best, Math.min(...results.map(({ times }) => times[0])))
})

test('the full body runner carries sized poses, bounds frames and paints every phase on a cold and a running TV', async t => {
  const table = await startTable({ folder, players: 2, options: { people: 'two' } })
  const page = await pretendBodyTv(folder)
  const cold = await pretendBodyTv(folder)
  const reduced = await pretendBodyTv(folder, { still: true })
  openCamera(table)
  const [a, b] = [helloThen(person(0, 2)), helloThen(person(1, 2))]
  playBodyRound(table, { a, b })
  let bytes = 0, draws = 0, coldDraws = 0
  const first = new Set()
  const { result } = playBodyRound(table, {
    a, b,
    onStep(numbers, tick, live) {
      const phase = numbers[4]?.[1]
      bytes = Math.max(bytes, Buffer.byteLength(live.frame(tick).json))
      page.paint(table, numbers)
      draws = Math.max(draws, page.draws)
      if (phase !== undefined && !first.has(phase)) {
        first.add(phase)
        cold.panel.scene({})
        cold.paint(table, numbers)
        coldDraws = Math.max(coldDraws, cold.draws)
        reduced.paint(table, numbers)
        assert.ok(reduced.draws <= 1500, reduced.draws)
      }
    },
  })
  assert.ok(result.each[0] >= 4, JSON.stringify(result))
  assert.ok(result.each[1] >= 1, JSON.stringify(result))
  assert.deepEqual([...first].sort(), [WAIT, FAKE, GO, REPLAY, END])
  assert.equal(page.sounds.filter(name => name === 'drawGo').length, 7)
  assert.ok(page.sounds.includes('drawSoak'))
  assert.ok(bytes <= 1024, bytes)
  assert.ok(draws <= 1500 && coldDraws <= 1500, `${draws}/${coldDraws}`)
  t.diagnostic(`peak ${bytes} bytes, ${draws} running and ${coldDraws} cold drawing calls`)
})

test('four near-limit absences still finish without hitting the live runner limit', async () => {
  const table = await startTable({ folder, players: 1 })
  openCamera(table)
  const steady = person(0, 1, { miss: false })
  const gone = helloThen(now => {
    const at = now.ms - 2800
    if (at > 6_000 && at < 120_000 && (at - 6_000) % 27_000 < 21_000) return null
    return steady(now)
  })
  playBodyRound(table, { a: gone, camera: newCamera({ age: 500 }) })
  const { result } = playBodyRound(table, { a: gone, camera: newCamera({ age: 500 }) })
  assert.ok(result)
})

test('the solo camera best follows the room from one game to the next', async () => {
  const table = await startTable({ folder, players: 1 })
  const fast = helloThen(person(0, 1, { miss: false, reaction: 210 }))
  openCamera(table)
  playBodyRound(table, { a: fast })
  const first = playBodyRound(table, { a: fast })
  assert.ok(first.result.best > 0)
  // End the current game by opting out at the rest, then start a new game in the same room.
  playBodyRound(table, { a: constPose() })
  table.again()
  openCamera(table)
  playBodyRound(table, { a: constPose() })
  const next = playBodyRound(table, { a: constPose() })
  assert.equal(next.result.best, first.result.best)
})

test('a late TV can draw both standing players and two jets halfway through a tied replay', async t => {
  const table = await startTable({ folder, players: 2, options: { people: 'two' } })
  const cold = await pretendBodyTv(folder)
  const lateCue = await pretendBodyTv(folder)
  const a = helloThen(person(0, 2, { sits: false, miss: false, reaction: 275 }))
  const b = helloThen(person(1, 2, { sits: false, miss: false, reaction: 275 }))
  openCamera(table)
  playBodyRound(table, { a, b })
  let sampled = false, joinedDuringCue = false
  playBodyRound(table, { a, b, onStep(numbers, tick, live) {
    const show = numbers[4]
    if (!joinedDuringCue && show[1] === GO && numbers[1][0] * STEP - show[10] * 10 >= 750) {
      joinedDuringCue = true
      lateCue.paint(table, numbers)
      assert.ok(!lateCue.sounds.includes('drawGo'))
    }
    if (sampled || show[0] !== DUELS.length - 1 || show[1] !== REPLAY || show[7] !== DRAW ||
      numbers[1][0] * STEP - show[11] * 10 < 1050) return
    sampled = true
    cold.paint(table, numbers)
    const bytes = Buffer.byteLength(live.frame(tick).json)
    assert.ok(cold.draws < 1500 && bytes < 1024, `${cold.draws} calls, ${bytes} bytes`)
    assert.equal(cold.sounds.filter(name => name === 'drawGo').length, 0)
    t.diagnostic(`late TV, tied replay in two: ${cold.draws} calls, ${bytes} bytes`)
  } })
  assert.ok(sampled && joinedDuringCue)
})

test('raised arms never arm and the first villager gives a little player extra time', () => {
  const held = constPose({ left: 'up', right: 'up' })
  const opening = ({ little }) => {
    let armed = false
    const { round } = play({ cast: [held], little, until: SLOT_MS - STEP, onStep(current) {
      armed ||= current.duel.lanes[0].armed
    } })
    assert.equal(armed, false)
    assert.equal(round.score[0], 0)
    return round.duel.bot
  }
  assert.ok(opening({ little: true }) - opening({ little: false }) >= 200)
})

test('both fake signs vary their lead and some duels have no decoy', () => {
  const short = beginRound({ people: 1, random: () => 0.05 })
  const long = beginRound({ people: 1, random: () => 0.95 })
  assert.ok(short.plan[2].fakeLead >= 1160 && long.plan[2].fakeLead <= 2067)
  assert.ok(long.plan[2].fakeLead - short.plan[2].fakeLead >= 750)
  assert.ok(short.plan.slice(1).some(duel => duel.fake === 0))
})

test('the rendered winner follows the winning side', async () => {
  const t = await startTable({ folder, players: 2, options: { people: 'two' } })
  const page = await pretendBodyTv(folder)
  const a = helloThen(person(0, 2, { reaction: 680, miss: false }))
  const b = helloThen(person(1, 2, { reaction: 220, miss: false }))
  openCamera(t)
  playBodyRound(t, { a, b })
  const words = new Set()
  const outcome = playBodyRound(t, { a, b, onStep(numbers) {
    page.paint(t, numbers)
    page.texts.forEach(word => words.add(word))
  } })
  assert.deepEqual(outcome.result.each, [0, 7])
  assert.ok(words.has('RIGHT wins!'))
  assert.ok(words.has('Right wins!'))
  assert.ok(!words.has('LEFT wins!') && !words.has('Left wins!'))
})
