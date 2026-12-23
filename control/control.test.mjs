import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, before, after } from 'node:test'
import { token } from './devices.mjs'
import { startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'

const day = 86_400_000
const idMissing = '00000000-0000-0000-0000-000000000000'
let root, tlsDirectory
let fixtureIndex = 0
before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-control-'))
  tlsDirectory = join(root, 'tls')
  mkdirSync(tlsDirectory, { mode: 0o750 })
  const config = join(root, 'openssl.cnf')
  writeFileSync(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-out', join(tlsDirectory, 'cert.pem'), '-keyout', join(tlsDirectory, 'key.pem')],
  { stdio: 'ignore' })
  const identity = join(tlsDirectory, 'identity.pem')
  writeFileSync(identity, Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(tlsDirectory, name)))))
  chmodSync(identity, 0o640)
})
after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function client(control) {
  const origin = new URL(control.origin)
  function open(path, { method = 'GET', cookie, body, headers = {}, chunks = false } = {}) {
    const bytes = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    const req = request({
      host: '127.0.0.1', port: control.port, path, method, rejectUnauthorized: false,
      headers: Object.fromEntries(Object.entries({
        Host: origin.host,
        ...(cookie && { Cookie: cookie }),
        ...(method === 'POST' && { Origin: origin.origin, 'Content-Type': 'application/json' }),
        ...(bytes !== undefined && !chunks && { 'Content-Length': Buffer.byteLength(bytes) }),
        ...headers
      }).filter(([, value]) => value !== undefined))
    })
    const result = new Promise((resolve, reject) => {
      req.on('error', reject)
      req.on('response', async response => {
        try {
          let text = ''
          for await (const part of response) text += part
          resolve({
            status: response.statusCode, headers: response.headers, text,
            cookie: response.headers['set-cookie']?.[0]?.split(';')[0],
            data: text && response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null
          })
        } catch (error) { reject(error) }
      })
    })
    return { req, result, send: () => req.end(bytes) }
  }
  function http(path, options) {
    const call = open(path, options)
    call.send()
    return call.result
  }
  const post = (path, body, cookie, headers) => http(path, { method: 'POST', cookie, body, headers })
  return { http, post, open }
}

async function fixture(t, options = {}) {
  let time = Date.now()
  const reports = []
  const state = join(root, String(++fixtureIndex))
  const configs = {
    state, name: 'localhost', port: 0, interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory, tlsUid: process.geteuid(), tlsGid: process.getegid(), ...options.config
  }
  const settings = { now: () => time, report: event => reports.push(event), ...options.settings }
  const control = await startControl(configs, settings)
  t.after(() => control.close())
  const { http, post, open } = client(control)
  async function command(...args) { return adminCommand(control.socket, args) }
  async function cookie(previous) {
    const response = await post('/api/join-cookie', {}, previous)
    assert.equal(response.status, 200)
    return response.cookie
  }
  async function ask(secret, name = 'Test tablet', browser) {
    browser ??= await cookie()
    const reply = await post('/api/join', { secret, name }, browser)
    return { ...reply, browser }
  }
  async function firstOwner() {
    const response = await command('first-owner')
    const join = await ask(new URL(response.data.link).hash.slice(1), 'Test owner')
    assert.equal(join.status, 200)
    const confirmed = await command('confirm', join.data.code)
    assert.ok(confirmed.data.id)
    return { id: confirmed.data.id, browser: join.browser }
  }
  async function makeInvite(actor, role = 'member') {
    const reply = await post('/api/invites', { role }, actor.browser)
    assert.equal(reply.status, 200)
    return reply.data
  }
  async function confirm(actor, waiting, name = waiting.name) {
    return post('/api/joins/confirm', { id: waiting.id, code: waiting.code, name }, actor.browser)
  }
  async function addDevice(actor, role = 'member', name = 'Test tablet') {
    const { secret } = await makeInvite(actor, role)
    const join = await ask(secret, name)
    assert.equal(join.status, 200)
    const { data } = await http('/api/devices', { cookie: actor.browser })
    const waiting = data.waiting.find(entry => entry.code === join.data.code)
    const approved = await confirm(actor, waiting)
    assert.equal(approved.status, 200)
    return { id: approved.data.id, browser: join.browser }
  }
  return { configs, control, reports, command, http, post, open, cookie, ask, firstOwner, makeInvite, confirm, addDevice,
    advance: ms => { time += ms } }
}

test('every HTTP route across anonymous, waiting, declined, removed, member and owner states', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner)
  const removed = await f.addDevice(owner)
  assert.equal((await f.post('/api/devices/remove', { id: removed.id }, owner.browser)).status, 200)
  const invite = await f.makeInvite(owner)
  const declined = await f.ask(invite.secret)
  const winner = await f.ask(invite.secret)
  const list = await f.http('/api/devices', { cookie: owner.browser })
  await f.confirm(owner, list.data.waiting.find(row => row.code === winner.data.code))
  const openInvite = await f.makeInvite(owner)
  const waiting = await f.ask(openInvite.secret)
  const browsers = [undefined, waiting.browser, declined.browser, removed.browser, member.browser, owner.browser]
  const states = ['signed-out', 'waiting', 'declined', 'removed', 'active', 'active']
  for (const [index, cookie] of browsers.entries()) {
    for (const path of ['/', '/join', '/devices', '/control.js', '/control.css']) {
      const result = await f.http(path, { cookie })
      assert.equal(result.status, 200, path)
      assert.doesNotMatch(result.text, /Test owner|Test tablet/)
    }
    const session = await f.http('/api/session', { cookie })
    assert.equal(session.status, 200)
    assert.equal(session.data.state, states[index])
    if (index === 1) assert.equal(session.data.code, waiting.data.code)
    else assert.equal(session.data.code, undefined)
    assert.equal(session.data.name, index > 3 ? (index === 5 ? 'Test owner' : 'Test tablet') : undefined)
    assert.equal((await f.post('/api/join-cookie', {}, cookie)).status, index < 4 ? 200 : 409)
    const join = await f.post('/api/join', { secret: openInvite.secret, name: 'Test' }, cookie)
    assert.equal(join.status, [409, 200, 409, 409, 409, 409][index])
    const devices = await f.http('/api/devices', { cookie })
    assert.equal(devices.status, index === 5 ? 200 : 403)
    if (index !== 5) assert.deepEqual(devices.data, { error: 'access-denied' })
    for (const [path, data, handlerStatus] of [
      ['/api/invites', { role: 'member' }, 200],
      ['/api/invites/cancel', { id: idMissing }, 404],
      ['/api/joins/confirm', { id: idMissing, code: '0000', name: 'Test' }, 404],
      ['/api/devices/rename', { id: idMissing, name: 'Test' }, 404],
      ['/api/devices/remove', { id: idMissing }, 404]
    ]) assert.equal((await f.post(path, data, cookie)).status, index === 5 ? handlerStatus : 403, path)
    assert.equal((await f.http('/api/unknown', { cookie })).status, 404)
    assert.equal((await f.http('/api/invites', { cookie })).status, 405)
  }
})

test('preview leaves invite untouched; 24-hour expiry, cancellation and reuse are rechecked at approval', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const invite = await f.makeInvite(owner)
  const preview = await f.http('/join', { headers: { 'Sec-Fetch-Site': 'cross-site' } })
  assert.equal(preview.status, 200)
  assert.equal(preview.cookie, undefined)
  const joined = await f.ask(invite.secret)
  assert.equal(joined.status, 200)
  assert.equal(invite.expires - Date.now() > day - 10_000, true)
  const { data } = await f.http('/api/devices', { cookie: owner.browser })
  const pending = data.waiting[0]
  f.advance(day)
  assert.equal((await f.confirm(owner, pending)).data.error, 'expired')
  assert.equal((await f.http('/api/session', { cookie: joined.browser })).data.state, 'expired')
  assert.equal((await f.ask(invite.secret)).data.error, 'expired')

  const later = await f.makeInvite(owner)
  const other = await f.ask(later.secret)
  const list = await f.http('/api/devices', { cookie: owner.browser })
  assert.equal((await f.post('/api/invites/cancel', { id: later.id }, owner.browser)).status, 200)
  assert.equal((await f.confirm(owner, list.data.waiting[0])).data.error, 'cancelled')
  assert.equal((await f.http('/api/session', { cookie: other.browser })).data.state, 'cancelled')
  assert.equal((await f.ask(later.secret)).data.error, 'cancelled')

  const last = await f.makeInvite(owner)
  const winner = await f.ask(last.secret)
  const loser = await f.ask(last.secret)
  const open = await f.http('/api/devices', { cookie: owner.browser })
  await f.confirm(owner, open.data.waiting.find(row => row.code === winner.data.code))
  assert.equal((await f.ask(last.secret)).data.error, 'used')
  assert.equal((await f.http('/api/session', { cookie: loser.browser })).data.state, 'declined')
  assert.equal((await f.http('/api/session', { cookie: winner.browser })).data.role, 'member')
  assert.equal((await f.post('/api/join', { secret: last.secret, name: 'Test' }, winner.browser)).data.error, 'already-approved')
})

test('one approval wins when two active owners confirm an invite together', async t => {
  const f = await fixture(t)
  const first = await f.firstOwner()
  const second = await f.addDevice(first, 'owner', 'Second owner')
  const invite = await f.makeInvite(first)
  const left = await f.ask(invite.secret)
  const right = await f.ask(invite.secret)
  const { data } = await f.http('/api/devices', { cookie: first.browser })
  const replies = await Promise.all([f.confirm(first, data.waiting[0]), f.confirm(second, data.waiting[1])])
  assert.deepEqual(replies.map(result => result.status).sort(), [200, 409])
  const states = await Promise.all([left, right].map(({ browser }) => f.http('/api/session', { cookie: browser })))
  assert.deepEqual(states.map(result => result.data.state).sort(), ['active', 'declined'])
})

test('confirmation racing inviter removal rechecks the inviter after the body arrives', async t => {
  const f = await fixture(t)
  const inviter = await f.firstOwner()
  const other = await f.addDevice(inviter, 'owner')
  const invite = await f.makeInvite(inviter)
  const waiting = await f.ask(invite.secret)
  const list = await f.http('/api/devices', { cookie: other.browser })
  const { id, code, name } = list.data.waiting[0]
  const request = f.open('/api/joins/confirm', {
    method: 'POST', body: { id, code, name }, cookie: other.browser, headers: { Expect: '100-continue' }
  })
  const accepted = once(request.req, 'continue')
  request.req.flushHeaders()
  await accepted
  assert.equal((await f.post('/api/devices/remove', { id: inviter.id }, other.browser)).status, 200)
  request.send()
  assert.equal((await request.result).data.error, 'cancelled')
  assert.equal((await f.http('/api/session', { cookie: waiting.browser })).data.state, 'cancelled')
})

test('two first-owner confirmations, replacement and last owner protection use the local socket', async t => {
  const f = await fixture(t)
  const first = await f.command('first-owner')
  const superseding = await f.command('first-owner')
  assert.equal((await f.ask(new URL(first.data.link).hash.slice(1))).data.error, 'cancelled')
  const secret = new URL(superseding.data.link).hash.slice(1)
  const left = await f.ask(secret)
  const right = await f.ask(secret)
  const outcomes = await Promise.all([left, right].map(item => f.command('confirm', item.data.code)))
  assert.equal(outcomes.filter(item => item.data).length, 1)
  const winner = outcomes[0].data ? left : right
  const id = outcomes.find(item => item.data).data.id
  assert.equal((await f.command('first-owner')).error, 'owner-exists')
  assert.equal((await f.post('/api/devices/remove', { id }, winner.browser)).data.error, 'last-owner')
  assert.equal((await f.command('replace-owner', idMissing)).error, 'target-must-be-only-owner')
  const normal = await f.makeInvite(winner)
  const missed = await f.ask(normal.secret)
  assert.equal((await f.command('confirm', missed.data.code)).error, 'approval-in-browser')
  const recovery = await f.command('replace-owner', id)
  const recovering = await f.ask(new URL(recovery.data.link).hash.slice(1), 'Replacement')
  const replacement = await f.command('confirm', recovering.data.code)
  assert.ok(replacement.data.id)
  assert.equal((await f.http('/api/session', { cookie: winner.browser })).data.state, 'removed')
  assert.equal((await f.http('/api/session', { cookie: missed.browser })).data.state, 'cancelled')
  assert.equal((await f.http('/api/session', { cookie: recovering.browser })).data.role, 'owner')
  assert.deepEqual((await f.command('devices')).data.map(row => row.id), [replacement.data.id])
})

test('stale replace-owner request cannot replace an owner after a second owner joins', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const replacement = await f.command('replace-owner', owner.id)
  const pending = await f.ask(new URL(replacement.data.link).hash.slice(1))
  await f.addDevice(owner, 'owner')
  assert.equal((await f.command('confirm', pending.data.code)).error, 'target-must-be-only-owner')
  assert.equal((await f.http('/api/session', { cookie: owner.browser })).data.state, 'active')
  assert.equal((await f.http('/api/session', { cookie: pending.browser })).data.state, 'waiting')
  assert.equal((await f.command('devices')).data.length, 2)
})

test('private mode opens only the private socket and excludes a second writer', async t => {
  const f = await fixture(t, { config: { private: true } })
  assert.equal(f.control.port, null)
  assert.equal(statSync(f.configs.state).mode & 0o777, 0o700)
  assert.equal(statSync(f.control.socket).mode & 0o777, 0o600)
  assert.equal(statSync(join(f.configs.state, 'control.sqlite')).mode & 0o777, 0o600)
  await assert.rejects(startControl(f.configs), /locked/)
  assert.ok((await f.command('first-owner')).data.link)
  assert.deepEqual((await f.command('devices')).data, [])
})

test('retry after a lost join response returns the original code', async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let pause = false
  const f = await fixture(t, { settings: { beforeReply(path) {
    if (pause && path === '/api/join') {
      entered.resolve()
      return release.promise
    }
  } } })
  const owner = await f.firstOwner()
  const invite = await f.makeInvite(owner)
  const cookie = await f.cookie()
  pause = true
  const lost = f.open('/api/join', { method: 'POST', cookie, body: { secret: invite.secret, name: 'Test' } })
  const lostReply = assert.rejects(lost.result)
  lost.send()
  await entered.promise
  lost.req.destroy()
  pause = false
  release.resolve()
  await lostReply
  const list = await f.http('/api/devices', { cookie: owner.browser })
  const retry = await f.ask(invite.secret, 'Different name on retry', cookie)
  assert.equal(list.data.waiting.length, 1)
  assert.equal(list.data.waiting[0].name, 'Test')
  assert.equal(retry.data.code, list.data.waiting[0].code)
})

test('Host, Origin, Fetch Metadata, content type and streamed size are checked through HTTPS', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  for (const Origin of [undefined, 'null', 'https://other.invalid', f.control.origin.replace('localhost', 'sibling.localhost')]) {
    const reply = await f.post('/api/invites', { role: 'member' }, owner.browser, { Origin })
    assert.equal(reply.status, 403)
    assert.equal(reply.data.error, 'origin-denied')
  }
  const wrongHost = await f.http('/api/session', { headers: { Host: 'wrong.invalid' } })
  assert.equal(wrongHost.status, 421)
  for (const header of ['Cache-Control', 'Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy', 'Cross-Origin-Resource-Policy']) {
    assert.ok(wrongHost.headers[header.toLowerCase()], header)
  }
  assert.equal((await f.post('/api/invites', {}, owner.browser, { 'Sec-Fetch-Site': 'same-site' })).status, 403)
  assert.equal((await f.post('/api/invites', {}, owner.browser, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await f.post('/api/invites', 'x'.repeat(3000), owner.browser)).status, 413)
  const chunked = f.open('/api/invites', { method: 'POST', cookie: owner.browser, chunks: true })
  chunked.req.write('x'.repeat(1500))
  chunked.req.end('x'.repeat(1500))
  assert.equal((await chunked.result).status, 413)
  assert.equal((await f.post('/api/invites', '[]', owner.browser)).status, 400)
  const active = await f.http('/api/session', { cookie: owner.browser })
  assert.match(active.headers['set-cookie'][0], /^__Host-hafa=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000$/)
  const devices = await f.http('/api/devices', { cookie: owner.browser })
  assert.deepEqual(devices.data.invites, [])
})

test('removed owner receives no private list after a delayed reply and cannot complete a delayed write', async t => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let pause = false
  const f = await fixture(t, { settings: { beforeReply(path) {
    if (pause && path === '/api/devices') {
      entered.resolve()
      return release.promise
    }
  } } })
  const first = await f.firstOwner()
  const second = await f.addDevice(first, 'owner', 'Second owner')
  pause = true
  const read = f.http('/api/devices', { cookie: second.browser })
  await entered.promise
  const write = f.open('/api/invites', { method: 'POST', cookie: second.browser,
    body: { role: 'member' }, headers: { Expect: '100-continue' } })
  const continues = once(write.req, 'continue')
  write.req.flushHeaders()
  await continues
  assert.equal((await f.post('/api/devices/remove', { id: second.id }, first.browser)).status, 200)
  pause = false
  release.resolve()
  write.send()
  for (const denied of [await read, await write.result]) {
    assert.equal(denied.status, 403)
    assert.deepEqual(denied.data, { error: 'access-denied' })
    assert.equal(denied.cookie, undefined)
  }
  assert.equal((await f.http('/api/session', { cookie: second.browser })).data.state, 'removed')
  assert.deepEqual((await f.http('/api/devices', { cookie: first.browser })).data.invites, [])
})

test('pending requests have unique codes, per-invite capacity and rolling request limits', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const invite = await f.makeInvite(owner)
  const waiting = []
  for (let i = 0; i < 5; i++) waiting.push(await f.ask(invite.secret))
  assert.equal(new Set(waiting.map(item => item.data.code)).size, 5)
  assert.equal((await f.ask(invite.secret)).data.error, 'invite-full')
  f.advance(60_000)
  const cookie = await f.cookie()
  for (let i = 0; i < 5; i++) assert.equal((await f.ask(token(), 'Test', cookie)).data.error, 'invalid-invite')
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).status, 429)
  f.advance(60_000)
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).data.error, 'invite-full')
  for (let i = 0; i < 9; i++) assert.equal((await f.ask(invite.secret, 'Test', cookie)).data.error, 'invite-full')
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).status, 429)
  for (let i = 0; i < 120; i++) {
    assert.equal((await f.post('/api/devices/rename', { id: owner.id, name: 'Test owner' }, owner.browser)).status, 200)
  }
  assert.equal((await f.post('/api/devices/rename', { id: owner.id, name: 'Test owner' }, owner.browser)).status, 429)
})
