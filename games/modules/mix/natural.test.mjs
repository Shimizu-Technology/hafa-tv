import assert from 'node:assert/strict'
import test from 'node:test'
import { STEP_MS } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { MOVES } from './moves.mjs'
import { camera, player, PROFILES } from './players.test.mjs'
import { HIT, start, world, step } from './rules.mjs'

const rates = [6, 8, 15, 24]
const profiles = Object.values(PROFILES)

function play(seed, fps, age, count) {
  const random = mulberry32(seed)
  const seats = [{ id: 'p1', colorSlot: 0 }]
  const { state } = start({ seats, options: { people: count === 2 ? 'two' : 'one' }, now: 0 })
  const live = world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  const see = camera(count)
  const shapes = Array.from({ length: count }, (_, i) => profiles[(seed + i * 2) % profiles.length])
  const people = shapes.map((shape, i) => player(seed * 19 + i * 31, shape, i, count))
  const sampleNoise = mulberry32(seed + 74)
  const sent = [], appearances = new Map()
  let latest, arrived = 0, next = 0, pictures = 0
  for (let tick = 1; live.end === null && tick <= 4500; tick++) {
    const wall = Math.round(tick * STEP_MS)
    const card = live.round.boss?.findLast(beat => beat.since <= live.clock * STEP_MS) ?? live.round.current
    if (live.clock >= 0 && !appearances.has(card.n)) appearances.set(card.n, wall)
    if (wall >= next) {
      next += 1000 / fps
      if (sampleNoise() >= 0.1) {
        const bodies = people.map((pose, i) => {
          // Each person sees the new word 300 ms after the world shows it.
          const cue = appearances.get(card.n) ?? Infinity
          const since = wall >= cue + 300 ? wall - cue + (card.boss ? 1060 : 840) : -500
          const style = (seed + card.n + i) % 4
          const raised = Boolean((Math.floor(seed / 4) + card.n + i) % 2)
          return pose({ since, kind: card.kind, way: count === 1 ? card.way : i === 0 ? -1 : 1, style, raised })
        })
        const delay = age + Math.round(sampleNoise() * 70 - 35)
        const more = see(bodies, wall, delay)
        tremble(more, { picture: pictures++ * 2 + seed % 900, times: 1, torso: 14 })
        sent.push({ more, due: wall + delay, captured: wall })
      }
    }
    while (sent.length && sent[0].due <= wall) {
      const event = sent.shift()
      latest = event.more
      latest[1] = wall - event.captured
      arrived = wall
    }
    step(live, { p1: { more: latest, moreMs: wall - arrived } }, random)
  }
  assert.equal(live.end, 'done')
  return live.round
}

test('natural variants with high and low starting hands through the full live clock', t => {
  const totals = new Map(), variants = new Map()
  const track = (map, key, hit) => {
    const pair = map.get(key) ?? [0, 0]
    pair[0] += Number(hit)
    pair[1]++
    map.set(key, pair)
  }
  let boss = 0, bossHits = 0, short = 0, shortHits = 0
  for (const fps of rates) for (let n = 0; n < 72; n++) {
    const seed = 8_654_881 + n * 557 + fps * 3251
    const round = play(seed, fps, n % 2 === 0 ? 250 : 500, 1 + Number(n % 3 === 0))
    for (const card of [...round.cards, ...round.boss]) {
      if (card.resolved === null) continue
      card.lanes.forEach((lane, i) => {
        const hit = lane.outcome === HIT
        if (card.boss) { boss++; bossHits += Number(hit); return }
        if (card.until - card.since <= 3650) { short++; shortHits += Number(hit) }
        track(totals, `${card.kind}/${fps}`, hit)
        track(variants, `${card.kind}/${(seed + card.n + i) % 4}/${(Math.floor(seed / 4) + card.n + i) % 2}`, hit)
      })
    }
  }
  const percent = ([hit, all]) => Math.round(100 * hit / all)
  t.diagnostic(MOVES.map((name, i) => `${name} ${rates.map(fps => percent(totals.get(`${i}/${fps}`))).join('/')}`).join('\n'))
  t.diagnostic(`Boss ${bossHits}/${boss}, short cards ${shortHits}/${short}`)
  for (const [key, [hit, all]] of variants) {
    assert.ok(hit / all >= 0.7, `Variant ${key}: ${hit}/${all}`)
  }
  for (const [key, [hit, all]] of totals) {
    const fps = Number(key.split('/')[1])
    assert.ok(hit / all >= (fps === 6 ? 0.8 : 0.9), `Move ${key}: ${hit}/${all}`)
  }
  assert.ok(bossHits / boss >= 0.9, `${bossHits}/${boss} boss hits`)
  assert.ok(shortHits / short >= 0.9, `${shortHits}/${short} short cards`)
})
