// Whoever honestly stands still is never caught, and whoever dances is. Made-up people with the trembling of a real camera on
// them, from bench.test.mjs.
//   node --test games/modules/crab/still.test.mjs    also prints the table of evidence/p25.4-crab/README.md

import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/body.mjs'
import { newCamera } from '../../test-body.mjs'
import { JOINTS, TORSO, play, recorded, tremble } from './bench.test.mjs'
import { isAsleep } from './bot.test.mjs'
import { FREE_MS, SWINGS, swingsIn } from './rules.mjs'

// The pictures of one look, as the rules get them.
function look(how, { times = 1, fps = 30, torso = 21, from = 0, ms = 3_600, leaps = 0 }) {
  const camera = newCamera({ torso })
  const crowd = newCrowd({ by: 'camera', count: 1 })
  const places = []
  for (let n = 0; n < (ms + 300) / 1_000 * fps; n++) {
    const at = n * 1_000 / fps
    const more = camera(how(at))
    const picture = Math.round(at / 1_000 * 30)
    const isAway = joint => joint >= 5 && ((picture >= 45 && picture < 45 + leaps) || (picture >= 62 && picture < 62 + leaps))
    tremble(more, { picture: picture + from, times, torso, isAway })
    follow(crowd, { more, moreMs: 0 }, at, at < 300)
    places.push({ at, points: placeOf(crowd, crowd.people[0], at).points })
  }
  return places
}

const swing = (ms, speed) => Math.sin(ms / speed)
const down = (ms, long) => 75 + 250 * Math.min(1, ms / long)
const HONEST = {
  'stands': () => ({}),
  'breathes': ms => ({ duck: 0.02 + 0.015 * swing(ms, 600) }),
  'wobbles': ms => ({ side: 0.06 * swing(ms, 400), lean: 0.05 * swing(ms, 500) }),
  'one arm sinks in 3 s': ms => ({ right: [555, down(ms, 3_000)] }),
  'both arms sink in 3 s': ms => ({ right: [555, down(ms, 3_000)], left: [405, down(ms, 3_000)] }),
  'both arms sink in 2 s': ms => ({ right: [555, down(ms, 2_000)], left: [405, down(ms, 2_000)] }),
  'on a chair': () => ({ sits: true }),
}
const DANCES = {
  'both arms': ms => ({ left: [400, 230 + swing(ms, 200) * 90], right: [560, 230 + swing(ms, 200) * 90] }),
  'both arms, on a chair': ms => ({ sits: true, left: [400, 230 + swing(ms, 200) * 90], right: [560, 230 - swing(ms, 200) * 90] }),
  'hops': ms => ({ jump: Math.max(0, swing(ms, 239) * 2 - 1) }),
  'steps from side to side': ms => ({ side: 0.4 * swing(ms, 250) }),
}
const SMALL = { // Not caught each time, and that's fine: small doesn't count.
  'a wide wave': ms => ({ right: [560 + swing(ms, 160) * 70, 100] }),
  'a small wave': ms => ({ right: [560 + swing(ms, 140) * 40, 110] }),
  'leans a little': ms => ({ sits: true, lean: 0.5 * swing(ms, 300) }),
}
const LEAPS = { 'joints leap, 1 picture': 1, 'joints leap, 3 pictures': 3, 'joints leap, 6 pictures': 6 }

const track = (places, from, back = 1_800) => places.filter(({ at }) => at >= from - back && at <= from && at >= FREE_MS)
// Is it caught at any moment of the look?
const isCaught = (places, ms) => places.some(({ at }, n) => n % 3 === 0 && at <= ms && swingsIn(track(places, at)) >= SWINGS)

function shareCaught(how, more) {
  let [caught, all] = [0, 0]
  for (const torso of [12, 21, 32]) {
    for (const from of [0, 60, 110]) {
      all += 1
      if (isCaught(look(how, { torso, from, ...more }), 3_600)) caught += 1
    }
  }
  return Math.round(caught / all * 100)
}

const WAYS = [{ times: 1 }, { times: 2 }, { times: 1, fps: 15 }, { times: 1, fps: 10 }]

test('standing, breathing, wobbling and arms that sink are never caught, also with twice the trembling', t => {
  t.diagnostic('% of looks of 3.6 s caught: as recorded, twice the trembling, 15 and 10 pictures a second')
  for (const [name, how] of Object.entries(HONEST)) {
    const shares = WAYS.map(way => shareCaught(how, way))
    t.diagnostic(`${name}: ${shares.join(' ')}`)
    assert.deepEqual(shares, [0, 0, 0, 0], name)
  }
  t.diagnostic(`stands, with three times the trembling: ${shareCaught(HONEST.stands, { times: 3 })}`) // No promise.
})

test('joints the model puts elsewhere for a moment catch nobody', t => {
  for (const [name, leaps] of Object.entries(LEAPS)) {
    const shares = WAYS.slice(0, 2).map(way => shareCaught(HONEST.stands, { ...way, leaps }))
    t.diagnostic(`${name}: ${shares.join(' ')}`)
    assert.deepEqual(shares, [0, 0], name)
  }
})

test('whoever dances on is caught, near or far, on a chair, and by a slow phone', t => {
  for (const [name, how] of Object.entries({ ...DANCES, ...SMALL })) {
    const shares = WAYS.map(way => shareCaught(how, way))
    t.diagnostic(`${name}: ${shares.join(' ')}`)
    if (DANCES[name]) assert.deepEqual(shares, [100, 100, 100, 100], name)
  }
})

test('the recorded people: standing is nothing, and each hop is', t => {
  const at = (list, from, to) => swingsIn(list.filter(([ms, joints]) => joints && ms >= from && ms < to).map(([ms, joints]) => {
    const points = Array(13).fill(null)
    JOINTS.forEach((joint, k) => { points[joint] = [0, 1].map(i => joints[k * 3 + i] / 10 / TORSO * 125) })
    return { at: ms, points }
  }))
  for (let from = 500; from < 4_800; from += 300) assert.equal(at(recorded.lunges, from, from + 1_800), 0, `${from}`)
  assert.equal(at(recorded.hops, 5_600, 6_400), 0, 'between two hops')
  const hops = [5_800, 7_900, 10_000, 12_100].map(from => at(recorded.hops, from, from + 1_800))
  t.diagnostic(`hops: ${hops.join(' ')}`)
  assert.ok(hops.every(n => n >= SWINGS), `${hops}`)
})

// Points of whole rounds, the golden one with its three among them: small, middle and large in the picture, and each with
// two other parts of the trembling.
const scores = (how, more) => [12, 21, 32].flatMap(torso => [0, 50].map(from => play({ a: ({ ms }) => how(ms), torso, from, seed: torso + from, times: 1, ...more })))
const turn = (ms, long) => Math.sin(ms / long * 2 * Math.PI)
const TINY = {
  'sways a little on a chair': ms => ({ sits: true, side: 0.1 * turn(ms, 2_000) }),
  'leans a little, slowly': ms => ({ sits: true, lean: 0.25 * turn(ms, 3_000) }),
  'lifts one hand a little': ms => ({ sits: true, right: [555, 250 + 20 * turn(ms, 1_200)] }),
  'the same, slowly': ms => ({ sits: true, right: [555, 250 + 20 * turn(ms, 2_200)] }),
}

test('whoever does nothing gets nothing but the gold, however much the camera trembles', t => {
  for (const [name, how] of [['stands', () => ({})], ['sits', () => ({ sits: true })], ['breathes', HONEST.breathes]]) {
    const shares = WAYS.map(way => scores(how, way).map(({ score }) => score))
    t.diagnostic(`${name}: ${shares.map(list => list.join(' ')).join(' | ')}`)
    assert.ok(shares.flat().every(score => score === 3), name)
  }
})

test('the smallest movements on a chair get there slowly, take a few, and are never caught', t => {
  const good = Math.min(...[1, 2, 3].map(seed => play({ seed, times: 1, a: ({ ms, phase }) => (isAsleep(phase.kind) ? DANCES['both arms'](ms) : {}) }).score))
  t.diagnostic(`somebody who dances with both arms and stands still: at least ${good}`)
  for (const [name, how] of Object.entries(TINY)) {
    const rounds = [{}, { fps: 10 }].flatMap(way => scores(how, way))
    const each = rounds.map(({ score }) => score)
    const average = each.reduce((a, b) => a + b, 0) / each.length
    t.diagnostic(`${name}: ${each.join(' ')}, on average ${Math.round(average / good * 100)} %`)
    assert.ok(rounds.every(({ caught }) => caught === 0), name)
    assert.ok(each.every(score => score >= 5 && score < good * 0.65), name)
    assert.ok(average > good * 0.18 && average < good * 0.5, name)
  }
})

test('a nose that is lost for a moment, again and again, costs nobody the mangoes, and earns none', t => {
  const hides = ms => (ms % 2_500 < 370 ? [0] : [])
  for (const fps of [10, 15, 30]) {
    const more = { fps, hides, age: 250, seed: 1, times: 1 }
    const { score, caught } = play({ ...more, a: ({ ms }) => TINY['leans a little, slowly'](ms) })
    const idle = [1, 2].flatMap(times => [12, 21, 32].map(torso => play({ ...more, times, torso, a: () => ({ sits: true }) }).score))
    t.diagnostic(`${fps} pictures a second: leans ${score}, sits still ${idle.join(' ')}`)
    assert.ok(score >= 6 && caught === 0)
    assert.ok(idle.every(one => one === 3))
  }
})

test('trembling legs are no stomping', () => {
  const { score, round } = play({ a: () => ({}), seed: 17, torso: 32, fps: 10, age: 500, times: 2, from: 50 })
  assert.deepEqual([score, round.each[0].invites], [3, 0])
})
