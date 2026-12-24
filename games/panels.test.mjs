// A new game's panels in real pages: the phone shell, the TV shell, and what happens when a panel breaks.

import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { SAMPLES_DIR } from './modules.mjs'
import { openBrowser } from './test-browser.mjs'
import { makeWordsPack, mulberry32 } from './test-helpers.mjs'

const PRESS = `const press = text => {
  const found = [...document.querySelectorAll('button')].find(b => !b.disabled && b.offsetParent && (b.innerText.includes(text) || b.ariaLabel === text))
  if (!found) return false
  found.click()
  return true
}`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`

// The crown player's phone and the TV are real pages. Two more players are made up.
async function openRoom(t, moduleDirs, more = {}) {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return null
  }
  const server = await startFixtureServer({ moduleDirs, random: mulberry32(5), restartDelayMs: null, ...more })
  t.after(() => server.close())
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await phone.until(says('Pick your animal'))
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(says('Play Picture Match-Up'))
  const bots = [server.addBotPlayer({ name: 'Two' }), server.addBotPlayer({ name: 'Three' })]
  const press = async text => { await phone.until(`(() => { ${PRESS}; return press(${JSON.stringify(text)}) })()`, `a button "${text}"`) }
  const room = () => server.getRoom().getState()
  const act = (bot, action, fields) => server.botDispatch(bot, { type: 'act', stage: room().stageNumber, action, fields })
  return { server, phone, tv, bots, press, room, act }
}

test('Secret Clue in real pages: start, type, ask, vote, results', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [SAMPLES_DIR])
  if (!table) return
  const { server, phone, tv, bots, press, room, act } = table
  await press('Secret Clue')
  await press('Play Secret Clue')
  await phone.until(`document.activeElement !== null && document.querySelector('.secret-form input')`)
  await tv.until(says('Type a clue!'))
  assert.equal(await tv.run(`document.getElementById('round-pill').textContent`), 'Word 1 of 2')

  // Somebody else's clue changes the view, and the half-typed one stays.
  await phone.run(`document.querySelector('.secret-form input').value = '<b>salty</b>'`)
  act(bots[0], 'write', { text: 'one' })
  await tv.until(`document.querySelectorAll('.strip-tick').length === 1`)
  assert.equal(await phone.run(`document.querySelector('.secret-form input').value`), '<b>salty</b>')
  await phone.run(`document.querySelector('.secret-form').requestSubmit()`)
  await phone.until(says('Sent! Watch the TV.'))
  act(bots[1], 'write', { text: 'three' })
  await phone.until(says('Which clue is true?'))
  await tv.until(says('<b>salty</b>')) // As text, never as a page.

  // A question box closes as "no" when the stage changes, and a button from before does nothing.
  await press('Hide')
  await phone.until(says('Hide this clue?'))
  await phone.run(`window.oldButton = document.querySelector('.secret-entry:not(:disabled)')`)
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(`document.getElementById('confirm-dialog').hidden`)
  await phone.until(says('The word was'))
  await phone.run(`oldButton.disabled = false; oldButton.click()`)
  assert.equal(room().game.state.entries.some(entry => entry.hidden), false)
  assert.deepEqual(room().game.state.votes, {})

  server.advanceTime(7_000)
  await phone.until(says('Word 2 of 2'))
  await phone.run(`document.querySelector('.secret-form input').value = 'again'; document.querySelector('.secret-form').requestSubmit()`)
  for (const bot of bots) act(bot, 'write', { text: 'word' })
  await press('Hide')
  await phone.until(says('Hide this clue?'))
  await phone.run(`document.getElementById('confirm-ok').click()`)
  await tv.until(says('Hidden'))
  await phone.run(`document.querySelector('.secret-entry:not(:disabled)').click()`)
  await phone.until(says('Vote sent!'))
  for (const bot of bots) for (let entry = 0; entry < 3; entry++) act(bot, 'vote', { entry })
  await tv.until(says('The word was'))
  server.advanceTime(3_000)
  server.advanceTime(4_000)
  await tv.until(says('Best at spotting the true clue'))
  await phone.until(says('Best at spotting the true clue'))
  await press('Play again')
  await phone.until(says('Word 1 of 2'))
})

test("a game started on the phone uses what was chosen for it, and the TV has the chosen game's files ready", { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [SAMPLES_DIR], { extraPacks: [makeWordsPack()] })
  if (!table) return
  const { server, phone, tv, press, room } = table
  await press('Change settings')
  await phone.until(says('Test Words'))
  server.hub.dispatch({ type: 'choose', game: 'sample-secret' })
  await tv.until(`document.querySelector('script[src*="sample-secret/screen.js"]') !== null`)
  server.hub.dispatch({ type: 'set-up', game: 'match', key: 'pack', value: 'test-words' })
  await press('Picture Match-Up')
  await phone.until(`document.querySelector('.setting-seg-btn.is-on')?.textContent === 'Test Words'`)
  await press('Play Picture Match-Up')
  await tv.until(says('Picture 1 of 8'))
  assert.equal(room().game.packId, 'test-words')
  assert.equal(room().settings.chosen, 'match')
})

test('a panel that breaks says so, on the phone and on the TV, and End game still works', { timeout: 90_000 }, async t => {
  const top = mkdtempSync(join(tmpdir(), 'hafa-broken-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  writeFileSync(join(top, 'rounds.mjs'), `export * from ${JSON.stringify(new URL('./rounds.mjs', import.meta.url).href)}`)
  const root = join(top, 'games')
  cpSync(SAMPLES_DIR, root, { recursive: true })
  for (const file of ['phone.js', 'screen.js']) {
    const path = join(root, 'sample-secret', file)
    const marker = file === 'phone.js' ? 'function refresh(view) {' : 'function update(view) {'
    const source = readFileSync(path, 'utf8')
    assert.ok(source.includes(marker))
    writeFileSync(path, source.replace(marker, `${marker} if (view.step === 'vote') throw new Error('oops');`))
  }
  const table = await openRoom(t, [root])
  if (!table) return
  const { server, phone, tv, bots, press, act } = table
  await press('Secret Clue')
  await press('Play Secret Clue')
  await tv.until(says('Type a clue!'))
  for (const bot of bots) act(bot, 'write', { text: 'word' })
  await phone.until(`document.querySelector('.secret-form input')`)
  await phone.run(`document.querySelector('.secret-form input').value = 'mine'; document.querySelector('.secret-form').requestSubmit()`)
  await tv.until(says('This game had a problem'))
  await phone.until(says('This game had a problem'))
  await press('Skip')
  await phone.until(says('Skip this round?'))
  await tv.run(`document.getElementById('end-game-btn').click(); document.getElementById('modal-end-btn').click()`)
  await tv.until(says('Game over'))
  await phone.until(says('Game over'))
  assert.equal(server.getRoom(), null)
})
