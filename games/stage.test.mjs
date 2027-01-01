import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { HOST, startTvServer, until, call } from './live/tv-server.mjs'
import { loadTvScreenAssets } from './screen.mjs'
import { DEFAULT_SCREEN_DIR } from './server.mjs'
import { stageSdp, stageResult } from './stage.mjs'
import { openBrowser } from './test-browser.mjs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SESSION = process.env.HAFA_STAGE_LIFECYCLE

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

test('a stage marker selects a single check but a visitor or an unsigned TV cannot start Chrome', async t => {
  const stateDir = prepare(t)
  let processes = 0
  const house = await startTvServer({ config: { stateDir }, options: {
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
  assert.equal(processes, 0)
  assert.equal((await house.sign('End game')).data.closing, true)
  await until(() => house.said.some(msg => msg.type === 'finish'), 'return to photos')
  house.tell({ type: 'open', attempt: '2'.repeat(32), tv: '127.0.0.1' })
  await until(() => house.said.some(msg => msg.type === 'armed' && msg.attempt === '2'.repeat(32)), 'ordinary opening')
  assert.doesNotMatch((await get('/')).bytes.toString(), /stage-receiver\.js/)
})

test('the signed TV receives the H.264 matrix from an owned stage process', { timeout: 75_000 }, async t => {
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
    for (const file of ['mesh.js', 'audio.js', 'scene.js']) {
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
    assert.equal(rows.length, lantern ? 12 : 6)
    for (const row of rows) assert.match(row, /:shown=[1-9]\d*:.+:e2e=\d+,\d+,\d+:/)
    assert.match(lines.find(line => line.startsWith('gamesStage:end:')), /:ok:graphics=metal:codec=h264:.*:flashes=20:/)
    assert.equal(started, 1)
    await until(() => stopped === 1, 'stage process shut down')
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
  } finally {
    t.diagnostic(lines.join('\n'))
  }
})
