// The play page around the games, in real pages: the way in, the way out, and who chooses.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { openBrowser } from './test-browser.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const onScreen = screen => `(document.getElementById('app').dataset.screen === '${screen}')`
const button = text => `[...document.querySelectorAll('button, a')].find(node => node.offsetParent && node.textContent.startsWith(${JSON.stringify(text)}))`
const tap = (page, text) => page.until(`(() => { const node = ${button(text)}; node?.click(); return Boolean(node) })()`, `"${text}"`)
const more = page => page.run(`document.getElementById('more-btn').click()`)
// A tap on the red button that counts: not the second half of the tap that led to it.
const confirm = page => page.until(`(document.getElementById('confirm-ok').offsetParent && document.getElementById('confirm-ok').click()) || document.getElementById('confirm-dialog').hidden`)
// Two taps of one finger, where the thing is: the second lands on whatever has come there.
const doubleTap = (page, text) => page.run(`(() => {
  const node = ${button(text)}, { left, top, width, height } = node.getBoundingClientRect()
  for (let i = 0; i < 2; i++) document.elementFromPoint(left + width * 0.7, top + height / 2)?.closest('button, a')?.click()
})()`)
const WATCH = `window.sent = []; window.real ??= window.fetch; window.fetch = (url, options) => { if (url === '/api/do') sent.push(JSON.parse(options.body).type); return real(url, options) }`
const player = (page, name) => page.until(`(() => { const row = [...document.querySelectorAll('.manage-row')].find(node => node.textContent.includes('${name}')); row?.click(); return Boolean(row) })()`)

async function open(t) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ restartDelayMs: 50, photos: [] })
  t.after(() => server.close())
  const come = (more = {}) => browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}`, ...more })
  return { server, come, room: () => server.getRoom()?.getState() }
}

test('the way in: an animal, then who is playing; and the next time it is one tap', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phone = await come()
  await phone.until(onScreen('avatar-pick'))
  // The second half of a double tap on the animal answers nothing.
  await phone.run(`document.querySelectorAll('.avatar-tile')[5].click(); document.querySelector('.btn-who').click()`)
  await phone.run('new Promise(done => setTimeout(done, 500))')
  assert.equal(room().players.length, 0)
  await tap(phone, 'Kid')
  await phone.until(onScreen('lobby'))
  assert.deepEqual(room().players.map(({ avatar, little }) => [avatar, little]), [['avatar-06', true]])
  assert.equal(await phone.run(`document.querySelector('.player-bar .little-star') !== null`), true)
  server.hub.dispatch({ type: 'set-name', tokenHash: room().players[0].tokenHash, name: 'Tasi' })
  await phone.until(says('Tasi'))

  // The games are closed and opened again.
  const again = async () => {
    const before = server.getCode()
    server.closeRoom('tv-end-game')
    await phone.until(onScreen('closed'))
    for (let i = 0; i < 200 && [null, undefined, before].includes(server.getCode()); i++) await new Promise(done => setTimeout(done, 20))
    await phone.run(`location.hash = '${server.getCode()}'`)
    await phone.until(onScreen('avatar-pick'))
  }
  await again()
  await tap(phone, 'Play as Tasi')
  await phone.until(onScreen('lobby'))
  await phone.until(says('Tasi'))
  assert.deepEqual(room().players.map(({ avatar, name, little }) => [avatar, name, little]), [['avatar-06', 'Tasi', true]])

  // Their animal is gone: another one, and the page asks who it is.
  await again()
  await tap(phone, 'I’m somebody else')
  await phone.until(says('Pick your animal'))
  await phone.run(`document.querySelectorAll('.avatar-tile')[0].click()`)
  await phone.until(says('Who’s playing?'))
  await phone.run('new Promise(done => setTimeout(done, 500))')
  await tap(phone, 'Grown-up')
  await phone.until(onScreen('lobby'))
  assert.deepEqual(room().players.map(({ avatar, name, little }) => [avatar, name, little]), [['avatar-01', null, false]])
})

test('the way out: the same corner on every screen, and only whoever chooses stops it for everybody', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const join = async () => {
    const page = await come()
    await page.until(onScreen('avatar-pick'))
    await page.run(`document.querySelector('.avatar-tile:not(:disabled)').click()`)
    await page.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
    return page
  }
  const [lion, bear] = [await join(), await join()]
  // The clock goes on, and the phones are here all the while.
  const pass = ms => {
    const here = () => room().players.forEach(({ tokenHash, connectionId }) => server.hub.here(tokenHash, connectionId))
    for (let left = ms; left > 0; left -= 2_500) {
      here()
      server.advanceTime(Math.min(left, 2_500))
      here()
    }
  }
  const offered = page => page.run(`[...document.querySelectorAll('.menu-item-text')].map(node => node.textContent)`)
  // Nothing under it, and it is what a finger there finds.
  const corner = page => page.run(`(() => {
    const node = document.getElementById('more-btn'), box = node.getBoundingClientRect()
    const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const clash = [...document.querySelectorAll('.play-round-tag, .play-head button, .drawer-prompt-pill, .player-bar-name span, .choice-card, .timer-track')].filter(other => {
      const { left, right, top, bottom } = other.getBoundingClientRect()
      return right > left && left < box.right && right > box.left && top < box.bottom && bottom > box.top
    }).map(other => other.className)
    return { mine: node.contains(at), size: Math.min(box.width, box.height), right: Math.round(innerWidth - box.right), top: Math.round(box.top), clash }
  })()`)
  const start = game => server.hub.dispatch({ type: 'choose', game }).ok && server.hub.dispatch({ type: 'operator-start', game, stage: room().stageNumber }).ok
  const seen = new Set()
  for (const game of ['match', 'draw', 'quick']) {
    assert.ok(start(game))
    for (const page of [lion, bear]) await page.until(`!${onScreen('lobby')} && !${onScreen('results')}`)
    for (let step = 0; step < 6 && room().status === 'playing'; step++) {
      for (const page of [lion, bear]) {
        for (const [width, height] of [[390, 844], [320, 568], [568, 320]]) {
          await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
          await page.until(`innerWidth === ${width}`)
          const { mine, size, right, top, clash } = await corner(page)
          const at = `${game}, ${await page.run(`document.getElementById('app').dataset.screen`)}, ${width} x ${height}`
          assert.deepEqual([mine, size >= 44, right <= 24, clash], [true, true, true, []], at)
          assert.ok(top <= 12, at)
        }
        seen.add(await page.run(`document.getElementById('app').dataset.screen`))
      }
      pass(5_000)
      for (const page of [lion, bear]) await page.run('new Promise(done => setTimeout(done, 80))')
    }
    if (room().status !== 'playing') continue
    await more(bear)
    assert.deepEqual(await offered(bear), ['Leave'])
    await tap(bear, 'Keep playing')
    await more(lion)
    assert.deepEqual(await offered(lion), ['Leave', 'Stop this game', 'Back to photos'])
    await lion.run(WATCH)
    await doubleTap(lion, 'Back to photos')
    await lion.until(says('Back to photos?'))
    assert.deepEqual([await lion.run('sent'), room().status], [[], 'playing'])
    await lion.run(`document.getElementById('confirm-cancel').click()`)
    await more(lion)
    await doubleTap(lion, 'Stop this game')
    await lion.until(says('Stop this game?'))
    // The game goes on behind the question, and the question stays.
    pass(2_500)
    await lion.run('new Promise(done => setTimeout(done, 100))')
    assert.equal(await lion.run(says('Stop this game?')), true)
    assert.deepEqual([await lion.run('sent'), room().status], [[], 'playing'], 'it asks, and two quick taps are no answer')
    await confirm(lion)
    for (const page of [lion, bear]) await page.until(onScreen('lobby'))
    assert.deepEqual(await lion.run('sent'), ['stop-game'])
  }
  for (const screen of ['match-question', 'draw-drawer-ready', 'draw-drawer-canvas', 'draw-guesser-watch', 'panel']) assert.ok(seen.has(screen), screen)

  // Handed on with one tap on the player.
  await tap(lion, 'Players')
  await player(lion, 'Bear')
  await tap(lion, 'Let Bear choose')
  await lion.until(says('Bear chooses'))
  await bear.until(says('You choose now.'))
  // Leave is for this phone alone.
  await more(lion)
  await tap(lion, 'Leave')
  await confirm(lion)
  await lion.until(onScreen('code-entry'))
  assert.equal(room().players.length, 1)
  // Between games there is nothing to ask about.
  await more(bear)
  await bear.run(WATCH)
  await doubleTap(bear, 'Back to photos')
  await bear.until(onScreen('closed'))
  assert.deepEqual((await bear.run('sent')).filter(type => type === 'end-games'), ['end-games'])
})

test('a game that can’t start says what it needs, and leads a family phone to the photos for games', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phone = await come()
  await phone.until(onScreen('avatar-pick'))
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
  const { chosen } = room().settings
  await phone.run(`document.querySelector('[data-game-id="imposter"]').click()`)
  await phone.until(says('Imposter: 2 more people needed'))
  server.addBotPlayer({ name: 'Two' })
  server.addBotPlayer({ name: 'Three' })
  await phone.until(`!document.querySelector('.menu-card')`) // They're here: it closes by itself.
  await phone.run(`document.querySelector('[data-game-id="year"]').click()`)
  await phone.until(says('Somebody in the family does that'))
  assert.equal(await phone.run(`document.querySelector('.menu-card a')`), null)
  assert.equal(room().settings.chosen, chosen, 'it isn’t chosen')

  // The same page, on a phone that came from Hafa TV.
  await phone.run(`sessionStorage.setItem('hafa-home', JSON.stringify('https://house.example.test/games'))`)
  await phone.send('Page.reload')
  await phone.until(`document.querySelector('[data-game-id="year"]')`)
  await phone.run(`document.querySelector('[data-game-id="year"]').click()`)
  await phone.until(`document.querySelector('.menu-card a')?.href === 'https://house.example.test/photos#games'`)
})

test('with text at 200%: two animals beside each other, four letters in the box, and no word broken', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come } = table
  server.addBotPlayer({ name: 'One' })
  const large = page => page.run(`document.documentElement.style.fontSize = '200%'`)
  const fits = async page => assert.equal(await page.run('document.documentElement.scrollWidth <= innerWidth'), true)
  const phone = await come()
  await phone.until(onScreen('avatar-pick'))
  // The text alone, and the whole page enlarged, which leaves half as many pixels.
  for (const [width, text] of [[390, '200%'], [195, '100%']]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true })
    await phone.run(`document.documentElement.style.fontSize = '${text}'`)
    const tiles = await phone.run(`[...document.querySelectorAll('.avatar-tile')].map(node => { const { left, right, top } = node.getBoundingClientRect(); return [left, right, top] })`)
    const free = tiles.slice(4, 6) // Away from the taken one, which is drawn smaller.
    assert.equal(free[0][2], free[1][2], `${width}: beside each other`)
    assert.ok(free[0][1] <= free[1][0], `${width}: not on top of each other`)
    assert.ok(tiles[6][2] > free[1][2], `${width}: two in a row`)
    await fits(phone)
  }
  await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await large(phone)
  await phone.run(`document.querySelectorAll('.avatar-tile')[3].click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
  await phone.until(says('One chooses'))
  await fits(phone)
  // Every word is on one line: it has one box.
  assert.deepEqual(await phone.run(`(() => {
    const broken = []
    for (const node of document.querySelectorAll('.guest-lobby-card *')) for (const child of node.childNodes) {
      if (child.nodeType !== 3) continue
      for (const { index, 0: word } of child.data.matchAll(/[^\\s-]+/g)) {
        const range = document.createRange()
        range.setStart(child, index)
        range.setEnd(child, index + word.length)
        if (range.getClientRects().length > 1) broken.push(word)
      }
    }
    return broken
  })()`), [])

  const letters = await come({ url: server.guestUrl })
  await letters.until(onScreen('code-entry'))
  await large(letters)
  assert.equal(await letters.run(`(() => {
    const input = document.querySelector('.code-input')
    input.value = 'WMQW'
    return input.scrollWidth <= input.clientWidth
  })()`), true)
})
