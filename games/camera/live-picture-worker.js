// Makes H.264 of the camera's pictures, away from the page and from the body model, so neither of them waits. It keeps nothing.
import { drawPicture } from './rotation.mjs'

const LONG = 1280, SHORT = 960
let encoder = null
let settings = ''
let canvas = null
let isSoft = false // On the processor: for a device whose own encoder doesn't work.
const began = new Map()

function encoded(chunk) {
  const one = began.get(chunk.timestamp)
  for (const old of began.keys()) { if (old <= chunk.timestamp) began.delete(old) }
  if (!one) return
  if (one.isTrial) return postMessage({ ready: Math.round(performance.now() - one.from) })
  const bytes = new ArrayBuffer(chunk.byteLength)
  chunk.copyTo(bytes)
  postMessage({ bytes, at: one.at, isKey: chunk.type === 'key', ms: performance.now() - one.from, size: `${canvas.width} x ${canvas.height}` }, [bytes])
}

function encode(width, height, bitrate, at, isKey, isTrial = false) {
  const wanted = [width, height, bitrate].join(), isNew = !settings.startsWith(`${width},${height},`), timestamp = Math.round(at * 1000)
  if (settings !== wanted) {
    if (isNew) {
      if (encoder && encoder.state !== 'closed') encoder.close()
      encoder = new VideoEncoder({ output: encoded, error: error => postMessage({ error: String(error) }) })
    }
    encoder.configure({ codec: 'avc1.42e020', width, height, bitrate, framerate: 30, latencyMode: 'realtime', avc: { format: 'annexb' }, ...(isSoft ? { hardwareAcceleration: 'prefer-software' } : {}) })
    settings = wanted
  }
  const picture = new VideoFrame(canvas, { timestamp })
  began.set(timestamp, { at, from: performance.now(), isTrial })
  encoder.encode(picture, { keyFrame: isKey || isNew })
  picture.close()
}

function setCanvas(width, height) {
  if (canvas?.width !== width || canvas.height !== height) canvas = new OffscreenCanvas(width, height)
  return canvas.getContext('2d', { alpha: false })
}

onmessage = ({ data: { frame, at, turn, isKey, bitrate, trial, isSoft: soft } }) => {
  try {
    if (trial) {
      isSoft = Boolean(soft)
      // The first picture can take a phone's encoder seconds. Nobody's picture waits for that.
      setCanvas(...trial).fillRect(0, 0, 1, 1)
      return encode(...trial, bitrate, 0, true, true)
    }
    const wide = turn ? frame.displayHeight : frame.displayWidth, high = turn ? frame.displayWidth : frame.displayHeight
    const small = Math.min(1, (wide > high ? LONG : SHORT) / wide, (wide > high ? SHORT : LONG) / high)
    const width = 2 * Math.round(wide * small / 2), height = 2 * Math.round(high * small / 2)
    // A copy, and the camera has its own back at once: it has only a few, and stops when none is left.
    drawPicture(setCanvas(width, height), frame, width, height, turn)
    frame.close()
    encode(width, height, bitrate, at, isKey)
  } catch (error) {
    postMessage({ error: String(error?.message ?? error).slice(0, 120) })
  } finally {
    frame?.close()
  }
}
