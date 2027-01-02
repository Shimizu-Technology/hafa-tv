#!/usr/bin/env node
// Three ways for the camera's large picture to get from the phone to the page that draws for the TV, each with the real camera code and the
// real body model, over the same made-up Wi-Fi (games/test-line.mjs). Not a test: the numbers depend on how busy the computer is.
//
//   node evidence/p31-shape-up/ways.mjs video.mjpeg [--way jpeg|webrtc|live|none] [--line clean|hops|holes|narrow] [--seconds 12] [--settle 15] [--keep file.json]
//     [--chip prefer-hardware]  [--mbit 5] (the room on the line)  [--shot picture.png]
//
// The video has a number in black and white cells along its top, 32 px each: README.md here says how to make one. So whatever arrives says
// which picture it is. Nothing of it is a real phone: that has its own camera, chip and Wi-Fi.

import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect, createServer as createRelay } from 'node:net'
import { loadavg, networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { loadCameraAssets } from '../../games/camera/assets.mjs'
import { stageSdp } from '../../games/stage.mjs'
import { openBrowser } from '../../games/test-browser.mjs'
import { LINES, openLine } from '../../games/test-line.mjs'

const option = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback)
const clip = resolve(process.argv[2]), way = option('way', 'live'), lineName = option('line', 'clean'), seconds = Number(option('seconds', 12))
const lan = Object.values(networkInterfaces()).flat().find(one => one.family === 'IPv4' && !one.internal)
const games = new URL('../../games/', import.meta.url)
const camera = loadCameraAssets(fileURLToPath(new URL('camera/files', games)))
const mbit = option('mbit', null)

const WRONG = `<script>window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))</script>`
const PHONE = `<!doctype html>${WRONG}<video id="video" playsinline muted autoplay></video><script type="module">
import { createCamera } from '/camera/capture.mjs'
import { createLivePicture } from '/camera/live-picture.mjs'
const way = '${way}', video = document.getElementById('video'), now = () => performance.now(), wall = at => performance.timeOrigin + at
const cells = new OffscreenCanvas(18, 1).getContext('2d', { willReadFrequently: true })
const numberOf = (source, w) => { const cell = w / 40; cells.drawImage(source, 0, cell / 2, cell * 18, 1, 0, 0, 18, 1); const d = cells.getImageData(0, 0, 18, 1).data; let n = 0; for (let i = 2; i < 18; i++) n = n * 2 + (d[i * 4] > 128); return n }
Object.assign(window, { taken: [], looks: [], sizes: [], isOn: false, sent: 0, bytes: 0, size: '' })
const post = (path, body, type = 'application/json') => fetch(path, { method: 'POST', headers: { 'Content-Type': type }, body })
const ask = async sdp => { const answer = await post('/offer', JSON.stringify({ sdp })); return answer.ok ? (await answer.json()).sdp : null }
const line = createLivePicture({ now, ask })
window.stats = line.stats
let words = null, flying = 0, jpegWorker = null, last = -Infinity
// The JPEG way: the same picture through a worker, two at a time on their way, the newest first.
const jobs = new Map()
if (way === 'jpeg') {
  jpegWorker = new Worker(URL.createObjectURL(new Blob([\`let c; onmessage = async ({ data: { frame, at } }) => { const w = frame.displayWidth, h = frame.displayHeight; c ??= new OffscreenCanvas(w, h); c.getContext('2d', { alpha: false }).drawImage(frame, 0, 0, w, h); frame.close(); const t = performance.now(); const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.55 }); postMessage({ at, blob, ms: performance.now() - t }) }\`])))
  jpegWorker.onmessage = async ({ data: { at, blob, ms } }) => { stats.encode.push(ms); window.sent++; window.bytes += blob.size; try { await post('/jpeg?at=' + at, blob, 'image/jpeg') } catch {} ; flying-- }
}
const live = {
  wanted: () => way !== 'none',
  take(frame, at) {
    window.size = frame.displayWidth + 'x' + frame.displayHeight
    if (isOn) taken.push([wall(at), at, numberOf(frame, frame.displayWidth)])
    if (way === 'live') return line.take(frame, at)
    if (way === 'jpeg' && flying < 2 && at - last > 28) { flying++; last = at; jpegWorker.postMessage({ frame, at }, [frame]); return }
    frame.close()
  },
}
const camera = createCamera({
  video, poses: 2, light: true, handsFree: true, previewFirst: true, live,
  playing: () => ({ arms: true, people: 1, intent: false, rest: false, meet: false }),
  change(current) { window.step = current?.step },
  stopped(why) { window.why = why },
  frame(current, data, at, measuring) {
    if (measuring) return
    window.ready = true
    if (isOn) looks.push([at, data.model, data.at])
    const person = data.body?.[0]?.outline ?? null, wide = Math.round(100 * data.width)
    if (way === 'live') line.joints(data.at, wide, [person])
    else if (way === 'jpeg') void post('/joints', JSON.stringify([data.at, wide, person]))
    else if (words?.readyState === 'open') words.send(JSON.stringify([data.at, wide, person]))
  },
})
window.begin = async () => {
  if (way === 'live') line.start()
  if (way !== 'webrtc') return
  const pc = new RTCPeerConnection({ iceServers: [] }), [track] = camera.current().media.getVideoTracks()
  words = pc.createDataChannel('words', { ordered: false, maxRetransmits: 2 })
  const sender = pc.addTransceiver(track, { direction: 'sendonly' })
  const h264 = RTCRtpReceiver.getCapabilities('video').codecs.filter(one => one.mimeType === 'video/H264' && /packetization-mode=1/.test(one.sdpFmtpLine))
  sender.setCodecPreferences(h264)
  track.contentHint = 'motion'
  await pc.setLocalDescription(await pc.createOffer())
  if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
  await pc.setRemoteDescription({ type: 'answer', sdp: await ask(pc.localDescription.sdp) })
  const given = sender.sender.getParameters()
  Object.assign(given.encodings[0], { maxBitrate: 4.5e6, maxFramerate: 30 })
  await sender.sender.setParameters(given)
  setInterval(async () => { for (const one of (await sender.sender.getStats()).values()) if (one.type === 'outbound-rtp') { window.bytes = one.bytesSent; window.rtc = { encoder: one.encoderImplementation, limit: one.qualityLimitationReason, height: one.frameHeight } } }, 500)
}
await camera.open('user', true)
</script>`

const STAGE = `<!doctype html>${WRONG}<canvas id="c" width="1280" height="960"></canvas><video id="v" muted autoplay playsinline style="width:64px"></video><script src="/stage/camera-picture.js"></script><script>
const way = '${way}', g = document.getElementById('c').getContext('2d'), video = document.getElementById('v'), wall = at => performance.timeOrigin + at
const cells = new OffscreenCanvas(18, 1).getContext('2d', { willReadFrequently: true })
const numberOf = (source, w) => { const cell = w / 40; cells.drawImage(source, 0, cell / 2, cell * 18, 1, 0, 0, 18, 1); const d = cells.getImageData(0, 0, 18, 1).data; if (d[4] - d[0] < 90) return -1; let n = 0; for (let i = 2; i < 18; i++) n = n * 2 + (d[i * 4] > 128); return n }
Object.assign(window, { drawn: [], isOn: false, sizes: [] })
const camera = window.cameraPicture = HafaCameraPicture.create()
let newest = null, joints = []
async function answer(sdp) {
  if (way === 'live') return camera.take(sdp)
  const pc = new RTCPeerConnection({ iceServers: [] })
  pc.ontrack = ({ receiver, track }) => { receiver.jitterBufferTarget = 0; video.srcObject = new MediaStream([track]) }
  pc.ondatachannel = ({ channel }) => { channel.onmessage = ({ data }) => { joints.push(JSON.parse(data)); if (joints.length > 30) joints.shift() } }
  const seen = (now, meta) => { video.requestVideoFrameCallback(seen); newest = { source: video, w: video.videoWidth, h: video.videoHeight, at: meta.captureTime ? wall(meta.captureTime) : null, came: now } }
  video.requestVideoFrameCallback(seen)
  await pc.setRemoteDescription({ type: 'offer', sdp })
  await pc.setLocalDescription(await pc.createAnswer())
  if (pc.iceGatheringState !== 'complete') await new Promise(done => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done() } })
  return pc.localDescription.sdp
}
if (way === 'jpeg') (async () => { // The server hands each picture on at once, and the newest is drawn.
  const reader = (await fetch('/pictures')).body.getReader()
  let held = new Uint8Array(0)
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    const all = new Uint8Array(held.length + value.length); all.set(held); all.set(value, held.length); held = all
    while (held.length >= 12) {
      const head = new DataView(held.buffer, held.byteOffset), size = head.getUint32(0), at = head.getFloat64(4)
      if (held.length < 12 + size) break
      const bytes = held.slice(12, 12 + size); held = held.slice(12 + size)
      createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })).then(source => { if (newest && at <= newest.at) return source.close(); newest?.source.close(); newest = { source, w: source.width, h: source.height, at } })
    }
  }
})()
let last = null
function look() {
  requestAnimationFrame(look)
  let one = newest, how = null
  if (way === 'live') { const shown = camera.show(); one = shown && { source: shown.frame, w: shown.frame.displayWidth, h: shown.frame.displayHeight, at: shown.at, age: shown.age, people: shown.people, wide: shown.wide } }
  if (!one?.w) return
  const key = way === 'webrtc' ? one.came : one.at
  if (key === last) return
  last = key
  g.drawImage(one.source, 0, 0, 1280, 960)
  const person = one.people?.[0]
  if (person) { g.fillStyle = '#ff0'; for (const i of [5, 6]) if (person[i * 2] >= 0) { g.beginPath(); g.arc(person[i * 2] * 12.8, person[i * 2 + 1] * 9.6, 14, 0, 7); g.fill() } }
  if (isOn) drawn.push([wall(performance.now()), numberOf(one.source, one.w), one.h, one.at, one.age ?? null])
}
requestAnimationFrame(look)
const feed = new EventSource('/feed')
feed.onmessage = async ({ data }) => fetch('/answer', { method: 'POST', body: JSON.stringify({ sdp: await answer(JSON.parse(data).sdp) }) })
</script>`

// A browser's TCP over the same line: nothing is lost, it only waits. That's kinder than a real one.
async function openRelay(to) {
  let how = { delay: 1 }, free = 0
  const began = performance.now()
  const holeEnd = at => {
    if (!how.hole) return 0
    const n = Math.floor((at - began) / how.every), end = began + (n + 1) * how.every
    return at >= end - (how.longEvery && n % how.longEvery === how.longEvery - 1 ? how.long : how.hole) ? end : 0
  }
  const sockets = new Set()
  const relay = createRelay(a => {
    const b = connect(to, '127.0.0.1')
    for (const one of [a, b]) { sockets.add(one); one.setNoDelay(true); one.on('error', () => {}); one.on('close', () => { a.destroy(); b.destroy(); sockets.delete(one) }) }
    const way = (from, out, isUp) => from.on('data', data => {
      const now = performance.now(), starts = Math.max(now, isUp ? free : 0, holeEnd(now)), ends = starts + (isUp && how.rate ? data.length * 8000 / how.rate : 0)
      if (isUp) { free = ends; if (ends - now > 150) { from.pause(); setTimeout(() => from.resume(), ends - now - 100) } }
      const due = ends + (how.delay ?? 0)
      if (due - now < 1.5) out.write(data); else setTimeout(() => { if (!out.destroyed) out.write(data) }, due - now)
    })
    way(a, b, true); way(b, a, false)
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  return { port: relay.address().port, set: change => { how = change }, close() { for (const one of sockets) one.destroy(); relay.close() } }
}

process.on('uncaughtException', error => { if (error.code !== 'ECONNRESET') { console.error(error); process.exitCode = 1; process.emit('SIGTERM') } })
const body = async req => { const parts = []; for await (const part of req) parts.push(part); return Buffer.concat(parts) }
const udp = await openLine({ address: lan.address, delay: 1 })
let stream = null, feed = null, answered = null
// Only this computer's address, and the other one behind its port of the line.
const through = (sdp, port) => (way === 'webrtc' ? sdp.replace(/^a=candidate:(\S+) 1 udp (\d+) \S+ \d+ typ host.*$/gm, `a=candidate:$1 1 udp $2 ${lan.address} ${port} typ host`).replace(/^a=candidate:.* tcp .*\r\n/gm, '')
  : stageSdp({ sdp }, lan.address, 'mse').replace(/^(a=candidate:\S+ 1 udp \d+ \S+) \d+/gm, `$1 ${port}`))
const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0], asset = camera.get(path)
  const text = (type, what) => { res.writeHead(200, { 'Content-Type': type }); res.end(what) }
  // This Mac's own encoder can hold up all of Chrome for seconds when it starts. A phone's is another one, so either can be measured.
  if (path === '/camera/live-picture-worker.js') return text(asset.type, String(asset.bytes).replace("latencyMode: 'realtime',", `$& hardwareAcceleration: '${option('chip', 'prefer-software')}',`))
  if (asset) return text(asset.type, asset.bytes)
  if (path === '/phone') return text('text/html', PHONE)
  if (path === '/draws') return text('text/html', STAGE)
  if (path.startsWith('/stage/')) return text('text/javascript', readFileSync(new URL('.' + path, games)))
  if (path === '/feed') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('\n'); feed = res; return }
  if (path === '/pictures') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.write(Buffer.alloc(0)); res.flushHeaders(); stream = res; return }
  const bytes = await body(req)
  if (path === '/jpeg') { const head = Buffer.alloc(12); head.writeUInt32BE(bytes.length); head.writeDoubleBE(Number(req.url.split('at=')[1]), 4); stream?.write(Buffer.concat([head, bytes])); return res.writeHead(204).end() }
  if (path === '/joints') return res.writeHead(204).end()
  if (path === '/offer') {
    const answer = new Promise(done => { answered = done })
    feed.write(`data: ${JSON.stringify({ sdp: through(JSON.parse(bytes).sdp, udp.forTv) })}\n\n`)
    return text('application/json', JSON.stringify({ sdp: through(await answer, udp.forStage) }))
  }
  if (path === '/answer') { answered(JSON.parse(bytes).sdp); return res.writeHead(204).end() }
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const { port } = server.address(), relay = await openRelay(port)
const after = [], t = { after: run => after.push(run), diagnostic: console.error }
const share = (list, part) => { const sorted = [...list].sort((a, b) => a - b); return sorted.length ? +sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)].toFixed(1) : null }
const three = list => [0.5, 0.95, 1].map(part => share(list, part))
try {
  const [phones, stages] = await Promise.all([openBrowser(t, { gpu: true, args: ['--use-angle=metal', ...(option('chip', '') ? [] : ['--disable-accelerated-video-encode']), '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=fps=30', `--use-file-for-fake-video-capture=${clip}`, '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] }),
    openBrowser(t, { gpu: true, args: ['--use-angle=metal', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })])
  const stage = await stages.page({ width: 1280, height: 1000, url: `http://127.0.0.1:${port}/draws` })
  await stage.until('window.cameraPicture && feed.readyState === 1')
  const phone = await phones.page({ width: 400, height: 700, mobile: true, url: `http://127.0.0.1:${relay.port}/phone` })
  await phone.until('window.ready || window.why', 'the body model', 60_000)
  const why = await phone.run('window.why ?? null')
  if (why) throw new Error(why)
  const how = { ...LINES[lineName], ...(mbit ? { rate: mbit * 1e6 } : {}) }
  udp.set(how); relay.set(how)
  const from = Date.now()
  await phone.run('window.begin()')
  if (way !== 'none') await stage.until('(isOn = true, drawn.length > 2)', 'the first picture', 9_000).catch(async error => {
    console.error(await phone.run('JSON.stringify([step, stats, window.why, window.wrong])'), await stage.run('JSON.stringify([cameraPicture.stats, cameraPicture.isOn(), drawn.length, window.wrong])'), await udp.stats())
    throw error
  })
  const first = Date.now() - from
  await pause(Number(option('settle', 0)) * 1000) // WebRTC finds out by itself how much the line takes, and that lasts.
  await stage.run('drawn.length = 0'); await phone.run('looks.length = 0; taken.length = 0; stats.encode.length = 0; window.bytesFrom = stats.bytes + window.bytes; isOn = true')
  await pause(seconds * 1000)
  const taken = await phone.run('taken'), looks = await phone.run('looks'), sent = await phone.run('({ stats: { ...stats, encode: 0 }, encode: stats.encode, bytes: stats.bytes + window.bytes - window.bytesFrom, size: window.size, rtc: window.rtc })')
  const drawn = await stage.run('drawn'), held = await stage.run('({ ...cameraPicture.stats })')
  // Each number comes again when the video starts over, so the newest one before it is meant.
  const at = (number, wall) => taken.findLast(one => one[2] === number && one[0] < wall + 5 && one[0] > wall - 3_000)
  const pairs = drawn.map(one => [one, at(one[1], one[0])]).filter(([, one]) => one)
  const gaps = drawn.slice(1).map((one, i) => one[0] - drawn[i][0]), span = (drawn.at(-1)?.[0] - drawn[0]?.[0]) / 1000
  const wrong = way === 'live' || way === 'jpeg' ? pairs.map(([one, was]) => Math.abs(one[3] - was[1])) : pairs.filter(([one]) => one[3]).map(([one, was]) => Math.abs(one[3] - was[0]))
  const said = {
    way, line: lineName, load: Math.round(loadavg()[0]), camera: sent.size, linesOfPicture: three(drawn.map(one => one[2])), startMs: first,
    picturesASecond: +((drawn.length - 1) / span).toFixed(1), gapMs: three(gaps), latencyMs: three(pairs.map(([one, was]) => one[0] - was[0])),
    unread: drawn.length - pairs.length, momentWrongByMs: wrong.length ? three(wrong) : 'not told', mbit: +(sent.bytes * 8 / seconds / 1e6).toFixed(2), encodeMs: three(sent.encode),
    looksASecond: +((looks.length - 1) * 1000 / (looks.at(-1)[0] - looks[0][0])).toFixed(1), modelMs: three(looks.map(one => one[1])), lookDoneAfterMs: three(looks.map(one => one[0] - one[2])),
    ...(way === 'live' ? { phone: sent.stats, decodeMs: three(held.decode), joints: [held.exact, held.mixed, held.alone], lost: held.lost } : {}), ...(sent.rtc ? { rtc: sent.rtc } : {}), udp: await udp.stats(),
  }
  console.log(JSON.stringify(said))
  const keep = option('keep', null)
  if (keep) writeFileSync(keep, JSON.stringify(said))
  const shot = option('shot', null)
  if (shot) await stage.shot(shot)
} finally {
  for (const run of after.reverse()) await run()
  relay.close(); server.closeAllConnections(); server.close(); await udp.close()
}
process.exit(0)
