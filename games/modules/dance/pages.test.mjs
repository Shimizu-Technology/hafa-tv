// The phone's page at each size, in a headless Chrome. PICTURES=<folder> keeps a picture of each.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { openBrowser } from '../../test-browser.mjs'

const SIZES = [[320, 568], [390, 844], [844, 390]]
// This server has no camera page: here it says it does.
const boot = `window.errors = [];
  addEventListener('error', e => errors.push(e.message));
  addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  const ask = window.fetch; window.fetch = (to, how) => String(to) === '/camera' ? Promise.resolve(new Response('', { status: 200 })) : ask(to, how)`

test('the camera, the meeting, watching and the rest fit on a phone at each size', { timeout: 50_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: boot })
  await phone.send('Page.navigate', { url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)

  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch({ stage: room().stageNumber, ...command }).ok, command.type)
  const capture = async (step, words) => {
    await phone.until(`document.querySelector('.game-dance')?.innerText.includes(${JSON.stringify(words)})`, words)
    for (const [width, height] of SIZES) {
      await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await phone.until(`innerWidth === ${width} && innerHeight === ${height}`)
      assert.equal(await phone.run('document.documentElement.scrollWidth - innerWidth'), 0)
      const buttons = await phone.run(`[...document.querySelectorAll('.game-dance button')].map(node => { const { top, left, right, bottom } = node.getBoundingClientRect(); return [node.innerText, left, top, right, bottom] })`)
      for (const [name, left, top, right, bottom] of buttons) {
        assert.ok(left >= 0 && top >= 0 && right <= width && bottom <= height && right - left >= 44 && bottom - top >= 44, `${step}, ${name} at ${width} x ${height}: ${[left, top, right, bottom]}`)
      }
      if (process.env.PICTURES) await phone.shot(join(process.env.PICTURES, `phone-${step}-${width}x${height}.png`))
    }
  }

  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'dance' })
  go({ type: 'operator-skip' })
  await capture('camera', 'Which device is the camera?')
  const other = server.addBotPlayer({ name: 'Ben' })
  for (const on of ['soon', 'yes']) go({ type: 'act', tokenHash: other.tokenHash, action: 'camera', fields: { on } })
  await capture('meet', 'It starts in a moment.')
  go({ type: 'operator-skip' })
  await capture('watch', 'Clap along!')
  go({ type: 'operator-skip' })
  await capture('rest', 'Play again')
  assert.deepEqual(await phone.run('errors'), [])
})
