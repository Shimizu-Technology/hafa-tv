// The real TV page and a real phone page, in a headless Chrome. Skipped where there is none.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { until } from '../../live/tv-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`

test('a round on real pages: the explaining, a thumb and the button, the points, the end', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  for (const page of [tv, phone]) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH })
    await page.send('Page.reload')
  }
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const [{ id, tokenHash }] = server.getRoom().getState().players
  const room = () => server.getRoom().getState()
  const state = () => room().game.state
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  go({ type: 'start-game', tokenHash, game: 'eels', stage: room().stageNumber })

  await tv.until(`document.body.innerText.includes("don't bump an eel!")`)
  await phone.until(`document.body.innerText.includes('This is your eel!')`)
  // Everything a thumb needs is on the smallest phone, with no scrolling.
  assert.ok(await phone.run(`document.querySelector('.eels-dash').getBoundingClientRect().bottom <= innerHeight`))
  assert.ok(await phone.run(`document.querySelector('.eels-pad').getBoundingClientRect().height >= 200`))

  skip()
  await until(() => state().step === 'play', 'the round')
  await phone.until(`document.body.innerText.includes('Point with your thumb!')`)
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.eels-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 50, y }] })
  await phone.until(`!document.body.innerText.includes('Point with your thumb!')`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await tv.until(`document.querySelector('.eels-cover').hidden`)
  const outcome = { eels: state().eels.map(({ id: who }) => (who === id ? { longest: 40, points: 52, caught: 2 } : { longest: 20, points: 20, caught: 0 })) }
  if (state().step === 'play') go({ type: 'world', stage: room().stageNumber, outcome })
  await tv.until(`document.querySelector('.eels-cover.is-count') && document.body.innerText.includes('ate the most!')`, 'the points on the TV')
  await phone.until(`document.querySelector('.game-eels.is-count')`, 'the points on the phone')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})
