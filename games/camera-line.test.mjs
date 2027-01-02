// Who gets a line for the camera's large picture, and when it ends. The picture itself never comes by here: games/stage/camera-picture.test.mjs.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { networkInterfaces } from 'node:os'
import test from 'node:test'
import { ROUND_NUMBERS, createCameraLine, readLineAddress, showsPeople } from './camera-line.mjs'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, SAMPLES_DIR } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'

const OFFER = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 192.0.2.7\r\na=candidate:1 1 udp 100 made-up.local 39001 typ host\r\na=candidate:2 1 udp 90 192.0.2.99 39002 typ host\r\na=ice-ufrag:abcd\r\n'

test('the address says which connection, and whether it is the house camera', () => {
  assert.deepEqual(readLineAddress('/api/live?connection=ab-1'), { connection: 'ab-1' })
  assert.deepEqual(readLineAddress('/api/camera/live?connection=ab-1'), { connection: 'ab-1', house: true })
  for (const path of ['/api/live', '/api/live?connection=', '/api/live?connection=a&x=1', `/api/live?connection=${'a'.repeat(65)}`, '/api/mirror?connection=a', '/api/lives?connection=a']) assert.equal(readLineAddress(path), null, path)
})

const games = new Map([['shapes', { body: { sit: true, mirror: 'live' } }], ['reach', { body: { sit: true } }]])
const room = ({ kind = 'shapes', camera = 'a', connected = true, connectionId = 'c1', far = false } = {}) => ({
  status: 'playing', remotes: [], games, game: kind && { kind, state: { camera, on: true } }, seats: [], players: [{ id: 'a', connected, connectionId, colorSlot: 0, ...(far && { far: true }) }, { id: 'b', connected: true, connectionId: 'c2', colorSlot: 1 }],
})

test('only a game that shows people as they are has one', () => {
  assert.equal(showsPeople(room()), true)
  assert.equal(showsPeople(room({ kind: 'reach' })), false)
  assert.equal(showsPeople(room({ kind: null })), false)
  assert.equal(showsPeople(null), false)
})

test('the line ends with its seat, its connection or the game, and a late answer to an old offer counts for nothing', async () => {
  for (const [what, next] of Object.entries({ camera: { camera: 'b' }, connection: { connectionId: 'c9' }, gone: { connected: false }, game: { kind: 'reach' }, closed: { kind: null } })) {
    const asked = [], line = createCameraLine({ here: () => true, ask: async offer => { asked.push(offer); return offer && 'answer' } })
    const state = room()
    assert.equal(await line.offer(state, state.players[0], { connection: 'c1' }, { sdp: 'x', peer: '192.0.2.7' }), 'answer')
    line.check(room())
    assert.equal(line.isOn(), true, what)
    line.check(room(next))
    assert.equal(line.isOn(), false, what)
    assert.deepEqual(asked, [{ sdp: 'x', peer: '192.0.2.7' }, null], what)
  }
  let answer
  const line = createCameraLine({ here: () => true, ask: offer => (offer ? new Promise(resolve => { answer = resolve }) : null) }), state = room()
  const waits = line.offer(state, state.players[0], { connection: 'c1' }, { sdp: 'x' })
  line.off() // "Outline only", while it was on its way.
  answer('answer')
  assert.equal(await waits, null)
  assert.equal(line.isOn(), false)
})

// The real server with the real game, a phone, and in place of Chrome whoever reads the stage's feed.
async function openHouse(t, { atHome = true, stage = '720', report } = {}) {
  const lan = Object.values(networkInterfaces()).flat().find(one => one.family === 'IPv4' && !one.internal)?.address ?? '127.0.0.1'
  let page = null
  const launch = async () => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('gone') }), exited = new Promise(resolve => child.once('gone', resolve))
    return { child, exited, pipe: { open: async url => { page = url }, close: async () => child.emit('gone') } }
  }
  const house = await startTvServer({ report, moduleDirs: [MODULES_DIR, SAMPLES_DIR], config: stage ? { stage } : {}, options: { howToMs: 0, sharedPeer: atHome ? '192.0.2.1' : '127.0.0.1', showOptions: { launch } } })
  t.after(() => house.close())
  await house.sign('focus')
  house.matched()
  const { hub, origin } = house.games, state = () => hub.getRoom().getState()
  await until(() => hub.getRoom(), 'the room')
  async function join(avatar) {
    const phone = { connection: null }, post = (path, body) => call(origin, path, { body, headers: phone.cookie ? { Cookie: phone.cookie } : {} })
    phone.cookie = String((await post('/api/session', {})).headers['set-cookie']).split(';')[0]
    await post('/api/join', { code: state().code, avatar })
    const stream = await call(origin, '/api/stream', { method: 'GET', headers: { Cookie: phone.cookie } })
    t.after(() => stream.destroy())
    let text = ''
    stream.on('data', chunk => { phone.connection ??= /"connection":"([^"]+)"/.exec(text += chunk)?.[1] ?? null }).on('error', () => {})
    await until(() => phone.connection, "the phone's line")
    return Object.assign(phone, { post, line: (body, connection = phone.connection) => post(`/api/live?connection=${connection}`, body),
      does: body => post('/api/do', { connection: phone.connection, stage: state().stageNumber, ...body }) })
  }
  const [camera, other] = [await join(DEFAULT_AVATARS[0]), await join(DEFAULT_AVATARS[1])]
  const start = async game => {
    page = null
    assert.equal((await camera.does({ type: 'start-game', game })).status, 200)
    if (stage) await until(() => page, 'the page')
    assert.equal((await camera.does({ type: 'act', action: 'camera', fields: { on: 'yes' } })).status, 200)
  }
  // What the page on the Mac hears, and what it answers.
  async function listen({ answers = true } = {}) {
    const heard = [], stop = new AbortController(), url = page
    t.after(() => stop.abort())
    const res = await fetch(url + 'feed', { signal: stop.signal })
    void (async () => {
      let text = ''
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        const parts = (text += chunk).split('\n\n')
        text = parts.pop()
        for (const part of parts) {
          const [, event, data] = /event: (\w+)\ndata: (.*)$/s.exec(part) ?? []
          if (event !== 'camera') continue
          const { n, sdp } = JSON.parse(data)
          heard.push(sdp)
          if (sdp && answers) void fetch(url + 'camera', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin }, body: JSON.stringify({ n, sdp: OFFER.replace('abcd', 'page') }) }).catch(() => {})
        }
      }
    })().catch(() => {})
    await until(() => hub.getRoom(), 'the feed')
    return heard
  }
  return { house, hub, state, camera, other, start, listen, lan }
}

test('the camera at home gets the answer of the page that draws, each address made the other end\'s own, and nobody else does', { timeout: 60_000 }, async t => {
  const { camera, other, start, listen } = await openHouse(t)
  await start('shapes')
  const heard = await listen()
  assert.deepEqual([(await other.line({ sdp: OFFER })).status, (await other.line({ off: true })).status], [409, 409])
  assert.equal((await camera.line({ sdp: OFFER }, 'made-up')).status, 409)
  assert.deepEqual([(await camera.line({})).status, heard], [400, []])
  const { status, data } = await camera.line({ sdp: OFFER })
  assert.equal(status, 200, JSON.stringify(data))
  assert.match(data.sdp, /ice-ufrag:page/)
  assert.equal(heard.length, 1)
  for (const [sdp, who] of [[heard[0], 'the page'], [data.sdp, 'the phone']]) {
    assert.match(sdp, /m=application/)
    assert.match(sdp, /a=candidate:1 1 udp 100 127\.0\.0\.1 39001 typ host/, who)
    assert.doesNotMatch(sdp, /192\.0\.2\.99|made-up/, 'no address that somebody made up')
  }
  await new Promise(resolve => setTimeout(resolve, 1_100)) // Only so many a second.
  assert.equal((await camera.line({ off: true })).status, 200)
  await until(() => heard.length === 2, 'the end of it')
  assert.equal(heard[1], null, '"Outline only": the page on the Mac forgets the picture too')
  assert.equal((await camera.line({ sdp: OFFER })).status, 200)
  await camera.does({ type: 'end-games' })
  await until(() => heard.at(-1) === null || heard.length >= 4, 'the end with the game').catch(() => {}) // The page itself may be gone first.
  assert.equal((await camera.line({ sdp: OFFER })).status, 409)
})

test('how a round went is in the log in whole numbers, and only the camera can say it', { timeout: 60_000 }, async t => {
  const said = [], { camera, other, start, listen } = await openHouse(t, { report: line => said.push(line) })
  await start('shapes')
  await listen()
  const round = ROUND_NUMBERS.map((_, i) => (i === 1 ? 0 : i))
  assert.equal((await other.line({ round })).status, 409)
  assert.equal((await camera.line({ round: ['a name'] })).status, 400)
  assert.equal((await camera.line({ round })).status, 200)
  assert.deepEqual(said.filter(line => /^gamesCamera/.test(line)), [`gamesCamera:shapes:round:${ROUND_NUMBERS.map((name, i) => `${name}=${i === 1 ? 'open' : i}`).join(':')}`])
})

test('no line from far away, without a page that draws, or for a game that shows nobody', { timeout: 60_000 }, async t => {
  for (const [options, game, status, error] of [[{ atHome: false }, 'shapes', 403, 'home-only'], [{ stage: null }, 'shapes', 409, 'no-stage'], [{ stage: null }, 'reach', 409, 'no-stage']]) {
    const { camera, start } = await openHouse(t, options)
    await start(game)
    const reply = await camera.line({ sdp: OFFER })
    assert.deepEqual([reply.status, reply.data.error], [status, error], game)
  }
})

test('the numbers of a round get to the log from a camera that gets no line, and nothing else does', { timeout: 60_000 }, async t => {
  for (const options of [{ atHome: false }, { stage: null }]) {
    const said = [], { camera, other, start } = await openHouse(t, { ...options, report: line => said.push(line) })
    await start('shapes')
    const round = ROUND_NUMBERS.map((_, i) => (i === 1 ? 2 : i)), status = async (who, body, connection) => (await who.line(body, connection)).status
    assert.equal(await status(other, { round }), 409)
    assert.equal(await status(camera, { round }, 'made-up'), 409)
    assert.equal(await status(camera, { round: ['a name'] }), 400)
    const isFar = options.atHome === false
    if (isFar) {
      assert.equal(await status(camera, { off: true }), 403)
      await new Promise(resolve => setTimeout(resolve, 1_100)) // Only so many a second.
      assert.equal(await status(camera, { sdp: OFFER }), 403)
    }
    assert.equal(await status(camera, { round }), 200)
    assert.equal(said.filter(line => /^gamesCamera:shapes:round:.*line=refused/.test(line)).length, 1)
  }
  const { camera, start } = await openHouse(t, { stage: null })
  await start('reach')
  assert.equal((await camera.line({ round: ROUND_NUMBERS.map(() => 0) })).status, 409, 'a game that shows nobody has no such round')
})
