// Drives the actual phone and signed TV pages with a canvas stream. The dummy model reads its drawn nose.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { loadGuestAssets } from '../../http.mjs'
import { loadContent } from '../../content.mjs'
import { HOST, startTvServer, until } from '../../live/tv-server.mjs'
import { loadModules, MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { DEFAULT_PUBLIC_DIR } from '../../server.mjs'
import { modelAssets } from '../../test-model.mjs'

const POSE = `
export class PoseLandmarker {
  static async createFromOptions() { return new PoseLandmarker() }
  close() {}
  detectForVideo(input, at, next) {
    const canvas = new OffscreenCanvas(160, 1)
    const g = canvas.getContext('2d', { willReadFrequently: true })
    g.drawImage(input, 0, input.height * 0.3, input.width, 1, 0, 0, 160, 1)
    const { data } = g.getImageData(0, 0, 160, 1)
    const reds = []
    for (let x = 0; x < 160; x++) {
      if (data[x * 4] > 190 && data[x * 4 + 1] < 60) reds.push(x)
    }
    if (!reds.length) return next({ landmarks: [] })
    const x = (reds[0] + reds[reds.length - 1]) / 320
    const p = (dx, y) => ({ x: x + dx, y, visibility: 1 })
    const body = Array.from({ length: 33 }, () => p(0, 0.30))
    body[11] = p(0.065, 0.40); body[12] = p(-0.065, 0.40)
    body[13] = p(0.082, 0.47); body[14] = p(-0.082, 0.47)
    body[15] = p(0.111, 0.49); body[16] = p(-0.111, 0.49)
    body[23] = p(0.043, 0.62); body[24] = p(-0.043, 0.62)
    body[25] = p(0.048, 0.76); body[26] = p(-0.048, 0.76)
    body[27] = p(0.049, 0.91); body[28] = p(-0.049, 0.91)
    next({ landmarks: [body] })
  }
}`

function cameraFixture() {
  window.moves = 0
  const fetch = window.fetch.bind(window)
  window.fetch = async (url, options) => {
    const result = await fetch(url, options)
    if (url === '/api/input' && result.ok) window.moves++
    return result
  }
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 480
    const g = canvas.getContext('2d')
    const stream = canvas.captureStream(20)
    const ellipse = (x, y, w, h, colour) => {
      g.beginPath(); g.ellipse(x, y, w, h, 0, 0, Math.PI * 2); g.fillStyle = colour; g.fill()
    }
    const paint = () => {
      const x = 320 + Math.sin(performance.now() / 710) * 37
      g.fillStyle = '#bea399'; g.fillRect(0, 0, 640, 480)
      g.fillStyle = '#776c85'; g.fillRect(0, 417, 640, 63)
      ellipse(x - 28, 356, 18, 80, '#343952')
      ellipse(x + 28, 356, 18, 80, '#343952')
      ellipse(x, 241, 48, 61, '#376c75')
      ellipse(x - 63, 225, 20, 17, '#e7ad82')
      ellipse(x + 63, 225, 20, 17, '#e7ad82')
      ellipse(x, 134, 41, 46, '#433249')
      ellipse(x, 143, 34, 38, '#e7ad82')
      ellipse(x, 144, 9, 8, '#ed0022')
      ellipse(x - 14, 133, 3, 5, '#32264b')
      ellipse(x + 14, 133, 3, 5, '#32264b')
    }
    paint()
    const timer = setInterval(() => {
      if (stream.getVideoTracks()[0].readyState === 'ended') clearInterval(timer)
      else paint()
    }, 50)
    return stream
  }
}

function tvFixture() {
  window.checks = []
  window.outlineOnly = 0
  window.lastRound = null
  window.paintedPictures = 0
  const drawImage = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
    if (source instanceof HTMLImageElement && source.src && new URL(source.src).pathname.startsWith('/mirror/')) window.paintedPictures += 1
    return drawImage.call(this, source, ...args)
  }
  let games
  Object.defineProperty(window, 'HafaGames', { get: () => games, set(next) {
    games = next
    const add = next.add
    next.add = (id, panel) => {
      const photo = panel.mirror
      if (id === 'silly') panel.mirror = event => {
        photo(event)
        if (!event?.src) window.outlineOnly += 1
      }
      add(id, panel)
    }
  } })
  const Real = EventSource
  window.EventSource = class extends Real {
    constructor(...args) {
      super(...args)
      this.addEventListener('mirror', async ({ data }) => {
        const { src, joints, round } = JSON.parse(data)
        if (!src) return
        const photo = new Image()
        photo.src = src
        try { await photo.decode() } catch { return }
        const canvas = new OffscreenCanvas(160, 1)
        const g = canvas.getContext('2d')
        g.drawImage(photo, 0, photo.height * 0.3, photo.width, 1, 0, 0, 160, 1)
        const { data: row } = g.getImageData(0, 0, 160, 1)
        const reds = []
        for (let x = 0; x < 160; x++) if (row[x * 4] > 170 && row[x * 4 + 1] < 90) reds.push(x)
        const x = (reds[0] + reds.at(-1)) / 320 * 100
        if (reds.length) window.checks.push({ size: [photo.width, photo.height], error: Math.abs(x - joints[0]) })
        window.lastRound = round
        photo.removeAttribute('src')
      })
    }
  }
}

const click = text => `(() => { const b = Array.from(document.querySelectorAll('button')).find(b => !b.disabled && b.innerText.includes(${JSON.stringify(text)})); b?.click(); return Boolean(b) })()`

test('real camera worker and signed TV use a single capture, with Outline only on the phone', {
  skip: !process.env.SILLY_VISUAL, timeout: 60_000,
}, async t => {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', '--use-fake-ui-for-media-stream',
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] })
  if (!browser) return t.skip('no headless Chrome')
  const { modules } = await loadModules([MODULES_DIR])
  const { art } = loadContent()
  const guestAssets = loadGuestAssets({ publicDir: DEFAULT_PUBLIC_DIR, art, modules })
  for (const [path, asset] of modelAssets(t, POSE)) guestAssets.set(path, asset)
  const server = await startTvServer({ moduleDirs: [MODULES_DIR], options: { howToMs: 0, sharedPeer: '192.0.2.1', guestAssets } })
  t.after(() => server.close())
  const { hub, origin, screenOrigin } = server.games
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${tvFixture})()` })
  await tv.send('Page.navigate', { url: `${screenOrigin}/` })
  await until(() => {
    if (server.said.length > 1) server.matched()
    return hub.getRoom()
  }, 'the room')
  await until(() => hub.hasScreenStream(), 'the signed TV')
  const room = hub.getRoom()
  const phone = await browser.page({ width: 390, height: 844, url: 'about:blank', mobile: true })
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${cameraFixture})()` })
  const state = () => room.getState()
  await phone.send('Page.navigate', { url: `${origin}/#${state().code}` })
  await phone.until("document.querySelector('.avatar-tile')")
  await phone.run("document.querySelector('.avatar-tile').click()")
  await phone.until("document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null", 'the player form')
  await until(() => state().players[0]?.connected, 'the phone seat', 8000)
  const seat = state().players[0]
  assert.ok(hub.dispatch({ type: 'start-game', tokenHash: seat.tokenHash, game: 'silly', stage: state().stageNumber }).ok)
  await phone.until(click('This phone'), 'the camera button')
  await phone.until("location.pathname === '/camera'")
  await until(() => state().game?.state.step === 'play', 'the play stage', 25_000)
  await tv.until('checks.length >= 5 && paintedPictures >= 3', 'paired camera images', 15_000)
  const measured = await tv.run('checks.slice()')
  assert.ok(measured.every(({ size, error }) => size[0] === 640 && size[1] === 480 && error <= 1.5), JSON.stringify(measured))
  const folder = process.env.SILLY_EVIDENCE
  for (const [width, height] of [[390, 844], [320, 568], [844, 390]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: true, deviceScaleFactor: 1 })
    const [overflow, w, h] = await phone.run(`(() => {
      const r = document.getElementById('outline-only').getBoundingClientRect()
      return [document.documentElement.scrollWidth - innerWidth, r.width, r.height]
    })()`)
    assert.ok(overflow <= 0, `${width}×${height}: horizontal overflow of ${overflow}`)
    assert.ok(w >= 44 && h >= 44, `${width}×${height}: Outline only is ${w}×${h}`)
    if (folder) await phone.shot(join(folder, `phone-${width}x${height}.png`))
  }
  await phone.send('Network.enable')
  await phone.send('Network.emulateNetworkConditions', { offline: false, latency: 80,
    downloadThroughput: 375_000, uploadThroughput: 375_000 })
  const framesBefore = await tv.run('checks.length')
  const sentBefore = await phone.run('[window.moves, performance.now()]')
  await tv.until(`checks.length >= ${framesBefore + 8}`, 'moving pictures on a 3 Mbit/s line', 12_000)
  const sentAfter = await phone.run('[window.moves, performance.now()]')
  const timed = (sentAfter[0] - sentBefore[0]) * 1000 / (sentAfter[1] - sentBefore[1])
  t.diagnostic(`At 80 ms and 3 Mbit/s, eight more pictures arrived with ${timed.toFixed(1)} pose replies/s.`)
  assert.ok(timed >= 12, `pose replies/s: ${timed.toFixed(1)}`)
  await phone.send('Network.emulateNetworkConditions', { offline: false, latency: 0,
    downloadThroughput: -1, uploadThroughput: -1 })
  const stopped = await tv.run('outlineOnly')
  await phone.run("document.getElementById('outline-only').click()")
  await tv.until(`outlineOnly > ${stopped}`, 'the TV forgets the image', 4000)
  const stage = state().stageNumber
  assert.equal(state().game.state.step, 'play')
  assert.equal(await tv.run('lastRound'), stage)
  t.diagnostic(`Matched ${measured.length} JPEG captures to the worker outline within ${Math.max(...measured.map(x => x.error)).toFixed(2)}% of picture width.`)
})
