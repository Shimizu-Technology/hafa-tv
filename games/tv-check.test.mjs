import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call, HOST, startTvServer, until } from './live/tv-server.mjs'
import { openBrowser } from './test-browser.mjs'
import { createTvCheckReport, takeTvCheck, TV_CHECK_MS } from './tv-check.mjs'

const NEXT = '22222222222222222222222222222222'
// No photos follow in these tests, so after some seconds the page says the second one. A slow machine may only see that.
const END = /^Back to the photos…$|The games are over\./
const CARD = 'document.querySelector(".tv-check")'
const GPU_ARGS = process.env.HAFA_TV_CHECK_GL === 'metal' ? ['--use-gl=angle', '--use-angle=metal']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']

function stateFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const marker = join(dir, 'tv-check.once')
  return { dir, marker, arm: () => writeFileSync(marker, '', { flag: 'wx', mode: 0o600 }) }
}

test('the one-shot marker must be an empty, private file in the service-owned state folder', t => {
  const { dir, marker, arm } = stateFolder(t)
  assert.equal(takeTvCheck(dir), false)
  const other = join(dir, 'other')
  writeFileSync(other, '', { mode: 0o600 })
  symlinkSync(other, marker)
  assert.equal(takeTvCheck(dir), false)
  assert.ok(existsSync(other))
  rmSync(marker)
  writeFileSync(marker, 'yes', { mode: 0o600 })
  assert.equal(takeTvCheck(dir), false)
  writeFileSync(marker, '')
  chmodSync(marker, 0o640)
  assert.equal(takeTvCheck(dir), false)
  rmSync(marker)
  arm()
  chmodSync(dir, 0o770)
  assert.equal(takeTvCheck(dir), false)
  chmodSync(dir, 0o700)
  assert.equal(takeTvCheck(dir), true)
  assert.equal(takeTvCheck(dir), false)
})

test('check lines have only fixed fields, known words and bounded integers', () => {
  const lines = []
  const report = createTvCheckReport(line => lines.push(line))
  for (const packet of [
    null, {}, { 0: 'ping' }, ['other', 'ok'], ['ping', '192.0.2.8'],
    ['ping', 'ok', 20, 0, 1.2], ['ping', 'ok', 20, 0, 60001],
    ['ping', 'ok', 20, '0', 1], ['ping', 'ok', 20, -1, 0],
    ['ping', 'timeout', 7], ['ping', 'back'], ['ping', 'ok', 20, 3, 7, 10],
    ['gl2', 'ok', 'mali\nprivate', 'no', 16384, 4, 1, 1, 1, 1, 1, 1, 4]
  ]) assert.equal(report(packet), false)
  assert.equal(report(['ping', 'ok', 20, 3, 7]), true)
  assert.equal(report(['ping', 'timeout']), false)
  assert.equal(report(['gl2', 'missing']), true)
  assert.deepEqual(lines, ['gamesTvCan:ping:ok:count=20:median=3:p95=7', 'gamesTvCan:gl2:missing'])
})

test('only the local marker arms a new daemon attempt; a proven TV gets one capped check', async t => {
  const state = stateFolder(t)
  const lines = []
  let now = 100_000
  const house = await startTvServer({
    report: line => lines.push(line), config: { stateDir: state.dir },
    options: { now: () => now, autoTimer: false }
  })
  t.after(() => house.close())
  const { screenOrigin, origin, screenController, hub } = house.games
  const get = path => call(screenOrigin, path, { method: 'GET' })
  const ordinary = await get('/')
  assert.deepEqual(ordinary.bytes, readFileSync(new URL('./screen/tv.html', import.meta.url)))
  const fakePath = '/tv-check/' + '0'.repeat(32)
  assert.equal((await get('/?tv-check')).status, 404)
  assert.equal((await get('/screen/check/check.js')).status, 404)
  assert.equal((await call(screenOrigin, '/tv-check', { body: 'arm' })).status, 404)
  assert.equal((await call(origin, '/tv-check', { body: 'arm' })).status, 404)
  assert.equal((await get(fakePath + '/bulk')).status, 404)
  assert.equal((await call(screenOrigin, fakePath + '/line', { body: ['gl2', 'missing'] })).status, 404)
  state.arm()
  assert.deepEqual((await get('/')).bytes, ordinary.bytes, 'an HTTP load never consumes the marker')
  assert.equal(existsSync(state.marker), true)

  house.tell({ type: 'open', attempt: NEXT, tv: '127.0.0.1' })
  await until(() => house.said.some(msg => msg.type === 'armed' && msg.attempt === NEXT), 'armed once')
  assert.equal(existsSync(state.marker), false)
  const variant = await get('/')
  assert.match(variant.bytes.toString(), /check\/check.js/)
  assert.match(variant.headers['content-security-policy'], /media-src blob:/)
  assert.doesNotMatch(ordinary.headers['content-security-policy'], /wasm-unsafe-eval/)
  assert.equal((await get(fakePath + '/ping')).status, 404)
  assert.equal((await house.sign('focus')).data.check, undefined)
  assert.equal((await get(fakePath + '/bulk')).status, 404)
  house.tell({ type: 'matched', attempt: NEXT })
  await until(() => lines.includes('gamesTvCan:start'), 'TV matched')
  const proof = (await house.sign('pulse')).data
  assert.match(proof.check, /^[0-9a-f]{32}$/)
  assert.equal(proof.checkMs, TV_CHECK_MS)
  assert.equal(proof.stream, undefined)
  assert.equal(hub.getRoom(), null)
  assert.equal((await get('/stream/' + proof.check)).status, 404)
  const path = '/tv-check/' + proof.check
  assert.equal((await call(screenOrigin, path + '/line', { body: ['ping', 'ok', 20, 1, 2],
    headers: { Origin: 'https://example.test' } })).status, 404)
  assert.equal((await call(origin, path + '/line', { body: ['ping', 'ok', 20, 1, 2] })).status, 404)
  assert.equal((await call(screenOrigin, path + '/line', { body: ['ping', 'ok', 20, 1, 2, 'x'.repeat(260)] })).status, 404)
  assert.equal((await call(screenOrigin, path + '/line', { body: ['ping', 'ok', 20, 1, 2] })).status, 204)
  assert.equal((await call(screenOrigin, path + '/line', { body: ['ping', 'timeout'] })).status, 404)
  for (let i = 0; i < 20; i++) assert.equal((await get(path + '/ping')).status, 204)
  assert.equal((await get(path + '/ping')).status, 404)
  assert.equal((await get(path + '/bulk')).bytes.length, 8 * 1024 * 1024)
  assert.equal((await get(path + '/bulk')).status, 404)

  // Keep the signed TV alive to the boundary. A blocked JS main thread cannot extend the run.
  for (let i = 0; i < 10; i++) {
    now += 5900
    assert.equal((await house.sign('pulse')).status, 200)
  }
  now += 999
  screenController.tick()
  assert.equal(house.said.filter(msg => msg.type === 'finish').length, 0)
  now++
  screenController.tick()
  await until(() => house.said.some(msg => msg.type === 'finish'), 'server hard deadline')
  assert.equal((await house.sign('pulse')).data.closing, true)
  assert.equal((await get(path + '/clip')).status, 404)
  assert.ok(lines.includes('gamesTvCan:end:timeout:ms=60000'))
  assert.equal(house.said.filter(msg => msg.type === 'finish').length, 1)

  house.tell({ type: 'open', tv: '127.0.0.1' })
  await until(() => house.said.filter(msg => msg.type === 'armed').length === 3, 'next ordinary opening')
  assert.deepEqual((await get('/')).bytes, ordinary.bytes)
})

const NO_APIS = `
  window.RTCPeerConnection = window.webkitRTCPeerConnection = undefined;
  window.MediaSource = window.WebKitMediaSource = undefined;
  const realContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind) {
    return kind.indexOf('webgl') !== -1 ? null : realContext.apply(this, arguments);
  };
`
const THROW_APIS = `
  window.RTCPeerConnection = function () { throw new Error('broken peer'); };
  window.RTCRtpReceiver = undefined;
  window.MediaSource = function () { throw new Error('broken source'); };
  window.MediaSource.isTypeSupported = () => { throw new Error('broken support'); };
  const realContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind) {
    if (kind.indexOf('webgl') !== -1) throw new Error('broken WebGL');
    return realContext.apply(this, arguments);
  };
`
const PAUSE = `
  const later = window.setTimeout;
  window.setTimeout = (run, ms) => {
    if (ms > 55000 && ms <= 57000) window.checkDeadline = run;
    return later(run, ms);
  };
`
function slowWebGL(method, delay, times = 1) {
  return `
    for (const Context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!Context) continue;
      const call = Context.prototype.${method};
      Context.prototype.${method} = function (...args) {
        window.delayedGL = (window.delayedGL || 0) + 1;
        if (window.delayedGL <= ${times}) {
          const end = performance.now() + ${delay};
          while (performance.now() < end) {}
        }
        return call.apply(this, args);
      };
    }
  `
}

const BLOCK_SCENE = `
  const realContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const phase = document.querySelector('.tv-check-step')?.textContent;
    if (!window.delayedGL && phase?.startsWith('3D ·')) {
      window.delayedGL = true;
      const end = performance.now() + 10000;
      while (performance.now() < end) {}
    }
    return realContext.apply(this, args);
  };
`
const SCENES = ['light720', 'game720', 'bloom720', 'light1080', 'game1080', 'bloom1080']
const GL1 = `
  const realContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind) {
    return kind === 'webgl2' ? null : realContext.apply(this, arguments);
  };
`

test('Chromium runs the signed check and recovers from missing, throwing and stalled APIs', { timeout: 240_000 }, async t => {
  const browser = await openBrowser(t, { gpu: true, args: [
    '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows',
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, ...GPU_ARGS,
  ] })
  if (!browser) return t.skip('no Chromium')
  const lifecycle = process.env.HAFA_TV_CHECK_LIFECYCLE
  if (lifecycle) {
    const args = ['--session', lifecycle, 'process', String(browser.pid)]
    execFileSync('dev-lifecycle', ['claim', ...args, '--reason', 'Isolated Chromium for TV check'])
    t.after(() => execFileSync('dev-lifecycle', ['release', ...args]))
  }

  async function open(t, script, width = 1280, height = 720) {
    const state = stateFolder(t)
    state.arm()
    const lines = []
    const house = await startTvServer({ report: line => lines.push(line), config: { stateDir: state.dir } })
    t.after(() => house.close())
    const page = await browser.page({ width, height, url: 'about:blank' })
    t.after(() => browser.send('Target.disposeBrowserContext', { browserContextId: page.browserContextId }))
    if (script) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: script })
    await page.send('Page.navigate', { url: house.games.screenOrigin + '/' })
    await until(() => house.said.some(msg => msg.type === 'shown'), 'signed focus')
    house.matched()
    await page.until(`!!${CARD}`, 'measurement card')
    assert.equal(house.games.hub.getRoom(), null)
    const by = kind => lines.find(line => line.startsWith('gamesTvCan:' + kind + ':'))
    return { house, page, lines, by,
      async finished() {
        await until(() => house.said.some(msg => msg.type === 'finish'), 'signed return to photos', 61_000)
        await page.until(`!${CARD} && ${END}.test(document.querySelector('#screen-root').textContent)`, 'return screen')
      }
    }
  }

  await t.test('full check on the real signed route', async t => {
    const tv = await open(t)
    const { house, page, lines, by } = tv
    const start = Date.now()
    await tv.finished()
    assert.ok(Date.now() - start < TV_CHECK_MS)
    if (process.env.HAFA_TV_CHECK_NUMBERS) t.diagnostic(lines.filter(line => line.startsWith('gamesTvCan:')).join('\n'))
    assert.match(by('end'), /^gamesTvCan:end:ok:/)
    assert.match(by('engine'), /:ok:family=chromium:major=\d+:width=1280:height=720:.*:simd=1:.*:modules=1:async=1:fields=1/)
    assert.match(by('gl1'), /:ok:/)
    assert.match(by('gl2'), /:ok:/)
    let stoppedClimbing = false
    for (const scene of SCENES) {
      const line = by(scene)
      if (stoppedClimbing) assert.equal(line, `gamesTvCan:${scene}:skipped`)
      else if (/:slow:phase=(setup|draw):ms=\d+|:timeout$/.test(line)) stoppedClimbing = true
      else assert.match(line, /:ok:frames=[1-9]\d*:median=\d+:p95=\d+:drawMedian=\d+:drawP95=\d+:gl=2/)
    }
    if (process.env.HAFA_TV_CHECK_GL === 'metal') assert.equal(stoppedClimbing, false)
    assert.ok(lines.indexOf(by('canvas')) < lines.indexOf(by('light720')), 'quick facts precede the 3D workloads')
    assert.match(by('canvas'), /:ok:frames=[1-9]/)
    assert.match(by('rtc'), /:ok:present=1:/)
    assert.match(by('loopback'), /:ok:firstMs=\d+:clock=(presented|decoded):codec=/)
    // Chromium builds without proprietary codecs can complete all the other jobs.
    const playsClip = await page.run(`MediaSource.isTypeSupported('video/mp4; codecs="avc1.42C02A"')`)
    assert.match(by('clip'), playsClip ? /:ok:firstMs=\d+:.*:quality=1:dropped=\d+:total=[1-9]/ : /:missing$/)
    assert.match(by('ping'), /:ok:count=20:median=\d+:p95=\d+/)
    assert.match(by('bulk'), /:ok:bytes=8388608:ms=\d+/)
    assert.ok(house.said.filter(msg => msg.type === 'shown').length >= 8, 'signed heartbeats throughout')

    house.tell({ type: 'open', attempt: NEXT, tv: '127.0.0.1' })
    await until(() => house.said.some(msg => msg.type === 'armed' && msg.attempt === NEXT), 'next attempt')
    await page.send('Page.reload')
    await until(() => house.said.some(msg => msg.type === 'shown' && msg.attempt === NEXT), 'next signed screen')
    house.tell({ type: 'matched', attempt: NEXT })
    await page.until('document.querySelector("#stage")?.dataset.screen === "lobby"', 'ordinary lobby')
    assert.equal(await page.run(`!!${CARD}`), false)
  })

  for (const [label, script, status] of [['missing', NO_APIS, 'missing'], ['throwing', THROW_APIS, 'error']]) {
    await t.test(label + ' WebGL, WebRTC and MSE leave other work running', async t => {
      const tv = await open(t, script)
      await tv.finished()
      for (const job of ['gl1', 'gl2', 'light720', 'game1080', 'rtc', 'loopback', 'clip']) {
        assert.equal(tv.by(job), 'gamesTvCan:' + job + ':' + status)
      }
      for (const job of ['engine', 'canvas', 'ping', 'bulk', 'end']) assert.match(tv.by(job), /:ok:/)
    })
  }

  await t.test('Back sends the normal finish', async t => {
    const tv = await open(t, NO_APIS)
    await tv.page.key('Escape')
    await tv.finished()
    assert.match(tv.by('end'), /:back:ms=/)
  })

  await t.test('WebGL 1 follows the same scene limits and renders the effects when it can', async t => {
    const tv = await open(t, GL1)
    await until(() => tv.by('light720'), 'WebGL 1 workload')
    if (process.env.HAFA_TV_CHECK_PICTURE) {
      await tv.page.until(`${CARD}?.querySelector('.tv-check-step').textContent.includes('Effects') && !!${CARD}?.querySelector('canvas')`, 'effects visible')
      await tv.page.shot(process.env.HAFA_TV_CHECK_PICTURE)
    }
    await until(() => tv.by('bloom720'), 'effects result')
    if (process.env.HAFA_TV_CHECK_GL === 'metal') assert.match(tv.by('bloom720'), /:ok:.*:gl=1:aa=edge/)
    else assert.match(tv.by('bloom720'), /:ok:.*:gl=1:aa=edge|:slow:|:skipped$|:timeout$/)
    await tv.finished()
  })

  await t.test('the browser deadline cancels a stalled task and returns to photos', async t => {
    const tv = await open(t, PAUSE)
    await tv.page.until('typeof window.checkDeadline === "function"', 'the check deadline')
    await tv.page.run('window.checkDeadline()')
    await tv.finished()
    assert.match(tv.by('end'), /:timeout:ms=/)
  })

  for (const [method, delay, phase, times] of [['readPixels', 450, 'draw', 99], ['linkProgram', 1600, 'setup', 1]]) {
    await t.test('slow ' + phase + ' stops climbing after the first scene', async t => {
      const tv = await open(t, slowWebGL(method, delay, times))
      await tv.finished()
      const line = tv.by('light720')
      // Cold software GL may already exceed the setup budget before the injected slow draw.
      if (phase === 'draw' && process.env.HAFA_TV_CHECK_GL !== 'metal' && line.includes(':phase=setup:')) {
        assert.ok(Number(line.split(':ms=')[1]) >= 1500)
      } else {
        assert.match(line, new RegExp(':slow:phase=' + phase + ':ms='))
      }
      for (const scene of SCENES.slice(1)) assert.equal(tv.by(scene), `gamesTvCan:${scene}:skipped`)
      assert.match(tv.by('end'), /:ok:/)
    })
  }

  await t.test('one slow picture at the start says nothing about the rest', async t => {
    const tv = await open(t, slowWebGL('readPixels', 1000))
    await tv.finished()
    assert.doesNotMatch(tv.by('light720'), /:slow:phase=draw:ms=1\d{3}$/)
    assert.match(tv.by('end'), /:ok:/)
  })

  await t.test('server sends finish while a scene blocks the main thread for ten seconds', async t => {
    const tv = await open(t, BLOCK_SCENE)
    await until(() => tv.house.said.some(msg => msg.type === 'finish'), 'server finish on lost heartbeat', 40_000)
    assert.equal(tv.house.said.filter(msg => msg.type === 'finish').length, 1)
    assert.ok(tv.lines.includes('tvFinishSent:check-silent'), tv.lines.at(-1))
    assert.match(tv.by('end'), /:timeout:ms=/)
    await tv.page.until('window.delayedGL && !' + CARD, 'the page to leave the check')
  })

})
