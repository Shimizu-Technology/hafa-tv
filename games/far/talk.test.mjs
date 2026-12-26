// A guest's line to the house, with a made-up socket and clock.

import assert from 'node:assert/strict'
import test from 'node:test'
import { createTalk } from './page/talk.js'
import './page/slow.js'

function table({ storage = new Map(), link = 'link-one' } = {}) {
  let time = 0
  const timers = new Set()
  const add = (run, ms, again) => {
    const timer = { run, at: time + ms, again: again ? ms : null }
    timers.add(timer)
    return () => timers.delete(timer)
  }
  const lines = [] // Every socket there has been.
  const heard = []
  const how = []
  const talk = createTalk({
    link, now: () => time, every: (run, ms) => add(run, ms, true), later: (run, ms) => add(run, ms, false),
    storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    hear: message => heard.push(message), line: next => how.push(next),
    open() {
      const socket = { readyState: 0, bufferedAmount: 0, sent: [], send: text => socket.sent.push(JSON.parse(text)), close() { socket.readyState = 3 } }
      lines.push(socket)
      return socket
    },
  })
  const socket = () => lines.at(-1)
  return {
    talk, storage, lines, heard, how, socket,
    wait(ms) {
      for (const end = time + ms; ;) {
        const next = [...timers].sort((a, b) => a.at - b.at)[0]
        if (!next || next.at > end) return void (time = end)
        time = Math.max(time, next.at)
        if (next.again) next.at += next.again
        else timers.delete(next)
        next.run()
      }
    },
    say: message => socket().onmessage({ data: JSON.stringify(message) }),
    ready(seat = 'seat-one') {
      socket().readyState = 1
      socket().onopen()
      this.say({ seat })
    },
    // Answers every ping for so long.
    live(ms) {
      for (let i = 0; i < ms / 100; i++) {
        this.wait(100)
        for (const { ping } of socket().sent.splice(0)) if (ping) this.say({ pong: ping })
      }
    },
  }
}

test('the first line says who it is, the next one comes back to the same seat, and another link never brings it along', () => {
  const a = table()
  assert.equal(a.talk.say({ wave: 'heart' }), false, 'nothing before the seat')
  a.ready()
  assert.deepEqual(a.socket().sent, [{ hello: { link: 'link-one', seat: null } }])
  assert.deepEqual(a.heard, [{ ready: true }])
  a.socket().onclose()
  a.wait(300)
  a.ready()
  assert.deepEqual(a.socket().sent[0], { hello: { link: 'link-one', seat: 'seat-one' } })
  assert.equal(a.lines.length, 2)
  // The page is loaded again.
  const same = table({ storage: a.storage })
  same.ready()
  assert.equal(same.socket().sent[0].hello.seat, 'seat-one')
  const other = table({ storage: a.storage, link: 'link-two' })
  other.ready('seat-two')
  assert.equal(other.socket().sent[0].hello.seat, null)
})

test('a line that says nothing is slow after two seconds and a new one after seven, and a good one stays good', () => {
  const a = table()
  a.ready()
  a.live(60_000)
  assert.deepEqual(a.how, ['good'])
  a.wait(2_500)
  assert.deepEqual(a.how, ['good', 'slow'])
  assert.equal(a.lines.length, 1)
  a.wait(5_500)
  assert.deepEqual(a.how, ['good', 'slow', 'lost'])
  assert.equal(a.lines.length, 2)
  a.ready()
  assert.deepEqual(a.how.at(-1), 'good')
})

test('it tries again and again, but not faster and faster', () => {
  const a = table()
  for (let i = 0; i < 60; i++) {
    a.socket().onclose()
    a.wait(1_000)
  }
  assert.ok(a.lines.length > 10 && a.lines.length < 25, String(a.lines.length))
})

test('a command gets its own answer, or "no-answer" when none comes or the line drops', async () => {
  const a = table()
  a.ready()
  const [one, two, three] = ['a', 'b', 'c'].map(type => a.talk.ask({ type }))
  const [, first, second] = a.socket().sent
  a.say({ did: { n: second.do.n, ok: false, code: 'stale-stage' } })
  a.say({ did: { n: first.do.n, ok: true, reply: { x: 1 } } })
  assert.deepEqual(await one, { ok: true, reply: { x: 1 } })
  assert.deepEqual(await two, { ok: false, code: 'stale-stage' })
  a.wait(5_100)
  assert.deepEqual(await three, { ok: false, code: 'no-answer' })
  const last = a.talk.ask({ type: 'd' })
  a.socket().onclose()
  assert.deepEqual(await last, { ok: false, code: 'no-answer' })
  assert.deepEqual(await a.talk.ask({ type: 'e' }), { ok: false, code: 'no-answer' })
})

test('a thumb goes only while the line is good, and never waits in a queue', () => {
  const a = table()
  a.ready()
  assert.ok(a.talk.steer({ n: 1 }))
  a.socket().bufferedAmount = 5_000
  assert.equal(a.talk.steer({ n: 2 }), false)
  a.socket().bufferedAmount = 0
  a.wait(1_300)
  assert.equal(a.talk.steer({ n: 3 }), false)
  assert.deepEqual(a.socket().sent.filter(({ thumb }) => thumb), [{ thumb: { n: 1 } }])
})

test('after the end nothing opens again, and the seat is forgotten', () => {
  const a = table()
  a.ready()
  a.talk.end()
  a.wait(60_000)
  assert.equal(a.lines.length, 1)
  assert.equal(a.storage.size, 0)
  assert.deepEqual(a.how, ['good'], 'nobody is told that the line is bad')
})

test('a page that a newer one took the place of keeps the seat for when it is loaded again, and never comes back by itself', () => {
  const a = table()
  a.ready()
  a.talk.end({ keep: true })
  a.wait(60_000)
  assert.equal(a.lines.length, 1)
  const again = table({ storage: a.storage })
  again.ready()
  assert.equal(again.socket().sent[0].hello.seat, 'seat-one')
})

// ---- 60 pictures a second, or 30

function drawFor(ms, gapOf) {
  const { HafaSlow } = globalThis
  let queue = new Map()
  let n = 0
  const turns = HafaSlow.createTurns({ raf: run => { queue.set(++n, run); return n }, cancel: id => queue.delete(id) })
  const drawn = []
  const paint = time => { drawn.push(time); turns.ask(paint) }
  turns.ask(paint)
  for (let time = 1_000; time < 1_000 + ms; time += gapOf(time)) {
    const now = queue
    queue = new Map()
    for (const run of now.values()) run(time)
  }
  const last = drawn.filter(time => time > ms - 1_000)
  return { turns, perSecond: Math.round((last.length - 1) / (last.at(-1) - last[0]) * 1_000) }
}

test('a quick phone draws 60 pictures a second, a slow one 30 even ones, and a quicker screen no more than 60', () => {
  const quick = drawFor(10_000, () => 1_000 / 60)
  assert.deepEqual([quick.turns.isSlow(), quick.perSecond], [false, 60])
  const slow = drawFor(20_000, time => 1_000 / 60 * (Math.floor(time / 50) % 2 ? 2 : 1)) // Every now and then a picture is missing.
  assert.equal(slow.turns.isSlow(), true)
  assert.ok(slow.perSecond >= 25 && slow.perSecond <= 31, String(slow.perSecond))
  const fine = drawFor(10_000, () => 1_000 / 120)
  assert.deepEqual([fine.turns.isSlow(), fine.perSecond], [false, 60])
})

test('a page that was away for a while is not a slow one', () => {
  const { turns } = drawFor(20_000, time => (Math.floor(time) % 1_000 < 20 ? 900 : 1_000 / 60))
  assert.equal(turns.isSlow(), false)
})

test('what is no message changes nothing, and a mark is answered at once and goes nowhere else', () => {
  const a = table()
  a.ready()
  for (const data of ['null', '5', '"x"', 'no', '']) assert.doesNotThrow(() => a.socket().onmessage({ data }), data)
  a.heard.length = 0
  a.socket().sent.length = 0
  a.say({ mark: 'one' })
  assert.deepEqual([a.socket().sent, a.heard], [[{ read: 'one' }], []])
})

test('the last word is said until the house has heard it, on the next line when there is none just now, and then nothing more', () => {
  const LEAVE = { do: { n: 1, type: 'leave' } }
  const leaves = one => one.lines.flatMap(({ sent }) => sent).filter(m => m.do?.type === 'leave').length
  const a = table()
  a.ready()
  const heard = a.heard.length
  a.talk.end({ last: LEAVE })
  assert.deepEqual([leaves(a), a.socket().readyState], [1, 1], 'the line stays open under it')
  assert.equal(a.storage.size, 0, 'whoever knocks next is somebody new')
  a.wait(1_600)
  assert.equal(leaves(a), 2)
  a.say({ screen: { status: 'lobby', stageNumber: 1, players: [] } })
  a.say({ out: true })
  assert.deepEqual([a.socket().readyState, a.heard.length], [3, heard], 'nobody hears of it')
  a.wait(60_000)
  assert.deepEqual([leaves(a), a.lines.length], [2, 1])

  const b = table()
  b.ready()
  b.socket().onclose()
  b.talk.end({ last: LEAVE })
  b.wait(60_000)
  const before = b.lines.length
  assert.ok(before > 2, 'it goes on trying')
  while (b.lines.length === before) b.wait(100)
  const { length } = b.lines
  b.ready('seat-one')
  assert.equal(leaves(b), 1)
  assert.equal(b.storage.size, 0)
  b.say({ out: true })
  b.wait(60_000)
  assert.equal(b.lines.length, length)
})
