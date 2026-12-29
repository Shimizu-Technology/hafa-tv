#!/usr/bin/env node
// The whole way on this computer: a video file as the camera, the real camera page in a seat, the real server, the real
// Reef Run and the signed TV page. It isn't part of the tests: the numbers depend on how busy the computer is.
//
//   node games/camera/measure.mjs video.mjpeg [--seconds 90]     from the picture to the TV page's drawing
//   node games/camera/measure.mjs video.mjpeg --what jumps       the counting test ('jumps' or 'still'), no TV
//   node games/camera/measure.mjs video.mjpeg --what watch --record joints.json     only what the model sees
//   ... --size 1280x800   the camera page's size
//   ... --shots folder    pictures of every step        ... --record joints.json    what the model saw, for a test
//
// README.md says how to make the video. Not in these numbers: a real camera, a phone's own speed, Wi-Fi, and the TV's
// browser and panel. Chrome's stand-in for a camera says when it "took" each picture, and that is where the clock starts.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { HOST, startTvServer } from '../live/tv-server.mjs'
import { MODULES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { share } from './numbers.mjs'

const option = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? fallback : process.argv[at + 1]
}
const video = resolve(process.argv[2] ?? '')
if (!process.argv[2] || !existsSync(video)) throw new Error('Which video? See the top of this file.')
const what = option('what', 'play')
const seconds = Number(option('seconds', 90))
const shots = option('shots')
const record = option('record')
const [width, height] = option('size', '390x844').split('x').map(Number)
if (shots) mkdirSync(shots, { recursive: true })

const cleanUp = []
const t = { after: run => cleanUp.push(run), diagnostic: console.error }
const line = (name, values) => console.log(values.length === 0 ? `${name}: none`
  : `${name}: half within ${share(values, 0.5).toFixed(0)} ms, 95% within ${share(values, 0.95).toFixed(0)} ms (${values.length})`)

// When the TV page has painted this runner off the ground: its shadow gets smaller the higher it is.
const WATCH_TV = me => `(() => {
  const clock = () => performance.timeOrigin + performance.now()
  window.air = []
  let x = null
  const Real = EventSource
  window.EventSource = class extends Real {
    constructor(...all) {
      super(...all)
      for (const type of ['frame', 'scene']) super.addEventListener(type, ev => { try { x = JSON.parse(ev.data).f[1][${me} * 5] } catch {} })
    }
  }
  const { drawImage } = CanvasRenderingContext2D.prototype
  let widest = 0
  let up = false
  CanvasRenderingContext2D.prototype.drawImage = function (...all) {
    const [, left, , w, h] = all
    if (all.length === 5 && x !== null && Math.abs(h * 64 - w * 24) < 0.01 && Math.abs(left + w / 2 - x) < 1) {
      widest = Math.max(widest, w)
      const now = w < widest * 0.985
      if (now && !up) requestAnimationFrame(() => air.push(clock()))
      up = now
    }
    return drawImage.apply(this, all)
  }
})()`
const WATCH_CAMERA = `(() => {
  window.seen = []
  window.jumpsAt = [] // The page clears its marks when it stops.
  new PerformanceObserver(list => { for (const { name, startTime } of list.getEntries()) if (name === 'hafa-jump') jumpsAt.push(performance.timeOrigin + startTime) }).observe({ type: 'mark' })
  const Real = Worker
  window.Worker = class extends Real {
    constructor(...all) {
      super(...all)
      this.addEventListener('message', ({ data }) => { if ('joints' in data) seen.push({ at: data.at, joints: data.joints }) })
    }
  }
})()`

const pageWith = async (browser, script, { url, ...size }) => {
  const page = await browser.page({ ...size, url: 'about:blank' })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: script })
  await page.send('Page.navigate', { url })
  return page
}

try {
  const server = await startTvServer({
    moduleDirs: [MODULES_DIR], config: { cameraDir: fileURLToPath(new URL('./files', import.meta.url)) }, report: event => console.error(event),
  })
  t.after(() => server.close())
  const { hub, origin, screenOrigin } = server.games
  const browser = await openBrowser(t, { args: [
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors', '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`, '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ] })
  if (!browser) throw new Error('no Chrome here')

  // The camera player is the first in, so runner 0.
  const tv = await pageWith(browser, WATCH_TV(0), { width: 1280, height: 720, url: `${screenOrigin}/` })
  for (const end = Date.now() + 60_000; !hub.getRoom() && Date.now() < end; await delay(500)) if (server.said.length > 1) server.matched()
  const { code } = hub.getRoom().getState()
  const camera = await pageWith(browser, WATCH_CAMERA, { width, height, mobile: true, url: `${origin}/camera/test#${code}` })
  const shot = name => (shots ? camera.shot(join(shots, `${name}.png`)) : null)
  const asked = new Set()
  browser.on(({ method, params }) => { if (method === 'Network.requestWillBeSent') asked.add(new URL(params.request.url).origin) })
  await camera.send('Network.enable')

  await camera.until(`!document.getElementById('join').hidden && document.getElementById('code').value.length === 4`, 'the letters', 60_000)
  await shot('1-start')
  await camera.run(`document.querySelector('#join button').click()`)
  await camera.until(`document.querySelector('#animals button')`, 'the animals', 60_000)
  await camera.run(`document.querySelector('#animals button').click()`)
  await camera.until(`!document.getElementById('play').disabled`, 'a seat', 60_000)

  const heard = []
  const { input } = hub
  let last = 0
  hub.input = (token, connection, thumb) => {
    const answer = input(token, connection, thumb)
    if (thumb.button % 2 === 1 && thumb.button !== last) heard.push({ at: performance.timeOrigin + performance.now(), ok: answer.ok })
    last = thumb.button
    return answer
  }

  const sign = () => camera.run(`document.getElementById('sign').textContent`)
  await camera.run(`document.querySelector('button[value=${what === 'watch' ? 'jumps' : what}]').click()`)
  await camera.until(`document.getElementById('hint').textContent.includes('Trying')`, 'the camera', 60_000)
  await delay(1_500)
  await shot('2-trying')
  if (what === 'watch') await delay(seconds * 1000)
  else await camera.until(`document.getElementById('steps').hidden || !document.getElementById('numbers').hidden`, 'the set-up jump', 240_000)
  console.log(`Set up. The sign says: ${await sign()}`)
  await shot('3-ready')
  const began = Date.now()
  if (what === 'play') {
    await camera.until(`!document.getElementById('go').hidden`, 'Start')
    await camera.run(`document.getElementById('go').click()`)
  }
  let taken = 0
  while (Date.now() - began < seconds * 1000 && !(await camera.run(`!document.getElementById('numbers').hidden`))) {
    await delay(3_000)
    if (taken++ === 8) {
      await shot('4-on')
      if (shots) await tv.shot(join(shots, '5-tv.png'))
    }
  }
  const load = loadavg()[0].toFixed(0)
  await camera.run(`document.getElementById('stop').click()`)
  await camera.until(`!document.getElementById('numbers').hidden`, 'the numbers')
  await shot('6-numbers')
  console.log(await camera.run(`[...document.querySelectorAll('#rows div')].map(row => row.children[0].textContent + ': ' + row.children[1].textContent).join('\\n')`))

  if (what === 'play') {
    const jumps = await camera.run('jumpsAt')
    const air = await tv.run('air')
    const next = (list, from) => list.find(at => at > from && at < from + 1_500)
    const pairs = jumps.map(at => [at, next(heard.map(press => press.at), at), next(air, at)])
    line('Picture to the server', pairs.flatMap(([at, there]) => (there ? [there - at] : [])))
    line('Server to the TV page’s drawing', pairs.flatMap(([, there, drawn]) => (there && drawn > there ? [drawn - there] : [])))
    line('Picture to the TV page’s drawing', pairs.flatMap(([at, there, drawn]) => (there && drawn > there ? [drawn - at] : [])))
  }
  console.log(`Load average ${load}. Requests went to: ${[...asked].map(from => (from === origin ? 'our own server' : from)).join(', ')}`)
  if (record) writeFileSync(record, JSON.stringify((await camera.run('seen')).map(({ at, joints }) => [Math.round(at), joints && joints.map(point => point.map(n => Math.round(n * 1000) / 1000))])))
} finally {
  for (const run of cleanUp.reverse()) await run()
}
