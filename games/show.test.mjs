// The page that draws a running game for the TV's video: when it's there, who gets in, and that nothing of it stays.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { accessSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { configFromEnv, startGames } from './server.mjs'
import { CAMERA_NUMBERS, createShow, showLine, tvSaid } from './show.mjs'
import { CHROME, launchStageChrome, sweepStageProfiles } from './stage-chrome.mjs'
import { openCamera, playBodyRound, PEOPLE } from './test-body.mjs'
import { hide } from './test-hidden.mjs'
import { playShow } from './test-show.mjs'
import { startTable } from './table.mjs'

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

function setUp(t, { player, holes, ...options } = {}) {
  const lines = [], { chromes, launch } = pretendChrome(options)
  const show = createShow({ modules, player, holes, report: line => lines.push(line), launch })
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

test('closed in the very moment it starts, it lets go, and the next one comes', async t => {
  const { lines, chromes, show } = setUp(t)
  for (let n = 1; n <= 3; n++) {
    show.published(room('lantern'), tvView(n, 'ready'))
    await until(() => lines.filter(line => line === 'gamesShow:lantern:start').length === n, 'the start')
    show.published(room(null), {})
  }
  show.published(room('lantern'), tvView(4, 'ready'))
  await until(() => chromes.at(-1)?.url && !chromes.at(-1).isGone, 'the next one', 5_000)
  assert.equal(chromes.filter(chrome => !chrome.isGone).length, 1)
})

// The page of that Chrome has drawn its first picture.
const firstPicture = ({ url }) => fetch(url + 'said', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin }, body: '{"ready":5}' }).then(res => res.status)
const alive = chromes => chromes.filter(chrome => !chrome.isGone).length

test('warming up is one Chrome until its first picture, with no game and nothing for the TV, and the next game has its own', async t => {
  const { lines, chromes, show } = setUp(t)
  show.published(room(null), tvView(1))
  show.warm()
  show.warm()
  await until(() => chromes[0]?.url, 'the page')
  const events = await listen(t, chromes[0].url + 'feed')
  await until(() => events.length, 'a title to draw')
  assert.equal(events[0].data.step, 'ready')
  assert.deepEqual([show.watching(), show.offer(), show.said({ round: 1, delay: 5 })], [false, {}, false])
  show.published(room(null), tvView(2)) // They choose, and it goes on.
  assert.equal(alive(chromes), 1)
  assert.equal(await firstPicture(chromes[0]), 204)
  await until(() => chromes[0].isGone, 'the end of it')
  assert.deepEqual(lines.map(line => line.replace(/\d+$/, 'N')), ['gamesShow:warm:start', 'gamesShow:warm:ready:painter=5:ms=N', 'gamesShow:warm:end:ms=N'])
  show.published(room('lantern'), tvView(3, 'ready'))
  await until(() => chromes[1]?.url, 'the page of the game')
  assert.equal(await firstPicture(chromes[1]), 204)
  assert.deepEqual([chromes.length, alive(chromes)], [2, 1])
})

test('a game that is opened while it warms up has that Chrome, and keeps it', async t => {
  const { lines, chromes, show } = setUp(t)
  show.warm()
  await until(() => chromes[0]?.url, 'the page')
  const events = await listen(t, chromes[0].url + 'feed')
  show.published(room('lantern'), tvView(7, 'ready'))
  await until(() => events.at(-1)?.data.stageNumber === 7, 'the title of the game')
  assert.equal(await firstPicture(chromes[0]), 204)
  show.published(room('lantern'), tvView(8, 'play'))
  await until(() => events.at(-1)?.data.stageNumber === 8, 'the run')
  assert.deepEqual([show.watching(), chromes.length, alive(chromes)], [true, 1, 1])
  assert.ok(lines.includes('gamesShow:lantern:start') && lines.some(line => line.startsWith('gamesShow:lantern:ready:')))
})

test('warming up ends with the games, and whatever is wrong with it is nothing to the next game', async t => {
  for (const how of ['closed', 'nobody', 'broken', 'leaving']) {
    const { chromes, show } = setUp(t, { leaves: how !== 'leaving' })
    show.warm()
    await until(() => chromes[0]?.url, 'the page')
    if (how === 'closed') show.published({ status: 'closed', game: null }, { viewer: 'tv', status: 'closed' })
    else if (how === 'nobody') show.published(null, {})
    else if (how === 'broken') { chromes[0].options.onGone(); chromes[0].child.emit('gone') }
    else await firstPicture(chromes[0])
    const began = performance.now()
    if (how !== 'leaving') await until(() => chromes[0].isGone, how)
    show.published(room('lantern'), tvView(1, 'ready'))
    await until(() => chromes[1]?.url, 'the page of the game')
    assert.deepEqual([chromes.length, alive(chromes)], [2, 1], how)
    assert.ok(performance.now() - began < 900, 'a game doesn\'t wait until the other one has left by itself')
    await show.close()
    assert.equal(alive(chromes), 0)
  }
})

test('the games open on the TV: that warms up once, unless every game with a painter is hidden, and it ends with them', async t => {
  const hidden = hide(...modules.filter(({ manifest }) => manifest.stage).map(({ manifest }) => manifest.id))
  t.after(hidden.remove)
  for (const [dir, showsHidden, warm] of [[MODULES_DIR, false, 1], [hidden.dir, true, 1], [hidden.dir, false, 0]]) {
    const { chromes, launch } = pretendChrome(), lines = []
    const house = await startTvServer({ moduleDirs: [dir], config: { stage: '720' }, report: line => lines.push(line), options: { showsHidden, showOptions: { launch } } })
    t.after(() => house.close())
    assert.equal(chromes.length, 0) // Not when the service starts.
    assert.equal((await house.sign('focus')).status, 200)
    house.matched()
    await until(() => lines.includes('gamesRoomOpened'), 'the games')
    if (warm) await until(() => chromes[0]?.url, 'the page')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(chromes.length, warm)
    await house.sign('End game')
    await until(() => alive(chromes) === 0 && lines.includes('gamesRoomClosed'), 'nothing of it to be left')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(chromes.length, warm)
  }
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
  assert.equal(await get('modules/lantern/look/painter.js'), 200)
  assert.equal(await get('painting/pier.js'), 200)
  for (const path of ['modules/lantern/look/studio.js', 'modules/lantern/rules.mjs', 'modules/lantern/game.json', 'painting/three-entry.mjs', '/', '/feed', `/${'0'.repeat(48)}/`]) assert.equal(await get(path), 404, path)
  const port = new URL(url).port, { request } = await import('node:http')
  const asked = host => new Promise((resolve, reject) => request(url, { headers: { Host: host } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject).end())
  assert.equal(await asked(`127.0.0.1:${port}`), 200)
  assert.equal(await asked(`games.example.test:${port}`), 404)
})

// The painter builds its world for one pace, and that takes more than a second. So it hears the pace in its very first view, while the
// title stands there, and never another one: whoever changes it gets it with the next game, on a new page.
test('the painter is told the pace in its first view and it never changes, also when the family picks another one between two runs', async t => {
  const { chromes, show } = setUp(t)
  const table = await startTable({ folder: new URL('./modules/lantern/', import.meta.url), players: 1, options: { pace: 'easy' } })
  const publish = () => show.published(table.room.getState(), table.view())
  const tell = command => assert.equal(table.room.dispatch(command, table.room.getState().lastNow).ok, true)
  for (const [n, pace, after] of [[0, 'easy', 'standard'], [1, 'standard', 'easy']]) {
    publish()
    await until(() => chromes[n]?.url, 'the page')
    const views = await listen(t, chromes[n].url + 'feed')
    await until(() => views.length, 'its first view')
    openCamera(table)
    for (const step of ['meet', 'play', 'rest']) {
      assert.equal(table.state().step, step)
      if (step === 'rest') tell({ type: 'set-up', game: 'lantern', key: 'pace', value: after })
      publish()
      await until(() => views.at(-1).data.step === step, step)
      if (step !== 'rest') playBodyRound(table, { a: PEOPLE.stand })
    }
    assert.equal(views[0].data.step, 'ready')
    assert.deepEqual(new Set(views.map(({ data }) => data.pace)), new Set([pace]))
    tell({ type: 'stop-game', tokenHash: 'token-p1', game: 'lantern', stage: table.room.getState().stageNumber })
    publish()
    table.again()
  }
})

test('what the page says is a line of whole numbers or nothing, and a painter that breaks is closed until the game is opened again', async t => {
  assert.equal(showLine({ ready: 2100 }), 'ready:painter=2100')
  assert.match(showLine({ run: Array.from({ length: 30 }, (_, i) => i) }),
    /^run:pictures=0:fps10=1:.*:behind=14:encode=15:encode95=16:encodeMost=17:filled=18:left=19:full=20:fullMost=21:refused=22:keyWaits=23:asked=24:keys=25:rate=26:queue95=27:queueMost=28:turns=29$/)
  assert.match(showLine({ camera: CAMERA_NUMBERS.map((_, i) => i) }), /^camera:drawn=0:without=1:pictures10=2:pictures10End=3:looks10=4:looks10End=5:age=6:.*:lines=15$/)
  for (const said of [{ camera: [1] }, { camera: CAMERA_NUMBERS.map(() => -1) }, null, {}, { ready: 'soon' }, { ready: -1 }, { ready: 1.5 }, { run: [1] }, { run: Array(30).fill('x') }]) assert.equal(showLine(said), null)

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

const SDP = 'v=0\r\na=candidate:1 1 udp 100 made-up.local 39001 typ host\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
test('the page\'s offer waits for the TV, the TV\'s answer goes to the page once, and again to a page whose line was away', async t => {
  const { chromes, show } = setUp(t)
  assert.deepEqual(show.offer(), {})
  assert.equal(show.answer({ n: 1, sdp: SDP }, '192.0.2.9'), false)
  show.published(room('lantern'), tvView(1, 'ready'))
  await until(() => chromes[0]?.url, 'the page')
  const { url } = chromes[0], { origin } = new URL(url)
  const offer = (body, from = origin) => fetch(url + 'offer', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: from }, body: JSON.stringify(body) }).then(res => res.status)
  assert.equal(await offer({ n: 1, sdp: SDP }, 'http://elsewhere.test'), 404)
  for (const body of [{ sdp: SDP }, { n: 'x', sdp: SDP }, { n: 1, sdp: 'hello' }, { n: 1 }]) assert.equal(await offer(body), 404)
  assert.equal(await offer({ n: 1, sdp: SDP }), 204)
  const { n, sdp } = show.offer()
  assert.equal(n, 1)
  assert.match(sdp, /udp 100 127\.0\.0\.1 39001 typ host/)
  const events = await listen(t, url + 'feed')
  await until(() => show.watching(), 'the stream')
  assert.equal(show.answer({ n: 2, sdp: SDP }, '192.0.2.9'), false)
  assert.equal(show.answer({ n: 1, sdp: 'hello' }, '192.0.2.9'), false)
  assert.equal(show.answer({ n: 1, sdp: SDP }, '192.0.2.9'), true)
  assert.equal(show.answer({ n: 1, sdp: SDP }, '192.0.2.9'), false)
  assert.deepEqual(show.offer(), {})
  await until(() => events.some(({ event }) => event === 'answer'), 'the answer')
  assert.match(events.at(-1).data.sdp, /udp 100 192\.0\.2\.9 39001 typ host/)
  const again = await listen(t, url + 'feed')
  await until(() => again.length === 2, 'both again')
  assert.deepEqual(again.map(({ event }) => event), ['view', 'answer'])
})

test('the offer may be for two lines, and say what a demo wants of the TV\'s player, and the page says when it hears nothing from the TV', async t => {
  const { chromes, show } = setUp(t, { player: 'wait', holes: [700, 1500] }), heard = []
  show.onTv(said => heard.push(said))
  show.published(room('lantern'), tvView(1, 'ready'))
  await until(() => chromes[0]?.url, 'the page')
  const { url } = chromes[0], { origin } = new URL(url)
  const post = (route, body) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) }).then(res => res.status)
  assert.match(await (await fetch(url)).text(), /<body [^>]*data-holes="700,1500"/)
  const spare = SDP.replace('39001', '39002')
  assert.equal(await post('offer', { n: 1, sdp: SDP, spare }), 204)
  const offer = show.offer()
  assert.match(offer.sdp, / 39001 typ host/)
  assert.match(offer.spare, /udp 100 127\.0\.0\.1 39002 typ host/)
  assert.equal(offer.player, 'wait')
  const events = await listen(t, url + 'feed')
  await until(() => show.watching(), 'the stream')
  assert.equal(show.answer({ n: 1, sdp: SDP, spare }, '192.0.2.9'), true)
  await until(() => events.some(({ event }) => event === 'answer'), 'the answer')
  assert.match(events.at(-1).data.spare, /udp 100 192\.0\.2\.9 39002 typ host/)
  assert.deepEqual([await post('said', { round: 1, silent: true }), await post('said', { round: 1, silent: false }), await post('said', { round: 1, silent: 1 }), await post('said', { silent: true })], [204, 204, 400, 400])
  assert.deepEqual(heard, [{ round: 1, silent: true }, { round: 1, silent: false }])
  assert.equal(show.said({ round: 1, silent: true }), false) // That's for the page alone to say.
})

test('what the TV says of its video is a delay, a standstill or one of four words, and the log has nothing else', async t => {
  const { lines, chromes, show } = setUp(t), heard = []
  show.onTv(said => heard.push(said))
  for (const wrong of [null, {}, { round: 1 }, { round: 'x', delay: 1 }, { round: 1, delay: 401 }, { round: 1, delay: -1 }, { round: 1, delay: 1.5 }, { round: 1, still: 1 }, { round: 1, word: 'a name' }, { round: 1, delay: 3, word: 'gone' }, { round: 1, name: 'x' }]) assert.equal(tvSaid(wrong), null)
  assert.equal(show.said({ round: 1, delay: 200 }), false) // No game.
  show.published(room('lantern'), tvView(1, 'play'))
  await until(() => chromes[0]?.url, 'the page')
  const all = [{ round: 1, word: 'shown' }, { round: 1, delay: 230 }, { round: 1, delay: 310 }, { round: 1, delay: 250 }, { round: 1, still: true }, { round: 1, word: 'still' }]
  for (const one of all) assert.equal(show.said(one), true)
  assert.equal(show.said({ round: 1, word: 'a name' }), false)
  assert.deepEqual(heard, all)
  show.onTv(() => false) // The round that it names isn't on.
  assert.deepEqual([{ round: 9, delay: 200 }, { round: 9, still: true }, { round: 9, word: 'shown' }].map(one => show.said(one)), [false, false, true])
  assert.equal(lines.at(-1), 'gamesShow:lantern:tv:shown') // And none of that delay.
  assert.deepEqual(lines.filter(line => line.includes(':tv:')), ['gamesShow:lantern:tv:shown', 'gamesShow:lantern:tv:still:delay=250:most=310', 'gamesShow:lantern:tv:shown'])
  // Why it was lost: no new picture, the same moment in each, or no line.
  const has = [0, 740, 2, 3, 1, 1, 0]
  for (const [rule, lost] of [['picture', [1_840, 1_840, ...has]], ['moment', [16, 1_810, ...has]], ['line', [16, 20, ...has]]]) {
    assert.equal(show.said({ round: 1, lost }), true)
    assert.equal(lines.at(-1), `gamesShow:lantern:tv:lost:rule=${rule}:picture=${lost[0]}:moment=${lost[1]}:reserve=0:packet=740:whole=2:missing=3:paused=1:asked=1:givenUp=0`)
  }
  assert.equal(show.said({ round: 1, stood: [1_480, 1_390, 65, 0, 1, 1] }), true)
  assert.equal(lines.at(-1), 'gamesShow:lantern:tv:stood:ms=1480:silent=1390:after=65:dry=0:braked=1:shown=1')
  for (const stood of [[1], [1, 2, 3, 0, 1, -1], 'x']) assert.equal(tvSaid({ round: 1, stood }), null)
  for (const lost of [[1], [1_040, 1_040, ...has, 1], [1_040, 1_040, ...has.slice(1), 'x'], 'picture']) assert.equal(tvSaid({ round: 1, lost }), null)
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

test('at a start the profiles of a server that is gone are taken away, and nobody else\'s', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-sweep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gone = spawn(process.execPath, ['-e', '0'])
  await new Promise(resolve => gone.once('exit', resolve))
  const stays = [`hafa-stage-${process.pid}-Ab`, `hafa-stage-${process.ppid}-Ab`, 'hafa-stage-Ab', 'hafa-browser-1-Ab', 'somebody']
  for (const name of [`hafa-stage-${gone.pid}-Ab/Default`, ...stays]) mkdirSync(join(dir, name), { recursive: true })
  assert.equal(await sweepStageProfiles(dir), 1)
  assert.deepEqual(readdirSync(dir).sort(), stays.sort())
  assert.equal(await sweepStageProfiles(join(dir, 'nowhere')), 0)
})

test('a server draws nothing unless it is told how high, and that is 1080 or 720', async () => {
  assert.equal(configFromEnv({}).stage, undefined)
  assert.equal(configFromEnv({ HAFA_GAMES_STAGE: '720' }).stage, '720')
  for (const stage of ['', '4320', 'on']) await assert.rejects(startGames({ screen: 'tv', socketPath: '/nowhere/games.sock', stage }), /HAFA_GAMES_STAGE must be 1080 or 720/)
})

// What a household does, with the real Chrome of this Mac. The tests on Linux have neither Chrome there nor Metal.
const hasChrome = (() => { try { accessSync(CHROME); return process.platform === 'darwin' } catch { return false } })()
test('when the server is killed, its Chrome ends too, and the next start takes the profile', { skip: !hasChrome, timeout: 50_000 }, async t => {
  // A folder of its own: any other server that starts in the same one meanwhile takes the profile too.
  const before = process.env.TMPDIR, own = mkdtempSync(join(tmpdir(), 'p-'))
  process.env.TMPDIR = own
  t.after(() => {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    rmSync(own, { recursive: true, force: true })
  })
  const script = `import { launchStageChrome } from ${JSON.stringify(new URL('./stage-chrome.mjs', import.meta.url).href)}
    const { child } = await launchStageChrome({ renders: false }); console.log(child.pid); setInterval(() => {}, 1000)`
  const server = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
  const chrome = Number(await new Promise(resolve => server.stdout.once('data', resolve)))
  t.after(() => { try { process.kill(chrome, 'SIGKILL') } catch {} })
  const mine = () => readdirSync(tmpdir()).find(name => name.startsWith(`hafa-stage-${server.pid}-`))
  await until(() => mine() && existsSync(join(tmpdir(), mine(), 'Default')), 'the profile')
  server.kill('SIGKILL')
  await until(() => { try { process.kill(chrome, 0); return false } catch { return true } }, 'the end of its Chrome')
  assert.ok(mine())
  await until(() => { void sweepStageProfiles(); return !mine() }, 'the profile to go')
})
test('opened on a phone, the real painter draws its first picture, and is gone with the game', { skip: !hasChrome, timeout: 50_000 }, async t => {
  const lines = [], pids = []
  const house = await startTvServer({ moduleDirs: [MODULES_DIR], config: { stage: '720' }, report: line => lines.push(line), options: { showsHidden: true, showOptions: { onProcess: pid => pids.push(pid) } } })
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
  const here = setInterval(() => void call(origin, '/api/here', { headers, body: { connection: connection() } }).catch(() => {}), 2_000) // Or a slow start loses the phone.
  t.after(() => clearInterval(here))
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

// The real server, its signed TV page with the video, a pretend camera, and the stage killed in the middle of a run, or only its Wi-Fi away.
const isHome = hasChrome && Object.values(networkInterfaces()).flat().some(one => one.family === 'IPv4' && !one.internal)
test('a hole of 1.3 s in the Wi-Fi leaves the video where it is, and after one of 2.5 s it is back in two, on a TV whose player needs a second of video', { skip: !isHome, timeout: 110_000 }, async t => {
  const { video, said, wrong, holes } = await playShow({ height: 720, line: { delay: 2 }, holes: [[3, 1_300], [8, 2_500]], seconds: 14, log: () => {} })
  t.diagnostic(JSON.stringify({ holes, video, said }))
  const [short, long] = holes
  assert.deepEqual([wrong.tv, short.took, long.took.map(([what]) => what)], [[], [], ['canvas', 'video']])
  assert.ok(short.stood[1] < 1_300 + 1_000, JSON.stringify(short))
  assert.ok(long.took[1][1] < 2_500 + 2_000, JSON.stringify(long))
  assert.match(said.find(line => line.includes(':tv:lost:')), /:tv:lost:rule=picture:picture=[12]\d\d\d:.*:packet=[1-9]\d\d+:/) // Nothing came, so it's not the player's fault.
  assert.match(said.find(line => line.includes(':tv:stood:')), /:tv:stood:ms=\d+:silent=\d+:after=\d+:dry=[01]:braked=[01]:shown=1$/)
})

for (const [count, journey] of [[1, true], [2, false]]) {
  test(journey ? 'a lost run, its result and the next run are one video, and when its Chrome dies the canvas goes on' : 'two people in the video when its Chrome dies: nobody is hit for it', { skip: !isHome, timeout: 110_000 }, async t => {
    const seen = await playShow({ count, journey, height: 720, kill: 5, seconds: 8, log: () => {} })
    t.diagnostic(JSON.stringify({ ...seen, said: undefined }))
    assert.deepEqual(seen.wrong, [])
    assert.deepEqual(seen.took, ['video', 'canvas'])
    assert.ok(seen.startedAt[0] < 60, 'people had it long before they ran')
    if (journey) { // OK while the fall isn't on the glass yet does nothing, and neither do the words for it come too early.
      assert.ok(seen.early.glass < seen.early.rest, JSON.stringify(seen.early))
      assert.deepEqual({ ...seen.early, glass: null }, { rest: seen.early.rest, glass: null, words: 'Games', wordsAt: seen.early.rest, stayed: true })
      assert.ok(seen.marks.again)
    }
    assert.ok(seen.canvasAfterMs < 3_000, seen.canvasAfterMs)
    const blindMs = seen.canvasAfterMs - seen.lastPictureAfterMs + 800
    assert.ok(seen.hitsAfterMs.every(ms => ms < 0 || ms > blindMs), JSON.stringify(seen.hitsAfterMs))
    assert.equal(seen.step, 'play')
    assert.ok(seen.drawnAfter > 30)
    assert.ok(seen.said.some(line => /^gamesShow:lantern:tv:(still|gone):delay=\d+:most=\d+$/.test(line)), seen.said.join('\n'))
  })
}
