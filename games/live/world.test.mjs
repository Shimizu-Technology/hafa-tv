// The live path on the server, row by row of its rules. The clock is moved by hand; nothing here waits.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { loadContent } from '../content.mjs'
import { hashToken } from '../http.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModule, loadModules } from '../modules.mjs'
import { createRoom } from '../room.mjs'
import { createRoomHub } from '../stream.mjs'
import { mulberry32 } from '../test-helpers.mjs'
import { playLiveRound } from './play.mjs'
import { MAX_FRAME_BYTES, MAX_FRAME_GAP_STEPS, MAX_NOTE_NUMBER, MAX_ROUND_STEPS, MAX_SCENE_BYTES, STEP_MS, createSlots, openRound } from './world.mjs'

const content = loadContent()
const dots = await loadModule(`${SAMPLES_DIR}/dots`, 'dots')

// A stream whose reader can stop reading: what's written after that stays unsent.
function stream() {
  const res = new EventEmitter()
  const req = Object.assign(new EventEmitter(), { socket: { writableLength: 0, setTimeout() {}, setNoDelay() {} }, setTimeout() {} })
  Object.assign(res, {
    socket: req.socket, writableLength: 0, writableEnded: false, destroyed: false, stuck: false, events: [],
    writeHead() {}, flushHeaders() {},
    write(chunk) {
      const [, event, data] = chunk.match(/^event: (.*)\ndata: (.*)\n\n$/s)
      res.events.push({ event, data: JSON.parse(data), bytes: data.length })
      if (res.stuck) res.writableLength += chunk.length
      return !res.stuck
    },
    end() { res.writableEnded = true; res.emit('close') },
    destroy() { res.destroyed = true; res.emit('close') },
    of: (...names) => res.events.filter(({ event }) => names.includes(event)),
    read() { res.stuck = false; res.writableLength = 0 },
  })
  return { req, res }
}

function party({ players = 2, rules = {}, screen = true, onProblem, start = true, autoTimer = false, module = dots, show } = {}) {
  let time = 10_000
  let worked = 0
  let connections = 0
  const reports = []
  const room = createRoom({
    now: time, random: mulberry32(4), packs: content.packs, onProblem,
    modules: [{ ...module, rules: { ...module.rules, ...rules } }],
  })
  const hub = createRoomHub({
    room, now: () => time, processorTime: () => worked, random: mulberry32(5), autoTimer, report: code => reports.push(code), show,
    nextConnectionId: () => `c${++connections}`,
  })
  const tokens = []
  const phones = new Map() // token -> what its newest page was sent
  const openPhone = token => {
    const { req, res } = stream()
    phones.set(token, res)
    return hub.openPlayerStream(token, req, res).connectionId
  }
  for (let i = 0; i < players; i++) {
    const token = hashToken(`t${i}`)
    assert.ok(hub.join(token, room.getState().code, content.avatars[i]).ok)
    tokens.push({ token, connection: openPhone(token), n: 0 })
  }
  const openTv = () => {
    const { req, res } = stream()
    hub.openScreenStream(req, res)
    return res
  }
  const p = {
    hub, room, reports, tokens, openTv, openPhone,
    tv: screen ? openTv() : null,
    phone: i => phones.get(tokens[i].token),
    notes: i => phones.get(tokens[i].token).of('note').map(({ data }) => data),
    state: () => room.getState(),
    stage: () => room.getState().stageNumber,
    // Time goes by in small pieces, as the timer does it, and phones keep saying they're there.
    pass(ms, { here = true } = {}) {
      for (const end = time + ms; time < end;) {
        time = Math.min(end, time + 5)
        if (here) for (const { token, connection } of tokens) hub.here(token, connection)
        hub.tick()
      }
    },
    slow(ms, work = ms) { time += ms; worked += work }, // A step that takes this long, and this much of the processor.
    jump(ms) { time += ms; hub.tick() },
    say(i, thumb = {}, more = {}) {
      const who = tokens[i]
      return hub.input(who.token, more.connection ?? who.connection, {
        round: more.round ?? p.stage(), n: more.n ?? ++who.n, x: 100, y: 0, button: 0, ...thumb,
      })
    },
    startGame: () => hub.dispatch({ type: 'start-game', tokenHash: tokens[0].token, game: module.manifest.id, stage: p.stage() }),
    // Where the TV was last told dot i is.
    x: i => p.tv.of('frame', 'scene').at(-1).data.f[1][i * 3],
  }
  if (start) {
    assert.ok(p.startGame().ok)
    p.jump(3_000)
    if (!onProblem) assert.equal(p.state().game.state.step, 'play')
  }
  return p
}

test('30 steps and 30 frames a second, each at most 1 KiB, numbers only, with a round and a rising step', () => {
  const p = party({ players: 8 })
  for (let i = 0; i < 8; i++) p.say(i, { x: i % 2 ? 90 : -90, y: 40, button: 1 })
  p.pass(1_000)
  assert.equal(p.tv.of('scene').length, 1)
  const frames = p.tv.of('frame')
  assert.ok(frames.length >= 29 && frames.length <= 30, `${frames.length} frames`)
  assert.ok(Math.abs(frames.at(-1).data.t - 30) <= 1)
  let last = 0
  for (const { data, bytes } of frames) {
    assert.ok(bytes <= MAX_FRAME_BYTES)
    assert.equal(data.r, p.stage())
    assert.equal(data.t, last + 1)
    last = data.t
    assert.ok(data.f.flat(3).every(Number.isFinite))
  }
})

// Only a game in front of a camera may hear of the house's own. In Eel Feast it would be one more eel, seen by nobody.
test('input during a pause neither previews nor queues a button press', () => {
  const heard = []
  const p = party({
    rules: {
      intent(world, id, input) { return input.button % 2 && input.button > (input.beforePause ?? 0) ? [3, 0] : null },
      step(world, inputs, ...rest) {
        heard.push({ ...inputs.p1 })
        return dots.rules.step(world, inputs, ...rest)
      },
    },
  })
  const game = dots.manifest.id
  assert.ok(p.hub.dispatch({ type: 'operator-pause', game }).ok)
  p.pass(100)
  assert.ok(p.say(0, { button: 1 }).ok) // After the last paused tick.
  assert.equal(p.tv.of('intent').length, 0)
  assert.ok(p.hub.dispatch({ type: 'operator-go-on', game }).ok)
  p.pass(50)
  assert.equal(heard.at(-1).pressed, false)
  assert.equal(heard.at(-1).button, false)
  assert.ok(p.say(0, { button: 2 }).ok)
  assert.ok(p.say(0, { button: 3 }).ok)
  p.pass(100)
  assert.equal(heard.filter(input => input.pressed).length, 1)
  assert.deepEqual(p.tv.of('intent').map(({ data }) => data.i), [[3, 0]])
})

test('an intent that throws ends the live game through the room', () => {
  const problems = []
  const p = party({
    rules: { intent() { throw new Error('gesture failed') } },
    onProblem: (id, error) => problems.push([id, error.message]),
  })
  p.tv.writableLength = 1
  assert.ok(p.say(0).ok)
  p.tv.read()
  p.pass(50)
  assert.deepEqual(problems, [['dots', 'gesture failed']])
  assert.equal(p.state().status, 'results')
  assert.equal(p.tv.of('intent').length, 0)
})

test('a camera that waits under the TV is in no live world but the ones that use it', async () => {
  const { modules } = await loadModules([MODULES_DIR, SAMPLES_DIR])
  const live = modules.filter(({ manifest }) => manifest.kind === 'live')
  assert.ok(live.length > 20)
  const heard = []
  for (const module of live) {
    const { id, body } = module.manifest
    const seen = new Set()
    const p = party({
      module, players: Math.max(2, module.manifest.players.min), start: false,
      rules: { step(world, inputs, ...more) { for (const who of Object.keys(inputs)) seen.add(who); return module.rules.step(world, inputs, ...more) } },
    })
    assert.ok(p.hub.dispatch({ type: 'house-camera', camera: { rev: 'house-01', name: 'iPad', doing: 'ready' } }).ok)
    const isCamera = Boolean(body) || id === 'pier'
    if (!p.startGame().ok) { // It wants family photos, and there are none here.
      assert.ok(module.manifest.needs.includes('photos') && isCamera, id)
      continue
    }
    if (isCamera) p.hub.dispatch({ type: 'operator-skip', stage: p.stage() })
    if (isCamera) assert.ok(p.hub.dispatch({ type: 'house-act', stage: p.stage(), action: 'camera', fields: { on: 'yes' } }).ok, id)
    for (let i = 0; i < 60 && seen.size === 0; i++) p.pass(500)
    assert.ok(seen.has('p1'), `${id} plays`)
    assert.equal(seen.has('house'), isCamera, id)
    if (isCamera) heard.push(id)
  }
  assert.ok(heard.includes('pier') && heard.includes('bubbles') && heard.includes('reach'))
})

test('an input with an old number, round, connection or tab changes nothing', () => {
  const p = party()
  const before = p.tokens[0].connection
  assert.equal(p.say(0, { x: 0 }, { n: 10 }).ok, true)
  assert.equal(p.say(0, {}, { n: 10 }).code, 'old-number')
  assert.equal(p.say(0, {}, { n: 9 }).code, 'old-number')
  assert.equal(p.say(0, {}, { n: 11, round: p.stage() - 1 }).code, 'old-round')
  assert.equal(p.say(0, {}, { n: 11, round: p.stage() + 1 }).code, 'old-round')
  assert.equal(p.say(0, {}, { n: 11, connection: p.tokens[1].connection }).code, 'replaced')
  const at = p.x(0)
  p.pass(200)
  assert.equal(p.x(0), at)

  // A new tab: the thumb of the old one is gone at once, the old one is refused, the new one starts from 1.
  p.say(0, {}, { n: 12 })
  p.tokens[0].connection = p.openPhone(p.tokens[0].token)
  assert.equal(p.say(0, {}, { n: 13, connection: before }).code, 'replaced')
  p.pass(200)
  assert.equal(p.x(0), at)
  assert.equal(p.say(0, {}, { n: 1 }).ok, true)
  p.pass(200)
  assert.ok(p.x(0) > at)
})

test('a page that closes lets go at once: the server sees the stream end, and the page has no way left to say it', () => {
  const p = party()
  const { req, res } = stream()
  p.tokens[0].connection = p.hub.openPlayerStream(p.tokens[0].token, req, res).connectionId
  const held = () => p.tv.of('frame', 'scene').at(-1).data.f[1][2]
  p.say(0)
  p.pass(100)
  assert.equal(held(), 1)
  res.end()
  p.pass(100)
  assert.equal(held(), 0)
  assert.equal(p.say(0, { x: null, y: null }).code, 'not-connected')
})

test('someone removed, or nobody we know, is refused', () => {
  const p = party({ players: 3 })
  assert.ok(p.hub.dispatch({ type: 'remove-player', tokenHash: p.tokens[0].token, targetPlayerId: 'p2' }).ok)
  assert.equal(p.say(1).code, 'player-removed')
  assert.equal(p.hub.input('nobody', 'c1', {}).code, 'not-joined')
})

test('a held thumb whose phone goes silent lets go after half a second', () => {
  const p = party()
  p.say(0)
  p.pass(480)
  const moving = p.x(0)
  p.pass(400)
  const stopped = p.x(0)
  assert.ok(moving > 200 && stopped - moving < 60, `${moving} then ${stopped}`)
  p.pass(1_000)
  assert.equal(p.x(0), stopped)
})

test('a press too quick for two inputs is felt once, and once only', () => {
  const slots = createSlots()
  const seats = [{ id: 'p1', away: false }]
  const put = (n, button, connection = 'a') => slots.put('p1', connection, { n, x: null, y: null, button }, 0)
  const read = () => { const { pressed, button, held } = slots.read(seats, 1).p1; return [pressed, button, held] }
  assert.deepEqual(read(), [false, false, false])
  put(1, 2) // Down and up again since the last input.
  assert.deepEqual(read(), [true, false, false])
  assert.deepEqual(read(), [false, false, false])
  put(2, 2) // The same count again, after a lost answer.
  assert.deepEqual(read(), [false, false, false])
  put(3, 3)
  assert.deepEqual(read(), [true, true, false])
  assert.deepEqual(read(), [false, true, false])
  put(1, 0, 'b')
  assert.deepEqual(read(), [false, false, false])
  put(2, 1, 'b')
  assert.deepEqual(read(), [true, true, false])
})

test('presses that come in one input are felt one after the other, with the button up in between, and old ones are dropped', () => {
  const slots = createSlots()
  const put = (n, button, at = 0) => slots.put('p1', 'a', { n, x: null, y: null, button }, at)
  const read = (at = 1) => { const { pressed, button } = slots.read([{ id: 'p1', away: false }], at).p1; return `${pressed ? 'press' : '-'} ${button ? 'down' : 'up'}` }
  const steps = n => Array.from({ length: n }, () => read())
  put(1, 1)
  assert.deepEqual(steps(2), ['press down', '- down'])
  put(2, 3) // A second finger while the first one is still there.
  assert.deepEqual(steps(3), ['- up', 'press down', '- down'])
  put(3, 6) // Let go, and a whole tap.
  assert.deepEqual(steps(3), ['- up', 'press up', '- up'])
  put(4, 10)
  assert.deepEqual(steps(3), ['press up', 'press up', '- up'])
  put(5, 1_001)
  assert.equal(steps(50).filter(step => step.startsWith('press')).length, 3)
  put(6, 1_006)
  assert.equal(read(5_000), '- up') // Nobody there: hands off.
  put(7, 1_006, 5_000)
  assert.equal(read(5_001), '- up') // And nothing left over for later.
})

test('a slow answer can bunch up eight presses while steering without losing them', () => {
  const slots = createSlots()
  const seats = [{ id: 'p1' }]
  slots.put('p1', 'a', { n: 1, x: 65, y: -20, button: 1 }, 0)
  assert.equal(slots.read(seats, 30).p1.pressed, true)
  slots.put('p1', 'a', { n: 2, x: -75, y: -20, button: 17 }, 400)
  const steps = Array.from({ length: 16 }, (_, i) => slots.read(seats, 400 + i * 30).p1)
  assert.deepEqual(steps.map(({ pressed, button }) => [pressed, button]), [
    [false, false], ...Array.from({ length: 7 }, () => [true, false]), [true, true],
    ...Array.from({ length: 7 }, () => [false, true]),
  ])
  assert.ok(steps.every(({ x }) => x === -0.75))
  assert.equal(slots.read(seats, 890).p1.pressed, false)
})

test('a taken-back shot is not counted twice, and a new shot still counts before the next step', () => {
  const slots = createSlots()
  const seats = [{ id: 'p1', away: false }]
  const put = (n, button, x) => slots.put('p1', 'a', { n, button, x, y: x === null ? null : 0 }, 0)
  put(1, 2, -80)
  assert.equal(slots.read(seats, 1).p1.pressed, true)
  put(2, 0, null) // Page hid before the answer.
  put(3, 2, 60) // Back with a new shot before the world takes the next step.
  assert.equal(put(1, 2, -80), 'old-number')
  const { pressed, x } = slots.read(seats, 2).p1
  assert.deepEqual([pressed, x], [true, 0.6])
  assert.equal(slots.read(seats, 3).p1.pressed, false)
})

test('extra numbers belong to one seat, clear on omission or handover, and expire in real time', () => {
  const slots = createSlots()
  const seats = [{ id: 'p1' }, { id: 'p2' }]
  const thumb = { n: 1, x: null, y: null, button: 1, more: [0, -50, 123] }
  slots.put('p1', 'a', thumb, 0, 1_000)
  const shown = slots.read(seats, 1, 1_499)
  assert.deepEqual([shown.p1.more, shown.p1.held, shown.p1.pressed, shown.p2.more], [[0, -50, 123], false, true, null])
  shown.p1.more[0] = 999
  assert.deepEqual(slots.read(seats, 2, 1_499).p1.more, [0, -50, 123])
  assert.equal(slots.read(seats, 3, 1_500).p1.more, null)
  slots.put('p1', 'a', { ...thumb, n: 2, more: [4] }, 4, 1_501)
  assert.deepEqual(slots.read(seats, 4, 1_501).p1.more, [4])
  slots.put('p1', 'a', { ...thumb, n: 3, more: undefined }, 5, 1_502)
  assert.equal(slots.read(seats, 5, 1_502).p1.more, null)
  assert.equal(slots.read(seats, 5, 1_502).p1.moreMs, null)
  slots.put('p1', 'b', thumb, 6, 1_503)
  slots.clear('p1')
  assert.equal(slots.read(seats, 6, 1_503).p1.more, null)
})

test('how long ago the extra numbers came: it grows while they stay, and starts over with the same ones again', () => {
  const slots = createSlots()
  const seats = [{ id: 'p1' }, { id: 'p2' }]
  const say = (n, at) => slots.put('p1', 'a', { n, x: null, y: null, button: 0, more: [7] }, 0, at)
  const age = at => slots.read(seats, 0, at).p1.moreMs
  assert.deepEqual([slots.read(seats, 0, 0).p1.moreMs, slots.read(seats, 0, 0).p2.moreMs], [null, null])
  say(1, 1_000)
  assert.deepEqual([age(1_000), age(1_033.4), age(1_499), age(1_500)], [0, 33, 499, null])
  say(2, 1_600)
  assert.equal(age(1_610), 10)
  say(3, 1_620)
  assert.equal(age(1_621), 1)
})

test('the hub takes extra numbers from a local phone only', () => {
  const read = []
  const p = party({ rules: { step(world, inputs) {
    read.push(inputs)
    return dots.rules.step(world, inputs, () => 0.5)
  } } })
  assert.equal(p.say(0, { more: [0, 73] }).ok, true)
  const p2 = p.state().players[1].id
  const far = p.hub.letFarIn({ watching: () => false })
  assert.equal(far.thumb(p2, 'relay', { round: p.stage(), n: 1, x: -80, y: 0, button: 1, more: [4, 999] }), null)
  p.pass(40)
  assert.deepEqual(read[0].p1.more, [0, 73])
  assert.deepEqual([read[0].p2.more, read[0].p2.x, read[0].p2.pressed], [null, -0.8, true])
})

test('after a stall of 2 s the world catches up 3 steps and lets the rest go', () => {
  const p = party()
  p.pass(100)
  const { t } = p.tv.of('frame', 'scene').at(-1).data
  p.jump(2_000)
  const after = p.tv.of('frame', 'scene').at(-1).data.t
  assert.ok(after - t >= 3 && after - t <= 4, `${after - t} steps`)
  p.pass(1_000)
  assert.ok(Math.abs(p.tv.of('frame', 'scene').at(-1).data.t - after - 30) <= 1)
})

test('steps that take too long are never done three at a time', () => {
  let steps = 0
  let p
  const step = (...all) => { steps += 1; p?.slow(40); return dots.rules.step(...all) }
  p = party({ rules: { step } })
  for (let i = 0; i < 60; i++) {
    steps = 0
    p.jump(1)
    assert.ok(steps <= 1, `${steps} slow steps in one go`)
  }
  while (steps === 0) p.jump(1)
  steps = 0
  p.jump(30)
  assert.equal(steps, 0, 'the rest of the server gets a turn between two slow steps')
  p.pass(500)
  assert.equal(p.state().status, 'playing')
})

function until(done, p) {
  for (let i = 0; i < 500 && !done(); i++) p.jump(5)
  assert.ok(done(), 'it never happened')
}

// `works` says what the next step takes: [ms by the clock, ms of the processor].
function heavy(works) {
  const problems = []
  let p
  const step = (...all) => { p?.slow(...works()); return dots.rules.step(...all) }
  p = party({ rules: { step }, onProblem: (id, error) => problems.push(error.message) })
  return { p, problems }
}

test('three steps in a row that use the processor for over 500 ms end the game', () => {
  let steps = 0
  const { p, problems } = heavy(() => { steps += 1; return [600, 501] })
  until(() => steps === 2, p)
  assert.equal(p.state().status, 'playing')
  p.pass(100)
  assert.equal(steps, 3)
  assert.equal(p.state().status, 'results')
  assert.equal(p.state().lastResult.endReason, 'problem')
  assert.match(problems.join(), /3 steps in a row .* 501 ms/)
})

test('a heavy step now and then only slows the round down, and a new round counts from none', () => {
  let steps = 0
  const { p, problems } = heavy(() => [600, ++steps % 3 === 0 ? 500 : 501])
  p.pass(20_000)
  assert.ok(steps > 25, `${steps} steps`)
  assert.equal(p.state().status, 'playing')

  until(() => steps % 3 === 2, p) // Two heavy ones, and then the round is over.
  p.hub.dispatch({ type: 'operator-skip', stage: p.stage() })
  assert.ok(p.startGame().ok)
  p.jump(3_000)
  steps = 0
  until(() => steps === 2, p)
  assert.equal(p.state().status, 'playing')
  assert.deepEqual(problems, [])
})

for (const ms of [600, 5_000]) {
  test(`the whole server stands still for ${ms} ms, between two steps or in one: the round waits, and nobody is let go or jumps`, t => {
    for (const inside of [false, true]) {
      let next = 0
      const problems = []
      let p
      const step = (...all) => { p?.slow(next, 0.1); next = 0; return dots.rules.step(...all) }
      p = party({ rules: { step }, players: 3, autoTimer: true, onProblem: (id, error) => problems.push(error.message) })
      t.after(() => p.hub.destroy())
      const last = () => p.tv.of('frame', 'scene').at(-1).data
      p.pass(1_000)
      p.pass(2_500, { here: false }) // They say they're there every 3 s, and were about to.
      p.say(0, { x: 50 })
      p.pass(150, { here: false })
      p.tv.stuck = true // A frame was on its way to the TV just then.
      p.pass(80, { here: false })
      const before = last()
      if (inside) {
        next = ms
        until(() => next === 0, p)
      } else p.jump(ms)
      p.tv.read()
      p.jump(5) // Nobody was heard yet. What the phones sent meanwhile is read after this.
      const what = `${ms} ms, ${inside ? 'in a step' : 'between two'}`
      assert.deepEqual(problems, [], what)
      assert.equal(p.tv.destroyed, false, what)
      assert.ok(p.state().players.every(({ connected, away }) => connected && !away), what)
      p.pass(65)
      const { t: at, f } = last()
      assert.ok(at > before.t && at - before.t <= 7, `${what}: ${at - before.t} steps`)
      assert.ok(f[1][0] - before.f[1][0] > 0 && f[1][0] - before.f[1][0] <= 7 * 9, what)
      assert.equal(f[1][2], 1, `${what}: the thumb is still down`)
      assert.equal(p.say(0).ok, true)
      p.pass(1_000)
      assert.ok(Math.abs(last().t - at - 30) <= 2, what)
    }
  })
}

test('after a standstill a phone that stays silent is still found, a little later, and the next standstill saves only the others', t => {
  const quiet = () => {
    const p = party({ players: 3, autoTimer: true })
    t.after(() => p.hub.destroy())
    p.pass(100)
    p.tokens.pop() // It says nothing any more.
    p.jump(6_500)
    return p
  }
  const connected = p => p.state().players.map(player => player.connected)
  const p = quiet()
  assert.deepEqual(connected(p), [true, true, true])
  p.pass(3_900)
  assert.deepEqual(connected(p), [true, true, true])
  p.pass(200)
  assert.deepEqual(connected(p), [true, true, false])

  const q = quiet()
  q.pass(100)
  q.jump(6_500)
  assert.deepEqual(connected(q), [true, true, false])
})

test('the time a round waits for a TV that is gone leaves out a standstill', () => {
  const p = party({ screen: false })
  const steer = ms => { for (let i = 0; i < ms; i += 50) { p.pass(50); p.say(0) } } // A thumb doesn't make it longer or shorter.
  steer(6_000)
  p.jump(5_000)
  steer(3_800)
  p.tv = p.openTv()
  assert.equal(p.tv.of('scene')[0].data.t, 0)
  p.tv.destroy()
  steer(400)
  p.tv = p.openTv()
  assert.ok(p.tv.of('scene')[0].data.t > 0)
})

test('a thumb is never longer than 1, whatever a phone sends', () => {
  const slots = createSlots()
  const read = (x, y) => {
    slots.clear()
    slots.put('p1', 'a', { n: 1, x, y, button: 0 }, 0)
    return slots.read([{ id: 'p1', away: false }], 1).p1
  }
  const corner = read(100, -100)
  assert.ok(Math.abs(Math.hypot(corner.x, corner.y) - 1) < 1e-9 && corner.x > 0 && corner.y < 0)
  const { x, y } = read(60, 80)
  assert.deepEqual([x, y], [0.6, 0.8])
  assert.deepEqual([read(-30, 0).x, read(0, 0).x], [-0.3, 0])
})

test('a TV that stops reading for more than MAX_FRAME_GAP_STEPS gets only a new scene', () => {
  const p = party()
  p.pass(200)
  p.tv.stuck = true
  p.say(0)
  p.pass(500)
  const stuckAt = p.tv.of('frame', 'scene').length
  p.pass(1_000)
  assert.equal(p.tv.of('frame', 'scene').length, stuckAt)
  p.tv.read()
  p.pass(100)
  const next = p.tv.of('frame', 'scene').slice(stuckAt)
  assert.equal(next[0].event, 'scene') // It missed over a second, so it gets everything.
  assert.ok(next[0].data.t - p.tv.of('frame', 'scene')[stuckAt - 1].data.t > MAX_FRAME_GAP_STEPS)
  assert.ok(next.length <= 3)
})

test('a TV that misses a little gets one frame with all that changed', () => {
  const p = party()
  p.say(0, { x: 100 })
  p.pass(200)
  p.tv.stuck = true
  p.pass(100)
  const before = p.tv.of('frame', 'scene').at(-1).data.t
  p.pass(200)
  const resumeAt = p.tv.of('frame', 'scene').length
  p.tv.read()
  p.pass(40)
  const { event, data } = p.tv.of('frame', 'scene')[resumeAt]
  assert.equal(event, 'frame')
  assert.ok(data.t - before >= 6)
  assert.ok(data.f[2].length >= 4 * 4, 'what every step it missed painted')
})

test('the page that draws for the TV\'s video gets what the TV gets, also while the TV is stuck, and a whole scene whenever it joins', () => {
  const sent = []
  let isHere = true
  let joins = null
  const show = { watching: () => isHere, picture: (event, json) => sent.push({ event, data: JSON.parse(json) }), onWatcher: run => { joins = run }, published() {} }
  const p = party({ show, rules: { intent: (world, id, input) => (input.button % 2 ? [3, 0] : null) } })
  p.say(0, { x: 90, button: 1 })
  p.pass(500)
  const mine = () => p.tv.of('scene', 'frame', 'intent').map(({ event, data }) => ({ event, data }))
  assert.ok(sent.some(({ event }) => event === 'intent'))
  assert.ok(sent.length > 15)
  assert.deepEqual(sent, mine())
  p.tv.stuck = true
  p.pass(100) // The first of these still goes out, and then the TV has something unsent.
  const before = [sent.length, p.tv.of('frame').length]
  p.pass(200)
  assert.ok(sent.length - before[0] >= 5)
  assert.equal(p.tv.of('frame').length, before[1])
  isHere = false
  const left = sent.length
  p.pass(200)
  assert.equal(sent.length, left)
  isHere = true
  joins()
  assert.equal(sent.length, left + 1)
  assert.equal(sent.at(-1).event, 'scene')
  p.pass(40)
  assert.equal(sent.at(-1).event, 'frame')
  assert.equal(p.state().game.state.step, 'play')
})

test('what the TV says of its video reaches the game: the delay, and that nobody can see it, for the round that is on and never for long', () => {
  const heard = []
  let say = null
  const show = { watching: () => false, picture() {}, onWatcher() {}, published() {}, onTv: run => { say = run } }
  const p = party({ show, rules: { late: (world, ms, isBlind) => heard.push([ms, isBlind]) } }), round = p.stage()
  const now = () => { p.pass(40); return heard.at(-1) }
  assert.deepEqual(now(), [0, false])
  say({ round, word: 'shown' })
  say({ round, delay: 250 })
  assert.deepEqual(now(), [250, false])
  assert.deepEqual([say({ round: round + 1, delay: 90 }), say({ round: round - 1, word: 'gone' }), say({ round, delay: 250 })], [false, false, true])
  say({ round, delay: 9_999 })
  assert.deepEqual(now(), [400, false])
  say({ round, still: true })
  assert.deepEqual(now(), [400, true])
  say({ round, still: false })
  assert.deepEqual(now(), [400, true]) // They have to find their way again.
  p.pass(600)
  assert.deepEqual(now(), [400, false])
  say({ round, still: true })
  p.pass(2_100)
  assert.deepEqual(now(), [400, false]) // A TV that says it once and no more doesn't make anybody safe for ever.
  say({ round, word: 'gone' })
  assert.deepEqual(now(), [0, true])
  p.pass(1_100)
  assert.deepEqual(now(), [0, false])
})

test('for as long as nothing gets through to the TV nobody is there to be hit, however long that is, and until they have found their way again', () => {
  const heard = []
  let say = null
  const show = { watching: () => false, picture() {}, onWatcher() {}, published() {}, onTv: run => { say = run } }
  const p = party({ show, rules: { late: (world, ms, isBlind) => heard.push(isBlind) } }), round = p.stage()
  p.pass(100)
  heard.length = 0
  say({ round, silent: true }) // The page that draws it says so, because the TV can't.
  p.pass(5_000)
  say({ round, still: false }) // What the TV said before all that comes now.
  p.pass(600)
  say({ round, silent: false })
  p.pass(900)
  assert.ok(heard.length > 180 && heard.every(Boolean), `${heard.filter(Boolean).length} of ${heard.length}`)
  p.pass(200)
  assert.equal(heard.at(-1), false)
  // It's the line that is silent, and not a round. And a page that never says another word doesn't make them safe for ever.
  say({ round: round + 1, silent: true })
  p.pass(40)
  assert.equal(heard.at(-1), true)
  p.pass(10_100)
  assert.equal(heard.at(-1), false)
})

test('a TV behind by 2 s is cut off, the round waits for it, and it starts again from the scene', () => {
  const p = party()
  p.say(0)
  p.pass(100)
  p.tv.stuck = true
  p.pass(2_200)
  assert.equal(p.tv.destroyed, true)
  assert.ok(p.reports.includes('liveScreenBehind'))
  const { t } = p.tv.of('frame', 'scene').at(-1).data

  p.pass(8_000)
  p.tv = p.openTv()
  const [scene] = p.tv.of('scene')
  assert.equal(p.tv.events.at(-1), scene) // After the view, so the page knows the round.
  assert.ok(scene.data.t - t <= 65, `${scene.data.t - t} steps in ten seconds`)
  assert.equal(scene.data.s.floor.length, 48 * 27)
  assert.ok(scene.data.s.floor.includes('1'))
  p.pass(100)
  assert.ok(p.tv.of('frame').length >= 1)

  // Gone for a moment only: everything again all the same, as the page may have lost any of it.
  p.tv.destroy()
  p.pass(20)
  p.tv = p.openTv()
  p.pass(100)
  assert.deepEqual(p.tv.of('scene', 'frame').slice(0, 2).map(({ event }) => event), ['scene', 'frame'])
})

test('a round waits 10 s in all for a TV that is gone, and then goes on without it', () => {
  const p = party({ screen: false })
  p.pass(9_900)
  p.tv = p.openTv()
  assert.equal(p.tv.of('scene')[0].data.t, 0)
  p.pass(200)
  p.tv.destroy()
  p.pass(5_000)
  p.tv = p.openTv()
  const { t } = p.tv.of('scene')[0].data
  assert.ok(t > 140 && t < 160, `step ${t}`)
})

test('the world alone gives the points, once, and the next round starts clean', () => {
  const long = { ...dots, manifest: { ...dots.manifest, options: [{ key: 'length', value: 'long' }, { key: 'numbers', value: 'off' }] } }
  const p = party({ rules: { world: state => { const w = long.rules.world(state); return w && { ...w, left: 60 } } } })
  p.say(0, { button: 1 })
  p.pass(2_100)
  assert.equal(p.state().status, 'results')
  const { players } = p.state()
  assert.ok(players[0].score > players[1].score)
  const points = players.map(player => player.score)
  p.pass(2_000)
  assert.deepEqual(p.state().players.map(player => player.score), points)
  assert.equal(p.say(0).code, 'not-live')
  const frames = p.tv.of('frame').length
  p.pass(500)
  assert.equal(p.tv.of('frame').length, frames)

  // The same phones play again: numbers go on rising, and a thumb from the last round doesn't count.
  assert.ok(p.startGame().ok)
  p.jump(3_000)
  const last = p.tv.of('scene').at(-1).data
  assert.equal(last.r, p.stage())
  assert.equal(last.t, 0)
  p.pass(300)
  assert.equal(p.x(0), last.f[1][0])
  const { length } = p.tv.of('frame')
  p.say(0, { x: null, y: null, button: 1 }) // The first press of this round, though the last round had one too.
  p.pass(100)
  const painted = p.tv.of('frame').slice(length).flatMap(({ data }) => data.f[2])
  assert.ok(painted.some((radius, i) => i % 4 === 2 && radius === 4), 'a splash')
})

test('Skip, End, too few players and a late outcome', () => {
  const p = party({ players: 3 })
  p.pass(100)
  const old = p.stage()
  p.hub.dispatch({ type: 'operator-skip', stage: old })
  assert.equal(p.state().status, 'results')
  const seen = p.tv.of('frame', 'scene').length
  assert.equal(p.say(0, {}, { round: old }).code, 'not-live')
  p.pass(500)
  assert.equal(p.tv.of('frame', 'scene').length, seen)
  assert.equal(p.hub.dispatch({ type: 'world', stage: old, outcome: { points: { p1: 99 } } }).code, 'stale-stage')
  assert.deepEqual(p.state().players.map(player => player.score), [0, 0, 0])

  const q = party()
  q.pass(100)
  q.hub.closeRoom('tv-end-game')
  assert.equal(q.tv.of('state').at(-1).data.status, 'closed')
  const { length } = q.tv.events
  q.pass(1_000)
  assert.equal(q.tv.of('frame', 'scene').length + q.tv.of('state', 'beat').length, q.tv.events.length)
  assert.equal(q.tv.events.slice(length).some(({ event }) => event === 'frame'), false)
})

test('whoever comes and is gone again between two steps is there for one step, so everybody after them keeps their own place', async () => {
  const eels = await loadModule(`${MODULES_DIR}/eels`, 'eels')
  let world = null
  const p = party({ module: eels, start: false, rules: { over: now => { world = now; return eels.rules.over(now) } } })
  assert.ok(p.startGame().ok)
  p.jump(7_000)
  p.pass(500)
  const come = n => assert.ok(p.hub.join(hashToken(`new${n}`), p.state().code, content.avatars[n]).ok)
  const go = n => assert.ok(p.hub.dispatch({ type: 'leave', tokenHash: hashToken(`new${n}`) }).ok)
  come(3)
  come(4)
  go(3)
  come(5)
  come(6)
  go(6)
  p.pass(100)
  come(7)
  p.pass(100)
  const ids = list => list.map(({ id }) => id)
  assert.equal(p.state().game.state.eels.length, 7)
  assert.deepEqual(ids(world.eels), ids(p.state().game.state.eels))
  assert.deepEqual(world.eels.map(({ gone }) => gone), [false, false, true, false, false, true, false])
})

test('someone leaves in the very step that ends the round: the points are given once, to those who are there', () => {
  let p
  p = party({
    players: 2,
    rules: {
      over(world) {
        if (world.step < 30) return null
        // The leave arrives while the outcome is on its way.
        p.hub.dispatch({ type: 'leave', tokenHash: p.tokens[1].token })
        return { points: { p1: 5, p2: 7 } }
      },
    },
  })
  p.pass(1_100)
  assert.equal(p.state().status, 'results')
  assert.deepEqual(p.state().players.map(({ id, score }) => [id, score]), [['p1', 5]])

  // And when that Skip or leave ends the round itself, the outcome comes too late.
  let q
  q = party({
    rules: {
      over(world) {
        if (world.step < 30) return null
        q.hub.dispatch({ type: 'operator-skip', stage: q.stage() })
        return { points: { p1: 5, p2: 7 } }
      },
    },
  })
  q.pass(1_100)
  assert.equal(q.state().status, 'results')
  assert.deepEqual(q.state().players.map(({ score }) => score), [0, 0])
})

test('a game of turns takes no thumbs', () => {
  const p = party({ start: false })
  assert.equal(p.say(0).code, 'not-live')
  assert.ok(p.hub.dispatch({ type: 'start-game', tokenHash: p.tokens[0].token, game: 'match', packId: 'kids', stage: p.stage() }).ok)
  assert.equal(p.say(0).code, 'not-live')
  p.pass(500)
  assert.equal(p.tv.of('scene', 'frame').length, 0)
})

test('a world that breaks ends the game with the scores so far, and one that never ends does too', () => {
  const breaks = {
    step: { step() { throw new Error('oops') } },
    world: { world: state => { if (state.step === 'play') throw new Error('oops'); return null } },
    scene: { scene: () => ({ big: 'x'.repeat(40_000) }) },
    letters: { frame: () => ['x'] },
    'not a number': { frame: () => [NaN] },
    'no outcome': { over: () => undefined },
  }
  for (const [what, rules] of Object.entries(breaks)) {
    const problems = []
    const p = party({ rules, onProblem: (id, error) => problems.push([id, error.message]) })
    p.pass(200)
    assert.equal(p.state().status, 'results', what)
    assert.equal(p.state().lastResult.endReason, 'problem', what)
    assert.equal(problems.length, 1, what)
    assert.equal(p.say(0).code, 'not-live')
  }
  const p = party({ rules: { over: () => null }, start: true })
  const round = openRound(p.state(), 1)
  const steps = () => { for (let i = 0; i <= MAX_ROUND_STEPS; i++) round.step({}) }
  assert.throws(steps, /without ending/)
  assert.equal(round.tick * STEP_MS, 150_000)
})

test('a frame over 1 KiB: the scene goes instead and the game goes on, but in a builder\'s test it stops', async () => {
  const rules = { frame: (world, since) => [since, ...Array(600).fill(10)] }
  const p = party({ rules })
  p.pass(500)
  assert.equal(p.tv.of('frame').length, 0)
  const scenes = p.tv.of('scene')
  assert.ok(scenes.length >= 9)
  assert.equal(scenes.at(-1).data.f[0], scenes.at(-2).data.t, 'with what the frame would have said')
  assert.equal(p.state().status, 'playing')
  assert.throws(() => playLiveRound({ room: p.room }, () => null), /over 1024 bytes/)

  const just = party({ rules: { frame: () => Array(510).fill(1) } })
  just.pass(200)
  for (const { bytes } of just.tv.of('frame')) assert.ok(bytes <= MAX_FRAME_BYTES, `${bytes} bytes in all`)
})

test('the limit of a scene counts the whole message, the numbers in it too', () => {
  const scene = letters => openRound(party({ rules: { frame: () => Array(600).fill(10), scene: () => ({ more: 'x'.repeat(letters) }) } }).state(), 1).scene().json
  const most = 28_000 + MAX_SCENE_BYTES - scene(28_000).length
  assert.ok(most < MAX_SCENE_BYTES - 1_800, 'the numbers alone are 1.8 KB')
  assert.equal(scene(most).length, MAX_SCENE_BYTES)
  assert.throws(() => scene(most + 1), /may be 32768/)
})

test('in a builder\'s test a hand can press the button without a thumb on the pad', () => {
  const seen = []
  const step = (world, inputs, random) => { seen.push(inputs.p1); return dots.rules.step(world, inputs, random) }
  for (const thumb of [{ down: true }, { x: null, y: null, down: true }]) {
    seen.length = 0
    playLiveRound({ room: party({ rules: { step } }).room }, (id, tick) => (tick < 4 ? thumb : null))
    assert.deepEqual([seen[0].held, seen[0].button, seen[0].pressed, seen[0].x], [false, true, true, 0])
  }
})

test('the builder can send extra numbers and catches a single step with an oversized frame', () => {
  const seen = []
  const step = (world, inputs, random) => {
    seen.push(inputs.p1.more)
    return dots.rules.step(world, inputs, random)
  }
  const frame = (world, since) => since === 0 && world.step === 1 ? Array(600).fill(10) : []
  const p = party({ rules: { step, frame } })
  assert.throws(() => playLiveRound({ room: p.room }, () => ({ more: [0, 25] })), /after step 0 is over 1024 bytes/)
  assert.deepEqual(seen, [[0, 25]])
})

// --- A note for one phone ---

// Dots, where what each phone is told is set from outside.
const told = (says, more = {}) => party({ rules: { note: (world, id) => says[id] ?? null }, ...more })

test('a note goes to the phone it is for and nowhere else, and only when it changed', () => {
  const says = { p1: [2, 1] }
  const p = told(says, { players: 3 })
  const stage = p.stage()
  assert.deepEqual(p.notes(0), [{ r: stage, n: [2, 1] }], 'with the first view of the round')
  const order = p.phone(0).events.map(({ event }) => event)
  assert.ok(order.lastIndexOf('state') < order.indexOf('note'), 'the view of its stage is there first')
  p.pass(1_000)
  assert.equal(p.notes(0).length, 1)
  says.p2 = [3, 2]
  p.pass(300)
  says.p1 = null
  p.pass(300)
  assert.deepEqual(p.notes(0).at(-1), { r: stage, n: null })
  assert.deepEqual(p.notes(1), [{ r: stage, n: [3, 2] }])
  assert.deepEqual(p.notes(2), [], 'nothing to know, nothing sent')
  assert.equal(p.tv.of('note').length, 0)
})

test('at most 5 notes a second for a phone, and the last of them is the newest', () => {
  let n = 0
  const p = party({ rules: { note: world => [n = world.step] } })
  p.pass(2_000)
  const { length } = p.notes(0)
  assert.ok(length >= 9 && length <= 11, `${length} notes`)
  assert.ok(n - p.notes(0).at(-1).n[0] <= 7)
})

test('a phone that comes back gets its note again, also when there is none any more', () => {
  const says = { p1: [1] }
  const p = told(says)
  p.tokens[0].connection = p.openPhone(p.tokens[0].token)
  p.pass(300)
  assert.deepEqual(p.notes(0), [{ r: p.stage(), n: [1] }])
  p.phone(0).destroy()
  says.p1 = null
  p.pass(100)
  p.tokens[0].connection = p.openPhone(p.tokens[0].token)
  p.pass(300)
  assert.deepEqual(p.notes(0), [{ r: p.stage(), n: null }])
})

test('a phone that does not read gets only the newest note once it does', () => {
  const says = {}
  const p = told(says)
  p.phone(0).stuck = true
  p.phone(0).writableLength = 10
  for (const n of [1, 2, 3]) {
    says.p1 = [n]
    p.pass(300)
  }
  assert.deepEqual(p.notes(0), [])
  p.phone(0).read()
  p.pass(300)
  assert.deepEqual(p.notes(0).map(({ n }) => n), [[3]])
})

test('when the round ends there are no notes any more, and the next round starts with its own', () => {
  const p = party({ rules: { note: () => [7], world: state => { const w = dots.rules.world(state); return w && { ...w, left: 30 } } } })
  const first = p.stage()
  p.pass(1_500)
  assert.equal(p.state().status, 'results')
  p.pass(1_000)
  assert.deepEqual(p.notes(0), [{ r: first, n: [7] }])
  assert.ok(p.startGame().ok)
  p.jump(3_000)
  assert.deepEqual(p.notes(0), [{ r: first, n: [7] }, { r: p.stage(), n: [7] }])
})

test('a note that throws or is none is left out and written down once, the round goes on, and in a test it stops', () => {
  const wrong = {
    throws: () => { throw new Error('oops') },
    nothing: () => undefined, text: () => 'in', words: () => ['in'], half: () => [0.5], 'not a number': () => [NaN], empty: () => [],
    seven: () => [1, 2, 3, 4, 5, 6, 7], 'too much': () => [MAX_NOTE_NUMBER + 1], hole: () => Array(2), thing: () => ({ n: 1 }),
  }
  for (const [what, note] of Object.entries(wrong)) {
    const p = party({ rules: { note: (world, id) => (id === 'p1' ? note() : [5]) } })
    p.pass(1_000)
    assert.deepEqual(p.reports, ['liveNoteProblem:dots'], what)
    assert.deepEqual([p.notes(0), p.notes(1).map(({ n }) => n)], [[], [[5]]], what)
    assert.equal(p.state().status, 'playing', what)
    assert.ok(p.tv.of('frame').length >= 19, what)
    assert.throws(() => playLiveRound({ room: p.room }, () => null), what === 'throws' ? /oops/ : /a live note is/, what)
  }
  const most = party({ rules: { note: () => [MAX_NOTE_NUMBER, -MAX_NOTE_NUMBER, 0, 1, 2, 3] } })
  assert.deepEqual([most.notes(0).length, most.reports], [1, []])
})

test('a game without note() sends none', () => {
  const p = party({ rules: { note: undefined } })
  p.pass(500)
  assert.deepEqual([p.notes(0), p.reports], [[], []])
})

test('a phone whose stream breaks while it gets its note ends nothing for the others', () => {
  const p = told({ p1: [1], p2: [2] }, { start: false })
  p.phone(0).write = function write(chunk) {
    if (chunk.startsWith('event: note')) throw new Error('gone')
    return true
  }
  assert.ok(p.startGame().ok)
  p.jump(3_000)
  p.pass(300)
  assert.deepEqual(p.notes(1).map(({ n }) => n), [[2]])
  assert.equal(p.state().status, 'playing')
})

// --- What a round tells the room ---

// Dots, whose TV view has what the round told so far.
const telling = (tell, more = {}) => party({ ...more, rules: {
  tell,
  told: (state, { told, seats, now }) => ({ state: { ...state, heard: [...(state.heard ?? []), told], ok: seats.length > 0 && now > 0 } }),
  tv: state => ({ ...dots.rules.tv(state), heard: state.heard ?? [] }),
} })

test('what a round tells the room is heard once each time it changes, the TV has it with the frame of that step, and the round goes on', () => {
  const p = telling(world => (world.step < 10 ? null : world.step < 40 ? 1 : 2))
  const stage = p.stage()
  const heard = () => p.tv.of('state').at(-1).data.panel?.heard
  assert.deepEqual(heard(), [])
  p.pass(320)
  assert.deepEqual(heard(), [])
  const views = p.tv.of('state').length
  p.pass(300)
  assert.deepEqual(heard(), [1])
  assert.equal(p.tv.of('state').length, views + 1)
  assert.equal(p.tv.of('frame', 'state').findIndex(({ event, data }) => event === 'state' && data.panel?.heard?.length === 1),
    p.tv.of('frame', 'state').findIndex(({ event, data }) => event === 'frame' && data.t === 10) + 1)
  p.pass(1_500)
  assert.deepEqual([heard(), p.stage(), p.state().status], [[1, 2], stage, 'playing'])
  assert.equal(p.tv.of('scene').length, 1, 'no new round')
  assert.equal(p.state().game.state.ok, true)
})

test('the same thing in the next round is news again', () => {
  const start = args => { const { state } = dots.rules.start(args); return { state: { ...state, rounds: 2 } } }
  const over = world => (world.step >= 20 ? { points: {} } : null)
  const p = telling(() => 1, { module: { ...dots, rules: { ...dots.rules, start, over } } })
  p.pass(800)
  assert.deepEqual(p.state().game.state.heard, [1])
  p.jump(3_000)
  p.pass(300)
  assert.deepEqual(p.state().game.state.heard, [1, 1])
})

test('a round that tells anything but a whole number ends the game, and in a test it throws', () => {
  for (const tell of [() => 'words', () => 0.5, () => undefined, () => ({ n: 1 }), () => { throw new Error('oops') }]) {
    const p = telling(tell, { onProblem: () => {} })
    p.pass(300)
    assert.notEqual(p.state().status, 'playing', String(tell))
    assert.throws(() => playLiveRound({ room: telling(tell).room }, () => null), String(tell))
  }
  const t = telling(world => (world.step === 5 ? 1 : null))
  playLiveRound({ room: t.room }, () => null, { onStep(tick) { assert.deepEqual(t.state().game.state.heard, tick > 5 ? [1] : undefined) } })
})
