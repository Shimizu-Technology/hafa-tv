import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import test from 'node:test'
import { openLine } from './test-line.mjs'

test('the made-up Wi-Fi brings both ends each other\'s packets, loses what it is told to, and has no more room than it is told', { timeout: 20_000 }, async t => {
  const address = '127.0.0.1', line = await openLine({ address, rate: 800e3, room: 1_000 }), [forTv, other] = line.forTv, [forStage] = line.forStage
  t.after(() => line.close())
  const [stage, tv] = await Promise.all([0, 1].map(async () => {
    const socket = createSocket('udp4').bind(0, address)
    t.after(() => socket.close())
    await once(socket, 'listening')
    return socket
  }))
  const came = []
  tv.on('message', data => came.push([data[0], performance.now()]))
  tv.send('hello', forTv, address) // So it knows where that one is.
  while ((await line.stats()).sent < 1) { stage.send('x', forStage, address); await new Promise(resolve => setTimeout(resolve, 20)) }
  const got = async n => { while (!came.some(([first]) => first === n)) await once(tv, 'message') }

  const send = n => stage.send(new Uint8Array(1000).fill(n), forStage, address)
  const began = performance.now()
  for (let n = 1; n <= 10; n++) send(n)
  await got(10)
  assert.ok(came.at(-1)[1] - began > 80, 'ten of 10 ms each')
  const back = once(stage, 'message')
  tv.send('thanks', forTv, address)
  assert.equal(String((await back)[0]), 'thanks')

  const ready = createSocket('udp4').bind(0, address) // The line that is ready has ports of its own, and nothing of it gets into this one.
  t.after(() => ready.close())
  const before = came.length, there = once(ready, 'message')
  ready.send('hello', other, address)
  while (!(await Promise.race([there, new Promise(resolve => setTimeout(resolve, 20))]))) stage.send('y', line.forStage[1], address)
  assert.equal(String((await there)[0]), 'y')
  assert.equal(came.length, before)

  const { sent, lost } = await line.stats()
  assert.equal(lost, 0)
  line.set({ hole: 60_000, every: 60_000, inHole: 1 }) // Nothing but a hole.
  for (let n = 11; n <= 15; n++) send(n)
  while ((await line.stats()).sent < sent + 5);
  assert.equal((await line.stats()).lost, 5)
  line.set({ hole: 0 })
  send(20)
  await got(20)
  assert.ok(!came.some(([n]) => n > 10 && n < 20))
})
