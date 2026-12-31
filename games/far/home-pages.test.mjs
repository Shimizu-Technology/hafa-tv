// The pages at home while somebody plays from far away: the party's screen, which draws as the TV does, and a phone.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../fixture-server.mjs'
import { openBrowser } from '../test-browser.mjs'
import { createEvening } from './evening.mjs'

const isThere = where => `Boolean(document.querySelector('${where}'))`
const asked = `performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname).filter(name => /far/.test(name))`

async function open(t) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ photos: [] })
  t.after(() => server.close())
  const clock = { date: new Date('2026-12-18T14:40:00Z') } // Saturday at home.
  const evening = createEvening({ hub: server.hub, send() {}, today: () => clock.date, homeZone: 'Pacific/Guam', onProblem: error => { throw error } })
  t.after(() => evening.close())
  let keys = 0
  return {
    server, evening, clock,
    page: (width, height, url) => browser.page({ width, height, url, mobile: width < 1_000 }),
    come({ name = 'Isa', place = 'Seattle', zone = 'America/Los_Angeles' } = {}) {
      const key = String(++keys).padStart(32, 'a')
      evening.receive({ from: key, m: { knock: { name, place, zone, avatar: null } } })
      evening.letIn(evening.state().knocks.at(-1).id)
      return { key, id: evening.state().guests.at(-1).playerId, wave: what => evening.receive({ from: key, m: { wave: what } }), leave: () => evening.receive({ from: key, m: { do: { n: 1, type: 'leave' } } }) }
    },
  }
}

test('the TV: a hello, their tile with the time there, and nothing of it before the first guest', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, evening, clock, page, come } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  const bot = server.addBotPlayer({ name: 'Bo' })
  evening.open()
  const home = `document.querySelector('[data-player-id="${bot.playerId}"]')`
  await tv.until(`${home} !== null`)
  assert.deepEqual(await tv.run(asked), [])
  assert.equal(await tv.run(`document.querySelectorAll('.far-sky, .tv-roster-from').length`), 0)
  const tileBefore = await tv.run(`${home}.outerHTML`)

  const guest = come({ name: 'Isa', place: '&lt;i>x "Q\'' })
  await tv.until(isThere('.far-hello'))
  assert.equal(await tv.run(`document.querySelector('.far-hello').textContent`), 'Isa is here!from &lt;i>x "Q\'', 'their words are only words')
  assert.equal(await tv.run(`document.querySelector('.far-hello, .tv-roster-from').querySelectorAll('i').length`), 0)
  await tv.run(`Promise.all(document.querySelector('.far-hello').getAnimations().map(({ finished }) => finished)).then(() => {})`)
  const box = await tv.run(`(({ top, left, right, bottom }) => [top, left, 1280 - right, 720 - bottom])(document.querySelector('.far-hello').getBoundingClientRect())`)
  await tv.until(`!${isThere('.far-hello')}`)
  assert.ok(box.every(edge => edge > 0), `${box}`)
  assert.equal(await tv.run(`${home}.outerHTML`), tileBefore, 'the tiles of home stay as they were')

  // The clock goes on, and nothing else on the page is touched.
  const time = `document.querySelector('[data-player-id="${guest.id}"] .tv-roster-time')`
  assert.equal(await tv.run(`${time}.textContent`), 'Friday 6:40 AM')
  await tv.run(`window.touched = []; window.node = ${time}
    new MutationObserver(list => touched.push(...list.map(({ target }) => (target.closest ? target : target.parentElement).className))).observe(document.getElementById('stage') ?? document.body, { subtree: true, childList: true, characterData: true })`)
  clock.date = new Date('2026-12-18T15:01:00Z')
  await tv.until(`${time}.textContent === 'Friday 7:01 AM'`)
  assert.equal(await tv.run(`node === ${time}`), true)
  assert.deepEqual(await tv.run(`[...new Set(touched)]`), ['tv-roster-time'])

  // The longest ones there are, and one without a place.
  const long = come({ name: 'WWWWWWWWWWWW', place: 'WWWWWWWWWWWWWWWWWWWW', zone: 'America/St_Johns' })
  const nowhere = come({ name: 'Noa', place: null })
  await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 4 && document.querySelectorAll('.tv-roster-from').length === 2`)
  assert.equal(await tv.run(`document.querySelector('[data-player-id="${nowhere.id}"]').offsetHeight === ${home}.offsetHeight`), true, 'no gap')
  await tv.until(`document.querySelector('.far-hello')?.textContent.startsWith('WWW')`)
  const out = await tv.run(`(() => {
    const out = []
    const inside = (inner, outer) => { const [a, b] = [inner, outer].map(node => node.getBoundingClientRect()); return a.left >= b.left && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5 }
    const roster = document.querySelector('.tv-lobby-roster')
    for (const chip of document.querySelectorAll('.tv-roster-chip')) if (!inside(chip, roster)) out.push('a tile')
    const tile = document.querySelector('[data-player-id="${long.id}"]')
    for (const one of ['.tv-roster-place', '.tv-roster-time']) if (!inside(tile.querySelector(one), tile)) out.push(one)
    const hello = document.querySelector('.far-hello')
    for (const node of hello.querySelectorAll('*')) if (!inside(node, hello)) out.push('hello ' + node.className)
    const time = tile.querySelector('.tv-roster-time')
    if (time.scrollWidth > time.clientWidth) out.push('the time is cut')
    return out
  })()`)
  assert.deepEqual(out, [])

  for (const one of [guest, long, nowhere]) one.leave()
  await tv.until(`!${isThere('.tv-roster-from')} && !${isThere('.far-hello')}`)
})

test('the TV: waves come from whoever sent them, three at a time, and stand still for whoever wants less motion', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, evening, page, come } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const bots = ['Bo', 'Quimby', 'Vashti'].map(name => server.addBotPlayer({ name }))
  evening.open()
  const guest = come()
  await tv.until(isThere('.far-sky'))
  guest.wave('heart')
  await tv.until(isThere('.far-wave-by'))
  const [wave, tile] = await tv.run(`['.far-wave-by', '[data-player-id="${guest.id}"]'].map(where => { const { left, right } = document.querySelector(where).getBoundingClientRect(); return [left, right] })`)
  assert.ok(wave[0] < tile[1] && wave[1] > tile[0], `it starts at their tile: ${wave} ${tile}`)
  assert.match(await tv.run(`document.querySelector('.far-wave-what').src`), /\/far\/heart\.svg$/)
  assert.equal(await tv.run(`document.querySelector('.far-wave-by').getAnimations().length`), 1)
  for (const { playerId } of bots) evening.wave(playerId, 'laugh')
  await tv.until(`document.querySelectorAll('.far-wave-by').length === 3`)
  assert.equal(await tv.run(`(() => { const all = [...document.querySelectorAll('.far-wave-by')].map(node => node.offsetLeft + ' ' + node.offsetTop); return new Set(all).size })()`), 3, 'none is over another')
  await tv.until(`!${isThere('.far-wave-by')}`)

  await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await tv.until(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
  for (let i = 0; i < 40 && !evening.wave(bots[0].playerId, 'star').ok; i++) await new Promise(done => setTimeout(done, 100))
  await tv.until(isThere('.far-wave-by'))
  assert.equal(await tv.run(`document.querySelector('.far-wave-by').getAnimations().length`), 0)
  await tv.until(`!${isThere('.far-wave-by')}`)
  evening.close()
  await tv.until(`!${isThere('.tv-roster-from')}`)
})

// Where everything on a phone is, but for the button itself. Which games can't be played now is no matter of place.
const PLACES = `[...document.querySelectorAll('#app *')].filter(node => !node.closest('.wave-btn') && node.offsetParent).map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [String(node.className).split(' ')[0], x, y, width, height].join(' ') })`

for (const [width, height, text] of [[320, 568, null], [320, 568, '200%'], [390, 844, null], [844, 390, null]]) {
  test(`a phone of ${width} x ${height}${text ? ` with its text at ${text}` : ''} can wave back while a guest is in, and nothing on it moves`, { timeout: 120_000 }, async t => {
    const table = await open(t)
    if (!table) return
    const { server, evening, page, come } = table
    const phone = await page(width, height, `${server.guestUrl}/#${server.getCode()}`)
    if (text) await phone.run(`document.documentElement.style.fontSize = '${text}'`)
    await phone.until(`document.querySelector('.avatar-tile:not(:disabled)')?.click() || document.querySelector('.btn-who')?.click() || document.getElementById('app').dataset.screen === 'lobby'`)
    // As many people as with the guest, so that only the button is new.
    const bot = server.addBotPlayer({ name: 'Isa' })
    server.addBotPlayer({ name: 'Bo' })
    evening.open()
    const [me] = server.getRoom().getState().players
    await phone.until(`document.querySelectorAll('.player-bar').length === 1`)
    const button = `document.querySelector('.wave-btn')`
    assert.equal(await phone.run(button), null)
    assert.deepEqual(await phone.run(asked), [])
    server.botDispatch(bot, { type: 'leave' })
    const guest = come()
    await phone.until(`${button} && !${button}.hidden`)
    await phone.run('document.fonts.ready.then(() => new Promise(requestAnimationFrame))')
    const there = await phone.run(PLACES)
    const found = await phone.run(`(() => {
      const { left, top, right, bottom, width, height } = ${button}.getBoundingClientRect()
      const over = [...document.querySelectorAll('button, a, input')].filter(node => node !== ${button} && node.offsetParent).filter(node => {
        const one = node.getBoundingClientRect()
        return one.left < right - 0.5 && one.right > left + 0.5 && one.top < bottom - 0.5 && one.bottom > top + 0.5
      })
      const on = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return { big: width >= 44 && height >= 44, round: getComputedStyle(${button}).borderRadius, over: over.length, hit: on.closest('.wave-btn') === ${button}, wide: document.documentElement.scrollWidth <= innerWidth }
    })()`)
    assert.deepEqual(found, { big: true, round: '50%', over: 0, hit: true, wide: true })

    // With the keyboard: open, go to the first one, send it.
    await phone.run(`${button}.focus()`)
    await phone.key('Enter')
    await phone.until(isThere('.wave-card'))
    const card = await phone.run(`(() => {
      const card = document.querySelector('.wave-card')
      const { top, bottom, left, right } = card.getBoundingClientRect()
      const buttons = [...card.querySelectorAll('button')]
      return { fits: top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight, names: buttons.map(node => node.textContent),
        small: buttons.filter(node => node.offsetWidth < 44 || node.offsetHeight < 44).length, cut: buttons.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent) }
    })()`)
    assert.deepEqual(card, { fits: true, names: ['Wave', 'Heart', 'Laugh', 'Star', 'Close'], small: 0, cut: [] })
    const sent = []
    const { wave } = server.hub
    server.hub.wave = (...args) => { const answer = wave(...args); sent.push([args[2], answer.status]); return answer }
    await phone.run(`document.querySelector('.far-wave').focus()`)
    await phone.key('Enter')
    await phone.until(`!${isThere('.wave-card')}`)
    for (let i = 0; i < 100 && sent.length === 0; i++) await new Promise(done => setTimeout(done, 40))
    assert.deepEqual(sent, [['wave', 200]])

    // It goes with the guest, also when the four are open.
    await phone.run(`${button}.click()`)
    await phone.until(isThere('.wave-card'))
    guest.leave()
    await phone.until(`${button}.hidden && !${isThere('.wave-card')}`)
    server.addBotPlayer({ name: 'Isa' })
    await phone.until(`document.body.innerText.length > 0`)
    assert.deepEqual(await phone.run(PLACES), there, 'nothing moved')
    assert.equal(server.getRoom().getState().players.some(({ id }) => id === me.id), true)
  })
}

test('over the network: one of the four with a line of one\'s own, and nothing beside it', async t => {
  const server = await startFixtureServer({ photos: [] })
  t.after(() => server.close())
  const evening = createEvening({ hub: server.hub, send() {} })
  t.after(() => evening.close())
  const ask = (path, body, cookie) => fetch(server.guestUrl + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify(body) })
  const cookie = (await ask('/api/session', {})).headers.get('set-cookie').split(';')[0]
  assert.equal((await ask('/api/join', { code: server.getCode(), avatar: 'avatar-01', little: false }, cookie)).status, 200)
  const stop = new AbortController()
  t.after(() => stop.abort())
  const lines = (await fetch(`${server.guestUrl}/api/stream`, { headers: { cookie }, signal: stop.signal })).body.getReader()
  let heard = ''
  while (!/"connection":"([^"]+)"/.test(heard)) heard += new TextDecoder().decode((await lines.read()).value)
  const [, connection] = /"connection":"([^"]+)"/.exec(heard)
  const send = async body => (await ask('/api/do', { connection, type: 'wave', ...body }, cookie)).status
  assert.equal(await send({ what: 'heart' }), 409, 'nobody is there')
  evening.open()
  evening.receive({ from: 'a'.repeat(32), m: { knock: { name: 'Isa', place: null, zone: null, avatar: null } } })
  evening.letIn(evening.state().knocks[0].id)
  assert.equal(await send({ what: 'heart' }), 200)
  assert.equal(await send({ what: 'heart' }), 409, 'one a second')
  assert.equal(await send({ what: 'shout' }), 400)
  assert.equal(await send({ what: 'heart', more: 1 }), 400)
})
