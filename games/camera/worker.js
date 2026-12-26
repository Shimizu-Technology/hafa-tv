// The body model, away from the page so the page never waits for it. A picture comes in, joints go out, and the
// picture is closed here. Nothing is asked for anywhere but this server: the rule on this file allows nothing else.

import { PoseLandmarker } from '/camera/model/vision_bundle.mjs'
import ModuleFactory from '/camera/model/vision_wasm_module_internal.js'

const FILES = { wasmLoaderPath: '/camera/model/vision_wasm_module_internal.js', wasmBinaryPath: '/camera/model/vision_wasm_module_internal.wasm' }
let model = null
let marker = null
let lastAt = 0

async function start(delegate) {
  marker?.close()
  marker = null
  model ??= new Uint8Array(await fetch('/camera/model/pose_landmarker_lite.task').then(answer => {
    if (!answer.ok) throw new Error(`the model: ${answer.status}`)
    return answer.arrayBuffer()
  }))
  self.ModuleFactory = ModuleFactory // The library uses it up, and the second chip needs it again.
  marker = await PoseLandmarker.createFromOptions(FILES, {
    baseOptions: { modelAssetBuffer: model.slice(), delegate },
    canvas: new OffscreenCanvas(1, 1),
    runningMode: 'VIDEO',
    numPoses: 1,
  })
}

function look({ picture, at }) {
  const width = picture.width / picture.height
  const began = performance.now()
  let joints = null
  try {
    lastAt = Math.max(lastAt + 1, Math.round(at)) // The model wants times that go up.
    marker.detectForVideo(picture, lastAt, ({ landmarks: [body] }) => {
      if (body) joints = body.map(({ x, y, visibility }) => [x * width, y, visibility])
    })
  } finally {
    picture.close()
  }
  return { joints, width, model: performance.now() - began }
}

onmessage = async ({ data }) => {
  try {
    if (data.start) {
      await start(data.start)
      postMessage({ started: data.start })
    } else if (!marker) data.picture.close()
    else postMessage({ at: data.at, ...look(data) })
  } catch (error) {
    postMessage({ error: String(error?.message ?? error).slice(0, 120) })
  }
}
