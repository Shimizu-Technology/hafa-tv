// The shared phone panel and set-up on real pages, in a headless Chrome. Skipped where there is none. The game is Star Reach,
// and Bubble Pop for one that nobody can play with a thumb.
// PICTURES=<folder> keeps a picture of the phone at every size.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../fixture-server.mjs'
import { until } from '../live/tv-server.mjs'
import { MODULES_DIR, SAMPLES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`
// This server has no camera page. `there` pretends it does.
// `window.answer` is how it answers from then on: null is not at all.
const pretend = there => `const ask = window.fetch; window.answer = ${there === null ? null : there ? 200 : 404}
  window.fetch = (to, how) => String(to) === '/camera' ? new Promise(done => { if (answer) done(new Response('', { status: answer })) }) : ask(to, how)`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const button = [...document.querySelectorAll('.game-reach button, .game-bubbles button')].find(node => !node.disabled && node.innerText.includes(${JSON.stringify(text)})); button?.click(); return Boolean(button) })()`
// Taps until the next page is there. A phone may still show the page of the stage before: then the server refuses the tap,
// a new page comes, and somebody has to tap again.
const pressUntil = (text, there) => `Boolean(${there}) || (${press(text)}, false)`
const SIZES = [[320, 568], [390, 844], [844, 390]]

async function open(t, { camera, game = 'reach' }) {
  const browser = await openBrowser(t)
  if (!browser) { t.skip('no Chrome here'); return null }
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR, SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: 'about:blank' })
  for (const [page, url] of [[tv, `${server.screenUrl}/`], [phone, `${server.guestUrl}/#${server.getCode()}`]]) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${WATCH};${pretend(camera)}` })
    await page.send('Page.navigate', { url })
  }
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game, stage: room().stageNumber })
  return { server, tv, phone, room, skip: () => go({ type: 'operator-skip', stage: room().stageNumber }), state: () => room().game.state }
}

// Every button of the panel is on the screen without scrolling, and large enough for a thumb.
async function fits(page, name) {
  for (const [width, height] of SIZES) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await page.until(`innerWidth === ${width}`)
    const boxes = await page.run(`[...document.querySelectorAll('.game-reach button, .game-bubbles button')].map(node => { const box = node.getBoundingClientRect(); return [node.innerText, Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)] })`)
    if (process.env.PICTURES) await page.shot(join(process.env.PICTURES, `phone-${name}-${width}x${height}.png`))
    assert.ok(boxes.length > 0)
    for (const [name, left, top, right, bottom] of boxes) {
      assert.ok(left >= 0 && top >= 0 && right <= width && bottom <= height + 1 && bottom - top >= 44, `${name} at ${width} x ${height}: ${[left, top, right, bottom]}`)
    }
  }
}

test('which device is the camera: three buttons, the way to another device, and its page', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: true })
  if (!all) return
  const { server, tv, phone, room, state } = all
  await phone.until(says('Which device is the camera?'))
  for (const words of ['This phone', 'Another phone or iPad', 'No camera, my thumb', 'Clear the floor. Mind the ceiling fan. No socks.']) assert.ok(await phone.run(says(words)), words)
  await fits(phone, 'which')
  await phone.until(press('Another phone or iPad'))
  await phone.until(says('Scan this with it, here or on the TV. Then stand it under the TV.'))
  await fits(phone, 'another')
  await phone.until(press('Back'))
  await tv.until(says('Lay it on its side under the TV, screen facing you'), 'the pictures')
  const code = await tv.run(`(() => { const { top, bottom, left, right } = document.querySelector('.game-reach .join-code').getBoundingClientRect(); return { top, bottom, left, right } })()`)
  assert.ok(code.right - code.left >= 280 && code.top >= 0 && code.bottom <= 720 && code.right <= 1280, JSON.stringify(code))
  const other = server.addBotPlayer({ name: 'Two' })
  const camera = on => server.botDispatch(other, { type: 'act', stage: room().stageNumber, action: 'camera', fields: { on } })
  camera('soon')
  await tv.until(says('Getting the camera ready'))
  await phone.until(says('is getting the camera ready'))
  camera('no')
  await tv.until(says('The camera is off'))
  await phone.until(says('The camera is off.'))
  // Back from the camera's page, whose last word didn't get here: the TV hears from this one that it's off.
  server.hub.dispatch({ type: 'act', tokenHash: room().players[0].tokenHash, stage: room().stageNumber, action: 'camera', fields: { on: 'yes' } })
  await until(() => state().step === 'camera' && state().camera === null, 'the camera is off')
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
  await phone.until(press('This phone'))
  await phone.until(`location.pathname + location.hash === '/camera#now'`)
})

test('a server without a camera: a thumb plays, rests and goes on', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: false })
  if (!all) return
  const { tv, phone, room, skip, state } = all
  await phone.until(says('Play with my thumb'))
  assert.equal(await phone.run(says('This phone')), false)
  await fits(phone, 'thumb')
  await phone.until(pressUntil('Play with my thumb', `document.querySelector('.body-pad')`), 'the pad')
  for (const [width, height] of SIZES) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await phone.until(`innerWidth === ${width}`)
    const { top, bottom, high } = await phone.run(`(() => { const box = document.querySelector('.body-pad').getBoundingClientRect(); return { top: box.top, bottom: box.bottom, high: box.height } })()`)
    assert.ok(top >= 0 && bottom <= height + 1 && high >= 150, `${width}: ${top} ${bottom}`)
  }
  skip()
  await phone.until(says('Play again'))
  await fits(phone, 'rest')
  await phone.until(pressUntil('Play again', `document.querySelector('.body-pad')`), 'after a breath it can be pressed')
  await until(() => state()?.round === 2, 'the second round')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('a game nobody can play with a thumb says kindly what it needs, on the phone and the TV', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: false, game: 'bubbles' })
  if (!all) return
  const { tv, phone, skip } = all
  await phone.until(says('This game needs a camera'))
  for (const words of ['thumb', 'This phone']) assert.equal(await phone.run(says(words)), false, words)
  for (const [width, height] of SIZES) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await phone.until(`innerWidth === ${width}`)
    if (process.env.PICTURES) await phone.shot(join(process.env.PICTURES, `phone-no-camera-${width}x${height}.png`))
    assert.equal(await phone.run('document.documentElement.scrollWidth <= innerWidth'), true, `${width}`)
  }
  skip()
  await tv.until(says('This game needs a camera.'))
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('with a camera page the same game has only cameras to choose from', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: true, game: 'bubbles' })
  if (!all) return
  const { phone } = all
  await phone.until(says('Which device is the camera?'))
  for (const words of ['This phone', 'Another phone or iPad']) assert.ok(await phone.run(says(words)), words)
  assert.equal(await phone.run(says('thumb')), false)
  await fits(phone, 'which-bubbles')
  assert.deepEqual(await phone.run('wrong'), [])
})

test('no word about a camera page: a thumb can play at once, and after a few seconds there is a way on', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: null })
  if (!all) return
  const { phone, state } = all
  await phone.until(says('One moment'))
  assert.ok(await phone.run(says('No camera, my thumb')), 'at once')
  await phone.until(says('The camera page is slow'))
  await fits(phone, 'slow')
  await phone.run('window.answer = 200')
  await phone.until(press('Try again'))
  await phone.until(says('Which device is the camera?'))
  await phone.until(pressUntil('No camera, my thumb', `document.querySelector('.body-pad')`), 'the pad')
  await until(() => state().step === 'play' && state().thumb !== null, 'the thumb plays')
  assert.deepEqual(await phone.run('wrong'), [])
})

test('a rest whose camera is away: the phones say so, and offer only what works', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: true })
  if (!all) return
  const { server, phone, tv, room, skip, state } = all
  const other = server.addBotPlayer({ name: 'Two' })
  for (const on of ['soon', 'yes']) server.botDispatch(other, { type: 'act', stage: room().stageNumber, action: 'camera', fields: { on } })
  skip()
  skip()
  await phone.until(says('Play again'))
  server.botDispatch(other, { type: 'disconnect' })
  await phone.until(says('The camera is away.'), 'the room knows it', 40_000)
  assert.equal(await phone.run(says('Play again')), false)
  await phone.until(says('My turn!'))
  await fits(phone, 'away')
  await tv.until(`document.querySelector('.game-reach canvas')`)
  if (process.env.PICTURES) await tv.shot(join(process.env.PICTURES, 'tv-away.png'))
  await phone.until(pressUntil('Choose the camera again', says('Which device is the camera?')), 'the question')
  await until(() => state().step === 'camera' && state().camera === null, 'everybody chooses again')
  await phone.until(says('Which device is the camera?'))
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})
