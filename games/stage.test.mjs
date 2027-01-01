import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { HOST, startTvServer, until, call } from './live/tv-server.mjs'
import { loadTvScreenAssets } from './screen.mjs'
import { DEFAULT_SCREEN_DIR } from './server.mjs'
import { stageSdp, stageResult } from './stage.mjs'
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

function prepare(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stage-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  writeFileSync(join(dir, 'tv-stage.once'), '', { mode: 0o600 })
  return dir
}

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
  const idr = Uint8Array.of(0, 0, 0, 2, 0x65, 0xb0)
  assert.equal(mp4.lowDelaySample(idr).idr, true)
  assert.throws(() => mp4.lowDelaySample(Uint8Array.of(0, 0, 0, 2, 0x61, 0xa0)), /B picture/)
  const fragment = Buffer.from(mp4.fragment(2, idr, true))
  assert.equal(fragment.readUInt32BE(fragment.indexOf('tfdt') + 8), 1500)
  const offset = fragment.readUInt32BE(fragment.indexOf('trun') + 12)
  assert.deepEqual(fragment.subarray(offset), Buffer.from(idr))
})

test('media chunks reassemble out of order and resume at a key picture after loss', () => {
  const appends = []
  const signals = []
  let update, timeout, now = 0
  const sourceBuffer = {
    buffered: { length: 0 },
    appendBuffer: bytes => appends.push(Buffer.from(bytes)),
    addEventListener: (name, fn) => { if (name === 'updateend') update = fn },
  }
  class Source {
    static isTypeSupported() { return true }
    readyState = 'open'
    addEventListener() {}
    addSourceBuffer() { return sourceBuffer }
  }
  const video = { addEventListener() {}, removeEventListener() {}, removeAttribute() {}, load() {} }
  const scope = { ArrayBuffer, DataView, Uint8Array, MediaSource: Source,
    URL: { createObjectURL() {}, revokeObjectURL() {} }, window: { MediaSource: Source, HafaStageWire: { send: (_, row) => signals.push(row[0]) } },
    performance: { now: () => now }, setInterval: fn => { timeout = fn }, clearInterval() {},
  }
  runInNewContext(readFileSync(new URL('./stage/media.js', import.meta.url), 'utf8'), scope)
  const media = scope.window.HafaStageMedia
  const pipeline = media.open(video, null, () => assert.fail('MSE append should not fail'))
  const packets = []
  const data = { readyState: 'open', bufferedAmount: 0, send: packet => packets.push(packet) }
  const init = Uint8Array.of(0x12, 0x34)
  const picture = new Uint8Array(13000).fill(0xab)
  const send = (id, key) => {
    packets.length = 0
    assert.ok(media.send(data, id, picture, key ? init : null, 0x42002a))
    for (const packet of packets.reverse()) pipeline.part(packet)
  }
  send(1, true)
  assert.deepEqual(appends[0], Buffer.concat([init, picture]))
  update()
  send(3, false)
  send(4, false)
  now += 45
  timeout()
  assert.deepEqual(signals, ['key'])
  assert.equal(appends.length, 1)
  send(5, true)
  assert.deepEqual(appends[1], Buffer.from(picture))
  assert.equal(media.pieceHeader(packets[0].slice(0, 16)), null)
  pipeline.close()
})

test('stage timings count a leading freeze and a tail freeze against the sent window', () => {
  const interval = 1000 / 60
  const phase = {
    firstSent: 100, lastSent: 100 + 152 * interval,
    firstSeen: 100, lastSeen: 100 + 86 * interval,
    shown: 87, presented: 87, gaps: Array(86).fill(interval), freezes: 0,
  }
  const tail = wire.phaseTiming(phase)
  assert.equal(tail.fps10, 341)
  assert.equal(tail.presentedFps10, 341)
  assert.equal(tail.freezes, 1)
  assert.deepEqual(Array.from(tail.gaps), [17, 17, 1100])
  assert.equal(tail.worst[1], phase.lastSeen)
  const head = wire.phaseTiming({ ...phase, firstSeen: phase.firstSeen + 1100, lastSeen: phase.lastSent })
  assert.equal(head.freezes, 1)
  assert.deepEqual(Array.from(head.gaps), [17, 17, 1100])
  assert.equal(head.worst[1], phase.firstSent)
  const empty = wire.phaseTiming({ ...phase, firstSeen: undefined, shown: 0, presented: 0, gaps: [] })
  assert.equal(empty.fps10, 0)
  assert.equal(empty.freezes, 1)
  assert.deepEqual(Array.from(empty.gaps), [2550, 2550, 2550])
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

test('the signed TV receives the H.264 matrix from an owned stage process', { timeout: 115_000 }, async t => {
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
  const stateDir = prepare(t)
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
  assert.equal(started, 0)
  house.matched()
  try {
    await page.until('document.querySelector("video.tv-stage-video")?.videoWidth > 0', 'stage video', 19_000)
    if (process.env.HAFA_STAGE_PICTURE) await page.shot(process.env.HAFA_STAGE_PICTURE)
    await until(() => lines.some(line => line.startsWith('gamesStage:end:')), 'the bounded result', 58_000)
    await until(() => house.said.some(msg => msg.type === 'finish'), 'return to photos', 5000)
    const rows = lines.filter(line => /^gamesStage:(pattern|lantern):/.test(line))
    assert.equal(rows.length, 5)
    for (const row of rows) assert.match(row, /:shown=[1-9]\d*:.+:e2e=\d+,\d+,\d+:/)
    assert.deepEqual(rows.map(row => row.split(':').slice(2, 5).join(':')),
      ['720:6:path=mse', '1080:8:path=mse', '1080:12:path=mse', '540:4:path=rtc', '480:3:path=rtc'])
    for (const row of rows.slice(0, 3)) {
      assert.match(row, /:reads=0:.*:decoder=unknown:.*:reorder=0:dpb=\d+:/)
      assert.match(row, /:appendFrames10=\d+,\d+,\d+:head=\d+,\d+,\d+:/)
    }
    for (const row of rows.slice(3)) assert.match(row, /:stride=4:.*:reads=[1-9]\d*:/)
    assert.equal(lines.filter(line => line === 'gamesStage:answer-ready').length, 5)
    assert.match(lines.find(line => line.startsWith('gamesStage:end:')), /:ok:graphics=metal:codec=h264:.*:flashes=20:clicks=20:/)
    assert.equal(started, 1)
    await until(() => stopped === 1, 'stage process shut down')
    {
      const earlyLines = []
      const early = await startTvServer({
        tv: lan.address, config: { stateDir: prepare(t) }, report: line => earlyLines.push(line),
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
        await until(() => earlyLines.some(line => line.includes(':1080:8:path=mse:status=ok:')),
          'the next peer played after the first failed', 30_000)
        assert.ok(earlyLines.some(line => line.includes(':720:6:path=mse:status=media:')))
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
