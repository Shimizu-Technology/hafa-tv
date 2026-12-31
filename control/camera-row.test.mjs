// The house's camera on the family's page, in a real browser with the real servers: added with a code, ready, changed and
// removed from the row above the games, and still there after the games service starts again. Skipped where there's no
// Chrome. The body model is a stand-in. PICTURES=<folder> keeps a picture of every state.
//
// The last one is in WebKit, the engine of every browser on an iPhone or iPad, with its own made-up camera. It needs a
// Playwright from somewhere else, because this repo has no packages, and is skipped without:
//   HAFA_PLAYWRIGHT=/path/to/node_modules/playwright-core node --test control/camera-row.test.mjs

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULT_ART_DIR, loadContent } from '../games/content.mjs'
import { loadGuestAssets } from '../games/http.mjs'
import { loadModules } from '../games/modules.mjs'
import { until } from '../games/live/tv-server.mjs'
import { DEFAULT_PUBLIC_DIR } from '../games/server.mjs'
import { openBrowser } from '../games/test-browser.mjs'
import { DANCER, cameraBrowser, modelAssets } from '../games/test-model.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const CAMERA = ['--ignore-certificate-errors', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
// The code that's on the screen now, as whoever scans it.
const scan = camera => camera.giveCode(camera.who()?.rev ?? null).code
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const row = `document.querySelector('[data-control="games-camera"]')`
const reads = (doing, text) => `${row}?.dataset.doing === '${doing}' && ${row}.innerText.includes(${JSON.stringify(text)})`
const tap = control => `(() => { const node = document.querySelector('[data-control="${control}"]'); if (!node || node.disabled) return false; node.click(); return true })()`
// The first time its page shows how to stand it, and has the one tap.
async function allow(page) {
  await page.until(says('Allow the camera'))
  await page.run(`[...document.querySelectorAll('button')].find(node => node.innerText.includes('Allow the camera')).click()`)
  await page.until(`location.pathname === '/camera' && ${says('Leave me under the TV')}`, 'the camera')
}

const look = `(() => {
  const wrong = []
  const root = document.querySelector('dialog[open]') ?? document.querySelector('.games-camera')
  if (document.documentElement.scrollWidth > innerWidth) wrong.push('the page is wider than the screen')
  for (const item of root.querySelectorAll('h2, p, li, strong, button')) {
    if (!item.offsetParent) continue
    const { left, right, height } = item.getBoundingClientRect()
    if (left < -.5 || right > innerWidth + .5) wrong.push(item.textContent + ' sticks out')
    if (item.matches('button') && height < 43.5) wrong.push(item.textContent + ' is too small')
  }
  return wrong
})()`

async function family(t, someone, showTv) {
  const { modules } = await loadModules()
  const guestAssets = loadGuestAssets({ publicDir: DEFAULT_PUBLIC_DIR, art: loadContent({ artDir: DEFAULT_ART_DIR }).art, modules })
  for (const [route, asset] of modelAssets(t, DANCER)) guestAssets.set(route, asset)
  const stateDir = mkdtempSync(join(tmpdir(), 'hafa-camera-state-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const house = await startHouse({ people: [someone], showTv, gamesConfig: { stateDir }, gamesOptions: { guestAssets, sharedPeer: '192.0.2.1' } })
  t.after(() => house.close())
  return house
}

// Somebody opens the games on the TV, and one of the camera's is on.
async function startGame(house, game, sit = code => house.games.hub.join('a'.repeat(64), code, 'avatar-01')) {
  const { hub } = house.games
  if (!hub.getRoom()) {
    void house.tv.openGames()
    await until(() => hub.getRoom(), 'the room on the TV')
    await sit(hub.getRoom().getState().code)
  }
  const { stageNumber: stage, players: [{ tokenHash }] } = hub.getRoom().getState()
  const started = hub.dispatch({ type: 'start-game', tokenHash, stage, game })
  assert.ok(started.ok, started.code)
}

async function open(t) {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: CAMERA })
  if (!browser) { t.skip('no Chrome'); return null }
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const house = await family(t, someone, url => tv.send('Page.navigate', { url: url ?? 'about:blank' }))
  const [name, value] = someone.cookie.split('=')
  return {
    house,
    async page({ agent, url, ...size }) {
      const it = await browser.page({ mobile: true, ...size, url: 'about:blank' })
      await it.send('Emulation.setUserAgentOverride', { userAgent: agent })
      await it.send('Page.addScriptToEvaluateOnNewDocument', { source: cameraBrowser() })
      await it.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
      it.go = url => it.send('Page.navigate', { url })
      await it.go(url)
      return it
    },
    async fits(page, name) {
      for (const [width, height] of [[320, 568], [844, 390], [390, 844]]) {
        await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
        await page.until(`innerWidth === ${width}`)
        await page.run(`(document.querySelector('dialog[open] h2') ?? ${row}).scrollIntoView({ block: 'center' })`)
        await page.until(`document.getAnimations().every(one => one.playState !== 'running')`)
        if (process.env.PICTURES) await page.shot(join(process.env.PICTURES, `family-${name}-${width}x${height}.png`))
        assert.deepEqual(await page.run(look), [], `${name} at ${width} x ${height}`)
      }
    }
  }
}

test('added, ready, still there after the games service starts again, asleep, and removed', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { house, page, fits } = all
  const phone = await page({ width: 390, height: 844, agent: IPHONE, url: house.control.origin + '/games' })
  await phone.until(reads('none', 'Add a camera'))
  await fits(phone, 'none')
  await phone.run(tap('games-camera'))
  await phone.until(`document.querySelector('dialog[open] .camera-code svg')`)
  assert.ok(await phone.run(says('Use this phone')))
  await fits(phone, 'add')

  // Whoever scans it opens this address.
  const ipad = await page({ width: 1024, height: 768, agent: IPAD, url: `${house.gamesUrl}camera#${scan(house.games.hub.camera)}` })
  await phone.until(`!document.querySelector('dialog[open]')`, 'the sheet closes by itself')
  await phone.until(reads('tap', 'Tap it once'))
  await allow(ipad)
  await phone.until(reads('ready', 'Ready under the TV'))
  assert.ok(await phone.run(`${row}.innerText.includes('iPad is the camera')`))
  await fits(phone, 'ready')

  // Nobody has to do anything on the iPad, and the row never says there's none.
  await house.restartGames()
  await ipad.until(says('Leave me under the TV'), 'back', 20_000)
  await phone.until(reads('ready', 'Ready under the TV'), 'the same one', 20_000)

  await ipad.go('about:blank')
  await phone.until(reads('asleep', 'Asleep'), 'asleep', 15_000)
  await fits(phone, 'asleep')
  await phone.run(tap('games-camera'))
  await phone.until(`document.querySelector('dialog[open] .camera-code svg')`)
  await fits(phone, 'change')
  await phone.run(tap('camera-remove'))
  assert.ok(house.games.hub.camera.who(), 'one tap in passing removes nothing')
  await phone.run(tap('camera-remove'))
  await phone.until(reads('none', 'Add a camera'))
  assert.equal(house.games.hub.camera.who(), null)
})

test('this very phone: the camera with one tap, back to the games, and the camera again when one of its games starts', { timeout: 120_000 }, async t => {
  const all = await open(t)
  if (!all) return
  const { house, page, fits } = all
  const phone = await page({ width: 390, height: 844, agent: IPHONE, url: house.control.origin + '/games' })
  await phone.until(reads('none', 'Add a camera'))
  await phone.run(tap('games-camera'))
  await phone.until(tap('camera-use'))
  await allow(phone)
  assert.equal(house.games.hub.camera.who().name, 'iPhone')

  await phone.run(`document.querySelector('#pick').click()`)
  await phone.until(`location.pathname === '/games' && ${reads('ready', 'This phone is the camera')}`, 'the games')
  assert.equal(await phone.run('location.hash'), '')
  await fits(phone, 'here')

  // Somebody starts one of its games.
  await startGame(house, 'bubbles')
  await phone.until(`location.pathname === '/camera'`, 'by itself', 20_000)
  await phone.until(`document.querySelector('main').dataset.preview === 'on'`, 'on', 15_000)
})

test('in WebKit: ready by itself where Safari may always use the camera, one tap where it may not', { timeout: 100_000 }, async t => {
  if (!process.env.HAFA_PLAYWRIGHT) return t.skip('no HAFA_PLAYWRIGHT')
  const { webkit } = createRequire(import.meta.url)(process.env.HAFA_PLAYWRIGHT)
  const browser = await webkit.launch()
  t.after(() => browser.close())
  const wrong = []
  const open = async (size, userAgent, permissions = []) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: size, hasTouch: true, ...(userAgent && { userAgent }), permissions })
    const page = await context.newPage()
    page.on('pageerror', error => wrong.push(error.message))
    return page
  }
  const shot = (page, name) => process.env.PICTURES && page.screenshot({ path: join(process.env.PICTURES, `webkit-${name}.png`) })
  const someone = person('Someone')
  const tv = await open({ width: 1280, height: 720 })
  const house = await family(t, someone, url => tv.goto(url ?? 'about:blank').catch(() => {}))
  const { camera } = house.games.hub
  const scanned = () => `${house.gamesUrl}camera#${scan(camera)}`
  const isCamera = (name, doing) => until(() => camera.who()?.name === name && camera.who().doing === doing, `${name} ${doing}`)
  const text = (page, words) => page.getByText(words).first().waitFor({ timeout: 15_000 })

  // The family page.
  const phone = await open({ width: 390, height: 844 }, IPHONE)
  const [name, value] = someone.cookie.split('=')
  await phone.context().addCookies([{ name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' }])
  await phone.goto(house.control.origin + '/games')
  await phone.getByText('Add a camera').click()
  await phone.locator('.camera-code svg').waitFor()
  await phone.waitForFunction(() => document.getAnimations().every(one => one.playState !== 'running'))
  await shot(phone, 'family-add')

  // An iPad where Website Settings, Camera says Allow. After its first game nobody touches it any more.
  const ipad = await open({ width: 1024, height: 768 }, IPAD, ['camera'])
  await ipad.goto(scanned())
  await isCamera('iPad', 'ready')
  await text(phone, 'Ready under the TV')
  const sit = async code => {
    const player = await phone.context().newPage()
    await player.goto(house.gamesUrl + '#' + code)
    await player.locator('.avatar-tile').first().click()
    await player.locator('.btn-who').first().waitFor()
    // A tap in the first moment of a new screen is no answer.
    await player.waitForFunction(() => { document.querySelector('.btn-who')?.click(); return document.querySelector('.player-bar') }, null, { polling: 200 })
  }
  for (const game of ['bubbles', 'crab', 'pier']) {
    await startGame(house, game, sit)
    await isCamera('iPad', 'on')
    if (game === 'bubbles') await shot(ipad, 'camera-on')
    await until(() => house.games.hub.getRoom().getState().game?.state.step === 'meet', 'I see you!')
    for (let i = 0; i < 200 && house.games.hub.getRoom().getState().status === 'playing'; i++) {
      house.games.hub.dispatch({ type: 'operator-skip', stage: house.games.hub.getRoom().getState().stageNumber })
      await new Promise(done => setTimeout(done, 30))
    }
    await isCamera('iPad', 'ready')
    assert.equal(await ipad.evaluate(() => document.querySelector('video').srcObject), null, 'no picture between games')
  }
  await ipad.reload()
  await text(ipad, 'Leave me under the TV')
  await isCamera('iPad', 'ready')
  await shot(ipad, 'camera-waits')

  // One that asks each time. It says so, before a game and in one, and so does the TV.
  const other = await open({ width: 844, height: 390 }, IPHONE)
  await other.goto(scanned())
  await isCamera('iPhone', 'tap')
  await text(ipad, 'Not the camera any more')
  await text(phone, 'Tap it once')
  await other.context().grantPermissions(['camera'])
  await other.getByText('Allow the camera').click()
  await isCamera('iPhone', 'ready')
  await other.context().clearPermissions()
  await other.reload()
  await text(other, 'Tap once')
  await shot(other, 'camera-tap')
  await startGame(house, 'bubbles')
  await text(tv, 'Tap the iPhone')
  assert.deepEqual(wrong, [])
})
