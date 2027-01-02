#!/usr/bin/env node
// Made-up people who play whole rounds of Shape Up, from a small child to somebody in an armchair, to see how hard it is before anybody real plays:
//
//   node games/test-shape-people.mjs [--rounds 300] [--pace easy|standard|fast]
//
// They see the TV late, as its video is, need time to see what a shape wants and then to get there, take left for right now and then, miss a shape
// altogether, are never quite exact, and put an arm right when its star stays dark. The camera sees them late too, and a little wrong. What they're like
// is guessed: the numbers of real rounds (gamesShapesRound in the log) will say better.

import { fileURLToPath } from 'node:url'
import { mulberry32 } from './test-helpers.mjs'
import { jointsOf } from './modules/shapes/look/body.js'
import { NONE, SHAPES, STRONG_ARMS, flipOf } from './modules/shapes/look/shapes.js'
import { PERFECT, THROUGH, late, playWall, showWall, startRound } from './modules/shapes/rules.mjs'

// see: ms until they know what to do, and how much that varies. move: ms to get there. off: degrees an arm is wrong. swap: how often left is taken for
// right. lapse: how often they're slow to notice at all. reach: how far up or down an arm goes, in degrees. shaky: how wrong the camera is, in % of a trunk.
export const PEOPLE = {
  'child of 5': { see: [1450, 400], move: 700, off: 15, swap: 0.25, lapse: 0.08, lean: 0.9, shaky: 3.5 },
  'child of 9': { see: [1150, 300], move: 560, off: 12, swap: 0.15, lapse: 0.04, lean: 1, shaky: 3 },
  'adult, first evening': { see: [980, 270], move: 540, off: 10, swap: 0.10, lapse: 0.03, lean: 1, shaky: 2.5 },
  'adult, good at it': { see: [660, 160], move: 420, off: 7, swap: 0.04, lapse: 0.01, lean: 1, shaky: 2.5 },
  'adult, seated': { see: [980, 270], move: 560, off: 10, swap: 0.10, lapse: 0.03, lean: 0.9, sits: true, shaky: 2.5 },
  'grandparent of 75': { see: [1300, 340], move: 820, off: 12, swap: 0.12, lapse: 0.05, lean: 0.85, reach: 75, shaky: 2.5 },
  'grandparent of 85, seated': { see: [1500, 400], move: 950, off: 13, swap: 0.15, lapse: 0.06, lean: 0.75, reach: 65, sits: true, shaky: 2.5 },
}
const LOOK_MS = 40, CAMERA_MS = 140
const REST = [62, 62, 0, 0]
const clamp = (n, low, high) => Math.max(low, Math.min(high, n)), soft = t => t * t * (3 - 2 * t)

// Where the 13 joints are for this shape, on the stage of games/body: y down, and a trunk of 125.
function pointsFor(shape, strong, [a, b]) {
  const [left, right, lean, legs] = shape, j = jointsOf([left + a, right + b, lean, legs], { strong })
  const about = ([x, y], [cx, cy], degrees) => { const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t); return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c] }
  const arm = ([shoulder, elbow, hand], off) => (strong ? [shoulder, about(elbow, shoulder, off / 2), about(hand, shoulder, off / 2)] : [shoulder, elbow, hand])
  const [l, r] = [arm(j.left, a), arm(j.right, -b)], hips = j.legs.map(([hip]) => hip), feet = j.legs.map(([, foot]) => foot)
  return [j.head, l[0], r[0], l[1], r[1], l[2], r[2], ...hips, ...hips.map((hip, i) => [(hip[0] + feet[i][0]) / 2, (hip[1] + feet[i][1]) / 2]), ...feet].map(([x, y]) => [480 + x * 255, 560 - y * 255])
}

export function newPerson(kind, random) {
  const who = PEOPLE[kind], wide = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
  const pose = shape => pointsFor(shape, false, [0, 0])
  let from = pose(REST), to = from, began = -1e6, seen = null, plans = []
  const at = ms => { const t = soft(clamp((ms - began) / who.move, 0, 1)); return from.map((p, i) => p.map((n, axis) => n + (to[i][axis] - n) * t)) }
  const goal = (id, off) => {
    const [left, right, lean, legs] = SHAPES[id], most = who.reach ?? 90
    return pointsFor([Math.max(left, -most), Math.max(right, -most), lean * who.lean, who.sits ? 0 : legs], id === STRONG_ARMS, off)
  }
  // glass: what's on the TV right now. -> where their joints are
  return (glass, ms) => {
    const row = glass?.[5][0], key = row ? `${glass[0]}:${row[0]}:${row[2] > 0}` : ''
    if (key !== seen) {
      seen = key
      const id = row?.[0] ?? NONE
      plans = []
      if (row?.[2]) plans.push([ms + 900, pose(REST)])
      else if (id !== NONE) {
        const slow = random() < who.lapse ? 1500 : 0, think = Math.max(300, who.see[0] + who.see[1] * wide()) + slow
        let off = [who.off * wide(), who.off * wide()], now = ms + think
        const other = flipOf(id)
        if (other !== id && random() < who.swap) { plans.push([now, goal(other, off)]); now += who.move + think * 0.6 }
        plans.push([now, goal(id, off)])
        for (let i = 0; i < 2; i++) { // A star that stays dark, and they look for the place.
          now += who.move + 700
          off = off.map(n => n * 0.5)
          plans.push([now, goal(id, off), (who.sits ? 3 : 7)])
        }
      }
    }
    while (plans.length > 0 && ms >= plans[0][0]) {
      const [, next, lights] = plans.shift()
      if (lights && glass[5][0][3 + 2] === 0 && (glass[5][0][1] & 3) === 3) continue // All there, so they stay.
      from = at(ms); to = next; began = ms
    }
    return at(ms).map((p, i) => (who.sits && i > 8 ? null : p.map(n => n + wide() * who.shaky * 1.25)))
  }
}

// A whole round. -> [[shape, outcome, missing, when, lead] per wall] for each of them.
export function playRound(kinds, { seed, delay = 300, pace = 'standard', levels = [] }) {
  const random = mulberry32(seed), people = kinds.map((kind, i) => newPerson(kind, mulberry32(seed * 101 + i * 7 + 1)))
  const state = { kind: 'play', round: startRound(kinds.length, pace) }, { round } = state, shown = [], looks = kinds.map(() => [])
  round.players.forEach((player, i) => { player.level = levels[i] ?? 0 })
  let tookAt = -Infinity
  for (let n = 0; round.index < 9 || round.at < round.next; n++) {
    const at = n * 1000 / 30
    while (shown.length > 1 && shown[1].at <= at - delay) shown.shift()
    const glass = shown[0]?.at <= at - delay ? shown[0].wall : null
    if (at - tookAt >= LOOK_MS) {
      tookAt = at
      people.forEach((person, i) => looks[i].push({ seenAt: at, points: person(glass && [...glass.slice(0, 5), [glass[5][i]]], at) }))
    }
    for (const list of looks) while (list.length > 1 && list[1].seenAt <= at - CAMERA_MS) list.shift()
    late(state, delay, false)
    playWall(round, looks.map(([one]) => (one && one.seenAt <= at - CAMERA_MS ? { here: true, sign: 0, ...one } : { here: false, sign: 4, seenAt: at, points: null })), { at, random })
    if (round.index >= 0) shown.push({ at, wall: structuredClone(showWall(round)) })
  }
  return Object.assign(round.log, { levels: round.players.map(({ level }) => level) })
}

// Many rounds of one: how many walls they get through, how many are Perfect, and each wall's share.
export function measureRounds(kinds, { rounds = 200, ...options } = {}) {
  const all = kinds.map(() => ({ through: [], perfect: [], walls: Array(10).fill(0) }))
  for (let seed = 1; seed <= rounds; seed++) playRound(kinds, { seed, ...options }).forEach((log, i) => {
    all[i].through.push(log.filter(([, outcome]) => outcome >= THROUGH).length)
    all[i].perfect.push(log.filter(([, outcome]) => outcome === PERFECT).length)
    log.forEach(([, outcome], wall) => { all[i].walls[wall] += outcome >= THROUGH ? 1 / rounds : 0 })
  })
  const mean = list => list.reduce((sum, n) => sum + n, 0) / list.length, share = (list, test) => list.filter(test).length / list.length
  return all.map(({ through, perfect, walls }) => ({ through: mean(through), perfect: mean(perfect), least: through.toSorted((a, b) => a - b)[Math.floor(rounds * 0.05)], full: share(through, n => n === 10), walls }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback)
  const rounds = Number(option('rounds', 200)), pace = option('pace', 'standard'), percent = n => String(Math.round(n * 100))
  console.log(`| ${pace} | Through | Perfect | 19 of 20 get at least | All ten | Wall 1 to 10, % |\n|---|---|---|---|---|---|`)
  const line = (name, { through, perfect, least, full, walls }) => console.log(`| ${name} | ${through.toFixed(1)} | ${perfect.toFixed(1)} | ${least} | ${percent(full)} % | ${walls.map(percent).join(' ')} |`)
  const only = option('only', null)
  for (const kind of Object.keys(PEOPLE)) if (!only || kind === only) line(kind, measureRounds([kind], { rounds, pace })[0])
  if (!only) {
  const two = ['adult, first evening', 'child of 5']
  measureRounds(two, { rounds, pace }).forEach((one, i) => line(`${two[i]}, beside ${i ? 'an adult' : 'a child of 5'}`, one))
  }
}
