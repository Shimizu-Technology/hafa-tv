// The page's numbers, what the server answers, and the whole page in Chrome with Chrome's own pretend camera. The body
// model isn't in Git, so a stand-in takes its place: it sees a made-up person who jumps every two seconds.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { loadContent } from '../content.mjs'
import { GAME_SECURITY_HEADERS, loadGuestAssets } from '../http.mjs'
import { HOST, call, startTvServer, until } from '../live/tv-server.mjs'
import { MODULES_DIR, loadModules } from '../modules.mjs'
import { configFromEnv } from '../server.mjs'
import { openBrowser } from '../test-browser.mjs'
import { MODEL_FILES, loadCameraAssets } from './assets.mjs'
import { createNumbers, rowsOf, textOf } from './numbers.mjs'

test('the numbers of a round, and the same as text', () => {
  const numbers = createNumbers(1_000)
  // Two whole minutes, 30 pictures a second and then 20.
  for (let i = 0; i < 1_800; i++) numbers.look({ at: 1_000 + i * 1_000 / 30, model: 20 })
  for (let i = 0; i < 1_200; i++) numbers.look({ at: 61_000 + i * 50, model: 30 })
  for (const [sent, answer, ok] of [[40, 5, true], [50, 7, true], [90, 20, false]]) {
    const jump = { takenAt: 5_000, foundAt: 5_030, sentAt: null }
    const n = numbers.jump(jump)
    jump.sentAt = 5_000 + sent
    numbers.answered(n, answer, ok)
  }
  numbers.end(121_000)
  numbers.end(999_000)
  const summary = numbers.summary(500_000)
  assert.equal(summary.ran, 120_000)
  assert.deepEqual([summary.jumps, summary.sent, summary.taken], [3, 3, 2])
  const rows = Object.fromEntries(rowsOf(summary, {
    what: 'Reef Run', speeds: { CPU: { half: 20.4, bodies: true }, GPU: { error: 'too slow' } }, used: 'CPU', sends: true, clock: 'camera', camera: 'front',
  }))
  assert.equal(rows['Pictures a second'], '25.0')
  assert.equal(rows['Model, half within'], '20 ms')
  assert.equal(rows['Model, 95% within'], '30 ms')
  assert.equal(rows['Processor'], '20 ms')
  assert.match(rows['Graphics chip'], /didn't work: too slow/)
  assert.equal(rows['Picture to press sent, half within'], '50 ms')
  assert.equal(rows['Picture to press sent, 95% within'], '90 ms')
  assert.equal(rows['Press to answer, half within'], '7 ms')
  assert.equal(rows['Presses the game took'], '2 of 3')
  assert.equal(rows['Ran for'], '2 min 0 s')
  assert.equal(rows['Slower with time?'], 'Minute 1: 30.0 pictures a second, 20 ms. Minute 2: 20.0, 30 ms')
  assert.match(textOf(Object.entries(rows)), /^Hafa TV camera test\nWhat: Reef Run\n/)
})

test('a round with nothing in it has rows too, and none of them is a made-up number', () => {
  const rows = rowsOf(createNumbers(0).summary(100), {
    what: 'Jump 20 times', speeds: { CPU: { half: 9, bodies: false }, GPU: { half: 8, bodies: false } }, used: 'GPU', sends: false, clock: 'page', camera: 'back',
  })
  assert.equal(Object.fromEntries(rows)['Model, half within'], 'no number')
  assert.doesNotMatch(textOf(rows), /NaN|undefined|null|Infinity/)
})

// The model's four files, with this instead of what's in them.
const STAND_IN = `
const G = 9.81, SPEED = 2, AIR = 2 * SPEED / G
function high(ms) { // How far up the body is, in metres: a dip, a push, 0.2 m of flight, every two seconds.
  const t = ms / 1000 % 2
  if (t < 0.2) return -0.15 * Math.sin(Math.PI / 2 * t / 0.2)
  if (t < 0.35) return -0.15 + 0.15 * ((t - 0.2) / 0.15) ** 2
  const s = t - 0.35
  return s < AIR ? SPEED * s - G * s * s / 2 : 0
}
export class PoseLandmarker {
  static async createFromOptions(files, { baseOptions }) {
    if (baseOptions.delegate === 'GPU') throw new Error('no chip here')
    return new PoseLandmarker()
  }
  close() {}
  detectForVideo(picture, at, done) {
    const up = high(at)
    const feet = Math.max(0, up)
    const put = (x, metres) => ({ x, y: 0.9 - metres * 0.4, visibility: 0.98 })
    const body = Array.from({ length: 33 }, () => put(0.5, 1.6 + up))
    body[11] = put(0.55, 1.4 + up); body[12] = put(0.45, 1.4 + up)
    body[23] = put(0.53, 0.9 + up); body[24] = put(0.47, 0.9 + up)
    body[25] = put(0.53, 0.5 + up); body[26] = put(0.47, 0.5 + up)
    for (const n of [27, 29, 31]) body[n] = put(0.53, 0.08 + feet)
    for (const n of [28, 30, 32]) body[n] = put(0.47, 0.08 + feet)
    done({ landmarks: [body] })
  }
}`

function standIn(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-camera-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sums = new Map()
  for (const name of MODEL_FILES.keys()) {
    const text = name === 'vision_bundle.mjs' ? STAND_IN : name.endsWith('.js') ? 'export default () => {}' : 'made up'
    writeFileSync(join(dir, name), text)
    sums.set(name, { sum: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text) })
  }
  return { dir, sums }
}

const PAGES = ['/camera', '/camera/test', '/camera/trial.js', '/camera/trial.css', '/camera/capture.mjs', '/camera/house.mjs', '/camera/input.mjs', '/camera/mirror.mjs', '/camera/picture.mjs', '/camera/picture-worker.js', '/camera/live-picture.mjs', '/camera/live-picture-worker.js', '/camera/moves.mjs', '/camera/intent.mjs', '/camera/page.js', '/camera/page.css', '/camera/worker.js', '/camera/rotation.mjs', '/camera/jump.mjs', '/camera/signs.mjs', '/camera/numbers.mjs']
const get = (server, path, method = 'GET') => call(server.games.origin, path, { method })

test('off, and with files that are wrong, every address of it answers like any unknown one', async t => {
  assert.equal(configFromEnv({}).cameraDir, undefined)
  assert.equal(configFromEnv({ HAFA_GAMES_CAMERA: '/somewhere' }).cameraDir, '/somewhere')
  const { dir } = standIn(t) // Good names, and not the bytes in model.sha256.
  const empty = join(dir, 'empty')
  mkdirSync(empty)
  for (const [cameraDir, says] of [[undefined, []], [dir, ['gamesCameraFilesWrong']], [empty, ['gamesCameraFilesWrong']], ['games/camera/files', ['gamesCameraFilesWrong']]]) {
    const reports = []
    const server = await startTvServer({ config: { cameraDir }, report: event => reports.push(event) })
    try {
      assert.deepEqual(reports.filter(event => /camera/i.test(event)), says)
      const plain = ({ status, headers: { date, ...headers }, bytes }) => ({ status, headers, text: String(bytes) })
      const unknown = plain(await get(server, '/nothing-here'))
      assert.equal(unknown.status, 404)
      for (const path of [...PAGES, ...[...MODEL_FILES.keys()].map(name => `/camera/model/${name}`)]) {
        assert.deepEqual(plain(await get(server, path)), unknown, path)
      }
      assert.equal((await get(server, '/')).status, 200, 'and the games go on')
    } finally { await server.close() }
  }
})

// Each in a program of its own, so that one that never comes back is a failure and not a test that hangs.
test('the folder with the model: only the exact files, no link, no pipe, nothing extra, and nothing is waited for', t => {
  const load = ({ dir, sums }) => {
    const program = `const { loadCameraAssets } = await import(${JSON.stringify(new URL('./assets.mjs', import.meta.url))})
      try { console.log(loadCameraAssets(process.argv[1], new Map(JSON.parse(process.argv[2]))).size) } catch { console.log('refused') }`
    return execFileSync(process.execPath, ['--input-type=module', '-e', program, dir, JSON.stringify([...sums])], { encoding: 'utf8', timeout: 20_000 }).trim()
  }
  assert.equal(load(standIn(t)), String(PAGES.length + MODEL_FILES.size))
  const spoil = {
    'a link to the right file': path => { const real = join(mkdtempSync(join(tmpdir(), 'hafa-camera-')), 'real'); t.after(() => rmSync(join(real, '..'), { recursive: true })); renameSync(path, real); symlinkSync(real, path) },
    'a pipe': path => { rmSync(path); execFileSync('mkfifo', [path]) },
    'a file without an end': path => { rmSync(path); symlinkSync('/dev/zero', path) },
    'far too big': path => truncateSync(path, 2 ** 40),
    'one byte short': path => truncateSync(path, 6),
    'other bytes of the same length': path => writeFileSync(path, 'mode up'),
    'a folder': path => { rmSync(path); mkdirSync(path) },
    'missing': path => rmSync(path),
    'something extra': path => writeFileSync(`${path}.txt`, 'extra'),
  }
  for (const [what, change] of Object.entries(spoil)) {
    const made = standIn(t)
    change(join(made.dir, 'pose_landmarker_lite.task'))
    assert.equal(load(made), 'refused', what)
  }
  const { dir, sums } = standIn(t)
  symlinkSync(dir, `${dir}-link`)
  t.after(() => rmSync(`${dir}-link`, { force: true }))
  assert.equal(load({ dir: `${dir}-link`, sums }), 'refused', 'the folder itself is a link')
})

// The real server with the camera page on, and the stand-in for the model.
async function serverWithCamera(t) {
  const { dir, sums } = standIn(t)
  const { modules } = await loadModules([MODULES_DIR])
  const guestAssets = loadGuestAssets({ publicDir: fileURLToPath(new URL('../public', import.meta.url)), art: loadContent().art, modules })
  for (const [route, asset] of loadCameraAssets(dir, sums)) guestAssets.set(route, asset)
  const server = await startTvServer({ moduleDirs: [MODULES_DIR], options: { guestAssets } })
  t.after(() => server.close())
  return server
}

test('on: only its own files may use WebAssembly and the camera, nothing outside this server, and no menu knows it', async t => {
  const server = await serverWithCamera(t)
  for (const path of [...PAGES, ...[...MODEL_FILES.keys()].map(name => `/camera/model/${name}`)]) {
    const { status, headers } = await get(server, path)
    assert.equal(status, 200, path)
    const rule = headers['content-security-policy']
    assert.match(rule, /default-src 'none'; connect-src 'self';.* script-src 'self' 'wasm-unsafe-eval'; worker-src 'self';/, path)
    assert.doesNotMatch(rule, /https?:|\*|data:|blob:|'unsafe-/, path)
    assert.match(headers['permissions-policy'], /camera=\(self\), microphone=\(\)/, path)
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['hafa-size'], path.startsWith('/camera/model/') ? String((await get(server, path)).bytes.length) : undefined, path)
    assert.equal(headers['cache-control'], path.startsWith('/camera/model/') ? 'private, max-age=14400' : 'no-store', path)
  }
  for (const path of ['/', '/app.js', '/live/phone.js', '/nothing-here']) {
    const { headers, bytes } = await get(server, path)
    assert.equal(headers['content-security-policy'], GAME_SECURITY_HEADERS['Content-Security-Policy'], path)
    assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=(), display-capture=()', path)
    assert.doesNotMatch(String(bytes), /\/camera\b/, `${path} says nothing about the page`)
  }
  assert.equal((await get(server, '/camera', 'POST')).status, 405)
  for (const path of ['/camera/', '/camera/model/', '/camera/measure.mjs', '/camera/model.sha256', '/camera/model/../assets.mjs']) assert.equal((await get(server, path)).status, 404, path)
})

test('a big file goes packed to a browser that can take it, and plain to any other', async t => {
  const { dir, sums } = standIn(t)
  const text = 'the same words again. '.repeat(5_000)
  writeFileSync(join(dir, 'pose_landmarker_lite.task'), text)
  sums.set('pose_landmarker_lite.task', { sum: createHash('sha256').update(text).digest('hex'), size: text.length })
  const assets = loadCameraAssets(dir, sums)
  const path = '/camera/model/pose_landmarker_lite.task'
  assert.equal(String(assets.get(path).bytes), text)
  await until(() => assets.get(path).packed, 'the packed one')
  const guestAssets = loadGuestAssets({ publicDir: fileURLToPath(new URL('../public', import.meta.url)), art: loadContent().art, modules: (await loadModules([MODULES_DIR])).modules })
  for (const [route, asset] of assets) guestAssets.set(route, asset)
  const server = await startTvServer({ moduleDirs: [MODULES_DIR], options: { guestAssets } })
  t.after(() => server.close())
  const ask = accept => call(server.games.origin, path, { method: 'GET', headers: accept ? { 'Accept-Encoding': accept } : {} })
  for (const accept of ['gzip, deflate, br', 'br;q=0.5, gzip', 'gzip, BR ; q=1']) {
    const { headers, bytes } = await ask(accept)
    assert.deepEqual([headers['content-encoding'], headers.vary, headers['hafa-size']], ['br', 'Accept-Encoding', String(text.length)], accept)
    assert.ok(bytes.length < 1_000)
    assert.equal(String(brotliDecompressSync(bytes)), text)
  }
  for (const accept of [undefined, 'gzip', 'br;q=0', 'gzip, br; q=0.0', 'gzip, br;q=0 , deflate']) {
    const { headers, bytes } = await ask(accept)
    assert.deepEqual([headers['content-encoding'], headers.vary, String(bytes)], [undefined, 'Accept-Encoding', text], String(accept))
  }
})

const WATCH = `(() => {
  // With window.line, the body model stops coming after half of it: 'slow' until that changes, 'dead' for good.
  const realFetch = fetch
  window.modelAsks = 0
  window.fetch = async (url, options) => {
    // What the browser kept from before the server said the size.
    if (window.old && String(url).startsWith('/camera/model/')) {
      const { status, headers, body } = await realFetch(url, options)
      const { 'hafa-size': size, ...rest } = Object.fromEntries(headers)
      return new Response(body, { status, headers: rest })
    }
    if (!String(url).endsWith('.task')) return realFetch(url, options)
    modelAsks += 1
    const answer = await realFetch(url, options)
    if (!window.line) return answer
    const bytes = new Uint8Array(await answer.arrayBuffer())
    const { signal } = options
    return new Response(new ReadableStream({ async start(out) {
      signal.addEventListener('abort', () => out.error(signal.reason))
      out.enqueue(bytes.slice(0, 4))
      while (window.line && !signal.aborted) await new Promise(done => setTimeout(done, 50))
      if (signal.aborted) return
      out.enqueue(bytes.slice(4))
      out.close()
    } }), { headers: answer.headers })
  }
  window.tracks = []
  window.askedFor = []
  const { mediaDevices } = navigator
  const real = mediaDevices.getUserMedia.bind(mediaDevices)
  // With window.hangs, the worker is one that never says that again: 'started' or 'joints'.
  const RealWorker = Worker
  window.Worker = class extends RealWorker {
    set onmessage(hear) { super.onmessage = ev => { if (!(window.hangs in ev.data)) hear(ev) } }
  }
  window.streams = []
  const RealSource = EventSource
  window.EventSource = class extends RealSource { constructor(...all) { super(...all); streams.push(this) } }
  mediaDevices.getUserMedia = async wish => { askedFor.push(wish); const media = await real(wish); tracks.push(...media.getTracks()); return media }
})()`
const cameras = `tracks.map(track => track.kind + ' ' + track.readyState).join()`

// The page with a seat in a real room. null when there's no Chrome.
async function openCameraPage(t, before = '') {
  const server = await serverWithCamera(t)
  const { hub, origin } = server.games
  const browser = await openBrowser(t, { args: [
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  ] })
  if (!browser) return null

  await server.sign('focus')
  server.matched()
  await until(() => hub.getRoom(), 'the room')
  const { stream } = (await server.sign('pulse')).data
  const tv = await call(server.games.screenOrigin, `/stream/${stream}`, { method: 'GET' })
  tv.resume()
  t.after(() => tv.destroy())
  const beat = setInterval(() => void server.sign('pulse').catch(() => {}), 2_000)
  t.after(() => clearInterval(beat))
  const { code } = hub.getRoom().getState()

  const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  const asked = []
  browser.on(({ method, params }) => {
    if (method === 'Network.requestWillBeSent') asked.push(params.request)
    if (method === 'Network.webSocketCreated' || method === 'Network.webTransportCreated') asked.push({ url: params.url })
  })
  await page.send('Network.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: before + WATCH })
  await page.send('Page.navigate', { url: `${origin}/camera/test#${code}` })
  const click = name => page.run(`document.querySelector(${JSON.stringify(name)}).click()`)
  const cameraOn = `!document.getElementById('on').hidden`
  const numbers = `!document.getElementById('numbers').hidden`

  await page.until(`!document.getElementById('join').hidden && document.getElementById('code').value.length === 4`, 'the letters')
  assert.equal(await page.run(cameraOn), false)
  await click('#join button')
  await page.until(`document.querySelector('#animals button:not(:disabled)')`, 'the animals')
  await page.run(`document.getElementById('name').value = 'Mo'`)
  await click('#animals button:not(:disabled)')
  await page.until(`!document.getElementById('play').disabled`, 'a seat')
  assert.equal(await page.run('askedFor.length'), 0, 'the camera waits for the button')
  return { server, hub, origin, page, asked, click, cameraOn, numbers }
}

test('the page in Chrome: a jump is a press in Reef Run, only the press leaves, and the camera stops', { timeout: 240_000 }, async t => {
  const opened = await openCameraPage(t)
  if (!opened) return t.skip('no Chrome here')
  const { server, hub, origin, page, asked, click, cameraOn, numbers } = opened

  await t.test('counting without a game sends nothing about a jump', async () => {
    await click('button[value=jumps]')
    await page.until(cameraOn, 'the camera')
    assert.match(await page.run(`document.getElementById('on').innerText`), /Camera on/)
    await page.until(`!document.getElementById('count').hidden && Number(document.getElementById('count').textContent) >= 3`, 'three jumps', 90_000)
    assert.equal(asked.filter(({ url }) => url.endsWith('/api/input')).length, 0)
    await click('#stop')
    await page.until(numbers, 'the numbers')
    assert.equal(await page.run(cameras), 'video ended')
    assert.equal(await page.run(cameraOn), false)
    const text = await page.run(`document.getElementById('rows').innerText`)
    assert.match(text, /Graphics chip\s+didn't work: no chip here/)
    assert.match(text, /Jumps counted\s+[3-9]/)
  })

  await t.test('in Reef Run the server gets one press for each jump', async () => {
    const presses = []
    const { input } = hub
    hub.input = (token, connection, thumb) => {
      const answer = input(token, connection, thumb)
      if (thumb.button % 2 === 1 && thumb.button !== presses.at(-1)?.button) presses.push({ button: thumb.button, ok: answer.ok })
      return answer
    }
    await click('#again')
    await click('button[value=play]')
    await page.until(`!document.getElementById('go').hidden`, 'Start', 90_000)
    await click('#go')
    await until(() => presses.filter(({ ok }) => ok).length >= 3, 'three presses', 90_000)
    hub.input = input
    await page.run('new Promise(done => setTimeout(done, 500))') // The page hears about the third one a moment later.
    // Somebody else's app comes to the front.
    await page.run(`Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange'))`)
    assert.equal(await page.run(cameras), 'video ended,video ended', 'at once')
    assert.equal(await page.run(cameraOn), false)
    assert.match(await page.run(`document.getElementById('why').textContent`), /hidden, so the camera stopped/)
    assert.match(await page.run(`document.getElementById('rows').innerText`), /Presses the game took\s+[3-9]/)
    await page.run(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`)
    assert.equal(await page.run('tracks.length'), 2, 'and it does not come back by itself')
  })

  await t.test('when the games are closed on the TV, the camera stops', async () => {
    await click('#again')
    await click('button[value=play]')
    await page.until(`tracks.length === 3 && ${cameraOn}`, 'the camera')
    assert.equal((await server.sign('End game')).status, 200)
    await page.until(`!(${cameraOn})`, 'the end')
    assert.equal(await page.run(cameras), 'video ended,video ended,video ended')
  })

  await t.test('nothing but the press left the device, and nothing is kept', async () => {
    const away = asked.filter(({ url }) => !url.startsWith(`${origin}/`) && url !== 'about:blank')
    assert.deepEqual(away.map(({ url }) => url), [], 'every request went to our own server')
    const sent = asked.filter(({ method }) => method === 'POST')
    const fields = {}
    for (const { url, postData } of sent) for (const key of Object.keys(JSON.parse(postData))) (fields[new URL(url).pathname] ??= new Set()).add(key)
    assert.deepEqual(Object.fromEntries(Object.entries(fields).map(([path, keys]) => [path, [...keys].sort()]).sort()), {
      '/api/do': ['connection', 'game', 'name', 'stage', 'type'],
      '/api/here': ['connection'],
      '/api/input': ['button', 'connection', 'n', 'round', 'x', 'y'],
      '/api/join': ['avatar', 'code', 'little'],
      '/api/room': ['code'],
    })
    for (const { url, postData } of sent.filter(({ url }) => url.endsWith('/api/input'))) {
      const { x, y } = JSON.parse(postData)
      assert.deepEqual([x, y], [null, null], 'no thumb on the stick, ever')
    }
    assert.deepEqual(await page.run(`Promise.all([localStorage.length, sessionStorage.length, caches.keys().then(all => all.length), indexedDB.databases().then(all => all.length), document.cookie])`), [0, 0, 0, 0, ''])
    assert.deepEqual(await page.run('askedFor.map(({ audio }) => audio)'), [false, false, false])
  })
})

const marks = `performance.getEntriesByName('hafa-jump').length`

test('the numbers go when the page that shows them is left, and the marks when the camera stops', { timeout: 240_000 }, async t => {
  const opened = await openCameraPage(t)
  if (!opened) return t.skip('no Chrome here')
  const { page, click, cameraOn, numbers } = opened
  const shown = `document.getElementById('rows').innerText + document.getElementById('why').innerText`
  await click('button[value=play]')
  await page.until(`!document.getElementById('go').hidden`, 'Start', 90_000)
  await click('#go')
  await page.until(`${marks} >= 1`, 'a jump in the game', 90_000)
  await click('#stop')
  await page.until(numbers, 'the numbers')
  assert.equal(await page.run(marks), 0, 'after Stop')
  assert.match(await page.run(shown), /Jumps counted/)
  assert.match(await page.run(`document.querySelector('#copy + p').innerText`), /numbers above and nothing else/)
  await click('#again')
  assert.equal(await page.run(`document.getElementById('rows').textContent + document.getElementById('why').textContent`), '', 'after the numbers page')
  await click('button[value=jumps]')
  await page.until(`${cameraOn} && !document.getElementById('count').hidden`, 'the camera', 90_000)
  await page.run(`performance.mark('hafa-jump'); window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))`)
  assert.equal(await page.run(cameras), 'video ended,video ended')
  assert.equal(await page.run(marks), 0, 'after the page was left')
  assert.equal(await page.run(`document.getElementById('rows').textContent + document.getElementById('why').textContent`), '')
  assert.equal(await page.run(numbers), false)
})

test('without the TV: a second or two changes nothing, then the page says so, and after 10 s the camera stops', { timeout: 300_000 }, async t => {
  const opened = await openCameraPage(t)
  if (!opened) return t.skip('no Chrome here')
  const { page, click, cameraOn } = opened
  const sign = `document.getElementById('sign').textContent`
  const state = `tracks.at(-1).readyState`
  const stopped = `!document.getElementById('stopped').hidden`
  const cut = `streams.at(-1).close(); streams.at(-1).dispatchEvent(new Event('error'))`
  await click('button[value=play]')
  await page.until(`!document.getElementById('go').hidden`, 'Start', 90_000)

  await t.test('a short drop', async () => {
    const [before, signs] = [await page.run('streams.length'), new Set()]
    await page.run(cut)
    for (const end = Date.now() + 5_000; Date.now() < end; await new Promise(done => setTimeout(done, 100))) signs.add(await page.run(sign))
    assert.ok(await page.run('streams.length') > before, 'it is back')
    assert.ok(!signs.has('No TV'), [...signs].join())
    assert.equal(await page.run(state), 'live')
  })

  await t.test('gone for good, and started again with the big button', async () => {
    await page.block(['*/api/*'])
    const since = Date.now()
    await page.run(cut)
    await page.until(`${sign} === 'No TV'`, 'the page to say so')
    assert.equal(await page.run(state), 'live', 'not yet')
    assert.match(await page.run(`document.getElementById('hint').textContent`), /Can’t reach the TV. The camera stops in \d+ s/)
    await page.until(`${state} === 'ended'`, 'the camera to stop')
    const took = Date.now() - since
    assert.ok(took > 9_000 && took < 16_000, `${took} ms`)
    assert.equal(await page.run(`${stopped} && !(${cameraOn})`), true)
    assert.match(await page.run(`document.getElementById('stopped').innerText`), /couldn’t be reached for 10 seconds[^]*Start the camera again/)
    await page.block([])
    await click('#restart')
    await page.until(`${cameraOn} && ${state} === 'live'`, 'the camera again')
    assert.equal(await page.run(stopped), false)
    await page.until(`!document.getElementById('go').hidden`, 'Start again', 90_000)
  })

  await t.test('a line that goes quiet without an error', async () => {
    await page.run(`window.quiet = streams.at(-1); window.tell = quiet.onerror; quiet.onerror = null`) // Nobody tells the page that it's gone.
    await page.block(['*/api/*'])
    await page.until(`${state} === 'ended'`, 'the camera to stop')
    assert.equal(await page.run(stopped), true)
    await page.block([])
  })

  await t.test('a line that opens and drops again, while the TV answers nothing else', async () => {
    await page.run(`quiet.onerror = tell`)
    await click('#restart')
    await page.until(`${cameraOn} && ${state} === 'live'`, 'the camera again')
    await page.block(['*/api/here'])
    const since = Date.now()
    const drops = setInterval(() => void page.run(cut).catch(() => {}), 2_500)
    await page.until(`${state} === 'ended'`, 'the camera to stop', 30_000).finally(() => clearInterval(drops))
    assert.ok(Date.now() - since < 20_000)
    await page.block([])
  })

  await t.test('the TV says that the seat is gone, and the line does not: at once', async () => {
    await click('#restart')
    await page.until(`${cameraOn} && ${state} === 'live'`, 'the camera again')
    await page.run(`(() => {
      const { fetch } = window
      window.fetch = (path, options) => {
        if (path === '/api/here') return Promise.resolve(new Response('{"error":"not-joined"}', { status: 409 }))
        if (path === '/api/session') return Promise.resolve(new Response('{"status":"unjoined"}', { status: 200 }))
        return fetch(path, options)
      }
      window.back = () => { window.fetch = fetch }
    })()`)
    const since = Date.now()
    await page.until(`${state} === 'ended'`, 'the camera to stop', 30_000)
    assert.ok(Date.now() - since < 8_000, 'with the next question, and not after 10 s')
    await page.run('back()')
    await page.run(`location.reload()`)
    await page.until(`!document.getElementById('play').disabled`, 'the seat, which was there all the time')
    await click('button[value=play]')
  })

  await t.test('no seat any more: at once', async () => {
    await page.until(`${cameraOn} && ${state} === 'live'`, 'the camera again')
    await page.run(`streams.at(-1).dispatchEvent(new MessageEvent('state', { data: '{"status":"unjoined"}' }))`)
    assert.equal(await page.run(state), 'ended')
    assert.equal(await page.run(cameraOn), false)
    assert.equal(await page.run(`document.getElementById('join').hidden`), false, 'and the letters can be typed again')
  })
})

test('a body model that hangs: the camera stops, the page says so, and the big button tries again', { timeout: 300_000 }, async t => {
  const opened = await openCameraPage(t)
  if (!opened) return t.skip('no Chrome here')
  const { page, click, cameraOn } = opened
  const state = `tracks.at(-1).readyState`
  const counting = `!document.getElementById('count').hidden`
  const ends = async (since, least, most, says) => {
    await page.until(`${state} === 'ended'`, 'the camera to stop', 60_000)
    const took = Date.now() - since
    assert.ok(took > least && took < most, `${took} ms`)
    assert.equal(await page.run(cameraOn), false)
    assert.match(await page.run(`document.getElementById('stopped').innerText`), says)
  }
  await click('button[value=jumps]')
  await page.until(counting, 'the count', 90_000)

  await t.test('while it runs: 5 s', async () => {
    await page.run(`window.hangs = 'joints'`)
    await ends(Date.now(), 4_000, 12_000, /model stopped answering[^]*Start the camera again/)
    await page.run(`window.hangs = null`)
    await click('#restart')
    await page.until(counting, 'the count again', 90_000)
    await click('#stop')
  })

  await t.test('while it starts, also the one that was chosen before: 30 s', async () => {
    await click('#again')
    await page.run(`window.hangs = 'started'`)
    await click('button[value=jumps]')
    await page.until(`${cameraOn} && ${state} === 'live'`, 'the camera')
    await ends(Date.now(), 25_000, 40_000, /model did not start[^]*Start the camera again/)
  })
})

test('a slow line: the page says how far it is, the camera waits, and nobody hears that the phone can’t do it', { timeout: 300_000 }, async t => {
  const opened = await openCameraPage(t, `window.line = 'slow';`)
  if (!opened) return t.skip('no Chrome here')
  const { page, click, cameraOn } = opened
  const getting = `document.getElementById('getting').textContent`
  const stopped = `!document.getElementById('stopped').hidden`
  assert.match(await page.run(getting), /^Getting ready: \d\d%$/)
  await click('button[value=jumps]')
  // Longer than a chip gets for its try.
  await page.run('new Promise(done => setTimeout(done, 16_500))')
  assert.deepEqual(await page.run(`[askedFor.length, ${cameraOn}, ${stopped}, document.getElementById('sign').textContent]`), [0, false, false, 'Getting ready'])
  assert.match(await page.run(`document.getElementById('hint').textContent`), /^\d\d%\. The camera starts after this\.$/)

  // Gone for good: 20 s without anything, and then a big button.
  await page.until(stopped, 'the page to give up', 30_000)
  assert.match(await page.run(`document.getElementById('stopped').innerText`), /connection is too slow or gone[^]*Start the camera again/)
  assert.equal(await page.run('askedFor.length'), 0)

  await page.run('window.line = null')
  await click('#restart')
  await page.until(`!document.getElementById('count').hidden`, 'the count', 90_000)
  assert.equal(await page.run(getting), 'Ready.')
  await click('#stop')
  await click('#again')
  await click('button[value=jumps]')
  await page.until(`!document.getElementById('count').hidden`, 'the count again', 90_000)
  assert.equal(await page.run('modelAsks'), 2, 'and it came only once more')
})

test('model files that the browser kept from before the server said their size work too', { timeout: 200_000 }, async t => {
  const opened = await openCameraPage(t, 'window.old = true;')
  if (!opened) return t.skip('no Chrome here')
  const { page, click } = opened
  await page.until(`document.getElementById('getting').textContent === 'Ready.'`, 'the files')
  await click('button[value=jumps]')
  await page.until(`!document.getElementById('count').hidden`, 'the count', 90_000)
})
