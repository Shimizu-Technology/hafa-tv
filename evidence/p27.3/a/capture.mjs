// Run with nice -n 5 node capture.mjs [stills|frames|measure|playback|check] [output folder].
// Uses the repo's regular isolated headless Chrome harness. The page has no test dependency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openBrowser } from '../../../games/test-browser.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const mode = process.argv[2] ?? 'stills'
const output = resolve(process.argv[3] ?? here)
const browserClosers = []
const session = process.env.HAFA_LIFECYCLE_SESSION
const lifecycle = (...args) => execFileSync('dev-lifecycle', args, { stdio: 'inherit' })
const browser = await openBrowser({ after: fn => browserClosers.push(fn), diagnostic: console.error },
  { args: ['--allow-file-access-from-files'] })
assert.ok(browser, 'Chrome or Chromium is required')
try {
  if (session) lifecycle('claim', '--session', session, '--reason', 'Bowling trial headless capture', 'process', browser.pid)
  const page = await browser.page({
    width: 1280, height: 720, url: pathToFileURL(join(here, 'index.html')).href + '?still=title'
  })
  await page.until('window.trialReady === true')
  assert.equal(await page.run(`Array.prototype.every.call(document.fonts, function(font) {
    return font.status === 'loaded'
  })`), true, 'Load all bundled fonts')
  const stills = await page.run('BowlingTrial.stills')
  mkdirSync(output, { recursive: true })

  if (mode === 'stills') {
    for (const [name, time] of Object.entries(stills)) {
      await page.run(`BowlingTrial.render(${time})`)
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 97 })
      writeFileSync(join(output, `${name}.jpg`), Buffer.from(data, 'base64'))
    }
    await page.run('BowlingTrial.poses()')
    const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 97 })
    writeFileSync(join(output, 'poses.jpg'), Buffer.from(data, 'base64'))
  } else if (mode === 'frames') {
    for (let frame = 0; frame < 300; frame++) {
      await page.run(`BowlingTrial.render(${frame / 30})`)
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 95 })
      writeFileSync(join(output, `frame-${String(frame).padStart(3, '0')}.jpg`), Buffer.from(data, 'base64'))
    }
  } else if (mode === 'check') {
    await page.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await page.send('Page.navigate', { url: pathToFileURL(join(here, 'index.html')).href })
    await page.until('window.trialReady === true && !document.getElementById("controls").hidden')
    assert.equal(await page.run('matchMedia("(prefers-reduced-motion: reduce)").matches'), true)
    assert.equal(await page.run('document.getElementById("play").textContent'), 'Play', 'Reduced motion starts still')
    for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 720]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      assert.equal(await page.run('document.documentElement.scrollWidth'), width)
      assert.equal(await page.run('document.getElementById("stage").clientWidth'), width)
      assert.ok(await page.run(`[].every.call(document.querySelectorAll('button'),
        function(button) { return button.clientHeight + 2 >= 44 })`), '44px buttons')
    }
    await page.run('document.getElementById("poses").focus()')
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await page.until('document.getElementById("poses").getAttribute("aria-pressed") === "true"', 'Keyboard pose toggle', 1500)
    await page.run('document.getElementById("next").click()')
    assert.equal(await page.run('document.getElementById("poses").getAttribute("aria-pressed")'), 'false')
    assert.ok(await page.run(`[6, 30].every(function(hz) {
      for (var i = 100; i < 153; i++) BowlingTrial.render(i / 30, false, hz)
      return true
    })`), 'Both fixture rates reach the same renderer')
    await page.run('document.getElementById("sound").focus()')
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await page.until('document.getElementById("music").currentTime > 0 && !document.getElementById("music").paused',
      'Audio playing after keyboard activation', 3500)
    console.log('1280×720 TV, three phone viewports, keyboard pose and sound toggles, reduced motion, 6/30 Hz pose inputs')
  } else if (mode === 'playback') {
    await page.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    await page.send('Page.navigate', { url: pathToFileURL(join(here, 'index.html')).href })
    await page.until('window.trialReady === true && !document.getElementById("controls").hidden')
    const result = await page.run(`new Promise(function(resolve) {
      var control = document.getElementById('play')
      var orig = BowlingTrial.render, prevAt, prevTime
      var drawn = 0, skipped = 0, worst = 0
      var watcher = new MutationObserver(function() {
        if (control.textContent !== 'Play') return
        watcher.disconnect()
        BowlingTrial.render = orig
        resolve({ drawn: drawn, skipped: skipped, maxGapMs: Math.round(worst) })
      })
      document.getElementById('replay').click()
      BowlingTrial.render = function(at, reduced) {
        var now = performance.now()
        if (prevAt !== undefined) {
          skipped += Math.max(0, Math.round((at - prevAt) * 30) - 1)
          worst = Math.max(worst, now - prevTime)
        }
        prevAt = at
        prevTime = now
        drawn++
        orig(at, reduced)
      }
      watcher.observe(control, { childList: true })
    })`)
    console.log(JSON.stringify(result))
    assert.ok(result.drawn > 0, 'Live preview played through results')
  } else if (mode === 'measure') {
    await page.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    const summary = await page.run(`new Promise(function(resolve) {
      var times = [], gaps = [], n = -22, prev
      function stats(list) {
        var sorted = list.slice().sort(function(a,b) { return a-b })
        function at(p) { return Number(sorted[Math.ceil(p * list.length) - 1].toFixed(2)) }
        return { p50: at(.50), p95: at(.95), p99: at(.99), max: at(1) }
      }
      function draw(now) {
        var start = performance.now()
        BowlingTrial.render(Math.max(0, n) / 30)
        var elapsed = performance.now() - start
        if (n >= 0) { times.push(elapsed); if (n) gaps.push(now - prev) }
        prev = now
        if (++n < 300) requestAnimationFrame(draw)
        else resolve({ drawMs: stats(times), rafMs: stats(gaps),
          over12Ms: times.filter(function(ms) { return ms > 12 }).length,
          rafOver33Ms: gaps.filter(function(ms) { return ms > 33.34 }).length })
      }
      requestAnimationFrame(draw)
    })`)
    const calls = await page.run(`(function() {
      var ctx = document.getElementById('stage').getContext('2d')
      var keys = Object.getOwnPropertyNames(CanvasRenderingContext2D.prototype)
      var originals = {}, calls = 0, peak = 0, at = 0
      keys.forEach(function(name) {
        var prop = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, name)
        if (typeof prop.value !== 'function' || name === 'constructor') return
        originals[name] = ctx[name]
        ctx[name] = function() { calls++; return originals[name].apply(ctx, arguments) }
      })
      try {
        for (var i = 0; i < 300; i++) {
          calls = 0; BowlingTrial.render(i / 30)
          if (calls > peak) { peak = calls; at = i / 30 }
        }
        return { peak: peak, at: at }
      } finally { Object.keys(originals).forEach(function(name) { delete ctx[name] }) }
    }())`)
    console.log(JSON.stringify({ ...summary, calls }, null, 2))
    assert.ok(calls.peak <= 1500, 'Canvas call budget')
    assert.ok(summary.drawMs.p95 <= 12, 'Throttled draw budget')
  } else {
    throw new Error(`Unknown mode: ${mode}`)
  }
} finally {
  for (const close of browserClosers) await close()
  if (session) lifecycle('release', '--session', session, 'process', browser.pid)
}
