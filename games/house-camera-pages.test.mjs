// The house's camera on the real pages, in a headless Chrome with its own made-up camera picture: the TV, the phone of
// whoever chooses, and the device under the TV. Skipped where there is no Chrome. The body model is a stand-in.
// PICTURES=<folder> keeps a picture of every state.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadContent } from './content.mjs'
import { startFixtureServer } from './fixture-server.mjs'
import { loadGuestAssets } from './http.mjs'
import { HOST, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from './modules.mjs'
import { LEAVING_MS, NOBODY_MS } from './room.mjs'
import { openBrowser } from './test-browser.mjs'
import { DANCER, HANDS_UP, cameraBrowser, modelAssets } from './test-model.mjs'

const CAMERA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required']
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
// What went wrong in a page, for the end of each test.
const watch = `(() => {
  window.wrong = []
  addEventListener('error', ev => wrong.push(ev.message))
  addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))
})()`
const scan = ({ hub: { camera } }) => camera.giveCode(camera.who()?.rev ?? null).code // The one on the screen now, as whoever scans it.
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const node = [...document.querySelectorAll('button, a')].find(node => !node.disabled && node.offsetParent && node.innerText.includes(${JSON.stringify(text)})); node?.click(); return Boolean(node) })()`
const SIZES = [[320, 568], [390, 844], [844, 390]]

async function open(t, model = DANCER) {
  const browser = await openBrowser(t, { args: CAMERA })
  if (!browser) { t.skip('no Chrome here'); return null }
  const server = await startFixtureServer({
    moduleDirs: [MODULES_DIR, SAMPLES_DIR], restartDelayMs: null, sharedPeer: '192.0.2.1', cameraAssets: modelAssets(t, model),
    cameraFile: { read: () => null, write: () => 'kept' }, // As on a server with a folder for it.
  })
  t.after(() => server.close())
  async function page({ url, agent, apple, allowed, strict, ...size }) {
    const it = await browser.page({ ...size, url: 'about:blank' })
    if (agent) await it.send('Emulation.setUserAgentOverride', { userAgent: agent, platform: 'iPhone' })
    await it.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(size.mobile), maxTouchPoints: 5 })
    await it.send('Page.addScriptToEvaluateOnNewDocument', { source: watch + ';' + cameraBrowser({ apple, allowed, strict }) })
    it.go = url => it.send('Page.navigate', { url })
    await it.go(url)
    return it
  }
  const tv = await page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await page({ width: 390, height: 844, mobile: true, agent: IPHONE, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar') !== null`)
  const room = () => server.getRoom().getState()
  const run = command => assert.equal(server.hub.dispatch({ stage: room().stageNumber, ...command }).code, undefined, command.type)
  const shot = async (it, name) => { if (process.env.PICTURES) await it.shot(join(process.env.PICTURES, `${name}.png`)) }
  return {
    server, tv, phone, page, room, shot,
    ipad: (code, more) => page({ width: 1024, height: 768, mobile: true, agent: IPAD, url: `${server.guestUrl}/camera${code ? `#${code}` : ''}`, ...more }),
    code: () => scan(server),
    step: () => room().game?.state?.step ?? null,
    camera: () => room().game?.state?.camera ?? null,
    start: game => run({ type: 'start-game', tokenHash: room().players[0].tokenHash, game }),
    // To the end of the game, as the remote does it.
    async end() {
      for (let i = 0; i < 200 && room().status === 'playing'; i++) {
        server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      assert.equal(room().status, 'results')
    },
  }
}

// Nothing is cut off, and everything to tap is large enough, at every size of a phone.
async function fits(all, page, name, [backWide, backHigh] = [390, 844]) {
  for (const [width, height] of SIZES) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await page.until(`innerWidth === ${width}`)
    await page.run(`document.querySelector('.house-row')?.scrollIntoView({ block: 'center' })`)
    const bad = await page.run(`[...document.querySelectorAll('button, a')].filter(node => node.offsetParent && !node.closest('.phone-filters')).map(node => {
      const box = node.getBoundingClientRect()
      return [node.innerText, Math.round(box.left), Math.round(box.right), Math.round(box.height)]
    }).filter(([, left, right, high]) => left < 0 || right > innerWidth || high < 44)`)
    await all.shot(page, `${name}-${width}x${height}`)
    assert.deepEqual(bad, [], `${name} at ${width} x ${height}`)
    assert.ok(await page.run(`document.scrollingElement.scrollWidth <= innerWidth`), `${name} is wider than ${width}`)
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: backWide, height: backHigh, deviceScaleFactor: 1, mobile: true })
}

test('added once, then three games in a row without a tap on it, asleep and back, and removed', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, tv, phone, ipad, room, shot, code, step, camera, start, end } = all

  // Whoever chooses adds it from the list.
  await phone.until(says('No camera yet'))
  await fits(all, phone, 'phone-row-none')
  await phone.until(press('Add a camera'))
  await phone.until(`document.querySelector('.house-code svg')`, 'the code')
  await fits(all, phone, 'phone-add')
  const device = await ipad(code(), { apple: true })
  await device.until(says('Allow the camera'))
  await shot(device, 'camera-first')
  await phone.until(`!document.querySelector('.house-sheet')`, 'the sheet closes by itself')
  await phone.until(says('Tap it once'))
  await device.until(press('Allow the camera'))
  await device.until(says('Leave me under the TV'))
  await shot(device, 'camera-waits')
  await fits(all, device, 'camera-waits', [1024, 768])
  await phone.until(says('Ready under the TV'))
  await fits(all, phone, 'phone-row-ready')
  await tv.until(says('iPad is the camera'))
  await shot(tv, 'tv-list-ready')

  for (const [game, i] of [['reach', 1], ['pier', 2], ['bubbles', 3]]) {
    const asked = await device.run('asked')
    start(game)
    await until(() => step() === 'meet' && camera() === 'house', `${game}: on by itself`)
    await device.until(`document.querySelector('main').dataset.preview === 'on'`)
    if (i === 1) {
      await tv.until(`document.querySelector('canvas')`)
      await shot(device, 'camera-on')
      await shot(tv, 'tv-i-see-you')
      await phone.until(says('No camera, my thumb'))
      await fits(all, phone, 'phone-meet')
    }
    await end()
    await device.until(says('Leave me under the TV'), 'off again')
    assert.equal(await device.run(`document.querySelector('video').srcObject`), null)
    assert.equal(await device.run('asked') - asked, 1)
  }

  // Asleep: everybody hears whose page to open, and it goes on as it comes back.
  await device.go('about:blank')
  await phone.until(press('Another game'))
  await phone.until(says('Asleep'), 'asleep', 15_000)
  await fits(all, phone, 'phone-row-asleep')
  start('reach')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await tv.until(says('Open Hafa TV on the iPad'))
  await shot(tv, 'tv-asleep')
  await phone.until(says('Open Hafa TV on the iPad'))
  await fits(all, phone, 'phone-asleep')
  await phone.until(press('Use another device'))
  await phone.until(`document.querySelector('.house-code svg')`, 'a code for another one')
  await fits(all, phone, 'phone-another')
  await device.go(`${server.guestUrl}/camera`)
  await until(() => step() === 'meet' && camera() === 'house', 'back, and on')
  await end()

  // Removed: twice asked, and gone everywhere.
  await phone.until(press('Another game'))
  await phone.until(press('Change'))
  await phone.until(`document.querySelector('.house-code svg')`)
  await fits(all, phone, 'phone-change')
  await phone.until(press('Remove the iPad'))
  await phone.until(press('Tap again to remove it'))
  await phone.until(says('No camera yet'))
  await device.until(says('Not the camera any more'))
  await shot(device, 'camera-removed')
  for (const page of [tv, phone, device]) assert.deepEqual(await page.run('wrong'), [])
})

test('the first camera game with none: the TV shows how, with a code that adds it. Then another device takes over', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, tv, phone, ipad, page, room, shot, step, camera, start, end } = all
  const scanned = () => `${server.guestUrl}/camera#${scan(server)}`
  const shown = () => tv.run(`document.querySelectorAll('.house-code path, [data-qr] path').length`)
  assert.equal(await shown(), 0)
  start('reach')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }) // The how-to.
  await tv.until(says('Scan this'))
  await shot(tv, 'tv-set-up')

  // The one that scans it turns on, and the game goes on by itself.
  const first = await ipad(null, { url: scanned(), apple: true })
  await first.until(says('Stand the iPad on its side under the TV'))
  await tv.until(says('Tap the iPad'))
  await fits(all, first, 'camera-first', [1024, 768])
  await first.until(press('Allow the camera'))
  await until(() => step() === 'meet' && camera() === 'house', 'on')

  // In the middle of it somebody makes a phone the camera. The iPad's picture is gone at once, and so is its say.
  const second = await page({ width: 390, height: 844, mobile: true, agent: IPHONE, apple: true, strict: true, url: scanned() })
  await first.until(says('Not the camera any more'))
  assert.equal(await first.run(`document.querySelector('video').srcObject`), null)
  await second.until(`!document.querySelector('#action').hidden && !document.querySelector('#action').disabled`, 'its button')
  await second.run(`document.querySelector('#action').click()`)
  await until(() => server.hub.camera.who().doing === 'on' && server.hub.camera.who().name === 'iPhone', 'the other one is on')
  await end()

  // It loaded again, and its browser asks once more. The device, the TV and the phones all say so before and in the game.
  await second.go(`${server.guestUrl}/camera`)
  await second.until(says('Tap once'))
  await fits(all, second, 'camera-tap')
  start('pier')
  await tv.until(says('Tap the iPhone'))
  await shot(tv, 'tv-tap')
  await phone.until(says('Tap the iPhone'))
  await fits(all, phone, 'phone-tap')
  await second.run(`document.querySelector('#action').click()`)
  await until(() => step() === 'meet' && camera() === 'house', 'on again')
  for (const page of [tv, phone, first, second]) assert.deepEqual(await page.run('wrong'), [])
})

test('nobody has done anything for long: the camera asks, two hands up keep the evening, and no picture is sent', { timeout: 90_000 }, async t => {
  const all = await open(t, HANDS_UP)
  if (!all) return
  const { server, tv, phone, ipad, room, shot, code } = all
  const device = await ipad(code(), { apple: true })
  await device.until(press('Allow the camera'))
  await phone.until(says('Ready under the TV'))
  await device.run(`window.sent = []; window.real = fetch; window.fetch = (url, options) => { sent.push(url + ' ' + (typeof options?.body === 'string' ? options.body : '')); return real(url, options) }`)
  server.advanceTime(NOBODY_MS - LEAVING_MS + 1_000)
  await tv.until(says('Still here?'))
  await device.until(says('Hold both hands up.'))
  await shot(device, 'camera-still-here')
  await shot(tv, 'tv-still-here')
  await tv.until(`!${says('Still here?')}`, 'the evening goes on')
  await device.until(says('Leave me under the TV'), 'off again')
  assert.equal(await device.run(`document.querySelector('video').srcObject`), null)
  assert.equal(room().status, 'lobby')
  assert.deepEqual(await device.run(`[sent.some(it => it.includes('"again"')), sent.filter(it => it.includes('/mirror'))]`), [true, []])
  for (const page of [tv, phone, device]) assert.deepEqual(await page.run('wrong'), [])
})

test('one phone alone in the house: it chooses, is the camera, and stays the player', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, tv, phone, room, step, camera, end } = all
  const me = () => room().players[0]
  const tap = text => phone.until(press(text), text)
  await phone.until(says('No camera yet'))
  await tap('Add a camera')
  await tap('Use this phone')
  await tap('Allow the camera')
  await phone.until(says('Leave me under the TV'))
  await fits(all, phone, 'camera-and-player')
  for (const game of ['Reach', 'Bubble']) {
    await tap('Pick a game')
    await phone.until(`location.pathname === '/' && document.querySelector('.player-bar') !== null`, 'the games')
    if (game === 'Bubble') {
      // The next game with the same number may be in another room, so this one is forgotten.
      await phone.until(`sessionStorage.getItem('hafa-camera-went') === null`)
      await tap('Another game')
    }
    await phone.until(says('This phone is the camera'))
    await fits(all, phone, 'phone-row-mine')
    const id = game === 'Reach' ? 'reach' : 'bubbles'
    server.hub.dispatch({ type: 'start-game', tokenHash: me().tokenHash, stage: room().stageNumber, game: id })
    server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
    await phone.until(`location.pathname === '/camera'`, 'the camera by itself')
    await until(() => step() === 'meet' && camera() === 'house', 'on')
    assert.deepEqual([room().players.length, me().connected], [1, true], 'still the one player')
    await end()
    await phone.until(says('Leave me under the TV'))
  }
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

// What every picture on the screen showed, from the first one of the page: the page alone, the words over a game, the game,
// the camera's cards or the house camera's words, and "plain" where it had the page's own look.
const LOOKS = `(() => {
  window.seen = []
  const look = () => {
    const stage = document.getElementById('stage')
    const step = document.querySelector('.house-cover:not([hidden])') ? 'house' : document.querySelector('.body-cards') ? 'cards' : document.querySelector('.game-bowling canvas') ? 'game' : stage?.dataset.screen === 'panel' && getComputedStyle(document.querySelector('.header-context')).visibility === 'visible' ? 'words' : 'page'
    const now = step + (stage && stage.hasAttribute('data-look') ? '' : ' plain')
    if (seen.at(-1) !== now) seen.push(now)
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
})()`
// Only the list of games may be plain, before the game is there.
function staysDressed(seen, what) {
  const from = seen.findIndex(name => name !== 'page plain')
  assert.ok(from !== -1, `${what}: the game came`)
  assert.deepEqual(seen.slice(from).filter(name => name.endsWith(' plain')), [], `${what}: ${seen.join(', ')}`)
}

// Coconut Bowling has a look of its own (games/storybook/). While the house's camera turns on, or needs somebody, the TV
// already has it, and the page's own look never shows between the title and "I see you!".
test('a game with a look of its own keeps it while the house camera turns on', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, tv, ipad, code, room, shot, step, camera, start, end } = all
  await tv.run(LOOKS)
  const seen = () => tv.run('seen.splice(0, seen.length - 1)')
  server.hub.camera.giveCode(server.hub.camera.who()?.rev ?? null)
  const device = await ipad(code(), { apple: true })
  await device.until(press('Allow the camera'))
  await device.until(says('Leave me under the TV'))

  // Ready under the TV: from the title to whoever stands there, by itself.
  await seen()
  start('bowling')
  await until(() => step() === 'meet' && camera() === 'house', 'on by itself')
  await tv.until(`document.querySelector('.game-bowling canvas')`)
  await end()
  staysDressed(await seen(), 'ready')

  // Asleep: its words have the game's place behind them, and are gone as it comes back.
  const address = await device.run('location.href')
  await device.go('about:blank')
  await until(() => room().house?.doing === 'asleep', 'asleep', 15_000)
  start('bowling')
  await until(() => step() === 'ready', 'the title')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await tv.until(says('Open Hafa TV on the iPad'))
  assert.deepEqual(await tv.run(`[document.getElementById('stage').hasAttribute('data-look'), document.querySelector('.game-bowling canvas').style.visibility, getComputedStyle(document.querySelector('.house-title')).fontFamily.includes('Fraunces')]`), [true, '', true])
  await new Promise(resolve => setTimeout(resolve, 900))
  await shot(tv, 'tv-look-asleep')
  await device.go(address.split('#')[0])
  await until(() => step() === 'meet' && camera() === 'house', 'on again', 20_000)
  await tv.until(`!document.querySelector('.house-cover:not([hidden])')`)
  await end()
  staysDressed(await seen(), 'asleep')
  for (const page of [tv, device]) assert.deepEqual(await page.run('wrong'), [])
})

// A slow TV gets the game's files long after the game has begun, and draws few pictures. The first one of the game has its look.
test('a slow TV never shows a game with a look of its own in the page\u2019s look', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { tv, server, room, start, shot } = all
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: LOOKS })
  for (const rate of [6, 20]) {
    await tv.send('Emulation.setCPUThrottlingRate', { rate })
    await tv.go('about:blank')
    await tv.go(`${server.screenUrl}/`)
    await tv.until(`document.getElementById('stage')?.dataset.screen`, 'the page', 30_000)
    start('bowling')
    await tv.until(`document.querySelector('.game-bowling canvas')`, 'the game', 30_000)
    await tv.until(`seen.at(-1).startsWith('game') && new Promise(resolve => setTimeout(() => resolve(true), 500))`, 'a picture of it', 30_000)
    await shot(tv, `tv-look-slow-${rate}`)
    staysDressed(await tv.run('seen'), `${rate} times slower`)
    assert.equal(server.hub.dispatch({ type: 'operator-stop', game: 'bowling', stage: room().stageNumber }).code, undefined)
  }
  assert.deepEqual(await tv.run('wrong'), [])
})

// The other pages here have the party's screen. The TV has a page of its own around the same pictures (screen/tv.js).
test('the page of a real TV shows the code that adds the camera, also after it loads again', { timeout: 60_000 }, async t => {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] })
  if (!browser) return t.skip('no Chrome here')
  const moduleDirs = [MODULES_DIR]
  const guestAssets = loadGuestAssets({ publicDir: fileURLToPath(new URL('public', import.meta.url)), art: loadContent().art, modules: (await loadModules(moduleDirs)).modules })
  for (const [route, asset] of modelAssets(t, '')) guestAssets.set(route, asset)
  const server = await startTvServer({ moduleDirs, options: { guestAssets, sharedPeer: '192.0.2.1' } })
  t.after(() => server.close())
  const { hub, screenOrigin } = server.games
  const tv = await browser.page({ width: 1280, height: 720, url: `${screenOrigin}/` })
  await until(() => server.said.some(({ type }) => type === 'shown'), 'the TV to sign in')
  server.matched()
  await tv.until(`document.getElementById('stage')?.dataset.screen === 'lobby'`)
  const state = () => hub.getRoom().getState()
  hub.dispatch({ type: 'join', code: state().code, tokenHash: 'one', connectionId: 'one', avatar: 'avatar-01' })
  const code = `document.querySelector('[aria-label="Code that adds the camera"]')`
  for (const game of ['bubbles', 'pier']) {
    assert.ok(hub.dispatch({ type: 'choose', game }).ok)
    assert.ok(hub.dispatch({ type: 'operator-start', game, stage: state().stageNumber }).ok)
    hub.dispatch({ type: 'operator-skip', stage: state().stageNumber }) // What it is.
    await tv.until(code, `${game}: the code`)
    if (game === 'bubbles') {
      await tv.run('window.isOld = true')
      await tv.send('Page.reload')
      await tv.until(`!window.isOld && ${code}`, 'the code again')
    }
    assert.equal(await tv.run(`document.querySelector('[aria-label="Code to join on your phone"]')`), null)
    hub.dispatch({ type: 'operator-stop', game, stage: state().stageNumber })
  }
})

test('a phone that was the camera until somebody changed it: the server’s word counts, not what it remembers', { timeout: 60_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, tv, phone, ipad, room, code, step, camera, start, end } = all
  const tap = text => phone.until(press(text), text)
  await tap('Add a camera')
  await tap('Use this phone')
  await tap('Allow the camera')
  await tap('Pick a game')
  await phone.until(`location.pathname === '/' && ${says('This phone is the camera')}`, 'the games')
  // While this page shows the games, an iPad takes its place.
  const device = await ipad(code())
  await device.until(press('Allow the camera'))
  await phone.until(says('Ready under the TV'))
  await tap('Change')
  await phone.until(`document.querySelector('.house-code svg')`)
  assert.deepEqual([await phone.run(says('Open the camera')), await phone.run(says('Use this phone'))], [false, true])
  await tap('Close')
  await device.go('about:blank')
  await phone.until(says('Asleep'), 'asleep', 15_000)
  assert.equal(await phone.run(says('This phone is the camera')), false)
  start('reach')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(says('Open Hafa TV on the iPad'))
  assert.equal(await phone.run('location.pathname'), '/')
  // And opened anew by somebody who isn't in the game, it shows the games' own page.
  await device.go(`${server.guestUrl}/camera`)
  await until(() => step() === 'meet' && camera() === 'house', 'on')
  await end()
  server.hub.dispatch({ type: 'operator-remove', targetPlayerId: room().players[0].id })
  await phone.go(`${server.guestUrl}/`)
  await phone.until(`document.body.innerText.length > 20 && localStorage.getItem('hafa-house-camera') === null`)
  assert.deepEqual([await phone.run('location.pathname'), await phone.run(says('Open the camera'))], ['/', false])
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('what the phones offer beside a camera: a thumb for the house’s, not for another player’s, and also when it’s asleep', { timeout: 60_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { server, phone, ipad, room, code, step, camera, start, shot } = all
  const skip = () => server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  const other = { tokenHash: 'two', connectionId: 'two' }
  assert.ok(server.hub.dispatch({ type: 'join', code: server.getCode(), avatar: 'avatar-02', ...other }).ok)
  for (const game of ['reach', 'pier']) {
    start(game)
    // Somebody's own phone is the camera, and meanwhile the house gets one.
    const { stageNumber: stage } = room()
    assert.ok(server.hub.dispatch({ type: 'act', tokenHash: 'two', stage, action: 'camera', fields: { on: 'yes' } }).ok)
    const device = await ipad(code())
    await phone.until(says('Look at the TV!'))
    await until(() => server.hub.camera.who(), 'the house’s one')
    await phone.until(`document.querySelector('.is-watch')`)
    assert.equal(await phone.run(says('No camera, my thumb')), false, game)
    assert.deepEqual([step(), camera() === 'house'], ['meet', false])
    // Lost, it's the house's from then on.
    server.hub.dispatch({ type: 'act', tokenHash: 'two', stage: room().stageNumber, action: 'camera', fields: { on: 'no' } })
    await device.until(press('Allow the camera'))
    await until(() => step() === 'meet' && camera() === 'house', 'the house’s one is on')
    await phone.until(says('No camera, my thumb'))
    skip()
    skip()
    assert.equal(step(), 'rest')
    void device.send('Page.crash').catch(() => {}) // Without a goodbye.
    await phone.until(says('The camera is away.'), 'away', 15_000)
    assert.deepEqual([await phone.run(says('My turn!')), await phone.run(says('Choose the camera again')), await phone.run(says('Or both arms up'))], [true, true, false])
    await fits(all, phone, `phone-away-${game}`)
    await phone.until(press('Choose the camera again'))
    await until(() => step() === 'camera')
    server.hub.camera.remove(server.hub.camera.who().rev)
    server.hub.dispatch({ type: 'stop-game', game, stage: room().stageNumber, tokenHash: room().players[0].tokenHash })
  }
  assert.deepEqual(await phone.run('wrong'), [])
  await shot(phone, 'phone-end')
})

test('a camera that can’t turn on: every screen says which device to look at, and it goes on once it can', { timeout: 60_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { tv, phone, ipad, code, step, camera, start, end, shot, server, room } = all
  const device = await ipad(code())
  await device.until(says('Allow the camera'))
  // Letters twice as large, on the smallest phone: nothing sticks out.
  await device.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 1, mobile: true })
  await device.until('innerWidth === 320')
  assert.deepEqual(await device.run(`(() => {
    document.documentElement.style.fontSize = '200%'
    const out = [...document.querySelectorAll('main *')].filter(node => { const [box, room] = [node, node.parentElement].map(one => one.getBoundingClientRect()); return box.width > 0 && (box.left < room.left - 0.5 || box.right > room.right + 0.5) })
    document.documentElement.style.fontSize = ''
    return out.map(node => node.id || node.className || node.tagName)
  })()`), [])
  await device.run(`(() => {
    const { mediaDevices } = navigator
    const get = mediaDevices.getUserMedia
    mediaDevices.getUserMedia = how => window.isFree ? get(how) : Promise.reject(new DOMException('in use', 'NotReadableError'))
  })()`)
  await device.run(press('Allow the camera'))
  await phone.until(says('Can’t turn on. Look at it'))
  await tv.until(says('Can’t turn on'))
  await fits(all, phone, 'phone-row-stuck')
  await fits(all, device, 'camera-stuck', [1024, 768])
  start('reach')
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(says('Look at the iPad'))
  await phone.until(says('No camera, my thumb'))
  await tv.until(says('Look at the iPad'))
  await shot(tv, 'tv-stuck')
  await fits(all, phone, 'phone-stuck')
  await device.run('window.isFree = true')
  await device.until(press('Try again'))
  await until(() => step() === 'meet' && camera() === 'house', 'on')
  // Busy just as the next game begins: that's no tap that's missing.
  await end()
  await device.run('window.isFree = false')
  start('bubbles')
  await tv.until(says('Look at the iPad'))
  assert.equal(server.hub.camera.who().doing, 'stuck')
  for (const page of [tv, phone, device]) assert.deepEqual(await page.run('wrong'), [])
})
