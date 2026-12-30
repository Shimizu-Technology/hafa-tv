import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { openBrowser } from '../../test-browser.mjs'

const sizes = [[320, 568], [390, 844], [844, 390]]
const boot = `window.errors = [];
  addEventListener('error', e => errors.push(e.message));
  addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  let games; Object.defineProperty(window, 'HafaGames', { get: () => games, set(all) {
    games = all; const { add } = all; all.add = (id, panel) => {
      const { frame } = panel; panel.frame = numbers => { window.batFrame = numbers; frame(numbers) }; add(id, panel);
    };
  }})`

const bounds = selector => `(() => {
  const { left, top, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return { left, top, width, height };
})()`

async function point(page, type, x, y) {
  await page.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
}

async function openMatch(t, cameraAvailable = false) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: boot })
  await tv.send('Page.navigate', { url: `${server.screenUrl}/` })
  const source = cameraAvailable ? boot + `;const fetchPage = window.fetch;
    window.fetch = (url, options) => String(url) === '/camera' ?
      Promise.resolve(new Response('', { status: 200 })) : fetchPage(url, options)` : boot
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source })
  await phone.send('Page.navigate', { url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until("document.querySelector('.avatar-tile')")
  await phone.run("document.querySelector('.avatar-tile').click()")
  await phone.until("document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null")

  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch({ stage: room().stageNumber, ...command }).ok, command.type)
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'bat' })
  await tv.until("document.querySelector('.game-bat canvas')")
  go({ type: 'operator-skip' })
  return { server, tv, phone, go }
}

test('the thumb can steer, flap twice from one spot and dive', { timeout: 50_000 }, async t => {
  const match = await openMatch(t)
  if (!match) return
  const { tv, phone } = match
  // The phone may still show the page of the stage before. Then the server refuses the tap, a new page comes, and one has to
  // tap again: so it taps until the pad is there.
  await phone.until(`document.querySelector('.body-press')?.textContent === 'Flap!' || (() => {
    const button = document.querySelector('.game-bat .body-big:not([disabled])')
    if (button?.textContent === 'Play with my thumb') button.click()
    return false
  })()`, 'the pad')
  await tv.until('window.batFrame?.[0] === 2 && batFrame[1][0] >= 1', 'the bat begins to fly')

  for (const [width, height] of sizes) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await phone.until(`innerWidth === ${width} && innerHeight === ${height}`)
    const pad = await phone.run(bounds('.body-pad'))
    const button = await phone.run(bounds('.body-press'))
    assert.ok(pad.height >= 150, JSON.stringify(pad))
    assert.ok(button.width >= 44 && button.height >= 44, JSON.stringify(button))
    assert.ok(button.top >= 0 && button.top + button.height <= height, JSON.stringify(button))
    assert.ok(button.left >= 0 && button.left + button.width <= width, JSON.stringify(button))
    assert.equal(await phone.run('document.documentElement.scrollWidth - innerWidth'), 0)
    if (process.env.PICTURES) await phone.shot(join(process.env.PICTURES, `phone-flight-${width}x${height}.png`))
    t.diagnostic(`${width}×${height}: button top ${Math.round(button.top)} and height ${Math.round(button.height)}, no horizontal overflow`)
  }

  await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await phone.until('innerWidth === 390')
  const pad = await phone.run(bounds('.body-pad'))
  const x = pad.left + pad.width / 2
  const y = pad.top + pad.height / 2
  await point(phone, 'touchStart', x, y)
  await point(phone, 'touchMove', pad.left + pad.width * 0.89, y)
  await tv.until('batFrame[4][0][0] > 495', 'sliding moves the bat right')
  await point(phone, 'touchEnd')

  const button = await phone.run(bounds('.body-press'))
  const tx = button.left + button.width / 2
  const ty = button.top + button.height / 2
  const flap = async () => {
    await point(phone, 'touchStart', tx, ty)
    await tv.until('batFrame[4][0][4] > 260', 'the wingbeat reaches the TV')
    await point(phone, 'touchEnd')
    await tv.until('batFrame[4][0][4] === 0', 'the bat settles after the wingbeat')
  }
  const height = await tv.run('batFrame[4][0][1]')
  await flap()
  assert.ok(await tv.run('batFrame[4][0][1]') < height - 15)
  assert.deepEqual(await phone.run(bounds('.body-press')), button)
  await flap()
  assert.ok(await tv.run('batFrame[4][0][1]') < height - 42)
  assert.deepEqual(await phone.run(bounds('.body-press')), button)
  const lifted = await tv.run('batFrame[4][0][1]')
  await point(phone, 'touchStart', x, y)
  await point(phone, 'touchMove', x, pad.top + pad.height * 0.9)
  await tv.until(`batFrame[4][0][3] >= 28 && batFrame[4][0][1] > ${lifted + 17}`, 'sliding down dives')
  await point(phone, 'touchEnd')
  for (const page of [tv, phone]) assert.deepEqual(await page.run('errors'), [])
})

test('camera choice, watching and rest fit on the phone at each size', { timeout: 50_000 }, async t => {
  const match = await openMatch(t, true)
  if (!match) return
  const { server, phone, go } = match
  const author = server.addBotPlayer({ name: 'Ben' })
  const say = text => phone.until(`document.querySelector('.game-bat')?.innerText.includes(${JSON.stringify(text)})`)
  async function capture(step, words) {
    await say(words)
    for (const [width, height] of sizes) {
      await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await phone.until(`innerWidth === ${width} && innerHeight === ${height}`)
      assert.equal(await phone.run('document.documentElement.scrollWidth - innerWidth'), 0)
      const buttons = await phone.run(`[...document.querySelectorAll('.game-bat button')].map(node => {
        const { top, left, right, bottom, width, height } = node.getBoundingClientRect();
        return { top, left, right, bottom, width, height };
      })`)
      assert.ok(buttons.every(b => b.width >= 44 && b.height >= 44 && b.bottom <= height && b.top >= 0 &&
        b.left >= 0 && b.right <= width), `${step} at ${width}×${height}: ${JSON.stringify(buttons)}`)
      if (process.env.PICTURES) await phone.shot(join(process.env.PICTURES, `phone-${step}-${width}x${height}.png`))
    }
  }
  await capture('camera', 'Which device is the camera?')
  go({ type: 'act', tokenHash: author.tokenHash, action: 'camera', fields: { on: 'soon' } })
  go({ type: 'act', tokenHash: author.tokenHash, action: 'camera', fields: { on: 'yes' } })
  await capture('meet', 'It starts in a moment.')
  go({ type: 'operator-skip' })
  await capture('watch', 'Cheer for your bat!')
  go({ type: 'operator-skip' })
  await capture('rest', 'Play again')
  assert.deepEqual(await phone.run('errors'), [])
})
