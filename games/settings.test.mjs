// A setting that only matters with one choice in another one: on the shelf's settings of the TV and the phone while
// they're open, and in what the control page gets.
import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { changeSettings, defaultSettings, shownOptions } from './settings.mjs'
import { openBrowser } from './test-browser.mjs'
import { openDrawnTv, writeTestGames } from './test-games.mjs'

const row = (key, value, other, when) => ({ key, label: key, value, values: [value, other].map(id => ({ value: id, label: id })), ...(when ? { when } : {}) })
const OPTIONS = [row('play', 'together', 'solo'), row('rivals', 'alone', 'friends', { play: 'solo' })]

test('a row with "when" is only there with that choice, keeps its value, and no page hears of "when"', () => {
  const games = new Map([['tide', { id: 'tide', options: OPTIONS }]])
  let settings = defaultSettings(games)
  const shown = () => shownOptions(games, settings).map(({ key, value }) => `${key} ${value}`)
  const change = (key, value) => { settings = changeSettings(games, settings, { game: 'tide', key, value }) }
  assert.deepEqual(shown(), ['play together'])
  change('play', 'solo')
  assert.deepEqual(shown(), ['play solo', 'rivals alone'])
  change('rivals', 'friends')
  change('play', 'together')
  assert.deepEqual(shown(), ['play together'])
  change('play', 'solo')
  assert.deepEqual(shown(), ['play solo', 'rivals friends'])
  assert.ok(shownOptions(games, settings).every(one => Object.keys(one).sort().join() === 'key,label,value,values'))
})

test('the row comes and goes on the open settings of the TV and the phone', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const games = [{ id: 'tide', title: 'Tide Pool', group: 'everyone', order: 10, min: 1, picture: 'canoe', options: OPTIONS }]
  const server = await startFixtureServer({ moduleDirs: [writeTestGames(t, { games })], restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await phone.until(`document.querySelector('.phone-wall-tile')`)
  assert.ok(server.hub.dispatch({ type: 'choose', game: 'tide' }).ok)
  const tv = await openDrawnTv(browser, server, { width: 1280, height: 720 })
  const show = () => tv.run(`show(${JSON.stringify(server.getRoom().view({ role: 'tv' }))})`)
  await show()
  await tv.run(`document.querySelector('[data-focus-key="action:settings"]').click()`)
  const label = name => `[...document.querySelectorAll('button')].filter(one => one.textContent.trim() === '${name}' && one.offsetParent).length`
  await tv.until(`${label('solo')} === 1`)
  await phone.until(`document.body.innerText.includes('Settings')`)
  await phone.run(`[...document.querySelectorAll('button')].find(one => one.textContent.includes('Settings')).click()`)
  await phone.until(`${label('solo')} === 1`)
  assert.deepEqual([await tv.run(label('friends')), await phone.run(label('friends'))], [0, 0])
  await phone.run(`[...document.querySelectorAll('button')].find(one => one.textContent.trim() === 'solo').click()`)
  await phone.until(`${label('friends')} === 1`)
  await show()
  assert.equal(await tv.run(label('friends')), 1)
  await phone.run(`[...document.querySelectorAll('button')].find(one => one.textContent.trim() === 'together').click()`)
  await phone.until(`${label('friends')} === 0 && ${label('solo')} === 1`)
  await tv.run(`document.querySelector('[data-focus-key="opt:rivals:friends"]').focus()`)
  await show()
  assert.deepEqual([await tv.run(label('friends')), await tv.run(label('solo'))], [0, 1])
  for (const key of ['Down', 'Up']) await tv.run(`remote.handleKey({ key: 'Arrow${key}', keyCode: ${key === 'Up' ? 38 : 40} })`)
  assert.match(await tv.run('remote.getFocusKey()'), /^(opt:play|settings):/, 'the remote still has something to stand on')
})
