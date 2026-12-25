import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame } from '../../live/play.mjs'
import { MAX_FRAME_BYTES } from '../../live/world.mjs'
import { RIVALS_ROW } from '../../rivals.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import bot, { person } from './bot.test.mjs'
import { computerThumb, newMind, pictureOf } from './computer.mjs'
import { COURT, CRAB, FASTEST, ballWall, goalLine, inGoal, move, wallAt } from './court.mjs'
import manifest from './game.json' with { type: 'json' }
import { BALLS, EVENTS, EXTRA, FULL_STEPS, STEPS, WAIT_STEPS, finished, over, step, world } from './rules.mjs'

const GAMES = Number(process.env.BALL_GAMES ?? 3) // for each number of players. try/each.test.mjs plays 40 more.
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

// A round without a room. `crabs` is [{ team, little, computer }].
const nobody = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const go = (x, y, button = false) => ({ ...nobody, x, y, held: true, button })
const names = 'abcdefgh'
function open(crabs, { ball = 'normal', left = 90 * STEPS, small = -1, extra = false, strength = 0.35, seed = 1 } = {}) {
  const random = mulberry32(seed)
  const made = world({
    step: 'play', ball, left, small, extra, against: 'big-', strength: { 'big-': strength },
    crabs: crabs.map(({ team, little = false, computer = false }, i) => ({ id: computer ? null : names[i], team, little })),
  }, { random })
  const round = { world: made, crabs: made.crabs, ball: made.ball, events: [], run(steps, thumb = () => nobody) {
    for (let i = 0; i < steps; i++) {
      step(made, Object.fromEntries(made.crabs.filter(({ id }) => id).map(({ id }) => [id, thumb(id, i)]).filter(([, input]) => input)), random)
      round.events.push(...made.events.filter(([at]) => at === made.step))
    }
    return round
  } }
  return round.run(WAIT_STEPS)
}
const place = (thing, x, y, dx = 0, dy = 0) => Object.assign(thing, { x: COURT.x + x, y: COURT.y + y, dx, dy })
const kinds = round => round.events.map(([, kind]) => kind)
const speed = ({ dx, dy }) => Math.hypot(dx, dy)
const two = [{ team: 0 }, { team: 1 }]

// Ends the round of a table with a goal of this team, or with the whistle.
function endRound(t, goal, { by = -1, left = 0, saves = [], lines = [], away = [] } = {}) {
  const { crabs } = t.state()
  const list = given => crabs.map((_, i) => given[i] ?? 0)
  const outcome = { goal, by, left, saves: list(saves), lines: list(lines), ran: 900, there: crabs.map(({ id }) => !away.includes(id)), played: crabs.map(({ id }) => (away.includes(id) ? 0 : 900)) }
  const result = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome }, t.room.getState().lastNow)
  assert.ok(result.ok, result.code)
}
const teamOf = (t, id) => t.state().teams[id]
const crabOf = (t, id) => t.state().crabs.findIndex(crab => crab.id === id)

// People who play like people.
function play(t, seed, { types = [], onStep = () => {} } = {}) {
  const random = mulberry32(seed)
  const people = {}
  let seen = null
  playLiveGame(t, id => bot.steer({ frame: seen, state: t.state(), id, me: people[id] ??= person(random, types[id.slice(1) - 1]) }), { seed, onStep(tick, round) {
    if (tick % 3 !== 1) seen = JSON.parse(round.frame(tick).json).f
    onStep(tick, round, seen)
  } })
}

test('the setting for computer players is the one every game has', () => {
  assert.deepEqual(manifest.options.find(({ key }) => key === 'rivals'), RIVALS_ROW)
})

// --- The ball ---

test('10,000 kicks: never through a wall or a crab, never faster than allowed, and never caught in a corner', () => {
  const random = mulberry32(11)
  const goals = [59, 104]
  let goalsMade = 0
  for (let n = 0; n < 10_000; n++) {
    const r = n % 2 ? BALLS.normal : BALLS.big
    const crabs = []
    const free = (x, y, room) => !wallAt(x, y, room) && crabs.every(crab => Math.hypot(crab.x - x, crab.y - y) > CRAB + room)
    const somewhere = room => {
      for (;;) {
        const [x, y] = [COURT.x + (random() * 2 - 1) * COURT.halfWide, COURT.y + (random() * 2 - 1) * COURT.halfHigh]
        if (free(x, y, room)) return { x, y }
      }
    }
    for (let i = 0; i < 4; i++) crabs.push({ ...somewhere(CRAB), dx: 0, dy: 0 })
    const way = random() * Math.PI * 2
    const ball = { ...somewhere(r), r, dx: Math.cos(way) * FASTEST, dy: Math.sin(way) * FASTEST }
    const runs = crabs.map(() => random() * Math.PI * 2)
    for (let s = 0; s < 40; s++) {
      const [before, was] = [{ ...ball }, crabs.map(crab => ({ ...crab }))]
      crabs.forEach((crab, i) => { crab.dx = Math.cos(runs[i]) * 5.7; crab.dy = Math.sin(runs[i]) * 5.7 })
      move(ball, crabs, goals, { touch() {}, wall() {} })
      const say = `kick ${n}, step ${s}`
      assert.ok(Number.isFinite(ball.x + ball.y + ball.dx + ball.dy), say)
      const wall = ballWall(ball, goals)
      assert.ok(!wall || Math.hypot(wall.x - ball.x, wall.y - ball.y) < 0.01, `${say}: in a wall`)
      assert.ok(speed(ball) <= FASTEST + 0.5, `${say}: too fast`)
      crabs.forEach((crab, i) => {
        assert.ok(Math.hypot(crab.x - ball.x, crab.y - ball.y) > (CRAB + r) * 0.75, `${say}: in a crab`)
        // On the way it never had a crab in its middle.
        const [ax, ay] = [before.x - was[i].x, before.y - was[i].y]
        const [bx, by] = [ball.x - crab.x, ball.y - crab.y]
        assert.ok(ax * bx + ay * by > 0 || Math.hypot(ball.x - before.x, ball.y - before.y) > CRAB, `${say}: through a crab`)
        const fence = wallAt(crab.x, crab.y, CRAB)
        assert.ok(!fence || Math.hypot(fence.x - crab.x, fence.y - crab.y) < 0.01, `${say}: a crab in a wall`)
      })
      if (inGoal(ball) !== -1) { goalsMade += 1; break }
    }
  }
  assert.ok(goalsMade > 200, `${goalsMade} went in`)
})

test('a ball in a corner comes out by itself, and one between crab and wall can be got out', () => {
  for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const round = open(two)
    for (const crab of round.crabs) place(crab, 0, 0)
    place(round.crabs[1], 0, 60)
    place(round.ball, sx * 330, sy * 150, sx * 6, sy * 6)
    round.run(120)
    assert.ok(Math.hypot(round.ball.x - COURT.x, round.ball.y - COURT.y) < 340, `${round.ball.x} ${round.ball.y}`)
  }
  // Both run at it, from both sides, and nobody gives way.
  const round = open(two)
  place(round.ball, 0, -180)
  place(round.crabs[0], -50, -180)
  place(round.crabs[1], 50, -180)
  round.run(200, id => go(id === 'a' ? 1 : -1, -0.4))
  assert.ok(kinds(round).includes(EVENTS.free) || Math.hypot(round.ball.x - COURT.x, round.ball.y - COURT.y + 180) > 45)
})

test('for three seconds crabs only hop. Then they run, a short thumb as fast as a long one', () => {
  const round = open(two)
  assert.ok(round.world.step === WAIT_STEPS)
  const x = round.crabs[0].x
  place(round.ball, 0, 150)
  round.run(20, id => (id === 'a' ? go(0.7, 0) : nobody))
  const far = round.crabs[0].x - x
  const again = open(two)
  place(again.ball, 0, 150)
  again.run(20, id => (id === 'a' ? go(1, 0) : nobody))
  assert.ok(far > 80 && Math.abs(again.crabs[0].x - x - far) < 0.01)
})

test('the button: the longer, the harder, and a quick press still counts', () => {
  const kick = (hold, thumb = nobody) => {
    const round = open(two)
    place(round.crabs[0], -60, 0)
    place(round.ball, 0, 0)
    place(round.crabs[1], 0, 150)
    const from = round.ball.x
    round.run(hold + 1, (id, i) => (id === 'a' ? { ...thumb, button: i < hold, pressed: i === 0 } : nobody))
    const quick = speed(round.ball)
    round.run(20)
    return { quick, far: round.ball.x - from, up: round.ball.y - COURT.y, kinds: kinds(round) }
  }
  const [soft, half, full, longer] = [kick(0), kick(15), kick(FULL_STEPS), kick(FULL_STEPS * 2)]
  for (const one of [soft, half, full]) assert.equal(one.kinds.filter(kind => kind === EVENTS.kick).length, 1)
  assert.ok(soft.quick > 6 && half.quick > soft.quick + 3 && full.quick > half.quick + 3, `${soft.quick} ${half.quick} ${full.quick}`)
  assert.equal(longer.quick, full.quick)
  assert.ok(soft.far > 110 && full.far > soft.far + 100, `${soft.far} ${full.far}`)
  // Steering turns it a little, and never backwards.
  const steered = kick(0, go(0, -1))
  assert.ok(steered.up < -40 && steered.far > 25, JSON.stringify(steered))
})

test('a kick without a ball misses, and one that is a little early still finds it', () => {
  const round = open(two)
  place(round.ball, 0, 150)
  round.run(20, (id, i) => ({ ...nobody, button: id === 'a' && i < 3 }))
  assert.ok(kinds(round).includes(EVENTS.miss) && !kinds(round).includes(EVENTS.kick))
  const early = open(two)
  place(early.crabs[0], -60, 0)
  place(early.crabs[1], 0, 180)
  place(early.ball, 70, 0, -9, 0)
  early.run(12, (id, i) => ({ ...nobody, button: id === 'a' && i < 2 }))
  assert.ok(kinds(early).includes(EVENTS.kick))
})

test('a goal: it ends the round, for the team that attacks there, with the name of its last touch', () => {
  for (const team of [0, 1]) {
    const round = open([...two, { team: 0 }, { team: 1 }])
    const side = team === 0 ? 1 : -1
    round.crabs.forEach((crab, i) => place(crab, i * 60 - 90, 170))
    place(round.crabs[team], side * 260, 0)
    place(round.ball, side * 310, 0)
    round.run(22, (id, i) => ({ ...nobody, button: id === names[team] && i < 8 }))
    assert.deepEqual([round.world.goal, round.world.by], [team, team])
    round.run(80)
    const { goal, by, left } = over(round.world)
    assert.deepEqual([goal, by], [team, team])
    assert.ok(left > 88 * STEPS, 'the clock stands still after a goal')
  }
})

test('a save is a touch that keeps the other team\'s ball out, and never one\'s own', () => {
  const save = lastTeam => {
    const round = open(two)
    place(round.crabs[1], 0, 170)
    place(round.crabs[0], -360, 0)
    place(round.ball, -270, 0, -12, 0)
    round.world.lastTeam = lastTeam
    round.run(15)
    return round
  }
  const round = save(1)
  assert.deepEqual([round.crabs[0].saves, round.crabs[0].lines, round.world.goal], [1, 1, -1])
  assert.ok(kinds(round).includes(EVENTS.save))
  assert.equal(save(0).crabs[0].saves, 0)
})

test('a ball that is on its way in when the time is up still counts', () => {
  const round = open(two, { left: 3 })
  for (const crab of round.crabs) place(crab, 0, 170)
  place(round.crabs[1], 60, 170)
  place(round.ball, 250, 0, 14, 0)
  round.run(30)
  assert.equal(round.world.goal, 0)
  const slow = open(two, { left: 3 })
  slow.run(5)
  assert.deepEqual([slow.world.goal, slow.world.ended], [-1, slow.world.step - 2])
})

test('one fewer means a smaller goal, more crabs a wider one, and in the extra round both grow', () => {
  const few = open([{ team: 0 }, { team: 0 }, { team: 1 }], { small: 1 }).world.goals
  assert.ok(few[1] < few[0] * 0.9)
  assert.ok(open(Array.from({ length: 8 }, (_, i) => ({ team: i % 2 }))).world.goals[0] > few[0])
  const extra = open(two, { extra: true, left: EXTRA * STEPS })
  const [before] = extra.world.goals
  extra.run(EXTRA * STEPS - 1)
  assert.ok(extra.world.goals[0] > before + 25 && extra.world.goals[0] < COURT.halfHigh - COURT.corner)
})

test('a little player: the ball comes a bit, and the kick turns to their goal', () => {
  const kick = little => {
    const round = open([{ team: 0, little }, { team: 1 }])
    place(round.crabs[0], 0, 60)
    place(round.crabs[1], -300, 0)
    place(round.ball, 0, 0)
    round.run(9, (id, i) => ({ ...nobody, button: id === 'a' && i < 8 }))
    return round.ball.dx
  }
  assert.ok(Math.abs(kick(false)) < 0.5 && kick(true) > 5)
  const near = open([{ team: 0, little: true }, { team: 1 }])
  place(near.crabs[0], -90, 0)
  place(near.ball, 0, 0)
  near.run(30)
  assert.ok(near.ball.x < COURT.x - 15)
})

test('somebody\'s phone locks: their crab is gone, and comes back in a free place', () => {
  const round = open([...two, { team: 0 }])
  round.run(5, id => (id === 'a' ? { ...nobody, away: true } : nobody))
  assert.ok(round.crabs[0].gone)
  round.run(1)
  assert.ok(!round.crabs[0].gone && !wallAt(round.crabs[0].x, round.crabs[0].y, CRAB - 1))
  // A team without anybody waits three seconds for one, and then there are new teams.
  round.run(80, id => (id === 'b' ? null : nobody))
  assert.equal(round.world.ended, null)
  round.run(20, id => (id === 'b' ? null : nobody))
  assert.notEqual(round.world.ended, null)
})

test('two crabs head-on, in the middle, along a wall and in every corner: the ball is out in three seconds', () => {
  const places = [['middle', 0, 0], ['goal line', 200, 0], ['wall', 0, -178], ['wall', 60, 178], ['corner', 345, 155], ['corner', -345, 155], ['corner', 345, -155], ['corner', -345, -155]]
  for (const [where, x, y] of places) for (const turn of [0, Math.PI / 4, Math.PI / 2, -Math.PI / 4]) for (const seed of [1, 2, 3]) {
    const round = open(two, { seed })
    place(round.ball, x, y)
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)]
    place(round.crabs[0], x - ux * 50, y - uy * 50)
    place(round.crabs[1], x + ux * 50, y + uy * 50)
    // Both go on running at the ball, wherever it is.
    const at = { x: round.ball.x, y: round.ball.y }
    let out = null
    for (let i = 0; i < 95 && out === null; i++) {
      round.run(1, id => {
        const crab = round.crabs[id === 'a' ? 0 : 1]
        const far = Math.hypot(at.x - crab.x, at.y - crab.y) || 1
        return go((at.x - crab.x) / far, (at.y - crab.y) / far)
      })
      if (Math.hypot(round.ball.x - at.x, round.ball.y - at.y) > 60 || round.world.goal !== -1) out = i
    }
    assert.ok(out !== null, `${where} ${x} ${y}, ${turn}: still there`)
  }
  // Level in the middle it goes up as often as down.
  const ups = Array.from({ length: 40 }, (_, i) => {
    const round = open(two, { seed: i + 1 })
    place(round.crabs[0], -50, 0)
    place(round.crabs[1], 50, 0)
    round.run(95, id => go(id === 'a' ? 1 : -1, 0))
    assert.ok(kinds(round).includes(EVENTS.free))
    return round.ball.y < COURT.y
  }).filter(Boolean).length
  assert.ok(ups > 8 && ups < 32, `${ups} of 40`)
})

test('three and four crabs at a wall or in a corner, and one that holds Kick there: out in four seconds, and no goal from it', async t => {
  const places = [['wall', 0, -178], ['wall', 150, 178], ['end', 368, 120], ['end', -368, -120], ['corner', 345, 155], ['corner', -345, 155], ['corner', 345, -155], ['corner', -345, -155]]
  let [longest, hops] = [0, 0]
  for (const many of [1, 2, 3, 4]) for (const [where, x, y] of places) for (const hold of [false, true]) for (let seed = 1; seed <= 12; seed++) {
    const round = open([{ team: 0 }, { team: 1 }, { team: 0 }, { team: 1 }], { seed })
    const middle = Math.atan2(-y, -x)
    place(round.ball, x, y)
    round.crabs.forEach((crab, i) => (i < many ? place(crab, x + Math.cos(middle + (i - (many - 1) / 2) * 0.95) * 52, y + Math.sin(middle + (i - (many - 1) / 2) * 0.95) * 52) : place(crab, -x * 0.3 - 40 + i * 60, -y * 0.9)))
    const from = { x: round.ball.x, y: round.ball.y }
    const thumbs = {}
    let out = null
    for (let i = 0; i < 300 && out === null; i++) {
      round.run(1, id => {
        const n = names.indexOf(id)
        if (n >= many) return nobody
        // 15 times a second: straight at the ball, wherever it is.
        if (i % 2 === 0) {
          const [dx, dy] = [round.ball.x - round.crabs[n].x, round.ball.y - round.crabs[n].y]
          const far = Math.hypot(dx, dy) || 1
          thumbs[id] = go(dx / far, dy / far, hold)
        }
        return thumbs[id]
      })
      if (Math.hypot(round.ball.x - from.x, round.ball.y - from.y) > 100) out = i
    }
    const say = `${where} ${x} ${y}, ${many} crabs, ${hold ? 'Kick held' : 'only running'}, ${seed}`
    assert.ok(out !== null && out <= 4 * STEPS, `${say}: ${out === null ? 'still there' : out / STEPS}`)
    longest = Math.max(longest, out)
    if (!kinds(round).includes(EVENTS.free)) continue
    hops += 1
    round.run(45)
    assert.equal(round.world.goal, -1, `${say}: a goal`)
  }
  t.diagnostic(`the longest was ${(longest / STEPS).toFixed(1)} s, ${hops} hops`)
})

test('a kick goes where the thumb points, also when the ball is just behind', () => {
  for (let n = 0; n < 24; n++) for (const little of [false, true]) {
    const round = open([{ team: 0, little }, { team: 1 }])
    const way = n / 24 * Math.PI * 2
    place(round.crabs[0], 0, 0)
    place(round.crabs[1], -340, 60)
    place(round.ball, Math.cos(way) * 52, Math.sin(way) * 52)
    round.run(3, (id, i) => (id === 'a' ? go(1, 0, i < 2) : nobody))
    assert.ok(kinds(round).includes(EVENTS.kick))
    assert.ok(round.ball.dx > 4, `${n}: ${round.ball.dx}`)
    round.run(20, id => (id === 'a' ? go(1, 0) : nobody))
    assert.ok(round.ball.x - COURT.x > Math.cos(way) * 52 + 80, `${n}: it got on, ${round.ball.x}`)
  }
})

test('a full kick keeps the ball until it is let go', () => {
  const round = open(two)
  place(round.crabs[1], 0, 180)
  place(round.crabs[0], -200, 0)
  place(round.ball, -140, 0)
  round.run(FULL_STEPS + 25, id => (id === 'a' ? go(1, 0, true) : nobody))
  assert.ok(Math.hypot(round.ball.x - round.crabs[0].x, round.ball.y - round.crabs[0].y) < 70)
})

// --- The game ---

test('a locked phone gets no points for a goal, and somebody who played most of it keeps those for the end', async () => {
  const t = await table()
  t.waitForDeadline()
  const [a, mate] = ['p1', 'p2', 'p3', 'p4'].filter(id => teamOf(t, id) === 0)
  endRound(t, 0, { left: 1500, away: [mate] })
  assert.deepEqual([t.scores()[a], t.scores()[mate]], [10, 0])
  endRound(t, -1)
  t.waitForDeadline()
  t.lock(a)
  t.wait(11_000)
  endRound(t, -1, { left: 1500 })
  endRound(t, -1)
  assert.ok(!t.state().crabs.some(({ id }) => id === a))
  assert.deepEqual([t.scores()[a], t.scores()[mate]], [30, 20])
  // Alone too: the computer's own goal is nobody's then.
  const one = await table({ players: 1 })
  one.waitForDeadline()
  endRound(one, 0, { left: 1500, away: ['p1'] })
  assert.equal(one.scores().p1, 0)
})

test('the next game of an evening mixes the teams by how it went', async () => {
  const t = await table({ players: 4 })
  const [best, second] = ['p1', 'p2']
  for (let game = 0; game < 3; game++) {
    if (game > 0) t.again()
    t.waitForDeadline()
    for (const id of [best, best, best, second, second, second]) endRound(t, teamOf(t, id), { by: crabOf(t, id), left: 1500 })
    endRound(t, -1)
    t.waitForDeadline()
    endRound(t, -1)
    if (t.tv().step === 'play') endRound(t, -1)
    t.waitForDeadline()
  }
  for (let game = 0; game < 6; game++) {
    t.again()
    assert.notEqual(teamOf(t, best), teamOf(t, second))
    t.skip(); t.skip(); t.skip(); t.skip(); t.skip()
  }
})

test('teams are even, stay, and little players are shared out', async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= 12; seed++) {
      const t = await table({ players, seed, little: ['p1', 'p2'] })
      const sizes = team => t.state().crabs.filter(crab => crab.team === team).length
      assert.ok(Math.abs(sizes(0) - sizes(1)) <= 1, `${players}: ${sizes(0)} ${sizes(1)}`)
      if (players > 1) assert.notEqual(teamOf(t, 'p1'), teamOf(t, 'p2'))
      t.waitForDeadline()
      const before = t.state().teams
      endRound(t, 0, { left: 1000 })
      assert.deepEqual(t.state().teams, before)
      assert.equal(t.state().small === -1, sizes(0) === sizes(1))
    }
  }
})

test('computer players: three for somebody alone, none for two, and with "Always" two even teams', async () => {
  const count = async (players, rivals) => (await table({ players, options: { rivals } })).state().crabs.filter(({ id }) => id === null).length
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 8].map(n => count(n, 'alone'))), [3, 0, 0, 0, 0, 0])
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(n => count(n, 'friends'))), [3, 2, 1, 0, 1, 0, 1, 0])
  const t = await table({ players: 1 })
  const { crabs } = t.state()
  assert.deepEqual([0, 1].map(team => crabs.filter(crab => crab.team === team).length), [2, 2])
  assert.equal(new Set(crabs.map(({ slot }) => slot)).size, 4, 'nobody has another one\'s colour')
  t.waitForDeadline()
  t.join()
  assert.equal(t.phone('p2'), null, 'next kick-off')
  endRound(t, 0, { left: 1000 })
  assert.equal(t.state().crabs.length, 2)
  assert.notEqual(teamOf(t, 'p1'), teamOf(t, 'p2'))
})

test('somebody leaves, and one changes over only when a team has two fewer', async () => {
  const t = await table({ players: 6 })
  t.waitForDeadline()
  const mine = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].filter(id => teamOf(t, id) === 0)
  t.leave(mine[0])
  endRound(t, -1, { left: 1000 })
  assert.equal(t.state().moved.length, 0)
  assert.equal(t.state().small, 0)
  t.leave(mine[1])
  endRound(t, -1, { left: 1000 })
  const [moved] = t.state().moved
  assert.ok(t.phone(moved).moved && teamOf(t, moved) === 0)
  assert.equal(t.state().small, -1)
  endRound(t, -1, { left: 1000 })
  assert.equal(t.phone(moved).moved, false, 'said once')
})

test('points: ten for the team, five for the last touch, three for a save, and twenty for the win', async () => {
  const t = await table()
  assert.deepEqual([t.tv().step, t.phone('p1').step], ['ready', 'ready'])
  t.waitForDeadline()
  const [a, mate] = ['p1', 'p2', 'p3', 'p4'].filter(id => teamOf(t, id) === 0)
  const [b, rival] = ['p1', 'p2', 'p3', 'p4'].filter(id => teamOf(t, id) === 1)
  assert.equal(t.tv().pill, 'First half')
  const saves = t.state().crabs.map(({ id }) => (id === b ? 2 : 0))
  endRound(t, 0, { by: crabOf(t, a), left: 1500, saves })
  assert.deepEqual(t.scores(), { [a]: 15, [mate]: 10, [b]: 6, [rival]: 0 })
  assert.deepEqual([t.tv().step, t.tv().score], ['play', [1, 0]])
  endRound(t, -1)
  assert.equal(t.tv().step, 'half')
  t.waitForDeadline()
  assert.equal(t.tv().pill, 'Second half')
  assert.equal(t.state().left, 65 * STEPS)
  endRound(t, -1)
  assert.equal(t.tv().step, 'end')
  assert.deepEqual(t.scores(), { [a]: 35, [mate]: 30, [b]: 11, [rival]: 5 })
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.deepEqual([t.view().moment.title, t.view().moment.text], ['Coral team wins!', '1 to 0'])
  assert.deepEqual([...t.view().moment.ids].sort(), [a, mate].sort())
  // The team has the place, and in it whoever has more points comes first.
  assert.deepEqual(t.view().standings.map(({ id, place, score }) => [id, place, score]), [[a, 1, 35], [mate, 1, 30], [b, 2, 11], [rival, 2, 5]])
})

test('level after the last part: the next goal wins, and without one nobody does', async () => {
  for (const goal of [1, -1]) {
    const t = await table({ options: { time: 'two' } })
    t.waitForDeadline()
    endRound(t, -1)
    t.waitForDeadline()
    endRound(t, -1)
    assert.deepEqual([t.tv().step, t.tv().pill, t.state().left], ['play', 'Next goal wins', EXTRA * STEPS])
    endRound(t, goal, { left: goal === 1 ? 500 : 0 })
    assert.equal(t.tv().step, 'end')
    t.waitForDeadline()
    assert.equal(t.view().moment.title, goal === 1 ? 'Lagoon team wins!' : 'Level, 0 to 0!')
    if (goal === -1) assert.ok(t.view().standings.every(({ place }) => place === 1))
  }
})

test('settings: two halves, or four parts for five minutes, and a big ball', async () => {
  for (const [time, seconds, parts] of [['two', 38, 2], ['three', 65, 2], ['five', 54, 4]]) {
    const t = await table({ options: { time } })
    assert.deepEqual(t.state().parts, Array(parts).fill(seconds * STEPS))
  }
  assert.ok(open(two, { ball: 'big' }).ball.r > open(two).ball.r + 8)
})

test('alone: the end says how it went against the computer, and it gets as good as you are', async () => {
  for (const [mine, theirs, text, place] of [[2, 1, 'You beat the computer 2 to 1.', 1], [0, 1, 'The computer won 1 to 0.', null]]) {
    const t = await table({ players: 1 })
    t.waitForDeadline()
    const me = teamOf(t, 'p1')
    for (let i = 0; i < mine; i++) endRound(t, me, { by: 0, left: 1500 })
    for (let i = 0; i < theirs; i++) endRound(t, 1 - me, { left: 1500 })
    const before = t.state().strength['big-']
    endRound(t, -1)
    assert.equal(Math.sign(t.state().strength['big-'] - before), Math.sign(mine - theirs))
    const after = t.state().strength['big-']
    t.waitForDeadline()
    endRound(t, -1)
    t.waitForDeadline()
    assert.equal(t.view().moment.text, text)
    assert.equal(t.view().standings[0].place, place)
    t.again()
    assert.equal(t.state().strength['big-'], after, 'also in the next game')
  }
  const t = await table({ players: 1 })
  t.waitForDeadline()
  t.lock('p1')
  t.wait(11_000)
  endRound(t, -1, { left: 1500 })
  assert.equal(t.tv().step, 'wait')
  t.unlock('p1')
  assert.deepEqual([t.tv().step, t.state().left], ['play', 1500])
})

test('moments: most of the goals, and saved on the line', async () => {
  const state = (more = {}) => ({ step: 'over', alone: false, score: [4, 1], teams: { a: 0, b: 0, c: 1, d: 1 }, goals: { a: [3, 0], b: [1, 0] }, total: {}, saves: {}, lines: {}, ...more })
  const seats = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  assert.deepEqual(finished(state(), { seats }).moment, { title: 'Coral team wins!', text: '4 to 1, and one crab made 3 of them!', ids: ['a', 'b'] })
  assert.deepEqual(finished(state({ score: [1, 2], goals: { c: [0, 1], d: [0, 1] }, lines: { d: [0, 1] } }), { seats }).moment,
    { title: 'Lagoon team wins!', text: '2 to 1, and saved on the line!', ids: ['c', 'd'] })
  // Whoever changed over left their goals with the team they made them for.
  const both = finished(state({ goals: { a: [1, 3], b: [3, 0] } }), { seats }).moment
  assert.equal(both.text, '4 to 1, and one crab made 3 of them!')
  assert.equal(finished(state(), { seats, early: true }).moment.title, 'Coral team led!')
  assert.equal(finished(state({ score: [0, 0] }), { seats, early: true }), null)
  for (const score of [[11, 10], [99, 98]]) for (const lines of [{}, { a: [1, 0] }]) {
    assert.ok(finished(state({ score, lines, goals: { a: [score[0], 0] } }), { seats }).moment.text.length <= 40)
  }
})

test('Skip ends the part without points for a win', async () => {
  const t = await table()
  t.skip()
  assert.equal(t.tv().step, 'play')
  t.skip()
  assert.equal(t.tv().step, 'half')
  t.skip()
  t.skip()
  assert.equal(t.tv().step, 'end')
  assert.ok(Object.values(t.scores()).every(score => score === 0))
  t.skip()
  assert.equal(t.view().stage, 'results')
})

// --- Computer players ---

test('a computer decides only from the picture, a quarter of a second late', () => {
  const crabs = [{ team: 0 }, { team: 1, computer: true }]
  const look = change => {
    const round = open(crabs, { strength: 1 })
    round.run(20)
    change(round.world)
    const thumbs = []
    for (let i = 0; i < 8; i++) {
      round.run(1)
      thumbs.push([round.crabs[1].mind.x, round.crabs[1].mind.y])
    }
    return thumbs
  }
  const same = look(() => {})
  assert.deepEqual(look(world => { world.crabs[0].charge = 25; world.crabs[0].little = true }), same, 'how long somebody holds the button is no help')
  const moved = look(world => { place(world.ball, 0, -150) })
  assert.deepEqual(moved, same, 'nobody is faster than that')
  const picture = pictureOf(open(crabs).world)
  assert.deepEqual(Object.keys(picture.crabs[0]), ['x', 'y', 'team', 'gone'])
})

test('strength changes how well it plays, and never how fast or how hard', () => {
  for (const strength of [0, 1]) {
    const random = mulberry32(5)
    const round = open([{ team: 0, computer: true }, { team: 1, computer: true }], { strength })
    let fastest = 0
    for (let i = 0; i < 600 && round.world.ended === null; i++) {
      round.run(1)
      for (const crab of round.crabs) fastest = Math.max(fastest, speed(crab))
    }
    assert.ok(fastest < 13, `${fastest}`) // 5.7, or 9 for the moment it's pushed off a stuck ball
    const thumb = computerThumb(newMind(), 0, pictureOf(round.world), 1, strength, random)
    assert.ok(Math.hypot(thumb.x, thumb.y) <= 1.0001)
  }
})

test('weak, middling and strong people: the computer settles where each wins some and loses some', async t => {
  for (const [type, least, most] of [['little', 0.2, 0.75], ['slow', 0.2, 0.75], ['normal', 0.35, 0.8], ['good', 0.45, 0.97]]) {
    let won = 0
    let games = 0
    for (let evening = 1; evening <= 5; evening++) {
      const one = await table({ players: 1, seed: evening, little: type === 'little' ? ['p1'] : [], options: { time: 'two' } })
      for (let game = 0; game < 5; game++) {
        if (game > 0) one.again()
        play(one, evening * 10 + game, { types: [type] })
        won += /You beat/.test(one.view().moment.text) ? 1 : /Level/.test(one.view().moment.text) ? 0.5 : 0
        games += 1
      }
    }
    t.diagnostic(`${type}: won ${won} of ${games}`)
    assert.ok(won / games >= least && won / games <= most, `${type}: ${won} of ${games}`)
  }
})

test('somebody 300 ms late still scores', async t => {
  let [late, prompt] = [0, 0]
  for (let seed = 1; seed <= 12; seed++) {
    const one = await table({ players: 2, seed })
    const random = mulberry32(seed)
    const people = { p1: { ...person(random), late: 9 }, p2: person(random) }
    let seen = null
    playLiveGame(one, id => bot.steer({ frame: seen, state: one.state(), id, me: people[id] }), { seed, onStep(tick, round) {
      if (tick % 3 !== 1) seen = JSON.parse(round.frame(tick).json).f
    } })
    // `finished` runs on what the room keeps no longer, so count from the points: 15 for each goal of one's own.
    late += one.scores().p1
    prompt += one.scores().p2
  }
  t.diagnostic(`points with 300 ms more: ${late}, without: ${prompt}`)
  assert.ok(late > prompt * 0.35, `${late} and ${prompt}`)
})

test(`${GAMES} whole games for every number of players, with everybody's frames small enough`, async t => {
  let biggest = 0
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES; seed++) {
      const one = await table({ players, seed, options: { rivals: 'friends', ball: seed % 2 ? 'normal' : 'big' } })
      let shown = 0
      play(one, seed, { onStep(tick, round) {
        if (tick === 1) shown = 0
        if (tick % 3 === 1) return
        biggest = Math.max(biggest, Buffer.byteLength(round.frame(Math.max(0, shown - 28)).json)) // As after a second without one.
        shown = tick
      } })
      assert.equal(one.view().stage, 'results')
      assert.ok(one.view().moment)
    }
  }
  t.diagnostic(`the biggest frame, with a second of events in it: ${biggest} bytes`)
  assert.ok(biggest < MAX_FRAME_BYTES / 2)
})
