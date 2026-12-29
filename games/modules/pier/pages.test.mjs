// The real TV page and a real phone page, in a headless Chrome. Skipped where there is none.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { until } from '../../live/tv-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`
// This server has no camera page. `there` pretends it does.
const pretend = there => `const ask = window.fetch; window.fetch = (to, how) => String(to) === '/camera' ? Promise.resolve(new Response('', { status: ${there ? 200 : 404} })) : ask(to, how)`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const button = [...document.querySelectorAll('.game-pier button')].find(node => !node.disabled && node.innerText.includes(${JSON.stringify(text)})); button?.click(); return Boolean(button) })()`

async function open(t, { camera }) {
  const browser = await openBrowser(t)
  if (!browser) { t.skip('no Chrome here'); return null }
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  for (const page of [tv, phone]) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${WATCH};${pretend(camera)}` })
    await page.send('Page.reload')
  }
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'pier', stage: room().stageNumber })
  return { server, tv, phone, room, go, skip, state: () => room().game.state }
}

// Upright and on its side, on the smallest phone and on a common one: the words are above everything the thumb and its ring can cover, and the
// button to press is there without scrolling.
const SIZES = [[320, 568], [568, 320], [390, 844], [844, 390]]
const turn = (page, [width, height]) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
const boxOf = (page, where) => page.run(`(() => { const { top, bottom, left, right } = document.querySelector(${JSON.stringify(where)}).getBoundingClientRect(); return { top, bottom, left, right } })()`)
async function fits(page, where) {
  for (const size of SIZES) {
    await turn(page, size)
    await page.until(`innerWidth === ${size[0]}`)
    const box = await boxOf(page, where)
    assert.ok(box.top >= 0 && box.bottom <= size[1] + 1, `${where} at ${size}: ${JSON.stringify(box)}`)
  }
  await turn(page, SIZES[0])
  await page.until(`innerWidth === ${SIZES[0][0]}`)
}

test('by thumb on real pages: one button, the pad and Jump on the smallest phone, the rest, the end', { timeout: 90_000 }, async t => {
  const all = await open(t, { camera: false })
  if (!all) return
  const { tv, phone, room, skip, state } = all
  await phone.until(says('Play with my thumb'))
  assert.equal(await phone.run(says('This phone')), false, 'there is no camera page here')
  await fits(phone, '.pier-big')
  await phone.until(press('Play with my thumb'))
  await phone.until(`document.querySelector('.pier-jump')`)
  assert.equal(state().step, 'run')
  const boxes = await phone.run(`['.pier-pad', '.pier-jump'].map(where => { const { top, bottom, height } = document.querySelector(where).getBoundingClientRect(); return { top, bottom, height } })`)
  assert.ok(boxes[1].bottom <= 568 && boxes[1].height >= 88 && boxes[0].height >= 190, JSON.stringify(boxes))
  await fits(phone, '.pier-jump')
  for (const size of SIZES) {
    await turn(phone, size)
    await phone.until(`innerWidth === ${size[0]}`)
    const [words, arrow, field] = [await boxOf(phone, '.pier-words'), await boxOf(phone, '.pier-me'), await boxOf(phone, '.pier-pad')]
    assert.ok(words.bottom <= field.top && arrow.bottom <= field.top && field.bottom - field.top >= 150, `${size}: ${JSON.stringify([words, arrow, field])}`)
    assert.equal(await phone.run(`getComputedStyle(document.querySelector('.pier-pad')).overflow`), 'hidden', 'the ring stays inside')
  }
  await turn(phone, SIZES[0])
  await phone.until(`innerWidth === 320`)
  // A thumb down, to the side: the ring is held.
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.pier-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height * 0.6 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 60, y }] })
  await phone.until(`document.querySelector('.pier-pad.is-held')`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // What to do comes to the phone by itself.
  await phone.until(`document.querySelector('.pier-arrow.is-on, .pier-arrow.is-back, .pier-arrow.is-down, .pier-jump.is-now')`, 'the hint for the first one')
  skip()
  await phone.until(says('Run again'))
  await fits(phone, '.pier-big')
  assert.equal(await phone.run(`document.querySelector('.pier-big').disabled`), true, 'a breath first')
  await phone.until(press('Run again'), 'and then it can be pressed')
  await until(() => state()?.step === 'run' && state().run === 2, 'the second run')
  while (room().status === 'playing') skip()
  await tv.until(says('Results'))
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('with a camera page: the big button leads to it, the TV says how, and the camera of somebody else', { timeout: 90_000 }, async t => {
  const all = await open(t, { camera: true })
  if (!all) return
  const { server, tv, phone, room, go, state } = all
  await phone.until(says('Which device is the camera?'))
  for (const words of ['This phone', 'Another phone or iPad', 'No camera, my thumb', 'Clear the floor. Mind the ceiling fan. No socks.']) assert.ok(await phone.run(says(words)), words)
  await fits(phone, '.pier-big')
  await fits(phone, '.pier-small')
  await phone.until(press('Another phone or iPad'))
  await phone.until(says('Scan the code there, or type the four letters.'))
  await fits(phone, '.pier-small')
  await phone.until(press('Back'))
  await phone.until(says('Which device is the camera?'))
  await until(() => state().step === 'camera', 'the pictures')
  await tv.until(says('Stand it up under the TV, screen facing you'))
  // The code is large enough to scan from the sofa, all of it is on the screen, and it's the room's own.
  await tv.until(`document.querySelector('.game-pier .join-code')`)
  const code = await boxOf(tv, '.game-pier .join-code')
  const [wide, high] = [code.right - code.left, code.bottom - code.top]
  assert.ok(wide >= 280 && Math.abs(high - wide) < 1 && code.top >= 0 && code.bottom <= 720 && code.right <= 1280, JSON.stringify(code))
  assert.ok(await tv.run(says(server.getCode())))
  const other = server.addBotPlayer({ name: 'Two' })
  const camera = on => server.botDispatch(other, { type: 'act', stage: room().stageNumber, action: 'camera', fields: { on } })
  camera('soon')
  await tv.until(says('Getting the camera ready'))
  assert.equal(await tv.run(`document.querySelector('.join-code')`), null)
  await phone.until(says('is getting the camera ready'))
  camera('no')
  await tv.until(says('The camera is off'))
  await phone.until(`(${says('The camera is off')}) && (${says('This phone')})`)
  // Back from the camera's page, whose last word didn't get here: the TV hears from this one that it's off.
  for (const on of ['soon', 'yes']) {
    go({ type: 'act', tokenHash: room().players[0].tokenHash, stage: room().stageNumber, action: 'camera', fields: { on } })
    await until(() => state().step === 'camera' && state().camera === null && state().off, `the camera is off after "${on}"`)
    await phone.until(`(${says('The camera is off')}) && (${says('This phone')})`)
  }
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
  await phone.until(press('This phone'))
  await phone.until(`location.pathname + location.hash === '/camera#now'`)
})
