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
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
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
  // A slow network, and the next pull has begun before the putt is sent: it still goes where the thumb let go.
  await phone.until(`posts.at(-1).x === null`)
  await phone.run(`window.quick = window.fetch; window.fetch = (url, more) => String(url).endsWith('/api/input') ? quick(url, more).then(res => new Promise(done => setTimeout(done, 250, res))) : quick(url, more)`)
  await touch('touchStart', 0, 0)
  await touch('touchMove', -40, 0)
  await touch('touchMove', -40, 30)
  await touch('touchEnd')
  await touch('touchStart', 0, 0)
  await touch('touchMove', 60, 0)
  await phone.until(`posts.at(-1).x > 0 && posts.some(post => post.button === 4)`)
  const second = await phone.run(`posts.find(post => post.button === 4)`)
  assert.ok(second.x < 0 && Math.abs(second.y / second.x + 0.75) < 0.05, JSON.stringify(second))
  await touch('touchMove', 0, 0)
  await touch('touchEnd')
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
  await tv.until(`document.querySelector('.golf-cover.is-count') && document.querySelectorAll('.golf-line').length === 5`)
  await phone.until(`document.querySelector('.game-golf.is-count')`)
  // A thumb that's held while the next hole comes lets go with the old one, and no arrow is left behind.
  while (room().game.state.step !== 'play') skip()
  await phone.until(`document.querySelector('.game-golf.is-play')`)
  await touch('touchStart', 0, 0)
  await touch('touchMove', -70, 0)
  await phone.until(`document.body.innerText.includes('Let go!') && posts.at(-1).x < 0`)
  const old = room().stageNumber
  while (room().stageNumber === old || room().game.state.step !== 'play') skip()
  await phone.until(`posts.at(-1).x === null || document.body.innerText.includes('Pull back, let go!')`)
  await touch('touchMove', -80, 0)
  await new Promise(done => setTimeout(done, 400))
  assert.equal(await phone.run(`document.body.innerText.includes('Let go!') || posts.some(post => post.round === ${room().stageNumber} && post.x !== null)`), false)
  await touch('touchEnd')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

// Dots of the course are made up here: one long hole, and a phone that has it for itself.
test('a full pull from every edge, on a small phone and one lying on its side, and "In!" with the place and a wave', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH })
  await phone.send('Page.reload')
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  go({ type: 'set-up', game: 'golf', key: 'time', value: 'relaxed' })
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'golf', stage: room().stageNumber })
  while (room().game?.state?.step !== 'play') go({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(`document.body.innerText.includes('Pull back, let go!')`)
  const touch = (type, ...at) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: at[0], y: at[1] }] : [] })
  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await phone.until(`innerWidth === ${width} && innerHeight === ${height}`)
    const { left, top, right, bottom } = await phone.run(`(({ left, top, right, bottom }) => ({ left, top, right, bottom }))(document.querySelector('.golf-pad').getBoundingClientRect())`)
    assert.ok(left >= 24 && right <= width - 24 && bottom <= height - 20, `${width}: away from the phone's own swipes: ${left} ${right} ${bottom}`)
    const [x, y] = [(left + right) / 2, (top + bottom) / 2]
    for (const [name, from, to] of [
      ['left', [left + 2, y], [2, y]], ['right', [right - 2, y], [width - 2, y]], ['bottom', [x, bottom - 2], [x, height - 2]], ['near the left', [100, y], [2, y]],
    ]) {
      await phone.run('void (posts.length = 0)')
      await touch('touchStart', ...from)
      await touch('touchMove', ...to)
      await phone.until(`posts.some(post => post.x !== null && Math.hypot(post.x, post.y) >= 97)`, `full strength from ${name} at ${width}`)
      await touch('touchMove', ...from)
      // A thumb that trembles is no putt, wherever it is.
      await phone.until(`document.body.innerText.includes('Pull back!')`)
      await phone.run('void (posts.length = 0)')
      for (const [dx, dy] of [[-4, 0], [4, 0], [0, 4], [0, -4], [-9, 0]]) {
        await touch('touchMove', from[0] + dx, from[1] + dy)
        assert.equal(await phone.run(`document.body.innerText.includes('Let go!')`), false, `${name} at ${width}: ${dx} ${dy}`)
      }
      await touch('touchEnd')
      assert.equal(await phone.run('posts.some(post => post.button > 0)'), false)
    }
    // The ring round the thumb is on the whole screen, not cut off by the pad.
    await touch('touchStart', left + 2, y)
    await phone.until(`!document.querySelector('.golf-ring').hidden`)
    assert.deepEqual(await phone.run(`(({ left, top, width, height }) => [left, top, width, height].map(Math.round))(document.querySelector('.golf-ring').getBoundingClientRect())`), [0, 0, width, height])
    await touch('touchEnd')
    await phone.until(`document.querySelector('.golf-ring').hidden`)
  }
  // The ball flies off the phone after a putt, and is back at once for whoever pulls again.
  const flights = () => phone.run(`document.querySelector('.golf-picture').getAnimations().length`)
  await touch('touchStart', 400, 200)
  await touch('touchMove', 330, 200)
  await touch('touchEnd')
  await phone.until(`document.querySelector('.golf-picture').getAnimations().length === 1`)
  await touch('touchStart', 400, 200)
  assert.equal(await flights(), 0)
  await touch('touchMove', 330, 200)
  await touch('touchEnd')
  assert.equal(await flights(), 1)
  await phone.run('window.dispatchEvent(new Event("blur"))')
  assert.equal(await flights(), 0)
  await phone.until('posts.at(-1).x === null')
  // Its ball is in. games/live/ has its own test of how a note gets here, so this one is given by hand.
  const words = () => phone.run(`document.querySelector('.golf-pad').innerText`)
  const note = numbers => phone.run(`import('/games/golf/phone.js').then(file => file.default.note(${JSON.stringify(numbers)}))`)
  for (const [width, height] of [[844, 390], [320, 568]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await phone.until(`innerWidth === ${width}`)
    await note([2, 1])
    assert.match(await words(), /In! 2 strokes[^]*1st[^]*Tap to wave!/)
    const boxes = await phone.run(`['words', 'points', 'cheer'].map(name => document.querySelector('.golf-' + name).getBoundingClientRect()).map(box => [box.top, box.bottom])`)
    assert.ok(boxes[0][1] <= boxes[1][0] && boxes[1][1] <= boxes[2][0], `nothing on top of each other at ${width}: ${JSON.stringify(boxes)}`)
    await phone.run('void (posts.length = 0)')
    await touch('touchStart', width / 2, height / 2)
    await touch('touchMove', width / 2 - 60, height / 2)
    await touch('touchEnd')
    await phone.until('posts.some(post => post.button >= 2)', 'a wave')
    assert.equal(await phone.run('posts.some(post => post.x !== null && Math.hypot(post.x, post.y) > 8)'), false, 'a wave is no pull')
    await note([2, 2])
    assert.match(await words(), /2nd/)
    await note([1, 1, 0])
    assert.match(await words(), /In! 1 stroke\b(?!s)/)
    await note([1, 1, 1])
    assert.match(await words(), /Hole in one!/)
    await note(null)
    assert.match(await words(), /Pull back, let go!/)
  }
  assert.deepEqual(await phone.run('wrong'), [])
})
