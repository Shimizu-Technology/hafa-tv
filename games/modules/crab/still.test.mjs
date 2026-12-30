// Whoever honestly stands still is never caught, and whoever dances is. Made-up people with the trembling of a real camera on
// them: games/camera/recorded.json has the joints of somebody who stands, hops and lunges in two free videos.
//   node --test games/modules/crab/still.test.mjs    also prints the table of evidence/p25.4-crab/README.md

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/body.mjs'
import { newCamera } from '../../test-body.mjs'
import { FREE_MS, LEAST, SWINGS, danced, swingsIn } from './rules.mjs'

const recorded = JSON.parse(readFileSync(new URL('../../camera/recorded.json', import.meta.url)))
const JOINTS = [1, 2, 7, 8, 11, 12] // Shoulders, hips, feet: what was recorded.
const TORSO = 15.5 // Of whoever stands there, in % of the picture's height.

// How far each recorded joint is from where it is on average, in torsos.
const standing = recorded.lunges.filter(([ms]) => ms > 500 && ms < 6_000).map(([, joints]) => joints)
const average = standing[0].map((_, i) => standing.reduce((sum, joints) => sum + joints[i], 0) / standing.length)
const LENT = { 0: 1, 3: 1, 4: 0, 5: 1, 6: 4, 9: 2, 10: 4 } // The others borrow it from one of those, half as much again.
function trembling(joint, picture) {
  const own = JOINTS.indexOf(joint)
  const k = (own < 0 ? LENT[joint] : own) * 3
  const round = 2 * (standing.length - 1)
  const n = (picture + (own < 0 ? 37 : 0)) % round
  const now = standing[n < standing.length ? n : round - n] // There and back, so it never leaps.
  return [0, 1].map(i => (now[k + i] - average[k + i]) / 10 / TORSO * (own < 0 ? 1.5 : 1))
}

// The pictures of one look, as the rules get them.
function look(how, { times = 1, fps = 30, torso = 21, from = 0, ms = 3_600, leaps = 0 }) {
  const camera = newCamera({ torso })
  const crowd = newCrowd({ by: 'camera', count: 1 })
  const places = []
  for (let n = 0; n < (ms + 300) / 1_000 * fps; n++) {
    const at = n * 1_000 / fps
    const more = camera(how(at))
    const picture = Math.round(at / 1_000 * 30)
    for (let joint = 0; joint < 13; joint++) {
      const i = 10 + joint * 2
      if (more[i] < 0) continue
      let [x, y] = trembling(joint, picture + from).map(way => way * times * torso)
      const isAway = joint >= 5 && ((picture >= 45 && picture < 45 + leaps) || (picture >= 62 && picture < 62 + leaps))
      if (isAway) [x, y] = [x + torso * 0.9, y - torso * 0.5]
      more[i] = Math.max(0, Math.min(100, Math.round(more[i] + x / 1.33)))
      more[i + 1] = Math.max(0, Math.min(100, Math.round(more[i + 1] + y)))
    }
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

test('standing takes no mangoes, and a small wave from far away does, also at 10 pictures a second', t => {
  const level = (how, more) => {
    const places = look(how, more)
    const scale = 125 / more.torso
    const ways = places.filter(({ at }) => at > 900).map(({ at }) => danced(places.filter(one => one.at > at - 800 && one.at <= at).map(one => ({ ...one, scale }))))
    return ways.filter(way => way > LEAST).length / ways.length
  }
  for (const torso of [12, 21, 32]) {
    const idle = level(HONEST.stands, { torso })
    const wave = [30, 15, 10].map(fps => level(SMALL['a small wave'], { torso, fps }))
    t.diagnostic(`torso ${torso}: standing ${idle.toFixed(2)}, a small wave ${wave.map(n => n.toFixed(2)).join(' ')}`)
    assert.ok(idle < 0.25, `${idle}`)
    assert.ok(wave.every(n => n > 0.6), `${wave}`)
  }
})
