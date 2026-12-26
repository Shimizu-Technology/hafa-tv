#!/usr/bin/env node
// Fetches the body model once, and keeps only files with the checksums in model.sha256:
//
//   node games/camera/fetch-model.mjs [folder]      games/camera/files when there's no folder
//
// MediaPipe Tasks Vision, exactly 0.10.35, and Pose Landmarker lite, float16, version 1. Both are Apache-2.0.
// Later versions of the library report how it's used to its maker, so this one is not to be updated.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MODEL_FILES, checkModelFile } from './assets.mjs'

const PACKAGE = 'https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.35.tgz'
const PACKAGE_SUM = '84597a25e13d123b5f4cbe768bb72e97a2c28c7a465f0ace287d8cbe5246bff0'
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'
const IN_PACKAGE = {
  'vision_bundle.mjs': 'package/vision_bundle.mjs',
  'vision_wasm_module_internal.js': 'package/wasm/vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm': 'package/wasm/vision_wasm_module_internal.wasm',
}

async function get(address) {
  const answer = await fetch(address)
  if (!answer.ok) throw new Error(`${address}: ${answer.status}`)
  return Buffer.from(await answer.arrayBuffer())
}

const to = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), 'files'))
mkdirSync(to, { recursive: true })
const good = name => {
  try { return existsSync(join(to, name)) && Boolean(checkModelFile(name, readFileSync(join(to, name)))) } catch { return false }
}
if ([...MODEL_FILES.keys()].every(good)) console.log(`All there already: ${to}`)
else {
  const work = mkdtempSync(join(tmpdir(), 'hafa-model-'))
  try {
    const found = { 'pose_landmarker_lite.task': await get(MODEL) }
    const packed = await get(PACKAGE)
    // Before anything looks inside it.
    if (createHash('sha256').update(packed).digest('hex') !== PACKAGE_SUM) throw new Error('The package is not the one it should be')
    writeFileSync(join(work, 'package.tgz'), packed)
    for (const [name, inside] of Object.entries(IN_PACKAGE)) {
      found[name] = execFileSync('tar', ['-xzOf', join(work, 'package.tgz'), inside], { maxBuffer: 64 * 2 ** 20 })
    }
    for (const name of MODEL_FILES.keys()) checkModelFile(name, found[name])
    for (const name of MODEL_FILES.keys()) {
      writeFileSync(join(to, `${name}.new`), found[name], { mode: 0o644 })
      renameSync(join(to, `${name}.new`), join(to, name))
    }
    console.log(`Fetched and checked: ${to}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
