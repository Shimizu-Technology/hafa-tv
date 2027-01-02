// Synthetic cameras photograph held poses with rounded joints, camera tremble and occasional missing joints.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import { THROUGH, measure, playWall, startRound } from './rules.mjs'

const radians = n => n * Math.PI / 180
const BODIES = [
  { name: 'adult', hip: 0.99, torso: 0.47, width: 0.36, reach: 0.57 },
  { name: 'child', hip: 0.58, torso: 0.29, width: 0.24, reach: 0.36 },
  { name: 'broad adult', hip: 1.01, torso: 0.5, width: 0.46, reach: 0.57 },
  { name: 'chair', hip: 0.54, torso: 0.46, width: 0.36, reach: 0.55, chair: true },
  { name: 'stool', hip: 0.76, torso: 0.46, width: 0.36, reach: 0.55, stool: true },
]
const EASY_POSES = [[-72, -72], [0, 0], [-72, 0], [0, -72], [-18, 78], [78, -18], [43, 43], [-36, -36]]

function pose(body, id, errors, idle, old = false, leanOverride) {
  const { hip, torso, width, reach, chair, stool } = body
  const lean = leanOverride ?? (idle || (id !== 4 && id !== 5) ? 0 : id === 4 ? -21 : 21)
  const top = hip + torso
  const tilt = Math.tan(radians(lean)) * torso
  const shoulders = [[tilt - width / 2, top, 0], [tilt + width / 2, top, 0]]
  const hips = [[-width * 0.29, hip, 0], [width * 0.29, hip, 0]]
  const wing = idle || id !== 7 ? 0 : 0.19
  const arms = [-1, 1].map((way, i) => {
    const [x, y] = shoulders[i]
    if (!idle && id === 6 && !old) {
      const direction = radians(errors[i])
      const elbowX = x + way * reach * 0.43
      const elbowY = top - torso * 0.15
      return [[elbowX, elbowY, -0.035],
        [elbowX + way * reach * Math.sin(direction) * 0.49, elbowY + reach * Math.cos(direction) * 0.46, -0.08]]
    }
    if (idle && (chair || stool)) {
      return [[x + way * 0.04, y - reach * 0.56, -0.13],
        [x + way * 0.09, y - reach * 0.59, -0.25]]
    }
    const restAngle = body.name === 'broad adult' ? 76 : 84
    const angle = radians((idle ? restAngle : EASY_POSES[id][i]) + errors[i])
    const dx = way * Math.cos(angle) * reach * 0.88
    const dy = -Math.sin(angle) * reach * 0.88
    return [[x + dx * 0.57 + way * 0.033, y + dy * 0.46, -0.075],
      [x + dx, y + dy, -0.12]]
  })
  const knees = hips.map(([x], i) => [x + (i ? wing : -wing) * 0.43,
    chair ? hip - 0.075 : stool ? hip - 0.20 : hip * 0.52, chair || stool ? -0.35 : -0.025])
  const feet = knees.map(([x, y], i) => [x + (i ? wing : -wing) * 0.57,
    stool ? 0.055 : chair ? 0.03 : y * 0.10, chair || stool ? -0.34 : -0.04])
  return [[tilt, top + torso * 0.43, -0.015], ...shoulders, ...arms.map(a => a[0]), ...arms.map(a => a[1]), ...hips, ...knees, ...feet]
}

function picture(points, distance, height, rng, dropout, hands = 0.12, roll = 0, jitter = 1.2) {
  const pitch = Math.atan2(0.97 - height, distance)
  return points.map(([x, y, z], i) => {
    if (i >= 5 && i <= 6 && rng() < hands || i >= 7 && rng() < dropout) return null
    const depth = (z + distance) * Math.cos(pitch) + (y - height) * Math.sin(pitch)
    const up = (y - height) * Math.cos(pitch) - (z + distance) * Math.sin(pitch)
    const c = Math.cos(radians(roll)), s = Math.sin(radians(roll))
    const px = Math.round(50 + 87 * (x * c + up * s) / depth + (rng() - 0.5) * jitter)
    const py = Math.round(50 + 87 * (x * s - up * c) / depth + (rng() - 0.5) * jitter)
    return [px, py]
  })
}

const angle = (y, x) => Math.atan2(y, x) * 180 / Math.PI
const delta = (a, b) => Math.abs((a - b + 540) % 360 - 180)
function priorFits(points, id) {
  const [left, right] = EASY_POSES[id]
  if (![left, right].every((target, i) => {
    const shoulder = points[1 + i], hand = points[5 + i]
    return shoulder && hand && delta(angle(hand[1] - shoulder[1], (hand[0] - shoulder[0]) * (i ? 1 : -1)), target) <= 33
  })) return false
  if (id !== 4 && id !== 5 && id !== 7) return true
  if (id === 7) return [0, 1].every(i => {
    const hip = points[7 + i], knee = points[9 + i], foot = points[11 + i]
    if (!hip || !knee || !foot) return false
    const way = i ? 1 : -1
    const upper = angle((knee[0] - hip[0]) * way, knee[1] - hip[1])
    const lower = angle((foot[0] - knee[0]) * way, foot[1] - knee[1])
    return Math.max(delta(upper, 22), delta(upper, lower)) <= 15
  })
  const x = (points[1][0] + points[2][0] - points[7][0] - points[8][0]) / 2
  const y = (points[7][1] + points[8][1] - points[1][1] - points[2][1]) / 2
  return delta(angle(x, y), id === 4 ? -21 : 21) <= 15
}

test('camera model compares held, imperfect tries and idle poses against the previous grader', t => {
  const rng = mulberry32(250)
  for (let id = 0; id < EASY_POSES.length; id++) {
    const rates = []
    for (const error of [10, 18, 25]) {
      let size = 0, oldFit = 0, fit = 0, idleFit = 0, priorIdle = 0
      for (const body of BODIES) {
        if (id === 7 && (body.chair || body.stool)) continue
        for (const distance of [2.5, 3.25, 4]) {
          for (let n = 0; n < 28; n++) {
            size++
            const errors = [rng() * 2 - 1, rng() * 2 - 1].map(offset => 6 + offset * error * 1.7)
            const old = pose(body, id, errors, false, true)
            const now = pose(body, id, errors, false)
            const idle = pose(body, id, [rng() * 6 - 3, rng() * 6 - 3], true)
            const samples = mulberry32(Math.round(rng() * 2 ** 31))
            const seed = Math.round(samples() * 2 ** 31)
            const attempt = (joints, judge) => {
              const noise = mulberry32(seed)
              for (let look = 0; look < 11; look++) {
                const points = picture(joints, distance, 0.60, noise, 0)
                if (judge(points, id)) return true
              }
              return false
            }
            const fits = (points, shape) => measure(points, shape).grade >= THROUGH
            oldFit += Number(attempt(old, priorFits))
            fit += Number(attempt(now, fits))
            idleFit += Number(attempt(idle, fits))
            priorIdle += Number(attempt(idle, priorFits))
          }
        }
      }
      const percent = n => (100 * n / size).toFixed(1)
      rates.push(`${percent(oldFit)}→${percent(fit)}%`)
      assert.ok(idleFit / size < 0.03, `shape ${id}: idle ${percent(priorIdle)}→${percent(idleFit)}%`)
      assert.ok(fit >= oldFit, `shape ${id}, error ${error}°: ${rates.at(-1)}`)
      if (error === 18) t.diagnostic(`shape ${id} idle ${percent(priorIdle)}→${percent(idleFit)}%`)
    }
    t.diagnostic(`shape ${id} honest at 10° / 18° / 25°: ${rates.join(', ')}`)
  }
})

test('lost leg joints still allow standing stars across camera heights, while a chair or high stool never gets one', t => {
  let sawStar = 0, stoolStar = 0
  const runs = 48
  for (let seed = 1; seed <= runs; seed++) {
    const random = mulberry32(seed)
    const adult = BODIES[seed % 3]
    const posed = [pose(adult, 1, [0, 0]), pose(BODIES[3 + seed % 2], 1, [0, 0])]
    const stars = who => { // How many a round has for these people.
      const round = startRound(who.length)
      for (let at = 0; at < 67000; at += 67) {
        const places = who.map(points => ({
          here: true, sign: 0, seenAt: at - 220,
          points: picture(points, [1.8, 2.5, 3.5, 4][seed % 4], [0.6, 0.75, 0.95, 1.3][Math.floor(seed / 4) % 4], random, 0.05),
        }))
        playWall(round, places, { at, random })
      }
      return round.stars
    }
    sawStar += Number(stars(posed.slice(0, 1)) > 0)
    stoolStar += Number(stars(posed.slice(1)) > 0) + Number(stars(posed) > 0) // Not beside somebody who stands either.
  }
  assert.ok(sawStar >= runs * 0.8, `standing ${sawStar} of ${runs}`)
  assert.equal(stoolStar, 0)
  t.diagnostic(`standing ${sawStar}/${runs}; chair or high stool ${stoolStar}/${runs}`)
})

test('a tilted camera with noisy hips distinguishes a real ten-degree lean from upright', t => {
  let upright = 0, leaned = 0, runs = 0
  for (const body of BODIES.slice(0, 4)) for (const distance of [2.5, 3.5]) {
    for (const roll of [-8, 0, 8]) for (const way of [-1, 1]) for (let seed = 0; seed < 8; seed++) {
      runs++
      const random = () => way < 0 ? 0 : 0.99
      const shape = way < 0 ? 4 : 5
      for (const degrees of [0, 10]) {
        const noise = mulberry32(seed + 22)
        const round = startRound(1)
        const photo = pose(body, shape, [0, 0], false, false, way * degrees)
        const tick = at => playWall(round, [{
          here: true, sign: 0, seenAt: at - 220, points: picture(photo, distance, 0.6, noise, 0, 0.12, roll, 2.1),
        }], { at, random })
        tick(0)
        while (round.index < 3) tick(round.next)
        round.shape = shape
        Object.assign(round.lanes[0], { id: shape, turns: [] })
        for (let at = round.opened + 67; at < round.next; at += 67) tick(at)
        const fit = round.lanes[0].outcome >= THROUGH
        if (degrees === 0) upright += Number(fit)
        else leaned += Number(fit)
      }
    }
  }
  assert.equal(upright, 0)
  assert.ok(leaned >= runs * 0.90, `${leaned}/${runs} genuine ten-degree leans`)
  t.diagnostic(`upright ${upright}/${runs}; ten-degree lean ${leaned}/${runs}`)
})
