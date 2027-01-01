// The living room for page tests: the real server in TV mode, its signed TV page in a headless Chrome, a remote, and a device
// under the TV with a made-up camera picture. PICTURES=<folder> keeps whatever `shot` takes. Null where there is no Chrome.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadContent } from './content.mjs'
import { loadGuestAssets } from './http.mjs'
import { HOST, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { openBrowser } from './test-browser.mjs'
import { DANCER, cameraBrowser, modelAssets } from './test-model.mjs'

const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Backspace: 8 }
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
export const GUARD = 1_600 // Right after the screen changed by itself, a key was for the one before.
export const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
export const press = text => `(() => { const node = [...document.querySelectorAll('button')].find(node => !node.disabled && node.offsetParent && node.innerText.includes(${JSON.stringify(text)})); node?.click(); return Boolean(node) })()`
const moduleDirs = [MODULES_DIR]

export async function openRoom(t, { model = DANCER, config = {}, ...options } = {}) {
  const browser = await openBrowser(t, { args: [
    '--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'
  ] })
  if (!browser) { t.skip('no Chrome here'); return null }
  const guestAssets = loadGuestAssets({ publicDir: fileURLToPath(new URL('public', import.meta.url)), art: loadContent().art, modules: (await loadModules(moduleDirs)).modules })
  for (const [route, asset] of modelAssets(t, model)) guestAssets.set(route, asset)
  // Every phone here has the same address, and one address may only open so many connections.
  const server = await startTvServer({ moduleDirs, config, options: { guestAssets, sharedPeer: '192.0.2.1', peerLimit: 60, ...options } })
  t.after(() => server.close())
  const { hub, screenOrigin, origin } = server.games
  const tv = await browser.page({ width: 1280, height: 720, url: `${screenOrigin}/` })
  await until(() => server.said.some(({ type }) => type === 'shown'), 'the TV to sign in')
  server.matched()
  const state = () => hub.getRoom().getState()
  const room = {
    browser, hub, tv, state, origin,
    step: () => state().game?.state?.step ?? null,
    at: screen => tv.until(`document.getElementById('stage')?.dataset.screen === '${screen}'`),
    text: css => tv.run(`document.querySelector(${JSON.stringify(css)})?.innerText ?? null`),
    shown: css => tv.run(`[...document.querySelectorAll(${JSON.stringify(css)})].filter(node => node.offsetParent).map(node => node.innerText.trim())`),
    // What's seen in the middle of the TV, over everything else there.
    top: () => tv.run(`(() => {
      const on = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
      return ['tv-leaving', 'tv-paused'].find(name => on.closest('.' + name)) ?? on.closest('#end-modal, #switch-modal')?.id ?? 'game'
    })()`),
    shot: async (name, page = tv) => { if (process.env.PICTURES) await page.shot(join(process.env.PICTURES, `${name}.png`)) },
    async press(...keys) {
      for (const key of keys) for (const type of ['keydown', 'keyup']) {
        await tv.run(`document.dispatchEvent(new KeyboardEvent('${type}', { key: '${key}', keyCode: ${KEYS[key]}, bubbles: true, cancelable: true }))`)
      }
    },
    ring: () => tv.run(`[...document.querySelectorAll('.is-focused')].find(node => node.offsetParent)?.dataset.focusKey ?? null`),
    // To a game with the arrows, wherever the wall has it.
    async walkTo(game) {
      const where = `(() => {
        const at = node => { const { left, top, width } = node.getBoundingClientRect(); return [left + width / 2, top] }
        const [here, there] = [at(document.querySelector('.is-focused')), at(document.querySelector('[data-game-id="${game}"]'))]
        return Math.abs(here[1] - there[1]) > 9 ? (there[1] > here[1] ? 'ArrowDown' : 'ArrowUp') : there[0] > here[0] ? 'ArrowRight' : 'ArrowLeft'
      })()`
      for (let i = 0; i < 20 && await room.ring() !== `game:${game}`; i++) {
        await tv.until(`document.querySelector('.is-focused') && document.querySelector('[data-game-id="${game}"]')`) // It may just be drawn again.
        await room.press(await tv.run(where))
      }
      assert.equal(await room.ring(), `game:${game}`)
    },
    async addCamera() {
      const ipad = await browser.page({ width: 1024, height: 768, mobile: true, url: 'about:blank' })
      await ipad.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15' })
      await ipad.send('Page.addScriptToEvaluateOnNewDocument', { source: cameraBrowser({ allowed: true }) })
      await ipad.send('Page.navigate', { url: `${origin}/camera#${hub.camera.giveCode(null).code}` })
      await until(() => hub.camera.who() && ['ready', 'tap'].includes(state().house?.doing), 'the camera')
      if (state().house.doing === 'tap') await ipad.until(press('Allow the camera'))
      await until(() => state().house?.doing === 'ready', 'the camera to be ready')
      return ipad
    },
  }
  return room
}
