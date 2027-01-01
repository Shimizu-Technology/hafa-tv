// The bar under the wall of games on the real, signed TV page: what OK does is always there to read in full.

import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import test from 'node:test'
import { MODULES_DIR } from './modules.mjs'
import { openBrowser } from './test-browser.mjs'
import { SIX_MORE, writeTestGames } from './test-games.mjs'
import { mulberry32 } from './test-helpers.mjs'
import { moveTo } from './try/choose.mjs'
import { startRelay } from './try/relay.mjs'
import { TV_ADDRESS, startServer } from './try/server.mjs'

const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Backspace: 8 }

// Whatever is wrong with the bar right now. The bar is as high as two lines, and any higher it's under the cards.
const LOOK = `(() => {
  const bar = document.querySelector('.tv-action-bar')
  const says = bar.querySelector('.tv-action-reason')
  const words = document.createRange()
  words.selectNodeContents(says)
  const [box, room] = [words.getBoundingClientRect(), bar.querySelector('.tv-action-info').getBoundingClientRect()]
  // A wall that's taller than its window is cut off there. Only what shows can be in the way.
  const { top: from, bottom: to } = document.querySelector('.tv-wall-window').getBoundingClientRect()
  const cards = [...document.querySelectorAll('.tv-wall-tile')].map(card => card.getBoundingClientRect())
    .filter(({ top, bottom }) => bottom > from && top < to).map(({ bottom }) => Math.min(bottom, to))
  const on = document.querySelector('.tv-wall-tile.is-focused')?.getBoundingClientRect()
  const wrong = []
  if (says.scrollWidth > says.clientWidth || box.right > room.right + 1) wrong.push('cut')
  if (box.height > 2.3 * parseFloat(getComputedStyle(says).lineHeight) * (innerHeight / 720)) wrong.push('more than two lines')
  if (Math.max(...cards) > bar.getBoundingClientRect().top + 1) wrong.push('under the cards')
  const scrolls = document.querySelector('.tv-wall-groups').classList.contains('is-many')
  if (scrolls && on && (on.top < from - 1 || on.bottom > to + 1)) wrong.push('the marked card is out of sight')
  for (const button of bar.querySelectorAll('button')) {
    const { top, bottom, right } = button.getBoundingClientRect()
    const edge = bar.getBoundingClientRect()
    if (!button.hidden && (button.scrollWidth > button.clientWidth || top < edge.top || bottom > edge.bottom || right > edge.right)) wrong.push('button ' + button.textContent)
  }
  return { text: says.textContent, wrong: wrong.join(', ') }
})()`

const GAMES = 2 + readdirSync(MODULES_DIR, { withFileTypes: true }).filter(entry => entry.isDirectory()).length // Two games have no folder.

for (const more of [[], SIX_MORE]) test(`the TV says in full what OK does, for a short and a long name, at 720 and 1080, also with "Scores" and ${more.length} more games`, { timeout: 120_000 }, async t => {
  const server = await startServer({ moduleDirs: [MODULES_DIR, writeTestGames(t, { games: more })], random: mulberry32(4) })
  t.after(() => server.close())
  const relay = await startRelay({ name: 'TV', address: TV_ADDRESS, to: server.screenPort, random: Math.random })
  t.after(() => relay.close())
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--proxy-server=${relay.url}`, '--proxy-bypass-list=<-loopback>'] })
  if (!browser) return t.skip('no Chrome here')
  await server.openTv()
  const tv = await browser.page({ width: 1280, height: 720, url: server.tvUrl })
  await server.matchTv()
  const room = () => server.room().getState()
  await tv.until(`document.querySelector('.tv-join-title') !== null`)
  for (const n of [1, 2, 3]) {
    assert.ok(server.hub.dispatch({ type: 'join', code: room().code, avatar: `avatar-0${n}`, tokenHash: `t${n}`, connectionId: `c${n}` }).ok)
  }
  await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 3 && document.querySelectorAll('.tv-wall-tile').length === ${GAMES + more.length}`)

  await new Promise(resolve => setTimeout(resolve, 750)) // Right after somebody came in, OK was for the screen before.
  const press = key => tv.run(`for (const type of ['keydown', 'keyup']) document.dispatchEvent(new KeyboardEvent(type, { key: '${key}', keyCode: ${KEYS[key]}, bubbles: true, cancelable: true }))`)
  const remote = { page: { evaluate: (look, key) => tv.run(`(${look})(${JSON.stringify(key)})`), keyboard: { press } } }
  const check = async (where, text) => {
    for (const [width, height] of [[1920, 1080], [1280, 720]]) {
      await tv.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      // The page measures when something changes, and a TV never changes its size.
      await moveTo(remote, 'game:match')
      await moveTo(remote, where)
      assert.deepEqual(await tv.run(LOOK), { text, wrong: '' }, `${where} at ${height}`)
    }
  }
  const choose = async id => {
    await moveTo(remote, `game:${id}`)
    await press('Enter')
    await tv.until(`document.getElementById('stage').getAttribute('data-screen') === 'before'`)
    await press('Backspace')
    await tv.until(`document.querySelector('[data-game-id="${id}"]')?.classList.contains('is-chosen')`)
    await check(`game:${id}`, 'Press OK to play')
    await check('action:start', 'Press OK to play')
    await check('game:charades', 'Press OK to play')
    await check('action:photos', 'Press OK to go back to the photos')
    await moveTo(remote, 'game:charades')
  }
  // Down and at once up again, before the wall has moved: it stays with the marked card.
  if (await tv.run(`document.querySelector('.tv-wall-groups').classList.contains('is-many')`)) {
    const first = await tv.run(`document.querySelector('.tv-wall-tile').getAttribute('data-game-id')`)
    await moveTo(remote, `game:${first}`)
    await new Promise(resolve => setTimeout(resolve, 400))
    await tv.run(`for (const [key, keyCode] of [...Array(3).fill(['ArrowDown', 40]), ...Array(3).fill(['ArrowUp', 38])]) {
      for (const type of ['keydown', 'keyup']) document.dispatchEvent(new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true }))
    }`)
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal((await tv.run(LOOK)).wrong, '')
    assert.ok(await tv.run(`document.querySelector('.tv-wall-groups').scrollTop < 10`), 'back at the top')
  }
  await choose('splash')
  await choose('likely')
  assert.equal(await tv.run(`document.querySelector('.tv-action-title').textContent + document.querySelector('.tv-action-info').className`), 'Charadestv-action-info', 'one line says it, so the name is there too')

  // After a game there's a third button.
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: 't1', game: 'splash', stage: room().stageNumber }).ok)
  for (let i = 0; i < 40 && room().status === 'playing'; i++) server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  assert.equal(room().status, 'results')
  const another = `document.querySelector('[data-focus-key="results:another"]')`
  await tv.until(another)
  await new Promise(resolve => setTimeout(resolve, 1_600)) // Right after the end a press was for the game.
  await tv.run(`${another}.click()`)
  await tv.until(`document.querySelector('[data-focus-key="action:back-results"]') && !document.querySelector('[data-focus-key="action:back-results"]').hidden`)
  await choose('likely')
  await choose('splash')
})
