// Drawn JPEGs and cooked landmarks only. SILLY_VISUAL=1 enables headless QA, SILLY_EVIDENCE names an output folder.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { openBrowser } from '../../test-browser.mjs'
import { loadModule } from '../../modules.mjs'
import { fileURLToPath } from 'node:url'

function demoPage() {
  const W = 640, H = 480
  const body = document.body
  body.style = 'margin:0;background:#211e38'
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 540
  canvas.style = 'display:block;width:100vw;height:100vh'
  const ctx = {
    canvas: parent => parent.appendChild(canvas).getContext('2d'),
    el(tag, className, words) {
      const el = document.createElement(tag)
      el.className = className
      if (words != null) el.textContent = words
      return el
    },
    sound() {}, reducedMotion: false,
  }
  window.HafaGames = { add(id, panel) { window.panel = panel } }
  const nativeImages = document.createElement.bind(document)
  const pending = []
  document.createElement = function (tag) {
    const node = nativeImages(tag)
    if (tag === 'img') pending.push(node)
    return node
  }
  let calls = 0
  let hat, pictureX
  const methods = CanvasRenderingContext2D.prototype
  for (const k of Object.getOwnPropertyNames(methods)) {
    const descriptor = Object.getOwnPropertyDescriptor(methods, k)
    if (typeof descriptor.value !== 'function' || k === 'constructor') continue
    const orig = descriptor.value
    methods[k] = function (...args) {
      calls += 1
      if (k === 'drawImage' && args[0].width === 240 && args[0].height === 190) hat = this.getTransform().e
      return orig.apply(this, args)
    }
  }
  const ellipse = (g, x, y, rx, ry, fill) => {
    g.beginPath()
    g.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI)
    g.fillStyle = fill
    g.fill()
  }
  const path = (g, points, colour, thick) => {
    g.strokeStyle = colour
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.lineWidth = thick
    g.beginPath()
    g.moveTo(...points[0])
    for (const p of points.slice(1)) g.lineTo(...p)
    g.stroke()
  }

  function drawing(count, fx, ms, motion = 0) {
    const source = document.createElement('canvas')
    source.width = W
    source.height = H
    const g = source.getContext('2d')
    g.translate(W, 0)
    g.scale(-1, 1)
    const wall = g.createLinearGradient(0, 0, 0, H)
    wall.addColorStop(0, '#ebd8ce')
    wall.addColorStop(1, '#bd9db2')
    g.fillStyle = wall
    g.fillRect(0, 0, W, H)
    for (let i = 0; i < 9; i++) {
      g.fillStyle = i % 2 ? '#caafbb' : '#dbc2c5'
      g.fillRect(37 + i * 67, 20, 1, 379)
    }
    g.fillStyle = '#85778d'
    g.fillRect(0, 402, W, 78)
    g.fillStyle = '#a28a9c'
    g.fillRect(0, 403, W, 5)
    for (const x of [40, 592]) {
      for (let j = 0; j < 4; j++) ellipse(g, x - 23 + 14 * j, 326 - (j % 2) * 20, 12, 44, '#8e9697')
      ellipse(g, x, 388, 23, 28, '#a96e78')
    }
    [[80, 77], [565, 112]].forEach(([x, y]) => {
      g.fillStyle = '#9e7d91'
      g.fillRect(x - 22, y - 26, 44, 52)
      g.fillStyle = '#f1ddc6'
      g.fillRect(x - 18, y - 22, 36, 44)
      ellipse(g, x, y - 4, 12, 12, '#cc9269')
    })

    if (upright) {
      source.width = 480
      source.height = 640
      g.setTransform(-480 / W, 0, 0, 640 / H, 480, 0)
      // The same background in the narrower field of view.
      g.fillStyle = wall
      g.fillRect(0, 0, W, H)
      g.fillStyle = '#85778d'
      g.fillRect(0, 402, W, 78)
    }
    const coordinates = []
    for (let i = 0; i < count; i++) {
      const x = (count === 1 ? 320 : 186 + 268 * i) + motion
      const y = 132 + i * 38
      const skin = i ? '#c27b5b' : '#e7ae82'
      const shirt = i ? '#b44473' : '#326c79'
      const hair = i ? '#2e2436' : '#683f4d'
      const lean = fx === 2 || fx === 4 ? Math.round(Math.sin(ms / 420) * 23) : 0
      const head = [Math.round((x + lean) / W * 100) * W / 100, Math.round(y / H * 100) * H / 100]
      pictureX = head[0]
      const shoulders = [[x - 38, y + 58], [x + 38, y + 58]]
      const hips = [[x - 27, y + 147], [x + 27, y + 147]]
      const legs = [[x - 32, y + 205], [x + 32, y + 205]]
      const feet = [[x - 34, y + 269], [x + 34, y + 269]]
      let hands = [[x - 91, y + 107], [x + 92, y + 87]]
      if (fx === 0) hands[i] = [x + (i ? 89 : -89), y - 46]
      if (fx === 1) hands = [[x - 71, y - 72], [x + 74, y - 49]]
      if (fx === 3 || fx === 4) hands = [[x - 78 + Math.sin(ms / 240) * 24, y + 78 + Math.cos(ms / 310) * 54],
        [x + 80 + Math.sin(ms / 280) * 32, y + 44 + Math.sin(ms / 310) * 42]]
      if (fx === 6) hands = [[x - 93, y + 11], [x + 86, y + 31]]
      if (fx === 7) hands[i] = [x + (i ? 98 : -98), y + 96]
      const elbows = hands.map((p, j) => [x + (j ? 66 : -66), fx === 7 ? y + 104 : (shoulders[j][1] + p[1]) / 2 + 23])
      const aspect = upright ? 1.78 : 1
      g.save()
      g.translate(x, 0)
      g.scale(aspect, 1)
      g.translate(-x, 0)
      path(g, [hips[0], legs[0], feet[0]], '#494356', 32)
      path(g, [hips[1], legs[1], feet[1]], '#494356', 32)
      for (const [fx, fy] of feet) ellipse(g, fx, fy + 2, 22, 10, '#334454')
      hands.forEach((p, j) => {
        path(g, [shoulders[j], elbows[j], p], skin, 17)
        ellipse(g, p[0], p[1], 10, 12, skin)
      })
      ellipse(g, x, y + 92, 49, 62, shirt)
      for (const offset of [77, 99, 121]) path(g, [[x - 37, y + offset], [x + 37, y + offset]], i ? '#d27886' : '#70a2a1', 7)
      ellipse(g, x + lean * 0.5, y + 37, 15, 19, skin)
      ellipse(g, head[0], head[1] - 9, 25 + i * 6, 24 + i * 8, hair)
      ellipse(g, head[0], head[1] - 4, 22 + i * 4, 23 + i * 8, skin)
      for (const side of [-1, 1]) {
        ellipse(g, head[0] + (23 + 3 * i) * side, head[1] + 4, 8, 11, skin)
        ellipse(g, head[0] + 13 * side, head[1] - 8, 3.5, 4, '#302638')
        ellipse(g, head[0] + 21 * side, head[1] + 6, 6, 4, '#d2857e')
      }
      path(g, [[head[0] - 10, head[1] + 13], [head[0], head[1] + 19], [head[0] + 11, head[1] + 12]], '#783e53', 3)
      ellipse(g, head[0] - 8, head[1] - 25 - 5 * i, 16, 7, hair)
      g.restore()
      coordinates.push([head, ...shoulders, ...elbows, ...hands, ...hips, ...legs, ...feet]
        .flatMap(([px, py]) => [100 - Math.round((x + (px - x) * aspect) / W * 100), Math.round(py / H * 100)]))
    }
    while (coordinates.length < 2) coordinates.push(Array(26).fill(-1))
    return { source, coordinates }
  }

  let stage = 101
  let upright = false
  let count = 1
  let tick = 0
  window.launch = () => window.panel.mount(body, ctx)
  window.enter = (n, tall = false) => {
    upright = tall
    count = n
    window.panel.update({ stageNumber: ++stage, step: 'play', slots: [0, 3], people: count, sit: true, camera: true })
    window.panel.scene({})
  }
  function paint(fx, ms, coordinates, score = 47, current = 1) {
    calls = 0
    const lanes = [[1, 82, 1], [2, 64, 2]].slice(0, count)
    const latest = coordinates.map(points => points.map((p, i) => p < 0 || i % 2 ? p : 100 - p))
    const frame = [2, [300 * current + Math.floor(ms / (1000 / 30)), 0, 2400, 0],
      [[1, 0, 0, 0, 0, 44, 5, 25, 43], [1, 0, 0, 0, 0, 44, 5, 75, 43]].slice(0, count), [133, ...latest.slice(0, count)],
      [current, fx, score, lanes]]
    window.panel.frame(frame)
    window.panel.draw(frame, frame, 0, frame)
    return calls
  }
  async function photo(picture, age = 0) {
    const before = pending.length
    window.panel.mirror({ n: ++tick, src: picture.url || picture.source.toDataURL('image/jpeg', 0.55), age, round: stage, wide: upright ? 75 : 133, joints: picture.coordinates.flat() })
    if (pending.length > before) {
      const image = pending.at(-1)
      await new Promise(resolve => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }) })
    }
  }
  window.evidence = async (fx, outline = false, seated = false) => {
    const contrast = drawing(count, fx, 2200)
    if (seated) contrast.coordinates[0].fill(-1, 18)
    paint(fx, 2200, contrast.coordinates)
    if (fx === 4) {
      const prior = drawing(count, fx, 1100, -39)
      if (outline) {
        window.panel.scene({})
        paint(fx, 1100, prior.coordinates)
        await new Promise(resolve => setTimeout(resolve, 1000))
      } else await photo(prior, 1000)
    }
    if (!outline) await photo(contrast)
    const trace = fx === 3 ? 16 : 0
    for (let i = 0; i < trace; i++) {
      const trail = drawing(count, fx, 1550 + i * 42)
      if (!outline) await photo(trail)
      paint(fx, 1550 + i * 42, trail.coordinates)
      await new Promise(resolve => setTimeout(resolve, 34))
    }
    if (!outline) await photo(contrast)
    return paint(fx, 2200, contrast.coordinates)
  }
  window.rest = () => {
    const setup = { stageNumber: ++stage, step: 'rest', slots: [0, 3], people: count, sit: true, camera: true,
      result: { each: [44, 33] }, score: 77, best: 77, unit: ['giggle', 'giggles'], line: 'What a show!', breath: 120 }
    window.panel.update(setup)
    const view = [3, [1, 0, 115, 0],
      [[1, 0, 0, 0, 0, 0, 4.8, 25, 42], [1, 0, 0, 0, 0, 0, 4.8, 75, 42]].slice(0, count),
      [133, ...drawing(count, 0, 0).coordinates.slice(0, count).map(a => a.map((n, i) => i % 2 ? n : 100 - n))], []]
    window.panel.frame(view)
    window.panel.draw(view, view, 0, view)
  }
  window.bench = async (fx, outline = false) => {
    const picture = drawing(count, fx, 2200)
    const coordinates = picture.coordinates
    const first = paint(fx, 2200, coordinates)
    if (fx === 4 && !outline) await photo(drawing(count, fx, 1100), 1000)
    if (!outline) await photo(picture)
    const times = [], drawingCalls = [first]
    const looks = Array.from({ length: 24 }, (_, i) => {
      const still = drawing(count, fx, 1800 + i * 37, i % 7 * 5 - 15)
      return { ...still, url: still.source.toDataURL('image/jpeg', 0.55) }
    })
    for (const [i, look] of looks.entries()) {
      const start = performance.now()
      if (!outline) await photo(look)
      drawingCalls.push(paint(fx, 2200 + i * 37, look.coordinates))
      canvas.getContext('2d').getImageData(300, 300, 1, 1)
      times.push(performance.now() - start)
    }
    return { times, calls: Math.max(...drawingCalls), bytes: Math.round(picture.source.toDataURL('image/jpeg', 0.55).split(',')[1].length * 0.75) }
  }
  window.attachment = async rate => {
    const errors = []
    paint(0, 0, drawing(1, 0, 0).coordinates)
    for (let i = 0; i < 8; i++) {
      const motion = 9 * i - 37, at = 1000 * i / rate
      const photoLook = drawing(1, 0, at, motion)
      const expected = 344 - (407 * 1.33) / 2 + pictureX / W * (407 * 1.33)
      await photo(photoLook, 130 + i * 21)
      // The live pose has already moved on. It must have no effect on the current picture's hat.
      paint(0, at, drawing(1, 0, at + 300, motion + 83).coordinates)
      errors.push(Math.abs(expected - hat))
    }
    return Math.max(...errors)
  }
  window.encodedSize = async encode => {
    const canvases = [drawing(2, 0, 0).source, drawing(1, 5, 0).source]
    const noisy = document.createElement('canvas')
    noisy.width = W; noisy.height = H
    const g = noisy.getContext('2d')
    const pixels = g.createImageData(W, H)
    let seed = 73
    for (let i = 0; i < pixels.data.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      pixels.data[i] = i % 4 === 3 ? 255 : seed >>> 24
    }
    g.putImageData(pixels, 0, 0)
    canvases.push(noisy)
    return Promise.all(canvases.map(async (canvas, i) => {
      const image = await createImageBitmap(canvas)
      const jpeg = await encode(image, i === 1 ? 90 : 0)
      image.close()
      const bitmap = await createImageBitmap(jpeg)
      const size = [jpeg.size, bitmap.width, bitmap.height]
      bitmap.close()
      return size
    }))
  }
}

test('real canvas draws all eight synthetic tricks, pairs the hat to its own capture, and stays in budget', {
  skip: !process.env.SILLY_VISUAL, timeout: 60_000,
}, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no headless Chrome')
  const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  await page.run(`(${demoPage})()`)
  const module = await loadModule(fileURLToPath(new URL('.', import.meta.url)), 'silly')
  await page.run(String(module.files.tv.get('/games/silly/screen.js').bytes))
  await page.run('launch()')
  const folder = process.env.SILLY_EVIDENCE
  if (folder) mkdirSync(folder, { recursive: true })
  const labels = ['hat-shop', 'stretch-glass', 'wavy-glass', 'light-paint', 'echo-booth', 'underwater', 'four-of-you', 'parrot-perch']
  for (const count of [1, 2]) {
    for (const [fx, label] of labels.entries()) {
      await page.run(`enter(${count}); evidence(${fx})`)
      if (folder) await page.shot(join(folder, `${count}-${label}.png`))
    }
  }
  for (const count of [1, 2]) for (const [fx, label] of labels.entries()) {
    await page.run(`enter(${count}, true); evidence(${fx})`)
    if (folder) await page.shot(join(folder, `upright-${count}-${label}.png`))
  }
  for (const fx of [0, 4, 7]) {
    await page.run(`enter(2); evidence(${fx}, true)`)
    if (folder) await page.shot(join(folder, `2-outline-${labels[fx]}.png`))
  }
  if (folder) {
    await page.run('enter(2); evidence(7, true, true)')
    await page.shot(join(folder, '2-outline-seated.png'))
    await page.run('rest()')
    await page.shot(join(folder, '2-results.png'))
  }
  const lag = []
  for (const fps of [6, 12, 30]) {
    const px = await page.run(`enter(1); attachment(${fps})`)
    assert.ok(px < 1, `${fps} looks/s: ${px} pixels behind`)
    lag.push({ fps, px, mismatchMs: 0 })
  }
  // Evaluate the production encoder in the same browser, including a high-entropy synthetic backdrop.
  const { readFileSync } = await import('node:fs')
  const turn = readFileSync(new URL('../../camera/rotation.mjs', import.meta.url), 'utf8').split('const TURNS')[0].replace('export ', '')
  const encoderFile = readFileSync(new URL('../../camera/picture.mjs', import.meta.url), 'utf8')
  const encoder = encoderFile.slice(encoderFile.indexOf('export async function encodeLargePicture')).replace('export ', '')
  const sizes = await page.run(`(async () => { ${turn}; const LARGE_BYTES = 96 * 1024; ${encoder}; return encodedSize(encodeLargePicture) })()`)
  assert.deepEqual(sizes.map(([, w, h]) => [w, h]), [[640, 480], [480, 640], [640, 480]])
  assert.ok(sizes.every(([bytes]) => bytes > 0 && bytes <= 96 * 1024))

  await page.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  const timing = []
  for (let fx = 0; fx < 8; fx++) {
    const { calls, times } = await page.run(`enter(2); bench(${fx})`)
    times.sort((a, b) => a - b)
    const p95 = times[Math.ceil(times.length * 0.95) - 1]
    assert.ok(calls <= 1500, `${labels[fx]}: ${calls} drawing calls`)
    assert.ok(p95 < 1000 / 12, `${labels[fx]}: ${p95} ms`)
    timing.push({ trick: labels[fx], calls, p50: times[12], p95, max: times.at(-1) })
  }
  const { calls: outlineCalls, times: outlineTimes } = await page.run('enter(2); bench(3, true)')
  assert.ok(outlineCalls <= 1500)
  t.diagnostic(JSON.stringify({ lag, sizes, timing, outlinePaint: { calls: outlineCalls, max: Math.max(...outlineTimes) } }))
})
