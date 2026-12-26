import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { configFromEnv, startGames } from '../server.mjs'
import { openHouse } from '../test-far.mjs'
import { FAR_OPEN_NAME, FAR_SOCKET_NAME, MAX_LINES_AT_ONCE, MAX_LINES_A_SECOND, MAX_LINE_BYTES, startFarLink } from './link.mjs'

const KEY = 'c'.repeat(32)
const knock = { from: KEY, m: { knock: { name: 'Isaura', place: 'Mangotown', zone: null, avatar: null } } }

function folder(t, mode = 0o750) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-far-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const dir = join(top, 'far')
  mkdirSync(dir)
  chmodSync(dir, mode)
  return dir
}

async function until(done, what) {
  for (let tries = 0; tries < 300; tries++) {
    if (done()) return
    await delay(10)
  }
  throw new Error(`waited too long for ${what}`)
}

async function start(t, dir = folder(t), options = {}) {
  const house = await openHouse({ evening: false })
  const reports = []
  const link = await startFarLink({ dir, hub: house.hub, now: house.now, autoTimer: false, report: event => reports.push(event), ...options })
  t.after(() => link.close())
  async function connect() {
    const socket = createConnection(link.socketPath)
    const lines = []
    let rest = ''
    socket.on('data', chunk => {
      const parts = `${rest}${chunk}`.split('\n')
      rest = parts.pop()
      lines.push(...parts.map(part => JSON.parse(part)))
    })
    socket.on('error', () => {})
    await once(socket, 'connect')
    t.after(() => socket.destroy())
    return { socket, lines, say: line => socket.write(typeof line === 'string' ? line : `${JSON.stringify(line)}\n`) }
  }
  return { ...house, ...link, reports, connect }
}

test('the folder has to be closed and ours, and the socket is made for its group only', async t => {
  const { socketPath } = await start(t)
  const stat = lstatSync(socketPath)
  assert.ok(stat.isSocket())
  assert.equal(stat.mode & 0o7777, 0o660)

  for (const mode of [0o755, 0o700, 0o770]) await assert.rejects(start(t, folder(t, mode)), { message: 'invalid-far-directory' })
  await assert.rejects(start(t, 'far'), { message: 'invalid-far-directory' })
  const dir = folder(t)
  symlinkSync(dir, `${dir}-link`)
  await assert.rejects(start(t, `${dir}-link`), { message: 'invalid-far-directory' })
  writeFileSync(join(dir, FAR_SOCKET_NAME), '')
  await assert.rejects(start(t, dir), { message: 'invalid-far-socket' })
})

test('a second server never takes the socket away, and closing takes it along', async t => {
  const dir = folder(t)
  const { close, socketPath } = await start(t, dir)
  await assert.rejects(start(t, dir), { message: 'far-socket-in-use' })
  await close()
  assert.ok(!existsSync(socketPath))
  await start(t, dir)
})

test('an evening over the socket: open, knock, in, play, out', async t => {
  const { evening, connect, hub, state } = await start(t)
  assert.equal(evening.open().code, 'no-line')
  const { lines, say, socket } = await connect()
  await until(() => evening.open().ok || evening.state().phase === 'open', 'the line')
  assert.equal(evening.state().phase, 'open')
  say(knock)
  await until(() => evening.state().knocks.length === 1, 'the knock')
  evening.letIn(evening.state().knocks[0].id)
  await until(() => lines.some(({ m }) => m?.me), 'the picture')
  hub.dispatch({ type: 'choose', game: 'match' })
  hub.dispatch({ type: 'operator-start', stage: state().stageNumber })
  await until(() => lines.some(({ all }) => all?.screen?.stage === 'how-to'), 'the game')
  // One line may come in pieces.
  const line = `${JSON.stringify({ from: KEY, m: { do: { n: 5, type: 'answer', stage: 1, choice: 0 } } })}\n`
  say(line.slice(0, 30))
  await delay(20)
  say(line.slice(30))
  await until(() => lines.some(({ m }) => m?.did?.n === 5 && m.did.ok === false), 'the answer')
  socket.destroy()
  await until(() => evening.state().phase === 'closed', 'the end')
  assert.equal(state().players.length, 3, 'without its line the evening is over')
  assert.equal(state().status, 'playing', 'and the game at home goes on')
  assert.equal(Object.hasOwn(state(), 'far'), false)
})

test('opening calls the program and waits for it, and the file that calls it goes with the evening', async t => {
  const dir = folder(t)
  const file = join(dir, FAR_OPEN_NAME)
  writeFileSync(file, '') // From a server that was killed.
  const { owner, evening, connect, close } = await start(t, dir, { openMs: 300 })
  const phase = () => owner.state().phase
  assert.ok(!existsSync(file))
  assert.deepEqual(owner.open(), { ok: true })
  assert.deepEqual([phase(), owner.state().ended], ['opening', null])
  await until(() => phase() === 'closed', 'the end of waiting')
  assert.equal(owner.state().ended, 'no-line')
  assert.ok(!existsSync(file), 'nobody came')

  assert.ok(owner.open({ names: true }).ok)
  assert.ok(existsSync(file))
  assert.equal(lstatSync(file).mode & 0o027, 0)
  assert.equal(owner.open().code, 'already')
  const first = await connect()
  await until(() => phase() === 'open', 'the evening')
  assert.equal(owner.state().names, true)
  assert.equal(owner.open().code, 'already')
  assert.ok(existsSync(file))
  owner.close()
  assert.deepEqual([phase(), owner.state().ended], ['closed', 'owner'])
  assert.ok(!existsSync(file), 'closed')

  // The program from before may still be there for a moment. It isn't the one that's meant.
  owner.open()
  assert.equal(owner.state().ended, null)
  await once(first.socket, 'close')
  assert.equal(phase(), 'opening')
  const second = await connect()
  await until(() => phase() === 'open', 'the next evening')
  second.socket.destroy()
  await until(() => !existsSync(file), 'the end of the line')
  assert.deepEqual([phase(), owner.state().ended], ['closed', 'no-line'])

  assert.equal(owner.open({ names: 'yes' }).code, 'invalid')
  assert.ok(!existsSync(file))
  owner.open()
  owner.close()
  assert.deepEqual([phase(), existsSync(file)], ['closed', false], 'closed again before it was open')
  await connect()
  await delay(50)
  assert.equal(phase(), 'closed')
  owner.open()
  await close()
  assert.ok(!existsSync(file))
  assert.equal(owner.open().code, 'no-line')
  assert.equal(evening.state().phase, 'closed')
})

test('one connection at a time', async t => {
  const { evening, connect } = await start(t)
  const first = await connect()
  await until(() => evening.open().ok, 'the line')
  const second = await connect()
  await once(second.socket, 'close')
  assert.equal(evening.state().phase, 'open')
  assert.ok(!first.socket.destroyed)
})

test('thousands of lines at once are read a few at a time, so the game at home never waits, and none is lost', async t => {
  const { evening, connect } = await start(t)
  const { say, socket } = await connect()
  await until(() => evening.open().ok, 'the line')
  const { parse } = JSON
  let read = 0
  t.after(() => { JSON.parse = parse })
  JSON.parse = text => { if (String(text).startsWith('{"from"')) read += 1; return parse(text) }
  const many = 1_200
  const from = performance.now()
  say(`${JSON.stringify({ from: 'd'.repeat(32), line: true })}\n`.repeat(many))
  say(knock)
  while (read < many) {
    await delay(5)
    const most = MAX_LINES_AT_ONCE + (performance.now() - from) * MAX_LINES_A_SECOND / 1_000
    assert.ok(read <= most + 1, `${read} lines after ${performance.now() - from} ms`)
  }
  await until(() => evening.state().knocks.length === 1, 'the knock that came last')
  assert.ok(!socket.destroyed)
  assert.ok(MAX_LINES_A_SECOND >= 4 * 25 * 2, 'four guests with a thumb down are never held up')
})

test('something that is no line ends the connection and the evening', async t => {
  const wrong = ['x\n', '7\n', '{"from":"me","m":{}}\n', Buffer.from([0xff, 0xfe, 0x0a]), 'x'.repeat(MAX_LINE_BYTES), `{"from":"${KEY}","m":"${'x'.repeat(MAX_LINE_BYTES)}"}\n`]
  for (const line of wrong) {
    const { evening, connect, reports } = await start(t)
    const { socket } = await connect()
    await until(() => evening.open().ok, 'the line')
    socket.write(line)
    await once(socket, 'close')
    await until(() => evening.state().phase === 'closed', 'the end')
    assert.deepEqual(reports.filter(event => event !== 'farLinkConnected').sort(), ['farLinkBadLine', 'farLinkDisconnected'])
  }
})

test('the server has no such socket unless HAFA_GAMES_FAR names its folder, and never in party mode', async () => {
  assert.equal(configFromEnv({}).farDir, undefined)
  assert.equal(configFromEnv({ HAFA_GAMES_FAR: '/somewhere' }).farDir, '/somewhere')
  await assert.rejects(startGames({ screen: 'party', farDir: '/somewhere' }), { message: 'far-socket-in-party-mode' })
  await assert.rejects(startGames({ screen: 'tv', socketPath: '/s', farDir: 'somewhere' }), { message: 'invalid-far-directory' })
})

test('the real server: with the folder it has the socket and an evening that is closed, without it neither', async t => {
  const tls = folder(t)
  const files = ['key.pem', 'cert.pem'].map(name => join(tls, name))
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=games.example.test', '-addext', 'subjectAltName=DNS:games.example.test',
    '-keyout', files[0], '-out', files[1],
  ], { stdio: 'ignore' })
  writeFileSync(join(tls, 'identity.pem'), files.reverse().map(file => readFileSync(file)).join(''))
  chmodSync(join(tls, 'identity.pem'), 0o640)
  const farDir = folder(t)
  const config = {
    screen: 'tv', name: 'games.example.test', interface: process.platform === 'darwin' ? 'lo0' : 'lo', tlsDirectory: tls, tlsUid: process.geteuid(),
    tlsGid: process.getegid(), socketPath: join(tls, 'games.sock'), guestPort: 0, screenPort: 0,
  }
  const options = { allowedPeer: () => true, watchIntervalMs: 0 }
  const without = await startGames(config, options)
  t.after(() => without.close())
  assert.equal(Object.hasOwn(without, 'evening'), false)
  assert.ok(!existsSync(join(farDir, FAR_SOCKET_NAME)))

  const games = await startGames({ ...config, farDir }, options)
  t.after(() => games.close())
  assert.equal(games.evening.state().phase, 'closed')
  const socket = createConnection(join(farDir, FAR_SOCKET_NAME))
  t.after(() => socket.destroy())
  await until(() => games.evening.open().ok, 'the line')
  assert.equal(games.far.open().code, 'already')
  await games.close()
  assert.equal(games.evening.state().phase, 'closed')
  assert.ok(!existsSync(join(farDir, FAR_SOCKET_NAME)))
})
