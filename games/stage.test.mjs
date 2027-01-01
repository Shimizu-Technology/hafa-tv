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
  assert.equal(stageResult({ error: 'an address in a log', rows: [] }), null)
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
  assert.match(wire.startFast('a=rtpmap:102 H264/90000\r\na=fmtp:102 packetization-mode=1;profile-level-id=42e01f\r\na=mid:0\r\n'),
    /profile-level-id=42e01f;x-google-start-bitrate=6000;x-google-min-bitrate=3000\r\na=mid:0\r\n$/)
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
  const browser = await openBrowser(t, { args: [
    '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required',
    `--host-resolver-rules=MAP ${HOST} ${lan.address}`,
  ] })
  if (!browser) return t.skip('no receiver Chromium')
  track(browser.pid, 'claim', 'TV receiver Chromium')
  t.after(() => track(browser.pid, 'release'))
  const stateDir = prepare(t)
  const lines = []
  let started = 0, stopped = 0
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
      stageOptions: {
        onProcess: pid => { started++; track(pid, 'claim', 'Mac stage Chrome') },
        onExit: pid => { stopped++; track(pid, 'release') },
      },
    },
  })
  t.after(() => house.close())
  const page = await browser.page({ width: 1280, height: 720, url: house.games.screenOrigin + '/' })
  await until(() => house.said.some(msg => msg.type === 'shown'), 'signed initial focus')
  assert.equal(started, 0)
  house.matched()
  try {
    await page.until('document.querySelector("video.tv-stage-video")?.videoWidth > 0', 'stage video', 13_000)
    if (process.env.HAFA_STAGE_PICTURE) await page.shot(process.env.HAFA_STAGE_PICTURE)
    await until(() => lines.some(line => line.startsWith('gamesStage:end:')), 'the bounded result', 58_000)
    await until(() => house.said.some(msg => msg.type === 'finish'), 'return to photos', 5000)
    const rows = lines.filter(line => /^gamesStage:(pattern|lantern):/.test(line))
    assert.equal(rows.length, lantern ? 11 : 6)
    for (const row of rows) assert.match(row, /:shown=[1-9]\d*:.+:e2e=\d+,\d+,\d+:/)
    const sparse = rows.filter(row => row.includes(':stride=4:'))
    assert.equal(sparse.length, 1)
    const fields = /:shown=(\d+):fps10=\d+:presentedFps10=[1-9]\d*:.*:reads=(\d+):/.exec(sparse[0])
    assert.ok(fields && Number(fields[2]) > 0 && Number(fields[2]) < Number(fields[1]) / 2, sparse[0])
    assert.match(rows[0], /:minSize=\d+x\d+:.*:worstAt=\d+:.*:read=\d+,\d+,\d+$/)
    assert.match(lines.find(line => line.startsWith('gamesStage:end:')), /:ok:graphics=metal:codec=h264:.*:flashes=20:/)
    assert.equal(started, 1)
    await until(() => stopped === 1, 'stage process shut down')
    for (const reason of ['back', 'stall']) {
      const earlyLines = []
      const early = await startTvServer({
        tv: lan.address, config: { stateDir: prepare(t) }, report: line => earlyLines.push(line),
        options: {
          address: () => ({ address: lan.address, netmask: lan.netmask }),
          allowedPeer: peer => peer === lan.address,
          stageOptions: {
            onProcess: pid => { started++; track(pid, 'claim', 'Mac stage Chrome') },
            onExit: pid => { stopped++; track(pid, 'release') },
          },
        },
      })
      try {
        const viewer = await browser.page({ width: 1280, height: 720, url: early.games.screenOrigin + '/' })
        await until(() => early.said.some(msg => msg.type === 'shown'), 'the TV to sign in again')
        early.matched()
        await until(() => earlyLines.some(line => line.startsWith('gamesStage:pattern:')), 'first row posted during the run', 24_000)
        assert.ok(!earlyLines.some(line => line.startsWith('gamesStage:end:')))
        if (reason === 'back') await viewer.key('Escape')
        else await viewer.run('document.querySelector(".tv-stage-video").pause()')
        await until(() => early.said.some(msg => msg.type === 'finish'), reason + ' returns to photos', 7000)
        await until(() => stopped === started, 'stage process shut down again')
        assert.ok(earlyLines.includes('gamesStage:tv:' + reason))
        assert.ok(earlyLines.includes('gamesStage:end:stopped'))
        assert.ok(earlyLines.some(line => line.startsWith('gamesStage:pattern:')))
      } finally {
        t.diagnostic(earlyLines.filter(line => /^gamesStage:(?:tv|end):/.test(line)).join('\n'))
        await early.close()
      }
    }
    assert.equal(started, 3)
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
