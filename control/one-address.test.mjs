// The page's one address without a port, at home and over Tailscale. The port from before stays as a second door.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { connect, createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const name = 'home.example.test', awayName = 'away.example.test'
// Who seems to call. Over Tailscale it's the server's own address, 127.0.0.1 in these tests.
const callers = { home: '127.0.0.2', old: '127.0.0.2', tailscale: '127.0.0.1', oldTailscale: '127.0.0.1', away: '100.101.102.103' }
let root, tls
let index = 0

// Every connection here comes from this machine. These tests decide which address the server sees.
const getpeername = Socket.prototype._getpeername
const pretend = new Map() // By port.
before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-one-'))
  tls = certificate('both', [name, awayName])
  Socket.prototype._getpeername = function () {
    const real = getpeername.call(this)
    const caller = real.port && pretend.get(this.localPort)
    return caller ? { ...real, address: caller } : real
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
  writeFileSync(config, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${names[0]}\n[ext]\nsubjectAltName=${names.map(item => 'DNS:' + item)}\n`)
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-out', join(root, label + '.crt'), '-keyout', join(root, label + '.key')], { stdio: 'ignore' })
  writeFileSync(join(directory, 'identity.pem'), Buffer.concat(['.crt', '.key'].map(end => readFileSync(join(root, label + end)))))
  chmodSync(join(directory, 'identity.pem'), 0o640)
  return directory
}

async function fixture(t, { config, ...options } = {}) {
  let time = Date.now()
  const reports = []
  const control = await startControl({
    state: join(root, String(++index)), name, awayName, port: 0, interface: 'home0',
    tlsDirectory: tls, tlsUid: process.geteuid(), tlsGid: process.getegid(), door: { host: '127.0.0.1', port: 0 }, ...config
  }, {
    now: () => time, report: event => reports.push(event), awayAddress: () => '127.0.0.1', ...options,
    address: () => ({ address: '127.0.0.1', netmask: '255.0.0.0' })
  })
  t.after(() => control.close())
  const calls = way => {
    const url = new URL(way.startsWith('old') ? control.oldOrigin : way === 'away' ? control.awayOrigin() : control.origin)
    pretend.set(Number(url.port), callers[way])
    return url
  }

  // One browser. The home name has one cookie, whatever the port and the way.
  function browser() {
    const cookies = {}
    const jar = way => way === 'away' ? 'away' : 'home'
    async function ask(way, path, body, { headers = {}, cookie = cookies[jar(way)] } = {}) {
      const origin = calls(way)
      return new Promise((resolve, reject) => {
        const req = request({
          host: '127.0.0.1', port: origin.port, path, method: body === undefined ? 'GET' : 'POST', agent: false, rejectUnauthorized: false,
          headers: { Host: origin.host, ...(cookie && { Cookie: cookie }),
            ...(body !== undefined && { Origin: origin.origin, 'Content-Type': 'application/json' }), ...headers }
        }, async response => {
          let text = ''
          for await (const part of response) text += part
          const set = response.headers['set-cookie']?.[0].split(';')[0]
          if (set) cookies[jar(way)] = set
          resolve({ status: response.statusCode, headers: response.headers, data: response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null })
        })
        req.on('error', reject)
        req.end(body === undefined ? undefined : JSON.stringify(body))
      })
    }
    return { cookies, ask, session: async way => (await ask(way, '/api/session')).data }
  }

  async function letIn(phone, way, link, label, host = null) {
    await phone.ask(way, '/api/join-cookie', {})
    const joined = await phone.ask(way, '/api/join', { secret: new URL(link).hash.slice(1), name: label })
    const { code } = joined.data
    if (host) {
      const { id } = (await host.phone.ask(host.way, '/api/devices')).data.waiting.find(entry => entry.code === code)
      phone.id = (await host.phone.ask(host.way, '/api/joins/confirm', { id, code, name: label })).data.id
    } else phone.id = (await adminCommand(control.socket, ['confirm', code])).data.id
    return phone
  }
  async function owner(way = 'home') {
    const { data } = await adminCommand(control.socket, ['first-owner'])
    return Object.assign(await letIn(browser(), way, data.link, 'Test owner'), { link: data.link })
  }
  return { control, reports, browser, owner, letIn, calls, advance: ms => { time += ms } }
}

test('one sign-in works on every way to the home name, and nothing asks for another', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  assert.equal(new URL(phone.link).origin, f.control.origin, 'a link from this Mac has the one address')
  for (const way of ['home', 'tailscale', 'old', 'oldTailscale']) {
    const { headers, data } = await phone.ask(way, '/api/session')
    assert.equal(data.id, phone.id, way)
    assert.equal(data.address, f.control.origin)
    assert.equal(data.place, undefined, 'there’s no other address to offer')
    assert.equal(headers['hafa-way'], /tailscale/i.test(way) ? 'tailscale' : undefined)
    assert.equal(headers['strict-transport-security'], way.startsWith('old') ? undefined : 'max-age=86400')
  }
  assert.equal((await phone.ask('home', '/api/crossing', {})).status, 404)
  // An invite made on any way opens on any other.
  for (const [made, used] of [['tailscale', 'home'], ['home', 'tailscale'], ['old', 'tailscale']]) {
    const { secret } = (await phone.ask(made, '/api/invites', { role: 'member' })).data
    const guest = await f.letIn(f.browser(), used, 'https://x/join#' + secret, 'Test tablet', { phone, way: made })
    assert.equal((await guest.session(made)).id, guest.id)
  }
  assert.deepEqual(f.reports, ['controlAwayOpened'])
})

test('only the home network and this Mac’s own address get in, at both doors', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  for (const way of ['home', 'old']) {
    const { port, host } = f.calls(way)
    const ask = () => new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/', agent: false, rejectUnauthorized: false, headers: { Host: host } }, resolve).on('error', reject).end()
    })
    for (const caller of ['192.0.2.7', '100.64.0.1', 'fd7a:115c:a1e0::1', '::1', '::ffff:127.0.0.1']) {
      pretend.set(Number(port), caller)
      await assert.rejects(ask(), /ECONNRESET|socket hang up|disconnected/, caller)
    }
    assert.equal((await phone.session(way)).id, phone.id)
  }
})

test('every door answers only to its own spelling of the address', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const right = new URL(f.control.origin), old = new URL(f.control.oldOrigin)
  for (const way of ['home', 'tailscale', 'old']) {
    const mine = way === 'old' ? old : right, other = way === 'old' ? right : old
    for (const host of [awayName, `${awayName}:${mine.port}`, '127.0.0.1', other.host]) {
      assert.equal((await phone.ask(way, '/', undefined, { headers: { Host: host } })).status, 421, way + ' ' + host)
    }
    for (const origin of [other.origin, f.control.awayOrigin(), 'https://evil.example']) {
      assert.equal((await phone.ask(way, '/api/invites', { role: 'member' }, { headers: { Origin: origin } })).data.error, 'origin-denied', way + ' ' + origin)
    }
  }
})

test('a change that lost its answer at home and is sent again over Tailscale happens once', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const headers = { 'Hafa-Change': randomUUID().replaceAll('-', '') }
  const ids = []
  for (const way of ['home', 'tailscale', 'old']) ids.push((await phone.ask(way, '/api/invites', { role: 'member' }, { headers })).data.id)
  assert.equal(new Set(ids).size, 1)
  assert.equal((await phone.ask('home', '/api/devices')).data.invites.length, 1)
})

test('over Tailscale one phone’s wrong links leave the others theirs, and all of them leave the home network’s', async t => {
  const f = await fixture(t)
  const cookie = async phone => { await phone.ask('home', '/api/join-cookie', {}); return phone }
  const [first, second] = [await cookie(f.browser()), await cookie(f.browser())]
  const wrong = async (phone, way = 'tailscale', path = '/api/join-preview') => (await phone.ask(way, path, { secret: 'x'.repeat(43) })).status
  for (let i = 0; i < 5; i++) assert.equal(await wrong(first), 404)
  assert.equal(await wrong(first), 429)
  assert.equal(await wrong(first, 'tailscale', '/api/cross-preview'), 429, 'both kinds of link count together')
  assert.equal(await wrong(second), 404)
  let left = 0
  while (left < 40 && await wrong(await cookie(f.browser())) === 404) left++
  assert.equal(left, 19, '25 for all of them')
  assert.equal(await wrong(first, 'home'), 404)
  assert.equal(await wrong(first, 'old'), 404)
  f.advance(60_001)
  assert.equal(await wrong(first), 404)
})

test('requests to join over Tailscale leave some for the home network', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  f.advance(60_001)
  const join = async (way, guest = f.browser()) => {
    const { secret } = (await phone.ask('home', '/api/invites', { role: 'member' })).data
    await guest.ask(way, '/api/join-cookie', {})
    return (await guest.ask(way, '/api/join', { secret, name: 'Test tablet' })).status
  }
  let joined = 0
  while (joined < 40 && await join('tailscale') === 200) joined++
  assert.equal(joined, 20, 'for all of them together')
  assert.equal(await join('home'), 200)
})

test('phones that hang over Tailscale never keep the home network out, or the other way round', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const port = Number(f.calls('home').port)
  const open = []
  t.after(() => open.forEach(socket => socket.destroy()))
  async function fill(caller, count) {
    pretend.set(port, caller)
    const mine = Array.from({ length: count }, () => connect(port, '127.0.0.1').on('error', () => {}).resume())
    open.push(...mine)
    await Promise.all(mine.map(socket => once(socket, 'connect')))
    let left = count
    for (let steady = 0; steady < 5; steady++) {
      await delay(100)
      const now = mine.filter(socket => !socket.destroyed).length
      if (now !== left) steady = 0
      left = now
    }
    return left
  }
  const empty = async () => { open.splice(0).forEach(socket => socket.destroy()); await delay(300) }
  assert.equal(await fill('127.0.0.1', 140), 128, 'more than one phone’s worth')
  await assert.rejects(phone.session('tailscale'))
  assert.equal((await phone.session('home')).id, phone.id)
  assert.equal(await fill('127.0.0.3', 40), 32, 'one phone at home has as many as before')
  await empty()
  for (const caller of ['127.0.0.3', '127.0.0.4', '127.0.0.5', '127.0.0.6']) assert.equal(await fill(caller, 32), 32)
  await assert.rejects(phone.session('home'))
  assert.equal((await phone.session('tailscale')).id, phone.id)
})

test('only the page at its addresses from before may ask from there whether the new one answers', async t => {
  const f = await fixture(t)
  const phone = f.browser()
  const here = async (way, origin) => (await phone.ask(way, '/api/reach', undefined, { headers: { ...(origin && { Origin: origin }), 'Sec-Fetch-Site': 'same-site' } }))
  for (const way of ['home', 'tailscale']) {
    for (const origin of [f.control.oldOrigin, f.control.awayOrigin()]) {
      const { status, data, headers } = await here(way, origin)
      assert.deepEqual([status, data], [200, {}])
      assert.equal(headers['access-control-allow-origin'], origin)
      assert.equal(headers['access-control-allow-credentials'], undefined)
      assert.equal(headers['set-cookie'], undefined)
    }
    for (const other of ['https://evil.example', 'null', undefined]) {
      assert.equal((await here(way, other)).headers['access-control-allow-origin'], undefined, String(other))
    }
  }
  assert.equal((await phone.ask('home', '/api/session', undefined, { headers: { Origin: f.control.oldOrigin } })).headers['access-control-allow-origin'], undefined)
  const policy = async way => (await phone.ask(way, '/')).headers['content-security-policy']
  for (const way of ['old', 'away']) assert.match(await policy(way), new RegExp(`connect-src 'self' ${f.control.origin.replaceAll('.', '\\.')}$`))
  assert.doesNotMatch(await policy('home'), /connect-src/)
})

test('whatever is wrong with the new door, the page starts on its old port', async t => {
  const taken = createServer().listen(0, '127.0.0.1')
  await once(taken, 'listening')
  t.after(() => taken.close())
  for (const door of [null, { host: '127.0.0.1', port: taken.address().port }, { fd: 987 }]) {
    const f = await fixture(t, { config: { door } })
    const phone = await f.owner('old')
    assert.equal(f.reports.filter(report => /^controlPort443Unavailable: .*start the control job again/.test(report)).length, 1, String(f.reports))
    assert.equal(f.control.origin, f.control.oldOrigin, 'links have the address that works')
    for (const way of ['old', 'oldTailscale']) assert.equal((await phone.session(way)).address, f.control.origin)
    // The away page can still look at it, and lead there.
    const { headers } = await phone.ask('old', '/api/reach', undefined, { headers: { Origin: f.control.awayOrigin() } })
    assert.equal(headers['access-control-allow-origin'], f.control.awayOrigin())
  }
})

test('without a door everything is as before', async t => {
  const f = await fixture(t, { config: { door: undefined } })
  const phone = await f.owner('old')
  assert.equal(f.control.origin, f.control.oldOrigin)
  const { data, headers } = await phone.ask('old', '/api/session')
  assert.equal(data.place, 'home')
  assert.equal('address' in data, false)
  for (const header of ['hafa-way', 'strict-transport-security']) assert.equal(headers[header], undefined)
  assert.equal((await phone.ask('old', '/api/reach', undefined, { headers: { Origin: f.control.awayOrigin() } })).headers['access-control-allow-origin'], undefined)
  assert.doesNotMatch(headers['content-security-policy'], /connect-src/)
})

test('the old away address stays, makes links for the one address, and leads there', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  // It signed in there before there was one address.
  const before = await fixture(t, { config: { door: undefined, state: join(root, 'away-before') } })
  const early = await before.owner('old')
  const link = (await early.ask('old', '/api/crossing', {})).data.link
  await early.ask('away', '/api/join-cookie', {})
  assert.equal((await early.ask('away', '/api/cross', { secret: new URL(link).hash.slice(1) })).status, 200)
  await before.control.close()
  const later = await fixture(t, { config: { state: join(root, 'away-before') } })
  const page = later.browser()
  page.cookies.away = early.cookies.away
  const session = await page.session('away')
  assert.equal((await page.ask('away', '/api/session')).headers['hafa-way'], 'tailscale')
  assert.deepEqual([session.id, session.place, session.address], [early.id, 'away', later.control.origin])
  const invite = (await page.ask('away', '/api/invites', { role: 'member' })).data
  const guest = await later.letIn(later.browser(), 'home', 'https://x/join#' + invite.secret, 'Test tablet', { phone: page, way: 'away' })
  assert.equal((await guest.session('home')).state, 'active')
  const crossing = (await page.ask('away', '/api/crossing', {})).data.link
  assert.equal(new URL(crossing).origin, later.control.origin)
  assert.equal((await page.ask('tailscale', '/api/join-cookie', {})).status, 200)
  assert.equal((await page.ask('tailscale', '/api/cross', { secret: new URL(crossing).hash.slice(1) })).status, 200)
  for (const way of ['home', 'tailscale', 'old', 'away']) assert.equal((await page.session(way)).id, early.id, way)
  assert.equal((await phone.session('home')).id, phone.id)
})

test('a new certificate reaches every door', { timeout: 30_000 }, async t => {
  const tlsDirectory = certificate('renewed', [name, awayName])
  const f = await fixture(t, { config: { tlsDirectory } })
  const { X509Certificate } = await import('node:crypto')
  const { connect: secure } = await import('node:tls')
  const shown = port => new Promise((resolve, reject) => {
    const socket = secure({ host: '127.0.0.1', port, servername: name, rejectUnauthorized: false }, () => { resolve(socket.getPeerX509Certificate().fingerprint256); socket.destroy() })
    socket.on('error', reject)
  })
  const doors = [f.calls('home').port, f.calls('old').port]
  const next = readFileSync(join(certificate('renewed-next', [name, awayName]), 'identity.pem'))
  const wanted = new X509Certificate(next).fingerprint256
  for (const door of doors) assert.notEqual(await shown(door), wanted)
  writeFileSync(join(tlsDirectory, 'next'), next)
  chmodSync(join(tlsDirectory, 'next'), 0o640)
  renameSync(join(tlsDirectory, 'next'), join(tlsDirectory, 'identity.pem'))
  for (let i = 0; i < 200 && !f.reports.includes('controlTLSReloaded'); i++) await delay(25)
  for (const door of doors) assert.equal(await shown(door), wanted)
})

test('the program takes a door that was opened before it started, and only at the home address', { timeout: 60_000 }, async t => {
  const preload = join(root, 'interface.mjs')
  writeFileSync(preload, `
    import os from 'node:os'
    import { syncBuiltinESMExports } from 'node:module'
    os.networkInterfaces = () => ({ home0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', cidr: '127.0.0.1/8' }] })
    syncBuiltinESMExports()
  `)
  async function serve(host, value = '3') {
    const door = createServer().listen(0, host)
    await once(door, 'listening')
    const { port } = door.address()
    const child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'serve'], {
      stdio: ['ignore', 'ignore', 'pipe', door._handle.fd],
      env: { ...process.env, HAFA_CONTROL_STATE: join(root, 'program' + port), HAFA_CONTROL_NAME: name, HAFA_CONTROL_PORT: '0', HAFA_CONTROL_INTERFACE: 'home0',
        HAFA_CONTROL_TLS: tls, HAFA_CONTROL_TLS_UID: String(process.geteuid()), HAFA_CONTROL_TLS_GID: String(process.getegid()),
        HAFA_CONTROL_DOOR: value }
    })
    door.close()
    const exited = once(child, 'exit')
    t.after(async () => { child.kill('SIGKILL'); await exited })
    let said = ''
    child.stderr.on('data', data => { said += data })
    for (let i = 0; i < 800 && !/controlReady/.test(said) && child.exitCode === null; i++) await delay(25)
    return { port, child, exited, said: () => said }
  }
  const good = await serve('127.0.0.1')
  assert.match(good.said(), /controlReady/)
  assert.doesNotMatch(good.said(), /controlPort443Unavailable/)
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: good.port, path: '/', agent: false, rejectUnauthorized: false, headers: { Host: `${name}:${good.port}` } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject).end()
  })
  assert.equal(status, 200)
  // The home address changed between opening and starting: the next start opens the door anew.
  const moved = await serve('::1')
  assert.match(moved.said(), /controlAddressChanged/)
  assert.equal((await moved.exited)[0], 1)
  // It couldn't be opened, and the page runs all the same.
  const none = await serve('127.0.0.1', 'none')
  assert.match(none.said(), /controlPort443Unavailable[^]*controlReady/)
})
