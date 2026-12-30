// The real camera page and HTTP handlers, with a stand-in for the Pier Run phone view and taps.
// Supply a video file to use Chrome's file camera and the four real model files.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { loadGuestAssets } from '../http.mjs'
import { HOST, startTvServer, until } from '../live/tv-server.mjs'
import { openBrowser } from '../test-browser.mjs'
import { loadCameraAssets, MODEL_FILES } from './assets.mjs'

const VIDEO = process.env.HAFA_CAMERA_TEST_VIDEO
const EVIDENCE = process.env.HAFA_CAMERA_TEST_EVIDENCE
const REAL_FILES = fileURLToPath(new URL('./files', import.meta.url))
const CAM_ASSETS = fileURLToPath(new URL('../public', import.meta.url))

const DANCER = `
export class PoseLandmarker {
  static async createFromOptions(_, { baseOptions }) {
    if (baseOptions.delegate === 'GPU') throw new Error('no chip here')
    return new PoseLandmarker()
  }
  close() {}
  detectForVideo(picture, at, done) {
    const t = at % 2500
    const up = t >= 1400 && t <= 1800 ? 0.11 * Math.sin((t - 1400) / 400 * Math.PI) : 0
    const p = (x, y, lift = true) => ({ x, y: y - (lift ? up : 0), visibility: 1 })
    const body = Array.from({ length: 33 }, () => p(0.50, 0.27))
    body[11] = p(0.57, 0.37); body[12] = p(0.43, 0.37)
    body[13] = p(0.60, 0.44); body[14] = p(0.40, 0.44)
    body[15] = p(0.58, 0.51); body[16] = p(0.42, 0.51)
    body[23] = p(0.55, 0.57); body[24] = p(0.45, 0.57)
    body[25] = p(0.54, 0.71); body[26] = p(0.46, 0.71)
    body[27] = p(0.53, 0.85); body[28] = p(0.47, 0.85)
    done({ landmarks: [body] })
  }
}`

function testAssets(t) {
  const assets = loadGuestAssets({ publicDir: CAM_ASSETS })
  let camera
  if (VIDEO) {
    assert.ok(existsSync(VIDEO), 'the video file exists')
    camera = loadCameraAssets(REAL_FILES)
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'hafa-pier-model-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const sums = new Map()
    for (const name of MODEL_FILES.keys()) {
      const content = name === 'vision_bundle.mjs' ? DANCER : name.endsWith('.js') ? 'export default () => {}' : 'made up'
      writeFileSync(join(dir, name), content)
      sums.set(name, { sum: createHash('sha256').update(content).digest('hex'), size: Buffer.byteLength(content) })
    }
    camera = loadCameraAssets(dir, sums)
  }
  for (const [path, asset] of camera) assets.set(path, asset)
  return assets
}

async function standIn(t) {
  const server = await startTvServer({ options: { guestAssets: testAssets(t), sharedPeer: '192.0.2.1' } })
  t.after(() => server.close())
  const { hub, origin } = server.games
  const you = { id: 'player-2', isHost: false }
  let view = { status: 'playing', game: 'reef', stageNumber: 1, panel: { step: 'play' }, you }
  let taken = false
  const streams = new Set()
  const calls = []
  const inputs = []
  const small = []
  const wire = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  function show(next) {
    view = next
    for (const res of streams) wire(res, 'state', next)
  }
  const pier = (step, role, moves = 'jump') => show({
    status: 'playing', game: 'pier', stageNumber: view.stageNumber + 1, panel: { step, role, moves }, you,
  })
  const lastInput = new Map()
  let opened = 0
  let connection = null
  const beat = setInterval(() => { for (const res of streams) wire(res, 'beat', {}) }, 1_500)
  t.after(() => clearInterval(beat))
  hub.sessionView = () => view
  hub.openPlayerStream = (_cookie, req, res, { onOpen }) => {
    onOpen()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    streams.add(res)
    res.on('close', () => streams.delete(res))
    connection = `made-up-seat-${++opened}`
    wire(res, 'connection', { connection })
    wire(res, 'state', view)
    return { ok: true }
  }
  hub.here = (_cookie, from) => from === connection ? { ok: true } : { ok: false, status: 409 }
  hub.input = (_cookie, from, body) => {
    if (from !== connection || body.round !== view.stageNumber || view.game !== 'pier' || view.panel.role !== 'camera') return { ok: false, status: 409 }
    const key = from + ':' + body.round
    if (body.n <= (lastInput.get(key) ?? 0)) return { ok: false, status: 409, code: 'old-number' }
    lastInput.set(key, body.n)
    inputs.push({ ...body, receivedAt: performance.now() })
    return { ok: true }
  }
  hub.mirror = (_cookie, { connection: from, round, n }, jpeg) => {
    if (from !== connection || round !== view.stageNumber || view.panel.role !== 'camera') return { ok: false, status: 409 }
    if (jpeg) small.push({ n, step: view.panel.step, bytes: jpeg.length })
    return { ok: true }
  }
  hub.mirrorOff = (_cookie, { n }) => { small.push({ n, off: true }); return { ok: true } }
  hub.playerCommand = (_cookie, from, command) => {
    calls.push(command)
    if (from !== connection || command.stage !== view.stageNumber) {
      return { ok: false, status: 409, code: 'stale-stage', details: { expectedStage: view.stageNumber } }
    }
    const { step, role, moves } = view.panel
    const { action, fields: { on } } = command
    if (action === 'again' && step === 'rest') return { ok: true }
    if (action === 'camera' && on === 'soon' && step === 'camera' && role === 'watch') {
      if (taken) return { ok: false, status: 409, code: 'already' }
      show({ ...view, panel: { step, moves, role: 'camera' } })
      return { ok: true }
    }
    if (action === 'camera' && role === 'camera' && ['soon', 'yes'].includes(on)) {
      if (step === 'camera' && on === 'yes') pier('meet', 'camera', moves)
    }
    else if (action === 'camera' && on === 'no' && role === 'camera') pier('camera', 'watch', moves)
    else return { ok: false, status: 409, code: 'already' }
    return { ok: true }
  }
  return { origin, calls, inputs, small, pier, show, taken: value => { taken = value }, view: () => view }
}

const SPY = `(() => {
  window.tracks = []
  window.askedFor = []
  const Stream = EventSource
  window.EventSource = class extends Stream {
    constructor(...args) {
      super(...args)
      this.addEventListener('state', event => { window.phoneStep = JSON.parse(event.data).panel?.step })
    }
  }
  const needTap = location.hash === '#now'
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async options => {
    askedFor.push(options)
    if (window.denyCamera || (needTap && !navigator.userActivation.isActive)) {
      throw new DOMException('Denied', 'NotAllowedError')
    }
    if (needTap && options.video.frameRate) throw new DOMException('No rate setting', 'OverconstrainedError')
    if (window.waitForTV) await new Promise(resolve => { window.cameraMayOpen = resolve })
    const media = await get(options)
    tracks.push(...media.getTracks())
    return media
  }
  window.parts = []
  window.sawOwnRightAtPictureLeft = false
  window.failures = []
  addEventListener('error', event => failures.push(event.message))
  addEventListener('unhandledrejection', event => failures.push(String(event.reason)))
  const writeText = text => { window.copiedReport = text; return Promise.resolve() }
  Object.defineProperty(navigator, 'clipboard', { value: { writeText } })
  const bitmap = createImageBitmap
  window.createImageBitmap = (source, ...rest) => {
    if (!window.makeDark || !(source instanceof HTMLVideoElement)) return bitmap(source, ...rest)
    const canvas = new OffscreenCanvas(source.videoWidth, source.videoHeight)
    canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height)
    return bitmap(canvas, ...rest)
  }
  const RealWorker = Worker
  let workers = 0
  window.starts = []
  window.Worker = class extends RealWorker {
    number = 0
    constructor(url, ...rest) {
      super(url, ...rest)
      if (!url.includes('picture')) this.number = ++workers // The one for the small picture has no model.
    }
    postMessage(data, ...rest) {
      if (data.start) {
        parts.push(data.start)
        starts.push(this.number + ' ' + data.start)
        window.remembered = sessionStorage.length // By the last start.
        if (window.hangingStarts?.includes(starts.at(-1))) return
      }
      return super.postMessage(data, ...rest)
    }
    set onmessage(handle) {
      super.onmessage = event => {
        const { data } = event
        if (window.modelMs && data.model !== undefined) data.model = modelMs
        const outline = data.pose?.outline
        if (outline?.[4] >= 0 && outline[4] < outline[2]) window.sawOwnRightAtPictureLeft = true
        if (data.pose && window.armsUp) data.pose.left = data.pose.right = 100
        handle(event)
      }
    }
  }
})()`
const textIs = (id, expected) => `document.getElementById(${JSON.stringify(id)})?.textContent === ${JSON.stringify(expected)}`

test('the mirror sends only its live seat’s game numbers and outline, and turns off', { timeout: 260_000 }, async t => {
  const server = await standIn(t)
  const { origin, calls, inputs, small, pier } = server
  const browser = await openBrowser(t, { args: [
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-swiftshader',
    ...(VIDEO ? [`--use-file-for-fake-video-capture=${resolve(VIDEO)}`] : []),
  ] })
  if (!browser) return t.skip('no Chrome here')

  const page = await browser.page({ mobile: true, width: 390, height: 844, url: 'about:blank' })
  const requests = []
  const posts = []
  const sizes = []
  const watchers = []
  browser.on(({ method, params }) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'worker') {
      const sid = params.sessionId
      watchers.push(browser.send('Network.enable', {}, sid)
        .finally(() => browser.send('Runtime.runIfWaitingForDebugger', {}, sid)).catch(() => {}))
    }
    if (method === 'Network.requestWillBeSent') {
      requests.push(params.request.url)
      if (params.request.postData && !params.request.url.includes('/api/mirror?')) posts.push({ path: new URL(params.request.url).pathname, body: JSON.parse(params.request.postData) })
    }
    if (method === 'Network.webSocketCreated' || method === 'Network.webTransportCreated') requests.push(params.url)
  })
  await page.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker' }, { exclude: true }] })
  await page.send('Network.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: SPY })
  if (EVIDENCE) mkdirSync(EVIDENCE, { recursive: true })
  const shot = name => EVIDENCE ? page.shot(join(EVIDENCE, name + '.png')) : null
  const sign = (text, timeoutMs) => page.until(textIs('sign', text), text, timeoutMs)
  const click = async (id = 'action') => {
    const { x, y } = await page.run(`(() => {
      const rect = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const actionReady = () => page.until("!document.getElementById('action').disabled", 'the camera button')
  const track = state => page.until(`tracks.at(-1)?.readyState === '${state}'`, `track ${state}`)
  const navigate = () => page.send('Page.navigate', { url: origin + '/camera' })
  const seeing = () => sign('I see you!', 60_000)

  await navigate()
  await sign('No body game is playing')
  assert.equal(await page.run('askedFor.length'), 0)
  assert.equal(await page.run("document.getElementById('back').getAttribute('href')"), '/')
  assert.ok(!requests.some(url => url.includes('/camera/model/')))
  await shot('01-no-game')

  pier('camera', 'watch')
  await navigate()
  await sign('Camera setup')
  await actionReady()
  for (const [name, width, height, mobile, ipad] of [
    ['phone-upright', 390, 844, true, false], ['phone-sideways', 844, 390, true, false],
    ['ipad', 820, 1180, true, true], ['small-iphone', 320, 568, true, false], ['desktop', 1280, 800, false, false],
  ]) {
    const agent = ipad ? 'Mozilla/5.0 (iPad) AppleWebKit/605.1.15 Version/18.0 Safari/604.1' : ''
    await page.send('Emulation.setUserAgentOverride', { userAgent: agent })
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
    await navigate()
    await actionReady()
    const layout = await page.run(`(() => {
      const rect = document.getElementById('action').getBoundingClientRect()
      const picture = document.querySelector('#setup svg').getBoundingClientRect()
      const steps = [...document.querySelectorAll('#setup li')]
      return { overflow: document.documentElement.scrollWidth - innerWidth, bottom: Math.round(rect.bottom),
        top: Math.round(rect.top), height: Math.round(rect.height), viewport: innerHeight, ipad: !document.getElementById('ipad').hidden,
        picture: Math.round(picture.height), steps: steps.map(step => step.textContent.trim()),
        textSize: parseFloat(getComputedStyle(steps[0]).fontSize),
        marked: steps.every(step => getComputedStyle(step, '::before').content !== 'none') }
    })()`)
    assert.ok(layout.overflow === 0 && layout.top >= 0 && layout.bottom <= height && layout.height >= 44, name + ' ' + JSON.stringify(layout))
    assert.equal(layout.ipad, ipad)
    assert.deepEqual(layout.steps, ['Lay the phone on its side under the TV, screen facing you',
      'Clear the floor. Mind the ceiling fan. Bare feet or shoes, no socks', 'One player in the picture'])
    assert.ok(layout.marked && layout.picture >= 60, name + ' has a readable drawing and marks')
    assert.ok(layout.textSize >= (ipad || width > 800 ? 20 : 16), name + ' instructions are large enough')
    const { steps, marked, ...dimensions } = layout
    sizes.push({ name, ...dimensions })
    await shot('02-setup-' + name)
  }

  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  server.taken(true)
  await click()
  await sign('Another camera is on')
  assert.equal(await page.run('askedFor.length'), 0)
  assert.equal(inputs.length, 0)
  server.taken(false)
  await navigate()
  await actionReady()
  await page.run('window.denyCamera = true')
  await click()
  await sign('Camera off')
  await until(() => calls.at(-1)?.fields.on === 'no', 'a denied camera releases the seat')
  assert.equal(await page.run('tracks.length'), 0)
  assert.match(await page.run('document.body.innerText'), /Allow it in the browser/)
  await shot('03-permission-denied')
  await page.run('window.denyCamera = false')
  await actionReady()
  const firstPlay = calls.length
  await click()
  await sign('Getting ready')
  await until(() => calls.at(-1)?.fields.on === 'soon', 'the camera seat reservation')
  assert.equal(server.view().panel.step, 'camera')
  assert.equal(inputs.length, 0)
  await track('live')
  await page.until("document.querySelector('main').dataset.preview === 'on' && document.getElementById('video').videoWidth > 0", 'the picture while the model warms up')
  assert.equal(server.view().panel.step, 'camera')
  await until(() => small.some(({ step, bytes }) => step === 'camera' && bytes > 500), 'the small picture for the TV, before anything else')
  await shot('03-getting-ready')
  await seeing()
  await until(() => inputs.some(body => body.more?.[0] === 0), 'the first tracked body', 20_000)
  assert.deepEqual(calls.slice(firstPlay, firstPlay + 2).map(call => call.fields.on), ['soon', 'yes'])
  assert.equal(server.view().you.isHost, false)
  assert.equal(await page.run('askedFor.at(-1).audio'), false)
  assert.deepEqual(await page.run('askedFor.at(-1).video.frameRate'), { ideal: 60 })
  assert.equal(await page.run('askedFor.at(-1).video.facingMode.ideal'), 'user')
  assert.equal(await page.run('sawOwnRightAtPictureLeft'), true)
  if (!VIDEO) assert.deepEqual(await page.run('parts'), ['CPU'], 'fast enough, so the graphics chip isn’t tried')
  const chip = await page.run("sessionStorage.getItem('hafa-camera-chip')")
  assert.ok(['CPU', 'GPU'].includes(chip))
  assert.deepEqual(await page.run('Object.keys(sessionStorage)'), ['hafa-camera-chip'])
  for (const [name, width, height] of [['phone-upright', 390, 844], ['phone-sideways', 844, 390], ['ipad', 820, 1180], ['small-iphone', 320, 568], ['desktop', 1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    const layout = await page.run(`(() => {
      const box = id => {
        const { x, y, width, height } = document.getElementById(id).getBoundingClientRect()
        return { x, y, width, height }
      }
      return { x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight,
        front: box('front'), back: box('back-lens'), stop: box('action'), video: box('video'), shape: document.getElementById('video').videoWidth / document.getElementById('video').videoHeight,
        mirrored: ['video', 'outline'].every(id => getComputedStyle(document.getElementById(id)).transform.startsWith('matrix(-1,')),
        errors: window.failures }
    })()`)
    assert.deepEqual([layout.x, layout.y, layout.errors], [0, 0, []], name)
    assert.equal(layout.mirrored, true)
    // The whole picture, as large as it goes: whoever the camera sees is on the screen.
    const { video } = layout
    assert.ok(Math.abs(video.width / video.height - layout.shape) < 0.02, name + ' ' + JSON.stringify(video))
    assert.ok(video.x >= -1 && video.y >= -1 && video.x + video.width <= width + 1 && video.y + video.height <= height + 1, name)
    assert.ok(video.width >= width - 1 || video.height >= height - 1, name)
    for (const button of [layout.front, layout.back, layout.stop]) {
      assert.ok(button.width >= 44 && button.height >= 44 && button.y + button.height <= height, name)
    }
    await shot('04-camera-on-' + name)
  }
  assert.ok(small.every(({ n }, i) => i === 0 || n === 1 || n > small[i - 1].n), 'counted up, for each connection')
  assert.match(await page.run("document.getElementById('privacy').textContent"), /only to your TV. Nothing is saved/)
  await click('outline-only')
  await until(() => small.at(-1).off, 'the TV’s picture taken away')
  assert.equal(await page.run("document.getElementById('privacy').textContent"), 'No picture leaves this device.')
  await delay(600)
  assert.ok(small.at(-1).off, 'and none comes after it')
  await shot('04-outline-only')
  await click('outline-only')
  await until(() => !small.at(-1).off, 'the picture again')

  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  pier('run', 'camera')
  await sign('Camera on')
  const round = server.view().stageNumber
  const beforeFlip = calls.length
  await click('back-lens')
  await page.until("tracks.length === 2 && tracks[0].readyState === 'ended'", 'the back camera replaces the front')
  await sign('Camera on')
  assert.deepEqual(calls.slice(beforeFlip).map(call => call.fields.on), ['soon', 'yes'])
  assert.equal(server.view().stageNumber, round)
  assert.equal(server.view().panel.role, 'camera')
  assert.equal(await page.run("localStorage.getItem('hafa-camera-facing')"), 'back')
  assert.equal(await page.run("document.getElementById('back-lens').getAttribute('aria-pressed')"), 'true')
  await shot('04-back-camera-in-run')
  await click('info')
  assert.equal(await page.run('window.copiedReport === undefined'), true)
  await click('copy')
  const copied = await page.run('window.copiedReport')
  assert.match(copied, /Camera: Back/)
  assert.match(copied, /Picture size: \d+ × \d+/)
  assert.match(copied, /Looks with 0 \/ 1 \/ 2 bodies:/)
  assert.match(copied, /Seconds without a word:/)
  assert.doesNotMatch(copied, /https?:|games\.example\.test|made-up-seat|player-2|\[[-\d, ]+\]/)
  await shot('04-camera-report')
  await click('info')
  await until(() => new Set(inputs.filter(body => body.round === round && body.button > 0).map(body => body.button)).size >= 3,
    'three jumps in the run', 30_000)
  await page.run('window.makeDark = true')
  await sign('Too dark')
  await until(() => inputs.some(body => body.more?.[0] === 5), 'the too-dark sign')
  await shot('05-too-dark')
  await page.run('window.makeDark = false')
  await sign('Camera on')

  pier('rest', 'camera')
  await page.run('window.armsUp = true')
  await until(() => calls.some(call => call.action === 'again'), 'the held arms after resting', 16_000)
  await delay(1_200)
  assert.equal(calls.filter(call => call.action === 'again').length, 1)
  await page.run('window.armsUp = false')

  // Taking over the seat or switching games makes all camera input stop, even if the video is still real.
  await page.run("Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange'))")
  await track('ended')
  await until(() => calls.at(-1)?.fields.on === 'no', 'camera off on the TV')
  await sign('Camera off')
  assert.match(await page.run('document.body.innerText'), /was hidden/)
  await click('copy')
  assert.match(await page.run('window.copiedReport'), /Brightness/)
  await shot('06-hidden')
  const before = inputs.length
  await delay(300)
  assert.equal(inputs.length, before)
  await navigate()
  await actionReady()
  await click()
  await seeing()
  assert.equal(await page.run('askedFor.at(-1).video.facingMode.ideal'), 'environment')
  await page.until('sawOwnRightAtPictureLeft', 'the unmirrored back-camera pose')
  assert.deepEqual(await page.run('parts'), [chip])

  await page.block(['*/api/here'])
  await sign('No TV', 9_000)
  await shot('07-no-tv')
  await track('ended')
  await sign('Camera off')
  await page.block([])
  await actionReady()
  await page.run('window.waitForTV = true')
  await click()
  await page.until("typeof window.cameraMayOpen === 'function'", 'permission to open the camera')
  // The TV can move on while the camera is still opening. It only needs to hear "yes" in the camera step.
  pier('meet', 'camera')
  await page.until("window.phoneStep === 'meet'", 'the TV moving on')
  await page.run('window.waitForTV = false; cameraMayOpen()')
  await seeing()
  const skipped = server.view().stageNumber
  await until(() => inputs.some(body => body.round === skipped && body.more?.[0] === 0), 'tracking after the TV moves on')
  const tapsBeforeSeatLoss = calls.length
  server.show({ ...server.view(), panel: { ...server.view().panel, role: 'watch' } })
  await track('ended')
  const out = inputs.length
  await delay(300)
  assert.equal(inputs.length, out)
  assert.equal(calls.length, tapsBeforeSeatLoss, 'the TV took the role away itself')

  pier('camera', 'watch')
  await actionReady()
  await click()
  await seeing()
  server.show({ ...server.view(), status: 'results' })
  await track('ended')
  await sign('Game over')
  assert.ok(await page.run(textIs('hint', 'Going back to play…')))
  await shot('08-game-over')

  // Nobody is near the phone to press a button. The graphics chip hangs, and so does the processor after it:
  // a third worker starts by itself, and what it sees counts from its first answer.
  pier('camera', 'watch')
  await navigate()
  await actionReady()
  await page.run(`window.old = true; sessionStorage.clear(); location.reload()`)
  await page.until("!window.old && window.starts?.length === 0", 'a page that knows no chip')
  await actionReady()
  await page.run(`window.modelMs = 40; window.hangingStarts = ['1 GPU', '2 CPU']`)
  const starts = calls.length
  await click()
  await page.until('starts.length === 4', 'the start by itself', 80_000)
  const again = Date.now()
  assert.equal(await page.run('window.remembered'), 0, 'nothing is remembered before it has answered')
  await seeing()
  if (!VIDEO) assert.ok(Date.now() - again < 3_000, 'without measuring once more')
  assert.deepEqual(await page.run('starts'), ['1 CPU', '1 GPU', '2 CPU', '3 CPU'])
  assert.equal(await page.run('tracks.length'), 1, 'with the same camera')
  assert.deepEqual(calls.slice(starts).map(call => call.fields.on), ['soon', 'yes'], 'and the TV waits')
  assert.equal(await page.run("sessionStorage.getItem('hafa-camera-chip')"), 'CPU')

  await click()
  await actionReady()
  await page.send('Page.navigate', { url: 'about:blank' })
  await page.send('Page.navigate', { url: origin + '/camera#now' })
  await page.until("!location.hash && window.askedFor?.length === 1", 'the one automatic start and the clean address')
  await sign('Camera off')
  await actionReady()
  assert.match(await page.run('document.body.innerText'), /Tap to allow the camera/)
  await click()
  await seeing()
  assert.equal(await page.run('askedFor.length'), 3, 'the tap can open a camera that refused the rate constraint')
  assert.equal(await page.run("Object.hasOwn(askedFor.at(-1).video, 'frameRate')"), false)
  assert.deepEqual(await page.run('window.failures'), [])

  await Promise.all(watchers)
  assert.ok(requests.every(url => new URL(url).origin === origin), 'the page and its workers only contacted the local server')
  assert.ok(requests.some(url => url.endsWith('/camera/model/vision_bundle.mjs')))
  assert.ok(inputs.length > 20)
  assert.ok(inputs.some(({ more }) => more.length === 34))
  assert.ok(inputs.some(({ more }) => more.length === 8 && more[0] === 5))
  for (const { path, body } of posts) {
    if (path === '/api/input') {
      const { more, x, y, button, n, round, connection, ...rest } = body
      assert.deepEqual(rest, {})
      assert.equal(typeof connection, 'string')
      assert.ok([button, n, round].every(Number.isInteger))
      assert.equal(x, null)
      assert.equal(y, null)
      assert.ok(more, 'a camera packet is a pose')
      assert.ok([8, 34].includes(more.length))
      const [status, side, crouch, lean, left, right, age, wide, ...outline] = more
      assert.ok(more.every(Number.isInteger))
      assert.ok([0, 1, 2, 3, 4, 5, 7, 8, 10].includes(status))
      assert.ok(wide > 0)
      if (status === 4 || status === 5) assert.equal(more.length, 8)
      for (let i = 0; i < outline.length; i += 2) {
        const [x, y] = outline.slice(i, i + 2)
        assert.ok((x === -1 && y === -1) || (x >= 0 && x <= 100 && y >= 0 && y <= 100))
      }
      assert.ok([side, lean].every(value => Math.abs(value) <= 100))
      assert.ok([crouch, left, right].every(value => value >= 0 && value <= 100))
      assert.ok(age >= 0 && age <= 1000)
    } else if (path === '/api/do') {
      assert.ok(body.type === 'act' && ['camera', 'again'].includes(body.action))
      assert.deepEqual(Object.keys(body).sort(), ['action', 'connection', 'fields', 'stage', 'type'])
      assert.deepEqual(Object.keys(body.fields), body.action === 'camera' ? ['on'] : [])
    } else if (path === '/api/session') assert.deepEqual(body, {})
    else if (path === '/api/here') assert.deepEqual(Object.keys(body), ['connection'])
    else assert.fail('unexpected POST ' + path)
  }
  const policy = await page.run(`new Promise(resolve => {
    document.addEventListener('securitypolicyviolation', event => resolve(event.effectiveDirective), { once: true })
    fetch('https://outside.example.test/no-picture').catch(() => {})
  })`)
  assert.equal(policy, 'connect-src')
  const rounds = new Map()
  const jumpAges = inputs.filter(({ round, button }) => {
    const last = rounds.get(round) ?? 0
    rounds.set(round, button)
    return button > last
  }).map(({ more }) => more[6]).sort((a, b) => a - b)
  const jumpAgeMedianMs = jumpAges[Math.floor(jumpAges.length / 2)]
  const running = inputs.filter(body => body.round === round)
  const runPacketsPerSecond = Math.round((running.length - 1) * 1_000 / (running.at(-1).receivedAt - running[0].receivedAt) * 10) / 10
  t.diagnostic(JSON.stringify({ sizes, requests: requests.length - 1, poses: inputs.length, taps: calls.length,
    jumps: jumpAges.length, jumpAgeMedianMs, runPacketsPerSecond, chip }))
  if (EVIDENCE) writeFileSync(join(EVIDENCE, 'network.json'), JSON.stringify({
    sizes, requests: [...new Set(requests.filter(url => new URL(url).origin === origin).map(url => new URL(url).pathname))].sort(),
    posts: Object.fromEntries([...new Set(posts.map(post => post.path))].map(path => [path, posts.filter(post => post.path === path).length])),
    posePacketsAccepted: inputs.length, cameraTapValues: [...new Set(calls.filter(call => call.action === 'camera').map(call => call.fields.on))],
    onlySameOrigin: true, blockedBy: policy, jumps: jumpAges.length, jumpAgeMedianMs, runPacketsPerSecond, chip,
  }, null, 2) + '\n')
})
