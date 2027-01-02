import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { HOST, startTvServer, until, call } from './live/tv-server.mjs'
import { loadTvScreenAssets } from './screen.mjs'
import { DEFAULT_SCREEN_DIR } from './server.mjs'
import { stagePhase, stagePlayer, stageSdp, stageResult } from './stage.mjs'
import { DEFAULT_STAGE_PLAN, stagePlan, takeStagePlan } from './stage-plan.mjs'
import { openBrowser } from './test-browser.mjs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SESSION = process.env.HAFA_STAGE_LIFECYCLE
const wireScope = { window: {} }
runInNewContext(readFileSync(new URL('./stage/common.js', import.meta.url), 'utf8'), wireScope)
const wire = wireScope.window.HafaStageWire
const catchUpSource = readFileSync(new URL('./stage/catch-up.js', import.meta.url), 'utf8')
runInNewContext(catchUpSource, wireScope)
const catchUp = wireScope.window.HafaStageCatchUp

function track(pid, action, name) {
  if (!SESSION) return
  const args = [action, '--session', SESSION, 'process', String(pid)]
  if (action === 'claim') args.push('--reason', name)
  execFileSync('dev-lifecycle', args)
}

function prepare(t, text = '') {
  const dir = mkdtempSync(join(tmpdir(), 'stage-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  writeFileSync(join(dir, 'tv-stage.once'), text, { mode: 0o600 })
  return dir
}

test('the Stage consumes only private markers and logs invalid plans without echoing them', t => {
  const planText = JSON.stringify([{
    path: 'mse', codec: 'high', height: 1080, rate: 12, fps: 30, behind: 450, start: 30,
    jump: 'off', steer: 'on', duration: 'long', group: 8, tiles: 1, seconds: 8, walk: 'on', catch: 'prefill', gap: 150,
  }, { path: 'rtc', codec: 'vp8', height: 540, tiles: 2, fps: 60 }])
  const log = []
  const dir = prepare(t, planText + '\n')
  const file = join(dir, 'tv-stage.once')
  const read = () => takeStagePlan(dir, line => log.push(line))
  assert.deepEqual(read(), stagePlan(planText))
  assert.equal(read(), null)
  assert.equal(DEFAULT_STAGE_PLAN.length, 4)
  assert.deepEqual(DEFAULT_STAGE_PLAN.map(({ height, behind, pace, seconds }) => [height, behind, pace, seconds]),
    [[720, 150, 2, 12], [720, 150, 1.25, 10], [720, 150, 1.5, 10], [1080, 90, 2, 12]])
  assert.equal(stagePlan('[{"pace":1.1,"seconds":50,"behind":200,"floor":50}]')[0].seconds, 50)
  for (const invalid of [{ pace: 1.06 }, { pace: 2.01 }, { seconds: 51 }, { behind: 80, floor: 90 }]) {
    assert.equal(stagePlan(JSON.stringify([invalid])), null)
  }
  for (const text of ['[{ "behind":1501 }]', '[{"extra":"private"}]', '[{"path":"mse","codec":"vp9"}]',
    '[{"path":"rtc","height":480,"tiles":4}]', '[{},\n{}]', '[]',
    JSON.stringify(Array(9).fill({})), '[{"gap":501}]', '[{"gap":150},{"gap":30}]', 'x'.repeat(4097)]) {
    writeFileSync(file, text, { mode: 0o600 })
    assert.equal(read(), DEFAULT_STAGE_PLAN)
    assert.equal(existsSync(file), false)
  }
  assert.deepEqual(new Set(log), new Set(['gamesStage:plan:invalid']))
  assert.equal(log.length, 10)
  const target = join(dir, 'another-file')
  writeFileSync(target, planText, { mode: 0o600 })
  symlinkSync(target, file)
  assert.equal(read(), null)
  assert.equal(readFileSync(target, 'utf8'), planText)
  rmSync(file)
  writeFileSync(file, planText, { mode: 0o644 })
  assert.equal(read(), null)
  chmodSync(file, 0o600)
  assert.deepEqual(read(), stagePlan(planText))
})

test('the tile combiner only presents matching picture tags', () => {
  runInNewContext(readFileSync(new URL('./stage/tiles.js', import.meta.url), 'utf8'), wireScope)
  const shown = []
  const joined = wireScope.window.HafaStageTiles.align(4, id => shown.push(id))
  joined.add(0, 10)
  joined.add(1, 10)
  joined.add(2, 11)
  joined.add(3, 10)
  assert.deepEqual(shown, [])
  for (const slot of [3, 0, 1]) joined.add(slot, 11)
  assert.deepEqual(shown, [11])
  assert.equal(joined.mismatches(), 1)
})

test('Stage diagnostics accept only fixed player events and bounded counters', () => {
  const player = { phase: 0, serial: 2, events: [['canplay', 150, 0], ['playing', 200, 0]],
    snapshots: [[1000, 4, 600, 300, 29, 1]], play: 'accepted', firstAppend: 200, mismatch: 0 }
  assert.match(stagePlayer(player), /snapshots=1000,4,600,300,29,1:events=canplay,150,0;playing,200,0/)
  assert.equal(stagePlayer({ ...player, events: [['arbitrary', 100, 0]] }), null)
  assert.equal(stagePlayer({ ...player, snapshots: [[6000, 5, 20, 10, 0, 0]] }), null)
})

test('stage signalling strips candidates from the offer and restricts the answer to signed-host UDP', () => {
  const sdp = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\nc=IN IP4 192.0.2.7\r\na=candidate:1 1 udp 100 test.local 39001 typ host generation 0\r\n' +
    'a=candidate:2 1 udp 100 192.0.2.8 39101 typ relay\r\na=candidate:3 1 tcp 100 test.local 39102 typ host\r\n' +
    'a=candidate:4 1 udp 100 test.local 53 typ host\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  const offer = stageSdp({ sdp })
  assert.doesNotMatch(offer, /candidate|192\.0\.2\./)
  const answer = stageSdp({ sdp }, '192.0.2.9')
  assert.match(answer, /candidate:1 1 udp 100 192\.0\.2\.9 39001 typ host/)
  assert.doesNotMatch(answer, /test\.local|39101|39102|type relay| 53 /)
  assert.equal(stageSdp({ sdp }, 'elsewhere.local'), null)
  assert.equal(stageSdp({ sdp: offer }, '192.0.2.9'), null)
  assert.equal(stageSdp({ sdp: sdp.replace('a=candidate:2', 'a=ignored\na=candidate:2') }, '192.0.2.9'), null)
  const data = sdp.replace('m=video 9 UDP/TLS/RTP/SAVPF 102\r\n', '')
  assert.match(stageSdp({ sdp: data }, '192.0.2.9', 'mse'), /m=application/)
  assert.equal(stageSdp({ sdp: data }, '192.0.2.9', 'rtc'), null)
  assert.equal(stageSdp({ sdp }, '192.0.2.9', 'mse'), null)
  const tiled = sdp.replace('m=application ', 'm=video 9 UDP/TLS/RTP/SAVPF 102\r\nm=application ')
  assert.match(stageSdp({ sdp: tiled }, '192.0.2.9', 'rtc', 2), /m=application/)
  assert.equal(stageSdp({ sdp: tiled }, '192.0.2.9', 'rtc'), null)
  assert.equal(stageResult({ error: 'an address in a log', rows: [] }), null)
})

test('the AVC muxer adds zero-reorder VUI and writes a one-sample live fragment', () => {
  runInNewContext(readFileSync(new URL('./stage/mp4.js', import.meta.url), 'utf8'), wireScope)
  const mp4 = wireScope.window.HafaStageMp4
  const ue = value => (value + 1).toString(2).padStart(2 * Math.floor(Math.log2(value + 1)) + 1, '0')
  const spsBits = ue(0) + ue(0) + ue(2) + ue(2) + '0' + ue(79) + ue(44) + '11001'
  const aligned = spsBits.padEnd(Math.ceil(spsBits.length / 8) * 8, '0')
  const sps = [0x67, 0x42, 0x00, 0x2a, ...aligned.match(/.{8}/g).map(bits => Number.parseInt(bits, 2))]
  const avcc = Uint8Array.of(1, 0x42, 0, 0x2a, 255, 225, 0, sps.length, ...sps, 1, 0, 2, 0x68, 0x80)
  const low = mp4.lowDelayConfig(avcc)
  assert.equal(low.rewritten, true)
  assert.equal(low.buffer, 2)
  assert.equal(mp4.lowDelayConfig(low.avcc).rewritten, false)
  const init = Buffer.from(mp4.init(1280, 720, low.avcc))
  assert.equal(init.readUInt32BE(init.indexOf('mvhd') + 20), 0)
  assert.equal(init.readUInt32BE(init.indexOf('mehd') + 8), 0)
  const long = Buffer.from(mp4.init(1280, 720, low.avcc, 30, 'long'))
  assert.equal(long.readUInt32BE(long.indexOf('mehd') + 8), 120 * 90000)
  const idr = Uint8Array.of(0, 0, 0, 2, 0x65, 0xb0)
  assert.equal(mp4.lowDelaySample(idr).idr, true)
  assert.throws(() => mp4.lowDelaySample(Uint8Array.of(0, 0, 0, 2, 0x61, 0xa0)), /B picture/)
  const fragment = Buffer.from(mp4.fragment(2, idr, true))
  assert.equal(fragment.readUInt32BE(fragment.indexOf('tfdt') + 8), 1500)
  const offset = fragment.readUInt32BE(fragment.indexOf('trun') + 12)
  assert.deepEqual(fragment.subarray(offset), Buffer.from(idr))
  // One that stands for three pictures' time.
  const stands = Buffer.from(mp4.fragment(2, idr, true, 60, 3)), trun = stands.indexOf('trun')
  assert.deepEqual([stands.readUInt32BE(stands.indexOf('tfdt') + 8), stands.readUInt32BE(trun + 16), stands.readUInt32BE(trun + 20)], [1500, 4500, idr.length])
  assert.deepEqual(stands.subarray(stands.readUInt32BE(trun + 12)), Buffer.from(idr))
})

function mediaFixture(video, sourceBuffer, settings, listeners = {}) {
  const signals = []
  let update, timeout, stopBurst, now = 0
  sourceBuffer.addEventListener = (name, fn) => { if (name === 'updateend') update = fn }
  class Source {
    static isTypeSupported() { return true }
    readyState = 'open'
    addEventListener() {}
    addSourceBuffer() { return sourceBuffer }
  }
  Object.assign(video, { addEventListener(name, run) { listeners[name] = run }, removeEventListener() {}, removeAttribute() {}, load() {} })
  if (!video.play) video.play = async () => {}
  const scope = { ArrayBuffer, DataView, Uint8Array, MediaSource: Source,
    URL: { createObjectURL() {}, revokeObjectURL() {} }, window: { MediaSource: Source, HafaStageWire: { ...wire, send: (_, row) => signals.push(Array.from(row)) } },
    performance: { now: () => now }, setInterval: fn => { timeout = fn }, clearInterval() {},
    setTimeout: fn => { stopBurst = fn; return 1 }, clearTimeout() {},

  }
  runInNewContext(catchUpSource, scope)
  runInNewContext(readFileSync(new URL('./stage/media.js', import.meta.url), 'utf8'), scope)
  const media = scope.window.HafaStageMedia
  const pipeline = media.open(video, null, () => assert.fail('MSE append should not fail'), settings)
  const packets = []
  const data = { readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }
  const init = Uint8Array.of(0x12, 0x34)
  const picture = new Uint8Array(13000).fill(0xab)
  const send = (id, key, frameId = id) => {
    packets.length = 0
    assert.ok(media.send(data, id, frameId, picture, key ? init : null, 0x42002a))
    for (const packet of packets.reverse()) pipeline.part(packet)
  }
  return { media, pipeline, packets, send, picture, init, signals,
    update: () => update(), timeout: () => timeout(), stopBurst: () => stopBurst(), time: ms => { now = ms } }
}

test('MSE keeps encoder skips distinct from out-of-order chunks and missing pictures', () => {
  const appends = []
  const fixture = mediaFixture({ currentTime: 0 }, {
    buffered: { length: 0 }, appendBuffer: bytes => appends.push(Buffer.from(bytes)),
  })
  const { media, pipeline, packets, send, picture, init, signals, update, timeout, time } = fixture
  send(1, true)
  assert.deepEqual(appends[0], Buffer.concat([init, picture]))
  update()
  signals.length = 0
  send(2, false, 3)
  assert.deepEqual(appends[1], Buffer.from(picture))
  assert.equal(pipeline.timing(1 / 60, 17, null).id, 3)
  assert.equal(signals.length, 0)
  time(120)
  send(4, false)
  send(5, false)
  time(165)
  timeout()
  assert.deepEqual(signals, [['key']])
  assert.equal(appends.length, 2)
  send(6, true)
  assert.deepEqual(appends[2], Buffer.from(picture))
  assert.equal(media.pieceHeader(packets[0].slice(0, 18)), null)
  pipeline.close()
})

test('a slow MSE decoder keeps presenting after a few seeks to fresh key pictures', () => {
  const seeks = []
  let head = 0, end = 0, blocked = 0
  const video = {
    seeking: false, playbackRate: 1,
    get currentTime() { return head },
    set currentTime(value) {
      seeks.push(value)
      head = value
      blocked = 4 // Flush and preroll take this many display intervals.
      this.seeking = true
    },
  }
  const { pipeline, send, signals, update, time } = mediaFixture(video, {
    buffered: { length: 1, start: () => 0, end: () => end },
    appendBuffer() {}, remove() {},
  })
  let previous = null, shown = 0
  for (let id = 1; id <= 420; id++) {
    const now = id * 1000 / 60
    time(now)
    if (blocked && --blocked === 0) video.seeking = false
    if (!blocked && id > 9) {
      const pictureTime = Math.max(head, (id - 9) / 60)
      if (pictureTime > head || previous === null) {
        head = pictureTime
        assert.ok(pipeline.timing(head, now, previous))
        previous = now
        shown++
      }
    }
    send(id, (id - 1) % 60 === 0)
    end = id / 60
    update()
  }
  assert.deepEqual(seeks, [1, 2, 3])
  assert.ok(shown >= 385, `Only ${shown} pictures survived the seek flushes`)
  pipeline.report()
  const [type, jumps, limit] = signals.findLast(row => row[0] === 'playback')
  assert.deepEqual([type, jumps, limit], ['playback', 3, 160])
  pipeline.close()
})

test('MSE appends configured groups and asks the player to start after the buffer fills', async () => {
  const sizes = []
  let end = 0, playCalls = 0
  const video = { currentTime: 0, play: async () => { playCalls++ } }
  const { pipeline, send, update, init, picture } = mediaFixture({
    get currentTime() { return video.currentTime },
    set currentTime(time) { video.currentTime = time },
    play: video.play,
  }, {
    buffered: { length: 1, start: () => 0.05, end: () => end },
    appendBuffer: bytes => { sizes.push(bytes.length) },
  }, { fps: 30, behind: 100, start: 4, group: 2, duration: 'long', jump: 'off', steer: 'off' })
  send(1, true)
  assert.deepEqual(sizes, [])
  send(2, false)
  end = 0.05 + 2 / 30
  update()
  assert.deepEqual(sizes, [init.length + 2 * picture.length])
  assert.equal(playCalls, 0)
  send(3, false)
  send(4, false)
  end = 0.05 + 4 / 30
  update()
  assert.deepEqual(sizes, [init.length + 2 * picture.length, 2 * picture.length])
  assert.equal(playCalls, 1)
  assert.equal(video.currentTime, 0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pipeline.state().play, 'accepted')
  pipeline.close()
})

test('MSE catch-up learns a late rate change and stops even when no pieces arrive', () => {
  const timers = new Map()
  const changes = []
  let now = 0, serial = 0, media = 0, live = 950, actual = 1, requested
  const clock = {
    now: () => now,
    setTimeout(fn, delay) { timers.set(++serial, { fn, at: now + delay }); return serial },
    clearTimeout: id => timers.delete(id),
  }
  const player = {
    get currentTime() { return Math.floor(media / 50) / 20 },
    set playbackRate(rate) {
      changes.push([now, rate])
      const delay = changes.length === 1 ? 100 : 300
      clock.setTimeout(() => { if (rate !== 1.06) actual = rate }, delay)
    },
  }
  const controller = catchUp.create(player, {
    target: 150, pace: 2, floor: 60, slack: 35,
    onRate: rate => { requested = rate },
  }, clock)
  function tick(until, sample = true) {
    while (now < until) {
      now += 10
      media += 10 * actual
      live += 10
      for (const [id, timer] of timers) {
        if (now >= timer.at) { timers.delete(id); timer.fn() }
      }
      if (sample) controller.observe(live - player.currentTime * 1000)
    }
  }
  controller.observe(live)
  assert.equal(requested, 2)
  tick(180, false)
  assert.deepEqual(changes, [[0, 2], [180, 1]], 'the stop must not wait for an append')
  tick(520)
  assert.equal(requested, 1, 'the player has time to settle at 1x')
  tick(850)
  assert.equal(changes[2][1], 2)
  assert.equal(changes[3][1], 1)
  assert.ok(changes[3][0] - changes[2][0] < 300, 'the measured overshoot shortens the next burst')
  assert.equal(controller.status()[0][0], 150)
  tick(4000)
  assert.equal(requested, 1)
  assert.ok(controller.status()[0][1] !== null, 'the player reached its target')
  assert.ok(changes.every(([, rate]) => rate === 2 || rate === 1))
  controller.close()
})

test('MSE catch-up holds at 1x, protects the floor, and raises the target after waiting', () => {
  let now = 0
  const rates = []
  const controller = catchUp.create({ set playbackRate(rate) { rates.push(rate) } }, {
    target: 150, pace: 1.25, floor: 70, slack: 30,
  }, {
    now: () => now, setTimeout: () => 1, clearTimeout() {},
  })
  controller.observe(65)
  assert.equal(controller.reached(), false)
  controller.observe(150)
  now = 10000
  controller.observe(150)
  assert.equal(controller.status()[0][2], 10000)
  assert.deepEqual(rates, [])
  controller.observe(420)
  assert.deepEqual(rates, [1.25])
  controller.waiting()
  assert.deepEqual(rates, [1.25, 1])
  assert.equal(controller.status().at(-1)[0], 200)
  controller.observe(420)
  assert.deepEqual(rates, [1.25, 1])
  controller.playing()
  controller.observe(200)
  now += 19990
  controller.observe(200)
  assert.equal(controller.status().at(-1)[0], 200)
  now += 10
  controller.observe(150)
  assert.equal(controller.status().at(-1)[0], 150)
  controller.close()
})

test('for a game the video goes no further behind than it may, and comes nearer soon', () => {
  let now = 0
  const controller = catchUp.create({}, { target: 150, pace: 2, floor: 60, slack: 35, most: 300, calm: 4000 },
    { now: () => now, setTimeout: () => 1, clearTimeout() {} })
  const target = () => controller.status().at(-1)[0]
  controller.observe(150)
  for (const expected of [200, 300, 300, 300]) {
    controller.waiting()
    controller.playing()
    assert.equal(target(), expected)
  }
  now = 3990
  controller.observe(300)
  assert.equal(target(), 300)
  for (const expected of [200, 150, 150]) {
    now += 4000
    controller.observe(150)
    assert.equal(target(), expected)
  }
  controller.close()
})

test('a picture that came late stands for the ones that are missing, and what follows it is next', () => {
  const appends = []
  const fixture = mediaFixture({ currentTime: 0 }, { buffered: { length: 0 }, appendBuffer: bytes => appends.push(bytes.length) })
  const { media, pipeline, packets, picture, init, signals, update } = fixture
  const data = { readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }
  const send = (id, frameId, long, key) => {
    packets.length = 0
    assert.ok(media.send(data, id, frameId, picture, key ? init : null, 0x42002a, [1, id], long))
    for (const packet of packets) pipeline.part(packet)
    update()
  }
  send(1, 11, 1, true)
  signals.length = 0
  send(2, 12, 4)
  send(6, 16, 1)
  assert.equal(appends.length, 3)
  const shown = [0, 1, 2, 3, 4, 5].map(n => pipeline.timing((n + 0.5) / 60, 0, null, true))
  assert.deepEqual(shown.map(({ id, moment }) => [id, moment[1]]), [[11, 1], [12, 2], [12, 2], [12, 2], [12, 2], [16, 6]])
  assert.deepEqual(signals, []) // Nothing was lost, so it doesn't ask for anything.
  for (const long of [0, 31]) { const wrong = packets[0].slice(0); new DataView(wrong).setUint8(28, long); assert.equal(media.pieceHeader(wrong), null) }
  pipeline.close()
})

// The sender with a made-up encoder that gives a picture back when it's told to.
test('an encoder that is behind gets no picture twice and never more than three, and the video is still as long as the game', async () => {
  const at = ms => ms * 60 / 1000, encoded = [], sent = []
  let output = null, channels = [], now = 0
  class VideoEncoder {
    static async isConfigSupported() { return { supported: true } }
    constructor(options) { output = options.output }
    configure() {}
    encode({ timestamp }, { keyFrame }) { encoded.push({ timestamp, keyFrame }) }
  }
  class RTCPeerConnection {
    iceGatheringState = 'complete'
    localDescription = { sdp: 'mine' }
    createDataChannel(label) { const channel = { label, readyState: 'open', bufferedAmount: 0, send() {} }; channels.push(channel); return channel }
    async createOffer() {}
    async setLocalDescription() {}
  }
  const scope = { Map, Math, Uint8Array, Number, Error, console, VideoEncoder, RTCPeerConnection, performance: { now: () => now }, setTimeout() {}, clearTimeout() {},
    VideoFrame: class { constructor(_, { timestamp }) { this.timestamp = timestamp } close() {} } }
  scope.window = { VideoEncoder,
    HafaStageMp4: { lowDelayConfig: () => ({ codec: 'avc1.42002a' }), init: () => new Uint8Array(1), lowDelaySample: data => ({ data, idr: true }), fragment: (id, data, key, fps, long) => ({ id, long }) },
    HafaStageMedia: { send: (_, id, frameId, piece, init, codec, moment, long) => { sent.push({ id, frameId, moment, long, piece }); return true } } }
  runInNewContext(readFileSync(new URL('./stage/show-video.js', import.meta.url), 'utf8'), scope)
  const video = scope.window.HafaShowVideo.create({ width: 1920, height: 1080, offer() {}, broke: word => assert.fail(word) })
  await new Promise(resolve => setImmediate(resolve))
  channels.forEach(channel => channel.onopen())
  const give = () => output({ timestamp: encoded[sent.length].timestamp, byteLength: 1, copyTo() {} }, { decoderConfig: { description: 1 } })
  // Sixty pictures a second come, and it has time for every other one.
  for (let n = 0; n < 120; n++) {
    now = n * 1000 / 60
    video.picture({}, now, [1, n])
    if (n % 2) give()
    assert.ok(encoded.length - sent.length <= 3)
  }
  while (sent.length < encoded.length) give()
  assert.ok(encoded.length <= 64, `${encoded.length} in two seconds`)
  assert.equal(new Set(encoded.map(({ timestamp }) => timestamp)).size, encoded.length)
  const long = sent.reduce((sum, one) => sum + one.long, 0)
  assert.ok(Math.abs(long - at(2_000)) <= 2, `${long} pictures' time`)
  sent.forEach((one, i) => { // Each one begins where the one before it ends, and is the newest there was.
    assert.equal(one.id, 1 + sent.slice(0, i).reduce((sum, { long }) => sum + long, 0))
    assert.equal(one.moment[1], one.id + one.long - 2)
    assert.deepEqual(one.piece, { id: one.id, long: one.long })
  })
  assert.ok(video.stats.filled > 40 && video.stats.left > 40)
  video.begin()
  assert.deepEqual({ ...video.stats, encode: video.stats.encode.length, queue: video.stats.queue.length },
    { sent: 0, filled: 0, left: 0, full: 0, fullMost: 0, refused: 0, keyWaits: 0, asked: 0, keys: 0, rate: 10_000, queue: 0, encode: 0, turns: 0 })
})

// The sender and its own packets, with an encoder whose pictures are as big as its bitrate says (a whole one four times that), and a line that
// takes away what it's given at the rate it's told, in bits a second.
async function onLine(play) {
  const encoded = [], bitrates = [], sent = [], channels = [], silent = [], timers = []
  let output = null, now = 0, bitrate = 0
  class VideoEncoder {
    static async isConfigSupported() { return { supported: true } }
    constructor(options) { output = options.output }
    configure(config) { bitrates.push(bitrate = config.bitrate) }
    encode({ timestamp }, { keyFrame }) {
      encoded.push({ keyFrame })
      output({ timestamp, byteLength: bitrate / 480 * (keyFrame ? 4 : 1), copyTo() {} }, { decoderConfig: { description: 1 } })
    }
  }
  class RTCPeerConnection {
    iceGatheringState = 'complete'
    localDescription = { sdp: 'mine' }
    createDataChannel(label, options) {
      const channel = { label, options, readyState: 'open', bufferedAmount: 0, asked: 0, send(packet) { if (packet === '["there"]') { this.asked++; return } this.bufferedAmount += packet.byteLength; this.sent = media.pieceHeader(packet); sent.push(this.sent) } }
      channels.push(channel)
      return channel
    }
    async createOffer() {}
    async setLocalDescription() {}
    close() {}
  }
  const scope = { Map, Math, ArrayBuffer, DataView, Uint8Array, Number, Error, console, VideoEncoder, RTCPeerConnection, performance: { now: () => now }, setTimeout(run, ms) { timers.push({ at: now + ms, run }) }, clearTimeout() {},
    VideoFrame: class { constructor(_, { timestamp }) { this.timestamp = timestamp } close() {} } }
  scope.window = { VideoEncoder, HafaStageWire: wire,
    HafaStageMp4: { lowDelayConfig: () => ({ codec: 'avc1.42002a' }), init: () => new Uint8Array(8), lowDelaySample: data => ({ data, idr: encoded.at(-1).keyFrame }), fragment: (_, data) => data } }
  for (const file of ['catch-up', 'media', 'show-video']) runInNewContext(readFileSync(new URL(`./stage/${file}.js`, import.meta.url), 'utf8'), scope)
  const media = scope.window.HafaStageMedia
  const video = scope.window.HafaShowVideo.create({ width: 1920, height: 1080, offer() {}, silent: yes => silent.push(yes), broke: word => assert.fail(word) })
  await new Promise(resolve => setImmediate(resolve))
  channels.forEach(channel => channel.onopen())
  const data = channels.find(({ label }) => label === 'video'), lines = [0, 2].map(i => ({ control: channels[i], video: channels[i + 1] }))
  let step = 0
  await play({ video, encoded, bitrates, data, sent, lines, silent,
    // So many ms of the game, with so much room on the line, and the TV answers on these of the two lines.
    pass(ms, rate, answers = [0]) {
      for (const end = step + ms * 60 / 1000; step < end; step++) {
        now = step * 1000 / 60
        for (const due of timers.filter(({ at }) => at <= now)) { timers.splice(timers.indexOf(due), 1); due.run() }
        for (const i of answers) lines[i].control.onmessage({ data: '["here"]' })
        for (const { video } of lines) video.bufferedAmount = Math.max(0, video.bufferedAmount - rate / 480)
        video.picture({}, now, [1, step])
      }
    },
  })
}

test('a line that is full takes no picture that needs a whole one after it, and the video is as long as the game', () => onLine(({ video, encoded, data, sent, pass }) => {
  assert.equal(data.options.maxRetransmits, undefined) // What the encoder built on goes out until it's there.
  pass(1_000, 40e6)
  const before = encoded.length
  for (let n = 0; n < 6; n++) { pass(n === 5 ? 260 : 100, 0); pass(400, 40e6) } // The Wi-Fi is away, and then there's room again.
  const { full, fullMost, refused, keyWaits, keys } = video.stats
  assert.deepEqual([refused, keyWaits, keys], [0, 0, 1], JSON.stringify(video.stats))
  assert.ok(full > 0 && fullMost < 10 && encoded.length - before > 150, JSON.stringify([full, fullMost, encoded.length - before]))
  const { id, long, moment } = sent.at(-1)
  assert.ok(Math.abs(id + long - 1 - moment[1]) <= 2, JSON.stringify([id, long, moment])) // No time of the game is missing in it.
}))

test('on a line with less room the pictures get smaller, not fewer, and bigger again when there is room, without a whole one for it', () => onLine(({ video, encoded, bitrates, pass }) => {
  pass(3_000, 40e6)
  assert.deepEqual(bitrates, [10e6])
  pass(8_000, 6e6)
  assert.ok(bitrates.at(-1) < 6e6 && bitrates.at(-1) >= 4e6, String(bitrates))
  const before = encoded.length
  pass(3_000, 6e6)
  assert.ok(encoded.length - before >= 178, `${encoded.length - before} of 180`)
  pass(60_000, 40e6)
  assert.equal(bitrates.at(-1), 10e6)
  const { asked, refused } = video.stats
  assert.deepEqual([asked, refused], [0, 0])
  assert.ok(encoded.filter(({ keyFrame }) => keyFrame).length <= 1 + 74 / 5, 'whole pictures')
  // And never smaller than one can look at.
  pass(20_000, 1e6)
  assert.equal(Math.min(...bitrates), 4e6)
  // The next run counts for itself, and in whole numbers, or the server throws its whole line away.
  pass(300, 0)
  assert.ok(video.stats.fullMost > 1)
  pass(44_000, 40e6)
  assert.ok(bitrates.at(-1) % 1000, 'a rate that is no whole number of kbit/s')
  pass(260, 0)
  video.begin()
  assert.equal(video.stats.rate, Math.round(bitrates.at(-1) / 1000))
  pass(17, 0)
  assert.ok(video.stats.fullMost <= 2, String(video.stats.fullMost))
}))

test('after a hole the pictures go on over the line that answers first, from a whole one, and nobody is taken to see anything meanwhile', () => onLine(({ video, sent, lines, silent, bitrates, pass }) => {
  pass(1_000, 40e6, [0, 1])
  assert.ok(lines.every(({ control }) => control.asked > 10 && control.asked < 20), 'a word now and then on each')
  assert.equal(lines[1].video.sent, undefined)
  pass(1_300, 0, [])
  assert.deepEqual(silent, [true]) // Once, and long before the TV could have said it.
  const last = sent.at(-1)
  pass(100, 0, [1]) // The browser won't try the old one again for a while.
  assert.deepEqual(silent, [true, false])
  const first = sent.find(one => one.turn === 1)
  assert.ok(first.init > 0 && first.id === last.id + last.long, JSON.stringify([last, first]))
  assert.equal(lines[1].video.sent.turn, 1)
  assert.equal(lines[0].video.sent.turn, 0)
  pass(1_000, 40e6, [0, 1]) // It's back too, and stays the one that is ready.
  assert.deepEqual([lines[0].video.sent.turn, video.stats.turns, video.stats.keyWaits], [0, 1, 0])
  assert.deepEqual(bitrates, [10e6]) // A hole is no reason for a smaller picture.
  pass(700, 0, [0])
  assert.deepEqual([lines[0].video.sent.turn, video.stats.turns], [2, 2])
}))

test('as long as the line with the pictures answers, or gets any away, they stay on it, and when the other one ends nothing happens', () => onLine(({ video, lines, silent, pass }) => {
  pass(2_000, 40e6, [0, 1])
  pass(3_000, 3e6, [1]) // Hardly any room, so the answers are late too.
  pass(240, 0, [])
  pass(1_000, 40e6, [0, 1])
  lines[1].video.onclose()
  lines[1].control.onclose()
  pass(1_000, 40e6, [0])
  pass(800, 0, [])
  pass(500, 40e6, [0])
  assert.deepEqual([video.stats.turns, video.isOn(), silent], [0, true, [true, false]])
  lines[0].video.onclose()
  assert.equal(video.isOn(), false)
}))

test('a made-up hole keeps everything back, and then it is like after a real one: the other line answers first', () => onLine(({ video, sent, lines, silent, pass }) => {
  pass(500, 40e6, [0, 1])
  const before = sent.length
  video.hole(1_000)
  pass(950, 40e6, [0, 1])
  assert.deepEqual([sent.length, silent], [before, [true]])
  pass(200, 40e6, [0, 1])
  assert.deepEqual([silent, video.stats.turns, sent.at(-1).turn], [[true, false], 1, 1])
  pass(1_000, 40e6, [0, 1])
  assert.ok(sent.some(({ turn, id }) => turn === 0 && id > sent[before - 1].id), 'what was kept back comes too')
  assert.equal(lines[1].video.sent.turn, 1)
}))

const GAME = { most: 200, calm: 4_000, fps: 60, behind: 150, floor: 60, pace: 2, start: 30, jump: 'on', steer: 'off', duration: 'live', group: 1, catch: 'rate', patience: 1_000, resume: 80, brake: 50, way: 'brake' }

test('a player for a game waits for a piece that is late and then has them all, and asks for a whole picture only when it never comes', () => {
  const appends = []
  const { media, pipeline, packets, picture, init, signals, update, timeout, time } = mediaFixture({ currentTime: 0 },
    { buffered: { length: 0 }, appendBuffer: bytes => appends.push(bytes.length) }, GAME)
  const data = { readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }
  const made = (id, key) => { packets.length = 0; assert.ok(media.send(data, id, id, picture, key ? init : null, 0x42002a)); return packets.slice() }
  const give = list => list.forEach(packet => pipeline.part(packet))
  give(made(1, true))
  update()
  signals.length = 0
  const { asked } = pipeline.state() // For the first one.
  const late = made(2)
  give(late.slice(1))
  for (let id = 3; id <= 50; id++) { time(id * 16); give(made(id, id === 30)) }
  timeout()
  assert.deepEqual([appends.length, signals], [1, []])
  assert.ok(pipeline.reserve().missing > 700)
  give(late.slice(0, 1))
  while (appends.length < 50) { const { length } = appends; update(); assert.ok(appends.length > length, `only ${length}`) }
  assert.deepEqual([pipeline.state().asked - asked, pipeline.state().givenUp, pipeline.reserve().missing], [0, 0, 0])
  give(made(52))
  give(made(53))
  time(1_700)
  timeout()
  assert.deepEqual(signals, [])
  time(1_900)
  timeout()
  assert.deepEqual([signals, pipeline.state().asked - asked], [[['key']], 1])
  pipeline.close()
})

test('a player for a game throws nothing away that what it still shows is made from, and after it ran dry it goes on with less than it had', () => {
  const removed = [], calls = [], listeners = {}
  let end = 0
  const video = { currentTime: 0, playbackRate: 1, seeking: false, paused: false, play: async () => { calls.push('play') }, pause() { calls.push('pause') } }
  const fixture = mediaFixture(video, { buffered: { length: 1, start: () => 0, end: () => end }, appendBuffer() {}, remove: (from, to) => removed.push(to) }, GAME, listeners)
  const { pipeline, send, update, time, timeout } = fixture
  for (let id = 1; id <= 480; id++) {
    time(id * 1000 / 60)
    send(id, id % 300 === 1)
    end = id / 60
    video.currentTime = Math.max(0, end - 0.15)
    pipeline.timing(video.currentTime, 0, null, true)
    update()
    timeout()
  }
  assert.ok(removed.length > 0)
  for (const to of removed) assert.ok(to <= 5 && to > 4.99, String(removed)) // Just before the whole picture at 5 s.
  calls.length = 0
  video.currentTime = end
  listeners.waiting()
  assert.deepEqual(calls, ['pause'])
  for (let id = 481; calls.length < 2 && id < 520; id++) { send(id); end = id / 60; update() }
  assert.equal(calls[1], 'play')
  assert.ok(Math.abs((end - video.currentTime) * 1000 - 80) < 17, String((end - video.currentTime) * 1000))
  pipeline.close()
})

// A game's player with a made-up video: its clock goes on by itself while there's something to play, and with `needs`, when it ran dry it waits for so
// many ms of video, as a TV's does. `came(...)`: a picture came, and is put in. `list`: when each one begins and how long it stands, in ms.
function gamePlayer(settings = {}, needs = 0) {
  const calls = [], list = [], removed = [], timers = [], listeners = {}
  const packets = [], update = {}
  let now = 0, end = 0, isDry = true, out = null
  class Source {
    static isTypeSupported() { return true }
    readyState = 'open'
    addEventListener() {}
    addSourceBuffer() {
      return { buffered: { length: 1, start: () => 0, end: () => end / 1000 }, remove: (_, to) => removed.push(to), addEventListener(name, run) { update[name] = run },
        appendBuffer(bytes) {
          const box = new DataView(bytes.buffer, bytes.byteOffset + (list.length ? 0 : 2))
          list.push([Math.round(box.getUint32(60) / 90), Math.round(box.getUint32(84) / 90)])
          assert.equal(list.at(-1)[0], Math.round(end), 'one right behind the other')
          end = (box.getUint32(60) + box.getUint32(84)) / 90
          out = update.updateend
        } }
    }
  }
  const video = { currentTime: 0, playbackRate: 1, seeking: false, paused: true, removeAttribute() {}, load() {}, removeEventListener() {}, addEventListener(name, run) { listeners[name] = run },
    async play() { calls.push(['play', now]); video.paused = false; if (!isDry) listeners.playing() }, pause() { calls.push(['pause', now]); video.paused = true } }
  const scope = { ArrayBuffer, DataView, Uint8Array, MediaSource: Source, URL: { createObjectURL() {}, revokeObjectURL() {} }, performance: { now: () => now },
    window: { MediaSource: Source, HafaStageWire: { ...wire, send() {} } }, setInterval(run) { timers.push({ at: 35, run, every: 35 }) }, clearInterval() {},
    setTimeout(run, ms) { const one = { at: now + ms, run }; timers.push(one); return one }, clearTimeout(one) { if (timers.includes(one)) timers.splice(timers.indexOf(one), 1) } }
  runInNewContext(catchUpSource, scope)
  runInNewContext(readFileSync(new URL('./stage/media.js', import.meta.url), 'utf8'), scope)
  const media = scope.window.HafaStageMedia, player = media.open(video, null, () => assert.fail('it broke'), { ...GAME, ...settings })
  let id = 1
  const settle = () => { while (out) { const run = out; out = null; run() } }
  return {
    player, video, calls, list, removed, left: () => end - video.currentTime * 1000,
    came({ long = 1, turn = 0, key = id === 1, skip = 0 } = {}) {
      id += skip
      packets.length = 0
      assert.ok(media.send({ readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }, id, id, new Uint8Array(200), key ? Uint8Array.of(1, 2) : null, 0x42002a, [7, id], long, turn))
      id += long
      for (const packet of packets) player.part(packet)
      settle()
    },
    // So many ms, and with `live` a picture every 60th of a second.
    pass(ms, live = false) {
      for (const until = now + ms; now < until;) {
        now++
        if (!video.paused) {
          if (isDry && end - video.currentTime * 1000 >= needs) { isDry = false; listeners.playing() }
          if (!isDry) video.currentTime = Math.min(end / 1000, video.currentTime + video.playbackRate / 1000)
          if (!isDry && end - video.currentTime * 1000 < 1) { isDry = true; listeners.waiting() }
        }
        player.timing(video.currentTime, now, null, true)
        for (const one of timers.filter(({ at }) => at <= now)) { if (one.every) one.at += one.every; else timers.splice(timers.indexOf(one), 1); one.run() }
        if (live && Math.floor(now * 60 / 1000) > Math.floor((now - 1) * 60 / 1000)) this.came()
      }
    },
  }
}

test('the player of a game waits before it runs dry, and goes on with the first picture after the hole, also on a TV that then needs a second of video', () => {
  for (const needs of [0, 1_000]) {
    const p = gamePlayer({}, needs)
    p.pass(6_000, true)
    assert.ok(p.left() > 100 && p.left() < 240, `${p.left()} ms in hand`)
    p.calls.length = 0
    p.pass(1_300)
    assert.deepEqual([p.calls.map(([what]) => what), p.player.state().waits, p.left() > 20 && p.left() <= 50], [['pause'], 0, true], `needs ${needs}: ${p.left()}`)
    const head = p.video.currentTime
    p.came({ long: 18, turn: 1, key: true })
    p.pass(40, true)
    assert.ok(p.video.currentTime > head + 0.03)
    assert.equal(p.calls.at(-1)[0], 'play')
    p.pass(300, true)
    assert.deepEqual([p.player.state().waits, p.player.state().jumps, p.player.timing(p.video.currentTime, 0, null, true).moment[1] > 380], [0, 0, true])
  }
})

test('old pictures that come after a hole are shown for half their time, and one that stands for others only as long as there is nothing newer', () => {
  const p = gamePlayer()
  p.pass(6_000, true)
  p.pass(400)
  const before = p.list.length
  for (let n = 0; n < 24; n++) p.came()
  const old = p.list.slice(before).map(([, ms]) => ms)
  assert.ok(old.slice(0, 8).every(ms => ms === 17) && old.slice(-6).every(ms => ms === 8), String(old))
  p.came({ long: 18 })
  assert.equal(p.list.at(-1)[1], 17) // It's late enough as it is.
  p.pass(1_500, true)
  assert.ok(p.left() < 250, `${p.left()} ms behind`)
  p.pass(100) // Three pictures' time was too much for the encoder.
  p.came({ long: 6 })
  assert.ok(Math.abs(p.list.at(-1)[1] - 100) < 30, `stands for ${p.list.at(-1)[1]} ms`)
})

test('with a new turn nothing that is missing from before is waited for, nothing is jumped over, and what still comes of it is not shown', () => {
  const p = gamePlayer()
  p.pass(3_000, true)
  p.came({ skip: 1 })
  p.came()
  const { length } = p.list
  p.pass(20)
  assert.equal(p.list.length, length) // One is missing.
  p.came({ skip: 3, turn: 1, key: true })
  assert.equal(p.list.length, length + 1)
  p.came({ turn: 1 })
  assert.deepEqual([p.list.length, p.player.state().jumps, p.player.state().givenUp], [length + 2, 0, 0])
})

test('a TV that needs a second of video after it ran dry has one picture for it, and nothing is made up for another or when a demo says so', () => {
  const hole = (way, needs) => {
    const p = gamePlayer({ way }, needs)
    p.pass(6_000, true)
    p.pass(600)
    assert.equal(p.player.state().waits, 1, way)
    const head = p.video.currentTime
    p.came({ long: 18, turn: 1, key: true })
    const [, ms] = p.list.at(-1)
    let after = 0
    while (p.video.currentTime <= head + 0.01) { p.pass(10, true); after += 10; assert.ok(after < 3_000) }
    p.pass(2_500, true)
    return [ms, after, p.left() < 260]
  }
  const [slow, other, waits] = [hole('hold', 1_000), hole('hold', 0), hole('wait', 1_000)]
  assert.ok(slow[0] >= 1_000 && slow[1] <= 40, String(slow))
  assert.ok(other[0] < 300 && other[1] <= 40, String(other))
  assert.ok(waits[0] === 300 && waits[1] > 600, String(waits)) // As it was on the TV: evidence/p30.10.
  assert.ok(slow[2], 'it caught up')
})

test('a picture keeps its moment of the game on its way to the TV, and the video goes on behind a hole once it has enough', () => {
  let ranges = [[0, 0]]
  const video = { currentTime: 0, seeking: false }
  const fixture = mediaFixture(video, {
    buffered: { get length() { return ranges.length }, start: i => ranges[i][0], end: i => ranges[i][1] }, appendBuffer() {}, remove() {},
  }, { fps: 60, behind: 150, floor: 60, pace: 2, start: 30, jump: 'on', steer: 'off', duration: 'live', group: 1, catch: 'rate' })
  const { media, pipeline, packets, picture, init, update } = fixture
  const data = { readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }
  assert.ok(media.send(data, 1, 1, picture, init, 0x42002a, [70_000, 1234.56]))
  assert.deepEqual(Array.from(media.pieceHeader(packets[0]).moment), [70_000, 1234.56])
  for (const packet of packets) pipeline.part(packet)
  update()
  ranges = [[0, 1 / 60]]
  assert.deepEqual(Array.from(pipeline.timing(0.001, 0, null, true).moment), [70_000, 1234.56])
  ranges = [[0, 1 / 60], [0.5, 0.6]]
  update()
  assert.equal(video.currentTime, 0)
  ranges = [[0, 1 / 60], [0.5, 0.66]]
  update()
  assert.equal(video.currentTime, 0.5)
  pipeline.close()
})

test('MSE motion meter separates real stalls from stepped media time and a one-second frame counter', () => {
  const meter = catchUp.meter()
  const quality = at => ({ totalVideoFrames: 60 * Math.floor(at / 1000), droppedVideoFrames: 0 })
  for (let at = 0; at <= 3000; at += 25) {
    meter.sample(at, Math.floor(at / 300) * 0.3, at, quality(at))
  }
  const playing = meter.status()
  assert.equal(playing.freezes, 0)
  assert.equal(playing.total, 180)
  assert.equal(playing.drops, 0)
  assert.deepEqual(Array.from(wire.bounds(playing.counterSteps)), [1000, 1000, 1000])
  assert.deepEqual(Array.from(wire.bounds(playing.timeSteps)), [300, 300, 300])
  meter.waiting(3050)
  for (let at = 3025; at <= 3525; at += 25) meter.sample(at, 3, at, quality(at))
  assert.equal(meter.status().freezes, 1)
  assert.ok(meter.status().worst >= 450)
  meter.playing()
  meter.sample(3550, 3.04, 3550, quality(3550))
  for (let at = 3575; at < 4500; at += 25) meter.sample(at, 3.04, 3550, quality(at))
  assert.equal(meter.status().freezes, 1, 'a stopped source does not count as a TV freeze')

  for (let at = 4500; at < 4700; at += 25) meter.sample(at, 3.04, at, quality(at))
  assert.equal(meter.status().freezes, 2, 'arriving pieces without advancing media time count as a freeze')

  const coarse = catchUp.meter()
  for (let at = 0; at <= 3000; at += 25) {
    coarse.sample(at, Math.floor(at / 1000), at, quality(at))
  }
  assert.equal(coarse.status().freezes, 0, 'the first coarse media-time step does not look like a freeze')
})

test('MSE polling rounds down, catches at double rate and records drops during catch-up', () => {
  let drops = 0
  const video = { currentTime: 0, playbackRate: 1,
    getVideoPlaybackQuality: () => ({ droppedVideoFrames: drops }),
  }
  const { pipeline, send, update, timeout, stopBurst, signals } = mediaFixture(video, {
    buffered: { length: 1, start: () => 0, end: () => 1 },
    appendBuffer() {}, remove() {},
  }, { fps: 60, behind: 200, start: 2, group: 1, duration: 'live', jump: 'on', steer: 'on', catch: 'rate' })
  send(1, true, 3)
  send(2, false, 5)
  send(30, true, 30)
  update()
  assert.equal(pipeline.timing(0.014, 100, null, true).id, 3)
  timeout()
  assert.equal(video.playbackRate, 2)
  drops = 4
  stopBurst()
  assert.equal(video.playbackRate, 1)
  drops = 6
  pipeline.report()
  assert.equal(signals.findLast(row => row[0] === 'playback')[4], 4)
  pipeline.close()
})

test('MSE jump catch-up seeks once to a buffered key picture at the requested lag', () => {
  const seeks = []
  let head = 0
  const video = { playbackRate: 1, get currentTime() { return head },
    set currentTime(value) { seeks.push(value); head = value },
  }
  const { pipeline, send, update } = mediaFixture(video, {
    buffered: { length: 1, start: () => 0, end: () => 1 },
    appendBuffer() {}, remove() {},
  }, { fps: 60, behind: 500, start: 2, group: 1, duration: 'live', jump: 'on', steer: 'off', catch: 'jump' })
  for (let id = 1; id <= 60; id++) {
    send(id, (id - 1) % 15 === 0)
    update()
  }
  head = 0.1
  pipeline.timing(head, 100, null, true)
  update()
  update()
  assert.deepEqual(seeks, [0.5])
  pipeline.close()
})

for (const polled of [false, true]) test(`the TV inactivity timer follows ${polled ? 'polled' : 'callback'} pictures and keeps the absolute deadline`, async () => {
  const callbacks = new Map()
  let timer = 0, now = 0, frame, animation, returned = 0
  let totalVideoFrames = 0, droppedVideoFrames = 0
  const reports = []
  const parent = { removeChild() {} }
  const body = { appendChild() {}, insertBefore() {} }
  const listeners = {}
  const video = { parentNode: parent, readyState: 2, videoWidth: 1280,
    setAttribute() {}, addEventListener(name, fn) { listeners[name] = fn }, pause() {}, cancelVideoFrameCallback() {},
    requestVideoFrameCallback: handler => { frame = handler },
    getVideoPlaybackQuality: () => ({ totalVideoFrames, droppedVideoFrames }),
  }
  class Peer {
    iceGatheringState = 'complete'
    async setRemoteDescription() {}
    async createAnswer() { return { sdp: 'fixture' } }
    async setLocalDescription(description) { this.localDescription = description }
    close() {}
  }
  const wire = { send(_, row) { if (row[0] === 'frame') reports.push(row) },
    json: async path => path.endsWith('/offer') ? { phase: 0, mode: 'mse', sdp: 'fixture' } : {} }
  const window = { HafaStageWire: wire }
  const scope = { window, RTCPeerConnection: Peer, performance: { now: () => now },
    document: { body, createElement: tag => tag === 'video' ? video : { setAttribute() {}, parentNode: parent, getContext: () => ({}) } },
    setTimeout: (fn, after) => { callbacks.set(++timer, { fn, after }); return timer },
    clearTimeout: id => callbacks.delete(id), clearInterval() {},
    requestAnimationFrame: callback => { animation = callback }, cancelAnimationFrame() {},
  }
  runInNewContext(readFileSync(new URL('./stage/receiver.js', import.meta.url), 'utf8'), scope)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  window.HafaTvStage.start('', 60000, () => { returned++ }, '/fixture')
  await settle()
  assert.ok([...callbacks.values()].some(entry => entry.after === 57000))
  async function poll(at) {
    now = at
    const [id, entry] = [...callbacks].find(([, item]) => item.after === 160)
    callbacks.delete(id)
    entry.fn()
    await settle()
  }
  now = 6500
  listeners.playing()
  if (polled) {
    now += 300
    const [id, entry] = [...callbacks].find(([, item]) => item.after === 300)
    callbacks.delete(id)
    entry.fn()
    totalVideoFrames = 15
    droppedVideoFrames = 3
    animation(now)
    assert.equal(reports[0][12], 'polled')
    assert.equal(reports[0][13], 12)
  } else frame(now, { presentedFrames: 1, presentationTime: now })
  await poll(19500)
  assert.equal(returned, 0)
  now = 21000
  if (polled) {
    totalVideoFrames++
    droppedVideoFrames++
    animation(now)
    assert.equal(reports.length, 1, 'A dropped picture must not refresh the inactivity clock')
    totalVideoFrames++
    animation(now)
    assert.equal(reports[1][13], 13)
  } else frame(now, { presentedFrames: 2, presentationTime: now })
  await poll(38500)
  assert.equal(returned, 0)
  await poll(39100)
  assert.equal(returned, 1)
})

test('stage timings count a leading freeze and a tail freeze against the sent window', () => {
  const interval = 1000 / 60
  const phase = {
    firstSent: 100, lastSent: 100 + 152 * interval,
    firstSeen: 100, lastSeen: 100 + 86 * interval,
    shown: 87, gaps: Array(86).fill(interval), freezes: 0,
  }
  const tail = wire.phaseTiming(phase)
  assert.equal(tail.fps10, 341)
  assert.equal(tail.freezes, 1)
  assert.deepEqual(Array.from(tail.gaps), [17, 17, 1100])
  assert.equal(tail.worst[1], phase.lastSeen)
  const head = wire.phaseTiming({ ...phase, firstSeen: phase.firstSeen + 1100, lastSeen: phase.lastSent })
  assert.equal(head.freezes, 1)
  assert.deepEqual(Array.from(head.gaps), [17, 17, 1100])
  assert.equal(head.worst[1], phase.firstSent)
  const empty = wire.phaseTiming({ ...phase, firstSeen: undefined, shown: 0, gaps: [] })
  assert.equal(empty.fps10, 0)
  assert.equal(empty.freezes, 1)
  assert.deepEqual(Array.from(empty.gaps), [2550, 2550, 2550])
})

test('stage logs the reported rate, clock RTT, decoder delay and playback corrections', () => {
  const row = {
    scene: 'pattern', status: 'ok', mode: 'mse', height: 720, rate: 6, stride: 0,
    sent: 174, shown: 72, fps10: 248, freezes: 0, dropped: 0, width: 1280, decodedHeight: 720,
    minWidth: 1280, minHeight: 720, reads: 0, jumps: 3, startup: 6500, steady: null, worstAt: 8200,
    seekLimit: 160, rateChanges: 8, clockRtt: 18, spsRewritten: 0, reorder: 0, dpb: 5,
    clock: 'polled', targetMs: 950, fastDrops: 1, prefillMs: null, gapRecovery: 180, pixels: 'black', pixelMs: null,
    decoder: 'unknown', encoder: 'unknown', decoderFrames10: [4, 9, 14],
    totalFrames: 76, waits: 1, counterStep: [1001, 1068], timeStep: [33, 50], holds: [[150, 950, 10000, 0]],
    e2e: null, ack: null, gaps: null, arrival: null, kbps: null, encode: null, line: null,
    buffer: null, decode: null, frameDecode: null, read: null, appendFrames10: null, head: null, jumpGap: null,
  }
  const line = stagePhase(row, DEFAULT_STAGE_PLAN[0])
  assert.match(line, /:sent=174:shown=72:fps10=248:/)
  assert.doesNotMatch(line, /presentedFps/)
  assert.match(line, /:clockRtt=18:jumps=3:seekLimit=160:rateChanges=8:/)
  assert.match(line, /:decoderFrames10=4,9,14:/)
  assert.match(line, /:waits=1:totalFrames=76:counterStep=1001,1068:timeStep=33,50:/)
  assert.equal(stagePhase({ ...row, holds: [[150, 'bad', 10000, 0]] }, DEFAULT_STAGE_PLAN[0]), null)
  assert.equal(stagePhase({ ...row, seekLimit: 1501 }, DEFAULT_STAGE_PLAN[0]), null)
})

test('Chromium 87 video stats use the track jitter counters and detect software fallback', () => {
  const track = { jitterBufferDelay: 0.1, jitterBufferEmittedCount: 8 }
  assert.equal(wire.jitterSource({}, track), track)
  const inbound = { jitterBufferDelay: 0.2, jitterBufferEmittedCount: 12 }
  assert.equal(wire.jitterSource(inbound, track), inbound)
  assert.match(wire.startFast('a=rtpmap:102 H264/90000\r\na=fmtp:102 packetization-mode=1;profile-level-id=42e01f\r\na=mid:0\r\n', 4),
    /profile-level-id=42e01f;x-google-start-bitrate=4000;x-google-min-bitrate=3000\r\na=mid:0\r\n$/)
  assert.equal(wire.hardware({ decoderImplementation: 'ExternalDecoder' }, 'decoder'), 'yes')
  assert.equal(wire.hardware({
    decoderImplementation: 'FFmpeg (fallback from: ExternalDecoder)', powerEfficientDecoder: true,
  }, 'decoder'), 'no')
})

test('a stage marker selects a single check but a visitor or an unsigned TV cannot start Chrome', async t => {
  const stateDir = prepare(t)
  let processes = 0
  const lines = []
  const house = await startTvServer({ config: { stateDir }, report: line => lines.push(line), options: {
    stageOptions: { chrome: '/no-stage-browser', onProcess: () => { processes++ } },
  } })
  t.after(() => house.close())
  const { screenOrigin, origin } = house.games
  const get = path => call(screenOrigin, path, { method: 'GET' })
  const denied = '/tv-stage/' + 'a'.repeat(32) + '/offer'
  assert.match((await get('/')).bytes.toString(), /stage-receiver\.js/)
  assert.equal((await get(denied)).status, 404)
  assert.equal((await call(origin, denied, { method: 'GET' })).status, 404)
  assert.equal((await house.sign('focus')).data.stage, undefined)
  house.matched()
  await until(() => house.games.screenController.getAttempt()?.matched, 'matched TV')
  const active = (await house.sign('pulse')).data
  assert.equal(active.stage, true)
  assert.equal(house.games.hub.getRoom(), null)
  assert.equal((await get(denied)).status, 404)
  assert.equal((await call(screenOrigin, '/tv-stage/' + active.check + '/answer', {
    body: { sdp: 'v=0\r\n' }, headers: { Origin: 'https://example.test' },
  })).status, 404)
  const leave = (reason, site = screenOrigin) => call(screenOrigin, '/tv-stage/' + active.check + '/leave', {
    body: { reason }, headers: { Origin: site },
  })
  assert.equal((await leave('back', 'https://example.test')).status, 404)
  assert.equal((await leave('invented')).status, 404)
  assert.equal((await leave('back')).status, 200)
  assert.equal((await leave('back')).status, 404)
  assert.equal(lines.filter(line => line === 'gamesStage:tv:back').length, 1)
  assert.equal(processes, 0)
  assert.equal((await house.sign('End game')).data.closing, true)
  await until(() => house.said.some(msg => msg.type === 'finish'), 'return to photos')
  house.tell({ type: 'open', attempt: '2'.repeat(32), tv: '127.0.0.1' })
  await until(() => house.said.some(msg => msg.type === 'armed' && msg.attempt === '2'.repeat(32)), 'ordinary opening')
  assert.doesNotMatch((await get('/')).bytes.toString(), /stage-receiver\.js/)
})

async function openStageFixture(t) {
  if (process.platform !== 'darwin' || !existsSync(CHROME)) { t.skip('requires Mac Chrome with Metal'); return null }
  const lan = Object.values(networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)
  if (!lan) { t.skip('requires a local IPv4 interface for the two peers'); return null }
  const browser = await openBrowser(t, { chrome: CHROME, args: [
    '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required',
    `--host-resolver-rules=MAP ${HOST} ${lan.address}`,
  ] })
  if (!browser) { t.skip('no receiver Chromium'); return null }
  track(browser.pid, 'claim', 'TV receiver Chromium')
  t.after(() => track(browser.pid, 'release'))
  const count = { started: 0, stopped: 0 }
  const stageOptions = {
    args: process.env.HAFA_SOUND === 'on' ? ['--mute-audio'] : [],
    onProcess: pid => {
      count.started++
      track(pid, 'claim', 'Muted Mac stage Chrome')
      assert.match(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }), /(?:^|\s)--mute-audio(?:\s|$)/)
    },
    onExit: pid => { count.stopped++; track(pid, 'release') },
  }
  return { browser, lan, count, stageOptions }
}

test('the signed TV plays a custom Stage plan with MSE, VP9, VP8 and matching H.264 tiles', { timeout: 90_000 }, async t => {
  const fixture = await openStageFixture(t)
  if (!fixture) return
  const { browser, lan, count, stageOptions } = fixture
  const lines = []
  const stateDir = prepare(t, JSON.stringify([
    // At 30 fps the local encoder can sustain the hold alongside the other browser.
    { catch: 'rate', behind: 150, floor: 60, seconds: 10, fps: 30, rate: 4, pace: 1.25, start: 15 },
    { height: 540, codec: 'high', fps: 30, duration: 'long', group: 3, behind: 200, start: 6, jump: 'off', steer: 'on',
      catch: 'prefill', gap: 150, seconds: 2 },
    { height: 1080, rate: 8, duration: 'long', start: 30, behind: 250, catch: 'jump', seconds: 2 },
    { path: 'rtc', codec: 'vp9', seconds: 2 },
    { path: 'rtc', tiles: 4, rate: 8, seconds: 2 },
    { path: 'rtc', codec: 'vp8', tiles: 2, height: 540, fps: 30, seconds: 2 },
  ]))
  const assets = loadTvScreenAssets({ screenDir: DEFAULT_SCREEN_DIR })
  const lantern = process.env.HAFA_STAGE_LANTERN_FIXTURE
  if (lantern) {
    for (const file of ['mesh.js', 'music.js', 'audio.js', 'world.js', 'scene.js']) {
      assets.set('/games/lantern/' + file, { type: 'text/javascript; charset=utf-8', bytes: readFileSync(join(lantern, file)) })
    }
  }
  const house = await startTvServer({
    tv: lan.address, config: { stateDir }, report: line => lines.push(line),
    options: {
      tvAssets: assets,
      address: () => ({ address: lan.address, netmask: lan.netmask }),
      allowedPeer: peer => peer === lan.address,
      stageOptions,
    },
  })
  t.after(() => house.close())
  const page = await browser.page({ width: 1280, height: 720, url: house.games.screenOrigin + '/' })
  await until(() => house.said.some(msg => msg.type === 'shown'), 'signed initial focus')
  // The affected TV advertises the method but MSE frames never call it.
  await page.run(`(() => {
    const original = HTMLVideoElement.prototype.requestVideoFrameCallback
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      return original.call(this, (now, metadata) => {
        if (!this.src.startsWith('blob:')) callback(now, metadata)
      })
    }
  })()`)
  assert.equal(count.started, 0)
  house.matched()
  try {
    await page.until('document.querySelector("video.tv-stage-video")?.videoWidth > 0', 'stage video', 19_000)
    if (process.env.HAFA_STAGE_PICTURE) await page.shot(process.env.HAFA_STAGE_PICTURE)
    await until(() => lines.some(line => line.startsWith('gamesStage:end:')), 'the bounded result', 58_000)
    await until(() => house.said.some(msg => msg.type === 'finish'), 'return to photos', 5000)
    const rows = lines.filter(line => /^gamesStage:(pattern|lantern):/.test(line))
    assert.equal(rows.length, 6)
    for (const row of rows) assert.match(row, /:shown=[1-9]\d*:.+:e2e=\d+,\d+,\d+:/)
    assert.deepEqual(rows.map(row => row.split(':').slice(2, 5).join(':')),
      ['720:4:path=mse', '540:6:path=mse', '1080:8:path=mse', '720:6:path=rtc', '720:8:path=rtc', '540:6:path=rtc'])
    for (const row of rows.slice(0, 3)) {
      assert.match(row, /:reads=0:.*:decoder=unknown:.*:reorder=0:dpb=\d+:/)
      assert.match(row, /:clockRtt=\d+:jumps=\d+:seekLimit=\d+:rateChanges=\d+:/)
      assert.match(row, /:clock=polled:.*:pixels=yes:pixelMs=\d+:/)
      assert.match(row, /:appendFrames10=\d+,\d+,\d+:decoderFrames10=unknown:head=\d+,\d+,\d+:/)
    }
    assert.match(rows[1], /:prefillMs=\d+:gapRecovery=/)
    assert.match(rows[3], /:stride=4:.*:reads=[1-9]\d*:/)
    for (const row of rows.slice(4)) assert.match(row, /:stride=1:.*:reads=[1-9]\d*:/)
    const reached = lines.flatMap(line => {
      const match = /^gamesStage:hold:part=1:target=(150|200):reached=\d+:held=(\d+)$/.exec(line)
      return match ? [{ target: Number(match[1]), held: Number(match[2]) }] : []
    })
    assert.ok(reached.some(row => row.held >= 10_000), 'Chrome held 150 ms or its first recovery target for ten seconds')
    if (!reached.some(row => row.target === 150 && row.held >= 10_000)) {
      assert.match(rows[0], /:waits=[1-9]\d*:/, 'a higher target requires a wait')
    }
    assert.match(rows[0], /:status=ok:.*:totalFrames=[1-9]\d*:counterStep=\d+,\d+:timeStep=\d+,\d+:/)
    assert.ok(lines.some(line => /^gamesStage:player:part=1:snapshots=1000,.*:events=.*playing.*:play=accepted:firstAppend=\d+:/.test(line)))
    assert.match(rows[3], /:codec=vp9:fps=60:tiles=1:/)
    assert.match(rows[4], /:codec=baseline:fps=60:tiles=4:/)
    assert.match(rows[5], /:codec=vp8:fps=30:tiles=2:/)
    assert.equal(lines.filter(line => line === 'gamesStage:answer-ready').length, 6)
    assert.match(lines.find(line => line.startsWith('gamesStage:end:')), /:ok:graphics=metal:codec=vp8:.*:flashes=20:clicks=20:/)
    assert.equal(count.started, 1)
    await until(() => count.stopped === 1, 'stage process shut down')
  } finally {
    t.diagnostic(lines.join('\n'))
  }
})

test('a failed Stage part leaves the next peer usable and Back returns to photos', { timeout: 70_000 }, async t => {
  const fixture = await openStageFixture(t)
  if (!fixture) return
  const { browser, lan, count, stageOptions } = fixture
  const earlyLines = []
  const early = await startTvServer({
    tv: lan.address, config: { stateDir: prepare(t, JSON.stringify([
      { start: 6, behind: 200, seconds: 2 }, { height: 540, fps: 30, rate: 4, start: 6, behind: 200, seconds: 2 }, {},
    ])) }, report: line => earlyLines.push(line),
    options: {
      address: () => ({ address: lan.address, netmask: lan.netmask }),
      allowedPeer: peer => peer === lan.address,
      stageOptions,
    },
  })
  try {
    const viewer = await browser.page({ width: 1280, height: 720, url: early.games.screenOrigin + '/' })
    await until(() => early.said.some(msg => msg.type === 'shown'), 'the TV to sign in again')
    // Deny the first MediaSource only. A failed part must leave the next peer usable.
    await viewer.run(`(() => {
      const Source = window.MediaSource
      window.MediaSource = function () {
        window.MediaSource = Source
        throw new Error('test media source failure')
      }
    })()`)
    early.matched()
    await until(() => earlyLines.some(line => /:540:4:path=mse:.*:status=ok:/.test(line)),
      'the next peer played after the first failed', 30_000)
    assert.ok(earlyLines.some(line => /:720:6:path=mse:.*:status=media:/.test(line)))
    assert.ok(!earlyLines.some(line => line.startsWith('gamesStage:end:')))
    await viewer.key('Escape')
    await until(() => early.said.some(msg => msg.type === 'finish'), 'Back returns to photos', 7000)
    await until(() => count.stopped === count.started, 'stage process shut down again')
    assert.ok(earlyLines.includes('gamesStage:tv:back'))
    assert.ok(earlyLines.includes('gamesStage:end:stopped'))
    assert.ok(earlyLines.some(line => line.startsWith('gamesStage:pattern:')))
  } finally {
    t.diagnostic(earlyLines.filter(line => line.startsWith('gamesStage:')).join('\n'))
    await early.close()
  }
  assert.equal(count.started, 1)
})

test('a signed Stage returns to photos when Chrome is unavailable', { timeout: 50_000 }, async t => {
  const fixture = await openStageFixture(t)
  if (!fixture) return
  const { browser, lan } = fixture
  const lines = []
  const missing = await startTvServer({
    tv: lan.address, config: { stateDir: prepare(t) }, report: line => lines.push(line),
    options: {
      address: () => ({ address: lan.address, netmask: lan.netmask }),
      allowedPeer: peer => peer === lan.address,
      stageOptions: { chrome: '/no-stage-browser' },
    },
  })
  t.after(() => missing.close())
  const fallback = await browser.page({ width: 1280, height: 720, url: missing.games.screenOrigin + '/' })
  await until(() => missing.said.some(msg => msg.type === 'shown'), 'the fallback TV to sign in')
  missing.matched()
  await until(() => missing.said.some(msg => msg.type === 'finish'), 'missing Chrome returns to photos')
  await fallback.until('!document.querySelector(".tv-stage-video")', 'the stalled video to close')
  assert.ok(lines.includes('gamesStage:chrome-unavailable'))
  assert.ok(lines.includes('gamesStage:tv:no-picture'))
})
