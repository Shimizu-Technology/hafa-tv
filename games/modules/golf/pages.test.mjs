// The real TV page and a real phone page, in a headless Chrome. Skipped where there is none.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))
window.posts = []; const send = window.fetch; window.fetch = (url, more) => { if (String(url).endsWith('/api/input')) posts.push(JSON.parse(more.body)); return send(url, more) }`

test('a hole on real pages: a pull, the putt where the thumb let go, a cancelled one, a tap, the card and the end', async t => {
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
  await phone.until(`document.body.innerText.includes('Leave')`)
  const [{ tokenHash }] = server.getRoom().getState().players
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  go({ type: 'set-up', game: 'golf', key: 'holes', value: 'three' })
  go({ type: 'start-game', tokenHash, game: 'golf', stage: room().stageNumber })
  await tv.until(`document.querySelector('.golf-cover.is-ready') && document.body.innerText.includes('Computer')`)
  await phone.until(`document.body.innerText.includes('This is your ball!')`)
  assert.ok(await phone.run(`document.querySelector('.golf-pad').getBoundingClientRect().bottom <= innerHeight + 1`), 'no scrolling')

  skip()
  await phone.until(`document.body.innerText.includes('Pull back, let go!')`)
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.golf-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  const touch = (type, ...at) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: x + at[0], y: y + at[1] }] : [] })
  const presses = () => phone.run(`Math.max(0, ...posts.map(post => post.button)) / 2`)
  // There and back: no putt.
  await touch('touchStart', 0, 0)
  await touch('touchMove', -60, 0)
  await phone.until(`document.body.innerText.includes('Let go!')`)
  await touch('touchMove', -4, 0)
  await phone.until(`document.body.innerText.includes('Pull back!')`)
  await touch('touchEnd')
  await phone.until(`posts.length > 0 && posts[posts.length - 1].x === null`)
  assert.equal(await presses(), 0)
  // The very last place counts, also when the thumb is quick.
  await touch('touchStart', 0, 0)
  await touch('touchMove', -30, 0)
  await touch('touchMove', -40, 30)
  await touch('touchEnd')
  await phone.until(`posts.some(post => post.button === 2)`)
  const putt = await phone.run(`posts.find(post => post.button === 2)`)
  assert.ok(putt.x < 0 && Math.abs(putt.y / putt.x + 0.75) < 0.05, JSON.stringify(putt))
  // What somebody set for their thumb in other games changes nothing here, and there's nothing to set.
  assert.equal(await phone.run(`document.querySelectorAll('.thumb-more, .thumb-open').length`), 0)
  const steered = []
  for (const name of ['Calm', 'Normal', 'Quick']) {
    await phone.run(`localStorage.setItem('hafa-thumb-steer', '${name}'); localStorage.setItem('hafa-thumb-slide', '${name}')`)
    await phone.send('Page.reload')
    await phone.until(`document.querySelector('.golf-pad') && document.body.innerText.includes('Pull back, let go!')`)
    await touch('touchStart', 0, 0)
    await touch('touchMove', -50, 20)
    await phone.until(`posts.some(post => post.x < -20)`)
    steered.push(await phone.run(`(({ x, y }) => [x, y])(posts.find(post => post.x < -20))`))
    await touch('touchMove', -2, 0)
    await touch('touchEnd')
  }
  assert.deepEqual(steered, [steered[0], steered[0], steered[0]])
  // A thumb that's lost is no putt.
  await touch('touchStart', 0, 0)
  await touch('touchMove', -50, 0)
  await touch('touchCancel')
  await phone.until(`posts.at(-1).x === null`)
  assert.equal(await presses(), 0, 'none since the page was loaded again')

  if (room().game.state.step === 'play') {
    const { golfers } = room().game.state
    go({ type: 'world', stage: room().stageNumber, outcome: { putts: golfers.map((_, i) => ({ strokes: i + 1, in: 100 })), best: null } })
  }
  await tv.until(`document.querySelector('.golf-cover.is-count') && document.querySelectorAll('.golf-line').length === 4`)
  await phone.until(`document.querySelector('.game-golf.is-count')`)
  while (room().status === 'playing') skip()
  await tv.until(`document.body.innerText.includes('Results')`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})
