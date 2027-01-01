// Getting into the games on the TV and back out, on the real, signed page and with nothing but the remote's keys.

import assert from 'node:assert/strict'
import test from 'node:test'
import { MODULES_DIR } from './modules.mjs'
import { LEAVING_MS } from './room.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'
import { startRelay } from './try/relay.mjs'
import { TV_ADDRESS, startServer } from './try/server.mjs'

const KEYS = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Backspace: 8 }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const GUARD = 750 // Right after the screen changed by itself, a key was for the one before.

async function openTv(t, more = {}) {
  const server = await startServer({ moduleDirs: [MODULES_DIR], random: mulberry32(4), ...more })
  t.after(() => server.close())
  const relay = await startRelay({ name: 'TV', address: TV_ADDRESS, to: server.screenPort, random: Math.random })
  t.after(() => relay.close())
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--proxy-server=${relay.url}`, '--proxy-bypass-list=<-loopback>'] })
  if (!browser) return null
  await server.openTv()
  const tv = await browser.page({ width: 1920, height: 1080, url: server.tvUrl })
  await server.matchTv()
  const state = () => server.room().getState()
  const run = command => server.hub.dispatch(command)
  const ok = command => assert.ok(run(command).ok, command.type)
  const until = async (done, what) => {
    for (let i = 0; i < 200; i++) { if (await done()) return; await pause(50) }
    assert.fail(`waited for ${what}`)
  }
  const table = {
    server, tv, state, run, until,
    async press(...keys) {
      for (const key of keys) {
        for (const type of ['keydown', 'keyup']) {
          await tv.run(`document.dispatchEvent(new KeyboardEvent('${type}', { key: '${key}', keyCode: ${KEYS[key]}, bubbles: true, cancelable: true }))`)
        }
      }
    },
    join: n => ok({ type: 'join', code: state().code, avatar: `avatar-0${n}`, tokenHash: `t${n}`, connectionId: `c${n}` }),
    send: (n, type, fields = {}) => ok({ type, tokenHash: `t${n}`, stage: state().stageNumber, ...fields }),
    at: screen => tv.until(`document.getElementById('stage').getAttribute('data-screen') === '${screen}'`),
    text: css => tv.run(`document.querySelector(${JSON.stringify(css)})?.innerText ?? null`),
    // What is marked. More than one ring, or one that the browser's own focus drew, is a mistake.
    async ring() {
      const marked = await tv.run(`[...document.querySelectorAll('.is-focused')].filter(node => node.offsetParent).map(node => ({
        text: node.innerText.trim(), key: node.dataset.focusKey ?? node.id }))`)
      const drawn = await tv.run(`[...document.querySelectorAll('button')].filter(node => node.offsetParent && /0px 0px 0px [3-9]/.test(getComputedStyle(node).boxShadow)).length`)
      const open = await tv.run(`['end-modal', 'round-bar'].some(id => !document.getElementById(id).hidden)`)
      if (!open) assert.deepEqual([marked.length, drawn], [1, 1], 'one ring')
      return open ? tv.run(`[...document.querySelectorAll('.modal-btn.is-focused')].find(node => node.offsetParent).innerText`) : marked[0].key
    },
    asks: () => tv.run(`!document.getElementById('end-modal').hidden`),
    isGone: () => until(() => server.daemon.messages.some(({ type }) => type === 'finish'), 'the way to the photos'),
  }
  return table
}

test('nobody in yet: joining is the screen, and the one marked button leads to the photos', { timeout: 120_000 }, async t => {
  const table = await openTv(t)
  if (!table) return t.skip('no Chrome here')
  await table.at('lobby')
  const words = await table.text('#screen-root')
  for (const line of ['Point your phone’s camera here to play', 'No camera?', table.state().code, 'Back to photos']) assert.ok(words.includes(line), line)
  assert.doesNotMatch(words, /https?:|OK/)
  const seen = await table.tv.run(`({
    code: document.querySelector('.tv-join-qr').getBoundingClientRect().width,
    games: document.querySelectorAll('.tv-join-games .wall-icon-host, .tv-join-games svg').length,
    buttons: [...document.querySelectorAll('button')].filter(node => node.offsetParent).map(node => node.innerText),
    small: [...document.querySelectorAll('#stage *')].filter(node => node.offsetParent && [...node.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())
      && parseFloat(getComputedStyle(node).fontSize) * (node.closest('.tv-join-layout') ? 1.5 : 1) < 36).map(node => node.innerText),
  })`)
  assert.ok(seen.code >= 1080 / 2, `the code is ${seen.code} px`)
  assert.ok(seen.games >= 12)
  assert.deepEqual(seen.buttons, ['Back to photos'])
  assert.deepEqual(seen.small, [])
  assert.equal(await table.ring(), 'action:photos')
  await table.press('ArrowDown', 'ArrowRight', 'ArrowUp')
  assert.equal(await table.ring(), 'action:photos')

  // The first one is in, and the games are there. An OK at that moment was for the button that's gone.
  table.join(1)
  await table.tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await table.press('Enter', 'Backspace')
  assert.equal(await table.ring(), 'game:match')
  assert.equal(await table.text('.tv-photos-btn'), 'Back to photos')
  await pause(GUARD)
  assert.equal(table.state().status, 'lobby')

  // A phone that went away doesn't count, so it's how to join again.
  table.run({ type: 'disconnect', tokenHash: 't1', connectionId: 'c1' })
  await pause(5_000)
  assert.equal(await table.text('.tv-join-title'), null, 'a phone that locks for a moment changes nothing')
  await table.tv.until(`document.querySelector('.tv-join-away')?.innerText === 'Lion is away. Open the phone to come back.'`)
  await pause(GUARD)
  await table.press('Enter')
  await table.isGone()
  assert.equal(await table.text('#screen-root'), 'Back to the photos…')
})

// To a game with the arrows, wherever the wall has it. A new game on the shelf moves the others.
async function walkTo({ tv, press, ring }, game) {
  const where = `(() => {
    const at = node => { const { left, top, width } = node.getBoundingClientRect(); return [left + width / 2, top] }
    const [here, there] = [at(document.querySelector('.is-focused')), at(document.querySelector('[data-game-id="${game}"]'))]
    return Math.abs(here[1] - there[1]) > 9 ? (there[1] > here[1] ? 'ArrowDown' : 'ArrowUp') : there[0] > here[0] ? 'ArrowRight' : 'ArrowLeft'
  })()`
  for (let i = 0; i < 12 && await ring() !== `game:${game}`; i++) await press(await tv.run(where))
  assert.equal(await ring(), `game:${game}`)
}

test('quick presses: the ring is there with each key, never one behind', { timeout: 120_000 }, async t => {
  const table = await openTv(t)
  if (!table) return t.skip('no Chrome here')
  await table.at('lobby')
  table.join(1)
  await table.tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  // All within one turn of the page: no picture is drawn and no message comes in between.
  const steps = await table.tv.run(`(() => {
    const ring = () => [...document.querySelectorAll('.is-focused')].filter(node => node.offsetParent)
    const rows = []
    for (const tile of document.querySelectorAll('.tv-wall-tile')) {
      const last = rows[rows.length - 1]
      if (last && last[0].parentNode === tile.parentNode) last.push(tile)
      else rows.push([tile])
    }
    const middle = node => { const box = node.getBoundingClientRect(); return box.left + box.width / 2 }
    const start = rows.findIndex(row => row.includes(ring()[0]))
    let at = [start, rows[start].indexOf(ring()[0])]
    return ['Right', 'Right', 'Down', 'Left', 'Down', 'Right', 'Up', 'Up', 'Left', 'Left'].map(way => {
      const [r, c] = at
      if (way === 'Left') at = [r, Math.max(0, c - 1)]
      else if (way === 'Right') at = [r, Math.min(rows[r].length - 1, c + 1)]
      else {
        const next = Math.max(0, Math.min(rows.length - 1, r + (way === 'Up' ? -1 : 1)))
        const far = rows[next].map(node => Math.abs(middle(node) - middle(rows[r][c])))
        if (next !== r) at = [next, far.findIndex(d => d <= Math.min(...far) + 1)]
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Arrow' + way, bubbles: true, cancelable: true }))
      return [ring().map(node => node.dataset.gameId).join(), rows[at[0]][at[1]].dataset.gameId]
    })
  })()`)
  for (const [ring, wanted] of steps) assert.equal(ring, wanted)
  assert.ok(new Set(steps.map(([ring]) => ring)).size > 4)
})

test('choosing: only what can be played, one ring that goes where the phone is, and Back leads to the photos', { timeout: 120_000 }, async t => {
  const table = await openTv(t)
  if (!table) return t.skip('no Chrome here')
  await table.at('lobby')
  table.join(1)
  await table.tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  assert.equal(await table.tv.run(`document.querySelector('.tv-chooser-text').textContent`), 'Lion chooses')
  assert.equal(await table.text('.tv-roster-count'), '1')
  // Nobody has touched the remote, so nothing speaks of its buttons.
  assert.equal(await table.text('.tv-action-reason'), 'Lion, press Play on your phone')
  // Too few players: the tile is grey, and how many play says the rest.
  assert.deepEqual(await table.tv.run(`(tile => [tile.classList.contains('is-unavailable'), ...[...tile.querySelectorAll('.tv-wall-count, .tv-wall-reason')].filter(node => !node.hidden).map(node => node.textContent)])(document.querySelector('[data-game-id="draw"]'))`), [true, '2 to 8'])

  await walkTo(table, 'draw')
  // It opens all the same, and there it says who's missing. Start can't be reached yet.
  await table.press('Enter')
  await table.at('before')
  assert.match(await table.text('.before-tell'), /It needs one more phone. Point its camera at the code./)
  // So the ring is on what can be done there, and never on Start.
  assert.equal(await table.ring(), 'set:length:once')
  await table.press('ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight')
  assert.notEqual(await table.ring(), 'before:start')
  await pause(GUARD)
  await table.press('Enter')
  await pause(300)
  assert.equal(table.state().status, 'lobby')
  await table.press('Backspace')
  await table.at('lobby')
  assert.equal(await table.ring(), 'game:draw')
  await walkTo(table, 'sumo')
  assert.match(await table.text('.tv-action-info'), /Press OK to play/)
  table.send(1, 'choose-game', { game: 'sumo' })
  await table.tv.until(`document.querySelector('[data-game-id="sumo"]').classList.contains('is-chosen')`)
  assert.equal(await table.ring(), 'game:sumo')
  // Chosen and not opened, a game that can't be played never takes its place, whoever asks.
  assert.equal(table.run({ type: 'choose', game: 'draw' }).code, 'needs-players')
  assert.equal(table.run({ type: 'choose-game', tokenHash: 't1', game: 'draw', stage: table.state().stageNumber }).code, 'needs-players')
  assert.equal(await table.text('.tv-action-reason'), 'Lion, press Play on your phone')

  // Left from Play is the way back.
  for (let i = 0; i < 9 && await table.ring() !== 'action:start'; i++) await table.press('ArrowDown')
  assert.equal(await table.ring(), 'action:start')
  await table.press('ArrowLeft')
  assert.equal(await table.ring(), 'action:photos')

  // Back closes the settings first.
  await table.press('ArrowRight', 'ArrowRight', 'Enter')
  await table.tv.until(`!document.querySelector('.tv-settings-backdrop').hidden`)
  await table.press('Backspace')
  assert.equal(await table.tv.run(`document.querySelector('.tv-settings-backdrop').hidden`), true)
  await table.press('Backspace')
  assert.equal(await table.asks(), false)
  await table.isGone()
})

test('a game is on: Back asks, OK opens the bar, and the letters are small', { timeout: 120_000 }, async t => {
  const table = await openTv(t)
  if (!table) return t.skip('no Chrome here')
  await table.at('lobby')
  table.join(1)
  table.join(2)
  await table.tv.until(`document.querySelectorAll('.tv-roster-chip').length === 2`)
  await pause(GUARD)
  const start = async () => {
    table.send(1, 'start-game', { game: 'draw' })
    await table.at('how-to')
  }
  await start()
  assert.match(await table.text('.topbar'), new RegExp(`Join with these letters\\s*${table.state().code}\\s*Back\\s*Games`))
  assert.equal(await table.tv.run(`document.querySelectorAll('.topbar canvas, .howto-layout canvas').length`), 0)

  await table.press('Backspace')
  assert.equal(await table.asks(), true)
  assert.match(await table.text('#end-modal'), /Stop playing\?\s*Nothing stops until you choose\.\s*Keep playing\s*Another game\s*Back to photos/)
  assert.equal(await table.ring(), 'Keep playing')
  await table.press('Enter')
  assert.equal(await table.asks(), false)
  await table.press('Backspace', 'Backspace') // Back is the way out of the question too.
  assert.equal(await table.asks(), false)
  assert.equal(table.state().status, 'playing')

  // Another game: this one waits under the list, and looking at it stops nothing.
  await table.press('Backspace', 'ArrowRight', 'Enter')
  await table.at('choosing')
  const { stageNumber } = table.state()
  assert.equal(await table.ring(), 'game:draw')
  assert.equal(await table.text('#round-pill'), 'Draw and Guess waits')
  assert.deepEqual(await table.tv.run(`[...document.querySelectorAll('.tv-lobby-layout button.tv-cta-btn')].filter(node => node.offsetParent).map(node => node.innerText)`), ['Keep playing'])
  await walkTo(table, 'match')
  assert.match(await table.text('.tv-action-info'), /Press OK to play it instead/)
  await table.press('Enter')
  assert.match(await table.text('#switch-modal'), /Stop Draw and Guess and play Picture Match-Up\?\s*Everybody in the room comes along\.\s*Play Picture Match-Up\s*Keep playing/)
  await table.press('Backspace') // Only the question is gone.
  assert.equal(await table.tv.run(`document.getElementById('switch-modal').hidden`), true)
  await table.press('Backspace')
  await table.at('how-to')
  assert.deepEqual([table.state().stageNumber, table.state().pause], [stageNumber, null])

  // Two presses from the list to the screen before another game, with everybody in the room, and OK starts it there.
  await table.press('Backspace', 'ArrowRight', 'Enter')
  await table.at('choosing')
  await walkTo(table, 'match')
  await table.press('Enter', 'Enter')
  await table.at('before')
  assert.equal(table.state().status, 'lobby')
  await pause(1_600)
  await table.press('Enter')
  await table.until(() => table.state().game?.kind === 'match', 'the other game')
  assert.deepEqual([table.state().status, table.state().settings.chosen, table.state().players.length], ['playing', 'match', 2])
  table.run({ type: 'operator-stop', game: 'match', stage: table.state().stageNumber })
  await table.at('lobby')

  await start()
  table.send(1, 'continue')
  await table.at('draw-ready')
  await table.press('Enter')
  assert.equal(await table.tv.run(`document.getElementById('round-bar').hidden`), true, 'that OK was for the screen before')
  await table.at('draw-watch')
  await pause(700)
  await table.press('Enter')
  assert.match(await table.text('#round-bar'), /Back to photos\s*Another game\s*Turn sound (on|off)\s*Skip/)
  assert.match(await table.ring(), /^Turn sound/)
  const drawer = table.state().game.drawerId
  await table.press('ArrowRight')
  assert.equal(await table.ring(), 'Skip')
  await table.press('Enter')
  await table.until(() => table.state().game.stage === 'reveal' || table.state().game.drawerId !== drawer, 'the next one')
  assert.equal(await table.tv.run(`document.getElementById('round-bar').hidden`), true)
  await pause(700)
  await table.press('Enter', 'Backspace') // Back closes the bar.
  assert.deepEqual([await table.tv.run(`document.getElementById('round-bar').hidden`), await table.asks()], [true, false])
  await table.press('Enter', 'ArrowLeft', 'ArrowLeft', 'Enter')
  assert.equal(await table.asks(), true)
  assert.equal(await table.ring(), 'Keep playing')

  // The game ends while the question is there. There's nothing left to ask.
  for (let i = 0; i < 400 && table.state().status === 'playing'; i++) {
    table.run({ type: 'operator-skip', stage: table.state().stageNumber })
    await pause(100)
  }
  await table.at('results')
  assert.equal(await table.asks(), false)
  await table.press('Backspace', 'Enter') // They were for the game.
  await pause(1_600)
  assert.equal(table.state().status, 'results')
  assert.equal(await table.ring(), 'results:again')
  await table.press('ArrowRight', 'ArrowRight')
  assert.equal(await table.ring(), 'results:photos')
  await table.press('Backspace')
  assert.equal(await table.asks(), false)
  await table.isGone()
})

const leaving = `(document.querySelector('.tv-leaving') && !document.querySelector('.tv-leaving').hidden)`

test('nobody there: the TV says it goes back to the photos, and any button stops that', { timeout: 120_000 }, async t => {
  const table = await openTv(t, { nobodyMs: LEAVING_MS + 1_000 }) // As if it were 10 minutes.
  if (!table) return t.skip('no Chrome here')
  await table.at('lobby')
  await table.tv.until(leaving)
  assert.match(await table.text('.tv-leaving'), /Going back to the photos…\s*Still here\? Press any button\.$/)
  const before = table.state().lastActivityAt
  await table.press('Enter') // On "Back to photos", but it only says that somebody is there.
  assert.equal(await table.tv.run(`!${leaving}`), true)
  await table.until(() => table.state().lastActivityAt > before, 'the room to hear it')
  assert.equal(table.state().status, 'lobby')
  table.join(1)
  await table.tv.until(leaving) // And again, if that was all.
  assert.match(await table.text('.tv-leaving'), /Still here\? Press any button, or tap your phone\.$/)
})

// Keys in one turn of the page: nothing from the server comes in between.
const atOnce = (table, ...keys) => table.tv.run(`(() => { for (const [key, keyCode] of ${JSON.stringify(keys.map(key => [key, KEYS[key]]))}) {
  for (const type of ['keydown', 'keyup']) document.dispatchEvent(new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true }))
} })()`)
const isOpen = table => table.tv.run(`!document.getElementById('round-bar').hidden`)
const skipIsThere = `document.getElementById('bar-skip-btn').offsetParent !== null`

async function openGame(t, game, people = 3) {
  const table = await openTv(t)
  if (!table) return null
  await table.at('lobby')
  for (let n = 1; n <= people; n++) table.join(n)
  await table.tv.until(`document.querySelectorAll('.tv-roster-chip').length === ${people}`)
  await pause(GUARD)
  table.run({ type: 'choose', game })
  await table.tv.until(`document.querySelector('[data-game-id="${game}"]').classList.contains('is-chosen')`)
  return table
}

test('Skip pressed twice skips one round', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'charades')
  if (!table) return t.skip('no Chrome here')
  table.send(1, 'start-game', { game: 'charades', known: true })
  await table.at('panel')
  await pause(GUARD)
  const round = table.state().stageNumber
  await atOnce(table, 'Enter', 'ArrowRight', 'Enter', 'Enter', 'ArrowRight', 'Enter')
  await table.until(() => table.state().stageNumber > round, 'the next round')
  await pause(1_000)
  assert.equal(table.state().stageNumber, round + 1)
})

test('the bar goes with the round its Skip was for, and has a Skip only while there is something to skip', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'draw')
  if (!table) return t.skip('no Chrome here')
  const next = () => assert.ok(table.run({ type: 'operator-skip', stage: table.state().stageNumber }).ok)
  table.send(1, 'start-game', { game: 'draw', known: true })
  await table.at('draw-watch')
  await pause(GUARD)
  await table.press('Enter', 'ArrowRight')
  assert.equal(await table.ring(), 'Skip')
  next()
  await table.at('draw-reveal')
  assert.equal(await isOpen(table), false)

  await pause(GUARD)
  await table.press('Enter')
  assert.equal(await table.tv.run(skipIsThere), false)
  await table.press('ArrowRight') // There's nothing to go to.
  assert.match(await table.ring(), /^Turn sound/)
  while (!await table.tv.run(skipIsThere)) { // The next one draws.
    assert.equal(await isOpen(table), true)
    await table.press('ArrowRight') // It would close by itself.
    await pause(200)
  }
  await table.at('draw-watch')
  if (await table.ring() === 'Skip') await table.press('ArrowLeft')
  assert.match(await table.ring(), /^Turn sound/)
  next()
  await table.at('draw-reveal')
  assert.deepEqual([await isOpen(table), await table.tv.run(skipIsThere)], [true, false])
  assert.match(await table.ring(), /^Turn sound/)
})

test('OK does nothing while the how-to waits for a phone', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'draw', 2)
  if (!table) return t.skip('no Chrome here')
  await table.tv.run(`(() => { const real = window.fetch; window.signed = []; window.fetch = (path, init) => {
    if (path === '/event') signed.push(JSON.parse(init.body)[0]); return real(path, init) } })()`)
  table.send(1, 'start-game', { game: 'draw' })
  await table.at('how-to')
  await pause(12_000)
  table.run({ type: 'disconnect', tokenHash: 't2', connectionId: 'c2' })
  const button = `document.querySelector('[data-focus-key="howto:ok"]').innerText`
  await table.tv.until(`${button} === 'Waiting…'`)
  await table.press('Enter')
  assert.equal(await table.tv.run(button), 'Waiting…')
  await pause(500)
  assert.equal(await table.tv.run(`signed.some(name => name.startsWith('Continue'))`), false)
  assert.equal(table.state().game.stage, 'how-to')
})

test('Back leads from "Another game" to the results, and from there to the photos', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'draw', 2)
  if (!table) return t.skip('no Chrome here')
  table.send(1, 'start-game', { game: 'draw', known: true })
  await table.at('draw-ready')
  for (let i = 0; i < 400 && table.state().status === 'playing'; i++) {
    table.run({ type: 'operator-skip', stage: table.state().stageNumber })
    await pause(100)
  }
  await table.at('results')
  await table.press('ArrowRight', 'Enter') // OK was for the game.
  assert.equal(await table.ring(), 'results:another')
  await pause(1_600)
  await table.press('Enter')
  assert.equal(await table.ring(), 'game:draw')
  await atOnce(table, 'Backspace', 'Backspace') // Twice in a row is one step too.
  assert.equal(await table.ring(), 'results:another')
  await pause(600)
  assert.equal(table.state().status, 'results')
  await table.press('Backspace')
  await table.isGone()
})

test('a phone and the remote choose at once: the ring is where the last choice is', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'match', 2)
  if (!table) return t.skip('no Chrome here')
  await table.tv.run(`(() => { const real = window.fetch; window.fetch = async (path, init) => {
    if (path === '/event' && JSON.parse(init.body)[0].startsWith('Open')) await new Promise(go => { window.letGo = go })
    return real(path, init) } })()`)
  const isChosen = game => table.tv.until(`document.querySelector('[data-game-id="${game}"]').classList.contains('is-chosen')`)
  await walkTo(table, 'sumo')
  await table.press('Enter')
  await table.tv.until('Boolean(window.letGo)')
  table.send(1, 'choose-game', { game: 'draw' })
  await isChosen('draw')
  await table.tv.run('letGo()')
  await table.at('before')
  assert.equal(await table.text('.before-title'), 'Crab Sumo')
  await table.press('Backspace')
  await table.at('lobby')
  await isChosen('sumo')
  assert.equal(await table.ring(), 'game:sumo')
})

test('OK goes on from the first screen of a live game, once', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'sumo', 2)
  if (!table) return t.skip('no Chrome here')
  table.send(1, 'start-game', { game: 'sumo' })
  await table.at('panel')
  const step = () => table.state().game.state.step
  assert.equal(step(), 'ready')
  await pause(GUARD)
  await table.press('Enter', 'Enter')
  await pause(1_500) // It would go on by itself, but much later.
  assert.notEqual(step(), 'ready')
  assert.deepEqual([await isOpen(table), table.state().status], [false, 'playing'])
})

test('Back from "Another game" leaves alone what a phone has chosen meanwhile', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'draw', 2)
  if (!table) return t.skip('no Chrome here')
  table.send(1, 'start-game', { game: 'draw', known: true })
  await table.at('draw-ready')
  for (let i = 0; i < 400 && table.state().status === 'playing'; i++) {
    table.run({ type: 'operator-skip', stage: table.state().stageNumber })
    await pause(100)
  }
  await table.at('results')
  await pause(1_600)
  await table.press('ArrowRight', 'Enter')
  table.send(1, 'choose-game', { game: 'sumo' })
  await table.tv.until(`document.querySelector('[data-game-id="sumo"]').classList.contains('is-chosen')`)
  await table.press('Backspace')
  assert.equal(await table.ring(), 'results:another')
  await pause(700)
  assert.equal(table.state().settings.chosen, 'sumo')
  // Play again is still the game these results are of.
  await table.press('ArrowLeft', 'Enter')
  await table.until(() => table.state().status === 'playing', 'the game')
  assert.equal(table.state().game.kind, 'draw')
})

test('the last one leaves in the middle of a game: the TV says so and one press leads to the photos', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'sumo', 1)
  if (!table) return t.skip('no Chrome here')
  const start = async () => {
    table.run({ type: 'choose', game: 'sumo' })
    table.send(1, 'start-game', { game: 'sumo' })
    await table.at('panel')
  }
  const buttons = () => table.tv.run(`[...document.querySelectorAll('#screen-root button')].filter(node => node.offsetParent).map(node => node.innerText)`)
  await start()
  table.run({ type: 'leave', tokenHash: 't1' })
  await table.at('results')
  const words = await table.text('#screen-root')
  assert.match(words, /Everybody left\s*Point your phone’s camera at the TV to play again/)
  assert.doesNotMatch(words, /Game finished/)
  assert.deepEqual([await buttons(), await table.ring()], [['Back to photos'], 'results:photos'])

  // Somebody comes in. There are no scores of theirs, so it's the games, and an OK from a moment ago does nothing.
  await pause(1_600)
  table.join(1)
  await table.tv.until(`document.querySelector('.tv-wall-tile')`)
  await table.press('Enter')
  assert.equal((await buttons()).includes('Scores'), false)
  assert.equal(await table.ring(), 'game:sumo')
  await pause(GUARD)
  assert.equal(table.state().status, 'results')

  await start()
  table.run({ type: 'leave', tokenHash: 't1' })
  await table.at('results')
  await pause(1_600)
  await table.press('Enter')
  await table.isGone()
})

test('a phone changes the game while the settings are open: still one ring', { timeout: 120_000 }, async t => {
  const table = await openGame(t, 'sumo', 2)
  if (!table) return t.skip('no Chrome here')
  for (let i = 0; i < 9 && await table.ring() !== 'action:start'; i++) await table.press('ArrowDown')
  await table.press('ArrowRight', 'Enter')
  await table.tv.until(`!document.querySelector('.tv-settings-backdrop').hidden`)
  assert.match(await table.ring(), /^opt:/)
  table.send(1, 'choose-game', { game: 'draw' })
  await table.tv.until(`document.querySelector('.tv-settings-title').innerText.startsWith('Draw')`)
  assert.match(await table.ring(), /^(opt:|settings:done)/)
  await table.press('Backspace')
  assert.equal(await table.ring(), 'game:draw')
})
