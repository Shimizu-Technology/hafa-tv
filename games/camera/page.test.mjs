// Drive the camera page with the real thumb engine and a small, deterministic TV and browser.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { SIGN } from './moves.mjs'

const engine = readFileSync(new URL('../live/phone.js', import.meta.url), 'utf8')
const source = readFileSync(process.env.HAFA_CAMERA_PAGE_BEFORE || new URL('./page.js', import.meta.url), 'utf8')
  .replace(/^import .*\n/gm, '')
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
  taken = false, deferReadyView = false } = {}) {
  const time = clock()
  const dom = new Map()
  const element = id => {
    if (!dom.has(id)) dom.set(id, Object.assign(new Events(), { hidden: false, disabled: false, textContent: '', dataset: {} }))
    return dom.get(id)
  }
  const doc = Object.assign(new Events(), {
    getElementById: element, querySelector: element, hidden: false,
  })
  const tab = new Events()
  const streams = []
  const requests = []
  const visits = []
  let view = { game: 'pier', status: 'playing', stageNumber: 1, panel: { step, role, moves: 'jump' }, you: { id: 'made-up' } }
  let offline = noTv
  let beats = true
  let hereStatus = 0
  let claim = null
  let heldInput = null
  let refuseJump = false
  let inputMs = 0
  let troubled = inTrouble
  let stopped = 0
  let frames = null
  let live = false

  class Stream extends Events {
    constructor() {
      super()
      this.id = `seat-${streams.length + 1}`
      streams.push(this)
      time.setTimeout(() => {
        if (offline) { this.onerror?.(); return }
        if (this.closed) return
        this.emit('connection', { data: JSON.stringify({ connection: this.id }) })
        this.emit('state', { data: JSON.stringify(view) })
      }, 0)
    }
    close() { this.closed = true }
  }

  function set(next) {
    view = next
    if (streams.at(-1) && !streams.at(-1).closed) streams.at(-1).emit('state', { data: JSON.stringify(next) })
  }
  const stage = (step, role, stageNumber = view.stageNumber + 1) => set({ ...view, stageNumber, panel: { ...view.panel, step, role } })
  const answer = (status, data = {}) => ({ ok: status < 400, status, json: async () => data })
  const fetch = async (path, options) => {
    const body = JSON.parse(options.body)
    requests.push({ path, body, at: time.now(), keepalive: options.keepalive })
    if (offline) throw new Error('offline')
    if (path === '/api/session') return troubled ? answer(500, { error: 'try-again' }) : answer(200, view)
    if (path === '/api/here') {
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
      return answer(200)
    }
    const on = body.fields.on
    if (claim?.on === on) {
      const waiting = claim
      claim = null
      await waiting.promise
    }
    if (on === 'soon') {
      if (taken) return answer(409, { error: 'already' })
      stage('camera', 'camera', view.stageNumber)
    }
    if (on === 'yes' && !deferReadyView) stage('meet', 'camera')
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
    const stream = streams.at(-1)
    if (beats && !offline && stream && !stream.closed) stream.emit('beat')
  }, 1_500)
  const context = {
    ...time, console, AbortSignal, fetch, EventSource: Stream, document: doc,
    performance: time, window: tab, location: { replace: path => visits.push(path) },
    createCamera(callbacks) {
      frames = callbacks.frame
      return {
        open() { live = true; callbacks.change({ step: 'ready', media: {} }) },
        stop() { stopped++; live = false },
        getFiles: () => Promise.resolve(), percent: () => 100,
      }
    },
    isIPad: () => false, createMoves: () => data => cleanPose(data.bodies[0]),
    createRestGesture: () => () => false, SIGN,
  }
  runInNewContext(engine, context)
  await runInNewContext(`(async () => { ${source}\n})()`, context)
  await time.advance(0)

  const look = pose => {
    if (live) frames(null, { at: time.now(), width: 1, bodies: [pose], dark: false }, time.now(), false)
  }
  const start = async () => {
    element('action').emit('click')
    await time.advance(0)
    look(cleanPose())
    await time.advance(0)
  }
  return {
    ...time, start, look, requests, streams, visits, stage, tab,
    hide(hidden) { doc.hidden = hidden; doc.emit('visibilitychange') },
    sign: () => element('sign').textContent, hint: () => element('hint').textContent,
    enabled: () => !element('action').disabled, stopped: () => stopped,
    inputs: () => requests.filter(({ path }) => path === '/api/input'),
    offs: () => requests.filter(({ body }) => body.fields?.on === 'no'),
    silent: () => { beats = false },
    offline: () => { offline = true; streams.at(-1).onerror() },
    online: () => { offline = false },
    expireHere: () => { hereStatus = 409 },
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
    for (let ms = 0; ms < 40 * (wayMs + 34); ms++) {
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
  assert.equal(page.sign(), 'Camera on')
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

test('a refused press drops its old pose and leaves the engine’s slower pace in place until the next round', async () => {
  const page = await cameraPage()
  await page.start()
  await page.advance(40)
  page.refuseJump()
  page.look(cleanPose({ side: 17, jump: true }))
  await page.advance(5)
  const press = page.inputs().find(({ body }) => body.button > 0)
  assert.equal(press?.body.more[1], 17)
  page.look(cleanPose({ side: 71 }))
  await page.advance(150)
  assert.equal(page.inputs().at(-1), press)
  await page.advance(70)
  assert.equal(page.inputs().at(-1).body.more[1], 71)
  page.stage('run', 'camera')
  await page.advance(40)
  assert.ok(page.inputs().at(-1).body.round > press.body.round)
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
