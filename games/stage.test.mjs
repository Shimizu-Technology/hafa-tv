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
  assert.deepEqual(DEFAULT_STAGE_PLAN.slice(0, 3).map(part => part.catch), ['rate', 'jump', 'prefill'])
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
})

function mediaFixture(video, sourceBuffer, settings) {
  const signals = []
  let update, timeout, now = 0
  sourceBuffer.addEventListener = (name, fn) => { if (name === 'updateend') update = fn }
  class Source {
    static isTypeSupported() { return true }
    readyState = 'open'
    addEventListener() {}
    addSourceBuffer() { return sourceBuffer }
  }
  Object.assign(video, { addEventListener() {}, removeEventListener() {}, removeAttribute() {}, load() {} })
  if (!video.play) video.play = async () => {}
  const scope = { ArrayBuffer, DataView, Uint8Array, MediaSource: Source,
    URL: { createObjectURL() {}, revokeObjectURL() {} }, window: { MediaSource: Source, HafaStageWire: { send: (_, row) => signals.push(Array.from(row)) } },
    performance: { now: () => now }, setInterval: fn => { timeout = fn }, clearInterval() {},
  }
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
    update: () => update(), timeout: () => timeout(), time: ms => { now = ms } }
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
  const [type, jumps, limit, rateChanges] = signals.at(-1)
  assert.deepEqual([type, jumps, limit], ['playback', 3, 160])
  assert.ok(rateChanges > 0)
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

test('MSE polling rounds down, catches at double rate and records drops during catch-up', () => {
  let drops = 0
  const video = { currentTime: 0, playbackRate: 1,
    getVideoPlaybackQuality: () => ({ droppedVideoFrames: drops }),
  }
  const { pipeline, send, update, signals } = mediaFixture(video, {
    buffered: { length: 1, start: () => 0, end: () => 1 },
    appendBuffer() {}, remove() {},
  }, { fps: 60, behind: 200, start: 2, group: 1, duration: 'live', jump: 'on', steer: 'on', catch: 'rate' })
  send(1, true, 3)
  send(2, false, 5)
  update()
  assert.equal(pipeline.timing(0.014, 100, null, true).id, 3)
  update()
  assert.equal(video.playbackRate, 2)
  drops = 4
  video.currentTime = 0.8
  update()
  assert.equal(video.playbackRate, 1)
  drops = 6
  pipeline.report()
  assert.equal(signals.at(-1)[4], 4)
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
    e2e: null, ack: null, gaps: null, arrival: null, kbps: null, encode: null, line: null,
    buffer: null, decode: null, frameDecode: null, read: null, appendFrames10: null, head: null, jumpGap: null,
  }
  const line = stagePhase(row, DEFAULT_STAGE_PLAN[0])
  assert.match(line, /:sent=174:shown=72:fps10=248:/)
  assert.doesNotMatch(line, /presentedFps/)
  assert.match(line, /:clockRtt=18:jumps=3:seekLimit=160:rateChanges=8:/)
  assert.match(line, /:decoderFrames10=4,9,14:/)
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

test('the signed TV plays a custom Stage plan with MSE, VP9, VP8 and matching H.264 tiles', { timeout: 115_000 }, async t => {
  if (process.platform !== 'darwin' || !existsSync(CHROME)) return t.skip('requires Mac Chrome with Metal')
  const lan = Object.values(networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)
  if (!lan) return t.skip('requires a local IPv4 interface for the two peers')
  const browser = await openBrowser(t, { chrome: CHROME, args: [
    '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required',
    `--host-resolver-rules=MAP ${HOST} ${lan.address}`,
  ] })
  if (!browser) return t.skip('no receiver Chromium')
  track(browser.pid, 'claim', 'TV receiver Chromium')
  t.after(() => track(browser.pid, 'release'))
  const stateDir = prepare(t, JSON.stringify([
    { walk: 'on', catch: 'rate' },
    { height: 540, codec: 'high', fps: 30, duration: 'long', group: 3, behind: 200, start: 6, jump: 'off', steer: 'on',
      catch: 'prefill', gap: 150, seconds: 2 },
    { height: 1080, rate: 8, duration: 'long', start: 30, behind: 250, catch: 'jump', seconds: 2 },
    { path: 'rtc', codec: 'vp9', seconds: 2 },
    { path: 'rtc', tiles: 4, rate: 8, seconds: 2 },
    { path: 'rtc', codec: 'vp8', tiles: 2, height: 540, fps: 30, seconds: 2 },
  ]))
  const lines = []
  let started = 0, stopped = 0
  const stageOptions = {
    args: process.env.HAFA_SOUND === 'on' ? ['--mute-audio'] : [],
    onProcess: pid => {
      started++
      track(pid, 'claim', 'Muted Mac stage Chrome')
      assert.match(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }), /(?:^|\s)--mute-audio(?:\s|$)/)
    },
    onExit: pid => { stopped++; track(pid, 'release') },
  }
  const assets = loadTvScreenAssets({ screenDir: DEFAULT_SCREEN_DIR })
  const lantern = process.env.HAFA_STAGE_LANTERN_FIXTURE
  if (lantern) {
    for (const file of ['mesh.js', 'audio.js', 'world.js', 'scene.js']) {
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
  assert.equal(started, 0)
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
      ['720:6:path=mse', '540:6:path=mse', '1080:8:path=mse', '720:6:path=rtc', '720:8:path=rtc', '540:6:path=rtc'])
    for (const row of rows.slice(0, 3)) {
      assert.match(row, /:reads=0:.*:decoder=unknown:.*:reorder=0:dpb=\d+:/)
      assert.match(row, /:clockRtt=\d+:jumps=\d+:seekLimit=\d+:rateChanges=\d+:/)
      assert.match(row, /:clock=polled:.*:pixels=yes:pixelMs=\d+:/)
      assert.match(row, /:appendFrames10=\d+,\d+,\d+:decoderFrames10=unknown:head=\d+,\d+,\d+:/)
    }
    assert.match(rows[1], /:prefillMs=\d+:gapRecovery=/)
    assert.match(rows[3], /:stride=4:.*:reads=[1-9]\d*:/)
    for (const row of rows.slice(4)) assert.match(row, /:stride=1:.*:reads=[1-9]\d*:/)
    assert.ok(lines.some(line => line.startsWith('gamesStage:walk:part=1:target=1000:')))
    assert.ok(lines.some(line => /^gamesStage:player:part=1:snapshots=1000,.*:events=.*playing.*:play=accepted:firstAppend=\d+:/.test(line)))
    assert.match(rows[3], /:codec=vp9:fps=60:tiles=1:/)
    assert.match(rows[4], /:codec=baseline:fps=60:tiles=4:/)
    assert.match(rows[5], /:codec=vp8:fps=30:tiles=2:/)
    assert.equal(lines.filter(line => line === 'gamesStage:answer-ready').length, 6)
    assert.match(lines.find(line => line.startsWith('gamesStage:end:')), /:ok:graphics=metal:codec=vp8:.*:flashes=20:clicks=20:/)
    assert.equal(started, 1)
    await until(() => stopped === 1, 'stage process shut down')
    {
      const earlyLines = []
      const early = await startTvServer({
        tv: lan.address, config: { stateDir: prepare(t, JSON.stringify([
          { start: 6, behind: 200, seconds: 2 }, { height: 1080, rate: 8, start: 6, behind: 200, seconds: 2 }, {},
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
        await until(() => earlyLines.some(line => /:1080:8:path=mse:.*:status=ok:/.test(line)),
          'the next peer played after the first failed', 30_000)
        assert.ok(earlyLines.some(line => /:720:6:path=mse:.*:status=media:/.test(line)))
        assert.ok(!earlyLines.some(line => line.startsWith('gamesStage:end:')))
        await viewer.key('Escape')
        await until(() => early.said.some(msg => msg.type === 'finish'), 'Back returns to photos', 7000)
        await until(() => stopped === started, 'stage process shut down again')
        assert.ok(earlyLines.includes('gamesStage:tv:back'))
        assert.ok(earlyLines.includes('gamesStage:end:stopped'))
        assert.ok(earlyLines.some(line => line.startsWith('gamesStage:pattern:')))
      } finally {
        t.diagnostic(earlyLines.filter(line => line.startsWith('gamesStage:')).join('\n'))
        await early.close()
      }
    }
    assert.equal(started, 2)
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
  } finally {
    t.diagnostic(lines.join('\n'))
  }
})
