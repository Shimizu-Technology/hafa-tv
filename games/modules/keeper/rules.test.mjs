import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES, LEFT_HAND, RIGHT_HAND } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, jointsOf, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { person } from './bot.test.mjs'
import { ARC, BALLOON, BOUNCE, CATCH, CURVE, DOUBLE, GOAL, GOLD, LANES, OUT, ROLL, SAVE, WINDOW, begin, play, result, show } from './rules.mjs'

const folder = new URL('.', import.meta.url)
const setup = (people = 1, seed = 4, little = false) => begin({ people, little, random: mulberry32(seed) })
const pose = (points, seenAt, here = true) => ({
  here, points, seenAt, joints: points?.map(p => p && [50 + (p[0] - 480) / 8, 30 + (p[1] - 205) / 6]),
})
const standing = x => jointsOf({}, x)
const firstShot = () => {
  const round = setup()
  const turn = round.turns[0]
  play(round, [pose(standing(480), turn.from - 125)], { at: turn.from })
  return { round, turn, ball: turn.balls[0] }
}

test('fourteen telegraphed turns in 75 seconds, a new shooter and new shots, one penalty each', () => {
  for (const people of [1, 2]) for (let seed = 1; seed <= 12; seed++) {
    const { turns } = setup(people, seed)
    assert.equal(turns.length, 14)
    assert.deepEqual(new Set(turns.map(t => t.kind)), new Set([ARC, ROLL, BOUNCE, CURVE, DOUBLE, BALLOON, GOLD]))
    assert.deepEqual([...new Set(turns.map(t => t.shooter))], [0, 1, 2])
    assert.ok(turns[0].impact - turns[0].kick >= 1400)
    assert.ok(turns.at(-1).impact - turns.at(-1).kick <= 1100)
    assert.ok(turns.at(-1).impact + WINDOW + 1000 < 75_000)
    for (const [i, turn] of turns.entries()) {
      assert.ok(turn.kick - turn.from >= 1100)
      if (i > 0) {
        assert.ok(turn.from > turns[i - 1].impact + WINDOW + 1000)
        if (people === 2) assert.notEqual(turn.who, turns[i - 1].who)
      }
      assert.equal(turn.penalty, i >= 12)
    }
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
  play(round, [pose(standing(480), impact + 100)], { at: impact + 460 })
  assert.equal(ball.out, 0)
  play(round, [pose(standing(480), impact + 160)], { at: impact + 660 })
  assert.equal(ball.out, SAVE)
  assert.equal(result(round).score, 1)
})

test('a hit from a 500 ms late picture still counts; a missing impact picture leaves no goal', () => {
  const save = firstShot()
  const points = standing(480)
  points[LEFT_HAND] = [save.ball.x, save.ball.y]
  play(save.round, [pose(points, save.turn.impact)], { at: save.turn.impact + 500 })
  play(save.round, [pose(standing(480), save.turn.impact + 151)], { at: save.turn.impact + 650 })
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
  play(round, [pose(miss, impact - 100)], { at: impact + 400 })
  assert.equal(ball.out, 0)
  play(round, [pose(miss, impact + WINDOW + 10, false)], { at: impact + 550 })
  assert.equal(ball.out, 0)
  play(round, [pose(miss, impact + WINDOW + 20)], { at: impact + 760 })
  assert.equal(ball.out, GOAL)
  assert.deepEqual(result(round), { score: 0, each: [0, 0], saves: 0, catches: 0, goals: 1, outs: 0 })
})

test('head, torso, arm or foot can each stop a ball, a two-handed gold catch counts four', () => {
  const targets = [[480, 135], [480, 266], [413, 288], [512, 513]]
  for (const [x, y] of targets) {
    const { round, turn, ball } = firstShot()
    Object.assign(ball, { x, y })
    play(round, [pose(standing(480), turn.impact)], { at: turn.impact + 100 })
    play(round, [pose(standing(480), turn.impact + 134)], { at: turn.impact + 234 })
    assert.equal(ball.out, SAVE, `${x}, ${y}`)
  }

  const { round, turn, ball } = firstShot()
  turn.kind = GOLD
  const points = standing(480)
  points[LEFT_HAND] = [ball.x - 21, ball.y + 2]
  points[RIGHT_HAND] = [ball.x + 21, ball.y + 2]
  play(round, [pose(points, turn.impact - 33)], { at: turn.impact + 170 })
  play(round, [pose(points, turn.impact + 33)], { at: turn.impact + 250 })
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
  round.next = 6
  const turn = round.turns[6]
  const centres = CENTRES[2]
  const points = centres.map(standing)
  play(round, points.map(p => pose(p, turn.from - 120)), { at: turn.from })
  const [a, b] = turn.balls
  assert.ok(Math.abs(a.x - b.x) > 120)
  const lane = LANES[2][turn.who]
  assert.ok(turn.balls.every(({ x }) => x >= lane[0] + 30 && x <= lane[1] - 30))
  assert.ok(turn.balls.every(({ x, y }) => (x >= 240 || y >= 148) && (x <= 752 || y >= 188)))
  const ours = points[turn.who]
  const other = points[1 - turn.who]
  ours[LEFT_HAND] = [a.x, a.y]
  other[LEFT_HAND] = [b.x, b.y]
  for (const dt of [-70, 130, 300]) play(round, points.map(p => pose(p, turn.impact + dt)), { at: turn.impact + dt + 150 })
  assert.deepEqual(turn.balls.map(one => one.out), [SAVE, GOAL])
  assert.equal(result(round).each[1 - turn.who], 0)
})

const blank = () => ({})
const up = () => ({ left: 'up', right: 'up' })
const wave = ({ clock }) => {
  const t = clock * STEP_MS
  const height = Math.sin(t / 231)
  const wide = Math.cos(t / 390) * 40
  return { left: [390 - wide, 205 - height * 125], right: [570 + wide, 205 + height * 125] }
}

function synthetic(react, { seed, fps = 12, late = 180, tremble = 0, little = false, sits = false, arm = 145 } = {}) {
  const round = setup(1, seed, little)
  const noise = mulberry32(seed * 49)
  const interval = 1000 / fps
  const buffer = []
  let seen = pose(null, -Infinity, false)
  let next = 0
  for (let tick = 1; tick <= 2250; tick++) {
    const at = STEP_MS * tick
    if (at >= next) {
      next += interval
      const how = react({ show: show(round), clock: tick })
      if (sits && !how.left && !how.right) {
        how.left = [429, 205 + arm - 24]
        how.right = [531, 205 + arm - 24]
      }
      const points = jointsOf({ ...how, sits }, 480).map(point => point && point.map(n => n + (noise() * 2 - 1) * tremble))
      buffer.push({ due: at + late, picture: pose(points, at) })
    }
    while (buffer[0]?.due <= at) seen = buffer.shift().picture
    play(round, [seen], { at })
  }
  return result(round)
}

test('reaching beats stillness, arms up and continuous waving across randomized rounds', t => {
  const average = (sample, field) => Number((sample.reduce((total, v) => total + v[field], 0) / sample.length).toFixed(2))
  const poses = { still: () => blank, up: () => up, wave: () => wave, aimed: () => person(0, 1), 'seated child': () => person(0, 1, { arm: 115, reaction: 740, sits: true }) }
  const scores = {}
  for (const [name, choose] of Object.entries(poses)) {
    const child = name === 'seated child'
    const sample = Array.from({ length: 30 }, (_, i) => synthetic(choose(), {
      seed: i + 1, tremble: child ? 10 : 6, fps: child ? 6 : 12, late: child ? 500 : 190, little: child, sits: child, arm: 115,
    }))
    scores[name] = { points: average(sample, 'score'), saves: average(sample, 'saves'), catches: average(sample, 'catches') }
  }
  t.diagnostic(JSON.stringify(scores))
  assert.ok(scores.aimed.saves >= 13)
  assert.ok(scores.aimed.catches >= 0.7)
  assert.ok(scores['seated child'].saves >= 11)
  for (const name of ['still', 'up', 'wave']) assert.ok(scores[name].points <= scores.aimed.points * 0.45, name)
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
  const pictures = new Set()
  const { result } = playBodyRound(table, {
    camera, a, b, onStep(numbers) {
      page.paint(table, numbers)
      const panel = numbers[4]
      const [, shot, balls] = panel
      if (!shot?.length) return
      peaks.frame = Math.max(peaks.frame, Buffer.byteLength(JSON.stringify({ f: numbers, n: 2300 })))
      peaks.drawing = Math.max(peaks.drawing, page.draws)
      for (const ball of balls) if (ball[2]) pictures.add(ball[2])
    },
  })
  t.diagnostic(`largest frame ${peaks.frame} bytes, ${peaks.drawing} canvas calls, outcome ${JSON.stringify(result)}`)
  assert.ok(result.each[0] >= 6)
  assert.ok(result.outs >= 4)
  assert.equal(result.saves + result.goals + result.outs, 16)
  assert.ok(pictures.has(SAVE) && pictures.has(GOAL) && pictures.has(OUT))
  assert.ok(peaks.frame > 0 && peaks.frame < 1024)
  assert.ok(peaks.drawing > 0 && peaks.drawing < 1500)
  assert.ok(page.sounds.includes('keeperKick') && page.sounds.includes('keeperSmack') && page.sounds.includes('keeperCrowd'))
})
