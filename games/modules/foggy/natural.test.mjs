// Real ways to wipe and to answer: people in three dimensions, small and tall, quick and slow, on a chair, with short, bent,
// slung or unseen arms, in front of a phone that stands somewhere under a TV. Their joints go through the camera page's own
// code (games/camera/moves.mjs), tremble as recorded from a real camera, and come late, to the round as it's played.

import assert from 'node:assert/strict'
import test from 'node:test'
import { createBodyMoves } from '../../camera/moves.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { PHOTOS } from './bench.test.mjs'
import { shareOf } from './glass.mjs'
import * as foggy from './rules.mjs'

const { ASKS, SHOWS, WIPES } = foggy
const WIDTH = 1.33
const clamp = n => Math.max(0, Math.min(1, n))
const ease = n => (1 - Math.cos(Math.PI * clamp(n))) / 2
const radians = degrees => degrees * Math.PI / 180

// Lengths in metres, and of the arm in trunks. wipes: how far a hand goes to the side and up and down, in arms, and how often
// a second. slow: until they begin to answer once they know. moves: how long that takes.
export const PEOPLE = {
  adult: { tall: 1.7, arm: 1.22, wipes: [0.8, 0.62, 0.75], slow: 500, moves: 450 },
  child: { tall: 1.12, arm: 1.12, wipes: [0.75, 0.6, 0.95], slow: 800, moves: 400, wild: 1 },
  senior: { tall: 1.6, arm: 1.18, wipes: [0.55, 0.42, 0.4], slow: 1_050, moves: 850 },
  chair: { tall: 1.66, arm: 1.2, seated: true, wipes: [0.72, 0.55, 0.65], slow: 600, moves: 500 },
  sofa: { tall: 1.6, arm: 1.16, seated: true, noHips: true, wipes: [0.6, 0.45, 0.5], slow: 900, moves: 700 },
  sling: { tall: 1.7, arm: 1.2, sling: true, wipes: [0.8, 0.6, 0.7], slow: 600, moves: 500 },
  unseen: { tall: 1.7, arm: 1.2, unseen: true, wipes: [0.8, 0.6, 0.7], slow: 600, moves: 500 },
  near: { tall: 1.75, arm: 1.25, near: true, wipes: [0.9, 0.7, 0.7], slow: 500, moves: 450 },
}
// How somebody says "that one", without being told more than "Lean!" and an arrow.
export const ANSWERS = {
  'leans': { lean: 15 }, 'leans a little': { lean: 10 }, 'leans, hands on the thighs': { lean: 13, thighs: true, seated: true },
  'leans, one arm on an armrest': { lean: 13, armrest: true, seated: true },
  'steps': { step: 0.38 }, 'steps a little': { step: 0.24 },
  'points to the side': { arm: 88, flex: 8, forward: 15 }, 'points down to the sign': { arm: 62, flex: 10, forward: 35 },
  'points with a bent arm': { arm: 78, flex: 48, forward: 25 },
}

// Somebody, somewhere in front of the phone. Returns their 33 joints as the model finds them for how they are now.
function body(kind, seed, width = WIDTH) {
  const random = mulberry32(seed)
  const vary = (base, range) => base + (random() - 0.5) * 2 * range
  const tall = kind.tall * vary(1, 0.07)
  const torso = tall * 0.3
  const shoulder = tall * (kind.seated ? 0.56 : 0.81)
  const lens = vary(0.74, 0.1)
  const away = kind.near ? vary(1.75, 0.12) : vary(kind.seated ? 2.1 : 2.45, 0.35)
  const height = vary(0.8, 0.2)
  const tilt = (shoulder - torso * 0.55 - height) / away // The phone leans until they're in the picture.
  const angle = radians(vary(0, 12))
  const long = torso * kind.arm * vary(1, 0.07)
  const off = vary(0, width < 1 ? 0.03 : 0.08)
  const good = random() < 0.5 ? 0 : 1 // The arm that's fine, for somebody with one.
  const rhythm = [vary(1, 0.15), vary(0, 1.5), vary(1, 0.2)]
  // Each arm: where the hand is from its shoulder, in arms: to its own side, up, towards the phone.
  function joints({ lean = 0, step = 0, hands }) {
    const list = []
    const put = (id, x, y, z = 0, seen = 1) => {
      // Everything over the hips goes over with a lean.
      const up = y - (shoulder - torso)
      const [sin, cos] = [Math.sin(radians(lean)), Math.cos(radians(lean))]
      const [lx, ly] = up > 0 ? [x * cos + sin * up, shoulder - torso + cos * up - x * sin] : [x, y]
      const across = lx * Math.cos(angle) - z * Math.sin(angle)
      const far = away - z * Math.cos(angle) - lx * Math.sin(angle)
      const [px, py] = [width / 2 + (across + step + off) * lens / far, 0.5 + (height - ly) * lens / far + tilt * lens]
      // Outside of the picture the model still guesses, and says that it does.
      list[id] = [px, py, px < 0 || px > width || py < 0 || py > 1 ? 0.1 : seen]
    }
    put(0, 0, shoulder + torso * 0.5, 0.08)
    for (const [n, way] of [-1, 1].entries()) {
      const sx = way * torso * 0.36
      const [hx, hy, hz] = hands[n].map(value => value * long)
      const reach = Math.min(long * 0.99, Math.max(0.15 * long, Math.hypot(hx, hy, hz)))
      const by = reach / Math.max(1e-6, Math.hypot(hx, hy, hz))
      const hand = [hx * by, hy * by, hz * by]
      // The elbow hangs a little under the straight line, as far as the arm is bent.
      const drop = Math.sqrt(Math.max(0, (long / 2) ** 2 - (reach / 2) ** 2))
      const flat = Math.hypot(hand[0], hand[2]) / Math.max(1e-6, reach)
      const elbow = [hand[0] / 2 + way * drop * 0.35 * flat, hand[1] / 2 - drop * 0.85 * Math.max(0.3, flat), hand[2] / 2]
      const seen = kind.unseen && n !== good ? 0.1 : 1
      // The model calls it from the person's own side, and seen from the front their left is at the larger x.
      const id = way > 0 ? 11 : 12
      put(id, sx, shoulder)
      put(id + 2, sx + elbow[0], shoulder + elbow[1], elbow[2], seen)
      put(id + 4, sx + hand[0], shoulder + hand[1], hand[2], seen)
      put(id + 12, way * torso * 0.24, shoulder - torso, 0, kind.noHips ? 0.1 : 1)
      put(id + 14, way * torso * 0.26, shoulder - torso * (kind.seated ? 1.05 : 1.85), kind.seated ? torso * 0.8 : 0, kind.noHips ? 0.1 : 1)
      put(id + 16, way * torso * 0.28, shoulder - torso * (kind.seated ? 1.7 : 2.6), kind.seated ? torso * 0.75 : 0, kind.noHips ? 0.1 : 1)
    }
    return list
  }
  const REST = kind.seated ? [0.12, -0.72, 0.45] : [0.1, -0.97, 0.05]
  const side = (hand, n) => [hand[0] * (n === 0 ? -1 : 1), hand[1], hand[2]]
  const fix = hands => hands.map((hand, n) => (kind.sling && n !== good ? side([-0.45, -0.42, 0.4], n) : hand))
  const wipes = ms => {
    const [wide, high, often] = kind.wipes
    const t = ms / 1000 * often * rhythm[0]
    const hands = [0, 1].map(n => {
      const p = t * Math.PI * 2 + n * rhythm[1]
      return side([wide * (0.42 + 0.5 * Math.sin(p)), 0.12 + high * Math.sin(p * 0.37 * rhythm[2] + n * 2.1), 0.45], n)
    })
    // Whoever has one arm goes across with it.
    if (kind.sling || kind.unseen) hands[good] = side([wide * (0.1 + 0.95 * Math.sin(t * Math.PI * 2)), 0.12 + high * Math.sin(t * Math.PI * 2 * 0.31), 0.5], good)
    const sway = (kind.wild ? 5 : 2.5) * Math.sin(t * Math.PI * 2 * 0.5)
    return { lean: sway, hands: fix(hands) }
  }
  // One hand in a pocket, and only the other one wipes. Or they clap at the belly, glad about what they see.
  const wipesWithOne = ms => { const { lean, hands } = wipes(ms); hands[1 - good] = side(REST, 1 - good); return { lean, hands: fix(hands) } }
  // Or it only rubs a small spot out at the side, right beside a sign.
  const [spotX, spotY, spotWide, spotHigh, spotOften] = [vary(0.76, 0.1), vary(-0.12, 0.22), vary(0.27, 0.08), vary(0.16, 0.08), vary(0.75, 0.25)]
  const rubs = ms => {
    const p = ms / 1000 * spotOften * Math.PI * 2
    const hands = [side(REST, 0), side(REST, 1)]
    hands[good] = side([spotX + spotWide * Math.sin(p), spotY + spotHigh * Math.sin(p * 0.7), 0.4], good)
    return { hands: fix(hands) }
  }
  const claps = ms => ({ hands: [0, 1].map(n => side([-0.12 + 0.3 * Math.abs(Math.sin(ms / 1000 * Math.PI * 2.2)), -0.42, 0.5], n)) })
  const mix = (a, b, t) => ({
    lean: (a.lean ?? 0) + ((b.lean ?? 0) - (a.lean ?? 0)) * t, step: (a.step ?? 0) + ((b.step ?? 0) - (a.step ?? 0)) * t,
    hands: a.hands.map((hand, n) => hand.map((value, k) => value + (b.hands[n][k] - value) * t)),
  })
  // Seen from the front everything is the other way round: `way` is on the TV, and the picture isn't a mirror.
  function answers(how, way) {
    const own = way > 0 ? 0 : 1 // Which of the hands is on that side.
    const hands = [side(REST, 0), side(REST, 1)]
    if (how.thighs) { hands[0] = side([-0.05, -0.62, 0.55], 0); hands[1] = side([-0.05, -0.62, 0.55], 1) }
    if (how.armrest) hands[own] = side([0.42, -0.5, 0.4], own)
    if (how.arm) {
      // With one good arm they point across themselves when they must.
      const one = kind.sling || kind.unseen ? good : own
      const [up, ahead] = [radians(how.arm * vary(1, 0.08)), radians(how.forward * vary(1, 0.3))]
      const length = Math.cos(radians(how.flex / 2))
      const out = Math.sin(up) * Math.cos(ahead) * length
      hands[one] = side([one === own ? out : -out, -Math.cos(up) * length, Math.sin(up) * Math.sin(ahead) * length + 0.05], one)
    }
    return { lean: -way * (how.lean ?? 0) * vary(1, 0.12), step: -way * (how.step ?? 0) * (tall / 1.7) * vary(1, 0.12), hands: fix(hands) }
  }
  return { joints, wipes, wipesWithOne, rubs, claps, answers, mix, rest: () => ({ hands: fix([side(REST, 0), side(REST, 1)]) }) }
}

// One photo with somebody in front of a real camera page. plan: ({ ms, round, one }) => how they are. Returns the round.
export function photo({ who, seed, fps = 30, late = 200, times = 1, right = 1, width = WIDTH, plan, until = () => false }) {
  const kind = PEOPLE[who]
  const random = mulberry32(seed * 31)
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = foggy.start({ seats, random, now: 0, photos: PHOTOS, used: [], options: { people: 'one' } })
  const [pick] = PHOTOS
  const choices = right ? ['Somebody', pick.name] : [pick.name, 'Somebody']
  const world = foggy.world({ ...state, step: 'play', camera: 'p1', on: true, round: 1, foggy: { ...state.foggy, total: 6, photo: { ...pick, choices } } }, { seats, random })
  const { round } = world
  const one = body(kind, seed, width)
  const see = createBodyMoves({ arms: true, people: 1 })
  const EMPTY = Array(26).fill(-1)
  const way = []
  let [news, newsAt, next, n] = [null, 0, seed % 37, 0]
  while (foggy.over(world) === null && round.phase !== SHOWS && !until(round)) {
    const real = world.step * STEP_MS
    if (real >= next) {
      next += 1000 / fps
      n += 1
      if ((n + seed) % 12 !== 5) { // One picture in twelve never comes.
        const joints = one.joints(plan({ ms: world.clock * STEP_MS, real, round, one }))
        const [{ sign, side, crouch, lean, left, right: arm, jump, outline = EMPTY }] = see({ at: real + 1, width, bodies: [joints] })
        const more = [2, late, width * 100, sign, side, crouch, lean, left, arm, Number(jump), ...outline, 4, 0, 0, 0, 0, 0, 0, ...EMPTY]
        tremble(more, { picture: n * Math.round(30 / fps) + seed % 1_000, times, torso: 17 })
        way.push({ more, due: real + late + (seed * n * 7 % 60) })
      }
    }
    while (way.length > 0 && way[0].due <= real) { news = way.shift().more; newsAt = real }
    foggy.step(world, { p1: { more: news, moreMs: real - newsAt, pressed: false } }, random, state)
  }
  return round
}

// Wipes, looks for `knows` ms after the names came, and answers in one way, held until it's taken or for 2.8 s.
const TRY_MS = 2_800
function trial({ who, how, seed, way = seed % 2 ? 1 : -1, knows = PEOPLE[who].slow, ...more }) {
  const kind = PEOPLE[who]
  let [from, was, to] = [null, null, null]
  const round = photo({
    who, seed, ...more, right: way > 0 ? 1 : 0,
    plan({ ms, round, one }) {
      if (ms <= 0) return one.rest()
      if (round.phase === ASKS && from === null && ms > round.since + knows) [from, was, to] = [ms, one.wipes(ms), one.answers(ANSWERS[how], way)]
      return from === null ? one.wipes(ms) : one.mix(was, to, ease((ms - from) / kind.moves))
    },
    until: round => from !== null && round.at - (more.late ?? 0) > from + kind.moves + TRY_MS,
  })
  return { hit: round.phase === SHOWS && round.answer === (way > 0 ? 1 : 0), wrong: round.phase === SHOWS && round.answer >= 0 && round.answer !== (way > 0 ? 1 : 0), ms: round.at - (from ?? 0), stars: round.stars }
}

const FPS = [30, 15, 10, 6]
const SETS = process.env.SEEDS ? process.env.SEEDS.split(',').map(Number) : [11, 4_210, 90_007]
const EACH = 8

test('real answers count: nine of ten from everybody and hardly less in any one way, four of five at 6 pictures a second', t => {
  const low = []
  const points = {}
  for (const how of Object.keys(ANSWERS)) {
    const row = []
    for (const who of Object.keys(PEOPLE)) {
      if (ANSWERS[how].seated && !PEOPLE[who].seated) continue
      if (ANSWERS[how].step && PEOPLE[who].seated) continue
      const counts = []
      const rates = FPS.map(fps => {
        const all = SETS.flatMap(set => Array.from({ length: EACH }, (_, i) => trial({ who, how, fps, seed: set + i * 37 })))
        const share = all.filter(({ hit }) => hit).length / all.length
        const wrong = all.filter(one => one.wrong).length
        counts.push(share)
        if (share < 0.8 || wrong > 0) low.push(`${who} ${how} ${fps}: ${Math.round(share * 100)} %, ${wrong} wrong`)
        return Math.round(share * 100)
      })
      const most = counts.slice(0, 3).reduce((sum, share) => sum + share, 0) / 3 // 30, 15 and 10 a second.
      if (ANSWERS[how].arm) (points[who] ??= []).push(most)
      if (most < (ANSWERS[how].arm ? 0.85 : 0.9)) low.push(`${who} ${how}: ${Math.round(most * 100)} %`)
      row.push(`${who} ${rates.join('/')}`)
    }
    t.diagnostic(`${how}: ${row.join(', ')}`)
  }
  for (const [who, all] of Object.entries(points)) if (all.reduce((sum, share) => sum + share, 0) / all.length < 0.9) low.push(`${who} points: ${all}`)
  assert.deepEqual(low, [])
})

test('a phone that stands upright: the hand that points is out of the picture', t => {
  const low = []
  for (const who of ['adult', 'child', 'senior', 'chair', 'near']) for (const how of ['points to the side', 'points down to the sign', 'leans']) {
    const all = SETS.flatMap(set => Array.from({ length: EACH }, (_, i) => trial({ who, how, fps: 15, width: 0.6, seed: set + i * 37 })))
    const share = all.filter(({ hit }) => hit).length / all.length
    t.diagnostic(`${who} ${how}: ${Math.round(share * 100)} %`)
    if (share < 0.85) low.push(`${who} ${how}: ${Math.round(share * 100)} %`)
  }
  assert.deepEqual(low, [])
})

// A slow hand that turns around out at the side looks like one that points for nearly a second: older people wipe like that.
test('wiping on while the names hang there answers nothing, nor does clapping, and wiping with one hand, also a slow one, not once in a hundred', t => {
  const low = []
  const slow = [0, 0]
  for (const who of Object.keys(PEOPLE)) for (const how of ['wipes', 'wipesWithOne', 'claps', 'wipesWithOne, slower']) {
    if (how !== 'wipes' && (PEOPLE[who].sling || PEOPLE[who].unseen)) continue
    let wrong = 0
    let count = 0
    for (const fps of FPS) for (const set of SETS) for (let i = 0; i < 4; i++) {
      const round = photo({ who, fps, seed: set + i * 53, plan: ({ ms, one, round }) => {
        if (ms <= 0) return one.rest()
        if (round.phase === WIPES) return one.wipes(ms)
        return how.endsWith('slower') ? one.wipesWithOne(ms * 0.8) : one[how](ms)
      } })
      count += 1
      if (round.answer >= 0) wrong += 1
    }
    t.diagnostic(`${who} ${how}: ${wrong} of ${count}`)
    if (how.startsWith('wipesWithOne')) { slow[0] += wrong; slow[1] += count }
    if (wrong / count > 0.1) low.push(`${who} ${how}: ${wrong} of ${count}`)
  }
  t.diagnostic(`with one hand: ${slow[0]} of ${slow[1]}`)
  if (slow[0] / slow[1] > 0.01) low.push(`with one hand: ${slow[0]} of ${slow[1]}`)
  assert.deepEqual(low, [])
})

// With news as slow and as late as it gets: so many pictures a second, and so many ms.
// Everybody in it is somebody else, with a rhythm and a spot of their own.
const [SLOW_FPS, LATE] = [[24, 15, 8, 6], [250, 500]]
const lateOnes = run => SETS.flatMap(set => Array.from({ length: 16 }, (_, n) => run({ fps: SLOW_FPS[n % 4], late: LATE[(n >> 2) % 2], seed: set + n * 53 })))
const alone = Object.keys(PEOPLE).filter(who => !PEOPLE[who].sling && !PEOPLE[who].unseen)

test('one hand that wipes slowly, or only rubs a small spot right beside a sign, is hardly ever an answer', t => {
  const shareOfWrong = (name, go) => {
    const counts = alone.map(who => lateOnes(how => photo({ who, ...how, plan: ({ ms, one, round }) => (ms <= 0 ? one.rest() : round.phase === WIPES ? one.wipes(ms) : go(one, ms)) }).answer >= 0))
    const [wrong, count] = [counts.flat().filter(Boolean).length, counts.flat().length]
    t.diagnostic(`${name}: ${wrong} of ${count} (${alone.map((who, n) => `${who} ${counts[n].filter(Boolean).length}`).join(', ')})`)
    return wrong / count
  }
  const slow = [0.8, 0.6, 0.5].map(speed => shareOfWrong(`one hand, ${speed} as fast`, (one, ms) => one.wipesWithOne(ms * speed)))
  const rubs = shareOfWrong('rubs beside a sign', (one, ms) => one.rubs(ms))
  assert.ok(slow.reduce((sum, share) => sum + share, 0) / slow.length <= 0.035, `${slow}`)
  assert.ok(rubs <= 0.12, `${rubs}`)
})

test('whoever points and trembles a little more than most counts too, also a senior and somebody on a chair, and within about 2.5 s', t => {
  const low = []
  const took = []
  for (const who of ['adult', 'child', 'senior', 'chair', 'sofa']) for (const times of [1, 1.25]) {
    const all = ['points to the side', 'points down to the sign', 'points with a bent arm'].flatMap(how => lateOnes(({ fps, late, seed }) => ({ fps, late, ...trial({ who, how, fps, late, times, seed }) })))
    const shareOf = list => list.filter(({ hit }) => hit).length / list.length
    const [share, slowest] = [shareOf(all.filter(({ fps }) => fps > 6)), shareOf(all.filter(({ fps }) => fps === 6))]
    // From when the arm began to move until it was taken, without the time the news was on its way.
    const own = all.filter(({ hit }) => hit).map(({ ms, late }) => ms - late).sort((a, b) => a - b)
    const middle = own[Math.floor(own.length / 2)]
    took.push(...own)
    t.diagnostic(`${who}, trembles ${times}: ${Math.round(share * 100)} %, ${Math.round(slowest * 100)} % at 6 a second, after ${(middle / 1000).toFixed(1)} s, nine of ten after ${(own[Math.floor(own.length * 0.9)] / 1000).toFixed(1)} s`)
    if (all.some(({ wrong }) => wrong) || middle > 2_500 + (who === 'senior' ? 400 : 0)) low.push(`${who} ${times}: ${middle} ms`)
    if (share < (times === 1 ? 0.9 : 0.85) || slowest < (times === 1 ? 0.75 : 0.7)) low.push(`${who} ${times}: ${share}, ${slowest}`)
  }
  const middle = took.sort((a, b) => a - b)[Math.floor(took.length / 2)]
  t.diagnostic(`all of them: after ${(middle / 1000).toFixed(1)} s`)
  assert.ok(middle <= 2_300, `${middle}`)
  assert.deepEqual(low, [])
})

test('a child that wipes slowly and sways along with it has not leant to a name', t => {
  let wrong = 0
  let count = 0
  for (const fps of FPS) for (const set of SETS) for (let i = 0; i < 4; i++) {
    const round = photo({ who: 'child', fps, seed: set + i * 53, plan: ({ ms, one, round }) => (ms <= 0 ? one.rest() : round.phase === WIPES ? one.wipes(ms) : one.wipesWithOne(ms * 0.6)) })
    count += 1
    if (round.answer >= 0) wrong += 1
  }
  t.diagnostic(`${wrong} of ${count}`)
  assert.ok(wrong / count < 0.03, `${wrong} of ${count}`)
})

// How long they need to know it, once the names hang there. A child of six reads little, but knows who's in the photo.
const KNOWS = { child: [700, 900], senior: [900, 1_200], adult: [400, 600], chair: [900, 1_200] }

test('a child of six, a senior and an adult win, also with a TV that is 300 ms late', t => {
  const low = []
  for (const who of Object.keys(KNOWS)) for (const tv of [0, 300]) {
    const [least, most] = KNOWS[who]
    const rounds = SETS.flatMap(set => [0, 1, 2, 3].map(k => Array.from({ length: 6 }, (_, i) => {
      const seed = set + k * 211 + i * 17
      const knows = least + (most - least) * mulberry32(seed)() + tv
      return trial({ who, how: ['leans', 'points down to the sign', 'leans a little'][(k + i) % 3], seed, fps: 15, late: 200, knows })
    })))
    const known = rounds.map(all => all.filter(({ hit }) => hit).length)
    const stars = rounds.map(all => all.reduce((sum, one) => sum + (one.hit ? one.stars : 0), 0))
    const mean = list => list.reduce((sum, n) => sum + n, 0) / list.length
    t.diagnostic(`${who}${tv ? ', TV 300 ms late' : ''}: ${mean(known).toFixed(1)} of 6 known, ${Math.min(...known)} at least, ${mean(stars).toFixed(1)} of 30 stars`)
    if (mean(known) < 5.4 || Math.min(...known) < 4 || mean(stars) < 15) low.push(`${who} ${tv}: ${known} ${stars}`)
  }
  assert.deepEqual(low, [])
})

test('everybody can wipe enough to see what it is: how much is clear when the names come, and 6 s after "go"', t => {
  const low = []
  for (const who of Object.keys(PEOPLE)) {
    const shares = SETS.flatMap(set => Array.from({ length: 4 }, (_, i) => {
      let early = 0
      const round = photo({ who, fps: 15, seed: set + i * 41, plan: ({ ms, one, round }) => { if (round.phase === WIPES) early = shareOf(round.glass); return ms <= 0 ? one.rest() : one.wipes(ms) }, until: round => round.at >= 6_000 })
      return [early, shareOf(round.glass), round.since]
    }))
    const middle = k => shares.map(one => one[k]).sort((a, b) => a - b)[Math.floor(shares.length / 2)]
    const least = Math.min(...shares.map(one => one[1]))
    t.diagnostic(`${who}: ${Math.round(middle(0) * 100)} % when the names come at ${(middle(2) / 1000).toFixed(1)} s, ${Math.round(middle(1) * 100)} % after 6 s, ${Math.round(least * 100)} % at least`)
    if (least < 0.3) low.push(`${who}: ${least}`)
  }
  assert.deepEqual(low, [])
})
