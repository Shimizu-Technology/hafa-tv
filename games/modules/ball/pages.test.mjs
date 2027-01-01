// The real TV page and a real phone page, in a headless Chrome. Skipped where there is none.

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { until } from '../../live/tv-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`

test('on real pages: the explaining, a thumb and the button, the score, the end, and the smallest phone both ways', async t => {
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
  const end = goal => go({ type: 'world', stage: room().stageNumber, outcome: { goal, by: -1, left: 0, saves: state().crabs.map(() => 0), lines: state().crabs.map(() => 0), ran: 900, played: state().crabs.map(() => 900), there: state().crabs.map(() => true) } })
  go({ type: 'start-game', tokenHash, game: 'ball', stage: room().stageNumber })

  await tv.until(`document.querySelector('.ball-demo')`)
  await phone.until(`document.body.innerText.includes('Their goal')`)
  await phone.until(`document.querySelector('.ball-me').getContext('2d').getImageData(160, 230, 1, 1).data[3] === 255`, 'the crab to be drawn')
  skip()
  await until(() => state().step === 'play', 'the kick-off')
  await phone.until(`document.querySelector('.game-ball.is-play')`)
  // Everything a thumb needs is on the smallest phone, upright and on its side, with no scrolling.
  const whole = `['.ball-pad', '.ball-kick', '.ball-me', '.ball-way', '.ball-words'].every(name => {
    const box = document.querySelector(name).getBoundingClientRect()
    return box.width > 0 && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
  })`
  const apart = `(() => {
    const [a, b] = ['.ball-me', '.ball-way'].map(name => document.querySelector(name).getBoundingClientRect())
    return a.right <= b.left || b.right <= a.left
  })()`
  for (const [width, height] of [[568, 320], [320, 568]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await phone.until(`innerWidth === ${width}`)
    assert.ok(await phone.run(whole), `${width} by ${height}: something is cut`)
    assert.ok(await phone.run(apart), `${width} by ${height}: the crab and the arrow`)
    assert.ok(await phone.run(`document.querySelector('.ball-pad').getBoundingClientRect().height >= 170`))
    if (process.env.BALL_PICTURES) writeFileSync(`${process.env.BALL_PICTURES}/phone-${width}.png`, Buffer.from((await phone.send('Page.captureScreenshot')).data, 'base64'))
  }

  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.ball-kick').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.until(`document.querySelector('.ball-fill').getAnimations().length === 1`, 'the button to fill up')
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await phone.until(`document.querySelector('.ball-fill').getAnimations().length === 0`, 'the button to be empty again')
  if (state().step === 'play') end(0)
  await tv.until(`document.querySelector('.ball-cover.is-half') && document.body.innerText.includes('Half time!')`, 'half time on the TV')
  await phone.until(`document.querySelector('.game-ball.is-half')`, 'half time on the phone')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)

  // The heading on this phone after a game: the team when it won or nobody did, and the quiet word when the others won.
  for (const result of ['won', 'lost', 'level']) {
    await phone.until(`document.body.innerText.includes('Play again')`)
    go({ type: 'start-game', tokenHash, game: 'ball', stage: room().stageNumber })
    while (state().step !== 'play') skip()
    const mine = state().teams[id]
    const [first, name] = [result === 'level' ? -1 : result === 'won' ? mine : 1 - mine, ['Coral', 'Lagoon'][mine]]
    while (state()?.step !== 'end') state().step === 'play' ? end(state().score[0] + state().score[1] ? -1 : first) : skip()
    skip()
    const says = { won: `${name} team wins!`, lost: 'Results', level: 'Level, 0 to 0!' }[result]
    await phone.until(`document.querySelector('h1.screen-title')?.textContent === ${JSON.stringify(says)}`, `the phone to say "${says}"`)
    if (process.env.BALL_PICTURES) writeFileSync(`${process.env.BALL_PICTURES}/phone-${result}.png`, Buffer.from((await phone.send('Page.captureScreenshot')).data, 'base64'))
  }
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('at 320x568 with uneven teams, "You\'re one fewer, so your goal is smaller" stays clear of the pad ring', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const [{ id, tokenHash }] = server.getRoom().getState().players
  server.addBotPlayer({ name: 'Two' })
  server.addBotPlayer({ name: 'Three' })
  const room = () => server.getRoom().getState()
  const state = () => room().game.state
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })

  // Start until our phone is on the 1-player smaller-goal side (3 players -> 1 vs 2).
  for (let tries = 0; tries < 30; tries++) {
    go({ type: 'start-game', tokenHash, game: 'ball', stage: room().stageNumber })
    if (state().teams[id] === state().small) break
    while (room().status === 'playing') skip()
  }
  assert.equal(state().teams[id], state().small, 'phone is on the smaller-goal team')
  while (state().step !== 'play') skip()
  await phone.until(`document.body.innerText.includes("You're one fewer, so your goal is smaller")`)

  const layout = await phone.run(`(() => {
    const pad = document.querySelector('.ball-pad').getBoundingClientRect()
    const more = document.querySelector('.ball-more').getBoundingClientRect()
    const ring = document.querySelector('.live-ring').getBoundingClientRect()
    const crab = document.querySelector('.ball-me').getBoundingClientRect()
    const way = document.querySelector('.ball-way').getBoundingClientRect()
    return {
      moreTop: more.top, moreBottom: more.bottom, moreLeft: more.left, moreRight: more.right,
      ringTop: ring.top, padLeft: pad.left, padRight: pad.right,
      crabRight: crab.right, crabLeft: crab.left, wayLeft: way.left, wayRight: way.right,
    }
  })()`)
  assert.ok(layout.moreBottom <= layout.ringTop, `smaller-goal line (${layout.moreBottom.toFixed(1)}) must stay above pad ring (${layout.ringTop.toFixed(1)})`)
  assert.ok(layout.moreLeft >= layout.padLeft && layout.moreRight <= layout.padRight, 'smaller-goal line stays inside pad')
})
