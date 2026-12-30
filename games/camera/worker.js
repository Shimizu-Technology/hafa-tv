// The body model, away from the page so the page never waits for it. A picture comes in, joints go out, and the
// picture is closed here. Nothing is asked for anywhere but this server: the rule on this file allows nothing else.

import { PoseLandmarker } from '/camera/model/vision_bundle.mjs'
import { createMoves } from './moves.mjs'
import { createRotation, drawPicture } from './rotation.mjs'
import ModuleFactory from '/camera/model/vision_wasm_module_internal.js'

const FILES = { wasmLoaderPath: '/camera/model/vision_wasm_module_internal.js', wasmBinaryPath: '/camera/model/vision_wasm_module_internal.wasm' }
let files = null // The model and the library's WebAssembly, from the page. It gets them once, however often a worker starts.
let marker = null
let lastAt = 0
let poses = 1
let light = null
let dark = false
let lastLight = -Infinity
let moves = null
let shape = null
let rotation = null
let canvas = null
const reasons = []

async function start(delegate) {
  marker?.close()
  marker = null
  self.ModuleFactory = options => ModuleFactory({ ...options, wasmBinary: files.wasm }) // The library uses it up, and the second chip needs it again.
  marker = await PoseLandmarker.createFromOptions(FILES, {
    baseOptions: { modelAssetBuffer: files.model.slice(), delegate },
    canvas: new OffscreenCanvas(1, 1),
    runningMode: 'VIDEO',
    numPoses: poses,
  })
}

function look({ picture, at, playing }) {
  const raw = picture.width / picture.height
  const wideFrame = raw >= 1
  if (playing && shape !== wideFrame) {
    shape = wideFrame
    rotation = createRotation()
  }
  const trial = playing ? rotation.next() : 0
  const width = trial ? 1 / raw : raw
  const began = performance.now()
  let bodies = []
  let brightness = null
  try {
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
  } finally {
    picture.close()
  }
  const model = performance.now() - began
  if (!playing) return { joints: bodies[0] ?? null, width, model }
  const { turn, use } = rotation.see(bodies)
  if (!use) bodies = []
  const uprightWidth = turn ? 1 / raw : raw
  reasons.length = 0
  moves ??= createMoves({ arms: playing.arms, outline: true, rejected: why => reasons.push(why) })
  const pose = moves({ at, width: uprightWidth, bodies, dark, rest: playing.rest, meet: playing.meet })
  return { pose, people: bodies.length, reasons, brightness, width: uprightWidth, turn, model }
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
    else postMessage({ at: data.at, ...look(data) })
  } catch (error) {
    postMessage({ error: String(error?.message ?? error).slice(0, 120) })
  }
}
