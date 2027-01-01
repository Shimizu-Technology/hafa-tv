import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { parseManifest } from '../published-manifest.mjs'
import { followAddress, inTailscaleRange, tailscaleAddress } from './away.mjs'
import { createFakeGameServer, fakeFar, player } from './games.fixture.mjs'
import { createGamesClient } from './games.mjs'
import { controlRoutes } from './http.mjs'
import { makeFolders, oldLibrary, plainJpeg } from './photo-library.fixture.mjs'
import { can, rightNames, switches } from './public/rights.js'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const homeName = 'home.example.test', awayName = 'away.example.test'
const noPhoto = '0'.repeat(32)
const atHome = '127.0.0.1', onTailscale = '100.101.102.103'
const changeNumber = () => ({ 'Hafa-Change': randomUUID().replaceAll('-', '') })
let root, bothNames, homeOnly
let index = 0

// Every connection here comes from this machine. These tests decide which address the server sees.
const getpeername = Socket.prototype._getpeername
const callers = new Map() // "server port:client port": the address it pretends to come from
const servers = new Set()
let caller = null
before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-away-'))
  bothNames = certificate('both', [homeName, awayName])
  homeOnly = certificate('home', [homeName])
  Socket.prototype._getpeername = function () {
    const real = getpeername.call(this)
    if (!servers.has(this.localPort) || !real.port) return real
    const key = this.localPort + ':' + real.port
    if (!callers.has(key)) callers.set(key, caller)
    return { ...real, address: callers.get(key) }
  }
})
after(() => {
  Socket.prototype._getpeername = getpeername
  if (root) rmSync(root, { recursive: true, force: true })
})

function certificate(label, names) {
  const directory = join(root, 'tls-' + label), config = join(root, label + '.cnf')
  mkdirSync(directory, { mode: 0o750 })
  chmodSync(directory, 0o750)
  writeFileSync(config, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${names[0]}\n[ext]\nsubjectAltName=${names.map(name => 'DNS:' + name)}\n`)
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-out', join(root, label + '.crt'), '-keyout', join(root, label + '.key')], { stdio: 'ignore' })
  writeFileSync(join(directory, 'identity.pem'), Buffer.concat(['.crt', '.key'].map(end => readFileSync(join(root, label + end)))))
  chmodSync(join(directory, 'identity.pem'), 0o640)
  return directory
}

async function until(check, note) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return
    await delay(25)
  }
  assert.fail(note)
}

async function fixture(t, { config, address = () => '127.0.0.1', beforeReply, ...options } = {}) {
  let time = Date.now()
  const reports = []
  const control = await startControl({
    state: join(root, String(++index)), name: homeName, awayName, port: 0, interface: 'home0',
    tlsDirectory: bothNames, tlsUid: process.geteuid(), tlsGid: process.getegid(), ...config
  }, {
    now: () => time, report: event => reports.push(event), awayAddress: address, beforeReply, ...options,
    address: () => ({ address: '127.0.0.1', netmask: '255.0.0.0' })
  })
  t.after(() => control.close())

  // A browser keeps a cookie for each name. `place` is the page it's on, `from` the network it's in.
  function browser() {
    const cookies = { home: null, away: null }
    async function ask(place, path, body, { from = place === 'home' ? atHome : onTailscale, cookie = cookies[place], headers = {} } = {}) {
      const origin = new URL(place === 'home' ? control.origin : control.awayOrigin())
      servers.add(Number(origin.port))
      caller = from
      return new Promise((resolve, reject) => {
        const req = request({
          host: '127.0.0.1', port: origin.port, path, method: body === undefined ? 'GET' : 'POST', agent: false, rejectUnauthorized: false,
          headers: { Host: origin.host, ...(cookie && { Cookie: cookie }),
            ...(body !== undefined && { Origin: origin.origin, 'Content-Type': 'application/json' }), ...headers }
        }, async response => {
          let text = ''
          for await (const part of response) text += part
          const set = response.headers['set-cookie']?.[0].split(';')[0]
          if (set) cookies[place] = set
          resolve({ status: response.statusCode, set, text, data: response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null })
        })
        req.on('socket', socket => socket.on('close', () => callers.delete(origin.port + ':' + socket.localPort)))
        req.on('error', reject)
        req.end(body === undefined ? undefined : JSON.stringify(body))
      })
    }
    const session = async place => (await ask(place, '/api/session')).data
    // What the page does with a link to the other address, once the person said yes.
    async function cross(link, number = randomUUID().replaceAll('-', '')) {
      const { host, hash, pathname } = new URL(link)
      const place = host === new URL(control.origin).host ? 'home' : 'away'
      assert.equal(pathname, '/across')
      const secret = hash.slice(1)
      const asked = await ask(place, '/api/cross-preview', { secret })
      if (asked.status !== 200 || asked.data.already) return asked
      if (!asked.data.here) assert.ok([200, 409].includes((await ask(place, '/api/join-cookie', {})).status))
      return ask(place, '/api/cross', { secret }, { headers: { 'Hafa-Change': number } })
    }
    return { cookies, ask, session, cross }
  }

  async function owner() {
    const { data } = await adminCommand(control.socket, ['first-owner'])
    const phone = browser()
    await phone.ask('home', '/api/join-cookie', {})
    const joined = await phone.ask('home', '/api/join', { secret: new URL(data.link).hash.slice(1), name: 'Test owner' })
    phone.id = (await adminCommand(control.socket, ['confirm', joined.data.code])).data.id
    return phone
  }
  async function invited(host, place, role = 'member', rights) {
    const invite = (await host.ask(place, '/api/invites', { role, rights })).data
    const phone = browser()
    await phone.ask(place, '/api/join-cookie', {})
    const { data } = await phone.ask(place, '/api/join', { secret: invite.secret, name: 'Test tablet' })
    const { waiting } = (await host.ask(place, '/api/devices')).data
    const { id } = waiting.find(entry => entry.code === data.code)
    phone.id = (await host.ask(place, '/api/joins/confirm', { id, code: data.code, name: 'Test tablet' })).data.id
    return phone
  }
  return { control, reports, browser, owner, invited, advance: ms => { time += ms } }
}

test('finds the one Tailscale address, whatever number the tunnel has', () => {
  const entry = (address, internal = false) => ({ address, internal, family: address.includes(':') ? 'IPv6' : 'IPv4' })
  const other = { lo0: [entry('127.0.0.1', true)], en0: [entry('192.0.2.7')], utun0: [entry('fe80::1')] }
  assert.equal(tailscaleAddress(other), null)
  assert.equal(tailscaleAddress({ ...other, utun9: [entry('fd7a::1'), entry('100.64.0.1')] }), '100.64.0.1')
  assert.equal(tailscaleAddress({ ...other, utun12: [entry('100.127.255.254')] }), '100.127.255.254')
  assert.equal(tailscaleAddress({ ...other, en1: [entry('100.64.0.1')] }), null, 'an internet provider can use the same range')
  assert.equal(tailscaleAddress({ utun3: [entry('100.64.0.1')], utun4: [entry('100.96.0.1')] }), null, 'another VPN: nobody can tell which is which')
  for (const address of ['100.63.255.255', '100.128.0.0', '101.64.0.1', '10.64.0.1', '127.0.0.1', '::ffff:100.64.0.1', 'fd7a::1', '', undefined]) {
    assert.equal(inTailscaleRange(address), false, address)
  }
})

test('neither network can use the other address, for anything', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  assert.equal((await phone.session('away')).id, phone.id)
  // The right cookie for each page, but from the wrong network. The connection is dropped before TLS.
  for (const [place, wrong] of [['away', [atHome, '192.0.2.8', '100.128.0.1', '100.63.255.255', '::1']], ['home', [onTailscale, '192.0.2.8', '100.64.0.1']]]) {
    for (const from of wrong) {
      for (const [path, body] of [['/'], ['/api/session'], ['/api/photos'], ['/api/invites', { role: 'member' }], ['/api/join-cookie', {}],
        ['/remote.js'], ['/api/tv/key', { key: 'ok' }]]) {
        await assert.rejects(phone.ask(place, path, body, { from }), /ECONNRESET|socket hang up|disconnected/, `${from} at ${place}${path}`)
      }
    }
  }
  assert.equal((await phone.ask('home', '/api/devices')).data.invites.length, 0)
})

test('each address answers only to its own name', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const home = new URL(f.control.origin), away = new URL(f.control.awayOrigin())
  assert.equal(away.hostname, awayName)
  for (const [place, right, wrong] of [['home', home, away], ['away', away, home]]) {
    assert.equal((await phone.ask(place, '/api/session')).status, 200)
    for (const host of [wrong.host, `${wrong.hostname}:${right.port}`]) {
      assert.equal((await phone.ask(place, '/api/session', undefined, { headers: { Host: host } })).data.error, 'wrong-host')
    }
    assert.equal((await phone.ask(place, '/api/invites', { role: 'member' }, { headers: { Origin: wrong.origin } })).data.error, 'origin-denied')
    assert.equal((await phone.ask(place, '/api/session', undefined, { headers: { 'Sec-Fetch-Site': 'same-site' } })).data.error, 'site-denied')
  }
})

test('a cookie for one name is worth nothing at the other', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const { home, away } = phone.cookies
  assert.notEqual(home, away)
  const thief = f.browser()
  for (const [place, stolen] of [['away', home], ['home', away]]) {
    assert.equal((await thief.ask(place, '/api/session', undefined, { cookie: stolen })).data.state, 'signed-out')
    assert.equal((await thief.ask(place, '/api/photos', undefined, { cookie: stolen })).status, 403)
    assert.equal((await thief.ask(place, '/api/crossing', {}, { cookie: stolen })).status, 403)
  }
})

test('an invite works only at the address it was made for, and says which that is', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  for (const [place, wrong] of [['home', 'away'], ['away', 'home']]) {
    const invite = (await phone.ask(place, '/api/invites', { role: 'member' })).data
    const { invites } = (await phone.ask('home', '/api/devices')).data
    assert.equal(invites.find(item => item.id === invite.id).place, place)
    assert.ok(!JSON.stringify(invites).includes('hash'))
    const guest = f.browser()
    await guest.ask(wrong, '/api/join-cookie', {})
    assert.equal((await guest.ask(wrong, '/api/join-preview', { secret: invite.secret })).data.error, 'invalid-invite')
    assert.equal((await guest.ask(wrong, '/api/join', { secret: invite.secret, name: 'Guest' })).data.error, 'invalid-invite')
    assert.equal((await guest.ask(place, '/api/join-preview', { secret: invite.secret })).data.state, 'open')
  }
  // Someone who joined away from home is a member like any other, and can go home the same way.
  const tablet = await f.invited(phone, 'away')
  assert.equal((await tablet.session('home')).state, 'signed-out')
  const link = (await tablet.ask('away', '/api/crossing', {})).data.link
  assert.equal(new URL(link).host, new URL(f.control.origin).host)
  assert.equal((await tablet.cross(link)).status, 200)
  assert.equal((await tablet.session('home')).id, tablet.id)
  assert.equal((await tablet.session('away')).id, tablet.id)
})

test('the link signs in the same device, once, at the other address only, for two minutes', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  assert.deepEqual(await phone.session('home'), { id: phone.id, name: 'Test owner', role: 'owner', rights: [...switches], state: 'active', keys: [], place: 'home' })
  const noQuestion = ({ question, page, ...session }) => (assert.match(question, /^\d+\.[\w-]+\.[\w-]+$/), assert.match(page, /^[\w-]{16}$/), session)
  assert.deepEqual(noQuestion(await phone.session('away')), { state: 'signed-out', place: 'away' })
  assert.deepEqual(noQuestion(await f.browser().session('home')), { state: 'signed-out' }, 'a stranger at home hears nothing about it')

  const made = (await phone.ask('home', '/api/crossing', {})).data
  assert.equal(new URL(made.link).host, new URL(f.control.awayOrigin()).host)
  const secret = new URL(made.link).hash.slice(1)
  const thief = f.browser()
  await thief.ask('home', '/api/join-cookie', {})
  assert.equal((await thief.ask('home', '/api/cross', { secret })).data.error, 'link-finished', 'worth nothing at home')
  assert.equal((await phone.ask('away', '/api/cross', { secret })).data.error, 'cookie-required')
  assert.equal((await phone.cross(made.link)).status, 200)
  assert.equal((await phone.session('away')).id, phone.id)
  assert.equal((await phone.ask('home', '/api/devices')).data.devices.length, 1, 'still one device')
  assert.equal((await thief.cross(made.link)).data.error, 'link-finished', 'only once')

  const late = (await phone.ask('home', '/api/crossing', {})).data
  assert.equal(late.expires - made.expires, 0)
  f.advance(120_000)
  assert.equal((await thief.cross(late.link)).data.error, 'link-finished', 'two minutes')
  const first = (await phone.ask('home', '/api/crossing', {})).data
  await phone.ask('home', '/api/crossing', {})
  assert.equal((await thief.cross(first.link)).data.error, 'link-finished', 'a newer link ends the older one')
  assert.equal((await phone.session('away')).state, 'active')
  assert.equal((await thief.session('away')).state, 'signed-out')
})

test('wrong links are limited, and both addresses share every limit', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const guest = f.browser()
  await guest.ask('away', '/api/join-cookie', {})
  const answers = []
  for (let i = 0; i < 6; i++) answers.push((await guest.ask('away', '/api/cross', { secret: 'x'.repeat(43) })).data.error)
  assert.deepEqual(answers, [...Array(5).fill('link-finished'), 'slow-down'])
  f.advance(61_000)
  let refused = 0
  for (let i = 0; i < 124; i++) {
    const { status } = await phone.ask(i % 2 ? 'home' : 'away', '/api/invites/cancel', { id: '00000000-0000-0000-0000-000000000000' })
    if (status === 429) refused++
  }
  assert.equal(refused, 4, 'a device gets 120 changes a minute, not 120 at each address')
})

test('removing a device ends it at both addresses, and ends its link', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const tablet = await f.invited(phone, 'home', 'owner')
  await tablet.cross((await tablet.ask('home', '/api/crossing', {})).data.link)
  const { link } = (await tablet.ask('home', '/api/crossing', {})).data
  await phone.ask('home', '/api/devices/rename', { id: tablet.id, name: 'New name' })
  for (const place of ['home', 'away']) assert.equal((await tablet.session(place)).name, 'New name')
  assert.equal((await phone.ask('home', '/api/devices/remove', { id: tablet.id })).status, 200)
  for (const place of ['home', 'away']) {
    assert.equal((await tablet.session(place)).state, 'removed')
    assert.equal((await tablet.ask(place, '/api/photos')).status, 403)
  }
  assert.equal((await f.browser().cross(link)).data.error, 'link-finished')
})

test('what a device may do is the same at both addresses, and a change counts at both at once', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  // An invite made away from home brings its switches along, and so does the link home.
  const tablet = await f.invited(phone, 'away', 'member', ['uploads'])
  assert.equal((await tablet.cross((await tablet.ask('away', '/api/crossing', {})).data.link)).status, 200)
  const check = async (role, rights) => {
    const may = right => role === 'owner' || rights.includes(right)
    for (const place of ['home', 'away']) {
      const now = await tablet.session(place)
      assert.deepEqual([now.id, now.role, role === 'owner' || now.rights], [tablet.id, role, role === 'owner' || rights], place)
      for (const [path, body, allowed] of [
        ['/api/photos', undefined, true],
        ['/api/albums', undefined, may('photos')],
        ...['hide', 'restore', 'delete', 'undelete'].map(action => ['/api/photos/many/' + action, { photos: [] }, may('photos')]),
        ['/api/photos/many/remove', { photos: [] }, role === 'owner'],
        ...['hide', 'restore', 'delete', 'undelete'].map(action => [`/api/photos/${noPhoto}/${action}`, { version: 1 }, may('photos')]),
        [`/api/photos/${noPhoto}/turn`, { version: 1, to: 'left' }, may('photos')],
        [`/api/photos/${noPhoto}/games`, { version: 0, kind: 'person', name: 'Test', year: null }, may('photos')],
        [`/api/photos/${noPhoto}/games-remove`, { version: 1 }, may('photos')],
        ['/api/settings', undefined, may('tv')],
        ['/api/tv/key', { key: 'ok' }, may('tv')],
        ['/api/tv/pause', { minutes: 15 }, may('tv')],
        ['/api/devices', undefined, role === 'owner'],
        ['/api/invites', { role: 'owner' }, role === 'owner'],
        ['/api/devices/right', { id: tablet.id, right: 'photos', on: true }, role === 'owner']
      ]) {
        const { status, data } = await tablet.ask(place, path, body, path === '/api/tv/key' ? { headers: changeNumber() } : {})
        assert.equal(status === 403 && data.error === 'access-denied', !allowed, `${place}${path} as ${role} with ${rights}`)
      }
    }
  }
  const change = async (place, path, body) => assert.equal((await phone.ask(place, path, { id: tablet.id, ...body })).status, 200)
  await check('member', ['uploads'])
  await change('home', '/api/devices/right', { right: 'photos', on: true })
  await check('member', ['photos', 'uploads'])
  await change('away', '/api/devices/right', { right: 'photos', on: false })
  await check('member', ['uploads'])
  await change('home', '/api/devices/right', { right: 'tv', on: true })
  await check('member', ['uploads', 'tv'])
  await change('away', '/api/devices/role', { role: 'owner' })
  await check('owner')
  await change('home', '/api/devices/role', { role: 'member' })
  await change('home', '/api/devices/right', { right: 'tv', on: false })
  assert.equal((await tablet.ask('away', '/api/settings')).status, 403)
  assert.equal((await tablet.ask('home', '/api/settings')).status, 403)
})

test('the remote works at both addresses, with one allowance and the checks of each', async t => {
  const made = makeFolders()
  const { state, publishedDir, statusDir } = made
  const pressed = []
  const service = createServer(socket => {
    socket.on('error', () => {}).setEncoding('utf8').once('data', line => {
      const { command, key } = JSON.parse(line)
      if (command === 'key') pressed.push(key)
      socket.end(JSON.stringify(command === 'key' ? { key: 'sent' } : { refused: 'busy' }) + '\n')
    })
  })
  await new Promise(resolve => service.listen(join(statusDir, 'tv.sock'), resolve))
  chmodSync(join(statusDir, 'tv.sock'), 0o660)
  t.after(() => new Promise(resolve => service.close(resolve)))
  t.after(() => rmSync(made.root, { recursive: true, force: true }))
  const sharedGid = statSync(publishedDir).gid
  const f = await fixture(t, { config: { state, publishedDir, statusDir, sharedGid, statusUid: process.geteuid() } })
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const press = (place, headers) => phone.ask(place, '/api/tv/key', { key: 'ok' }, { headers: { ...changeNumber(), ...headers } })
  for (const [place, other] of [['home', f.control.awayOrigin()], ['away', f.control.origin]]) {
    assert.equal((await phone.ask(place, '/remote.js')).status, 200)
    const number = changeNumber()
    for (let i = 0; i < 2; i++) assert.deepEqual((await press(place, number)).data, { key: 'sent' })
    assert.equal(pressed.length, 1, 'sent again it is still one press')
    pressed.length = 0
    assert.equal((await press(place, { Host: new URL(other).host })).data.error, 'wrong-host')
    assert.equal((await press(place, { Origin: new URL(other).origin })).data.error, 'origin-denied')
    assert.equal((await press(place, { 'Sec-Fetch-Site': 'same-site' })).data.error, 'site-denied')
    assert.equal((await press(place, { 'Hafa-Change': 'x' })).data.error, 'invalid-change-number')
    assert.deepEqual(pressed, [])
  }
  f.advance(61_000)
  let refused = 0
  for (let i = 0; i < 304; i++) if ((await press(i % 2 ? 'home' : 'away')).status === 429) refused++
  assert.deepEqual([refused, pressed.length], [4, 300], 'a device gets 300 keys a minute, not 300 at each address')
})

test('both addresses share one games client, so a game started away is on at home at once', async t => {
  const gamesDir = join(realpathSync(root), 'games-' + index)
  mkdirSync(gamesDir)
  chmodSync(gamesDir, 0o750)
  const server = await createFakeGameServer(gamesDir)
  t.after(() => server.close())
  const room = server.games.openRoom([player(1), player(2)]).id
  let made = 0, closed = 0
  const f = await fixture(t, {
    config: { gamesHost: 'games.example.test', gamesDir, gamesUid: process.geteuid(), gamesGid: process.getegid() },
    createGames(...args) {
      const client = createGamesClient(...args)
      made++
      return { ...client, close() { closed++; return client.close() } }
    }
  })
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const starter = await f.invited(phone, 'away', 'member', ['games'])
  assert.equal((await starter.session('away')).games, true)

  // The clock stands still here, so a second look within the same second is never a new question.
  for (const [browser, place] of [[phone, 'home'], [starter, 'away']]) {
    const { status, data } = await browser.ask(place, '/api/games')
    assert.deepEqual([status, data.state.room.status], [200, 'lobby'])
    assert.equal(data.guestUrl, 'https://games.example.test:8756/', 'phones join at home, whoever asks')
  }
  assert.equal(server.calls.length, 1, 'one look for both')
  assert.equal((await starter.ask('away', '/api/games/choose', { game: 'draw' })).status, 200)
  assert.equal((await phone.ask('home', '/api/games')).data.state.chosen, 'draw')
  const started = await starter.ask('away', '/api/games/start', { game: 'draw', room, stage: server.games.room.stage })
  assert.equal(started.status, 200)
  assert.equal((await phone.ask('home', '/api/games')).data.state.room.status, 'playing')
  assert.equal((await phone.ask('home', '/api/games/end', { room })).status, 200)
  assert.equal((await starter.ask('away', '/api/games')).data.state.room, null)

  assert.deepEqual([made, closed], [1, 0])
  await f.control.close()
  assert.deepEqual([made, closed], [1, 1])
})

test('every address that needs a switch asks for it at both addresses, the games ones too', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const routes = [...controlRoutes].filter(([, route]) => rightNames.includes(route.needs))
  assert.deepEqual(routes.filter(([, route]) => route.needs === 'games').map(([path]) => path).sort(), [
    '/api/games', '/api/games/camera', '/api/games/camera/code', '/api/games/camera/remove', '/api/games/choose', '/api/games/end', '/api/games/far', '/api/games/go-on', '/api/games/pause', '/api/games/people', '/api/games/people/add', '/api/games/people/change', '/api/games/people/guest', '/api/games/people/in', '/api/games/people/medals', '/api/games/people/out', '/api/games/people/remove', '/api/games/play', '/api/games/remove', '/api/games/set', '/api/games/skip', '/api/games/start', '/api/games/stop',
    '/api/games/tv', '/api/games/tv/go', '/api/games/tv/return', '/api/tv/game'
  ])
  const people = [{ who: 'signed out', browser: f.browser() }, { who: 'owner', role: 'owner', browser: phone }]
  for (const right of [null, ...switches]) {
    const rights = right ? [right] : []
    const browser = await f.invited(phone, 'home', 'member', rights)
    await browser.cross((await browser.ask('home', '/api/crossing', {})).data.link)
    people.push({ who: 'member with ' + (right ?? 'nothing'), role: 'member', rights, browser })
    f.advance(61_000) // Only so many may join in a minute.
  }
  for (const { who, browser, ...person } of people) {
    for (const place of ['home', 'away']) {
      for (const [path, route] of routes) {
        const id = path.startsWith('/api/review/') ? '00000000-0000-0000-0000-000000000000' : '0'.repeat(32)
        const url = path.replace(':id', path.includes('/skipped/') ? '1-' + id : id)
        const { status, data } = await browser.ask(place, url, route.method === 'GET' ? undefined : {})
        assert.equal(status === 403 && data.error === 'access-denied', !can(person, route.needs), `${who}: ${place}${path} got ${status}`)
      }
      f.advance(61_000)
    }
  }
})

test('off island: at both addresses only somebody who can manage does anything, and nobody else hears a name', async t => {
  const gamesDir = join(realpathSync(root), 'games-far-' + index)
  mkdirSync(gamesDir)
  chmodSync(gamesDir, 0o750)
  const far = fakeFar()
  const server = await createFakeGameServer(gamesDir, { passes: [], far })
  t.after(() => server.close())
  const f = await fixture(t, { config: {
    gamesHost: 'games.example.test', gamesDir, gamesUid: process.geteuid(), gamesGid: process.getegid(), gamesMessenger: 'https://play.example.test'
  } })
  const phone = await f.owner()
  const crossed = async browser => {
    assert.equal((await browser.cross((await browser.ask('home', '/api/crossing', {})).data.link)).status, 200)
    f.advance(61_000)
    return browser
  }
  await crossed(phone)
  const posts = Object.entries({ open: { names: true }, close: {}, 'new-link': {}, names: { show: true }, 'let-in': { id: 'g1' }, remove: { id: 'g1' }, link: {} })
  assert.deepEqual([...controlRoutes].filter(([path]) => path.startsWith('/api/games/far/')).map(([path, route]) => [path.slice(15), route.needs, route.method]),
    posts.map(([command]) => [command, 'owner', 'POST']), 'all of them are in here')

  // Somebody who asked to join, once at each address.
  const waiting = f.browser()
  for (const place of ['home', 'away']) {
    const invite = (await phone.ask(place, '/api/invites', { role: 'member', rights: ['games'] })).data
    await waiting.ask(place, '/api/join-cookie', {})
    assert.equal((await waiting.ask(place, '/api/join', { secret: invite.secret, name: 'Test waits' })).data.state, 'waiting')
    f.advance(61_000)
  }
  // Somebody who could manage at both, until a moment ago.
  const removed = await crossed(await f.invited(phone, 'home', 'owner'))
  far.opens()
  far.knock({ name: 'Secretname', place: 'Secretplace' })
  for (const place of ['home', 'away']) assert.match((await removed.ask(place, '/api/games/far')).text, /Secretname/)
  assert.equal((await phone.ask('home', '/api/devices/remove', { id: removed.id })).status, 200)

  const people = [
    { who: 'signed out', browser: f.browser() }, { who: 'waiting', browser: waiting }, { who: 'removed', browser: removed },
    { who: 'without Games', browser: await crossed(await f.invited(phone, 'home', 'member', switches.filter(right => right !== 'games'))) },
    { who: 'with Games', hears: true, browser: await crossed(await f.invited(phone, 'home', 'member', ['games'])) },
    { who: 'with every switch', hears: true, browser: await crossed(await f.invited(phone, 'home', 'member', [...switches])) }
  ]
  const { link } = far.at
  for (const { who, hears, browser } of people) {
    for (const place of ['home', 'away']) {
      const heard = await browser.ask(place, '/api/games/far')
      assert.equal(heard.status, hears ? 200 : 403, `${who} ${place}`)
      if (hears) assert.deepEqual([Object.keys(heard.data), heard.data.phase], [['phase', 'msLeft'], 'open'])
      assert.doesNotMatch(heard.text, /Secret|example/)
      const before = server.calls.length
      for (const [command, body] of posts) {
        const { status, data } = await browser.ask(place, '/api/games/far/' + command, body)
        assert.deepEqual([status, data], [403, { error: 'access-denied' }], `${who} ${place} ${command}`)
      }
      assert.equal(server.calls.slice(before).filter(({ method }) => method === 'POST').length, 0)
      f.advance(61_000)
    }
  }
  assert.deepEqual([far.at.knocks.length, far.at.link], [1, link], 'nothing happened')
  // And whoever can manage can do all of it, at either address.
  for (const [place, id] of [['home', 'g1'], ['away', 'g2']]) {
    assert.equal((await phone.ask(place, '/api/games/far/link', {})).data.link, far.at.link)
    for (const [command, body] of [['let-in', { id }], ['names', { show: true }], ['remove', { id }], ['new-link', {}], ['close', {}], ['open', { names: false }]]) {
      assert.equal((await phone.ask(place, '/api/games/far/' + command, body)).status, 200, place + ' ' + command)
    }
    far.knock()
    f.advance(61_000)
  }
})

test('photos are hidden, turned, deleted, restored and removed for good at either address, and both show it', async t => {
  const made = makeFolders()
  t.after(() => rmSync(made.root, { recursive: true, force: true }))
  oldLibrary(made, { count: 6, stateOf: () => 'shown' })
  const { state, publishedDir, statusDir } = made
  const f = await fixture(t, {
    config: { state, publishedDir, statusDir, sharedGid: statSync(publishedDir).gid, statusUid: process.geteuid() },
    convertPhoto: () => ({ ok: true, photo: plainJpeg(5000), thumbnail: plainJpeg(5000) })
  })
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const list = async place => (await phone.ask(place, '/api/photos')).data
  const many = async (place, action, photos) => {
    const { status, data } = await phone.ask(place, '/api/photos/many/' + action, { photos: photos.map(({ id, version }) => ({ id, version })) })
    assert.equal(status, 200, place + ' ' + action)
    assert.deepEqual([data.changed.length, data.failed], [photos.length, []], place + ' ' + action)
    return data.changed
  }
  const onTv = () => parseManifest(readFileSync(join(publishedDir, 'manifest.json'))).photos.length
  for (const [here, there] of [['away', 'home'], ['home', 'away']]) {
    const { shown } = await list(here)
    const count = shown.length
    const hidden = await many(here, 'hide', shown.slice(0, 2))
    assert.equal((await list(there)).hidden.length, 2)
    await many(there, 'restore', hidden)
    const [photo, other] = (await list(here)).shown
    const turned = await phone.ask(here, `/api/photos/${photo.id}/turn`, { version: photo.version, to: 'right' })
    assert.equal(turned.status, 200)
    assert.equal((await list(there)).shown.find(({ id }) => id === photo.id).turned, 1)
    for (const place of [here, there]) assert.equal((await phone.ask(place, `/api/photos/${photo.id}/full?turned=1`)).status, 200)
    const deleted = await many(here, 'delete', [turned.data, other])
    assert.equal(onTv(), count - 2)
    assert.deepEqual((await list(there)).deleted.map(({ daysLeft }) => daysLeft), [30, 30])
    await many(there, 'undelete', deleted.filter(({ id }) => id === other.id))
    await many(here, 'remove', deleted.filter(({ id }) => id === photo.id))
    assert.deepEqual((await list(there)).deleted, [])
    assert.equal((await phone.ask(there, `/api/photos/${photo.id}/full`)).status, 404)
    assert.equal(onTv(), count - 1)
  }
})

test('crossing again moves the sign-in to the newest browser and leaves nobody waiting', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const second = f.browser()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  // The second browser was asking to join. It's signed in now, so nobody has to approve it.
  const invite = (await phone.ask('away', '/api/invites', { role: 'member' })).data
  await second.ask('away', '/api/join-cookie', {})
  assert.equal((await second.ask('away', '/api/join', { secret: invite.secret, name: 'Second' })).data.state, 'waiting')
  assert.equal((await second.cross((await phone.ask('home', '/api/crossing', {})).data.link)).status, 200)
  assert.equal((await second.session('away')).id, phone.id)
  assert.equal((await phone.session('away')).state, 'signed-out')
  assert.equal((await phone.session('home')).id, phone.id)
  assert.deepEqual((await phone.ask('home', '/api/devices')).data.waiting, [])
  // The home sign-in was lost, for example with the browser's data. The way back replaces it.
  const again = f.browser()
  assert.equal((await again.cross((await second.ask('away', '/api/crossing', {})).data.link)).status, 200)
  assert.equal((await again.session('home')).id, phone.id)
  assert.equal((await phone.session('home')).state, 'signed-out')
})

test('a crossing sent again after a lost answer gives the same answer and one sign-in', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const { link } = (await phone.ask('home', '/api/crossing', {})).data
  const secret = new URL(link).hash.slice(1), number = 'ab'.repeat(16)
  const send = (browser, change = number) => browser.ask('away', '/api/cross', { secret }, { headers: { 'Hafa-Change': change } })
  await phone.ask('away', '/api/join-cookie', {})
  const cookie = phone.cookies.away
  const both = await Promise.all([send(phone), send(phone)])
  both.push(await send(phone))
  for (const answer of both) assert.deepEqual([answer.status, answer.data], [200, { device: phone.id }])
  assert.equal(phone.cookies.away, cookie, 'the browser keeps the cookie it had, so no answer can go missing')
  assert.equal((await phone.session('away')).id, phone.id)
  // Another browser with the same number and link gets nothing. Neither does a new number.
  const other = f.browser()
  await other.ask('away', '/api/join-cookie', {})
  assert.equal((await send(other)).data.error, 'link-finished')
  assert.equal((await other.session('away')).state, 'signed-out')
  assert.equal((await send(phone, 'cd'.repeat(16))).data.error, 'link-finished')
  assert.equal((await phone.session('away')).id, phone.id)
  assert.equal((await phone.ask('home', '/api/devices')).data.devices.length, 1)
})

test('only signing in may change who the browser is before the answer goes out', async t => {
  let meanwhile = null
  const f = await fixture(t, { beforeReply: async path => { if (path === meanwhile?.path) { const { act } = meanwhile; meanwhile = null; await act() } } })
  const phone = await f.owner()
  const tablet = await f.invited(phone, 'home', 'owner')
  const numbered = { headers: { 'Hafa-Change': 'ef'.repeat(16) } }
  // Removed while its crossing was on the way: no yes.
  const { link } = (await tablet.ask('home', '/api/crossing', {})).data
  meanwhile = { path: '/api/cross', act: () => phone.ask('home', '/api/devices/remove', { id: tablet.id }) }
  assert.equal((await tablet.cross(link)).data.error, 'access-denied')
  assert.equal((await tablet.session('away')).state, 'removed')
  // Any other change by a browser that became another device meanwhile is refused, as before.
  const first = await f.invited(phone, 'home', 'owner'), second = await f.invited(phone, 'home', 'owner')
  await second.cross((await second.ask('home', '/api/crossing', {})).data.link)
  const back = new URL((await second.ask('away', '/api/crossing', {})).data.link).hash.slice(1)
  meanwhile = { path: '/api/devices/rename', act: () => first.ask('home', '/api/cross', { secret: back }) }
  assert.equal((await first.ask('home', '/api/devices/rename', { id: first.id, name: 'New name' }, numbered)).data.error, 'access-denied')
})

test('the page can name the device first, and nothing is signed in until the yes', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const { link } = (await phone.ask('home', '/api/crossing', {})).data
  const secret = new URL(link).hash.slice(1), browser = f.browser()
  for (let i = 0; i < 3; i++) {
    const { data, set } = await browser.ask('away', '/api/cross-preview', { secret })
    assert.deepEqual([data, set], [{ name: 'Test owner', already: false, here: null }, undefined])
  }
  assert.equal((await browser.session('away')).state, 'signed-out')
  assert.equal((await browser.ask('home', '/api/cross-preview', { secret })).data.error, 'link-finished')
  assert.equal((await browser.cross(link)).status, 200)
  const again = (await phone.ask('home', '/api/crossing', {})).data.link
  assert.deepEqual((await browser.ask('away', '/api/cross-preview', { secret: new URL(again).hash.slice(1) })).data,
    { name: 'Test owner', already: true, here: 'Test owner' })
})

test('a browser that is another device here can switch, and that device is signed out at this address only', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const tablet = await f.invited(phone, 'home')
  await tablet.cross((await tablet.ask('home', '/api/crossing', {})).data.link)
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const places = async id => (await adminCommand(f.control.socket, ['devices'])).data.find(device => device.id === id).signedInAt
  assert.deepEqual([await places(phone.id), await places(tablet.id)], [['away', 'home'], ['away', 'home']])
  for (const place of ['home', 'away']) {
    // The tablet's browser at this address becomes the owner's phone.
    const other = place === 'home' ? 'away' : 'home'
    const { link } = (await phone.ask(other, '/api/crossing', {})).data
    const asked = (await tablet.ask(place, '/api/cross-preview', { secret: new URL(link).hash.slice(1) })).data
    assert.deepEqual(asked, { name: 'Test owner', already: false, here: 'Test tablet' })
    assert.equal((await tablet.session(place)).id, tablet.id, 'asking changes nothing')
    assert.equal((await tablet.cross(link)).status, 200)
    assert.equal((await tablet.session(place)).id, phone.id)
    assert.equal((await phone.session(place)).state, 'signed-out', 'the newest browser has the sign-in')
    if (place === 'home') {
      assert.deepEqual(await places(tablet.id), ['away'])
      // The device is still approved and can come back from where it's signed in.
      const returned = f.browser()
      assert.equal((await returned.cross((await tablet.ask('away', '/api/crossing', {})).data.link)).status, 200)
      assert.equal((await returned.session('home')).id, tablet.id)
      assert.deepEqual(await places(tablet.id), ['away', 'home'])
      // Give the phone its own browser back at home, for the second round.
      assert.equal((await phone.cross((await phone.ask('away', '/api/crossing', {})).data.link)).status, 200)
    }
  }
  assert.deepEqual(await places(tablet.id), ['home'])
})

test('the only browser where an owner is signed in stays the owner', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const tablet = await f.invited(phone, 'home')
  await tablet.cross((await tablet.ask('home', '/api/crossing', {})).data.link)
  const linkHome = async device => (await device.ask('away', '/api/crossing', {})).data.link
  let link = await linkHome(tablet)
  for (let i = 0; i < 2; i++) assert.equal((await phone.cross(link)).data.error, 'only-owner-here')
  assert.equal((await phone.session('home')).id, phone.id)
  assert.equal((await phone.ask('home', '/api/devices')).status, 200)
  assert.equal((await tablet.session('home')).id, tablet.id, 'the refusal changed nothing for the tablet')
  // Another owner on paper isn't enough: this one has no sign-in left.
  const second = await f.invited(phone, 'home', 'owner')
  assert.equal((await second.cross(link)).status, 200, 'the link was not used up, and the phone is still an owner')
  assert.equal((await phone.cross(await linkHome(tablet))).data.error, 'only-owner-here')
  // Signed in at the other address too, the owner can switch here and still manage people there.
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  assert.equal((await phone.cross(await linkHome(tablet))).status, 200)
  assert.equal((await phone.session('home')).id, tablet.id)
  assert.equal((await phone.ask('away', '/api/devices')).status, 200)
  // From the last one left, becoming another owner is fine.
  const third = await f.invited(phone, 'away', 'owner')
  await third.cross(await linkHome(third))
  await phone.ask('away', '/api/devices/remove', { id: second.id })
  assert.equal((await phone.cross((await third.ask('home', '/api/crossing', {})).data.link)).status, 200)
  assert.equal((await phone.session('away')).id, third.id)
})

test('a browser whose device was removed needs a new cookie before a link signs it in', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const tablet = await f.invited(phone, 'away')
  await phone.ask('home', '/api/devices/remove', { id: tablet.id })
  const { link } = (await phone.ask('home', '/api/crossing', {})).data
  assert.equal((await tablet.ask('away', '/api/cross', { secret: new URL(link).hash.slice(1) })).data.error, 'fresh-cookie-required')
  assert.equal((await tablet.cross(link)).status, 200, 'the link was not used up')
  assert.equal((await tablet.session('away')).id, phone.id)
})

test('home sign-ins still work after going back to a version from before the second address', async t => {
  const state = join(root, 'going-back')
  const f = await fixture(t, { config: { state } })
  const phone = await f.owner()
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  const tablet = await f.invited(phone, 'away')
  await tablet.cross((await tablet.ask('away', '/api/crossing', {})).data.link)
  // Crossing again, both ways, keeps each sign-in in its place.
  const newer = f.browser()
  assert.equal((await newer.cross((await tablet.ask('home', '/api/crossing', {})).data.link)).status, 200)
  assert.equal((await tablet.session('home')).id, tablet.id)
  assert.equal((await tablet.session('away')).state, 'signed-out')
  assert.equal((await newer.session('away')).id, tablet.id)
  await f.control.close()

  // That version knows one kind of hash and one place to look.
  const db = new DatabaseSync(join(state, 'control.sqlite'))
  t.after(() => db.close())
  const before = db.prepare('SELECT id, name, role, state, last_seen FROM devices WHERE token_hash = ?')
  const find = cookie => before.get(createHash('sha256').update(cookie.split('=')[1]).digest('hex'))
  for (const device of [phone, tablet]) assert.deepEqual([find(device.cookies.home)?.id, find(device.cookies.home)?.state], [device.id, 'active'])
  for (const cookie of [phone.cookies.away, newer.cookies.away]) assert.equal(find(cookie), undefined, 'an away sign-in is worth nothing there')
})

test('the second address follows Tailscale while the home address stays', { timeout: 30_000 }, async t => {
  let address = null
  const f = await fixture(t, { address: () => { if (address === 'broken') throw Error('no interfaces'); return address } })
  const phone = await f.owner()
  assert.equal(f.control.awayOrigin(), null, 'absent at the start')
  assert.equal((await phone.session('home')).place, 'home')
  assert.equal((await phone.ask('home', '/api/crossing', {})).data.error, 'away-off')
  address = '127.0.0.1'
  await until(() => f.control.awayOrigin(), 'it opens by itself')
  await phone.cross((await phone.ask('home', '/api/crossing', {})).data.link)
  assert.equal((await phone.session('away')).id, phone.id)
  const before = f.control.awayOrigin()
  for (const gone of [null, 'broken', '192.0.2.200']) { // The last one isn't on this machine, so it can't be opened.
    address = gone
    await until(() => !f.control.awayOrigin(), 'it closes')
    servers.add(Number(new URL(before).port))
    assert.equal((await phone.session('home')).id, phone.id)
    address = '127.0.0.1'
    await until(() => f.control.awayOrigin(), 'it comes back')
    assert.equal((await phone.session('away')).id, phone.id, 'and the sign-in still counts')
  }
  assert.deepEqual(f.reports, ['controlAwayOpened', 'controlAwayClosed', 'controlAwayOpened', 'controlAwayClosed', 'controlAwayOpened',
    'controlAwayClosed', 'controlAwayUnavailable', 'controlAwayOpened'])
})

test('a certificate without the second name, or a wrong name, never touches the home address', { timeout: 30_000 }, async t => {
  const tlsDirectory = certificate('changing', [homeName])
  const f = await fixture(t, { config: { tlsDirectory } })
  const phone = await f.owner()
  assert.equal(f.control.awayOrigin(), null)
  assert.deepEqual(f.reports, ['controlAwayNoCertificate'])
  const replace = from => {
    writeFileSync(join(tlsDirectory, 'next'), readFileSync(join(from, 'identity.pem')))
    chmodSync(join(tlsDirectory, 'next'), 0o640)
    renameSync(join(tlsDirectory, 'next'), join(tlsDirectory, 'identity.pem'))
  }
  replace(bothNames)
  await until(() => f.control.awayOrigin(), 'a certificate with both names opens it')
  replace(homeOnly)
  await until(() => !f.control.awayOrigin(), 'one without closes it')
  assert.equal((await phone.session('home')).id, phone.id)
  for (const wrong of [homeName, 'UPPER.example.test', '', 'a/b']) {
    const other = await fixture(t, { config: { awayName: wrong } })
    assert.deepEqual(other.reports, ['controlAwayIgnored'], wrong)
    const device = await other.owner()
    assert.equal((await device.session('home')).place, undefined)
  }
})

test('no second address while the home interface is itself a Tailscale one', async () => {
  const reports = []
  // Nothing here has that address, so the start ends at the listener. The second name is refused before that.
  await assert.rejects(startControl({
    state: join(root, 'tailscale-home'), name: homeName, awayName, port: 0, interface: 'home0',
    tlsDirectory: bothNames, tlsUid: process.geteuid(), tlsGid: process.getegid()
  }, { report: event => reports.push(event), address: () => ({ address: '100.64.0.1', netmask: '255.192.0.0' }), awayAddress: () => '127.0.0.1' }))
  assert.ok(reports.includes('controlAwayIgnored'))
})

test('without a second name nothing about it shows', async t => {
  const f = await fixture(t, { config: { awayName: undefined } })
  const phone = await f.owner()
  assert.deepEqual(await phone.session('home'), { id: phone.id, name: 'Test owner', role: 'owner', rights: [...switches], state: 'active', keys: [] })
  assert.equal((await phone.ask('home', '/api/crossing', {})).status, 404)
  assert.equal(f.control.awayOrigin(), null)
  assert.deepEqual(f.reports, [])
})

test('the follower opens one listener at a time and closes one that opened too late', async () => {
  let address = 'a', gate = Promise.withResolvers(), open = 0
  const reports = []
  const follower = followAddress({
    find: () => address, report: event => reports.push(event),
    async open(where, broken) {
      await gate.promise
      open++
      return { where, broken, close: async () => { open-- } }
    }
  })
  const first = follower.check()
  assert.equal(follower.check(), first, 'a slow opening is waited for')
  gate.resolve()
  await first
  assert.equal(follower.listener().where, 'a')
  follower.listener().broken()
  assert.equal(follower.listener(), null)
  address = 'b'
  await follower.check()
  assert.equal(follower.listener().where, 'b')
  assert.equal(open, 1)
  gate = Promise.withResolvers()
  address = 'c'
  void follower.check()
  await delay(5)
  const closing = follower.close()
  gate.resolve()
  await closing
  assert.equal(open, 0)
  assert.equal(follower.listener(), null)
})
