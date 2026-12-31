// When the small picture goes to the TV and when it doesn't, with a clock moved by hand.

import assert from 'node:assert/strict'
import test from 'node:test'
import { createPicturePair, createPictures, pictureGap } from './picture.mjs'

function sender({ status = () => 200, takes = () => 0, take = null, large = false, checkMs = 0 } = {}) {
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
    now: () => time, setTimer, clearTimer, aim: () => s.to, reply: () => s.reply, gap: () => s.gap,
    large: () => large, take: take ?? (async () => `at ${time}`),
    seat: () => s.seat ?? s.to, letGo: () => { s.letGo = (s.letGo ?? 0) + 1 },
    changed: () => { s.changes++ },
    async send(to, jpeg, signal, check) {
      s.sent.push({ ...to, jpeg, signal, check, at: time })
      s.most = Math.max(s.most, ++s.waiting)
      if (jpeg) await wait(takes(), signal)
      if (check && checkMs) await wait(checkMs, signal)
      s.waiting--
      return { status: signal?.aborted ? 0 : status(to) }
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
  assert.equal(fast.sent[0].jpeg, null, 'first it asks')
  assert.ok(fast.sent.length >= 11 && fast.sent.length <= 12)
  assert.deepEqual(fast.sent.map(({ n }) => n), fast.sent.map((_, i) => i + 1))
  assert.equal(new Set(fast.sent.map(({ jpeg }) => jpeg)).size, fast.sent.length)
  const slow = sender({ takes: () => 400 })
  void slow.pictures.next()
  await slow.pass(2_000)
  assert.ok(slow.sent.length <= 7)
  assert.equal(slow.most, 1)
  const lost = sender({ takes: () => 60_000 })
  void lost.pictures.next()
  await lost.pass(2_500)
  assert.equal(lost.sent.length, 4, 'one without an answer is given up after a second')
  assert.equal(lost.most, 1)
})

test('every large capture needs its own empty check, and a check cannot authorize a new round', async () => {
  let captures = 0
  const s = sender({ large: true, checkMs: 30, take: async () => `capture ${++captures}` })
  void s.pictures.next()
  assert.deepEqual(s.sent.map(({ round, check, jpeg }) => [round, check, jpeg]), [[3, true, null]])
  s.to = { connection: 'a', round: 4 }
  await s.pass(100)
  assert.equal(s.sent.length, 1, 'the first check finished after its round ended')
  assert.equal(captures, 0)
  await s.pass(1_500)
  const after = s.sent.slice(1, 7)
  assert.deepEqual(after.map(({ round, check, jpeg }) => [round, check, Boolean(jpeg)]),
    Array.from({ length: 6 }, (_, i) => [4, i % 2 === 0, i % 2 === 1]))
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
  assert.deepEqual(s.sent.map(({ n, jpeg }) => [n, Boolean(jpeg)]), [[1, false], [2, true], [3, false]])
  assert.equal(s.letGo, 1, 'and nothing of it stays here')
  await s.pass(5_000)
  void s.pictures.next()
  await s.pass(1_000)
  assert.equal(s.sent.length, 3)
  s.pictures.outlineOnly(false)
  await s.pass(50)
  assert.equal(s.sent.at(-1).n, 4)
  // Also while the lens is switched, and no picture may go.
  s.seat = s.to
  s.to = null
  s.pictures.outlineOnly(true)
  assert.deepEqual([s.sent.at(-1).n, s.sent.at(-1).jpeg], [5, null])
})

test('not at home: asked once on each connection, never with a picture, and said on the page', async () => {
  let status = 403
  const s = sender({ status: () => status })
  void s.pictures.next()
  await s.pass(3_000)
  assert.deepEqual([s.sent.length, s.pictures.refused(), s.changes], [1, true, 1])
  s.to = { connection: 'a2', round: 3 }
  void s.pictures.next()
  await s.pass(3_000)
  assert.deepEqual([s.sent.length, s.pictures.refused(), s.changes], [2, true, 1])
  assert.ok(s.sent.every(({ jpeg }) => jpeg === null))
  s.to = { connection: 'b', round: 3 }
  status = 409
  void s.pictures.next()
  await s.pass(3_500)
  assert.ok(s.sent.every(({ jpeg }) => jpeg === null), 'and none while there is no TV')
  assert.ok(s.sent.length <= 6)
  assert.equal(s.sent[2].n, 1, 'counted from 1 on a new connection')
  status = 200
  await s.pass(2_000)
  assert.equal(s.pictures.refused(), false)
  assert.ok(s.sent.at(-1).jpeg)
  status = 409
  await s.pass(150)
  const { length } = s.sent
  await s.pass(3_000)
  assert.ok(s.sent.slice(length).every(({ jpeg }) => jpeg === null))
})

test('a picture from before a new round is thrown away, and taking the last one away never hangs', async () => {
  let ready = null
  const s = sender({ take: () => new Promise(resolve => { ready = resolve }) })
  void s.pictures.next()
  await s.pass(10)
  s.to = { connection: 'a', round: 4 }
  ready('from round 3')
  await s.pass(10)
  assert.ok(s.sent.every(({ jpeg }) => jpeg === null))
  ready('from round 4')
  await s.pass(10)
  assert.deepEqual([s.sent.at(-1).jpeg, s.sent.at(-1).round], ['from round 4', 4])
  s.pictures.outlineOnly(true)
  const { signal } = s.sent.at(-1)
  await s.pass(10)
  assert.equal(signal.aborted, false)
})

test('a browser that can’t make the picture says so, and one try without one means nothing', async () => {
  const never = sender({ take: async () => false })
  void never.pictures.next()
  await never.pass(10_000)
  assert.deepEqual([never.sent.length, never.pictures.refused(), never.pictures.busy()], [1, true, false])
  let left = 5
  const later = sender({ take: async () => (left-- > 0 ? null : 'a picture') })
  void later.pictures.next()
  await later.pass(8_000)
  assert.ok(later.sent.at(-1).jpeg)
  assert.equal(later.pictures.refused(), false)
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


test('a large capture is requested once, never queued, and a result from before stop is ignored', async () => {
  const pair = createPicturePair()
  assert.equal(pair.request(), 0)
  const one = pair.take()
  const first = pair.request()
  assert.ok(first > 0)
  assert.equal(pair.request(), 0)
  pair.letGo()
  assert.equal(await one, null)
  const two = pair.take()
  const next = pair.request()
  assert.ok(next > first)
  pair.heard(first, 'old draw')
  pair.heard(next, 'current draw')
  assert.equal(await two, 'current draw')
  assert.ok(1000 / pictureGap({ large: true, running: true }) <= 12)
})
