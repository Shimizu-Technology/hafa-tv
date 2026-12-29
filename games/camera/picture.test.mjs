// When the small picture goes to the TV and when it doesn't, with a clock moved by hand.

import assert from 'node:assert/strict'
import test from 'node:test'
import { createPictures, pictureGap } from './picture.mjs'

function sender({ status = () => 200, takes = () => 0 } = {}) {
  let time = 0
  let timers = []
  const s = { to: { connection: 'a', round: 3 }, reply: 20, gap: 100, sent: [], waiting: 0, most: 0, changes: 0 }
  const setTimer = (run, ms) => { const timer = { run, at: time + ms }; timers.push(timer); return timer }
  const clearTimer = timer => { timers = timers.filter(one => one !== timer) }
  const wait = (ms, signal) => new Promise(resolve => {
    setTimer(resolve, ms)
    signal?.addEventListener('abort', resolve, { once: true })
  })
  s.pictures = createPictures({
    now: () => time, setTimer, clearTimer, aim: () => s.to, reply: () => s.reply, gap: () => s.gap, take: async () => `at ${time}`,
    changed: () => { s.changes++ },
    async send(to, jpeg, signal) {
      s.sent.push({ ...to, jpeg, at: time })
      s.most = Math.max(s.most, ++s.waiting)
      if (jpeg) await wait(takes(), signal)
      s.waiting--
      return signal?.aborted ? 0 : status(to)
    },
  })
  s.pass = async ms => {
    const end = time + ms
    for (;;) {
      await new Promise(resolve => setImmediate(resolve))
      const [due] = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)
      if (!due) break
      clearTimer(due)
      time = Math.max(time, due.at)
      due.run()
    }
    time = end
  }
  return s
}

test('one at a time, each a new picture with a higher number, and a slow answer means fewer', async () => {
  const fast = sender()
  void fast.pictures.next()
  void fast.pictures.next()
  await fast.pass(1_000)
  assert.ok(fast.sent.length >= 10 && fast.sent.length <= 11)
  assert.deepEqual(fast.sent.map(({ n }) => n), fast.sent.map((_, i) => i + 1))
  assert.equal(new Set(fast.sent.map(({ jpeg }) => jpeg)).size, fast.sent.length)
  const slow = sender({ takes: () => 400 })
  void slow.pictures.next()
  await slow.pass(2_000)
  assert.ok(slow.sent.length <= 6)
  assert.equal(slow.most, 1)
  const lost = sender({ takes: () => 60_000 })
  void lost.pictures.next()
  await lost.pass(2_500)
  assert.equal(lost.sent.length, 3, 'one without an answer is given up after a second')
  assert.equal(lost.most, 1)
})

test('a slow line has none, until it is clearly better', async () => {
  const s = sender()
  s.reply = 200
  void s.pictures.next()
  await s.pass(3_000)
  assert.equal(s.sent.length, 0)
  s.reply = 130
  await s.pass(3_000)
  assert.equal(s.sent.length, 0)
  s.reply = 80
  await s.pass(1_500)
  assert.ok(s.sent.length > 3)
})

test('"Outline only" takes the picture away at once, with a higher number than the one still on its way', async () => {
  const s = sender({ takes: () => 300 })
  void s.pictures.next()
  await s.pass(100)
  s.pictures.outlineOnly(true)
  assert.deepEqual(s.sent.map(({ n, jpeg }) => [n, Boolean(jpeg)]), [[1, true], [2, false]])
  await s.pass(5_000)
  void s.pictures.next()
  await s.pass(1_000)
  assert.equal(s.sent.length, 2)
  s.pictures.outlineOnly(false)
  await s.pass(50)
  assert.equal(s.sent.at(-1).n, 3)
})

test('not at home: asked once on each connection, and said on the page. Anything else is only that picture', async () => {
  let status = 403
  const s = sender({ status: () => status })
  void s.pictures.next()
  await s.pass(3_000)
  assert.deepEqual([s.sent.length, s.pictures.refused(), s.changes], [1, true, 1])
  s.to = { connection: 'b', round: 3 }
  status = 409
  void s.pictures.next()
  await s.pass(1_000)
  assert.ok(s.sent.length > 5)
  assert.equal(s.sent[1].n, 1, 'counted from 1 on a new connection')
  assert.equal(s.pictures.refused(), false)
})

test('no seat, no picture, and Stop stops', async () => {
  const s = sender()
  s.to = null
  void s.pictures.next()
  await s.pass(1_000)
  assert.equal(s.sent.length, 0)
  s.to = { connection: 'a', round: 3 }
  void s.pictures.next()
  await s.pass(500)
  s.pictures.stop()
  const { length } = s.sent
  await s.pass(2_000)
  assert.equal(s.sent.length, length)
})

test('fewer in a run, and fewer again where the model is slow', () => {
  assert.deepEqual([{}, { running: true }, { model: 60 }, { running: true, model: 60 }].map(pictureGap), [100, 166, 200, 332])
})
