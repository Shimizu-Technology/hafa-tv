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
import { openBrowser } from './test-browser.mjs'
import { DANCER, modelAssets } from './test-model.mjs'

const CAMERA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required']
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
// `asked` counts how often the browser's camera is opened. `apple`: a browser that forgets its Yes, as Safari does, and
// with 'strict' one that then refuses until somebody taps.
const spy = apple => `(() => {
  window.wrong = []
  addEventListener('error', ev => wrong.push(ev.message))
  addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))
  if (!navigator.mediaDevices) return
  navigator.wakeLock.request = async () => Object.assign(new EventTarget(), { release: async () => {} }) // Not in a Chrome without a window.
  window.asked = 0
  const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async how => { asked++; if ('${apple}' === 'strict' && !window.tapped) throw new DOMException('no tap', 'NotAllowedError'); return get(how) }
  addEventListener('click', () => { window.tapped = true }, true)
  if ('${apple}' === 'false') return
  Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' })
  navigator.permissions.query = async () => ({ state: 'prompt' })
})()`
const scan = ({ hub: { camera } }) => camera.giveCode(camera.who()?.rev ?? null).code // The one on the screen now, as whoever scans it.
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const node = [...document.querySelectorAll('button, a')].find(node => !node.disabled && node.offsetParent && node.innerText.includes(${JSON.stringify(text)})); node?.click(); return Boolean(node) })()`
const SIZES = [[320, 568], [390, 844], [844, 390]]

async function open(t) {
  const browser = await openBrowser(t, { args: CAMERA })
  if (!browser) { t.skip('no Chrome here'); return null }
  const server = await startFixtureServer({
    moduleDirs: [MODULES_DIR, SAMPLES_DIR], restartDelayMs: null, sharedPeer: '192.0.2.1', cameraAssets: modelAssets(t, DANCER),
  })
  t.after(() => server.close())
  async function page({ url, agent, apple = false, ...size }) {
    const it = await browser.page({ ...size, url: 'about:blank' })
    if (agent) await it.send('Emulation.setUserAgentOverride', { userAgent: agent, platform: 'iPhone' })
    await it.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(size.mobile), maxTouchPoints: 5 })
    await it.send('Page.addScriptToEvaluateOnNewDocument', { source: spy(apple) })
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
  const run = command => assert.ok(server.hub.dispatch({ stage: room().stageNumber, ...command }).ok, command.type)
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
  await until(() => step() === 'meet' && camera() === 'house', 'on')

  // In the middle of it somebody makes a phone the camera. The iPad's picture is gone at once, and so is its say.
  const second = await page({ width: 390, height: 844, mobile: true, agent: IPHONE, apple: 'strict', url: scanned() })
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
    if (game === 'Bubble') await tap('Another game')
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
