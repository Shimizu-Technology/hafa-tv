import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/body.mjs'
import { createBodyMoves } from '../../camera/moves.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { BOTH, CLAP, DUCK, FISH, HAND, HOP, OPPOSITE, STRETCH } from './moves.mjs'
import { beginRound, playRound, REPLAY, SECONDS, SLOT_MS } from './rules.mjs'

const STEP = 1000 / 30
const WIDE = 4 / 3
const TYPES = [
  { name: 'Adult', torso: 0.47, hip: 0.96, width: 0.37, wait: 330, pace: 310 },
  { name: 'Child', torso: 0.29, hip: 0.57, width: 0.24, wait: 520, pace: 420 },
  { name: 'Senior', torso: 0.43, hip: 0.86, width: 0.34, wait: 690, pace: 590 },
]
const NAMES = ['raise', 'both', 'clap', 'duck', 'hop', 'stretch', 'point', 'opposite']
const JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]
const MISSING = [4, 0, 0, 0, 0, 0, 0, ...Array(26).fill(-1)]
const recording = JSON.parse(readFileSync(new URL('../../camera/recorded.json', import.meta.url)))
const samples = recording.hops.filter(([, joints]) => joints).map(([, joints]) => joints)
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
// Keep just the small frame-to-frame deviations from the recorded trajectory. No recorded person is projected.
const tremble = samples.map((joints, at) => joints.map((value, i) =>
  i % 3 === 2 ? 0 : (value - median(samples.slice(Math.max(0, at - 3), at + 4).map(row => row[i]))) / 1000))
const mix = (before, after, how) => before + (after - before) * how
const clamp = v => Math.max(0, Math.min(1, v))

function model({ torso, hip, width, pace }, { kind, way, time, sit, rest, variation, shortHop = false, sway = 0, low = false }) {
  const baseHip = sit ? hip * 0.62 : hip
  const hop = kind === HOP ? Math.sin(Math.PI * clamp(time / (shortHop ? 370 : 480))) * (0.058 + variation * 0.02) : 0
  const moving = clamp(Math.min(time / pace, (pace + 800 - time) / 330))
  const dip = [DUCK, OPPOSITE].includes(kind) ? moving * (sit ? 0.055 : 0.082) : 0
  const bendForward = low && sit ? dip / 0.055 * 0.64 : 0
  const top = baseHip + torso * Math.cos(bendForward) + hop - (bendForward ? 0 : dip)
  const shoulderDepth = -torso * Math.sin(bendForward)
  const hips = [-1, 1].map(side => [sway + side * width * 0.3, baseHip + hop - dip * (sit ? 0 : 0.8), 0])
  const shoulders = [1, -1].map(side => [sway + side * width / 2, top, shoulderDepth])
  const arms = shoulders.map(([x, y], i) => {
    const side = 1 - i * 2
    const second = rest === 'hidden' || rest === 'sling'
    const folded = rest === 'folded'
    const sideways = rest === 'armrests'
    const wrists = rest === 'clasped' ? side * torso * .025
      : folded ? -side * 0.18 : sideways ? x + side * torso * .33 : x + side * torso * .12
    const restX = rest === 'sling' && i === 1 ? torso * 0.12 : wrists
    const restY = folded ? 0.32 : rest === 'sling' && i === 1 ? 0.28 : sideways ? 0.57 : 0.92
    const hand = [sway + restX, y - torso * restY, folded ? -0.21 : -0.085]
    const bend = [x + side * torso * .16, y - torso * 0.54, -0.06]
    const readyArm = second ? i === 0 : -side === way
    let target = null
    if (kind === BOTH || (kind === HAND && readyArm)) {
      target = [[x + side * torso * .26, y - torso * 0.33, -0.10],
        [x + side * torso * .22, y + torso * .25, -0.145]]
      if (rest === 'cropped') target = [[x + side * torso * .26, y + torso * .15, -0.04],
        [x + side * torso * .22, y + torso * 1.08, -0.085]]
    }
    if (kind === CLAP) {
      target = [[x + side * torso * 0.05, y - torso * 0.52, -0.23],
        [sway + side * torso * 0.035, y - torso * (variation < .5 ? .41 : .73), -0.37]]
    }
    if ((kind === FISH || kind === STRETCH) && readyArm) {
      const diagonal = kind === FISH && variation < .5 ? -0.5 : 0.48
      target = [[x - way * torso * .42, y + torso * diagonal * .46, -0.07],
        [x - way * torso * .91, y + torso * diagonal, -0.083]]
    }
    if (rest === 'hidden' && i === 1) return [null, null]
    if (rest === 'sling' && i === 1) return [bend, hand]
    if (!target) return [bend, rest === 'behind' ? null : hand]
    if (kind === CLAP && rest === 'clasped') {
      const open = clamp(time / 240)
      const shut = clamp((time - 330) / 260)
      const opened = [sway + side * torso * .64, y - torso * .57, -0.20]
      return [
        target[0].map((value, k) => mix(bend[k], value, moving)),
        opened.map((value, k) => mix(mix(hand[k], value, open), target[1][k], shut)),
      ]
    }
    return [bend, hand].map((joint, j) => {
      if (kind !== CLAP && j === 1 && rest === 'cropped' && moving >= .63) return null
      if (j === 1 && rest === 'behind' && moving < .52) return null
      return joint.map((value, k) => mix(value, target[j][k], moving))
    })
  })
  const knees = hips.map(([x]) => [x, sit ? baseHip - 0.06 : hip * .52 + hop - dip * .25, sit ? -0.32 : -0.015])
  const feet = knees.map(([x]) => [x, 0.045 + hop, sit ? -0.29 : -0.02])
  const neck = torso * .42
  return [[sway, top + neck * Math.cos(bendForward * 1.85) - (bendForward ? 0 : dip * (sit ? .45 : .08)),
    shoulderDepth - neck * Math.sin(bendForward * 1.85)], ...shoulders, ...arms.map(pair => pair[0]),
    ...arms.map(pair => pair[1]), ...hips, ...knees, ...feet]
}

function photograph(body, distance, centre, noise, n, random, height) {
  const joints = Array(33).fill(null)
  const shake = tremble[n % tremble.length]
  const index = [0, 0, 1, 2, 3, 4, 5, 2, 3, 4, 5, 4, 5]
  const pitch = Math.atan2(0.95 - height, distance)
  body.forEach((point, i) => {
    if (!point) return
    const [x, y, z] = point
    const depth = (distance + z) * Math.cos(pitch) + (y - height) * Math.sin(pitch)
    const up = (y - height) * Math.cos(pitch) - (distance + z) * Math.sin(pitch)
    const dx = noise * (shake[index[i] * 3] + (random() - .5) * .0032)
    const dy = noise * (shake[index[i] * 3 + 1] + (random() - .5) * .0032)
    joints[JOINTS[i]] = [centre + x / depth + dx, 0.49 - up / depth + dy, 1]
  })
  return joints
}

function trial({ seed, body, rate, sit = false, rest = 'plain', noise = 1.5, lost = 0, late = 0, sway = false, little = false, standStill = false, height = .95 }) {
  const random = mulberry32(seed)
  const camera = createBodyMoves({ arms: true, people: 1 })
  const crowd = newCrowd({ by: 'camera', count: 1, sit: true })
  const round = beginRound({ people: 1, little, random })
  const distance = body.name === 'Child' ? 2.35 + random() * .45 : 2.85 + random() * .53
  const lag = [110, 245, 420][seed % 3]
  const first = random() * 1000 / rate
  const photos = []
  const rounds = []
  let newest = null
  let photo = 0
  let left = -1800 + first
  const variance = random()
  for (let step = -54; step <= SECONDS * 30; step++) {
    const at = step * STEP
    while (left <= at) {
      const duel = Math.max(0, Math.min(6, Math.floor(left / SLOT_MS)))
      const plan = round.plan[duel]
      const kind = round.n === duel && round.duel.peek ? round.duel.moves[0] : plan.kind === HOP && sit ? STRETCH : plan.kind
      const way = round.n === duel ? round.duel.side[0] : plan.side[0]
      const time = standStill ? -100 : left - duel * SLOT_MS - plan.turn - 130 - late - body.wait - (random() - .5) * 25
      const shift = sway && time < 0 ? 0.08 * Math.sin(left / 470) : 0
      const figure = model(body, { kind, way, time, sit, rest, variation: variance, sway: shift, shortHop: true, low: height < .65 })
      const joints = photograph(figure, distance, WIDE / 2, noise, seed * 11 + photo, random, height)
      if (random() >= lost) {
        const [pose] = camera({ at: left + 2000, width: WIDE, bodies: [joints], dark: false, meet: left < 0 })
        photos.push({ sent: left + lag + 20 * random(), at: left, pose })
      }
      left += 1000 / rate
      photo += 1
    }
    while (photos[0]?.sent <= at) newest = photos.shift()
    if (newest) {
      const { pose } = newest
      const data = [pose.sign, pose.side, pose.crouch, pose.lean, pose.left, pose.right, 0, ...(pose.outline ?? MISSING.slice(7))]
      const age = Math.round(Math.min(990, newest.sent - newest.at))
      follow(crowd, { more: [2, age, 133, ...data, ...MISSING], moreMs: at - newest.sent }, at, at < 0)
    }
    if (at < 0) continue
    playRound(round, crowd.people.map(person => placeOf(crowd, person, at)), { at })
    if (round.phase === REPLAY && rounds.length === round.n) {
      const { duel } = round
      rounds.push({ hits: Boolean(duel.lanes[0].hit), strikes: duel.lanes[0].strikes, kind: duel.moves[0], verdict: duel.verdict })
    }
  }
  return { rounds, score: round.score }
}

test('projected everyday gestures through the camera and body code with 1.5× recorded tremble', t => {
  const seeds = [701, 943, 1021, 1289, 1697, 1907, 2239, 3313, 4159, 4931]
  const failures = []
  for (const body of TYPES) for (const sit of [false, true]) for (const rate of [6, 10, 15, 30]) {
    const stats = new Map()
    let strikes = 0
    let wins = 0
    for (const [i, seed] of seeds.entries()) {
      const { rounds, score } = trial({ seed, body, sit, rate, rest: sit ? 'armrests' : 'plain', late: i % 2 ? 170 : 0 })
      for (const { kind, hits, strikes: fouls } of rounds) {
        const entry = stats.get(kind) ?? [0, 0]
        entry[0] += Number(hits)
        entry[1] += 1
        stats.set(kind, entry)
        strikes += fouls
      }
      wins += score[0]
    }
    t.diagnostic(`${body.name} ${sit ? 'seated' : 'standing'} ${rate}/s | ${[...stats].map(([kind, [a, b]]) => `${NAMES[kind]} ${a}/${b}`).join(', ')} | wins ${wins / seeds.length}, false starts ${strikes}`)
    if (stats.get(sit ? STRETCH : HOP)?.[1] !== seeds.length) failures.push('stance ' + body.name + '/' + sit + '/' + rate)
    for (const [kind, [hits, tries]] of stats) {
      if (hits / tries < (rate === 6 ? .8 : .9)) failures.push(body.name + '/' + sit + '/' + rate + ' ' + NAMES[kind] + ' ' + hits + '/' + tries)
    }
    if (wins / seeds.length < 3 || wins / seeds.length > 5) failures.push('wins ' + body.name + '/' + sit + '/' + rate + ' ' + wins / seeds.length)
    if (strikes) failures.push('false starts ' + body.name + '/' + sit + '/' + rate + ' ' + strikes)
  }
  assert.deepEqual(failures, [])
})

test('folded arms, a sling, a hidden arm and cropped raised wrists', t => {
  for (const rest of ['folded', 'sling', 'hidden', 'cropped']) for (const rate of [6, 10, 30]) {
    let tries = 0
    let hits = 0
    let fouls = 0
    for (const seed of [2617, 3168, 3527, 4448, 5231, 5862, 6359, 6812]) {
      const { rounds } = trial({ seed, body: TYPES[seed % TYPES.length], rate, rest, sit: seed % 2 === 0 })
      const usable = rounds.filter(({ kind }) => {
        if (rest === 'cropped') return kind === HAND || kind === BOTH
        return !['sling', 'hidden'].includes(rest) || (kind !== BOTH && kind !== CLAP)
      })
      tries += usable.length
      hits += usable.filter(row => row.hits).length
      fouls += rounds.reduce((total, row) => total + row.strikes, 0)
    }
    t.diagnostic(`${rest} ${rate}/s | ${hits}/${tries} natural moves, ${fouls} false starts`)
    assert.ok(hits >= tries * (rate === 6 ? .8 : .9), rest + '/' + rate)
    assert.equal(fouls, 0)
  }
})

test('late TV and missing pictures keep the villager fair and a shifting child gets no false start', t => {
  for (const body of TYPES) {
    let hits = 0, decisions = 0, wins = 0
    const seeds = [2081, 2707, 3187, 3457, 3767, 4373, 5167, 5927, 6397, 6971, 7603, 9041]
    for (const seed of seeds) {
      const { rounds, score } = trial({ seed, body, rate: 6, late: 300, lost: .25, little: body.name === 'Child' })
      hits += rounds.filter(row => row.hits).length
      decisions += rounds.filter(row => row.verdict).length
      wins += score[0]
    }
    t.diagnostic(`${body.name} | 300 ms TV delay and 25% drops at 6/s: ${hits} gestures and ${decisions} decisions out of ${seeds.length * 7}, ${wins / seeds.length} wins`)
    assert.ok(decisions >= seeds.length * 7 * .85)
    assert.ok(wins / seeds.length >= 2.5 && wins / seeds.length <= 5)
  }
  for (const seed of [709, 1117, 2371, 2729, 4357, 5279]) {
    const { rounds } = trial({ seed, body: TYPES[1], rate: 10, sway: true, standStill: true })
    assert.equal(rounds.length, 7)
    assert.ok(rounds.every(row => !row.hits && !row.strikes))
  }
})

test('held-out camera positions, phases and noise meet the gesture targets', t => {
  const select = mulberry32(0x729af1)
  const independent = mulberry32(0xa5e209)
  const seeds = [select, independent].flatMap(random =>
    Array.from({ length: 16 }, () => Math.floor(random() * 1_000_000)))
  const misses = []
  for (const body of TYPES) for (const sit of [false, true]) for (const rate of [6, 10, 30]) {
    const counts = Array(8).fill(0)
    let strikes = 0
    let wins = 0
    for (const [i, seed] of seeds.entries()) {
      const { rounds, score } = trial({ seed, body, sit, rate, rest: sit ? 'armrests' : 'plain', late: i % 2 ? 170 : 0 })
      rounds.forEach(row => { counts[row.kind] += Number(row.hits); strikes += row.strikes })
      wins += score[0]
    }
    const moves = counts.filter((_, i) => i !== (sit ? HOP : STRETCH))
    const label = body.name + ' ' + (sit ? 'seated ' : 'standing ') + rate + '/s'
    t.diagnostic(label + ' | worst cue ' + Math.min(...moves) + '/' + seeds.length + ', wins ' +
      (wins / seeds.length).toFixed(2) + ', false starts ' + strikes)
    if (moves.some(hits => hits < seeds.length * (rate === 6 ? .8 : .9)) || strikes) misses.push(label + ' | ' + moves.join(', '))
  }
  assert.deepEqual(misses, [])
})

test('modelled hands open from the lap and seated players bow toward a low phone', t => {
  const seeds = [2549, 3121, 3911, 4993, 5881, 6343, 7681, 8167]
  for (const rate of [6, 10, 30]) {
    let claps = 0, bows = 0, points = 0, fouls = 0
    for (const seed of seeds) for (const body of TYPES) {
      const clasped = trial({ seed, body, rate, sit: true, rest: 'clasped', height: .46 + (seed % 3) * .07 })
      const behind = trial({ seed, body, rate, sit: true, rest: 'behind' })
      claps += clasped.rounds.filter(row => row.kind === CLAP && row.hits).length
      bows += clasped.rounds.filter(row => [DUCK, OPPOSITE].includes(row.kind) && row.hits).length
      points += behind.rounds.filter(row => row.kind === FISH && row.hits).length
      fouls += clasped.rounds.reduce((total, row) => total + row.strikes, 0)
    }
    const count = seeds.length * TYPES.length
    t.diagnostic(`${rate}/s | hands open from lap ${claps}/${count}, low phone bows ${bows}/${count * 2}, hidden-hand pointing ${points}/${count}, ${fouls} false starts`)
    assert.ok(claps >= count * (rate === 6 ? .8 : .9))
    assert.ok(bows >= count * 2 * (rate === 6 ? .8 : .9))
    assert.ok(points >= count * .66)
    assert.equal(fouls, 0)
  }
})
