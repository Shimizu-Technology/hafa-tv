// A demo of Lantern Run on the TV: what arms it, that it's the real thing with nobody in front of it, and that it's never in
// anybody's way.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, describe } from 'node:test'
import { createDemo } from './demo.mjs'
import { loadContent } from './content.mjs'
import { HOST, call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { demo } from './modules/lantern/pilot.mjs'
import { stagePlan } from './stage-plan.mjs'
import { openBrowser } from './test-browser.mjs'
import { hide } from './test-hidden.mjs'

const PLAN = { show: 'lantern', seconds: 10 }
// The same games, and the one of the demo is hidden: that's what a demo is for, before a game is ready.
const hidden = hide('lantern')
after(hidden.remove)

// What the family's page does, over its real socket.
const LENGTH = { game: 'match', key: 'length', value: 'short' }
const familySets = (tv, change) => new Promise((resolve, reject) => {
  const req = request({ socketPath: tv.games.controlSocket, method: 'POST', path: '/set', headers: { 'Content-Type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode) })
  req.on('error', reject).end(JSON.stringify(change))
})

// The real server and its signed TV, without a browser. `chromes` are what it would have started.
async function house(t, { plan = PLAN, hasChrome = true, isSigned = true, isHidden = false, ...config } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'demo-')), controlDir = mkdtempSync('/tmp/demo-'), lines = [], chromes = []
  const launch = async options => {
    if (!hasChrome) throw new Error('made up')
    const child = Object.assign(new EventEmitter(), { kill: () => { child.emit('gone'); options.onGone() } })
    const chrome = { child, url: null, isGone: false, exited: new Promise(resolve => child.once('gone', () => { chrome.isGone = true; resolve() })) }
    chrome.pipe = { open: async url => { chrome.url = url }, close: async () => child.emit('gone') }
    chromes.push(chrome)
    return chrome
  }
  const arm = given => writeFileSync(join(stateDir, 'tv-stage.once'), JSON.stringify([given]), { mode: 0o600 })
  if (plan) arm(plan)
  chmodSync(controlDir, 0o750)
  const tv = await startTvServer({ moduleDirs: [isHidden ? hidden.dir : MODULES_DIR], config: { stateDir, controlDir, ...config }, report: line => lines.push(line), options: { showOptions: { launch } } })
  const beats = setInterval(() => { if (isSigned) void tv.sign('pulse').catch(() => {}) }, 2_000) // Or a real page does.
  t.after(async () => { clearInterval(beats); await tv.close(); for (const dir of [stateDir, controlDir]) rmSync(dir, { recursive: true, force: true }) })
  const says = pattern => lines.find(line => pattern.test(line))
  return { ...tv, lines, chromes, stateDir, controlDir, arm, says,
    async open() {
      assert.equal((await tv.sign('focus')).status, 200)
      tv.matched()
      await until(() => says(/^games(Demo:start|RoomOpened)$/), 'the TV to be known')
      return (await tv.sign('pulse')).data
    },
    // What the TV's page hears: the newest view, and how often each thing came.
    async listen(key) {
      const stream = await call(tv.games.screenOrigin, `/stream/${key}`, { method: 'GET' })
      const heard = { view: null, steps: [], frames: 0, isOver: false }
      let text = ''
      stream.on('data', chunk => {
        const parts = (text += chunk).split('\n\n')
        text = parts.pop()
        for (const part of parts) {
          const [, event, data] = /^event: (\w+)\ndata: (.*)$/s.exec(part) ?? []
          if (event === 'frame') heard.frames++
          if (event !== 'state') continue
          heard.view = JSON.parse(data)
          const { step } = heard.view.panel ?? {}
          if (step && heard.steps.at(-1) !== step) heard.steps.push(step)
        }
      }).on('end', () => { heard.isOver = true }).on('close', () => { heard.isOver = true }).on('error', () => {})
      t.after(() => stream.destroy())
      return heard
    },
    // The TV's page says that the video is on its screen.
    async shows(key, heard) {
      await until(() => heard.view?.panel?.step === 'ready', 'the title')
      assert.equal((await call(tv.games.screenOrigin, `/video/${key}/said`, { body: { round: heard.view.stageNumber, word: 'shown' } })).status, 200)
    } }
}

const TV_OPEN = 'tv-open' // Beside the control socket: tv-open.mjs.
test('this Mac is told that the games are open on the TV: not before it signed in, in a demo too, and not with the photos or after the server', { timeout: 60_000 }, async t => {
  for (const plan of [null, PLAN]) {
    const tv = await house(t, { plan }), path = join(tv.controlDir, TV_OPEN), { isOpen } = tv.games.screenController
    await tv.sign('focus')
    assert.equal(isOpen(), false)
    tv.matched()
    await until(() => existsSync(path), 'the file')
    assert.equal(isOpen(), true)
    tv.tell({ type: 'gone' })
    await until(() => !existsSync(path), 'the file to go')
    assert.equal(isOpen(), false)
  }
  const tv = await house(t, { plan: null })
  await tv.open()
  await until(() => existsSync(join(tv.controlDir, TV_OPEN)), 'the file')
  await tv.games.close()
  assert.equal(existsSync(join(tv.controlDir, TV_OPEN)), false)
  const measuring = await house(t, { plan: { seconds: 5 } })
  await measuring.sign('focus')
  measuring.matched()
  await until(() => measuring.says(/^gamesStage:start/), 'the measuring')
  assert.equal(measuring.games.screenController.isOpen(), false)
})

test('the marker for a demo is one part alone, with its own few options', () => {
  assert.deepEqual(stagePlan('[{"show":"lantern","seconds":60,"people":1,"pace":"standard"}]'), { demo: { show: 'lantern', seconds: 60, people: 1, pace: 'standard', level: null, height: 1080, kill: null, sound: false, early: null, holes: [], player: null } })
  assert.deepEqual(stagePlan('[{"show":"lantern","people":2,"kill":18,"height":720,"sound":true,"early":120,"level":4}]').demo, { show: 'lantern', seconds: 60, people: 2, pace: 'standard', level: 4, height: 720, kill: 18, sound: true, early: 120, holes: [], player: null })
  const { holes, player } = stagePlan('[{"show":"shapes","holes":[300,1500],"player":"wait"}]').demo
  assert.deepEqual([holes, player], [[300, 1500], 'wait'])
  for (const wrong of ['[{"show":"lantern"},{"seconds":5}]', '[{"seconds":5},{"show":"lantern"}]', '[{"show":"lantern","seconds":61}]', '[{"show":"lantern","seconds":9}]', '[{"show":"lantern","people":3}]',
    '[{"show":"../x"}]', '[{"show":"lantern","behind":150}]', '[{"show":"lantern","kill":0}]', '[{"show":"lantern","sound":"on"}]', '[{"show":"lantern","early":301}]', '[{"show":"lantern","early":-1}]', '[{"show":"lantern","height":1440}]',
    '[{"show":"lantern","level":0}]', '[{"show":"lantern","level":13}]', '[{"show":"lantern","level":"4"}]',
    '[{"show":"lantern","holes":700}]', '[{"show":"lantern","holes":[]}]', '[{"show":"lantern","holes":[20]}]', '[{"show":"lantern","holes":[1,2,3,4,5,6,7,8]}]', '[{"show":"lantern","player":"x"}]']) assert.equal(stagePlan(wrong), null, wrong)
  assert.equal(Array.isArray(stagePlan('[{"seconds":5}]')), true) // The measuring is as ever.
})

test('whatever breaks while it begins, at any point: stop() takes away all there is', { timeout: 60_000 }, async () => {
  const content = await loadContent(), { modules } = await loadModules([MODULES_DIR], { packs: content.packsById })
  // First in this file, so that no port is open.
  const servers = () => process.getActiveResourcesInfo().filter(one => one === 'TCPServerWrap').length
  let broke = 0
  for (const what of ['now', 'random', 'report']) for (let nth = 1, isWhole = false; !isWhole; nth++) {
    let calls = 0, isStarting = true
    const chromes = [], fault = run => (...args) => { if (isStarting && ++calls === nth) throw new Error('made up'); return run(...args) }
    const given = { now: () => performance.now(), random: Math.random, report() {} }
    const launch = async ({ onGone }) => {
      const chrome = { isGone: false, child: new EventEmitter() }
      chrome.exited = new Promise(resolve => { chrome.end = () => { chrome.isGone = true; resolve() } })
      chrome.child.kill = () => { chrome.end(); onGone() }
      chrome.pipe = { open: async () => {}, close: async () => chrome.end() }
      chromes.push(chrome)
      return chrome
    }
    let run = null
    const one = { ...given, [what]: fault(given[what]) }
    try {
      run = createDemo({ plan: stagePlan(JSON.stringify([PLAN])).demo, module: modules.find(({ manifest }) => manifest.id === 'lantern'), content, over() {}, showOptions: { launch }, ...one })
      run.start()
      isWhole = true
    } catch { broke++ }
    isStarting = false
    if (nth % 3 === 0) await new Promise(resolve => setTimeout(resolve, 20)) // The stage is further on by then.
    await run?.stop()
    assert.ok(chromes.every(({ isGone }) => isGone), `${what} ${nth}`)
    assert.ok([undefined, 'closed'].includes(run?.hub?.getRoom()?.getState().status) , `${what} ${nth}`)
  }
  assert.ok(broke > 10, `${broke} places`)
  await until(() => servers() === 0, 'every port to be closed', 5_000)
})

// Mostly waiting, so side by side.
describe('a demo', { concurrency: 3 }, () => {
  test('the whole demo: title, hello, run and result with a made-up person, nobody can find it, one line says how it went, and then the photos', { timeout: 60_000 }, async t => {
    const tv = await house(t, { isHidden: true, plan: { ...PLAN, level: 3 } })
    const reply = await tv.open()
    assert.equal(existsSync(join(tv.stateDir, 'tv-stage.once')), false) // Once.
    assert.equal(reply.quiet, true)
    const heard = await tv.listen(reply.stream)
    const page = await call(tv.games.screenOrigin, '/', { method: 'GET' })
    assert.match(String(page.bytes), /stage-show-tv\.js/)
    for (const path of ['/games/lantern/screen.js', '/games/lantern/look/title.jpg']) assert.equal((await call(tv.games.screenOrigin, path, { method: 'GET' })).status, 200, path)
    await until(() => heard.view?.panel?.step === 'ready', 'the title')
    await tv.shows(reply.stream, heard)
    // As far as anybody else knows, no game is open.
    assert.equal(tv.games.hub.getRoom(), null)
    const session = await call(tv.games.origin, '/api/session', { body: {} })
    const headers = { Cookie: session.headers['set-cookie'][0].split(';')[0] }
    assert.deepEqual([session.data.open, (await call(tv.games.origin, '/api/join', { headers, body: { code: heard.view.code, avatar: 'fox' } })).status], [false, 410])
    await until(() => tv.said.some(({ type }) => type === 'finish'), 'the photos', 50_000)
    assert.deepEqual(heard.steps.filter(one => one !== 'camera'), [ // A very slow computer may be late for the title.
      'ready', 'meet', 'play', 'rest'])
    assert.ok(heard.frames > 300, heard.frames)
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:done:ms=\d+:people=1:height=1080:painter=none:video=\d+:told=none:lost=no:score=\d+$/)
    assert.match(tv.says(/^gamesLanternRound/), /^gamesLanternRound:\[\[.*\]\]:3,0,standard$/) // Which level it was, how much kinder, and the pace.
    assert.ok(Number(/score=(\d+)/.exec(tv.says(/^gamesDemo:lantern/))[1]) > 0, 'they really ran')
    assert.ok(tv.says(/^tvFinishSent:demo-done$/))
    await until(() => tv.chromes.length === 1 && tv.chromes[0].isGone && tv.says(/^gamesShow:lantern:end/), 'nothing of it to be left')
    assert.equal(tv.games.hub.getRoom(), null)
  })

  test('two people, and the stage is killed: the run goes on', { timeout: 60_000 }, async t => {
    const tv = await house(t, { plan: { ...PLAN, people: 2, kill: 1, pace: 'easy' } }), { stream } = await tv.open(), heard = await tv.listen(stream)
    await tv.shows(stream, heard)
    await until(() => tv.says(/^gamesShow:lantern:chrome-gone$/), 'the kill', 30_000)
    const { frames } = heard
    await until(() => heard.frames > frames + 30, 'the run to go on')
    assert.deepEqual([heard.view.panel.step, heard.view.panel.people], ['play', 2])
    await tv.sign('End game')
    await until(() => tv.says(/^tvFinishSent:demo-end$/), 'Back to end it')
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:left:/)
  })

  test('without a video on the TV there is no demo: none at all, or a stage that was ready and is gone before', { timeout: 90_000 }, async t => {
    for (const isGone of [true, false]) {
      const tv = await house(t), began = performance.now(), { stream } = await tv.open(), heard = await tv.listen(stream)
      await until(() => tv.chromes.length === 1 && tv.chromes[0].url, 'the stage')
      const { url } = tv.chromes[0]
      // Its page has drawn its first picture.
      await new Promise((resolve, reject) => request(`${url}said`, { method: 'POST', headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' } }, res => { res.resume(); resolve() }).on('error', reject).end('{"ready":5}'))
      await until(() => tv.says(/^gamesShow:lantern:ready/), 'its first picture')
      if (isGone) tv.chromes[0].child.kill()
      await until(() => tv.says(/^tvFinishSent/), 'the photos', 30_000)
      assert.equal(tv.says(/^tvFinishSent/), 'tvFinishSent:demo-broken')
      assert.ok(performance.now() - began < (isGone ? 5_000 : 30_000))
      assert.equal(heard.steps.includes('play'), false) // No run began without it.
      await until(() => tv.chromes[0].isGone, 'its Chrome to end')
    }
  })

  test('a demo is silent unless its plan says so, and only then it may say how early the sound is', { timeout: 60_000 }, async t => {
    for (const [more, quiet, early] of [[{}, true, undefined], [{ early: 90 }, true, undefined], [{ sound: true }, undefined, undefined], [{ sound: true, early: 90 }, undefined, 90]]) {
      const tv = await house(t, { plan: { ...PLAN, ...more } }), reply = await tv.open()
      assert.deepEqual([reply.demo, reply.quiet, reply.early], [true, quiet, early], JSON.stringify(more))
    }
  })

  test('whatever anybody wants of the games ends it at once: a key or an arrow on the TV, or the family\'s page', { timeout: 60_000 }, async t => {
    for (const [ask, isHidden] of [['key', true], ['page', true], ['move', true], ['key', false]]) {
      const tv = await house(t, { isHidden }), { stream } = await tv.open(), heard = await tv.listen(stream)
      await until(() => heard.view?.panel?.step === 'ready', 'the title')
      if (ask === 'page') assert.equal(await familySets(tv, LENGTH), 200)
      const reply = await tv.sign({ key: 'Pause lantern', page: 'pulse', move: 'move' }[ask])
      assert.notEqual(reply.data.stream, stream)
      assert.equal(reply.data.quiet, undefined) // And the games have their sounds.
      await until(() => heard.isOver, 'the demo to be gone')
      assert.equal(tv.games.hub.getRoom().getState().status, 'lobby')
      const games = await tv.listen(reply.data.stream)
      await until(() => games.view?.status === 'lobby', 'the games')
      assert.equal(games.view.panel, undefined)
      assert.equal(JSON.stringify(games.view).includes('lantern'), !isHidden) // On the shelf it's one of the games there, and nothing more.
      assert.equal(tv.says(/^tvFinishSent/), undefined)
      assert.ok(tv.says(/^gamesDemo:lantern:left:/))
      await until(() => tv.chromes.every(chrome => chrome.isGone), 'its Chrome to end')
    }
  })

  test('a choice on the family\'s page comes first, before the TV opens and while it signs in, and the demo never comes later', { timeout: 60_000 }, async t => {
    for (const when of ['armed', 'opening', 'signing in']) {
      const tv = await house(t, { plan: null }), mark = join(tv.stateDir, 'tv-stage.once')
      tv.tell({ type: 'gone' }) // The one that every house begins with.
      await until(() => tv.says(/^tvAttemptGone$/), 'no TV')
      tv.arm(PLAN)
      if (when === 'armed') assert.equal(await familySets(tv, LENGTH), 200)
      tv.tell({ type: 'open', attempt: '2'.repeat(32), tv: '127.0.0.1' })
      await until(() => tv.said.some(({ type, attempt }) => type === 'armed' && attempt === '2'.repeat(32)), 'the TV service')
      if (when === 'opening') assert.equal(await familySets(tv, LENGTH), 200)
      assert.equal((await tv.sign('focus')).status, 200)
      if (when === 'signing in') assert.equal(await familySets(tv, LENGTH), 200)
      tv.tell({ type: 'matched', attempt: '2'.repeat(32) })
      await until(() => tv.says(/^games(Demo:start|RoomOpened)$/), 'the TV to be known')
      assert.deepEqual([tv.says(/^gamesDemo/), existsSync(mark), tv.chromes.length], ['gamesDemo:cancelled', false, 0], when)
      const { status, settings } = tv.games.hub.getRoom().getState()
      assert.deepEqual([status, settings.chosen, settings.options.match.length], ['lobby', 'match', 'short'], when)
    }
  })

  test('a measuring that\'s armed isn\'t the family\'s business', async t => {
    const tv = await house(t, { plan: { seconds: 5 } })
    tv.arm({ seconds: 5 }) // The first one went with the TV that opened.
    assert.equal(await familySets(tv, LENGTH), 200)
    assert.equal(existsSync(join(tv.stateDir, 'tv-stage.once')), true)
  })

  test('the title of a hidden game is for the signed-in TV alone', async t => {
    const tv = await house(t, { isHidden: true }), title = async () => (await call(tv.games.screenOrigin, '/games/lantern/look/title.jpg', { method: 'GET' })).status
    assert.equal(await title(), 404) // Its page is there, and nobody has signed in.
    assert.equal((await call(tv.games.screenOrigin, '/games/lantern/screen.js', { method: 'GET' })).status, 200) // The page needs this one to begin.
    assert.equal((await tv.sign('focus')).status, 200)
    assert.equal(await title(), 404)
    tv.matched()
    await until(() => tv.says(/^gamesDemo:start$/), 'the TV to be known')
    assert.equal(await title(), 200)
    await tv.sign('End game')
    assert.equal(await title(), 404)
  })

  test('an error in it ends the demo and nothing else', { timeout: 60_000 }, async t => {
    const { player } = demo
    t.after(() => { demo.player = player })
    demo.player = plan => (plan.seconds === 11 ? () => { throw new Error('made up') } : player(plan)) // The others play beside it.
    const tv = await house(t, { plan: { ...PLAN, seconds: 11 } }), { stream } = await tv.open()
    await tv.shows(stream, await tv.listen(stream))
    await until(() => tv.says(/^tvFinishSent:demo-broken$/), 'the photos')
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:broken:/)
  })

  test('never while the games are open, with or without somebody in them', { timeout: 60_000 }, async t => {
    for (const isEmpty of [true, false]) {
      const tv = await house(t, { plan: null })
      await tv.open()
      const { code, avatars } = tv.games.hub.getRoom().getState()
      const session = await call(tv.games.origin, '/api/session', { body: {} })
      if (!isEmpty) assert.equal((await call(tv.games.origin, '/api/join', { headers: { Cookie: session.headers['set-cookie'][0].split(';')[0] }, body: { code, avatar: avatars[0] } })).status, 200)
      tv.arm(PLAN)
      tv.tell({ type: 'open', attempt: '2'.repeat(32), tv: '127.0.0.1' })
      await until(() => tv.says(/^gamesDemo:/), 'the word')
      assert.deepEqual([tv.says(/^gamesDemo:/), existsSync(join(tv.stateDir, 'tv-stage.once')), tv.chromes.length], ['gamesDemo:busy', false, 0])
    }
  })
})

// On a clock of its own, so that it's the same however busy the computer is: a cold Chrome, and the video as late as it may be.
test('a video that takes its time still has its demo, with the whole run of 60 s and its card, and the end is a hard one', { timeout: 60_000 }, async t => {
  const content = await loadContent(), { modules } = await loadModules([MODULES_DIR], { packs: content.packsById }), module = modules.find(({ manifest }) => manifest.id === 'lantern')
  const launch = async () => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('gone') })
    return { child, exited: new Promise(resolve => child.once('gone', resolve)), pipe: { open: async () => {}, close: async () => child.emit('gone') } }
  }
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  for (const isShown of [true, false]) {
    let time = 0, ended = null
    const lines = []
    const steps = new Map(), run = createDemo({ plan: stagePlan('[{"show":"lantern","seconds":60}]').demo, module, content, now: () => time, random: () => 0.5, report: line => lines.push(line), over: word => { ended = [word, time] }, showOptions: { launch } })
    try {
      run.start()
      const room = () => run.hub.getRoom().getState()
      while (!ended && time < 200_000) {
        time += 5
        t.mock.timers.tick(5)
        const { step } = room().game?.state ?? {}
        if (!steps.has(step)) steps.set(step, time)
        const word = isShown && { 19_500: 'shown', 40_000: 'still', 43_000: 'shown', 50_000: 'gone', 52_000: 'shown' }[time]
        if (word) assert.equal(run.show.said({ round: room().stageNumber, word }), true)
        if (time % 500 === 0) await new Promise(resolve => setImmediate(resolve))
      }
      if (!isShown) assert.deepEqual(ended, ['broken', ended[1]])
      else assert.ok(ended[0] === 'done' && ended[1] < 104_000 && ended[1] - steps.get('rest') >= 5_000 && steps.get('rest') - steps.get('play') > 60_000, JSON.stringify([ended, ...steps]))
      if (!isShown) assert.ok(ended[1] >= 20_000 && ended[1] < 20_100, ended[1])
      t.diagnostic(JSON.stringify([ended, ...steps]))
    } finally { await run.stop() }
    if (isShown) assert.match(lines.find(line => line.startsWith('gamesDemo:lantern:done:')), /:video=19500:told=none:lost=still:lostAt=40000:backAt=43000:score=/) // The first time.
  }
})

// The same clock for the other game with a painter: made people stand before all ten walls, at any delay, and somebody wins.
test('Shape Up has a demo too: two people, ten walls, most of them perfect, and the one who wins is seen', { timeout: 60_000 }, async t => {
  const content = await loadContent(), { modules } = await loadModules([MODULES_DIR], { packs: content.packsById }), module = modules.find(({ manifest }) => manifest.id === 'shapes')
  const launch = async () => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('gone') })
    return { child, exited: new Promise(resolve => child.once('gone', resolve)), pipe: { open: async () => {}, close: async () => child.emit('gone') } }
  }
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  for (const [people, delay, wanted, level] of [[2, 0, [9, 8]], [2, 300, [9, 8]], [1, 150, [9, 0]], [1, 150, [9, 0], 4]]) {
    let time = 0, ended = null, result = null, restAt = null, seed = 7 + delay
    const run = createDemo({ plan: stagePlan(JSON.stringify([{ show: 'shapes', people, ...(level ? { level } : {}) }])).demo, module, content, now: () => time, random: () => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647, report() {}, over: word => { ended = [word, time] }, showOptions: { launch } })
    try {
      run.start()
      const room = () => run.hub.getRoom().getState()
      while (!ended && time < 200_000) {
        time += 5
        t.mock.timers.tick(5)
        if (time === 15_000) run.show.said({ round: room().stageNumber, word: 'shown' })
        if (time > 15_000 && time % 250 === 0 && delay) run.show.said({ round: room().stageNumber, delay })
        const state = room().game?.state
        if (state?.step === 'rest') { restAt ??= time; result = state.results.at(-1) }
        if (time % 500 === 0) await new Promise(resolve => setImmediate(resolve))
      }
      assert.deepEqual([ended[0], result?.each], ['done', wanted], JSON.stringify([people, delay, ended, result]))
      assert.equal(result.level, level ?? 1)
      if (!level) assert.ok(result.perfect >= 12 / (3 - people), `${result.perfect} perfect`)
      assert.ok(ended[1] - restAt >= 5_000 && ended[1] < 104_000, JSON.stringify([ended, restAt]))
    } finally { await run.stop() }
  }
})

// Alone, because it breaks the made-up person for everybody.
test('an error anywhere in its beginning: the photos, never the games, and nothing stays open', { timeout: 60_000 }, async t => {
  const broken = () => { throw new Error('made up') }
  for (const [part, plan, lines] of [
    ['settings', PLAN, ['gamesDemo:start']], // Before there's a room.
    ['player', PLAN, ['gamesDemo:start']], // The room is there, and the stage has begun.
    ['chrome', PLAN, ['gamesDemo:start', 'gamesShow:lantern:chrome-unavailable']],
    [null, { ...PLAN, show: 'bubbles' }, ['gamesDemo:no-such-game']], // It has no painter.
  ]) {
    const was = demo[part]
    const tv = await house(t, { plan, hasChrome: part !== 'chrome' })
    await tv.sign('focus')
    if (was) demo[part] = broken
    tv.matched()
    await until(() => tv.says(/^(tvFinishSent|gamesRoomOpened)/), 'the end')
    if (was) demo[part] = was
    assert.equal(tv.says(/^(tvFinishSent|gamesRoomOpened)/), 'tvFinishSent:demo-broken')
    await until(() => tv.said.some(({ type }) => type === 'finish'), 'the photos to be asked for')
    assert.equal(tv.games.hub.getRoom(), null)
    for (const line of lines) assert.ok(tv.lines.includes(line))
    await tv.close()
    assert.ok(tv.chromes.every(chrome => chrome.isGone), part)
  }
})

test('any key that reaches the page of a demo opens the games, also one that it does not know, and in the games it is nobody\'s again', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t, { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome here')
  for (const key of ['MediaPlayPause', 'Escape']) {
    const tv = await house(t, { isSigned: false }), page = await browser.page({ width: 1280, height: 720, url: `${tv.games.screenOrigin}/` })
    await until(() => tv.said.some(({ type }) => type === 'shown'), 'the TV page')
    tv.matched()
    await page.until(`document.querySelector('.back-text').textContent === 'Games' && !document.querySelector('.back-hint').hidden`, 'the title')
    const press = `(() => { const ev = new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }); document.body.dispatchEvent(ev); return ev.defaultPrevented })()`
    assert.equal(await page.run(press), true)
    await until(() => tv.says(/^gamesRoomOpened$/), 'the games')
    assert.ok(tv.says(/^gamesDemo:lantern:left:/))
    await page.until(`document.body.innerText.includes('${tv.games.hub.getRoom().getState().code}')`, 'the games on the TV')
    if (key === 'MediaPlayPause') assert.equal(await page.run(press), false)
  }
})
