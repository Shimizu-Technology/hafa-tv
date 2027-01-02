// The camera's large picture from the phone's end to the end on the Mac, without a browser: what goes over the line is handed from one to the other.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { HEADER, createLivePicture, packets } from './live-picture.mjs'

const settle = () => new Promise(resolve => setImmediate(resolve))

// The page on the Mac, its decoder and its timers. `hands(text)` and `part(packet)` are what comes over the line.
function openPage() {
  let time = 0
  const frames = [], decoded = [], words = [], timers = []
  class VideoDecoder {
    constructor({ output }) { this.output = output; this.state = 'configured' }
    configure() {}
    decode({ timestamp, type, data }) { decoded.push([timestamp / 1000, type, [...data]]); const frame = { timestamp, displayWidth: 1280, displayHeight: 960, isClosed: false, close() { this.isClosed = true } }; frames.push(frame); this.output(frame) }
    close() { this.state = 'closed' }
  }
  const pcs = []
  class RTCPeerConnection {
    constructor() { pcs.push(this); this.iceGatheringState = 'complete'; this.connectionState = 'new' }
    async setRemoteDescription() {}
    async createAnswer() { return {} }
    async setLocalDescription() { this.localDescription = { sdp: 'the answer' } }
    close() { this.isClosed = true }
  }
  const window = {}
  runInNewContext(readFileSync(new URL('../stage/camera-picture.js', import.meta.url), 'utf8'), {
    window, VideoDecoder, RTCPeerConnection, EncodedVideoChunk: class { constructor(given) { Object.assign(this, given) } }, performance: { now: () => time }, ArrayBuffer, DataView, Uint8Array, Map, Math, Number, JSON, Array,
    setInterval: run => timers.push(run), clearInterval() {}, console,
  })
  const camera = window.HafaCameraPicture.create()
  return {
    camera, frames, decoded, words, pcs, window,
    async open() {
      assert.equal(await camera.take('the offer'), 'the answer')
      const pc = pcs.at(-1), pictures = { label: 'pictures' }, said = { label: 'words', readyState: 'open', send: text => words.push(text) }
      pc.ondatachannel({ channel: pictures })
      pc.ondatachannel({ channel: said })
      Object.assign(this, { part: packet => pictures.onmessage({ data: packet.buffer }), hears: text => said.onmessage({ data: text }) })
    },
    wait(ms) { time += ms }, beat: () => timers.at(-1)(),
  }
}
const person = (x, y = 50) => Array.from({ length: 26 }, (_, k) => (k % 2 ? y : x))
const look = (at, ...people) => JSON.stringify([at, 133, ...people])
const send = (page, number, at, isKey, size = 10) => packets(number, at, isKey, new Uint8Array(size).fill(number)).forEach(page.part)

test('each picture is drawn with the joints of its own moment, as in a mirror, and waits for them only a little', async () => {
  const page = openPage()
  await page.open()
  send(page, 1, 1000, true)
  assert.equal(page.camera.show(), null, 'its joints are still on their way')
  page.hears(look(1000, person(30)))
  const first = page.camera.show()
  assert.deepEqual([first.at, first.people[0][0], first.people[0][1]], [1000, 70, 50])
  // The joints of the next one are late: this one stays, and then the next comes without waiting any longer, with the last there were.
  send(page, 2, 1033, false)
  assert.equal(page.camera.show().at, 1000)
  page.wait(80)
  assert.equal(page.camera.show().at, 1033)
  // The model left one out: between the looks before and after it.
  send(page, 3, 1066, false)
  send(page, 4, 1100, false)
  page.hears(look(1060, person(40)))
  page.hears(look(1072, person(20)))
  assert.deepEqual([page.camera.show().at, Math.round(page.camera.show().people[0][0])], [1066, 70])
  page.hears(look(1100, person(20), null))
  assert.deepEqual([page.camera.show().at, page.camera.show().people.length, page.camera.show().people[1]], [1100, 2, null])
  assert.deepEqual(page.frames.map(({ isClosed }) => isClosed), [true, true, true, false], 'only the newest is still there')
})

test('a picture in parts is put together in any order, one that is lost holds up no longer than it must, and then a whole one is asked for', async () => {
  const page = openPage()
  await page.open()
  const parts = packets(1, 1000, true, new Uint8Array(40_000).map((_, i) => i % 251))
  assert.equal(parts.length, 3)
  assert.equal(parts[0].length, HEADER + 15_000)
  for (const i of [2, 0, 1]) page.part(parts[i])
  assert.deepEqual(page.decoded[0][2], [...new Uint8Array(40_000).map((_, i) => i % 251)])
  send(page, 3, 1066, false) // The second is lost, and this one is made from it.
  assert.equal(page.decoded.length, 1)
  page.beat()
  assert.ok(!page.words.includes('key'))
  page.wait(400)
  page.beat()
  assert.ok(page.words.includes('key'))
  send(page, 4, 1100, false)
  assert.equal(page.decoded.length, 1, 'nothing is made from what is not there')
  send(page, 5, 1133, true)
  assert.deepEqual(page.decoded.map(([at]) => at), [1000, 1133])
})

test('nothing is left of the picture when the line ends, and nobody is there when nothing new comes', async () => {
  const page = openPage()
  await page.open()
  send(page, 1, 1000, true)
  page.hears(look(1000, person(30)))
  assert.ok(page.camera.show())
  page.wait(1_000)
  assert.equal(page.camera.show(), null)
  page.camera.close()
  assert.ok(page.frames.every(({ isClosed }) => isClosed))
  assert.ok(page.pcs[0].isClosed)
  assert.equal(page.camera.show(), null)
  for (const wrong of ['x', '[]', look('a', person(1)), look(1, [1, 2]), look(1, person(200))]) { await page.open(); page.hears(wrong) } // Nothing breaks it.
})

// The phone's end. Its encoder answers when it's told to.
function openPhone() {
  let time = 0
  const posted = [], sent = [], workers = [], asked = []
  const live = createLivePicture({
    now: () => time, ask: async sdp => { asked.push(sdp); return 'the answer' },
    newPeer: () => {
      const pc = { iceGatheringState: 'complete', channels: [], close() { pc.isClosed = true }, async createOffer() {}, async setLocalDescription() { pc.localDescription = { sdp: 'the offer' } },
        async setRemoteDescription() { for (const channel of pc.channels) { channel.readyState = 'open'; channel.onopen() } },
        createDataChannel(label) { const channel = { label, readyState: 'connecting', bufferedAmount: 0, send: data => sent.push([label, data]) }; pc.channels.push(channel); return channel } }
      phone.pc = pc
      return pc
    },
    newWorker: () => { const worker = { postMessage: said => posted.push(said), terminate() { worker.isGone = true } }; workers.push(worker); return worker },
  })
  const frame = () => ({ displayWidth: 1280, displayHeight: 960, isClosed: false, close() { this.isClosed = true } })
  const phone = { live, posted, sent, workers, asked, frame, wait(ms) { time += ms }, take() { const one = frame(); live.take(one, time); return one }, says: data => workers.at(-1).onmessage({ data }) }
  return phone
}

test('the phone sends nothing before its encoder is ready, leaves pictures out when the line is full, and stops at once', async () => {
  const phone = openPhone()
  assert.ok(phone.take().isClosed)
  assert.equal(phone.workers.length, 0, 'nothing is made before somebody may have it')
  phone.live.start()
  await settle()
  assert.deepEqual(phone.asked, ['the offer'])
  assert.ok(phone.live.isOpen())
  assert.ok(phone.take().isClosed)
  assert.deepEqual(phone.posted.map(({ trial }) => trial), [[1280, 960]])
  phone.says({ ready: 400 })
  phone.wait(33)
  phone.take()
  assert.deepEqual([phone.posted.at(-1).isKey, phone.posted.at(-1).at], [true, 33])
  phone.says({ bytes: new ArrayBuffer(20_000), at: 33, isKey: true, ms: 5 })
  assert.equal(phone.sent.length, 2)
  phone.pc.channels[0].bufferedAmount = 20_000 // None of it has left.
  phone.wait(200)
  assert.ok(phone.take().isClosed)
  phone.pc.channels[0].bufferedAmount = 0
  phone.wait(33)
  assert.equal(phone.take().isClosed, false)
  assert.equal(phone.posted.at(-1).isKey, false)
  phone.live.stop()
  assert.ok(phone.workers[0].isGone && phone.pc.isClosed)
  assert.ok(phone.take().isClosed)
  assert.equal(phone.live.isOpen(), false)
})

test('a camera that stands still because of the encoder gets its pictures back, and the line stays off', async () => {
  const phone = openPhone()
  phone.live.start()
  await settle()
  phone.take()
  phone.wait(1_500)
  phone.live.check() // The whole page may have been held up, and the next picture is on its way.
  phone.take()
  phone.wait(1_300)
  phone.pc.channels[1].onmessage({ data: 't1' })
  for (let i = 0; i < 2; i++) phone.live.check()
  assert.ok(phone.live.isOpen())
  phone.live.check()
  assert.equal(phone.live.isOpen(), false)
  assert.ok(phone.workers[0].isGone)
  phone.live.start()
  await settle()
  assert.equal(phone.asked.length, 1)
})

test('the report says how the large picture went, and nothing of what was in it', async () => {
  const phone = openPhone()
  assert.match(phone.live.words(), /never got through/)
  phone.live.start()
  phone.take()
  await settle()
  phone.says({ ready: 5 })
  for (let n = 0; n < 30; n++) {
    phone.take()
    phone.says({ bytes: new ArrayBuffer(20_000), at: n, isKey: !n, ms: 8, size: '1280 x 960' })
    phone.wait(40)
  }
  const words = 'Large picture to the Mac: 1280 x 960, 25.0 a second, 4.0 Mbit/s, encoder 8 / 8 ms, left out 0, lines 1'
  assert.equal(phone.live.words(), words)
  phone.live.stop()
  phone.wait(60_000)
  assert.equal(phone.live.words(), words)
})
