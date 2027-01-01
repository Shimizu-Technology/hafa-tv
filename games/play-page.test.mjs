// The play page around the games, in real pages: the way in, the way out, and who chooses.

import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { LEAVING_MS, NOBODY_MS } from './room.mjs'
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
  const node = ${button(text)}
  node.scrollIntoView({ block: 'nearest' })
  const { left, top, width, height } = node.getBoundingClientRect()
  for (let i = 0; i < 2; i++) document.elementFromPoint(left + width * 0.7, top + height / 2)?.closest('button, a')?.click()
})()`)
const cancel = page => page.until(`(document.getElementById('confirm-cancel').offsetParent && document.getElementById('confirm-cancel').click()) || document.getElementById('confirm-dialog').hidden`)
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
  for (const game of ['match', 'draw', 'quick', 'boom', 'eels']) {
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
    const thumb = ['boom', 'eels'].includes(game) ? ['Your thumb'] : []
    assert.deepEqual(await offered(bear), [...thumb, 'Leave'])
    await tap(bear, 'Keep playing')
    await more(lion)
    assert.deepEqual(await offered(lion), ['Another game', 'Pause', ...thumb, 'Leave', 'Stop this game', 'Back to photos'])
    await lion.run(WATCH)
    await doubleTap(lion, 'Back to photos')
    await lion.until(says('Back to photos?'))
    assert.deepEqual([await lion.run('sent'), room().status], [[], 'playing'])
    await cancel(lion)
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

test('another game at any moment: looking stops nothing, one question, and everybody comes along. And pause, and "Still here?"', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phones = []
  for (let i = 0; i < 2; i++) {
    const page = await come()
    await page.until(onScreen('avatar-pick'))
    await page.run(`document.querySelector('.avatar-tile:not(:disabled)').click()`)
    await page.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
    phones.push(page)
  }
  const [lion, bear] = phones
  // All of it is there to read and to tap, on every size.
  const fits = async (page, name) => {
    for (const [width, height] of [[320, 568], [844, 390], [390, 844]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await page.until(`innerWidth === ${width}`)
      const bad = await page.run(`(() => {
        const card = [...document.querySelectorAll('.dialog-card, .results-dock-row')].filter(node => node.offsetParent).at(-1)
        return [...card.querySelectorAll('button')].filter(node => {
          node.scrollIntoView({ block: 'nearest' })
          const { left, right, top, bottom, height } = node.getBoundingClientRect()
          return left < 0 || right > innerWidth || top < 0 || bottom > innerHeight || height < 44 || node.scrollWidth > node.clientWidth
        }).map(node => node.innerText)
      })()`)
      await page.run(`document.querySelectorAll('.dialog-card').forEach(node => { node.scrollTop = 0 })`)
      if (process.env.PICTURES) await page.shot(join(process.env.PICTURES, `phone-${name}-${width}x${height}.png`))
      assert.deepEqual(bad, [], `${name} at ${width} x ${height}`)
    }
  }
  assert.ok(server.hub.dispatch({ type: 'choose', game: 'quick' }).ok)
  assert.ok(server.hub.dispatch({ type: 'operator-start', game: 'quick', stage: room().stageNumber }).ok)
  await lion.until(`!document.getElementById('more-btn').hidden && !${onScreen('lobby')}`)
  const before = room().players.map(({ id }) => id)

  await more(lion)
  await fits(lion, 'more')
  await tap(lion, 'Another game')
  await lion.until(`document.querySelector('.games-card .menu-item-art')`)
  await fits(lion, 'another-game')
  assert.deepEqual([room().status, room().game.kind, room().pause], ['playing', 'quick', null], 'looking stops nothing')
  const title = 'Draw and Guess'
  await tap(lion, title)
  await lion.until(says(`and play ${title}?`))
  await fits(lion, 'question')
  await cancel(lion)
  assert.equal(room().game.kind, 'quick')

  await more(lion)
  await tap(lion, 'Another game')
  await tap(lion, title)
  await lion.until(says(`and play ${title}?`))
  await confirm(lion)
  await lion.until(`document.getElementById('confirm-dialog').hidden`)
  for (let i = 0; i < 100 && room().game?.kind === 'quick'; i++) await new Promise(done => setTimeout(done, 20))
  // The screen before it first, on every phone. Start starts it.
  assert.equal(room().status, 'lobby')
  for (const page of phones) await page.until(onScreen('before'))
  // The first moment after it has come, a tap was still meant for the question.
  await lion.until(`(() => { const start = document.querySelector('.before-start'); if (start && !start.disabled) start.click(); return !${onScreen('before')} })()`)
  assert.equal(room().status, 'playing')
  assert.notEqual(room().game.kind, 'quick')
  assert.deepEqual(room().players.map(({ id }) => id), before)

  await more(lion)
  await tap(lion, 'Pause')
  for (const page of phones) await page.until(`document.querySelector('.cover') && ${says('Paused')}`)
  await fits(lion, 'paused')
  assert.equal(await bear.run(`document.querySelectorAll('.cover button').length`), 0, 'who pauses goes on')
  await tap(lion, 'Go on')
  for (const page of phones) await page.until(`!document.querySelector('.cover')`)
  assert.equal(room().pause, null)

  for (let i = 0; i < 100 && room().status === 'playing'; i++) {
    server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
    server.advanceTime(5_000)
    for (const { tokenHash, connectionId } of room().players) server.hub.here(tokenHash, connectionId)
    await new Promise(done => setTimeout(done, 20))
  }
  await lion.until(onScreen('results'))
  await fits(lion, 'results')
  assert.deepEqual(await lion.run(`[...document.querySelectorAll('.results-dock-row button')].map(node => node.innerText)`), ['Play again', 'Another game', 'Back to photos'])

  server.advanceTime(NOBODY_MS - LEAVING_MS + 1_000)
  for (const page of phones) await page.until(says('Still here?'))
  await fits(bear, 'still-here')
  await tap(bear, 'We’re still here')
  for (const page of phones) await page.until(`!document.querySelector('.cover')`)
  assert.equal(room().status, 'results')

  // One of two goes dark in a game for two. The other one hears what it waits for, and can change the game.
  assert.ok(server.hub.dispatch({ type: 'operator-play', game: 'draw', stage: room().stageNumber }).ok)
  await lion.until(`!${onScreen('results')}`)
  await bear.send('Page.navigate', { url: 'about:blank' })
  await lion.until(`document.querySelector('.cover') && ${says('Waiting for a phone')}`, 'the wait', 30_000)
  await fits(lion, 'waits')
  assert.deepEqual([room().status, room().pause.why], ['playing', 'away'])
  await tap(lion, 'Another game')
  await lion.until(`document.querySelector('.games-card .menu-item-art')`)
})

test('a game that can’t start says what it needs, and leads a family phone to the photos for games', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phone = await come()
  await phone.until(onScreen('avatar-pick'))
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
  await phone.run(`document.querySelector('[data-game-id="imposter"]').click()`)
  await phone.until(`${onScreen('before')} && ${says('2 more people needed')}`)
  server.addBotPlayer({ name: 'Two' })
  server.addBotPlayer({ name: 'Three' })
  await phone.until(`!document.querySelector('.before-start').disabled`) // They're here: now it can start.
  await phone.run(`document.querySelector('.before-back').click()`)
  await phone.until(onScreen('lobby'))
  const { chosen } = room().settings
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

// Someone in a game on their own, or with others: `[page, page]`.
async function playing(table, game, count = 1, size) {
  const pages = []
  for (let n = 0; n < count; n++) {
    const page = await table.come(size)
    await page.until(onScreen('avatar-pick'))
    await page.run(`document.querySelector('.avatar-tile:not(:disabled)').click()`)
    await page.until(`document.querySelector('.btn-who')?.click() || ${onScreen('lobby')}`)
    pages.push(page)
  }
  if (!game) return pages
  const { hub } = table.server
  assert.ok(hub.dispatch({ type: 'choose', game }).ok && hub.dispatch({ type: 'operator-start', game, stage: table.room().stageNumber }).ok)
  for (const page of pages) await page.until(`document.querySelector('.howto-ok-btn')?.click() || (!${onScreen('lobby')} && !${onScreen('how-to')})`)
  return pages
}

test('whatever a phone holds is let go at once when "…" or a question opens over it', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const [phone] = await playing(table, 'eels')
  await phone.until(`document.querySelector('.live-pad') && document.querySelector('.live-button')`)
  await phone.run(`window.thumbs = []; window.real ??= window.fetch; window.fetch = (url, options) => { if (url === '/api/input') thumbs.push(JSON.parse(options.body)); return real(url, options) }`)
  const middle = find => phone.run(`(() => { const { left, top, width, height } = document.querySelector('${find}').getBoundingClientRect(); return { x: left + width / 2, y: top + height * .3 } })()`)
  for (const opens of [() => more(phone), async () => { await more(phone); await tap(phone, 'Leave') }]) {
    const thumb = { ...await middle('.live-pad'), id: 1 }, finger = { ...await middle('.live-button'), id: 2 }
    const touch = (type, touchPoints) => phone.send('Input.dispatchTouchEvent', { type, touchPoints })
    await touch('touchStart', [thumb])
    await touch('touchMove', [{ ...thumb, x: thumb.x + 50 }])
    await touch('touchStart', [{ ...thumb, x: thumb.x + 50 }, finger])
    await phone.until(`thumbs.at(-1)?.x > 0 && thumbs.at(-1).button % 2 === 1`)
    await opens()
    await phone.until(`thumbs.at(-1).x === null && thumbs.at(-1).button % 2 === 0`)
    const { length } = await phone.run('thumbs')
    // The thumb is still down, and moves.
    await touch('touchMove', [{ ...thumb, x: thumb.x - 40 }, finger])
    await phone.run('new Promise(done => setTimeout(done, 500))')
    assert.ok((await phone.run('thumbs')).slice(length).every(({ x, button }) => x === null && button % 2 === 0))
    assert.equal(await phone.run(`document.querySelectorAll('.is-held, .is-down').length`), 0)
    await touch('touchEnd', [])
    await phone.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await phone.until(`!document.querySelector('.dialog-backdrop:not([hidden])')`)
  }
})

test('a question fits every screen, keeps the keyboard, gives the focus back, and goes when it is no longer true', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, room } = table
  const [lion, bear] = await playing(table, 'match', 2)
  const asked = `!document.getElementById('confirm-dialog').hidden`
  const focused = page => page.run('document.activeElement.id')
  const key = async (page, name) => { for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Escape: 27 }[name] }) }
  const ask = async (page, text) => {
    await page.run(`document.getElementById('more-btn').focus()`)
    await more(page)
    await tap(page, text)
    await page.until(asked)
  }

  await ask(lion, 'Back to photos')
  for (const next of ['confirm-ok', 'confirm-cancel', 'confirm-ok']) {
    await key(lion, 'Tab')
    assert.equal(await focused(lion), next)
  }
  await key(lion, 'Escape')
  assert.deepEqual([await lion.run(asked), await focused(lion)], [false, 'more-btn'])
  await ask(lion, 'Back to photos')
  await cancel(lion)
  assert.equal(await focused(lion), 'more-btn')

  await ask(lion, 'Back to photos')
  for (const [width, height, text] of [[320, 568, 200], [667, 375, 200], [390, 844, 200], [320, 568, 100]]) {
    await lion.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await lion.run(`document.documentElement.style.fontSize = '${text}%'`)
    await lion.until(`innerWidth === ${width}`)
    const seen = await lion.run(`['confirm-title', 'confirm-cancel', 'confirm-ok'].map(id => {
      const node = document.getElementById(id)
      node.scrollIntoView({ block: 'nearest' })
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    })`)
    assert.deepEqual(seen, [true, true, true], `${width} x ${height}, ${text}%`)
  }

  // The game is over by itself, so there's nothing left to ask about.
  const host = () => room().players.find(({ id }) => id === room().hostId)
  assert.ok(server.hub.dispatch({ type: 'stop-game', tokenHash: host().tokenHash, game: 'match', stage: room().stageNumber }).ok)
  await lion.until(`!(${asked})`)
  await lion.until(onScreen('lobby'))
  await lion.run(`document.documentElement.style.fontSize = ''`)

  // Leaving without a connection: still in, and it says so.
  await bear.run(`window.real ??= window.fetch; window.lost = true; window.fetch = (url, options) => lost && url === '/api/do' ? Promise.reject(new TypeError('no Wi-Fi')) : real(url, options)`)
  await ask(bear, 'Leave')
  await confirm(bear)
  await bear.until(says('That didn’t work'))
  assert.deepEqual([await bear.run(onScreen('lobby')), room().players.length], [true, 2])
  await tap(bear, 'OK')

  // Whoever it's about has left.
  await tap(lion, 'Players')
  await player(lion, 'Bear')
  await tap(lion, 'Remove')
  await lion.until(says('Remove Bear?'))
  await bear.run('window.lost = false')
  await ask(bear, 'Leave')
  await confirm(bear)
  await lion.until(`!(${asked})`)

  // Somebody else chooses by now.
  const [owl] = await playing(table, null)
  await player(lion, 'Bear')
  await tap(lion, 'Remove')
  await lion.until(asked)
  assert.ok(server.hub.dispatch({ type: 'let-choose', tokenHash: host().tokenHash, targetPlayerId: room().players[1].id }).ok)
  await lion.until(`!(${asked})`)
  await owl.until(says('You choose now.'))
})

test('a notch and the phone’s own line at the bottom count once', { timeout: 60_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const [phone] = await playing(table, null)
  const box = find => phone.run(`(() => { const { left, right, top, bottom } = document.querySelector('${find}').getBoundingClientRect(); return { left, right, top, bottom } })()`)
  const show = async (width, height, insets) => {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await phone.send('Emulation.setSafeAreaInsetsOverride', { insets })
    await phone.until(`innerWidth === ${width}`)
    await phone.run('scrollTo(0, 0); new Promise(done => setTimeout(done, 200))')
  }
  // The bar at the bottom: its button above the line and nothing under the bar, on the way and at the end of the page.
  await show(390, 844, { top: 47, bottom: 34 })
  for (const at of [0, 99_999]) {
    await phone.run(`scrollTo(0, ${at})`)
    const [bar, play] = [await box('.start-dock'), await box('.start-dock .kids-hero-btn')]
    assert.ok(Math.abs(bar.bottom - 844) <= 1, JSON.stringify([at, bar]))
    assert.ok(play.bottom <= 844 - 34 && play.bottom >= 844 - 34 - 24, JSON.stringify([at, play]))
  }
  // On its side the corner is the content's corner.
  for (const width of [667, 932]) {
    await show(width, 430, { left: 59, right: 59, bottom: 21 })
    const [corner, bar] = [await box('#more-btn'), await box('.player-bar')]
    assert.ok(corner.right <= bar.right && corner.right >= bar.right - 12, JSON.stringify([width, corner, bar]))
  }
  // A sheet on a low screen stays clear of both.
  await show(568, 320, { left: 47, right: 47, bottom: 21 })
  await phone.run(`document.documentElement.style.fontSize = '200%'`)
  await more(phone)
  const card = await box('.menu-card')
  assert.ok(card.left >= 47 && card.right <= 568 - 47 && card.bottom <= 320 - 21, JSON.stringify(card))
})

test('a Stop that comes too late: the game that began since goes on, and the phone says nothing', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phone = await come()
  await phone.until(`(document.querySelector('.avatar-tile, .btn-who')?.click(), ${onScreen('lobby')})`)
  const [{ tokenHash }] = room().players
  const start = async () => {
    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game: 'match', stage: room().stageNumber }).ok)
    await phone.until(`document.getElementById('app').dataset.screen !== 'lobby'`)
  }
  await start()
  await phone.run(`(() => {
    const { fetch } = window
    window.fetch = (address, options) => (!String(options?.body).includes('stop-game') ? fetch(address, options)
      : new Promise(go => { window.letGo = go }).then(() => fetch(address, options)).then(answer => { window.answered = answer.status; return answer }))
  })()`)
  await more(phone)
  await tap(phone, 'Stop this game')
  await phone.until(says('Stop this game?'))
  await confirm(phone)
  await phone.until('window.letGo !== undefined')
  assert.ok(server.hub.dispatch({ type: 'operator-stop', game: 'match', stage: room().stageNumber }).ok)
  await phone.until(onScreen('lobby'))
  await start()
  await phone.run('letGo()')
  await phone.until('window.answered === 409')
  await phone.run('new Promise(done => setTimeout(done, 300))')
  assert.equal(room().status, 'playing')
  assert.equal(await phone.run(says('That didn')), false)
})

test('a phone that played before gets the games’ files afresh for a new room, and is in with the letters it typed', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, come, room } = table
  const phone = await come()
  await phone.until(`(document.querySelector('.avatar-tile, .btn-who')?.click(), ${onScreen('lobby')})`)
  const [{ tokenHash }] = room().players
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game: 'splash', stage: room().stageNumber }).ok)
  await phone.until(`document.querySelector('link[href="/games/splash/phone.css"]') !== null`)
  const before = server.getCode()
  server.closeRoom()
  await phone.until(says('Type the four letters'))
  while ([null, before].includes(server.getCode())) await new Promise(done => setTimeout(done, 50))
  await phone.run('window.old = true')
  await tap(phone, 'Type the four letters')
  await phone.until(onScreen('code-entry'))
  await phone.run(`(() => { const box = document.querySelector('.code-input'); box.value = '${server.getCode()}'; box.dispatchEvent(new Event('input', { bubbles: true })); box.form.requestSubmit() })()`)
  await phone.until(`window.old === undefined && ${onScreen('avatar-pick')}`)
})
