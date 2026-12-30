// Crab Freeze on the test bench: whoever dances while it sleeps gets mangoes, whoever moves while it looks loses one, and
// nobody is judged by a picture from before, or by none. Who counts as still is in still.test.mjs.

import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES } from '../../body/body.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { play } from './bench.test.mjs'
import { dancer, isAsleep } from './bot.test.mjs'
import * as crab from './rules.mjs'

const { CHEER, DEEP, HEAP, LOOK, NAP, STOMP, WAKE, WAVE, YAWN, planSleep } = crab
const folder = new URL('.', import.meta.url)
const swing = (ms, speed) => Math.sin(ms / speed)
const dance = (ms, x = 480) => ({ left: [x - 80, 230 + swing(ms, 190) * 90], right: [x + 80, 230 + swing(ms, 190) * 90] })

const still = () => ({})
const good = (x = 480) => ({ ms, phase }) => (isAsleep(phase.kind) ? dance(ms, x) : {})
const SEEDS = [1, 2, 3, 4, 5]
const AGES = [100, 250, 500]

test('its sleep: other lengths every time, always the whole warning, and a dream only later', () => {
  let dreams = 0
  const naps = new Set()
  for (let seed = 1; seed <= 400; seed++) {
    const plan = planSleep(mulberry32(seed))
    assert.equal(plan[0].from, 0)
    assert.equal(plan.at(-1).to, 75_000)
    plan.forEach((phase, i) => {
      const { kind, from, to, dream, invite } = phase
      if (i > 0) assert.equal(from, plan[i - 1].to)
      if (kind === LOOK) assert.ok(plan[i - 1].kind === WAKE && !plan[i - 1].dream && to - from >= 2_300 && to - from <= 3_600)
      if (kind === WAKE) assert.equal(to - from, 1_200)
      if (kind === NAP) { assert.ok(to - from >= 2_600, `${to - from}`); naps.add(Math.round((to - from) / 100)) }
      if (dream) { dreams += 1; assert.ok(from > 20_000 && plan[i + 1].kind === NAP) }
      if (invite) assert.ok(kind === NAP && from > 0 && invite.to - invite.from > 1_800 && invite.to <= to)
    })
    assert.ok(plan.some(({ invite }) => invite), `${seed}: no invitation`)
    assert.deepEqual(plan.slice(-4).map(({ kind }) => kind), [DEEP, WAKE, LOOK, CHEER])
  }
  assert.ok(dreams > 200 && dreams < 400, `${dreams}`)
  assert.ok(naps.size > 30, `${naps.size}`)
})

test('the TV hears nothing of a dream before it is over', () => {
  const said = { true: new Set(), false: new Set() }
  for (const seed of [1, 2, 3]) play({ seed, a: still, onStep(round, world, { kind }) {
    const phase = round.plan.find(({ to }) => round.at < to)
    if (kind === WAKE && phase?.kind === WAKE) said[Boolean(phase.dream)].add(JSON.stringify(crab.frame(world)[4].toSpliced(1, 1)))
  } })
  assert.ok(said.true.size > 0)
  for (const numbers of said.true) assert.ok(said.false.has(numbers), numbers)
})

test('who dances and freezes gets many and is never caught, near, far, on a chair and with late pictures', t => {
  for (const [name, how] of Object.entries({
    near: { torso: 32 }, 'a small child far away': { torso: 11 }, late: { age: 500 },
    'on a chair': { a: now => ({ ...good()(now), sits: true }) },
  })) {
    const all = SEEDS.map(seed => play({ a: good(), ...how, seed }))
    t.diagnostic(`${name}: ${all.map(({ score }) => score).join(' ')}`)
    assert.ok(all.every(({ caught }) => caught === 0), name)
    assert.ok(all.every(({ score, golds }) => score > 30 && golds === 1), name)
  }
})

test('who dances on is caught at every look, loses one mango each time, never goes under zero and plays on', () => {
  for (const seed of SEEDS) {
    let before = 0
    let caught = 0
    const { round, plan } = play({ seed, a: ({ ms }) => dance(ms), onStep(round) {
      const [one] = round.each
      assert.ok(one.mangoes >= 0)
      assert.equal(round.heap + one.mangoes, HEAP[1])
      if (one.caught > caught) assert.equal(one.mangoes, Math.max(0, before - 1))
      ;[before, caught] = [one.mangoes, one.caught]
    } })
    assert.equal(round.each[0].caught, plan.filter(({ kind }) => kind === LOOK).length)
    assert.equal(round.each[0].golds, 0)
    assert.ok(round.each[0].mangoes > 3)
  }
  // Moving only when it looks: there's nothing to lose, and nothing breaks.
  const { score, caught } = play({ a: ({ ms, phase }) => (phase.kind === LOOK ? dance(ms) : {}) })
  assert.ok(caught > 3)
  assert.equal(score, 0)
})

test('what is danced until 0.5 s after its eyes open is free, however late the picture comes', () => {
  for (const age of AGES) for (const seed of [1, 2, 3]) {
    const { caught, plan } = play({ seed, age, a({ ms, phase }) {
      const quick = ms => ({ left: [400, 230 + swing(ms, 75) * 90], right: [560, 230 + swing(ms, 75) * 90] }) // Two swings in the 0.5 s.
      return quick(phase.kind === LOOK ? Math.min(ms, phase.from + 500) : ms) // From there on like a stone.
    } })
    assert.equal(caught, 0, `${age} ms late`)
    assert.ok(plan.length > 0)
  }
})

test('nobody is judged without a picture, by one missed picture, or right after coming back', () => {
  for (const [name, a] of Object.entries({
    'the phone is quiet while it looks': ({ ms, phase }) => (phase.kind === LOOK ? undefined : dance(ms)),
    'they are gone while it looks': ({ ms, phase }) => (phase.kind === LOOK ? null : dance(ms)),
    'they come back into the picture': ({ ms, phase: { kind, from } }) => (kind !== LOOK ? dance(ms) : ms < from + 700 ? null : { side: Math.max(0, 1 - (ms - from - 700) / 450) }),
  })) {
    const { caught, golds } = play({ a })
    assert.equal(caught, 0, name)
    if (!name.includes('come')) assert.equal(golds, 0, `${name}: nothing for standing still either`)
  }
  // Every third picture without them: whoever stands still is safe, whoever dances is seen all the same.
  let n = 0
  const gaps = how => now => (n++ % 6 < 2 ? null : how(now))
  assert.equal(play({ a: gaps(good()) }).caught, 0)
  assert.ok(play({ a: gaps(({ ms }) => dance(ms)) }).caught > 3)
})

// Two swings of both arms within 0.4 s, and then still.
const jerk = (ms, x = 480) => {
  const y = 270 - 150 * Math.min(1, Math.max(0, ms) / 200) + 170 * Math.min(1, Math.max(0, ms - 200) / 200)
  return { left: [x - 80, y], right: [x + 80, y] }
}
const looksOf = plan => plan.filter(({ kind }) => kind === LOOK)

test('a look goes by when a picture was taken: its last moment counts, and what is danced around it does not', () => {
  for (const age of AGES) {
    const last = play({ age, a: ({ ms, phase }) => (phase.kind === LOOK ? jerk(ms - phase.to + 480) : {}) })
    assert.equal(last.caught, looksOf(last.plan).length, `${age}: moved in the last 0.48 s of each look`)
  }
  for (const age of [...AGES, ms => 100 + ms * 7 % 400]) {
    const around = play({ age, a: ({ ms, phase }) => (phase.kind === LOOK && ms >= phase.from + 500 ? dance(phase.from + 500) : dance(ms)) })
    assert.equal(around.caught, 0, 'danced right up to it, and on as soon as it was over')
  }
})

test('pictures that overtake each other: only the newer one counts, so nobody goes back in time', () => {
  let n = 0
  let before = -Infinity
  let kept = 0
  const { caught, golds } = play({ age: () => (n++ % 3 === 0 ? 500 : 100), a: good(), onStep({ each: [one] }) {
    assert.ok(one.seenAt >= before)
    before = one.seenAt
    for (const list of [one.looks, one.watch?.track ?? []]) {
      assert.ok(list.every(({ at }, i) => i === 0 || at > list[i - 1].at))
      kept = Math.max(kept, list.length)
    }
  } })
  assert.ok(kept > 20)
  assert.deepEqual([caught, golds], [0, 1])
})

test('whoever comes back in the middle of a look has 0.5 s from the first picture with them, on every phone, in both places', () => {
  const [left, right] = CENTRES[2]
  const isAway = ({ ms, phase }) => phase.kind === LOOK && ms >= phase.from + 400 && ms < phase.from + 1_150
  for (const mine of [0, 1]) {
    const x = [left, right][mine]
    const both = (how, age) => {
      const other = good([left, right][1 - mine])
      const { round, plan } = play({ people: 2, age, a: mine === 0 ? how : other, b: mine === 0 ? other : how })
      assert.deepEqual([round.each[1 - mine].caught, round.each[1 - mine].golds], [0, 1])
      return [round.each[mine], looksOf(plan).length]
    }
    const said = AGES.map(age => {
      const [stood] = both(now => (isAway(now) ? null : good(x)(now)), age)
      assert.deepEqual([stood.caught, stood.golds], [0, 1], `${age}: stood still after that`)
      const [danced, looks] = both(now => (isAway(now) ? null : dance(now.ms, x)), age)
      assert.ok(danced.caught > looks / 2)
      // One swing before they went and one after they came back are two people for the crab.
      const [once] = both(now => {
        const { ms, phase } = now
        if (isAsleep(phase.kind) || phase.kind !== LOOK) return {}
        return ms >= phase.from + 800 && ms < phase.from + 1_250 ? null : ms < phase.from + 1_800 ? jerk(Math.min(200, ms - phase.from - 560), x) : jerk(ms - phase.from - 1_620, x)
      }, age)
      assert.equal(once.caught, 0, `${age}: half of it before and half after`)
      return danced.caught
    })
    assert.equal(new Set(said).size, 1, `${said}`)
  }
})

test('one look has one outcome: whoever is caught by a late picture of the last one gets no gold', () => {
  for (const late of [100, 500]) {
    const { round, plan } = play({
      age: ms => (ms >= 72_740 && ms < 73_080 ? late : 100),
      a: ({ ms }) => (ms < 73_090 ? jerk(ms - 72_550) : ms < 73_125 ? null : undefined),
    })
    assert.equal(plan.at(-1).from, 73_200)
    assert.deepEqual([round.each[0].caught, round.each[0].golds], [1, 0], `${late} ms late`)
  }
})

test('the warning stops everything at once, whoever dances on and however late the pictures are', () => {
  for (const age of AGES) {
    let at = null
    let seen = 0
    play({ age, a: ({ ms }) => dance(ms), onStep(round) {
      const { kind, from } = round.plan.find(({ to }) => round.at < to) ?? {}
      const [{ near, grab, mangoes, level }] = round.each
      if (kind !== WAKE) return
      if (at?.from !== from) at = { from, now: [near, grab, mangoes] }
      else seen += 1
      assert.deepEqual([near, grab, mangoes, level], [...at.now, 0])
    } })
    assert.ok(seen > 200)
  }
})

test('a funny pose is worth one, and standing quite normally costs nothing', () => {
  const posing = play({ a: ({ ms, phase }) => (isAsleep(phase.kind) ? dance(ms) : { left: 'up', right: [600, 250] }) })
  const plain = play({ a: good() })
  assert.equal(posing.round.each[0].poses, posing.plan.filter(({ kind, last }) => kind === LOOK && !last).length)
  assert.equal(plain.round.each[0].poses, 0)
  assert.equal(plain.caught + posing.caught, 0)
})

test('“Wave!” is an invitation: two more for whoever does, nothing for the others, and no stomping without legs', () => {
  const asked = new Set()
  let [did, invited] = [0, 0]
  for (let seed = 1; seed <= 12; seed++) {
    const bot = dancer(480, { late: 200 })
    const a = ({ ms, round }) => bot({ ms, clock: 1, still: false, show: [round.plan.find(({ to }) => round.at < to)?.kind ?? CHEER, 0, 0, round.invite?.move ?? 0] })
    const { round, plan } = play({ seed, a, onStep: ({ invite }) => { if (invite) asked.add(invite.move) } })
    did += round.each[0].invites
    invited += plan.filter(({ invite }) => invite).length
    const sits = play({ seed, a: () => ({ sits: true }), onStep: ({ invite }) => assert.notEqual(invite?.move, STOMP) })
    assert.equal(sits.round.each[0].invites, 0)
    assert.equal(sits.score, 3, 'only the golden one')
  }
  assert.deepEqual([...asked].sort(), [1, 2, 3])
  assert.ok(did / invited > 0.9, `${did} of ${invited}`)
})

test('“Wave!” is worth exactly two, as long as it is on the TV, and dancing about is not waving', () => {
  const wave = ms => ({ right: [560 + 85 * swing(ms, 103), 100] })
  let asked = 0
  for (let seed = 1; asked < 2; seed++) {
    const { invite } = planSleep(mulberry32(seed)).find(one => one.invite)
    if (invite.move !== WAVE) continue
    asked += 1
    const isIn = (ms, last) => ms >= invite.to - last && ms < invite.to
    for (const age of AGES) {
      let before = null
      const { round } = play({ seed, age, a: ({ ms }) => (isIn(ms, 960) ? wave(ms) : {}), onStep({ heap, each: [{ mangoes, invites }] }) {
        if (invites === 1 && before.invites === 0) assert.deepEqual([mangoes - before.mangoes, before.heap - heap], [2, 2])
        before = { heap, mangoes, invites }
      } })
      assert.equal(round.each[0].invites, 1, `${age} ms late`)
      assert.equal(play({ seed, age, a: ({ ms }) => (ms >= invite.to && ms < invite.to + 2_000 ? wave(ms) : {}) }).round.each[0].invites, 0, 'too late')
    }
    // Both arms go up and down, and never over the shoulders.
    const wild = play({ seed, a: ({ ms }) => (isIn(ms, 3_000) ? { left: [400, 290 + swing(ms, 160) * 60], right: [560, 290 + swing(ms, 160) * 60] } : {}) })
    assert.ok(wild.round.each[0].near > 0.3)
    assert.equal(wild.round.each[0].invites, 0)
  }
})

test('two: one heap, a basket each, and only the one who moved loses a mango', () => {
  for (const seed of SEEDS) {
    const [left, right] = CENTRES[2]
    let before = [0, 0]
    let times = 0
    const { each, round, score } = play({ people: 2, seed, a: good(left), b: ({ ms }) => dance(ms, right), onStep(round) {
      const now = round.each.map(({ mangoes }) => mangoes)
      assert.equal(round.heap + now[0] + now[1], HEAP[2])
      if (round.each[1].caught > times) { times += 1; assert.ok(now[0] >= before[0], 'the still one keeps all') }
      before = now
    } })
    assert.deepEqual(round.each.map(({ caught }) => caught > 3), [false, true])
    assert.equal(round.each[0].caught, 0)
    assert.ok(each[0] > each[1])
    assert.equal(score, each[0] + each[1])
  }
  const both = play({ people: 2, a: ({ ms }) => dance(ms, 270), b: ({ ms }) => dance(ms, 690) })
  assert.ok(both.round.each.every(({ caught }) => caught > 3), 'and both when both moved')
})

test('whoever laughs with the crab when the other one is caught is not caught for it', () => {
  let laughs = null
  const { round } = play({
    people: 2,
    a: ({ ms }) => dance(ms, 270),
    b({ ms, phase, round }) {
      if (isAsleep(phase.kind)) { laughs = null; return dance(ms, 690) }
      if (phase.out?.[0] === 1) laughs ??= ms + 300
      return laughs !== null && ms >= laughs ? dance(ms, 690) : {}
    },
  })
  assert.ok(round.each[0].caught > 3)
  // They stood still until it laughed, so the last look is worth the gold to them, and not to the other one.
  assert.deepEqual(round.each.map(({ golds }) => golds), [0, 1])
  assert.equal(round.each[1].caught, 0)
  const both = play({ people: 2, a: ({ ms }) => dance(ms, 270), b: ({ ms }) => dance(ms, 690) })
  assert.deepEqual(both.round.each.map(({ golds }) => golds), [0, 0])
})

test('whoever danced before the other one was caught is caught too, or not, but the same on every phone', () => {
  const swings = (ms, x) => ({ left: [x - 80, 230 + 100 * Math.sin(ms / 830 * 2 * Math.PI)], right: [x + 80, 230 + 100 * Math.sin(ms / 830 * 2 * Math.PI)] })
  const from = (start, x) => ({ ms, phase }) => (phase.kind === LOOK ? swings(Math.max(0, ms - phase.from - start), x) : {})
  const said = [60, 100, 250, 500].map(age => play({ people: 2, age, a: from(0, 270), b: from(1_240, 690) }).round.each.map(({ caught, golds }) => [caught, golds]))
  for (const one of said) assert.deepEqual(one, said[0])
  assert.deepEqual(said[0][0], [7, 0])
})

test('one of two leaves in the middle: the other plays on, and the leaver keeps what is in the basket', () => {
  const { each, round } = play({ people: 2, a: good(270), b: now => (now.ms > 30_000 ? null : good(690)(now)) })
  assert.ok(each[0] > 30 && each[1] > 3, `${each}`)
  assert.equal(round.each[1].caught + round.each[0].caught, 0)
  assert.equal(round.each[1].golds, 0)
})

test('all the mangoes: the crab stares for 3 s, and the round is over', () => {
  let emptyAt = null
  const { empty, golds, round, crab: world } = play({ a: good(), onStep(round) {
    if (round.at > 30_000 && round.at < 30_040) { round.each[0].mangoes += round.heap - 1; round.heap = 1 }
    if (round.heap === 0) emptyAt ??= round.at
  } })
  assert.ok(empty)
  assert.equal(golds, 1)
  assert.ok(emptyAt < 45_000 && Math.abs(round.at - emptyAt - 3_000) < 60, `${emptyAt} ${round.at}`)
  assert.equal(world.end, 'done')
})

test('a thumb: wiggle and let go. Holding it down while it looks is moving', () => {
  const wiggle = ms => ({ x: swing(ms, 140) * 0.7 })
  const well = play({ thumb: ({ ms, phase }) => (isAsleep(phase.kind) ? wiggle(ms) : {}) })
  assert.equal(well.caught, 0)
  assert.ok(well.score > 30, `${well.score}`)
  const slow = play({ thumb: ({ ms, phase }) => (phase.kind === LOOK && ms > phase.from + 450 ? {} : wiggle(ms)) })
  assert.equal(slow.caught, 0)
  assert.ok(play({ thumb: () => ({ x: 0.6 }) }).caught > 3)
  assert.ok(play({ thumb: ({ ms }) => wiggle(ms) }).caught > 3)
  // Held to the side, up or down, while it sleeps: all the same.
  const [side, up, down] = [{ x: 0.7 }, { y: -0.7 }, { y: 0.7 }].map(held => play({ thumb: ({ phase }) => (isAsleep(phase.kind) ? held : {}) }).score)
  assert.deepEqual([up, down], [side, side])
})

test('the line about a round is true', () => {
  const { state } = crab.start({ seats: [], options: { people: 'one' }, now: 0 })
  const line = (...results) => crab.tv({ ...state, step: 'rest', shown: true, results: results.map(one => ({ caught: 0, golds: 0, empty: false, each: [one.score, 0], ...one })) }, { seats: [] }).line
  assert.match(line({ score: 0, caught: 2 }), /Dance while/)
  assert.match(line({ score: 60, empty: true }), /Every single/)
  assert.match(line({ score: 20, caught: 1 }, { score: 21, caught: 1 }), /best one yet/)
  assert.match(line({ score: 20 }), /never caught/)
  assert.match(line({ score: 20, caught: 1 }), /only once/)
  assert.match(line({ score: 20, caught: 3 }), /3 times/)
  assert.doesNotMatch(line({ score: 20 }, { score: 12, caught: 2 }), /best|never/)
})

test('a whole game through the room, up to the results', async () => {
  const t = await startTable({ folder, players: 2 })
  openCamera(t)
  const rounds = playBody(t, { a: helloThen(dancer(480)) }).filter(({ result }) => result)
  assert.equal(rounds.length, 6)
  assert.ok(rounds.every(({ result }) => result.score > 30 && result.caught === 0), JSON.stringify(rounds.map(({ result }) => result)))
  assert.match(t.view().moment.title, /^Best: \d+ mangoes!$/)
})

test('the TV says when to dance and when to freeze, and never draws more than an old TV can', async t => {
  for (const [people, late, reduced] of [['two', 2_900, false], ['one', 450, true]]) {
    const table = await startTable({ folder, players: 2, options: { people } })
    const page = await pretendBodyTv(folder, { still: reduced })
    const said = new Set()
    let most = 0
    const looks = [null, null]
    page.paint(table)
    openCamera(table)
    playBodyRound(table, { a: still, b: still })
    const count = people === 'two' ? 2 : 1
    const places = CENTRES[count]
    playBodyRound(table, {
      a: dancer(places[0], { late }), b: count === 2 ? dancer(places[1]) : null, seed: 3,
      onStep(numbers) {
        page.paint(table, numbers)
        page.texts.forEach(text => said.add(text))
        most = Math.max(most, page.draws)
        if (numbers[4][0] === LOOK && numbers[1][0] > 0) looks[Math.sign(numbers[4][6])] ??= numbers
      },
    })
    t.diagnostic(`${people}: at most ${most} calls in one picture`)
    assert.ok(most < 1_500, `${most}`)
    for (const words of ['Dance!', 'Shh…', 'Freeze!', 'Double mangoes!', 'Golden mango!', ...(count === 2 ? ['Got one!', '-1'] : ['Phew!'])]) assert.ok(said.has(words), `${people}: ${words}`)
    const heard = name => page.sounds.filter(one => one === name).length
    assert.ok(heard('snore') > 15 && heard('wake') >= heard('freeze') && heard('freeze') >= 6 && heard('pop') > 15)
    assert.equal(heard('laugh') > 0, count === 2)
    // From the laugh on the look is over, for the other one too: nothing on the TV asks anybody to freeze.
    for (const [laughs, numbers] of looks.entries()) {
      if (numbers === null) { assert.ok(laughs === 1 && count === 1); continue }
      const fresh = await pretendBodyTv(folder, { still: reduced })
      fresh.paint(table, numbers)
      assert.equal(fresh.texts.includes('Freeze!'), laughs === 0)
    }
  }
})

test('a TV that is switched on in the middle draws at once and tells nothing twice', async () => {
  const table = await startTable({ folder, players: 1 })
  const page = await pretendBodyTv(folder)
  openCamera(table)
  playBodyRound(table, { a: still })
  playBodyRound(table, { a: dancer(480), onStep(numbers, tick) {
    if (tick < 900) return
    page.paint(table, numbers)
    if (tick === 900) assert.ok(!page.sounds.some(name => ['pop', 'gold', 'good', 'laugh'].includes(name)), `${page.sounds}`)
  } })
  assert.ok(page.sounds.includes('pop'))
})
