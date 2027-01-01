// A demo of Lantern Run on the TV: what arms it, that it's the real thing with nobody in front of it, and that it's never in
// anybody's way.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { describe } from 'node:test'
import { call, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR } from './modules.mjs'
import { demo } from './modules/lantern/pilot.mjs'
import { stagePlan } from './stage-plan.mjs'

const PLAN = { show: 'lantern', seconds: 10 }

// What the family's page does, over its real socket.
const familySets = (tv, change) => new Promise((resolve, reject) => {
  const req = request({ socketPath: tv.games.controlSocket, method: 'POST', path: '/set', headers: { 'Content-Type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode) })
  req.on('error', reject).end(JSON.stringify(change))
})

// The real server and its signed TV, without a browser. `chromes` are what it would have started.
async function house(t, { plan = PLAN, ...config } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'demo-')), controlDir = mkdtempSync('/tmp/demo-'), lines = [], chromes = []
  const launch = async options => {
    const child = Object.assign(new EventEmitter(), { kill: () => { child.emit('gone'); options.onGone() } })
    const chrome = { child, url: null, isGone: false, exited: new Promise(resolve => child.once('gone', () => { chrome.isGone = true; resolve() })) }
    chrome.pipe = { open: async url => { chrome.url = url }, close: async () => child.emit('gone') }
    chromes.push(chrome)
    return chrome
  }
  const arm = given => writeFileSync(join(stateDir, 'tv-stage.once'), JSON.stringify([given]), { mode: 0o600 })
  if (plan) arm(plan)
  chmodSync(controlDir, 0o750)
  const tv = await startTvServer({ moduleDirs: [MODULES_DIR], config: { stateDir, controlDir, ...config }, report: line => lines.push(line), options: { showOptions: { launch } } })
  const beats = setInterval(() => void tv.sign('pulse').catch(() => {}), 2_000)
  t.after(async () => { clearInterval(beats); await tv.close(); for (const dir of [stateDir, controlDir]) rmSync(dir, { recursive: true, force: true }) })
  const says = pattern => lines.find(line => pattern.test(line))
  return { ...tv, lines, chromes, stateDir, arm, says,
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
    } }
}

test('the marker for a demo is one part alone, with its own few options', () => {
  assert.deepEqual(stagePlan('[{"show":"lantern","seconds":60,"people":1,"pace":"standard"}]'), { demo: { show: 'lantern', seconds: 60, people: 1, pace: 'standard', height: 1080, kill: null, sound: false } })
  assert.deepEqual(stagePlan('[{"show":"lantern","people":2,"kill":18,"height":720,"sound":true}]').demo, { show: 'lantern', seconds: 60, people: 2, pace: 'standard', height: 720, kill: 18, sound: true })
  for (const wrong of ['[{"show":"lantern"},{"seconds":5}]', '[{"seconds":5},{"show":"lantern"}]', '[{"show":"lantern","seconds":61}]', '[{"show":"lantern","seconds":9}]', '[{"show":"lantern","people":3}]',
    '[{"show":"../x"}]', '[{"show":"lantern","behind":150}]', '[{"show":"lantern","kill":0}]', '[{"show":"lantern","sound":"on"}]', '[{"show":"lantern","height":1440}]']) assert.equal(stagePlan(wrong), null, wrong)
  assert.equal(Array.isArray(stagePlan('[{"seconds":5}]')), true) // The measuring is as ever.
})

// Mostly waiting, so side by side.
describe('a demo', { concurrency: true }, () => {
  test('the whole demo: title, hello, run and result with a made-up person, nobody can find it, one line says how it went, and then the photos', { timeout: 60_000 }, async t => {
    const tv = await house(t), began = performance.now()
    const reply = await tv.open()
    assert.equal(existsSync(join(tv.stateDir, 'tv-stage.once')), false) // Once.
    assert.equal(reply.quiet, true)
    const heard = await tv.listen(reply.stream)
    const page = await call(tv.games.screenOrigin, '/', { method: 'GET' })
    assert.match(String(page.bytes), /stage-show-tv\.js/)
    for (const path of ['/games/lantern/screen.js', '/games/lantern/look/title.jpg']) assert.equal((await call(tv.games.screenOrigin, path, { method: 'GET' })).status, 200, path)
    await until(() => heard.view?.panel?.step === 'ready', 'the title')
    // As far as anybody else knows, no game is open.
    assert.equal(tv.games.hub.getRoom(), null)
    const session = await call(tv.games.origin, '/api/session', { body: {} })
    const headers = { Cookie: session.headers['set-cookie'][0].split(';')[0] }
    assert.deepEqual([session.data.open, (await call(tv.games.origin, '/api/join', { headers, body: { code: heard.view.code, avatar: 'fox' } })).status], [false, 410])
    await until(() => tv.said.some(({ type }) => type === 'finish'), 'the photos', 50_000)
    assert.ok(performance.now() - began < 75_000)
    assert.deepEqual(heard.steps, ['ready', 'meet', 'play', 'rest'])
    assert.ok(heard.frames > 300, heard.frames)
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:done:ms=\d+:people=1:height=1080:painter=none:video=none:told=none:lost=no:score=\d+$/)
    assert.ok(Number(/score=(\d+)/.exec(tv.says(/^gamesDemo:lantern/))[1]) > 0, 'they really ran')
    assert.ok(tv.says(/^tvFinishSent:demo-done$/))
    await until(() => tv.chromes.length === 1 && tv.chromes[0].isGone && tv.says(/^gamesShow:lantern:end/), 'nothing of it to be left')
    assert.equal(tv.games.hub.getRoom(), null)
  })

  test('two people, and the stage is killed: the run goes on', { timeout: 60_000 }, async t => {
    const tv = await house(t, { plan: { ...PLAN, people: 2, kill: 1, pace: 'easy' } }), { stream } = await tv.open(), heard = await tv.listen(stream)
    await until(() => tv.says(/^gamesShow:lantern:chrome-gone$/), 'the kill', 30_000)
    const { frames } = heard
    await until(() => heard.frames > frames + 30, 'the run to go on')
    assert.deepEqual([heard.view.panel.step, heard.view.panel.people], ['play', 2])
    await tv.sign('End game')
    await until(() => tv.says(/^tvFinishSent:demo-end$/), 'Back to end it')
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:left:/)
  })

  test('whatever anybody wants of the games ends it at once: a key on the TV, or the family\'s page', { timeout: 60_000 }, async t => {
    for (const ask of ['key', 'page']) {
      const tv = await house(t), { stream } = await tv.open(), heard = await tv.listen(stream)
      await until(() => heard.view?.panel?.step === 'ready', 'the title')
      if (ask === 'page') assert.equal(await familySets(tv, { game: 'match', key: 'length', value: 'short' }), 200)
      const reply = await tv.sign(ask === 'key' ? 'Pause lantern' : 'pulse')
      assert.notEqual(reply.data.stream, stream)
      assert.equal(reply.data.quiet, undefined) // And the games have their sounds.
      await until(() => heard.isOver, 'the demo to be gone')
      assert.equal(tv.games.hub.getRoom().getState().status, 'lobby')
      const games = await tv.listen(reply.data.stream)
      await until(() => games.view?.status === 'lobby', 'the games')
      assert.equal(JSON.stringify(games.view).includes('lantern'), false)
      assert.equal(tv.says(/^tvFinishSent/), undefined)
      assert.ok(tv.says(/^gamesDemo:lantern:left:/))
      await until(() => tv.chromes.every(chrome => chrome.isGone), 'its Chrome to end')
    }
  })

  test('an error in it ends the demo and nothing else', { timeout: 60_000 }, async t => {
    const { player } = demo
    t.after(() => { demo.player = player })
    demo.player = plan => (plan.seconds === 11 ? () => { throw new Error('made up') } : player(plan)) // The others play beside it.
    const tv = await house(t, { plan: { ...PLAN, seconds: 11 } }), { stream } = await tv.open()
    await tv.listen(stream)
    await until(() => tv.says(/^tvFinishSent:demo-broken$/), 'the photos')
    assert.match(tv.says(/^gamesDemo:lantern/), /^gamesDemo:lantern:broken:/)
  })

  test('never while somebody is in a room, and a game that nobody has is no demo', { timeout: 60_000 }, async t => {
    const tv = await house(t, { plan: null })
    await tv.open()
    const { code, avatars } = tv.games.hub.getRoom().getState()
    const session = await call(tv.games.origin, '/api/session', { body: {} })
    assert.equal((await call(tv.games.origin, '/api/join', { headers: { Cookie: session.headers['set-cookie'][0].split(';')[0] }, body: { code, avatar: avatars[0] } })).status, 200)
    tv.arm(PLAN)
    tv.tell({ type: 'open', attempt: '2'.repeat(32), tv: '127.0.0.1' })
    await until(() => tv.says(/^gamesDemo:/), 'the word')
    assert.equal(tv.says(/^gamesDemo:/), 'gamesDemo:busy')
    tv.arm({ ...PLAN, show: 'bubbles' }) // It has no painter.
    tv.tell({ type: 'open', attempt: '3'.repeat(32), tv: '127.0.0.1' })
    await until(() => tv.says(/^gamesDemo:no-such-game$/), 'the word')
    assert.equal(tv.chromes.length, 0)
  })
})
