// The page's one address without a port: at home on this Mac's home address, away over Tailscale on an address of its
// own. The port from before stays as a second door at home.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { connect, createServer, isIP, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { pageAddress } from './away.mjs'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const name = 'home.example.test', awayName = 'away.example.test', own = 'fd00:db8::1'
const ways = { home: '127.0.0.1', old: '127.0.0.1', away: '127.0.0.1' }
let root, tls
let index = 0

// Every connection here comes from this machine. These tests decide which address the server sees.
const getpeername = Socket.prototype._getpeername
const pretend = new Map() // A port of ours, and the family: who seems to be calling.
before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-one-'))
  tls = certificate('both', [name, awayName])
  Socket.prototype._getpeername = function () {
    const real = getpeername.call(this)
    const caller = real.port && pretend.get(this.localPort + ' ' + this.localFamily)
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

// One free port number on both kinds of address, as 443 is.
async function freePort() {
  for (;;) {
    const first = createServer().listen(0, '127.0.0.1')
    await once(first, 'listening')
    const { port } = first.address()
    const second = createServer().listen(port, '::1')
    const free = await Promise.race([once(second, 'listening').then(() => true), once(second, 'error').then(() => false)])
    first.close()
    if (free) second.close()
    if (free) return port
  }
}

async function fixture(t, { config, doors, caller = own, ...options } = {}) {
  let time = Date.now()
  const reports = []
  const port = await freePort()
  // This machine has one IPv4 address for tests, so an IPv4 address over Tailscale gets a port of its own.
  const overTailscale = isIP(caller) === 4 ? { host: '127.0.0.1', port: await freePort() } : { host: '::1', port }
  const control = await startControl({
    state: join(root, String(++index)), name, awayName, port: 0, interface: 'home0', tailscaleAddress: own,
    tlsDirectory: tls, tlsUid: process.geteuid(), tlsGid: process.getegid(),
    doors: {
      home: { host: '127.0.0.1', port }, tailscale: overTailscale, ...doors
    }, ...config
  }, {
    now: () => time, report: event => reports.push(event), awayAddress: () => '127.0.0.1', ...options,
    address: () => ({ address: '127.0.0.1', netmask: '255.0.0.0' })
  })
  t.after(() => control.close())
  const calls = way => {
    const url = new URL(way === 'old' ? control.oldOrigin : way === 'away' ? control.awayOrigin() : control.origin)
    if (way === 'tailscale') {
      url.port = overTailscale.port
      pretend.set(`${url.port} IPv${isIP(overTailscale.host)}`, caller)
    }
    if (way === 'away') pretend.set(url.port + ' IPv4', '100.101.102.103')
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
          host: way === 'tailscale' ? overTailscale.host : ways[way], port: origin.port, path, method: body === undefined ? 'GET' : 'POST', agent: false, rejectUnauthorized: false,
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
  return { control, reports, browser, owner, letIn, port, overTailscale, advance: ms => { time += ms } }
}

test('the address over Tailscale can be of any private kind, and its kind says who may call', () => {
  const kinds = [
    ['fd00:db8::1', own, true, [own], ['fd00:db8::2']],
    ['FD00:0DB8:0:0:0:0:0:1', own, true, [own], ['fd7a:115c:a1e0::5', '10.1.2.3']],
    ['10.1.2.3', '10.1.2.3', true, ['10.1.2.3'], ['10.1.2.4', '100.64.0.5', own]],
    ['172.31.0.1', '172.31.0.1', true, ['172.31.0.1'], []],
    ['192.168.77.1', '192.168.77.1', true, ['192.168.77.1'], ['192.168.77.2']],
    ['100.64.0.1', '100.64.0.1', false, ['100.64.0.5', '100.127.255.255'], ['100.128.0.0', '10.1.2.3', '192.0.2.7', 'fd7a:115c:a1e0::5']],
    ['FD7A:115C:A1E0:0:0:0:0:1', 'fd7a:115c:a1e0::1', false, ['fd7a:115c:a1e0::5', 'fd7a:115c:a1e0:ab12::5'], ['fd7a:115c:a1e1::5', own, '100.64.0.5']]
  ]
  for (const [value, address, shared, yes, no] of kinds) {
    const kind = pageAddress(value)
    assert.deepEqual([kind.address, kind.shared], [address, shared], value)
    for (const caller of yes) assert.equal(kind.allowed(caller), true, value + ' ' + caller)
    for (const caller of [...no, undefined, '', '::1', '127.0.0.1', 'fe80::1']) assert.equal(kind.allowed(caller), false, value + ' ' + caller)
  }
  for (const wrong of [undefined, '', 'nonsense', '::1', 'fe80::1', 'fd::1', '2001:db8::1', '::ffff:10.1.2.3', 'fd00:db8::1%en0', 'fd00:db8::1/128', 'fd00:db8::1]/@x',
    '192.0.2.1', '127.0.0.1', '0.0.0.0', '10.1.2.3/32', '10.1.2', '010.1.2.3', '172.32.0.1', '192.169.0.1', '100.128.0.1']) {
    assert.equal(pageAddress(wrong), null, String(wrong))
  }
})

test('the page is the same over every kind of address, and callers follow the kind', async t => {
  for (const [tailscaleAddress, caller, wrong] of [
    ['10.1.2.3', '10.1.2.3', ['10.1.2.4', '100.64.0.5', '192.0.2.7', '127.0.0.1']],
    ['100.64.0.1', '100.64.0.5', ['10.1.2.3', '192.0.2.7', '127.0.0.1']],
    ['fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::5', [own, 'fe80::1', '::1']]
  ]) {
    const f = await fixture(t, { config: { tailscaleAddress }, caller })
    assert.deepEqual(f.reports, ['controlAwayOpened'], tailscaleAddress)
    const phone = await f.owner()
    const { data, headers } = await phone.ask('tailscale', '/api/session')
    assert.deepEqual([data.id, data.address, headers['hafa-way']], [phone.id, f.control.origin, 'tailscale'])
    const { host, port } = f.overTailscale
    const ask = () => new Promise((resolve, reject) => {
      request({ host, port, path: '/', agent: false, rejectUnauthorized: false, headers: { Host: `${name}:${port}` } }, resolve).on('error', reject).end()
    })
    for (const other of wrong) {
      pretend.set(`${port} IPv${isIP(host)}`, other)
      await assert.rejects(ask(), /ECONNRESET|socket hang up|disconnected/, tailscaleAddress + ' ' + other)
    }
    pretend.set(`${port} IPv${isIP(host)}`, caller)
    assert.equal((await ask()).statusCode, 200)
  }
})

test('one sign-in works on every way to the home name, and nothing asks for another', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  assert.equal(new URL(phone.link).origin, f.control.origin, 'a link from this Mac has the one address')
  for (const way of ['home', 'tailscale', 'old']) {
    const { headers, data } = await phone.ask(way, '/api/session')
    assert.equal(data.id, phone.id, way)
    assert.equal(data.address, f.control.origin)
    assert.equal(data.place, undefined, 'there’s no other address to offer')
    assert.equal(headers['hafa-way'], way === 'tailscale' ? 'tailscale' : undefined)
    assert.equal(headers['strict-transport-security'], way === 'old' ? undefined : 'max-age=86400')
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

test('over Tailscale only this Mac itself calls, and nobody else gets in there', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  assert.equal((await phone.session('tailscale')).id, phone.id)
  const ask = () => new Promise((resolve, reject) => {
    request({ host: '::1', port: f.port, path: '/', agent: false, rejectUnauthorized: false, headers: { Host: `${name}:${f.port}` } }, resolve).on('error', reject).end()
  })
  // A device on the home network can send packets for that address to this Mac.
  for (const caller of ['fd00:db8::2', 'fe80::1', '::1', '::ffff:127.0.0.1', '127.0.0.1', '192.0.2.7', '100.64.0.1', 'fd7a:115c:a1e0::1']) {
    pretend.set(f.port + ' IPv6', caller)
    await assert.rejects(ask(), /ECONNRESET|socket hang up|disconnected/, caller)
  }
  pretend.set(f.port + ' IPv6', own)
  assert.equal((await ask()).statusCode, 200)
  // And at home, nobody from anywhere else, also not with the page's own address.
  for (const caller of [own, '192.0.2.7', '100.64.0.1']) {
    pretend.set(f.port + ' IPv4', caller)
    await assert.rejects(phone.ask('home', '/'), /ECONNRESET|socket hang up|disconnected/, caller)
  }
  pretend.delete(f.port + ' IPv4')
})

test('every door answers only to its own spelling of the address', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const right = new URL(f.control.origin), old = new URL(f.control.oldOrigin)
  for (const way of ['home', 'tailscale', 'old']) {
    const mine = way === 'old' ? old : right, other = way === 'old' ? right : old
    for (const host of [awayName, `${awayName}:${mine.port}`, '127.0.0.1', `[${own}]`, other.host]) {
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

test('wrong links over Tailscale count together, and never lock out the sofa', async t => {
  const f = await fixture(t)
  const guest = f.browser()
  await guest.ask('home', '/api/join-cookie', {})
  for (let i = 0; i < 5; i++) assert.equal((await guest.ask('tailscale', '/api/join-preview', { secret: 'x'.repeat(43) })).status, 404)
  assert.equal((await guest.ask('tailscale', '/api/join-preview', { secret: 'x'.repeat(43) })).status, 429)
  assert.equal((await guest.ask('home', '/api/join-preview', { secret: 'x'.repeat(43) })).status, 404)
})

test('phones that hang over Tailscale never keep the home address busy, or the other way round', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  const open = []
  t.after(() => open.forEach(socket => socket.destroy()))
  const fill = async (host, count) => {
    const now = Array.from({ length: count }, () => connect(f.port, host).on('error', () => {}))
    open.push(...now)
    await Promise.all(now.map(socket => once(socket, 'connect')))
    await delay(100)
    return now.filter(socket => !socket.destroyed).length
  }
  pretend.set(f.port + ' IPv6', own)
  assert.ok(await fill('::1', 60) === 60, 'more than one device’s worth')
  await fill('::1', 90)
  await assert.rejects(phone.session('tailscale'))
  assert.equal((await phone.session('home')).id, phone.id)
  assert.equal((await phone.session('old')).id, phone.id)
  open.splice(0).forEach(socket => socket.destroy())
  await delay(200)
  assert.equal((await phone.session('tailscale')).id, phone.id)
  await fill('127.0.0.1', 90)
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

test('whatever is wrong with the new doors, the page starts on its old port', async t => {
  const taken = createServer().listen(0, '127.0.0.1')
  await once(taken, 'listening')
  t.after(() => taken.close())
  const cases = [
    [{ doors: { home: { host: '127.0.0.1', port: taken.address().port } } }, /^controlPort443Unavailable: .*start the control job again/, 'old'],
    [{ doors: { home: undefined } }, /^controlPort443Unavailable/, 'old'],
    [{ doors: { tailscale: { host: 'fd00:db8::1', port: 0 } } }, /^controlTailscaleUnavailable$/, 'home'],
    [{ doors: { tailscale: undefined } }, /^controlTailscaleUnavailable$/, 'home'],
    [{ doors: { tailscale: { fd: 987 } } }, /^controlTailscaleUnavailable$/, 'home']
  ]
  for (const [options, problem, main] of cases) {
    const f = await fixture(t, options)
    const phone = await f.owner('old')
    assert.equal(f.reports.filter(report => problem.test(report)).length, 1, String(problem) + f.reports)
    assert.equal((await phone.session('old')).id, phone.id)
    assert.equal(f.control.origin === f.control.oldOrigin, main === 'old', 'links have the address that works')
    assert.equal((await phone.session('old')).address, f.control.origin)
  }
  // 127.1.2.3 is in the home network’s range here.
  for (const wrong of ['2001:db8::1', 'nonsense', '']) {
    const f = await fixture(t, { config: { tailscaleAddress: wrong } })
    assert.ok(f.reports.includes('controlTailscaleAddressIgnored'))
    const phone = await f.owner('old')
    assert.equal((await phone.session('old')).address, undefined)
  }
})

test('without the setting everything is as before, also when doors are there', async t => {
  const f = await fixture(t, { config: { tailscaleAddress: undefined } })
  const phone = await f.owner('old')
  assert.equal(f.control.origin, f.control.oldOrigin)
  const { data, headers } = await phone.ask('old', '/api/session')
  assert.equal(data.place, 'home')
  assert.equal('address' in data, false)
  for (const header of ['hafa-way', 'strict-transport-security']) assert.equal(headers[header], undefined)
  assert.doesNotMatch(headers['content-security-policy'], /connect-src/)
  await assert.rejects(phone.ask('home', '/', undefined, { headers: { Host: name } }).then(({ status }) => { if (status === 421) throw Error('the old port only') }))
  await assert.rejects(new Promise((resolve, reject) => { connect(f.port, '127.0.0.1', resolve).on('error', reject) }))
})

test('the old away address stays, makes links for the one address, and leads there', async t => {
  const f = await fixture(t)
  const phone = await f.owner()
  // It signed in there before there was one address.
  const before = await fixture(t, { config: { tailscaleAddress: undefined, state: join(root, 'away-before') } })
  const early = await before.owner('old')
  const link = (await early.ask('old', '/api/crossing', {})).data.link
  await early.ask('away', '/api/join-cookie', {})
  assert.equal((await early.ask('away', '/api/cross', { secret: new URL(link).hash.slice(1) })).status, 200)
  await before.control.close()
  const later = await fixture(t, { config: { state: join(root, 'away-before') } })
  const page = later.browser()
  page.cookies.away = early.cookies.away
  const session = await page.session('away')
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
  pretend.set(f.port + ' IPv6', own)
  const { X509Certificate } = await import('node:crypto')
  const { connect: secure } = await import('node:tls')
  const shown = (host, port) => new Promise((resolve, reject) => {
    const socket = secure({ host, port, servername: name, rejectUnauthorized: false }, () => { resolve(socket.getPeerX509Certificate().fingerprint256); socket.destroy() })
    socket.on('error', reject)
  })
  const doors = [['127.0.0.1', f.port], ['::1', f.port], ['127.0.0.1', new URL(f.control.oldOrigin).port]]
  const next = readFileSync(join(certificate('renewed-next', [name, awayName]), 'identity.pem'))
  const wanted = new X509Certificate(next).fingerprint256
  for (const door of doors) assert.notEqual(await shown(...door), wanted)
  writeFileSync(join(tlsDirectory, 'next'), next)
  chmodSync(join(tlsDirectory, 'next'), 0o640)
  renameSync(join(tlsDirectory, 'next'), join(tlsDirectory, 'identity.pem'))
  for (let i = 0; i < 200 && !f.reports.includes('controlTLSReloaded'); i++) await delay(25)
  for (const door of doors) assert.equal(await shown(...door), wanted, door.join(' '))
})

test('the program takes doors that were opened before it started, and only at the home address', { timeout: 60_000 }, async t => {
  const preload = join(root, 'interface.mjs')
  writeFileSync(preload, `
    import os from 'node:os'
    import { syncBuiltinESMExports } from 'node:module'
    os.networkInterfaces = () => ({ home0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', cidr: '127.0.0.1/8' }] })
    syncBuiltinESMExports()
  `)
  async function serve(host) {
    const door = createServer().listen(0, host)
    await once(door, 'listening')
    const { port } = door.address()
    const child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'serve'], {
      stdio: ['ignore', 'ignore', 'pipe', door._handle.fd],
      env: { ...process.env, HAFA_CONTROL_STATE: join(root, 'program' + port), HAFA_CONTROL_NAME: name, HAFA_CONTROL_PORT: '0', HAFA_CONTROL_INTERFACE: 'home0',
        HAFA_CONTROL_TLS: tls, HAFA_CONTROL_TLS_UID: String(process.geteuid()), HAFA_CONTROL_TLS_GID: String(process.getegid()),
        HAFA_CONTROL_TAILSCALE_ADDRESS: own, HAFA_CONTROL_DOORS: 'home=3' }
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
  // The home address changed between opening and starting: the next start opens the doors anew.
  const moved = await serve('::1')
  assert.match(moved.said(), /controlAddressChanged/)
  assert.equal((await moved.exited)[0], 1)
})
