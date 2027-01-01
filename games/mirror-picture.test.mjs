// The camera's picture: from the one phone that may send it, to the one page that may see it, and gone in between.
// Everything goes through the real game server with the real Pier Run. The pictures are flat squares.

import assert from 'node:assert/strict'
import { Agent, request } from 'node:https'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from './fixture-server.mjs'
import { HOST, call, startTvServer, until } from './live/tv-server.mjs'
import { LARGE_PICTURE_MAX_BYTES, MIRROR_MAX_BYTES, MIRROR_PER_SEC_LIMIT, MIRROR_QUIET_MS, cleanPicture, createMirror, readPicturePose, readSendAddress, readTvAddress } from './mirror-picture.mjs'
import { MODULES_DIR, SAMPLES_DIR } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { createTvScreenController } from './screen.mjs'
import { openBrowser } from './test-browser.mjs'
import { newCamera, PEOPLE } from './test-body.mjs'
import { makePicture, part } from './test-pictures.mjs'

const ELSEWHERE = '192.0.2.1' // Where phones over Tailscale would come from. In these tests every phone is at home.
const LIMIT = { timeout: 90_000 }

function readEvents(stream, sent, onEvent = () => {}) {
  let text = ''
  stream.setEncoding('utf8').on('data', chunk => {
    sent.push(chunk)
    const parts = (text + chunk).split('\n\n')
    text = parts.pop()
    for (const one of parts) {
      const [, event, data] = one.match(/^event: (.*)\ndata: (.*)$/s)
      onEvent(event, JSON.parse(data))
    }
  }).on('error', () => {})
}

// The TV signed in and two phones. The first one is the camera and is getting ready, unless `begin` is false.
async function openHouse(t, { sharedPeer = ELSEWHERE, begin = true, game = 'pier' } = {}) {
  const reports = []
  const server = await startTvServer({
    moduleDirs: [MODULES_DIR, SAMPLES_DIR], report: event => reports.push(event), options: { howToMs: 0, ...(sharedPeer ? { sharedPeer } : {}) },
  })
  const { games } = server
  t.after(() => server.close())
  const every = (ms, run) => {
    const timer = setInterval(() => void run().catch(() => {}), ms)
    t.after(() => clearInterval(timer))
  }
  await server.sign('focus')
  server.matched()
  await until(() => games.hub.getRoom(), 'the room')
  const { stream: key } = (await server.sign('pulse')).data
  every(2_000, () => server.sign('pulse'))
  const state = () => games.hub.getRoom().getState()

  // `heard` has every event about the picture, and `events` the name of every event.
  async function openTv() {
    const tv = { heard: [], events: [], sent: [], view: null }
    tv.stream = await call(games.screenOrigin, `/stream/${key}`, { method: 'GET' })
    readEvents(tv.stream, tv.sent, (event, data) => {
      tv.events.push(event)
      if (event === 'mirror') tv.heard.push(data)
      if (event === 'state') tv.view = data
    })
    t.after(() => tv.stream.destroy())
    await until(() => tv.view, 'the TV')
    return tv
  }

  async function openPhone(avatar) {
    const phone = { sent: [], n: 0 }
    const post = async (path, body) => {
      const reply = await call(games.origin, path, { body, headers: phone.cookie ? { Cookie: phone.cookie } : {} })
      phone.cookie ??= String(reply.headers['set-cookie']).split(';')[0]
      return reply
    }
    await post('/api/session', {})
    const { data } = await post('/api/join', { code: state().code, avatar })
    async function listen() {
      const mine = phone.stream = await call(games.origin, '/api/stream', { method: 'GET', headers: { Cookie: phone.cookie } })
      phone.connection = null
      readEvents(mine, phone.sent, (event, data) => {
        if (phone.stream !== mine) return
        if (event === 'connection') phone.connection = data.connection
        if (event === 'state') phone.view = data
      })
      t.after(() => mine.destroy())
      await until(() => phone.view && phone.connection, 'the phone')
    }
    await listen()
    every(2_000, () => post('/api/here', { connection: phone.connection }))
    const address = ({ connection = phone.connection, round = state().stageNumber, n = ++phone.n } = {}) => `/api/mirror?connection=${connection}&round=${round}&n=${n}`
    return Object.assign(phone, {
      id: data.playerId, post, listen, address,
      act: (action, fields = {}) => post('/api/do', { type: 'act', action, fields, connection: phone.connection, stage: state().stageNumber }),
      command: more => post('/api/do', { connection: phone.connection, ...more }),
      // Only the first bytes of a picture leave now. Returns { status, data } once the rest does.
      async startPicture({ bytes = makePicture(), headers } = {}) {
        const { host, port } = new URL(games.origin)
        const req = request({
          host: '127.0.0.1', port, path: address(), method: 'POST', rejectUnauthorized: false,
          headers: { Host: host, Origin: games.origin, Cookie: phone.cookie, 'Content-Type': 'image/jpeg', ...(headers ?? { 'Content-Length': bytes.length }) },
        })
        const answered = new Promise((resolve, reject) => req.on('error', reject).on('response', async res => {
          let text = ''
          for await (const chunk of res) text += chunk
          resolve({ status: res.statusCode, data: JSON.parse(text) })
        }))
        answered.catch(() => {})
        t.after(() => req.destroy())
        req.write(bytes.subarray(0, 1_000))
        await delay(150)
        return { answered, finish: () => { req.end(bytes.subarray(1_000)); return answered } }
      },
      // `more`: connection, round, n, headers, agent, or a whole address as `path`.
      picture: (raw = makePicture(), { headers, path, agent, ...more } = {}) => call(games.origin, path ?? address(more), {
        raw, agent, headers: { Cookie: phone.cookie, 'Content-Type': 'image/jpeg', ...headers },
      }),
    })
  }

  const house = { server, games, reports, state, openTv, tv: await openTv() }
  house.camera = await openPhone(DEFAULT_AVATARS[0])
  house.other = await openPhone(DEFAULT_AVATARS[1])
  const startCamera = async () => {
    assert.equal((await house.camera.command({ type: 'start-game', game, stage: state().stageNumber })).status, 200)
    assert.equal((await house.camera.act('camera', { on: 'soon' })).status, 200)
  }
  if (begin) await startCamera()
  return Object.assign(house, {
    startCamera,
    get: (path, more) => call(games.screenOrigin, path, { method: 'GET', ...more }),
    // Sends one and waits until the TV has heard of it. Returns its address.
    async show(raw) {
      const before = house.tv.heard.length
      const reply = await house.camera.picture(raw)
      assert.equal(reply.status, 200, JSON.stringify(reply.data))
      await until(() => house.tv.heard.length > before && house.tv.heard.at(-1).n > 0, 'the number')
      return house.tv.heard.at(-1).src
    },
    async isGone(src, why) {
      assert.equal((await house.get(src)).status, 404, why)
    },
  })
}

// ---------------------------------------------------------------- is it a picture?

test('only a plain JPEG of the two sizes is a picture, and only what draws it goes on', () => {
  const upright = makePicture()
  const lying = makePicture({ width: 320, height: 240, shade: 40 })
  assert.deepEqual(cleanPicture(upright), upright)
  assert.deepEqual(cleanPicture(lying), lying)

  // What a phone may write beside a picture: where, when, on what, a smaller picture, words.
  const beside = [part(0xe0, 'JFIF\0'), part(0xe1, Buffer.concat([Buffer.from('Exif\0\0a made-up place'), makePicture({ width: 80, height: 80 })])), part(0xe2, 'ICC_PROFILE'), part(0xed, 'Photoshop 3.0'), part(0xfe, 'made-up words')]
  assert.deepEqual(cleanPicture(makePicture({ beside })), upright)

  const cut = upright.length - 2
  for (const [what, bytes] of Object.entries({
    nothing: Buffer.alloc(0),
    'the first bytes only': upright.subarray(0, 3),
    text: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    'a PNG': Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200)]),
    'a page behind the first bytes': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')]),
    'a page behind the picture': Buffer.concat([upright, Buffer.from('<script>alert(1)</script>')]),
    'two pictures': Buffer.concat([upright, upright]),
    'cut off': upright.subarray(0, cut),
    'cut off before its picture': upright.subarray(0, 100),
    'no end but zeros': Buffer.concat([upright.subarray(0, cut), Buffer.alloc(9)]),
    'another part in the middle of it': Buffer.concat([upright.subarray(0, cut), part(0xfe, 'x'), upright.subarray(cut)]),
    'built up in steps': makePicture({ kind: 0xc2 }),
    'another kind': makePicture({ kind: 0xc9 }),
    'sizes twice': makePicture({ beside: [upright.subarray(upright.indexOf(Buffer.from([0xff, 0xc0])), upright.indexOf(Buffer.from([0xff, 0xc4])))] }),
    'too big in bytes': makePicture({ beside: [part(0xfe, Buffer.alloc(MIRROR_MAX_BYTES))] }),
    'a length past the end': Buffer.concat([upright.subarray(0, 2), Buffer.from([0xff, 0xfe, 0xff, 0xff]), upright.subarray(2)]),
    'a length of nothing': Buffer.concat([upright.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 0]), upright.subarray(2)]),
  })) assert.equal(cleanPicture(bytes), null, what)
  for (const [width, height] of [[240, 240], [320, 320], [241, 320], [480, 640], [640, 480], [8, 8], [0, 0]]) {
    assert.equal(cleanPicture(makePicture({ width, height })), null, `${width} x ${height}`)
  }
  // However the bytes are broken, it answers.
  for (let i = 0; i < 600; i++) {
    const broken = Buffer.from(upright)
    broken[i] ^= 1 << i % 8
    const said = cleanPicture(broken)
    assert.ok(said === null || Buffer.isBuffer(said))
  }
})

test('a picture that a browser made is taken, and looks the same without what was beside it', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome')
  const page = await browser.page({ width: 400, height: 400, url: 'about:blank' })
  await page.run(`window.look = async text => {
    const image = new Image()
    image.src = 'data:image/jpeg;base64,' + text
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const g = canvas.getContext('2d')
    g.drawImage(image, 0, 0)
    let sum = 0
    for (const value of g.getImageData(0, 0, image.width, image.height).data) sum = (sum * 31 + value) >>> 0
    return [image.width, image.height, sum]
  }; 0`)
  const look = bytes => page.run(`look('${bytes.toString('base64')}')`)
  for (const [width, height] of [[240, 320], [320, 240]]) {
    for (const quality of [0.3, 0.55, 0.9]) {
      const made = Buffer.from(await page.run(`(() => {
        const canvas = Object.assign(document.createElement('canvas'), { width: ${width}, height: ${height} })
        const g = canvas.getContext('2d')
        for (let i = 0; i < 200; i++) { g.fillStyle = 'hsl(' + i * 47 + ' 60% 50%)'; g.fillRect(i * 71 % ${width}, i * 37 % ${height}, 40, 30) }
        return canvas.toDataURL('image/jpeg', ${quality}).split(',')[1]
      })()`), 'base64')
      const clean = cleanPicture(made)
      assert.ok(clean, `${width} x ${height} at ${quality}, ${made.length} bytes`)
      const seen = await look(clean)
      assert.deepEqual(seen, await look(made))
      assert.deepEqual(seen.slice(0, 2), [width, height])
    }
  }
  assert.deepEqual((await look(makePicture())).slice(0, 2), [240, 320], 'the pictures of these tests are real ones too')
})

test('the two addresses are exact', () => {
  assert.deepEqual(readSendAddress('/api/mirror?connection=ab-1&round=3&n=12'), { connection: 'ab-1', round: 3, n: 12 })
  for (const path of ['/api/mirror', '/api/mirror?', '/api/mirror?connection=a&round=3', '/api/mirror?connection=&round=3&n=1', '/api/mirror?connection=a&round=0&n=1',
    '/api/mirror?connection=a&round=1&n=0', '/api/mirror?connection=a&round=1&n=1.5', '/api/mirror?connection=a&round=1&n=1&x=1', '/api/mirror?round=1&connection=a&n=1',
    `/api/mirror?connection=${'a'.repeat(65)}&round=1&n=1`, '/api/mirror?connection=a%20b&round=1&n=1']) assert.equal(readSendAddress(path), null, path)
  const name = 'a'.repeat(32)
  assert.deepEqual(readTvAddress(`/mirror/${name}/7`), { name, number: 7 })
  for (const path of ['/mirror', `/mirror/${name}`, `/mirror/${name}/0`, `/mirror/${name}/-1`, `/mirror/${name}/7?x`, `/mirror/${name}/7.jpg`, `/mirror/${name.toUpperCase()}/7`, `/mirror/${name.slice(1)}/7`]) {
    assert.equal(readTvAddress(path), null, path)
  }
})

// ---------------------------------------------------------------- the way there

test('from the camera phone to the TV: before the round and in it, and nobody else is told', LIMIT, async t => {
  const house = await openHouse(t)
  const { tv, camera, other } = house
  assert.equal(house.state().game.state.on, false, 'the camera is still getting ready')
  const first = makePicture({ shade: 90 })
  const src = await house.show(makePicture({ shade: 90, beside: [part(0xe1, 'Exif\0\0a made-up place')] }))
  assert.match(src, /^\/mirror\/[0-9a-f]{32}\/1$/)
  assert.deepEqual(tv.heard, [{ n: 1, src }])
  const got = await house.get(src)
  assert.equal(got.status, 200)
  assert.deepEqual(got.bytes, first)
  assert.equal(got.headers['content-type'], 'image/jpeg')
  assert.equal(got.headers['cache-control'], 'no-store')
  assert.equal(got.headers['cross-origin-resource-policy'], 'same-origin')
  assert.equal(got.headers['x-content-type-options'], 'nosniff')
  for (const name of ['etag', 'last-modified', 'set-cookie', 'access-control-allow-origin']) assert.equal(got.headers[name], undefined, name)

  // The round begins: that picture goes, and the next one comes with the frames.
  assert.equal((await camera.act('camera', { on: 'yes' })).status, 200)
  await until(() => tv.heard.at(-1).n === 0, 'none')
  await house.isGone(src, 'from before the round')
  const inRound = makePicture({ width: 320, height: 240, shade: 200 })
  const next = await house.show(inRound)
  assert.deepEqual((await house.get(next)).bytes, inRound)
  const at = tv.events.lastIndexOf('mirror')
  assert.ok(['frame', 'scene'].includes(tv.events[at - 1]), 'right behind a frame')

  // Whoever isn't the TV was told nothing of it, and it's nowhere in what the server knows or says about the room.
  const name = next.split('/')[2]
  assert.equal((await camera.command({ type: 'set-name', name: 'Scout Pip' })).status, 200)
  await until(() => other.sent.join('').includes('Scout Pip'), 'a new view on the other phone')
  for (const [who, text] of Object.entries({
    camera: camera.sent.join(''), other: other.sent.join(''), reports: house.reports.join(''), 'the TV’s views': JSON.stringify(tv.view),
    state: JSON.stringify(house.state(), (key, value) => (value instanceof Map || value instanceof Set ? [...value] : value)),
  })) {
    assert.ok(!text.includes(name) && !text.includes('mirror'), who)
    assert.ok(!text.includes('"type":"Buffer"'), `${who} has bytes`)
  }
  assert.deepEqual(house.reports.filter(report => !/^(games|tv)[A-Z]/.test(report)), [])
})

test('only the camera’s own seat may send one, on the connection it has now, in this round', LIMIT, async t => {
  const house = await openHouse(t)
  const { camera, other, tv } = house
  const code = async reply => { const { status, data } = await reply; return [status, data?.error] }
  const long = phone => code(phone.post('/api/input', { connection: phone.connection, round: house.state().stageNumber, n: 1_000_000, x: null, y: null, button: 0, more: Array(41).fill(0) }))
  assert.deepEqual([await long(camera), await long(other)], [[400, 'invalid-input'], [400, 'invalid-input']], 'over 40 numbers are only for a game with "body"')
  assert.deepEqual(await code(other.picture()), [409, 'not-camera'])
  assert.deepEqual(await code(other.picture(undefined, { connection: camera.connection })), [409, 'replaced'], 'with the camera’s connection and its own cookie')
  assert.deepEqual(await code(camera.picture(undefined, { headers: { Cookie: '' } })), [401, 'cookie-required'])
  assert.deepEqual(await code(camera.picture(undefined, { headers: { Cookie: `__Host-hafagame=${'x'.repeat(43)}` } })), [409, 'not-joined'])
  assert.deepEqual(await code(camera.picture(undefined, { connection: 'made-up' })), [409, 'replaced'])
  for (const step of [-1, 1]) assert.deepEqual(await code(camera.picture(undefined, { round: house.state().stageNumber + step })), [409, 'old-round'])
  // A page from another address can't send one either, and there's nothing to read here.
  assert.deepEqual(await code(camera.picture(undefined, { headers: { Origin: 'https://elsewhere.example' } })), [403, 'origin-denied'])
  assert.deepEqual(await code(camera.picture(undefined, { headers: { 'Sec-Fetch-Site': 'cross-site' } })), [403, 'site-denied'])
  assert.deepEqual(await code(camera.picture(undefined, { headers: { Host: 'elsewhere.example' } })), [421, 'wrong-host'])
  assert.deepEqual(await code(call(house.games.origin, camera.address(), { method: 'GET', headers: { Cookie: camera.cookie } })), [405, 'method-denied'])
  assert.deepEqual(await code(camera.picture(undefined, { path: '/api/mirror' })), [404, 'not-found'])
  assert.deepEqual(tv.heard, [])
  assert.equal((await camera.picture()).status, 200)

  // The other phone can't take it away.
  assert.deepEqual(await code(other.picture(Buffer.alloc(0))), [409, 'not-camera'])
  assert.equal((await house.get(tv.heard.at(-1).src)).status, 200)

  // The camera goes from one phone to the other, and the right to send with it.
  assert.equal((await camera.act('camera', { on: 'no' })).status, 200)
  assert.deepEqual(await code(camera.picture()), [409, 'not-camera'])
  assert.equal((await other.act('camera', { on: 'soon' })).status, 200)
  assert.deepEqual(await code(camera.picture()), [409, 'not-camera'])
  assert.equal((await other.picture()).status, 200)
})

test('a body game has the same camera: its seat sends the picture and the long numbers, and no other does', LIMIT, async t => {
  const house = await openHouse(t, { game: 'reach', begin: false })
  const { camera, other } = house
  const code = async reply => { const { status, data } = await reply; return [status, data?.error] }
  let n = 0
  // The longest numbers there may be: they fit.
  const numbers = (phone, more = Array(72).fill(-1000)) => code(phone.post('/api/input', { connection: phone.connection, round: house.state().stageNumber, n: ++n, x: null, y: null, button: 0, more }))
  assert.deepEqual([await code(camera.picture()), await numbers(camera)], [[409, 'not-camera'], [400, 'invalid-input']], 'before the game')
  await house.startCamera()
  await house.show()
  assert.deepEqual(await code(other.picture()), [409, 'not-camera'])
  assert.equal((await camera.act('camera', { on: 'yes' })).status, 200)
  await house.show()
  assert.deepEqual(await numbers(camera), [200, undefined])
  assert.deepEqual(await numbers(camera, Array(73).fill(0)), [400, 'invalid-input'])
  assert.deepEqual(await numbers(other), [409, 'not-camera'])
  assert.deepEqual(await numbers(other, Array(40).fill(0)), [200, undefined], 'as in every live game')
  assert.equal((await camera.act('camera', { on: 'no' })).status, 200)
  assert.deepEqual([await code(camera.picture()), await numbers(camera)], [[409, 'not-camera'], [409, 'not-camera']])
})

const largePose = [133, 50, ...newCamera()(PEOPLE.stand()).slice(10, 36), ...Array(26).fill(-1)]
const largeHeaders = { 'X-Hafa-Pose': largePose.join(',') }
const codeOf = async reply => { const { status, data } = await reply; return [status, data?.error] }

test('only a declared game takes a large JPEG, with a bounded same-capture outline', LIMIT, async t => {
  const house = await openHouse(t, { game: 'reach' })
  const wide = makePicture({ width: 640, height: 480 })
  const tall = makePicture({ width: 480, height: 640 })
  assert.ok(wide.length < MIRROR_MAX_BYTES, 'test the dimensions apart from the byte limit')
  for (const jpeg of [wide, tall]) {
    assert.equal(cleanPicture(jpeg), null)
    assert.deepEqual(cleanPicture(jpeg, true), jpeg)
    assert.deepEqual(await codeOf(house.camera.picture(jpeg, { headers: largeHeaders })), [400, 'invalid-picture'])
  }
  assert.equal(cleanPicture(makePicture(), true), null)
  const middle = makePicture({ beside: [part(0xfe, Buffer.alloc(MIRROR_MAX_BYTES))] })
  assert.deepEqual(await codeOf(house.camera.picture(middle)), [413, 'body-too-large'])
  await house.show()
  for (const header of [undefined, '1,2,3', largePose.with(0, 0).join(','), largePose.with(1, 751).join(','),
    largePose.with(3, -1).join(','), largePose.with(3, 101).join(','), largePose.with(2, '80.1').join(',')]) {
    assert.equal(readPicturePose(header), null)
  }
  assert.deepEqual(readPicturePose(largeHeaders['X-Hafa-Pose']), { wide: 133, age: 50, joints: largePose.slice(2) })
})

test('large pictures stay with the signed TV, on the exact pose and the current camera connection', LIMIT, async t => {
  const house = await openHouse(t, { game: 'silly' })
  const { camera, other, tv, games, state } = house
  const far = []
  games.hub.letFarIn({ watching: () => true, picture: (event, json) => far.push(event, json), note: () => false, published() {}, newRoom() {} })
  const sized = (shade, beside) => makePicture({ width: 640, height: 480, shade, beside })
  const first = sized(75, [part(0xe1, 'Exif: synthetic words')])
  assert.deepEqual(await codeOf(camera.picture(first, { headers: largeHeaders })), [409, 'old-round'], 'setup has no large feed')
  assert.equal((await camera.act('camera', { on: 'yes' })).status, 200)
  assert.deepEqual(await codeOf(camera.picture(first, { headers: largeHeaders })), [409, 'old-round'], 'calibration has no large feed')
  assert.equal((await camera.command({ type: 'skip', stage: state().stageNumber })).status, 200)
  let input = 0
  const push = newCamera()
  const timer = setInterval(() => void camera.post('/api/input', { connection: camera.connection, round: state().stageNumber, n: ++input,
    button: 0, x: null, y: null, more: push(PEOPLE.stand()) }).catch(() => {}), 55)
  t.after(() => clearInterval(timer))
  assert.equal(state().game.state.step, 'play')
  await until(() => camera.view.panel?.body?.picture === 'large', 'camera capability')
  assert.equal(other.view.panel?.body?.picture, undefined)
  assert.deepEqual(await codeOf(other.picture(first, { headers: largeHeaders })), [409, 'not-camera'])
  assert.deepEqual(await codeOf(other.picture(first, { connection: camera.connection, headers: largeHeaders })), [409, 'replaced'])
  assert.deepEqual(await codeOf(camera.picture(first)), [400, 'invalid-picture'])
  assert.deepEqual(await codeOf(camera.picture(Buffer.alloc(LARGE_PICTURE_MAX_BYTES + 1), { headers: largeHeaders })), [413, 'body-too-large'])

  const localCamera = state().players.find(player => player.id === camera.id)
  assert.deepEqual(games.hub.mirror(localCamera.tokenHash, { connection: camera.connection, round: state().stageNumber, n: 1000 }, first),
    { ok: false, status: 409, code: 'old-round' }, 'the hub must not commit large bytes without their matching capture')

  const show = async (jpeg, pose = largeHeaders) => {
    const heard = tv.heard.length
    assert.equal((await camera.picture(jpeg, { headers: pose })).status, 200)
    await until(() => tv.heard.length > heard && tv.heard.at(-1).src, 'large picture for this TV')
    return tv.heard.at(-1)
  }
  const one = await show(first)
  assert.deepEqual(one.joints, largePose.slice(2))
  assert.equal(one.round, state().stageNumber)
  assert.equal(one.wide, 133)
  assert.ok(one.age >= 50)
  const got = await house.get(one.src)
  assert.deepEqual(got.bytes, sized(75), 'nothing beside the pixels survives')
  assert.equal(got.headers['cache-control'], 'no-store')
  for (const phone of [camera, other]) assert.equal((await call(games.origin, one.src, { method: 'GET', headers: { Cookie: phone.cookie } })).status, 404)
  assert.equal((await house.get(one.src, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 404)

  const revised = largePose.with(2, 37)
  const two = await show(sized(140), { 'X-Hafa-Pose': revised.join(',') })
  const probe = phone => phone.picture(Buffer.alloc(0), { headers: { 'X-Hafa-Picture-Check': '1' } })
  assert.deepEqual(await codeOf(probe(other)), [409, 'not-camera'])
  assert.deepEqual(await codeOf(probe(camera)), [429, 'picture-wait'])
  assert.deepEqual(await codeOf(camera.picture(sized(190), { headers: largeHeaders })), [429, 'picture-wait'])

  await house.isGone(one.src, 'a new JPEG must never be paired with the previous outline')
  assert.deepEqual(two.joints, revised.slice(2))
  const nonce = two.src.split('/')[2]
  for (const text of [camera.sent.join(''), other.sent.join(''), far.join(''), JSON.stringify(house.reports),
    JSON.stringify(tv.view), JSON.stringify(state(), (_, value) => value instanceof Map ? [...value] : value)]) {
    assert.doesNotMatch(text, /mirror|Exif: synthetic words|"type":"Buffer"/)
    assert.ok(!text.includes(nonce))
  }

  assert.equal((await house.get(two.src)).status, 200)
  assert.deepEqual(await codeOf(probe(camera)), [200, undefined])
  assert.deepEqual(await codeOf(camera.picture(sized(90), { headers: { 'X-Hafa-Picture-Check': '1' } })), [400, 'invalid-picture'],
    'the readiness check cannot carry bytes even when the camera may send a picture')
  assert.deepEqual(await codeOf(camera.picture(Buffer.alloc(0), {
    round: state().stageNumber - 1, headers: { 'X-Hafa-Picture-Check': '1' },
  })), [409, 'old-round'])
  assert.equal((await house.get(two.src)).status, 200, 'a readiness check does not clear the picture')
  for (const ms of [50, 150, 300]) {
    const shot = sized(ms % 127)
    const waiting = await show(shot)
    await delay(ms)
    assert.deepEqual((await house.get(waiting.src)).bytes, shot, `the signed TV gets the picture after ${ms} ms`)
  }
  assert.equal((await camera.picture(Buffer.alloc(0))).status, 200, 'Outline only')
  await house.isGone(two.src, 'the newest went away')
  await until(() => tv.heard.at(-1).n === 0, 'outline only on the TV')
  const three = await show(sized(45))
  assert.equal((await camera.command({ type: 'skip', stage: state().stageNumber })).status, 200)
  await house.isGone(three.src, 'results have no JPEG')
  assert.deepEqual(await codeOf(camera.picture(first, { headers: largeHeaders })), [409, 'old-round'])
})

test('the large picture takes nothing from a shared or unknown network', LIMIT, async t => {
  for (const sharedPeer of ['127.0.0.1', null]) {
    const { camera, tv, state } = await openHouse(t, { game: 'silly', sharedPeer })
    assert.equal((await camera.act('camera', { on: 'yes' })).status, 200)
    assert.equal((await camera.command({ type: 'skip', stage: state().stageNumber })).status, 200)
    assert.equal(state().game.state.step, 'play')
    assert.deepEqual(await codeOf(camera.picture(Buffer.alloc(0), { headers: { 'X-Hafa-Picture-Check': '1' } })), [403, 'home-only'])
    assert.deepEqual(await codeOf(camera.picture(Buffer.alloc(0))), [403, 'home-only'])
    assert.deepEqual(await codeOf(camera.picture(makePicture({ width: 640, height: 480 }), { headers: largeHeaders })), [403, 'home-only'])
    assert.deepEqual(tv.heard, [])
  }
})

test('without Pier Run, and in it before anybody is the camera, no phone may send one', LIMIT, async t => {
  const house = await openHouse(t, { begin: false })
  const { camera } = house
  assert.equal((await camera.picture()).data.error, 'not-camera')
  await camera.command({ type: 'start-game', game: 'pier', stage: house.state().stageNumber })
  assert.equal((await camera.picture()).data.error, 'not-camera')
  await camera.act('thumb')
  assert.equal((await camera.picture()).data.error, 'not-camera', 'a thumb is no camera')
})

test('only from the home network: a phone with the shared address is refused, and so is everybody where that address isn’t known', LIMIT, async t => {
  // As the server really starts: here every phone has the server's own address, like the ones over Tailscale.
  const house = await openHouse(t, { sharedPeer: null })
  assert.deepEqual([house.games.guestHost, (await house.camera.picture()).data], ['127.0.0.1', { error: 'home-only' }])
  assert.equal((await house.camera.picture()).status, 403)
  assert.equal((await house.camera.picture(Buffer.alloc(0))).status, 403, 'and it can ask without a picture')
  assert.deepEqual(house.tv.heard, [])
  // The rest of the game goes on for it.
  assert.equal((await house.camera.act('camera', { on: 'yes' })).status, 200)

  const party = await startFixtureServer({ restartDelayMs: null })
  t.after(() => party.close())
  const reply = await fetch(`${party.guestUrl}/api/mirror?connection=a&round=1&n=1`, {
    method: 'POST', body: makePicture(), headers: { 'Content-Type': 'image/jpeg', Cookie: `hafagame=${'x'.repeat(43)}` },
  })
  assert.deepEqual([reply.status, await reply.json()], [403, { error: 'home-only' }])
})

test('only this TV’s page can read it', LIMIT, async t => {
  const house = await openHouse(t)
  const { tv, camera } = house
  const src = await house.show()
  const [, , name] = src.split('/')
  const { games } = house
  // Another phone in the room, which knows the address: the phones' own port hasn't got it, and the TV's port talks to the TV alone.
  assert.equal((await call(games.origin, src, { method: 'GET', headers: { Cookie: house.other.cookie } })).status, 404)
  assert.equal((await call(games.origin, src, { method: 'GET', headers: { Cookie: camera.cookie } })).status, 404)
  const asked = async peer => {
    const reply = { status: 0, bytes: null }
    const socket = { encrypted: true, remoteAddress: peer, destroy() {} }
    const res = { socket, setHeader() {}, writeHead(status) { reply.status = status }, end(bytes) { reply.bytes = bytes } }
    await games.screenController({ url: src, method: 'GET', headers: { host: new URL(games.screenOrigin).host }, socket, complete: true }, res, { peer })
    return reply
  }
  assert.equal((await asked('127.0.0.1')).status, 200)
  assert.deepEqual(await asked('127.0.0.2'), { status: 404, bytes: '' })
  // A page from another address, open on the TV.
  for (const site of ['cross-site', 'same-site', 'none']) assert.equal((await house.get(src, { headers: { 'Sec-Fetch-Site': site } })).status, 404, site)
  assert.equal((await house.get(src, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200)
  assert.equal((await house.get(src, { headers: { Host: 'elsewhere.example' } })).status, 404)
  for (const method of ['HEAD', 'POST', 'DELETE']) assert.equal((await house.get(src, { method })).status, 404, method)
  // Somebody who guesses.
  for (const wrong of [`/mirror/${'0'.repeat(32)}/1`, `/mirror/${name}`, `/mirror/${name}/2`, `/mirror/${name}/0`, `${src}?x=1`, '/mirror/1', '/mirror/']) {
    assert.equal((await house.get(wrong)).status, 404, wrong)
  }
  assert.equal((await house.get(src)).status, 200)

  // A second page on the TV takes over the stream. The first one's address is worth nothing from then on.
  const second = await house.openTv()
  await house.isGone(src, 'the page before')
  assert.equal((await camera.picture()).status, 200)
  await until(() => second.heard.length > 0, 'the second page to hear')
  assert.notEqual(second.heard[0].src.split('/')[2], name)
  assert.equal(tv.heard.filter(({ n }) => n > 0).length, 1, 'the first page hears no more')
  assert.equal((await house.get(second.heard[0].src)).status, 200)
})

test('only the newest: an old number gets the newest, never an older one, and one that comes late isn’t taken', LIMIT, async t => {
  const house = await openHouse(t)
  const { camera } = house
  const old = await house.show(makePicture({ shade: 60 }))
  const newest = makePicture({ shade: 180 })
  const src = await house.show(newest)
  assert.notEqual(src, old)
  assert.deepEqual((await house.get(src)).bytes, newest)
  assert.deepEqual((await house.get(old)).bytes, newest)
  assert.equal((await house.get(src.replace(/\d+$/, '99'))).status, 404, 'one that isn’t there yet')
  for (const n of [1, camera.n]) {
    const late = await camera.picture(makePicture({ shade: 10 }), { n })
    assert.deepEqual([late.status, late.data.error], [409, 'old-number'])
  }
  assert.deepEqual((await house.get(src)).bytes, newest)
})

test('only so big, only so often, only a JPEG, and the moves go on meanwhile', LIMIT, async t => {
  const house = await openHouse(t)
  const { camera, tv } = house
  await camera.act('camera', { on: 'yes' })
  const code = async reply => { const { status, data } = await reply; return [status, data?.error] }
  assert.deepEqual(await code((await camera.startPicture({ bytes: Buffer.alloc(MIRROR_MAX_BYTES + 1) })).answered), [413, 'body-too-large'], 'before it’s sent')
  assert.deepEqual(await code(camera.picture(undefined, { headers: { 'Content-Type': 'application/json' } })), [415, 'jpeg-required'])
  assert.deepEqual(await code(camera.picture(undefined, { headers: { 'Content-Encoding': 'gzip' } })), [415, 'jpeg-required'])
  assert.deepEqual(await code(camera.picture(Buffer.from('not a picture'))), [400, 'invalid-picture'])
  assert.deepEqual(await code(camera.picture(makePicture({ width: 640, height: 480 }))), [400, 'invalid-picture'])
  assert.deepEqual(await code((await camera.startPicture({ headers: { 'Transfer-Encoding': 'chunked' } })).answered), [411, 'length-required'])
  assert.deepEqual(tv.heard, [])

  await delay(1_100)
  const round = house.state().stageNumber
  const agent = new Agent({ keepAlive: true, maxSockets: 3 }) // A phone may have 16 connections in all.
  t.after(() => agent.destroy())
  const pictures = Promise.all(Array.from({ length: 40 }, () => camera.picture(undefined, { agent })))
  const moves = []
  for (let n = 1; n <= 10; n++) {
    moves.push((await camera.post('/api/input', { connection: camera.connection, round, n, x: null, y: null, button: 0, more: [0, 0, 0, 0, 0, 0, 40] })).status)
  }
  assert.deepEqual([...new Set(moves)], [200])
  const said = (await pictures).map(({ status }) => status)
  // One that was overtaken on the way is refused for that.
  assert.ok(said.filter(status => status !== 429).length <= MIRROR_PER_SEC_LIMIT * 2)
  assert.ok(said.includes(200) && said.includes(429))
})

// ---------------------------------------------------------------- gone

test('it’s gone as soon as the camera is off, "Outline only" is chosen, the round or the game is over, or the seat is', { timeout: 180_000 }, async t => {
  const cases = {
    'the camera is off': ({ camera }) => camera.act('camera', { on: 'no' }),
    'Outline only': ({ camera }) => camera.picture(Buffer.alloc(0)),
    'Outline only, and off before the next frame': async ({ camera }) => {
      await camera.picture(Buffer.alloc(0))
      return camera.act('camera', { on: 'no' })
    },
    'the next round': ({ camera, state }) => camera.command({ type: 'skip', stage: state().stageNumber }),
    'the game is stopped': ({ camera, state }) => camera.command({ type: 'stop-game', game: 'pier', stage: state().stageNumber }),
    'they leave': ({ camera }) => camera.command({ type: 'leave' }),
    'they are taken out': ({ camera, other }) => other.command({ type: 'remove-player', targetPlayerId: camera.id }),
    'their page is closed': ({ camera }) => camera.stream.destroy(),
    'their page is open twice': ({ camera }) => camera.listen(),
    'the TV’s page is closed': ({ tv }) => tv.stream.destroy(),
    'End game on the TV': ({ server }) => server.sign('End game'),
    'the TV is gone': ({ games }) => games.screenController.handleDaemonDisconnect(),
    'the room is closed': ({ games }) => games.hub.closeRoom('test'),
  }
  for (const [why, end] of Object.entries(cases)) {
    await t.test(why, async t => {
      const house = await openHouse(t)
      if (why === 'they are taken out') await house.camera.command({ type: 'let-choose', targetPlayerId: house.other.id })
      await house.camera.act('camera', { on: 'yes' })
      const src = await house.show()
      assert.equal((await house.get(src)).status, 200)
      const { hub } = house.games
      const ask = readTvAddress(src)
      assert.ok(hub.screenMirror(ask))
      const reply = await end(house)
      if (reply?.status) assert.equal(reply.status, 200, JSON.stringify(reply.data))
      // The TV hears it without anybody asking for the picture again.
      if (['the camera is off', 'Outline only', 'Outline only, and off before the next frame', 'the next round', 'the game is stopped', 'they leave', 'they are taken out'].includes(why)) {
        await until(() => house.tv.heard.at(-1).n === 0, 'the TV to hear it', 1_000)
        assert.deepEqual(house.tv.heard.at(-1), { n: 0 })
      }
      await until(() => hub.screenMirror(ask) === null, why, 1_000)
      await house.get(src).then(({ status }) => assert.equal(status, 404), () => {}) // Or nobody answers there any more.
    })
  }
})

test('it’s gone when nothing new came for 2 s, and an address from before is worth nothing when there are pictures again', LIMIT, async t => {
  const house = await openHouse(t)
  const src = await house.show()
  await delay(MIRROR_QUIET_MS / 2)
  assert.equal((await house.get(src)).status, 200)
  await until(() => house.tv.heard.at(-1).n === 0, 'none', 4_000)
  await house.isGone(src, '2 s')
  const next = await house.show()
  assert.notEqual(next.split('/')[2], src.split('/')[2])
  await house.isGone(src, 'an old address')
  assert.equal((await house.get(next)).status, 200)
})

test('one that’s still on its way when the camera goes off, or "Outline only" is chosen, isn’t taken any more', LIMIT, async t => {
  const house = await openHouse(t)
  const { camera, tv } = house
  let picture = await camera.startPicture()
  assert.equal((await camera.picture(Buffer.alloc(0))).status, 200)
  assert.equal((await picture.finish()).data.error, 'old-number')
  picture = await camera.startPicture()
  assert.equal((await camera.act('camera', { on: 'no' })).status, 200)
  assert.equal((await picture.finish()).data.error, 'not-camera')
  assert.deepEqual(tv.heard, [])
  // One that stops halfway is given up.
  assert.equal((await camera.act('camera', { on: 'soon' })).status, 200)
  assert.equal((await (await camera.startPicture()).answered).status, 408)
  assert.deepEqual(tv.heard, [])
  assert.equal((await camera.picture()).status, 200, 'and the next one is fine')
})

test('without the TV’s page no picture is taken', LIMIT, async t => {
  const house = await openHouse(t)
  house.tv.stream.destroy()
  await until(() => !house.games.hub.hasScreenStream(), 'the page to be gone')
  const { status, data } = await house.camera.picture()
  assert.deepEqual([status, data.error], [409, 'no-tv'])
  assert.equal((await house.camera.picture(Buffer.alloc(0))).data.error, 'no-tv', 'and it can ask without a picture')
})

test('whoever watches from far away gets the frames of the round and no word of the picture', LIMIT, async t => {
  const house = await openHouse(t)
  const far = []
  house.games.hub.letFarIn({ watching: () => true, picture: (event, json) => far.push(event, json), note: () => false, published() {}, newRoom() {} })
  await house.camera.act('camera', { on: 'yes' })
  await house.show()
  await until(() => far.filter(event => event === 'frame').length > 5, 'frames')
  assert.deepEqual([...new Set(far.filter((_, i) => i % 2 === 0))].sort(), ['frame', 'scene'])
  assert.ok(!far.join('').includes('mirror'))
})

// ---------------------------------------------------------------- in real browsers

// Both ends as short as they can be. The real ones do the same: games/README.md, "The camera's picture on the TV".
const PHONE_END = `(async () => {
  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(answer => answer.json())
  let connection = null, round = null, n = 0
  const act = on => post('/api/do', { type: 'act', action: 'camera', fields: { on }, connection, stage: round })
  await post('/api/session', {})
  await post('/api/join', { code: CODE, avatar: 'avatar-01' })
  const stream = new EventSource('/api/stream')
  stream.addEventListener('connection', event => { connection = JSON.parse(event.data).connection })
  stream.addEventListener('state', event => { round = JSON.parse(event.data).stageNumber })
  while (!connection || round === null) await new Promise(done => setTimeout(done, 20))
  await post('/api/do', { type: 'start-game', game: 'pier', connection, stage: round })
  await new Promise(done => setTimeout(done, 200))
  await act('soon')
  const canvas = new OffscreenCanvas(240, 320)
  window.send = async color => {
    const g = canvas.getContext('2d')
    g.fillStyle = color
    g.fillRect(0, 0, 240, 320)
    const body = color ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.55 }) : null
    const answer = await fetch('/api/mirror?connection=' + connection + '&round=' + round + '&n=' + ++n,
      { method: 'POST', body, headers: body ? { 'Content-Type': 'image/jpeg' } : {}, credentials: 'same-origin', cache: 'no-store' })
    return answer.status
  }
  return 'ready'
})()`
const TV_END = `(() => {
  window.color = null
  const Real = EventSource
  window.EventSource = class extends Real {
    constructor(...all) {
      super(...all)
      this.addEventListener('mirror', event => {
        const { n, src } = JSON.parse(event.data)
        if (n === 0) { window.color = null; return }
        const image = new Image()
        image.onload = () => {
          const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')
          g.drawImage(image, 0, 0, 1, 1)
          const [red, green] = g.getImageData(0, 0, 1, 1).data
          window.color = image.width + 'x' + image.height + (red > green ? ' red' : ' green')
        }
        image.src = src
      })
    }
  }
})()`

test('a real phone page sends it and the real TV page draws it, under the rules both pages have', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] })
  if (!browser) return t.skip('no Chrome')
  const server = await startTvServer({ moduleDirs: [MODULES_DIR], options: { howToMs: 0, sharedPeer: ELSEWHERE } })
  t.after(() => server.close())
  const { hub, origin, screenOrigin } = server.games
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: TV_END })
  await tv.send('Page.navigate', { url: `${screenOrigin}/` })
  await until(() => {
    if (server.said.length > 1) server.matched()
    return hub.getRoom()
  }, 'the room')
  await until(() => hub.hasScreenStream(), 'the TV page')
  const phone = await browser.page({ width: 390, height: 844, url: `${origin}/app.css` })
  await phone.until(`location.origin === '${origin}'`, 'an address of the phones')
  assert.equal(await phone.run(PHONE_END.replace('CODE', JSON.stringify(hub.getRoom().getState().code))), 'ready')
  for (const color of ['red', 'green']) {
    // Again and again, as the real one does: on a busy computer one alone may be 2 s old before it's looked for.
    let sent = 0
    while (await tv.run('color') !== `240x320 ${color}`) {
      assert.ok(sent++ < 50, `${color} never came`)
      assert.equal(await phone.run(`send('${color}')`), 200)
      await delay(150)
    }
  }
  assert.equal(await phone.run('send(null)'), 200)
  await tv.until('color === null', 'nothing', 1_500)
})

// ---------------------------------------------------------------- without a server

const PLAYER = { id: 'p1', connected: true, connectionId: 'c1' }
const STATE = { status: 'playing', stageNumber: 4, game: { kind: 'pier', state: { camera: 'p1' } }, players: [PLAYER], remotes: [] }
const ASK = { connection: 'c1', round: 4, n: 1 }

test('a player from far away is never the one who sends it, whatever the game says', () => {
  const mirror = createMirror({ now: () => 0, here: () => true, changed() {}, autoTimer: false })
  assert.equal(mirror.refuse(STATE, PLAYER, ASK), null)
  assert.equal(mirror.refuse(STATE, { ...PLAYER, far: true }, ASK), 'not-camera')
  const game = { kind: 'silly', state: { camera: PLAYER.id, on: true, step: 'play' } }
  const large = { ...STATE, game, games: new Map([['silly', { body: { sit: true, mirror: 'large' } }]]) }
  assert.equal(mirror.refuse(large, PLAYER, ASK), null)
  assert.equal(mirror.refuse(large, { ...PLAYER, far: true }, ASK), 'not-camera')
  assert.equal(mirror.off(large, { ...PLAYER, far: true }, ASK), 'not-camera')
  assert.equal(mirror.refuse({ ...STATE, game: { ...STATE.game, kind: 'dots' } }, PLAYER, ASK), 'not-camera')
  assert.equal(mirror.refuse({ ...STATE, status: 'results' }, PLAYER, ASK), 'not-camera')
})

test('large pictures wait for their exact TV fetch, or 400 ms if the TV misses them', () => {
  const pose = readPicturePose(largeHeaders['X-Hafa-Pose'])
  const game = { kind: 'silly', state: { camera: PLAYER.id, on: true, step: 'play' } }
  const state = { ...STATE, game, games: new Map([['silly', { body: { mirror: 'large' } }]]) }
  let at = 0
  const mirror = createMirror({ now: () => at, here: () => true, changed() {}, autoTimer: false, newName: () => 'a' })
  for (const wait of [50, 150, 300, 400]) {
    for (let i = 1; i <= 4; i++) {
      const jpeg = makePicture({ width: 640, height: 480, shade: i * 41 })
      mirror.keep(PLAYER, { ...ASK, n: i }, jpeg, pose)
      const { n } = mirror.news()
      assert.ok(mirror.waiting())
      assert.equal(mirror.find({ name: 'wrong', number: n }), null)
      assert.equal(mirror.find({ name: 'a', number: n - 1 }), null)
      at += wait - 1
      assert.ok(mirror.waiting())
      at++
      if (wait < 400) assert.deepEqual(mirror.find({ name: 'a', number: n }), jpeg)
      assert.equal(mirror.waiting(), false)
    }
    for (const field of ['closed', 'turning']) {
      const changed = { ...state, game: { ...game, state: { ...game.state, [field]: true } } }
      mirror.keep(PLAYER, ASK, makePicture(), pose)
      assert.equal(mirror.refuse(changed, PLAYER, { ...ASK, n: 9 }), 'old-round')
      mirror.check(changed)
      assert.equal(mirror.has(), false, field)
    }
    mirror.keep(PLAYER, ASK, makePicture(), pose)
    mirror.check({ ...state, players: [{ ...PLAYER, connectionId: 'replacement' }] })
    assert.equal(mirror.has(), false, 'a replacement connection clears the JPEG')
  }
})

test('every look at the room drops a picture that isn’t the camera’s any more, and after 2 s it goes by itself', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let time = 0
  const said = []
  const mirror = createMirror({ now: () => time, here: () => true, changed: gone => said.push(gone), newName: () => 'a' })
  const isThere = () => mirror.find({ name: 'a', number: 1 }) !== null
  mirror.keep(PLAYER, ASK, makePicture())
  mirror.check(STATE)
  assert.ok(isThere())
  t.mock.timers.tick(1_999)
  assert.ok(isThere())
  t.mock.timers.tick(1)
  assert.ok(!isThere())
  assert.deepEqual(said, [false, true])
  for (const state of [
    undefined, { ...STATE, status: 'results' }, { ...STATE, stageNumber: 5 }, { ...STATE, players: [] },
    { ...STATE, game: { kind: 'pier', state: { camera: null } } }, { ...STATE, game: { kind: 'pier', state: { camera: 'p2' } } }, { ...STATE, game: { kind: 'dots', state: { camera: 'p1' } } },
    { ...STATE, players: [{ ...PLAYER, connected: false }] }, { ...STATE, players: [{ ...PLAYER, connectionId: 'c2' }] },
  ]) {
    mirror.keep(PLAYER, ASK, makePicture())
    assert.ok(isThere())
    mirror.check(state)
    assert.ok(!isThere(), JSON.stringify(state))
  }
  // With a clock that jumped while no timer ran.
  mirror.keep(PLAYER, ASK, makePicture())
  time += 2_000
  mirror.check(STATE)
  assert.ok(!isThere())
})

test('a page on the TV that hasn’t shown yet that it’s the real one gets no picture', async () => {
  const origin = new URL('https://games.example.test:8757')
  const asked = []
  const controller = createTvScreenController({ getOrigin: () => origin, hub: { screenMirror: ask => { asked.push(ask); return makePicture() } }, autoTimer: false })
  controller.handleDaemonMessage({ type: 'open', attempt: '1', tv: '192.0.2.77' })
  let status = 0
  const socket = { encrypted: true, destroy() {} }
  const res = { socket, setHeader() {}, writeHead(code) { status = code }, end() {} }
  await controller({ url: `/mirror/${'a'.repeat(32)}/1`, method: 'GET', headers: { host: origin.host }, socket, complete: true }, res, { peer: '192.0.2.77' })
  assert.deepEqual([status, asked], [404, []])
})
