// The house's one camera: who may add, be and take away it, and what happens to a game when it comes, goes or is removed.
// The requests are the ones its page sends, to the real handler, with a clock that only the test moves.

import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodeQR } from '../control/public/qr.js'
import { CODE_MS, GONE_MS, HOUSE, SILENT_MS, cameraQr, createCameraFile, createHouseCamera } from './house-camera.mjs'
import { startFixtureServer } from './fixture-server.mjs'
import { createGuestHandler } from './http.mjs'
import { until } from './live/tv-server.mjs'
import { MODULES_DIR, SAMPLES_DIR } from './modules.mjs'
import { modelAssets } from './test-model.mjs'

// As the family's page asks for one: for the camera there is, or for none.
const give = ({ hub: { camera } }) => camera.giveCode(camera.who()?.rev ?? null)
const NEVER = 'x'.repeat(12)

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-state-'))
  t.after(() => {
    chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

async function open(t, options = {}) {
  const server = await startFixtureServer({ manualClock: true, restartDelayMs: null, sharedPeer: '192.0.2.1', moduleDirs: [MODULES_DIR, SAMPLES_DIR], cameraAssets: modelAssets(t, ''), ...options })
  t.after(() => server.close())
  const room = () => server.getRoom().getState()

  const sitting = []

  // Anything that keeps cookies: a phone, an iPad, or both at once.
  function device() {
    const cookies = new Map()
    async function ask(path, body = {}) {
      const answer = await fetch(server.guestUrl + path, {
        method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie: [...cookies].map(pair => pair.join('=')).join('; ') },
      })
      for (const cookie of answer.headers.getSetCookie()) cookies.set(...cookie.split(';')[0].split('='))
      return { status: answer.status, ...await answer.json().catch(() => ({})) }
    }
    // Reads events until it's told to stop, and keeps the newest of each kind.
    async function stream(path) {
      const stop = new AbortController()
      const answer = await fetch(server.guestUrl + path, { headers: { Cookie: [...cookies].map(pair => pair.join('=')).join('; ') }, signal: stop.signal })
      if (answer.status !== 200) return { status: answer.status, ...await answer.json() }
      const heard = {}
      const line = { heard, over: false, close: () => stop.abort() }
      t.after(() => stop.abort())
      ;(async () => {
        let text = ''
        for await (const chunk of answer.body.pipeThrough(new TextDecoderStream())) {
          text += chunk
          for (let end; (end = text.indexOf('\n\n')) !== -1; text = text.slice(end + 2)) {
            const [event, data] = text.slice(0, end).split('\n').map(part => part.slice(part.indexOf(' ') + 1))
            heard[event] = JSON.parse(data)
          }
        }
      })().catch(() => {}).finally(() => { line.over = true })
      await until(() => heard.state, 'the first view')
      return line
    }
    return {
      ask, stream, cookies,
      async sit(avatar) {
        await ask('/api/session')
        assert.equal((await ask('/api/join', { code: server.getCode(), avatar })).status, 200)
        this.line = await stream('/api/stream')
        this.seat = () => this.line.heard.connection.connection
        sitting.push(this)
        return this
      },
      async wait(doing = 'ready') {
        this.camera = await stream('/api/camera/stream')
        assert.ok(this.camera.heard, JSON.stringify(this.camera))
        await this.says(doing)
        return this
      },
      // Its page is closed, and the server knows.
      async closes() {
        this.camera.close()
        while ((await this.says(server.hub.camera.who().doing)).error !== 'not-connected') { /* It takes a moment. */ }
      },
      says(doing) { return ask('/api/camera/here', { connection: this.camera.heard.connection.connection, doing }) },
      turn(on, stage = room().stageNumber) {
        return ask('/api/camera/do', { type: 'act', connection: this.camera.heard.connection.connection, stage, action: 'camera', fields: { on } })
      },
    }
  }
  const add = async (one, code, name = 'iPad') => {
    await one.ask('/api/camera/session')
    return one.ask('/api/camera/add', { code, name })
  }
  // As the family's page does it.
  const added = async (name = 'iPad') => {
    const one = device()
    assert.equal((await add(one, give(server).code, name)).status, 200)
    return one.wait()
  }
  const start = game => {
    const result = server.hub.dispatch({ type: 'start-game', game, stage: room().stageNumber, tokenHash: room().players[0].tokenHash })
    assert.ok(result.ok, result.code)
  }
  // Time goes by, and every page speaks all the while.
  const pass = async (ms, one = null, step = 2_000) => {
    for (let left = ms; left > 0; left -= step) {
      server.advanceTime(Math.min(left, step))
      await one?.says(server.hub.camera.who().doing)
      for (const phone of sitting) await phone.ask('/api/here', { connection: phone.seat() })
    }
  }
  return { server, room, device, add, added, start, pass, state: () => room().game?.state, who: () => server.hub.camera.who() }
}

test('a code is for one device, once, and not for long', async t => {
  const { server, device, add, who } = await open(t)
  const [ipad, other] = [device(), device()]
  assert.deepEqual([(await add(ipad, NEVER)).error, who()], ['wrong-code', null])
  const { code } = give(server)
  assert.equal((await add(ipad, code, 'the kitchen one')).error, 'bad-name')
  assert.equal((await add(ipad, code)).status, 200)
  assert.equal((await add(ipad, code)).status, 200, 'its answer got lost, and it asks again')
  assert.equal((await add(other, code)).error, 'wrong-code', 'a code that was used')
  assert.deepEqual([(await ipad.ask('/api/camera/session')).mine, (await other.ask('/api/camera/session')).mine], [true, false])
  const { code: late } = give(server)
  server.advanceTime(CODE_MS)
  assert.equal((await add(other, late)).error, 'wrong-code', 'a code that is too old')
  assert.equal(who().name, 'iPad')
})

test('trying codes is slow', async t => {
  const { device, add } = await open(t)
  const other = device()
  const said = []
  for (let i = 0; i < 12; i++) said.push((await add(other, NEVER)).status)
  assert.deepEqual([said[0], said.at(-1)], [404, 429])
})

test('who may ask for a code: whoever chooses, and the others at home only while a game waits for a camera', async t => {
  const { server, room, device, added, start, state } = await open(t)
  const [crown, other, stranger] = [await device().sit('avatar-01'), await device().sit('avatar-02'), device()]
  const house = () => server.hub.camera.who()?.rev ?? null
  const code = (one, of = house()) => one.ask('/api/camera/code', { connection: one.seat(), of })
  const remove = (one, of = house()) => one.ask('/api/camera/remove', { connection: one.seat(), of })
  assert.equal((await code(crown)).status, 200)
  assert.equal((await code(other)).error, 'not-host')
  await stranger.ask('/api/session')
  assert.equal((await stranger.ask('/api/camera/code', { connection: 'made-up' })).error, 'not-joined')
  start('reach')
  assert.equal((await code(other)).status, 200)
  const ipad = await added()
  assert.equal((await code(other)).error, 'not-host', 'there is one now')
  assert.equal((await code(crown)).qr[0].length, 29)
  assert.equal((await remove(other)).error, 'not-host')
  // And no seat can take it over in the game, by old pages either.
  const act = on => crown.ask('/api/do', { type: 'act', connection: crown.seat(), stage: room().stageNumber, action: 'camera', fields: { on } })
  assert.equal((await act('soon')).error, 'already')
  assert.equal((await ipad.turn('soon')).status, 200)
  assert.equal(state().camera, HOUSE)
  assert.equal((await remove(crown)).status, 200)
  assert.equal(server.hub.camera.who(), null)
  assert.equal((await act('soon')).status, 200, 'without one a seat may still be the camera')
})

test('the code on the TV is there while a game waits without a camera, and no longer', async t => {
  const { server, device, add, start, room } = await open(t)
  await device().sit('avatar-01')
  const tv = []
  const res = { writeHead() {}, write: text => tv.push(text), end() {}, once() {}, on() {}, off() {} }
  server.hub.openScreenStream(null, res)
  const codes = () => tv.filter(text => text.startsWith('event: camera-code')).map(text => JSON.parse(text.split('data: ')[1]).qr)
  assert.deepEqual(codes(), [null], 'a page that comes back forgets the one it had')
  start('bubbles')
  assert.equal(codes().length, 2)
  assert.equal(codes()[1].length, 29)
  server.advanceTime(0)
  assert.equal(codes().length, 2)
  // It runs out while nobody scans, and there's a new one.
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  const ipad = device()
  await ipad.ask('/api/camera/session')
  const { code } = give(server)
  assert.equal((await add(ipad, code)).status, 200)
  assert.equal(codes().at(-1), null, 'there is a camera now')
})

test('no game waits: no code', async t => {
  const { server, device, start, room } = await open(t)
  const crown = await device().sit('avatar-01')
  start('bubbles')
  const camera = createHouseCamera({ now: () => 0 })
  const { code } = camera.giveCode(false)
  camera.gameHasCamera()
  assert.equal(camera.code(), null)
  assert.equal(camera.add('0'.repeat(64), code, 'iPad'), 'wrong-code')
  server.hub.dispatch({ type: 'stop-game', game: 'bubbles', stage: room().stageNumber, tokenHash: room().players[0].tokenHash })
  assert.equal(room().status, 'lobby')
  assert.ok(crown)
})

test('what it says is what everybody hears: ready, a tap, asleep, and back', async t => {
  const { server, device, added, who } = await open(t)
  const crown = await device().sit('avatar-01')
  const seen = () => crown.line.heard.state.house
  assert.equal(seen(), null)
  const ipad = await added()
  await until(() => seen()?.doing === 'ready', 'the phone that chooses hears it')
  assert.deepEqual(seen(), { rev: who().rev, name: 'iPad', doing: 'ready', isNew: true })
  await ipad.says('tap')
  assert.equal(who().doing, 'tap')
  await ipad.says('asleep')
  assert.equal(who().doing, 'asleep')
  await ipad.says('ready')
  // The line is gone for a moment.
  await ipad.closes()
  server.advanceTime(GONE_MS / 2)
  assert.equal(who().doing, 'ready')
  await ipad.wait()
  server.advanceTime(GONE_MS)
  assert.equal(who().doing, 'ready', 'it came back in time')
  await ipad.closes()
  server.advanceTime(GONE_MS)
  assert.equal(who().doing, 'asleep', 'and this time it did not')
  await ipad.wait()
  // Not a word for longer than that.
  server.advanceTime(SILENT_MS)
  assert.equal(who().doing, 'asleep')
  await until(() => ipad.camera.over, 'its line is closed')
  await ipad.wait()
  assert.equal(who().doing, 'ready')
})

test('it is no player: no seat, not counted, and it only hears of the game it is wanted for', async t => {
  const { device, added, room, start } = await open(t)
  const ipad = await added()
  assert.equal(room().players.length, 0)
  assert.deepEqual(ipad.camera.heard.state, { viewer: 'camera', status: 'waiting' })
  await device().sit('avatar-01')
  start('boom') // Nobody needs a camera for that one.
  await ipad.says('ready')
  assert.deepEqual(ipad.camera.heard.state, { viewer: 'camera', status: 'waiting' })
  assert.equal((await ipad.turn('soon')).status, 409)
})

for (const game of ['bubbles', 'pier']) {
  test(`${game}: ready under the TV, it goes straight to finding a place, three games in a row`, async t => {
    const { server, room, device, added, start, pass, state } = await open(t, { howToMs: 10_000 })
    await device().sit('avatar-01')
    const ipad = await added()
    for (let round = 0; round < 3; round++) {
      start(game)
      await until(() => ipad.camera.heard.state.game === game, 'it hears that it is wanted')
      assert.equal((await ipad.turn('soon')).status, 200)
      assert.deepEqual([state().step, state().camera], ['ready', HOUSE], 'nobody has to choose, and the TV still shows what it is')
      assert.equal((await ipad.turn('yes')).status, 200)
      if (round === 0) { // Later nobody has to read it again.
        assert.equal(state().step, 'ready', 'the first time there is something to read')
        await pass(10_000, ipad)
      }
      assert.equal(state().step, 'meet')
      while (room().status === 'playing') server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
      await until(() => ipad.camera.heard.state.status === 'waiting', 'it waits again')
    }
  })
}

test('a camera that is slower than the first screen: the TV says it is on its way, and then it is on', async t => {
  const { device, added, start, pass, state } = await open(t)
  await device().sit('avatar-01')
  const ipad = await added()
  start('reach')
  await ipad.turn('soon')
  await pass(6_000, ipad)
  assert.deepEqual([state().step, state().camera, state().on], ['camera', HOUSE, false])
  await ipad.turn('yes')
  assert.equal(state().step, 'meet')
})

test('asleep: the game waits, says whose page to open, and it turns on as it comes back', async t => {
  const { server, room, device, added, start, pass, state } = await open(t)
  const crown = await device().sit('avatar-01')
  const ipad = await added()
  await ipad.says('asleep')
  start('reach')
  await pass(6_000, ipad)
  const panel = server.getRoom().view({ role: 'tv' }).panel
  assert.deepEqual([panel.step, panel.house.doing, panel.house.name, panel.soon], ['camera', 'asleep', 'iPad', false])
  await until(() => crown.line.heard.state.panel?.house?.doing === 'asleep', 'the phone says it too')
  for (const [doing, words] of [['tap', 'Somebody: open the camera'], ['stuck', 'Somebody: open the camera'], ['ready', 'Everybody: stand in front of the TV']]) {
    await ipad.says(doing)
    assert.equal(server.getRoom().view({ role: 'tv' }).doing, words, doing)
  }
  assert.equal((await ipad.turn('soon')).status, 200)
  await ipad.turn('yes')
  assert.equal(state().step, 'meet')
  // Hidden in the middle of it: it says so, and later the next claim is no repeated tap.
  await ipad.turn('no')
  await ipad.says('asleep')
  assert.deepEqual([state().step, state().off, state().camera], ['camera', true, null])
  await ipad.says('ready')
  await ipad.turn('soon')
  assert.equal(state().camera, HOUSE)
  assert.equal(room().status, 'playing')
})

test('removed in the middle of a round: it can send nothing from that moment on', async t => {
  const { server, room, device, added, start, pass, state } = await open(t)
  await device().sit('avatar-01')
  const ipad = await added()
  start('reach')
  await ipad.turn('soon')
  await ipad.turn('yes')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  assert.equal(state().step, 'play')
  const { connection } = ipad.camera.heard.connection
  const input = n => ipad.ask('/api/camera/input', { connection, round: room().stageNumber, n, x: null, y: null, button: 0, more: Array(69).fill(0) })
  assert.equal((await input(1)).status, 200)
  server.hub.camera.remove(server.hub.camera.who().rev)
  assert.ok(ipad.camera)
  await until(() => ipad.camera.over && ipad.camera.heard.removed, 'its page hears it')
  assert.equal((await input(2)).error, 'not-camera')
  assert.equal((await ipad.turn('soon')).error, 'not-camera')
  assert.equal((await ipad.says('ready')).error, 'not-camera')
  assert.equal((await ipad.stream('/api/camera/stream')).error, 'not-camera')
  const picture = await ipad.ask(`/api/camera/mirror?connection=${connection}&round=1&n=1`)
  assert.equal(picture.error, 'not-camera')
  // Without a TV's page the round itself stands still for 10 s, and a long jump of the clock is no time in it.
  await pass(11_000, null, 100)
  assert.deepEqual([state().step, state().camera], ['camera', null])
  assert.equal((await ipad.ask('/api/camera/session')).mine, false)
})

// Its page is closed in the middle of a round. For a moment that may be a page that loads again.
for (const [game, playing, list] of [['reach', 'play', 'results'], ['pier', 'run', 'runs']]) {
  test(`${game}: its page is closed in a round, and after a moment everybody hears whose page to open`, async t => {
    const { server, room, device, added, start, pass, state } = await open(t)
    await device().sit('avatar-01')
    const ipad = await added()
    start(game)
    await ipad.turn('soon')
    await ipad.turn('yes')
    server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
    server.hub.openScreenStream(null, { writeHead() {}, write: () => true, end() {}, once() {}, on() {}, off() {} })
    assert.equal(state().step, playing)
    const stage = room().stageNumber
    // It loads again: nobody notices.
    await ipad.closes()
    await pass(GONE_MS - 500, null, 100)
    await ipad.wait('on')
    await pass(2_000, ipad, 100)
    assert.deepEqual([state().step, state().camera, room().stageNumber], [playing, HOUSE, stage])
    await ipad.closes()
    await pass(GONE_MS + 500, null, 100)
    assert.deepEqual([state().step, state().off, state().camera, state()[list].length], ['camera', true, null, 0])
    assert.equal(server.getRoom().view({ role: 'tv' }).panel.house.doing, 'asleep')
    await ipad.wait()
    assert.equal((await ipad.turn('soon')).status, 200, 'and it goes on as it comes back')
  })
}

test('changed: the old one stays until the new one is in, and then it is out', async t => {
  const { server, device, add, added, who, start, state } = await open(t)
  await device().sit('avatar-01')
  const [old, next] = [await added('iPhone'), device()]
  start('reach')
  await old.turn('soon')
  const { code } = give(server)
  assert.equal((await old.says('ready')).status, 200)
  assert.equal((await add(next, code)).status, 200)
  assert.equal(who().name, 'iPad')
  assert.equal((await old.says('ready')).error, 'not-camera')
  assert.equal(state().camera, null)
  await next.wait()
  assert.equal((await next.turn('soon')).status, 200)
  assert.equal(state().camera, HOUSE)
})

test('a sheet that was open while somebody else added or changed the camera takes nobody’s place', async t => {
  const { server, device, add, added, who } = await open(t)
  const crown = await device().sit('avatar-01')
  const ask = (what, of) => crown.ask(`/api/camera/${what}`, { connection: crown.seat(), of })
  const { code: old } = await ask('code', null) // "Add a camera"
  const first = await added()
  const { rev } = who()
  assert.equal((await add(device(), old)).error, 'wrong-code')
  assert.equal((await ask('code', null)).error, 'changed')
  assert.equal(server.hub.camera.giveCode(null).code, 'changed', 'the family’s page too')
  // "Change", and "Remove the iPad", while there's another iPad by now.
  const { code } = await ask('code', rev)
  const next = device()
  assert.equal((await add(next, code)).status, 200)
  assert.notEqual(who().rev, rev)
  for (const what of ['code', 'remove']) assert.equal((await ask(what, rev)).error, 'changed', what)
  assert.equal(server.hub.camera.remove(rev).code, 'changed')
  assert.deepEqual([(await next.ask('/api/camera/session')).mine, (await first.ask('/api/camera/session')).mine], [true, false])
})

test('a server that stood still waits for its next word once, and one that is always late still hears silence', () => {
  let time = 0
  const camera = createHouseCamera({ now: () => time })
  camera.add('a'.repeat(64), camera.giveCode(true).code, 'iPad')
  camera.opened('one')
  camera.says('one', 'ready')
  for (let i = 0; i < 3; i++) { // The whole computer was asleep.
    time += 60_000
    camera.waitLonger(4_000)
    assert.equal(camera.check(), null)
    time += 3_000
    camera.says('one', 'ready')
    time += 3_000
    camera.waitLonger(4_000) // A little late, and that uses nothing up.
  }
  camera.says('one', 'ready')
  const spoke = time
  while (camera.check() === null) {
    time += 500
    camera.waitLonger(4_000)
    assert.ok(time - spoke < 12_000, 'nobody ever hears that it went')
  }
  assert.equal(camera.who().doing, 'asleep')
})

test('a code is good for as long as whoever got it was told, also when the TV shows a newer one by then', () => {
  let time = 0
  let made = 0
  const camera = createHouseCamera({ now: () => time, newCode: () => String(++made).padStart(12, '0') })
  const shown = camera.giveCode(true)
  time = shown.msLeft - 1_000
  const later = camera.giveCode(false)
  assert.notEqual(later.code, shown.code)
  assert.ok(later.msLeft > 60_000)
  camera.gameHasCamera()
  assert.equal(camera.code(), shown.code, 'the one somebody asked for')
  assert.equal(camera.add('a'.repeat(64), later.code, 'iPad'), 'wrong-code')
  assert.equal(camera.add('a'.repeat(64), shown.code, 'iPad'), null)
  const { code } = camera.giveCode(true)
  time += CODE_MS
  assert.equal(camera.add('b'.repeat(64), code, 'iPad'), 'wrong-code')
})

test('two devices with the same code at once: one is the camera', async t => {
  const { server, device, add } = await open(t)
  const pair = [device(), device()]
  const { code } = give(server)
  for (const one of pair) await one.ask('/api/camera/session')
  const said = await Promise.all(pair.map(one => add(one, code)))
  assert.deepEqual(said.map(({ status }) => status).sort(), [200, 404])
})

test('its page open twice: the newest one is it', async t => {
  const { added } = await open(t)
  const ipad = await added()
  const first = ipad.camera
  await ipad.wait()
  await until(() => first.over && first.heard.replaced, 'the first one hears it')
  assert.equal((await ipad.ask('/api/camera/here', { connection: first.heard.connection.connection, doing: 'ready' })).error, 'replaced')
  assert.equal((await ipad.says('ready')).status, 200)
})

test('its page turns it on and off, and goes on after a rest. It chooses nothing else', async t => {
  const { server, room, device, added, start, state } = await open(t)
  await device().sit('avatar-01')
  const ipad = await added()
  start('pier')
  const act = action => ipad.ask('/api/camera/do', { type: 'act', connection: ipad.camera.heard.connection.connection, stage: room().stageNumber, action, fields: {} })
  assert.deepEqual([(await act('thumb')).error, state().step], ['not-you', 'ready'])
  assert.equal((await act('again')).error, 'not-now')
  assert.equal((await ipad.turn('soon')).status, 200)
  assert.equal(server.hub.camera.who().doing, 'ready')
})

test('a thumb takes the game from the waiting camera, which waits on', async t => {
  const { server, room, device, added, start, state } = await open(t)
  const crown = await device().sit('avatar-01')
  const ipad = await added()
  start('reach')
  const thumb = () => crown.ask('/api/do', { type: 'act', connection: crown.seat(), stage: room().stageNumber, action: 'thumb', fields: {} })
  await ipad.turn('soon')
  await ipad.turn('yes')
  assert.equal(state().step, 'meet')
  assert.equal((await thumb()).status, 200)
  assert.deepEqual([state().step, state().camera, state().thumb], ['play', null, room().players[0].id])
  await until(() => ipad.camera.heard.state.panel?.step === 'play' && ipad.camera.heard.state.panel.body.role === 'watch', 'the camera hears it')
  assert.equal((await ipad.turn('soon')).error, 'not-now')
  assert.equal(server.hub.camera.who().doing, 'ready')
})

test('a phone can be the camera and a player, and neither knows the other', async t => {
  const { server, room, device, add, start, state } = await open(t)
  const phone = await device().sit('avatar-01')
  assert.equal((await add(phone, give(server).code, 'iPhone')).status, 200)
  await phone.wait()
  start('reach') // One phone alone in the house.
  await phone.turn('soon')
  await phone.turn('yes')
  assert.deepEqual([state().step, state().camera, room().players.length], ['meet', HOUSE, 1])
  assert.equal(phone.cookies.size, 2)
})

test('nobody over Tailscale can add, be or take away the camera', async t => {
  const { server } = await open(t)
  const { hub } = server
  const { code } = give({ hub })
  const handler = createGuestHandler({ hub, getOrigin: () => ({ host: 'a.test', origin: 'https://a.test' }), sharedPeer: '192.0.2.7', cookieSecure: false })
  for (const [path, body] of [['add', { code, name: 'iPad' }], ['session', {}], ['code', { connection: 'x' }], ['stream', null], ['input', {}]]) {
    const said = {}
    const req = Object.assign((await import('node:stream')).Readable.from(body ? [JSON.stringify(body)] : []), {
      url: `/api/camera/${path}`, method: body ? 'POST' : 'GET', socket: null, complete: true,
      headers: { host: 'a.test', ...(body ? { origin: 'https://a.test', 'content-type': 'application/json', 'content-length': '9' } : {}) },
    })
    const res = { setHeader() {}, writeHead: status => { said.status = status }, end: text => { said.body = JSON.parse(text) } }
    await handler(req, res, { peer: '192.0.2.7' })
    assert.deepEqual([said.status, said.body?.error], [403, 'home-only'], path)
  }
  assert.equal(hub.camera.who(), null)
})

test('somebody far away may neither ask for a code nor hear of the camera', async t => {
  const { server, room, added } = await open(t)
  await added()
  server.hub.dispatch({ type: 'far', open: true })
  const joined = server.hub.dispatch({ type: 'join', code: server.getCode(), tokenHash: 'far', connectionId: 'far-1', avatar: 'avatar-01', far: true })
  assert.ok(joined.ok, joined.code)
  assert.equal(server.hub.camera.code('far', 'far-1').ok, false)
  assert.equal(room().hostId, null, 'and never chooses')
  assert.equal(JSON.stringify(server.getRoom().view({ role: 'player', tokenHash: 'far' })).includes('iPad'), false)
})

test('a server without the camera page knows none of it', async t => {
  const { server, device } = await open(t, { cameraAssets: [] })
  assert.equal(server.hub.camera, null)
  assert.equal((await device().ask('/api/camera/session')).status, 404)
  assert.equal(Object.hasOwn(server.getRoom().view({ role: 'tv' }), 'house'), false)
})

test('only a digest and a plain name are kept, for this account alone, and they outlive a restart', async t => {
  const dir = folder(t)
  const digest = 'ab'.repeat(32)
  const first = createHouseCamera({ now: () => 0, file: createCameraFile(dir) })
  assert.equal(first.add(digest, first.giveCode(true).code, 'iPad'), null)
  const path = join(dir, 'house-camera.json')
  assert.deepEqual(JSON.parse(readFileSync(path)), { v: 1, digest, name: 'iPad' })
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const second = createHouseCamera({ now: () => 0, file: createCameraFile(dir) })
  assert.ok(second.isMine(digest))
  assert.deepEqual(second.who(), { rev: first.who().rev, name: 'iPad', doing: 'asleep' })
  second.remove()
  assert.equal(createHouseCamera({ now: () => 0, file: createCameraFile(dir) }).who(), null)
})

test('removed or changed for good, or not at all: a restart never brings back one that was taken away', { skip: process.geteuid() === 0 && 'root may write anywhere' }, async t => {
  const dir = folder(t)
  const said = []
  const make = () => createHouseCamera({ now: () => 0, file: createCameraFile(dir, event => said.push(event)) })
  const [one, two] = ['ab'.repeat(32), 'cd'.repeat(32)]
  const camera = make()
  assert.deepEqual([camera.add(one, camera.giveCode(true).code, 'iPad'), camera.isKept(), said.length], [null, true, 0])
  chmodSync(dir, 0o500)
  assert.equal(camera.remove(), 'not-saved')
  assert.equal(camera.add(two, camera.giveCode(true).code, 'phone'), 'not-saved')
  assert.ok(camera.isMine(one) && make().isMine(one), 'here and after a restart it is the same one')
  assert.deepEqual(said, ['gamesCameraFileFailed', 'gamesCameraFileFailed', 'gamesStateFolderWrong'])
  chmodSync(dir, 0o700)
  assert.equal(camera.add(two, camera.giveCode(true).code, 'phone'), null)
  assert.ok(make().isMine(two))
  assert.equal(camera.remove(), null)
  assert.equal(make().who(), null)
})

test('the ones who add and remove hear when it can’t be kept', { skip: process.geteuid() === 0 && 'root may write anywhere' }, async t => {
  const dir = folder(t)
  const { server, device, added, add, who } = await open(t, { cameraFile: createCameraFile(dir) })
  const crown = await device().sit('avatar-01')
  const ipad = await added()
  chmodSync(dir, 0o500)
  assert.equal((await crown.ask('/api/camera/remove', { connection: crown.seat(), of: who().rev })).error, 'not-saved')
  assert.equal((await ipad.ask('/api/camera/stop')).error, 'not-saved')
  assert.equal((await add(device(), give(server).code)).error, 'not-saved')
  assert.equal((await ipad.says('ready')).status, 200, 'it is still the camera, and its page is still open')
  const { device: another, add: join, server: forgets } = await open(t)
  assert.equal((await join(another(), give(forgets).code)).kept, false, 'a server without a folder says it too')
  // Nothing to bring back: it may be the camera until the restart, and is told so.
  chmodSync(dir, 0o700)
  assert.equal((await ipad.ask('/api/camera/stop')).status, 200)
  chmodSync(dir, 0o500)
  const next = await add(device(), give(server).code)
  assert.deepEqual([next.status, next.mine, next.kept], [200, true, false])
})

test('a file or folder that is wrong never stops anything', t => {
  const dir = folder(t)
  const said = []
  const read = () => createCameraFile(dir, event => said.push(event)).read()
  assert.deepEqual([read(), said.length], [null, 0], 'none yet')
  const path = join(dir, 'house-camera.json')
  for (const text of ['', '{', '{"v":2}', JSON.stringify({ v: 1, digest: 'ab'.repeat(32), name: 'Grandma’s iPad' }), 'x'.repeat(5_000)]) {
    writeFileSync(path, text)
    assert.equal(read(), null)
  }
  assert.equal(said.length, 5)
  rmSync(path)
  writeFileSync(join(dir, 'real.json'), JSON.stringify({ v: 1, digest: 'ab'.repeat(32), name: 'iPad' }))
  symlinkSync(join(dir, 'real.json'), path)
  assert.equal(read(), null, 'a link')
  said.length = 0
  const nowhere = createHouseCamera({ now: () => 0, file: createCameraFile(join(dir, 'missing'), event => said.push(event)) })
  assert.deepEqual(said, ['gamesStateFolderWrong'], 'the log has it before anybody adds one')
  assert.equal(nowhere.add('ab'.repeat(32), nowhere.giveCode(true).code, 'iPad'), null)
  assert.deepEqual([nowhere.who().name, nowhere.isKept(), said.at(-1)], ['iPad', false, 'gamesCameraFileFailed'])
  mkdirSync(join(dir, 'missing'))
})

test('the address that adds one fits its picture for the longest name a house can have', () => {
  assert.equal(cameraQr(encodeQR, `https://${'a'.repeat(43)}:8756`, NEVER).length, 37)
})
