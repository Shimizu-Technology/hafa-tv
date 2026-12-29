// The bars of a phone's browser go away while somebody scrolls, and the page gets higher. In a real browser: nothing on
// the page may change its size with that, only when the phone is turned or a window on a computer is.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const KEYS = ['powerOff', 'volumeUp', 'volumeDown', 'mute', 'home', 'back', 'up', 'down', 'left', 'right', 'ok', 'input']
const BARS = [34, 84, 116, 20, 0] // Going, gone altogether, and coming back.

// Every part of the page with its size, and how far it is from the top of the page.
const sizes = `[...document.querySelectorAll('main *, dialog[open] .more-buttons, dialog[open] .more-buttons *')].filter(item => item.offsetParent && !item.closest('svg svg, option')).map(item => {
  const { width, height, top } = item.getBoundingClientRect()
  const still = getComputedStyle(item).position !== 'fixed' && !item.closest('.games-bar, dialog')
  return [item.className.baseVal ?? (item.dataset.control || item.className || item.tagName), Math.round(width), Math.round(height), still ? Math.round(top + scrollY) : 0].join(' ')
})`
const picture = `Math.round(document.querySelector('.tv-now .live-picture').getBoundingClientRect().height)`

test('no size on the page follows the browser’s bars while somebody scrolls', { timeout: 400_000 }, async t => {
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

  // Low screens on both sides of what's laid out differently on them, and the page opened with and without the bars.
  for (const [width, height, text] of [[390, 664, 100], [320, 568, 100], [375, 667, 130]]) for (const [path, ready, on] of [
    ['/', `document.querySelectorAll('.tv-door').length === 4 && document.querySelector('.tv-keys .remote-label')?.offsetParent`],
    ['/', `document.querySelector('.tv-now-name')?.offsetParent`, 'off'],
    ['/photos', `document.querySelectorAll('main img').length > 3`],
    ['/check', `document.querySelectorAll('main img').length > 3`],
    ['/games', `document.querySelectorAll('main button').length > 3`]
  ]) {
    Object.assign(house.tv.state, on === 'off' ? { reading: { on: 'off', app: null, age: 100 }, live: false } : { reading: { on: 'hafaTV', app: null, age: 100 }, live: true })
    const { page, resize, scroll } = await open(path, ready, { width, height })
    await page.run(`document.documentElement.style.fontSize = '${text}%'; window.dispatchEvent(new Event('resize')); new Promise(done => setTimeout(done, 500))`)
    // Nothing waits in the made-up house, so the place of the photo to check is put there.
    if (path === '/check') await page.run(`document.querySelector('main').insertAdjacentHTML('beforeend', '<div class="review-panel"><div class="review-stage"></div></div>')`)
    await scroll()
    const before = await page.run(sizes)
    assert.ok(before.length > 10, path)
    for (const more of BARS) {
      await resize(width, height + more)
      assert.deepEqual(await page.run(sizes), before, `${path} ${on ?? ''} at ${width} by ${height}, ${text}%, and ${more} more`)
    }
  }
  Object.assign(house.tv.state, { reading: { on: 'hafaTV', app: null, age: 100 }, live: true })

  // Opened without the bars, which come later.
  const bare = await open('/', `document.querySelectorAll('.tv-door').length === 4`, { width: 320, height: 684 })
  await bare.scroll()
  const bareSizes = await bare.page.run(sizes)
  await bare.resize(320, 568)
  await bare.page.run(`new Promise(done => setTimeout(done, 2500))`) // The page draws itself again with what's new.
  assert.deepEqual(await bare.page.run(sizes), bareSizes)

  // The round pad under Remote, too.
  const sheet = await open('/', `document.querySelector('[data-control="open-remote"]')?.offsetParent`)
  await sheet.scroll()
  await sheet.page.run(`document.querySelector('[data-control="open-remote"]').click()`)
  await sheet.page.until(`document.querySelector('dialog[open] .remote-pad')?.offsetHeight`)
  await sheet.page.run(`new Promise(done => setTimeout(done, 500))`)
  const pad = `document.querySelector('dialog[open] .remote-pad').offsetHeight`
  const padBefore = await sheet.page.run(pad)
  await sheet.resize(390, 780)
  assert.equal(await sheet.page.run(pad), padBefore)

  // Until somebody scrolls a browser may still be putting its bars in place. Turning the phone is another screen.
  const phone = await open('/', `document.querySelectorAll('.tv-door').length === 4`, { height: 760 })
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

  // The keyboard isn't the browser's bars, and what it takes comes back.
  await phone.page.run(`document.querySelector('main').insertAdjacentHTML('beforeend', '<input id="words">'); document.querySelector('#words').focus()`)
  await phone.resize(390, 420)
  await phone.scroll()
  await phone.page.run(`document.querySelector('#words').blur()`)
  await phone.resize(390, 760)
  assert.equal(await phone.page.run(picture), high)

  // With a mouse it follows the window.
  const computer = await open('/', `document.querySelectorAll('.tv-door').length === 4`, { width: 1280, height: 640, phone: false })
  const small = await computer.page.run(picture)
  await computer.scroll()
  await computer.resize(1280, 900)
  assert.ok(await computer.page.run(picture) > small)
})

test('a browser without svh or matchMedia still gets a height that stays', { timeout: 60_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone] })
  t.after(() => house.close())
  const [name, value] = someone.cookie.split('=')
  const page = await browser.page({ width: 390, height: 664, mobile: true, url: 'about:blank' })
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `delete window.matchMedia; window.matchMedia = undefined
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get() { return this.className === 'screen-probe' ? 0 : this.getBoundingClientRect().height } })` })
  await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await page.send('Page.navigate', { url: house.control.origin + '/' })
  await page.until(`document.querySelectorAll('.tv-door').length === 3`)
  const height = `document.documentElement.style.getPropertyValue('--screen')`
  assert.equal(await page.run(height), '664px')
  await page.run(`window.dispatchEvent(new Event('touchmove'))`)
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 748, deviceScaleFactor: 1, mobile: true })
  await page.until(`innerHeight === 748`)
  assert.equal(await page.run(height), '664px')
})

test('sizes come from --screen, never from a height that changes while somebody scrolls', () => {
  const folder = new URL('./public/', import.meta.url)
  for (const file of readdirSync(folder).filter(name => name.endsWith('.css'))) {
    const found = readFileSync(new URL(file, folder), 'utf8').split('\n').filter(line => /\d(?:[sdl]?vh|[sdl]?vmin|[sdl]?vmax|[sdl]?vb)\b/.test(line))
    // The measuring itself, and a page that is at least as high as the screen.
    assert.deepEqual(found.filter(line => !/--screen-now:|^body \{/.test(line)), [], file)
  }
})

test('a breakpoint for the height is only there where the browser’s bars never cross it', () => {
  const folder = new URL('./public/', import.meta.url)
  const found = readdirSync(folder).filter(name => name.endsWith('.css'))
    .flatMap(file => readFileSync(new URL(file, folder), 'utf8').split('\n').filter(line => /@media.*(?:max|min)-height/.test(line)))
  // On its side, a computer, and the few words for somebody who isn't in.
  assert.deepEqual(found.filter(line => !/max-height: (?:460px|28\.75em|30em)|min-height: 32em|max-height: 34em/.test(line)), [])
})

test('the tabs and what stands on them glide when the room under the tabs comes and goes, and stay together', { timeout: 120_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const house = await startHouse({ people: [someone] })
  t.after(() => house.close())
  house.tv.state.keys = KEYS
  const [name, value] = someone.cookie.split('=')
  const page = await browser.page({ width: 390, height: 700, mobile: true, url: 'about:blank' })
  await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await page.send('Page.navigate', { url: house.control.origin + '/games' })
  await page.until(`document.querySelector('.games-bar')?.offsetHeight > 0`)
  await page.run(`new Promise(done => setTimeout(done, 1000))`)
  // The line about photos on their way, the one about the connection, and a message.
  await page.run(`document.body.append(Object.assign(document.createElement('button'), { className: 'sending', textContent: 'Sending 1 of 3' })); document.querySelector('.strip').textContent = 'No connection'; document.querySelector('#notice').className = ''; document.querySelector('#notice').textContent = 'Saved'`)
  await page.run(`new Promise(done => setTimeout(done, 600))`)
  // Each frame: how far the bar's button and a tab are from the bottom, and whether there's a gap between the two.
  await page.run(`window.seen = []; (function look() {
    const box = name => document.querySelector(name).getBoundingClientRect()
    window.seen.push([innerHeight - box('.games-bar button').top, innerHeight - box('.tab-links a').top, box('.tabs').top - box('.games-bar').bottom,
      ...['.sending', '.strip', '#notice'].map(name => box('.tabs').top - box(name).bottom)])
    requestAnimationFrame(look)
  })()`)
  for (const bottom of [34, 0]) {
    await page.run(`window.seen.splice(0, window.seen.length - 1)`)
    await page.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom } })
    await page.run(`new Promise(done => setTimeout(done, 600))`)
    const seen = await page.run(`window.seen`)
    assert.equal(Math.round(Math.abs(seen.at(-1)[1] - seen[0][1])), 34, 'the room came or went: ' + JSON.stringify(seen))
    assert.ok(new Set(seen.map(([bar]) => Math.round(bar))).size > 2, 'in steps, not at once: ' + JSON.stringify(seen))
    for (const [,, gap, ...above] of seen) {
      assert.ok(Math.abs(gap) < 1, 'they stay together: ' + gap)
      above.forEach((room, at) => assert.ok(room > 100 && Math.abs(room - seen[0][3 + at]) < 1, 'and so do the lines above: ' + JSON.stringify(seen)))
    }
  }


  // Another layout is there at once: the bar never comes out from behind the tabs.
  for (const width of [860, 820]) {
    await page.run(`window.seen.splice(0)`)
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: true })
    await page.until(`innerWidth === ${width}`)
    await page.run(`new Promise(done => setTimeout(done, 400))`)
    const seen = await page.run(`window.seen.map(([, , gap]) => Math.round(gap))`)
    assert.ok(new Set(seen).size <= 2, 'the old place and the new one, nothing between: ' + seen)
  }

  // A tap counts soon after the bar stands still again, also when it had only just begun to glide at the resize.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: true })
  await page.run(`document.querySelector('.sending').remove(); document.querySelector('.strip').textContent = document.querySelector('#notice').textContent = ''`)
  await page.run(`new Promise(done => setTimeout(done, 1500))`)
  await page.run(`window.taps = []; addEventListener('click', event => window.taps.push(!event.defaultPrevented))`)
  await page.run(`addEventListener('resize', () => { window.resizedAt = performance.now() })`)
  await Promise.all([
    page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 740, deviceScaleFactor: 1, mobile: true }),
    page.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } })
  ])
  await page.until(`window.resizedAt`)
  const spot = await page.run(`new Promise(done => setTimeout(() => {
    const { left, top, width, height } = document.querySelector('.games-settings-button').getBoundingClientRect()
    done({ x: left + width / 2, y: top + height / 2, button: 'left', clickCount: 1 })
  }, 950 - (performance.now() - window.resizedAt)))`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...spot })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...spot })
  await page.until(`window.taps.length`)
  assert.deepEqual(await page.run(`window.taps`), [true])
})
