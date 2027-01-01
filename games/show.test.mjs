// The page that draws a running game for the TV's video: when it's there, who gets in, and that nothing of it stays.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { accessSync } from 'node:fs'
import test from 'node:test'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { configFromEnv, startGames } from './server.mjs'
import { createShow, showLine } from './show.mjs'
import { CHROME, launchStageChrome } from './stage-chrome.mjs'

const { modules } = await loadModules([MODULES_DIR])
const tvView = (stageNumber, step) => ({ code: 'ABCD', players: [{ name: 'Made Up' }], stageNumber, panel: { step } })
const room = game => ({ status: game ? 'playing' : 'lobby', game: game && { kind: game } })

// Instead of Chrome: says what it was opened with, and goes when it's told.
function pretendChrome({ leaves = true } = {}) {
  const chromes = []
  const launch = async options => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('gone') })
    const chrome = { child, options, url: null, isGone: false, exited: new Promise(resolve => child.once('gone', () => { chrome.isGone = true; resolve() })) }
    chrome.pipe = { open: async url => { chrome.url = url }, close: async () => { if (leaves) child.emit('gone') } }
    chromes.push(chrome)
    return chrome
  }
  return { chromes, launch }
}

function setUp(t, options) {
  const lines = [], { chromes, launch } = pretendChrome(options)
  const show = createShow({ modules, report: line => lines.push(line), launch })
  t.after(() => show.close())
  return { lines, chromes, show }
}

// The events of a stream, as they come.
async function listen(t, url) {
  const stop = new AbortController(), events = []
  t.after(() => stop.abort())
  const res = await fetch(url, { signal: stop.signal })
  void (async () => {
    let text = ''
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      text += chunk
      const parts = text.split('\n\n')
      text = parts.pop()
      for (const part of parts) {
        const [, id, event, data] = /^id: (\d+)\nevent: (\w+)\ndata: (.*)$/s.exec(part) ?? []
        if (event) events.push({ id: Number(id), event, data: JSON.parse(data) })
      }
    }
  })().catch(() => {})
  return events
}

test('only a game with a painter has one, from when it opens until it closes, and never two at once', async t => {
  const { lines, chromes, show } = setUp(t)
  show.published(room('reach'), tvView(1, 'ready'))
  show.published(room(null), tvView(2))
  show.published(null, { viewer: 'tv', status: 'closed' })
  assert.equal(chromes.length, 0)
  show.published(room('lantern'), tvView(3, 'ready'))
  await until(() => chromes[0]?.url, 'the page')
  show.published(room('lantern'), tvView(4, 'play'))
  show.published(room(null), tvView(5))
  show.published(room('lantern'), tvView(6, 'ready'))
  assert.equal(chromes.length, 1)
  await until(() => chromes[1]?.url, 'the second page')
  assert.equal(chromes[0].isGone, true)
  assert.notEqual(chromes[0].url, chromes[1].url)
  await show.close()
  assert.equal(chromes[1].isGone, true)
  assert.deepEqual(lines.map(line => line.replace(/\d+$/, 'N')), Array(2).fill(['gamesShow:lantern:start', 'gamesShow:lantern:end:ms=N']).flat())
  show.published(room('lantern'), tvView(7, 'ready'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(chromes.length, 2)
})

test('a Chrome that stays is killed', async t => {
  const { chromes, show } = setUp(t, { leaves: false })
  show.published(room('lantern'), tvView(1, 'ready'))
  await until(() => chromes[0]?.url, 'the page')
  await show.close()
  assert.equal(chromes[0].isGone, true)
})

test('the page gets the view without names and then every picture in order, and only it gets in', async t => {
  const { chromes, show } = setUp(t)
  let joined = 0
  show.onWatcher(() => { joined++; show.picture('scene', '{"t":1}') })
  show.published(room('lantern'), tvView(1, 'play'))
  await until(() => chromes[0]?.url, 'the page')
  const { url } = chromes[0], get = (path, options) => fetch(new URL(path, url), options).then(res => res.status)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/)
  assert.equal(show.watching(), false)
  const events = await listen(t, url + 'feed')
  await until(() => show.watching(), 'the stream')
  show.picture('frame', '{"t":2}')
  show.published(room('lantern'), tvView(2, 'rest'))
  await until(() => events.length === 4, 'four events')
  assert.deepEqual(events.map(({ event, data }) => [event, data]), [
    ['view', { step: 'play', stageNumber: 1 }], ['scene', { t: 1 }], ['frame', { t: 2 }], ['view', { step: 'rest', stageNumber: 2 }]])
  assert.ok(events.every(({ id }) => Math.abs(Date.now() - id) < 60_000))
  assert.equal(joined, 1)

  const page = await fetch(url)
  assert.match(page.headers.get('content-security-policy'), /^default-src 'none'; script-src 'self'; connect-src 'self';/)
  for (const [, file] of (await page.text()).matchAll(/src="([^"]+)"/g)) assert.equal(await get(file), 200, file)
  assert.equal(await get('game/look/painter.js'), 200)
  for (const path of ['game/look/studio.js', 'game/rules.mjs', 'game/game.json', '/', '/feed', `/${'0'.repeat(48)}/`]) assert.equal(await get(path), 404, path)
  const port = new URL(url).port, { request } = await import('node:http')
  const asked = host => new Promise((resolve, reject) => request(url, { headers: { Host: host } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject).end())
  assert.equal(await asked(`127.0.0.1:${port}`), 200)
  assert.equal(await asked(`games.example.test:${port}`), 404)
})

test('what the page says is a line of whole numbers or nothing, and a painter that breaks is closed until the game is opened again', async t => {
  assert.equal(showLine({ ready: 2100 }), 'ready:painter=2100')
  assert.match(showLine({ run: Array.from({ length: 15 }, (_, i) => i) }), /^run:pictures=0:fps10=1:.*:behind=14$/)
  for (const said of [null, {}, { ready: 'soon' }, { ready: -1 }, { ready: 1.5 }, { run: [1] }, { run: Array(15).fill('x') }]) assert.equal(showLine(said), null)

  const { lines, chromes, show } = setUp(t)
  show.published(room('lantern'), tvView(1, 'ready'))
  await until(() => chromes[0]?.url, 'the page')
  const { url } = chromes[0], { origin } = new URL(url)
  const say = (said, from = origin) => fetch(url + 'said', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: from }, body: JSON.stringify(said) }).then(res => res.status)
  assert.equal(await say({ ready: 5 }), 204)
  assert.equal(await say({ ready: 'a name' }), 400)
  assert.equal(await say({ ready: 5 }, 'http://elsewhere.test'), 404)
  assert.equal(await say({ broke: true }), 204)
  await until(() => lines.some(line => line.includes(':end:')), 'the end')
  show.published(room('lantern'), tvView(2, 'play'))
  show.picture('frame', '{}')
  assert.equal(chromes.length, 1)
  assert.deepEqual(lines.map(line => line.replace(/\d+$/, 'N')), ['start', 'ready:painter=5:ms=N', 'painter-error', 'end:ms=N'].map(line => `gamesShow:lantern:${line}`))
  show.published(room(null), tvView(3))
  show.published(room('lantern'), tvView(4, 'ready'))
  await until(() => chromes.length === 2, 'the next try')
})

test('without Chrome there is one line, and the game goes on', async t => {
  const lines = []
  const show = createShow({ modules, report: line => lines.push(line), chrome: '/nowhere/chrome', launch: launchStageChrome })
  t.after(() => show.close())
  show.published(room('lantern'), tvView(1, 'ready'))
  await until(() => lines.some(line => line.includes(':end:')), 'the end')
  assert.equal(lines.length, 3)
  assert.match(lines[1], /^gamesShow:lantern:chrome-(unavailable|gone)$/)
})

test('a server draws nothing unless it is told how high, and that is 1080 or 720', async () => {
  assert.equal(configFromEnv({}).stage, undefined)
  assert.equal(configFromEnv({ HAFA_GAMES_STAGE: '720' }).stage, '720')
  for (const stage of ['', '4320', 'on']) await assert.rejects(startGames({ screen: 'tv', socketPath: '/nowhere/games.sock', stage }), /HAFA_GAMES_STAGE must be 1080 or 720/)
})

// What a household does, with the real Chrome of this Mac. The tests on Linux have neither Chrome there nor Metal.
const hasChrome = (() => { try { accessSync(CHROME); return process.platform === 'darwin' } catch { return false } })()
test('opened on a phone, the real painter draws its first picture, and is gone with the game', { skip: !hasChrome, timeout: 50_000 }, async t => {
  const lines = [], pids = []
  const house = await startTvServer({ moduleDirs: [MODULES_DIR], config: { stage: '720' }, report: line => lines.push(line), options: { showOptions: { onProcess: pid => pids.push(pid) } } })
  t.after(() => house.close())
  await house.sign('focus')
  house.matched()
  const { hub, origin } = house.games, state = () => hub.getRoom()?.getState()
  await until(state, 'the room')
  const beats = setInterval(() => void house.sign('pulse').catch(() => {}), 2_000)
  t.after(() => clearInterval(beats))
  const session = await call(origin, '/api/session', { body: {} })
  const headers = { Cookie: session.headers['set-cookie'][0].split(';')[0] }
  assert.equal((await call(origin, '/api/join', { headers, body: { code: state().code, avatar: state().avatars[0] } })).status, 200)
  const phone = await call(origin, '/api/stream', { method: 'GET', headers })
  t.after(() => phone.destroy())
  let text = ''
  phone.on('data', chunk => { text += chunk }).on('error', () => {})
  const connection = () => /"connection":"([^"]+)"/.exec(text)?.[1]
  await until(connection, "the phone's line")
  const command = body => call(origin, '/api/do', { headers, body: { connection: connection(), ...body } })
  const started = await command({ type: 'start-game', game: 'lantern', stage: state().stageNumber })
  assert.equal(started.status, 200, String(started.bytes))
  await until(() => lines.some(line => /gamesShow:lantern:(ready|chrome|painter-error)/.test(line)), 'the first picture')
  assert.ok(lines.some(line => /^gamesShow:lantern:ready:painter=\d+:ms=\d+$/.test(line)), lines.join('\n'))
  assert.equal((await command({ type: 'end-games' })).status, 200)
  await until(() => lines.some(line => line.startsWith('gamesShow:lantern:end')), 'the end')
  assert.equal(pids.length, 1)
  assert.throws(() => process.kill(pids[0], 0), { code: 'ESRCH' })
  assert.equal(lines.some(line => line.endsWith('profile-cleanup')), false)
})
