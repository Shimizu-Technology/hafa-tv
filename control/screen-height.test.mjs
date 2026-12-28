// The bars of a phone's browser go away while somebody scrolls, and the page gets higher. In a real browser: nothing on
// the page may change its size with that, only when the phone is turned or a window on a computer is.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const KEYS = ['powerOff', 'volumeUp', 'volumeDown', 'mute', 'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input']
const BARS = [664, 698, 748, 720, 664, 780] // Going, coming back, and gone altogether.

// Every part of the page with its size, and how far it is from the top of the page.
const sizes = `[...document.querySelectorAll('main *, dialog[open] .more-buttons, dialog[open] .more-buttons *')].filter(item => item.offsetParent && !item.closest('svg svg, option')).map(item => {
  const { width, height, top } = item.getBoundingClientRect()
  const still = getComputedStyle(item).position !== 'fixed' && !item.closest('.tv-dock, .games-bar, dialog')
  return [item.className.baseVal ?? (item.dataset.control || item.className || item.tagName), Math.round(width), Math.round(height), still ? Math.round(top + scrollY) : 0].join(' ')
})`
const picture = `Math.round(document.querySelector('.tv-now .live-picture').getBoundingClientRect().height)`

test('no size on the page follows the browser’s bars while somebody scrolls', { timeout: 240_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone], photos: 12 })
  t.after(() => house.close())
  house.tv.state.keys = KEYS
  const [name, value] = someone.cookie.split('=')

  async function open(path, ready, { width = 390, height = 664, phone = true } = {}) {
    const page = await browser.page({ width, height, mobile: phone, url: 'about:blank' })
    if (phone) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: house.control.origin + path })
    await page.until(ready)
    await page.run(`new Promise(done => setTimeout(done, 1500))`)
    assert.equal(await page.run(`matchMedia('(pointer: coarse)').matches`), phone)
    const resize = async (width, height) => {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone })
      await page.until(`innerHeight === ${height} && innerWidth === ${width}`)
      await page.run(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))`)
    }
    const scroll = () => page.run(`window.dispatchEvent(new Event('touchmove')); scrollTo(0, 60)`)
    return { page, resize, scroll }
  }

  for (const [path, ready] of [
    ['/', `document.querySelectorAll('.tv-door').length === 3 && document.querySelector('.tv-dock .remote-label')?.offsetParent`],
    ['/photos', `document.querySelectorAll('main img').length > 3`],
    ['/check', `document.querySelectorAll('main img').length > 3`],
    ['/games', `document.querySelectorAll('main button').length > 3`]
  ]) {
    const { page, resize, scroll } = await open(path, ready)
    // Nothing waits in the made-up house, so the place of the photo to check is put there.
    if (path === '/check') await page.run(`document.querySelector('main').insertAdjacentHTML('beforeend', '<div class="review-panel"><div class="review-stage"></div></div>')`)
    await scroll()
    const before = await page.run(sizes)
    assert.ok(before.length > 10, path)
    for (const height of BARS) {
      await resize(390, height)
      assert.deepEqual(await page.run(sizes), before, `${path} at ${height}`)
    }
  }

  // The round pad under More buttons, too.
  const sheet = await open('/', `document.querySelector('[data-control="more-buttons"]')?.offsetParent`)
  await sheet.scroll()
  await sheet.page.run(`document.querySelector('[data-control="more-buttons"]').click()`)
  await sheet.page.until(`document.querySelector('dialog[open] .remote-pad')?.offsetHeight`)
  await sheet.page.run(`new Promise(done => setTimeout(done, 500))`)
  const pad = `document.querySelector('dialog[open] .remote-pad').offsetHeight`
  const padBefore = await sheet.page.run(pad)
  await sheet.resize(390, 780)
  assert.equal(await sheet.page.run(pad), padBefore)

  // Until somebody scrolls a browser may still be putting its bars in place. Turning the phone is another screen.
  const phone = await open('/', `document.querySelectorAll('.tv-door').length === 3`, { height: 760 })
  const high = await phone.page.run(picture)
  await phone.resize(390, 600)
  const low = await phone.page.run(picture)
  assert.ok(low < high, `${low} < ${high}`)
  await phone.scroll()
  await phone.resize(390, 760)
  assert.equal(await phone.page.run(picture), low)
  await phone.resize(760, 390)
  await phone.resize(390, 760)
  assert.equal(await phone.page.run(picture), high)

  // With a mouse it follows the window.
  const computer = await open('/', `document.querySelectorAll('.tv-door').length === 3`, { width: 1280, height: 640, phone: false })
  const small = await computer.page.run(picture)
  await computer.scroll()
  await computer.resize(1280, 900)
  assert.ok(await computer.page.run(picture) > small)
})

test('sizes come from --screen, never from a height that changes while somebody scrolls', () => {
  const folder = new URL('./public/', import.meta.url)
  for (const file of readdirSync(folder).filter(name => name.endsWith('.css'))) {
    const found = readFileSync(new URL(file, folder), 'utf8').split('\n').filter(line => /\d(?:[sdl]?vh|[sdl]?vmin|[sdl]?vmax|[sdl]?vb)\b/.test(line))
    // The measuring itself, and a page that is at least as high as the screen.
    assert.deepEqual(found.filter(line => !/--screen-now:|^body \{/.test(line)), [], file)
  }
})
