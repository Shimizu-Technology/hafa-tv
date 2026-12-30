// A stand-in for the body model, for tests of the real camera page: the same file names, with made-up people in them.

import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadCameraAssets, MODEL_FILES } from './camera/assets.mjs'

// Somebody in the middle who jumps every two and a half seconds.
export const DANCER = `
export class PoseLandmarker {
  static async createFromOptions(_, { baseOptions }) {
    if (baseOptions.delegate === 'GPU') throw new Error('no chip here')
    return new PoseLandmarker()
  }
  close() {}
  detectForVideo(picture, at, done) {
    const t = at % 2500
    const up = t >= 1400 && t <= 1800 ? 0.11 * Math.sin((t - 1400) / 400 * Math.PI) : 0
    const p = (x, y, lift = true) => ({ x, y: y - (lift ? up : 0), visibility: 1 })
    const body = Array.from({ length: 33 }, () => p(0.50, 0.27))
    body[11] = p(0.57, 0.37); body[12] = p(0.43, 0.37)
    body[13] = p(0.60, 0.44); body[14] = p(0.40, 0.44)
    body[15] = p(0.58, 0.51); body[16] = p(0.42, 0.51)
    body[23] = p(0.55, 0.57); body[24] = p(0.45, 0.57)
    body[25] = p(0.54, 0.71); body[26] = p(0.46, 0.71)
    body[27] = p(0.53, 0.85); body[28] = p(0.47, 0.85)
    done({ landmarks: [body] })
  }
}`

// Everything the camera page asks for, with `model` as its body model.
export function modelAssets(t, model) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sums = new Map()
  for (const name of MODEL_FILES.keys()) {
    const content = name === 'vision_bundle.mjs' ? model : name.endsWith('.js') ? 'export default () => {}' : 'made up'
    writeFileSync(join(dir, name), content)
    sums.set(name, { sum: createHash('sha256').update(content).digest('hex'), size: Buffer.byteLength(content) })
  }
  return loadCameraAssets(dir, sums)
}
