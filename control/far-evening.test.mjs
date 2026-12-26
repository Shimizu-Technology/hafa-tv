// The sheet where somebody lets family off island in, in a real browser: a stranger's name keeps to its place at every
// size, and a button that moves under a finger does nothing. What it says and asks is tested in control-page.test.mjs.

import assert from 'node:assert/strict'
import { request } from 'node:https'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { fakeFar } from './games.fixture.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const button = key => `document.querySelector('dialog[open] [data-control="${key}"]')`

const look = `(() => {
  const dialog = document.querySelector('dialog[open]')
  const wrong = []
  if (dialog.scrollWidth > dialog.clientWidth) wrong.push('the sheet scrolls sideways')
  if (document.documentElement.scrollWidth > innerWidth) wrong.push('the page is wider than the screen')
  const edge = dialog.getBoundingClientRect()
  for (const item of dialog.querySelectorAll('h2, h3, p, strong, button')) {
    if (!item.offsetParent || item.classList.contains('sr-only')) continue
    const range = document.createRange()
    range.selectNodeContents(item)
    const { left, right } = range.getBoundingClientRect()
    if (left < edge.left - .5 || right > edge.right + .5) wrong.push(item.textContent + ' sticks out')
    if (item.matches('button') && item.getBoundingClientRect().height < 43.5) wrong.push(item.textContent + ' is too small')
  }
  return wrong
})()`

// Somebody else's phone, which asks to join with an invite.
async function askToJoin(origin, secret) {
  let cookie
  for (const [path, body] of [['/api/join-cookie', {}], ['/api/join', { secret, name: 'Somebody' }]]) {
    const reply = await new Promise((resolve, reject) => {
      const req = request(origin + path, { method: 'POST', rejectUnauthorized: false, headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) } }, resolve)
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
    reply.resume()
    assert.equal(reply.statusCode, 200, path)
    cookie ??= reply.headers['set-cookie'][0].split(';')[0]
  }
}

test('the sheet for family off island holds any name at any size, and a button that moves under a finger does nothing', { timeout: 180_000 }, async t => {
  const someone = person('Someone')
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const far = fakeFar()
  const house = await startHouse({ people: [someone], gamesOptions: { controlOptions: { getFar: () => far } } })
  t.after(() => house.close())
  const [name, value] = someone.cookie.split('=')
  const open = async (width, height) => {
    const page = await browser.page({ width, height, mobile: width < 900, url: 'about:blank' })
    await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    await page.send('Page.navigate', { url: house.control.origin + '/games' })
    await page.until(`document.querySelector('[data-control="games-far"]')?.offsetParent`)
    await page.run(`document.querySelector('[data-control="games-far"]').click()`)
    await page.until(`document.querySelector('dialog[open] .far-code svg')`)
    return page
  }
  far.opens()
  const odd = [{ name: 'WWWWWWWWWWWW', place: 'WWWWWWWWWWWWWWWWWWWW' }, { name: 'שרה כהן', place: 'תל אביב' }, { name: '<b>x</b>', place: '<img src=x>', zone: null }]
  for (const somebody of odd) far.letIn(far.knock(somebody))
  for (const somebody of odd) far.knock(somebody)
  for (const [width, height] of [[320, 568], [390, 844], [1280, 800]]) {
    const page = await open(width, height)
    for (const percent of [100, 200]) {
      await page.run(`document.documentElement.style.fontSize = '${percent}%'; window.dispatchEvent(new Event('resize'))`)
      await wait(200)
      assert.deepEqual(await page.run(look), [], `${width} by ${height}, ${percent}%`)
    }
    assert.equal(await page.run(`document.querySelectorAll('dialog img, dialog b').length`), 0)
  }

  // The line on TV that leads to another screen is a link, and a tap on it goes through the same guard.
  const tvPage = await browser.page({ width: 1280, height: 800, mobile: false, url: 'about:blank' })
  await tvPage.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await tvPage.send('Page.navigate', { url: house.control.origin + '/' })
  const knocks = far.at.knocks.splice(0)
  await tvPage.until(`document.querySelector('.tv-quiet')`)
  await askToJoin(house.control.origin, await tvPage.run(`fetch('/api/invites', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Hafa-Change': '${'a'.repeat(32)}' }, body: '{"role":"member"}' }).then(reply => reply.json()).then(invite => invite.secret)`))
  await tvPage.send('Page.navigate', { url: house.control.origin + '/' })
  const line = `document.querySelector('.tv-quiet a.list-row')`
  await tvPage.until(line)
  await wait(900)
  const middle = `(() => { const { left, top, width, height } = document.querySelector('.tv-quiet .list-row').getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 } })()`
  const tapLine = async () => {
    const at = await tvPage.run(middle)
    for (const type of ['mousePressed', 'mouseReleased']) await tvPage.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
  }
  far.at.knocks.push(...knocks)
  await tvPage.until(`document.querySelector('[data-control="tv-knock"]')`)
  await wait(900)
  far.at.knocks.length = 0
  await tvPage.until(line)
  await tapLine()
  await wait(200)
  assert.equal(await tvPage.run('location.pathname'), '/', 'it had only just come back')
  await wait(900)
  await tapLine()
  await tvPage.until(`location.pathname === '/devices'`)

  // Two are at the door. The first goes, so the second's Let in stands where the first one's was.
  far.ends('owner')
  far.opens()
  const [first, second] = [far.knock({ name: 'Ann' }), far.knock({ name: 'Bea' })]
  const page = await open(1280, 800)
  await page.until(button('far-yes:' + second))
  await wait(900)
  const { x, y } = await page.run(`(() => { const { left, top, width, height } = ${button('far-yes:' + first)}.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 } })()`)
  const press = type => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  await page.run(`window.heardClicks = 0; document.querySelector('dialog').addEventListener('click', event => { if (event.target.closest('[data-control="far-yes:${second}"]')) window.heardClicks++ }, true)`)
  far.gone(first)
  await page.until(`!${button('far-yes:' + first)}`)
  const stands = await page.run(`document.elementsFromPoint(${x}, ${y}).some(item => item.dataset?.control === 'far-yes:${second}')`)
  await press('mousePressed')
  await press('mouseReleased')
  await wait(300)
  assert.equal(far.at.guests.length, 0, 'it came up under the finger')
  assert.deepEqual([stands, await page.run('window.heardClicks')], [true, 1], 'the tap did land on it')
  await wait(900)
  // Slowly, as some people press: the button is drawn a little smaller under the finger, and that's no move.
  const still = await page.run(`(() => { const { left, top, width, height } = ${button('far-yes:' + second)}.getBoundingClientRect(); return { x: left + width / 2, y: top + height / 2 } })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...still, button: 'left', clickCount: 1 })
  await wait(500)
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...still, button: 'left', clickCount: 1 })
  await page.until(button('far-out:' + second))
  assert.equal(far.at.guests.length, 1)
})
