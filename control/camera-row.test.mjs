// The house's camera on the family's page, in a real browser with the real servers: added with a code, ready, changed and
// removed from the row above the games, and still there after the games service starts again. Skipped where there's no
// Chrome. The body model is a stand-in. PICTURES=<folder> keeps a picture of every state.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULT_ART_DIR, loadContent } from '../games/content.mjs'
import { loadGuestAssets } from '../games/http.mjs'
import { loadModules } from '../games/modules.mjs'
import { until } from '../games/live/tv-server.mjs'
import { DEFAULT_PUBLIC_DIR } from '../games/server.mjs'
import { openBrowser } from '../games/test-browser.mjs'
import { DANCER, modelAssets } from '../games/test-model.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const CAMERA = ['--ignore-certificate-errors', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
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
// A Chrome without a window has no wake lock.
const awake = `if (navigator.wakeLock) navigator.wakeLock.request = async () => Object.assign(new EventTarget(), { release: async () => {} })`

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

async function open(t) {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: CAMERA })
  if (!browser) { t.skip('no Chrome'); return null }
  const { modules } = await loadModules()
  const guestAssets = loadGuestAssets({ publicDir: DEFAULT_PUBLIC_DIR, art: loadContent({ artDir: DEFAULT_ART_DIR }).art, modules })
  for (const [route, asset] of modelAssets(t, DANCER)) guestAssets.set(route, asset)
  const stateDir = mkdtempSync(join(tmpdir(), 'hafa-camera-state-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const showTv = url => tv.send('Page.navigate', { url: url ?? 'about:blank' })
  const house = await startHouse({ people: [someone], showTv, gamesConfig: { stateDir }, gamesOptions: { guestAssets, sharedPeer: '192.0.2.1' } })
  t.after(() => house.close())
  const [name, value] = someone.cookie.split('=')
  return {
    house,
    async page({ agent, url, ...size }) {
      const it = await browser.page({ mobile: true, ...size, url: 'about:blank' })
      await it.send('Emulation.setUserAgentOverride', { userAgent: agent })
      await it.send('Page.addScriptToEvaluateOnNewDocument', { source: awake })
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
  const family = await page({ width: 390, height: 844, agent: IPHONE, url: house.control.origin + '/games' })
  await family.until(reads('none', 'Add a camera'))
  await fits(family, 'none')
  await family.run(tap('games-camera'))
  await family.until(`document.querySelector('dialog[open] .camera-code svg')`)
  assert.ok(await family.run(says('Use this phone')))
  await fits(family, 'add')

  // Whoever scans it opens this address.
  const ipad = await page({ width: 1024, height: 768, agent: IPAD, url: `${house.gamesUrl}camera#${house.games.hub.camera.giveCode().code}` })
  await family.until(`!document.querySelector('dialog[open]')`, 'the sheet closes by itself')
  await family.until(reads('tap', 'Tap it once'))
  await allow(ipad)
  await family.until(reads('ready', 'Ready under the TV'))
  assert.ok(await family.run(`${row}.innerText.includes('iPad is the camera')`))
  await fits(family, 'ready')

  // Nobody has to do anything on the iPad, and the row never says there's none.
  await house.restartGames()
  await ipad.until(says('Leave me under the TV'), 'back', 20_000)
  await family.until(reads('ready', 'Ready under the TV'), 'the same one', 20_000)

  await ipad.go('about:blank')
  await family.until(reads('asleep', 'Asleep'), 'asleep', 15_000)
  await fits(family, 'asleep')
  await family.run(tap('games-camera'))
  await family.until(`document.querySelector('dialog[open] .camera-code svg')`)
  await fits(family, 'change')
  await family.run(tap('camera-remove'))
  assert.ok(house.games.hub.camera.who(), 'one tap in passing removes nothing')
  await family.run(tap('camera-remove'))
  await family.until(reads('none', 'Add a camera'))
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
  const { hub } = house.games
  void house.tv.openGames()
  await until(() => hub.getRoom(), 'the room on the TV')
  hub.join('a'.repeat(64), hub.getRoom().getState().code, 'avatar-01')
  const started = hub.dispatch({ type: 'start-game', tokenHash: 'a'.repeat(64), stage: hub.getRoom().getState().stageNumber, game: 'bubbles' })
  assert.ok(started.ok, started.code)
  await phone.until(`location.pathname === '/camera'`, 'by itself', 20_000)
  await phone.until(`document.querySelector('main').dataset.preview === 'on'`, 'on', 15_000)
})
