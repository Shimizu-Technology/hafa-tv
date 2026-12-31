import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/people.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { MOVES } from './moves.mjs'
import { begin, play, HIT } from './rules.mjs'
import { camera, player, PROFILES } from './players.test.mjs'

const FPS = [6, 10, 15, 30]
const SEEDS = process.env.MIX_TUNE ? [559, 9763] : [920_069, 578_883, 393_094, 738_913, 659_531, 614_921]
const TRIES = process.env.MIX_TUNE ? 8 : 18

function attempt(seed, kind, fps, age, profile, mode = 'honest', count = 1) {
  const random = mulberry32(seed)
  const crowd = newCrowd({ by: 'camera', count, sit: true })
  const i = count === 1 ? 0 : seed % 2
  const poses = Array.from({ length: count }, (_, index) => player(seed + index * 313, index === i ? profile : PROFILES.adult, index, count))
  const see = camera(count)
  const round = begin({ people: count, random })
  const card = round.cards[0]
  // Every profile gets the same full window here. The round pacing and
  // shortest live windows are covered separately.
  card.kind = kind
  card.until = 6_350
  const way = count === 2 ? i === 0 ? -1 : 1 : seed % 2 ? -1 : 1
  card.way = way
  let picture = 0, latest, arrivedAt, next = seed % 37 - 630
  for (let tick = -20; tick < 241 && card.lanes[i].outcome === undefined; tick++) {
    const ms = tick * 1000 / 30
    if (next + age <= ms) {
      const captured = next
      next += 1000 / fps
      if ((picture++ + seed) % 10 !== 2) {
        latest = see(poses.map((pose, index) => pose({
          kind, since: captured, way, mode: index === i ? mode : 'still',
        })), captured + 1000, age)
        arrivedAt = captured + age
        tremble(latest, { picture: picture * 3 + seed % 1000, times: 1, torso: profile.short ? 12.5 : 16 })
      }
    }
    follow(crowd, latest && { more: latest, moreMs: ms - arrivedAt }, ms, ms < 0)
    if (ms >= 0) play(round, crowd.people.map(person => placeOf(crowd, person, ms)), { at: ms })
    if (card.lanes[i].hit) return HIT
  }
  return card.lanes[i].outcome
}

test('natural gestures through camera processing, with delay, dropped frames and recorded trembling', t => {
  const rows = [], failures = []
  for (const [kind, name] of MOVES.entries()) {
    const rates = FPS.map(fps => {
      let min = 1
      for (const [profileName, profile] of Object.entries(PROFILES)) {
        for (const age of [250, 500]) {
          let hits = 0
          for (let i = 0; i < TRIES; i++) {
            const seed = SEEDS[i % SEEDS.length] + Math.floor(i / SEEDS.length) * 1117 + kind * 213
            hits += Number(attempt(seed, kind, fps, age, profile) === HIT)
          }
          const rate = hits / TRIES
          min = Math.min(min, rate)
          if (rate < (fps === 6 ? 0.8 : 0.9)) failures.push(`${name} ${profileName} at ${fps}/s, ${age} ms: ${hits}/${TRIES}`)
        }
      }
      return Math.round(min * 100)
    })
    rows.push([name, ...rates].join(' | '))
  }
  t.diagnostic(['Worst rate by gesture across profiles and delays', 'Move | 6/s | 10/s | 15/s | 30/s', ...rows].join('\n'))
  assert.equal(failures.length, 0, failures.slice(0, 120).join('\n'))
})

test('repeating one lazy strategy scores far less than playing across the deck', t => {
  const rows = [], failures = []
  for (const mode of ['honest', 'still', 'up', 'wave', 'jump']) {
    let hits = 0, freeze = 0, total = 0
    const byKind = Array(MOVES.length).fill(0)
    for (const fps of [6, 15, 30]) for (const kind of MOVES.keys()) {
      for (let i = 0; i < 10; i++) {
        const won = attempt(41_967 + i * 1049, kind, fps, i % 2 ? 250 : 500, PROFILES.adult, mode) === HIT
        hits += Number(won)
        byKind[kind] += Number(won)
        if (kind === 1) freeze += Number(won)
        total++
      }
    }
    rows.push(`${mode} | ${hits}/${total} | ${freeze}/30`)
    t.diagnostic(`${mode}: ${byKind.join(',')}`)
    if (mode === 'honest') {
      if (hits < total * 0.9) failures.push(rows.at(-1))
    } else {
      const ceiling = { still: 0.06, up: 0.28, wave: 0.40, jump: 0.26 }
      if (hits > total * ceiling[mode] || mode === 'jump' && freeze > 0) failures.push(rows.at(-1))
    }
  }
  assert.deepEqual(failures, [])
  t.diagnostic(['Strategy | Moves scored | Freeze scored', ...rows].join('\n'))
})

test('the same moves count in both places with a second body in view', t => {
  const rows = [], failures = []
  const profiles = [PROFILES.child, PROFILES.senior, PROFILES.armrest, PROFILES.sling, PROFILES.hidden]
  const seeds = [72_139, 419_597]
  for (const [kind, name] of MOVES.entries()) {
    const rates = FPS.map(fps => {
      let worst = 1
      for (const age of [250, 500]) {
        let hits = 0
        for (const cohort of seeds) for (let i = 0; i < 20; i++) {
          const seed = cohort + i * 1523 + kind * 963
          hits += Number(attempt(seed, kind, fps, age, profiles[i % profiles.length], 'honest', 2) === HIT)
        }
        const trials = seeds.length * 20
        const rate = hits / trials
        worst = Math.min(worst, rate)
        if (rate < (fps === 6 ? 0.8 : 0.9)) failures.push(`${name} at ${fps}/s, ${age} ms: ${hits}/${trials}`)
      }
      return Math.round(worst * 100)
    })
    rows.push([name, ...rates].join(' | '))
  }
  t.diagnostic(['Worst rate with a second body across delays', 'Move | 6/s | 10/s | 15/s | 30/s', ...rows].join('\n'))
  assert.equal(failures.length, 0, failures.join('\n'))
})
