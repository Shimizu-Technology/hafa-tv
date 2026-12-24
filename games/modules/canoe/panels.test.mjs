// Canoe Race on a real phone page and a real TV page.

import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const place = `(() => { // Where the canoe is on the pad, from 0 on the left to 1.
  const canoe = document.querySelector('.canoe-me').getBoundingClientRect()
  const pad = document.querySelector('.canoe-pad').getBoundingClientRect()
  return (canoe.left + canoe.width / 2 - pad.left) / pad.width
})()`

test('in real pages: the how-to moves, the canoe follows a thumb, and everyone sees who won', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(says('Leave'))
  server.addBotPlayer({ name: 'Two' })
  const room = () => server.getRoom().getState()
  const dispatch = command => assert.ok(server.hub.dispatch(command).ok)

  // The first picture of an animation can have an earlier time than the moment it was asked for.
  await tv.run('(() => { const now = performance.now.bind(performance); performance.now = () => now() + 60 })()')
  dispatch({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'canoe', stage: room().stageNumber })
  await tv.until(says('Steer round the reef. Ride the waves!'))
  const demo = `document.querySelector('.canoe-demo').toDataURL()`
  await tv.run(`window.first = ${demo}; true`)
  await tv.until(`${demo} !== window.first && (window.second = ${demo})`)
  await tv.until(`${demo} !== window.second`)

  await phone.until(says("I'm ready"))
  await phone.run(`document.querySelector('.canoe-ready').click()`)
  await tv.until(`document.querySelectorAll('.canoe-who.is-ready').length === 1`)
  dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(says('Slide your thumb!'))
  const start = room().game.state.lanes[0] === 0 ? [0.1, 0.45] : [0.55, 0.9]
  await phone.until(`${place} > ${start[0]} && ${place} < ${start[1]}`, 'the canoe in its own lane')

  const touch = (type, ...touchPoints) => phone.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', { x: 160, y: 400 })
  await touch('touchMove', { x: 230, y: 400 })
  await phone.until(`Math.abs(${place} - (230 - document.querySelector('.canoe-pad').getBoundingClientRect().left) / document.querySelector('.canoe-pad').clientWidth) < 0.02`, 'the canoe under the thumb')
  await phone.until(says('Look at the TV!'))
  await touch('touchEnd')
  await pause(100)
  assert.ok(await phone.run(place) > 0.6, 'it stays there without the thumb')

  // Two thumbs: the newest one steers, also when the other one trembles.
  const [resting, newest] = [{ x: 100, y: 400, id: 0 }, { x: 230, y: 400, id: 1 }]
  await touch('touchStart', resting)
  await phone.until(`${place} < 0.4`)
  await touch('touchStart', resting, newest)
  await phone.until(`${place} > 0.6`)
  await touch('touchMove', { ...resting, x: 106 }, newest)
  await pause(300)
  assert.ok(await phone.run(place) > 0.6, 'the resting thumb moves nothing')
  await touch('touchEnd', { ...resting, x: 106 })
  await touch('touchMove', { ...resting, x: 112 })
  await phone.until(`${place} < 0.4`, 'the thumb that is left')
  await touch('touchEnd')

  dispatch({ type: 'world', stage: room().stageNumber, outcome: { places: [2, 1], close: false } })
  await tv.until(says('Two wins!'))
  await phone.until(`${says('2nd')} && ${says('+1 point')}`)
  assert.ok(await phone.run(says('Good paddling!')), 'not "So close!", because it was not')
  assert.equal(await tv.run(says('This game had a problem')), false)
})
