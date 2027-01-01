// The games service owner can place an empty, private marker for the next daemon opening.
import { randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export const TV_CHECK_MS = 60_000
export const TV_CHECK_BODY_BYTES = 256
export const TV_CHECK_DOWNLOAD_BYTES = 8 * 1024 * 1024
export const TV_CHECK_CSP = "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; media-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

export function takeTvCheck(dir, marker = 'tv-check.once') {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return false
  const file = join(dir, marker)
  try {
    const uid = process.geteuid()
    const folder = lstatSync(dir)
    if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700) return false
    const mark = lstatSync(file)
    if (!mark.isFile() || mark.uid !== uid || mark.size !== 0 || (mark.mode & 0o777) !== 0o600) return false
    unlinkSync(file)
    return true
  } catch {
    return false
  }
}

export function loadTvCheckAssets() {
  // These belong to the diagnostic, even when a fixture supplies its own TV page.
  const own = name => readFileSync(new URL('./screen/check/' + name, import.meta.url))
  const js = 'text/javascript; charset=utf-8'
  const files = [
    ['check.css', 'text/css; charset=utf-8'],
    ['check.js', js],
    ['graphics.js', js],
    ['video.js', js],
  ]
  const assets = new Map(files.map(([name, type]) => [
    '/screen/check/' + name, { type, bytes: own(name) },
  ]))
  // Syntax tests live in their own scripts. A parser error can't stop the ES5 controller.
  for (const [name, code] of Object.entries({
    module: 'export const checked = true; window.HafaTvSyntax.module = checked;',
    async: 'async function checked() { return true; } checked().then(function (ok) { window.HafaTvSyntax.async = ok; });',
    fields: 'window.HafaTvSyntax.fields = new (class { checked = true; })().checked;',
  })) {
    assets.set('/screen/check/' + name + '.js', { type: js, bytes: Buffer.from(code) })
  }
  assets.clip = own('pattern.mp4')
  return assets
}

const bit = 1
const mode = (...words) => words
const time = 60_000
const codec = { play: 3, mse: 3, decode: 3, smooth: bit, efficient: bit }
const gl = {
  renderer: mode('hidden', 'other', 'apple', 'intel', 'amd', 'nvidia', 'mali', 'adreno', 'powervr', 'vivante',
    'broadcom', 'videocore', 'swiftshader', 'llvmpipe', 'softpipe', 'software', 'qualcomm', 'arm', 'mesa', 'warp'),
  software: mode('unknown', 'no', 'yes'), texture: 65_536, samples: 256, astc: bit, etc2: bit, s3tc: bit, float: bit, half: bit,
  instance: bit, buffers: 64,
}
const frame = { frames: 12_000, median: time, p95: time }
const scene = { ...frame, drawMedian: time, drawP95: time, gl: 2 }
const effects = { ...scene, aa: mode('msaa', 'edge') }
const schema = new Map(Object.entries({
  engine: {
    family: mode('chromium', 'firefox', 'webkit', 'edge', 'other'), major: 10_000,
    width: 32_768, height: 32_768, dpr100: 6400, cores: 4096, memoryMiB: 1_048_576,
    wasm: bit, simd: bit, isolated: bit, sab: bit, threads: bit,
    modules: bit, async: bit, fields: bit, offscreen: bit, webgpu: bit,
    audio: bit, outputMs: n => n === 'unknown' || (Number.isInteger(n) && n >= 0 && n <= time), gamepad: bit,
  },
  gl1: gl,
  gl2: gl,
  light720: scene,
  game720: scene,
  bloom720: effects,
  light1080: scene,
  game1080: scene,
  bloom1080: effects,
  canvas: frame,
  video: { mse: bit, mediaCapabilities: bit, webcodecs: bit },
  baseline: codec,
  main: codec,
  high: codec,
  hevc: codec,
  vp9: codec,
  av1: codec,
  rtc: { present: bit, baseline: bit, constrained: bit, main: bit, high: bit, constrainedHigh: bit, other: bit },
  loopback: {
    firstMs: time, clock: mode('presented', 'decoded'), codec: mode('h264', 'h265', 'vp8', 'vp9', 'av1', 'other', 'unknown'),
  },
  clip: { firstMs: time, clock: mode('presented', 'decoded'), quality: bit, dropped: 120, total: 120 },
  ping: { count: 20, median: time, p95: time },
  bulk: { bytes: TV_CHECK_DOWNLOAD_BYTES, ms: time },
  end: { ms: time },
}))
const scenes = new Set(['light720', 'game720', 'bloom720', 'light1080', 'game1080', 'bloom1080'])
const failures = new Set(['missing', 'error', 'timeout', 'back'])

// Fixed fields, fixed words, nonnegative bounded integers, one line per named check.
export function createTvCheckReport(report) {
  const seen = new Set()
  return packet => {
    if (!Array.isArray(packet) || typeof packet[0] !== 'string' || !schema.has(packet[0])) return false
    const [kind, status, ...numbers] = packet
    if (seen.has(kind)) return false
    if (scenes.has(kind) && status === 'skipped' && numbers.length === 0) {
      seen.add(kind)
      report(`gamesTvCan:${kind}:skipped`)
      return true
    }
    const fields = scenes.has(kind) && status === 'slow'
      ? [['phase', ['setup', 'draw']], ['ms', time]]
      : Object.entries(schema.get(kind))
    const ok = status === 'ok' || (scenes.has(kind) && status === 'slow') ||
      (kind === 'end' && (status === 'back' || status === 'timeout'))
    if (ok) {
      if (numbers.length !== fields.length || !fields.every(([, limit], i) => {
        const n = numbers[i]
        if (typeof limit === 'function') return limit(n)
        return Array.isArray(limit) ? limit.includes(n) : Number.isInteger(n) && n >= 0 && n <= limit
      })) return false
    } else if (!failures.has(status) || status === 'back' || numbers.length) return false
    seen.add(kind)
    const values = numbers.map((n, i) => ':' + fields[i][0] + '=' + n)
    report(`gamesTvCan:${kind}:${status}${values.join('')}`)
    return true
  }
}

// No repeating or compressible test pattern: measure an actual 8 MiB transfer.
export function tvCheckDownload() {
  return randomBytes(TV_CHECK_DOWNLOAD_BYTES)
}
