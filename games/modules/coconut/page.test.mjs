// Coconut Catch in real pages: a thumb on the phone moves the basket on the TV, and the game gets to its end.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const tap = text => `(() => {
  const found = [...document.querySelectorAll('button')].find(b => !b.disabled && b.offsetParent && b.innerText.includes(${JSON.stringify(text)}))
  found?.click()
  return Boolean(found)
})()`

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

test('the thumb on the phone page moves the basket on the TV page, and the end says so', async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await phone.until(says('Pick your animal'))
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(says('Play Picture Match-Up'))
  server.addBotPlayer({ name: 'Two' })
  server.hub.dispatch({ type: 'set-up', game: 'coconut', key: 'waves', value: 'one' })
  await phone.until(tap('More games'), 'the list of games')
  await phone.until(tap('Coconut Catch'), 'the game in the list')

  await tv.until(says('Catch coconuts. Fill the canoe!'))
  await phone.until(says('This is your basket!'))
  await tv.until(CORAL, 'the basket on the beach')

  const pad = await phone.run(`(() => { const b = document.querySelector('.coconut-pad').getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2, wide: b.width } })()`)
  assert.ok(pad.wide > 280, `the pad is ${pad.wide} wide`)
  const touch = (type, part) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: part === null ? [] : [{ x: pad.x + pad.wide * part, y: pad.y }] })
  const me = `(() => { const pad = document.querySelector('.coconut-pad').getBoundingClientRect(), me = document.querySelector('.coconut-basket').getBoundingClientRect(); return (me.left + me.width / 2 - pad.left) / pad.width })()`
  await touch('touchStart', 0.5)
  await touch('touchMove', 0.85)
  assert.ok(await phone.run(me) > 0.75, 'on the phone it is there at once')
  await tv.until(`${CORAL} > 0.85`, 'the basket to go right')
  await touch('touchMove', 0.15)
  assert.ok(await phone.run(me) < 0.25)
  await tv.until(`${CORAL} !== null && ${CORAL} < 0.15`, 'the basket to go left')
  await touch('touchEnd', null)
  await tv.until(says('coconuts'), 'how full the canoe is')

  await phone.until(tap('Skip'), 'Skip')
  await phone.until(says('Skip this round?'))
  await phone.run(`[...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim() === 'Skip').pop().click()`)
  await phone.until(says('Play again'), 'the results')
  await tv.until(says('Results'))
})
