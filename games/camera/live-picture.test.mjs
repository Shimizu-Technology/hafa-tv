// The camera's large picture from the phone's end to the end on the Mac, without a browser: what goes over the line is handed from one to the other.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { ROUND_NUMBERS, roundLine } from '../camera-line.mjs'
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
  let refuses = null
  class RTCPeerConnection {
    constructor() { pcs.push(this); this.iceGatheringState = 'complete'; this.connectionState = 'new' }
    async setRemoteDescription() { if (refuses) throw refuses }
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
    wait(ms) { time += ms }, beat: () => timers.at(-1)(), refuses(error) { refuses = error },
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
  let next = null
  const live = createLivePicture({
    now: () => time, setTimer: run => { next = run }, ask: async sdp => { asked.push(sdp); return 'the answer' },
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
  const phone = { async again() { next?.(); next = null; await settle() }, live, posted, sent, workers, asked, frame, wait(ms) { time += ms }, take() { const one = frame(); live.take(one, time); return one }, says: data => workers.at(-1).onmessage({ data }) }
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

// Three looks with nothing new from the camera: that's its encoder.
function standsStill(phone) {
  phone.take()
  phone.wait(1_300)
  phone.pc.channels[1].onmessage({ data: 't1' })
  return [phone.live.check(), phone.live.check(), phone.live.check()]
}

test('a camera that stands still because of the encoder is opened again, the line comes back with the other encoder, and there is no third try', async () => {
  const phone = openPhone()
  phone.live.start()
  await settle()
  phone.take()
  phone.wait(1_500)
  assert.equal(phone.live.check(), false) // The whole page may have been held up, and the next picture is on its way.
  assert.equal(phone.posted[0].isSoft, false)
  assert.deepEqual(standsStill(phone), [false, false, true])
  assert.equal(phone.live.isOpen(), false)
  assert.ok(phone.workers[0].isGone, 'with every picture it kept')
  assert.equal(phone.live.check(), false, 'once is enough')
  await phone.again()
  assert.ok(phone.live.isOpen())
  phone.take()
  assert.deepEqual([phone.workers.length, phone.posted.at(-1).isSoft], [2, true])
  assert.deepEqual(standsStill(phone), [false, false, true], 'the camera has to come back this time too')
  await phone.again()
  phone.live.start()
  await settle()
  assert.equal(phone.asked.length, 2)
  assert.match(phone.live.words(), /the camera stood still 2 x, second encoder, given up$/)
})

test('a device without an encoder that works asks for the line twice and not forever', async () => {
  const phone = openPhone()
  phone.live.start()
  await settle()
  for (let i = 0; i < 4; i++) {
    phone.take()
    phone.says({ error: 'no encoder' })
    await phone.again()
  }
  assert.equal(phone.asked.length, 2)
  // One that has worked is asked again, as often as it takes.
  const other = openPhone()
  other.live.start()
  await settle()
  for (let i = 0; i < 4; i++) {
    other.take()
    other.says({ ready: 5 })
    other.says({ error: 'broke' })
    await other.again()
  }
  assert.equal(other.asked.length, 5)
  assert.ok(other.posted.every(({ isSoft }) => !isSoft))
})

test('how a round went is told in whole numbers, its start and its end apart, and why there was no line', async () => {
  const phone = openPhone()
  assert.equal(phone.live.round(), null)
  phone.live.begin()
  phone.wait(20_000)
  const named = list => Object.fromEntries(list.map((n, i) => [ROUND_NUMBERS[i], n])), none = phone.live.round()
  assert.match(roundLine(none), /^round:seconds=20:line=never-tried:toOpen=0:openShare=0:/)
  assert.match(roundLine(openPhoneRound(phone, 7)), /:line=outline-only:/)
  phone.live.start()
  await settle()
  phone.take()
  phone.says({ ready: 5 })
  phone.live.begin()
  for (let n = 0; n < 900; n++) {
    const isLate = n >= 450
    phone.pc.channels[1].onmessage({ data: 't1' })
    phone.take()
    phone.says({ bytes: new ArrayBuffer(10_000), at: n, isKey: !n, ms: isLate ? 30 : 8, size: '1280 x 960' })
    if (!isLate || n % 2) phone.live.looked(isLate ? 40 : 20)
    phone.wait(40)
  }
  const told = phone.live.round(), numbers = named(told)
  assert.deepEqual([numbers.seconds, numbers.line, numbers.openShare, numbers.wide, numbers.high, numbers.kbit], [36, 0, 100, 1280, 960, 2000])
  assert.deepEqual([numbers.model, numbers.modelEnd, numbers.encode, numbers.encodeEnd], [20, 40, 8, 30])
  assert.ok(Math.abs(numbers.looks10 - 250) < 5 && Math.abs(numbers.looks10End - 125) < 5 && Math.abs(numbers.camera10End - 250) < 5, JSON.stringify(numbers))
  assert.match(roundLine(told), /:line=open:/)
  for (const wrong of [null, [], told.slice(1), told.map(String), told.with(1, 99), told.with(0, -1), told.with(0, 0.5)]) assert.equal(roundLine(wrong), null)
})
function openPhoneRound(phone, off) { phone.live.begin(); phone.wait(1_000); return phone.live.round(off) }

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

// The camera goes on, and its encoder gives nothing back for it.
function goesOn(phone, ms) {
  const said = []
  for (let n = 0; n < ms / 33; n++) {
    phone.wait(33)
    phone.take()
    if (n % 8 === 0) { phone.pc.channels[1].onmessage({ data: 't1' }); said.push(phone.live.check()) }
  }
  return said
}

test('an encoder that gives nothing back while the camera goes on is changed for the second one, and the small picture may stand in until pictures leave again', async () => {
  for (const isReady of [false, true]) {
    const phone = openPhone()
    phone.live.start()
    await settle()
    phone.take()
    if (isReady) {
      phone.says({ ready: 400 })
      phone.wait(33)
      phone.take()
      assert.equal(phone.live.isGoing(), false, 'open, and nothing has left yet')
      phone.says({ bytes: new ArrayBuffer(10), at: 33, isKey: true, ms: 5 })
      assert.equal(phone.live.isGoing(), true)
    }
    goesOn(phone, 1_200)
    assert.deepEqual([phone.live.isOpen(), phone.live.isGoing()], [true, false], 'the small one is there while it waits')
    assert.equal(phone.workers[0].isGone, undefined, 'a slow one gets its time')
    assert.ok(goesOn(phone, isReady ? 1_200 : 6_000).every(one => !one), 'the camera is fine, and stays as it is')
    assert.ok(phone.workers[0].isGone)
    await phone.again()
    phone.take()
    assert.deepEqual([phone.workers.length, phone.posted.findLast(({ trial }) => trial).isSoft], [2, true])
    phone.says({ ready: 5 })
    phone.wait(33)
    phone.take()
    phone.says({ bytes: new ArrayBuffer(10), at: 33, isKey: true, ms: 5 })
    assert.equal(phone.live.isGoing(), true)
    assert.match(phone.live.words(), /the encoder gave nothing 1 x, second encoder$/)
  }
})

test('one that is only slow, or idle because the line is full, is kept, and a second one that never worked is the last', async () => {
  const phone = openPhone()
  phone.live.start()
  await settle()
  phone.take()
  phone.says({ ready: 5 })
  for (let n = 0; n < 10; n++) { goesOn(phone, 1_000); phone.says({ bytes: new ArrayBuffer(10), at: 1, isKey: false, ms: 900 }) }
  for (let n = 0; n < 3; n++) phone.says({ bytes: new ArrayBuffer(10), at: 1, isKey: false, ms: 900 })
  phone.pc.channels[0].bufferedAmount = 1e6
  goesOn(phone, 4_000)
  assert.equal(phone.workers.length, 1)
  phone.pc.channels[0].bufferedAmount = 0
  for (let n = 0; n < 2; n++) { goesOn(phone, 8_000); await phone.again(); phone.take() }
  assert.match(phone.live.words(), /the encoder gave nothing 2 x, second encoder, given up$/)
  assert.equal(phone.workers.length, 2)
})

test('an encoder that gives nothing back and has stopped the camera too: the camera is opened again, and the second encoder still gets its turn', async () => {
  const phone = openPhone()
  phone.live.start()
  await settle()
  phone.take()
  phone.says({ ready: 5 })
  goesOn(phone, 2_400)
  assert.ok(phone.workers[0].isGone)
  phone.wait(1_300)
  assert.deepEqual([phone.live.check(), phone.live.check(), phone.live.check()], [false, false, true])
  await phone.again()
  phone.take()
  assert.deepEqual([phone.workers.length, phone.posted.at(-1).isSoft], [2, true])
})

test('a picture never gets joints from more than a quarter of a second before or after it', async () => {
  for (const [at, count] of [[2000, 0], [1260, 0], [1240, 1], [760, 1], [740, 0]]) {
    const page = openPage()
    await page.open()
    send(page, 1, 1000, true)
    page.hears(look(at, person(30)))
    page.wait(80)
    assert.deepEqual([page.camera.show().at, page.camera.show().people.length], [1000, count], `joints of ${at}`)
  }
})

test('an offer that leads to nothing leaves nothing behind, and ends no newer line', async () => {
  const page = openPage()
  page.refuses(new Error('not an offer'))
  await assert.rejects(page.open(), /not an offer/)
  assert.equal(page.camera.isOn(), false)
  assert.ok(page.pcs[0].isClosed)
  page.refuses(null)
  await page.open()
  assert.equal(page.camera.isOn(), true)
})
