// The body model, away from the page so the page never waits for it. A picture comes in, joints go out, and the
// picture is closed here. Nothing is asked for anywhere but this server: the rule on this file allows nothing else.

import { PoseLandmarker } from '/camera/model/vision_bundle.mjs'
import { createBodyMoves, createMoves } from './moves.mjs'
import { encodeLargePicture } from './picture.mjs'
import { createRotation, drawPicture } from './rotation.mjs'
import ModuleFactory from '/camera/model/vision_wasm_module_internal.js'

const FILES = { wasmLoaderPath: '/camera/model/vision_wasm_module_internal.js', wasmBinaryPath: '/camera/model/vision_wasm_module_internal.wasm' }
let files = null // The model and the library's WebAssembly, from the page. It gets them once, however often a worker starts.
let marker = null
let lastAt = 0
let poses = 1
let activePoses = 1
let slowPair = false
let timings = []
const LOOK_BUDGET_MS = 45 // More than this leaves fewer than 22 looks/s, even before capture and drawing.
let light = null
let dark = false
let lastLight = -Infinity
let moves = null
let movesMode = ''
let shape = null
let rotation = null
let canvas = null
const reasons = []

async function start(delegate) {
  marker?.close()
  marker = null
  activePoses = poses
  slowPair = false
  timings = []
  self.ModuleFactory = options => ModuleFactory({ ...options, wasmBinary: files.wasm }) // The library uses it up, and the second chip needs it again.
  marker = await PoseLandmarker.createFromOptions(FILES, {
    baseOptions: { modelAssetBuffer: files.model.slice(), delegate },
    canvas: new OffscreenCanvas(1, 1),
    runningMode: 'VIDEO',
    numPoses: poses,
  })
}

// The model makes every picture small itself. A large one from a camera that also goes to the TV is made smaller here first, which is quicker.
const SMALL = 640
let small = null
function shrink(frame) {
  const part = Math.min(1, SMALL / Math.max(frame.displayWidth, frame.displayHeight))
  const [width, height] = [frame.displayWidth, frame.displayHeight].map(n => Math.round(n * part))
  if (small?.width !== width || small.height !== height) small = Object.assign(new OffscreenCanvas(width, height), { close() {} })
  small.getContext('2d', { alpha: false }).drawImage(frame, 0, 0, width, height)
  frame.close()
  return small
}

async function look({ picture, at, playing, running }) {
  if (typeof VideoFrame !== 'undefined' && picture instanceof VideoFrame) picture = shrink(picture)
  const raw = picture.width / picture.height
  if (playing && shape !== raw) {
    const saved = playing.rotation
    const orientation = raw >= 1 ? 'wide' : 'tall'
    rotation = createRotation(shape === null && saved?.shape === orientation ? saved.turn : 0)
    shape = raw
  }
  const trial = playing ? rotation.next() : 0
  const width = trial ? 1 / raw : raw
  let began
  let bodies = []
  let brightness = null
  let jpeg = null
  let model
  try {
    const wanted = playing?.people === 2 && !slowPair ? 3 : playing ? 2 : poses
    if (activePoses !== wanted) {
      await marker.setOptions({ numPoses: wanted })
      activePoses = wanted
      timings = []
    }
    began = performance.now()
    if (light && at - lastLight >= 250) {
      lastLight = at
      light.drawImage(picture, 0, 0, 16, 12)
      const { data } = light.getImageData(0, 0, 16, 12)
      let sum = 0
      let lit = 0
      for (let i = 0; i < data.length; i += 4) {
        const value = (2 * data[i] + 7 * data[i + 1] + data[i + 2]) / 10
        sum += value
        if (value > 45) lit++
      }
      // A bright lamp in a black room doesn't light the player. A dark shirt in a lit room is fine.
      brightness = Math.round(sum / 192)
      dark = sum < 24 * 192 && lit < 0.12 * 192
    }
    lastAt = Math.max(lastAt + 1, Math.round(at)) // The model wants times that go up.
    if (trial) {
      if (canvas?.width !== picture.height || canvas.height !== picture.width) canvas = new OffscreenCanvas(picture.height, picture.width)
      drawPicture(canvas.getContext('2d'), picture, canvas.width, canvas.height, trial)
    }
    marker.detectForVideo(trial ? canvas : picture, lastAt, ({ landmarks }) => {
      bodies = landmarks.map(body => body.map(({ x, y, visibility }) => [x * width, y, visibility]))
    })
    if (running && playing?.pictureId) {
      model = performance.now() - began
      jpeg = encodeLargePicture(picture, trial, playing.pictureConstrained)
    }
  } finally {
    picture.close()
  }
  model ??= performance.now() - began
  if (!playing) return { joints: bodies[0] ?? null, width, model }
  const { turn, use } = rotation.see(bodies, at)
  if (running && activePoses === 3) {
    // Skip startup, then take the median of a window so a single slow look cannot change the model.
    timings.push(model)
    if (timings.length === 24) {
      const window = timings.slice(4).sort((a, b) => a - b)
      slowPair = window[10] > LOOK_BUDGET_MS
      timings = []
    }
  }
  const people = bodies.length
  if (!use) bodies = []
  const uprightWidth = turn ? 1 / raw : raw
  reasons.length = 0
  const mode = [playing.arms, playing.people, playing.intent, playing.fine].join(':')
  if (mode !== movesMode) {
    const options = { arms: playing.arms, people: playing.people, preview: playing.intent, fine: playing.fine, rejected: why => reasons.push(why) }
    moves = playing.people ? createBodyMoves(options) : createMoves({ ...options, outline: true })
    movesMode = mode
  }
  const result = moves({ at, width: uprightWidth, bodies, dark, rest: playing.rest, meet: playing.meet })
  return {
    ...(playing.people ? { body: result, peopleMode: playing.people } : { pose: result }),
    people, poses: activePoses, reasons, brightness, width: uprightWidth, turn, aligned: use, model,
    ...(playing.pictureId ? { pictureId: playing.pictureId, jpeg: turn === trial ? await jpeg : null } : {}),
  }
}

onmessage = async ({ data }) => {
  try {
    if (data.files) {
      files = data.files
      poses = data.poses
      if (data.light) light = new OffscreenCanvas(16, 12).getContext('2d', { willReadFrequently: true })
    }
    else if (data.start) {
      await start(data.start)
      postMessage({ started: data.start })
    } else if (!marker) data.picture.close()
    else postMessage({ at: data.at, ...await look(data) })
  } catch (error) {
    postMessage({ error: String(error?.message ?? error).slice(0, 120) })
  }
}
