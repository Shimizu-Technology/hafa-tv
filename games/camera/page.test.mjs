// Drive the camera page with the real thumb engine and a small, deterministic TV and browser.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { createSlots } from '../live/world.mjs'
import { SIGN } from './moves.mjs'
import { createCameraInput } from './input.mjs'
import { namedLenses } from './capture.mjs'
import { createPicturePair, createPictures, pictureGap } from './picture.mjs'
import { createLine, createReport, HOME_ONLY, WORDS } from './mirror.mjs'

const read = path => readFileSync(path, 'utf8').replace(/^import .*\n/gm, '').replace(/^export /gm, '')
const source = read(new URL('./house.mjs', import.meta.url)) + read(new URL('./intent.mjs', import.meta.url)) + read(process.env.HAFA_CAMERA_PAGE_BEFORE || new URL('./page.js', import.meta.url))
const cleanPose = ({ sign = SIGN.good, side = 0, jump = false } = {}) => ({
  sign, side, crouch: 0, lean: 0, left: 0, right: 0, jump,
})

function clock() {
  let now = 1_000
  let next = 0
  const timers = new Map()
  function queue(run, ms, interval = 0) {
    timers.set(++next, { run, at: now + ms, interval })
    return next
  }
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  return {
    now: () => now,
    setTimeout: queue,
    clearTimeout: id => timers.delete(id),
    setInterval: (run, ms) => queue(run, ms, ms),
    async advance(ms) {
      const end = now + ms
      await settle()
      for (;;) {
        const next = [...timers].filter(([, item]) => item.at <= end)
          .sort(([, a], [, b]) => a.at - b.at)[0]
        if (!next) break
        const [id, item] = next
        now = item.at
        if (item.interval) item.at += item.interval
        else timers.delete(id)
        item.run()
        await settle()
      }
      now = end
      await settle()
    },
  }
}

class Events {
  listeners = new Map()
  addEventListener(type, handle) {
    const list = this.listeners.get(type) ?? []
    list.push(handle)
    this.listeners.set(type, list)
  }
  emit(type, event = {}) {
    for (const handle of this.listeners.get(type) ?? []) handle(event)
  }
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function cameraPage({ noTv = false, inTrouble = false, step = 'camera', role = 'watch', refuseOff = 0, offReply = null,
  taken = false, deferReadyView = false, hash = '', hereMs = 0, inputStatus = 200, mirrorStatus = 200, mirrorError, kept = {}, sharedBody = null, lensSettings = false, failWide = false,
  camera = null } = {}) { // `camera`: a server with a house camera, as { mine, name, code, waits, seat, allowed, apple }.
  const time = clock()
  const dom = new Map()
  const element = id => {
    if (!dom.has(id)) dom.set(id, Object.assign(new Events(), { hidden: false, disabled: false, textContent: '', dataset: {}, setAttribute() {} }))
    return dom.get(id)
  }
  const doc = Object.assign(new Events(), {
    getElementById: element, querySelector: element, hidden: false,
  })
  const tab = new Events()
  const streams = []
  const requests = []
  const visits = []
  const lenses = []
  const replaced = []
  const small = []
  const said = []
  let loads = 0
  let pairedDrops = 0
  const line = { isOn: false, isOpen: false, sdps: [], joints: [], looks: [], refreshes: 0 } // To the page on the Mac.
  const saved = new Map(Object.entries(kept))
  const tabSaved = new Map()
  const game = sharedBody ? 'bubbles' : 'pier'
  const gamePanel = sharedBody ? { body: { step, role, ...sharedBody } } : { step, role, moves: 'jump' }
  let view = { game, title: sharedBody ? 'Bubble Pop' : 'Pier Run', status: 'playing', stageNumber: 1, panel: gamePanel, you: { id: 'made-up' } }
  const livePanel = () => view.panel.body ?? view.panel
  if (camera?.waits) view = { viewer: 'camera', status: 'waiting' }
  const tracks = []
  let refuses = null // Why the camera doesn't open.
  let heldMedia = null
  const newTrack = () => {
    const track = Object.assign(new Events(), { enabled: true, readyState: 'live', stop() { this.readyState = 'ended' }, clone: newTrack })
    tracks.push(track)
    return track
  }
  let heldSeat = null
  let locks = 0
  const browser = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', vendor: camera?.apple === false ? 'Google Inc.' : 'Apple Computer, Inc.', maxTouchPoints: 5,
    mediaDevices: { async getUserMedia() {
      await heldMedia?.promise
      if (refuses) throw Object.assign(new Error('no'), { name: refuses })
      return { getVideoTracks: () => [newTrack()] }
    } },
    permissions: { query: async () => ({ state: camera?.allowed ? 'granted' : 'prompt' }) },
    wakeLock: { async request() { locks++; return Object.assign(new Events(), { release: async () => { locks-- } }) } },
  }
  let offline = noTv
  let beats = true
  let hereStatus = 0
  let claim = null
  let heldInput = null
  let refuseJump = false
  let refuseSwitch = false
  let inputMs = 0
  let troubled = inTrouble
  let stopped = 0
  let frames = null
  let live = false
  let cameraCallbacks = null
  const devices = []

  class Stream extends Events {
    constructor(path) {
      super()
      this.path = path
      this.id = `seat-${streams.length + 1}`
      streams.push(this)
      time.setTimeout(() => {
        if (offline) { this.onerror?.(); return }
        if (this.closed) return
        this.emit('connection', { data: JSON.stringify({ connection: this.id, version: camera?.version }) })
        if (path === '/api/stream' && camera?.mine) return
        this.emit('state', { data: JSON.stringify(view) })
      }, 0)
    }
    close() { this.closed = true }
  }

  function set(next) {
    view = next
    const stream = streams.findLast(({ path }) => !camera?.mine || path === '/api/camera/stream')
    if (stream && !stream.closed) stream.emit('state', { data: JSON.stringify(next) })
  }
  const stage = (step, role, stageNumber = view.stageNumber + 1) => {
    const next = { ...livePanel(), step, role }
    set({ ...view, stageNumber, panel: sharedBody ? { body: next } : next })
  }
  const answer = (status, data = {}) => ({ ok: status < 400, status, json: async () => data })
  const fetch = (path, options) => {
    if (path !== '/api/input') return fetchResponse(path, options)
    return Promise.race([
      fetchResponse(path, options),
      new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('given up')), { once: true })),
    ])
  }

  const fetchResponse = async (path, options) => {
    if (path.startsWith('/api/mirror?')) {
      const { connection, round, n } = Object.fromEntries(new URL(path, 'https://games.example.test').searchParams)
      small.push({ connection, round: Number(round), n: Number(n), jpeg: options.body, check: options.headers['X-Hafa-Picture-Check'] === '1', at: time.now() })
      return answer(mirrorStatus, { error: mirrorError })
    }
    const body = JSON.parse(options.body)
    requests.push({ path, body, at: time.now(), keepalive: options.keepalive })
    if (offline) throw new Error('offline')
    if (path.startsWith('/api/camera/')) {
      if (!camera || camera.gone) return answer(404)
      const name = path.slice('/api/camera/'.length)
      if (name === 'session') return answer(200, { mine: Boolean(camera.mine), name: camera.name ?? null, ...(camera.mine && { rev: 'house-01', isNew: camera.isNew ?? false, kept: camera.kept ?? true }) })
      if (name === 'add') {
        if (camera.refuse || body.code !== camera.code) return answer(camera.refuse === 'home-only' ? 403 : 404, { error: camera.refuse ?? 'wrong-code' })
        camera.mine = true
        return answer(200, { mine: true, name: body.name, rev: 'house-01', isNew: true, kept: camera.kept ?? true })
      }
      if (name === 'stop' && camera.refuse) return answer(409, { error: camera.refuse })
      if (name === 'stop') { camera.mine = false; return answer(200) }
      if (!camera.mine) return answer(403, { error: 'not-camera' })
      path = `/api/${name}`
    }
    if (path.startsWith('/api/live?')) return answer(mirrorStatus, mirrorStatus < 400 ? { sdp: 'the answer' } : { error: mirrorError })
    if (path === '/api/session' && camera?.mine) await heldSeat?.promise
    if (path === '/api/session' && camera?.mine) return answer(200, camera.seat ? { you: { id: 'p1' } } : {})
    if (path === '/api/session') return troubled ? answer(500, { error: 'try-again' }) : answer(200, view)
    if (path === '/api/here') {
      if (body.doing) said.push(body.doing)
      if (hereMs) await new Promise(resolve => time.setTimeout(resolve, hereMs))
      const status = hereStatus || 200
      hereStatus = 0
      return answer(status)
    }
    if (path === '/api/input') {
      if (inputMs) await new Promise(resolve => time.setTimeout(resolve, inputMs))
      if (heldInput) {
        const waiting = heldInput
        heldInput = null
        return waiting.promise
      }
      if (refuseJump && body.button) {
        refuseJump = false
        return answer(409, { error: 'stale-stage' })
      }
      if (inputStatus === 0) throw new Error('timed out')
      return typeof inputStatus === 'string' ? answer(409, { error: inputStatus }) : answer(inputStatus)
    }
    const on = body.fields.on
    if (claim?.on === on) {
      const waiting = claim
      claim = null
      await waiting.promise
    }
    if (on === 'soon') {
      if (taken || refuseSwitch) return answer(409, { error: 'already' })
      stage(livePanel().step, 'camera', view.stageNumber)
    }
    if (on === 'yes' && livePanel().step === 'camera' && !deferReadyView) stage('meet', 'camera')
    if (on === 'no') {
      if (refuseOff-- > 0) return answer(503)
      if (offReply) {
        if (offReply.droppedUpdate) {
          view = { ...view, stageNumber: view.stageNumber + 1, panel: { ...view.panel, step: 'camera', role: 'watch' } }
        }
        return answer(offReply.status, { error: offReply.error })
      }
      stage('camera', 'watch')
    }
    return answer(200)
  }
  time.setInterval(() => {
    if (beats && !offline) for (const stream of streams) if (!stream.closed) stream.emit('beat')
  }, 1_500)
  const context = {
    ...time, console, AbortSignal, fetch, EventSource: Stream, document: doc,
    performance: time, window: tab, navigator: browser, URL,
    location: { reload: () => { loads++ }, hash, pathname: '/camera', search: '', replace: path => visits.push(path) },
    history: { replaceState: (_state, _title, path) => replaced.push(path) },
    sessionStorage: { getItem: key => tabSaved.get(key), setItem: (key, value) => tabSaved.set(key, value), removeItem: key => tabSaved.delete(key) },
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) },
    createCamera(callbacks) {
      cameraCallbacks = callbacks
      frames = callbacks.frame
      return {
        open(facing, fast, lens) {
          lenses.push(facing)
          if (refuses === 'NotAllowedError') return void callbacks.stopped('This page may not use the camera.', { again: true, permission: true, error: refuses })
          if (refuses) return void callbacks.stopped('The camera could not be opened.', { again: true, permission: false, error: refuses })
          if (failWide && lens.deviceId === 'wide-fixture') {
            callbacks.stopped('The camera could not be opened.')
            return
          }
          const wide = lensSettings === true ? 'wide-fixture' : undefined
          const back = lensSettings ? 'back-fixture' : undefined
          devices.push(lens.deviceId ?? (lens.preferWide && !failWide ? wide : undefined) ?? (facing === 'environment' ? back : undefined))
          live = true
          const track = newTrack()
          element('video').srcObject = { getVideoTracks: () => [track] }
          const lensesList = lensSettings ? { wide, back } : undefined
          const settings = lensSettings ? { deviceId: devices.at(-1), facingMode: facing } : undefined
          const current = { step: 'ready', preview: true, lenses: lensesList, settings }
          callbacks.change(current)
          callbacks.change(current)
        },
        stop() { stopped++; live = false; element('video').srcObject?.getVideoTracks()[0].stop(); element('video').srcObject = null },
        refresh() { line.refreshes++ }, getFiles: () => Promise.resolve(), percent: () => 100, current: () => null,
      }
    },
    createCameraInput: options => createCameraInput({ ...options, setTimer: time.setTimeout, clearTimer: time.clearTimeout }),
    createPicturePair() {
      const pair = createPicturePair()
      return { ...pair, letGo() { pairedDrops++; pair.letGo() } }
    },
    createPictures: options => createPictures({ ...options, setTimer: time.setTimeout, clearTimer: time.clearTimeout }),
    createShrinker: () => ({ take: async () => 'a small picture', letGo() {} }), pictureGap,
    createLivePicture: ({ ask }) => ({
      start() { if (!line.isOn) { line.isOn = true; void ask('the offer').then(sdp => { line.sdps.push(sdp); line.isOpen = line.isOn && Boolean(sdp) }) } },
      stop() { line.isOn = line.isOpen = false }, take() {}, check: () => { const is = line.isStuck; line.isStuck = false; return is }, looked: ms => line.looks.push(ms), begin() { line.round = [1] }, round(off) { const told = line.round && [...line.round, off ?? 0]; line.round = null; return told }, isOpen: () => line.isOpen, isGoing: () => line.isOpen && !line.isMute, stats: { lines: 0 }, words: () => 'Large picture', joints: (...list) => line.joints.push(list),
    }),
    isIPad: () => false, createLine, createReport, HOME_ONLY, WORDS, createOutline: () => ({ draw() {}, clear() {} }),
    createRestGesture: () => () => false, SIGN,
  }
  await runInNewContext(`(async () => { ${source}\n})()`, context)
  await time.advance(0)

  const look = (pose, detail = {}) => {
    const wire = sharedBody ? { body: Array.isArray(pose) ? pose : [pose], peopleMode: sharedBody.people } : { pose }
    if (live) frames({ trying: 'CPU' }, { at: time.now(), width: 1, ...wire, people: 1, reasons: [], model: 15, ...detail }, time.now(), false)
  }
  const start = async () => {
    element('action').emit('click')
    await time.advance(0)
    look(cleanPose())
    await time.advance(0)
  }
  return {
    said, tracks, set, holdSeat() { heldSeat = deferred(); return heldSeat.resolve }, waits: () => set({ viewer: 'camera', status: 'waiting' }), locks: () => locks, loads: () => loads, dom: element,
    kept: () => tracks.filter(({ readyState }) => readyState === 'live'), denied: (why = 'NotAllowedError') => { refuses = why },
    holdMedia() { heldMedia = deferred(); return heldMedia.resolve },
    readyStays: () => set({ ...view, panel: { ...view.panel, camera: true } }), // On, and the TV still says what the game is.
    game: () => set({ viewer: 'camera', status: 'playing', game, title: view.title ?? 'Pier Run', stageNumber: 5, panel: sharedBody ? { body: { step: 'camera', role: null, ...sharedBody } } : { step: 'camera', role: null, moves: 'jump' } }),
    ...time, start, look, requests, small, line, pairedDrops: () => pairedDrops,
    privacy: () => element('privacy').textContent, tap: id => element(id).emit('click'), isHidden: id => element(id).hidden, text: id => element(id).textContent,
    streams, visits, stage, left: () => tabSaved.get('hafa-camera-left'), tab, replaced, lenses, saved, devices,
    title: () => doc.title, playing: () => cameraCallbacks.playing(),
    flip: () => element('back-lens').emit('click'),
    refuseSwitch: (on = true) => { refuseSwitch = on },
    inputStatus: status => { inputStatus = status },
    hide(hidden) { doc.hidden = hidden; doc.emit('visibilitychange') },
    sign: () => element('sign').textContent, hint: () => element('hint').textContent,
    enabled: () => !element('action').disabled, stopped: () => stopped,
    inputs: () => requests.filter(({ path }) => path === '/api/input'),
    offs: () => requests.filter(({ body }) => body.fields?.on === 'no'),
    silent: () => { beats = false },
    offline: () => { offline = true; streams.at(-1).onerror() },
    online: () => { offline = false },
    expireHere: () => { hereStatus = 409 },
    mirror: status => { mirrorStatus = status },
    refuseJump: () => { refuseJump = true },
    trouble: on => { troubled = on },
    answerAfter: ms => { inputMs = ms },
    holdInput() {
      heldInput = deferred()
      const { resolve } = heldInput
      return () => resolve(answer(200))
    },
    press: () => element('action').emit('click'),
    holdClaim(on) {
      claim = { on, ...deferred() }
      return claim.resolve
    },
    results: () => set({ ...view, status: 'results' }),
  }
}

test('showing the page replaces the old stream even when it never reported an error', async () => {
  const page = await cameraPage()
  page.hide(true)
  await page.advance(6_100)
  page.hide(false)
  await page.advance(0)
  assert.equal(page.streams.length, 2)
  assert.ok(page.streams[0].closed)
  assert.ok(page.enabled())
})

test('a quiet stream reconnects while here still answers', async () => {
  const page = await cameraPage()
  page.silent()
  await page.advance(10_100)
  assert.equal(page.streams.length, 2)
  assert.ok(page.streams[0].closed)
})

test('a 409 from here reopens the stream with a new connection', async () => {
  const page = await cameraPage()
  page.expireHere()
  await page.advance(4_100)
  assert.equal(page.streams.length, 2)
  assert.ok(page.enabled())
})

test('a tab that was replaced turns off locally and gives up its retry', async () => {
  const page = await cameraPage()
  await page.start()
  page.streams.at(-1).emit('replaced')
  await page.advance(3_000)
  assert.equal(page.stopped(), 1)
  assert.equal(page.offs().length, 0, 'the new tab owns the seat')
})

test('off retries after a failure and acknowledges an old claim only when heard', async () => {
  const page = await cameraPage({ step: 'meet', role: 'camera', refuseOff: 1 })
  assert.equal(page.offs().length, 1)
  await page.advance(1_100)
  assert.equal(page.offs().length, 2)
  assert.ok(page.offs().every(({ keepalive }) => keepalive))
  assert.ok(page.enabled())
  await page.advance(2_000)
  assert.equal(page.offs().length, 2)
})

test('losing the camera race while hidden does not keep sending off or disable the button', async () => {
  const page = await cameraPage({ taken: true, offReply: { status: 409, error: 'already' } })
  const ack = page.holdClaim('soon')
  await page.start()
  page.hide(true)
  await page.advance(3_100)
  ack()
  page.hide(false)
  await page.advance(12_000)
  assert.equal(page.offs().length, 1)
  assert.ok(page.enabled())
})

test('a fresh view without the camera seat cancels an off retry after reconnect', async () => {
  const page = await cameraPage({ offReply: { status: 409, error: 'already' } })
  await page.start()
  page.offline()
  await page.advance(15_000)
  page.stage('camera', 'watch')
  page.online()
  await page.advance(12_000)
  assert.ok(page.offs().length <= 5)
  assert.ok(page.enabled())
})

test('a permanent camera refusal ends the off job even before another view arrives', async () => {
  const page = await cameraPage({ step: 'meet', role: 'camera', offReply: { status: 409, error: 'already' } })
  await page.advance(12_000)
  assert.equal(page.offs().length, 1)
})

test('already off refreshes a stale camera view so somebody can turn it back on', async () => {
  const page = await cameraPage({
    step: 'meet', role: 'camera', offReply: { status: 409, error: 'already', droppedUpdate: true },
  })
  await page.advance(2_000)
  assert.equal(page.offs().length, 1)
  assert.ok(page.enabled())
})

test('a camera that the TV keeps through a bad moment is let go once the TV answers again, and it isn’t asked every second', async () => {
  const page = await cameraPage({ step: 'meet', role: 'camera', refuseOff: 5 })
  await page.advance(14_000)
  assert.ok(page.offs().length >= 3 && page.offs().length <= 5)
  await page.advance(20_000)
  assert.equal(page.offs().length, 6)
  assert.ok(page.enabled())
})

test('an off that never works comes to an end', async () => {
  const page = await cameraPage({ step: 'meet', role: 'camera', offReply: { status: 503 } })
  await page.advance(600_000)
  assert.equal(page.offs().length, 16)
})

test('the button waits for an off that is still on its way, so it can never hit the next camera', async () => {
  const page = await cameraPage({ taken: true })
  const claimed = page.holdClaim('soon')
  await page.start()
  const settled = page.holdClaim('no')
  page.press()
  await page.advance(0)
  claimed()
  await page.advance(100)
  assert.equal(page.enabled(), false)
  settled()
  await page.advance(100)
  assert.ok(page.enabled())
})

test('the losing camera page closes its stream', async () => {
  const page = await cameraPage({ taken: true })
  await page.start()
  assert.equal(page.sign(), 'Another camera is on')
  assert.ok(page.streams.at(-1).closed)
})

test('once input starts, the ready timer cannot stop it during a later reconnect', async () => {
  const page = await cameraPage({ deferReadyView: true })
  await page.start()
  await page.advance(100)
  page.stage('meet', 'camera')
  page.look(cleanPose())
  await page.advance(4_600)
  page.offline()
  await page.advance(800)
  assert.equal(page.stopped(), 0)
})

for (const on of ['soon', 'yes']) {
  test(`pagehide sends an immediate keepalive off while ${on} is outstanding`, async () => {
    const page = await cameraPage()
    const ack = page.holdClaim(on)
    await page.start()
    assert.equal(page.requests.at(-1).body.fields?.on, on)
    page.tab.emit('pagehide')
    assert.equal(page.offs().length, 1)
    assert.equal(page.offs()[0].keepalive, true)
    ack()
    await page.advance(1_100)
    assert.ok(page.offs().length >= 2)
  })
}

test('No TV and the shutdown count from the stream error, not the last heartbeat', async () => {
  const page = await cameraPage()
  await page.start()
  await page.advance(2_800)
  page.offline()
  await page.advance(1_950)
  assert.notEqual(page.sign(), 'No TV')
  assert.equal(page.stopped(), 0)
  await page.advance(300)
  assert.equal(page.sign(), 'No TV')
  await page.advance(7_550)
  assert.equal(page.stopped(), 0)
  await page.advance(450)
  assert.equal(page.stopped(), 1)
})

test('a jump still goes out with its pose while framing says step back', async () => {
  const page = await cameraPage()
  await page.start()
  await page.advance(40)
  page.look(cleanPose({ sign: SIGN.back, side: 67, jump: true }))
  await page.advance(40)
  const press = page.inputs().find(({ body }) => body.button > 0)
  assert.deepEqual(press?.body.more.slice(0, 2), [SIGN.back, 67])
})

test('the age counts the way to the TV too, but not all of one that stalls', async () => {
  const page = await cameraPage()
  await page.start()
  // There's a new picture every ms, so what's left of the age is the way.
  const ageWhen = async wayMs => {
    page.answerAfter(wayMs)
    for (let ms = 0; ms < 8 * (wayMs + 34); ms++) {
      page.look(cleanPose())
      await page.advance(1)
    }
    return page.inputs().at(-1).body.more[6]
  }
  assert.ok(await ageWhen(0) <= 1)
  const far = await ageWhen(60)
  assert.ok(far >= 28 && far <= 32, `${far} ms`)
  assert.ok(await ageWhen(400) <= 61)
})

test('a page that opened while the TV was out of reach finds it by itself', async () => {
  const page = await cameraPage({ noTv: true })
  assert.equal(page.sign(), 'No TV')
  await page.advance(7_000)
  assert.equal(page.sign(), 'No TV')
  page.online()
  await page.advance(3_100)
  assert.equal(page.sign(), 'Camera setup')
  assert.equal(page.hint(), '')
  assert.ok(page.enabled())
  assert.equal(page.streams.length, 1)
})

test('a server that answers with an error is no reason to give up or to end the game', async () => {
  const early = await cameraPage({ inTrouble: true })
  assert.equal(early.sign(), 'No TV')
  early.trouble(false)
  await early.advance(3_100)
  assert.equal(early.sign(), 'Camera setup')

  const page = await cameraPage()
  await page.start()
  page.trouble(true)
  page.streams.at(-1).onerror()
  await page.advance(4_500)
  assert.deepEqual(page.visits, [])
  assert.equal(page.sign(), 'I see you!')
})

test('a queued jump is dropped with its pose on a brief lost aim', async () => {
  const page = await cameraPage()
  await page.start()
  const release = page.holdInput()
  await page.advance(2_850)
  page.look(cleanPose({ side: 18, jump: true }))
  page.expireHere()
  await page.advance(180)
  release()
  await page.advance(3_100)
  const connectedAgain = page.streams.at(-1).id
  page.look(cleanPose({ side: 83, jump: true }))
  page.look(cleanPose({ side: 9 }))
  await page.advance(220)
  const press = page.inputs().find(({ body }) => body.button > 0 && body.connection === connectedAgain)
  assert.equal(press?.body.more[1], 83)
  assert.ok(press.body.more[6] < 200)
})

test('a refused jump never resends its old pose and a new round counts from zero', async () => {
  const page = await cameraPage()
  await page.start()
  await page.advance(40)
  page.refuseJump()
  page.look(cleanPose({ side: 17, jump: true }))
  await page.advance(5)
  const press = page.inputs().find(({ body }) => body.button > 0)
  assert.equal(press?.body.more[1], 17)
  page.look(cleanPose({ side: 71 }))
  await page.advance(230)
  assert.equal(page.inputs().at(-1).body.more[1], 71)
  assert.equal(page.inputs().filter(({ body }) => body.more[1] === 17).length, 1)
  page.stage('run', 'camera')
  await page.advance(40)
  assert.ok(page.inputs().at(-1).body.round > press.body.round)
  assert.equal(page.inputs().at(-1).body.button, 0)
})

test('game over says where the camera page is going and returns itself', async () => {
  const page = await cameraPage()
  await page.start()
  page.results()
  assert.equal(page.sign(), 'Game over')
  assert.equal(page.hint(), 'Going back to play…')
  await page.advance(3_000)
  assert.deepEqual(page.visits, ['/'])
})


test('the now link starts once and leaves an ordinary camera address', async () => {
  const page = await cameraPage({ hash: '#now' })
  assert.deepEqual(page.replaced, ['/camera'])
  assert.deepEqual(page.lenses, ['user'])
  assert.deepEqual(page.requests.filter(({ path }) => path === '/api/do').map(({ body }) => body.fields.on), ['soon'])
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(page.sign(), 'I see you!')
})

test('changing lenses in a run keeps the round, keeps the seat, and saves the lens', async () => {
  const page = await cameraPage()
  await page.start()
  page.stage('run', 'camera')
  await page.advance(40)
  const round = page.inputs().at(-1).body.round
  page.flip()
  await page.advance(0)
  assert.equal(page.offs().length, 0)
  assert.deepEqual(page.lenses, ['user', 'environment'])
  assert.equal(page.saved.get('hafa-camera-facing'), 'back')
  page.look(cleanPose())
  await page.advance(50)
  assert.equal(page.inputs().at(-1).body.round, round)
  assert.deepEqual(page.requests.filter(({ path }) => path === '/api/do').map(({ body }) => body.fields.on), ['soon', 'yes', 'soon', 'yes'])
})

test('slow round trips are named while the camera is still off', async () => {
  const page = await cameraPage({ hereMs: 240 })
  await page.advance(3_500)
  assert.equal(page.sign(), 'Slow connection')
  assert.equal(page.hint(), 'Turn on Wi-Fi, the one at home.')
  assert.ok(page.enabled())
})

test('two unanswered poses say the connection is slow and a reply clears it', async () => {
  const page = await cameraPage()
  await page.start()
  page.inputStatus(0)
  await page.advance(700)
  assert.equal(page.sign(), 'Slow connection')
  assert.equal(page.stopped(), 0)
  page.inputStatus(200)
  page.look(cleanPose())
  await page.advance(500)
  assert.equal(page.sign(), 'I see you!')
})

test('the report counts what the camera saw and heard without copying identifiers or joints', () => {
  const report = createReport()
  report.picture('environment', 480, 640)
  report.expect(1_000, true)
  report.look(1_000, { pose: { sign: SIGN.good, outline: [22, 27] }, people: 1, reasons: [], model: 14, brightness: 81 }, 'CPU')
  report.look(2_000, { pose: { sign: SIGN.head }, people: 2, reasons: ['Other body'], model: 22, brightness: 38 }, 'CPU')
  report.answer(85, 200)
  report.heard(3_200, true)
  report.answer(400, 0)
  report.answer(140, 429, 'heartbeat')
  report.answer(150, 409, 'pose', 'old-number')
  report.answer(150, 409, 'pose', 'some private text')
  report.pictureRefused('home-only')
  report.endLook(4_000)
  report.expect(4_000, false)
  const text = report.text(5_000, 'iPhone Private-Device-Identifier CriOS', 5)
  assert.match(text, /iPhone \/ Chrome/)
  assert.match(text, /Camera: Back/)
  assert.match(text, /Picture: Upright/)
  assert.match(text, /Looks with 0 \/ 1 \/ 2 bodies: 0% \/ 50% \/ 50%/)
  assert.match(text, /Bodies thrown away: Other body 1/)
  assert.match(text, /I can’t see your head\) 2.0 s/)
  assert.match(text, /Model \(half \/ 95%\): 14 \/ 22 ms/)
  assert.match(text, /Brightness \(half \/ darkest tenth\): 38 \/ 38 of 255/)
  assert.match(text, /Round trips \(half \/ 95%\): 140 \/ 150 ms/)
  assert.match(text, /Given-up requests: 1/)
  assert.match(text, /Refused requests: heartbeat HTTP 429 1, pose old-number 1, pose HTTP 409 1/)
  assert.ok(text.includes('Picture to the TV: home-only. ' + HOME_ONLY))
  assert.match(text, /Seconds without a word: 1.0 s/)
  assert.doesNotMatch(text, /Private-Device-Identifier|22, ?27|some private text/)
})

test('light in front is suggested after three seconds of fresh empty looks', async () => {
  const page = await cameraPage()
  await page.start()
  for (let i = 0; i < 29; i++) {
    page.look(cleanPose({ sign: SIGN.nobody }))
    await page.advance(100)
  }
  assert.equal(page.sign(), 'I can’t see you')
  assert.equal(page.hint(), 'Is the phone looking into the room?')
  page.look(cleanPose({ sign: SIGN.nobody }))
  await page.advance(250)
  assert.equal(page.hint(), 'More light in front of you helps.')
  page.look(cleanPose({ sign: SIGN.dark }))
  assert.equal(page.sign(), 'Too dark')
  assert.equal(page.hint(), 'Turn on a light')
  page.look(cleanPose({ sign: SIGN.nobody }))
  await page.advance(600)
  assert.equal(page.hint(), 'Is the phone looking into the room?')
})

test('three poses can wait, a jump goes at once, and a newer picture wins over one that arrives late', async () => {
  const time = clock()
  const latest = []
  const began = []
  let waiting = 0
  let peak = 0
  let picture = 21
  let top = 0
  let button = 0
  const answers = []
  const camera = createCameraInput({
    now: time.now, aim: () => ({ connection: 'camera', round: 1 }),
    setTimer: time.setTimeout, clearTimer: time.clearTimeout,
    read: jump => [jump ?? picture],
    post(body, { signal, keepalive }) {
      began.push({ ...body, at: time.now(), keepalive })
      peak = Math.max(peak, ++waiting)
      return new Promise(resolve => {
        const finish = (answer) => { waiting--; resolve(answer) }
        const arrival = time.setTimeout(() => {
          if (body.n < top) return finish({ ok: false, status: 409, data: { error: 'old-number' } })
          top = body.n
          button = Math.max(button, body.button)
          latest.push(body.more[0])
          finish({ ok: true, status: 200 })
        }, body.n === 1 ? 880 : body.n <= 3 ? 1_100 : 60)
        signal.addEventListener('abort', () => {
          time.clearTimeout(arrival)
          finish({ ok: false, status: 0 })
        }, { once: true })
      })
    },
    answered: answer => answers.push(answer.status),
  })
  camera.refresh()
  await time.advance(410)
  assert.equal(waiting, 3)
  picture = 41
  camera.fire(83)
  assert.equal(waiting, 4)
  assert.equal(began.at(-1).at, 1_410)
  assert.equal(began.at(-1).keepalive, true)
  assert.deepEqual(began.at(-1).more, [83])
  await time.advance(1_120)
  camera.release()
  assert.equal(peak, 4)
  assert.equal(button, 2)
  assert.ok(answers.includes(409), 'old arrivals are refused')
  assert.ok(answers.includes(0), 'a request still waiting at 900 ms is given up')
  assert.equal(latest[0], 83)
  assert.ok(latest.slice(1).every(sample => sample === 41))
  assert.equal(waiting, 0)
})

test('a steady 860 ms round trip leaves no half-second gap between received pictures', async () => {
  const time = clock()
  const arrivals = []
  let busy = 0
  let peak = 0
  const camera = createCameraInput({
    now: time.now, aim: () => ({ connection: 'camera', round: 1 }),
    setTimer: time.setTimeout, clearTimer: time.clearTimeout,
    read: () => [0], estimate: () => 860, answered() {},
    post() {
      peak = Math.max(peak, ++busy)
      time.setTimeout(() => arrivals.push(time.now()), 430)
      return new Promise(resolve => time.setTimeout(() => {
        busy--
        resolve({ ok: true, status: 200 })
      }, 860))
    },
  })
  camera.refresh()
  await time.advance(5_000)
  camera.release()
  assert.equal(peak, 3)
  assert.ok(arrivals.length > 14)
  assert.ok(arrivals.slice(1).every((at, i) => at - arrivals[i] < 330))
})

test('the report separates empty looks from gaps in the camera and includes the negotiated rate', () => {
  const report = createReport()
  report.capture({ asked: 60, settings: { frameRate: 29.97 }, frames: 62, dropped: 3 })
  const look = (at, people) => report.look(at, {
    pose: { sign: people ? SIGN.good : SIGN.nobody }, people, reasons: [], model: 27, brightness: 92,
  }, 'CPU')
  look(1_000, 0)
  look(1_270, 0)
  look(1_370, 1)
  look(2_000, 1)
  const text = report.text(2_100, 'Android Chrome', 5)
  assert.match(text, /Pictures a second \(asked \/ given\): 60 \/ 30.0/)
  assert.match(text, /Camera frames \/ bitmap drops: 62 \/ 3/)
  assert.match(text, /Raw body counts \(0 \/ 1 \/ 2\): 2 \/ 2 \/ 0/)
  assert.match(text, /Longest without a body: 370 ms/)
  assert.match(text, /Look gaps over 250 \/ 500 ms: 2 \/ 1/)
  assert.match(text, /Brightness \(half \/ darkest tenth\): 92 \/ 92/)
})

test('the longest time without a body is the same whether another look comes after a gap or not', () => {
  const longest = after => {
    const report = createReport()
    const look = (at, people) => report.look(at, { pose: { sign: SIGN.nobody }, people, reasons: [], model: 20, brightness: 90 }, 'CPU')
    look(1_000, 0)
    look(1_100, 0)
    if (after) look(2_000, 1)
    report.endLook(2_000)
    return report.text(2_000, '', 0).match(/Longest without a body: (\d+)/)[1]
  }
  assert.equal(longest(false), '600')
  assert.equal(longest(true), '600')
})

test('the TV gets the small picture from the camera’s seat, and "Outline only" takes it away and is remembered', async () => {
  const page = await cameraPage()
  await page.advance(1_000)
  assert.equal(page.small.length, 0, 'not before the camera is on')
  await page.start()
  await page.advance(1_000)
  assert.ok(page.small.length >= 8 && page.small.length <= 13, `${page.small.length} in a second`)
  assert.ok(page.small.every(({ n, jpeg }, i) => n === i + 1 && Boolean(jpeg) === i > 0), 'asked first, without a picture')
  assert.equal(page.privacy(), 'Your picture goes only to your TV. Nothing is saved.')
  const sent = page.small.length
  page.tap('outline-only')
  await page.advance(1_000)
  assert.equal(page.small.length, sent + 1)
  assert.equal(page.small.at(-1).jpeg, null)
  assert.equal(page.privacy(), 'No picture leaves this device.')
  assert.equal(page.saved.get('hafa-camera-outline-only'), 'yes')
  page.tap('outline-only')
  await page.advance(200)
  assert.ok(page.small.at(-1).jpeg && page.small.at(-1).n > sent + 1)
  page.press()
  const stopped = page.small.length
  await page.advance(1_000)
  assert.equal(page.small.length, stopped, 'none after Stop')
})

test('with "Outline only" from the last time no picture is ever sent, and away from home the page asks once', async () => {
  const quiet = await cameraPage({ kept: { 'hafa-camera-outline-only': 'yes' } })
  await quiet.start()
  await quiet.advance(1_000)
  assert.ok(quiet.small.every(({ jpeg }) => !jpeg))
  const away = await cameraPage({ mirrorStatus: 403, mirrorError: 'home-only' })
  await away.start()
  await away.advance(1_000)
  assert.deepEqual(away.small.map(({ jpeg }) => jpeg), [null], 'and that without a picture')
  assert.equal(away.privacy(), 'Your picture isn’t on the TV because Tailscale is on. Turn it off at home.')
  assert.ok(away.inputs().length > 0, 'outline poses still go to the TV')
  assert.ok(away.isHidden('outline-only'))
})

test('a chosen outline takes precedence over an earlier Tailscale refusal', async () => {
  const page = await cameraPage({ mirrorStatus: 403, mirrorError: 'home-only' })
  await page.start()
  await page.advance(250)
  assert.equal(page.privacy(), HOME_ONLY)
  page.tap('outline-only')
  assert.equal(page.privacy(), 'No picture leaves this device.')
})

test('another picture refusal clears the earlier home-only reason in the report', () => {
  const report = createReport()
  report.pictureRefused('home-only')
  assert.match(report.text(1_000, 'Safari', 1), /Picture to the TV: home-only/)
  report.pictureRefused('unavailable')
  assert.doesNotMatch(report.text(1_000, 'Safari', 1), /home-only|Tailscale/)
})

test('a jump the TV never got does not come out of nowhere later, and one that is only late still counts', async () => {
  for (const [outage, expected] of [[1_500, 0], [300, 2]]) {
    const time = clock()
    let isDown = false
    const buttons = []
    const camera = createCameraInput({
      now: time.now, aim: () => ({ connection: 'camera', round: 1 }), setTimer: time.setTimeout, clearTimer: time.clearTimeout,
      read: jump => [jump ?? 1], answered() {},
      post: (body, { signal }) => new Promise(resolve => {
        if (!isDown) buttons.push(body.button)
        const arrival = isDown ? null : time.setTimeout(() => resolve({ ok: true, status: 200 }), 20)
        signal.addEventListener('abort', () => { time.clearTimeout(arrival); resolve({ ok: false, status: 0 }) }, { once: true })
      }),
    })
    camera.refresh()
    await time.advance(200)
    isDown = true
    camera.fire(83)
    await time.advance(outage)
    isDown = false
    camera.release()
    camera.refresh()
    const { length } = buttons
    await time.advance(200)
    assert.equal(Math.max(...buttons.slice(length)), expected, `${outage} ms`)
    camera.fire(83)
    assert.equal(buttons.at(-1), 4, 'and the next jump is one more, also for a TV that had the first')
    camera.release()
  }
})

test('jumps right after each other all count on a slow line, also with every eighth one lost', async () => {
  for (const [slow, lost, shared] of [[700, 0, false], [700, 8, false], [800, 0, true], [450, 8, true], [60, 8, true]]) {
    const time = clock()
    const slots = createSlots()
    let air = 0
    let jumps = 0
    let sent = 0
    const camera = createCameraInput({
      now: time.now, aim: () => ({ connection: 'camera', round: 1 }), setTimer: time.setTimeout, clearTimer: time.clearTimeout,
      read: jump => [jump ?? 1], answered() {}, shares: () => shared,
      post: (body, { signal }) => new Promise(resolve => {
        const isLost = lost && ++sent % lost === 0
        const back = isLost && sent % (2 * lost) === 0 // Half of them get there, and only the answer is lost.
        const way = slow / 2 * (0.8 + (sent * 7 % 5) / 10)
        if (!isLost || back) time.setTimeout(() => slots.put('p1', 'camera', body, time.now()), way)
        if (!isLost) time.setTimeout(() => resolve({ ok: true, status: 200 }), 2 * way)
        signal.addEventListener('abort', () => resolve({ ok: false, status: 0 }), { once: true })
      }),
    })
    camera.refresh()
    const step = time.setInterval(() => {
      const { p1 } = slots.read([{ id: 'p1' }], time.now())
      if (!p1?.pressed || time.now() < air) return
      air = time.now() + 600
      jumps += 1
    }, 33)
    await time.advance(1_500)
    for (let i = 0; i < 20; i++) {
      camera.fire(83)
      await time.advance(800)
    }
    await time.advance(2_000)
    camera.release()
    time.clearTimeout(step)
    const most = lost ? 2 : 0
    assert.ok(jumps >= 20 - most && jumps <= 20, `${jumps} of 20 at ${slow} ms, one in ${lost} lost`)
  }
})

test('the camera keeps one of the browser’s places free for its picture, and a sudden stall leaves no long hole', async () => {
  const time = clock()
  let shares = false
  let takes = 100
  let waiting = 0
  let peak = 0
  const sent = []
  const camera = createCameraInput({
    now: time.now, aim: () => ({ connection: 'camera', round: 1 }), setTimer: time.setTimeout, clearTimer: time.clearTimeout,
    read: jump => [jump ?? 1], answered() {}, shares: () => shares,
    post: (body, { signal }) => new Promise(resolve => {
      sent.push(time.now())
      peak = Math.max(peak, ++waiting)
      const end = answer => { waiting--; resolve(answer) }
      const arrival = time.setTimeout(() => end({ ok: true, status: 200 }), takes)
      signal.addEventListener('abort', () => { time.clearTimeout(arrival); end({ ok: false, status: 0 }) }, { once: true })
    }),
  })
  camera.refresh()
  await time.advance(1_000)
  camera.fire(83)
  assert.equal(peak, 4)
  shares = true
  await time.advance(500)
  peak = 0
  for (let i = 0; i < 5; i++) {
    camera.fire(83)
    await time.advance(130)
  }
  assert.ok(peak <= 3, `${peak} at a time`)
  takes = 20
  await time.advance(3_000)
  takes = 800
  const from = sent.length - 1
  await time.advance(1_500)
  const gaps = sent.slice(from).map((at, i, all) => (all[i + 1] ?? at) - at)
  assert.ok(Math.max(...gaps) < 500, `${gaps}`)
  camera.release()
})

test('a refused lens switch leaves the working camera and its seat in place', async () => {
  const page = await cameraPage()
  await page.start()
  page.stage('run', 'camera')
  page.refuseSwitch()
  page.flip()
  await page.advance(70)
  assert.equal(page.sign(), 'Couldn’t switch cameras')
  assert.equal(page.stopped(), 0)
  assert.deepEqual(page.lenses, ['user'])
  assert.equal(page.offs().length, 0)
  page.look(cleanPose({ side: 55 }))
  await page.advance(70)
  assert.equal(page.inputs().at(-1).body.more[1], 55)
})


test('after an old-round answer, poses wait for the next round view', async () => {
  const page = await cameraPage()
  await page.start()
  page.inputStatus('old-round')
  await page.advance(100)
  const sent = page.inputs().length
  assert.ok(sent > 1)
  page.look(cleanPose())
  await page.advance(400)
  assert.equal(page.inputs().length, sent)
  page.inputStatus(200)
  page.stage('run', 'camera')
  page.look(cleanPose())
  await page.advance(100)
  assert.ok(page.inputs().length > sent)
  assert.equal(page.inputs().at(-1).body.round, 3)
})


test('shared body games use 69 numbers with a fixed empty B, no button, and the view title', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true } })
  await page.start()
  assert.equal(page.title(), 'Bubble Pop camera')
  assert.equal(page.playing().arms, true)
  let last = page.inputs().at(-1)?.body
  assert.equal(last.more.length, 69)
  assert.deepEqual(last.more.slice(0, 4), [2, 0, 100, SIGN.good])
  assert.deepEqual(last.more.slice(36), [4, 0, 0, 0, 0, 0, 0, ...Array(26).fill(-1)])
  assert.equal(last.button, 0)
  page.stage('play', 'camera')
  page.look({ ...cleanPose({ side: 20, jump: true }), outline: Array(26).fill(45) })
  await page.advance(100)
  last = page.inputs().at(-1).body
  assert.deepEqual(last.more.slice(3, 10), [0, 20, 0, 0, 0, 0, 1])
  assert.deepEqual(last.more.slice(10, 36), Array(26).fill(45))
  assert.equal(last.button, 0)
})

test('two shared places count independently, roll over at 100, and retain counts while unseen', async () => {
  const page = await cameraPage({ sharedBody: { people: 2, sit: false } })
  await page.start()
  page.stage('play', 'camera')
  const a = { ...cleanPose({ side: 31, jump: true }), outline: Array(26).fill(61) }
  const b = { ...cleanPose({ side: -22 }), outline: Array(26).fill(28) }
  for (let n = 0; n < 101; n++) page.look([a, n < 2 ? { ...b, jump: true } : b])
  await page.advance(100)
  let { more, button } = page.inputs().at(-1).body
  assert.equal(button, 0)
  assert.equal(more[4], 31)
  assert.equal(more[37], -22)
  assert.deepEqual([more[9], more[42]], [1, 2])
  assert.deepEqual(more.slice(10, 36), a.outline)
  assert.deepEqual(more.slice(43), b.outline)
  page.stage('rest', 'camera')
  page.look([{ ...a, jump: false }, cleanPose({ sign: SIGN.nobody })])
  await page.advance(100)
  more = page.inputs().at(-1).body.more
  assert.deepEqual(more.slice(36), [4, 0, 0, 0, 0, 0, 2, ...Array(26).fill(-1)])
  page.stage('rest', 'watch')
  page.look([a, b])
  const sent = page.inputs().length
  await page.advance(200)
  assert.equal(page.inputs().length, sent)
})

test('Wide uses the explicitly named lens, is saved, and is restored on the next visit', async () => {
  const page = await cameraPage({ lensSettings: true })
  await page.start()
  assert.equal(page.isHidden('wide'), false)
  page.tap('wide')
  await page.advance(0)
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(page.devices.at(-1), 'wide-fixture')
  assert.equal(page.saved.get('hafa-camera-facing'), 'wide')
  const next = await cameraPage({ lensSettings: true, kept: Object.fromEntries(page.saved) })
  await next.start()
  assert.equal(next.devices.at(-1), 'wide-fixture')
  assert.equal(next.saved.get('hafa-camera-facing'), 'wide')
  assert.equal((await cameraPage()).isHidden('wide'), true)
})


test('a remembered Wide survives a fallback and repeated updates from the Back camera', async () => {
  for (const lensSettings of [true, 'back-only']) {
    const page = await cameraPage({ lensSettings, failWide: true, kept: { 'hafa-camera-facing': 'wide' } })
    await page.start()
    assert.equal(page.devices.at(-1), 'back-fixture')
    assert.equal(page.saved.get('hafa-camera-facing'), 'wide')
  }
})

test('a device refusal reports the failed lens switch and reopens the previous lens', async () => {
  const page = await cameraPage({ lensSettings: true, failWide: true })
  await page.start()
  page.tap('wide')
  await page.advance(0)
  assert.equal(page.text('sign'), 'Couldn’t switch cameras')
  assert.deepEqual(page.lenses, ['user', 'environment', 'user'])
  assert.equal(page.saved.get('hafa-camera-facing') ?? 'front', 'front')
})

test('a front ultra-wide camera is never offered as Wide', () => {
  const front = { kind: 'videoinput', deviceId: 'front-wide', label: 'Front Ultra Wide Camera' }
  const back = { kind: 'videoinput', deviceId: 'rear-wide', label: 'Back Ultra Wide Camera' }
  assert.equal(namedLenses([front]).wide, undefined)
  assert.equal(namedLenses([front, back]).wide, 'rear-wide')
})


test('large camera requests start only in play and a stale paired capture never uploads', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true, picture: 'large' } })
  await page.start()
  await page.advance(250)
  assert.equal(page.small.length, 0, 'setup must not even probe for a large upload')
  page.stage('play', 'camera')
  await page.advance(250)
  assert.deepEqual(page.small.map(({ check, jpeg }) => [check, jpeg]), [[true, null]])
  const { pictureId } = page.playing()
  assert.ok(pictureId > 0)
  page.look(cleanPose(), { pictureId, jpeg: 'stale fixture', at: page.now() - 800 })
  await page.advance(0)
  assert.equal(page.small.length, 1, 'the old JPEG was discarded before Fetch')
})

test('a large capture is cancelled by a step change at the same stage and by changing lenses', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true, picture: 'large' } })
  await page.start()
  page.stage('play', 'camera', 2)
  await page.advance(250)
  const before = page.pairedDrops()
  page.stage('rest', 'camera', 2)
  assert.equal(page.pairedDrops(), before + 1)
  page.stage('play', 'camera', 2)
  await page.advance(250)
  const turning = page.pairedDrops()
  page.flip()
  await page.advance(0)
  assert.equal(page.pairedDrops(), turning + 1)
})

// ---- The house's camera

const CODE = 'aB3_dE6-hJ9k'
const HOUSE_CAMERA = { mine: true, name: 'iPhone', waits: true }
const houses = page => page.requests.filter(({ path }) => path.startsWith('/api/camera/'))
const claims = page => page.requests.filter(({ path }) => path === '/api/camera/do').map(({ body }) => body.fields.on)
const last = page => page.said.at(-1)

test('the house\'s camera waits without a game, says it needs one tap, and is ready after it with no picture taken', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  assert.deepEqual([page.sign(), page.text('action'), last(page)], ['Tap once', 'Allow the camera', 'tap'])
  assert.match(page.text('note'), /Website Settings/)
  page.press()
  await page.advance(0)
  assert.deepEqual([page.sign(), last(page), page.isHidden('action'), page.locks()], ['I’m the camera', 'ready', true, 1])
  assert.deepEqual(page.kept().map(({ enabled }) => enabled), [false], 'open, and switched off')
  assert.match(page.privacy(), /stays open.*No picture is taken/)
  assert.deepEqual([page.devices.length, page.small.length, page.inputs().length], [0, 0, 0])
  await page.advance(30 * 60_000)
  assert.deepEqual([page.kept().length, page.sign(), last(page), page.privacy()], [0, 'Tap once', 'tap', 'The camera is off.'], 'not for ever')
})

test('three games in a row: on by itself, off when it ends, and nobody touches the device in between', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  page.press()
  await page.advance(0)
  for (let game = 1; game <= 3; game++) {
    page.game()
    await page.advance(0)
    page.look(cleanPose())
    await page.advance(0)
    assert.deepEqual([page.devices.length, last(page)], [game, 'on'])
    assert.deepEqual(claims(page).slice(-2), ['soon', 'yes'])
    page.waits()
    await page.advance(0)
    assert.deepEqual([page.stopped(), page.sign(), last(page)], [game, 'I’m the camera', 'ready'])
    assert.deepEqual(page.kept().filter(({ enabled }) => enabled).length, 0, 'nothing that takes a picture is left')
    assert.equal(page.visits.length, 0, 'it never leaves this page')
  }
  assert.equal(page.requests.some(({ path }) => path === '/api/do'), false)
})

test('on before the TV has said what the game is, it waits for that and doesn\'t give up', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true }, deferReadyView: true, sharedBody: { people: 1, sit: false } })
  page.game()
  await page.advance(0)
  page.look(cleanPose())
  await page.advance(0)
  page.readyStays()
  for (let i = 0; i < 12; i++) { page.look(cleanPose()); await page.advance(1_000) }
  assert.deepEqual([last(page), claims(page)], ['on', ['soon', 'yes']])
})

test('allowed for good in Safari, nothing stays open and nothing is ever asked', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true } })
  assert.deepEqual([page.sign(), last(page), page.kept().length], ['I’m the camera', 'ready', 0])
  page.game()
  await page.advance(0)
  page.look(cleanPose())
  page.waits()
  await page.advance(0)
  assert.deepEqual([last(page), page.kept().length, page.privacy()], ['ready', 0, 'The camera is off.'])
})

test('a code adds this device once, shows how to set it up, and then never again', async () => {
  const camera = { code: CODE, waits: true }
  const page = await cameraPage({ camera, hash: `#${CODE}&home=${encodeURIComponent('https://family.example.test/x')}` })
  assert.deepEqual(houses(page).find(({ path }) => path.endsWith('/add')).body, { code: CODE, name: 'iPhone' })
  assert.deepEqual([page.replaced, page.sign(), page.isHidden('setup')], [['/camera'], 'I’m the camera', false])
  assert.deepEqual([page.saved.get('hafa-house-camera'), page.dom('pick').href], ['house-01', 'https://family.example.test/games#camera=house-01'])
  page.press()
  await page.advance(0)
  assert.equal(page.isHidden('setup'), true)
})

test('an old code, a wrong place and too many tries: each says what to do, and nothing opens', async () => {
  for (const [camera, sign] of [[{ code: 'another-code' }, 'This code is too old'], [{ code: CODE, refuse: 'home-only' }, 'Turn off Tailscale']]) {
    const page = await cameraPage({ camera, hash: `#${CODE}&home=${encodeURIComponent('https://elsewhere.example.test')}` })
    assert.deepEqual([page.sign(), page.streams.length, page.devices.length, page.saved.has('hafa-camera-home')], [sign, 0, 0, false])
  }
})

test('another device than the house\'s camera only says who it is', async () => {
  const page = await cameraPage({ camera: { mine: false, name: 'iPad' } })
  assert.deepEqual([page.sign(), page.streams.length], ['The iPad is the camera', 0])
})

test('asleep and back: its last word goes out, nothing stays open, and it finds the TV and the game again', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  page.press()
  await page.advance(0)
  page.hide(true)
  await page.advance(0)
  const word = houses(page).filter(({ path }) => path.endsWith('/here')).at(-1)
  assert.deepEqual([word.body.doing, word.keepalive, page.kept().length, page.locks()], ['asleep', true, 0, 0])
  await page.advance(10_000)
  assert.equal(last(page), 'asleep')
  page.game()
  page.hide(false)
  await page.advance(0)
  assert.equal(page.devices.length, 1, 'the game waited for it')
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(last(page), 'on')
})

test('without the TV it goes on looking for it, all night', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true } })
  page.offline()
  await page.advance(60 * 60_000)
  const before = page.requests.length
  await page.advance(60_000)
  assert.ok(page.requests.length - before <= 30, `${page.requests.length - before} questions a minute`)
  assert.equal(page.text('hint'), 'Looking for Hafa TV…')
  page.online()
  await page.advance(6_000)
  assert.deepEqual([last(page), page.sign()], ['ready', 'I’m the camera'])
})

test('stopped by hand it stays off for this game, and turns on in the next', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true } })
  page.game()
  await page.advance(0)
  page.look(cleanPose())
  await page.advance(0)
  page.press()
  await page.advance(5_000)
  assert.deepEqual([page.devices.length, last(page), page.text('action')], [1, 'tap', 'Turn the camera on'])
  page.waits()
  page.game()
  await page.advance(300)
  assert.equal(page.devices.length, 2)
})

test('removed: the picture stops at once and this device is nothing any more', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true }, kept: { 'hafa-house-camera': 'house-01' } })
  page.game()
  await page.advance(0)
  page.look(cleanPose())
  await page.advance(0)
  page.streams.findLast(({ path }) => path === '/api/camera/stream').emit('removed')
  const sent = page.requests.length
  await page.advance(20_000)
  assert.deepEqual([page.stopped(), page.sign(), page.kept().length, page.locks()], [1, 'Not the camera any more', 0, 0])
  assert.deepEqual([page.requests.length, page.saved.has('hafa-house-camera')], [sent, false])
})

test('"Stop being the camera" takes two taps', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true } })
  page.tap('quit')
  await page.advance(4_000)
  page.tap('quit')
  await page.advance(0)
  assert.equal(houses(page).some(({ path }) => path.endsWith('/stop')), false, 'too late for the second one')
  page.tap('quit')
  await page.advance(0)
  assert.equal(page.sign(), 'Not the camera any more')
})

test('a player\'s phone that is the camera too keeps its place in the game', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, seat: true } })
  const seats = () => page.streams.filter(({ path, closed }) => path === '/api/stream' && !closed)
  await page.advance(3_100)
  assert.equal(seats().length, 1)
  assert.deepEqual(page.requests.filter(({ path }) => path === '/api/here').map(({ body }) => body), [{ connection: seats()[0].id }])
  page.hide(true)
  assert.equal(seats().length, 0)
  const alone = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  await alone.advance(3_100)
  assert.equal(alone.streams.some(({ path }) => path === '/api/stream'), false)
})

test('refused, busy or none at all: it stays the camera, says what helps, and everybody hears that a tap alone is not it', async () => {
  for (const [why, sign] of [['NotAllowedError', 'The camera isn’t allowed'], ['NotReadableError', 'The camera didn’t turn on'], ['NotFoundError', 'No camera here']]) {
    const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
    page.denied(why)
    page.press()
    await page.advance(0)
    assert.deepEqual([page.sign(), page.text('action'), last(page), page.privacy()], [sign, 'Try again', 'stuck', 'The camera is off.'])
    assert.deepEqual([page.isHidden('action'), page.isHidden('back'), page.isHidden('quit')], [false, true, false])
    page.denied(null)
    page.press()
    await page.advance(0)
    // On the same page Safari doesn't ask a second time.
    if (why === 'NotAllowedError') assert.deepEqual([page.loads(), last(page)], [1, 'stuck'])
    else assert.deepEqual([page.loads(), last(page), page.sign()], [0, 'ready', 'I’m the camera'])
  }
  // In a game it's the same, and the next one doesn't ask again by itself.
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  page.denied()
  page.game()
  await page.advance(0)
  assert.deepEqual([last(page), page.hint()], ['tap', 'Tap to allow the camera.'])
  page.press()
  await page.advance(0)
  assert.deepEqual([last(page), page.sign(), page.text('action')], ['stuck', 'The camera isn’t allowed', 'Try again'])
  const asked = page.lenses.length
  page.waits()
  page.game()
  await page.advance(5_000)
  assert.equal(page.lenses.length, asked)
})

test('busy or gone as a game begins: everybody hears that too, and the next game tries again', async () => {
  for (const [why, sign] of [['NotReadableError', 'The camera didn’t turn on'], ['NotFoundError', 'No camera here']]) {
    const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true } })
    page.denied(why)
    page.game()
    await page.advance(5_000)
    assert.deepEqual([last(page), page.sign(), page.text('action'), page.lenses.length], ['stuck', sign, 'Try again', 1])
    page.waits()
    page.denied(null)
    page.game()
    await page.advance(300)
    page.look(cleanPose())
    await page.advance(0)
    assert.equal(last(page), 'on')
  }
})

test('a game that ends before the first picture leaves the camera ready for the next one', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  page.press()
  await page.advance(0)
  const answer = page.holdClaim('soon')
  page.game()
  await page.advance(0)
  page.waits()
  answer()
  await page.advance(0)
  assert.deepEqual([page.devices.length, page.kept().length, last(page)], [0, 1, 'ready'])
  page.game()
  await page.advance(300)
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(last(page), 'on')
  // By hand it's really off, also before the first picture.
  const other = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  other.press()
  await other.advance(0)
  other.holdClaim('soon')
  other.game()
  await other.advance(0)
  other.press()
  assert.equal(other.kept().length, 0)
})

test('a player\'s camera was first: this one waits as long as that takes, and is on as soon as it\'s off', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, allowed: true }, sharedBody: { people: 1, sit: false } })
  page.refuseSwitch() // The view is a moment behind.
  page.game()
  await page.advance(2_000)
  assert.equal(last(page), 'ready', 'refused more often than a camera that fails may try')
  const body = { step: 'camera', role: null, people: 1, sit: false }
  page.set({ viewer: 'camera', status: 'playing', game: 'bubbles', title: 'Bubble Pop', stageNumber: 5, panel: { body, cameraId: 'p1' } })
  const asked = claims(page).length
  await page.advance(20_000)
  assert.equal(claims(page).length, asked, 'it knows, and asks nothing')
  page.refuseSwitch(false)
  page.set({ viewer: 'camera', status: 'playing', game: 'bubbles', title: 'Bubble Pop', stageNumber: 5, panel: { body, cameraId: null } })
  await page.advance(300)
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(last(page), 'on')
})

test('allowed in the settings meanwhile, it goes on by itself', async () => {
  const camera = { ...HOUSE_CAMERA }
  const page = await cameraPage({ camera })
  page.denied()
  page.press()
  await page.advance(0)
  page.hide(true)
  camera.allowed = true
  page.hide(false)
  await page.advance(0)
  assert.deepEqual([page.sign(), last(page)], ['I’m the camera', 'ready'])
})

test('new and allowed from the start, in the middle of a game: how to stand it is there first, once', async () => {
  const page = await cameraPage({ camera: { code: CODE, allowed: true }, hash: `#${CODE}` })
  page.game()
  await page.advance(2_000)
  assert.deepEqual([page.isHidden('setup'), page.text('action'), page.lenses.length, last(page)], [false, 'I’m in my place', 0, 'ready'])
  page.press()
  await page.advance(0)
  assert.deepEqual([page.isHidden('setup'), page.lenses.length], [true, 1])
  page.look(cleanPose())
  await page.advance(0)
  page.waits()
  page.game()
  await page.advance(300)
  assert.deepEqual([page.lenses.length, page.isHidden('setup')], [2, true], 'the next one is by itself')
  // Nobody has to tap: it only takes a little longer the first time.
  const other = await cameraPage({ camera: { code: CODE, allowed: true }, hash: `#${CODE}` })
  other.game()
  await other.advance(9_000)
  assert.equal(other.lenses.length, 0)
  await other.advance(1_500)
  assert.equal(other.lenses.length, 1)
  // Read long before the game, there's nothing to wait for. And one that loads again before it was ever on shows it too.
  const early = await cameraPage({ camera: { ...HOUSE_CAMERA, isNew: true, allowed: true } })
  assert.equal(early.isHidden('setup'), false)
  await early.advance(11_000)
  early.game()
  await early.advance(300)
  assert.equal(early.lenses.length, 1)
  // Allowed by a tap, whoever did it has seen them. A page that loads again before the first game needs no more time.
  const remembers = { code: CODE, waits: true, apple: false }
  const first = await cameraPage({ camera: remembers, hash: `#${CODE}` })
  remembers.allowed = true // As soon as it was asked.
  first.press()
  await first.advance(0)
  assert.equal(first.isHidden('setup'), true)
  const kept = Object.fromEntries(first.saved)
  for (const [saved, shown] of [[kept, true], [{ 'hafa-camera-placed': 'house-00' }, false]]) {
    const again = await cameraPage({ camera: { ...HOUSE_CAMERA, isNew: true, allowed: true }, kept: saved })
    assert.equal(again.isHidden('setup'), shown)
    again.game()
    await again.advance(300)
    assert.equal(again.lenses.length, shown ? 1 : 0)
  }
})

test('new, not allowed yet, in the middle of a game: the pictures, and one tap that allows and turns it on', async () => {
  const page = await cameraPage({ camera: { code: CODE }, hash: `#${CODE}` })
  page.game()
  await page.advance(30_000)
  assert.deepEqual([page.isHidden('setup'), page.text('action'), page.lenses.length, last(page)], [false, 'Allow the camera', 0, 'tap'])
  page.press()
  assert.equal(page.lenses.length, 1, 'inside the tap')
  await page.advance(0)
  page.look(cleanPose())
  await page.advance(0)
  assert.equal(last(page), 'on')
})

test('a camera that opens after the page was hidden or lost its place is shut again', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  const opens = page.holdMedia()
  page.press()
  await page.advance(0)
  page.streams.findLast(({ path }) => path === '/api/camera/stream').emit('removed')
  opens()
  await page.advance(0)
  assert.deepEqual([page.tracks.length, page.kept().length, page.sign()], [1, 0, 'Not the camera any more'])
})

test('its seat as a player: a lost line comes back, and one that was closed never does', async () => {
  const seats = page => page.streams.filter(({ path, closed }) => path === '/api/stream' && !closed)
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA, seat: true } })
  await page.advance(100)
  const [first] = seats(page)
  first.onerror()
  assert.equal(seats(page).length, 0)
  await page.advance(3_100)
  assert.equal(seats(page).length, 1, 'the next beat')
  seats(page)[0].emit('replaced')
  await page.advance(10_000)
  assert.equal(seats(page).length, 0, 'it is open in another tab')
  // Removed while its answer was still on the way.
  const other = await cameraPage({ camera: { ...HOUSE_CAMERA, seat: true } })
  const opens = other.holdSeat()
  other.hide(true)
  other.hide(false)
  await other.advance(0)
  other.streams.findLast(({ path }) => path === '/api/camera/stream').emit('removed')
  opens()
  await other.advance(10_000)
  assert.equal(seats(other).length, 0)
})

test('the server goes back to one without the house\'s camera: the page loads that one\'s own', async () => {
  const camera = { ...HOUSE_CAMERA, allowed: true }
  const page = await cameraPage({ camera })
  camera.gone = true
  page.offline()
  page.online()
  await page.advance(1_500)
  assert.ok(page.loads() >= 1)
})

test('what can\'t be saved is said: a camera that a restart forgets, and one that is still it', async () => {
  const page = await cameraPage({ camera: { code: CODE, waits: true, allowed: true, kept: false }, hash: `#${CODE}` })
  assert.match(page.text('note'), /can’t save this/)
  const full = await cameraPage({ camera: { code: CODE, refuse: 'not-saved' }, hash: `#${CODE}` })
  assert.deepEqual([full.sign(), full.privacy()], ['Hafa TV couldn’t save that', ''])
  const stays = await cameraPage({ camera: { ...HOUSE_CAMERA, refuse: 'not-saved', allowed: true } })
  stays.tap('quit')
  stays.tap('quit')
  await stays.advance(0)
  assert.deepEqual([stays.text('quit'), stays.sign()], ['That didn’t work. Try again', 'I’m the camera'])
})

test('whoever goes back to play by hand is not led here again', async () => {
  const page = await cameraPage({ camera: { ...HOUSE_CAMERA } })
  page.tap('back')
  assert.equal(page.left(), 'yes')
})

test('a game that shows people as they are gets the line from the camera, and "Outline only" ends it at once and says so to the Mac', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true, picture: 'live' } })
  await page.advance(1_000)
  assert.equal(page.line.isOn, false, 'not before the camera is on')
  await page.start()
  await page.advance(500)
  assert.deepEqual(page.line.sdps, ['the answer'])
  const small = page.small.length
  await page.advance(1_000)
  assert.equal(page.small.length, small, 'no second picture beside it')
  page.look({ ...cleanPose(), outline: [1, 2] })
  page.look({ ...cleanPose({ sign: SIGN.nobody }), outline: [3, 4] })
  assert.deepEqual(page.line.joints.map(([, , people]) => JSON.stringify(people)), ['[[1,2]]', '[null]'])
  page.tap('outline-only')
  assert.equal(page.line.isOn, false)
  assert.equal(page.privacy(), 'No picture leaves this device.')
  await page.advance(1_000)
  assert.equal(page.line.isOn, false)
  const lines = page.requests.filter(({ path }) => path.startsWith('/api/live?')).map(({ body }) => body)
  assert.deepEqual(JSON.parse(JSON.stringify(lines)), [{ sdp: 'the offer' }, { off: true }])
  page.tap('outline-only')
  await page.advance(500)
  assert.equal(page.line.isOpen, true)
  page.hide(true)
  await page.advance(300)
  assert.equal(page.line.isOn, false, 'nor while the page is hidden')
})

test('a camera that stands still is opened again by the page, and each round ends with its numbers for the log', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true, picture: 'live' } })
  await page.start()
  await page.advance(500)
  const told = () => JSON.parse(JSON.stringify(page.requests.filter(({ path, body }) => path.startsWith('/api/live?') && body.round).map(({ body }) => body.round)))
  page.line.isStuck = true
  await page.advance(600)
  assert.equal(page.line.refreshes, 1)
  page.stage('play', 'camera')
  await page.advance(300)
  assert.deepEqual(told(), [])
  page.stage('rest', 'camera')
  await page.advance(300)
  assert.deepEqual(told(), [[1, 0]])
  page.stage('play', 'camera')
  page.tap('outline-only')
  page.stage('rest', 'camera')
  await page.advance(300)
  assert.deepEqual(told(), [[1, 0], [1, 7]])
})

test('the line is never asked for with "Outline only" from the last time, or in any other game, and only once from far away', async () => {
  const asked = page => page.requests.filter(({ path }) => path.startsWith('/api/live?')).length
  for (const [options, times] of [[{ kept: { 'hafa-camera-outline-only': 'yes' }, sharedBody: { people: 1, sit: true, picture: 'live' } }, 0], [{ sharedBody: { people: 1, sit: true, picture: 'large' } }, 0],
    [{ sharedBody: { people: 1, sit: true, picture: 'live' }, mirrorStatus: 403, mirrorError: 'home-only' }, 1]]) {
    const page = await cameraPage(options)
    await page.start()
    await page.advance(2_000)
    assert.equal(asked(page), times)
    if (times) assert.equal(page.privacy(), HOME_ONLY)
  }
})

test('away from home counts for the connection it was said on: the next one gets its line, and the round still has its numbers', async () => {
  const options = { sharedBody: { people: 1, sit: true, picture: 'live' }, mirrorStatus: 403, mirrorError: 'home-only' }
  const page = await cameraPage(options), sent = () => page.requests.filter(({ path }) => path.startsWith('/api/live?'))
  await page.start()
  await page.advance(1_500)
  assert.equal(sent().length, 1)
  page.stage('play', 'camera')
  page.stage('rest', 'camera')
  await page.advance(300)
  assert.deepEqual(JSON.parse(JSON.stringify(sent().at(-1).body)), { round: [1, 8] })
  page.mirror(200)
  page.expireHere() // And so there's another connection.
  await page.advance(4_500)
  assert.deepEqual(JSON.parse(JSON.stringify(sent().at(-1).body)), { sdp: 'the offer' })
  assert.equal(page.line.isOpen, true)
  assert.notEqual(page.privacy(), HOME_ONLY)
})

test('while the line is open and nothing leaves it, the small picture goes on', async () => {
  const page = await cameraPage({ sharedBody: { people: 1, sit: true, picture: 'live' } })
  await page.start()
  page.line.isMute = true
  await page.advance(1_500)
  const small = page.small.length
  assert.equal(page.line.isOpen, true)
  assert.ok(small > 2, String(small))
  page.line.isMute = false
  await page.advance(200)
  const then = page.small.length
  await page.advance(1_000)
  assert.equal(page.small.length, then)
})
