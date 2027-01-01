// The evening belongs to the living room, on the real pages: the signed TV page and the device under the TV, in a headless
// Chrome with a made-up camera picture. Skipped where there is no Chrome. PICTURES=<folder> keeps a picture of every state.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadContent } from './content.mjs'
import { loadGuestAssets } from './http.mjs'
import { HOST, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { LEAVING_MS } from './room.mjs'
import { openBrowser } from './test-browser.mjs'
import { DANCER, cameraBrowser, modelAssets } from './test-model.mjs'

const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Backspace: 8 }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const GUARD = 1_600 // Right after the screen changed by itself, a key was for the one before.
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const node = [...document.querySelectorAll('button')].find(node => !node.disabled && node.offsetParent && node.innerText.includes(${JSON.stringify(text)})); node?.click(); return Boolean(node) })()`
const moduleDirs = [MODULES_DIR]

async function openRoom(t, options = {}) {
  const browser = await openBrowser(t, { args: [
    '--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'
  ] })
  if (!browser) { t.skip('no Chrome here'); return null }
  const guestAssets = loadGuestAssets({ publicDir: fileURLToPath(new URL('public', import.meta.url)), art: loadContent().art, modules: (await loadModules(moduleDirs)).modules })
  for (const [route, asset] of modelAssets(t, DANCER)) guestAssets.set(route, asset)
  const server = await startTvServer({ moduleDirs, options: { guestAssets, sharedPeer: '192.0.2.1', ...options } })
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
      for (let i = 0; i < 20 && await room.ring() !== `game:${game}`; i++) await room.press(await tv.run(where))
      assert.equal(await room.ring(), `game:${game}`)
    },
    async addCamera() {
      const ipad = await browser.page({ width: 1024, height: 768, mobile: true, url: 'about:blank' })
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

test('with the remote alone: choose a game, play it, go on between rounds, change the game, and all three ways on after it', { timeout: 120_000 }, async t => {
  const room = await openRoom(t)
  if (!room) return
  const { tv, hub, state, step } = room
  await room.at('lobby')
  assert.equal(await room.text('.tv-wall-tile'), null, 'without a camera and a phone there is nothing to play')
  await room.addCamera()
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  await room.shot('tv-nobody-with-a-phone')
  await room.walkTo('bubbles')
  await room.press('Enter')
  await tv.until(`document.querySelector('[data-game-id="bubbles"]').classList.contains('is-chosen')`)
  await room.press('Enter')
  await until(() => step() === 'meet', 'the camera to see somebody')
  assert.equal(state().players.length, 0)
  hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
  hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
  await until(() => step() === 'rest', 'the rest')
  await tv.until(`document.getElementById('back-hint').innerText.includes('Next round')`)
  await pause(GUARD)
  await room.shot('tv-between-rounds')
  await room.press('Enter')
  await until(() => step() === 'play', 'the next round')

  // Another game, over the one that waits.
  await pause(GUARD)
  await room.press('Enter', 'ArrowLeft')
  await room.shot('tv-bar')
  await room.press('Enter')
  await room.at('choosing')
  const { tick, stageNumber } = { tick: hub.getRoom().getState().game.state.step, ...state() }
  await room.shot('tv-another-game')
  await room.press('Backspace')
  await room.at('panel')
  await tv.until(`document.querySelector('canvas') !== null`)
  assert.deepEqual([step(), state().stageNumber, state().pause], [tick, stageNumber, null])
  await pause(500)
  await room.shot('tv-goes-on')
  await room.press('Backspace', 'ArrowRight', 'Enter')
  await room.at('choosing')
  await room.walkTo('pier')
  await room.press('Enter')
  assert.match(await room.text('#switch-modal'), /^Stop .+ and play .+\?/)
  await room.shot('tv-question')
  await room.press('Enter')
  await until(() => state().game?.kind === 'pier', 'the other game')
  await until(() => step() === 'meet', 'the camera to go along')

  // Paused on the family's page: the TV says so, and OK goes on.
  hub.dispatch({ type: 'operator-pause', game: 'pier' })
  await tv.until(`!document.querySelector('.tv-paused')?.hidden && ${says('Press OK to go on')}`)
  await room.shot('tv-paused')
  await pause(GUARD)
  await room.press('Enter')
  await until(() => state().pause === null, 'the game to go on')
  await tv.until(`document.querySelector('.tv-paused').hidden`)

  for (let i = 0; i < 200 && state().status === 'playing'; i++) {
    hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
    await pause(40)
  }
  await room.at('results')
  assert.deepEqual(await room.shown('.results-actions button'), ['Back to photos', 'Play again', 'Another game'])
  assert.doesNotMatch(await room.text('#screen-root'), /Everybody left/)
  await pause(GUARD)
  await room.shot('tv-results')
  await room.press('Enter')
  await until(() => state().status === 'playing', 'the same game again')
})

test('the phone that started it goes: the TV shows nothing of it, and two hands up go on', { timeout: 120_000 }, async t => {
  const room = await openRoom(t)
  if (!room) return
  const { tv, hub, state, step } = room
  await room.at('lobby')
  await room.addCamera()
  const phone = { tokenHash: 'one', connectionId: 'one' }
  assert.ok(hub.dispatch({ type: 'join', code: state().code, avatar: 'avatar-01', ...phone }).ok)
  assert.ok(hub.dispatch({ type: 'start-game', tokenHash: 'one', game: 'bubbles', stage: state().stageNumber, known: true }).ok)
  await until(() => ['ready', 'meet'].includes(step()), 'the game')
  while (step() !== 'play') { hub.dispatch({ type: 'operator-skip', stage: state().stageNumber }); await pause(40) }
  await room.at('panel')
  hub.dispatch({ type: 'disconnect', ...phone })
  const before = await tv.run(`document.body.innerText`)
  await pause(11_000) // Away, as far as the room is concerned.
  assert.ok(state().players[0].away)
  assert.equal(state().pause, null)
  assert.doesNotMatch(await tv.run(`document.body.innerText`), /away|paused|waiting/i, before)
  await room.shot('tv-phone-has-gone')
  if (step() === 'play') hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
  await until(() => step() === 'rest', 'the rest')
  await room.shot('tv-rest-without-a-phone')
  await pause(GUARD)
  await room.press('Enter')
  await until(() => step() === 'play', 'the next round')

  // A game on the phones needs that one. The TV says what it waits for, and it goes on by itself.
  assert.ok(hub.dispatch({ type: 'connect', ...phone }).ok)
  assert.ok(hub.dispatch({ type: 'play-game', tokenHash: 'one', game: 'canoe', stage: state().stageNumber }).ok)
  await until(() => state().game?.kind === 'canoe', 'the race')
  hub.dispatch({ type: 'disconnect', ...phone })
  await tv.until(says('Open the game on a phone and it goes on'))
  await pause(400)
  await room.shot('tv-waits-for-a-phone')
  hub.dispatch({ type: 'connect', ...phone })
  await tv.until(`document.querySelector('.tv-paused').hidden`)
  assert.equal(state().status, 'playing')
})

const comeIn = ({ hub, state }, name) => {
  const phone = { tokenHash: name, connectionId: name }
  assert.ok(hub.dispatch({ type: 'join', code: state().code, avatar: `avatar-0${state().players.length + 1}`, ...phone }).ok)
  return phone
}

test('a paused evening that’s forgotten: the TV says it goes back to the photos over everything else, and a key is for that alone', { timeout: 120_000 }, async t => {
  const room = await openRoom(t, { nobodyMs: LEAVING_MS + 5_000 }) // As if it were 10 minutes.
  if (!room) return
  const { tv, hub, state } = room
  const leaves = `document.querySelector('.tv-leaving')?.hidden === false`
  await room.at('lobby')
  comeIn(room, 'one')
  // Once before, so that what's made later lies over it in the page.
  await tv.until(leaves)
  await room.press('ArrowRight')
  assert.ok(hub.dispatch({ type: 'operator-play', game: 'match', stage: state().stageNumber }).ok)
  await room.at('how-to')
  assert.ok(hub.dispatch({ type: 'operator-pause', game: 'match' }).ok)
  await tv.until(says('Press OK to go on'))
  assert.equal(await room.top(), 'tv-paused')
  await room.press('Backspace')
  assert.equal(await room.top(), 'end-modal', 'the question is over the pause it was asked in')
  await room.press('Backspace')
  await tv.until(leaves)
  assert.equal(await room.top(), 'tv-leaving')
  await room.shot('tv-leaving-over-paused')
  await room.press('Enter')
  assert.deepEqual([await room.top(), state().pause.why], ['tv-paused', 'asked'], 'it only says that somebody is there')
})

test('OK on a paused game goes on with it and does nothing else, and on one that waits for a phone it opens the ways on', { timeout: 120_000 }, async t => {
  const room = await openRoom(t)
  if (!room) return
  const { tv, hub, state } = room
  await room.at('lobby')
  const phone = comeIn(room, 'one')
  assert.ok(hub.dispatch({ type: 'operator-play', game: 'match', stage: state().stageNumber }).ok)
  await room.at('how-to')
  const { stageNumber } = state()
  assert.ok(hub.dispatch({ type: 'operator-pause', game: 'match' }).ok)
  await tv.until(says('Press OK to go on'))
  await pause(GUARD)
  await room.press('Enter')
  await until(() => state().pause === null, 'the game to go on')
  assert.equal(state().stageNumber, stageNumber, 'the how-to is still there')

  assert.ok(hub.dispatch({ type: 'operator-play', game: 'canoe', stage: state().stageNumber }).ok)
  await room.at('panel')
  await pause(GUARD)
  // The bar is open when the phone goes.
  while (await tv.run(`document.getElementById('round-bar').hidden`)) { await room.press('Enter'); await pause(300) }
  hub.dispatch({ type: 'disconnect', ...phone })
  await tv.until(says('Waiting for a phone'))
  await until(() => tv.run(`document.getElementById('round-bar').hidden`), 'the bar under it to close')
  await pause(GUARD)
  await room.press('Enter')
  assert.equal(await tv.run(`document.getElementById('round-bar').hidden`), true, 'nothing opens where nobody sees it')
  assert.equal(await room.top(), 'end-modal')
  assert.deepEqual(await room.shown('#end-modal button'), ['Keep waiting', 'Another game', 'Back to photos'])
  await room.shot('tv-waiting-ways-on')
  await room.press('Backspace')
  assert.equal(await room.top(), 'tv-paused')
  await room.press('Enter', 'ArrowRight', 'Enter')
  await room.at('choosing')
  assert.equal(state().pause.why, 'choosing')
})
