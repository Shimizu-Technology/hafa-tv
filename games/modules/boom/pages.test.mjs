// Real TV page and real phone page in headless Chrome. Skipped where Chrome is absent.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { until } from '../../live/tv-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`

test('a solo game vs computer players on real pages: ready, thumb + Drop, count, results', async t => {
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
  const [{ tokenHash }] = server.getRoom().getState().players
  const room = () => server.getRoom().getState()
  const state = () => room().game.state
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  const end = () => go({
    type: 'world',
    stage: room().stageNumber,
    outcome: { order: [1_000_000, 400, 300, 200], hits: [2, 0, 0, 0], castles: [3, 1, 0, 0], comebacks: [0, 0, 0, 0] },
  })
  go({ type: 'start-game', tokenHash, game: 'boom', stage: room().stageNumber })

  await tv.until(`document.body.innerText.includes('Drop a coconut, then run!') && document.body.innerText.includes('Computer')`)
  await phone.until(`document.body.innerText.includes('This is your crab!') && document.body.innerText.includes('Drop!')`)
  assert.ok(await phone.run(`document.querySelector('.boom-drop').getBoundingClientRect().bottom <= innerHeight`))
  assert.ok(await phone.run(`document.querySelector('.boom-pad').getBoundingClientRect().height >= 200`))

  skip()
  await until(() => state().step === 'play', 'the round')
  await phone.until(`document.body.innerText.includes('Slide your thumb!')`)
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.boom-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 48, y }] })
  await phone.until(`document.querySelector('.boom-me').style.transform.includes('rotate')`, 'crab leans')
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

  if (state().step === 'play') end()
  await tv.until(`document.querySelector('.boom-cover.is-count') && /last crab standing!|share the beach!|got splashed!/.test(document.body.innerText)`)
  await phone.until(`document.querySelector('.game-boom.is-count')`)
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})
