import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { followAddress, inTailscaleRange, tailscaleAddress } from './away.mjs'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const homeName = 'home.example.test', awayName = 'away.example.test'
const atHome = '127.0.0.1', onTailscale = '100.101.102.103'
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

async function fixture(t, { config, address = () => '127.0.0.1' } = {}) {
  let time = Date.now()
  const reports = []
  const control = await startControl({
    state: join(root, String(++index)), name: homeName, awayName, port: 0, interface: 'home0',
    tlsDirectory: bothNames, tlsUid: process.geteuid(), tlsGid: process.getegid(), ...config
  }, {
    now: () => time, report: event => reports.push(event), awayAddress: address,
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
    // What the page does with a link to the other address.
    async function cross(link) {
      const { host, hash, pathname } = new URL(link)
      const place = host === new URL(control.origin).host ? 'home' : 'away'
      assert.equal(pathname, '/across')
      const cookie = await ask(place, '/api/join-cookie', {})
      return cookie.status === 200 ? ask(place, '/api/cross', { secret: hash.slice(1) }) : cookie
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
  async function invited(host, place, role = 'member') {
    const invite = (await host.ask(place, '/api/invites', { role })).data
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
      for (const [path, body] of [['/'], ['/api/session'], ['/api/photos'], ['/api/invites', { role: 'member' }], ['/api/join-cookie', {}]]) {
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
  assert.deepEqual(await phone.session('home'), { id: phone.id, name: 'Test owner', role: 'owner', state: 'active', place: 'home' })
  assert.deepEqual(await phone.session('away'), { state: 'signed-out', place: 'away' })
  assert.deepEqual(await f.browser().session('home'), { state: 'signed-out' }, 'a stranger at home hears nothing about it')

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
  assert.equal((await phone.cross(made.link)).data.error, 'already-approved', 'the page reads this as done')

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
  // A browser that's already another device here stays that device.
  const tablet = await f.invited(again, 'home')
  assert.equal((await tablet.cross((await second.ask('away', '/api/crossing', {})).data.link)).data.error, 'already-approved')
  assert.equal((await tablet.session('home')).id, tablet.id)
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

test('without a second name nothing about it shows', async t => {
  const f = await fixture(t, { config: { awayName: undefined } })
  const phone = await f.owner()
  assert.deepEqual(await phone.session('home'), { id: phone.id, name: 'Test owner', role: 'owner', state: 'active' })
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
