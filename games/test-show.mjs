#!/usr/bin/env node
// A real evening in small, to look at what games/show.mjs draws: the real server with its signed TV page, a phone that is the
// pretend camera, and made-up people who play Lantern Run. It isn't part of the tests: a run lasts a minute, and the numbers
// depend on how busy the computer is. Nothing can be heard.
//
//   node games/test-show.mjs --out folder               one run: how even the pictures are, and whether both pages drew the same
//   node games/test-show.mjs --out folder --two         two people
//   node games/test-show.mjs --out folder --film        also keeps the pictures of both pages, and then
//   node games/test-show.mjs --out folder --cut         puts them side by side, the stage and the TV's own canvas at the same moment
//   node games/test-show.mjs --out folder --watch       also keeps what the TV's whole page shows, and --cut makes tv-page.mp4 of it
//   node games/test-show.mjs --out folder --kill 20     the Mac's Chrome is killed 20 s into the run
//   node games/test-show.mjs --out folder --demo '[{"show":"lantern","seconds":60}]'   what the private marker on the real TV does: games/README.md
//   ... --journey (the first run is lost, and OK begins another)   --for 15 (seconds of the run, and not all of it)   --height 720   --profile clumsy   --pace easy   --level 9
//   ... --line holes (the video goes through a made-up Wi-Fi, LINES in test-line.mjs has them all, to a TV as slow as the real one, with a player like the real one's)   --away 5 (and it's away for 2 s, 5 s into the run)   --holes 6:300,11:1500 (nothing gets through for 300 ms, 6 s into the run, and so on: what people saw of each is in the report)   --player wait (as in a demo's plan: games/README.md)
//
// Both pages use the game's own world.js, so what each of them was about to draw is written down there, with the time.

import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, networkInterfaces, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createIntent } from './camera/intent.mjs'
import { HOST, call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR } from './modules.mjs'
import { PROFILES, pilot } from './modules/lantern/bot.test.mjs'
import { launchStageChrome } from './stage-chrome.mjs'
import { openBrowser } from './test-browser.mjs'
import { PEOPLE, newCamera } from './test-body.mjs'
import { LINES, openLine } from './test-line.mjs'

const has = name => process.argv.includes(`--${name}`)
const value = (name, fallback) => (has(name) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback)

// On both pages, before anything else. `drawn`: [wall clock, game clock, place, people: [x, hop, tuck, pips, score, obstacles]].
const WATCH = `(() => {
  const clock = () => performance.timeOrigin + performance.now()
  window.wrong = []; addEventListener('error', ev => wrong.push(String(ev.message))); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))
  window.drawn = []
  let world
  Object.defineProperty(window, 'HafaLanternWorld', { get: () => world, set(given) {
    world = given
    const { create } = given
    given.create = options => {
      const play = create(options), { draw } = play
      play.draw = picture => {
        const frame = draw(picture)
        if (!frame.title && !frame.ended) drawn.push([clock(), frame.clock, frame.place, frame.views.map(({ pose, hud, obstacles }) => [pose.x, pose.hop, pose.short, hud.pips, hud.score,
          obstacles.filter(one => one.kind !== 'open').map(one => one.id + ':' + one.lane + one.kind + one.outcome).join(' ')])])
        return frame
      }
      return play
    }
  } })
  // When each frame left the server and when it came, by its number.
  window.came = []
  const { addEventListener: listen } = EventSource.prototype
  EventSource.prototype.addEventListener = function (type, take) {
    return listen.call(this, type, type !== 'frame' ? take : ev => { came.push([Date.now(), Number(ev.lastEventId), JSON.parse(ev.data).t]); take(ev) })
  }
  // On the stage: when each picture went to the encoder, [wall clock, round, step].
  window.given = []
  let sender
  Object.defineProperty(window, 'HafaShowVideo', { get: () => sender, set(made) {
    sender = made
    const { create } = made
    made.create = options => { const one = window.sender = create(options), { picture } = one; one.picture = (canvas, at, moment) => { given.push([clock(), ...moment]); picture(canvas, at, moment) }; return one }
  } })
  // The pictures themselves, by Chrome's own encoder.
  let encoder = null, pieces = [], times = []
  window.take = canvas => {
    if (!window.isFilming) return
    if (!encoder) {
      encoder = new VideoEncoder({ output: one => { const data = new Uint8Array(one.byteLength); one.copyTo(data); pieces.push(data) }, error: error => wrong.push(String(error)) })
      encoder.configure({ codec: 'avc1.64002a', width: canvas.width, height: canvas.height, bitrate: 24e6, framerate: 60, avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', bitrateMode: 'constant' })
    }
    const n = window.taken = (window.taken || 0) + 1, frame = new VideoFrame(canvas, { timestamp: n * 16667 })
    encoder.encode(frame, { keyFrame: n % 60 === 1 }); frame.close(); times.push(clock())
  }
  // In pieces, and only after the run: on its way through here, a film would hold up the game.
  window.endReel = async () => { window.isFilming = false; await encoder.flush(); return times }
  window.reel = async () => {
    const list = pieces.splice(0, 200)
    const url = await new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(new Blob(list)) })
    return list.length ? url.slice(url.indexOf(',') + 1) : null
  }
})()`

// The TV's own canvas: the painter of the game as it is, and its copy() after every picture.
// And its video: when each picture came on the screen, [wall clock, round, step, how long after the frame came], and when it took turns with the canvas.
const WATCH_TV = `(() => {
  window.glass = []; window.behind = null
  let maker
  Object.defineProperty(window, 'HafaShowTv', { get: () => maker, set(made) {
    maker = made
    const { open } = made
    made.open = (parent, options) => { const { changed } = options; const one = window.video = open(parent, { ...options, changed(yes) { glass.push([performance.timeOrigin + performance.now(), yes ? 'video' : 'canvas']); changed(yes) } }); return one }
  } })
  // OK in the very moment in which this page hears that the run is over, which the video doesn't show yet. And when the words for it come.
  const words = () => document.querySelector('.back-text').textContent, press = type => document.body.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true, cancelable: true }))
  window.ok = () => { press('keydown'); press('keyup') }
  window.early = null
  const { addEventListener: listen } = EventSource.prototype
  EventSource.prototype.addEventListener = function (type, take) {
    return listen.call(this, type, type !== 'state' ? take : ev => {
      take(ev)
      const { stageNumber, panel } = JSON.parse(ev.data)
      if (early || panel?.step !== 'rest' || !window.video?.isShown()) return
      early = { rest: stageNumber, glass: video.state().at[0], words: words(), wordsAt: null }
      ok()
    })
  }
  let last = ''
  const look = () => {
    requestAnimationFrame(look)
    const state = window.video && video.state()
    if (early && early.wordsAt === null && words() === 'Next round') early.wordsAt = state.at && state.at[0]
    if (!state || !state.isShown || !state.at) { behind = null; return }
    if (String(state.at) === last) return
    last = String(state.at)
    const now = performance.timeOrigin + performance.now(), [round, step] = state.at
    let i = came.length - 1
    while (i > 0 && came[i][2] > step) i--
    const after = came[i] ? now - came[i][0] - (step - came[i][2]) * 1000 / 30 : null
    if (after !== null && after < 3000) behind = behind === null ? after : behind + (after - behind) * 0.1
    glass.push([now, round, step, after])
  }
  requestAnimationFrame(look)
  // What its player did, and was told.
  window.player = []
  const note = (what, video) => player.push([performance.timeOrigin + performance.now(), what, +video.currentTime.toFixed(3), video.buffered.length ? +video.buffered.end(video.buffered.length - 1).toFixed(3) : 0, video.readyState])
  const { play, pause } = HTMLMediaElement.prototype
  HTMLMediaElement.prototype.play = function () { note('play()', this); return play.call(this) }
  HTMLMediaElement.prototype.pause = function () { note('pause()', this); return pause.call(this) }
  for (const type of ['waiting', 'playing', 'seeking', 'seeked', 'ratechange', 'stalled']) addEventListener(type, ev => { if (ev.target.matches?.('video.show-video')) note(type, ev.target) }, true)
  let scene
  Object.defineProperty(window, 'HafaLanternScene', { get: () => scene, set(given) {
    scene = given
    const { create } = given, copy = document.createElement('canvas')
    copy.width = 960; copy.height = 540
    const g = copy.getContext('2d', { alpha: false })
    given.create = (...args) => { const one = create(...args), { draw } = one; one.draw = picture => { draw(picture); if (window.isFilming) { one.copy(g); take(copy) } }; return one }
  } })
})()`

// The other browser is behind the ports of test-line.mjs, which has the line. Both pages make their lines in the same order.
const through = ports => `(() => {
  const { RTCPeerConnection: Real } = window, { setRemoteDescription } = Real.prototype
  let made = 0
  window.RTCPeerConnection = class extends Real { port = ${JSON.stringify(ports)}[made++ % ${ports.length}] }
  RTCPeerConnection.prototype.setRemoteDescription = function ({ type, sdp }) {
    return setRemoteDescription.call(this, { type, sdp: sdp.replace(/^(a=candidate:\\S+ 1 udp \\d+ \\S+) \\d+/gm, '$1 ' + this.port) })
  }
})();`
// A TV's browser: it takes a turn for every other picture of the screen, and isn't told when one of the video is shown.
const SLOW_TV = `(() => {
  delete HTMLVideoElement.prototype.requestVideoFrameCallback
  const { requestAnimationFrame: ask } = window
  window.requestAnimationFrame = run => ask(() => ask(run))
})();`

// And its player, as it was measured (evidence/p30.10): whatever it's told, it begins only with a second of video, and after it ran dry again.
// The page hears of it as it does there: it's told to play, isn't paused, and nothing moves.
const SLOW_PLAYER = `(() => {
  const NEEDS = 1, { prototype } = HTMLMediaElement, { play, pause } = prototype, { get: isPaused } = Object.getOwnPropertyDescriptor(prototype, 'paused')
  const all = new WeakMap(), isIt = video => video.matches?.('video.show-video')
  const of = video => { if (!all.has(video)) all.set(video, { wants: false, isDry: true }); return all.get(video) }
  const has = video => { const { buffered, currentTime } = video; return buffered.length ? buffered.end(buffered.length - 1) - currentTime : 0 }
  function look(video) {
    const one = of(video)
    clearTimeout(one.timer)
    if (!one.wants) return
    if (one.isDry && has(video) >= NEEDS && video.readyState > 2) { one.isDry = false; play.call(video).catch(() => {}) }
    if (one.isDry) one.timer = setTimeout(look, 10, video)
  }
  prototype.play = function () { if (!isIt(this)) return play.call(this); const one = of(this); one.wants = true; if (!one.isDry) return play.call(this); look(this); return Promise.resolve() }
  prototype.pause = function () { if (isIt(this)) of(this).wants = false; return pause.call(this) }
  Object.defineProperty(prototype, 'paused', { get() { return isIt(this) ? !of(this).wants : isPaused.call(this) } })
  addEventListener('waiting', ev => { if (isIt(ev.target)) { of(ev.target).isDry = true; pause.call(ev.target); setTimeout(look, 0, ev.target) } }, true)
  addEventListener('emptied', ev => { if (isIt(ev.target)) all.delete(ev.target) }, true)
  addEventListener('seeking', ev => { if (isIt(ev.target)) { of(ev.target).isDry = true; pause.call(ev.target); look(ev.target) } }, true)
})();`

const share = (list, part) => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)] ?? 0 }

// What the two pages drew, at the same moments of the run.
function compare(tv, stage) {
  const runs = tv.filter(one => one[1] >= 0), far = { x: 0, hop: 0, short: 0 }, differ = { place: 0, pips: 0, score: 0, obstacles: 0 }
  let n = 0, i = 0
  for (const [, ms, place, people] of stage) {
    if (ms < 0) continue
    while (i < runs.length - 2 && runs[i + 1][1] <= ms) i++
    const [a, b] = [runs[i], runs[i + 1]]
    if (!b || a[1] > ms || b[1] < ms || b[1] - a[1] > 40 || people.length !== a[3].length || b[3].length !== a[3].length) continue
    n++
    if (place !== a[2] && place !== b[2]) differ.place++
    people.forEach((one, who) => {
      const [p, q] = [a[3][who], b[3][who]]
      for (const [k, name] of ['x', 'hop', 'short'].entries()) {
        const low = Math.min(p[k], q[k]), high = Math.max(p[k], q[k]), off = Math.max(low - one[k], one[k] - high, 0)
        far[name] = Math.max(far[name], off)
      }
      for (const [k, name] of [[3, 'pips'], [4, 'score'], [5, 'obstacles']]) if (one[k] !== p[k] && one[k] !== q[k]) differ[name]++
    })
  }
  return { pictures: n, mostApart: Object.fromEntries(Object.entries(far).map(([k, v]) => [k, +v.toFixed(3)])), differ }
}

// Each reel at sixty even pictures a second: at each moment the newest picture there was.
export async function even(path, times, [wide, high], from, to, out, format = 'h264') {
  const size = wide * high * 1.5, slots = Math.floor((to - from) * 60 / 1000)
  const reader = spawn('ffmpeg', ['-v', 'error', '-f', format, '-i', path, '-fps_mode', 'passthrough', '-vf', `scale=${wide}:${high}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const writer = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${wide}x${high}`, '-r', '60', '-i', '-', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const done = once(writer, 'close')
  let slot = 0, n = 0, parts = [], held = 0, before = null
  const write = async data => { slot++; if (!writer.stdin.write(data)) await once(writer.stdin, 'drain') }
  for await (const chunk of reader.stdout) {
    parts.push(chunk); held += chunk.length
    if (held < size) continue
    let all = Buffer.concat(parts)
    while (all.length >= size) {
      const picture = Buffer.from(all.subarray(0, size))
      all = all.subarray(size)
      while (before && slot < slots && from + slot * 1000 / 60 < times[n]) await write(before)
      before = picture
      n++
    }
    parts = [all]; held = all.length
  }
  while (slot < slots) await write(before)
  writer.stdin.end()
  await done
}

// Two browsers find each other only over a real address of this computer, not over 127.0.0.1.
function myAddress() {
  const lan = Object.values(networkInterfaces()).flat().find(one => one.family === 'IPv4' && !one.internal)
  if (!lan) throw new Error('This computer has no address in a network')
  return lan
}
const claim = (pid, why) => { if (process.env.LANTERN_LIFECYCLE) execFileSync('dev-lifecycle', ['claim', 'process', String(pid), '--session', process.env.LANTERN_LIFECYCLE, '--reason', why]) }
const ARGS = lan => ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-angle=metal', `--host-resolver-rules=MAP ${HOST} ${lan.address}`, '--ignore-certificate-errors']

// The demo as the real TV gets it: the marker, the signed page, and nothing else. Gives the log's lines.
export async function playDemo({ out, plan, isWatched = false, log = console.log }) {
  mkdirSync(out, { recursive: true })
  const lan = myAddress(), after = [], lines = [], began = performance.now(), stateDir = mkdtempSync(join(tmpdir(), 'demo-'))
  const t = { after: run => after.push(run), diagnostic: console.error }
  after.push(() => rmSync(stateDir, { recursive: true, force: true }))
  try {
    writeFileSync(join(stateDir, 'tv-stage.once'), plan, { mode: 0o600 })
    const house = await startTvServer({ tv: lan.address, moduleDirs: [MODULES_DIR], config: { stateDir }, report: line => { lines.push(line); log(`${Math.round(performance.now() - began)} ${line}`) },
      options: { address: () => ({ address: lan.address, netmask: lan.netmask }), allowedPeer: peer => peer === lan.address, showOptions: { onProcess: pid => claim(pid, 'Lantern Run demo stage Chrome') } } })
    after.push(() => house.close())
    const browser = await openBrowser(t, { gpu: true, args: ARGS(lan) })
    claim(browser.pid, 'Lantern Run demo TV page Chrome')
    const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
    await tv.send('Page.navigate', { url: house.games.screenOrigin + '/' })
    await until(() => house.said.some(({ type }) => type === 'shown'), 'the signed TV page')
    house.matched()
    const isOver = () => house.said.some(({ type }) => type === 'finish')
    const reel = isWatched ? await watchPage(browser, tv, join(out, 'tv-page')) : null
    const sounds = new Set()
    while (!isOver()) { sounds.add(await tv.run('window.HafaSound ? HafaSound.state() : null')); await pause(1_000) }
    if (reel) await reel()
    await until(() => lines.some(line => line.startsWith(`gamesShow:${JSON.parse(plan)[0].show}:end`)), 'the end of the stage', 15_000)
    const said = { load: Math.round(loadavg()[0]), sounds: [...sounds], lines }
    writeFileSync(join(out, 'demo.json'), JSON.stringify(said, null, 2))
    return said
  } finally {
    for (const run of after.reverse()) await run()
  }
}

// One evening. `away`: so many s into the run, nothing gets through the `line` for two seconds. `journey`: the first run is lost by standing still, arms up, and the second one is played, and `kill` counts there.
// Gives what was seen and measured, or throws.
export async function playShow({ out = null, count = 1, height = 1080, pace = 'standard', level = null, profile = 'good', isFilm = false, isWatched = false, journey = false, seconds = 999, kill = null, line: way = null, away = null, holes = [], player = null, log = console.log }) {
  if (out) mkdirSync(out, { recursive: true })
  const lan = myAddress(), line = way && await openLine({ address: lan.address, ...way })
  const after = [], lines = [], t = { after: run => after.push(run), diagnostic: console.error }
  const every = (ms, run) => { const timer = setInterval(run, ms); after.push(() => clearInterval(timer)) }
  if (line) after.push(() => line.close())
  const began = performance.now(), since = () => Math.round(performance.now() - began)
  let stage = null, opened = null, chrome = null
  const launch = async options => {
    const browser = await launchStageChrome(options), { pipe } = browser
    chrome = browser.child
    pipe.open = async url => {
      const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank', newWindow: true })
      const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true })
      await pipe.send('Page.enable', {}, sessionId)
      await pipe.send('Page.addScriptToEvaluateOnNewDocument', { source: (line ? through(line.forStage) : '') + WATCH }, sessionId)
      await pipe.send('Page.navigate', { url }, sessionId)
      stage = async expression => {
        const { result, exceptionDetails } = await pipe.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
        return result.value
      }
    }
    return browser
  }
  try {
    const house = await startTvServer({
      tv: lan.address, moduleDirs: [MODULES_DIR], config: { stage: String(height) }, report: line => { lines.push([since(), line]); log(`${since()} ${line}`) },
      options: { showsHidden: true, address: () => ({ address: lan.address, netmask: lan.netmask }), allowedPeer: peer => peer === lan.address, showOptions: { launch, player, onProcess: pid => claim(pid, 'Lantern Run stage Chrome') } },
    })
    after.push(() => house.close())
    const { hub, origin, screenOrigin } = house.games
    const browser = await openBrowser(t, { gpu: true, args: ARGS(lan) })
    claim(browser.pid, 'Lantern Run TV page Chrome')
    const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
    await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: (line ? through(line.forTv) + SLOW_TV + SLOW_PLAYER : '') + WATCH + ';' + WATCH_TV })
    await tv.send('Page.navigate', { url: screenOrigin + '/' })
    await until(() => house.said.some(({ type }) => type === 'shown'), 'the signed TV page')
    house.matched()
    await until(() => hub.getRoom() && hub.hasScreenStream(), 'the room on the TV')

    // The phone that is the camera, without a page: it joins through the same door as any other.
    const room = () => hub.getRoom()?.getState(), game = () => room()?.game?.state
    const headers = {}
    const post = (path, body) => call(origin, path, { body, headers, at: lan.address })
    headers.Cookie = (await post('/api/session', {})).headers['set-cookie'][0].split(';')[0]
    const joined = await post('/api/join', { code: room().code, avatar: room().avatars[0] })
    if (joined.status !== 200) throw new Error(`The phone didn't get in: ${joined.bytes}`)
    const stream = await call(origin, '/api/stream', { method: 'GET', headers, at: lan.address })
    after.push(() => stream.destroy())
    let connection = null, text = ''
    stream.on('data', chunk => { if (!connection) connection = /"connection":"([^"]+)"/.exec(text += chunk)?.[1] ?? null }).on('error', () => {})
    await until(() => connection, "the phone's line")
    const command = ({ type, ...body }) => post('/api/do', { connection, type, ...(type !== 'end-games' && { stage: room().stageNumber }), ...body })
    every(2_000, () => void post('/api/here', { connection }).catch(() => {}))

    // The made-up people go by what the TV shows, and the camera tells of them 150 ms later.
    let newest = null, n = 0, behind = 0, runs = 0
    const pips = [] // Of the run that's on, each time they change: [wall clock, everybody's].
    every(200, () => void tv.run('behind').then(ms => { behind = ms ?? 60 }, () => {}))
    hub.letFarIn(new Proxy({ watching: () => true, picture(_, json) {
      newest = JSON.parse(json)
      if (newest.f[0] !== 2) return
      const now = newest.f[4][2].map(one => one[0])
      if (String(now) !== String(pips.at(-1)?.[1])) pips.push([Date.now(), now])
    } }, { get: (all, name) => all[name] ?? (() => undefined) }))
    const people = Array.from({ length: count }, (_, i) => ({ play: pilot(PROFILES[i ? 'good' : profile], 23 + i, 'plan', Boolean(level)), sees: createIntent(), jumps: false }))
    const camera = newCamera({ count, age: 150 })
    every(33, () => {
      const state = game()
      if (!state?.on || !['meet', 'play', 'rest'].includes(state.step)) return
      const numbers = newest?.r === room().stageNumber && newest.f[0] === 2 ? newest.f : null, clock = (numbers?.[1][0] ?? 0) * 1000 / 30
      const poses = people.map((one, i) => {
        if (state.step === 'rest') return newest?.t > 45 ? PEOPLE.up() : PEOPLE.stand() // Arms down first, or it's no sign.
        if (state.step !== 'play' || journey && runs < 2) return PEOPLE.stand()
        const runner = numbers?.[4][2][i]
        const pose = one.play((runner?.[9] ?? []).map(([id, at, a, b, c, reward, spark]) => ({ id, at, lanes: [a, b, c], reward, spark, tier: pace })), clock - 150 - behind, runner?.[11])
        return clock > 36_300 && clock < 36_900 ? { ...pose, left: 1, right: 1 } : pose
      })
      const [x = 0, y = 0] = people.map((one, i) => {
        const { side = 0, duck = 0, jump = 0, left = 0, right = 0 } = poses[i], jumped = Boolean(jump) && !one.jumps
        one.jumps = Boolean(jump)
        return state.step === 'play' ? one.sees({ here: true, side: side * 100, crouch: duck * 100, left: left * 95, right: right * 95, jump: jumped, sign: 0 }, performance.now() - 150) : 0
      })
      void post('/api/input', { connection, round: room().stageNumber, n: ++n, x, y, button: 0, more: camera(...poses) }).catch(() => {})
    })

    for (const [key, chosen] of Object.entries({ people: count === 2 ? 'two' : 'one', pace, level: level ? `level-${level}` : 'fixed' })) await command({ type: 'set-option', game: 'lantern', key, value: chosen })
    const load = [loadavg()[0]]
    opened = since()
    const started = await command({ type: 'start-game', game: 'lantern' })
    if (started.status !== 200) throw new Error(`It didn't start: ${started.bytes}`)
    const reel = isWatched ? await watchPage(browser, tv, join(out, 'tv-page')) : null
    await until(() => stage, 'the stage')
    await until(() => lines.some(([, line]) => /gamesShow:lantern:(ready|painter|chrome)/.test(line)), 'the first picture of the stage', 60_000)
    if (isFilm) {
      await stage('HafaShow.onPicture = canvas => take(canvas); isFilming = true; 0')
      await tv.run('isFilming = true')
    }
    await until(() => game()?.step === 'camera', 'the camera to be asked for')
    await command({ type: 'act', action: 'camera', fields: { on: 'yes' } })
    const marks = { ready: lines.find(([, line]) => line.includes('lantern:ready:'))[0] - opened }
    await until(() => game()?.step === 'meet', 'the hello'); marks.hello = since() - opened
    await until(() => game()?.step === 'play', 'the run', 30_000); marks.play = since() - opened
    runs = 1
    let lost = null, early = null
    if (journey) {
      await until(() => game()?.step === 'rest', 'the run that is lost', 60_000); marks.lost = since() - opened
      lost = { score: game().results.at(-1).score }
      const rest = room().stageNumber
      for (const end = since() + 5_000; since() < end && (await tv.run('early?.wordsAt ?? null')) === null;) await pause(20)
      await pause(300)
      early = { ...(await tv.run('early')), stayed: room().stageNumber === rest }
      await tv.run('ok()')
      await until(() => game()?.step === 'play', 'the next run', 30_000); marks.again = since() - opened
      runs = 2
    }
    pips.length = 0
    log(JSON.stringify(marks))
    const enough = since() + seconds * 1000
    let killed = null, isAway = false
    const wasAway = [], ahead = [...holes]
    while (game()?.step === 'play' && since() < enough) {
      if (kill !== null && killed === null && since() - opened - (marks.again ?? marks.play) > kill * 1000) { chrome.kill('SIGKILL'); killed = Date.now() }
      if (away !== null && !isAway && since() - opened - (marks.again ?? marks.play) > away * 1000) { isAway = true; line.set({ loss: 1 }); setTimeout(() => line.set({ loss: way.loss ?? 0 }), 2_000) }
      if (ahead.length && since() - opened - (marks.again ?? marks.play) > ahead[0][0] * 1000) {
        const [, ms] = ahead.shift()
        wasAway.push([Date.now(), ms])
        line.set({ loss: 1 })
        setTimeout(() => line.set({ loss: way.loss ?? 0 }), ms)
      }
      await pause(20)
    }
    load.push(loadavg()[0])
    const score = game().results?.at(-1)
    await pause(isFilm || reel ? 5_000 : 1_500)
    if (reel) await reel()
    if (isFilm) for (const [name, run] of [['stage', stage], ['tv', tv.run]]) {
      const data = []
      writeFileSync(join(out, `${name}.json`), JSON.stringify(await run('endReel()')))
      for (let piece; (piece = await run('reel()')) !== null;) data.push(Buffer.from(piece, 'base64'))
      writeFileSync(join(out, `${name}.h264`), Buffer.concat(data))
    }
    const glass = await tv.run('glass')
    if (killed !== null) {
      const shown = glass.filter(one => one[0] < killed + 1000 && one.length === 4).at(-1)
      const back = glass.find(one => one[1] === 'canvas' && one[0] > killed)?.[0] ?? Infinity
      const seen = { people: count, height, load: load.map(Math.round), marks, lost, early, canvasAfterMs: Math.round(back - killed), lastPictureAfterMs: Math.round(shown[0] - killed),
        // When somebody lost a pip, counted from the last picture of the video.
        hitsAfterMs: pips.slice(1).filter(([, now], i) => now.some((n, who) => n < pips[i][1][who])).map(([at]) => Math.round(at - shown[0])),
        took: glass.filter(one => one.length === 2).map(([, what]) => what), startedAt: glass.filter((one, i) => one.length === 4 && glass[i - 1]?.[1] === 'video').map(one => one[2]),
        drawnAfter: (await tv.run('drawn')).filter(one => one[0] > back).length, step: game()?.step, score: score?.score, wrong: await tv.run('wrong'),
        said: lines.map(([, line]) => line).filter(line => line.startsWith('gamesShow')) }
      await command({ type: 'end-games' })
      if (out) writeFileSync(join(out, `kill-${count}-${height}.json`), JSON.stringify(seen, null, 2))
      return seen
    }
    const [seenTv, seenStage] = [await tv.run('drawn'), await stage('drawn')]
    const report = { people: count, height, pace, load: load.map(Math.round), marks, early, score: score?.score, same: compare(seenTv, seenStage),
      wrong: { tv: await tv.run('wrong'), stage: await stage('wrong') }, said: lines.map(([, line]) => line).filter(line => line.startsWith('gamesShow')) }
    // How long one and the same moment of the run is on each page after the other.
    const at = list => new Map(list.filter(one => one[1] >= 0).map(one => [Math.round(one[1] / 50), one]))
    const [a, b] = [at(seenTv), at(seenStage)]
    const apart = [...b].flatMap(([k, one]) => (a.has(k) ? [(a.get(k)[0] - a.get(k)[1]) - (one[0] - one[1])] : []))
    report.stageIsAheadMs = { half: +share(apart, 0.5).toFixed(1), p5: +share(apart, 0.05).toFixed(1), p95: +share(apart, 0.95).toFixed(1) }
    // How far behind an even beat the frames of the run left the server, and how long they were on their way.
    const all = await stage('came'), parts = [[]]
    for (const one of all) { if (one[2] < (parts.at(-1).at(-1)?.[2] ?? 0)) parts.push([]); parts.at(-1).push(one) }
    const came = parts.sort((a, b) => b.length - a.length)[0].slice(90)
    const beat = came.map(([, left, tick]) => left - tick * 1000 / 30), late = beat.map((ms, i) => ms - Math.min(...beat.slice(Math.max(0, i - 90), i + 1)))
    report.frames = { count: came.length, leftLateMs: [0.5, 0.95, 0.99, 1].map(part => Math.round(share(late, part))), onTheWayMs: [0.5, 0.95, 1].map(part => share(came.map(([at, left]) => at - left), part)) }
    // From the server to the TV's glass, and the part of it from the finished picture on.
    const left = new Map((await stage('came')).map(([, at, step]) => [step, at])), sinceServer = ([at, , step]) => at - left.get(Math.floor(step)) - (step % 1) * 1000 / 30
    const given = new Map((await stage('given')).map(([at, round, step]) => [`${round} ${Math.round(step * 100)}`, at]))
    const shown = glass.filter(one => one.length === 4 && one[2] > 120), drawnToGlass = shown.flatMap(([at, round, step]) => (given.has(`${round} ${Math.round(step * 100)}`) ? [at - given.get(`${round} ${Math.round(step * 100)}`)] : []))
    const gaps = shown.slice(1).map((one, i) => one[0] - shown[i][0])
    const parted = list => Object.fromEntries([0.05, 0.5, 0.95, 1].map(part => [`p${part * 100}`, Math.round(share(list, part))]))
    report.video = { pictures: shown.length, fps: +(1000 * gaps.length / (shown.at(-1)?.[0] - shown[0]?.[0])).toFixed(1), serverToGlassMs: parted(shown.map(sinceServer).filter(ms => ms < 5_000)), drawnToGlassMs: parted(drawnToGlass),
      gapMs: parted(gaps), changes: glass.filter(one => one.length === 2).map(([at, what]) => [what, Math.round(at - glass[0][0])]), sender: await stage(`({ ...sender.stats, encode: sender.stats.encode.length, queue: Math.round(Math.max(0, ...(sender.stats.queue ?? []))) })`),
      tv: await tv.run('video.state()'), encodeMs: parted(await stage('sender.stats.encode')) }
    if (line) report.line = await line.stats()
    // For each hole, in ms from when it began: the last picture, the next one, and when the canvas and the video took turns.
    report.holes = wasAway.map(([at, ms], i) => {
      const until = wasAway[i + 1]?.[0] ?? Infinity, seen = glass.filter(one => one.length === 4)
      const gaps = seen.slice(1).map((one, k) => [seen[k][0], one[0]]).filter(([from]) => from > at - 100 && from < until).sort((a, b) => b[1] - b[0] - a[1] + a[0])
      return { ms, stood: gaps[0]?.map(one => Math.round(one - at)), took: glass.filter(one => one.length === 2 && one[0] > at && one[0] < until).map(([when, what]) => [what, Math.round(when - at)]) }
    })
    report.player = (await tv.run('player')).filter(([when]) => wasAway.length && when > wasAway[0][0] - 200).map(([when, ...more]) => { const k = wasAway.findLastIndex(([at]) => when > at - 200); return [k, Math.round(when - wasAway[k][0]), ...more] })
    const ends = lines.length, ending = performance.now()
    const ended = await command({ type: 'end-games' })
    if (ended.status !== 200) throw new Error(`It didn't end: ${ended.bytes}`)
    await until(() => lines.slice(ends).some(([, line]) => /gamesShow:lantern:end/.test(line)), 'the end of the stage', 15_000)
    report.goneMs = Math.round(performance.now() - ending)
    report.said = lines.map(([, line]) => line).filter(line => line.startsWith('gamesShow'))
    if (out) writeFileSync(join(out, `${count === 2 ? 'two' : 'one'}-${height}${isFilm ? '-film' : ''}.json`), JSON.stringify(report, null, 2))
    return report
  } finally {
    for (const run of after.reverse()) await run()
  }
}

// What the page shows, as Chrome would put it on a screen, until the function it gives is called. --cut makes the .mp4.
async function watchPage(browser, page, path) {
  const times = [], file = createWriteStream(`${path}.mjpeg`)
  browser.on(({ method, params }) => {
    if (method !== 'Page.screencastFrame') return
    void page.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    times.push(params.metadata.timestamp * 1000)
    file.write(Buffer.from(params.data, 'base64'))
  })
  await page.send('Page.startScreencast', { format: 'jpeg', quality: 85 })
  return async () => {
    await page.send('Page.stopScreencast')
    file.end()
    await once(file, 'finish')
    console.log(`${times.length} pictures of the page in ${Math.round((times.at(-1) - times[0]) / 1000)} s`)
    writeFileSync(`${path}.json`, JSON.stringify(times))
  }
}

// The film of what --film left in the folder.
async function cut(out) {
  const path = join(out, 'tv-page')
  if (existsSync(`${path}.mjpeg`)) {
    const times = JSON.parse(readFileSync(`${path}.json`))
    await even(`${path}.mjpeg`, times, [1280, 720], times[0], times.at(-1), `${path}-even.mp4`, 'mjpeg')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${path}-even.mp4`, '-an', '-c:v', 'libsvtav1', '-preset', '8', '-b:v', '1100k', '-g', '300', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', `${path}.mp4`], { stdio: 'ignore' })
    for (const end of ['.mjpeg', '.json', '-even.mp4']) rmSync(path + end)
  }
  if (!existsSync(join(out, 'tv.h264'))) return
  const times = name => JSON.parse(readFileSync(join(out, `${name}.json`))), names = ['stage', 'tv'], all = names.map(times)
  const from = Math.max(...all.map(list => list[0])), to = Math.min(...all.map(list => list.at(-1)))
  await Promise.all(names.map((name, i) => even(join(out, `${name}.h264`), all[i], [960, 540], from, to, join(out, `${name}-even.mp4`))))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(out, 'stage-even.mp4'), '-i', join(out, 'tv-even.mp4'), '-filter_complex', 'hstack=inputs=2', '-an',
    '-c:v', 'libsvtav1', '-preset', '8', '-b:v', '1400k', '-g', '300', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'side-by-side.mp4')])
  for (const name of names) for (const file of ['-even.mp4', '.h264', '.json']) rmSync(join(out, name + file))
}

// `node --test` runs this file too, because of its name: without a folder it only says how to use it.
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  if (!has('out') || (has('line') && !LINES[value('line')])) {
    console.log('node games/test-show.mjs --out folder [--two] [--film | --cut] [--watch] [--journey] [--kill 20] [--demo plan] [--for 15] [--height 720] [--profile good] [--pace standard] [--line ' + Object.keys(LINES).join('|') + '] [--away 5] [--holes 6:300,11:1500] [--player brake|hold|wait]')
  } else if (has('cut')) await cut(resolve(value('out')))
  else if (has('demo')) {
    console.log(JSON.stringify(await playDemo({ out: resolve(value('out')), plan: value('demo'), isWatched: has('watch') }), null, 2))
    process.exit()
  } else {
    const seen = await playShow({ out: resolve(value('out')), count: has('two') ? 2 : 1, height: Number(value('height', 1080)), pace: value('pace', 'standard'), level: value('level', null), profile: value('profile', 'good'),
      isFilm: has('film'), isWatched: has('watch'), journey: has('journey'), seconds: Number(value('for', 999)), kill: has('kill') ? Number(value('kill')) : null,
      line: LINES[value('line', has('away') || has('holes') ? 'clean' : null)], away: has('away') ? Number(value('away')) : null, player: value('player', null), holes: value('holes', '').split(',').filter(Boolean).map(one => one.split(':').map(Number)) })
    console.log(JSON.stringify(seen, null, 2))
    process.exit() // The made-up house keeps a few lines open.
  }
}
