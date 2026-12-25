// Coconut Catch in real pages: a thumb on the phone moves the basket on the TV, and the game gets to its end.
// Choosing, starting and skipping go through the server: the pages around a game have tests of their own.

import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
// Where the first basket, the coral one, is in the TV's picture: 0 is the left end and 1 the right. Null: not to be seen.
const CORAL = `(() => {
  const canvas = document.querySelector('.game-coconut .coconut-stage canvas')
  if (!canvas) return null
  const { data, width } = canvas.getContext('2d').getImageData(0, 370, canvas.width, 80)
  let sum = 0
  let count = 0
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - 199) > 6 || Math.abs(data[i + 1] - 38) > 6 || Math.abs(data[i + 2] - 70) > 6) continue
    sum += i / 4 % width
    count += 1
  }
  return count > 200 ? sum / count / width : null
})()`

test('the thumb on the phone page moves the basket on the TV page, and the end says so', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const room = () => server.getRoom().getState()
  const tell = command => {
    const { ok, code } = server.hub.dispatch(command)
    assert.ok(ok, `${command.type}: ${code}`)
  }
  const until = async (is, what) => {
    for (const end = Date.now() + 30_000; !is(); await delay(50)) assert.ok(Date.now() < end, `no ${what}`)
  }
  await phone.until(`document.querySelector('.avatar-tile:not([disabled])')`, 'an animal to pick')
  await phone.run(`document.querySelector('.avatar-tile:not([disabled])').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await until(() => room().players.length === 1, 'player from the phone')
  server.addBotPlayer({ name: 'Two' })
  tell({ type: 'choose', game: 'coconut' })
  tell({ type: 'set-up', game: 'coconut', key: 'waves', value: 'three' })
  tell({ type: 'operator-start', game: 'coconut', stage: room().stageNumber })

  await tv.until(says('Catch coconuts. Fill the canoe!'))
  await phone.until(says('This is your basket!'))
  await phone.until(says('Touch here to play!')) // Until then it catches nothing, and it's pale.
  const waits = `Boolean(document.querySelector('.is-waiting'))`
  const picture = `(document.querySelector('.coconut-touch')?.getBoundingClientRect().width ?? 0)`
  assert.ok(await phone.run(waits))
  assert.ok(await phone.run(picture) > 40, 'a phone and where to touch it, for somebody who cannot read')

  const pad = await phone.run(`(() => { const b = document.querySelector('.coconut-pad').getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2, wide: b.width } })()`)
  assert.ok(pad.wide > 280, `the pad is ${pad.wide} wide`)
  const touch = (type, part) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: part === null ? [] : [{ x: pad.x + pad.wide * part, y: pad.y }] })
  const me = `(() => { const pad = document.querySelector('.coconut-pad').getBoundingClientRect(), me = document.querySelector('.coconut-basket').getBoundingClientRect(); return (me.left + me.width / 2 - pad.left) / pad.width })()`
  await touch('touchStart', 0.5)
  await tv.until(CORAL, 'the basket in its own colour')
  assert.equal(await phone.run(waits), false)
  assert.equal(await phone.run(picture), 0)
  await touch('touchMove', 0.85)
  assert.ok(await phone.run(me) > 0.75, 'on the phone it is there at once')
  await tv.until(`${CORAL} > 0.85`, 'the basket to go right')
  await touch('touchMove', 0.15)
  assert.ok(await phone.run(me) < 0.25)
  await tv.until(`${CORAL} !== null && ${CORAL} < 0.15`, 'the basket to go left')
  await touch('touchEnd', null)
  await tv.until(says('coconuts'), 'how full the canoe is')

  // Loaded again in the middle of a wave, the phone knows it was touched, as the TV does. In the next wave it's new again.
  const loadAgain = async () => {
    await phone.run(`window.isOld = true; setTimeout(() => location.reload()); 0`)
    await phone.until(`!window.isOld && document.querySelector('.coconut-pad.is-play')`, 'the pad on the new page')
  }
  await loadAgain()
  assert.equal(await phone.run(waits), false)
  tell({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(waits, 'the pale basket of the next wave')
  await loadAgain()
  assert.ok(await phone.run(waits), 'nobody has touched it in this one')

  tell({ type: 'operator-skip', stage: room().stageNumber })
  tell({ type: 'operator-skip', stage: room().stageNumber })
  await until(() => room().status === 'results', 'results')
  await phone.until(`!document.querySelector('.coconut-pad')`, 'the pad to go')
  await tv.until(`!document.querySelector('.game-coconut')`, 'the beach to go')
})
