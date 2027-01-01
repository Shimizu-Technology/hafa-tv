// A new game's panels in real pages: the phone shell, the TV shell, and what happens when a panel breaks.

import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { MODULES_DIR, SAMPLES_DIR } from './modules.mjs'
import { openBrowser } from './test-browser.mjs'
import { makeWordsPack, mulberry32 } from './test-helpers.mjs'

const PRESS = `const press = text => {
  const found = [...document.querySelectorAll('button')].find(b => !b.disabled && b.offsetParent && (b.innerText.includes(text) || b.ariaLabel === text))
  if (!found) return false
  found.click()
  return true
}`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`

// The sample with some of its files changed, in a folder of its own.
function copySample(t, changes) {
  const top = mkdtempSync(join(tmpdir(), 'hafa-broken-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  writeFileSync(join(top, 'rounds.mjs'), `export * from ${JSON.stringify(new URL('./rounds.mjs', import.meta.url).href)}`)
  const root = join(top, 'games')
  cpSync(SAMPLES_DIR, root, { recursive: true })
  for (const [file, change] of Object.entries(changes)) {
    const path = join(root, 'sample-secret', file)
    const source = readFileSync(path, 'utf8')
    const changed = change(source)
    assert.notEqual(changed, source)
    writeFileSync(path, changed)
  }
  return root
}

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
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await phone.until(says('Play Picture Match-Up'))
  const bots = [server.addBotPlayer({ name: 'Two' }), server.addBotPlayer({ name: 'Three' })]
  await phone.until(says('Players (3)'))
  const press = async text => { await phone.until(`(() => { ${PRESS}; return press(${JSON.stringify(text)}) })()`, `a button "${text}"`) }
  // A tap on a game opens the screen before it, and Start begins it. Right after that screen came, a tap isn't for Start.
  const play = async title => {
    await press(title)
    await phone.until(`(() => {
      document.querySelector('.before-start')?.click()
      return !['lobby', 'results', 'before'].includes(document.getElementById('app').dataset.screen)
    })()`, `${title} to begin`)
  }
  const room = () => server.getRoom().getState()
  const act = (bot, action, fields) => server.botDispatch(bot, { type: 'act', stage: room().stageNumber, action, fields })
  // After a long skip ahead the server hasn't heard the phone for too long, and the game waits for it to come back.
  const phoneIsHere = async () => {
    while (!room().players[0].connected) await new Promise(resolve => setTimeout(resolve, 20))
  }
  return { server, phone, tv, bots, press, play, room, act, phoneIsHere }
}

test('Secret Clue in real pages: start, type, ask, vote, results', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [SAMPLES_DIR])
  if (!table) return
  const { server, phone, tv, bots, press, play, room, act } = table
  await play('Secret Clue')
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
  await phone.run(`window.oldHide = document.querySelector('.secret-row .chip-btn:not([hidden])')`)
  await phone.run(`window.oldButton = document.querySelector('.secret-entry:not(:disabled)')`)
  server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber })
  await phone.until(`document.getElementById('confirm-dialog').hidden`)
  await phone.until(says('The word was'))
  await phone.run(`oldButton.disabled = false; oldButton.click()`)
  assert.equal(room().game.state.entries.some(entry => entry.hidden), false)
  assert.deepEqual(room().game.state.votes, {})

  // Hide is still allowed here, so only the stage number from when the button was made can refuse it.
  await phone.run(`window.answers = []; window.realFetch = fetch
    window.fetch = async (url, more) => { const res = await realFetch(url, more); if (url === '/api/do') answers.push(res.status); return res }
    oldHide.click()`)
  await phone.until(`document.getElementById('confirm-ok').click() || answers.length > 0`)
  assert.deepEqual(await phone.run('answers'), [409])
  assert.equal(room().game.state.entries.some(entry => entry.hidden), false)
  await phone.run('window.fetch = realFetch')

  server.advanceTime(7_000)
  await phone.until(says('Word 2 of 2'))
  await phone.run(`document.querySelector('.secret-form input').value = 'again'; document.querySelector('.secret-form').requestSubmit()`)
  for (const bot of bots) act(bot, 'write', { text: 'word' })
  await press('Hide')
  await phone.until(says('Hide this clue?'))
  await phone.until(`document.getElementById('confirm-ok').click() || document.getElementById('confirm-dialog').hidden`)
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
  const { server, phone, tv, press, play, room } = table
  await press('Settings')
  await phone.until(says('Test Words'))
  server.hub.dispatch({ type: 'choose', game: 'sample-secret' })
  await tv.until(`document.querySelector('script[src*="sample-secret/screen.js"]') !== null`)
  server.hub.dispatch({ type: 'set-up', game: 'match', key: 'pack', value: 'test-words' })
  await play('Picture Match-Up')
  await tv.until(says('Picture 1 of 8'))
  assert.equal(room().game.packId, 'test-words', 'cards chosen on another screen stay')
  assert.equal(room().settings.chosen, 'match')
})

test('a phone without Wi-Fi while the panel loads gets it by itself', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [SAMPLES_DIR])
  if (!table) return
  const { phone, play } = table
  await phone.run('window.samePage = true')
  await phone.block(['*/games/*'])
  await play('Secret Clue')
  await phone.until(says('This game had a problem'))
  await phone.block([])
  await phone.until(`document.querySelector('.secret-form') && !${says('This game had a problem')}`)
  assert.equal(await phone.run('window.samePage'), true, 'without a reload')
})

test('a tap whose request or answer gets lost is sent again and counts once', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [SAMPLES_DIR])
  if (!table) return
  const { server, phone, play, room } = table
  await play('Secret Clue')
  await phone.until(`document.querySelector('.secret-form input')`)
  // The first try never leaves the phone. The second is counted, and its answer never comes back.
  await phone.run(`window.tries = []; window.realFetch = fetch
    window.fetch = async (url, more) => {
      if (url !== '/api/do') return realFetch(url, more)
      tries.push(JSON.parse(more.body).fields.text)
      if (tries.length === 1) throw new TypeError('lost')
      const res = await realFetch(url, more)
      if (tries.length === 2) throw new TypeError('lost')
      tries.push(await res.clone().json())
      return res
    }
    document.querySelector('.secret-form input').value = 'mine'; document.querySelector('.secret-form').requestSubmit()`)
  await phone.until('tries.length === 4', 'the third try')
  assert.deepEqual((await phone.run('tries')).slice(0, 3), ['mine', 'mine', 'mine'])
  assert.deepEqual((await phone.run('tries'))[3].reply, { clue: 'mine' })
  assert.deepEqual(room().game.state.clues, { p1: 'mine' })
  await phone.until(says('Sent! Watch the TV.'))
  assert.equal(server.getRoom().getState().game.stage, 'playing')
})

test('a TV without Wi-Fi while the panel loads gets it by itself, its style sheet too', { timeout: 90_000 }, async t => {
  for (const [missing, seen] of [['*/games/*', 'both files'], ['*screen.css', 'only the style sheet'], ['*screen.js', 'only the script']]) {
    const table = await openRoom(t, [SAMPLES_DIR])
    if (!table) return
    const { tv, play } = table
    await tv.run(`window.samePage = true; window.errors = []; addEventListener('error', event => errors.push(event.message))`)
    await tv.block([missing])
    await play('Secret Clue')
    await tv.until(says('This game had a problem'), seen)
    await new Promise(resolve => setTimeout(resolve, 2_500)) // It fails a second time as well.
    await tv.block([])
    await tv.until(`${says('Type a clue!')} && !${says('This game had a problem')}`, seen)
    assert.equal(await tv.run('window.samePage'), true, 'without a reload')
    assert.deepEqual(await tv.run('errors'), [], seen)
    const files = `[document.querySelectorAll('link[href*="sample-secret"]').length, document.querySelectorAll('script[src*="sample-secret"]').length]`
    assert.deepEqual(await tv.run(files), [1, 1], seen)
    assert.ok(await tv.run(`document.querySelector('link[href*="sample-secret"]').sheet.cssRules.length > 0`), seen)
  }
})

test('a panel file without its default export shows the problem card, not an empty page', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [copySample(t, { 'phone.js': source => source.replace('export default {', 'export const panel = {') })])
  if (!table) return
  await table.play('Secret Clue')
  await table.phone.until(says('This game had a problem'))
})

test('a panel that never loads reloads the phone once, not again and again', { timeout: 90_000 }, async t => {
  const root = copySample(t, { 'phone.js': source => `${source}\n)` })
  const table = await openRoom(t, [root])
  if (!table) return
  const { phone, play } = table
  await phone.run('window.samePage = true')
  await play('Secret Clue')
  await phone.until(`!window.samePage && ${says('This game had a problem')}`, 'the page to be new')
  await phone.run('window.samePage = true')
  await new Promise(resolve => setTimeout(resolve, 6_000))
  assert.equal(await phone.run('window.samePage'), true)
})

test('the pictures are on the phone before the question, and a card without its picture takes no tap', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, [])
  if (!table) return
  const { server, phone, play, room } = table
  const kept = `performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.svg'))`
  await phone.until(`fetch('/art/list.json').then(res => res.json()).then(keys => keys.every(key => ${kept}.some(entry => entry.name.endsWith('/art/' + key + '.svg'))))`, 'every picture')
  assert.equal(await phone.run(`fetch('/art/coconut.svg').then(res => res.text()).then(() => ${kept}.at(-1).transferSize)`), 0, 'from the phone itself')

  await phone.block(['*/art/*'])
  await play('Picture Match-Up')
  server.advanceTime(3_000)
  await phone.until(`document.querySelectorAll('.choice-card').length === 4`)
  const { answerIndex } = room().game.question
  const answer = () => room().game.question.responses.p1
  const before = structuredClone(answer())
  const card = `document.querySelectorAll('.choice-card')[${answerIndex}]`
  assert.equal(await phone.run(`${card}.querySelector('img').naturalWidth`), 0, 'the test needs a blank card')
  await phone.run(`${card}.click()`)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.deepEqual(answer(), before)

  // The picture comes by itself, and then the card works.
  await phone.block([])
  await phone.until(`${card}.querySelector('img').naturalWidth > 0 && !${card}.hasAttribute('aria-disabled')`, 'the picture')
  await phone.run(`${card}.click()`)
  await phone.until(`${card}.classList.contains('is-selected') || ${card}.classList.contains('is-correct')`)
  assert.equal(answer().correct, true)
})

test("a note in the results comes with the player's points, on the phone and on the TV", { timeout: 90_000 }, async t => {
  const note = 'Most likely to forget the coconut cake'
  const root = copySample(t, {
    'rules.mjs': source => source.replace("? { moment:", `? { standings: state.players.map((id, i) => ({ id, place: i + 1, note: '${note}' })), moment:`),
  })
  // With this seed a made-up player knows the word, so somebody can be right and get points.
  const table = await openRoom(t, [root], { random: mulberry32(6) })
  if (!table) return
  const { server, phone, tv, bots, play, room, act, phoneIsHere } = table
  await play('Secret Clue')
  await phone.until(`document.querySelector('.secret-form input')`)
  while (room().status === 'playing') {
    if (room().game.state.step === 'write') for (const bot of bots) act(bot, 'write', { text: 'a clue' })
    if (room().game.state.step === 'vote') for (const bot of bots) for (const entry of [0, 1, 2]) act(bot, 'vote', { entry })
    server.advanceTime(3_000)
    await phoneIsHere()
  }
  const scores = room().lastResult.standings.map(({ score }) => String(score))
  const notes = room().lastResult.standings.filter(entry => entry.note).map(entry => entry.note)
  assert.ok(notes.length > 0 && scores.some(score => score !== '0'))
  const all = selector => `[...document.querySelectorAll('${selector}')].map(node => node.textContent)`
  await tv.until(`document.querySelector('.standing-note')`)
  await phone.until(`document.querySelector('.mini-standing-note')`)
  for (const [page, start] of [[tv, '.standing'], [phone, '.mini-standing']]) {
    assert.deepEqual(await page.run(all(`${start}-score`)), scores)
    assert.deepEqual(await page.run(all(`${start}-note`)), notes)
    const names = `[...document.querySelectorAll('${start}-name')].every(node => node.offsetWidth > 20 && node.scrollWidth <= node.clientWidth)`
    assert.ok(await page.run(names), 'names still fit')
  }
})

test('a game without points shows notes instead of points and places, on the phone and on the TV', { timeout: 90_000 }, async t => {
  const root = copySample(t, {
    'game.json': source => source.replace('{', '{ "points": false,'),
    'rules.mjs': source => source.replace('? { moment:', "? { standings: ['p3', 'p1', 'p2'].map(id => ({ id, note: `Title of ${id}` })), moment:")
      .replace(' points, window: true }', ' window: true }'),
  })
  const table = await openRoom(t, [root])
  if (!table) return
  const { server, phone, tv, bots, play, room, act, phoneIsHere } = table
  await play('Secret Clue')
  await phone.until(`document.querySelector('.secret-form input')`)
  const count = selector => `document.querySelectorAll('${selector}').length`
  assert.equal(await phone.run(`document.querySelector('.play-me-score').textContent`), '')
  while (room().status === 'playing') {
    if (room().game.state.step === 'write') for (const bot of bots) act(bot, 'write', { text: 'a clue' })
    if (room().game.state.step === 'vote') for (const bot of bots) for (const entry of [0, 1, 2]) act(bot, 'vote', { entry })
    server.advanceTime(3_000)
    await phoneIsHere()
  }
  assert.equal(room().lastResult.endReason, 'completed')
  await tv.until(`document.querySelector('.standing-note')`)
  await phone.until(`document.querySelector('.mini-standing-note')`)
  const notes = ['Title of p1', 'Title of p2', 'Title of p3']
  const all = selector => `[...document.querySelectorAll('${selector}')].map(node => node.textContent)`
  assert.deepEqual(await tv.run(all('.standing-note')), notes)
  assert.deepEqual(await phone.run(all('.mini-standing-note')), notes)
  assert.deepEqual(await phone.run(all('.hero-score')), ['Title of p1'])
  assert.equal(await tv.run(count('.standing-score:not([hidden]), .standing-place:not([hidden]), .strip-score')), 0)
  assert.equal(await phone.run(count('.mini-standing-score, .hero-place, .player-bar-sub')), 0)
  for (const page of [tv, phone]) assert.doesNotMatch(await page.run('document.body.innerText'), /#\d|\bpts\b/)
})

test('a panel that breaks says so, on the phone and on the TV, and the way out still works', { timeout: 90_000 }, async t => {
  const oops = marker => source => source.replace(marker, `${marker} if (view.step === 'vote') throw new Error('oops');`)
  const root = copySample(t, {
    'phone.js': oops('function refresh(view) {'),
    'screen.js': oops('function update(view) {'),
  })
  const table = await openRoom(t, [root])
  if (!table) return
  const { server, phone, tv, bots, press, play, act } = table
  await play('Secret Clue')
  await tv.until(says('Type a clue!'))
  for (const bot of bots) act(bot, 'write', { text: 'word' })
  await phone.until(`document.querySelector('.secret-form input')`)
  await phone.run(`document.querySelector('.secret-form input').value = 'mine'; document.querySelector('.secret-form').requestSubmit()`)
  await tv.until(says('This game had a problem'))
  await phone.until(says('This game had a problem'))
  await press('Skip')
  await phone.until(says('Skip this round?'))
  await tv.run(`document.getElementById('end-game-btn').click(); document.getElementById('modal-end-btn').click()`)
  await tv.until(says('The games are over'))
  await phone.until(says('The games are over'))
  assert.equal(server.getRoom(), null)
})

for (const [who, reduce, old] of [['someone who asked for less movement', true], ['someone who did not', false], ['a browser too old to ask', true, true]]) {
  test(`less movement: ${who}, on the phone and on the TV`, { timeout: 90_000 }, async t => {
    const keep = source => source.replace(/mount(: function )?\(to, tools\) \{/, start => `${start} window.kept = tools;`)
    const table = await openRoom(t, [copySample(t, { 'phone.js': keep, 'screen.js': keep })])
    if (!table) return
    const { phone, tv, press, play } = table
    for (const page of [phone, tv]) {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] })
      if (old) await page.run('void (window.matchMedia = undefined)')
    }
    await play('Secret Clue')
    for (const page of [phone, tv]) {
      await page.until('window.kept', 'the panel')
      assert.equal(await page.run('kept.reducedMotion'), reduce && !old)
    }
  })
}

test("the TV's panel gets the address of a family photo for this step and no other, and a phone gets none", { timeout: 90_000 }, async t => {
  const photos = ['Captain Koa', 'Chef Nani', 'Auntie Tala', 'Uncle Bo'].map((name, n) => ({ id: String(n).repeat(32), kind: 'person', name, year: null }))
  const table = await openRoom(t, [MODULES_DIR], { photos })
  if (!table) return
  const { phone, tv, play, room } = table
  await tv.run(`(() => {
    const add = HafaGames.add
    HafaGames.add = (id, panel) => {
      const mount = panel.mount
      panel.mount = (root, ctx) => { window.__photo = ctx.photo; return mount.call(panel, root, ctx) }
      return add.call(HafaGames, id, panel)
    }
  })()`)
  await play('Photo Reveal')
  await tv.until(`typeof window.__photo === 'function' && performance.getEntriesByType('resource').some(({ name }) => name.includes('/photos/'))`)
  const asked = await tv.run(`performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname).filter(name => name.startsWith('/photos/'))`)
  for (const path of asked) assert.match(path, /^\/photos\/[0-9a-f]{32}$/)
  const { photoId } = room().game.state.roundData
  assert.deepEqual(await tv.run(`[0, 1, 2, 3, 4].map(step => window.__photo(${JSON.stringify(photoId)}, step))`), Array(5).fill(null), 'not by its real ID')
  assert.ok(!(await tv.run('document.documentElement.outerHTML')).includes(photoId))
  assert.ok(!(await phone.run('document.documentElement.outerHTML')).includes('/photos/'))
})
