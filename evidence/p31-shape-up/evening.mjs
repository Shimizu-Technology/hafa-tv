#!/usr/bin/env node
// A whole round of Shape Up with everything real but the people, the phone, the Wi-Fi and the TV: the server with its signed TV page, the phone's own pages
// with the real body model, the line for the large picture, the rules, the stage that draws and the video. The phone's camera is a made room with made people
// (people.js), who get into each shape that the game asks for. Nothing can be heard, and it all stays on this computer.
//
//   node evidence/p31-shape-up/evening.mjs --out folder [--two] [--for 30] [--film] [--seed 5] [--miss 2,4 (walls somebody gets wrong)] [--level 1 to 12] [--pace easy|standard|fast] [--height 1080] [--hardware (the Mac's own encoder for the phone)] [--mute 9 (then the phone's first encoder gives nothing back any more, and the camera goes on)]
//        [--still 20 | --outline 20 | --gone 20 (so many seconds into the round the camera stands still, somebody taps "Outline only", or the phone is gone)] [--no-stage] [--shots]
//
// It writes numbers.json: how the camera's pictures came, and how old they were on the stage and on the TV's page. With --film also stage.h264 and its times:
// cut.mjs makes a film of them.

import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { loadavg, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { HOST, startTvServer, until } from '../../games/live/tv-server.mjs'
import { MODULES_DIR } from '../../games/modules.mjs'
import { launchStageChrome } from '../../games/stage-chrome.mjs'
import { openBrowser } from '../../games/test-browser.mjs'
import { peopleFile } from './serve.mjs'

const has = name => process.argv.includes(`--${name}`), option = (name, fallback) => (has(name) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback)
const out = resolve(option('out', '/tmp/evening')), count = has('two') ? 2 : 1, seconds = Number(option('for', 999)), height = option('height', '1080'), misses = option('miss', '').split(',').filter(Boolean).map(Number)
mkdirSync(out, { recursive: true })
const lan = Object.values(networkInterfaces()).flat().find(one => one.family === 'IPv4' && !one.internal)
const ARGS = ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-angle=metal', `--host-resolver-rules=MAP ${HOST} ${lan.address}`, '--ignore-certificate-errors']
const after = [], t = { after: run => after.push(run), diagnostic: console.error }
const WRONG = `window.said = []; { const ask = window.fetch; window.fetch = (...given) => ask(...given).then(res => { if (/live|camera/.test(String(given[0]))) said.push(String(given[0]).slice(0, 18) + ' ' + res.status + ' ' + Math.round(performance.now())); return res }) };window.wrong = []; addEventListener('error', ev => wrong.push(String(ev.message))); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)));`

// The files of the made people, for a page whose own rules allow none from elsewhere: every address is written out.
const files = createServer((req, res) => {
  const found = peopleFile(new URL(req.url, 'http://here').pathname)
  if (!found) return res.writeHead(404).end()
  const base = `http://127.0.0.1:${files.address().port}/assets/npm/three/`
  const body = found[0] !== 'text/javascript' ? found[1] : String(found[1]).replace(/(from\s*|import\s*\(?\s*)'three'/g, `$1'${base}build/three.module.js'`).replace(/(from\s*)'three\/addons\//g, `$1'${base}examples/jsm/`)
  res.writeHead(200, { 'Content-Type': found[0], 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=600' }).end(body)
})
await new Promise(done => files.listen(0, '127.0.0.1', done))
after.push(() => { files.closeAllConnections(); files.close() })

// What the camera sees. wall(list) says for everybody: [[ms from now, pose, ms it takes], ...].
const ROOM = `if (location.pathname === '/camera') {
  const home = 'http://127.0.0.1:${files.address().port}'
  const WHO = ${count} === 2 ? [{ name: 'Male_Adult_01', code: 'm002', x: -0.8, z: -3.1, tall: 1.8 }, { name: 'Male_Child_01', code: 'cm001', x: 0.8, z: -2.9, tall: 1.32 }] : [{ name: 'Female_Adult_01', code: 'f001', x: 0, z: -3.0, tall: 1.68 }]
  const canvas = document.createElement('canvas'), plans = WHO.map(() => [[0, 'stand', 1]])
  window.drew = []
  window.wall = lists => lists.forEach((list, i) => { const now = performance.now(), plan = plans[i].filter(([at]) => at <= now).slice(-6); plans[i] = [...plan, ...list.map(([after, ...rest]) => [now + after, ...rest])] })
  const room = (async () => {
    const { createPeople, poseAt } = await import(home + '/people.js')
    const people = await createPeople(canvas, { who: WHO, base: home + '/assets/' })
    let shot = -1
    const draw = () => {
      requestAnimationFrame(draw)
      const now = performance.now(), n = Math.floor(now / (1000 / 30) + 0.25)
      if (n === shot) return
      shot = n
      const began = performance.now()
      WHO.forEach((_, i) => people.pose(i, poseAt(plans[i], now), now))
      people.draw()
      drew.push([now, performance.now() - began])
    }
    draw()
    return canvas.captureStream(30)
  })()
  room.catch(error => wrong.push(String(error.stack)))
  const ask = async () => { window.asked = [...(window.asked || []), performance.now()]; const stream = await room, track = stream.getVideoTracks()[0].clone(); track.getSettings = () => ({ width: 1280, height: 960, frameRate: 30, facingMode: 'user' }); track.getCapabilities = () => ({}); window.camera = track; return new MediaStream([track]) }
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: ask, enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {} } })
}`

// On the stage: each picture of the game with the camera's picture in it, and the film of them.
const STAGE = `${WRONG}
  const clock = () => performance.timeOrigin + performance.now()
  window.drawn = []
  let maker
  Object.defineProperty(window, 'HafaCameraPicture', { get: () => maker, set(made) {
    maker = made
    const { create } = made
    made.create = options => { const one = window.eye = create(options), { show } = one; one.show = () => window.now = show(); return one }
  } })
  let sender
  Object.defineProperty(window, 'HafaShowVideo', { get: () => sender, set(made) {
    sender = made
    const { create } = made
    made.create = options => { const one = create(options), { picture } = one; one.picture = (canvas, at, moment) => { const eye = window.now; if (eye && eye.at !== (window.joints ||= []).at(-1)?.[0]) joints.push([eye.at, eye.wide, eye.people]); drawn.push([clock(), ...moment, eye && eye.at, eye && eye.age, at]); picture(canvas, at, moment); film(canvas) }; return one }
  } })
  let encoder = null, pieces = [], times = [], n = 0, first = 1
  function film(canvas) {
    if (!window.isFilming) return
    if (!encoder) {
      encoder = new VideoEncoder({ output: one => { const data = new Uint8Array(one.byteLength); one.copyTo(data); if (one.timestamp >= first * 16667) pieces.push(data) }, error: error => wrong.push(String(error)) })
      encoder.configure({ codec: 'avc1.64002a', width: canvas.width, height: canvas.height, bitrate: 30e6, framerate: 60, avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', bitrateMode: 'constant' })
    }
    n++; const frame = new VideoFrame(canvas, { timestamp: n * 16667 })
    encoder.encode(frame, { keyFrame: n === first || n % 60 === 1 }); frame.close(); if (n >= first) times.push(clock())
  }
  window.beginReel = () => { pieces = []; times = []; first = n + 1 } // Its encoder has run for a while by then.
  window.endReel = async () => { window.isFilming = false; await encoder.flush(); return times }
  window.reel = async () => {
    const list = pieces.splice(0, 200)
    const url = await new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(new Blob(list)) })
    return list.length ? url.slice(url.indexOf(',') + 1) : null
  }`
const TV = `${WRONG}
  window.glass = []
  let maker, last = ''
  Object.defineProperty(window, 'HafaShowTv', { get: () => maker, set(made) { maker = made; const { open } = made; made.open = (...given) => window.video = open(...given) } })
  const look = () => {
    requestAnimationFrame(look)
    const state = window.video && video.state()
    if (!state || !state.isShown || !state.at || String(state.at) === last) return
    last = String(state.at); glass.push([performance.timeOrigin + performance.now(), ...state.at])
  }
  requestAnimationFrame(look)`

const share = (list, ...parts) => { const sorted = [...list].sort((a, b) => a - b); return parts.map(part => Math.round(10 * (sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)] ?? NaN)) / 10) }
const press = text => `(() => { const button = [...document.querySelectorAll('button')].find(node => !node.disabled && node.innerText.includes(${JSON.stringify(text)})); button?.click(); return Boolean(button) })()`
const GOOD = ['up', 'wide', 'rightUp', 'leftUp', 'leanRight', 'leanLeft', 'strong', 'star', 'slideRight', 'slideLeft', 'discoRight', 'discoLeft'] // As the camera sees somebody who stands before a mirror.

// The game's dice, the same each time. What nobody may guess still comes from elsewhere.
// The phone's first encoder, which takes the camera's pictures and never answers again.
const MUTE = `;{ const Own = Worker; window.Worker = class extends Own {
  postMessage(said, ...more) { if (said.trial) this.isSoft = said.isSoft; if (window.isMute && said.frame && !this.isSoft) return said.frame.close(); return super.postMessage(said, ...more) }
} }`
let seed = Number(option('seed', 5))
const random = () => { seed = (seed + 0x6D2B79F5) | 0; let n = Math.imul(seed ^ (seed >>> 15), 1 | seed); n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n; return ((n ^ (n >>> 14)) >>> 0) / 4294967296 }

try {
  const lines = [], began = performance.now(), log = line => { lines.push(line); console.log(Math.round(performance.now() - began), line) }
  let stage = null
  const launch = async options => {
    const browser = await launchStageChrome(options), { pipe } = browser
    pipe.open = async url => {
      const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank', newWindow: true }), { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true })
      await pipe.send('Page.enable', {}, sessionId)
      await pipe.send('Page.addScriptToEvaluateOnNewDocument', { source: STAGE }, sessionId)
      await pipe.send('Page.navigate', { url }, sessionId)
      stage = async expression => {
        const { result, exceptionDetails } = await pipe.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
        return result.value
      }
    }
    return browser
  }
  const house = await startTvServer({ tv: lan.address, moduleDirs: [MODULES_DIR], config: { ...(has('no-stage') ? {} : { stage: height }), cameraDir: fileURLToPath(new URL('../../games/camera/files', import.meta.url)) }, report: log,
    options: { random, sharedPeer: '192.0.2.1', address: () => ({ address: lan.address, netmask: lan.netmask }), allowedPeer: peer => peer === lan.address, showOptions: { launch } } })
  after.push(() => house.close())
  const { hub, origin, screenOrigin } = house.games
  const [living, pocket] = await Promise.all([openBrowser(t, { gpu: true, args: ARGS }), openBrowser(t, { gpu: true, args: [...ARGS, '--use-fake-ui-for-media-stream', ...(has('hardware') ? [] : ['--disable-accelerated-video-encode'])] })])
  const tv = await living.page({ width: 1280, height: 720, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: TV })
  await tv.send('Page.navigate', { url: screenOrigin + '/' })
  await until(() => house.said.some(({ type }) => type === 'shown'), 'the signed TV page')
  house.matched()
  await until(() => hub.getRoom() && hub.hasScreenStream(), 'the room on the TV')

  const room = () => hub.getRoom()?.getState(), game = () => room()?.game?.state
  const phone = await pocket.page({ width: 844, height: 390, mobile: true, url: 'about:blank' })
  await phone.send('Page.setBypassCSP', { enabled: true })
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `${WRONG}${ROOM}${MUTE}` })
  await phone.send('Page.navigate', { url: `${origin}/#${room().code}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const { tokenHash } = room().players[0], command = more => { const done = hub.dispatch({ tokenHash, stage: room().stageNumber, ...more }); if (!done.ok) throw new Error(JSON.stringify(done)) }
  command({ type: 'set-option', game: 'shapes', key: 'people', value: count === 2 ? 'two' : 'one' })
  command({ type: 'set-option', game: 'shapes', key: 'pace', value: option('pace', 'standard') })
  command({ type: 'set-option', game: 'shapes', key: 'level', value: `level-${option('level', '1')}` }) // After the pace, which takes back a level that nobody has reached there.
  command({ type: 'start-game', game: 'shapes' })
  if (!has('no-stage')) await until(() => stage, 'the stage')
  if (stage) await until(() => lines.some(line => /gamesShow:shapes:(ready|painter|chrome)/.test(line)), 'the first picture of the stage', 60_000)
  if (has('film')) await stage('isFilming = true') // Its encoder holds everything up while it starts.
  await phone.until(press('This phone'), 'the camera button', 20_000)
  await phone.until(`location.pathname === '/camera'`)
  await pause(1_500)
  await phone.run(press('Allow the camera'))

  // The made people look at the TV, and get into what it shows.
  let seen = '', newest = null
  hub.letFarIn(new Proxy({ watching: () => true, picture(_, json) {
    newest = JSON.parse(json)
    if (newest.f[0] !== 2) return
    const [index, , contact, , , lanes] = newest.f[4]
    const key = `${index}:${lanes.map(one => one[0])}:${contact > 0}`
    if (index < 0 || key === seen) return
    const isTurn = seen.startsWith(`${index}:`) // The same wall, and another shape.
    seen = key
    const isWrong = misses.includes(index + 1)
    // A is on the left of the TV, as in a mirror, and so on the right before the camera: the last of the made people.
    void phone.run(`wall(${JSON.stringify(lanes.map(([id], who) => (contact > 0
      ? [[950, isWrong && who === count - 1 ? 'hips' : 'cheer', 420], [1800, 'stand', 420]]
      : [[(isTurn ? 420 : index === 0 ? 1100 : 1350) + who * (isTurn ? 160 : 350), isWrong && who === count - 1 ? ['hips', 'wave'][index % 2] : GOOD[id] ?? 'stand', isTurn ? 480 : 620]])).reverse())})`).catch(() => {})
  } }, { get: (all, name) => all[name] ?? (() => undefined) }))

  const reach = (step, what) => until(() => game()?.step === step, what, 22_000).catch(async error => {
    await phone.shot(join(out, 'phone.png')); await tv.shot(join(out, 'tv.png'))
    throw new Error(`${error.message}. The phone says: ${await phone.run('wrong.join() + document.body.innerText + JSON.stringify([drew.length, drew.slice(-5), performance.now(), document.visibilityState, window.asked, said])')}. ${JSON.stringify(newest)}, ${JSON.stringify(await stage('[eye.stats, eye.isOn(), said, wrong]'))}`)
  })
  const shot = async name => { if (has('shots')) { await tv.shot(join(out, `tv-${name}.png`)); await phone.shot(join(out, `phone-${name}.png`)) } }
  await shot('camera')
  await reach('meet', 'the hello')
  await pause(1_200)
  await shot('meet')
  await reach('play', 'the round')
  if (has('film')) await stage('beginReel()')
  const when = (name, what, run) => (has(name) ? [[Number(option(name, 20)), what, run], ...[1, 2.5, 4, 8].map(more => [Number(option(name, 20)) + more, `${what}, ${more} s later`, () => shot(`${name}-${more}`)])] : [])
  const EVENTS = [[6, 'a look', () => shot('play')],
    // A track that is stopped by its page says nothing: to the camera page it just brings no more pictures, as with an encoder that keeps them.
    ...when('still', 'the camera stands still', () => phone.run('window.camera.stop()')), ...when('mute', 'the encoder gives nothing back', () => phone.run('window.isMute = true')), ...when('outline', '"Outline only"', () => phone.run(press('Outline only'))), ...when('gone', 'the phone is gone', () => phone.send('Page.navigate', { url: 'about:blank' }))].sort(([a], [b]) => a - b)
  const from = performance.now(), load = [loadavg()[0]], walls = []
  while (game()?.step === 'play' && performance.now() - from < seconds * 1000) {
    const last = newest?.f[0] === 2 ? newest.f[4] : null
    const at = (performance.now() - from) / 1000, next = EVENTS[0]
    if (next && at >= next[0]) { EVENTS.shift(); console.log(Math.round(at), next[1]); await next[2]() }
    if (last && last[0] >= 0) walls[last[0]] = last[5].map(one => [one[0], one[2]])
    await pause(100)
  }
  load.push(loadavg()[0])
  if (has('shots') && game()?.step === 'rest') { await pause(2_500); await shot('rest'); await pause(2_000); await shot('rest-later') }
  const keepFilm = async () => {
    const data = []
    writeFileSync(join(out, 'stage.json'), JSON.stringify(await stage('endReel()')))
    for (let piece; (piece = await stage('reel()')) !== null;) data.push(Buffer.from(piece, 'base64'))
    writeFileSync(join(out, 'stage.h264'), Buffer.concat(data))
  }
  if (!stage || has('gone')) {
    await pause(3_000)
    await shot('after')
    if (stage && has('film')) await keepFilm()
    console.log(JSON.stringify({ walls, results: game()?.results, step: game()?.step, log: lines.filter(line => /gamesShow|gamesCamera/.test(line)), wrong: await tv.run('wrong') }, null, 1))
    for (const run of after.reverse()) await run()
    process.exit(0)
  }
  if (has('film')) {
    await pause(1_500)
    await keepFilm()
  }
  writeFileSync(join(out, 'joints.json'), JSON.stringify(await stage('joints')))
  // What the lead will read on a real phone. This computer's own clipboard stays as it is.
  await phone.run(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } }); document.querySelector('#copy').click()`)
  const [drawn, glass, drew, eye] = [await stage('drawn'), await tv.run('glass'), await phone.run('drew'), await stage('eye.stats')]
  const all = drawn.filter(one => one[2] > 0), ages = all.filter(one => one[4] !== null), shots = [...new Set(ages.map(one => one[3]))]
  const gaps = list => list.slice(1).map((n, i) => n - list[i])
  const firsts = ages.filter((one, i) => i === 0 || ages[i - 1][3] !== one[3])
  const given = new Map(all.map(one => [`${one[1]} ${Math.round(one[2] * 100)}`, one]))
  const toGlass = glass.flatMap(([at, round, step]) => { const one = given.get(`${round} ${Math.round(step * 100)}`); return one && one[4] !== null ? [[at - one[0], at - one[0] + one[4]]] : [] })
  const report = {
    people: count, load: load.map(Math.round), walls, results: game()?.results, seconds: Math.round((performance.now() - from) / 1000), score: newest?.f[4]?.slice?.(3, 5),
    stage: { fps: Math.round(1000 * (all.length - 1) / (all.at(-1)[5] - all[0][5])), gapMs: share(gaps(all.map(one => one[5])), 0.5, 0.95, 1), withoutCamera: all.length - ages.length },
    camera: { perSecond: Math.round(10 * 1000 * (shots.length - 1) / (shots.at(-1) - shots[0])) / 10, gapMs: share(gaps(shots), 0.5, 0.95, 1), ageWhenFirstDrawnMs: share(firsts.map(one => one[4]), 0.5, 0.95, 1), exact: eye.exact, mixed: eye.mixed, alone: eye.alone, lost: eye.lost, longest: (list => { let best = [0, 0]; list.forEach((one, i) => { if (i && one[0] - list[i - 1][0] > best[0]) best = [Math.round(one[0] - list[i - 1][0]), Math.round(one[2] / 3) / 10] }); return best })(firsts), decodeMs: share(eye.decode, 0.5, 0.95) },
    tv: { pictures: glass.length, drawnToGlassMs: share(toGlass.map(one => one[0]), 0.5, 0.95), cameraToGlassMs: share(toGlass.map(one => one[1]), 0.5, 0.95) },
    made: { perSecond: Math.round(1000 * (drew.length - 1) / (drew.at(-1)[0] - drew[0][0])), ms: share(drew.map(one => one[1]), 0.5, 0.95) },
    camerasReport: await phone.run('(window.copied ?? "").split("\\n").filter(line => /^(Looks a second|Model|Large|Small)/.test(line))'),
    wrong: { tv: await tv.run('wrong'), stage: await stage('wrong'), phone: await phone.run('wrong') },
  }
  if (has('shots')) { await phone.shot(join(out, 'phone.png')); await tv.shot(join(out, 'tv.png')) }
  console.log(JSON.stringify(report, null, 1).replace(/\n\s{3,}/g, ' '))
  writeFileSync(join(out, 'numbers.json'), JSON.stringify(report, null, 2))
} finally { for (const run of after.reverse()) await run() }
process.exit(0)
