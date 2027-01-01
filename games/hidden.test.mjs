// A game with `"shelf": false` is in the repo and on the server, and for the family it isn't there: every door, one by one.
// No game is hidden now, so here Lantern Run is, in a copy of the games (test-hidden.mjs).

import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { before, after } from 'node:test'
import { loadContent } from './content.mjs'
import { siteFiles } from './far/site.mjs'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules, onShelf } from './modules.mjs'
import { loadPartyAssets } from './party.mjs'
import { DEFAULT_SCREEN_DIR } from './server.mjs'
import { hide } from './test-hidden.mjs'

const copy = hide('lantern')
const { modules, rejected } = await loadModules([copy.dir])
const hidden = modules.filter(module => !onShelf(modules).includes(module)).map(({ manifest }) => manifest.id)
const has = value => hidden.filter(id => new RegExp(`\\b${id}\\b`).test(typeof value === 'string' ? value : JSON.stringify(value)))

let house, dir, phone
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hh-'))
  const controlDir = join(dir, 'c')
  mkdirSync(controlDir)
  chmodSync(controlDir, 0o750)
  // This house has played it, most of all and last: a game that was on the shelf once, or a file from elsewhere.
  writeFileSync(join(dir, 'people.json'), JSON.stringify({ v: 1, people: [], tonight: { at: 0, in: [] }, last: [], played: { lantern: [99, 99], golf: [2, 5] } }))
  house = await startTvServer({ moduleDirs: [copy.dir], config: { stage: '720', stateDir: dir, controlDir } })
  await house.sign('focus')
  house.matched()
  await until(() => house.games.hub.getRoom(), 'the room')
  const { origin } = house.games, { code, avatars } = state()
  const session = await call(origin, '/api/session', { body: {} })
  const headers = { Cookie: session.headers['set-cookie'][0].split(';')[0] }
  assert.equal((await call(origin, '/api/join', { headers, body: { code, avatar: avatars[0] } })).status, 200)
  const stream = await call(origin, '/api/stream', { method: 'GET', headers })
  phone = { text: '', headers, stream }
  stream.on('data', chunk => { phone.text += chunk }).on('error', () => {})
  await until(() => /"connection":"([^"]+)"/.test(phone.text), "the phone's line")
})
after(async () => {
  phone?.stream.destroy()
  await house?.close()
  rmSync(dir, { recursive: true, force: true })
  copy.remove()
})

const state = () => house.games.hub.getRoom().getState()
const control = (path, body) => new Promise((resolve, reject) => {
  const bytes = body && Buffer.from(JSON.stringify(body))
  request({ socketPath: house.games.controlSocket, method: body ? 'POST' : 'GET', path, headers: bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {} }, res => {
    let text = ''
    res.on('data', chunk => { text += chunk }).on('end', () => resolve({ status: res.statusCode, text }))
  }).on('error', reject).end(bytes)
})

test('no game of the family is hidden, and in the copy one is', async () => {
  const { modules: real } = await loadModules([MODULES_DIR])
  assert.deepEqual(real.filter(module => !onShelf(real).includes(module)).map(({ manifest }) => manifest.id), [])
  assert.deepEqual([hidden, rejected], [['lantern'], []])
  assert.deepEqual(modules.map(({ manifest }) => manifest.id), real.map(({ manifest }) => manifest.id))
})

test('it is in no list, also when it was played most and last: the TV, a phone, the family\'s page and its shelf, party mode, the page far away', async () => {
  const tv = house.games.hub.getRoom().view({ role: 'tv' })
  assert.deepEqual(has(tv), [])
  const again = games => games.filter(game => game.again).map(({ id }) => id)
  assert.deepEqual([tv.setup.chosen, again(tv.setup.games)], ['golf', ['golf']], '"Again?" has the other one')
  assert.deepEqual(has(phone.text), [])
  const [now, shelf] = [await control('/state'), await control('/shelf')]
  assert.deepEqual([now.status, shelf.status], [200, 200])
  assert.ok(JSON.parse(shelf.text).games.length === onShelf(modules).length + 2)
  assert.deepEqual(again(JSON.parse(shelf.text).games), ['golf'])
  assert.deepEqual(has(now.text + shelf.text), [])
  assert.equal(state().settings.lantern, undefined)
  assert.equal(state().games.has('lantern'), false)
  const { art } = loadContent()
  assert.deepEqual(has([...loadPartyAssets({ screenDir: DEFAULT_SCREEN_DIR, art, modules: onShelf(modules) }).keys()]), [])
  assert.deepEqual(has([...siteFiles({ art, modules: onShelf(modules) }).keys()]), [])
})

test('its files are on no address', async () => {
  const { manifest, files } = modules.find(({ manifest }) => manifest.id === 'lantern')
  assert.ok(files.phone.size > 1 && files.tv.size > 1 && manifest.icon)
  for (const path of files.phone.keys()) assert.equal((await call(house.games.origin, path, { method: 'GET', headers: phone.headers })).status, 404, path)
  for (const path of files.tv.keys()) assert.equal((await call(house.games.screenOrigin, path, { method: 'GET' })).status, 404, path)
  assert.equal((await call(house.games.screenOrigin, '/games/reef/screen.js', { method: 'GET' })).status, 200)
})

test('a phone cannot choose, set or start it by name', async () => {
  const connection = /"connection":"([^"]+)"/.exec(phone.text)[1]
  const ask = body => call(house.games.origin, '/api/do', { headers: phone.headers, body: { connection, stage: state().stageNumber, ...body } })
  for (const body of [{ type: 'choose-game', game: 'lantern' }, { type: 'set-option', game: 'lantern', key: 'pace', value: 'easy' }, { type: 'start-game', game: 'lantern' }]) {
    const { status, data } = await ask(body)
    assert.ok(status >= 400 && data.error, body.type)
  }
  assert.equal((await ask({ type: 'choose-game', game: 'reef' })).status, 200)
  assert.deepEqual([state().status, state().settings.chosen], ['lobby', 'reef'])
})

test('the family\'s page cannot either, and nothing in the room itself', async () => {
  const where = { room: state().id, stage: state().stageNumber }
  for (const [path, body] of [['/choose', {}], ['/set', { key: 'pace', value: 'easy' }], ['/start', where], ['/play', where]]) {
    const { status } = await control(path, { game: 'lantern', ...body })
    assert.ok(status >= 400, path)
  }
  for (const command of [{ type: 'choose', game: 'lantern' }, { type: 'operator-start', game: 'lantern', stage: where.stage }, { type: 'operator-play', game: 'lantern', stage: where.stage }]) assert.equal(house.games.hub.dispatch(command).ok, false, command.type)
  assert.deepEqual([state().status, state().settings.chosen], ['lobby', 'reef'])
})

test('the TV may not even sign its name', async () => {
  assert.equal((await house.sign('Choose reef')).status, 200)
  assert.equal((await house.sign('Play lantern 1')).status, 404)
  assert.equal(state().status, 'lobby')
})
