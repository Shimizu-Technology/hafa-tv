import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_FOOT, LEFT_HAND, NOSE, RIGHT_FOOT, RIGHT_HAND } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, jointsOf, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { person } from './bot.test.mjs'
import { ARC, BALLOON, BODY, BOUNCE, CATCH, CURVE, DOUBLE, FOOT, GOAL, GOLD, HAND, HEAD, LANES, OUT, ROLL, SAVE, WINDOW, begin, play, result, show, start, step, world } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const setup = (people = 1, seed = 4, little = false) => begin({ people, little, random: mulberry32(seed) })
const pose = (points, seenAt, here = true, centre = 480, count = 1) => ({
  here, points, seenAt, joints: points?.map(p => p && [(count === 2 ? centre < 480 ? 25 : 75 : 50) + (p[0] - centre) / 8, 30 + (p[1] - 205) / 6]),
})
const standing = x => jointsOf({}, x)
const firstShot = () => {
  const round = setup()
  const turn = round.turns[0]
  play(round, [pose(standing(480), turn.from - 125)], { at: turn.from })
  return { round, turn, ball: turn.balls[0] }
}

test('solo speeds up after four turns and doubles gives each keeper a turn every 4 to 4.5 seconds', () => {
  for (const people of [1, 2]) for (const little of [false, true]) for (let seed = 1; seed <= 12; seed++) {
    const { turns } = setup(people, seed, little)
    assert.equal(turns.length, people === 1 ? 18 : 32)
    assert.deepEqual(new Set(turns.map(t => t.kind)), new Set([ARC, ROLL, BOUNCE, CURVE, DOUBLE, BALLOON, GOLD]))
    assert.deepEqual([...new Set(turns.map(t => t.shooter))], [0, 1, 2])
    assert.ok(turns[0].impact - turns[0].kick >= 1400)
    assert.ok(turns.at(-1).impact - turns.at(-1).kick <= (little ? 1230 : 1100))
    assert.ok(turns.at(-1).impact + WINDOW + 1000 < 75_000)
    assert.deepEqual(turns.filter(t => t.penalty), turns.slice(-2))
    assert.ok(turns.slice(0, -2).every(turn => turns.at(-2).from > turn.impact + WINDOW + 1000))
    assert.ok(turns.at(-1).from > turns.at(-2).impact + WINDOW + 1000)
    if (people === 2) assert.notEqual(turns.at(-1).who, turns.at(-2).who)
    const byImpact = turns.toSorted((a, b) => a.impact - b.impact)
    assert.ok(byImpact.slice(1).every((turn, i) => turn.impact - byImpact[i].impact >= 800))
    for (let who = 0; who < people; who++) {
      const own = turns.filter(t => t.who === who)
      for (const [i, turn] of own.entries()) {
        assert.ok(turn.kick - turn.from >= 850)
        if (i > 0) assert.ok(turn.from > own[i - 1].impact + WINDOW + 1000 + STEP_MS)
      }
      const cadence = own.slice(1).map((turn, i) => turn.from - own[i].from)
      if (people === 2) assert.ok(cadence.slice(0, -1).every(ms => ms >= 4000 && ms <= 4500))
      else {
        assert.deepEqual(cadence.slice(0, 3), [5100, 5100, 5100])
        assert.ok(cadence.slice(4, 9).every(ms => ms >= 3950 && ms <= 4150))
        assert.ok(cadence.slice(9, 15).every(ms => ms >= 3300 && ms <= 3500))
        assert.ok(own.slice(13, 16).every(turn => turn.kind === ARC || turn.kind === ROLL))
      }
    }
  }
})

test('each goal keeps its own in-flight or pending turn, and a penalty gets the pitch to itself', () => {
  const round = setup(2)
  const [a, b] = round.turns
  const points = CENTRES[2].map(standing)
  const both = at => points.map(p => pose(p, at - 100))
  play(round, both(a.from), { at: a.from })
  play(round, both(b.from), { at: b.from })
  const [, lanes] = show(round)
  assert.equal(lanes[a.who][0][0], a.n)
  assert.equal(lanes[b.who][0][0], b.n)
  points[a.who][LEFT_HAND] = [a.balls[0].x, a.balls[0].y]
  play(round, both(a.impact + 100), { at: a.impact + 100 })
  play(round, both(a.impact + 260), { at: a.impact + 260 })
  assert.equal(a.balls[0].out, SAVE)
  assert.equal(b.balls[0].out, 0)
  assert.equal(result(round).each[b.who], 0)
  round.next = round.turns.length - 2
  const [penalty, last] = round.turns.slice(-2)
  for (const turn of [penalty, last]) {
    play(round, both(turn.from), { at: turn.from })
    assert.deepEqual(show(round)[1].map(lane => lane[0]?.[0]), turn.who === 0 ? [turn.n, undefined] : [undefined, turn.n])
  }
})

test('an early or absent pose cannot save, and a reused picture does not settle a catch', () => {
  const { round, turn, ball } = firstShot()
  const points = standing(480)
  points[LEFT_HAND] = [ball.x, ball.y]
  const { impact } = turn
  play(round, [pose(points, impact - WINDOW - 1)], { at: impact })
  play(round, [pose(points, impact)], { at: impact + 61 })
  assert.equal(result(round).saves, 0, 'wait for the two-handed catch window')
  play(round, [pose(points, impact, false)], { at: impact + 200 })
  assert.equal(ball.out, 0)
  play(round, [pose(points, impact + 80)], { at: impact + 460 })
  assert.equal(ball.out, 0)
  play(round, [pose(points, impact + 247)], { at: impact + 660 })
  assert.equal(ball.out, SAVE)
  assert.equal(result(round).score, 1)
})

test('a hit from a 500 ms late picture still counts; a missing impact picture leaves no goal', () => {
  const save = firstShot()
  const points = standing(480)
  points[LEFT_HAND] = [save.ball.x, save.ball.y]
  play(save.round, [pose(points, save.turn.impact)], { at: save.turn.impact + 500 })
  play(save.round, [pose(points, save.turn.impact + 151)], { at: save.turn.impact + 651 })
  assert.equal(save.ball.out, SAVE)

  const { round, turn, ball } = firstShot()
  const { impact } = turn
  play(round, [pose(standing(480), impact - 210)], { at: impact })
  play(round, [pose(standing(480), impact + 241)], { at: impact + 500 })
  assert.equal(ball.out, 0, 'a later picture alone says nothing about the impact')
  play(round, [pose(standing(480), impact + 241)], { at: impact + WINDOW + 1000 })
  assert.equal(ball.out, OUT)
  assert.equal(result(round).goals, 0)
})

test('the net can only be beaten once the camera has seen the impact and then seen the keeper again', () => {
  const { round, turn, ball } = firstShot()
  const { impact } = turn
  const miss = standing(480)
  play(round, [pose(miss, impact + 30)], { at: impact + 400 })
  assert.equal(ball.out, 0)
  play(round, [pose(miss, impact + WINDOW + 10, false)], { at: impact + 550 })
  assert.equal(ball.out, 0)
  play(round, [pose(miss, impact + WINDOW + 20)], { at: impact + 760 })
  assert.equal(ball.out, GOAL)
  assert.deepEqual(result(round), { score: 0, each: [0, 0], saves: 0, catches: 0, goals: 1, outs: 0 })
})

test('losing the saving joint around impact turns a potential goal into an out', () => {
  for (const missing of ['both hands', 'near hand', 'near foot', 'head']) {
    const round = setup()
    if (missing === 'near foot') round.next = 1
    if (missing === 'head') round.next = 3
    const turn = round.turns[round.next]
    play(round, [pose(standing(480), turn.from - 125)], { at: turn.from })
    const [ball] = turn.balls
    const side = ball.x < 480 ? 0 : 1
    const joints = { 'both hands': [LEFT_HAND, RIGHT_HAND], 'near hand': [[LEFT_HAND, RIGHT_HAND][side]],
      'near foot': [[LEFT_FOOT, RIGHT_FOOT][side]], head: [NOSE] }
    for (const dt of [-250, -83, 83, 250, 417, 1240]) {
      const points = standing(480)
      if (Math.abs(dt) <= 200) for (const joint of joints[missing]) points[joint] = null
      play(round, [pose(points, turn.impact + dt)], { at: turn.impact + dt + 500 })
    }
    assert.equal(ball.out, OUT, missing)
  }
})

test('the run-up picks the side with a visible hand', () => {
  const first = firstShot()
  const right = first.ball.x > 480
  const round = setup()
  const turn = round.turns[0]
  const points = standing(480)
  points[right ? RIGHT_HAND : LEFT_HAND] = null
  play(round, [pose(points, turn.from - 125)], { at: turn.from })
  assert.notEqual(turn.balls[0].x > 480, right)
})

test('a sweep on the ball is an out when there is no steady save or wind-up', () => {
  const { round, turn, ball } = firstShot()
  const hand = ball.x < 480 ? LEFT_HAND : RIGHT_HAND
  for (const dt of [-167, 0, 167, 334, 520]) {
    const points = standing(480)
    points[hand] = [ball.x, ball.y + dt * 0.86]
    play(round, [pose(points, turn.impact + dt)], { at: turn.impact + dt + 95 })
  }
  assert.equal(ball.out, OUT)
})

test('a camera-confirmed slap is never scored as a goal at 6, 12 or 30 Hz', t => {
  for (const fps of [6, 12, 30]) {
    const outcomes = { saves: 0, outs: 0, goals: 0, unobserved: 0 }
    const period = 1000 / fps
    for (let i = 0; i < 40; i++) {
      const { round, turn, ball } = firstShot()
      const hand = ball.x < 480 ? LEFT_HAND : RIGHT_HAND
      let observed = false
      for (let sample = -fps; sample <= Math.ceil(fps * 0.6); sample++) {
        const dt = (sample + (i + 0.5) / 40) * period
        const points = standing(480)
        const away = Math.min(112, Math.abs(dt) * 1.35)
        points[hand] = [ball.x, ball.y + away]
        observed ||= away <= 58
        play(round, [pose(points, turn.impact + dt)], { at: turn.impact + dt + 500 })
      }
      play(round, [pose(standing(480), turn.impact + 700)], { at: turn.impact + 1240 })
      if (!observed) outcomes.unobserved += 1
      else if (ball.out === SAVE) outcomes.saves += 1
      else if (ball.out === OUT) outcomes.outs += 1
      else if (ball.out === GOAL) outcomes.goals += 1
    }
    t.diagnostic(`${fps} Hz slaps: ${JSON.stringify(outcomes)}`)
    assert.equal(Object.values(outcomes).reduce((sum, n) => sum + n, 0), 40)
    assert.equal(outcomes.goals, 0, `${fps} Hz camera-confirmed slaps`)
    assert.ok(outcomes.outs > 0 && outcomes.saves === 0, 'the brief visible touches are neutral outs')
  }
})

test('one lost wrist or whole keeper look is tolerated, two in a row are not', () => {
  const looks = (gone, both) => {
    const { round, turn, ball } = firstShot()
    const hand = ball.x < 480 ? LEFT_HAND : RIGHT_HAND
    for (const dt of [-110, -20, 25, 72, 103, 148, 315, 810]) {
      const points = standing(480)
      if (gone.includes(dt) && !both) points[hand] = null
      play(round, [pose(points, turn.impact + dt, !both || !gone.includes(dt))], { at: turn.impact + dt + 430 })
    }
    play(round, [pose(standing(480), turn.impact + 840)], { at: turn.impact + 1250 })
    return ball.out
  }
  for (const both of [false, true]) {
    assert.equal(looks([25], both), GOAL, both ? 'one whole look' : 'one wrist look')
    assert.equal(looks([25, 72], both), OUT, both ? 'two whole looks' : 'two wrist looks')
    assert.equal(looks([-20, 25, 72], both), OUT, 'no clear close look')
  }
})

test('the real camera stream distinguishes two absent pictures from a repeated absent packet', () => {
  const run = lost => {
    const seats = [{ id: 'p1', colorSlot: 0, away: false }]
    const random = mulberry32(4)
    const initial = start({ seats, options: { people: 'one' }, now: 0 }).state
    const live = world({ ...initial, step: 'play', camera: 'p1', on: true }, { seats, random })
    const camera = newCamera({ count: 1, age: 120 })
    const target = live.round.turns[0]
    let more, sentAt, missing = 0
    while (live.clock * STEP_MS < target.impact + 1280) {
      const ahead = (live.clock + 1) * STEP_MS
      if ((live.clock + 1) % 2 === 0 || more === undefined) {
        const capture = ahead - 120
        const gone = capture >= target.impact && missing < lost
        more = camera(gone ? null : {})
        if (gone) missing += 1
        sentAt = ahead
      }
      step(live, { p1: { more, moreMs: Math.round(ahead - sentAt) } }, random)
    }
    assert.equal(missing, lost)
    return target.balls[0].out
  }
  assert.equal(run(1), GOAL)
  assert.equal(run(2), OUT)
})

test('a clear 6 Hz look just before impact allows one absent look, including at recovery', () => {
  for (const repeated of [false, true]) {
    const { round, turn, ball } = firstShot()
    for (const [dt, here] of [[-187, true], [-20, true], [147, false], [313, !repeated], [480, true], [750, true]]) {
      play(round, [pose(standing(480), turn.impact + dt, here)], { at: turn.impact + dt + 500 })
    }
    assert.equal(ball.out, repeated ? OUT : GOAL)
  }
})

test('a late reaching move can slow near the ball and save on 6 Hz pictures', () => {
  const { round, turn, ball } = firstShot()
  const hand = ball.x < 480 ? LEFT_HAND : RIGHT_HAND
  for (const [dt, offset] of [[-138, 148], [28, 89], [195, 4], [361, -18]]) {
    const points = standing(480)
    points[hand] = [ball.x, ball.y + offset]
    play(round, [pose(points, turn.impact + dt)], { at: turn.impact + dt + 500 })
  }
  assert.equal(ball.out, SAVE)
  assert.equal(ball.part, HAND)
})

test('rightmost targets clear the portrait mirror and its label', () => {
  const round = setup(2)
  const turn = round.turns.find(turn => turn.who === 1 && turn.kind === DOUBLE)
  round.next = round.turns.indexOf(turn)
  const points = CENTRES[2].map(x => standing(x + 30))
  play(round, points.map((p, i) => pose(p, turn.from - 125, true, CENTRES[2][i], 2)), { at: turn.from })
  const rightmost = turn.balls.reduce((a, b) => a.x > b.x ? a : b)
  assert.ok(rightmost.x > 739)
  assert.ok(rightmost.y - 50 >= 225)
})

test('head, torso, arm or foot can each stop a ball, a two-handed gold catch counts four', () => {
  const targets = [[480, 135, HEAD], [480, 266, BODY], [397, 274, HAND], [512, 513, FOOT]]
  for (const [x, y, part] of targets) {
    const { round, turn, ball } = firstShot()
    Object.assign(ball, { x, y })
    play(round, [pose(standing(480), turn.impact)], { at: turn.impact + 100 })
    play(round, [pose(standing(480), turn.impact + 134)], { at: turn.impact + 234 })
    assert.equal(ball.out, SAVE, `${x}, ${y}`)
    assert.equal(show(round)[1][0][1][0][4], part)
  }

  const { round, turn, ball } = firstShot()
  turn.kind = GOLD
  const points = standing(480)
  points[LEFT_HAND] = [ball.x - 21, ball.y + 2]
  points[RIGHT_HAND] = [ball.x + 21, ball.y + 2]
  play(round, [pose(points, turn.impact - 33)], { at: turn.impact + 170 })
  play(round, [pose(points, turn.impact + 133)], { at: turn.impact + 350 })
  assert.equal(ball.out, CATCH)
  assert.equal(result(round).score, 4)
  assert.equal(result(round).catches, 1)
})

test('the roller stays low for a standing keeper and comes up for a seated keeper', () => {
  const roller = how => {
    const round = setup()
    round.next = 1
    const turn = round.turns[1]
    play(round, [pose(jointsOf(how, 480), turn.from - 200)], { at: turn.from })
    return turn.balls[0]
  }
  const foot = roller({})
  const arm = roller({ sits: true })
  assert.ok(foot.y > 450 && foot.x > 375 && foot.x < 585)
  assert.ok(arm.y > 250 && arm.y < 328)
})

test('a double needs two distinct touches and a partner cannot score in the other goal', () => {
  const round = setup(2)
  round.next = round.turns.findIndex(turn => turn.kind === DOUBLE)
  const turn = round.turns[round.next]
  const centres = CENTRES[2]
  const points = centres.map(standing)
  play(round, points.map(p => pose(p, turn.from - 120)), { at: turn.from })
  const [a, b] = turn.balls
  assert.ok(Math.abs(a.x - b.x) > 120)
  const lane = LANES[2][turn.who]
  assert.ok(turn.balls.every(({ x }) => x >= lane[0] + 30 && x <= lane[1] - 30))
  assert.ok(turn.balls.every(({ x, y }) => (x >= 254 || y >= 165) && (x <= 739 || y >= 275)))
  const ours = points[turn.who]
  const other = points[1 - turn.who]
  ours[LEFT_HAND] = [a.x, a.y]
  other[LEFT_HAND] = [b.x, b.y]
  for (const dt of [-70, 130, 300]) play(round, points.map(p => pose(p, turn.impact + dt)), { at: turn.impact + dt + 150 })
  assert.deepEqual(turn.balls.map(one => one.out), [SAVE, GOAL])
  assert.equal(result(round).each[1 - turn.who], 0)
})

const blank = () => ({})
const held = (x, y, span) => () => ({ left: [x - span, y], right: [x + span, y] })
const dance = x => ({ clock }) => {
  const t = clock * STEP_MS
  const lean = Math.sin(t / 244)
  return {
    side: lean * 0.28, lean: lean * 0.32,
    left: [x - 105 + lean * 37, 212 + Math.sin(t / 190) * 99],
    right: [x + 105 + lean * 37, 212 - Math.sin(t / 190) * 99],
  }
}
const up = () => ({ left: 'up', right: 'up' })
const wave = x => ({ clock }) => {
  const t = clock * STEP_MS
  const height = Math.sin(t / 231)
  const wide = Math.cos(t / 390) * 40
  return { left: [x - 90 - wide, 205 - height * 125], right: [x + 90 + wide, 205 + height * 125] }
}

function synthetic(choose, { people = 1, seed, fps = 12, late = 180, tremble = 0, little = false, sits = false, arm = 145 } = {}) {
  const round = setup(people, seed, little)
  const react = CENTRES[people].map((centre, place) => choose(centre, place, seed))
  const noise = mulberry32(seed * 49)
  const interval = 1000 / fps
  const buffer = []
  let seen = react.map(() => pose(null, -Infinity, false))
  let next = 0
  for (let tick = 1; tick <= 2250; tick++) {
    const at = STEP_MS * tick
    if (at >= next) {
      next += interval
      const tv = show(round)
      const poses = react.map((aim, place) => {
        const centre = CENTRES[people][place]
        const how = aim({ show: tv, clock: tick })
        if (sits && !how.left && !how.right) {
          how.left = [centre - 51, 205 + arm - 24]
          how.right = [centre + 51, 205 + arm - 24]
        }
        const points = jointsOf({ ...how, sits }, centre).map(point => point && point.map(n => n + (noise() * 2 - 1) * tremble))
        return pose(points, at, true, centre, people)
      })
      buffer.push({ due: at + late, poses })
    }
    while (buffer[0]?.due <= at) seen = buffer.shift().poses
    play(round, seen, { at })
  }
  return result(round)
}

test('aimed play beats idle poses and continuous waving in both modes', t => {
  const average = (sample, field) => Number((sample.reduce((total, v) => total + v[field], 0) / sample.length).toFixed(2))
  for (const people of [1, 2]) {
    const poses = {
      still: () => blank, up: () => up, wave,
      'fixed high reach': x => held(x, 110, 143),
      'fixed wide reach': x => held(x, 213, 157),
      'untimed dancing child': dance,
      aimed: (_, place) => person(place, people),
      'seated child': (_, place, seed) => person(place, people, {
        arm: 115, reaction: 600 + (seed - 1) % 6 * 100, sits: true, overshoot: 29,
      }),
    }
    const scores = {}
    for (const [name, choose] of Object.entries(poses)) {
      const child = name.endsWith('child')
      const sample = Array.from({ length: 30 }, (_, i) => synthetic(choose, {
        people, seed: i + 1, tremble: child ? 10 : 6, fps: child ? 6 : 12, late: child ? 500 : 190, little: child, sits: child, arm: 115,
      }))
      scores[name] = { points: average(sample, 'score'), saves: average(sample, 'saves'), catches: average(sample, 'catches') }
    }
    t.diagnostic(`${people} keeper(s) ${JSON.stringify(scores)}`)
    assert.ok(scores.aimed.saves >= (people === 1 ? 17 : 30))
    assert.ok(scores.aimed.catches >= 0.7)
    assert.ok(scores['seated child'].saves >= (people === 1 ? 15 : 27))
    for (const name of ['still', 'up', 'wave', 'fixed high reach', 'fixed wide reach', 'untimed dancing child']) {
      assert.ok(scores[name].points <= scores.aimed.points * 0.55, name)
    }
  }
})

const flail = (pattern, period) => (x, place, seed) => ({ clock }) => {
  const angle = clock * STEP_MS / period * Math.PI * 2 + seed * 0.81 + place * 1.9
  const arm = side => {
    const cycle = angle + (side > 0 ? 1.1 : 0)
    if (pattern === 'small circle' || pattern === 'high small circle') {
      const high = pattern === 'high small circle'
      return [x + side * ((high ? 142 : 130) + 34 * Math.cos(cycle)), (high ? 137 : 170) + 36 * Math.sin(cycle)]
    }
    const y = Math.sin(cycle) * 119
    const reach = pattern === 'circle' ? 104 + 54 * Math.cos(cycle) : 46 + Math.sqrt(130 ** 2 - y ** 2) * 0.9
    return [x + side * reach, 205 + y]
  }
  return { left: arm(-1), right: arm(1) }
}

test('circling and flailing at several speeds stay below 45% of aimed play', t => {
  const periods = [500, 650, 800, 1000, 1250, 1550, 2000, 2300, 2700, 3000, 3500]
  const average = samples => samples.reduce((sum, point) => sum + point.score, 0) / samples.length
  const seeds = Array.from({ length: 24 }, (_, i) => i + 1)
  for (const people of [1, 2]) {
    const aimed = average(seeds.map(seed => synthetic((_, i) => person(i, people), { people, seed })))
    const results = []
    for (const pattern of ['circle', 'small circle', 'high small circle', 'vertical']) for (const period of periods) {
      const points = average(seeds.map(seed => synthetic(flail(pattern, period), {
        people, seed, fps: [6, 12, 30][seed % 3], late: [125, 220, 500][seed % 3], tremble: 6,
      })))
      results.push({ pattern, period, points, share: points / aimed })
    }
    results.sort((a, b) => b.share - a.share)
    t.diagnostic(`${people} keeper(s), aimed ${aimed}: ${results.map(({ pattern, period, points }) => `${pattern} ${period} ms ${points.toFixed(2)}`).join(', ')}`)
    assert.ok(results[0].share < 0.45, JSON.stringify(results[0]))
  }
})

test('a small seated keeper and a partner leaving still get a whole round through the real table and TV panel', async t => {
  const table = await startTable({ folder, players: 2, options: { people: 'two' } })
  const a = helloThen(person(0, 2, { arm: 123, reaction: 560, sits: true }))
  const camera = newCamera({ count: 2, torso: 12, age: 240 })
  const page = await pretendBodyTv(folder)
  page.paint(table)
  openCamera(table)
  playBodyRound(table, { camera, a, b: helloThen(blank) })
  const b = helloThen(now => now.clock > 24_000 / STEP_MS ? null : blank())
  const peaks = { frame: 0, drawing: 0 }
  let overlap = false
  const pictures = new Set()
  const { result } = playBodyRound(table, {
    camera, a, b, onStep(numbers) {
      page.paint(table, numbers)
      const panel = numbers[4]
      const lanes = panel[1]?.filter(lane => lane.length) ?? []
      if (!lanes.length) return
      if (lanes.length === 2 && numbers[2].every(one => one[0])) overlap = true
      peaks.frame = Math.max(peaks.frame, Buffer.byteLength(JSON.stringify({ f: numbers, n: 2300 })))
      peaks.drawing = Math.max(peaks.drawing, page.draws)
      for (const [, balls] of lanes) for (const ball of balls) if (ball[2]) pictures.add(ball[2])
    },
  })
  t.diagnostic(`largest frame ${peaks.frame} bytes, ${peaks.drawing} canvas calls, outcome ${JSON.stringify(result)}`)
  assert.ok(result.each[0] >= 6)
  assert.ok(result.outs >= 4)
  assert.equal(result.saves + result.goals + result.outs, 36)
  assert.ok(overlap, 'both play at once with both outlines visible')
  assert.ok(pictures.has(SAVE) && pictures.has(GOAL) && pictures.has(OUT))
  assert.ok(peaks.frame > 0 && peaks.frame < 1024)
  assert.ok(peaks.drawing > 0 && peaks.drawing < 1500)
  assert.ok(page.sounds.includes('keeperKick') && page.sounds.includes('keeperSmack') && page.sounds.includes('keeperCrowd'))
})

test('a full doubles round with both outlines stays within the TV budgets', async t => {
  const table = await startTable({ folder, players: 2, options: { people: 'two' } })
  const [a, b] = [helloThen(person(0, 2)), helloThen(blank)]
  const camera = newCamera({ count: 2, age: 130 })
  const page = await pretendBodyTv(folder)
  page.paint(table)
  openCamera(table)
  playBodyRound(table, { camera, a, b })
  let frame = 0
  let drawing = 0
  let doubles = false
  playBodyRound(table, {
    camera, a, b, onStep(numbers) {
      page.paint(table, numbers)
      frame = Math.max(frame, Buffer.byteLength(JSON.stringify({ f: numbers, n: 2300 })))
      drawing = Math.max(drawing, page.draws)
      const lanes = numbers[4][1]
      if (lanes?.every(lane => lane.length) && lanes.some(([, balls]) => balls.length === 2)) doubles = true
    },
  })
  t.diagnostic(`full doubles peak: ${frame} bytes, ${drawing} canvas calls`)
  assert.ok(doubles)
  assert.ok(frame > 0 && frame < 1024)
  assert.ok(drawing > 0 && drawing < 1350)
})

test('overlapping doubles with a catch and a net hit stay below 1350 drawing calls', async t => {
  for (const age of [130, 500]) {
    const table = await startTable({ folder, players: 2, options: { people: 'two' } })
    const a = helloThen(blank)
    const camera = newCamera({ count: 2, age })
    const page = await pretendBodyTv(folder)
    page.paint(table)
    openCamera(table)
    playBodyRound(table, { camera, a, b: a })
    let peak = 0
    let mixed = 0
    playBodyRound(table, {
      camera, a, b: a, onStep(numbers) {
        const lanes = numbers[4][1]
        if (!lanes?.every(lane => lane[0]?.[2] === DOUBLE)) return
        const now = numbers[1][0] * STEP_MS
        const earlier = lanes[0][0][5] < lanes[1][0][5] ? 0 : 1
        const other = lanes[1 - earlier][0]
        const since = now - other[5]
        if (since < 300 || since > 950) return

        // Render the second flight with both outcomes from the first double. Sweep the reaction
        // clock through the goal bulge and catch; the poses and live frame come from the real table.
        const frame = structuredClone(numbers)
        const both = frame[4][1]
        const [shot, balls] = both[earlier]
        const end = Math.round(now - since + 300 - (age === 500 ? 30 : 0))
        balls[0].splice(2, 2, CATCH, end)
        balls[1].splice(2, 2, GOAL, end)
        assert.ok(shot[6] < now)
        page.paint(table, frame)
        peak = Math.max(peak, page.draws)
        mixed += 1
      },
    })
    t.diagnostic(`${age} ms camera: ${mixed} mixed doubles frames, peak ${peak} calls`)
    assert.ok(mixed >= 18, `${age} ms`)
    assert.ok(peak < 1350, `${age} ms: ${peak} calls`)
  }
})
