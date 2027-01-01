// The games on the family's page in a real browser, from the real game server: every picture, one row of filters at every
// size, and by keyboard.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

test('all games on the family’s page: a picture each, filters in one line at every size, and by keyboard', { timeout: 90_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone] })
  t.after(() => house.close())
  const [name, value] = someone.cookie.split('=')
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await page.send('Page.navigate', { url: house.control.origin + '/games' })
  await page.until(`document.querySelectorAll('.games-card').length > 30`)
  await page.until(`[...document.querySelectorAll('.games-card img')].every(image => image.complete)`)

  const without = await page.run(`[...document.querySelectorAll('.games-card')].filter(card => !card.querySelector('img')?.naturalWidth).map(card => card.textContent)`)
  assert.deepEqual(without, [], 'a game without its picture')
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.games-section-title')].map(node => node.textContent)`), ['Move: uses the camera', 'Phones: no camera'])

  // What a screen reader says about a card.
  await page.send('Accessibility.enable')
  const { nodes } = await page.send('Accessibility.getFullAXTree')
  const named = role => nodes.filter(node => node.role?.value === role).map(node => node.name?.value)
  assert.ok(named('button').includes('Party Mix Copy the move and keep your coconuts! Uses the camera. 1 or 2 at a time'), named('button').join(' | '))
  assert.ok(named('button').includes('Coconut Bowling Swing an arm to roll a coconut! Uses the camera. 1 to 6, take turns'))
  assert.ok(named('button').includes('Draw and Guess One draws. The rest tap the answer! Played on phones. 2 to 8 players'))
  assert.ok(named('group').includes('Which games to show') && named('group').includes('Phones: no camera'))

  for (const [width, height, size] of [[320, 568, 100], [390, 844, 100], [844, 390, 100], [1280, 800, 100], [390, 844, 200], [320, 568, 200]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 1000 })
    const bad = await page.run(`(() => {
      document.documentElement.style.fontSize = '${size}%'
      const chips = [...document.querySelectorAll('.games-filter')]
      const boxes = chips.map(chip => chip.getBoundingClientRect())
      const words = [...document.querySelectorAll('.games-card-title, .games-card-details, .games-section-title')]
      return {
        lines: new Set(boxes.map(box => box.top)).size,
        small: boxes.filter(box => box.height < 44 || box.width < 44).length,
        cut: [...chips, ...words].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent),
        wide: document.documentElement.scrollWidth > innerWidth,
      }
    })()`)
    assert.deepEqual(bad, { lines: 1, small: 0, cut: [], wide: false }, `${width}x${height} at ${size} %`)
  }

  // By keyboard: the last filter comes out from behind the edge, and Enter shows its games.
  await page.run(`document.querySelector('.games-filter').focus()`)
  for (let n = 0; n < 3; n++) await page.key('Tab')
  await page.key('Enter')
  await page.until(`document.activeElement.getAttribute('aria-pressed') === 'true'`)
  assert.equal(await page.run(`document.activeElement.textContent`), 'Kids')
  assert.ok(await page.run(`(box => box.left >= 0 && box.right <= innerWidth)(document.activeElement.getBoundingClientRect())`))
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.games-card')].filter(card => card.offsetHeight).map(card => card.dataset.control)`),
    ['coconut', 'match', 'splash', 'reef'].map(id => 'games-choose:' + id))
})
