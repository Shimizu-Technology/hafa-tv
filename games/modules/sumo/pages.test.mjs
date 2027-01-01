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
  await phone.until(`!document.getElementById('more-btn').hidden`)
  const [{ id, tokenHash }] = server.getRoom().getState().players
  server.addBotPlayer({ name: 'Two' })
  const room = () => server.getRoom().getState()
  const state = () => room().game.state
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  const end = (last, bumps) => go({ type: 'world', stage: room().stageNumber, outcome: { last, stayed: true, bumps } })
  go({ type: 'set-up', game: 'sumo', key: 'rounds', value: 'three' })
  go({ type: 'start-game', tokenHash, game: 'sumo', stage: room().stageNumber })

  await tv.until(`document.body.innerText.includes('Bump them off the island!')`)
  await phone.until(`document.body.innerText.includes('This is your crab!')`)
  await phone.until(`document.querySelector('.sumo-me').getContext('2d').getImageData(160, 208, 1, 1).data[3] === 255`, 'the crab to be drawn')
  // Everything a thumb needs is on the smallest phone, with no scrolling.
  assert.ok(await phone.run(`document.querySelector('.sumo-bump').getBoundingClientRect().bottom <= innerHeight`))
  assert.ok(await phone.run(`document.querySelector('.sumo-pad').getBoundingClientRect().height >= 200`))

  skip()
  await until(() => state().step === 'play', 'the round')
  await phone.until(`document.body.innerText.includes('Slide your thumb!')`)
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.sumo-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 50, y }] })
  await phone.until(`document.querySelector('.sumo-me').style.transform.includes('rotate')`, 'the crab to lean')
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // The stage may have moved on by itself on a slow computer. Then the points are there already.
  if (state().step === 'play') end([state().crabs.findIndex(crab => crab.id === id)], state().crabs.map(crab => (crab.id === id ? 1 : 0)))
  await tv.until(`document.querySelector('.sumo-cover.is-count') && /stayed on!|share it!/.test(document.body.innerText)`, 'the points on the TV')
  await phone.until(`document.querySelector('.game-sumo.is-count')`, 'the points on the phone')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})
