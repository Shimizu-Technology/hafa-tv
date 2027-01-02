// The camera's own part without a browser: what happens when it stands still and nobody is near to press anything.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createCamera } from './capture.mjs'

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)) }

// A browser with one camera. `picture()` is the camera's next one.
async function openPhone(t, { chip = 'CPU' } = {}) {
  const tracks = [], asked = [], stops = [], sent = [], started = [], frames = []
  let refuses = null, next = null, worker = null
  const newTrack = () => {
    const track = Object.assign(new EventTarget(), { isLive: true, stop() { track.isLive = false }, getSettings: () => ({ deviceId: 'front-fixture', width: 960, height: 1280 }) })
    tracks.push(track)
    return track
  }
  const stand = {
    navigator: { userAgent: '', maxTouchPoints: 5, wakeLock: { request: async () => ({ release: async () => {} }) }, mediaDevices: {
      enumerateDevices: async () => [],
      async getUserMedia({ video }) {
        if (refuses) throw Object.assign(new Error(), { name: refuses })
        asked.push(video)
        const track = newTrack()
        return { getTracks: () => [track], getVideoTracks: () => [track] }
      },
    } },
    document: { hidden: false },
    fetch: async () => new Response('file', { headers: { 'Hafa-Size': '4' } }),
    Worker: class { constructor() { worker = this; this.isThere = true } postMessage(said) { if (said.start) { started.push(said.start); queueMicrotask(() => this.onmessage({ data: { started: said.start } })) } else if (said.picture) sent.push(said) } terminate() { this.isThere = false } },
    VideoFrame: class { constructor() { frames.push(this) } clone() { return new VideoFrame() } close() { this.isClosed = true } },
    sessionStorage: { getItem: () => chip, setItem() {}, removeItem() {} },
  }
  for (const [name, value] of Object.entries(stand)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]))
  }
  const video = { srcObject: null, play: async () => {}, requestVideoFrameCallback(run) { next = run; return 1 }, cancelVideoFrameCallback() { next = null } }
  const taken = [], camera = createCamera({ video, change() {}, frame() {}, stopped: (why, options) => stops.push([why, options?.again]), rememberChip: true, handsFree: true, previewFirst: true, live: { wanted: () => true, take: (frame, at) => { taken.push(at); frame.close() } } })
  void camera.open('user', true)
  await settle()
  t.after(() => camera.stop())
  return { camera, video, tracks, asked, stops, taken, sent, started, frames, worker: () => worker, refuse(why) { refuses = why },
    picture() { const run = next; next = null; run?.(performance.now(), {}) }, hears: data => worker.onmessage({ data }) }
}

test('a camera that stands still is opened again as it was, without a tap, and the body model stays', async t => {
  const phone = await openPhone(t)
  phone.picture()
  await settle()
  assert.equal(phone.taken.length, 1)
  const [first, model] = [phone.asked[0], phone.worker()]
  const again = phone.camera.refresh()
  void phone.camera.refresh() // Only one at a time.
  assert.equal(phone.tracks[0].isLive, false, 'a phone lends its camera only once')
  phone.hears({ people: [], model: 9 }) // The answer to the picture from before.
  await again
  assert.deepEqual([phone.asked.length, phone.tracks.map(({ isLive }) => isLive)], [2, [false, true]])
  assert.deepEqual(phone.asked[1], { ...first, deviceId: { exact: 'front-fixture' } })
  await new Promise(resolve => setTimeout(resolve, 25)) // The model's next look.
  phone.picture()
  await settle()
  assert.equal(phone.taken.length, 2)
  assert.equal(phone.worker(), model)
  assert.ok(model.isThere)
  assert.deepEqual(phone.stops, [])
  assert.equal(phone.sent.length, 2, 'and it goes on looking')
})

test('when the browser doesn’t give it back, the page says so and waits for a tap', async t => {
  const phone = await openPhone(t)
  phone.picture()
  phone.refuse('NotAllowedError')
  await phone.camera.refresh()
  assert.deepEqual(phone.stops, [['The camera sent no more pictures, so it stopped.', true]])
  assert.equal(phone.camera.current(), null)
  assert.ok(phone.frames.filter(frame => !frame.isClosed).length <= 1, 'only the one that the model has')
  await phone.camera.refresh() // Nothing is on.
  assert.equal(phone.asked.length, 1)
})

test('the picture that waits while the model changes to the other chip is given back', async t => {
  const phone = await openPhone(t, { chip: null })
  for (let n = 0; n < 2; n++) { phone.picture(); await settle() }
  const before = phone.started.length, open = () => phone.frames.filter(frame => !frame.isClosed).length
  assert.ok(open() >= 2, 'one is with the model, and the next one waits')
  phone.hears({ error: 'this chip cannot' })
  await settle()
  assert.equal(phone.started.length, before + 1, 'the other chip')
  assert.equal(open(), 1, 'only the one that the model had')
})
