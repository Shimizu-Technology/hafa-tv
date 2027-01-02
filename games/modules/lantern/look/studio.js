// The studio: looks at Pip and the pier with pretend data. Nothing here is loaded by the game.
import { Color, DirectionalLight, Mesh, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3 } from '../../../painting/three.js'
import { Picture } from '../../../painting/picture.js'
import { Pip } from '../../../painting/pip.js'
import { makeBody } from '../../../painting/pip-body.js'
import { SKY, light, paint } from '../../../painting/light.js'
import { create } from './painter.js'
import * as pretend from './pretend.js'

const stage = document.getElementById('stage')
// A recorded run through the real rules (real.mjs), or the pretend data of the first studio.
let tape = null
window.load = given => { tape = given; PLAY.pace = given.pace; PLAY.courseLength = given.courseLength; return tape.frames.length }
let lag = [0, 0] // How old a gesture is when the camera tells of it.
const intentsBetween = (a, b) => tape?.judged ? (one => { if (!one || !one[1].some(Boolean)) return []; lag = one[1].map(() => one[2]); return one[1] })(tape.codes.find(([at]) => at > a && at <= b)) : tape ? (list => list.length ? [0, 1].slice(0, tape.frames[0][2].length).map(i => list.find(one => one[1] === i)?.[2] ?? 0) : [])(tape.codes.filter(([at]) => at > a && at <= b)) : pretend.intentsBetween(a, b)
const pictureAt = (ms, at, options) => {
  if (!tape) return pretend.pictureAt(ms, at, options)
  const k = Math.min(tape.frames.length - 1, Math.max(0, Math.floor(ms / tape.tick))), to = tape.frames[Math.min(tape.frames.length - 1, k + 1)]
  return { from: tape.frames[k], to, newest: to, mix: Math.max(0, Math.min(1, ms / tape.tick - k)), ms, at, isStill: false }
}
let body = null
const getBody = () => body ??= makeBody()

// One pose of Pip, as of `seconds` into a little piece of acting given by now(t).
const ACTS = {
  run: t => ({ x: 0, deck: 0, hop: 0, speed: 13, tuck: 0, knock: 9e3, mood: 'run' }),
  fast: t => ({ x: 0, deck: 0, hop: 0, speed: 19, tuck: 0, knock: 9e3, mood: 'run' }),
  left: t => ({ x: 1.72 - 1.72 * ease(t / 0.2), deck: 0, hop: 0, speed: 13, tuck: 0, knock: 9e3, mood: 'run' }),
  right: t => ({ x: 1.72 * ease(t / 0.2) - 1.72, deck: 0, hop: 0, speed: 13, tuck: 0, knock: 9e3, mood: 'run' }),
  jump: t => ({ x: 0, deck: 0, hop: t > 0 && t < 0.46 ? 1.2 * Math.sin(Math.PI * t / 0.46) : 0, speed: 13, tuck: 0, knock: 9e3, mood: 'run' }),
  duck: t => ({ x: 0, deck: 0, hop: 0, speed: 13, tuck: t > 0 ? 1 : 0, knock: 9e3, mood: 'run' }),
  flare: t => ({ x: 0, deck: 0, hop: 0, speed: 13, tuck: 0, knock: 9e3, arms: t > 0, bright: t > 0 ? 1.7 : 1, mood: 'run' }),
  hit: t => ({ x: 0, deck: 0, hop: 0, speed: t > 0 ? 8 : 13, tuck: 0, knock: t > 0 ? t * 1000 : 9e3, mood: 'run' }),
  lost: t => ({ x: 0, deck: 0, hop: 0, speed: 0, tuck: 0, knock: 9e3, mood: t > 0 ? 'lost' : 'run', bright: 0.15 }),
  dance: t => ({ x: 0, deck: 0, hop: 0, speed: 0, tuck: 0, knock: 9e3, mood: t > 0 ? 'delivered' : 'run', bright: 1.4 }),
  ready: t => ({ x: 0, deck: 0, hop: 0, speed: 0, tuck: 0, knock: 9e3, mood: 'ready' }),
}
const ease = n => { n = Math.min(1, Math.max(0, n)); return 1 - (1 - n) ** 3 }

let set = null
function photoSet(width, height) {
  if (set) return set
  const canvas = document.createElement('canvas')
  stage.replaceChildren(canvas)
  const picture = new Picture(canvas, { width, height }), scene = new Scene(), camera = new PerspectiveCamera(28, 1, 0.1, 60)
  const sun = new DirectionalLight('#ffffff', 1)
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 2.2; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.018
  Object.assign(sun.shadow.camera, { left: -2.4, right: 2.4, top: 2.6, bottom: -2.4, near: 1, far: 16 })
  const floor = new Mesh(new PlaneGeometry(60, 60).rotateX(-Math.PI / 2), paint({ colors: false, color: '#8f86b8', feet: true, rim: 0, key: 'floor' }))
  floor.receiveShadow = true
  const back = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: light,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 1.0, 1.0 ); }',
    fragmentShader: `varying vec2 vUv; ${SKY} void main(){ gl_FragColor = vec4( mix( skyAt( normalize( vec3( 0.3, 0.02, -1.0 ) ) ), skyAt( normalize( vec3( -0.6, 0.55, -0.7 ) ) ), smoothstep( 0.1, 1.0, vUv.y ) ) * 0.9, 1.0 ); }` }))
  back.renderOrder = -10; back.frustumCulled = false
  scene.add(sun, sun.target, floor, back)
  return set = { canvas, picture, scene, camera, sun }
}

// cells: [{ act, at, from: [turn in degrees, height, distance], look: height, which, face, turned }]
window.pose = async ({ width, height, columns, cells, grey = 0 }) => {
  const { canvas, picture, scene, camera, sun } = photoSet(width, height), gl = picture.renderer
  const rows = Math.ceil(cells.length / (columns ?? 1)), even = [Math.floor(width / (columns ?? 1)), Math.floor(height / rows)]
  gl.setRenderTarget(picture.main); gl.setScissorTest(false); gl.setClearColor(new Color('#2a1f3d'), 1); gl.clear()
  const pips = [new Pip(0, getBody()), new Pip(1, getBody())]
  light.uSunDir.value.set(0.62, 0.56, 0.55).normalize() // In the studio the key light comes over the shoulder.
  cells.forEach((cell, i) => {
    // A cell has its own place [left, top, width, height], or the next one in an even table.
    const [left, top, w, h] = cell.box ?? [(i % columns) * even[0], Math.floor(i / columns) * even[1], ...even], bottom = height - top - h
    const pip = pips[cell.which ?? 0], act = ACTS[cell.act], start = cell.warm ?? 1.2
    pip.reset(); pip.phase = cell.phase ?? 0.1
    for (let t = -start; t < cell.at; t += 1 / 60) pip.update({ ...act(t), face: cell.face, look: cell.look ?? (act(1).mood === 'run' ? Math.PI : 0) }, 1 / 60)
    scene.add(pip.group)
    const turn = (cell.from?.[0] ?? 0) * Math.PI / 180, far = cell.from?.[2] ?? 5.2, tall = cell.from?.[1] ?? 1.5, aim = cell.aim ?? 0.92
    light.uSunDir.value.set(Math.sin(turn + 0.95), 0.72, Math.cos(turn + 0.95)).normalize()
    light.uSunSpot.value.set(Math.sin(turn + 1.9), 0.25, Math.cos(turn + 1.9)).normalize()
    sun.position.copy(light.uSunDir.value).multiplyScalar(7); sun.target.position.set(0, 0.8, 0)
    camera.fov = cell.fov ?? 28
    camera.position.set(pip.group.position.x + Math.sin(turn) * far, tall, Math.cos(turn) * far); camera.aspect = w / h; camera.updateProjectionMatrix()
    camera.lookAt(new Vector3(pip.group.position.x, aim + pip.group.position.y * 0.7, 0)); camera.updateMatrixWorld()
    light.uFeet.value.forEach(one => one.set(0, -99, 0, 0.1))
    pip.feet.forEach((foot, k) => light.uFeet.value[k].set(foot.x, 0, foot.z, 0.17).setW(0.16 + foot.y * 0.3))
    light.uFeet.value[2].set(pip.waist.x, pip.waist.y - 0.5, pip.waist.z, 0.40)
    gl.shadowMap.needsUpdate = true
    picture.main.viewport.set(left, bottom, w, h); picture.main.scissor.set(left, bottom, w, h); picture.main.scissorTest = true
    gl.setRenderTarget(picture.main); gl.render(scene, camera)
    scene.remove(pip.group)
  })
  picture.main.viewport.set(0, 0, width, height); picture.main.scissorTest = false
  picture.last.uniforms.uGrey.value = grey
  picture.finish(null)
  return canvas.toDataURL('image/png').split(',')[1]
}

// --- The pier, drawn by the painter itself from pretend data.
let show = null, showed = 0, rested = false
const PLAY = { step: 'play', stageNumber: 1, courseLength: 907, people: 1, pace: 'standard' }, shown = { play: PLAY }
let asked = {}
// The game's own sound, written down while the pictures are drawn and worked out afterwards as data. Nothing here can be heard.
let notes = [], when = 0
const note = (name, level) => { notes.push([when, name, level || 1]) }
window.song = async (from, to) => {
  await window.HafaLanternAudio.load('/modules/lantern/sound/')
  const rate = 48000, offline = new OfflineAudioContext(2, Math.ceil((to - from) * rate / 1000), rate), play = window.HafaLanternAudio.synth(offline, offline.destination)
  for (const [at, name, level] of notes) if (at >= from && at < to) play(name, (at - from) / 1000, level)
  const made = await offline.startRendering(), sides = [0, 1].map(i => made.getChannelData(i)), all = new Float32Array(sides[0].length * 2)
  for (let i = 0; i < sides[0].length; i++) { all[2 * i] = sides[0][i]; all[2 * i + 1] = sides[1][i] }
  return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.readAsDataURL(new Blob([all.buffer])) })
}
window.open2 = options => {
  asked = { people: options.people ?? 1 }; rested = false
  show?.close(); set = null; stage.replaceChildren()
  const pulse = window.HafaLanternAudio.pulse(note); pulse.reset(); notes = []; when = options.from ?? 0
  show = create(stage, { ...options, sound: note, beat: pulse.tick, resetBeat: pulse.reset }); showed = options.from ?? 0
  shown.play = { ...PLAY, ...options.panel, people: options.people ?? 1 }; show.view({ ...shown.play, step: options.step ?? 'play' })
  if (options.probe) { // "probe":["rail","wall","boom"]: one of each, 30 m ahead, left to right, and a spark in front of each. Can it be told apart from there?
    const things = show.stage.things, own = things.show, { roadAt, laneOf, course } = window.HafaLanternWorld, { grade } = course(PLAY.pace)
    things.show = (list, picks, origin, ...rest) => { const here = -origin.z, x = d => roadAt(d) - roadAt(here), y = d => grade(d) - grade(here); own.call(things, options.probe.map((kind, lane) => ({ kind, lane, id: 1, z: 30, x: x(here + 30) + laneOf(lane), barrelX: x(here + 30) + laneOf(lane), y: y(here + 30), heading: 0, pickup: null })),
      [0, 1, 2].map(lane => ({ kind: 'spark', x: x(here + 24) + laneOf(lane), y: y(here + 24) + 0.5, z: 24 })), origin, ...rest) }
  }
  return show.isReady()
}
const jpeg = (type, quality) => show.stage.canvas.toDataURL(type, quality).split(',')[1]
// Runs on from where it was to `ms`, sixty pictures a second, drawing only the last ones, and gives back the picture.
// `end: [when, delivered]` lets the run stop there, with the lantern delivered or out.
window.until = (ms, options = {}) => { runTo(ms, options); return jpeg(options.type ?? 'image/png', 0.96) }
const runTo = (ms, { clean = false, people = 1, only = null, quiet = 40, end = null, step = null, greet = [] } = {}) => { // `greet`: [[when, seat], ...] while they look for their places.
  if (tape) end = [tape.end, null]
  while (showed < ms - 0.01) {
    const next = Math.min(ms, showed + 1000 / 60)
    if (step) { for (const [when, seat] of greet) if (when > showed && when <= next) show.stage.greet(seat); show.stage.skip = ms - next > quiet; show.draw({ at: next, ms: 0, mix: 0 }); showed = next; continue } // The title, or looking for a place.
    if (end && next >= end[0]) {
      if (showed < end[0]) show.view({ ...shown.play, step: 'rest', result: tape?.result ?? { runners: [{ delivered: end[1], health: 1, score: 1840, distance: 150, streak: 6, sparks: 2, endedAt: end[0] }] } })
      show.stage.skip = ms - next > quiet; when = next
      show.draw({ ...pictureAt(end[0], next, { clean, people }), isStill: true })
      showed = next
      continue
    }
    when = next
    const codes = only ? [] : intentsBetween(showed, next)
    if (codes.length) show.intent(codes, next, lag)
    show.stage.skip = ms - next > quiet
    show.draw(pictureAt(next, next, { clean, people, only }))
    showed = next
  }
}
// The same for a film: Chrome's own encoder takes each picture from the canvas, and a master of many bits goes to the command line, a piece at a time.
let encoder = null, pieces = [], count = 0, trouble = null
window.film = async (from, pictures, options) => {
  if (!encoder) {
    encoder = new VideoEncoder({ output: one => { const data = new Uint8Array(one.byteLength); one.copyTo(data); pieces.push(data) }, error: error => { trouble = error } })
    encoder.configure({ codec: 'avc1.64002a', width: show.stage.canvas.width, height: show.stage.canvas.height, bitrate: 90e6, framerate: 60, avc: { format: 'annexb' }, hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality' })
  }
  for (let i = 0; i < pictures; i++, count++) {
    runTo(from + i * 1000 / 60, options)
    const frame = new VideoFrame(show.stage.canvas, { timestamp: Math.round(count * 1e6 / 60), duration: 16667 })
    encoder.encode(frame, { keyFrame: count % 60 === 0 }); frame.close()
    while (encoder.encodeQueueSize > 8) await new Promise(resolve => encoder.addEventListener('dequeue', resolve, { once: true }))
    if (trouble) throw trouble
  }
  if (options.last) { await encoder.flush(); encoder.close(); encoder = null; count = 0 }
  const list = pieces; pieces = []
  const url = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(new Blob(list)) })
  return url.slice(url.indexOf(',') + 1)
}
// One picture of a timed stretch, over the end of the run as well.
const timed = ms => {
  const over = tape && ms >= tape.end, codes = over ? [] : intentsBetween(ms - 1000 / 60, ms)
  when = ms; if (codes.length) show.intent(codes, ms, lag)
  if (over && !rested) show.view({ ...shown.play, people: asked.people, step: 'rest', result: tape.result })
  rested = over
  show.draw(over ? { ...pictureAt(tape.end, ms, asked), isStill: true } : pictureAt(ms, ms, asked))
}
// How long whole pictures take: one pixel is read back after each, so the graphics chip has finished it.
window.time = (from, to) => {
  const list = [], gl = show.stage.picture.renderer.getContext(), one = new Uint8Array(4)
  show.stage.skip = false
  for (let ms = from; ms < to; ms += 1000 / 60) {
    const began = performance.now()
    timed(ms); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one)
    list.push(performance.now() - began)
  }
  showed = to
  const sorted = [...list].sort((a, b) => a - b), at = share => +sorted[Math.floor((sorted.length - 1) * share)].toFixed(2)
  return { pictures: list.length, median: at(0.5), p95: at(0.95), p99: at(0.99), worst: at(1), slow: list.map((one, i) => [Math.round(from + i * 1000 / 60), +one.toFixed(1)]).sort((a, b) => b[1] - a[1]).slice(0, 4).map(one => one.join(': ')).join(', '), worstAfterFirstSecond: +Math.max(...list.slice(60)).toFixed(2) }
}
// The same without waiting after each: what one picture costs when the chip is kept busy, as at sixty a second it is not.
window.flow = (from, to) => {
  const gl = show.stage.picture.renderer.getContext(), one = new Uint8Array(4), began = performance.now()
  let n = 0
  for (let ms = from; ms < to; ms += 1000 / 60, n++) timed(ms)
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one)
  showed = to
  return +((performance.now() - began) / n).toFixed(2)
}
// The run at real speed on the page's own clock: how evenly the pictures come.
window.live = seconds => new Promise(resolve => {
  const gaps = []
  let began = null, last = 0
  const next = now => {
    began ??= now
    const ms = now - began, codes = intentsBetween(last, ms)
    if (codes.length) show.intent(codes, ms, lag)
    show.draw(pictureAt(ms, ms, asked))
    if (last) gaps.push(ms - last)
    last = ms
    if (ms < seconds * 1000) return requestAnimationFrame(next)
    const sorted = gaps.slice(30).sort((a, b) => a - b)
    resolve({ pictures: gaps.length, perSecond: +(1000 * gaps.length / ms).toFixed(1), medianGap: +sorted[sorted.length >> 1].toFixed(2), worstGap: +sorted[sorted.length - 1].toFixed(1), late: sorted.filter(one => one > 25).length })
  }
  requestAnimationFrame(next)
})
// The heaviest picture of the run, in draw calls and triangles over all passes.
window.most = () => {
  let calls = 0, triangles = 0
  for (let ms = 0; ms < 15000; ms += 250) { show.draw(pictureAt(ms, ms, asked)); const [a, b] = show.metrics().batch; calls = Math.max(calls, a); triangles = Math.max(triangles, b) }
  return { mostCalls: calls, mostTriangles: triangles, scriptMemoryMB: Math.round(performance.memory.usedJSHeapSize / 1e6) }
}
window.show2 = () => show
window.stats = () => show.metrics()
window.ready = true
