import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import fs, { constants, chmodSync, chownSync, copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { Agent, request } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { createConnection, createServer } from 'node:net'
import { connect as connectTLS } from 'node:tls'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, before, after } from 'node:test'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { ControlError, deviceStore, hash, token } from './devices.mjs'
import { MAX_INPUT_BYTES, isCleanConverterJpeg } from './convert.mjs'
import { controlHTTP, controlRoutes, pageVersion, uploadDeadlines, versionOfPage } from './http.mjs'
import { readGameIcons } from './game-icons.mjs'
import { tvService } from './photo-library.fixture.mjs'
import { peerInSubnet, startControl } from './server.mjs'
import { adminCommand } from './socket.mjs'
import { createGamePhotosReader } from '../games-photos.mjs'
import { parseManifest, serializeNowStatus } from '../published-manifest.mjs'
import { syntheticJpeg, syntheticPhotoId } from '../published.fixture.mjs'
import { photoStore } from './photos.mjs'
import { isJpeg } from '../photos.mjs'
import { atomicPhotoFile, preparedJpeg } from './photo-files.mjs'
import { createFakeImmich, makeSyntheticJpeg, makeSyntheticWebp } from './immich.fixture.mjs'

const day = 86_400_000
const idMissing = '00000000-0000-0000-0000-000000000000'
let root, tlsDirectory
let fixtureIndex = 0
before(() => {
  root = mkdtempSync(join(tmpdir(), 'ht-control-'))
  tlsDirectory = join(root, 'tls')
  makeTLS(tlsDirectory)
})
after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function makeTLS(directory, name = 'localhost') {
  mkdirSync(directory, { mode: 0o750 })
  const config = join(directory, 'openssl.cnf')
  writeFileSync(config, `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${name}\n[ext]\nsubjectAltName=DNS:${name}\n`)
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-out', join(directory, 'cert.pem'), '-keyout', join(directory, 'key.pem')],
  { stdio: 'ignore' })
  const identity = join(directory, 'identity.pem')
  writeFileSync(identity, Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(directory, name)))))
  chmodSync(identity, 0o640)
}

function client(control) {
  const origin = new URL(control.origin)
  function open(path, { method = 'GET', cookie, body, headers = {}, chunks = false, localAddress, port = control.port, agent } = {}) {
    const bytes = body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body)) ? body : JSON.stringify(body)
    const req = request({
      host: '127.0.0.1', port, agent, path, method, localAddress, rejectUnauthorized: false,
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
          const parts = []
          for await (const part of response) parts.push(part)
          const bytes = Buffer.concat(parts)
          const text = bytes.toString()
          resolve({
            status: response.statusCode, headers: response.headers, text, bytes,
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

function configuration(overrides = {}) {
  return {
    state: join(root, String(++fixtureIndex)), name: 'localhost', port: 0, interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory, tlsUid: process.geteuid(), tlsGid: process.getegid(), ...overrides
  }
}

async function fixture(t, options = {}) {
  let time = Date.now()
  const reports = []
  const configs = options.photos ? photoConfiguration(options.config) : configuration(options.config)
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
  // A member in these tests has every switch off, unless the test turns some on.
  async function makeInvite(actor, role = 'member', rights = []) {
    const reply = await post('/api/invites', { role, rights }, actor.browser)
    assert.equal(reply.status, 200)
    return reply.data
  }
  async function confirm(actor, waiting, name = waiting.name) {
    return post('/api/joins/confirm', { id: waiting.id, code: waiting.code, name }, actor.browser)
  }
  async function addDevice(actor, role = 'member', name = 'Test tablet', rights = []) {
    const { secret } = await makeInvite(actor, role, rights)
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

// Who each address is for, written out here a second time so that a slip in http.mjs shows.
const allowed = {
  public: () => true,
  anyone: () => true,
  joining: person => !person.role,
  member: person => Boolean(person.role),
  owner: person => person.role === 'owner',
  photos: person => person.role === 'owner' || person.rights?.includes('photos'),
  uploads: person => person.role === 'owner' || person.rights?.includes('uploads'),
  games: person => person.role === 'owner' || person.rights?.includes('games'),
  tv: person => person.role === 'owner' || person.rights?.includes('tv'),
  'tv-remote': person => person.role === 'owner' || ['tv', 'tv-remote'].some(right => person.rights?.includes(right)),
  'tv-apps': person => person.role === 'owner' || ['tv', 'tv-remote', 'tv-apps'].some(right => person.rights?.includes(right))
}

test('every address across every kind of person: signed out, waiting, removed, each switch alone, and an owner', { timeout: 60_000 }, async t => {
  const f = await fixture(t, { photos: true })
  const owner = await f.firstOwner()
  const removed = await f.addDevice(owner)
  assert.equal((await f.post('/api/devices/remove', { id: removed.id }, owner.browser)).status, 200)
  const members = []
  for (const rights of [[], ['photos'], ['uploads'], ['tv'], ['games'], ['tv-apps'], ['tv-remote'], ['games', 'tv-remote']]) {
    f.advance(61_000) // Only so many may ask in one minute.
    const member = await f.addDevice(owner)
    for (const right of rights) {
      assert.equal((await f.post('/api/devices/right', { id: member.id, right, on: true }, owner.browser)).status, 200)
    }
    members.push({ who: 'member with ' + (rights.join(' and ') || 'nothing'), browser: member.browser, state: 'active', role: 'member', rights })
  }
  const invite = await f.makeInvite(owner)
  const declined = await f.ask(invite.secret)
  const winner = await f.ask(invite.secret)
  const list = await f.http('/api/devices', { cookie: owner.browser })
  await f.confirm(owner, list.data.waiting.find(row => row.code === winner.data.code))
  f.advance(61_000) // More people have asked by now than may ask in one minute.
  const openInvite = await f.makeInvite(owner)
  const waiting = await f.ask(openInvite.secret)
  const people = [
    { who: 'signed out', state: 'signed-out' },
    { who: 'waiting', browser: waiting.browser, state: 'waiting' },
    { who: 'declined', browser: declined.browser, state: 'declined' },
    { who: 'removed', browser: removed.browser, state: 'removed' },
    ...members,
    { who: 'owner', browser: owner.browser, state: 'active', role: 'owner' }
  ]
  const checks = {
    '/': { method: 'GET', who: 'public', status: [200] },
    '/photos': { method: 'GET', who: 'public', status: [200] },
    '/check': { method: 'GET', who: 'public', status: [200] },
    '/tv': { method: 'GET', who: 'public', status: [200] },
    '/games': { method: 'GET', who: 'public', status: [200] },
    '/albums': { method: 'GET', who: 'public', status: [200] },
    '/join': { method: 'GET', who: 'public', status: [200] },
    '/devices': { method: 'GET', who: 'public', status: [200] },
    '/settings': { method: 'GET', who: 'public', status: [200] },
    '/across': { method: 'GET', who: 'public', status: [200] },
    '/played': { method: 'GET', who: 'public', status: [200] },
    '/away.js': { method: 'GET', who: 'public', status: [200] },
    '/api/reach': { method: 'GET', who: 'public', status: [200] },
    '/api/key': { method: 'POST', body: { key: 'x' }, who: 'member', status: [400] },
    '/api/come-back': { method: 'POST', body: { key: null }, who: 'anyone', status: [200, 409] },
    '/updates.js': { method: 'GET', who: 'public', status: [200] },
    '/control.js': { method: 'GET', who: 'public', status: [200] },
    '/qr.js': { method: 'GET', who: 'public', status: [200] },
    '/albums.js': { method: 'GET', who: 'public', status: [200] },
    '/albums-look.js': { method: 'GET', who: 'public', status: [200] },
    '/camera-row.js': { method: 'GET', who: 'public', status: [200] },
    '/house-people.js': { method: 'GET', who: 'public', status: [200] },
    '/far-evening.js': { method: 'GET', who: 'public', status: [200] },
    '/games-page.js': { method: 'GET', who: 'public', status: [200] },
    '/tap-guard.js': { method: 'GET', who: 'public', status: [200] },
    '/sign-back.js': { method: 'GET', who: 'public', status: [200] },
    '/screen-height.js': { method: 'GET', who: 'public', status: [200] },
    '/tv-shared.js': { method: 'GET', who: 'public', status: [200] },
    ...Object.fromEntries([...readGameIcons().keys()]
      .map(id => ['/game-icons/' + id + '.svg', { method: 'GET', who: 'public', status: [200] }])),
    '/game-photos.js': { method: 'GET', who: 'public', status: [200] },
    '/photo-changes.js': { method: 'GET', who: 'public', status: [200] },
    '/photo-select.js': { method: 'GET', who: 'public', status: [200] },
    '/people.js': { method: 'GET', who: 'public', status: [200] },
    '/rights.js': { method: 'GET', who: 'public', status: [200] },
    '/review.js': { method: 'GET', who: 'public', status: [200] },
    '/remote.js': { method: 'GET', who: 'public', status: [200] },
    '/tv-page.js': { method: 'GET', who: 'public', status: [200] },
    '/upload-page.js': { method: 'GET', who: 'public', status: [200] },
    ...Object.fromEntries(['parts.js', 'dates.js', 'photo-date.js', 'upload-pictures.js', 'dropped-photos.js', 'live.js', 'tv-now.js', 'screen-settings.js', 'settings-page.js', 'photos-page.js', 'played-page.js', 'photo-grid.js', 'photo-icons.js', 'photo-list.js', 'photo-viewer.js', 'show-now.js', 'check-page.js', 'people-page.js', 'entry.js', 'base.css', 'entry.css',
      'photos.css', 'albums.css', 'check.css', 'tv.css', 'games.css', 'people.css'].map(file => ['/' + file, { method: 'GET', who: 'public', status: [200] }])),
    '/api/session': { method: 'GET', who: 'anyone', status: [200] },
    '/api/join-cookie': { method: 'POST', body: {}, who: 'joining', status: [200] },
    // This server has no second address, so nobody can make or use a link to one.
    '/api/crossing': { method: 'POST', body: {}, who: 'member', status: [404] },
    '/api/cross-preview': { method: 'POST', body: { secret: openInvite.secret }, who: 'anyone', status: [404] },
    '/api/cross': { method: 'POST', body: { secret: openInvite.secret }, who: 'anyone', status: [404] },
    '/api/join-preview': { method: 'POST', body: { secret: openInvite.secret }, who: 'joining', status: [200] },
    '/api/join': { method: 'POST', body: { secret: openInvite.secret, name: 'Test' }, who: 'joining', status: [200, 409] },
    '/api/photos': { method: 'GET', who: 'member', status: [200] },
    '/api/played': { method: 'GET', who: 'member', status: [200] },
    '/api/now': { method: 'GET', who: 'member', status: [200] },
    '/api/photos/:id/thumb': { method: 'GET', who: 'member', status: [404] },
    '/api/photos/:id/full': { method: 'GET', who: 'member', status: [404] },
    '/api/photos/upload/:id': { method: 'POST', body: 'test', headers: rawPhotoHeaders, who: 'member', status: [503] },
    '/api/photos/receipt/:id': { method: 'GET', who: 'member', status: [200] },
    '/api/photos/:id/show': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/skip': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/reconsider': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/hide': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/restore': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/delete': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/undelete': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/photos/:id/turn': { method: 'POST', body: { version: 1, to: 'left' }, who: 'photos', status: [404] },
    '/api/photos/:id/taken': { method: 'POST', body: { version: 1, taken: '2019-06' }, who: 'photos', status: [404] },
    '/api/photos/:id/games': { method: 'POST', body: { version: 0, kind: 'person', name: 'Test', year: null }, who: 'photos', status: [404] },
    '/api/photos/:id/games-remove': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    ...Object.fromEntries(['hide', 'restore', 'delete', 'undelete', 'remove'].map(action => ['/api/photos/many/' + action,
      { method: 'POST', body: { photos: [{ id: syntheticPhotoId(0), version: 1 }] }, who: action === 'remove' ? 'owner' : 'photos', status: [200] }])),
    '/api/albums': { method: 'GET', who: 'photos', status: [200] },
    '/api/albums/create': { method: 'POST', body: { name: 'Test album' }, who: 'photos', status: [200, 409] },
    '/api/albums/:id/rename': { method: 'POST', body: { version: 1, name: 'Test album' }, who: 'photos', status: [404] },
    '/api/albums/:id/remove': { method: 'POST', body: { version: 1 }, who: 'photos', status: [404] },
    '/api/albums/:id/photos': { method: 'POST', body: { add: [], remove: [] }, who: 'photos', status: [404] },
    '/api/tv-choice': { method: 'POST', body: { version: 1, mode: 'all', albums: [] }, who: 'photos', status: [200, 409] },
    '/api/review': { method: 'GET', who: 'photos', status: [200] },
    '/api/review/skipped': { method: 'GET', who: 'photos', status: [200] },
    '/api/review/skipped/:id': { method: 'GET', id: `1-${idMissing}`, who: 'photos', status: [200] },
    '/api/review/:id/preview': { method: 'GET', id: idMissing, who: 'photos', status: [404] },
    '/api/review/:id/thumb': { method: 'GET', id: idMissing, who: 'photos', status: [404] },
    '/api/review/:id/approve': { method: 'POST', id: idMissing, body: { version: 1 }, who: 'photos', status: [404] },
    '/api/review/:id/skip': { method: 'POST', id: idMissing, body: { version: 1 }, who: 'photos', status: [404] },
    '/api/review/:id/back': { method: 'POST', id: idMissing, body: { version: 1 }, who: 'photos', status: [404] },
    '/api/review/check': { method: 'POST', body: {}, who: 'photos', status: [200] },
    '/api/settings': { method: 'GET', who: 'tv-apps', status: [200] },
    '/api/settings/speed': { method: 'POST', body: { seconds: 8, version: 1 }, who: 'tv', status: [200, 409] },
    '/api/settings/theme': { method: 'POST', body: { theme: 'none', version: 1 }, who: 'tv', status: [200, 409] },
    '/api/settings/dates': { method: 'POST', body: { dates: false, version: 1 }, who: 'tv', status: [200, 409] },
    '/api/settings/message': { method: 'POST', body: { text: 'Test', expiry: 'midnight', version: 1 }, who: 'tv-apps', status: [200, 409] },
    '/api/settings/message/clear': { method: 'POST', body: { version: 2 }, who: 'tv-apps', status: [200, 409] },
    '/api/tv': { method: 'GET', who: 'tv-apps', status: [200] },
    '/api/tv/open': { method: 'POST', body: { app: 'YouTube' }, who: 'tv-apps', status: [503] },
    '/api/tv/return': { method: 'POST', body: {}, who: 'tv-apps', status: [503] },
    '/api/tv/game': { method: 'POST', body: {}, who: 'games', status: [503] },
    '/api/tv/go': { method: 'POST', body: { ticket: '0'.repeat(32) }, who: 'tv-apps', status: [404] },
    '/api/tv/key': { method: 'POST', body: { key: 'ok' }, headers: { 'Hafa-Change': 'a'.repeat(32) }, who: 'tv-remote', status: [503] },
    '/api/tv/pause': { method: 'POST', body: { minutes: 15 }, who: 'tv', status: [503] },
    '/api/tv/resume': { method: 'POST', body: {}, who: 'tv', status: [503] },
    '/api/tv/show': { method: 'POST', body: { photo: syntheticPhotoId(0) }, who: 'tv-remote', status: [404] },
    '/api/tv/showing': { method: 'GET', who: 'tv-remote', status: [200] },
    '/api/games': { method: 'GET', who: 'games', status: [200] },
    '/api/games/choose': { method: 'POST', body: { game: 'match' }, who: 'games', status: [503] },
    '/api/games/set': { method: 'POST', body: { game: 'match', key: 'time', value: 'normal' }, who: 'games', status: [503] },
    '/api/games/start': { method: 'POST', body: { game: 'match', room: 'r1', stage: 0 }, who: 'games', status: [503] },
    '/api/games/skip': { method: 'POST', body: { room: 'r1', stage: 0 }, who: 'games', status: [503] },
    '/api/games/play': { method: 'POST', body: { game: 'match', room: 'r1', stage: 0 }, who: 'games', status: [503] },
    '/api/games/stop': { method: 'POST', body: { game: 'match', room: 'r1', stage: 0 }, who: 'games', status: [503] },
    '/api/games/pause': { method: 'POST', body: { game: 'match', room: 'r1' }, who: 'games', status: [503] },
    '/api/games/go-on': { method: 'POST', body: { game: 'match', room: 'r1' }, who: 'games', status: [503] },
    '/api/games/remove': { method: 'POST', body: { room: 'r1', playerId: 'p1' }, who: 'games', status: [503] },
    '/api/games/end': { method: 'POST', body: { room: 'r1' }, who: 'games', status: [503] },
    '/api/games/room': { method: 'GET', who: 'member', status: [200] },
    '/api/games/picture/:id': { method: 'GET', id: 'canoe', who: 'member', status: [404] },
    '/api/games/pass': { method: 'POST', body: { room: 'r1', guest: false }, who: 'member', status: [503] },
    '/api/games/people': { method: 'GET', who: 'games', status: [200] },
    '/api/games/people/in': { method: 'POST', body: { person: 'h0' }, who: 'games', status: [503] },
    '/api/games/people/out': { method: 'POST', body: { person: 'h0' }, who: 'games', status: [503] },
    '/api/games/people/guest': { method: 'POST', body: {}, who: 'games', status: [503] },
    '/api/games/people/add': { method: 'POST', body: { name: 'Kai', little: false }, who: 'games', status: [503] },
    '/api/games/people/change': { method: 'POST', body: { person: 'h0', name: 'Kai', avatar: 'avatar-01', little: false }, who: 'games', status: [503] },
    '/api/games/people/medals': { method: 'POST', body: { on: false }, who: 'games', status: [503] },
    '/api/games/people/remove': { method: 'POST', body: { person: 'h0' }, who: 'games', status: [503] },
    '/api/games/camera': { method: 'GET', who: 'games', status: [200] },
    '/api/games/camera/code': { method: 'POST', body: { of: null }, who: 'games', status: [503] },
    '/api/games/camera/remove': { method: 'POST', body: { of: null }, who: 'games', status: [503] },
    '/api/games/far': { method: 'GET', who: 'games', status: [200] },
    '/api/games/far/open': { method: 'POST', body: { names: false }, who: 'owner', status: [409] },
    '/api/games/far/close': { method: 'POST', body: {}, who: 'owner', status: [409] },
    '/api/games/far/new-link': { method: 'POST', body: {}, who: 'owner', status: [409] },
    '/api/games/far/names': { method: 'POST', body: { show: false }, who: 'owner', status: [409] },
    '/api/games/far/let-in': { method: 'POST', body: { id: 'g1' }, who: 'owner', status: [409] },
    '/api/games/far/remove': { method: 'POST', body: { id: 'g1' }, who: 'owner', status: [409] },
    '/api/games/far/link': { method: 'POST', body: {}, who: 'owner', status: [409] },
    '/api/games/tv': { method: 'GET', who: 'games', status: [200] },
    '/api/games/tv/return': { method: 'POST', body: {}, who: 'games', status: [503] },
    '/api/games/tv/go': { method: 'POST', body: { ticket: '0'.repeat(32) }, who: 'games', status: [404] },
    '/api/devices': { method: 'GET', who: 'owner', status: [200] },
    '/api/invites': { method: 'POST', body: { role: 'member' }, who: 'owner', status: [200] },
    '/api/invites/cancel': { method: 'POST', body: { id: idMissing }, who: 'owner', status: [404] },
    '/api/joins/confirm': { method: 'POST', body: { id: idMissing, code: '0000', name: 'Test' }, who: 'owner', status: [404] },
    '/api/devices/rename': { method: 'POST', body: { id: idMissing, name: 'Test' }, who: 'owner', status: [404] },
    '/api/devices/right': { method: 'POST', body: { id: idMissing, right: 'tv', on: true }, who: 'owner', status: [404] },
    '/api/devices/role': { method: 'POST', body: { id: idMissing, role: 'member' }, who: 'owner', status: [404] },
    '/api/devices/remove': { method: 'POST', body: { id: idMissing }, who: 'owner', status: [404] }
  }
  assert.deepEqual([...controlRoutes.keys()].sort(), Object.keys(checks).sort())
  for (const person of people) {
    f.advance(61_000) // Each person tries two wrong links, and only five a minute are allowed.
    const before = await f.http('/api/devices', { cookie: owner.browser })
    for (const [path, route] of controlRoutes) {
      const { method, body, headers, status, id, who } = checks[path]
      const label = `${method} ${path}: ${person.who}`
      assert.equal(route.method, method, path)
      const reply = await f.http(path.replace(':id', id ?? syntheticPhotoId(0)), { cookie: person.browser, method, body, headers })
      if (allowed[who](person)) assert.ok(status.includes(reply.status), `${label} got ${reply.status}`)
      else if (who === 'joining') assert.deepEqual([reply.status, reply.data], [409, { error: 'already-approved' }], label)
      else assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }], label)
      if (!path.startsWith('/api/') || path === '/api/reach') assert.doesNotMatch(reply.text, /Test owner|Test tablet/)
      else {
        assert.equal(reply.headers['hafa-access'], person.role && [person.role, ...(person.rights ?? [])].join(' '), label)
        assert.equal(reply.headers['hafa-page'], person.role && pageVersion, label)
      }
      if (path === '/api/session') {
        assert.equal(reply.data.state, person.state)
        assert.equal(reply.data.code, person.state === 'waiting' ? waiting.data.code : undefined)
        assert.equal(reply.data.name, person.role && (person.role === 'owner' ? 'Test owner' : 'Test tablet'))
      }
    }
    if (person.role !== 'owner') {
      assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data.invites, before.data.invites)
      assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data.devices.map(({ lastSeen, ...rest }) => rest),
        before.data.devices.map(({ lastSeen, ...rest }) => rest))
    }
  }
  assert.equal((await f.http('/api/unknown')).status, 404)
  assert.equal((await f.http('/api/invites')).status, 405)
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

test('an old or unknown address opens a page, and everything else keeps its 404', async t => {
  const f = await fixture(t)
  const opened = { 'Sec-Fetch-Dest': 'document' }
  for (const [path, page] of [
    ['/review', '/check'], ['/remote', '/'], ['/Remote/', '/'], ['/TV/', '/'], ['/settings/', '/settings'], ['/people', '/devices'], ['/nothing/here', '/'], ['//evil.example', '/'],
    ['/photos/', '/photos'], ['/Albums', '/albums'], ['/photos?from=mail', '/photos'], ['/?x=1', '/'], ['/__proto__', '/']
  ]) {
    const reply = await f.http(path, { headers: opened })
    assert.deepEqual([reply.status, reply.headers.location, reply.text], [302, page, ''], path)
    assert.match(reply.headers['cache-control'], /no-store/)
    assert.equal((await f.http(page, { headers: opened })).status, 200, page)
  }
  assert.equal((await f.http('/review', { headers: { Accept: 'text/html,application/xhtml+xml' } })).status, 302, 'an older phone doesn’t say what it’s for')
  for (const [path, options] of [
    ['/review', {}], ['/gone.js', { headers: { 'Sec-Fetch-Dest': 'script' } }], ['/pic/none', { headers: { 'Sec-Fetch-Dest': 'image' } }],
    ['/api/nothing', { headers: opened }], ['/api', { headers: opened }], ['/review', { method: 'POST', body: {}, headers: opened }]
  ]) {
    const reply = await f.http(path, options)
    assert.deepEqual([reply.status, reply.data], [404, { error: 'not-found' }], path)
  }
  assert.equal((await f.http('/review', { headers: { ...opened, Host: 'elsewhere.example' } })).status, 421)
  for (const path of ['/API', '/Api/photos', '/API/nothing/']) assert.equal((await f.http(path, { headers: opened })).status, 404, path)

  // Many slashes cost nothing, not even for somebody who isn't signed in.
  for (const [path, page] of [['/' + 'photos' + '/'.repeat(15_000), '/photos'], ['/'.repeat(15_000) + 'x', '/']]) {
    const began = process.cpuUsage()
    assert.equal((await f.http(path, { headers: opened })).headers.location, page)
    const { user, system } = process.cpuUsage(began)
    assert.ok(user + system < 150_000, 'it took ' + (user + system) / 1000 + ' ms of work')
  }

  // As with any other answer, nothing that's left of the request is read as the next one.
  assert.notEqual((await f.http('/review', { headers: opened })).headers.connection, 'close')
  const unread = await f.http('/review', { headers: { ...opened, 'Content-Length': '5' } })
  assert.deepEqual([unread.status, unread.headers.connection], [302, 'close'])
  const expecting = await f.http('/review', { headers: { ...opened, Expect: '100-continue' } })
  assert.deepEqual([expecting.status, expecting.headers.connection], [302, 'close'])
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
  assert.equal((await f.command('confirm', pending.data.code)).error, 'join-unavailable')
  assert.equal((await f.http('/api/session', { cookie: owner.browser })).data.state, 'active')
  assert.equal((await f.http('/api/session', { cookie: pending.browser })).data.state, 'cancelled')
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
  const early = f.open('/api/invites', { method: 'POST', cookie: owner.browser,
    headers: { 'Content-Length': 3000, Expect: '100-continue' } })
  early.req.once('continue', () => early.req.destroy(Error('oversized body was accepted')))
  early.req.flushHeaders()
  assert.equal((await early.result).status, 413)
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
  assert.equal((await f.ask(token(), 'Test', cookie)).status, 429)
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).data.error, 'invite-full')
  f.advance(60_000)
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).data.error, 'invite-full')
  for (let i = 0; i < 9; i++) assert.equal((await f.ask(invite.secret, 'Test', cookie)).data.error, 'invite-full')
  assert.equal((await f.ask(invite.secret, 'Test', cookie)).status, 429)
  for (let i = 0; i < 120; i++) {
    assert.equal((await f.post('/api/devices/rename', { id: owner.id, name: 'Test owner' }, owner.browser)).status, 200)
  }
  assert.equal((await f.post('/api/devices/rename', { id: owner.id, name: 'Test owner' }, owner.browser)).status, 429)
})

function syntheticRoute(overrides = {}) {
  return {
    method: 'PATCH', needs: 'owner', body: { kind: 'none', size: 0 },
    type: 'application/json', handler: () => ({}), ...overrides
  }
}

test('route table rejects undeclared methods, access, bodies, limits and options before listening', () => {
  for (const [overrides, expected] of [
    [{ method: 'UNKNOWN' }, 'invalid-route'],
    [{ needs: undefined }, 'invalid-route-access'],
    [{ needs: 'administrator' }, 'invalid-route-access'],
    [{ needs: ['owner'] }, 'invalid-route-access'],
    [{ public: false }, 'invalid-route-access'],
    [{ public: true }, 'invalid-route-access'],
    [{ body: undefined }, 'invalid-route-body'],
    [{ body: { kind: 'none' } }, 'invalid-route-body'],
    [{ body: { kind: 'json', size: 0 } }, 'invalid-route-body'],
    [{ body: { kind: 'typo', size: 0 } }, 'invalid-route-body'],
    [{ body: { kind: 'json', size: 10, typo: true } }, 'invalid-route-body'],
    [{ body: { kind: 'raw', size: 4, type: 'image/jpeg', read() {} } }, 'invalid-route-body'],
    [{ body: { kind: 'raw', size: 4, type: 'image/jpeg', read() {}, ...uploadDeadlines, idleMs: 0 } }, 'invalid-route-body'],
    [{ param: /[a-f]+/ }, 'invalid-route'],
    [{ type: 'image/jpeg' }, 'invalid-route'],
    [{ type: [] }, 'invalid-route'],
    [{ type: ['image/png'], visible: () => true }, 'invalid-route'],
    [{ type: ['image/jpeg', 'image/jpeg'], visible: () => true }, 'invalid-route'],
    [{ type: ['image/jpeg', 'image/webp'] }, 'invalid-route'],
    [{ method: 'GET', prepare: 'not-a-function', visible: () => true }, 'invalid-route'],
    [{ method: 'GET', prepare: () => {} }, 'invalid-route'],
    [{ method: 'POST', prepare: () => {}, visible: () => true }, 'invalid-route'],
    [{ method: 'GET', first: () => {}, visible: () => true }, 'invalid-route'],
    [{ method: 'POST', first: () => {} }, 'invalid-route'],
    [{ method: 'POST', first: 'not-a-function', visible: () => true }, 'invalid-route'],
    [{ harmless: 'yes' }, 'invalid-route'],
    [{ method: 'GET', harmless: true }, 'invalid-route'],
    [{ secret: 'yes' }, 'invalid-route'],
    [{ method: 'GET', secret: true }, 'invalid-route'],
    [{ also: () => 'games' }, 'invalid-route'],
    [{ also: 'games', act: () => {} }, 'invalid-route'],
    [{ typo: true }, 'invalid-route']
  ]) {
    const routes = new Map([['/ok', syntheticRoute()], ['/broken', syntheticRoute(overrides)]])
    assert.throws(() => controlHTTP({ routes }), { message: expected })
  }
  for (const [path, param] of [['/image/:id', undefined], ['/image/:id', /[a-f]+/g], ['/image/:id/:id', /[a-f]+/]]) {
    assert.throws(() => controlHTTP({ routes: new Map([[path, syntheticRoute({ param })]]) }), /invalid-route/)
  }
})

async function standalone(t, options = {}) {
  const sockets = new Set()
  let origin
  const server = controlHTTP({
    tls: {
      cert: readFileSync(join(tlsDirectory, 'cert.pem')),
      key: readFileSync(join(tlsDirectory, 'key.pem'))
    },
    getOrigin: () => origin, sockets, allowedPeer: () => true, now: Date.now,
    store: syntheticOwner, transaction: job => job(), report: () => {}, ...options
  })
  t.after(async () => {
    const done = new Promise(resolve => server.close(resolve))
    for (const socket of sockets) socket.destroy()
    await done
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  origin = new URL('https://localhost:' + port)
  return { ...client({ origin, port }), origin: origin.origin, port, sockets, server }
}

test('the work before a change only starts for something this person may see', async t => {
  let worked = 0
  const f = await standalone(t, { routes: new Map([['/change/:id', syntheticRoute({
    method: 'POST', body: { kind: 'json', size: 100 }, param: /[0-9a-f]{32}/, visible: ({ id }) => id === idSeen,
    first: async () => ++worked, handler: ({ prepared }) => ({ prepared })
  })]]) })
  const idSeen = syntheticPhotoId(1)
  assert.equal((await f.http('/change/' + syntheticPhotoId(2), { method: 'POST', body: {} })).status, 404)
  assert.equal(worked, 0)
  assert.deepEqual((await f.http('/change/' + idSeen, { method: 'POST', body: {} })).data, { prepared: 1 })
})

test('bodyless non-GET checks Origin and authorizes inside its transaction', async t => {
  let inTransaction = false
  let revokeAtBegin = true
  const writes = []
  const f = await standalone(t, {
    routes: new Map([['/patch', syntheticRoute({
      handler() {
        assert.equal(inTransaction, true)
        writes.push('saved')
        return {}
      }
    })]]),
    store: {
      identity: () => inTransaction && revokeAtBegin ? { state: 'removed' } : { state: 'active', role: 'owner' },
      touch() {}
    },
    transaction(job) {
      inTransaction = true
      try { return job() } finally { inTransaction = false }
    }
  })
  const patch = Origin => f.http('/patch', { method: 'PATCH', headers: { Origin } })
  assert.equal((await patch()).data.error, 'origin-denied')
  assert.equal((await patch(f.origin)).data.error, 'access-denied')
  assert.deepEqual(writes, [])
  revokeAtBegin = false
  assert.equal((await patch(f.origin)).status, 200)
  assert.deepEqual(writes, ['saved'])
})

test('raw body streams under a ceiling and bytes require current visibility', async t => {
  const saved = []
  let staged = 0
  let visible = true
  let active = true
  const during = Promise.withResolvers()
  const continueReading = Promise.withResolvers()
  let pause = false
  let inTransaction = false
  const upload = syntheticRoute({
    method: 'PUT',
    body: {
      kind: 'raw', type: 'application/octet-stream', size: 4, ...uploadDeadlines,
      async read(chunks, onCleanup) {
        staged++
        onCleanup(() => { staged-- })
        const pieces = []
        for await (const chunk of chunks) {
          pieces.push(chunk)
          if (pause) {
            during.resolve()
            await continueReading.promise
          }
        }
        return Buffer.concat(pieces)
      }
    },
    handler({ data }) {
      assert.equal(inTransaction, true)
      saved.push(data)
      return {}
    }
  })
  const f = await standalone(t, {
    routes: new Map([['/upload', upload], ['/image', syntheticRoute({
      method: 'GET', type: 'image/jpeg', handler: () => Buffer.from([255, 216, 0, 255, 217]),
      visible: () => visible
    })]]),
    store: { identity: () => active ? { state: 'active', role: 'owner' } : { state: 'removed' }, touch() {} },
    transaction(job) {
      inTransaction = true
      try { return job() } finally { inTransaction = false }
    },
    beforeReply(path) {
      if (path === '/image' && saved.length) visible = false
    }
  })
  const image = await f.http('/image')
  assert.equal(image.headers['content-type'], 'image/jpeg')
  assert.deepEqual(image.bytes, Buffer.from([255, 216, 0, 255, 217]))
  const headers = { Origin: f.origin, 'Content-Type': 'application/octet-stream' }
  const put = (body, extra) => f.http('/upload', { method: 'PUT', body, headers: { ...headers, ...extra } })
  assert.equal((await put('12345')).status, 413)
  assert.equal((await put('12', { 'Content-Type': 'application/json' })).status, 415)
  const over = f.open('/upload', { method: 'PUT', headers, chunks: true })
  over.req.write('123')
  over.req.end('45')
  assert.equal((await over.result).status, 413)
  assert.equal(staged, 0)
  assert.deepEqual(saved, [])
  assert.equal((await put(Buffer.from([255, 0, 1, 2]))).status, 200)
  assert.deepEqual(saved, [Buffer.from([255, 0, 1, 2])])
  assert.deepEqual((await f.http('/image')).data, { error: 'access-denied' })
  pause = true
  const revoked = put('1234')
  await during.promise
  active = false
  continueReading.resolve()
  assert.deepEqual((await revoked).data, { error: 'access-denied' })
  assert.equal(staged, 0)
  assert.equal(saved.length, 1)
})

test('subnet checks reject other networks and connect-time and request-time policy both apply', async t => {
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '192.0.2.200'), true)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '192.0.3.10'), false)
  assert.equal(peerInSubnet('192.0.2.10', '0.0.0.0', '192.0.2.10'), false)
  assert.equal(peerInSubnet('192.0.2.10', '255.255.255.0', '::1'), false)
  const outside = await standalone(t, { allowedPeer: () => false })
  await assert.rejects(outside.http('/'), { code: 'ECONNRESET' })
  assert.equal(outside.sockets.size, 0)
  let checks = 0
  const changed = await standalone(t, { allowedPeer: () => ++checks === 1 })
  assert.equal((await changed.http('/')).data.error, 'peer-denied')
})

async function openTCP(port) {
  const socket = createConnection({ host: '127.0.0.1', port })
  socket.on('error', () => {})
  await once(socket, 'connect')
  return socket
}

function closedWithin(socket, ms) {
  if (socket.closed) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy()
      reject(Error('connection did not close'))
    }, ms)
    socket.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

test('per-peer connection capacity is released when a raw connection closes', async t => {
  const f = await standalone(t)
  const held = []
  t.after(() => held.forEach(socket => socket.destroy()))
  for (let i = 0; i < 32; i++) held.push(await openTCP(f.port))
  const excess = await openTCP(f.port)
  await closedWithin(excess, 1000)
  assert.equal(f.sockets.size, 32)
  const released = held.pop()
  const serverSide = [...f.sockets].find(socket => socket.remotePort === released.localPort)
  assert.ok(serverSide)
  released.destroy()
  await closedWithin(serverSide, 1000)
  assert.equal((await f.http('/')).status, 200)
})

// A phone's Wi-Fi: it can lose a connection at any moment, and the phone doesn't notice when the server hangs up.
async function phoneLine(t, control) {
  const line = { cut: null }
  const sockets = new Set()
  const proxy = createServer({ allowHalfOpen: true }, phone => {
    const server = createConnection({ host: '127.0.0.1', port: control.port, allowHalfOpen: true })
    let gone = false
    const hangUp = () => { phone.destroy(); server.destroy() }
    for (const socket of [phone, server]) {
      sockets.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => sockets.delete(socket))
    }
    for (const event of ['end', 'close']) server.on(event, () => { gone = true })
    phone.on('close', () => server.destroy())
    phone.on('data', bytes => {
      const { cut } = line
      if (cut) line.cut = null
      if (gone || cut === 'before the request') return hangUp()
      if (cut === 'halfway through the request') return server.write(bytes.subarray(0, bytes.length / 2), hangUp)
      if (cut === 'before the answer') server.removeAllListeners('data').once('data', hangUp)
      server.write(bytes)
    })
    server.on('data', bytes => phone.write(bytes))
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => {
    agent.destroy()
    for (const socket of sockets) socket.destroy()
    proxy.close()
  })
  return Object.assign(line, { port: proxy.address().port, agent })
}

const changeNumber = () => randomUUID().replaceAll('-', '')

test('a change still arrives after the page was left alone for a while', { timeout: 20_000 }, async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const line = await phoneLine(t, f.control)
  const through = { port: line.port, agent: line.agent, cookie: owner.browser }
  const invite = await f.makeInvite(owner)
  const list = await f.http('/api/devices', through)
  assert.equal(list.data.invites.length, 1)
  await delay(6500) // Node hangs up after 5 seconds unless told otherwise.
  const cancel = f.open('/api/invites/cancel', { ...through, method: 'POST', body: { id: invite.id } })
  cancel.send()
  assert.equal((await cancel.result).status, 200)
  assert.equal(cancel.req.reusedSocket, true)
  assert.equal(list.headers['keep-alive'], 'timeout=75')
  assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data.invites, [])
})

test('a change happens once wherever the connection breaks, and its repeat gets the answer', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const line = await phoneLine(t, f.control)
  const invites = async () => (await f.http('/api/devices', { cookie: owner.browser })).data.invites
  for (const [index, cut] of ['before the request', 'halfway through the request', 'before the answer'].entries()) {
    const options = {
      port: line.port, agent: line.agent, cookie: owner.browser, method: 'POST',
      body: { role: 'member', name: cut }, headers: { 'Hafa-Change': changeNumber() }
    }
    await f.http('/api/session', { port: line.port, agent: line.agent })
    line.cut = cut
    await assert.rejects(f.http('/api/invites', options), cut)
    const first = await invites()
    assert.equal(first.length, index + (cut === 'before the answer' ? 1 : 0), cut)
    const reply = await f.http('/api/invites', options)
    assert.equal(reply.status, 200, cut)
    const after = await invites()
    assert.equal(after.length, index + 1, cut)
    assert.equal(after.find(invite => invite.name === cut).id, reply.data.id)
    assert.equal((await f.http('/api/join-preview', { method: 'POST', body: { secret: reply.data.secret } })).data.state, 'open')
    assert.deepEqual((await f.http('/api/invites', options)).data, reply.data)
  }
  assert.equal((await invites()).length, 3)
})

test('the answer to a change belongs to one device, one address and one content', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const other = await f.addDevice(owner, 'owner', 'Second owner')
  const headers = { 'Hafa-Change': changeNumber() }
  const send = (path, body, actor, extra = headers) => f.post(path, body, actor?.browser, extra)
  const first = await send('/api/invites', { role: 'member' }, owner)
  assert.equal(first.status, 200)
  for (const [path, body] of [['/api/invites', { role: 'owner' }], ['/api/invites/cancel', { role: 'member' }]]) {
    const reply = await send(path, body, owner)
    assert.deepEqual([reply.status, reply.data], [409, { error: 'change-number-used' }], path)
  }
  const theirs = await send('/api/invites', { role: 'member' }, other)
  assert.equal(theirs.status, 200)
  assert.notEqual(theirs.data.secret, first.data.secret)
  assert.equal((await send('/api/invites', { role: 'member' })).status, 403)
  for (const number of ['', 'short', headers['Hafa-Change'].toUpperCase() + 'A', headers['Hafa-Change'] + ', ' + changeNumber()]) {
    assert.equal((await send('/api/invites', { role: 'member' }, owner, { 'Hafa-Change': number })).data.error, 'invalid-change-number')
  }
  // Without the owner's access the link is gone too, also for the browser that made it.
  assert.equal((await f.post('/api/devices/remove', { id: owner.id }, other.browser)).status, 200)
  const removed = await send('/api/invites', { role: 'member' }, owner)
  assert.deepEqual([removed.status, removed.data], [403, { error: 'access-denied' }])
})

test('a repeat is refused when what the device may do has changed', async t => {
  let rights = ['photos', 'tv']
  let done = 0
  const f = await standalone(t, {
    store: { identity: () => ({ id: 'example', role: 'member', rights, state: 'active' }), touch() {} },
    routes: new Map([['/change', syntheticRoute({
      method: 'POST', needs: 'photos', body: { kind: 'json', size: 100 }, handler: () => ({ done: ++done })
    })]])
  })
  const options = {
    method: 'POST', cookie: '__Host-hafa=' + token(), body: {}, headers: { 'Hafa-Change': changeNumber() }
  }
  assert.deepEqual((await f.http('/change', options)).data, { done: 1 })
  rights = ['tv']
  assert.deepEqual((await f.http('/change', options)).data, { error: 'access-denied' })
  rights = ['photos'] // Another switch changed, which this doesn't need.
  assert.deepEqual((await f.http('/change', options)).data, { done: 1 })
  assert.equal(done, 1)
})

test('a refused change is not kept, so its repeat counts once things have changed', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const remove = () => f.post('/api/devices/remove', { id: owner.id }, owner.browser, { 'Hafa-Change': '0'.repeat(32) })
  assert.equal((await remove()).data.error, 'last-owner')
  assert.equal((await remove()).data.error, 'last-owner')
  await f.addDevice(owner, 'owner')
  assert.equal((await remove()).status, 204)
  assert.equal((await f.http('/api/session', { cookie: owner.browser })).data.state, 'removed')
})

test('a repeat waits for the first change, which goes on without its connection', async t => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let done = 0
  let busy = false
  let stopped = false
  const f = await standalone(t, {
    store: syntheticOwner,
    photoReady() { if (busy) throw new ControlError(503, 'photo-checking') },
    routes: new Map([['/change', syntheticRoute({
      method: 'POST', body: { kind: 'json', size: 100 }, photoState: true, handler: () => ({}),
      async act(_context, signal) {
        busy = true
        started.resolve()
        await finish.promise
        stopped = signal.aborted
        busy = false
        return { done: ++done }
      }
    })]])
  })
  const options = number => ({
    method: 'POST', cookie: '__Host-hafa=' + token(), body: {}, headers: { 'Hafa-Change': number }
  })
  const change = options(changeNumber())
  const first = f.open('/change', change)
  const lost = assert.rejects(first.result)
  first.send()
  await started.promise
  first.req.destroy()
  await lost
  const repeats = [f.http('/change', change), f.http('/change', change)]
  await delay(100)
  assert.equal((await f.http('/change', options(changeNumber()))).data.error, 'photo-checking')
  finish.resolve()
  for (const reply of await Promise.all(repeats)) assert.deepEqual([reply.status, reply.data], [200, { done: 1 }])
  assert.equal(stopped, false)
})

test('a TV command that may have been sent is never sent again by a repeat', async t => {
  let sent = 0
  let refuse = true
  const f = await standalone(t, {
    store: syntheticOwner,
    routes: new Map([['/pause', syntheticRoute({
      method: 'POST', body: { kind: 'json', size: 100 }, tvAction: true,
      handler() {
        if (refuse) throw new ControlError(409, 'not-now')
        return {}
      },
      async act() {
        sent++
        throw new ControlError(503, 'tv-unavailable') // The command went out, its answer never came.
      }
    })]])
  })
  const cookie = '__Host-hafa=' + token()
  const send = number => f.http('/pause', { method: 'POST', cookie, body: {}, headers: { 'Hafa-Change': number } })
  const number = changeNumber()
  assert.equal((await send(number)).data.error, 'not-now')
  refuse = false
  for (let i = 0; i < 3; i++) {
    const reply = await send(number)
    assert.deepEqual([reply.status, reply.data], [503, { error: 'tv-unavailable' }])
  }
  assert.equal(sent, 1)
  await send(changeNumber())
  assert.equal(sent, 2, 'another tap is another command')
})

test('a change without a result can be repeated', async t => {
  const change = { method: 'POST', body: { kind: 'json', size: 100 }, handler: () => null }
  const f = await standalone(t, {
    routes: new Map([['/saved', syntheticRoute(change)], ['/sent', syntheticRoute({ ...change, act: async () => null })]])
  })
  const cookie = '__Host-hafa=' + token()
  for (const path of ['/saved', '/sent']) {
    const headers = { 'Hafa-Change': changeNumber() }
    for (let i = 0; i < 2; i++) {
      const reply = await f.http(path, { method: 'POST', cookie, body: {}, headers })
      assert.deepEqual([reply.status, reply.data], [200, null], path)
    }
  }
})

test('an answer that was pushed out and given again gets its full time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let time = Date.now()
  let done = 0
  const agent = new Agent({ keepAlive: true })
  t.after(() => agent.destroy())
  const f = await standalone(t, {
    now: () => (time += 1000), store: syntheticOwner,
    routes: new Map([['/change', syntheticRoute({
      method: 'POST', body: { kind: 'json', size: 100 }, handler: () => ({ done: ++done })
    })]])
  })
  const cookie = '__Host-hafa=' + token()
  const send = async number => (await f.http('/change', {
    method: 'POST', cookie, body: {}, headers: { 'Hafa-Change': number }, agent
  })).data.done
  const number = changeNumber()
  assert.equal(await send(number), 1)
  for (let i = 0; i < 200; i++) await send(changeNumber())
  t.mock.timers.tick(200_000)
  const second = await send(number)
  assert.equal(second, 202)
  t.mock.timers.tick(150_000) // The first answer would have been forgotten by now.
  assert.equal(await send(number), second)
  t.mock.timers.tick(150_000)
  assert.equal(await send(number), 203)
})

test('every change on the page can be repeated, and a new one can too without doing anything for it', async t => {
  const done = new Map()
  const count = path => () => {
    done.set(path, (done.get(path) ?? 0) + 1)
    // A route that signs in answers with the device it signed in as.
    return { done: done.get(path), ...(controlRoutes.get(path).signsIn && { device: identity.id }) }
  }
  const identity = { id: 'example-owner', role: 'owner', state: 'active' }
  const changes = [...controlRoutes].filter(([, route]) => route.method !== 'GET')
  let current
  const f = await standalone(t, {
    store: {
      identity: () => current.needs === 'joining' ? { state: 'waiting' } : identity,
      joinInviteState: () => 'open', crossingWorks: () => true, touch() {}
    },
    routes: new Map(changes.map(([path, route]) => [path, {
      ...route, ...(route.visible && { visible: () => true }), ...(route.first && { first: async () => ({}) }),
      ...(route.act ? { handler: () => ({}), act: async () => count(path)() } : { handler: count(path) })
    }]))
  })
  const runsAgain = []
  for (const [path, route] of changes) {
    if (route.body.kind === 'raw') {
      assert.equal(path, '/api/photos/upload/:id', path + ' needs its own recovery')
      continue
    }
    assert.equal(route.body.kind, 'json', path)
    current = route
    const id = [syntheticPhotoId(0), randomUUID()].find(id => route.param?.exec(id)?.[0] === id)
    const options = {
      method: 'POST', cookie: '__Host-hafa=' + token(), body: {}, headers: { 'Hafa-Change': changeNumber() }
    }
    const replies = [await f.http(path.replace(':id', id), options), await f.http(path.replace(':id', id), options)]
    assert.deepEqual(replies.map(reply => reply.status), [200, 200], path)
    if (done.get(path) === 2) runsAgain.push(path)
    else assert.deepEqual(replies[1].data, replies[0].data, path)
  }
  // A pass, the code for a camera and the link for a guest are secrets that nothing keeps, so a repeat asks again.
  assert.deepEqual(runsAgain, ['/api/key', '/api/come-back', '/api/cross-preview', '/api/join-cookie', '/api/join-preview', '/api/games/pass', '/api/games/camera/code', '/api/games/far/link'], 'only what changes nothing may run again')
})

test('answers are forgotten after a while, and a busy device only pushes out its own', { timeout: 60_000 }, async t => {
  let time = Date.now()
  let done = 0
  const agent = new Agent({ keepAlive: true })
  t.after(() => agent.destroy())
  const serve = options => standalone(t, {
    now: () => (time += 1000), // Below the limit of changes in a minute.
    store: { identity: hash => ({ id: hash, role: 'owner', state: 'active' }), touch() {} },
    routes: new Map([['/change', syntheticRoute({
      method: 'POST', body: { kind: 'json', size: 100 }, handler: () => ({ done: ++done })
    })]]), ...options
  })
  const numbers = Array.from({ length: 201 }, changeNumber)
  const device = () => '__Host-hafa=' + token()
  const send = async (f, cookie, number) => (await f.http('/change', {
    method: 'POST', cookie, body: {}, headers: { 'Hafa-Change': number }, agent
  })).data.done

  const short = await serve({ keepChanges: 1 })
  assert.equal(await send(short, '__Host-hafa=' + 'q'.repeat(43), numbers[0]), 1)
  await delay(50)
  assert.equal(await send(short, '__Host-hafa=' + 'q'.repeat(43), numbers[0]), 2)

  const f = await serve()
  const [quiet, busy] = [device(), device()]
  const first = await send(f, quiet, numbers[0])
  const kept = []
  for (const number of numbers) kept.push(await send(f, busy, number))
  assert.equal(await send(f, quiet, numbers[0]), first)
  assert.equal(await send(f, busy, numbers[200]), kept[200])
  assert.notEqual(await send(f, busy, numbers[0]), kept[0], 'a device has room for 200')
  for (let i = 0; i < 4; i++) {
    const another = device()
    for (const number of numbers.slice(1)) await send(f, another, number)
  }
  assert.notEqual(await send(f, quiet, numbers[0]), first, 'all devices together have room for 1000')
})

test('a phone that left connections behind can still open new ones', async t => {
  const f = await standalone(t)
  const agent = new Agent({ keepAlive: true, maxFreeSockets: 40 })
  t.after(() => agent.destroy())
  assert.deepEqual(new Set((await Promise.all(Array.from({ length: 32 }, () => f.http('/', { agent })))).map(r => r.status)), new Set([200]))
  assert.equal(f.sockets.size, 32)
  assert.equal((await f.http('/')).status, 200)
  assert.ok(f.sockets.size <= 32)
})

// On this machine every connection comes from one address. Here each can say which phone it is.
async function phones(t, options) {
  const f = await standalone(t, options)
  const names = new Map()
  for (const event of ['connection', 'secureConnection']) {
    f.server.prependListener(event, socket => {
      const name = f.next ?? names.get(socket.remotePort)
      if (event === 'connection') names.set(socket.remotePort, name)
      Object.defineProperty(socket, 'remoteAddress', { value: names.get(socket.remotePort) })
    })
  }
  // Each connection makes a request, and then waits for its next one unless the answer is held.
  f.connect = async (name, path = '/') => {
    f.next = name
    const socket = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
    socket.on('error', () => {})
    t.after(() => socket.destroy())
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${new URL(f.origin).host}\r\n\r\n`)
    if (path === '/') await new Promise(resolve => socket.once('data', resolve).once('close', resolve))
    return socket
  }
  return f
}

const isOpen = async socket => {
  await delay(50)
  return !socket.closed
}

test('a phone only makes room by closing its own connections', async t => {
  const f = await phones(t)
  const other = await f.connect('192.0.2.1')
  const mine = []
  for (let i = 0; i < 33; i++) mine.push(await f.connect('192.0.2.2'))
  assert.deepEqual(await Promise.all([other, mine[0], mine[1], mine[32]].map(isOpen)), [true, false, true, true])
})

test('at 128 connections in all, the one that has waited longest makes room', async t => {
  const f = await phones(t)
  const all = []
  for (let i = 0; i < 128; i++) all.push(await f.connect('192.0.2.' + (1 + i % 8)))
  assert.equal(f.sockets.size, 128)
  const extra = await f.connect('192.0.2.100')
  assert.deepEqual(await Promise.all([all[0], all[1], extra].map(isOpen)), [false, true, true])
  assert.equal(f.sockets.size, 128)
})

test('whoever gets no connection closes nobody else’s', async t => {
  const release = Promise.withResolvers()
  const f = await phones(t, { allowedPeer: peer => peer !== '192.0.2.99', beforeReply: path => path === '/tv' ? release.promise : undefined })
  t.after(() => release.resolve())
  const others = []
  for (let i = 0; i < 96; i++) others.push(await f.connect('192.0.2.' + (2 + i % 4)))
  for (let i = 0; i < 32; i++) {
    await f.connect('192.0.2.1', '/tv')
    while (f.sockets.size < 97 + i) await delay(5)
  }
  await delay(50)
  assert.equal(await isOpen(await f.connect('192.0.2.1')), false, 'all of its own are busy')
  assert.equal(await isOpen(await f.connect('192.0.2.99')), false, 'not from this network')
  assert.equal(others.filter(socket => socket.closed).length, 0)
  assert.equal(f.sockets.size, 128)
})

test('a connection that is busy never makes room', async t => {
  const release = Promise.withResolvers()
  const f = await phones(t, { beforeReply: path => path === '/tv' ? release.promise : undefined })
  const busy = []
  for (let i = 0; i < 31; i++) busy.push(await f.connect('192.0.2.1', '/tv'))
  const idle = await f.connect('192.0.2.1')
  busy.push(await f.connect('192.0.2.1', '/tv'))
  assert.equal(await isOpen(idle), false)
  assert.equal(await isOpen(await f.connect('192.0.2.1')), false, 'nothing to close')
  const answers = busy.map(socket => once(socket, 'data'))
  release.resolve()
  for (const [bytes] of await Promise.all(answers)) assert.match(String(bytes), /^HTTP\/1\.1 200/)
})

test('making room never cuts off a photo on its way or a request that has started', async t => {
  const photo = Buffer.alloc(30_000_000, 1)
  const f = await standalone(t, {
    routes: new Map([
      ['/photo', syntheticRoute({ method: 'GET', type: 'image/jpeg', visible: () => true, handler: () => photo })],
      ['/empty', syntheticRoute({ method: 'GET', handler: () => null })]
    ])
  })
  const cookie = '__Host-hafa=' + token()
  const request = path => `GET ${path} HTTP/1.1\r\nHost: ${new URL(f.origin).host}\r\nCookie: ${cookie}\r\n\r\n`
  const connect = async () => {
    const socket = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
    socket.on('error', () => {})
    t.after(() => socket.destroy())
    await once(socket, 'secureConnect')
    return socket
  }
  const slow = await connect()
  slow.write(request('/photo'))
  await once(slow, 'readable') // From here on this phone takes nothing more for a while.
  const started = await connect()
  started.write(request('/empty'))
  await once(started, 'data')
  const next = request('/empty')
  started.write(next.slice(0, 20))
  const agent = new Agent({ keepAlive: true, maxFreeSockets: 40 })
  t.after(() => agent.destroy())
  await Promise.all(Array.from({ length: 30 }, () => f.http('/empty', { cookie, agent })))
  assert.equal(f.sockets.size, 32)

  for (let i = 0; i < 3; i++) await connect()
  const answer = once(started, 'data', { signal: AbortSignal.timeout(2000) })
  started.write(next.slice(20))
  assert.match(String((await answer)[0]), /^HTTP\/1\.1 200/)
  let received = 0
  slow.on('data', bytes => {
    received += bytes.length
    if (received > photo.length) slow.destroy()
  })
  await once(slow, 'close', { signal: AbortSignal.timeout(10_000) })
  assert.ok(received > photo.length, `the whole photo arrives, not ${received} bytes`)
})

test('handshake, header and request deadlines and malformed requests release sockets', { timeout: 20_000 }, async t => {
  const f = await standalone(t, { store: { identity: () => ({ state: 'signed-out' }) } })
  const idle = await openTCP(f.port)
  const malformedTLS = await openTCP(f.port)
  const slow = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
  const malformedHTTP = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false, allowHalfOpen: true })
  const slowBody = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
  for (const socket of [idle, malformedTLS, slow, malformedHTTP, slowBody]) {
    socket.on('error', () => {})
    t.after(() => socket.destroy())
  }
  const idleClosed = closedWithin(idle, 12_000)
  malformedTLS.write('invalid TLS data')
  await closedWithin(malformedTLS, 1000)
  await Promise.all([slow, malformedHTTP, slowBody].map(socket => socket.secureConnecting ? once(socket, 'secureConnect') : undefined))
  const badServerSide = [...f.sockets].find(socket => socket.remotePort === malformedHTTP.localPort)
  assert.ok(badServerSide)
  let badReply = ''
  malformedHTTP.on('data', chunk => { badReply += chunk })
  malformedHTTP.write('BAD METHOD / HTTP/1.1\r\n\r\n')
  await closedWithin(badServerSide, 1000)
  assert.match(badReply, /^HTTP\/1.1 400/)
  let slowReply = ''
  let bodyReply = ''
  slow.on('data', chunk => { slowReply += chunk })
  slowBody.on('data', chunk => { bodyReply += chunk })
  slow.write('GET / HTTP/1.1\r\nX-Slow: ')
  slowBody.write([
    'POST /api/join-cookie HTTP/1.1', 'Host: ' + new URL(f.origin).host, 'Origin: ' + f.origin,
    'Content-Type: application/json', 'Content-Length: 512', '', '{'
  ].join('\r\n'))
  const feeding = setInterval(() => {
    if (!slow.destroyed) slow.write('x')
    if (!slowBody.destroyed) slowBody.write(' ')
  }, 250)
  t.after(() => clearInterval(feeding))
  await Promise.all([closedWithin(slow, 12_000), idleClosed, closedWithin(slowBody, 17_000)])
  clearInterval(feeding)
  assert.match(slowReply, /^HTTP\/1.1 408/)
  assert.match(bodyReply, /^HTTP\/1.1 408/)
})

test('address changes close the raw listener and release the exclusive database lock promptly', { timeout: 4000 }, async t => {
  let changed = false
  const stop = Promise.withResolvers()
  const settings = {
    address: () => ({ address: changed ? '127.0.0.2' : '127.0.0.1', netmask: '255.0.0.0' }),
    onAddressChange: stop.resolve
  }
  const f = await fixture(t, { settings })
  const raw = await openTCP(f.control.port)
  t.after(() => raw.destroy())
  changed = true
  await Promise.all([closedWithin(raw, 1900), stop.promise])
  assert.deepEqual(f.reports, ['controlAddressChanged'])
  assert.equal(existsSync(f.control.socket), false)
  changed = false
  const restarted = await startControl(f.configs, settings)
  await restarted.close()
})

test('wrong code changes no device or join and retry identifies an already-approved request', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const otherOwner = await f.addDevice(owner, 'owner', 'Other test owner')
  const invite = await f.makeInvite(owner)
  const join = await f.ask(invite.secret)
  const { data } = await f.http('/api/devices', { cookie: owner.browser })
  const waiting = data.waiting[0]
  const wrong = await f.confirm(owner, { ...waiting, code: waiting.code === '0000' ? '0001' : '0000' })
  assert.deepEqual(wrong.data, { error: 'code-mismatch' })
  assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data, data)
  assert.equal((await f.confirm(owner, waiting)).status, 200)
  assert.deepEqual((await f.confirm(owner, waiting)).data, { alreadyApproved: true })
  assert.deepEqual((await f.confirm(otherOwner, waiting)).data, { alreadyApproved: true })
  assert.deepEqual((await f.http('/api/session', { cookie: join.browser })).data.state, 'active')
  assert.equal((await f.command('devices')).data.length, 3)
})

test('a removed browser rotates its cookie and can rejoin only with a new approval', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner)
  await f.post('/api/devices/remove', { id: member.id }, owner.browser)
  const removed = await f.http('/api/session', { cookie: member.browser })
  assert.equal(removed.cookie, undefined)
  assert.deepEqual(removed.data, { state: 'removed' })
  const rotated = await f.cookie(member.browser)
  assert.notEqual(rotated, member.browser)
  assert.equal((await f.http('/api/session', { cookie: rotated })).data.state, 'signed-out')
  const invite = await f.makeInvite(owner)
  assert.deepEqual((await f.ask(invite.secret, 'Test', member.browser)).data, { error: 'fresh-cookie-required' })
  const joined = await f.ask(invite.secret, 'Test', rotated)
  assert.equal(joined.data.state, 'waiting')
  assert.equal((await f.http('/api/session', { cookie: member.browser })).data.state, 'removed')
})

test('superseded, declined and approved joins reserve their code for a full day', () => {
  const db = new DatabaseSync(':memory:')
  try {
    let time = 1
    const store = deviceStore(db, () => time, () => 1234)
    const first = store.hostInvite('first-owner')
    const old = store.join(first.secret, 'Test first', hash(token()))
    const replacement = store.hostInvite('first-owner')
    const waiting = store.join(replacement.secret, 'Test second', hash(token()))
    assert.equal(waiting.code, '1235')
    assert.throws(() => store.hostConfirm(old.code), { message: 'join-unavailable' })
    const approved = store.hostConfirm(waiting.code)
    assert.deepEqual(approved, { id: approved.id, name: 'Test second', purpose: 'first-owner' })
    const normal = store.createInvite('member', approved.id)
    assert.equal(store.join(normal.secret, 'Test third', hash(token())).code, '1236')
    time += day
    const recovery = store.hostInvite('replace-owner', approved.id)
    assert.equal(store.join(recovery.secret, 'Test replacement', hash(token())).code, '1234')
  } finally { db.close() }
})

test('startup cancels incompatible host invites and declines their joins', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  await f.control.close()
  const db = new DatabaseSync(join(f.configs.state, 'control.sqlite'))
  const raw = token()
  const browser = token()
  db.prepare("INSERT INTO invites (id, secret_hash, role, purpose, target_device, inviter, created, expires, state) VALUES (?, ?, 'owner', 'first-owner', NULL, NULL, ?, ?, 'open')")
    .run(idMissing, hash(raw), Date.now(), Date.now() + day)
  db.prepare("INSERT INTO joins VALUES ('pending', ?, ?, 'Test', '1111', 'waiting', ?)").run(idMissing, hash(browser), Date.now())
  db.close()
  const restarted = await startControl(f.configs)
  t.after(() => restarted.close())
  const { http } = client(restarted)
  assert.equal((await http('/api/session', { cookie: '__Host-hafa=' + browser })).data.state, 'cancelled')
  assert.deepEqual((await adminCommand(restarted.socket, ['confirm', '1111'])), { error: 'join-unavailable' })
  assert.deepEqual((await adminCommand(restarted.socket, ['devices'])).data.map(row => row.id), [owner.id])
})

test('names made entirely of invisible characters are rejected without joining or renaming', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const invite = await f.makeInvite(owner)
  for (const name of ['\u200b\u200d\u034f\u00ad', '\u2800', ' \u2800\u200b ']) {
    assert.deepEqual((await f.ask(invite.secret, name)).data, { error: 'invalid-name' })
    assert.deepEqual((await f.post('/api/devices/rename', { id: owner.id, name }, owner.browser)).data, { error: 'invalid-name' })
  }
  const { data } = await f.http('/api/devices', { cookie: owner.browser })
  assert.equal(data.waiting.length, 0)
  assert.equal(data.devices[0].name, 'Test owner')
  assert.equal((await f.ask(invite.secret, '👩\u200d💻')).status, 200)
})

test('startup rejects unsafe TLS and state paths with check-specific errors', async () => {
  const state = (mode = 0o700) => {
    const path = configuration().state
    mkdirSync(path, { mode })
    return path
  }
  const tls = () => {
    const directory = state(0o750)
    const pem = join(directory, 'identity.pem')
    copyFileSync(join(tlsDirectory, 'identity.pem'), pem)
    chmodSync(pem, 0o640)
    return { directory, pem }
  }
  const fail = (overrides, error) => assert.rejects(async () => {
    const started = await startControl(configuration(overrides))
    await started.close()
  }, { message: error })
  await fail({ state: state(0o755) }, 'invalid-state-directory')
  const stateLink = configuration().state
  symlinkSync(state(), stateLink)
  await fail({ state: stateLink }, 'invalid-state-directory')
  for (const name of ['control.sqlite', 'control.sqlite-journal', 'control.sqlite-shm', 'control.sqlite-wal']) {
    const directory = state()
    const file = join(directory, name)
    writeFileSync(file, '', { mode: 0o644 })
    await fail({ state: directory }, 'invalid-state-file')
    chmodSync(file, 0o600)
    linkSync(file, join(directory, 'second-link'))
    await fail({ state: directory }, 'invalid-state-file')
  }
  await fail({ tlsDirectory: state() }, 'invalid-tls-directory')
  await fail({ tlsUid: process.geteuid() + 1 }, 'invalid-tls-directory')
  await fail({ tlsGid: process.getegid() + 1 }, 'invalid-tls-directory')
  const tlsLink = configuration().state
  symlinkSync(tlsDirectory, tlsLink)
  await fail({ tlsDirectory: tlsLink }, 'invalid-tls-directory')
  await fail({ tlsDirectory: state(0o750) }, 'invalid-tls-file')
  const { directory, pem } = tls()
  chmodSync(pem, 0o600)
  await fail({ tlsDirectory: directory }, 'invalid-tls-file')
  chmodSync(pem, 0o640)
  linkSync(pem, join(directory, 'second-link'))
  await fail({ tlsDirectory: directory }, 'invalid-tls-file')
  rmSync(pem)
  symlinkSync(join(tlsDirectory, 'identity.pem'), pem)
  await fail({ tlsDirectory: directory }, 'invalid-tls-file')
  rmSync(pem)
  mkdirSync(pem, { mode: 0o640 })
  await fail({ tlsDirectory: directory }, 'invalid-tls-file')
  rmSync(pem, { recursive: true })
  writeFileSync(pem, Buffer.alloc(65_537), { mode: 0o640 })
  await fail({ tlsDirectory: directory }, 'invalid-tls-file')
  writeFileSync(pem, 'invalid')
  await fail({ tlsDirectory: directory }, 'invalid-tls-pair')
  await fail({ name: 'unmatched.invalid' }, 'invalid-tls-pair')
})

const cli = new URL('./cli.mjs', import.meta.url).pathname
const exec = promisify(execFile)

function cliEnv(config) {
  return {
    ...process.env, NODE_NO_WARNINGS: '1',
    HAFA_CONTROL_STATE: config.state, HAFA_CONTROL_NAME: config.name,
    HAFA_CONTROL_PORT: String(config.port), HAFA_CONTROL_INTERFACE: config.interface,
    HAFA_CONTROL_TLS: config.tlsDirectory, HAFA_CONTROL_TLS_UID: String(config.tlsUid),
    HAFA_CONTROL_TLS_GID: String(config.tlsGid)
  }
}

async function cliRequest(env, ...args) {
  try {
    return { ...(await exec(process.execPath, [cli, ...args], { env, timeout: 4000 })), code: 0 }
  } catch (error) {
    if (typeof error.code !== 'number') throw error
    return { code: error.code, stdout: error.stdout, stderr: error.stderr }
  }
}

async function cliServe(t, env, ...args) {
  const child = spawn(process.execPath, [cli, 'serve', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const ready = await Promise.race([once(child.stderr, 'data'), exited])
  assert.equal(String(ready[0]), 'controlReady\n')
  return { child, exited }
}

test('CLI maps configuration, validates arguments and reports safe errors', async t => {
  const config = configuration()
  const env = cliEnv(config)
  assert.match((await cliRequest(env, 'serve', '--typo')).stderr, /^Usage:/)
  assert.deepEqual(await cliRequest({ ...env, HAFA_CONTROL_STATE: 'relative-path' }, 'serve', '--private'),
    { code: 1, stdout: '', stderr: 'invalid-state-directory\n' })
  const invalidTLS = await cliRequest({ ...env, HAFA_CONTROL_TLS: join(root, 'missing-tls') }, 'serve')
  assert.deepEqual(invalidTLS, { code: 1, stdout: '', stderr: 'invalid-tls-directory\n' })
  const privateEnv = { ...env, HAFA_CONTROL_NAME: 'test.invalid', HAFA_CONTROL_PORT: '3443', HAFA_CONTROL_TLS: '' }
  const { child, exited } = await cliServe(t, privateEnv, '--private')
  assert.deepEqual(await cliRequest(privateEnv, 'devices'), { code: 0, stdout: '[]\n', stderr: '' })
  assert.deepEqual(await cliRequest(privateEnv, 'devices', 'extra'), { code: 1, stdout: '', stderr: 'invalid-command\n' })
  assert.deepEqual(await cliRequest(privateEnv, 'confirm', 'too long'), { code: 1, stdout: '', stderr: 'invalid-command\n' })
  assert.deepEqual(await cliRequest(privateEnv, 'confirm', '0000'), { code: 1, stdout: '', stderr: 'join-unavailable\n' })
  const first = await cliRequest(privateEnv, 'first-owner')
  assert.equal(first.code, 0)
  assert.equal(first.stderr, '')
  assert.match(JSON.parse(first.stdout).link, /^https:\/\/test\.invalid:3443\/join#[\w-]{43}$/)
  child.kill('SIGINT')
  assert.deepEqual(await exited, [0, null])
  assert.equal(existsSync(join(config.state, 'control.sock')), false)
})

test('CLI confirms device name and purpose and SIGTERM releases stalled TCP clients', { timeout: 8000 }, async t => {
  const config = configuration()
  const f = await fixture(t, { config })
  const env = cliEnv(config)
  const first = await cliRequest(env, 'first-owner')
  const pending = await f.ask(new URL(JSON.parse(first.stdout).link).hash.slice(1), 'Test CLI owner')
  const confirm = await cliRequest(env, 'confirm', pending.data.code)
  assert.equal(confirm.code, 0)
  assert.deepEqual(JSON.parse(confirm.stdout), {
    id: (await f.http('/api/session', { cookie: pending.browser })).data.id,
    name: 'Test CLI owner', purpose: 'first-owner'
  })
  await f.control.close()
  const nextEnv = cliEnv(configuration())
  const { child, exited } = await cliServe(t, nextEnv)
  const invite = await cliRequest(nextEnv, 'first-owner')
  const raw = await openTCP(Number(new URL(JSON.parse(invite.stdout).link).port))
  t.after(() => raw.destroy())
  child.kill('SIGTERM')
  await closedWithin(raw, 1900)
  assert.deepEqual(await exited, [0, null])
  assert.equal(existsSync(join(nextEnv.HAFA_CONTROL_STATE, 'control.sock')), false)
})

test('overall join quota counts valid invites across peers independently of failed secrets',
  { skip: process.platform !== 'linux' && 'requires addresses throughout the loopback subnet' }, async t => {
    const f = await fixture(t)
    const owner = await f.firstOwner()
    const invite = await f.makeInvite(owner)
    f.advance(60_000)
    const attempt = (peer, secret) => f.http('/api/join', {
      method: 'POST', localAddress: '127.0.0.' + peer, cookie: '__Host-hafa=' + token(),
      body: { secret, name: 'Test' }
    })
    for (let peer = 2; peer <= 8; peer++) {
      for (let i = 0; i < 5; i++) assert.equal((await attempt(peer, token())).data.error, 'invalid-invite')
      assert.equal((await attempt(peer, token())).data.error, 'slow-down')
    }
    for (let i = 0; i < 30; i++) {
      const reply = await attempt(2 + Math.floor(i / 10), invite.secret)
      assert.equal(reply.data.error, i < 5 ? undefined : 'invite-full')
    }
    assert.equal((await attempt(5, invite.secret)).data.error, 'slow-down')
    f.advance(60_000)
    assert.equal((await attempt(5, invite.secret)).data.error, 'invite-full')
    assert.equal((await f.http('/api/devices', { cookie: owner.browser })).data.waiting.length, 5)
  })

test('total connection capacity applies across several peers',
  { skip: process.platform !== 'linux' && 'requires addresses throughout the loopback subnet' }, async t => {
    const f = await standalone(t)
    const sockets = []
    t.after(() => sockets.forEach(socket => socket.destroy()))
    async function openPeer(lastOctet) {
      const socket = createConnection({ host: '127.0.0.1', port: f.port, localAddress: '127.0.0.' + lastOctet })
      socket.on('error', () => {})
      sockets.push(socket)
      await once(socket, 'connect')
      return socket
    }
    for (let i = 0; i < 32; i++) await openPeer(2)
    await closedWithin(await openPeer(2), 1000)
    const accepted = once(f.server, 'connection')
    const spare = await openPeer(3)
    const [spareServerSide] = await accepted
    assert.ok(f.sockets.has(spareServerSide))
    spare.destroy()
    await closedWithin(spareServerSide, 1000)
    for (let i = 0; i < 96; i++) await openPeer(4 + Math.floor(i / 32))
    await closedWithin(await openPeer(7), 1000)
    assert.equal(f.sockets.size, 128)
  })

test('refused management writes leave devices, invites, joins and events unchanged in SQLite', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner)
  const invite = await f.makeInvite(owner)
  await f.ask(invite.secret)
  const { data } = await f.http('/api/devices', { cookie: owner.browser })
  const waiting = data.waiting[0]
  for (const [path, payload] of [
    ['/api/invites', { role: 'owner' }],
    ['/api/invites/cancel', { id: invite.id }],
    ['/api/joins/confirm', { ...waiting }],
    ['/api/devices/rename', { id: owner.id, name: 'Unauthorized name' }],
    ['/api/devices/remove', { id: member.id }]
  ]) {
    assert.equal((await f.post(path, payload, member.browser)).status, 403)
  }
  await f.control.close()
  const db = new DatabaseSync(join(f.configs.state, 'control.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM devices WHERE state = 'active'").get().n, 2)
    assert.equal(db.prepare('SELECT name FROM devices WHERE id = ?').get(owner.id).name, 'Test owner')
    assert.equal(db.prepare("SELECT count(*) AS n FROM invites WHERE state = 'open'").get().n, 1)
    assert.equal(db.prepare('SELECT state FROM invites WHERE id = ?').get(invite.id).state, 'open')
    assert.equal(db.prepare('SELECT state FROM joins WHERE id = ?').get(waiting.id).state, 'waiting')
    assert.deepEqual(db.prepare('SELECT action FROM events ORDER BY id').all().map(row => row.action),
      ['device-approved', 'device-approved'])
  } finally { db.close() }
})

test('CLI exits with a restart status after its interface address changes', { timeout: 4000 }, async t => {
  const config = configuration()
  const preload = join(root, 'mock-interface.mjs')
  const changed = join(root, 'interface-changed')
  writeFileSync(preload, `
    import os from 'node:os'
    import { existsSync } from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    os.networkInterfaces = () => ({
      'test-network': [{
        family: 'IPv4', address: existsSync(${JSON.stringify(changed)}) ? '127.0.0.2' : '127.0.0.1',
        netmask: '255.0.0.0', cidr: '127.0.0.1/8'
      }]
    })
    syncBuiltinESMExports()
  `)
  const original = cliEnv({ ...config, interface: 'test-network' })
  const { child, exited } = await cliServe(t, { ...original, NODE_OPTIONS: '--import=' + preload })
  const notice = once(child.stderr, 'data')
  const invite = await cliRequest(original, 'first-owner')
  const raw = await openTCP(Number(new URL(JSON.parse(invite.stdout).link).port))
  t.after(() => raw.destroy())
  writeFileSync(changed, '')
  await closedWithin(raw, 1800)
  assert.deepEqual(await exited, [1, null])
  assert.equal(String((await notice)[0]), 'controlAddressChanged\n')
  assert.equal(existsSync(join(config.state, 'control.sock')), false)
})

const syntheticOwner = { identity: () => ({ id: 'example-owner', state: 'active', role: 'owner' }), touch() {} }

function rawUpload(read, deadlines = uploadDeadlines) {
  return syntheticRoute({
    method: 'PUT',
    body: { kind: 'raw', type: 'application/octet-stream', size: 32, ...deadlines, read }
  })
}

function openUpload(f, cookie) {
  return f.open('/upload', { method: 'PUT', chunks: true, cookie,
    headers: { Origin: f.origin, 'Content-Type': 'application/octet-stream' } })
}

test('thumbnail routes validate IDs, conceal hidden photos and leave the write allowance intact', async t => {
  const shown = 'a'.repeat(32)
  const hidden = 'b'.repeat(32)
  const unknown = 'c'.repeat(32)
  const data = Buffer.from([255, 216, 255, 217])
  const readIds = []
  const checkedIds = []
  const f = await standalone(t, {
    store: syntheticOwner,
    routes: new Map([
      ['/photos/:id/thumbnail', syntheticRoute({
        method: 'GET', param: /^[0-9a-f]{32}$/, type: 'image/jpeg',
        visible({ id }) { checkedIds.push(id); return id === shown },
        handler({ id }) { readIds.push(id); return data }
      })],
      ['/write', syntheticRoute()]
    ])
  })
  const thumbnail = id => f.http('/photos/' + id + '/thumbnail')
  const write = () => f.http('/write', { method: 'PATCH', headers: { Origin: f.origin } })
  const hiddenResponse = await thumbnail(hidden)
  const unknownResponse = await thumbnail(unknown)
  assert.equal(hiddenResponse.status, 404)
  assert.equal(unknownResponse.status, 404)
  assert.deepEqual(hiddenResponse.bytes, unknownResponse.bytes)
  const comparableHeaders = ({ date, ...rest }) => rest
  assert.deepEqual(comparableHeaders(hiddenResponse.headers), comparableHeaders(unknownResponse.headers))
  for (const invalid of [shown.toUpperCase(), shown + '?x=1', shown + '?', shown + '/extra', 'a', '%61' + shown.slice(1)]) {
    assert.equal((await thumbnail(invalid)).status, 404)
  }
  assert.equal((await f.http('/photos/' + shown + '/thumbnail?extra=1')).status, 404)
  assert.deepEqual(checkedIds, [hidden, unknown])
  assert.deepEqual(readIds, [])
  for (let i = 0; i < 119; i++) assert.equal((await write()).status, 200)
  for (let i = 0; i < 150; i++) {
    const response = await thumbnail(shown)
    assert.equal(response.status, 200)
    assert.deepEqual(response.bytes, data)
  }
  assert.deepEqual(readIds, Array(150).fill(shown))
  assert.deepEqual(checkedIds.slice(2), readIds)
  assert.equal((await write()).status, 200)
  assert.equal((await write()).status, 429)
})

test('byte routes require literal true from visibility and a Buffer from the handler', async t => {
  let decision = { visible: true }
  let bytes = Buffer.from('synthetic bytes')
  const f = await standalone(t, {
    store: syntheticOwner,
    routes: new Map([['/image', syntheticRoute({
      method: 'GET', type: 'image/jpeg', handler: () => bytes, visible: () => decision
    })]])
  })
  assert.deepEqual((await f.http('/image')).data, { error: 'access-denied' })
  decision = true
  assert.deepEqual((await f.http('/image')).bytes, bytes)
  bytes = 'synthetic bytes as a string'
  const rejected = await f.http('/image')
  assert.equal(rejected.status, 500)
  assert.deepEqual(rejected.data, { error: 'try-again' })
})

test('oversized raw bodies fail when a reader returns early or catches the size error', async t => {
  const consumed = Promise.withResolvers()
  let caught
  const calls = []
  const early = rawUpload(async chunks => {
    for await (const chunk of chunks) {
      consumed.resolve()
      return chunk
    }
  })
  const swallowing = rawUpload(async chunks => {
    try { for await (const _ of chunks) { /* consume */ } } catch (error) { caught = error }
    return 'swallowed'
  })
  early.handler = swallowing.handler = ({ data }) => { calls.push(data); return {} }
  const f = await standalone(t, {
    store: syntheticOwner, routes: new Map([['/upload', early], ['/swallow', swallowing]])
  })
  const earlyCall = openUpload(f)
  earlyCall.req.write('first')
  await consumed.promise
  earlyCall.req.end('x'.repeat(32))
  assert.equal((await earlyCall.result).status, 413)
  const caughtCall = f.open('/swallow', { method: 'PUT',
    headers: { Origin: f.origin, 'Content-Type': 'application/octet-stream' } })
  caughtCall.req.write('x'.repeat(32))
  caughtCall.req.end('x')
  assert.equal((await caughtCall.result).status, 413)
  assert.equal(caught?.message, 'body-too-large')
  assert.deepEqual(calls, [])
})

test('raw receive, idle and processing limits are independent of the ordinary request limit', { timeout: 5500 }, async t => {
  let processFor = 0
  let writes = 0
  const deadlines = { receiveMs: 650, idleMs: 180, processMs: 350 }
  const upload = rawUpload(async (chunks, _onCleanup, signal) => {
    const data = []
    for await (const chunk of chunks) data.push(chunk)
    await delay(processFor, undefined, { signal })
    return Buffer.concat(data).toString()
  }, deadlines)
  upload.handler = ({ data }) => { writes++; return { data } }
  const f = await standalone(t, {
    timeout: 90, store: syntheticOwner, routes: new Map([
      ['/upload', upload], ['/ordinary', syntheticRoute({ method: 'GET' })]
    ]),
    beforeReply: path => path === '/ordinary' ? delay(200) : undefined
  })
  assert.equal((await f.http('/ordinary')).status, 408)

  const steady = openUpload(f)
  for (let i = 0; i < 5; i++) {
    steady.req.write('a')
    await delay(55)
  }
  steady.req.end('b')
  assert.deepEqual((await steady.result).data, { data: 'aaaaab' })

  const stalled = openUpload(f)
  stalled.req.write('a')
  const stalledAt = performance.now()
  assert.equal((await stalled.result).status, 408)
  assert.ok(performance.now() - stalledAt < 450, 'the idle timer expires before the receive timer')

  const neverFinishes = openUpload(f)
  neverFinishes.req.write('a')
  const feed = setInterval(() => neverFinishes.req.write('a'), 45)
  try { assert.equal((await neverFinishes.result).status, 408) } finally { clearInterval(feed) }

  processFor = 170
  const processing = openUpload(f)
  processing.req.end('ab')
  assert.deepEqual((await processing.result).data, { data: 'ab' })

  processFor = 600
  const processingTooLong = openUpload(f)
  processingTooLong.req.end('ab')
  const processingAt = performance.now()
  assert.equal((await processingTooLong.result).status, 408)
  assert.ok(performance.now() - processingAt < 550, 'the processing timer expires before the receive timer')
  assert.equal(writes, 2)
})

test('shutdown promptly aborts raw receive, idle receive and processing', { timeout: 7000 }, async t => {
  for (const phase of ['receiving', 'stalled', 'processing']) {
    const started = Promise.withResolvers()
    const cleaned = Promise.withResolvers()
    let wrote = false
    const upload = rawUpload(async (chunks, onCleanup, signal) => {
      onCleanup(cleaned.resolve)
      for await (const _ of chunks) {
        if (phase !== 'processing') started.resolve()
      }
      if (phase === 'processing') {
        started.resolve()
        await delay(30_000, undefined, { signal })
      }
    })
    upload.handler = () => { wrote = true; return {} }
    const f = await fixture(t, { settings: { routes: new Map([...controlRoutes, ['/upload', upload]]) } })
    const owner = await f.firstOwner()
    const call = openUpload({ ...f, origin: f.control.origin }, owner.browser)
    const disconnected = assert.rejects(call.result, { code: 'ECONNRESET' })
    call.req.write('a')
    if (phase === 'processing') call.req.end('b')
    await started.promise
    const feed = phase === 'receiving' ? setInterval(() => call.req.write('a'), 20) : undefined
    const start = performance.now()
    try {
      await Promise.all([f.control.close(), disconnected, cleaned.promise])
    } finally {
      clearInterval(feed)
    }
    assert.ok(performance.now() - start < 2000, phase)
    assert.equal(wrote, false)
  }
})

test('a client that stops reading is dropped while a slow upload outlasts the idle timer', { timeout: 8000 }, async t => {
  const upload = rawUpload(async (chunks, _onCleanup, signal) => {
    for await (const _ of chunks) { /* consume */ }
    await delay(900, undefined, { signal })
  })
  let sent = false
  const f = await standalone(t, {
    socketIdle: 200, store: syntheticOwner, routes: new Map([
      ['/upload', upload],
      ['/image', syntheticRoute({
        method: 'GET', type: 'image/jpeg', visible: () => true, handler() { sent = true; return Buffer.alloc(30_000_000) }
      })]
    ])
  })
  const slow = openUpload(f)
  slow.req.end('ab')
  assert.equal((await slow.result).status, 200)
  slow.req.destroy()

  const accepted = once(f.server, 'secureConnection')
  const socket = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
  t.after(() => socket.destroy())
  socket.on('error', () => {})
  await once(socket, 'secureConnect')
  const [serverSide] = await accepted
  const dropped = once(serverSide, 'close')
  socket.pause()
  socket.write('GET /image HTTP/1.1\r\nHost: ' + new URL(f.origin).host + '\r\n\r\n')
  await dropped
  assert.equal(sent, true)
})

test('closing the connection aborts every pipelined upload', { timeout: 5000 }, async t => {
  const bothStarted = Promise.withResolvers()
  const bothCleaned = Promise.withResolvers()
  let started = 0
  let cleaned = 0
  const upload = rawUpload(async (chunks, onCleanup, signal) => {
    onCleanup(() => { if (++cleaned === 2) bothCleaned.resolve() })
    for await (const _ of chunks) { /* consume */ }
    if (++started === 2) bothStarted.resolve()
    await delay(30_000, undefined, { signal })
  })
  const f = await standalone(t, { store: syntheticOwner, routes: new Map([['/upload', upload]]) })
  const socket = connectTLS({ host: '127.0.0.1', port: f.port, rejectUnauthorized: false })
  await once(socket, 'secureConnect')
  socket.write(('PUT /upload HTTP/1.1\r\nHost: ' + new URL(f.origin).host + '\r\nOrigin: ' + f.origin +
    '\r\nContent-Type: application/octet-stream\r\nContent-Length: 1\r\n\r\na').repeat(2))
  await bothStarted.promise
  socket.destroy()
  await bothCleaned.promise
})

test('a write to one item checks visibility in the transaction and can delete the item', async t => {
  const items = new Map([['aa', true], ['bb', false]])
  const ran = []
  const f = await standalone(t, {
    store: syntheticOwner, routes: new Map([['/items/:id/delete', syntheticRoute({
      param: /^[a-z]{2}$/, visible: ({ id }) => items.get(id) === true,
      handler({ id }) {
        ran.push(id)
        items.delete(id)
        return { deleted: true }
      }
    })]])
  })
  const remove = id => f.http('/items/' + id + '/delete', { method: 'PATCH', headers: { Origin: f.origin } })
  const hidden = await remove('bb')
  const unknown = await remove('cc')
  assert.deepEqual([hidden.status, hidden.data], [404, { error: 'not-found' }])
  assert.deepEqual([unknown.status, unknown.data], [404, { error: 'not-found' }])
  assert.deepEqual(ran, [])
  const deleted = await remove('aa')
  assert.deepEqual([deleted.status, deleted.data], [200, { deleted: true }])
  assert.equal((await remove('aa')).status, 404)
  assert.deepEqual(ran, ['aa'])
})

test('a conflict can carry the current state', async t => {
  let version = 2
  const f = await standalone(t, {
    store: syntheticOwner, routes: new Map([['/change', syntheticRoute({
      handler() { throw new ControlError(409, 'changed', { current: { version }, error: 'ignored' }) }
    })]])
  })
  const reply = await f.http('/change', { method: 'PATCH', headers: { Origin: f.origin } })
  assert.deepEqual([reply.status, reply.data], [409, { error: 'changed', current: { version: 2 } }])
  version = 2n
  const unserializable = await f.http('/change', { method: 'PATCH', headers: { Origin: f.origin } })
  assert.deepEqual([unserializable.status, unserializable.data], [409, { error: 'changed' }])
})

test('an upload reader knows the sender and an early refusal waits for the body', async t => {
  const sender = Promise.withResolvers()
  let received = false
  const upload = rawUpload(async (_chunks, _onCleanup, _signal, identity) => {
    sender.resolve(identity.id)
    throw new ControlError(409, 'busy')
  })
  const f = await standalone(t, { store: syntheticOwner, routes: new Map([['/upload', upload]]) })
  const call = openUpload(f)
  void call.result.then(() => { received = true })
  call.req.write('first')
  assert.equal(await sender.promise, 'example-owner')
  await delay(150)
  assert.equal(received, false)
  call.req.end('last')
  const reply = await call.result
  assert.deepEqual([reply.status, reply.data], [409, { error: 'busy' }])
  assert.notEqual(reply.headers.connection, 'close')
})

test('a refusal that comes after the deadline reads no more of the upload', { timeout: 5000 }, async t => {
  const refused = Promise.withResolvers()
  let reads = 0
  const upload = rawUpload(async (_chunks, _onCleanup, signal) => {
    await once(signal, 'abort')
    setImmediate(refused.resolve)
    throw new ControlError(409, 'busy')
  }, { ...uploadDeadlines, receiveMs: 150 })
  const f = await standalone(t, { store: syntheticOwner, routes: new Map([['/upload', upload]]) })
  f.server.prependListener('request', req => {
    const iterator = req.iterator.bind(req)
    req.iterator = options => { reads++; return iterator(options) }
  })
  const call = openUpload(f)
  call.req.on('error', () => {})
  call.req.write('a')
  assert.equal((await call.result).status, 408)
  await refused.promise
  assert.equal(reads, 0)
  call.req.destroy()
})

test('read handlers cannot be asynchronous', async t => {
  let asyncRan = false
  const f = await standalone(t, {
    store: syntheticOwner, routes: new Map([
      ['/async', syntheticRoute({ method: 'GET', async handler() { asyncRan = true; return {} } })],
      ['/promise', syntheticRoute({ method: 'GET', handler: () => Promise.resolve({}) })]
    ])
  })
  assert.equal((await f.http('/async')).status, 500)
  assert.equal((await f.http('/promise')).status, 500)
  assert.equal(asyncRan, false)
})

test('a promise returned by a write aborts the transaction', async t => {
  let asyncInvoked = false
  const late = Promise.withResolvers()
  const routes = new Map([
    ...controlRoutes,
    ['/promise', syntheticRoute({ handler({ store: { rename }, identity: { id } }) {
      rename(id, 'Rolled back', id)
      return Promise.resolve().then(() => rename(id, 'Outside the transaction', id)).catch(error => {
        late.resolve(error.message)
        throw error
      })
    } })],
    ['/async', syntheticRoute({ async handler() { asyncInvoked = true; return {} } })]
  ])
  const f = await fixture(t, { settings: { routes } })
  const owner = await f.firstOwner()
  for (const path of ['/promise', '/async']) {
    assert.equal((await f.http(path, {
      method: 'PATCH', cookie: owner.browser, headers: { Origin: f.control.origin }
    })).status, 500)
  }
  assert.equal(await late.promise, 'store-used-after-handler')
  assert.equal((await f.http('/api/session', { cookie: owner.browser })).data.name, 'Test owner')
  assert.equal(asyncInvoked, false)
})

test('several control cookies identify a device only when nothing speaks for another one', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const other = await f.addDevice(owner)
  const unrelated = '__Host-hafa=' + token()
  assert.equal((await f.http('/api/session', { cookie: 'unrelated=ok; ' + owner.browser })).data.state, 'active')
  for (const cookie of [owner.browser + '; ' + unrelated, unrelated + '; ' + owner.browser, owner.browser + '; ' + owner.browser]) {
    assert.equal((await f.http('/api/session', { cookie })).data.id, owner.id)
  }
  const many = Array.from({ length: 5 }, () => '__Host-hafa=' + token()).join('; ')
  for (const cookie of [owner.browser + '; ' + other.browser, other.browser + '; ' + owner.browser, unrelated + '; __Host-hafa=' + token(), many + '; ' + owner.browser]) {
    assert.equal((await f.http('/api/session', { cookie })).data.state, 'signed-out')
    assert.equal((await f.http('/api/devices', { cookie })).status, 403)
  }
})

test('the page cannot confirm first-owner or replace-owner requests', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = deviceStore(db, Date.now)
  const findJoin = db.prepare('SELECT id FROM joins WHERE token_hash = ?')
  const browser = token()
  // Supply an authorized browser at the HTTP boundary to exercise the purpose
  // check even for a first-owner invite, when no active owner exists.
  const f = await standalone(t, {
    store: { ...store, identity: session => session === hash(browser) ? syntheticOwner.identity() : store.identity(session) }
  })
  let ownerId
  for (const purpose of ['first-owner', 'replace-owner']) {
    const invite = store.hostInvite(purpose, ownerId)
    const waiting = await f.post('/api/join', { secret: invite.secret, name: 'Test device' }, '__Host-hafa=' + token())
    const cookie = waiting.cookie
    assert.equal(waiting.data.state, 'waiting')
    const { id } = findJoin.get(hash(cookie.slice('__Host-hafa='.length)))
    const reply = await f.post('/api/joins/confirm', { id, code: waiting.data.code, name: 'Test device' }, '__Host-hafa=' + browser)
    assert.equal(reply.status, 403)
    assert.deepEqual(reply.data, { error: 'approval-on-host' })
    assert.equal((await f.http('/api/session', { cookie })).data.state, 'waiting')
    ownerId = store.hostConfirm(waiting.data.code).id
    assert.equal((await f.http('/api/session', { cookie })).data.id, ownerId)
  }
})

test('TLS reload replaces a valid pair and retains it when an invalid pair is installed', { timeout: 9000 }, async t => {
  const dir = join(root, 'tls-reload')
  const next = join(root, 'tls-next')
  const wrong = join(root, 'tls-wrong-name')
  makeTLS(dir)
  makeTLS(next)
  makeTLS(wrong, 'other.invalid')
  const events = new EventEmitter()
  const f = await fixture(t, {
    config: { tlsDirectory: dir },
    settings: { report: event => events.emit('tls', event) }
  })
  async function fingerprint() {
    const socket = connectTLS({ host: '127.0.0.1', port: f.control.port, rejectUnauthorized: false })
    try {
      await once(socket, 'secureConnect')
      return socket.getPeerCertificate().fingerprint256
    } finally { socket.destroy() }
  }
  async function install(cert, key, expected) {
    const reported = once(events, 'tls')
    const temporary = join(dir, 'pending.pem')
    writeFileSync(temporary, Buffer.concat([readFileSync(cert), readFileSync(key)]), { mode: 0o640 })
    renameSync(temporary, join(dir, 'identity.pem'))
    assert.deepEqual(await reported, [expected])
  }
  const original = await fingerprint()
  await install(join(next, 'cert.pem'), join(next, 'key.pem'), 'controlTLSReloaded')
  const replacement = await fingerprint()
  assert.notEqual(replacement, original)
  await install(join(wrong, 'cert.pem'), join(wrong, 'key.pem'), 'controlTLSRetained')
  assert.equal(await fingerprint(), replacement)
  await install(join(dir, 'cert.pem'), join(dir, 'key.pem'), 'controlTLSReloaded')
  assert.equal(await fingerprint(), original)
  await install(join(next, 'cert.pem'), join(dir, 'key.pem'), 'controlTLSRetained')
  assert.equal(await fingerprint(), original)
  assert.equal((await f.http('/')).status, 200)
})

function photoConfiguration(overrides) {
  const config = configuration(overrides)
  const fixtureRoot = realpathSync(root)
  config.publishedDir = join(fixtureRoot, 'published-' + fixtureIndex)
  config.statusDir = join(fixtureRoot, 'status-' + fixtureIndex)
  for (const dir of [config.publishedDir, config.statusDir]) {
    mkdirSync(dir)
    chmodSync(dir, 0o750)
  }
  config.sharedGid = process.getegid()
  config.statusUid = process.geteuid()
  return config
}

function cleanJpeg(number = 0) {
  const original = syntheticJpeg()
  const sof = original.indexOf(Buffer.from([0xff, 0xc0]))
  const jpeg = Buffer.concat([original.subarray(0, 20), original.subarray(sof)])
  const qt = jpeg.indexOf(Buffer.from([0xff, 0xdb]))
  jpeg[qt + 5] = 1 + (number % 255)
  jpeg[qt + 6] = 1 + Math.floor(number / 255)
  assert.ok(preparedJpeg(jpeg))
  return jpeg
}

function published(config) {
  return parseManifest(readFileSync(join(config.publishedDir, 'manifest.json')))
}

function readRows(config) {
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try { return db.prepare('SELECT id, state, version FROM photos ORDER BY added DESC, id DESC').all() }
  finally { db.close() }
}

const photoURL = (id, action) => '/api/photos/' + id + '/' + action
function change(f, actor, photo, action) {
  return f.post(photoURL(photo.id, action), { version: photo.version }, actor.browser)
}

async function seedPhotos(config, { count, hidden = 0, waiting = 0, skipped = 0, owner, member, now }) {
  const initial = await startControl({ ...config, private: true }, { now })
  await initial.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    const add = db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, 1, NULL, ?)')
    const states = [...Array(count).fill('shown'), ...Array(hidden).fill('hidden'),
      ...Array(waiting).fill('waiting'), ...Array(skipped).fill('skipped')]
    const directory = join(config.state, 'photos')
    const rows = states.map((state, index) => {
      const id = syntheticPhotoId(index + 1)
      add.run(id, state, 'fixture', hash(id), index, index)
      const bytes = cleanJpeg(index)
      for (const suffix of ['.jpg', '.thumb.jpg']) writeFileSync(join(directory, id + suffix), bytes, { mode: 0o600 })
      return { id, state, version: 1, added: index }
    })
    for (const [fixture, role] of [[owner, 'owner'], [member, 'member']]) {
      if (!fixture) continue
      db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen) VALUES (?, 'Test device', ?, ?, 'active', ?, ?)")
        .run(fixture.id, role, hash(fixture.browser.slice('__Host-hafa='.length)), Date.now(), Date.now())
    }
    return rows
  } finally { db.close() }
}

const photoActor = () => ({ id: randomUUID(), browser: '__Host-hafa=' + token() })

// A server that runs until the recently deleted photos, the only ones there are, have gone for good.
async function runFor30Days(config, options) {
  let ran = 0
  const control = await startControl(config, { ...options, ran: () => ran })
  ran = 31 * day
  for (let i = 0; i < 300 && readdirSync(join(config.state, 'photos')).length; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return control
}

test('hide publishes immediately, stale changes return current state, and a deleted photo leaves for good after 30 days', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const original = published(config)
  const hidden = await change(f, owner, photo, 'hide')
  assert.equal(hidden.status, 200)
  assert.equal(hidden.data.state, 'hidden')
  assert.deepEqual(published(config).photos, [])
  assert.notEqual(published(config).setId, original.setId)
  assert.equal(existsSync(join(config.publishedDir, 'photos', photo.id + '.jpg')), false)
  assert.equal((await f.http(photoURL(photo.id, 'full'), { cookie: member.browser })).status, 404)
  assert.equal((await f.http(photoURL(photo.id, 'thumb'), { cookie: owner.browser })).status, 200)
  const stale = await change(f, owner, photo, 'delete')
  assert.equal(stale.status, 409)
  assert.deepEqual(stale.data, { current: hidden.data, error: 'photo-changed' })
  const restored = await change(f, owner, hidden.data, 'restore')
  assert.equal(restored.status, 200)
  assert.deepEqual(published(config).photos, [photo.id])
  const deleted = await change(f, owner, restored.data, 'delete')
  assert.equal(deleted.status, 200)
  assert.deepEqual(deleted.data, { id: photo.id, state: 'deleted', version: 4 })
  assert.deepEqual(published(config).photos, [])
  assert.deepEqual(readdirSync(join(config.publishedDir, 'photos')), [])
  assert.equal(readdirSync(join(config.state, 'photos')).length, 2)
  await control.close()
  assert.deepEqual(readRows(config).map(row => ({ ...row })), [deleted.data])
  const later = await runFor30Days(config)
  assert.deepEqual(readdirSync(join(config.state, 'photos')), [])
  await later.close()
  assert.deepEqual(readRows(config), [])
})

test('the page says which version it is, and it’s another one when any of its files is', async t => {
  const f = await fixture(t)
  for (const path of ['/', '/photos', '/join']) {
    assert.equal((await f.http(path)).text.match(/<meta name="hafa-page" content="([\w-]+)">/)?.[1], pageVersion, path)
  }
  const { text } = await f.http('/')
  const files = [...text.matchAll(/ (?:href|src)="([^"]+)"/g)].map(([, file]) => file)
  assert.ok(files.length > 5)
  // Each version has its own addresses, so a browser that takes old files without asking has none for the new page.
  for (const file of files) assert.ok(file.startsWith(`/at/${pageVersion}/`), file)
  const script = files.find(file => file.endsWith('/control.js'))
  const [kept, plain, older] = await Promise.all([script, '/control.js', '/at/another-version/control.js'].map(path => f.http(path)))
  assert.deepEqual([kept.status, kept.text, kept.headers.etag, kept.headers['cache-control']], [200, plain.text, plain.headers.etag, 'no-cache'])
  // A page that was opening while an update came: it loads itself again, and never gets files of two versions.
  assert.deepEqual([older.status, older.text, older.headers.etag, older.headers['cache-control']], [200, 'location.reload()\n', undefined, 'no-store'])
  for (const file of ['parts.js', 'base.css']) assert.equal((await f.http('/at/another-version/' + file)).status, 404, file)
  for (const path of ['/at/x/api/session', '/at/x/', '/at/control.js', '/at/x/at/x/control.js', '/at/x/missing.js']) assert.equal((await f.http(path)).status, 404, path)
  for (const name of readdirSync(new URL('public/', import.meta.url)).filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(readFileSync(new URL('public/' + name, import.meta.url), 'utf8'), /(?:from|import)\s*\(?\s*['"]\//, name + ' names the others with ./, so they come from the same version')
  }

  const routes = change => new Map([...controlRoutes].map(([path, route]) => [path, { ...route, ...change[path] }]))
  assert.equal(versionOfPage('the page', routes({})), versionOfPage('the page', controlRoutes))
  const versions = [versionOfPage('the page', controlRoutes), versionOfPage('another page', controlRoutes), versionOfPage('the page', routes({ '/tv.css': { etag: '"x"' } })),
    versionOfPage('the page', routes({ '/updates.js': { etag: '"x"' } }))]
  assert.equal(new Set(versions).size, 4)
})

test('a browser may keep the page code but checks it each time, and nothing else is kept', async t => {
  const f = await fixture(t)
  const code = ['/control.js', '/qr.js', '/albums.js', '/albums-look.js', '/review.js', '/remote.js', '/tv-page.js', '/upload-page.js', '/upload-pictures.js', '/dropped-photos.js', '/base.css',
    '/parts.js', '/dates.js', '/photo-date.js', '/live.js', '/tv-now.js', '/screen-settings.js', '/settings-page.js', '/photos-page.js', '/people-page.js', '/entry.js', '/entry.css', '/photos.css',
    '/albums.css', '/check.css', '/tv.css', '/games.css', '/people.css', '/games-page.js', '/camera-row.js', '/house-people.js', '/far-evening.js', '/tap-guard.js', '/sign-back.js', '/screen-height.js', '/tv-shared.js', '/game-icons/match.svg', '/game-photos.js', '/photo-changes.js', '/photo-select.js',
    '/photo-grid.js', '/photo-icons.js', '/photo-list.js', '/photo-viewer.js', '/show-now.js', '/check-page.js', '/played-page.js']
  const tags = new Set()
  for (const path of code) {
    const first = await f.http(path)
    const tag = first.headers.etag
    assert.equal(first.headers['cache-control'], 'no-cache', path)
    assert.match(tag, /^"[\w-]{43}"$/, path)
    tags.add(tag)
    const again = await f.http(path, { headers: { 'If-None-Match': tag } })
    assert.equal(again.status, 304, path)
    assert.equal(again.text, '', path)
    for (const header of ['cache-control', 'etag', 'content-security-policy', 'x-content-type-options',
      'referrer-policy', 'cross-origin-resource-policy']) assert.equal(again.headers[header], first.headers[header], header)
    const old = await f.http(path, { headers: { 'If-None-Match': '"an-older-version"' } })
    assert.equal(old.status, 200, path)
    assert.equal(old.text, first.text, path)
  }
  assert.equal(tags.size, code.length)
  const [tag] = tags
  for (const [status, options] of [[421, { headers: { Host: 'wrong.invalid', 'If-None-Match': tag } }],
    [405, { method: 'POST', headers: { 'If-None-Match': tag } }]]) {
    const refused = await f.http('/control.js', options)
    assert.equal(refused.status, status)
    assert.equal(refused.headers['cache-control'], 'no-store')
    assert.equal(refused.headers.etag, undefined)
  }
  for (const path of ['/', '/devices', '/api/session', '/api/devices', '/missing.js']) {
    const reply = await f.http(path)
    assert.equal(reply.headers['cache-control'], 'no-store', path)
    assert.equal(reply.headers.etag, undefined, path)
  }
})

// The one exception, the list of photos, has its own test in photo-actions.test.mjs.
test('the page itself travels packed for a browser that takes it, and answers about the family don’t', async t => {
  const f = await fixture(t)
  const open = { br: brotliDecompressSync, gzip: gunzipSync }
  const { origin } = f.control
  const get = (path, headers) => new Promise((resolve, reject) => {
    request(origin + path, { rejectUnauthorized: false, headers }, async response => {
      const chunks = []
      try { for await (const chunk of response) chunks.push(chunk) } catch (error) { return reject(error) }
      resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) })
    }).on('error', reject).end()
  })
  for (const path of ['/', '/control.js', '/base.css', '/game-icons/match.svg']) {
    const plain = await get(path, {})
    assert.equal(plain.headers['content-encoding'], undefined, path)
    assert.equal(plain.headers.vary, 'Accept-Encoding')
    for (const [accepted, packed] of [['gzip, deflate, br, zstd', 'br'], ['gzip', 'gzip'], ['BR;q=1.0, gzip', 'br'],
      ['br;q=0, gzip;q=0.5', 'gzip'], ['br;q=0.000,gzip;q=0', undefined], ['identity', undefined], ['*', undefined], ['x', undefined]]) {
      const reply = await get(path, { 'Accept-Encoding': accepted })
      assert.equal(reply.status, 200)
      assert.equal(reply.headers['content-encoding'], packed, accepted)
      assert.equal(reply.headers['content-type'], plain.headers['content-type'])
      assert.equal(Number(reply.headers['content-length']), reply.bytes.length)
      assert.ok((packed ? open[packed](reply.bytes) : reply.bytes).equals(plain.bytes), path + ' ' + accepted)
      if (packed && path !== '/game-icons/match.svg') assert.ok(reply.bytes.length < plain.bytes.length / 2, path)
      if (!plain.headers.etag) continue
      const again = await get(path, { 'Accept-Encoding': accepted, 'If-None-Match': reply.headers.etag })
      assert.deepEqual([again.status, again.bytes.length], [304, 0], accepted)
      if (packed) assert.equal((await get(path, { 'If-None-Match': reply.headers.etag })).status, 200, 'a mark is only for its own bytes')
    }
  }
  for (const path of ['/api/session', '/api/devices', '/missing.js']) {
    const reply = await get(path, { 'Accept-Encoding': 'gzip, br' })
    assert.equal(reply.headers['content-encoding'], undefined, path)
    assert.equal(reply.headers.vary, undefined, path)
  }
})

test('member lists and image responses conceal every off-limits photo state', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [kept, removed, hidden, waiting, skipped] = await seedPhotos(config, {
    count: 2, hidden: 1, waiting: 1, skipped: 1, owner, member
  })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const cookie = member.browser
  assert.equal((await change(f, owner, removed, 'delete')).status, 200)
  assert.deepEqual((await f.http('/api/photos', { cookie })).data, {
    shown: [{ ...kept, inRotation: true, onTV: false, albums: [] }], albums: []
  })
  const unknown = syntheticPhotoId(0)
  for (const kind of ['thumb', 'full']) {
    const allowed = await f.http(photoURL(kept.id, kind), { cookie })
    assert.equal(allowed.status, 200)
    assert.equal(allowed.headers['content-type'], 'image/jpeg')
    assert.equal(allowed.headers['cache-control'], 'no-store')
    const absent = await f.http(photoURL(unknown, kind), { cookie })
    assert.equal(absent.status, 404)
    for (const { id } of [hidden, waiting, skipped, removed]) {
      const reply = await f.http(photoURL(id, kind), { cookie })
      assert.equal(reply.status, absent.status)
      assert.equal(reply.text, absent.text)
      assert.equal(reply.headers['content-type'], absent.headers['content-type'])
      assert.equal(reply.cookie, absent.cookie)
    }
  }
  for (const action of ['hide', 'restore', 'delete']) {
    const reply = await change(f, member, kept, action)
    assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }])
  }
})

test('in-flight list and image requests recheck photo state, role, and device access', async t => {
  const config = photoConfiguration()
  const actor = photoActor()
  const member = photoActor()
  const rows = await seedPhotos(config, { count: 3, hidden: 1, owner: actor, member })
  let hold
  const control = await startControl(config, {
    async beforeReply(path) {
      if (hold && hold.paths.has(path)) {
        hold.arrived.emit(path)
        await hold.release.promise
      }
    }
  })
  t.after(() => control.close())
  function pause(paths) {
    hold = { paths: new Set(paths), arrived: new EventEmitter(), release: Promise.withResolvers() }
    const arrived = Promise.all(paths.map(path => once(hold.arrived, path)))
    return { arrived, release: () => { hold.release.resolve(); hold = null } }
  }
  const f = client(control)
  const paths = ['/api/photos', photoURL(rows[0].id, 'thumb'), photoURL(rows[0].id, 'full')]
  const paused = pause(paths)
  const requests = paths.map(path => f.http(path, { cookie: member.browser }))
  await paused.arrived
  assert.equal((await change(f, actor, rows[0], 'hide')).status, 200)
  paused.release()
  const [list, thumb, full] = await Promise.all(requests)
  assert.ok(list.data.shown.every(photo => photo.id !== rows[0].id))
  for (const reply of [thumb, full]) assert.deepEqual([reply.status, reply.data], [404, { error: 'not-found' }])

  const memberPaths = [photoURL(rows[1].id, 'thumb'), photoURL(rows[2].id, 'full')]
  const removal = pause(memberPaths)
  const removed = memberPaths.map(path => f.http(path, { cookie: member.browser }))
  await removal.arrived
  const revoked = await f.post('/api/devices/remove', { id: member.id }, actor.browser)
  removal.release()
  assert.equal(revoked.status, 200)
  for (const reply of await Promise.all(removed)) assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }])

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  deviceStore(db, Date.now)
  const photos = photoStore(db, config, Date.now, () => {})
  db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, 1, NULL, ?)').run(rows[3].id, 'hidden', 'fixture', '', 1, 1)
  let role = 'owner'
  const roleTest = await standalone(t, {
    routes: controlRoutes,
    store: {
      identity: () => ({ id: actor.id, state: 'active', role, last_seen: Date.now() }),
      listPhotos: photos.listPhotos, visiblePhoto: photos.visiblePhoto, photoBytes: photos.photoBytes
    },
    beforeReply() { role = 'member' }
  })
  for (const kind of ['thumb', 'full']) {
    role = 'owner'
    const reply = await roleTest.http(photoURL(rows[3].id, kind))
    assert.deepEqual([reply.status, reply.data], [404, { error: 'not-found' }])
  }
  role = 'owner'
  assert.deepEqual((await roleTest.http('/api/photos')).data, { shown: [] })
})

test('hidden import failures block the shown side and exit non-zero', async t => {
  const config = photoConfiguration({ private: true })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, 'removed.jpg\n')
  writeFileSync(join(shown, 'removed.jpg'), cleanJpeg())
  const converted = []
  const control = await startControl(config, {
    convertPhoto(path) {
      converted.push(path)
      return { ok: true, photo: cleanJpeg(), thumbnail: cleanJpeg() }
    }
  })
  t.after(() => control.close())
  const args = ['import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected]
  const response = await cliRequest({ ...process.env, HAFA_CONTROL_STATE: config.state }, ...args)
  assert.equal(response.code, 1)
  assert.deepEqual(converted, [])
  assert.deepEqual(published(config).photos, [])
  assert.deepEqual(JSON.parse(response.stdout).missingHidden, ['removed.jpg'])

  const accepted = join(staging, 'accepted.txt')
  writeFileSync(accepted, 'removed.jpg\n')
  writeFileSync(join(shown, 'safe.jpg'), cleanJpeg(1))
  const acceptedReply = await cliRequest(cliEnv(config), ...args, '--accept-missing-hidden', accepted)
  assert.equal(acceptedReply.code, 1)
  const result = JSON.parse(acceptedReply.stdout)
  assert.deepEqual(result.acceptedMissingHidden, ['removed.jpg'])
  assert.deepEqual(result.shown.failed, [{ name: 'removed.jpg', reason: 'accepted-missing-hidden-name' }])
  assert.deepEqual(converted, [join(shown, 'safe.jpg')])
  assert.equal(published(config).photos.length, 1)
})

test('private import converts every input, deduplicates both ways, remembers deletes and refuses metadata', async t => {
  const config = photoConfiguration({ private: true })
  const owner = photoActor()
  await seedPhotos(config, { count: 0, owner })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, 'a.jpg\n')
  function file(dir, name, bytes = syntheticJpeg(name)) { writeFileSync(join(dir, name), bytes) }
  file(hidden, 'a.jpg')
  file(shown, 'a.jpg')
  file(shown, 'same-prepared.jpg')
  file(shown, 'b.jpg', cleanJpeg(82))
  file(shown, 'gps.jpg')
  file(shown, 'comment.jpg')
  file(shown, '.DS_Store')
  file(hidden, '.ignored')
  mkdirSync(join(shown, 'folder'))
  symlinkSync(join(shown, 'b.jpg'), join(shown, 'link.jpg'))
  const requested = []
  const settings = {
    async convertPhoto(path) {
      const name = path.split('/').at(-1)
      requested.push(name)
      // The two a.jpg inputs share a source digest but convert to distinct bytes.
      // same-prepared.jpg has a distinct source and shares the hidden rendition.
      let jpeg = cleanJpeg(name === 'b.jpg' ? 2 : name === 'a.jpg' && path.startsWith(shown + '/') ? 3 : 1)
      if (name === 'gps.jpg') {
        const gpsExif = Buffer.from('ffe100244578696600004d4d002a00000008000188250004000000010000001a000000000000', 'hex')
        jpeg = Buffer.concat([jpeg.subarray(0, 2), gpsExif, jpeg.subarray(2)])
      }
      let thumbnail = cleanJpeg(9)
      if (name === 'comment.jpg') {
        thumbnail = Buffer.concat([thumbnail.subarray(0, 2), Buffer.from('fffe00036d', 'hex'), thumbnail.subarray(2)])
      }
      assert.ok(isJpeg(jpeg) && isJpeg(thumbnail))
      return { ok: true, photo: jpeg, thumbnail }
    }
  }
  const args = ['import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected]
  const privateControl = await startControl(config, settings)
  t.after(() => privateControl.close())
  assert.equal(privateControl.port, null)
  const imported = (await adminCommand(privateControl.socket, args)).data
  assert.equal(imported.hidden.added, 1)
  assert.equal(imported.shown.added, 1)
  assert.deepEqual(imported.shown.failed, [
    { name: 'comment.jpg', reason: 'invalid-thumbnail' }, { name: 'folder', reason: 'subfolder' },
    { name: 'gps.jpg', reason: 'invalid-prepared-photo' }, { name: 'link.jpg', reason: 'symlink' }
  ])
  assert.equal(imported.shown.skipped, 1)
  assert.equal(imported.hidden.skipped, 1)
  assert.deepEqual(imported.missingHidden, [])
  assert.deepEqual(imported.keptHidden, ['a.jpg', 'same-prepared.jpg'])
  assert.deepEqual(requested, ['a.jpg', 'a.jpg', 'b.jpg', 'comment.jpg', 'gps.jpg', 'same-prepared.jpg'])
  const rerun = (await adminCommand(privateControl.socket, args)).data
  assert.equal(rerun.hidden.added + rerun.shown.added, 0)
  assert.equal(requested.length, 12)
  const { exitCode, result } = await new Promise((resolve, reject) => {
    execFile(process.execPath, ['control/cli.mjs', ...args], { env: { ...process.env, HAFA_CONTROL_STATE: config.state } },
      (error, stdout) => {
        try { resolve({ exitCode: error?.code ?? 0, result: JSON.parse(stdout) }) } catch (failure) { reject(failure) }
      })
  })
  assert.equal(exitCode, 1)
  assert.equal(result.shown.failed.length, 4)
  await privateControl.close()

  const rows = readRows(config)
  const web = await startControl({ ...config, private: false }, settings)
  t.after(() => web.close())
  const f = client(web)
  assert.equal((await change(f, owner, rows.find(row => row.state === 'shown'), 'delete')).status, 200)
  const restored = await change(f, owner, rows.find(row => row.state === 'hidden'), 'restore')
  assert.equal(restored.status, 200)
  const after = (await adminCommand(web.socket, args)).data
  assert.equal(after.hidden.added + after.shown.added, 0)
  assert.equal(after.shown.duplicate, 0)
  assert.equal(after.shownBlocked, true)
  assert.deepEqual(after.hidden.failed, [{ name: 'a.jpg', reason: 'already-shown' }])
  assert.deepEqual(published(config).photos, [restored.data.id])
  await web.close()

  const missingConverter = await startControl(config)
  t.after(() => missingConverter.close())
  const refused = (await adminCommand(missingConverter.socket, args)).data
  assert.equal(refused.shownBlocked, true)
  assert.deepEqual(refused.hidden.failed, [{ name: 'a.jpg', reason: 'converter-unavailable' }])
})

test('unreadable hidden directories, conversion failures and sources changed during conversion block publication', async t => {
  const config = photoConfiguration({ private: true })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  writeFileSync(expected, '')
  writeFileSync(join(shown, 'good.jpg'), cleanJpeg())
  const converted = []
  const control = await startControl(config, {
    convertPhoto(path) {
      converted.push(path)
      if (path.endsWith('bad.jpg')) return { ok: false, reason: 'unsupported_format' }
      writeFileSync(path, cleanJpeg(11))
      return { ok: true, photo: cleanJpeg(12), thumbnail: cleanJpeg() }
    }
  })
  t.after(() => control.close())
  const run = async () => {
    const response = await cliRequest(cliEnv(config), 'import',
      '--shown', shown, '--hidden', hidden, '--expect-hidden', expected)
    assert.equal(response.code, 1)
    assert.deepEqual(published(config).photos, [])
    return JSON.parse(response.stdout).hidden.failed
  }
  assert.deepEqual(await run(), [{ reason: 'folder-unavailable', code: 'ENOENT' }])
  assert.deepEqual(converted, [])
  mkdirSync(hidden)
  for (const name of ['bad.jpg', 'changed.jpg']) writeFileSync(join(hidden, name), cleanJpeg())
  assert.deepEqual(await run(), [
    { name: 'bad.jpg', reason: 'unsupported_format' }, { name: 'changed.jpg', reason: 'source-changed' }
  ])
  assert.deepEqual(converted, [join(hidden, 'bad.jpg'), join(hidden, 'changed.jpg')])
})

test('a published-copy failure exits the import non-zero while reconciliation retries', async t => {
  const config = photoConfiguration({ private: true })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, '')
  for (const name of ['a.jpg', 'b.jpg']) writeFileSync(join(shown, name), cleanJpeg())
  const control = await startControl(config, {
    convertPhoto: () => ({ ok: true, photo: cleanJpeg(), thumbnail: cleanJpeg() })
  })
  t.after(() => control.close())
  let failCopy = true
  overrideFileOperation(t, 'renameSync', original => (from, to) => {
    if (failCopy && to.startsWith(join(config.publishedDir, 'photos') + '/')) {
      throw Object.assign(Error('test published copy failure'), { code: 'EIO' })
    }
    return original(from, to)
  })
  const args = ['import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected]
  const response = await cliRequest(cliEnv(config), ...args)
  assert.equal(response.code, 1)
  assert.deepEqual(JSON.parse(response.stdout).shown.failed, [
    { name: 'a.jpg', reason: 'photo-publish-failed' },
    { name: 'b.jpg', reason: 'photo-checking' }
  ])
  assert.deepEqual(published(config).photos, [])
  failCopy = false
  for (let i = 0; i < 40 && !published(config).photos.length; i++) await delay(25)
  assert.equal(published(config).photos.length, 1)
  const rerun = await cliRequest(cliEnv(config), ...args)
  assert.equal(rerun.code, 0)
  assert.equal(JSON.parse(rerun.stdout).shown.duplicate, 2)
})

test('an accepted-missing hidden photo is refused whatever the case or accent form of its name', async t => {
  const config = photoConfiguration({ private: true })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const list = join(staging, 'list.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(list, 'IMG_1.JPG\ncaf\u00e9.jpg\n')
  writeFileSync(join(shown, 'IMG_1.jpg'), cleanJpeg(1))
  writeFileSync(join(shown, 'cafe\u0301.jpg'), cleanJpeg(2))
  const control = await startControl(config, {
    convertPhoto: () => ({ ok: true, photo: cleanJpeg(3), thumbnail: cleanJpeg() })
  })
  t.after(() => control.close())
  const reply = await cliRequest(cliEnv(config), 'import', '--shown', shown, '--hidden', hidden,
    '--expect-hidden', list, '--accept-missing-hidden', list)
  assert.equal(reply.code, 1)
  assert.deepEqual(JSON.parse(reply.stdout).shown.failed.map(item => item.reason),
    ['accepted-missing-hidden-name', 'accepted-missing-hidden-name'])
  assert.deepEqual(published(config).photos, [])
})

test('import reports a shown photo that now also matches a hidden or deleted one', async t => {
  for (const other of ['hidden', 'deleted']) {
    await t.test(other, async t => {
      const config = photoConfiguration()
      const owner = photoActor()
      await seedPhotos(config, { count: 0, owner })
      const staging = mkdtempSync(join(root, 'staging-'))
      const shown = join(staging, 'shown')
      const hidden = join(staging, 'hidden')
      const expected = join(staging, 'expected.txt')
      mkdirSync(shown)
      mkdirSync(hidden)
      writeFileSync(expected, '')
      const removed = join(other === 'hidden' ? hidden : shown, 'removed.jpg')
      writeFileSync(removed, cleanJpeg(1))
      const converted = new Map([['removed.jpg', cleanJpeg(100)], ['kept.jpg', cleanJpeg(101)]])
      const control = await startControl(config, {
        convertPhoto: path => ({ ok: true, photo: converted.get(path.split('/').at(-1)), thumbnail: cleanJpeg() })
      })
      t.after(() => control.close())
      const run = () => cliRequest(cliEnv(config), 'import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected)
      assert.equal((await run()).code, 0)
      if (other === 'deleted') {
        const f = client(control)
        const [photo] = (await f.http('/api/photos', { cookie: owner.browser })).data.shown
        assert.equal((await change(f, owner, photo, 'delete')).status, 200)
        rmSync(removed)
      }
      writeFileSync(join(shown, 'kept.jpg'), cleanJpeg(2))
      assert.equal((await run()).code, 0)
      assert.equal(published(config).photos.length, 1)

      // A later converter turns the shown photo into the same picture as the removed one.
      converted.set('kept.jpg', cleanJpeg(100))
      const reply = await run()
      assert.equal(reply.code, 1)
      assert.deepEqual(JSON.parse(reply.stdout).shown.failed, [{ name: 'kept.jpg', reason: 'shown-but-also-hidden-or-deleted' }])
    })
  }
})

test('import retains new source and rendition aliases for shown, hidden and deleted matches', async t => {
  for (const state of ['shown', 'hidden', 'deleted']) {
    await t.test(state, async t => {
      const config = photoConfiguration()
      const owner = photoActor()
      await seedPhotos(config, { count: 0, owner })
      const staging = mkdtempSync(join(root, 'staging-'))
      const shown = join(staging, 'shown')
      const hidden = join(staging, 'hidden')
      const expected = join(staging, 'expected.txt')
      mkdirSync(shown)
      mkdirSync(hidden)
      writeFileSync(expected, '')
      const original = join(state === 'hidden' ? hidden : shown, 'original.jpg')
      const newSource = join(shown, 'different-source.jpg')
      const newRendition = join(shown, 'different-rendition.jpg')
      writeFileSync(original, cleanJpeg(1))
      let rendition = 100
      const control = await startControl(config, {
        convertPhoto: () => ({ ok: true, photo: cleanJpeg(rendition), thumbnail: cleanJpeg() })
      })
      t.after(() => control.close())
      const f = client(control)
      const run = async () => {
        const response = await adminCommand(control.socket, ['import',
          '--shown', shown, '--hidden', hidden, '--expect-hidden', expected])
        assert.equal(response.error, undefined)
        assert.deepEqual(response.data.hidden.failed, [])
        assert.deepEqual(response.data.shown.failed, [])
        return response.data
      }
      await run()
      const list = () => f.http('/api/photos', { cookie: owner.browser }).then(reply => reply.data)
      const photo = (await list())[state === 'hidden' ? 'hidden' : 'shown'][0]
      if (state === 'deleted') assert.equal((await change(f, owner, photo, 'delete')).status, 200)
      rmSync(original)
      writeFileSync(newSource, cleanJpeg(2))
      assert.equal((await run()).shown.duplicate, 1)
      rendition++
      assert.equal((await run()).shown.duplicate, 1)
      rmSync(newSource)
      writeFileSync(newRendition, cleanJpeg(3))
      assert.equal((await run()).shown.duplicate, 1)
      rendition++
      assert.equal((await run()).shown.duplicate, 1)
      assert.deepEqual(published(config).photos, state === 'shown' ? [photo.id] : [])
      const after = await list()
      assert.equal(after.shown.length + after.hidden.length, state === 'deleted' ? 0 : 1)
    })
  }
})

test('missing or damaged private renditions stay out of the rotation after restart and remain deletable', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [missing, kept, damaged, hidden] = await seedPhotos(config, { count: 3, hidden: 1, owner, member })
  const initial = await startControl(config)
  await initial.close()
  const assets = join(config.state, 'photos')
  // Cover a valid published copy, no published copy, and a bad thumbnail.
  rmSync(join(assets, missing.id + '.jpg'))
  rmSync(join(config.publishedDir, 'photos', damaged.id + '.jpg'))
  writeFileSync(join(assets, damaged.id + '.jpg'), Buffer.from('damaged'))
  rmSync(join(assets, hidden.id + '.thumb.jpg'))
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const list = actor => f.http('/api/photos', { cookie: actor.browser }).then(reply => reply.data)
  assert.deepEqual(published(config).photos, [kept.id])
  assert.deepEqual((await list(member)).shown.map(photo => photo.id), [kept.id])
  for (const bad of [damaged, missing, hidden]) {
    for (const kind of ['thumb', 'full']) {
      assert.equal((await f.http(photoURL(bad.id, kind), { cookie: member.browser })).status, 404)
    }
    const current = (await list(owner))[bad.state].find(photo => photo.id === bad.id)
    assert.equal(current.fileMissing, true)
    assert.equal((await change(f, owner, current, 'delete')).status, 200)
  }
  assert.deepEqual((await list(owner)).shown.map(photo => photo.id), [kept.id])
  assert.equal((await change(f, owner, kept, 'hide')).status, 200)
  assert.deepEqual(published(config).photos, [])
  await control.close()
  assert.deepEqual(readRows(config).filter(photo => photo.state !== 'deleted').map(photo => photo.id), [kept.id])
})

test('a photo whose file is put back returns to the TV by itself, and an import names a missing one', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  await seedPhotos(config, { count: 0, owner })
  const staging = mkdtempSync(join(root, 'staging-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, '')
  writeFileSync(join(shown, 'one.jpg'), cleanJpeg(1))
  const options = { convertPhoto: () => ({ ok: true, photo: cleanJpeg(100), thumbnail: cleanJpeg() }) }
  const run = () => cliRequest(cliEnv(config), 'import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected)
  const initial = await startControl(config, options)
  assert.equal((await run()).code, 0)
  const [id] = published(config).photos
  await initial.close()
  const file = join(config.state, 'photos', id + '.jpg')
  const bytes = readFileSync(file)
  rmSync(file)

  const control = await startControl(config, options)
  t.after(() => control.close())
  assert.deepEqual(published(config).photos, [])
  const reply = await run()
  assert.equal(reply.code, 1)
  assert.deepEqual(JSON.parse(reply.stdout).shown.failed, [{ name: 'one.jpg', reason: 'stored-file-missing' }])
  writeFileSync(file, bytes, { mode: 0o600 })
  for (let tries = 0; tries < 50 && !published(config).photos.length; tries++) await delay(100)
  assert.deepEqual(published(config).photos, [id])
})

test('metadata checks reject valid JPEGs with EXIF, XMP, IPTC or a comment in either rendition', () => {
  const jpeg = cleanJpeg()
  for (const [marker, body] of [[0xe1, 'Exif\0\0'], [0xe1, 'http://ns.adobe.com/xap/1.0/\0'],
    [0xed, 'Photoshop 3.0\0'], [0xfe, 'note']]) {
    const length = Buffer.byteLength(body) + 2
    const tagged = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, marker, 0, length]),
      Buffer.from(body), jpeg.subarray(2)])
    assert.ok(isJpeg(tagged))
    assert.equal(preparedJpeg(tagged), false)
  }
})

test('rotation boundaries, Guam rollover and valid, expired, malformed and wrong-set TV status', async t => {
  let time = Date.parse('2026-01-03T13:59:59Z')
  const now = () => time
  const owner = photoActor()
  for (const count of [149, 150, 151, 240]) {
    const config = photoConfiguration()
    const rows = await seedPhotos(config, { count, owner, now })
    await tvService(t, config.statusDir)
    const control = await startControl(config, { now, maxPhotos: 150 })
    try {
      const f = client(control)
      const request = () => f.http('/api/photos', { cookie: owner.browser })
      const initial = published(config)
      const newest = rows.slice().reverse()
      const expected = day => count <= 150 ? newest.map(row => row.id) : [
        ...newest.slice(0, 50).map(row => row.id),
        ...newest.slice(50).map(row => ({
          id: row.id, hash: createHash('sha256').update(day + row.id).digest('hex')
        })).sort((a, b) => a.hash.localeCompare(b.hash)).slice(0, 100).map(row => row.id)
      ]
      assert.deepEqual(initial.photos, expected('2026-01-03'))
      assert.equal((await request()).data.shown.filter(photo => photo.inRotation).length, Math.min(count, 150))
      if (count !== 240) continue
      const status = join(config.statusDir, 'now.json')
      const [first, second] = initial.photos
      const makeStatus = (updatedAt, setId = initial.setId, photos = [first, second]) =>
        serializeNowStatus({ setId, photos, updatedAt })
      async function marked(bytes) {
        writeFileSync(status, bytes, { mode: 0o640 })
        return (await request()).data.shown.filter(photo => photo.onTV).map(photo => photo.id)
      }
      assert.deepEqual(await marked(makeStatus(time)), [first])
      assert.deepEqual(await marked(makeStatus(time - 15_000)), [])
      assert.deepEqual(await marked(makeStatus(time + 1)), [])
      assert.deepEqual(await marked(makeStatus(time, '0'.repeat(64))), [])
      assert.deepEqual(await marked(makeStatus(time, initial.setId, [syntheticPhotoId(0)])), [])
      assert.deepEqual(await marked(Buffer.from('{')), [])
      await marked(makeStatus(time))
      time += 1_000
      // A slow computer brings the new day's photos to the TV in more than one step.
      const today = JSON.stringify(expected('2026-01-04'))
      for (let attempt = 0; attempt < 200 && JSON.stringify(published(config).photos) !== today; attempt++) await delay(50)
      assert.deepEqual(published(config).photos, expected('2026-01-04'))
      assert.notEqual(published(config).setId, initial.setId)
      assert.deepEqual((await request()).data.shown.filter(photo => photo.onTV), [])
    } finally { await control.close() }
  }
})

test('every shown photo is on the TV', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const rows = await seedPhotos(config, { count: 1000, hidden: 1, owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const shown = rows.slice(0, 1000).reverse()
  assert.deepEqual(published(config).photos, shown.map(row => row.id))
  assert.equal((await change(f, owner, shown[500], 'hide')).status, 200)
  assert.equal((await change(f, owner, rows[1000], 'restore')).status, 200)
  const wanted = [rows[1000], ...shown].filter(row => row !== shown[500]).map(row => row.id)
  assert.deepEqual(published(config).photos, wanted)
  assert.deepEqual(readdirSync(join(config.publishedDir, 'photos')).sort(), wanted.map(id => id + '.jpg').sort())
  const { shown: listed } = (await f.http('/api/photos', { cookie: owner.browser })).data
  assert.ok(listed.length === 1000 && listed.every(photo => photo.inRotation))
})

async function crashServer(t, config, step, afterWrites) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { startControl } from './control/server.mjs'
    const marker = Number(process.argv[2])
    const writes = Number(process.argv[3])
    let change = 0
    const control = await startControl(JSON.parse(process.argv[1]), {
      maxPhotos: 150,
      photoCheckpoint(step) {
        if (step === 1) change++
        if (change === writes && step === marker) process.kill(process.pid, 'SIGKILL')
      }
    })
    process.stdout.write(JSON.stringify({ origin: control.origin, port: control.port }) + '\\n')
  `, JSON.stringify(config), String(step), String(afterWrites)], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  const exited = once(child, 'exit')
  const closed = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const ready = await Promise.race([
    once(child.stdout, 'data').then(([data]) => JSON.parse(data)),
    closed.then(result => { throw Error('Test server exited early: ' + result + '\n' + errors) })
  ])
  return { ...client(ready), exited }
}

test('SIGKILL at each publish step preserves committed hides and keeps uncommitted restores off the TV',
  { timeout: 60_000 }, async t => {
    const owner = photoActor()
    for (const scenario of ['hide', 'restore', 'backfill']) {
      const baseline = photoConfiguration()
      const rows = await seedPhotos(baseline, { count: scenario === 'backfill' ? 152 : 1, hidden: 1, owner })
      const control = await startControl(baseline, { maxPhotos: 150 })
      await control.close()
      const original = published(baseline).photos
      const primary = rows.find(row => row.id === original[0])
      for (let step = 1; step <= 5; step++) {
        await t.test(scenario + ' at step ' + step, async t => {
          const config = photoConfiguration()
          cpSync(baseline.state, config.state, { recursive: true, preserveTimestamps: true })
          cpSync(baseline.publishedDir, config.publishedDir, { recursive: true, preserveTimestamps: true })
          chmodSync(config.state, 0o700)
          chmodSync(join(config.state, 'photos'), 0o700)
          chmodSync(join(config.state, 'work'), 0o700)
          chmodSync(join(config.publishedDir, 'photos'), 0o750)
          const f = await crashServer(t, config, step, scenario === 'backfill' ? 2 : 1)
          let target = scenario === 'restore' ? rows.at(-1) : primary
          if (scenario === 'backfill') {
            assert.equal((await change(f, owner, primary, 'hide')).status, 200)
            const first = published(config)
            assert.equal(first.photos.length, 150)
            assert.ok(!first.photos.includes(primary.id))
            target = rows.find(row => first.photos.includes(row.id) && !original.includes(row.id))
            assert.ok(target)
          }
          const action = scenario === 'restore' ? 'restore' : 'hide'
          // At steps before the reply, the TLS request ends without a response.
          await assert.rejects(change(f, owner, target, action))
          assert.deepEqual(await f.exited, [null, 'SIGKILL'])
          const committed = step >= 3
          const disk = published(config)
          assert.equal(disk.photos.includes(target.id),
            scenario === 'restore' ? step >= 4 : step < 2)
          if (scenario === 'backfill') assert.ok(!disk.photos.includes(primary.id))
          const stored = readRows(config).find(row => row.id === target.id)
          assert.equal(stored.state, scenario === 'restore'
            ? committed ? 'shown' : 'hidden'
            : committed ? 'hidden' : 'shown')

          const resumed = await startControl(config, { maxPhotos: 150 })
          try {
            const healed = published(config)
            assert.equal(healed.photos.includes(target.id),
              scenario === 'restore' ? committed : !committed)
            if (scenario === 'backfill') {
              assert.ok(!healed.photos.includes(primary.id))
              assert.equal(healed.photos.length, 150)
            }
            assert.deepEqual(readdirSync(join(config.publishedDir, 'photos')).sort(),
              healed.photos.map(id => id + '.jpg').sort())
          } finally { await resumed.close() }
        })
      }
    }
  })

test('the manifest revision advances after restart with the wall clock held back', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  let now = Date.parse('2026-01-03T12:00:00Z')
  const settings = { now: () => now }
  const [photo] = await seedPhotos(config, { count: 1, owner, ...settings })
  const first = await startControl(config, settings)
  const initial = published(config)
  await first.close()
  now -= 60_000
  const restarted = await startControl(config, settings)
  t.after(() => restarted.close())
  const hidden = await change(client(restarted), owner, photo, 'hide')
  assert.equal(hidden.status, 200)
  assert.equal(published(config).revision, initial.revision + 1)
  assert.notEqual(published(config).setId, initial.setId)
})

function overrideFileOperation(t, name, wrap) {
  const mock = t.mock.method(fs, name, wrap(fs[name]))
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
}

test('shared files explicitly set the group and sync the file before rename and the directory after', t => {
  const folder = mkdtempSync(join(root, 'photo-sync-'))
  const name = 'test.jpg'
  const target = join(folder, name)
  const group = process.getegid()
  const steps = []
  overrideFileOperation(t, 'fchownSync', original => (fd, uid, gid) => {
    steps.push(['group', gid])
    return original(fd, uid, gid)
  })
  overrideFileOperation(t, 'fsyncSync', original => fd => {
    const stat = fs.fstatSync(fd)
    steps.push([stat.isDirectory() ? 'folder sync' : 'file sync', existsSync(target)])
    return original(fd)
  })
  atomicPhotoFile(folder, name, cleanJpeg(), { uid: process.geteuid(), gid: group, permissions: 0o640 })
  assert.deepEqual(steps, [['group', group], ['file sync', false], ['folder sync', true]])
  assert.equal(statSync(target).gid, group)
  assert.equal(statSync(target).mode & 0o7777, 0o640)
})

test('published folder must have its configured ownership and mode', async t => {
  const config = photoConfiguration({ private: true })
  const startup = () => startControl(config).then(control => control.close())
  chmodSync(config.publishedDir, 0o700)
  await assert.rejects(startup, { message: 'invalid-photo-storage' })
  chmodSync(config.publishedDir, 0o750)
  overrideFileOperation(t, 'lstatSync', original => (path, ...args) => {
    const stat = original(path, ...args)
    if (path === config.publishedDir) stat.uid++
    return stat
  })
  await assert.rejects(startup, { message: 'invalid-photo-storage' })
})

test('valid private JPEGs behind symlinks are never published or returned', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner })
  const dir = join(realpathSync(config.state), 'photos')
  const path = join(dir, photo.id + '.jpg')
  const target = join(dir, 'synthetic.jpg')
  renameSync(path, target)
  symlinkSync(target, path)
  const opened = []
  overrideFileOperation(t, 'openSync', original => (file, flags, ...args) => {
    if (file === path) opened.push(flags)
    return original(file, flags, ...args)
  })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  assert.deepEqual(published(config).photos, [])
  assert.equal((await f.http(photoURL(photo.id, 'full'), { cookie: owner.browser })).status, 404)
  assert.equal((await f.http('/api/photos', { cookie: owner.browser })).data.shown[0].fileMissing, true)
  assert.ok(opened.length && opened.every(flags => flags & constants.O_NOFOLLOW))
})

test('photo events record import, hide, restore and delete and prune at 90 days', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const day = 86_400_000
  let time = Date.UTC(2026, 0, 1)
  const now = () => time
  await seedPhotos(config, { count: 0, owner, now })
  const staging = mkdtempSync(join(root, 'event-import-'))
  const shown = join(staging, 'shown')
  const hidden = join(staging, 'hidden')
  const expected = join(staging, 'expected.txt')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, '')
  writeFileSync(join(shown, 'synthetic.jpg'), cleanJpeg())
  const control = await startControl(config, {
    now, convertPhoto: () => ({ ok: true, photo: cleanJpeg(), thumbnail: cleanJpeg() })
  })
  t.after(() => control.close())
  const result = await adminCommand(control.socket, ['import',
    '--shown', shown, '--hidden', hidden, '--expect-hidden', expected])
  assert.equal(result.data.shown.added, 1)
  const f = client(control)
  const { data: { shown: [photo] } } = await f.http('/api/photos', { cookie: owner.browser })
  time += day
  const concealed = await change(f, owner, photo, 'hide')
  time += day
  const restored = await change(f, owner, concealed.data, 'restore')
  time += day
  assert.equal((await change(f, owner, restored.data, 'delete')).status, 200)
  await control.close()

  function events() {
    const db = new DatabaseSync(join(config.state, 'control.sqlite'))
    try {
      return db.prepare('SELECT actor, action, photo, created FROM events ORDER BY id').all()
        .map(row => [row.actor, row.action, row.photo, row.created])
    } finally { db.close() }
  }
  const expectedEvents = [[null, 'import'], [owner.id, 'hide'], [owner.id, 'restore'], [owner.id, 'delete']]
    .map(([actor, action], index) => [actor, action, photo.id, time - (3 - index) * day])
  assert.deepEqual(events(), expectedEvents)
  time += 88 * day
  await (await runFor30Days(config, { now })).close()
  assert.deepEqual(events(), [...expectedEvents.slice(2), [null, 'expired', photo.id, time]])
})

test('deleting a photo erases freed SQLite row bytes', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner })
  const path = join(config.state, 'control.sqlite')
  const sentinel = 'synthetic old photo row ' + randomUUID()
  const db = new DatabaseSync(path)
  try { db.prepare('UPDATE photos SET source = ? WHERE id = ?').run(sentinel, photo.id) }
  finally { db.close() }
  assert.ok(readFileSync(path).includes(sentinel))
  const control = await startControl(config)
  t.after(() => control.close())
  assert.equal((await change(client(control), owner, photo, 'delete')).status, 200)
  await control.close()
  await (await runFor30Days(config)).close()
  assert.equal(readFileSync(path).includes(sentinel), false)
})

test('failure at the post-rename folder sync reconciles before replying and never commits that hide', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner })
  const failed = Promise.withResolvers()
  let inject = false
  const inode = statSync(config.publishedDir).ino
  const control = await startControl(config)
  overrideFileOperation(t, 'fsyncSync', original => fd => {
    const stat = fs.fstatSync(fd)
    if (inject && stat.isDirectory() && stat.ino === inode && published(config).photos.length === 0) {
      inject = false
      failed.resolve()
      throw Object.assign(Error('test directory sync failure'), { code: 'EIO' })
    }
    return original(fd)
  })
  t.after(() => control.close())
  const f = client(control)
  inject = true
  const hide = change(f, owner, photo, 'hide')
  await failed.promise
  assert.deepEqual(published(config).photos, [])
  const pending = await f.http('/api/photos', { cookie: owner.browser })
  assert.deepEqual([pending.status, pending.data], [503, { error: 'photo-checking' }])
  const result = await hide
  assert.deepEqual([result.status, result.data], [503, { error: 'photo-checking' }])
  assert.deepEqual(published(config).photos, [photo.id])
  assert.deepEqual((await f.http('/api/photos', { cookie: owner.browser })).data.shown,
    [{ ...photo, inRotation: true, onTV: false, albums: [], plays: true }])
  assert.equal((await change(f, owner, photo, 'hide')).status, 200)
  assert.deepEqual(published(config).photos, [])
})

test('a failure before the rename rolls back, and an addition failure retries from committed rows', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner })
  let failAt
  const control = await startControl(config, {
    photoCheckpoint(step) {
      if (step === failAt) {
        failAt = undefined
        throw Error('test publish failure')
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)
  failAt = 1
  const failed = await change(f, owner, photo, 'hide')
  assert.deepEqual([failed.status, failed.data], [503, { error: 'photo-change-failed' }])
  assert.deepEqual(published(config).photos, [photo.id])
  const hidden = await change(f, owner, photo, 'hide')
  assert.equal(hidden.status, 200)
  const failedCopy = Promise.withResolvers()
  let refuseCopy = true
  overrideFileOperation(t, 'renameSync', original => (from, to) => {
    if (refuseCopy && to === join(config.publishedDir, 'photos', photo.id + '.jpg')) {
      failedCopy.resolve()
      throw Object.assign(Error('test published copy failure'), { code: 'EIO' })
    }
    return original(from, to)
  })
  const pending = change(f, owner, hidden.data, 'restore')
  await failedCopy.promise
  try {
    assert.deepEqual(published(config).photos, [])
    assert.equal((await f.http('/api/photos', { cookie: owner.browser })).data.error, 'photo-checking')
  } finally { refuseCopy = false }
  const restored = await pending
  assert.equal(restored.status, 200)
  assert.equal(restored.data.version, 3)
  assert.deepEqual(published(config).photos, [photo.id])
})

test('pipelined photo bytes are checked after the prior response gives up the socket', { timeout: 5000 }, async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner, member })
  const first = Promise.withResolvers()
  const queued = Promise.withResolvers()
  const release = Promise.withResolvers()
  const path = photoURL(photo.id, 'full')
  const control = await startControl(config, {
    beforeReply(url) {
      if (url === '/api/session') {
        first.resolve()
        return release.promise
      }
      if (url === path) queued.resolve()
    }
  })
  t.after(() => control.close())
  const socket = connectTLS({ host: '127.0.0.1', port: control.port, rejectUnauthorized: false })
  t.after(() => socket.destroy())
  await once(socket, 'secureConnect')
  const request = (url, connection) => [
    'GET ' + url + ' HTTP/1.1', 'Host: ' + new URL(control.origin).host,
    'Cookie: ' + member.browser, 'Connection: ' + connection, '', ''
  ].join('\r\n')
  const reply = (async () => {
    const chunks = []
    for await (const bytes of socket) chunks.push(bytes)
    return Buffer.concat(chunks).toString()
  })()
  socket.write(request('/api/session', 'keep-alive') + request(path, 'close'))
  await Promise.all([first.promise, queued.promise])
  const hide = await change(client(control), owner, photo, 'hide')
  release.resolve()
  assert.equal(hide.status, 200)
  assert.match(await reply, /HTTP\/1\.1 404 Not Found/)
  assert.doesNotMatch(await reply, /image\/jpeg/)
})

test('a delayed hide reply cannot confirm a photo that another owner already restored', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [photo] = await seedPhotos(config, { count: 1, owner })
  const paused = Promise.withResolvers()
  const release = Promise.withResolvers()
  const control = await startControl(config, {
    beforeReply(path) {
      if (path !== photoURL(photo.id, 'hide')) return
      paused.resolve()
      return release.promise
    }
  })
  t.after(() => control.close())
  const f = client(control)
  const second = await f.post('/api/invites', { role: 'owner' }, owner.browser)
  const joinCookie = (await f.post('/api/join-cookie', {})).cookie
  const join = await f.post('/api/join', { secret: second.data.secret, name: 'Second owner' }, joinCookie)
  const roster = await f.http('/api/devices', { cookie: owner.browser })
  const waiting = roster.data.waiting.find(item => item.code === join.data.code)
  assert.equal((await f.post('/api/joins/confirm', {
    id: waiting.id, code: waiting.code, name: waiting.name
  }, owner.browser)).status, 200)
  const hide = change(f, owner, photo, 'hide')
  await paused.promise
  const visible = (await f.http('/api/photos', { cookie: joinCookie })).data
  const restore = await change(f, { browser: joinCookie }, visible.hidden[0], 'restore')
  release.resolve()
  assert.equal(restore.status, 200)
  assert.deepEqual(published(config).photos, [photo.id])
  const reply = await hide
  assert.deepEqual([reply.status, reply.data], [409, { current: restore.data, error: 'photo-changed' }])
})

const rawPhotoHeaders = { 'Content-Type': 'application/octet-stream' }
const uploadId = () => randomUUID().replaceAll('-', '')
const receiptPath = id => '/api/photos/receipt/' + id
const send = (client, actor, body, id = uploadId(), headers) =>
  client.post('/api/photos/upload/' + id, body, actor.browser, { ...rawPhotoHeaders, ...headers })
const openPhotoUpload = (client, actor, id = uploadId(), headers) =>
  client.open('/api/photos/upload/' + id, { method: 'POST', cookie: actor.browser, chunks: true,
    headers: { ...rawPhotoHeaders, ...headers } })
const listPhotos = async (client, actor) => {
  const response = await client.http('/api/photos', { cookie: actor.browser })
  assert.equal(response.status, 200)
  return response.data
}
const uploadReceipt = async (client, actor, id) => {
  const response = await client.http(receiptPath(id), { cookie: actor.browser })
  assert.equal(response.status, 200)
  return response.data
}
const memberUploadReceipt = { message: 'Sent to be checked' }

function uploadTool({ block = false } = {}) {
  const dir = mkdtempSync(join(root, 'upload-tool-'))
  const tool = join(dir, 'convert')
  const started = join(dir, 'started')
  const outputSeed = join(dir, 'output-seed')
  const release = join(dir, 'release')
  const stopped = join(dir, 'stopped')
  writeFileSync(tool, `#!${process.execPath}
const fs = require('node:fs')
const [input, photo, thumb] = process.argv.slice(2)
if (input !== '--input-fd') process.exit(6)
const bytes = Buffer.alloc(1)
fs.readSync(0, bytes, 0, 1, 0)
const n = bytes[0]
fs.appendFileSync(${JSON.stringify(started)}, String(n) + '\\n')
if (n === 254) process.exit(2)
if (n === 255) process.exit(4)
const finish = () => {
  const data = Buffer.from(${JSON.stringify(cleanJpeg().toString('base64'))}, 'base64')
  const qt = data.indexOf(Buffer.from([0xff, 0xdb]))
  const seed = ${JSON.stringify(outputSeed)}
  data[qt + 5] = fs.existsSync(seed) ? Number(fs.readFileSync(seed, 'utf8')) : n || 1
  if (n === 253) {
    const marker = Buffer.from([0xff, 0xfe, 0, 5, 0x62, 0x61, 0x64])
    for (const path of [photo, thumb]) fs.writeFileSync(path, Buffer.concat([data.subarray(0, 2), marker, data.subarray(2)]), { mode: 0o600 })
    process.exit(0)
  }
  for (const path of [photo, thumb]) fs.writeFileSync(path, data, { mode: 0o600 })
  process.exit(0)
}
if (${block}) {
  const parent = new (require('node:net').Socket)({ fd: 3, readable: true, writable: false })
  parent.on('end', () => {
    fs.writeFileSync(${JSON.stringify(stopped)}, '')
    process.exit(1)
  })
  parent.resume()
  setInterval(() => {
    if (fs.existsSync(${JSON.stringify(release)})) finish()
  }, 5)
} else finish()
`, { mode: 0o700 })
  return {
    tool,
    stopped,
    seed: (value) => writeFileSync(outputSeed, String(value)),
    calls: () => existsSync(started) ? readFileSync(started, 'utf8').trim().split('\n').map(Number) : [],
    release: () => writeFileSync(release, '')
  }
}

async function waitFor(check) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for upload stage')
}

async function uploadFixture(t, options = {}) {
  const tool = uploadTool(options)
  const f = await fixture(t, {
    photos: true, config: { converterPath: tool.tool },
    settings: { availableBytes: () => 20 * 1024 ** 3, ...options.settings }
  })
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner)
  const work = join(f.configs.state, 'work')
  return { ...f, owner, member, work, tool }
}

test('photo uploads accept a mixed batch and enforce both declared and streamed size ceilings', async t => {
  const f = await uploadFixture(t)
  const results = []
  for (let n = 1; n <= 30; n++) {
    const body = n === 7 ? Buffer.of(254) : n === 13 ? Buffer.of(255) :
      Buffer.of(n)
    const reply = await send(f, f.owner, body, undefined, n === 20 ? { 'Content-Length': MAX_INPUT_BYTES + 1 } : undefined)
    results.push([reply.status, reply.data?.error])
  }
  assert.deepEqual(results.filter(([status]) => status !== 200), [
    [415, 'unsupported-photo'], [422, 'damaged-photo'], [413, 'body-too-large']
  ])
  assert.equal((await listPhotos(f, f.owner)).shown.length, 27)
  assert.equal(published(f.configs).photos.length, 27)
  assert.equal(f.tool.calls().length, 29)
  const chunked = openPhotoUpload(f, f.owner)
  const tooMuch = Buffer.alloc(MAX_INPUT_BYTES + 1, 31)
  await new Promise((resolve, reject) => chunked.req.write(tooMuch.subarray(0, MAX_INPUT_BYTES), error => error ? reject(error) : resolve()))
  chunked.req.end(tooMuch.subarray(MAX_INPUT_BYTES))
  assert.equal((await chunked.result).status, 413)
  assert.equal(f.tool.calls().length, 29)
  const boundary = openPhotoUpload(f, f.owner)
  boundary.req.end(tooMuch.subarray(0, MAX_INPUT_BYTES))
  assert.equal((await boundary.result).status, 200)
  assert.deepEqual(readdirSync(f.work), [])
})

test('member uploads stay private and all repeat states return the same receipt', async t => {
  const f = await uploadFixture(t)
  const second = await f.addDevice(f.owner)
  const otherOwner = await f.addDevice(f.owner, 'owner')
  const source = Buffer.from([12, 44])
  const initial = uploadId()
  const timings = []
  const upload = async (body = source, id) => {
    const began = performance.now()
    const response = await send(f, f.member, body, id)
    timings.push(performance.now() - began)
    assert.equal(response.status, 200)
    assert.deepEqual(response.data, memberUploadReceipt)
  }
  await upload(source, initial)
  const [waiting] = (await listPhotos(f, f.owner)).waiting
  assert.ok(waiting)
  assert.equal(waiting.state, 'waiting')
  assert.deepEqual(published(f.configs).photos, [])
  assert.deepEqual(await listPhotos(f, second), { shown: [], albums: [] })
  for (const kind of ['thumb', 'full']) {
    assert.equal((await f.http(photoURL(waiting.id, kind), { cookie: second.browser })).status, 404)
  }
  assert.deepEqual(await uploadReceipt(f, second, initial), { received: false })
  assert.deepEqual(await uploadReceipt(f, f.member, initial), memberUploadReceipt)
  for (const action of ['show', 'skip', 'reconsider']) {
    assert.equal((await change(f, f.member, waiting, action)).status, 403)
  }

  const ownerRepeat = await send(f, f.owner, source)
  assert.deepEqual(ownerRepeat.data, { photo: { id: waiting.id, state: 'waiting', version: waiting.version } })
  assert.deepEqual(published(f.configs).photos, [])
  await upload()
  assert.equal((await listPhotos(f, f.owner)).waiting[0].sentAgain, true)
  const race = await Promise.all([change(f, f.owner, waiting, 'skip'), change(f, otherOwner, waiting, 'skip')])
  assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409])
  await upload()
  const [currentSkip] = (await listPhotos(f, f.owner)).skipped
  assert.equal(currentSkip.id, waiting.id)
  assert.equal((await change(f, otherOwner, waiting, 'reconsider')).status, 409)
  const back = (await change(f, otherOwner, currentSkip, 'reconsider')).data
  assert.deepEqual(published(f.configs).photos, [])
  const shown = (await change(f, otherOwner, back, 'show')).data
  assert.ok(published(f.configs).photos.includes(shown.id))
  await upload()
  assert.equal((await listPhotos(f, second)).shown[0].sentAgain, undefined)
  const hidden = (await change(f, f.owner, shown, 'hide')).data
  await upload()
  assert.deepEqual(published(f.configs).photos, [])
  const existing = await send(f, f.owner, Buffer.from([12, 99]))
  assert.deepEqual(existing.data, { photo: hidden })
  assert.equal((await change(f, f.owner, hidden, 'delete')).status, 200)
  await upload()
  const [again] = (await listPhotos(f, f.owner)).waiting
  assert.equal(again.id, waiting.id, 'the recently deleted photo itself comes back, to be checked again')
  assert.deepEqual(await listPhotos(f, second), { shown: [], albums: [] })
  assert.ok(timings.every(value => value >= 340), timings.join(', '))
  assert.deepEqual(readdirSync(f.work), [])
  await f.control.close()
  const db = new DatabaseSync(join(f.configs.state, 'control.sqlite'), { readOnly: true })
  try {
    const digest = createHash('sha1').update(source).digest('hex')
    assert.equal(db.prepare('SELECT photo FROM digests WHERE hash = ?').get('sha1:' + digest).photo, again.id)
  } finally { db.close() }
})

test('adding a recently deleted photo again brings that photo back, and a hidden one stays hidden', async t => {
  const f = await uploadFixture(t)
  const source = Buffer.from([42, 7])
  const { photo } = (await send(f, f.owner, source)).data
  assert.equal((await change(f, f.owner, photo, 'delete')).status, 200)
  assert.deepEqual(published(f.configs).photos, [])

  const back = (await send(f, f.owner, source)).data.photo
  assert.deepEqual([back.id, back.state], [photo.id, 'shown'])
  assert.deepEqual(published(f.configs).photos, [photo.id])
  assert.deepEqual((await listPhotos(f, f.owner)).deleted, [])

  const hidden = (await change(f, f.owner, back, 'hide')).data
  assert.equal((await change(f, f.owner, hidden, 'delete')).status, 200)
  const still = (await send(f, f.owner, source)).data.photo
  assert.deepEqual([still.id, still.state], [photo.id, 'hidden'])
  assert.deepEqual(published(f.configs).photos, [])
  const list = await listPhotos(f, f.owner)
  assert.deepEqual([list.shown.length, list.hidden.length, list.deleted.length], [0, 1, 0])

  // Its files got lost meanwhile: the new ones take their place.
  const shown = (await change(f, f.owner, still, 'restore')).data
  assert.equal((await change(f, f.owner, shown, 'delete')).status, 200)
  const files = join(f.configs.state, 'photos')
  rmSync(join(files, photo.id + '.jpg'))
  writeFileSync(join(files, photo.id + '.thumb.jpg'), 'damaged')
  assert.equal((await send(f, f.owner, source)).data.photo.state, 'shown')
  assert.deepEqual(published(f.configs).photos, [photo.id])
  for (const kind of ['full', 'thumb']) {
    assert.equal((await f.http(`/api/photos/${photo.id}/${kind}`, { cookie: f.owner.browser })).status, 200, kind)
  }
  assert.equal((await listPhotos(f, f.owner)).shown[0].fileMissing, undefined)
})

test('the upload pool admits two uploads per device and four in all; conversion serializes concurrent repeats', async t => {
  const staging = []
  const f = await uploadFixture(t, { block: true, settings: { uploadCheckpoint: stage => staging.push(stage) } })
  const member2 = await f.addDevice(f.owner)
  const member3 = await f.addDevice(f.owner)
  const first = send(f, f.member, Buffer.of(9))
  await waitFor(() => f.tool.calls().length === 1)
  const alongside = send(f, f.member, Buffer.of(9))
  await waitFor(() => staging.filter(stage => stage === 'preparing').length === 2)
  assert.deepEqual((await send(f, f.member, Buffer.of(10))).data, { error: 'uploads-busy' })
  const second = send(f, member2, Buffer.of(9))
  const third = send(f, f.owner, Buffer.of(11))
  await waitFor(() => staging.filter(stage => stage === 'preparing').length === 4)
  assert.equal((await send(f, member3, Buffer.of(15))).status, 429)
  assert.deepEqual(f.tool.calls(), [9], 'one is prepared at a time')
  f.tool.release()
  const [a, b, c, d] = await Promise.all([first, second, third, alongside])
  assert.deepEqual(d.data, memberUploadReceipt)
  assert.deepEqual(a.data, memberUploadReceipt)
  assert.deepEqual(b.data, memberUploadReceipt)
  assert.equal(c.data.photo.state, 'shown')
  const library = await listPhotos(f, f.owner)
  assert.equal(library.waiting.length, 1)
  assert.equal(library.waiting[0].sentAgain, true)
  assert.deepEqual(published(f.configs).photos, [c.data.photo.id])
  assert.deepEqual(readdirSync(f.work), [])
})

test('a deleted photo that is sent again stays deleted for a page that asks, and comes back for one that doesn’t', async t => {
  const f = await uploadFixture(t)
  const ask = { 'Hafa-Deleted': 'ask' }
  const source = Buffer.of(12)
  const { photo } = (await send(f, f.owner, source, uploadId(), ask)).data
  assert.equal(photo.state, 'shown')
  await change(f, f.owner, photo, 'delete')
  const id = uploadId()
  const again = await send(f, f.owner, source, id, ask)
  assert.equal(again.status, 200)
  assert.equal(again.data.photo.id, photo.id)
  assert.equal(again.data.photo.state, 'deleted')
  assert.deepEqual(await uploadReceipt(f, f.owner, id), again.data)
  let library = await listPhotos(f, f.owner)
  assert.deepEqual([library.shown.length, library.deleted.length], [0, 1])
  assert.equal(library.deleted[0].sentAgain, undefined)
  assert.deepEqual(published(f.configs).photos, [])

  // Who can't bring one back hears nothing of it, and it comes back to be checked, as ever.
  assert.deepEqual((await send(f, f.member, source, uploadId(), ask)).data, memberUploadReceipt)
  library = await listPhotos(f, f.owner)
  assert.deepEqual([library.waiting.map(item => item.id), library.deleted.length], [[photo.id], 0])

  const [waiting] = library.waiting
  await change(f, f.owner, waiting, 'delete')
  const old = await send(f, f.owner, source) // An older page doesn't ask.
  assert.equal(old.data.photo.state, 'shown')
  assert.deepEqual(published(f.configs).photos, [photo.id])
})

test('the list says which photos somebody sent themselves', async t => {
  const f = await uploadFixture(t)
  await f.post('/api/devices/right', { id: f.member.id, right: 'uploads', on: true }, f.owner.browser)
  const own = (await send(f, f.owner, Buffer.of(1))).data.photo.id
  assert.equal((await send(f, f.member, Buffer.of(2))).status, 200)
  const mine = async actor => (await listPhotos(f, actor)).shown.map(photo => [photo.id === own, photo.mine === true]).sort()
  assert.deepEqual(await mine(f.owner), [[false, false], [true, true]])
  assert.deepEqual(await mine(f.member), [[false, true], [true, false]])
})

test('photos count on their own: many of them never hold up another change, and too many are refused before any work', async t => {
  let time = Date.now()
  const f = await uploadFixture(t, { settings: { now: () => time } })
  for (let i = 0; i < 130; i++) assert.equal((await send(f, f.owner, Buffer.of(1 + i % 3))).status, 200)
  const [photo] = (await listPhotos(f, f.owner)).shown
  assert.equal((await change(f, f.owner, photo, 'hide')).status, 200)
  for (let i = 130; i < 600; i++) assert.equal((await send(f, f.owner, Buffer.alloc(0))).status, 422) // Counted too.
  const prepared = f.tool.calls().length
  const refused = await send(f, f.owner, Buffer.of(5))
  assert.deepEqual([refused.status, refused.data], [429, { error: 'slow-down' }])
  const wait = Number(refused.headers['retry-after'])
  assert.ok(wait >= 1 && wait <= 60)
  assert.equal(f.tool.calls().length, prepared, 'nothing was prepared')
  assert.equal((await send(f, f.member, Buffer.of(6))).status, 200, 'only for who sent that many')
  time += wait * 1000
  assert.equal((await send(f, f.owner, Buffer.of(5))).status, 200, 'after that it goes')
})

test('one photo too many is refused before its body: at once, without 100 Continue, and the connection closes', async t => {
  const f = await uploadFixture(t)
  for (let i = 0; i < 600; i++) await send(f, f.owner, Buffer.alloc(0))
  for (const expects of [false, true]) {
    const upload = openPhotoUpload(f, f.owner, undefined, expects ? { Expect: '100-continue' } : {})
    let went = false
    upload.req.on('continue', () => { went = true })
    upload.req.flushHeaders()
    if (!expects) upload.req.write(Buffer.alloc(1000)) // And then nothing more, and no end.
    const began = performance.now()
    const refused = await upload.result
    assert.ok(performance.now() - began < 5_000)
    assert.deepEqual([refused.status, refused.data, went], [429, { error: 'slow-down' }, false])
    assert.ok(Number(refused.headers['retry-after']) >= 1)
    assert.equal(refused.headers.connection, 'close')
    if (!upload.req.socket.destroyed) await once(upload.req.socket, 'close', { signal: AbortSignal.timeout(5_000) })
  }
  assert.deepEqual(f.tool.calls(), [])
})

test('the shared photo writer reattaches a deleted digest in every list position', async t => {
  const [photo, thumbnail] = [cleanJpeg(42), cleanJpeg(43)]
  for (const [index, label] of ['original SHA-256', 'prepared SHA-256', 'SHA-1', 'additional alias'].entries()) {
    await t.test(label, async () => {
      const config = photoConfiguration()
      const actor = photoActor()
      await seedPhotos(config, { count: 0, owner: actor })
      const db = new DatabaseSync(join(config.state, 'control.sqlite'))
      try {
        db.exec('PRAGMA foreign_keys = ON')
        const store = photoStore(db, config, Date.now, () => {})
        const original = Buffer.from('synthetic source ' + index)
        const digests = [
          createHash('sha256').update(original).digest('hex'),
          createHash('sha256').update(photo).digest('hex'),
          'sha1:' + createHash('sha1').update(original).digest('hex'),
          'alias:' + uploadId()
        ]
        const input = { state: 'waiting', source: 'review', actor: actor.id, digests, photo, thumbnail }
        db.prepare('INSERT INTO digests VALUES (?, NULL, 1)').run(digests[index])
        db.exec('BEGIN IMMEDIATE')
        const created = store.addPhoto(input)
        assert.equal(created.alreadyKnown, false)
        assert.match(created.id, /^[0-9a-f]{32}$/)
        assert.deepEqual(store.addPhoto(input), { id: created.id, alreadyKnown: true })
        db.exec('COMMIT')
        const lookup = db.prepare('SELECT photo, deleted FROM digests WHERE hash = ?')
        for (const hash of digests) {
          const row = lookup.get(hash)
          assert.equal(row.photo, created.id)
          assert.equal(row.deleted, 0)
        }
        assert.equal(db.prepare('SELECT count(*) AS count FROM photos').get().count, 1)
      } finally { db.close() }
    })
  }
})

test('a changed rendition still matches the original digest and converter metadata is refused', async t => {
  const f = await uploadFixture(t)
  const source = Buffer.of(42)
  const initial = await send(f, f.owner, source)
  assert.equal(initial.status, 200)
  f.tool.seed(45)
  const repeat = await send(f, f.owner, source)
  assert.deepEqual(repeat.data, initial.data)
  assert.equal((await listPhotos(f, f.owner)).shown.length, 1)
  const unsafe = await send(f, f.owner, Buffer.of(253))
  assert.equal(unsafe.status, 503)
  assert.deepEqual(readdirSync(f.work), [])
  assert.equal((await listPhotos(f, f.owner)).shown.length, 1)
})

test('a prepared-file sync failure cannot save a photo or an upload receipt', async t => {
  const f = await uploadFixture(t)
  const id = uploadId()
  let fail = true
  overrideFileOperation(t, 'fsyncSync', original => fd => {
    if (fail && fs.fstatSync(fd).isFile()) {
      fail = false
      throw Object.assign(Error('test rendition sync failure'), { code: 'EIO' })
    }
    return original(fd)
  })
  const response = await send(f, f.owner, Buffer.of(9), id)
  assert.equal(response.status, 500)
  assert.deepEqual(await uploadReceipt(f, f.owner, id), { received: false })
  assert.deepEqual((await listPhotos(f, f.owner)).shown, [])
  assert.deepEqual(readdirSync(join(f.configs.state, 'photos')), [])
  assert.deepEqual(readdirSync(f.work), [])
  assert.deepEqual(published(f.configs).photos, [])
})

test('low free space refuses an upload before it reaches the converter', async t => {
  const f = await uploadFixture(t, { settings: { availableBytes: () => 1 } })
  const response = await send(f, f.owner, Buffer.of(9))
  assert.equal(response.status, 507)
  assert.deepEqual(response.data, { error: 'photo-storage-full' })
  assert.deepEqual(f.tool.calls(), [])
  assert.deepEqual(readdirSync(f.work), [])
})

test('removing a device while its photo converts prevents a row, files and a receipt', async t => {
  const f = await uploadFixture(t, { block: true })
  const id = uploadId()
  const sending = send(f, f.member, Buffer.of(9), id)
  await waitFor(() => f.tool.calls().length === 1)
  assert.equal((await f.post('/api/devices/remove', { id: f.member.id }, f.owner.browser)).status, 200)
  f.tool.release()
  assert.equal((await sending).status, 403)
  assert.deepEqual((await listPhotos(f, f.owner)).waiting, [])
  assert.deepEqual(readdirSync(join(f.configs.state, 'photos')), [])
  assert.deepEqual(readdirSync(f.work), [])
})

test('an upload follows the rights at the moment it is saved, and its receipt the ones when it is answered', async t => {
  let hold
  const f = await uploadFixture(t, { block: true, settings: { beforeReply: path => path.includes('/upload/') ? hold?.promise : undefined } })
  const right = (on, name = 'uploads') => f.post('/api/devices/right', { id: f.member.id, right: name, on }, f.owner.browser)

  // Turned off while the photo is being prepared: it waits for a check like any other.
  assert.equal((await right(true)).status, 200)
  const first = send(f, f.member, Buffer.of(9))
  await waitFor(() => f.tool.calls().length === 1)
  assert.equal((await right(false)).status, 200)
  f.tool.release()
  assert.deepEqual([(await first).status, (await first).data], [200, memberUploadReceipt])
  const list = await listPhotos(f, f.owner)
  assert.deepEqual([list.waiting.length, list.shown.length], [1, 0])

  // Turned off after the photo is saved: the answer no longer shows the photo's own state.
  assert.equal((await right(true, 'photos')).status, 200)
  hold = Promise.withResolvers()
  const second = send(f, f.member, Buffer.of(10))
  await waitFor(() => f.tool.calls().length === 2)
  f.tool.release()
  await waitFor(async () => (await listPhotos(f, f.owner)).waiting.length === 2)
  assert.equal((await right(false, 'photos')).status, 200)
  hold.resolve()
  assert.deepEqual([(await second).status, (await second).data], [200, memberUploadReceipt])
})

test('each switch changes what one member may do from the next request, and nobody else', async t => {
  const f = await uploadFixture(t)
  const other = await f.addDevice(f.owner)
  const right = async (name, on) => {
    const reply = await f.post('/api/devices/right', { id: f.member.id, right: name, on }, f.owner.browser)
    assert.equal(reply.status, 200)
    return reply.data
  }
  const rightsOf = async device => (await f.http('/api/session', { cookie: device.browser })).data.rights

  // The case this was made for: a member who could not hide a photo.
  await send(f, f.owner, Buffer.of(1))
  await send(f, f.owner, Buffer.of(2))
  const [photo] = (await listPhotos(f, f.member)).shown
  assert.equal((await change(f, f.member, photo, 'hide')).status, 403)
  assert.deepEqual(await right('photos', true), { id: f.member.id, role: 'member', rights: ['photos'] })
  assert.equal((await change(f, f.member, photo, 'hide')).status, 200)
  assert.equal((await listPhotos(f, f.member)).hidden.length, 1)
  assert.equal((await f.http(photoURL(photo.id, 'full'), { cookie: f.member.browser })).status, 200)
  assert.equal((await change(f, other, photo, 'restore')).status, 403)
  await right('photos', false)
  assert.equal((await listPhotos(f, f.member)).hidden, undefined)
  assert.equal((await f.http(photoURL(photo.id, 'full'), { cookie: f.member.browser })).status, 404)

  // Without a check, but still blind to hidden photos: a hidden match reads like any other.
  await right('uploads', true)
  const unchecked = { message: 'Received. New photos go straight to Hafa TV.' }
  const id = uploadId()
  assert.deepEqual((await send(f, f.member, Buffer.of(3), id)).data, unchecked)
  assert.equal((await listPhotos(f, f.owner)).shown.length, 2)
  const hiddenOne = [1, 2].map(n => Buffer.of(n))
  for (const body of hiddenOne) assert.deepEqual((await send(f, f.member, body)).data, unchecked)
  assert.equal((await listPhotos(f, f.owner)).hidden.length, 1)
  await right('uploads', false)
  assert.deepEqual(await uploadReceipt(f, f.member, id), unchecked)

  // Pause and speed come with the whole switch, not with what members had before it.
  const speed = version => f.post('/api/settings/speed', { seconds: 9, version }, f.member.browser)
  assert.equal((await f.http('/api/settings', { cookie: f.member.browser })).status, 403)
  await right('tv-apps', true)
  assert.equal((await f.http('/api/settings', { cookie: f.member.browser })).data.seconds, undefined)
  assert.equal((await speed(1)).status, 403)
  assert.deepEqual((await right('tv', true)).rights, ['tv'])
  assert.equal((await speed(1)).status, 200)
  assert.deepEqual((await right('tv', false)).rights, [])

  assert.deepEqual(await rightsOf(f.member), [])
  assert.deepEqual(await rightsOf(other), [])
  for (const body of [{ right: 'owner', on: true }, { right: 'everything', on: true }, { right: 'tv', on: 'yes' }, { right: 'tv' }, {}]) {
    const reply = await f.post('/api/devices/right', { id: f.member.id, ...body }, f.owner.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-right' }])
  }
  const onOwner = await f.post('/api/devices/right', { id: f.owner.id, right: 'tv', on: false }, f.owner.browser)
  assert.deepEqual([onOwner.status, onOwner.data], [409, { error: 'already-owner' }])
  for (const path of ['/api/devices/right', '/api/devices/role']) {
    const reply = await f.post(path, { id: f.member.id, right: 'tv', on: true, role: 'owner' }, f.member.browser)
    assert.equal(reply.status, 403, 'nobody gives themselves rights')
  }
})

test('whoever doesn’t edit photos sees the albums as far as they see the photos, and hears nothing of hidden ones', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [first, second] = await seedPhotos(config, { count: 2, owner, member })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const change = (path, body) => f.post(path, body, owner.browser)
  const make = async (name, add) => {
    const { created } = (await change('/api/albums/create', { name })).data
    if (add.length) assert.equal((await change('/api/albums/' + created + '/photos', { add, remove: [] })).status, 200)
    return created
  }
  const both = await make('Beach', [first.id, second.id])
  const surprise = await make('Surprise', [second.id])
  await make('Empty', [])
  const sees = async () => {
    const { text, data } = await f.http('/api/photos', { cookie: member.browser })
    assert.deepEqual(Object.keys(data), ['shown', 'albums'])
    return { albums: data.albums, photos: Object.fromEntries(data.shown.map(photo => [photo.id, photo.albums.toSorted()])), text }
  }
  const album = (id, name, photos, onTv = false) => ({ id, name, photos, onTv })
  let now = await sees()
  assert.deepEqual(now.albums, [album(both, 'Beach', 2), album(surprise, 'Surprise', 1)], 'an empty one isn’t there')
  assert.deepEqual(now.photos, { [first.id]: [both], [second.id]: [both, surprise].sort() }, 'nor in a photo')

  // Hiding the photo takes it out of the count, and the album that has nothing else goes.
  await change('/api/tv-choice', { version: 1, mode: 'albums', albums: [both, surprise] })
  assert.equal((await change('/api/photos/' + second.id + '/hide', { version: second.version ?? 1 })).status, 200)
  now = await sees()
  assert.deepEqual([now.albums, now.photos], [[album(both, 'Beach', 1, true)], { [first.id]: [both] }])
  for (const word of [second.id, surprise, 'Surprise', 'Empty']) assert.equal(now.text.includes(word), false, word)

  // The choice is kept while every photo plays, and then no album says that it plays.
  await change('/api/tv-choice', { version: 2, mode: 'all', albums: [] })
  assert.deepEqual((await sees()).albums, [album(both, 'Beach', 1)])
})

test('Family and its special rights: what each kind may do with the TV, and nobody loses what they had', async t => {
  const f = await fixture(t, { photos: true })
  const owner = await f.firstOwner()
  const invite = await f.post('/api/invites', { role: 'member' }, owner.browser)
  const asked = await f.ask(invite.data.secret)
  const { data } = await f.http('/api/devices', { cookie: owner.browser })
  const family = { id: (await f.confirm(owner, data.waiting[0])).data.id, browser: asked.browser }
  const right = async (device, name, on) => (await f.post('/api/devices/right', { id: device.id, right: name, on }, owner.browser)).data.rights
  const may = async device => {
    f.advance(61_000)
    const key = await f.http('/api/tv/key', { method: 'POST', body: { key: 'ok' }, headers: { 'Hafa-Change': 'a'.repeat(32) }, cookie: device.browser })
    const look = await f.post('/api/settings/speed', { seconds: 8, version: 99 }, device.browser)
    const pause = await f.post('/api/tv/pause', { minutes: 15 }, device.browser)
    const open = await f.post('/api/tv/open', { app: 'YouTube' }, device.browser)
    const settings = await f.http('/api/settings', { cookie: device.browser })
    return {
      remote: key.status !== 403, apps: open.status !== 403, message: settings.status === 200,
      look: look.status !== 403, seesLook: settings.data.seconds !== undefined, pause: pause.status !== 403
    }
  }
  const nothing = { remote: false, apps: false, message: false, look: false, seesLook: false, pause: false }
  const usual = { ...nothing, remote: true, apps: true, message: true }
  const everything = Object.fromEntries(Object.keys(nothing).map(key => [key, true]))
  assert.deepEqual(await may(family), usual, 'somebody new in the family')
  assert.deepEqual(await may(owner), everything)

  // The special right brings the look of the TV, and goes back to the usual ones without taking the remote away.
  assert.deepEqual(await right(family, 'tv', true), ['tv', 'games'])
  assert.deepEqual(await may(family), everything)
  assert.deepEqual(await right(family, 'tv-remote', true), ['games', 'tv-remote'])
  assert.deepEqual(await may(family), usual)

  // From before: the whole switch, or only the apps. Neither changes by itself, whatever else is switched.
  for (const [had, can] of [['tv', everything], ['tv-apps', { ...usual, remote: false }]]) {
    const earlier = await f.addDevice(owner, 'member', 'Earlier tablet')
    assert.deepEqual(await right(earlier, had, true), [had])
    assert.deepEqual(await may(earlier), can, had)
    await right(earlier, 'photos', true)
    await right(earlier, 'photos', false)
    assert.deepEqual(await may(earlier), can, had)
  }

  // A page that was open before this still sends the switch it knows, both ways.
  assert.deepEqual(await right(family, 'tv', false), ['games'])
  assert.deepEqual(await may(family), nothing)
  assert.deepEqual(await right(family, 'tv', true), ['tv', 'games'])
})

test('owner and member can be swapped at any time, and there is always an owner', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner, 'member', 'Test tablet', ['games'])
  const role = (actor, id, value) => f.post('/api/devices/role', { id, role: value }, actor.browser)

  const alone = await role(owner, owner.id, 'member')
  assert.deepEqual([alone.status, alone.data], [409, { error: 'last-owner' }])
  assert.deepEqual((await role(owner, member.id, 'boss')).data, { error: 'invalid-role' })
  assert.equal((await role(owner, idMissing, 'owner')).status, 404)

  assert.equal((await role(owner, member.id, 'owner')).data.role, 'owner')
  assert.equal((await role(owner, member.id, 'owner')).status, 200, 'asking twice is fine')
  assert.equal((await f.http('/api/devices', { cookie: member.browser })).status, 200)

  // An owner who becomes a member loses their open invites, and whoever was waiting on one.
  const invite = await f.makeInvite(member)
  const hopeful = await f.ask(invite.secret)
  assert.equal(hopeful.status, 200)
  assert.deepEqual((await role(owner, member.id, 'member')).data, { id: member.id, role: 'member', rights: ['games', 'tv-remote'] },
    'from Can manage to Family: the usual Family rights, not whatever was there before')
  assert.equal((await f.http('/api/devices', { cookie: member.browser })).status, 403)
  assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data.invites, [])
  assert.equal((await f.http('/api/session', { cookie: hopeful.browser })).data.state, 'cancelled')
  await role(owner, member.id, 'owner')
  assert.deepEqual((await f.http('/api/devices', { cookie: owner.browser })).data.invites, [], 'and they stay cancelled')

  // Two owners step down together: one of them stays.
  const both = await Promise.all([role(owner, owner.id, 'member'), role(member, member.id, 'member')])
  assert.deepEqual(both.map(reply => reply.status).sort(), [204, 409])
  const last = both[0].status === 409 ? owner : member
  const gone = last === owner ? member : owner
  const stepped = await f.http('/api/session', { cookie: gone.browser })
  assert.equal(stepped.data.role, 'member')
  assert.deepEqual(stepped.data.rights, ['games', 'tv-remote'])

  // The command line on the host still replaces the only owner.
  const link = (await f.command('replace-owner', last.id)).data.link
  const fresh = await f.ask(new URL(link).hash.slice(1), 'New owner')
  assert.equal((await f.command('confirm', fresh.data.code)).data.purpose, 'replace-owner')
  assert.equal((await f.http('/api/session', { cookie: fresh.browser })).data.role, 'owner')
  assert.equal((await f.http('/api/session', { cookie: last.browser })).data.state, 'removed')
})

test('a change to the owners cancels a host link that was made for the only one', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner)
  const link = (await f.command('replace-owner', owner.id)).data.link
  assert.equal((await f.post('/api/devices/role', { id: member.id, role: 'owner' }, owner.browser)).status, 200)
  assert.equal((await f.ask(new URL(link).hash.slice(1))).data.error, 'cancelled')
})

test('an invite carries its switches, starts with the usual Family rights, and refuses anything else', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  async function join(body) {
    const invite = await f.post('/api/invites', body, owner.browser)
    assert.equal(invite.status, 200)
    const asked = await f.ask(invite.data.secret)
    const { data } = await f.http('/api/devices', { cookie: owner.browser })
    const open = data.invites.find(item => item.id === invite.data.id)
    const waiting = data.waiting.find(item => item.code === asked.data.code)
    assert.deepEqual(waiting.rights, open.rights)
    await f.confirm(owner, waiting)
    const { role, rights } = (await f.http('/api/session', { cookie: asked.browser })).data
    assert.deepEqual(rights, open.rights)
    return { role, rights }
  }
  const all = ['photos', 'uploads', 'tv', 'games']
  assert.deepEqual(await join({ role: 'member' }), { role: 'member', rights: ['games', 'tv-remote'] })
  assert.deepEqual(await join({ role: 'member', rights: all }), { role: 'member', rights: all }, 'a page from before asks for every switch, and gets it')
  assert.deepEqual(await join({ role: 'member', rights: ['games', 'photos'] }), { role: 'member', rights: ['photos', 'games'] })
  assert.deepEqual(await join({ role: 'member', rights: [] }), { role: 'member', rights: [] })
  assert.deepEqual(await join({ role: 'owner' }), { role: 'owner', rights: all })
  for (const rights of ['photos', ['tv-apps'], ['owner'], ['tv', 'tv'], ['tv', 'tv-remote'], [null], {}, null]) {
    const reply = await f.post('/api/invites', { role: 'member', rights }, owner.browser)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-right' }], JSON.stringify(rights))
  }
})

test('a lost upload reply can be recovered after restart without another conversion', async t => {
  const id = uploadId()
  const f = await uploadFixture(t, {
    settings: { beforeReply(path) { if (path === '/api/photos/upload/' + id) return new Promise(() => {}) } }
  })
  const call = openPhotoUpload(f, f.owner, id)
  const result = call.result.catch(error => error)
  call.req.end(Buffer.of(9))
  await waitFor(() => published(f.configs).photos.length === 1)
  call.req.destroy()
  assert.ok(await result instanceof Error)
  await f.control.close()
  const restarted = await startControl(f.configs)
  t.after(() => restarted.close())
  const response = await uploadReceipt(client(restarted), f.owner, id)
  assert.equal(response.photo.id, published(f.configs).photos[0])
  assert.equal(response.photo.state, 'shown')
  assert.deepEqual(f.tool.calls(), [9])
})

test('disconnects while receiving, queued and converting release the original and never insert a photo', async t => {
  const stages = []
  const f = await uploadFixture(t, { block: true, settings: { uploadCheckpoint: stage => stages.push(stage) } })
  const partial = openPhotoUpload(f, f.member)
  const partialResult = partial.result.catch(error => error)
  partial.req.write(Buffer.of(3))
  await waitFor(() => stages.includes('receiving'))
  assert.deepEqual(readdirSync(f.work), [])
  partial.req.destroy()
  assert.ok(await partialResult instanceof Error)

  const running = openPhotoUpload(f, f.owner)
  const runningResult = running.result.catch(error => error)
  running.req.end(Buffer.of(4))
  await waitFor(() => f.tool.calls().length === 1)
  const queued = openPhotoUpload(f, f.member)
  const queuedResult = queued.result.catch(error => error)
  queued.req.end(Buffer.of(5))
  await waitFor(() => stages.filter(stage => stage === 'preparing').length === 2)
  queued.req.destroy()
  assert.ok(await queuedResult instanceof Error)
  running.req.destroy()
  assert.ok(await runningResult instanceof Error)
  await waitFor(() => readdirSync(f.work).length === 0)
  f.tool.release()
  const successful = await send(f, f.owner, Buffer.of(6))
  assert.equal(successful.status, 200)
  assert.deepEqual(f.tool.calls(), [4, 6])
  assert.deepEqual((await listPhotos(f, f.owner)).waiting, [])
  assert.deepEqual(readdirSync(f.work), [])
})

async function stopUploadServer(t, config, markers) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { startControl } from './control/server.mjs'
    import { appendFileSync } from 'node:fs'
    const control = await startControl(JSON.parse(process.argv[1]), {
      availableBytes: () => 20 * 1024 ** 3,
      uploadCheckpoint(stage) { appendFileSync(process.argv[2], stage + '\\n') }
    })
    process.once('SIGTERM', () => void control.close())
    process.stdout.write(JSON.stringify({ origin: control.origin, port: control.port }) + '\\n')
  `, JSON.stringify(config), markers], { stdio: ['ignore', 'pipe', 'pipe'] })
  const exit = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exit
  })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
  const control = await Promise.race([
    once(child.stdout, 'data').then(([data]) => JSON.parse(data)),
    exit.then(() => { throw Error('Upload server exited early: ' + stderr) })
  ])
  return { client: client(control), stop: signal => { child.kill(signal); return exit } }
}

test('server stop and kill during receive, queue and conversion leave no original and restart cleanly', async t => {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const stage of ['receiving', 'queued', 'converting']) {
      await t.test(signal + ' while ' + stage, async t => {
        const owner = photoActor()
        const member = photoActor()
        const tool = uploadTool({ block: true })
        const config = photoConfiguration({ converterPath: tool.tool })
        await seedPhotos(config, { count: 0, owner, member })
        const work = join(config.state, 'work')
        const markers = join(config.state, 'test-upload-stages')
        const server = await stopUploadServer(t, config, markers)
        const calls = []
        function open(actor, bytes, complete = true) {
          const call = openPhotoUpload(server.client, actor)
          calls.push(call.result.catch(error => error))
          if (complete) call.req.end(bytes)
          else call.req.write(bytes)
        }

        const source = Buffer.concat([Buffer.of(8), Buffer.from('synthetic original marker')])
        open(owner, source, stage !== 'receiving')
        if (stage === 'receiving') await waitFor(() => existsSync(markers))
        else await waitFor(() => tool.calls().length === 1)
        if (stage === 'queued') {
          open(member, source)
          await waitFor(() => readFileSync(markers, 'utf8').match(/preparing/g)?.length === 2)
        }
        const exit = await server.stop(signal)
        assert.deepEqual(exit, signal === 'SIGKILL' ? [null, signal] : [0, null])
        assert.ok((await Promise.all(calls)).every(result => result instanceof Error || result.status >= 400))
        if (signal === 'SIGKILL' && stage !== 'receiving') await waitFor(() => existsSync(tool.stopped))
        for (const name of readdirSync(work)) {
          // A killed child can leave an output directory, with no source data.
          assert.match(name, /^conv-/)
          assert.deepEqual(readdirSync(join(work, name)), [])
        }
        if (signal === 'SIGTERM') assert.deepEqual(readdirSync(work), [])
        mkdirSync(join(work, 'leftover'))
        const restarted = await startControl(config)
        try {
          assert.deepEqual(readdirSync(work), [])
          assert.deepEqual((await listPhotos(client(restarted), owner)).shown, [])
          assert.deepEqual((await listPhotos(client(restarted), owner)).waiting, [])
          assert.deepEqual(published(config).photos, [])
        } finally { await restarted.close() }
      })
    }
  }
})

test('the real converter accepts prepared photo uploads and import over the shared path', {
  skip: process.platform !== 'darwin' && !process.env.HAFATV_PHOTO_CONVERT
}, async t => {
  const converterPath = process.env.HAFATV_PHOTO_CONVERT ??
    realpathSync('MacPairing/.build/debug/hafa-photo-convert')
  const gamePhotosDir = join(realpathSync(root), 'games-real')
  const gamePhotosGid = process.getgroups().find(id => id > 0 && id !== process.getegid())
  mkdirSync(gamePhotosDir)
  chownSync(gamePhotosDir, process.geteuid(), gamePhotosGid)
  chmodSync(gamePhotosDir, 0o750)
  const f = await fixture(t, { photos: true, config: { converterPath, gamePhotosDir, gamePhotosGid } })
  const owner = await f.firstOwner()
  const fixtureDir = realpathSync('MacPairing/Tests/HafaPhotoConvertTests/Fixtures')
  const still = 'synthetic-upload.heic'
  const heic = join(root, still)
  execFileSync('sips', ['-s', 'format', 'heic', join(fixtureDir, 'synthetic.webp'), '--out', heic], { stdio: 'ignore' })
  const bytes = readFileSync(heic)
  const response = await send(f, owner, bytes)
  assert.equal(response.status, 200, response.text)
  const id = response.data.photo.id
  assert.deepEqual(published(f.configs).photos, [id])
  for (const kind of ['thumb', 'full']) {
    const image = await f.http(photoURL(id, kind), { cookie: owner.browser })
    assert.equal(image.status, 200)
    assert.ok(isCleanConverterJpeg(image.bytes))
    assert.ok(!image.bytes.includes('SyntheticCamCorp'))
  }
  // The same photo in the games' five sizes, through the reader the game server will use.
  const marked = await f.post(photoURL(id, 'games'), { version: 0, kind: 'place', name: 'Lantern Cove', year: 1987 }, owner.browser)
  assert.equal(marked.status, 200, marked.text)
  const reader = createGamePhotosReader({ dir: gamePhotosDir, ownerUid: process.geteuid(), groupGid: gamePhotosGid })
  let games = []
  for (let i = 0; i < 200 && !games.length; i++) {
    await delay(50)
    games = await reader.list()
  }
  assert.deepEqual(games.map(({ name, year }) => [name, year]), [['Lantern Cove', 1987]])
  for (const step of [0, 1, 2, 3, 4]) {
    const picture = await reader.photo(games[0].id, step)
    assert.ok(isCleanConverterJpeg(picture))
    assert.ok(!picture.includes('SyntheticCamCorp'))
  }
  const base = realpathSync(mkdtempSync(join(root, 'import-real-')))
  const shown = join(base, 'shown')
  const hidden = join(base, 'hidden')
  const expected = join(base, 'expected')
  mkdirSync(shown)
  mkdirSync(hidden)
  writeFileSync(expected, '')
  writeFileSync(join(shown, still), bytes)
  const imported = await f.command('import', '--shown', shown, '--hidden', hidden, '--expect-hidden', expected)
  assert.equal(imported.data.shown.duplicate, 1, JSON.stringify(imported))
  assert.deepEqual(imported.data.shown.failed, [])
  assert.deepEqual(readdirSync(join(f.configs.state, 'work')), [])
})

test('a stalled upload that hits 408 frees its slot, closes the original and lets close() finish', { timeout: 5000 }, async t => {
  const uploadRoute = controlRoutes.get('/api/photos/upload/:id')
  const routes = new Map(controlRoutes)
  routes.set('/api/photos/upload/:id', {
    ...uploadRoute,
    body: { ...uploadRoute.body, idleMs: 120 }
  })
  const handles = []
  const originalOpen = fs.promises.open
  const openMock = t.mock.method(fs.promises, 'open', async (path, ...args) => {
    const handle = await originalOpen(path, ...args)
    if (typeof path === 'string' && path.includes('input-')) handles.push(handle)
    return handle
  })
  syncBuiltinESMExports()
  t.after(() => {
    openMock.mock.restore()
    syncBuiltinESMExports()
  })
  const f = await uploadFixture(t, { settings: { routes } })
  const stalled = openPhotoUpload(f, f.member)
  stalled.req.on('error', () => {})
  t.after(() => stalled.req.destroy())
  stalled.req.write(Buffer.of(7))
  const reply = await stalled.result
  assert.equal(reply.status, 408)
  assert.equal(handles.length, 1)
  assert.equal(handles[0].fd, -1)
  assert.deepEqual(readdirSync(f.work), [])
  const next = await send(f, f.member, Buffer.of(8))
  assert.equal(next.status, 200)
  assert.deepEqual(next.data, memberUploadReceipt)
  await f.control.close()
})

test('owner actions clear the sentAgain mark until another repeat arrives', async t => {
  const f = await uploadFixture(t)
  const source = Buffer.from([21, 55])
  assert.equal((await send(f, f.member, source)).status, 200)
  assert.equal((await send(f, f.member, source)).status, 200)
  let current = (await listPhotos(f, f.owner)).waiting[0]
  assert.equal(current.sentAgain, true)

  current = (await change(f, f.owner, current, 'skip')).data
  assert.equal((await listPhotos(f, f.owner)).skipped[0].sentAgain, undefined)

  assert.equal((await send(f, f.member, source)).status, 200)
  current = (await listPhotos(f, f.owner)).skipped[0]
  assert.equal(current.sentAgain, true)

  current = (await change(f, f.owner, current, 'reconsider')).data
  assert.equal((await listPhotos(f, f.owner)).waiting[0].sentAgain, undefined)

  assert.equal((await send(f, f.member, source)).status, 200)
  current = (await listPhotos(f, f.owner)).waiting[0]
  assert.equal(current.sentAgain, true)

  current = (await change(f, f.owner, current, 'show')).data
  assert.equal((await listPhotos(f, f.owner)).shown[0].sentAgain, undefined)

  assert.equal((await send(f, f.member, source)).status, 200)
  current = (await listPhotos(f, f.owner)).shown[0]
  assert.equal(current.sentAgain, true)

  current = (await change(f, f.owner, current, 'hide')).data
  assert.equal((await listPhotos(f, f.owner)).hidden[0].sentAgain, undefined)

  assert.equal((await send(f, f.member, source)).status, 200)
  current = (await listPhotos(f, f.owner)).hidden[0]
  assert.equal(current.sentAgain, true)

  current = (await change(f, f.owner, current, 'restore')).data
  assert.equal((await listPhotos(f, f.owner)).shown[0].sentAgain, undefined)
})

test('failing to save after writing prepared copies deletes both prepared files', async t => {
  let failBeforeCommit = true
  const f = await uploadFixture(t, {
    settings: {
      photoCheckpoint(stage) {
        if (stage === 1 && failBeforeCommit) {
          failBeforeCommit = false
          throw Error('test before-commit failure')
        }
      }
    }
  })
  const ownerId = uploadId()
  const ownerReply = await send(f, f.owner, Buffer.of(14), ownerId)
  assert.equal(ownerReply.status, 503)
  assert.deepEqual(await uploadReceipt(f, f.owner, ownerId), { received: false })
  assert.deepEqual((await listPhotos(f, f.owner)).shown, [])
  assert.deepEqual(readdirSync(join(f.configs.state, 'photos')), [])

  // Member uploads have changed = false, so test a failure after addPhoto inside the transaction.
  const owner = photoActor()
  const member = photoActor()
  const tool = uploadTool()
  const config = photoConfiguration({ converterPath: tool.tool })
  await seedPhotos(config, { count: 0, owner, member })
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS upload_receipts (
        device TEXT NOT NULL REFERENCES devices(id), request TEXT NOT NULL,
        source_hash TEXT NOT NULL, photo TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL,
        PRIMARY KEY (device, request)
      );
      CREATE TRIGGER fail_receipt BEFORE INSERT ON upload_receipts
      BEGIN SELECT RAISE(FAIL, 'test receipt failure'); END;
    `)
  } finally { db.close() }
  const control = await startControl(config, { availableBytes: () => 20 * 1024 ** 3 })
  t.after(() => control.close())
  const c = client(control)
  const memberId = uploadId()
  const memberReply = await send(c, member, Buffer.of(15), memberId)
  assert.equal(memberReply.status, 500)
  assert.deepEqual(await uploadReceipt(c, member, memberId), { received: false })
  assert.deepEqual((await listPhotos(c, owner)).waiting, [])
  assert.deepEqual(readdirSync(join(config.state, 'photos')), [])
})

test('photoState flag marks every photo, upload, album, choice and review route and route table validates it', () => {
  const flagged = [...controlRoutes.entries()]
    .filter(([, route]) => route.photoState === true)
    .map(([path]) => path)
    .sort()
  assert.deepEqual(flagged, [
    '/api/albums',
    '/api/albums/:id/photos',
    '/api/albums/:id/remove',
    '/api/albums/:id/rename',
    '/api/albums/create',
    '/api/photos',
    '/api/photos/:id/delete',
    '/api/photos/:id/full',
    '/api/photos/:id/games',
    '/api/photos/:id/games-remove',
    '/api/photos/:id/hide',
    '/api/photos/:id/reconsider',
    '/api/photos/:id/restore',
    '/api/photos/:id/show',
    '/api/photos/:id/skip',
    '/api/photos/:id/taken',
    '/api/photos/:id/thumb',
    '/api/photos/:id/turn',
    '/api/photos/:id/undelete',
    '/api/photos/many/delete',
    '/api/photos/many/hide',
    '/api/photos/many/remove',
    '/api/photos/many/restore',
    '/api/photos/many/undelete',
    '/api/photos/receipt/:id',
    '/api/photos/upload/:id',
    '/api/played',
    '/api/review',
    '/api/review/:id/approve',
    '/api/review/:id/back',
    '/api/review/:id/preview',
    '/api/review/:id/skip',
    '/api/review/:id/thumb',
    '/api/review/check',
    '/api/review/skipped',
    '/api/review/skipped/:id',
    '/api/tv-choice',
    '/api/tv/show' // It writes the manifest.
  ])
  for (const [path, route] of controlRoutes) {
    if (path.startsWith('/api/photos') || path.startsWith('/api/albums') || path === '/api/tv-choice' || path.startsWith('/api/review')) {
      assert.equal(route.photoState, true, path)
    }
  }
  assert.equal(controlRoutes.get('/api/albums/:id/photos').body.size, 401_024)
  assert.equal(controlRoutes.get('/api/tv-choice').body.size, 4096)
  for (const overrides of [
    { photoState: false },
    { photoState: 1 },
    { public: true, needs: undefined, method: 'GET', photoState: true }
  ]) {
    const routes = new Map([['/broken', syntheticRoute(overrides)]])
    assert.throws(() => controlHTTP({ routes }), { message: 'invalid-route' })
  }
})

test('photoStore creates album tables on both a fresh database and a pre-albums database holding photos', async t => {
  const fresh = photoConfiguration()
  const freshControl = await startControl(fresh)
  t.after(() => freshControl.close())
  const freshInvite = await adminCommand(freshControl.socket, ['first-owner'])
  const freshClient = client(freshControl)
  const freshCookie = (await freshClient.post('/api/join-cookie', {})).cookie
  const freshJoin = await freshClient.post('/api/join', {
    secret: new URL(freshInvite.data.link).hash.slice(1), name: 'Fresh owner'
  }, freshCookie)
  await adminCommand(freshControl.socket, ['confirm', freshJoin.data.code])
  const freshAlbums = await freshClient.http('/api/albums', { cookie: freshCookie })
  assert.equal(freshAlbums.status, 200)
  assert.deepEqual(freshAlbums.data, { choice: { mode: 'all', version: 1 }, albums: [] })

  // Existing database from main that already holds shown and hidden photos without album tables.
  const legacy = photoConfiguration()
  const owner = photoActor()
  const [p1, p2, hidden] = await seedPhotos(legacy, { count: 2, hidden: 1, owner })
  const db = new DatabaseSync(join(legacy.state, 'control.sqlite'))
  try {
    db.exec('DROP VIEW IF EXISTS tv_photos; DROP TABLE IF EXISTS album_photos; DROP TABLE IF EXISTS albums; DROP TABLE IF EXISTS tv_choice;')
  } finally { db.close() }

  const upgraded = await startControl(legacy)
  t.after(() => upgraded.close())
  assert.deepEqual(published(legacy).photos, [p2.id, p1.id])
  const f = client(upgraded)
  const before = await f.http('/api/albums', { cookie: owner.browser })
  assert.deepEqual(before.data, { choice: { mode: 'all', version: 1 }, albums: [] })

  const created = await f.post('/api/albums/create', { name: 'Legacy Album' }, owner.browser)
  assert.equal(created.status, 200)
  const albumId = created.data.albums[0].id
  const added = await f.post(`/api/albums/${albumId}/photos`, { add: [p1.id, hidden.id], remove: [] }, owner.browser)
  assert.equal(added.status, 200)
  assert.equal(added.data.ignored, 0)
  const chosen = await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumId] }, owner.browser)
  assert.equal(chosen.status, 200)
  assert.deepEqual(published(legacy).photos, [p1.id])
})

test('album routes, owner GET /api/photos enrichment, exactly what a member sees of albums and no-published-folder 503', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const member = photoActor()
  const [p1, p2, hidden, waiting, skipped] = await seedPhotos(config, {
    count: 2, hidden: 1, waiting: 1, skipped: 1, owner, member
  })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const secretName = 'PrivateAlbumSentinel'

  // Create, rename, add photos, choose, verify replies and 409 current payloads.
  const created = await f.post('/api/albums/create', { name: secretName }, owner.browser)
  assert.equal(created.status, 200)
  assert.equal(created.data.albums.length, 1)
  const albumA = created.data.albums[0]
  assert.equal(albumA.name, secretName)
  assert.equal(albumA.version, 1)
  assert.equal(albumA.onTv, false)
  assert.equal(albumA.photos, 0)
  assert.equal(albumA.leaves, 0)

  const renamed = await f.post(`/api/albums/${albumA.id}/rename`, { version: 1, name: secretName + ' Two' }, owner.browser)
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.albums[0].version, 2)

  // Stale rename and duplicate create return 409 with current list.
  const staleRename = await f.post(`/api/albums/${albumA.id}/rename`, { version: 1, name: 'Other' }, owner.browser)
  assert.equal(staleRename.status, 409)
  assert.deepEqual(staleRename.data, { error: 'album-changed', current: renamed.data })
  const dupCreate = await f.post('/api/albums/create', { name: '  ' + secretName.toLowerCase() + ' two  ' }, owner.browser)
  assert.equal(dupCreate.status, 409)
  assert.deepEqual(dupCreate.data, { error: 'album-name-taken', current: renamed.data })

  // Add shown + hidden + waiting + skipped + unknown; waiting/skipped/unknown are ignored.
  const assigned = await f.post(`/api/albums/${albumA.id}/photos`, {
    add: [p1.id, hidden.id, waiting.id, skipped.id, syntheticPhotoId(999)], remove: []
  }, owner.browser)
  assert.equal(assigned.status, 200)
  assert.equal(assigned.data.ignored, 3)
  assert.equal(assigned.data.albums[0].photos, 2)

  const chosen = await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumA.id] }, owner.browser)
  assert.equal(chosen.status, 200)
  assert.deepEqual(chosen.data.choice, { mode: 'albums', version: 2 })
  assert.equal(chosen.data.albums[0].onTv, true)
  assert.equal(chosen.data.albums[0].leaves, 1)
  assert.deepEqual(published(config).photos, [p1.id])

  // Stale choice returns 409 with current list.
  const staleChoice = await f.post('/api/tv-choice', { version: 1, mode: 'all', albums: [] }, owner.browser)
  assert.equal(staleChoice.status, 409)
  assert.deepEqual(staleChoice.data, { error: 'choice-changed', current: chosen.data })

  // Owner GET /api/photos carries choice, albums, and per-photo albums + plays on shown and hidden only.
  const ownerPhotos = await f.http('/api/photos', { cookie: owner.browser })
  assert.equal(ownerPhotos.status, 200)
  assert.deepEqual(ownerPhotos.data.choice, chosen.data.choice)
  assert.deepEqual(ownerPhotos.data.albums, chosen.data.albums)
  const ownerP1 = ownerPhotos.data.shown.find(p => p.id === p1.id)
  const ownerP2 = ownerPhotos.data.shown.find(p => p.id === p2.id)
  const ownerHidden = ownerPhotos.data.hidden.find(p => p.id === hidden.id)
  assert.deepEqual(ownerP1.albums, [albumA.id])
  assert.equal(ownerP1.plays, true)
  assert.equal(ownerP1.inRotation, true)
  assert.deepEqual(ownerP2.albums, [])
  assert.equal(ownerP2.plays, false)
  assert.equal(ownerP2.inRotation, false)
  assert.deepEqual(ownerHidden.albums, [albumA.id])
  assert.equal(ownerHidden.plays, false)
  assert.equal('albums' in ownerPhotos.data.waiting[0], false)
  assert.equal('plays' in ownerPhotos.data.waiting[0], false)
  assert.equal('albums' in ownerPhotos.data.skipped[0], false)
  assert.equal('plays' in ownerPhotos.data.skipped[0], false)

  // Somebody who can't edit photos sees the album with the photo they can see, and hears nothing of the hidden one.
  const memberPhotos = await f.http('/api/photos', { cookie: member.browser })
  assert.equal(memberPhotos.status, 200)
  const expectedMember = {
    shown: [
      { id: p2.id, state: 'shown', version: 1, added: p2.added, inRotation: false, onTV: false, albums: [] },
      { id: p1.id, state: 'shown', version: 1, added: p1.added, inRotation: true, onTV: false, albums: [albumA.id] }
    ],
    albums: [{ id: albumA.id, name: secretName + ' Two', photos: 1, onTv: true }]
  }
  assert.equal(memberPhotos.text, JSON.stringify(expectedMember))
  assert.equal(memberPhotos.text.includes(hidden.id), false)
  for (const path of ['/albums', '/albums.js', '/api/settings', '/api/session']) {
    const res = await f.http(path, { cookie: member.browser })
    assert.equal(res.status, 200, path)
    assert.equal(res.text.includes(secretName), false, path)
  }

  // Member is refused with 403 on every album and choice route, with no album names in replies.
  for (const [method, path, body] of [
    ['GET', '/api/albums', undefined],
    ['POST', '/api/albums/create', { name: 'Member album' }],
    ['POST', `/api/albums/${albumA.id}/rename`, { version: 2, name: 'Hijack' }],
    ['POST', `/api/albums/${albumA.id}/remove`, { version: 2 }],
    ['POST', `/api/albums/${albumA.id}/photos`, { add: [p2.id], remove: [] }],
    ['POST', '/api/tv-choice', { version: 2, mode: 'all', albums: [] }]
  ]) {
    const reply = await f.http(path, { method, cookie: member.browser, body })
    assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }], `${method} ${path}`)
    assert.equal(reply.text.includes(secretName), false)
  }

  // Cross-site writes and bad/missing Origin are refused on every album and choice write.
  for (const [path, body] of [
    ['/api/albums/create', { name: 'Cross site' }],
    [`/api/albums/${albumA.id}/rename`, { version: 2, name: 'Cross site' }],
    [`/api/albums/${albumA.id}/remove`, { version: 2 }],
    [`/api/albums/${albumA.id}/photos`, { add: [p2.id], remove: [] }],
    ['/api/tv-choice', { version: 2, mode: 'all', albums: [] }]
  ]) {
    assert.equal((await f.post(path, body, owner.browser, { Origin: 'https://evil.invalid' })).status, 403)
    assert.equal((await f.post(path, body, owner.browser, { Origin: undefined })).status, 403)
    assert.equal((await f.post(path, body, owner.browser, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  }

  // Body size limits: enough for a whole library on /api/albums/:id/photos, 4 KB on /api/tv-choice.
  const ids200 = Array.from({ length: 200 }, (_, i) => syntheticPhotoId(500 + i))
  assert.equal((await f.post(`/api/albums/${albumA.id}/photos`, { add: ids200, remove: [] }, owner.browser)).status, 200)
  const tooLong = f.open(`/api/albums/${albumA.id}/photos`, { method: 'POST', cookie: owner.browser,
    headers: { 'Content-Length': 401_025, Expect: '100-continue' } })
  tooLong.req.once('continue', () => tooLong.req.destroy(Error('oversized body was accepted')))
  tooLong.req.flushHeaders()
  assert.equal((await tooLong.result).status, 413)
  assert.equal((await f.post('/api/tv-choice', 'x'.repeat(4097), owner.browser)).status, 413)

  // Removing an album never deletes its photos.
  await f.post('/api/tv-choice', { version: 2, mode: 'all', albums: [] }, owner.browser)
  const removed = await f.post(`/api/albums/${albumA.id}/remove`, { version: 2 }, owner.browser)
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.data.albums, [])
  assert.deepEqual(published(config).photos, [p2.id, p1.id])
  const afterRemove = await f.http('/api/photos', { cookie: owner.browser })
  assert.equal(afterRemove.data.shown.length, 2)
  assert.equal(afterRemove.data.hidden.length, 1)

  // In-flight member /api/photos and removed owner /api/photos + /api/albums on the real server with beforeReply.
  const liveConfig = photoConfiguration()
  const [dp1, dp2] = await seedPhotos(liveConfig, { count: 2, owner, member })
  let hold
  const liveControl = await startControl(liveConfig, {
    async beforeReply(path) {
      if (hold && hold.paths.has(path)) {
        hold.arrived.emit(path)
        await hold.release.promise
      }
    }
  })
  t.after(() => liveControl.close())
  function pauseReply(paths) {
    hold = { paths: new Set(paths), arrived: new EventEmitter(), release: Promise.withResolvers() }
    const arrived = Promise.all(paths.map(path => once(hold.arrived, path)))
    return { arrived, release: () => { hold.release.resolve(); hold = null } }
  }
  const lf = client(liveControl)
  // Invite and approve a second owner so one owner can remove the other while requests are in flight.
  const ownerInvite = await lf.post('/api/invites', { role: 'owner' }, owner.browser)
  const owner2Cookie = (await lf.post('/api/join-cookie', {})).cookie
  const owner2Join = await lf.post('/api/join', { secret: ownerInvite.data.secret, name: 'Second owner' }, owner2Cookie)
  const owner2Waiting = (await lf.http('/api/devices', { cookie: owner.browser })).data.waiting
    .find(item => item.code === owner2Join.data.code)
  const owner2Id = (await lf.post('/api/joins/confirm', {
    id: owner2Waiting.id, code: owner2Waiting.code, name: owner2Waiting.name
  }, owner.browser)).data.id

  // Member's in-flight GET /api/photos reflects an album choice made before reply.
  const memberPaused = pauseReply(['/api/photos'])
  const memberInFlight = lf.http('/api/photos', { cookie: member.browser })
  await memberPaused.arrived
  const da = (await lf.post('/api/albums/create', { name: secretName }, owner.browser)).data.albums[0]
  await lf.post(`/api/albums/${da.id}/photos`, { add: [dp1.id], remove: [] }, owner.browser)
  await lf.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [da.id] }, owner.browser)
  memberPaused.release()
  const memberReply = await memberInFlight
  assert.equal(memberReply.status, 200)
  assert.equal(memberReply.text, JSON.stringify({
    shown: [
      { id: dp2.id, state: 'shown', version: 1, added: dp2.added, inRotation: false, onTV: false, albums: [] },
      { id: dp1.id, state: 'shown', version: 1, added: dp1.added, inRotation: true, onTV: false, albums: [da.id] }
    ],
    albums: [{ id: da.id, name: secretName, photos: 1, onTv: true }]
  }))

  // An owner removed before reply is refused on both /api/photos and /api/albums and receives no album data.
  const ownerPaused = pauseReply(['/api/photos', '/api/albums'])
  const removedOwnerPhotos = lf.http('/api/photos', { cookie: owner2Cookie })
  const removedOwnerAlbums = lf.http('/api/albums', { cookie: owner2Cookie })
  await ownerPaused.arrived
  assert.equal((await lf.post('/api/devices/remove', { id: owner2Id }, owner.browser)).status, 200)
  ownerPaused.release()
  for (const reply of await Promise.all([removedOwnerPhotos, removedOwnerAlbums])) {
    assert.deepEqual([reply.status, reply.data], [403, { error: 'access-denied' }])
    assert.equal(reply.text.includes(secretName), false)
  }

  // Without publishedDir, album reads and writes refuse with 503 photos-unavailable.
  const noPub = await fixture(t)
  const noPubOwner = await noPub.firstOwner()
  for (const [method, path, body] of [
    ['GET', '/api/albums', undefined],
    ['POST', '/api/albums/create', { name: 'Unavailable' }],
    ['POST', `/api/albums/${albumA.id}/rename`, { version: 1, name: 'Unavailable' }],
    ['POST', `/api/albums/${albumA.id}/remove`, { version: 1 }],
    ['POST', `/api/albums/${albumA.id}/photos`, { add: [], remove: [] }],
    ['POST', '/api/tv-choice', { version: 1, mode: 'all', albums: [] }]
  ]) {
    const reply = await noPub.http(path, { method, cookie: noPubOwner.browser, body })
    assert.deepEqual([reply.status, reply.data], [503, { error: 'photos-unavailable' }], `${method} ${path}`)
  }
})

test('nothing-to-show is refused then confirmed across choice, photos and remove, with choice changing in between', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [p1, hidden] = await seedPhotos(config, { count: 1, hidden: 1, owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const a1 = (await f.post('/api/albums/create', { name: 'Active' }, owner.browser)).data.albums[0]
  const aEmpty = (await f.post('/api/albums/create', { name: 'Hidden Only' }, owner.browser)).data.albums.find(a => a.name === 'Hidden Only')
  await f.post(`/api/albums/${a1.id}/photos`, { add: [p1.id], remove: [] }, owner.browser)
  await f.post(`/api/albums/${aEmpty.id}/photos`, { add: [hidden.id], remove: [] }, owner.browser)

  // 1. POST /api/tv-choice refused with nothing-to-show, choice changes in between, stale allowEmpty refused, fresh succeeds.
  const refusedChoice = await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [aEmpty.id] }, owner.browser)
  assert.equal(refusedChoice.status, 409)
  assert.equal(refusedChoice.data.error, 'nothing-to-show')
  assert.equal(refusedChoice.data.current.choice.version, 1)
  assert.deepEqual(published(config).photos, [p1.id])

  // Choice changes in between (version 1 -> 2).
  assert.equal((await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [a1.id] }, owner.browser)).status, 200)
  const staleConfirm = await f.post('/api/tv-choice', {
    version: 1, mode: 'albums', albums: [aEmpty.id], allowEmpty: true
  }, owner.browser)
  assert.equal(staleConfirm.status, 409)
  assert.equal(staleConfirm.data.error, 'choice-changed')
  assert.equal(staleConfirm.data.current.choice.version, 2)
  assert.deepEqual(published(config).photos, [p1.id])

  const confirmedChoice = await f.post('/api/tv-choice', {
    version: 2, mode: 'albums', albums: [aEmpty.id], allowEmpty: true
  }, owner.browser)
  assert.equal(confirmedChoice.status, 200)
  assert.equal(confirmedChoice.data.choice.version, 3)
  assert.deepEqual(published(config).photos, [])

  // Restore playing photo in a1 (choice version -> 4).
  assert.equal((await f.post('/api/tv-choice', { version: 3, mode: 'albums', albums: [a1.id] }, owner.browser)).status, 200)
  assert.deepEqual(published(config).photos, [p1.id])

  // 2. POST /api/albums/:id/photos removing last playing photo refused, choice changes, stale refused, fresh succeeds.
  const refusedDrop = await f.post(`/api/albums/${a1.id}/photos`, { add: [], remove: [p1.id] }, owner.browser)
  assert.equal(refusedDrop.status, 409)
  assert.equal(refusedDrop.data.error, 'nothing-to-show')
  assert.deepEqual(published(config).photos, [p1.id])

  assert.equal((await f.post('/api/tv-choice', { version: 4, mode: 'albums', albums: [a1.id] }, owner.browser)).status, 200)
  const staleDrop = await f.post(`/api/albums/${a1.id}/photos`, {
    add: [], remove: [p1.id], allowEmpty: true, choiceVersion: 4
  }, owner.browser)
  assert.equal(staleDrop.status, 409)
  assert.equal(staleDrop.data.error, 'choice-changed')
  assert.deepEqual(published(config).photos, [p1.id])

  const confirmedDrop = await f.post(`/api/albums/${a1.id}/photos`, {
    add: [], remove: [p1.id], allowEmpty: true, choiceVersion: 5
  }, owner.browser)
  assert.equal(confirmedDrop.status, 200)
  assert.deepEqual(published(config).photos, [])

  // Re-add p1 to a1 so it plays again.
  assert.equal((await f.post(`/api/albums/${a1.id}/photos`, { add: [p1.id], remove: [] }, owner.browser)).status, 200)
  assert.deepEqual(published(config).photos, [p1.id])

  // 3. POST /api/albums/:id/remove refused, choice changes, stale refused, fresh succeeds without deleting photos.
  const refusedRemove = await f.post(`/api/albums/${a1.id}/remove`, { version: 1 }, owner.browser)
  assert.equal(refusedRemove.status, 409)
  assert.equal(refusedRemove.data.error, 'nothing-to-show')
  assert.deepEqual(published(config).photos, [p1.id])

  assert.equal((await f.post('/api/tv-choice', { version: 5, mode: 'albums', albums: [a1.id] }, owner.browser)).status, 200)
  const staleRemove = await f.post(`/api/albums/${a1.id}/remove`, {
    version: 1, allowEmpty: true, choiceVersion: 5
  }, owner.browser)
  assert.equal(staleRemove.status, 409)
  assert.equal(staleRemove.data.error, 'choice-changed')
  assert.deepEqual(published(config).photos, [p1.id])

  const confirmedRemove = await f.post(`/api/albums/${a1.id}/remove`, {
    version: 1, allowEmpty: true, choiceVersion: 6
  }, owner.browser)
  assert.equal(confirmedRemove.status, 200)
  assert.equal(confirmedRemove.data.choice.mode, 'albums')
  assert.equal(confirmedRemove.data.choice.version, 7)
  assert.deepEqual(published(config).photos, [])
  assert.equal((await f.http('/api/photos', { cookie: owner.browser })).data.shown.length, 1)
})

test('151 photos in one chosen album applies the 150 cap, daily Guam rotation and photoStatus inside the album', async t => {
  let time = Date.parse('2026-01-03T13:59:59Z')
  const now = () => time
  const config = photoConfiguration()
  const owner = photoActor()
  const rows = await seedPhotos(config, { count: 155, hidden: 1, waiting: 1, skipped: 1, owner, now })
  const shownRows = rows.slice(0, 155)
  const inAlbum = shownRows.slice(0, 151)
  const outside = shownRows.slice(151)
  const [hidden, waiting, skipped] = rows.slice(155)

  const control = await startControl(config, { now, maxPhotos: 150 })
  t.after(() => control.close())
  const f = client(control)
  const big = (await f.post('/api/albums/create', { name: 'Big Album' }, owner.browser)).data.albums[0]
  assert.equal((await f.post(`/api/albums/${big.id}/photos`, { add: inAlbum.map(r => r.id), remove: [] }, owner.browser)).status, 200)
  assert.equal((await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [big.id] }, owner.browser)).status, 200)

  const newestInAlbum = inAlbum.slice().reverse()
  const expected = day => [
    ...newestInAlbum.slice(0, 50).map(r => r.id),
    ...newestInAlbum.slice(50).map(r => ({
      id: r.id, hash: createHash('sha256').update(day + r.id).digest('hex')
    })).sort((a, b) => a.hash.localeCompare(b.hash)).slice(0, 100).map(r => r.id)
  ]
  const day1 = published(config)
  assert.deepEqual(day1.photos, expected('2026-01-03'))
  assert.equal(day1.photos.length, 150)
  for (const out of outside) assert.equal(day1.photos.includes(out.id), false)

  const list = (await f.http('/api/photos', { cookie: owner.browser })).data
  assert.equal(list.shown.filter(p => p.plays).length, 151)
  assert.equal(list.shown.filter(p => p.inRotation).length, 150)
  assert.equal(list.shown.filter(p => p.plays && !p.inRotation).length, 1)
  for (const out of outside) {
    const entry = list.shown.find(p => p.id === out.id)
    assert.equal(entry.plays, false)
    assert.equal(entry.inRotation, false)
  }

  // Guam midnight rollover rotates within the 151-photo album and never pulls outside photos in.
  time += 1_000
  for (let i = 0; i < 30 && published(config).setId === day1.setId; i++) await delay(50)
  const day2 = published(config)
  assert.deepEqual(day2.photos, expected('2026-01-04'))
  for (const out of outside) assert.equal(day2.photos.includes(out.id), false)
  await control.close()

  // Direct check of photoStatus(id) and playable() against the committed database and manifest.
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    db.exec('PRAGMA foreign_keys = ON')
    const store = photoStore(db, config, now, () => {})
    const playableIds = store.playable()
    assert.equal(playableIds.length, 151)
    assert.equal(playableIds.includes(outside[0].id), false)

    const inRotId = day2.photos[0]
    const outOfRotId = inAlbum.find(r => !day2.photos.includes(r.id)).id
    assert.deepEqual(store.photoStatus(inRotId), {
      id: inRotId, state: 'shown', version: 1, plays: true, inRotation: true
    })
    assert.deepEqual(store.photoStatus(outOfRotId), {
      id: outOfRotId, state: 'shown', version: 1, plays: true, inRotation: false
    })
    assert.deepEqual(store.photoStatus(outside[0].id), {
      id: outside[0].id, state: 'shown', version: 1, plays: false, inRotation: false
    })
    assert.deepEqual(store.photoStatus(hidden.id), {
      id: hidden.id, state: 'hidden', version: 1, plays: false, inRotation: false
    })
    assert.deepEqual(store.photoStatus(waiting.id), {
      id: waiting.id, state: 'waiting', version: 1, plays: false, inRotation: false
    })
    assert.deepEqual(store.photoStatus(skipped.id), {
      id: skipped.id, state: 'skipped', version: 1, plays: false, inRotation: false
    })
    assert.equal(store.photoStatus(syntheticPhotoId(0)), null)
    assert.equal(store.photoStatus('not-a-photo-id'), null)

    // Missing file makes playable() drop it and photoStatus report plays: false, inRotation: false.
    rmSync(join(config.state, 'photos', inRotId + '.jpg'))
    assert.equal(store.playable().includes(inRotId), false)
    assert.deepEqual(store.photoStatus(inRotId), {
      id: inRotId, state: 'shown', version: 1, plays: false, inRotation: false
    })
  } finally { db.close() }
})

test('restoring, uploading and approving stay off the TV when the photo is not in a chosen album', async t => {
  const f = await uploadFixture(t)
  // Upload initial playing photo, a photo to hide in an unchosen album, and a member upload waiting for approval.
  const pChosen = (await send(f, f.owner, Buffer.of(1))).data.photo
  const pToHide = (await send(f, f.owner, Buffer.of(2))).data.photo
  assert.equal((await send(f, f.member, Buffer.of(3))).status, 200)
  const pWaiting = (await listPhotos(f, f.owner)).waiting[0]

  const chosenAlbum = (await f.post('/api/albums/create', { name: 'Shown Album' }, f.owner.browser)).data.albums[0]
  const otherAlbum = (await f.post('/api/albums/create', { name: 'Other Album' }, f.owner.browser)).data.albums.find(a => a.name === 'Other Album')
  assert.equal((await f.post(`/api/albums/${chosenAlbum.id}/photos`, { add: [pChosen.id], remove: [] }, f.owner.browser)).status, 200)
  assert.equal((await f.post(`/api/albums/${otherAlbum.id}/photos`, { add: [pToHide.id], remove: [] }, f.owner.browser)).status, 200)
  const hidden = (await change(f, f.owner, pToHide, 'hide')).data
  assert.equal((await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [chosenAlbum.id] }, f.owner.browser)).status, 200)
  assert.deepEqual(published(f.configs).photos, [pChosen.id])

  // 1. Restoring a hidden photo that belongs only to an unchosen album stays off the TV.
  const restored = await change(f, f.owner, hidden, 'restore')
  assert.equal(restored.status, 200)
  assert.deepEqual(published(f.configs).photos, [pChosen.id])

  // 2. Owner upload becomes shown but stays off the TV until added to a chosen album.
  const uploaded = await send(f, f.owner, Buffer.of(4))
  assert.equal(uploaded.status, 200)
  assert.equal(uploaded.data.photo.state, 'shown')
  assert.deepEqual(published(f.configs).photos, [pChosen.id])

  // 3. Approving a member's waiting photo (show) becomes shown but stays off the TV.
  const approved = await change(f, f.owner, pWaiting, 'show')
  assert.equal(approved.status, 200)
  assert.equal(approved.data.state, 'shown')
  assert.deepEqual(published(f.configs).photos, [pChosen.id])

  const ownerList = await listPhotos(f, f.owner)
  for (const id of [pToHide.id, uploaded.data.photo.id, pWaiting.id]) {
    const entry = ownerList.shown.find(p => p.id === id)
    assert.equal(entry.plays, false)
    assert.equal(entry.inRotation, false)
  }

  // 4. Adding a photo via addPhoto as 'shown' (the Immich approval path) also stays off the TV.
  await f.control.close()
  const db = new DatabaseSync(join(f.configs.state, 'control.sqlite'))
  let immichId
  try {
    db.exec('PRAGMA foreign_keys = ON')
    const store = photoStore(db, f.configs, Date.now, () => {})
    const photo = cleanJpeg(88)
    const thumbnail = cleanJpeg(89)
    db.exec('BEGIN IMMEDIATE')
    store.begin()
    const added = store.addPhoto({
      state: 'shown', source: 'immich', actor: f.owner.id,
      digests: [createHash('sha256').update(Buffer.from('immich-src')).digest('hex'),
        createHash('sha256').update(photo).digest('hex')],
      photo, thumbnail
    })
    immichId = added.id
    store.beforeCommit()
    db.exec('COMMIT')
    store.committed()
    assert.deepEqual(published(f.configs).photos, [pChosen.id])
    assert.deepEqual(store.photoStatus(immichId), {
      id: immichId, state: 'shown', version: 1, plays: false, inRotation: false
    })
  } finally { db.close() }

  // 5. Adding those shown photos to the chosen album publishes them to the TV.
  const restarted = await startControl(f.configs)
  t.after(() => restarted.close())
  const rf = client(restarted)
  assert.equal((await rf.post(`/api/albums/${chosenAlbum.id}/photos`, {
    add: [pToHide.id, uploaded.data.photo.id, pWaiting.id, immichId], remove: []
  }, f.owner.browser)).status, 200)
  assert.deepEqual(new Set(published(f.configs).photos), new Set([
    pChosen.id, pToHide.id, uploaded.data.photo.id, pWaiting.id, immichId
  ]))
})

test('choosing albums, restarting, and the same photos still playing', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [p1, p2, p3] = await seedPhotos(config, { count: 3, owner })
  const first = await startControl(config)
  const f1 = client(first)
  const a1 = (await f1.post('/api/albums/create', { name: 'Keep On TV' }, owner.browser)).data.albums[0]
  const a2 = (await f1.post('/api/albums/create', { name: 'Off TV' }, owner.browser)).data.albums.find(a => a.name === 'Off TV')
  await f1.post(`/api/albums/${a1.id}/photos`, { add: [p1.id, p3.id], remove: [] }, owner.browser)
  await f1.post(`/api/albums/${a2.id}/photos`, { add: [p2.id], remove: [] }, owner.browser)
  await f1.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [a1.id] }, owner.browser)
  const before = published(config)
  assert.deepEqual(before.photos, [p3.id, p1.id])
  await first.close()

  const restarted = await startControl(config)
  t.after(() => restarted.close())
  const f2 = client(restarted)
  assert.deepEqual(published(config).photos, [p3.id, p1.id])
  assert.equal(published(config).setId, before.setId)
  const albumsReply = await f2.http('/api/albums', { cookie: owner.browser })
  assert.deepEqual(albumsReply.data.choice, { mode: 'albums', version: 2 })
  assert.equal(albumsReply.data.albums.find(a => a.id === a1.id).onTv, true)
  assert.equal(albumsReply.data.albums.find(a => a.id === a2.id).onTv, false)
  const photosReply = await f2.http('/api/photos', { cookie: owner.browser })
  assert.equal(photosReply.data.shown.find(p => p.id === p1.id).plays, true)
  assert.equal(photosReply.data.shown.find(p => p.id === p2.id).plays, false)
  assert.equal(photosReply.data.shown.find(p => p.id === p3.id).plays, true)
})

test('hide, album change and message in the same second preserve every change in the manifest', async t => {
  const fixed = Date.parse('2026-12-23T04:00:00.000Z')
  const now = () => fixed
  const config = photoConfiguration()
  const owner = photoActor()
  const [p1, p2, p3, p4] = await seedPhotos(config, { count: 4, owner, now })
  let step2Manifest = null
  const control = await startControl(config, {
    now,
    photoCheckpoint(step) {
      if (step === 2) step2Manifest = published(config)
    }
  })
  t.after(() => control.close())
  const f = client(control)

  assert.equal((await f.post('/api/settings/speed', { seconds: 15, version: 1 }, owner.browser)).status, 200)
  assert.equal((await f.post('/api/settings/message', { text: 'Initial note', expiry: '4h', version: 1 }, owner.browser)).status, 200)
  const a1 = (await f.post('/api/albums/create', { name: 'Album One' }, owner.browser)).data.albums[0]
  const a2 = (await f.post('/api/albums/create', { name: 'Album Two' }, owner.browser)).data.albums.find(a => a.name === 'Album Two')
  await f.post(`/api/albums/${a1.id}/photos`, { add: [p1.id], remove: [] }, owner.browser)
  await f.post(`/api/albums/${a2.id}/photos`, { add: [p2.id, p3.id], remove: [] }, owner.browser)
  await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [a1.id, a2.id] }, owner.browser)

  // Dropping a1 in the same millisecond preserves speed and message even at pre-commit step 2.
  step2Manifest = null
  const dropped = await f.post('/api/tv-choice', { version: 2, mode: 'albums', albums: [a2.id] }, owner.browser)
  assert.equal(dropped.status, 200)
  assert.ok(step2Manifest, 'dropping an album runs pre-commit removal publish')
  assert.equal(step2Manifest.photos.includes(p1.id), false)
  assert.equal(step2Manifest.seconds, 15)
  assert.equal(step2Manifest.message?.text, 'Initial note')

  const beforeConcurrent = published(config)
  // Hide p2, add p4 to chosen album a2, and replace message concurrently in the exact same millisecond.
  const [hideReply, albumReply, msgReply] = await Promise.all([
    change(f, owner, p2, 'hide'),
    f.post(`/api/albums/${a2.id}/photos`, { add: [p4.id], remove: [] }, owner.browser),
    f.post('/api/settings/message', { text: 'Updated same second', expiry: '4h', version: 2 }, owner.browser)
  ])
  assert.equal(hideReply.status, 200)
  assert.equal(albumReply.status, 200)
  assert.equal(msgReply.status, 200)
  const final = published(config)
  assert.deepEqual(final.photos, [p4.id, p3.id])
  assert.equal(final.seconds, 15)
  assert.equal(final.message?.text, 'Updated same second')
  assert.ok(final.revision > beforeConcurrent.revision)
})

test('album and choice routes refuse during reconcile, failed publish recovers cleanly, and hide still clears while stuck', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [p1, p2, p3] = await seedPhotos(config, { count: 3, owner })
  let failStep
  const control = await startControl(config, {
    photoCheckpoint(step) {
      if (step === failStep) {
        failStep = undefined
        throw Error('test pre-rename failure')
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)

  const a1 = (await f.post('/api/albums/create', { name: 'Alpha' }, owner.browser)).data.albums[0]
  const a2 = (await f.post('/api/albums/create', { name: 'Beta' }, owner.browser)).data.albums.find(a => a.name === 'Beta')
  await f.post(`/api/albums/${a1.id}/photos`, { add: [p1.id, p2.id], remove: [] }, owner.browser)
  await f.post(`/api/albums/${a2.id}/photos`, { add: [p3.id], remove: [] }, owner.browser)
  await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [a1.id] }, owner.browser)
  assert.deepEqual(published(config).photos, [p2.id, p1.id])

  // 1. Failure before rename rolls back cleanly; next good change succeeds.
  failStep = 1
  const rolledBack = await f.post('/api/tv-choice', { version: 2, mode: 'albums', albums: [a2.id] }, owner.browser)
  assert.deepEqual([rolledBack.status, rolledBack.data], [503, { error: 'photo-change-failed' }])
  assert.deepEqual(published(config).photos, [p2.id, p1.id])
  assert.equal((await f.http('/api/albums', { cookie: owner.browser })).data.choice.version, 2)

  // 2. Post-commit failure puts server into reconcile: all album/choice routes refuse, hide still leaves the TV immediately.
  const stuck = Promise.withResolvers()
  let failCleanup = true
  overrideFileOperation(t, 'readdirSync', original => (path, ...rest) => {
    if (failCleanup && path === config.publishedDir) {
      stuck.resolve()
      throw Object.assign(Error('test album publish failure'), { code: 'EIO' })
    }
    return original(path, ...rest)
  })

  const pendingAlbumChange = f.post(`/api/albums/${a1.id}/photos`, { add: [p3.id], remove: [] }, owner.browser)
  await stuck.promise

  // Every album and choice route refuses with 503 photo-checking while reconciling.
  for (const [method, path, body] of [
    ['GET', '/api/albums', undefined],
    ['POST', '/api/albums/create', { name: 'Blocked' }],
    ['POST', `/api/albums/${a1.id}/rename`, { version: 1, name: 'Blocked' }],
    ['POST', `/api/albums/${a1.id}/remove`, { version: 1 }],
    ['POST', `/api/albums/${a2.id}/photos`, { add: [p1.id], remove: [] }],
    ['POST', '/api/tv-choice', { version: 2, mode: 'all', albums: [] }],
    ['GET', '/api/photos', undefined]
  ]) {
    const reply = await f.http(path, { method, cookie: owner.browser, body })
    assert.deepEqual([reply.status, reply.data], [503, { error: 'photo-checking' }], `${method} ${path}`)
  }

  // A hide still removes the photo from the manifest right away while the update is stuck.
  const hideWhileStuck = change(f, owner, p1, 'hide')
  for (let i = 0; i < 40 && published(config).photos.includes(p1.id); i++) await delay(25)
  assert.equal(published(config).photos.includes(p1.id), false)
  assert.deepEqual(published(config).photos, [p3.id, p2.id])

  // Recover publishing: pending album change and hide both finish, and a subsequent album change succeeds.
  failCleanup = false
  assert.equal((await pendingAlbumChange).status, 200)
  assert.equal((await hideWhileStuck).status, 200)
  assert.deepEqual(published(config).photos, [p3.id, p2.id])

  const goodAfter = await f.post('/api/tv-choice', { version: 2, mode: 'albums', albums: [a2.id] }, owner.browser)
  assert.equal(goodAfter.status, 200)
  assert.deepEqual(published(config).photos, [p3.id])
})

test('switching albums when copying a new photo fails removes the old album while stuck and recovers with only the new album', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [pA1, pA2, pB1, pB2] = await seedPhotos(config, { count: 4, owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const albumA = (await f.post('/api/albums/create', { name: 'Album A' }, owner.browser)).data.albums[0]
  const albumB = (await f.post('/api/albums/create', { name: 'Album B' }, owner.browser)).data.albums.find(a => a.name === 'Album B')
  await f.post(`/api/albums/${albumA.id}/photos`, { add: [pA1.id, pA2.id], remove: [] }, owner.browser)
  await f.post(`/api/albums/${albumB.id}/photos`, { add: [pB1.id, pB2.id], remove: [] }, owner.browser)
  await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumA.id] }, owner.browser)
  assert.deepEqual(published(config).photos, [pA2.id, pA1.id])

  const stuck = Promise.withResolvers()
  const targetB2 = join(config.publishedDir, 'photos', pB2.id + '.jpg')
  let failCopy = true
  overrideFileOperation(t, 'renameSync', original => (from, to) => {
    if (failCopy && to === targetB2) {
      stuck.resolve()
      throw Object.assign(Error('test copy failure'), { code: 'EIO' })
    }
    return original(from, to)
  })

  const switching = f.post('/api/tv-choice', { version: 2, mode: 'albums', albums: [albumB.id] }, owner.browser)
  await stuck.promise

  // Album A's photos are already off the TV while the post-commit copy is stuck in reconcile.
  assert.deepEqual(published(config).photos, [])
  const blocked = await f.http('/api/albums', { cookie: owner.browser })
  assert.deepEqual([blocked.status, blocked.data], [503, { error: 'photo-checking' }])

  // Let the in-process reconcile retry succeed without restarting.
  failCopy = false
  const switched = await switching
  assert.equal(switched.status, 200)
  assert.deepEqual(published(config).photos, [pB2.id, pB1.id])
  assert.deepEqual(readdirSync(join(config.publishedDir, 'photos')).sort(),
    [pB1.id + '.jpg', pB2.id + '.jpg'].sort())
})

test('owner GET /api/photos checks each photo file once per request', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const [p1, p2, p3, h1] = await seedPhotos(config, { count: 3, hidden: 1, owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const albumA = (await f.post('/api/albums/create', { name: 'Album A' }, owner.browser)).data.albums[0]
  await f.post(`/api/albums/${albumA.id}/photos`, { add: [p1.id, p2.id], remove: [] }, owner.browser)
  await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumA.id] }, owner.browser)
  const assetsDir = join(realpathSync(config.state), 'photos')
  rmSync(join(assetsDir, p2.id + '.jpg'))

  // Warm the asset cache before measuring per-request file checks.
  assert.equal((await f.http('/api/photos', { cookie: owner.browser })).status, 200)

  const counts = new Map()
  let counting = false
  overrideFileOperation(t, 'lstatSync', original => (path, ...rest) => {
    if (counting && typeof path === 'string' && path.startsWith(assetsDir + '/')) {
      const name = path.slice(assetsDir.length + 1)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return original(path, ...rest)
  })

  counting = true
  const reply = await f.http('/api/photos', { cookie: owner.browser })
  counting = false

  assert.equal(reply.status, 200)
  assert.equal(reply.data.albums[0].leaves, 1)
  assert.equal(reply.data.shown.find(p => p.id === p1.id).plays, true)
  assert.equal(reply.data.shown.find(p => p.id === p2.id).plays, false)
  assert.equal(reply.data.shown.find(p => p.id === p2.id).fileMissing, true)
  assert.equal(reply.data.shown.find(p => p.id === p3.id).plays, false)
  assert.equal(reply.data.hidden.find(p => p.id === h1.id).plays, false)

  // Each photo's files are checked once (not re-checked in albums.list or albums.photoStates).
  assert.deepEqual(Object.fromEntries([...counts].sort()), Object.fromEntries([
    [p1.id + '.jpg', 1],
    [p1.id + '.thumb.jpg', 1],
    [p2.id + '.jpg', 1],
    [p3.id + '.jpg', 1],
    [p3.id + '.thumb.jpg', 1],
    [h1.id + '.jpg', 1],
    [h1.id + '.thumb.jpg', 1]
  ].sort()))
})

test('startup warm-up checks remaining shown and hidden photos in batches without delaying publish, lets hide through mid-warmup, and stops cleanly on close', async t => {
  const config = photoConfiguration()
  const owner = photoActor()
  const rows = await seedPhotos(config, { count: 12, hidden: 3, owner })
  const p1 = rows[0]
  const remainingIds = new Set(rows.slice(1).map(r => r.id))

  const setup = await startControl(config)
  const sf = client(setup)
  const albumA = (await sf.post('/api/albums/create', { name: 'Chosen' }, owner.browser)).data.albums[0]
  await sf.post(`/api/albums/${albumA.id}/photos`, { add: [p1.id], remove: [] }, owner.browser)
  await sf.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumA.id] }, owner.browser)
  assert.deepEqual(published(config).photos, [p1.id])
  await setup.close()

  const assetsDir = join(realpathSync(config.state), 'photos')
  const opened = []
  overrideFileOperation(t, 'openSync', original => (path, ...rest) => {
    if (typeof path === 'string' && path.startsWith(assetsDir + '/')) {
      opened.push(path.slice(assetsDir.length + 1))
    }
    return original(path, ...rest)
  })

  // Restart with a chosen album: first publish finishes before warm-up reads any unchosen photo,
  // and a hide sent mid-warmup completes before warm-up finishes.
  let steps = 0
  const midWarmUp = Promise.withResolvers()
  const releaseWarmUp = Promise.withResolvers()
  const finalStepSeen = Promise.withResolvers()
  let warmUpEnded = false
  const control = await startControl(config, {
    async warmUpStep(signal) {
      steps++
      await new Promise(resolve => setImmediate(resolve))
      if (steps === 2) {
        midWarmUp.resolve()
        await releaseWarmUp.promise
        if (!signal?.aborted) warmUpEnded = true
      } else if (steps === 3) {
        finalStepSeen.resolve()
      }
    }
  })
  t.after(() => control.close())

  // First publish did not wait for or read any of the 14 remaining shown/hidden photos.
  assert.deepEqual(published(config).photos, [p1.id])
  assert.equal(opened.some(name => remainingIds.has(name.split('.')[0])), false)

  await midWarmUp.promise
  assert.equal(warmUpEnded, false)
  // Batch 1 checked 10 files (5 photos), leaving 18 files still unchecked.
  const openedDuringFirstBatch = opened.filter(name => remainingIds.has(name.split('.')[0]))
  assert.equal(openedDuringFirstBatch.length, 10)

  // A hide arrives mid-warmup and completes before warm-up resumes.
  const f = client(control)
  const hidden = await change(f, owner, p1, 'hide')
  assert.equal(hidden.status, 200)
  assert.deepEqual(published(config).photos, [])
  assert.equal(warmUpEnded, false)

  // Resume warm-up and wait until all remaining shown and hidden photos are cached.
  releaseWarmUp.resolve()
  await finalStepSeen.promise
  // Give the last synchronous batch one turn to complete after step 3 resolves.
  await new Promise(resolve => setImmediate(resolve))
  const allWarmed = opened.filter(name => remainingIds.has(name.split('.')[0]))
  assert.equal(allWarmed.length, 28)

  // Owner GET /api/photos now hits the cache and opens zero files from disk.
  const beforeList = opened.length
  const list = await f.http('/api/photos', { cookie: owner.browser })
  assert.equal(list.status, 200)
  assert.equal(list.data.shown.length, 11)
  assert.equal(list.data.hidden.length, 4)
  assert.equal(opened.length, beforeList)
  await control.close()

  // Closing mid-warmup stops cleanly without hanging or reading more files afterward.
  let closeSteps = 0
  const pausedForClose = Promise.withResolvers()
  const neverResolves = new Promise(() => {})
  const control2 = await startControl(config, {
    async warmUpStep() {
      closeSteps++
      await new Promise(resolve => setImmediate(resolve))
      if (closeSteps === 2) {
        pausedForClose.resolve()
        await neverResolves
      }
    }
  })
  await pausedForClose.promise
  const openedBeforeClose = opened.length
  await control2.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(opened.length, openedBeforeClose)
})

test('SIGKILL at each publish step when a chosen album is dropped, removed or loses a photo never leaves outside photos after commit',
  { timeout: 60_000 }, async t => {
    const owner = photoActor()
    for (const scenario of ['drop-album', 'remove-album', 'remove-photo']) {
      const baseline = photoConfiguration()
      const [pA, pB, pC] = await seedPhotos(baseline, { count: 3, owner })
      const setup = await startControl(baseline)
      const sf = client(setup)
      const albumA = (await sf.post('/api/albums/create', { name: 'Album A' }, owner.browser)).data.albums[0]
      const albumB = (await sf.post('/api/albums/create', { name: 'Album B' }, owner.browser)).data.albums.find(a => a.name === 'Album B')
      if (scenario === 'remove-photo') {
        await sf.post(`/api/albums/${albumA.id}/photos`, { add: [pA.id, pB.id], remove: [] }, owner.browser)
        await sf.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [albumA.id] }, owner.browser)
      } else {
        await sf.post(`/api/albums/${albumA.id}/photos`, { add: [pA.id], remove: [] }, owner.browser)
        await sf.post(`/api/albums/${albumB.id}/photos`, { add: [pB.id], remove: [] }, owner.browser)
        await sf.post('/api/tv-choice', {
          version: 1, mode: 'albums',
          albums: scenario === 'drop-album' ? [albumA.id] : [albumA.id, albumB.id]
        }, owner.browser)
      }
      await setup.close()

      for (let step = 1; step <= 5; step++) {
        await t.test(`${scenario} at step ${step}`, async t => {
          const config = photoConfiguration()
          cpSync(baseline.state, config.state, { recursive: true, preserveTimestamps: true })
          cpSync(baseline.publishedDir, config.publishedDir, { recursive: true, preserveTimestamps: true })
          chmodSync(config.state, 0o700)
          chmodSync(join(config.state, 'photos'), 0o700)
          chmodSync(join(config.state, 'work'), 0o700)
          chmodSync(join(config.publishedDir, 'photos'), 0o750)
          const f = await crashServer(t, config, step, 1)

          const action = scenario === 'drop-album'
            ? f.post('/api/tv-choice', { version: 2, mode: 'albums', albums: [albumB.id] }, owner.browser)
            : scenario === 'remove-album'
              ? f.post(`/api/albums/${albumA.id}/remove`, { version: 1 }, owner.browser)
              : f.post(`/api/albums/${albumA.id}/photos`, { add: [pC.id], remove: [pA.id] }, owner.browser)

          await assert.rejects(action)
          assert.deepEqual(await f.exited, [null, 'SIGKILL'])

          const committed = step >= 3
          const disk = published(config)
          // Removed photo leaves at step 2 (before commit), so after commit it is never in the manifest.
          assert.equal(disk.photos.includes(pA.id), step < 2)
          // Added photo enters only at step 4 (after commit), so before commit it is never in the manifest.
          if (scenario === 'drop-album') assert.equal(disk.photos.includes(pB.id), step >= 4)
          if (scenario === 'remove-photo') assert.equal(disk.photos.includes(pC.id), step >= 4)

          const resumed = await startControl(config)
          try {
            const healed = published(config)
            const expectedPhotos = scenario === 'drop-album'
              ? (committed ? [pB.id] : [pA.id])
              : scenario === 'remove-album'
                ? (committed ? [pB.id] : [pB.id, pA.id])
                : (committed ? [pC.id, pB.id] : [pB.id, pA.id])
            assert.deepEqual(healed.photos, expectedPhotos)
            assert.deepEqual(readdirSync(join(config.publishedDir, 'photos')).sort(),
              healed.photos.map(id => id + '.jpg').sort())
          } finally { await resumed.close() }
          assert.equal(readRows(config).length, 3, 'photos rows are never deleted by album operations')
        })
      }
    }
  })

// --- Slice C2: Immich review wired into the control server ---

const REVIEW_START = '2026-12-23'
const REVIEW_BASE_TIME = Date.parse('2026-12-24T02:00:00.000Z')
const REVIEW_CLEAN_BASE = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAB//2Q==',
  'base64'
)

function reviewCleanJpeg(seed) {
  const digest = createHash('sha256').update(String(seed)).digest()
  const copy = Buffer.from(REVIEW_CLEAN_BASE)
  const sof = copy.indexOf(Buffer.from([0xff, 0xc0]))
  copy.writeUInt16BE(16 + (digest[0] % 64), sof + 5)
  copy.writeUInt16BE(16 + (digest[1] % 64), sof + 7)
  const dqt = copy.indexOf(Buffer.from([0xff, 0xdb]))
  copy[dqt + 10] = 1 + (digest[2] % 200)
  copy[dqt + 11] = 1 + (digest[3] % 200)
  assert.ok(isCleanConverterJpeg(copy))
  return copy
}

function reviewJpegWithGps(tag = 'gps') {
  const payload = Buffer.from(`Exif\0\0GPS:13.4443N,144.7937E:${tag}`, 'ascii')
  const app1 = Buffer.alloc(4 + payload.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(payload.length + 2, 2)
  payload.copy(app1, 4)
  return Buffer.concat([REVIEW_CLEAN_BASE.subarray(0, 2), app1, REVIEW_CLEAN_BASE.subarray(2)])
}

function reviewConverter() {
  return async input => {
    const raw = typeof input === 'string' ? readFileSync(input) : await (async () => {
      const st = await input.stat()
      const buf = Buffer.alloc(st.size)
      await input.read(buf, 0, st.size, 0)
      return buf
    })()
    const tag = createHash('sha256').update(raw).digest('hex')
    return { ok: true, photo: reviewCleanJpeg('photo-' + tag), thumbnail: reviewCleanJpeg('thumb-' + tag) }
  }
}

async function waitUntil(predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await delay(15)
  }
  assert.fail('timed out waiting for condition')
}

async function cliWithStdin(env, input, ...args) {
  const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const exited = once(child, 'exit')
  if (input !== null && input !== undefined) child.stdin.end(input)
  else child.stdin.end()
  const [code] = await exited
  return { code, stdout, stderr }
}

function snapshotTree(dir) {
  const entries = []
  function walk(current, prefix) {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        entries.push(rel + '/')
        walk(full, rel)
      } else {
        entries.push(rel)
      }
    }
  }
  walk(dir, '')
  return entries
}

function createFakeReviewClock(initialMs = REVIEW_BASE_TIME) {
  let current = initialMs
  let nextId = 1
  const timers = new Map()
  return {
    now: () => current,
    setNow(ms) { current = ms },
    setTimeout(fn, ms) {
      const id = nextId++
      timers.set(id, { at: current + Math.max(0, ms), fn, delay: ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    pendingDelays: () => [...timers.values()].map(t => t.delay),
    async advance(deltaMs) {
      const target = current + deltaMs
      for (;;) {
        let earliestId = null
        let earliestAt = Infinity
        for (const [id, entry] of timers) {
          if (entry.at <= target && entry.at < earliestAt) {
            earliestAt = entry.at
            earliestId = id
          }
        }
        if (earliestId === null) break
        const entry = timers.get(earliestId)
        timers.delete(earliestId)
        current = Math.max(current, entry.at)
        entry.fn()
        await delay(5)
      }
      current = target
      await delay(5)
    }
  }
}

test('controlHTTP prepare never receives store, sniffs byte-list Content-Type, and rechecks visibility and photoReady around prepare', async t => {
  const jpeg = makeSyntheticJpeg('http-prepare-jpeg')
  const webp = makeSyntheticWebp('http-prepare-webp')
  const html = Buffer.from('<html>not image</html>', 'utf8')
  const seenArgs = []
  let ready = true
  let isVisible = true
  let currentRole = 'owner'
  let payload = { bytes: jpeg, type: 'image/webp' } // mismatched label must be ignored
  const insidePrepare = Promise.withResolvers()
  const releasePrepare = Promise.withResolvers()
  let pausePrepare = false

  const f = await standalone(t, {
    store: {
      identity: () => currentRole ? { id: 'owner-1', state: 'active', role: currentRole } : { state: 'removed' },
      touch() {}
    },
    photoReady() {
      if (!ready) throw new ControlError(503, 'photo-checking')
    },
    reviewPicture: async (id, kind, opts) => {
      if (pausePrepare) {
        insidePrepare.resolve()
        await releasePrepare.promise
      }
      return payload
    },
    routes: new Map([
      ['/pic/:id', syntheticRoute({
        method: 'GET',
        param: /^[a-z0-9-]+$/,
        photoState: true,
        type: ['image/jpeg', 'image/webp'],
        visible: () => isVisible,
        prepare(arg, signal) {
          seenArgs.push({ keys: Object.keys(arg).sort(), hasStore: 'store' in arg, signal })
          return arg.reviewPicture(arg.id, 'preview', { signal })
        },
        handler: ({ prepared }) => prepared.bytes
      })],
      ['/webp-only/:id', syntheticRoute({
        method: 'GET',
        param: /^[a-z0-9-]+$/,
        type: ['image/webp'],
        visible: () => true,
        prepare: ({ id, reviewPicture }, signal) => reviewPicture(id, 'thumb', { signal }),
        handler: ({ prepared }) => prepared.bytes
      })]
    ])
  })

  // JPEG bytes get image/jpeg even when prepared.type lies.
  const jpegRes = await f.http('/pic/item-1')
  assert.equal(jpegRes.status, 200)
  assert.equal(jpegRes.headers['content-type'], 'image/jpeg')
  assert.deepEqual(jpegRes.bytes, jpeg)
  assert.deepEqual(seenArgs[0].keys, ['id', 'identity', 'reviewPicture'])
  assert.equal(seenArgs[0].hasStore, false)
  assert.equal(typeof seenArgs[0].signal?.aborted, 'boolean')

  // WebP bytes get image/webp from the bytes themselves.
  payload = { bytes: webp, type: 'image/jpeg' }
  const webpRes = await f.http('/pic/item-1')
  assert.equal(webpRes.status, 200)
  assert.equal(webpRes.headers['content-type'], 'image/webp')
  assert.deepEqual(webpRes.bytes, webp)

  // Non-matching bytes (HTML) fail instead of sending untrusted content.
  payload = { bytes: html, type: 'image/jpeg' }
  const badRes = await f.http('/pic/item-1')
  assert.equal(badRes.status, 500)
  assert.deepEqual(badRes.data, { error: 'try-again' })

  // JPEG on a WebP-only type list also fails.
  payload = { bytes: jpeg, type: 'image/webp' }
  const wrongListRes = await f.http('/webp-only/item-1')
  assert.equal(wrongListRes.status, 500)

  // Step 1 checks photoReady() and visible BEFORE prepare runs.
  const countBefore = seenArgs.length
  ready = false
  assert.deepEqual([(await f.http('/pic/item-1')).status, (await f.http('/pic/item-1')).data], [503, { error: 'photo-checking' }])
  assert.equal(seenArgs.length, countBefore)
  ready = true
  isVisible = false
  assert.deepEqual([(await f.http('/pic/item-1')).status, (await f.http('/pic/item-1')).data], [404, { error: 'not-found' }])
  assert.equal(seenArgs.length, countBefore)

  // Step 3 rechecks visibility after prepare completes.
  isVisible = true
  pausePrepare = true
  const req = f.http('/pic/item-1')
  await insidePrepare.promise
  isVisible = false
  pausePrepare = false
  releasePrepare.resolve()
  const hiddenAfter = await req
  assert.deepEqual([hiddenAfter.status, hiddenAfter.data], [404, { error: 'not-found' }])
})

test('Immich config validation, hidden-prompt immich-key, --remove, 15s timeout, private mode, and not-set-up behaviour', { timeout: 25_000 }, async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const secretKey = 'synthetic-secret-immich-key-9911'
  immich.addKey(secretKey, ['asset.read', 'asset.view', 'asset.download'])
  const extraPermKey = 'synthetic-extra-perm-key-9912'
  immich.addKey(extraPermKey, ['asset.read', 'asset.view', 'asset.download', 'album.read'])
  const allPermKey = 'synthetic-all-perm-key-9913'
  immich.addKey(allPermKey, ['all'])

  // 1. Neither HAFA_CONTROL_IMMICH nor HAFA_CONTROL_IMMICH_FROM: starts normally, /api/review says not-set-up.
  const noImmich = await fixture(t, { photos: true })
  const noImmichOwner = await noImmich.firstOwner()
  const notSetUp = await noImmich.http('/api/review', { cookie: noImmichOwner.browser })
  assert.equal(notSetUp.status, 200)
  assert.deepEqual(notSetUp.data, {
    immich: 'not-set-up', paused: null, checking: false, waiting: 0, approving: 0, next: [], recent: []
  })
  assert.deepEqual((await noImmich.post('/api/review/check', {}, noImmichOwner.browser)).data, { checking: false })
  // Setting a key when server has no HAFA_CONTROL_IMMICH refuses cleanly without writing a file.
  const noAddrKey = await cliWithStdin(cliEnv(noImmich.configs), secretKey + '\n', 'immich-key')
  assert.equal(noAddrKey.code, 1)
  assert.equal(noAddrKey.stderr, 'immich-not-configured\n')
  assert.equal(noAddrKey.stdout.includes(secretKey), false)
  assert.equal(noAddrKey.stderr.includes(secretKey), false)
  assert.equal(existsSync(join(noImmich.configs.state, 'immich-key')), false)

  // 2. Bad HAFA_CONTROL_IMMICH, bad HAFA_CONTROL_IMMICH_FROM, or address without start date refuse to start.
  const baseEnv = cliEnv(configuration())
  for (const [overrides, expected] of [
    [{ HAFA_CONTROL_IMMICH: 'https://127.0.0.1:2283', HAFA_CONTROL_IMMICH_FROM: REVIEW_START }, 'invalid-immich-address'],
    [{ HAFA_CONTROL_IMMICH: 'http://localhost:2283', HAFA_CONTROL_IMMICH_FROM: REVIEW_START }, 'invalid-immich-address'],
    [{ HAFA_CONTROL_IMMICH: '', HAFA_CONTROL_IMMICH_FROM: REVIEW_START }, 'invalid-immich-address'],
    [{ HAFA_CONTROL_IMMICH: immich.address }, 'invalid-immich-start'],
    [{ HAFA_CONTROL_IMMICH: immich.address, HAFA_CONTROL_IMMICH_FROM: 'not-a-date' }, 'invalid-immich-start'],
    [{ HAFA_CONTROL_IMMICH: immich.address, HAFA_CONTROL_IMMICH_FROM: '2026-02-30' }, 'invalid-immich-start'],
    [{ HAFA_CONTROL_IMMICH_FROM: 'bad-start' }, 'invalid-immich-start']
  ]) {
    const res = await cliRequest({ ...baseEnv, ...overrides }, 'serve', '--private')
    assert.deepEqual(res, { code: 1, stdout: '', stderr: expected + '\n' })
  }

  // 3. An unusable immich-key file is ignored and reported; the server still starts, and both commands repair it.
  const externalKey = join(root, 'external-immich-key')
  writeFileSync(externalKey, secretKey, { mode: 0o600 })
  for (const place of [
    path => { writeFileSync(path, secretKey); chmodSync(path, 0o644) },
    path => { writeFileSync(path, secretKey, { mode: 0o600 }); linkSync(path, path + '-link') },
    path => symlinkSync(externalKey, path),
    path => writeFileSync(path, '', { mode: 0o600 }),
    path => writeFileSync(path, 'has space ' + secretKey, { mode: 0o600 }),
    path => writeFileSync(path, 'x'.repeat(4097), { mode: 0o600 })
  ]) {
    for (const repair of ['remove', 'set']) {
      const state = configuration().state
      mkdirSync(state, { mode: 0o700 })
      const path = join(state, 'immich-key')
      place(path)
      const events = []
      const badKey = await startControl(
        configuration({ state, immichAddress: immich.address, immichFrom: REVIEW_START, private: true }),
        { report: event => events.push(event) }
      )
      try {
        assert.deepEqual(events, ['controlImmichKeyIgnored'])
        if (repair === 'remove') {
          assert.deepEqual(await adminCommand(badKey.socket, ['immich-key', 'remove']), { data: { configured: false } })
          assert.equal(existsSync(path), false)
        } else {
          assert.equal((await adminCommand(badKey.socket, ['immich-key', 'set', secretKey])).data.configured, true)
          assert.equal(readFileSync(path, 'utf8'), secretKey)
          assert.equal(lstatSync(path).isFile(), true)
          assert.equal(statSync(path).mode & 0o777, 0o600)
        }
      } finally { await badKey.close() }
    }
  }
  assert.equal(readFileSync(externalKey, 'utf8'), secretKey)

  // 4. Private mode with valid config + key does NOT run passes or timers.
  const privConfig = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START, private: true })
  const privEnv = { ...cliEnv(privConfig), HAFA_CONTROL_IMMICH: immich.address, HAFA_CONTROL_IMMICH_FROM: REVIEW_START }
  const privServe = await cliServe(t, privEnv, '--private')
  immich.addPhoto({ createdAt: '2026-12-23T12:00:00.000Z' })
  // CLI rejects key passed as an argument and never prints it.
  const argAttempt = await cliRequest(privEnv, 'immich-key', secretKey)
  assert.equal(argAttempt.code, 1)
  assert.match(argAttempt.stderr, /^Usage:/)
  assert.equal(argAttempt.stderr.includes(secretKey), false)
  assert.equal(argAttempt.stdout.includes(secretKey), false)

  // Bad key / wrong permissions fail without writing immich-key.
  assert.deepEqual(await cliWithStdin(privEnv, 'wrong-key\n', 'immich-key'), { code: 1, stdout: '', stderr: 'key-refused\n' })
  assert.deepEqual(await cliWithStdin(privEnv, extraPermKey + '\n', 'immich-key'), { code: 1, stdout: '', stderr: 'key-permissions\n' })
  assert.deepEqual(await cliWithStdin(privEnv, allPermKey + '\n', 'immich-key'), { code: 1, stdout: '', stderr: 'key-permissions\n' })
  assert.equal(existsSync(join(privConfig.state, 'immich-key')), false)

  // TTY hidden-prompt path: verifies setRawMode(true -> false), Backspace, prompt on stderr, NO echo, and Ctrl-C cancel.
  const ttyLog = join(root, 'tty-log.json')
  const ttyPreload = join(root, 'mock-tty.mjs')
  writeFileSync(ttyPreload, `
    import { writeFileSync } from 'node:fs'
    const log = []
    process.stdin.isTTY = true
    process.stdin.isRaw = false
    process.stdin.setRawMode = mode => { process.stdin.isRaw = Boolean(mode); log.push(Boolean(mode)) }
    process.on('exit', () => writeFileSync(${JSON.stringify(ttyLog)}, JSON.stringify(log)))
  `)
  const cancelledTty = await cliWithStdin({ ...privEnv, NODE_OPTIONS: '--import=' + ttyPreload }, 'partial\x03', 'immich-key')
  assert.equal(cancelledTty.code, 1)
  assert.equal(cancelledTty.stderr, 'Immich API key: \ncancelled\n')
  assert.equal(cancelledTty.stdout, '')
  assert.deepEqual(JSON.parse(readFileSync(ttyLog, 'utf8')), [true, false])

  // Valid key via TTY hidden prompt (with a typo + backspace) succeeds, writes 0600 file atomically, never echoes key.
  const setTty = await cliWithStdin({ ...privEnv, NODE_OPTIONS: '--import=' + ttyPreload }, secretKey + 'Z\x7f\r', 'immich-key')
  assert.equal(setTty.code, 0)
  assert.equal(setTty.stderr, 'Immich API key: \n')
  assert.equal(setTty.stdout.includes(secretKey), false)
  assert.equal(setTty.stderr.includes(secretKey), false)
  assert.deepEqual(JSON.parse(setTty.stdout), {
    configured: true, version: '3.1.0', permissions: ['asset.read', 'asset.view', 'asset.download']
  })
  assert.deepEqual(JSON.parse(readFileSync(ttyLog, 'utf8')), [true, false])
  const keyStat = statSync(join(privConfig.state, 'immich-key'))
  assert.equal(keyStat.mode & 0o777, 0o600)
  assert.equal(readFileSync(join(privConfig.state, 'immich-key'), 'utf8'), secretKey)
  assert.equal(readdirSync(privConfig.state).some(name => name.startsWith('.immich-key.')), false)

  // In --private mode, zero search requests ran even after setting the key.
  await delay(100)
  assert.equal(immich.requests.filter(r => r.path === '/api/search/metadata').length, 0)
  privServe.child.kill('SIGTERM')
  assert.deepEqual(await privServe.exited, [0, null])

  // 5. Starting on the network loads the persisted key, runs initial full pass, and schedules 5-minute pass timer.
  const clock = createFakeReviewClock(REVIEW_BASE_TIME)
  const reports = []
  const netControl = await startControl(
    { ...privConfig, private: false },
    { now: clock.now, reviewClock: clock, report: e => reports.push(e), immichLimits: { checkTimeoutMs: 10_000 } }
  )
  t.after(() => netControl.close())
  const owner = await (async () => {
    const inv = await adminCommand(netControl.socket, ['first-owner'])
    const c = client(netControl)
    const ck = (await c.post('/api/join-cookie', {})).cookie
    const j = await c.post('/api/join', { secret: new URL(inv.data.link).hash.slice(1), name: 'Owner' }, ck)
    const conf = await adminCommand(netControl.socket, ['confirm', j.data.code])
    return { id: conf.data.id, browser: ck, c }
  })()
  await waitUntil(async () => (await owner.c.http('/api/review', { cookie: owner.browser })).data.waiting === 1)
  assert.ok(clock.pendingDelays().includes(5 * 60_000), '5-minute pass timer scheduled while listening on network')

  // Verify 15s socket timeout for immich-key allows a 5.5s checkKey (longer than the 5s default for other commands).
  immich.addFault({ endpoint: 'api-key', type: 'slow', delayMs: 5_300, once: true })
  const slowSet = await cliWithStdin(privEnv, secretKey + '\n', 'immich-key')
  assert.equal(slowSet.code, 0)
  assert.equal(slowSet.stdout.includes(secretKey), false)

  // Approve item while converter is absent so it stays approving, then remove key: row stays approving and /api/review says not-set-up.
  const beforeRemove = (await owner.c.http('/api/review', { cookie: owner.browser })).data
  const item = beforeRemove.next[0]
  assert.equal((await owner.c.post(`/api/review/${item.id}/approve`, { version: item.version }, owner.browser)).status, 200)
  const removed = await cliRequest(privEnv, 'immich-key', '--remove')
  assert.equal(removed.code, 0)
  assert.deepEqual(JSON.parse(removed.stdout), { configured: false })
  assert.equal(existsSync(join(privConfig.state, 'immich-key')), false)
  const afterRemove = (await owner.c.http('/api/review', { cookie: owner.browser })).data
  assert.equal(afterRemove.immich, 'not-set-up')
  assert.equal(afterRemove.approving, 1)
  // Key never appears in reports, HTTP replies, or SQLite.
  assert.equal(JSON.stringify(reports).includes(secretKey), false)
  assert.equal(JSON.stringify(afterRemove).includes(secretKey), false)
  await netControl.close()
  assert.equal(readFileSync(join(privConfig.state, 'control.sqlite')).includes(Buffer.from(secretKey)), false)
})

test('immich-decided through CLI works in private mode, handles lists, duplicates, reruns, owner bring-back, and bad IDs', async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START, private: true })
  const env = cliEnv(config)

  // Synthetic photo bytes shared by two different Immich IDs (copy under another ID).
  const sharedBytes = makeSyntheticJpeg('decided-shared-copy')
  const pAddedBefore = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z', originalBytes: sharedBytes })
  const pCopyOfAdded = immich.addPhoto({ createdAt: '2026-12-23T10:05:00.000Z', originalBytes: sharedBytes })
  const pSkippedBefore = immich.addPhoto({ createdAt: '2026-12-23T11:00:00.000Z' })
  const pAfterPass = immich.addPhoto({ createdAt: '2026-12-23T12:00:00.000Z' })
  const pFresh = immich.addPhoto({ createdAt: '2026-12-23T13:00:00.000Z' })

  const listDir = mkdtempSync(join(root, 'decided-lists-'))
  const addedFile = join(listDir, 'added.txt')
  const skippedFile = join(listDir, 'skipped.txt')
  const badFile = join(listDir, 'bad.txt')
  const conflictFile = join(listDir, 'conflict.txt')
  const linkFile = join(listDir, 'link.txt')
  // Capitals and repeats in addedFile.
  writeFileSync(addedFile, `${pAddedBefore.id.toUpperCase()}\n${pAddedBefore.id}\n\n`)
  writeFileSync(skippedFile, `${pSkippedBefore.id.toUpperCase()}\n`)
  writeFileSync(badFile, `${pAddedBefore.id}\nnot-a-uuid\n`)
  writeFileSync(conflictFile, `${pAddedBefore.id}\n`)
  symlinkSync(addedFile, linkFile)

  // 1. Run in --private mode with NO key and NO HAFA_CONTROL_IMMICH.
  const priv = await cliServe(t, env, '--private')
  // Invalid arguments / relative path / symlink / bad ID / conflict refuse the lot.
  assert.equal((await cliRequest(env, 'immich-decided')).code, 1)
  assert.equal((await cliRequest(env, 'immich-decided', '--added', 'relative.txt')).code, 1)
  assert.equal((await cliRequest(env, 'immich-decided', '--added', linkFile)).code, 1)
  const badRes = await cliRequest(env, 'immich-decided', '--added', badFile)
  assert.deepEqual(badRes, { code: 1, stdout: '', stderr: 'invalid-decided-id\n' })
  const conflictRes = await cliRequest(env, 'immich-decided', '--added', addedFile, '--skipped', conflictFile)
  assert.deepEqual(conflictRes, { code: 1, stdout: '', stderr: 'conflicting-decided-ids\n' })

  // One list (--added only), then second list (--skipped only), then both (rerun changes nothing).
  const oneAdded = await cliRequest(env, 'immich-decided', '--added', addedFile)
  assert.equal(oneAdded.code, 0)
  assert.deepEqual(JSON.parse(oneAdded.stdout), { added: 1, skipped: 0, already: 0 })

  const oneSkipped = await cliRequest(env, 'immich-decided', '--skipped', skippedFile)
  assert.equal(oneSkipped.code, 0)
  assert.deepEqual(JSON.parse(oneSkipped.stdout), { added: 0, skipped: 1, already: 0 })

  const rerun = await cliRequest(env, 'immich-decided', '--added', addedFile, '--skipped', skippedFile)
  assert.equal(rerun.code, 0)
  assert.deepEqual(JSON.parse(rerun.stdout), { added: 0, skipped: 0, already: 2 })

  priv.child.kill('SIGTERM')
  assert.deepEqual(await priv.exited, [0, null])

  // 2. Start on network with key -> first pass fills SHA-1/dates and hides pCopyOfAdded (same SHA-1 as pAddedBefore).
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })
  const owner = photoActor()
  const control = await startControl({ ...config, private: false }, { now: () => REVIEW_BASE_TIME })
  t.after(() => control.close())
  const f = client(control)
  // Register owner via host invite.
  const inv = await adminCommand(control.socket, ['first-owner'])
  const ck = (await f.post('/api/join-cookie', {})).cookie
  const j = await f.post('/api/join', { secret: new URL(inv.data.link).hash.slice(1), name: 'Owner' }, ck)
  await adminCommand(control.socket, ['confirm', j.data.code])

  await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: ck })).data
    return rev.waiting === 2 && !rev.checking
  })
  const afterPass = (await f.http('/api/review', { cookie: ck })).data
  // Only pAfterPass and pFresh are waiting; pAddedBefore, pCopyOfAdded (same SHA-1), and pSkippedBefore are hidden!
  assert.deepEqual(afterPass.next.map(i => i.id).sort(), [pAfterPass.id, pFresh.id].sort())

  // 3. After first pass: immich-decided settles untouched waiting row (pAfterPass).
  const afterFile = join(listDir, 'after.txt')
  writeFileSync(afterFile, `${pAfterPass.id}\n`)
  const settled = await cliRequest(env, 'immich-decided', '--skipped', afterFile)
  assert.equal(settled.code, 0)
  assert.deepEqual(JSON.parse(settled.stdout), { added: 0, skipped: 1, already: 0 })

  // 4. Owner brings pSkippedBefore back; rerunning immich-decided leaves it untouched (already: 1).
  const skippedList = (await f.http('/api/review/skipped', { cookie: ck })).data
  const skippedItem = skippedList.items.find(i => i.id === pSkippedBefore.id)
  assert.ok(skippedItem)
  assert.equal((await f.post(`/api/review/${skippedItem.id}/back`, { version: skippedItem.version }, ck)).status, 200)
  const rerunAfterBack = await cliRequest(env, 'immich-decided', '--skipped', skippedFile)
  assert.equal(rerunAfterBack.code, 0)
  assert.deepEqual(JSON.parse(rerunAfterBack.stdout), { added: 0, skipped: 0, already: 1 })
  const waitingNow = (await f.http('/api/review', { cookie: ck })).data
  assert.ok(waitingNow.next.some(i => i.id === pSkippedBefore.id))
})

test('review pictures over HTTPS: JPEG preview, WebP thumb, nothing on disk, archived/trashed, device removal, client abort, not-ready demotion, and 12s shared timeout', async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const clock = createFakeReviewClock(REVIEW_BASE_TIME)
  const p1 = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z' })
  const p2 = immich.addPhoto({ createdAt: '2026-12-23T11:00:00.000Z' })
  const p3 = immich.addPhoto({ createdAt: '2026-12-23T12:00:00.000Z', previewReady: false })

  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner = photoActor()
  const owner2 = photoActor()
  await seedPhotos(config, { count: 0, owner })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

  const control = await startControl(config, { now: clock.now, reviewClock: clock })
  t.after(() => control.close())
  const f = client(control)
  // Add second owner so we can remove owner2 mid-picture.
  const inv = (await f.post('/api/invites', { role: 'owner' }, owner.browser)).data
  const ck2 = (await f.post('/api/join-cookie', {})).cookie
  const join2 = await f.post('/api/join', { secret: inv.secret, name: 'Second owner' }, ck2)
  const devList = (await f.http('/api/devices', { cookie: owner.browser })).data
  const pending2 = devList.waiting.find(w => w.code === join2.data.code)
  const confirmed2 = await f.post('/api/joins/confirm', { id: pending2.id, code: pending2.code, name: 'Second owner' }, owner.browser)
  const secondOwner = { id: confirmed2.data.id, browser: ck2 }

  await waitUntil(async () => (await f.http('/api/review', { cookie: owner.browser })).data.waiting === 3)

  // 1. Preview returns JPEG, thumb returns WebP, Cache-Control: no-store, and writes nothing new to disk.
  const beforeState = snapshotTree(config.state)
  const beforePub = snapshotTree(config.publishedDir)
  const prev = await f.http(`/api/review/${p1.id}/preview`, { cookie: owner.browser })
  assert.equal(prev.status, 200)
  assert.equal(prev.headers['content-type'], 'image/jpeg')
  assert.equal(prev.headers['cache-control'], 'no-store')
  assert.deepEqual(prev.bytes, p1.previewBytes)
  assert.equal((await f.http(`/api/review/${p1.id}/preview?v=1`, { cookie: owner.browser })).status, 200)
  assert.equal((await f.http(`/api/review/${p1.id}/preview?v=x`, { cookie: owner.browser })).status, 404)
  const thumb = await f.http(`/api/review/${p1.id}/thumb`, { cookie: owner.browser })
  assert.equal(thumb.status, 200)
  assert.equal(thumb.headers['content-type'], 'image/webp')
  assert.equal(thumb.headers['cache-control'], 'no-store')
  assert.deepEqual(thumb.bytes, p1.thumbnailBytes)
  assert.deepEqual(snapshotTree(config.state), beforeState)
  assert.deepEqual(snapshotTree(config.publishedDir), beforePub)

  // 2. not-ready from Immich returns 503 picture-unavailable and demotes p3 to last in queue for 5 minutes.
  const beforeDemote = (await f.http('/api/review', { cookie: owner.browser })).data.next.map(i => i.id)
  assert.equal(beforeDemote[0], p3.id)
  const notReady = await f.http(`/api/review/${p3.id}/preview`, { cookie: owner.browser })
  assert.deepEqual([notReady.status, notReady.data], [503, { error: 'picture-unavailable' }])
  const afterDemote = (await f.http('/api/review', { cookie: owner.browser })).data.next.map(i => i.id)
  assert.equal(afterDemote.at(-1), p3.id)
  // After 5 minutes, demotion expires.
  await clock.advance(5 * 60_000 + 1)
  const afterExpiry = (await f.http('/api/review', { cookie: owner.browser })).data.next.map(i => i.id)
  assert.equal(afterExpiry[0], p3.id)

  // 3. Archived/trashed after listing -> 404 not-found and marks waiting item gone.
  immich.updatePhoto(p2.id, { isTrashed: true })
  const trashedRes = await f.http(`/api/review/${p2.id}/preview`, { cookie: owner.browser })
  assert.deepEqual([trashedRes.status, trashedRes.data], [404, { error: 'not-found' }])
  const afterGone = (await f.http('/api/review', { cookie: owner.browser })).data
  assert.equal(afterGone.waiting, 2)
  assert.equal(afterGone.next.some(i => i.id === p2.id), false)

  // 4. Device removed while Immich is answering -> 403 access-denied, no bytes, no cookie.
  const previewEntered = Promise.withResolvers()
  const releasePreview = Promise.withResolvers()
  immich.addFault({
    endpoint: 'preview', type: 'slow', once: true,
    onStart: () => previewEntered.resolve(),
    hold: releasePreview.promise
  })
  const removedReq = f.http(`/api/review/${p1.id}/preview`, { cookie: secondOwner.browser })
  await previewEntered.promise
  assert.equal((await f.post('/api/devices/remove', { id: secondOwner.id }, owner.browser)).status, 200)
  releasePreview.resolve()
  const denied = await removedReq
  assert.deepEqual([denied.status, denied.data], [403, { error: 'access-denied' }])
  assert.equal(denied.cookie, undefined)

  // 5. Client leaving mid-request aborts the in-flight request to Immich promptly.
  const abortStarted = Promise.withResolvers()
  const immichClosed = Promise.withResolvers()
  immich.addFault({
    endpoint: 'preview', type: 'endless', beforeHeaders: true, once: true,
    onStart: (_req, res) => {
      abortStarted.resolve()
      res.once('close', () => immichClosed.resolve())
    }
  })
  const leaving = f.open(`/api/review/${p1.id}/preview`, { cookie: owner.browser })
  const leavingDone = assert.rejects(leaving.result)
  leaving.send()
  await abortStarted.promise
  leaving.req.destroy()
  await Promise.all([leavingDone, immichClosed.promise])

  // 6. Slow check (4s) + slow picture (9s) together exceed the shared 12s signal -> 503 picture-unavailable + immich unreachable.
  const checkStarted = Promise.withResolvers()
  const releaseCheck = Promise.withResolvers()
  const picStarted = Promise.withResolvers()
  immich.addFault({
    endpoint: 'asset', type: 'slow', once: true,
    onStart: () => checkStarted.resolve(),
    hold: releaseCheck.promise
  })
  immich.addFault({
    endpoint: 'preview', type: 'endless', beforeHeaders: true, once: true,
    onStart: () => picStarted.resolve()
  })
  const combinedReq = f.http(`/api/review/${p1.id}/preview`, { cookie: owner.browser })
  await checkStarted.promise
  await clock.advance(4_000)
  releaseCheck.resolve()
  await picStarted.promise
  await clock.advance(8_001)
  const combinedRes = await combinedReq
  assert.deepEqual([combinedRes.status, combinedRes.data], [503, { error: 'picture-unavailable' }])
  assert.equal((await f.http('/api/review', { cookie: owner.browser })).data.immich, 'unreachable')
})

test('end-to-end approval worker, GPS strip, free-space pause, no-converter pause, upload dedup, albums, delete, reconcile, and key swap', { timeout: 30_000 }, async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const gpsBytes1 = reviewJpegWithGps('p1')
  const gpsBytes2 = reviewJpegWithGps('p2')
  const sharedUploadBytes = reviewJpegWithGps('upload-dup')
  const p1 = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z', originalBytes: gpsBytes1 })
  const p2 = immich.addPhoto({ createdAt: '2026-12-23T11:00:00.000Z', originalBytes: gpsBytes2 })
  const pDup = immich.addPhoto({ createdAt: '2026-12-23T12:00:00.000Z', originalBytes: sharedUploadBytes })

  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner = photoActor()
  await seedPhotos(config, { count: 0, owner })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

  // 1. No-converter pause and clearing on Undo.
  const noConvControl = await startControl(config, { now: () => REVIEW_BASE_TIME })
  const ncf = client(noConvControl)
  await waitUntil(async () => (await ncf.http('/api/review', { cookie: owner.browser })).data.waiting === 3)
  const firstItem = (await ncf.http('/api/review', { cookie: owner.browser })).data.next.find(i => i.id === p1.id)
  const approved1 = await ncf.post(`/api/review/${p1.id}/approve`, { version: firstItem.version }, owner.browser)
  assert.equal(approved1.status, 200)
  await waitUntil(async () => (await ncf.http('/api/review', { cookie: owner.browser })).data.paused === 'no-converter')
  assert.equal(readdirSync(join(config.state, 'work')).length, 0)
  // Undo clears paused when nothing is approving.
  const undone = await ncf.post(`/api/review/${p1.id}/back`, { version: approved1.data.version }, owner.browser)
  assert.equal(undone.status, 200)
  assert.equal((await ncf.http('/api/review', { cookie: owner.browser })).data.paused, null)
  await noConvControl.close()

  // 2. Restart with real converter + controllable free space.
  let freeSpaceBytes = 1 * 1024 ** 3 // < 5 GiB -> triggers low-space pause
  const dupAtStep2 = Promise.withResolvers()
  const releaseDupStep2 = Promise.withResolvers()
  let holdDupStep2 = false
  const control = await startControl(config, {
    now: () => REVIEW_BASE_TIME,
    convertPhoto: reviewConverter(),
    availableBytes: () => freeSpaceBytes,
    async reviewCheckpoint(name, info) {
      if (name === 'worker-step-2' && holdDupStep2 && info.id === pDup.id) {
        holdDupStep2 = false
        dupAtStep2.resolve()
        await releaseDupStep2.promise
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)
  await waitUntil(async () => !(await f.http('/api/review', { cookie: owner.browser })).data.checking)

  const item1 = (await f.http('/api/review', { cookie: owner.browser })).data.next.find(i => i.id === p1.id)
  assert.equal((await f.post(`/api/review/${p1.id}/approve`, { version: item1.version }, owner.browser)).status, 200)
  await waitUntil(async () => (await f.http('/api/review', { cookie: owner.browser })).data.paused === 'low-space')

  // Space returns + Check now wakes worker and finishes approval!
  freeSpaceBytes = 20 * 1024 ** 3
  assert.deepEqual((await f.post('/api/review/check', {}, owner.browser)).data, { checking: true })
  const finished1 = await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner.browser })).data
    return rev.recent.find(r => r.id === p1.id && r.state === 'approved')
  })
  assert.equal(finished1.photo.state, 'shown')
  assert.equal(finished1.photo.plays, true)
  assert.equal(finished1.photo.inRotation, true)
  assert.ok(published(config).photos.includes(finished1.photo.id))
  // Prepared file on disk is clean (GPS stripped).
  const storedBytes = readFileSync(join(config.state, 'photos', finished1.photo.id + '.jpg'))
  assert.ok(isCleanConverterJpeg(storedBytes))
  assert.equal(storedBytes.includes(Buffer.from('GPS:')), false)
  assert.equal(readdirSync(join(config.state, 'work')).length, 0)

  // 3. Approve pDup, then upload the exact same photo via /api/photos/upload/:id before step 5 -> worker marks already-had!
  const dupItem = (await f.http('/api/review', { cookie: owner.browser })).data.next.find(i => i.id === pDup.id)
  holdDupStep2 = true
  assert.equal((await f.post(`/api/review/${pDup.id}/approve`, { version: dupItem.version }, owner.browser)).status, 200)
  await dupAtStep2.promise
  const uploadedDup = await send(f, owner, sharedUploadBytes)
  assert.equal(uploadedDup.status, 200)
  const dupPhotoId = uploadedDup.data.photo.id
  // Create a chosen album with only finished1.photo.id so newly approved p2 stays off TV.
  const album = (await f.post('/api/albums/create', { name: 'Chosen Only' }, owner.browser)).data.albums[0]
  assert.equal((await f.post(`/api/albums/${album.id}/photos`, { add: [finished1.photo.id], remove: [] }, owner.browser)).status, 200)
  assert.equal((await f.post('/api/tv-choice', { version: 1, mode: 'albums', albums: [album.id] }, owner.browser)).status, 200)
  releaseDupStep2.resolve()
  const dupDone = await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner.browser })).data
    return rev.recent.find(r => r.id === pDup.id && r.state === 'approved')
  })
  assert.equal(dupDone.reason, 'already-had')
  assert.equal(dupDone.photo.id, dupPhotoId)

  // Approve p2 in albums mode -> shown, plays: false, stays off TV manifest.
  const item2 = (await f.http('/api/review', { cookie: owner.browser })).data.next.find(i => i.id === p2.id)
  assert.equal((await f.post(`/api/review/${p2.id}/approve`, { version: item2.version }, owner.browser)).status, 200)
  const done2 = await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner.browser })).data
    return rev.recent.find(r => r.id === p2.id && r.state === 'approved')
  })
  assert.equal(done2.photo.state, 'shown')
  assert.equal(done2.photo.plays, false)
  assert.equal(done2.photo.inRotation, false)
  assert.deepEqual(published(config).photos, [finished1.photo.id])

  // 4. Delete approved photo p2 -> recent shows photo: null and subsequent pass never offers it again.
  assert.equal((await change(f, owner, done2.photo, 'delete')).status, 200)
  const afterDelete = (await f.http('/api/review', { cookie: owner.browser })).data
  assert.equal(afterDelete.recent.find(r => r.id === p2.id).photo, null)
  assert.equal((await f.post('/api/review/check', {}, owner.browser)).status, 200)
  await waitUntil(async () => !(await f.http('/api/review', { cookie: owner.browser })).data.checking)
  assert.equal((await f.http('/api/review', { cookie: owner.browser })).data.waiting, 0)

  // 5. Key removed and replaced midway through an approval download -> aborts, leaves work/ empty, finishes on new key.
  const pSwap = immich.addPhoto({ createdAt: '2026-12-23T14:00:00.000Z' })
  assert.equal((await f.post('/api/review/check', {}, owner.browser)).status, 200)
  await waitUntil(async () => (await f.http('/api/review', { cookie: owner.browser })).data.waiting === 1)
  const swapItem = (await f.http('/api/review', { cookie: owner.browser })).data.next[0]
  const dlStarted = Promise.withResolvers()
  immich.addFault({
    endpoint: 'original', type: 'endless', initialChunk: Buffer.from('partial-bytes'), once: true,
    onStart: () => dlStarted.resolve()
  })
  assert.equal((await f.post(`/api/review/${pSwap.id}/approve`, { version: swapItem.version }, owner.browser)).status, 200)
  await dlStarted.promise
  const swapEnv = cliEnv(config)
  assert.equal((await cliRequest(swapEnv, 'immich-key', '--remove')).code, 0)
  assert.equal(readdirSync(join(config.state, 'work')).length, 0)
  const newKey = 'synthetic-replacement-key-7788'
  immich.addKey(newKey, ['asset.read', 'asset.view', 'asset.download'])
  assert.equal((await cliWithStdin(swapEnv, newKey + '\n', 'immich-key')).code, 0)
  const swapDone = await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner.browser })).data
    return rev.recent.find(r => r.id === pSwap.id && r.state === 'approved')
  })
  assert.ok(swapDone.photo.id)
  assert.equal(readdirSync(join(config.state, 'work')).length, 0)
})

test('taking the photo right away while the photo is fetched from Immich sends it back to waiting', async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const photo = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z', originalBytes: reviewJpegWithGps('right') })
  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner = photoActor()
  const member = photoActor()
  await seedPhotos(config, { count: 0, owner, member })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })
  const control = await startControl(config, {
    now: () => REVIEW_BASE_TIME, convertPhoto: reviewConverter(), availableBytes: () => 20 * 1024 ** 3
  })
  t.after(() => control.close())
  const f = client(control)
  const mayEdit = async on =>
    assert.equal((await f.post('/api/devices/right', { id: member.id, right: 'photos', on }, owner.browser)).status, 200)
  const review = async () => (await f.http('/api/review', { cookie: owner.browser })).data
  await mayEdit(true)

  for (const keeps of [false, true]) {
    const item = await waitUntil(async () => (await review()).next.find(entry => entry.id === photo.id))
    const fetching = Promise.withResolvers()
    const arrives = Promise.withResolvers()
    immich.setFault({
      endpoint: 'original', type: 'slow', once: true, hold: arrives.promise, onStart: () => fetching.resolve()
    })
    const approved = await f.post(`/api/review/${photo.id}/approve`, { version: item.version }, member.browser)
    assert.equal(approved.status, 200)
    await fetching.promise
    if (!keeps) await mayEdit(false)
    arrives.resolve()
    await waitUntil(async () => (await review()).approving === 0)
    assert.equal((await review()).waiting, keeps ? 0 : 1)
    assert.equal((await f.http('/api/photos', { cookie: owner.browser })).data.shown.length, keeps ? 1 : 0)
    if (!keeps) await mayEdit(true)
  }
})

test('reconcile refuses all review routes, delays pass save, and catches a photo trashed before step 5', async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const pExisting = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z' })

  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner = photoActor()
  const [seeded] = await seedPhotos(config, { count: 1, owner })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

  const atStep4 = Promise.withResolvers()
  const releaseStep4 = Promise.withResolvers()
  const atPassSave = Promise.withResolvers()
  const releasePassSave = Promise.withResolvers()
  let holdStep4 = false
  let holdPassSave = false
  const control = await startControl(config, {
    now: () => REVIEW_BASE_TIME,
    convertPhoto: reviewConverter(),
    async reviewCheckpoint(name) {
      if (name === 'worker-step-4' && holdStep4) {
        holdStep4 = false
        atStep4.resolve()
        await releaseStep4.promise
      }
      if (name === 'pass-before-page-save' && holdPassSave) {
        holdPassSave = false
        atPassSave.resolve()
        await releasePassSave.promise
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)
  await waitUntil(async () => (await f.http('/api/review', { cookie: owner.browser })).data.waiting === 1)

  const item = (await f.http('/api/review', { cookie: owner.browser })).data.next[0]
  holdStep4 = true
  assert.equal((await f.post(`/api/review/${pExisting.id}/approve`, { version: item.version }, owner.browser)).status, 200)
  await atStep4.promise

  // Add a second photo and start a pass that pauses right before saving its page.
  const pDuringReconcile = immich.addPhoto({ createdAt: '2026-12-23T15:00:00.000Z' })
  holdPassSave = true
  assert.equal((await f.post('/api/review/check', {}, owner.browser)).status, 200)
  await atPassSave.promise

  // Force a real reconcile by failing publish cleanup on an unrelated photo restore/hide.
  const hiddenSeeded = (await change(f, owner, seeded, 'hide')).data
  const stuck = Promise.withResolvers()
  let failPublish = true
  overrideFileOperation(t, 'readdirSync', original => (path, ...rest) => {
    if (failPublish && path === config.publishedDir) {
      stuck.resolve()
      throw Object.assign(Error('test review reconcile failure'), { code: 'EIO' })
    }
    return original(path, ...rest)
  })
  const pendingRestore = change(f, owner, hiddenSeeded, 'restore')
  await stuck.promise

  // Every review route refuses with 503 photo-checking while reconciling.
  for (const [method, path, body] of [
    ['GET', '/api/review', undefined],
    ['GET', '/api/review/skipped', undefined],
    ['GET', `/api/review/skipped/1-${pExisting.id}`, undefined],
    ['GET', `/api/review/${pExisting.id}/preview`, undefined],
    ['GET', `/api/review/${pExisting.id}/thumb`, undefined],
    ['POST', `/api/review/${pExisting.id}/approve`, { version: 2 }],
    ['POST', `/api/review/${pExisting.id}/skip`, { version: 2 }],
    ['POST', `/api/review/${pExisting.id}/back`, { version: 2 }],
    ['POST', '/api/review/check', {}]
  ]) {
    const reply = await f.http(path, { method, cookie: owner.browser, body })
    assert.deepEqual([reply.status, reply.data], [503, { error: 'photo-checking' }], `${method} ${path}`)
  }

  // While reconciling, release both the pass (saving pDuringReconcile) and the worker (step 4),
  // and trash pExisting in Immich! Both must wait on reconciled().
  immich.updatePhoto(pExisting.id, { isTrashed: true })
  releasePassSave.resolve()
  releaseStep4.resolve()
  await delay(50)

  // End reconcile: worker re-checks after reconciled(), sees pExisting is trashed -> marks gone;
  // pass completes its retry of saving pDuringReconcile!
  failPublish = false
  assert.equal((await pendingRestore).status, 200)
  await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner.browser })).data
    return rev.approving === 0 && rev.waiting === 1 && !rev.checking &&
      rev.recent.find(r => r.id === pExisting.id)?.state === 'gone'
  })
  assert.equal((await f.http('/api/photos', { cookie: owner.browser })).data.shown.length, 1, 'trashed photo was never added to photos')
  assert.equal((await f.http('/api/review', { cookie: owner.browser })).data.next[0].id, pDuringReconcile.id)
})

test('duplicate SHA-1 stale pages, two owners, Skipped pagination, cross-site writes, member isolation, hanging Immich, and prompt shutdown', { timeout: 25_000 }, async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const dupBytes = makeSyntheticJpeg('dup-sha1-pair')
  const copyA = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z', originalBytes: dupBytes })
  const copyB = immich.addPhoto({ createdAt: '2026-12-23T11:00:00.000Z', originalBytes: dupBytes })
  const racePhoto = immich.addPhoto({ createdAt: '2026-12-23T12:00:00.000Z' })
  const extraSkipped = []
  for (let i = 0; i < 62; i++) {
    extraSkipped.push(immich.addPhoto({ createdAt: Date.parse('2026-12-23T01:00:00.000Z') + i * 1000 }))
  }

  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner1 = photoActor()
  const member = photoActor()
  await seedPhotos(config, { count: 1, owner: owner1, member })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

  const reports = []
  let nowMs = REVIEW_BASE_TIME
  const control = await startControl(config, {
    now: () => nowMs,
    report: e => reports.push(e),
    convertPhoto: reviewConverter()
  })
  t.after(() => control.close())
  const f = client(control)

  // Add second owner.
  const inv = (await f.post('/api/invites', { role: 'owner' }, owner1.browser)).data
  const ck2 = (await f.post('/api/join-cookie', {})).cookie
  const join2 = await f.post('/api/join', { secret: inv.secret, name: 'Second owner' }, ck2)
  const devList = (await f.http('/api/devices', { cookie: owner1.browser })).data
  const w2 = devList.waiting.find(w => w.code === join2.data.code)
  await f.post('/api/joins/confirm', { id: w2.id, code: w2.code, name: 'Second owner' }, owner1.browser)
  const owner2 = { browser: ck2 }

  await waitUntil(async () => {
    const rev = (await f.http('/api/review', { cookie: owner1.browser })).data
    return rev.waiting === 64 && !rev.checking // 62 + racePhoto + 1 (deduped copyA/copyB)
  })

  // 1. Two IDs with one SHA-1: only copyB (newer) is on waiting list; copyA returns 409 review-changed with current.
  const staleCopy = await f.post(`/api/review/${copyA.id}/approve`, { version: 1 }, owner1.browser)
  assert.equal(staleCopy.status, 409)
  assert.equal(staleCopy.data.error, 'review-changed')
  assert.equal(staleCopy.data.current.id, copyA.id)

  // Skip copyB -> both copies leave waiting list; trying to skip copyA also returns 409 review-changed.
  assert.equal((await f.post(`/api/review/${copyB.id}/skip`, { version: 1 }, owner1.browser)).status, 200)
  const staleAfterSkip = await f.post(`/api/review/${copyA.id}/skip`, { version: 1 }, owner2.browser)
  assert.equal(staleAfterSkip.status, 409)
  assert.equal(staleAfterSkip.data.error, 'review-changed')

  // 2. Two owners racing on Approve vs Skip -> one wins, other gets 409 review-changed with current; invalid version -> 400.
  assert.deepEqual(
    [(await f.post(`/api/review/${racePhoto.id}/approve`, { version: 0 }, owner1.browser)).status,
     (await f.post(`/api/review/${racePhoto.id}/approve`, { version: 0 }, owner1.browser)).data],
    [400, { error: 'invalid-version' }]
  )
  const [r1, r2] = await Promise.all([
    f.post(`/api/review/${racePhoto.id}/approve`, { version: 1 }, owner1.browser),
    f.post(`/api/review/${racePhoto.id}/skip`, { version: 1 }, owner2.browser)
  ])
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409])
  const loser = r1.status === 409 ? r1 : r2
  assert.equal(loser.data.error, 'review-changed')
  assert.equal(loser.data.current.id, racePhoto.id)

  // 3. Skipped pagination: skip 61 more items (total >= 62 skipped), fetch page 1 (60) and page 2 via cursor.
  for (const photo of extraSkipped) {
    nowMs += 10
    assert.equal((await f.post(`/api/review/${photo.id}/skip`, { version: 1 }, owner1.browser)).status, 200)
  }
  const page1 = (await f.http('/api/review/skipped', { cookie: owner1.browser })).data
  assert.equal(page1.items.length, 60)
  assert.ok(page1.next)
  const page2 = (await f.http(`/api/review/skipped/${page1.next}`, { cookie: owner1.browser })).data
  assert.equal(page2.items.length, 3 + (r2.status === 200 ? 1 : 0))
  assert.equal(page2.next, null)

  // 4. Cross-site writes and bad/missing Origin refused on every review POST route.
  for (const [path, body] of [
    [`/api/review/${copyB.id}/approve`, { version: 2 }],
    [`/api/review/${copyB.id}/skip`, { version: 2 }],
    [`/api/review/${copyB.id}/back`, { version: 2 }],
    ['/api/review/check', {}]
  ]) {
    assert.equal((await f.post(path, body, owner1.browser, { Origin: 'https://evil.invalid' })).status, 403)
    assert.equal((await f.post(path, body, owner1.browser, { Origin: undefined })).status, 403)
    assert.equal((await f.post(path, body, owner1.browser, { Origin: control.origin.replace('localhost', 'sibling.localhost') })).status, 403)
    assert.equal((await f.post(path, body, owner1.browser, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  }

  // 5. Member is refused on every review route and sees no Immich IDs or key anywhere.
  for (const [method, path, body] of [
    ['GET', '/api/review', undefined],
    ['GET', '/api/review/skipped', undefined],
    ['GET', `/api/review/skipped/${page1.next}`, undefined],
    ['GET', `/api/review/${copyB.id}/preview`, undefined],
    ['GET', `/api/review/${copyB.id}/thumb`, undefined],
    ['POST', `/api/review/${copyB.id}/approve`, { version: 2 }],
    ['POST', `/api/review/${copyB.id}/skip`, { version: 2 }],
    ['POST', `/api/review/${copyB.id}/back`, { version: 2 }],
    ['POST', '/api/review/check', {}]
  ]) {
    const res = await f.http(path, { method, cookie: member.browser, body })
    assert.deepEqual([res.status, res.data], [403, { error: 'access-denied' }])
    assert.equal(res.text.includes(copyB.id), false)
    assert.equal(res.text.includes(immich.defaultKey), false)
  }
  assert.equal(JSON.stringify(reports).includes(immich.defaultKey), false)
  assert.equal(JSON.stringify(reports).includes(copyB.id), false)

  // 6. While fake Immich hangs endlessly, all other page routes keep answering promptly.
  const hangStarted = Promise.withResolvers()
  immich.addFault({ endpoint: 'search', type: 'endless', beforeHeaders: true, onStart: () => hangStarted.resolve() })
  immich.addFault({ endpoint: 'asset', type: 'endless', beforeHeaders: true })
  assert.equal((await f.post('/api/review/check', {}, owner1.browser)).status, 200)
  await hangStarted.promise
  const hangingPic = f.open(`/api/review/${copyB.id}/preview`, { cookie: owner1.browser })
  const hangingDone = assert.rejects(hangingPic.result)
  hangingPic.send()

  const startOther = performance.now()
  for (const path of ['/', '/review.js', '/api/session', '/api/photos', '/api/albums', '/api/settings', '/api/devices', '/api/review']) {
    const res = await f.http(path, { cookie: owner1.browser })
    assert.equal(res.status, 200, path)
  }
  assert.ok(performance.now() - startOther < 2000, 'other routes answered promptly while Immich hung')
  hangingPic.req.destroy()
  await hangingDone
})

test('stopping the server during a pass, a picture, and a download ends promptly and leaves no file in work/', { timeout: 20_000 }, async t => {
  for (const phase of ['pass', 'picture', 'download']) {
    await t.test(`stop during ${phase}`, async t => {
      const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
      t.after(() => immich.close())
      const photo = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z' })
      const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
      const owner = photoActor()
      await seedPhotos(config, { count: 0, owner })
      writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

      const entered = Promise.withResolvers()
      if (phase === 'pass') {
        immich.addFault({ endpoint: 'search', type: 'endless', beforeHeaders: true, onStart: () => entered.resolve() })
      }
      const control = await startControl(config, { now: () => REVIEW_BASE_TIME, convertPhoto: reviewConverter() })
      t.after(() => control.close())
      const f = client(control)

      let openCall
      if (phase === 'pass') {
        await entered.promise
      } else {
        await waitUntil(async () => (await f.http('/api/review', { cookie: owner.browser })).data.waiting === 1)
        const item = (await f.http('/api/review', { cookie: owner.browser })).data.next[0]
        if (phase === 'picture') {
          immich.addFault({ endpoint: 'preview', type: 'endless', beforeHeaders: true, onStart: () => entered.resolve() })
          openCall = f.open(`/api/review/${item.id}/preview`, { cookie: owner.browser })
          openCall.req.on('error', () => {})
          openCall.send()
          await entered.promise
        } else {
          immich.addFault({
            endpoint: 'original', type: 'endless', initialChunk: Buffer.from('partial-original-bytes'),
            onStart: () => entered.resolve()
          })
          assert.equal((await f.post(`/api/review/${item.id}/approve`, { version: item.version }, owner.browser)).status, 200)
          await entered.promise
          // Give downloadOriginal a moment to create and write its temp file in work/.
          await waitUntil(() => readdirSync(join(config.state, 'work')).some(name => name.startsWith('review-')))
        }
      }

      const start = performance.now()
      await control.close()
      const elapsed = performance.now() - start
      if (openCall) await assert.rejects(openCall.result).catch(() => {})
      assert.ok(elapsed < 2000, `close() during ${phase} took ${elapsed}ms`)
      assert.deepEqual(readdirSync(join(config.state, 'work')), [], `work/ must be empty after stopping during ${phase}`)
    })
  }
})

test('qr.js is served with the same content security policy and headers as control.js', async t => {
  const f = await fixture(t)
  const controlRes = await f.http('/control.js')
  const qrRes = await f.http('/qr.js')
  assert.equal(qrRes.status, 200)
  assert.equal(qrRes.headers['content-type'], controlRes.headers['content-type'])
  assert.equal(qrRes.headers['content-security-policy'], controlRes.headers['content-security-policy'])
  assert.equal(qrRes.headers['cache-control'], controlRes.headers['cache-control'])
  assert.equal(qrRes.headers['x-content-type-options'], 'nosniff')
  assert.match(qrRes.text, /export function encodeQR/)
})

test('named invites follow device-name rules, appear in overview, pre-fill via join-preview, and stop leaking when closed', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()

  // Invalid invite names are rejected with the same rules as device names
  for (const bad of ['\u200b', '\u2800', 'a'.repeat(65), 'bad\nname', 'bad\u202ename', 'half\ud83d', 123, {}]) {
    const reply = await f.post('/api/invites', { role: 'member', name: bad }, owner.browser)
    assert.equal(reply.status, 400)
    assert.deepEqual(reply.data, { error: 'invalid-name' })
  }

  // Blank or whitespace-only optional name becomes null
  const blank = await f.post('/api/invites', { role: 'member', name: '   ' }, owner.browser)
  assert.equal(blank.status, 200)
  assert.equal(blank.data.name, null)

  // Valid named invite is trimmed and stored
  const named = await f.post('/api/invites', { role: 'owner', name: "  Pat's phone  " }, owner.browser)
  assert.equal(named.status, 200)
  assert.equal(named.data.name, "Pat's phone")

  const devices = await f.http('/api/devices', { cookie: owner.browser })
  assert.equal(devices.status, 200)
  const namedRow = devices.data.invites.find(item => item.id === named.data.id)
  const blankRow = devices.data.invites.find(item => item.id === blank.data.id)
  assert.equal(namedRow.name, "Pat's phone")
  assert.equal(namedRow.role, 'owner')
  assert.equal(blankRow.name, null)

  // /api/join-preview returns the name without setting a cookie or using up the invite
  const preview = await f.post('/api/join-preview', { secret: named.data.secret })
  assert.equal(preview.status, 200)
  assert.equal(preview.cookie, undefined)
  assert.deepEqual(preview.data, { state: 'open', name: "Pat's phone" })

  // Active devices get 409 already-approved
  assert.equal((await f.post('/api/join-preview', { secret: named.data.secret }, owner.browser)).status, 409)

  // Cancelling stops leaking the invite name
  const toCancel = await f.post('/api/invites', { role: 'member', name: 'Guest tablet' }, owner.browser)
  assert.equal((await f.post('/api/invites/cancel', { id: toCancel.data.id }, owner.browser)).status, 200)
  const afterCancel = await f.post('/api/join-preview', { secret: toCancel.data.secret })
  assert.equal(afterCancel.status, 200)
  assert.deepEqual(afterCancel.data, { state: 'cancelled', name: null })

  // Approving (used) stops leaking the invite name
  const joined = await f.ask(named.data.secret, "Pat's phone")
  assert.equal(joined.status, 200)
  const list = await f.http('/api/devices', { cookie: owner.browser })
  assert.equal((await f.confirm(owner, list.data.waiting[0])).status, 200)
  const afterUse = await f.post('/api/join-preview', { secret: named.data.secret })
  assert.equal(afterUse.status, 200)
  assert.deepEqual(afterUse.data, { state: 'used', name: null })

  // Expiring stops leaking the invite name
  const toExpire = await f.post('/api/invites', { role: 'member', name: 'Kitchen tablet' }, owner.browser)
  f.advance(day)
  const afterExpire = await f.post('/api/join-preview', { secret: toExpire.data.secret })
  assert.equal(afterExpire.status, 200)
  assert.deepEqual(afterExpire.data, { state: 'expired', name: null })

  // Invalid secrets return 404 and are rate-limited in the failed-secret bucket
  const visitor = await f.cookie()
  for (let i = 0; i < 5; i++) {
    const miss = await f.post('/api/join-preview', { secret: token() }, visitor)
    assert.equal(miss.status, 404)
    assert.deepEqual(miss.data, { error: 'invalid-invite' })
  }
  const limited = await f.post('/api/join-preview', { secret: token() }, visitor)
  assert.equal(limited.status, 429)
  assert.deepEqual(limited.data, { error: 'slow-down' })
  // Joining draws on the same allowance, so checking first gives no extra guesses.
  assert.equal((await f.post('/api/join', { secret: token(), name: 'Test tablet' }, visitor)).status, 429)
})

test('member cannot create invites with or without a name and SQLite invites table stays unchanged', async t => {
  const f = await fixture(t)
  const owner = await f.firstOwner()
  const member = await f.addDevice(owner, 'member', 'Member phone')

  for (const payload of [
    { role: 'member' },
    { role: 'owner' },
    { role: 'member', name: "Pat's phone" },
    { role: 'owner', name: 'Second owner' }
  ]) {
    const reply = await f.post('/api/invites', payload, member.browser)
    assert.equal(reply.status, 403)
    assert.deepEqual(reply.data, { error: 'access-denied' })
  }
  const overview = await f.http('/api/devices', { cookie: owner.browser })
  assert.deepEqual(overview.data.invites, [])
})

test('invite names and rights migrate pre-change databases and support rollback to a pre-change server', async t => {
  const configs = configuration()
  mkdirSync(configs.state, { mode: 0o700 })
  const dbPath = join(configs.state, 'control.sqlite')
  const now = Date.now()
  const ownerToken = token()
  const ownerId = randomUUID()
  const legacySecret = token()
  const legacyInviteId = randomUUID()

  // 1. Seed a database using the exact pre-change schema (no `name` column on `invites`).
  const preDb = new DatabaseSync(dbPath)
  preDb.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      token_hash TEXT UNIQUE NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
      created INTEGER NOT NULL, last_seen INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE invites (
      id TEXT PRIMARY KEY, secret_hash TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      purpose TEXT NOT NULL CHECK (purpose IN ('normal', 'first-owner', 'replace-owner')),
      target_device TEXT REFERENCES devices(id), inviter TEXT REFERENCES devices(id),
      created INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open', 'used', 'cancelled'))
    ) STRICT;
    CREATE TABLE joins (
      id TEXT PRIMARY KEY, invite TEXT NOT NULL REFERENCES invites(id),
      token_hash TEXT NOT NULL, name TEXT NOT NULL, code TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'declined')),
      created INTEGER NOT NULL, UNIQUE (invite, token_hash)
    ) STRICT;
    CREATE INDEX recent_codes ON joins(created, code);
    CREATE UNIQUE INDEX waiting_codes ON joins(code) WHERE state = 'waiting';
    CREATE UNIQUE INDEX waiting_tokens ON joins(token_hash) WHERE state = 'waiting';
    CREATE TABLE events (
      id INTEGER PRIMARY KEY, actor TEXT REFERENCES devices(id), action TEXT NOT NULL,
      device TEXT REFERENCES devices(id), photo TEXT, created INTEGER NOT NULL
    ) STRICT;
  `)
  preDb.prepare("INSERT INTO devices VALUES (?, 'Primary owner', 'owner', ?, 'active', ?, ?)").run(ownerId, hash(ownerToken), now, now)
  const memberToken = token()
  preDb.prepare("INSERT INTO devices VALUES (?, 'Earlier member', 'member', ?, 'active', ?, ?)").run(randomUUID(), hash(memberToken), now, now)
  preDb.prepare("INSERT INTO invites (id, secret_hash, role, purpose, target_device, inviter, created, expires, state) VALUES (?, ?, 'member', 'normal', NULL, ?, ?, ?, 'open')")
    .run(legacyInviteId, hash(legacySecret), ownerId, now, now + day)
  preDb.close()
  chmodSync(dbPath, 0o600)

  // 2. Start the new server against the pre-change DB -> migrates cleanly and creates a named invite.
  const upgraded = await startControl(configs, { now: () => now })
  let upgradedOpen = true
  t.after(() => upgradedOpen && upgraded.close())
  const c1 = client(upgraded)
  const ownerCookie = '__Host-hafa=' + ownerToken
  const devList1 = await c1.http('/api/devices', { cookie: ownerCookie })
  assert.equal(devList1.status, 200)
  assert.equal(devList1.data.invites.length, 1)
  assert.equal(devList1.data.invites[0].id, legacyInviteId)
  assert.equal(devList1.data.invites[0].name, null)
  // Members from before the switches keep what they could do, and open invites promise the same.
  assert.deepEqual(devList1.data.invites[0].rights, ['tv-apps'])
  assert.deepEqual(devList1.data.devices.map(item => [item.role, item.rights]).sort(), [
    ['member', ['tv-apps']], ['owner', ['photos', 'uploads', 'tv', 'games']]
  ])

  const namedInvite = await c1.post('/api/invites', { role: 'owner', name: "Pat's phone" }, ownerCookie)
  assert.equal(namedInvite.status, 200)
  assert.equal(namedInvite.data.name, "Pat's phone")
  await upgraded.close()
  upgradedOpen = false

  // 3. Roll back: open the exact same database using pre-change DDL and queries (no `name` column referenced).
  const rolledBackDb = new DatabaseSync(dbPath)
  try {
    rolledBackDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY, secret_hash TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
        purpose TEXT NOT NULL CHECK (purpose IN ('normal', 'first-owner', 'replace-owner')),
        target_device TEXT REFERENCES devices(id), inviter TEXT REFERENCES devices(id),
        created INTEGER NOT NULL, expires INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'used', 'cancelled'))
      ) STRICT;
    `)
    // Pre-change overview query
    const open = rolledBackDb.prepare(`
      SELECT invites.id, invites.role, invites.expires FROM invites
      JOIN devices ON devices.id = invites.inviter
      WHERE invites.purpose = 'normal' AND invites.state = 'open'
        AND invites.expires > ? AND devices.state = 'active' AND devices.role = 'owner'
      ORDER BY invites.created DESC, invites.id
    `).all(now)
    assert.equal(open.length, 2)

    // Pre-change 9-column INSERT (omits `name`)
    const rollbackInviteId = randomUUID()
    const rollbackSecret = token()
    rolledBackDb.prepare(`
      INSERT INTO invites (id, secret_hash, role, purpose, target_device, inviter, created, expires, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')
    `).run(rollbackInviteId, hash(rollbackSecret), 'member', 'normal', null, ownerId, now, now + day)

    // Pre-change SELECT * lookup works on both the named invite and the rollback-created invite
    const namedRow = rolledBackDb.prepare('SELECT * FROM invites WHERE secret_hash = ?').get(hash(namedInvite.data.secret))
    const rollbackRow = rolledBackDb.prepare('SELECT * FROM invites WHERE secret_hash = ?').get(hash(rollbackSecret))
    assert.equal(namedRow.id, namedInvite.data.id)
    assert.equal(rollbackRow.id, rollbackInviteId)
    assert.equal(rollbackRow.name, null)

    // Pre-change join + approve works against the named invite created before rollback
    const joinerToken = token()
    const joinId = randomUUID()
    rolledBackDb.prepare("INSERT INTO joins VALUES (?, ?, ?, ?, ?, 'waiting', ?)")
      .run(joinId, namedRow.id, hash(joinerToken), "Pat's phone", '4321', now)
    rolledBackDb.prepare("UPDATE invites SET state = 'used' WHERE id = ?").run(namedRow.id)
    rolledBackDb.prepare("UPDATE joins SET state = 'approved' WHERE id = ?").run(joinId)
    rolledBackDb.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen) VALUES (?, ?, ?, ?, 'active', ?, ?)")
      .run(randomUUID(), "Pat's phone", namedRow.role, hash(joinerToken), now, now)
  } finally {
    rolledBackDb.close()
  }

  // 4. Re-upgrade: new server opens the DB written by the rolled-back server cleanly.
  const reupgraded = await startControl(configs, { now: () => now })
  t.after(() => reupgraded.close())
  const c2 = client(reupgraded)
  const devList2 = await c2.http('/api/devices', { cookie: ownerCookie })
  assert.equal(devList2.status, 200)
  assert.equal(devList2.data.devices.length, 3)
  assert.equal(devList2.data.invites.length, 2) // legacyInviteId + rollbackInviteId
  assert.ok(devList2.data.invites.every(item => item.name === null))
  // Whoever the older server approved could open apps and write messages there, no more and no less.
  const earlier = (await c2.http('/api/session', { cookie: '__Host-hafa=' + memberToken })).data
  assert.deepEqual([earlier.role, earlier.rights], ['member', ['tv-apps']])
})

test('GET /api/review?current=<id> is owner-only, strict on query syntax, and 409 current reports mine', { timeout: 20_000 }, async t => {
  const immich = await createFakeImmich({ now: REVIEW_BASE_TIME })
  t.after(() => immich.close())
  const p1 = immich.addPhoto({ createdAt: '2026-12-23T10:00:00.000Z' })
  const p2 = immich.addPhoto({ createdAt: '2026-12-23T10:01:00.000Z' })

  const config = photoConfiguration({ immichAddress: immich.address, immichFrom: REVIEW_START })
  const owner1 = photoActor()
  const member = photoActor()
  await seedPhotos(config, { count: 0, owner: owner1, member })
  writeFileSync(join(config.state, 'immich-key'), immich.defaultKey, { mode: 0o600 })

  const control = await startControl(config, { now: () => REVIEW_BASE_TIME, convertPhoto: reviewConverter() })
  t.after(() => control.close())
  const f = client(control)

  const inv = (await f.post('/api/invites', { role: 'owner' }, owner1.browser)).data
  const ck2 = (await f.post('/api/join-cookie', {})).cookie
  const join2 = await f.post('/api/join', { secret: inv.secret, name: 'Second owner' }, ck2)
  const devList = (await f.http('/api/devices', { cookie: owner1.browser })).data
  const w2 = devList.waiting.find(w => w.code === join2.data.code)
  await f.post('/api/joins/confirm', { id: w2.id, code: w2.code, name: 'Second owner' }, owner1.browser)
  const owner2 = { browser: ck2 }

  await waitUntil(async () => (await f.http('/api/review', { cookie: owner1.browser })).data.waiting === 2)

  // Valid current query returns current object for owner; nonexistent UUID returns current: null.
  const waitingRes = await f.http(`/api/review?current=${p1.id}`, { cookie: owner1.browser })
  assert.equal(waitingRes.status, 200)
  assert.deepEqual(waitingRes.data.current, { id: p1.id, state: 'waiting', version: 1, mine: false, waiting: true })

  const missingUuid = '00000000-0000-4000-8000-000000000099'
  const missingRes = await f.http(`/api/review?current=${missingUuid}`, { cookie: owner1.browser })
  assert.equal(missingRes.status, 200)
  assert.equal(missingRes.data.current, null)

  // Owners only: member and signed-out get 403.
  assert.equal((await f.http(`/api/review?current=${p1.id}`, { cookie: member.browser })).status, 403)
  assert.equal((await f.http(`/api/review?current=${p1.id}`)).status, 403)

  // Strict query validation: reject empty, unknown keys, extra keys, duplicate keys, uppercase, percent-encoding, and queries on other routes.
  for (const badPath of [
    '/api/review?',
    '/api/review?other=1',
    '/api/review?current=',
    '/api/review?current=not-a-uuid',
    `/api/review?current=${p1.id.toUpperCase()}`,
    `/api/review?current=${p1.id}&extra=1`,
    `/api/review?current=${p1.id}&current=${p2.id}`,
    `/api/review?current=%${p1.id.charCodeAt(0).toString(16)}${p1.id.slice(1)}`,
    `/api/photos?current=${p1.id}`
  ]) {
    const res = await f.http(badPath, { cookie: owner1.browser })
    assert.equal(res.status, 404, `expected 404 for ${badPath}, got ${res.status}`)
  }

  // Owner1 skips p1: current.mine is true for owner1, false for owner2; 409 current.mine matches each owner.
  assert.equal((await f.post(`/api/review/${p1.id}/skip`, { version: 1 }, owner1.browser)).status, 200)
  assert.deepEqual((await f.http(`/api/review?current=${p1.id}`, { cookie: owner1.browser })).data.current, {
    id: p1.id, state: 'skipped', version: 2, mine: true, waiting: false
  })
  assert.deepEqual((await f.http(`/api/review?current=${p1.id}`, { cookie: owner2.browser })).data.current, {
    id: p1.id, state: 'skipped', version: 2, mine: false, waiting: false
  })

  const ownConflict = await f.post(`/api/review/${p1.id}/approve`, { version: 1 }, owner1.browser)
  assert.equal(ownConflict.status, 409)
  assert.equal(ownConflict.data.current.mine, true)

  const otherConflict = await f.post(`/api/review/${p1.id}/approve`, { version: 1 }, owner2.browser)
  assert.equal(otherConflict.status, 409)
  assert.equal(otherConflict.data.current.mine, false)
})
