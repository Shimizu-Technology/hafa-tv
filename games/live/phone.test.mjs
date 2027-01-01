// The thumb's half of the live path, with a clock moved by hand, and then the pad in a real page.

import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from '../fixture-server.mjs'
import { SAMPLES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { until } from './tv-server.mjs'
import { createSlots } from './world.mjs'
import './phone.js'

const { FEELS, NORMAL, createFeel, createPad, createThumb, farFor, pushOf } = globalThis.HafaInput
const QUICK = 4

function hand({ answer = 10, sendGapMs } = {}) {
  let time = 0
  let timers = []
  const sent = []
  const h = {
    sent, answer, target: { connection: 'a', round: 1 },
    pass(ms) {
      for (const end = time + ms; ;) {
        const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) { time = end; return h.settle() }
        timers = timers.filter(timer => timer !== next)
        time = Math.max(time, next.at)
        next.run()
      }
    },
    waiting: () => timers.length,
    settle: async () => { for (let i = 0; i < 5; i++) await null },
    async passSlowly(ms) { for (let i = 0; i < ms; i += 5) await h.pass(5) },
  }
  const setTimer = (run, ms) => { const timer = { at: time + ms, run }; timers.push(timer); return timer }
  h.thumb = createThumb({
    now: () => time, sendGapMs, setTimer, clearTimer: timer => { timers = timers.filter(other => other !== timer) },
    aim: () => h.target,
    post: (body, more) => {
      const request = { at: time, ...body, ...more, open: true }
      sent.push(request)
      if (!h.released) assert.equal(sent.filter(({ open }) => open).length, 1, 'one request at a time')
      return new Promise(done => setTimer(() => {
        request.open = false
        done(h.reply ?? { ok: true, status: 200 })
      }, h.answer))
    },
  })
  return h
}

test('a moving thumb sends at most 20 a second by default, the newest only, with rising numbers', async () => {
  const h = hand()
  for (let i = 0; i < 200; i++) {
    h.thumb.steer(i / 200, 0)
    await h.passSlowly(5)
  }
  assert.ok(h.sent.length >= 18 && h.sent.length <= 21, `${h.sent.length} in a second`)
  for (let i = 1; i < h.sent.length; i++) {
    assert.ok(h.sent[i].at - h.sent[i - 1].at >= 50)
    assert.ok(h.sent[i].n > h.sent[i - 1].n && h.sent[i].x > h.sent[i - 1].x)
  }
  assert.ok(JSON.stringify({ ...h.sent[0], connection: 'f'.repeat(32), round: 99_999, n: 999_999, x: -100, y: -100, button: 9_999 }).length < 256)
})

test('a clear steering turn goes at once, and small changes keep the usual cadence', async () => {
  const h = hand()
  h.thumb.steer(0.8, 0.1)
  await h.pass(10)
  h.thumb.steer(0.7, 0.2)
  assert.equal(h.sent.length, 1)
  h.thumb.steer(-0.8, 0.1)
  assert.deepEqual(h.sent.map(({ at, x }) => [at, x]), [[0, 80], [10, -80]])
  await h.pass(10)
  h.thumb.steer(0.04, 0)
  assert.equal(h.sent.length, 2)
})

test('a thumb that turns round through the middle is sent as soon as it pushes the other way', async () => {
  const h = hand()
  h.thumb.steer(0.8, 0)
  await h.pass(12)
  for (const x of [0.3, 0, -0.15]) { h.thumb.steer(x, 0); await h.pass(4) }
  assert.equal(h.sent.length, 1)
  h.thumb.steer(-0.4, 0)
  assert.deepEqual([h.sent.length, h.sent.at(-1).x, h.sent.at(-1).at], [2, -40, 24])
})

test('between two rounds there is nobody to tell, and the first press and sample of the next one still go at once', async () => {
  const h = hand({ sendGapMs: 33 })
  h.thumb.more(() => [1])
  await h.pass(20)
  h.target = null
  await h.pass(50) // It looked, and found no round.
  const before = h.sent.length
  h.target = { connection: 'a', round: 2 }
  h.thumb.refresh()
  assert.deepEqual([h.sent.length, h.sent.at(-1).round, h.sent.at(-1).at], [before + 1, 2, 70])
  h.thumb.more(null)
  await h.pass(100)
  h.target = null
  h.thumb.steer(0.5, 0)
  await h.pass(60)
  h.target = { connection: 'a', round: 3 }
  h.thumb.press(true)
  assert.deepEqual([h.sent.at(-1).round, h.sent.at(-1).button, h.sent.at(-1).at], [3, 1, 230])
})

test('a camera whose round the server refuses asks less often, until there is a new round', async () => {
  const h = hand({ sendGapMs: 33 })
  h.reply = { ok: false, status: 409 }
  h.thumb.more(() => [1])
  await h.passSlowly(1_000)
  assert.ok(h.sent.length >= 4 && h.sent.length <= 6, `${h.sent.length}`)
  h.reply = null
  h.target = { connection: 'a', round: 2 }
  h.thumb.refresh()
  const before = h.sent.length
  await h.passSlowly(330)
  assert.ok(h.sent.length - before >= 8, `${h.sent.length - before}`)
})

test('a local press goes as soon as the line is free, with an overlapping press counted too', async () => {
  const h = hand()
  h.thumb.steer(0.5, 0)
  await h.pass(10)
  h.thumb.press(true)
  assert.deepEqual(h.sent.map(({ at, button }) => [at, button]), [[0, 0], [10, 1]])
  h.thumb.steer(0, 1)
  h.thumb.press(true, true)
  await h.pass(10)
  assert.deepEqual(h.sent.map(({ at, button }) => [at, button]), [[0, 0], [10, 1], [20, 3]])
  h.thumb.press(false)
  await h.passSlowly(100)
  assert.deepEqual([h.sent.at(-1).button, h.sent.at(-1).y], [4, 100])
})

test('an idle camera is sampled at send time, including when a press skips the cadence', async () => {
  const h = hand({ sendGapMs: 33 })
  let pictureAt = -8
  const read = () => [0, h.sent.length, clock - pictureAt]
  let clock = 0
  const wait = async ms => { clock += ms; await h.pass(ms) }
  h.thumb.more(read)
  assert.deepEqual(h.sent[0].more, [0, 0, 8])
  await wait(10)
  pictureAt = 7
  h.thumb.press(true)
  assert.deepEqual([h.sent[1].at, h.sent[1].button, h.sent[1].more], [10, 1, [0, 1, 3]])
  h.thumb.press(false)
  await wait(10)
  await wait(23)
  assert.deepEqual([h.sent[2].at, h.sent[2].button, h.sent[2].more], [43, 2, [0, 2, 36]])
  await wait(10)
  h.thumb.more(null)
  assert.equal(h.sent[3].more, undefined)
  await h.passSlowly(600)
  assert.equal(h.sent.length, 4)

  h.thumb.more(read)
  h.released = true
  h.thumb.release()
  assert.equal(h.sent.at(-1).more, undefined)
  await h.passSlowly(600)
  assert.equal(h.sent.length, 6)
})

test('a camera with no sample stays quiet but keeps looking for its next sample', async () => {
  const h = hand({ sendGapMs: 33 })
  let sample = null
  let reads = 0
  h.thumb.more(() => { reads += 1; return sample })
  await h.passSlowly(90)
  assert.equal(reads, 3)
  assert.equal(h.sent.length, 0)
  sample = [4]
  await h.pass(9)
  assert.deepEqual(h.sent[0].more, [4])
  sample = null
  await h.passSlowly(70)
  assert.equal(h.sent.length, 1)
  assert.equal(reads, 6)
  h.thumb.release()
  await h.passSlowly(100)
  assert.equal(reads, 6)
})

test('a far thumb stays within its relay allowance while tapping and steering, and never sends more', async () => {
  const h = hand({ sendGapMs: 33 })
  h.target = { connection: {}, round: 1 } // The relay object, in place of a local connection ID.
  h.thumb.more(() => assert.fail('a far thumb asked for extra numbers'))
  for (let i = 0; i < 200; i++) {
    h.thumb.steer(i / 200, 0)
    if (i % 16 === 0) h.thumb.press(true, true)
    if (i % 16 === 5) h.thumb.press(false)
    await h.passSlowly(5)
  }
  assert.ok(h.sent.length >= 19 && h.sent.length <= 21)
  assert.equal(h.sent.at(-1).button, 26)
  assert.ok(h.sent.every(request => !Object.hasOwn(request, 'more')))
})

test('a held thumb repeats every 200 ms, letting go is sent at once, and then it is quiet', async () => {
  const h = hand()
  h.thumb.steer(1, 0)
  await h.passSlowly(1_010)
  assert.deepEqual(h.sent.map(({ at }) => at), [0, 200, 400, 600, 800, 1000])
  await h.passSlowly(10)
  h.thumb.steer(0.5, 0.5)
  h.thumb.lift()
  await h.passSlowly(20)
  const last = h.sent.at(-1)
  assert.deepEqual([last.x, last.y], [null, null])
  assert.ok(last.at - 1_020 <= 10, `sent at ${last.at}`)
  const { length } = h.sent
  await h.passSlowly(2_000)
  assert.equal(h.sent.length, length)
})

test('after a slow or lost answer the newest goes next, and letting go is never lost', async () => {
  const h = hand({ answer: 400 })
  h.reply = { ok: false, status: 0 } // What the page's own 400 ms limit gives.
  h.thumb.steer(1, 0)
  await h.passSlowly(100)
  h.thumb.steer(0, 1)
  h.thumb.steer(-1, 0)
  await h.passSlowly(310)
  assert.deepEqual(h.sent.map(({ x }) => x), [100, -100])
  h.thumb.lift()
  await h.passSlowly(1_000)
  assert.deepEqual(h.sent.at(-1).x, null)
  assert.ok(h.sent.length >= 4, 'it tries again until an answer comes')
  h.reply = { ok: true, status: 200 }
  await h.passSlowly(1_000)
  const { length } = h.sent
  await h.passSlowly(1_000)
  assert.equal(h.sent.length, length)
})

test('quick presses are counted, and a new round or tab starts the count again without a press', async () => {
  const h = hand()
  h.thumb.press(true)
  h.thumb.press(false)
  h.thumb.press(true)
  h.thumb.press(false)
  await h.passSlowly(100)
  assert.equal(h.sent.at(-1).button, 4)

  h.thumb.press(true)
  h.thumb.steer(0, 1)
  await h.passSlowly(100)
  assert.equal(h.sent.at(-1).button, 5)
  h.target = { connection: 'a', round: 2 }
  h.thumb.refresh()
  await h.passSlowly(60)
  assert.deepEqual([h.sent.at(-1).round, h.sent.at(-1).button, h.sent.at(-1).y], [2, 0, 100])
  h.thumb.press(false)
  h.thumb.press(true)
  await h.passSlowly(100)
  assert.equal(h.sent.at(-1).button, 1)

  h.target = null // Reconnecting: nothing is sent, and the thumb steers on after it.
  const { length } = h.sent
  await h.passSlowly(1_000)
  assert.equal(h.sent.length, length)
  h.target = { connection: 'b', round: 2 }
  await h.passSlowly(250)
  assert.deepEqual([h.sent.at(-1).connection, h.sent.at(-1).button, h.sent.at(-1).y], ['b', 0, 100])
})

test('nothing goes on after the round: no timer is left, and an idle phone says nothing about a new stage', async () => {
  const h = hand()
  h.thumb.steer(1, 0)
  h.thumb.press(true)
  await h.passSlowly(100)
  h.target = null // The results are up. Then the panel goes, with the thumb still down.
  h.thumb.press(false)
  h.thumb.lift()
  await h.passSlowly(500)
  assert.equal(h.waiting(), 0, 'a timer runs on')

  const idle = hand()
  for (let round = 2; round < 7; round++) {
    idle.target = { connection: 'a', round }
    idle.thumb.refresh()
    await idle.passSlowly(300)
  }
  assert.equal(idle.sent.length, 0)
})

test('fire leaves at once once the previous request is done', async () => {
  const h = hand()
  h.thumb.steer(-0.8, 0.2)
  await h.pass(10)
  h.thumb.fire()
  assert.deepEqual(h.sent.map(({ at, x, y, button }) => [at, x, y, button]), [[0, -80, 20, 0], [10, -80, 20, 2]])
})

test('fire: where the thumb was goes out with it, also when it is somewhere else by the time it is sent', async () => {
  const h = hand({ answer: 120 })
  const shots = () => h.sent.filter(({ button }, i) => button > (h.sent[i - 1]?.button ?? 0)).map(({ x, y, button }) => [x, y, button])
  h.thumb.steer(-0.5, 0)
  await h.passSlowly(10)
  h.thumb.steer(-0.8, 0.2)
  h.thumb.fire() // The first request is still on its way,
  h.thumb.steer(0.1, 0) // and a new pull has begun.
  h.thumb.steer(0.6, 0)
  await h.passSlowly(400)
  assert.deepEqual(shots(), [[-80, 20, 2]])
  assert.deepEqual([h.sent.at(-1).x, h.sent.at(-1).button], [60, 2], 'then the new pull')
  const [shot, next] = h.sent.slice(h.sent.findIndex(({ button }) => button === 2))
  assert.ok(next.at - (shot.at + 120) >= 34, `the world had a step to see it: ${next.at - shot.at}`)

  // Two of them, and the first gets lost: each arrives with its own place, once, in order.
  h.reply = { ok: false, status: 0 }
  h.thumb.fire()
  h.thumb.steer(0, 1)
  h.thumb.fire()
  h.thumb.lift()
  await h.passSlowly(300)
  h.reply = { ok: true, status: 200 }
  await h.passSlowly(1_500)
  assert.deepEqual(shots().slice(1), [[60, 0, 4], [0, 100, 6]])
  assert.deepEqual([h.sent.at(-1).x, h.sent.at(-1).button], [null, 6])
  assert.equal(h.waiting(), 0)

  // What wasn't said by the end of the round is nothing in the next one.
  h.reply = { ok: false, status: 0 }
  h.thumb.steer(1, 0)
  h.thumb.fire()
  await h.passSlowly(100)
  h.reply = { ok: true, status: 200 }
  h.target = { connection: 'a', round: 2 }
  h.thumb.refresh()
  await h.passSlowly(600)
  assert.deepEqual([h.sent.at(-1).round, h.sent.at(-1).button], [2, 0])
  h.target = null
  h.thumb.fire()
  h.thumb.lift()
  await h.passSlowly(500)
  assert.equal(h.waiting(), 0)
})

test('an input the server refuses is not sent again', async () => {
  const h = hand()
  h.reply = { ok: false, status: 409 }
  h.thumb.lift()
  h.thumb.press(true)
  h.thumb.press(false)
  await h.passSlowly(100)
  const { length } = h.sent
  assert.ok(length > 0)
  await h.passSlowly(2_000)
  assert.equal(h.sent.length, length)
})

test('a page that closes right after `fire`: the game sees the place it was let go at, or no press at all', async () => {
  // What the world sees of each press, when a step comes right after the requests with these numbers.
  const presses = (sent, lost = []) => {
    const slots = createSlots()
    const seen = []
    for (const { n, x, y, button } of sent) {
      if (!lost.includes(n)) slots.put('a', 'a', { n, x, y, button }, 0)
      const { a } = slots.read([{ id: 'a', away: false }], 0)
      if (a.pressed) seen.push([a.held, Math.round(a.x * 100)])
    }
    return seen
  }
  // Still waiting behind the steering that is on its way.
  const waits = hand({ answer: 300 })
  waits.thumb.steer(-0.5, 0)
  await waits.passSlowly(10)
  waits.thumb.steer(-0.8, 0)
  waits.thumb.fire()
  waits.released = true
  waits.thumb.release()
  assert.deepEqual(presses(waits.sent), [])
  // On its way: it counts when it gets there, and is nothing when it doesn't.
  const goes = hand({ answer: 300 })
  goes.thumb.steer(-0.5, 0)
  await goes.passSlowly(400)
  goes.thumb.steer(-0.8, 0)
  goes.thumb.fire()
  await goes.passSlowly(300)
  goes.released = true
  goes.thumb.release()
  const shot = goes.sent.find(({ button }) => button === 2)
  assert.deepEqual(presses(goes.sent), [[true, -80]])
  assert.deepEqual(presses(goes.sent, [shot.n]), [])
  // Back again: the next one counts.
  goes.thumb.steer(-0.3, 0)
  goes.thumb.fire()
  await goes.passSlowly(1_000)
  assert.deepEqual(presses(goes.sent), [[true, -80], [true, -30]])
})

test('a shot without a thumb that was on its way when everything was let go: the next shot counts', async () => {
  const h = hand({ answer: 100 })
  h.released = true
  const slots = createSlots()
  const step = () => { // Every request reaches the server at once; only its answer is slow.
    for (; heard < h.sent.length; heard++) slots.put('me', 'a', h.sent[heard], 0)
    return slots.read([{ id: 'me' }], 0).me.pressed
  }
  let heard = 0
  h.thumb.fire()
  assert.equal(step(), true)
  h.thumb.release()
  step()
  await h.pass(300)
  h.thumb.fire()
  assert.equal(step(), true)
})

test('letting go of everything is one request, at once, even while another is running, and the page may close', async () => {
  const h = hand({ answer: 300 })
  h.reply = { ok: false, status: 0 }
  h.thumb.steer(1, 0)
  h.thumb.press(true)
  await h.passSlowly(100)
  assert.equal(h.sent.length, 1, 'the first is still running')
  h.released = true
  h.thumb.release()
  h.thumb.release()
  const [first, last, ...more] = h.sent
  assert.deepEqual([last.at, last.x, last.y, last.button, last.keepalive, more.length], [100, null, null, 2, true, 0])
  assert.ok(last.n > first.n && !first.keepalive)

  await h.passSlowly(250) // The first one got lost. That's old news.
  h.reply = { ok: true, status: 200 }
  await h.passSlowly(1_000)
  assert.equal(h.sent.length, 2)
  assert.equal(h.waiting(), 0)

  h.thumb.press(true) // The phone is back in a hand.
  await h.passSlowly(100)
  assert.equal(h.sent.at(-1).button, 3)
})

test('letting go of everything also sends what was waiting its turn, and tries again when it gets lost', async () => {
  const h = hand({ answer: 300 })
  h.thumb.steer(1, 0)
  await h.passSlowly(50)
  h.thumb.lift()
  assert.equal(h.sent.length, 1)
  h.released = true
  h.thumb.release()
  assert.deepEqual([h.sent.length, h.sent.at(-1).at, h.sent.at(-1).x], [2, 50, null])

  h.reply = { ok: false, status: 0 }
  h.thumb.steer(0, 1) // Back already. It waits for the one that is running.
  assert.equal(h.sent.length, 2)
  h.thumb.release()
  await h.passSlowly(700)
  h.reply = { ok: true, status: 200 }
  await h.passSlowly(1_000)
  assert.ok(h.sent.length >= 4)
  assert.ok(h.sent.slice(1).every(({ x, keepalive }) => x === null && keepalive))
  assert.equal(h.waiting(), 0)
})

test('a button held over a new round or a reconnect, and then a lock: the next press counts', async () => {
  for (const target of [{ connection: 'a', round: 2 }, { connection: 'b', round: 1 }]) {
    const h = hand()
    h.thumb.press(true)
    await h.passSlowly(100)
    h.target = target
    h.thumb.refresh()
    h.thumb.release()
    await h.passSlowly(100)
    h.thumb.press(true)
    await h.passSlowly(100)
    assert.deepEqual([h.sent.at(-1).round, h.sent.at(-1).connection, h.sent.at(-1).button], [target.round, target.connection, 1])
  }
})

// Just enough of a page for the pad, without a browser.
function fakePage(t) {
  const node = () => Object.assign(new EventTarget(), {
    classes: new Set(), style: { setProperty() {} }, append() {}, remove() {}, setAttribute() {}, setPointerCapture() {}, contains: () => false,
    classList: { add() {}, remove(name) { this.toggle(name, false) }, toggle(name, on) { this.on = { ...this.on, [name]: on } }, on: {} },
    getBoundingClientRect() { return { left: 0, top: 0, width: this.width ?? 300, height: 300 } },
  })
  globalThis.window = new EventTarget()
  globalThis.document = Object.assign(new EventTarget(), { hidden: false, createElement: node })
  t.after(() => { delete globalThis.window; delete globalThis.document })
  const fire = (to, type, more = {}) => to.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 100, ...more }))
  return { node, fire }
}

for (const [what, tell] of [
  ['a phone that locks', fire => { document.hidden = true; fire(document, 'visibilitychange') }],
  ['a call', fire => fire(window, 'blur')],
  ['a page that closes', fire => fire(window, 'pagehide')],
]) test(`${what} lets go of the pad and of the button in one request, even when the page hears nothing else`, async t => {
  const { node, fire } = fakePage(t)
  const [surface, button] = [node(), node()]
  const sent = []
  const input = globalThis.HafaInput.createInput({
    now: () => performance.now(), aim: () => ({ connection: 'a', round: 1 }), post: async body => { sent.push(body); return { ok: true, status: 200 } },
  })
  t.after(() => input.stop())
  input.pad(surface, { button })
  fire(surface, 'pointerdown')
  fire(surface, 'pointermove', { clientX: 200 })
  fire(button, 'pointerdown', { pointerId: 2, isPrimary: false })
  await delay(120)
  assert.deepEqual([sent.at(-1).x, sent.at(-1).button], [100, 1])
  const { length } = sent
  tell(fire)
  assert.deepEqual([sent.at(-1).x, sent.at(-1).button, button.classList.on['is-down'], surface.classList.on['is-held']], [null, 2, false, false])
  fire(button, 'pointerup', { pointerId: 2 })
  fire(surface, 'pointermove', { clientX: 50 })
  fire(surface, 'pointerup')
  await delay(500)
  assert.equal(sent.length, length + 1)
})

test('at rest the ring stands in the middle of what is left under the words, and moves when they grow', t => {
  const { node } = fakePage(t)
  const drawn = []
  const { createElement } = document
  document.createElement = (...args) => { const made = createElement(...args); drawn.push(made); return made }
  const [surface, words] = [node(), node()]
  let bottom = 100
  words.getBoundingClientRect = () => ({ left: 0, top: 0, bottom })
  const input = globalThis.HafaInput.createInput({ now: () => 0, aim: () => ({ connection: 'a', round: 1 }), post: async () => ({ ok: true, status: 200 }) })
  t.after(() => input.stop())
  const { rest } = input.pad(surface, { below: words })
  const places = () => [...new Set(drawn.map(({ style }) => style.transform).filter(Boolean))]
  assert.deepEqual(places(), ['translate(150.0px, 200.0px)'])
  bottom = 160
  rest()
  assert.deepEqual(places(), ['translate(150.0px, 230.0px)'])
})

test('a slide pad that has no size yet sends nothing wrong', async t => {
  const { node, fire } = fakePage(t)
  const surface = Object.assign(node(), { width: 0 })
  const steered = []
  const input = globalThis.HafaInput.createInput({
    now: () => performance.now(), aim: () => ({ connection: 'a', round: 1 }), post: async body => { steered.push(body); return { ok: true, status: 200 } },
  })
  t.after(() => input.stop())
  input.pad(surface, { slide: true })
  fire(surface, 'pointerdown', { clientX: 0 })
  await delay(80)
  assert.ok(steered.every(({ x }) => x === null || Number.isInteger(x)), JSON.stringify(steered))
})

test('every step is as fast as the others at the end of its way, a calmer one goes farther, and Quick is what it was', () => {
  for (const [i, feel] of FEELS.entries()) {
    assert.equal(pushOf(feel.still - 0.1, feel), 0)
    assert.ok(Math.abs(pushOf(feel.full, feel) - 0.7) < 1e-9 && pushOf(feel.most, feel) === 1 && pushOf(500, feel) === 1)
    for (let far = 1; far <= 120; far++) {
      assert.ok(pushOf(far, feel) >= pushOf(far - 1, feel))
      if (i > 0 && far >= 8) assert.ok(pushOf(far, feel) >= pushOf(far, FEELS[i - 1]), `${feel.name} at ${far}`)
    }
    for (const push of [0.2, 0.7, 0.85, 1]) assert.ok(Math.abs(pushOf(farFor(push, feel), feel) - push) < 1e-9)
    assert.ok(0.8 / feel.wide <= 0.92, `${feel.name}: the whole beach of Coconut Catch, without the edge of the phone`)
  }
  for (let far = 8; far <= 60; far++) assert.ok(Math.abs(pushOf(far, FEELS[QUICK]) - far / 60) < 1e-9)
  assert.equal(FEELS[NORMAL].name, 'Normal')
})

test('a phone keeps one step for steering and one for sliding, and storage that is missing or broken is Normal', () => {
  const kept = new Map()
  const storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) }
  createFeel(storage).choose('steer', 0)
  assert.deepEqual([createFeel(storage).of('steer').name, createFeel(storage).of('slide').name], ['Calm', 'Normal'])
  createFeel(storage).choose('steer', 9)
  assert.equal(createFeel(storage).of('steer').name, 'Calm')
  for (const wrong of ['', '3', 'calm', 'null', '{"a":1}']) {
    assert.equal(createFeel({ getItem: () => wrong }).of('steer').name, 'Normal')
  }
  const refuses = () => { throw new Error('no') }
  for (const broken of [null, undefined, {}, { getItem: refuses, setItem: refuses }]) {
    const feel = createFeel(broken)
    assert.deepEqual([feel.step('steer'), feel.step('slide')], [NORMAL, NORMAL])
    feel.choose('steer', 1)
    assert.equal(feel.of('steer').name, 'Gentle')
  }
})

test('full speed is there in every step: anywhere on a small phone, on its side, near an edge, and the same on both sides', t => {
  const { node, fire } = fakePage(t)
  for (const [width, height] of [[320, 568], [568, 320]]) {
    Object.assign(window, { innerWidth: width, innerHeight: height })
    for (let step = 0; step < FEELS.length; step++) {
      const feel = createFeel()
      feel.choose('steer', step)
      let at = null
      const surface = node()
      const stop = createPad(surface, { steer: (x, y) => { at = [x, y] }, lift() {}, press() {}, release() {} }, { feel })
      const push = (from, to) => {
        fire(surface, 'pointerdown', { clientX: from[0], clientY: from[1] })
        for (let part = 1; part <= 4; part++) {
          fire(surface, 'pointermove', { clientX: from[0] + (to[0] - from[0]) * part / 4, clientY: from[1] + (to[1] - from[1]) * part / 4 })
        }
        fire(surface, 'pointerup')
        return at
      }
      for (const near of [30, 60, 100]) { // This far from an edge, and then 12 points short of it.
        const right = push([width - near, height / 2], [width - 12, height / 2])
        const left = push([near, height / 2], [12, height / 2])
        const below = push([width / 2, height - near], [width / 2, height - 12])
        assert.ok(right[0] >= 0.7 && below[1] >= 0.7, `${FEELS[step].name}, ${near} from the edge: ${right} ${below}`)
        assert.ok(Math.abs(right[0] + left[0]) < 1e-9)
      }
      stop()
    }
  }
})

test('a step chosen with the thumb down counts from its next move', t => {
  const { node, fire } = fakePage(t)
  const feel = createFeel()
  let at = null
  const surface = node()
  const stop = createPad(surface, { steer: x => { at = x }, lift() {}, press() {}, release() {} }, { feel })
  t.after(stop)
  fire(surface, 'pointerdown')
  fire(surface, 'pointermove', { clientX: 140 })
  const normal = at
  feel.choose('steer', QUICK)
  fire(surface, 'pointermove', { clientX: 140 })
  assert.ok(normal < 0.4 && Math.abs(at - 40 / 60) < 1e-9, `${normal} ${at}`)
})

test('the pad in a real page: a clear centre, a second finger, a turned phone, a lost touch end, a call', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/` })
  await page.until('window.HafaInput')
  const state = await page.run(`(async () => {
    const sent = []
    const frame = () => new Promise(done => setTimeout(done, 70))
    document.body.innerHTML = '<div id="pad" style="position:fixed;left:0;right:0;bottom:0;height:400px"></div><button id="b" style="position:fixed;top:0;height:60px">Dash</button>'
    const pad = document.getElementById('pad')
    const b = document.getElementById('b')
    const aim = () => ({ connection: 'a', round: 1 })
    const post = async body => { sent.push(body); return { ok: true, status: 200 } }
    let buzzes = 0
    const feel = HafaInput.createFeel()
    feel.choose('steer', 4) // Quick: the numbers below are its.
    feel.choose('slide', 4)
    const input = HafaInput.createInput({ now: () => performance.now(), aim, post, feel, buzz: () => { buzzes += 1 } })
    input.pad(pad, { button: b })
    const fire = (to, type, id, x, y, more) => to.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y, bubbles: true, cancelable: true, ...more }))
    const last = async () => { await frame(); await frame(); const { x, y, button } = sent.at(-1); return [x, y, button] }
    const out = {}

    fire(pad, 'pointerdown', 1, 60, 700)
    out.landed = await last()
    out.heldAtOnce = pad.classList.contains('is-held')
    fire(pad, 'pointermove', 1, 120, 700)
    out.right = await last()
    fire(pad, 'pointermove', 1, 320, 700)
    fire(pad, 'pointermove', 1, 290, 700)
    out.turnedBack = await last() // The centre came along: 30 px back from full right is half.
    fire(pad, 'pointerdown', 2, 300, 600)
    fire(pad, 'pointermove', 2, 300, 540)
    fire(pad, 'pointermove', 1, 291, 690)
    out.second = await last()
    fire(pad, 'pointerup', 2, 300, 540)
    fire(pad, 'pointermove', 1, 200, 700)
    out.firstAgain = await last()
    fire(pad, 'pointerup', 1, 200, 700)
    out.up = await last()

    fire(pad, 'pointerdown', 1, 200, 600)
    fire(pad, 'pointermove', 1, 260, 600)
    window.dispatchEvent(new Event('orientationchange'))
    out.turned = await last()
    fire(pad, 'pointermove', 1, 100, 700)
    fire(pad, 'pointermove', 1, 100, 760)
    out.afterTurn = await last()

    const lost = { isPrimary: true } // The end of the touch before never came, and this one has a new number.
    fire(pad, 'pointerdown', 7, 200, 600, lost)
    fire(pad, 'pointermove', 7, 140, 600, lost)
    fire(pad, 'pointercancel', 7, 140, 600, lost)
    out.cancelled = await last()

    fire(pad, 'pointerdown', 1, 200, 600)
    fire(pad, 'pointermove', 1, 140, 600)
    fire(b, 'pointerdown', 2, 10, 10)
    out.both = await last()
    window.dispatchEvent(new Event('blur')) // A call.
    out.call = await last()

    const touch = new Event('touchstart', { bubbles: true, cancelable: true })
    pad.dispatchEvent(touch)
    out.noScroll = touch.defaultPrevented && getComputedStyle(pad).touchAction === 'none' && getComputedStyle(pad).userSelect === 'none'
    fire(pad, 'pointerdown', 1, 200, 600)
    fire(pad, 'pointermove', 1, 140, 600)
    input.stop()
    out.stopped = await last()
    out.clean = pad.children.length
    out.buzzed = buzzes > 3

    input.pad(pad, { slide: true })
    fire(pad, 'pointerdown', 1, 380, 700)
    out.slideRight = await last()
    fire(pad, 'pointermove', 1, 195, 500)
    out.slideMiddle = await last()
    return out
  })()`)
  assert.deepEqual(state, {
    landed: [0, 0, 0], heldAtOnce: true, right: [100, 0, 0], turnedBack: [50, 0, 0],
    second: [0, -100, 0], firstAgain: [-100, 0, 0], up: [null, null, 0],
    turned: [null, null, 0], afterTurn: [0, 100, 0], cancelled: [null, null, 0],
    both: [-100, 0, 1], call: [null, null, 2], noScroll: true, stopped: [null, null, 2], clean: 0, buzzed: true,
    slideRight: [100, 0, 2], slideMiddle: [0, 0, 2],
  })
})

test('the real phone page: a thumb on Dots steers, an answer that hangs is given up after 400 ms, and Skip lets go', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await page.until(`!document.getElementById('more-btn').hidden`)
  const { players: [{ tokenHash }], stageNumber } = server.getRoom().getState()
  assert.ok(server.hub.dispatch({ type: 'set-up', game: 'dots', key: 'length', value: 'long' }).ok) // Longer than any computer needs.
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game: 'dots', stage: stageNumber }).ok)
  await page.until(`document.querySelector('.dots-pad')`)
  await until(() => server.getRoom().getState().game.state.step === 'play', 'the round')

  const heard = []
  const { input } = server.hub
  server.hub.input = (...args) => { const reply = input(...args); heard.push({ ...args[2], ok: reply.ok }); return reply }
  const touch = (type, ...at) => page.send('Input.dispatchTouchEvent', { type, touchPoints: at })
  await touch('touchStart', { x: 195, y: 500 })
  await touch('touchMove', { x: 270, y: 500 })
  await until(() => heard.some(({ ok, x }) => ok && x === 100), 'the thumb')
  assert.equal(await page.run('scrollY'), 0)

  await page.run(`(() => {
    const real = fetch
    window.hung = []
    window.fetch = (url, options) => (url !== '/api/input' ? real(url, options) : new Promise((_, stop) => {
      const began = performance.now()
      options.signal.addEventListener('abort', () => { hung.push(performance.now() - began); stop(new Error('gave up')) })
    }))
    window.back = () => { window.fetch = real }
  })()`)
  await page.until('hung.length >= 2', 'giving up, and trying again')
  assert.ok((await page.run('hung')).every(ms => ms > 380))

  await page.run('back()')
  await touch('touchMove', { x: 120, y: 500 })
  await until(() => heard.at(-1).ok && heard.at(-1).x === -100, 'the thumb again')

  assert.deepEqual(await page.run(`(() => {
    const real = fetch
    const sent = []
    window.fetch = (url, options) => { sent.push([JSON.parse(options.body).x, options.keepalive]); return real(url, options) }
    window.dispatchEvent(new Event('pagehide'))
    window.fetch = real
    return sent // Nothing was waited for: a page that closes has no later.
  })()`), [[null, true]])
  await until(() => heard.at(-1).ok && heard.at(-1).x === null, 'letting go')
  for (let i = 0; i < 5; i++) { // Every round, to the results.
    assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber }).ok)
  }
  assert.equal(server.getRoom().getState().status, 'results')
  await page.until(`!document.querySelector('.dots-pad')`)
  await delay(300)
  const { length } = heard
  await delay(700)
  assert.equal(heard.length, length, 'nothing more after the panel went')
})

test('the real phone page, with real touches: every finger on the button is a press, and the steering thumb has nothing to do with it', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await page.until(`!document.getElementById('more-btn').hidden`)
  const { players: [{ tokenHash }], stageNumber } = server.getRoom().getState()
  assert.ok(server.hub.dispatch({ type: 'set-up', game: 'dots', key: 'length', value: 'long' }).ok)
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game: 'dots', stage: stageNumber }).ok)
  await page.until(`document.querySelector('.dots-pad')`)
  await until(() => server.getRoom().getState().game.state.step === 'play', 'the round')

  // What a game would see, from what really arrives: a world's steps go on beside it.
  const slots = createSlots()
  let [n, steps] = [0, []]
  const { input } = server.hub
  server.hub.input = (...args) => { slots.put('me', 'a', { ...args[2], n: ++n }, performance.now()); return input(...args) }
  const world = setInterval(() => steps.push(slots.read([{ id: 'me', away: false }], performance.now()).me), 1000 / 30)
  t.after(() => clearInterval(world))
  const count = () => steps.filter(({ pressed }) => pressed).length
  const start = async () => { await delay(250); steps = [] }

  const on = await page.run(`(() => { const { left, top, width, height } = document.querySelector('.dots-splash').getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2, wide: width / 4 } })()`)
  const [left, right] = [{ id: 1, x: on.x - on.wide, y: on.y }, { id: 2, x: on.x + on.wide, y: on.y }]
  const steering = { id: 3, x: 195, y: 400 }
  const touch = (type, ...touchPoints) => page.send('Input.dispatchTouchEvent', { type, touchPoints })
  const isDown = () => page.run(`document.querySelector('.dots-splash').classList.contains('is-down')`)

  // Two thumbs in turn. The next one is down 40 ms before the last one leaves.
  await start()
  for (let i = 0; i < 12; i++) {
    const [now, last] = i % 2 ? [right, left] : [left, right]
    await touch('touchStart', ...(i === 0 ? [now] : [last, now]))
    await delay(40)
    if (i > 0) await touch('touchEnd', last) // The one that leaves.
    await delay(80)
  }
  await touch('touchEnd')
  await delay(300)
  assert.equal(count(), 12, 'two thumbs in turn')
  assert.deepEqual([steps.at(-1).button, await isDown()], [false, false])

  // One finger rests on it, and another one taps.
  await start()
  await touch('touchStart', left)
  for (let i = 0; i < 6; i++) {
    await delay(70)
    await touch('touchStart', left, right)
    await delay(50)
    await touch('touchEnd', right)
  }
  await delay(150)
  assert.equal(count(), 7, 'a resting finger and six taps')
  assert.deepEqual([steps.at(-1).button, await isDown()], [true, true], 'the resting one still holds it')
  await touch('touchEnd')
  await delay(150)
  assert.deepEqual([steps.at(-1).button, await isDown()], [false, false])

  // The steering thumb and the button: either may come and go while the other one stays.
  await start()
  await touch('touchStart', steering)
  await touch('touchMove', { ...steering, x: 285 })
  await touch('touchStart', { ...steering, x: 285 }, left)
  await delay(150)
  assert.deepEqual([steps.at(-1).x, steps.at(-1).button], [1, true])
  await touch('touchEnd', left)
  await delay(150)
  assert.deepEqual([steps.at(-1).x, steps.at(-1).button], [1, false])
  await touch('touchStart', { ...steering, x: 285 }, right)
  await touch('touchEnd', { ...steering, x: 285 })
  await delay(150)
  assert.deepEqual([steps.at(-1).held, steps.at(-1).button], [false, true])
  assert.equal(count(), 2)

  // The phone is turned with a finger on the button: it holds on until that finger leaves, and that's no new press.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true })
  await delay(300)
  const heldWhenTurned = steps.at(-1).button
  await touch('touchEnd')
  await delay(200)
  assert.deepEqual([heldWhenTurned, steps.at(-1).button, count()], [true, false, 2])
})

test('the real phone page: everybody sets their own thumb on the first screen of a live game and during it, and the server never hears of it', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null, howToMs: 600_000 })
  t.after(() => server.close())
  const page = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await page.until(`!document.getElementById('more-btn').hidden`)
  assert.ok(server.hub.dispatch({ type: 'set-up', game: 'dots', key: 'length', value: 'long' }).ok)
  assert.ok(server.hub.dispatch({ type: 'choose', game: 'dots' }).ok)
  assert.ok(server.hub.dispatch({ type: 'operator-start', game: 'dots', stage: server.getRoom().getState().stageNumber }).ok)
  await page.until(`document.querySelector('.dots-pad') || document.querySelector('.more-btn')`)
  await page.run(`(() => {
    const real = fetch
    window.sent = []
    window.fetch = (url, options) => { sent.push(url + ' ' + (options?.body ?? '')); return real(url, options) }
  })()`)

  const touch = (type, ...at) => page.send('Input.dispatchTouchEvent', { type, touchPoints: at })
  const middle = selector => page.run(`(() => {
    const box = document.querySelector('${selector}').getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, inside: box.top >= 0 && box.bottom <= innerHeight, high: box.height }
  })()`)
  const tap = async selector => {
    const { x, y, inside, high } = await middle(selector)
    assert.ok(inside && high >= 48, `${selector} is on the screen and big enough`)
    await touch('touchStart', { x, y })
    await touch('touchEnd')
  }
  const word = () => page.run(`document.querySelector('.thumb-stop[aria-checked="true"]').textContent`)

  await tap('.more-btn')
  await tap('.menu-item:nth-of-type(3)') // Your thumb, after Another game and Pause
  await page.until(`document.querySelector('.thumb-field')`)
  assert.equal(await word(), 'Normal')
  const field = await middle('.thumb-field')
  const before = await page.run(`document.querySelector('.thumb-me').style.transform`)
  await touch('touchStart', field)
  await touch('touchMove', { ...field, x: field.x + 70 })
  await page.until(`document.querySelector('.thumb-me').style.transform !== ${JSON.stringify(before)}`)
  await touch('touchEnd')
  const calm = await middle('.thumb-stop:nth-child(1)')
  await touch('touchStart', await middle('.thumb-stop:nth-child(4)'))
  assert.equal(await word(), 'Lively')
  await touch('touchMove', calm) // One finger along all of them.
  await touch('touchEnd')
  assert.equal(await word(), 'Calm')
  await tap('.thumb-card .btn')
  await page.until(`!document.querySelector('.thumb-card')`)
  assert.deepEqual(await page.run('sent.filter(one => !one.startsWith("/api/here"))'), [])
  assert.deepEqual(await page.run('localStorage.getItem("hafa-thumb-steer")'), 'Calm')

  // The same phone in the round, after its page was loaded again.
  server.hub.dispatch({ type: 'operator-continue', game: 'dots' }) // It may have gone on by itself.
  await page.send('Page.reload')
  await page.until(`document.querySelector('.dots-pad')`)
  await until(() => server.getRoom().getState().game.state.step === 'play', 'the round')
  const heard = []
  const { input } = server.hub
  server.hub.input = (...args) => { heard.push(args[2]); return input(...args) }
  const steer = async () => {
    heard.length = 0
    await touch('touchStart', { x: 160, y: 400 })
    await touch('touchMove', { x: 202, y: 400 })
    await until(() => heard.some(({ x }) => x > 0), 'the thumb')
    await touch('touchEnd')
    await until(() => heard.at(-1).x === null, 'letting go')
    return Math.max(...heard.map(({ x }) => x))
  }
  const slow = await steer()
  await tap('.more-btn')
  await tap('.menu-item:nth-of-type(3)') // Your thumb, after Another game and Pause
  await page.until(`document.querySelector('.thumb-card')`)
  assert.equal(await word(), 'Calm')
  await tap('.thumb-stop:nth-child(5)')
  await tap('.thumb-card .btn')
  await page.until(`!document.querySelector('.thumb-card')`)
  assert.deepEqual([slow, await steer()], [23, 70])
  assert.ok(heard.every(body => Object.keys(body).every(key => ['connection', 'round', 'n', 'x', 'y', 'button'].includes(key))))

  // When the game is over there's nothing left to set.
  await tap('.more-btn')
  await tap('.menu-item:nth-of-type(3)')
  await page.until(`document.querySelector('.thumb-card')`)
  assert.ok(server.hub.dispatch({ type: 'remote-key', key: 'end-game' }).ok)
  await page.until(`!document.querySelector('.thumb-card')`)
})
