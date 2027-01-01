// Choosing among twelve games on the phones, always with the real server: real pages in a headless Chrome,
// the two older games and the ten of test-games.mjs. Where a test holds or loses a request, it does so on the
// phone's own side, as bad Wi-Fi would.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { startFixtureServer } from './fixture-server.mjs'
import { HOW_TO_MS } from './how-to.mjs'
import { openBrowser } from './test-browser.mjs'
import { writeTestGames } from './test-games.mjs'
import { makeWordsPack, mulberry32 } from './test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const menuItem = text => `[...document.querySelectorAll('.menu-item')].find(node => node.textContent.includes(${JSON.stringify(text)}))`
const onScreen = screen => `(document.getElementById('app').dataset.screen === '${screen}')`
const tile = id => `document.querySelector('[data-game-id="${id}"]')`
const isChosen = id => `${tile(id)}.getAttribute('aria-pressed') === 'true'`
const setting = label => `[...document.querySelectorAll('.setting-seg-btn')].find(btn => btn.textContent === '${label}')`
const isOn = label => `${setting(label)}.getAttribute('aria-pressed') === 'true'`
const disclosure = text => `[...document.querySelectorAll('.disclosure-btn')].find(btn => btn.textContent.includes('${text}'))`
const START = `document.querySelector('.dock-slot .kids-hero-btn:not(.kids-hero-btn-replay)')`
const DOCK_SETTINGS = `document.querySelector('.dock-settings-btn:not(.before-back)')`
const BACK = `document.querySelector('.before-back')` // From the screen before a game to the games.
const REPLAY = `document.querySelector('.kids-hero-btn-replay')`
const ALL = ['coconut', 'match', 'splash', 'canoe', 'sumo', 'draw', 'charades', 'photo', 'fake', 'imposter', 'likely', 'year']

// What the phone sends. While `held` is a list, nothing leaves until `letGo()`; while `lost`, nothing arrives.
const WATCH = `window.sent = []; window.held = null; window.lost = false
  const real = window.fetch
  window.letGo = () => { const list = held; held = null; list.forEach(go => go()) }
  window.fetch = async (url, options) => {
    if (url !== '/api/do') return real(url, options)
    sent.push(JSON.parse(options.body))
    if (held) await new Promise(go => held.push(go))
    if (lost) throw new TypeError('no Wi-Fi')
    return real(url, options)
  }`

async function openTable(t, { width = 390, height = 844, bots = 1, ...more } = {}) {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return null
  }
  const server = await startFixtureServer({
    moduleDirs: [writeTestGames(t)], extraPacks: [makeWordsPack()], random: mulberry32(7), restartDelayMs: null, howToMs: HOW_TO_MS, ...more,
  })
  t.after(() => server.close())
  const room = () => server.getRoom().getState()
  async function join(place) {
    const page = await browser.page({ width, height, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await page.until(onScreen('avatar-pick'))
    await page.run(WATCH)
    await page.run(`document.querySelectorAll('.avatar-tile')[${place}].click()`)
    await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
    await page.until(`${onScreen('lobby')} && !${says('One moment…')}`)
    return page
  }
  const crown = await join(0)
  const guest = await join(1)
  for (let n = 0; n < bots; n++) server.addBotPlayer({ name: `Bot ${n + 1}` })
  const tap = (page, node) => page.run(`${node}.click()`)
  const sent = (page, type) => page.run(`sent.filter(body => body.type === '${type}')`)
  // A tap on a game opens the screen before it, and from there it's back to the games: then it's on the button.
  async function choose(id) {
    await crown.until(`!${tile(id)}.classList.contains('is-unavailable')`) // Somebody may just have come in.
    await tap(crown, tile(id))
    await crown.until(onScreen('before'))
    await tap(crown, BACK)
    await crown.until(`!${onScreen('before')} && ${isChosen(id)}`)
  }
  // To the screen before the game on the button. Start there, as soon as a tap isn't the second half of one on the wall.
  async function toBefore() {
    await tap(crown, START)
    await crown.until(onScreen('before'))
    await crown.run('new Promise(done => setTimeout(done, 550))')
  }
  async function start() {
    await toBefore()
    await tap(crown, START)
  }
  async function toGame() {
    await crown.until(onScreen('how-to'))
    await crown.until(`document.querySelector('.howto-ok-btn')?.click() || !${onScreen('how-to')}`)
  }
  const endGame = () => server.botDispatch({ tokenHash: room().players[1].tokenHash }, { type: 'act', stage: room().stageNumber, action: 'tap', fields: {} })
  return { browser, server, room, crown, guest, tap, sent, choose, toBefore, start, toGame, endGame }
}

test('what the phone reads from the server: the chosen game, who has the crown, and why it can wait', () => {
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(readFileSync(new URL('./public/app.js', import.meta.url), 'utf8'), sandbox)
  const { crownLine, resultsWinnerLine, safeIconSrc, whyNotText } = sandbox.module.exports
  assert.equal(crownLine({ id: 'p1', name: 'Tasi', avatar: 'avatar-01' }), 'Tasi chooses')
  assert.equal(crownLine({ id: 'p1', name: null, avatar: 'avatar-01' }), 'Lion chooses')
  assert.equal(whyNotText({ ok: false, why: 'players', min: 3 }, 1), '2 more people needed')
  assert.equal(whyNotText({ ok: false, why: 'players', min: 3 }, 2), '1 more person needed')
  assert.equal(whyNotText({ ok: false, why: 'players', min: 3 }), 'More people needed') // Another player's phone doesn't know how many are here.
  assert.equal(whyNotText({ ok: false, why: 'photos', min: 1 }), 'Needs photos')
  assert.equal(safeIconSrc('/games/canoe/icon.svg'), '/games/canoe/icon.svg')
  for (const src of ['javascript:alert(1)', 'https://example.test/a.svg', '/games/../a.svg', '//example.test/a.svg', null]) {
    assert.equal(safeIconSrc(src), '')
  }

  // On a non-winner's phone, the winner's highlight line says whose it is instead of reading as praise for 4th place.
  const standings = [
    { id: 'p1', name: null, avatar: 'avatar-03', place: 1, score: 12 },
    { id: 'p4', name: null, avatar: 'avatar-06', place: 4, score: 3 },
  ]
  const moment = { text: 'Fooled 4, found 3 real answers!', ids: ['p1'] }
  const fourth = resultsWinnerLine({ you: { id: 'p4', avatar: 'avatar-06' }, standings, moment })
  assert.equal(fourth.youWon, false)
  assert.equal(fourth.reason, 'Monkey won: Fooled 4, found 3 real answers!')
  assert.equal(fourth.winners[0].avatar, 'avatar-03')
  const first = resultsWinnerLine({ you: { id: 'p1', avatar: 'avatar-03' }, standings, moment })
  assert.equal(first.youWon, true)
  assert.equal(first.title, 'You won!')
  assert.equal(first.reason, 'Fooled 4, found 3 real answers!')

  // A team won, and nobody "tied". Someone who isn't in it reads which team that was.
  const team = { title: 'Coral team wins!', text: '3 to 2!', ids: ['p1', 'p2'] }
  const teams = ['p1', 'p2', 'p3', 'p4'].map((id, i) => ({ id, name: null, avatar: `avatar-0${i + 1}`, place: i < 2 ? 1 : 3, score: i < 2 ? 3 : 2 }))
  const see = id => { const { title, reason, youWon } = resultsWinnerLine({ you: { id }, standings: teams, moment: team }); return [title, reason, youWon] }
  assert.deepEqual(see('p2'), ['Coral team wins!', '3 to 2!', true])
  assert.deepEqual(see('p3'), ['Coral team wins!', 'Coral team wins! 3 to 2!', false])

  // Alone against the computer there's nobody to name.
  const alone = resultsWinnerLine({
    you: { id: 'p1' },
    standings: [{ id: 'p1', name: null, avatar: 'avatar-01', place: null, score: 1 }],
    moment: { text: 'The computer won 2 to 1.', ids: ['p1'] },
  })
  assert.deepEqual([alone.title, alone.reason], ['The computer won 2 to 1.', ''])

  // Somebody came in during the last round: nothing on their phone says that they beat or lost to it.
  const late = (you, place, moment, againstComputer) => {
    const { title, reason, youWon } = resultsWinnerLine({ againstComputer, you: { id: you }, moment: { ...moment, ids: ['p1'] }, standings: [
      { id: 'p1', name: 'Lion', avatar: 'avatar-01', place, score: 5 }, { id: 'p2', name: 'Bear', avatar: 'avatar-02', place: null, score: 0 },
    ] })
    return [title, reason, youWon]
  }
  assert.deepEqual(late('p2', null, { title: 'The computer won!', text: '1 to 0.' }), ['The computer won!', 'The computer won! 1 to 0.', false])
  const against = { text: 'You beat the computer 1 to 0.' }
  assert.deepEqual(late('p2', 1, against, true), ['Lion beat the computer 1 to 0.', '', false])
  assert.deepEqual(late('p1', 1, against, true), ['You beat the computer 1 to 0.', '', true])

  // A game without points can have a title too.
  const noPoints = moment => resultsWinnerLine({ you: { id: 'p2' }, moment, standings: [{ id: 'p1', name: 'Lion', avatar: 'avatar-01', place: null, score: null }] })
  assert.deepEqual([noPoints({ title: 'All home!', text: 'In 3 minutes', ids: ['p1'] })].map(({ title, reason }) => [title, reason]), [['All home!', 'In 3 minutes']])
  assert.deepEqual([noPoints({ text: 'In 3 minutes', ids: ['p1'] })].map(({ title, reason }) => [title, reason]), [['Results', 'Lion: In 3 minutes']])

  // "tied" only when all named players really are in first place.
  const mixed = resultsWinnerLine({
    you: { id: 'p4', avatar: 'avatar-06' },
    standings: [
      { id: 'p1', name: 'Lion', avatar: 'avatar-01', place: 1, score: 12 },
      { id: 'p2', name: 'Bear', avatar: 'avatar-02', place: 2, score: 8 },
      { id: 'p4', name: 'Frog', avatar: 'avatar-06', place: 3, score: 3 },
    ],
    moment: { text: 'Fastest answers!', ids: ['p1', 'p2', 'p4'] },
  })
  assert.doesNotMatch(`${mixed.title} ${mixed.reason}`, /\btied\b/i)
  assert.equal(mixed.title, 'Lion, Bear +1: Fastest answers!')
  assert.equal(mixed.reason, '')
})

test('the crown phone chooses a game and its settings, and every phone shows what the server says', { timeout: 90_000 }, async t => {
  const table = await openTable(t)
  if (!table) return
  const { server, room, crown, guest, tap, sent } = table
  assert.deepEqual(await crown.run(`[...document.querySelectorAll('.phone-wall-tile')].map(btn => btn.dataset.gameId)`), ALL)
  assert.deepEqual(await crown.run(`[...document.querySelectorAll('.phone-wall-group-label')].map(node => node.textContent)`),
    ['Phones: no camera'])
  await guest.until(says('Lion chooses'))
  assert.equal(await guest.run(`document.querySelectorAll('.phone-wall-tile').length`), 0)
  server.hub.dispatch({ type: 'set-name', tokenHash: room().players[0].tokenHash, name: 'Tasi' })
  await guest.until(says('Tasi chooses'))

  // Tapped, but the server hasn't said yes: nothing claims to be chosen.
  await crown.run('held = []')
  await tap(crown, tile('splash'))
  await tap(crown, START) // It still says Picture Match-Up, and is about to change.
  assert.deepEqual(await crown.run(`[${isChosen('splash')}, ${isChosen('match')}, ${START}.textContent]`), [false, true, 'Play Picture Match-Up'])
  assert.equal(room().settings.chosen, 'match')
  await crown.run('letGo()')
  await crown.until(onScreen('before'))
  await guest.until(`${onScreen('before')} && ${says('Color Splash')} && ${says('Tasi chooses')}`)
  await tap(crown, BACK)
  await crown.until(isChosen('splash'))
  assert.deepEqual([room().settings.chosen, room().status, await crown.run(`${START}.textContent`)], ['splash', 'lobby', 'Play Color Splash'])
  assert.deepEqual(await sent(crown, 'start-game'), [])
  await guest.until(`document.querySelector('.guest-chosen-title').textContent === 'Color Splash'`)
  await guest.until(`document.querySelector('.guest-chosen-img').src.endsWith('/games/splash/icon.svg')`)

  // Its settings, the same way.
  await tap(crown, DOCK_SETTINGS)
  assert.equal(await crown.run(`document.querySelectorAll('.setting-row-card').length`), 3)
  await crown.run('held = []')
  await tap(crown, setting('5 rounds'))
  assert.deepEqual(await crown.run(`[${isOn('5 rounds')}, ${isOn('3 rounds')}]`), [false, true])
  await crown.run('letGo()')
  await crown.until(isOn('5 rounds'))
  assert.equal(room().settings.options.splash.rounds, 'five')

  // Without Wi-Fi it says so, and shows what is still true.
  await crown.run('lost = true')
  await tap(crown, setting('1 round'))
  await crown.until(says('Could not change setting. Try again.'))
  await tap(crown, tile('canoe'))
  await crown.until(says('Could not open that game. Try again.'))
  await tap(crown, disclosure('Players'))
  const second = `document.querySelectorAll('.manage-row')[1]`
  const little = `!${second}.querySelector('.little-star').hidden`
  const setLittle = async () => {
    await tap(crown, second)
    await tap(crown, menuItem('Little player'))
  }
  await setLittle()
  await crown.until(says('Could not update Little player.'))
  await crown.run('lost = false')
  await tap(crown, DOCK_SETTINGS)
  assert.deepEqual(await crown.run(`[${isOn('5 rounds')}, ${isChosen('canoe')}, ${isChosen('splash')}, ${little}]`), [true, false, true, false])
  await setLittle()
  await crown.until(little)
  assert.equal(room().players[1].little, true)

  // Chosen on the TV or the control page: it changes in place, under a finger and with its focus.
  await crown.run(`window.kept = ${tile('canoe')}; kept.focus()`)
  server.hub.dispatch({ type: 'choose', game: 'fake' })
  await crown.until(isChosen('fake'))
  server.hub.dispatch({ type: 'leave', tokenHash: room().players.at(-1).tokenHash })
  await crown.until(`${isChosen('fake')} && ${says('1 more person needed')}`)
  assert.equal(await crown.run(`kept === ${tile('canoe')} && kept === document.activeElement`), true)
  assert.match(await crown.run(`${tile('photo')}.textContent`), /Needs photos/)
  await guest.until(`${says('Fake Answer')} && ${says('More people needed')}`)
  // One that misses photos only says so. Nothing is sent, and the chosen one stays.
  await crown.run('sent.length = 0')
  await tap(crown, tile('photo'))
  await crown.until(says('Games only use the photos you choose for them.'))
  assert.deepEqual([(await sent(crown, 'open-game')).length, await crown.run(isChosen('fake'))], [0, true])
  await crown.run(`[...document.querySelectorAll('.menu-card button')].find(node => node.textContent === 'OK').click()`)
  await crown.until(`!document.querySelector('.menu-card')`)
  // Where only somebody is missing, the screen before the game says so, and can't start it.
  await tap(crown, tile('imposter'))
  await crown.until(`${onScreen('before')} && ${says('1 more person needed. They point their camera at the TV.')}`)
  assert.equal(await crown.run(`${START}.disabled`), true)
  await tap(crown, BACK)
  await crown.until(isChosen('imposter'))

  // Two quick taps: the second one leaves after the first was answered, so it is the one that counts.
  await crown.run('sent.length = 0; held = []')
  await tap(crown, tile('sumo'))
  await tap(crown, tile('coconut'))
  assert.deepEqual((await sent(crown, 'open-game')).map(body => body.game), ['sumo'])
  await crown.run('letGo()')
  await crown.until(`document.querySelector('.before-title')?.textContent === 'Coconut Catch'`)
  assert.deepEqual((await sent(crown, 'open-game')).map(body => body.game), ['sumo', 'coconut'])
  assert.equal(room().settings.chosen, 'coconut')
  await tap(crown, BACK)
  await crown.until(isChosen('coconut'))

  // The crown goes to the next player, and the choosing with it.
  server.hub.dispatch({ type: 'leave', tokenHash: room().players[0].tokenHash })
  await guest.until(`document.querySelectorAll('.phone-wall-tile').length === 12`)
})

test('Start takes the settings from any screen with it, also one tapped just before', { timeout: 90_000 }, async t => {
  const table = await openTable(t)
  if (!table) return
  const { server, room, crown, guest, tap, sent, toBefore } = table
  // Cards chosen on the TV.
  server.hub.dispatch({ type: 'set-up', game: 'match', key: 'pack', value: 'test-words' })
  await toBefore()
  await crown.until(isOn('Test Words'))
  // A setting tapped just before Start gets there first.
  await crown.run('held = []')
  await tap(crown, setting('5'))
  await tap(crown, START)
  assert.deepEqual(await sent(crown, 'start-game'), [])
  await crown.run('letGo()')
  await crown.until(onScreen('match-get-ready')) // That screen said it all.
  assert.deepEqual((await sent(crown, 'start-game')).map(({ connection, ...body }) => body), [{ type: 'start-game', game: 'match', stage: 1 }])
  assert.deepEqual([room().game.packId, room().game.totalQuestions, room().settings.options.match.pack], ['test-words', 5, 'test-words'])
})

test('started from Hafa TV’s own page, every phone shows how it goes', { timeout: 90_000 }, async t => {
  const table = await openTable(t)
  if (!table) return
  const { server, room, crown, guest, toGame } = table
  assert.ok(server.hub.dispatch({ type: 'operator-start', game: 'match', stage: room().stageNumber }).ok)
  await crown.until(onScreen('how-to'))
  await guest.until(onScreen('how-to'))
  for (const page of [crown, guest]) assert.ok(await page.run(`${says('Match the picture on the TV!')} && document.querySelector('.howto-svg') !== null`))
  assert.deepEqual([await crown.run(`document.querySelector('.howto-ok-btn').hidden`), await guest.run(`document.querySelector('.howto-ok-btn').hidden`)], [false, true])
  // The TV says that it starts by itself, and so do the phones.
  const status = page => page.run(`document.querySelector('.howto-phone-status').textContent`)
  assert.deepEqual([await status(crown), await status(guest)], ['Starts by itself. Ready now? Tap the button.', 'Starts by itself. Watch the TV.'])
  await toGame()
  await crown.until(onScreen('match-get-ready'))
})

test('a double tap keeps the how-to, the results have one big button at a time, and a late tap counts for nothing', { timeout: 90_000 }, async t => {
  const table = await openTable(t)
  if (!table) return
  const { server, room, crown, guest, tap, sent, choose, toGame, endGame } = table
  // Four taps in a row on a game: none of them lands on Start, which stands where the last one may be.
  await tap(crown, tile('splash'))
  await crown.until(onScreen('before'))
  await crown.run(`${START}.click(); ${START}.click()`)
  assert.deepEqual([(await sent(crown, 'start-game')).length, room().status], [0, 'lobby'])
  await crown.run('new Promise(done => setTimeout(done, 550))')
  await crown.run(`${START}.click(); ${START}.click()`)
  await crown.until(onScreen('panel'))
  assert.equal((await sent(crown, 'start-game')).length, 1)
  // The same on the how-to, of a game that was started from Hafa TV's own page.
  endGame()
  await crown.until(onScreen('results'))
  assert.ok(server.hub.dispatch({ type: 'operator-play', game: 'canoe', stage: room().stageNumber }).ok)
  await crown.until(onScreen('how-to'))
  await crown.run(`document.querySelector('.howto-ok-btn').click(); document.querySelector('.howto-ok-btn').click()`)
  assert.deepEqual([(await sent(crown, 'continue')).length, room().game.stage], [0, 'how-to'])
  await toGame()
  await crown.until(onScreen('panel'))
  assert.equal((await sent(crown, 'continue')).length, 1)
  endGame()
  await crown.until(onScreen('results'))
  await crown.until(`!${REPLAY}.disabled`)
  await tap(crown, `document.querySelector('.results-another-btn')`)
  await tap(crown, tile('splash'))
  await crown.until(onScreen('before'))
  await crown.run('new Promise(done => setTimeout(done, 550))')
  await tap(crown, START)
  await crown.until(onScreen('panel'))

  // The results: one big button at a time, and Play again ignores immediate taps for 1.5 s so results can't vanish.
  endGame()
  await crown.until(onScreen('results'))
  await guest.until(`${says('Next game: Color Splash')} && ${says('Lion chooses')}`)
  // Each phone shows its own player colour (slot 0 vs slot 1) on the header ring and results card!
  assert.equal(await crown.run(`document.querySelector('.player-bar').getAttribute('data-color-slot')`), '0')
  assert.equal(await guest.run(`document.querySelector('.player-bar').getAttribute('data-color-slot')`), '1')
  assert.notEqual(
    await crown.run(`getComputedStyle(document.querySelector('.hero-animal-wrap')).borderColor`),
    await guest.run(`getComputedStyle(document.querySelector('.hero-animal-wrap')).borderColor`),
    'crown and guest results avatar rings must show their own distinct player colours',
  )
  const big = `[...document.querySelectorAll('.kids-hero-btn')].filter(btn => btn.offsetParent).map(btn => btn.textContent)`
  assert.deepEqual(await crown.run(big), ['Play again'])
  assert.equal(await crown.run(`${REPLAY}.disabled`), true, 'Play again settles for 1.5 s after results appear')
  await tap(crown, REPLAY)
  assert.equal(room().status, 'results', 'immediate tap on Play again keeps results on screen')
  await crown.until(`!${REPLAY}.disabled`, 'Play again enables after 1.5 s guard')
  await tap(crown, REPLAY)
  await crown.until(onScreen('panel')) // No how-to for the same game.
  endGame()
  await crown.until(onScreen('results'))
  await tap(crown, `document.querySelector('.results-another-btn')`)
  assert.deepEqual(await crown.run(big), ['Play Color Splash'])
  await choose('draw')
  await guest.until(says('Next game: Draw and Guess'))
  // It was started on the TV while this tap was on its way: the tap counts for nothing.
  await crown.run('held = []')
  await tap(crown, tile('canoe'))
  server.hub.dispatch({ type: 'operator-start', game: 'draw', stage: room().stageNumber })
  await crown.until(onScreen('how-to'))
  await crown.run('letGo()')
  await crown.until(says('One draws. The rest tap the answer!'))
  assert.deepEqual([room().settings.chosen, room().game.kind], ['draw', 'draw'])
})

test('the how-to waits for a phone that is locked, and goes on by itself', { timeout: 90_000 }, async t => {
  const table = await openTable(t, { bots: 0 })
  if (!table) return
  const { server, room, crown, tap } = table
  const [, { tokenHash, connectionId }] = room().players
  assert.ok(server.hub.dispatch({ type: 'operator-play', game: 'sumo', stage: room().stageNumber }).ok)
  await crown.until(onScreen('how-to'))
  await crown.run('new Promise(done => setTimeout(done, 500))') // Past the time of a double tap.
  server.hub.dispatch({ type: 'disconnect', tokenHash, connectionId })
  await tap(crown, `document.querySelector('.howto-ok-btn')`)
  await crown.until(says('Waiting for everyone to come back.'))
  await crown.until(`!document.querySelector('.howto-ok-btn').disabled`)
  assert.equal(room().game.stage, 'how-to')
  server.hub.dispatch({ type: 'connect', tokenHash, connectionId })
  await crown.until(onScreen('panel'))
})

test('a phone that comes back says “One moment…” until the server has spoken, and keeps no tap', { timeout: 90_000 }, async t => {
  for (const onResults of [false, true]) {
    const table = await openTable(t)
    if (!table) return
    const { crown, tap, sent, choose, toBefore, start, endGame, room } = table
    const button = onResults ? REPLAY : START
    await choose('canoe')
    if (onResults) {
      await start()
      await crown.until(onScreen('panel'))
      endGame()
      await crown.until(`${onScreen('results')} && !${REPLAY}.disabled`)
    }
    const before = (await crown.run('sent')).length
    const status = room().status
    const usual = await crown.run(`${button}.textContent`)
    // Its line to the TV is gone while it still shows the page, as after a while in a pocket.
    await crown.block(['*/api/stream'])
    assert.deepEqual(await crown.run(`document.dispatchEvent(new Event('visibilitychange')); [${button}.textContent, ${button}.disabled]`),
      ['One moment…', true], 'at once')
    await tap(crown, button)
    if (!onResults) {
      await tap(crown, tile('splash'))
      assert.equal(await crown.run(`document.querySelector('.start-status').textContent`), 'One moment…')
    }
    await crown.run('new Promise(done => setTimeout(done, 400))')
    await crown.block([])
    await crown.until(`${button}.textContent === ${JSON.stringify(usual)} && !${button}.disabled`)
    await crown.run('new Promise(done => setTimeout(done, 400))')
    assert.deepEqual([(await crown.run('sent')).length, room().status], [before, status], 'nothing was kept')
    assert.deepEqual(await crown.run(`[${says('One moment…')}, ${says('Could not')}]`), [false, false])
    await tap(crown, button)
    await crown.until(onScreen(onResults ? 'panel' : 'before'))
    assert.equal((await sent(crown, 'start-game')).length, onResults ? 2 : 0)
    if (onResults) continue
    await tap(crown, BACK)
    await crown.until(onScreen('lobby'))
    await toBefore()
    await crown.block(['*/api/stream'])
    assert.deepEqual(await crown.run(`document.dispatchEvent(new Event('visibilitychange')); [${START}.textContent, ${START}.disabled]`), ['One moment…', true], 'before a game too')
  }
})

test('a tap still in the queue is forgotten when the phone is locked or its room closes, also in the next room', { timeout: 90_000 }, async t => {
  for (const how of ['locked', 'back', 'another room']) {
    const table = await openTable(t)
    if (!table) return
    const { server, room, crown, tap, sent, toBefore } = table
    await toBefore()
    await crown.until(`Boolean(${setting('5')})`)
    await crown.run('held = []')
    await tap(crown, setting('5'))
    await tap(crown, START) // Waits for the setting's answer.
    assert.equal(await crown.run(`${START}.textContent`), 'Starting…')
    if (how === 'another room') {
      server.closeRoom()
      await crown.until(onScreen('closed'))
      server.restartRoom()
      await crown.run(`location.hash = '#${server.getCode()}'`)
      await crown.until(onScreen('avatar-pick'))
      await crown.run(`document.querySelector('.btn-primary').click()`) // Play as Lion
      await crown.until(onScreen('lobby'))
      for (const name of ['Bot 1', 'Bot 2']) server.addBotPlayer({ name })
      await crown.until(`!${START}.disabled`)
      assert.equal(room().stageNumber, 1, 'the same number as in the room before')
    } else {
      await crown.run(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.locked })
        window.locked = true; document.dispatchEvent(new Event('visibilitychange'))`)
      if (how === 'back') {
        await crown.run(`window.locked = false; document.dispatchEvent(new Event('visibilitychange'))`)
        await crown.until(`!${says('One moment…')}`)
      }
    }
    await crown.run('letGo()')
    await crown.until(`!${START}.disabled && /^(Play |Start$)/.test(${START}.textContent)`)
    await crown.run('new Promise(done => setTimeout(done, 300))')
    assert.deepEqual([await sent(crown, 'start-game'), room().status], [[], 'lobby'], how)
  }
})

test('Start stays in view with twelve games on every size, nothing sticks out, and large text is large everywhere', { timeout: 90_000 }, async t => {
  const table = await openTable(t, { bots: 6, width: 320, height: 568 })
  if (!table) return
  const { server, room, crown, guest, tap, choose, toBefore, endGame } = table
  for (const { tokenHash } of room().players) server.hub.dispatch({ type: 'set-name', tokenHash, name: 'WWWWWWWWWWWW' })
  await choose('likely') // The longest title.
  const inView = async (button, label) => {
    // At the top, half way and at the last game, before the page's own end.
    for (const node of ['.player-bar', '[data-game-id="draw"]', '[data-game-id="year"]']) {
      const box = await crown.run(`(() => {
        document.querySelector('${node}')?.scrollIntoView({ block: 'center' })
        const { top, bottom, left, right } = ${button}.getBoundingClientRect()
        return [top >= 0, bottom <= innerHeight, left >= 0, right <= innerWidth, document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest('button') === ${button}]
      })()`)
      assert.deepEqual(box, [true, true, true, true, true], `${label}, at ${node}`)
    }
  }
  // Compared with the size that was set: a page that is too wide makes innerWidth grow with it.
  const fits = async (page, width, label) =>
    assert.deepEqual(await page.run(`[document.documentElement.scrollWidth, innerWidth]`), [width, width], label)
  const sizes = [[320, 568], [390, 844], [667, 375], [768, 1024], [1024, 768], [320, 568, '200%']]
  async function everySize(page, label, check = () => {}) {
    for (const [width, height, text = ''] of sizes) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await page.run(`document.documentElement.style.fontSize = '${text}'`)
      const name = `${label}, ${width}x${height} ${text}`
      await fits(page, width, name)
      await check(name)
    }
    // Every text on it grows by half or more. At its smallest it would be the same.
    const small = await page.run(`(() => {
      const html = document.documentElement
      const texts = [...document.querySelectorAll('#app *')].filter(node => node.offsetParent && [...node.childNodes].some(child => child.nodeType === 3 && child.data.trim()))
      const read = () => texts.map(node => parseFloat(getComputedStyle(node).fontSize))
      const large = read()
      html.style.fontSize = ''
      const normal = read()
      return texts.filter((node, i) => large[i] < normal[i] * 1.5).map(node => node.textContent)
    })()`)
    assert.deepEqual(small, [], label)
    const [[width, height]] = sizes
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
  }
  await everySize(crown, 'lobby', name => inView(START, name))
  // Hidden when the chosen game (Who's Most Likely To) has no settings.
  assert.equal(await crown.run(`${DOCK_SETTINGS}.hidden`), true, 'dock settings button hidden when game has no options')
  // Visible beside Start when the chosen game has settings: >= 44px, never covers Start, works at 320px and 200% text, and opens settings!
  await choose('splash')
  assert.equal(await crown.run(`${DOCK_SETTINGS}.hidden`), false, 'dock settings button shown when game has options')
  await everySize(crown, 'lobby, with settings button', async name => {
    await inView(START, name)
    await inView(DOCK_SETTINGS, name)
    const geom = await crown.run(`(() => {
      const s = ${START}.getBoundingClientRect()
      const b = ${DOCK_SETTINGS}.getBoundingClientRect()
      return { w: b.width, h: b.height, overlaps: !(b.left >= s.right - 0.5 || b.right <= s.left + 0.5) }
    })()`)
    assert.ok(geom.w >= 44 && geom.h >= 44, `${name}: settings button ${geom.w}x${geom.h} < 44px`)
    assert.equal(geom.overlaps, false, `${name}: settings button must never cover Start`)
  })
  await crown.run('scrollTo(0, 0)')
  await tap(crown, DOCK_SETTINGS)
  await crown.until(`document.querySelectorAll('.menu-card .setting-row-card').length === 3`)
  await everySize(crown, 'settings')
  await tap(crown, `[...document.querySelectorAll('.menu-card button')].at(-1)`)
  await crown.until(`!document.querySelector('.menu-card')`)
  await choose('likely')
  await everySize(guest, "the others' lobby")
  await choose('splash')
  await toBefore()
  await everySize(crown, 'before a game', name => inView(START, name))
  await guest.until(onScreen('before'))
  await everySize(guest, 'before a game, for the others')
  // A refused start tells why, and nothing moves under the finger.
  const place = `JSON.stringify(${START}.getBoundingClientRect())`
  const before = await crown.run(place)
  await crown.run('lost = true')
  await tap(crown, START)
  await crown.until(says('Could not start right now. Try again.'))
  assert.equal(await crown.run(place), before)
  await crown.run('lost = false')
  await tap(crown, BACK)
  await crown.until(onScreen('lobby'))
  await tap(crown, disclosure('Players'))
  await everySize(crown, 'lobby, players open')

  // The next screen begins at its top, also from the end of a long one.
  await choose('splash')
  await crown.run(`document.documentElement.style.fontSize = '200%'; scrollTo(0, 1e6)`)
  await tap(crown, START)
  await crown.until(onScreen('before'))
  assert.deepEqual(await crown.run('[scrollY, document.documentElement.scrollHeight > innerHeight]'), [0, true])
  await crown.run('scrollTo(0, 1e6)')
  assert.ok(server.hub.dispatch({ type: 'operator-play', game: 'canoe', stage: room().stageNumber }).ok)
  await crown.until(onScreen('how-to'))
  assert.deepEqual(await crown.run('[scrollY, document.documentElement.scrollHeight > innerHeight]'), [0, true])
  await everySize(crown, 'how-to', name => inView(`document.querySelector('.howto-ok-btn')`, name))
  await crown.until(`document.querySelector('.howto-ok-btn')?.click() || !${onScreen('how-to')}`)
  await crown.until(onScreen('panel'))
  endGame()
  await crown.until(onScreen('results'))
  await everySize(crown, 'results', name => inView(REPLAY, name))
  await everySize(guest, "the others' results")
  // "Another game" shows the wall, wherever the page was.
  await crown.run('scrollTo(0, 0)')
  await tap(crown, `document.querySelector('.results-another-btn')`)
  const top = await crown.run(`document.querySelector('.phone-wall-groups').getBoundingClientRect().top`)
  assert.ok(Math.abs(top) < 20, `the wall begins at ${top}`)
  await everySize(crown, 'results, choosing', name => inView(START, name))
})

test('a light-mode phone stays dark on every page, keeps >= 4.5 contrast on join, lobby, results and removed, and no input falls back to light', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }
  const server = await startFixtureServer({
    moduleDirs: [writeTestGames(t)], extraPacks: [makeWordsPack()], random: mulberry32(11), restartDelayMs: null, howToMs: HOW_TO_MS,
  })
  t.after(() => server.close())

  const openLightPhone = async url => {
    const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
    await page.send('Page.navigate', { url })
    await page.until(`document.getElementById('app') && document.getElementById('app').dataset.screen !== 'loading'`)
    return page
  }

  // Computes WCAG 2.1 contrast for every visible text node & input on screen, checking the lowest-contrast gradient stop.
  const auditDarkAndContrast = async (page, label, { checkText = true } = {}) => {
    const report = await page.run(`(() => {
      const parseRgba = str => {
        const m = String(str || '').match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/i)
        if (!m) return null
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
      }
      const parseAllRgba = str => {
        const list = []
        const re = /rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/gi
        let m
        while ((m = re.exec(String(str || '')))) {
          list.push([Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])])
        }
        return list
      }
      const blend = (top, bottom) => {
        const a = top[3]
        return [
          top[0] * a + bottom[0] * (1 - a),
          top[1] * a + bottom[1] * (1 - a),
          top[2] * a + bottom[2] * (1 - a),
          1,
        ]
      }
      const lum = ([r, g, b]) => {
        const f = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
      }
      const ratio = (c1, c2) => {
        const l1 = lum(c1), l2 = lum(c2)
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      }
      const bgCandidates = el => {
        const chain = []
        for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) chain.unshift(cur)
        let bgs = [[8, 19, 28, 1]]
        for (const node of chain) {
          const cs = getComputedStyle(node)
          const op = Number(cs.opacity)
          const bg = parseRgba(cs.backgroundColor)
          const grad = cs.backgroundImage && cs.backgroundImage !== 'none' ? parseAllRgba(cs.backgroundImage) : []
          if (bg && bg[3] > 0) {
            const layer = [bg[0], bg[1], bg[2], bg[3] * op]
            bgs = bgs.map(base => blend(layer, base))
          }
          if (grad.length > 0) {
            const next = []
            for (const base of bgs) {
              for (const stop of grad) next.push(blend([stop[0], stop[1], stop[2], stop[3] * op], base))
            }
            // Keep lightest and darkest candidates to bound worst-case contrast without blowing up
            next.sort((a, b) => lum(a) - lum(b))
            bgs = next.length <= 2 ? next : [next[0], next[next.length - 1]]
          }
        }
        return bgs
      }
      const effOpacity = el => {
        let op = 1
        for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) op *= Number(getComputedStyle(cur).opacity)
        return op
      }

      const appBg = parseRgba(getComputedStyle(document.body).backgroundColor)
      const appGrad = parseAllRgba(getComputedStyle(document.getElementById('app')).backgroundImage)
      const darkSurface = lum(appBg) < 0.08 && appGrad.every(c => lum(c) < 0.08)
      const lightInputs = [...document.querySelectorAll('input, textarea, select')].filter(el => el.offsetParent).map(el => {
        const bgs = bgCandidates(el)
        return { tag: el.tagName, cls: el.className, maxLum: Math.max(...bgs.map(lum)) }
      }).filter(x => x.maxLum >= 0.08)

      const lowContrast = []
      if (${checkText}) {
        const seen = new Set()
        const walk = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT)
        let n
        while ((n = walk.nextNode())) {
          if (!n.nodeValue || !n.nodeValue.trim()) continue
          const el = n.parentElement
          if (!el || seen.has(el) || !el.offsetParent || el.closest('[hidden]') || el.closest('.sr-only')) continue
          seen.add(el)
          const cs = getComputedStyle(el)
          if (cs.visibility === 'hidden') continue
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) continue
          const fgRaw = parseRgba(cs.color)
          if (!fgRaw) continue
          const op = effOpacity(el)
          const bgs = bgCandidates(el)
          let minRatio = Infinity
          for (const bg of bgs) {
            const fg = blend([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op], bg)
            minRatio = Math.min(minRatio, ratio(fg, bg))
          }
          if (minRatio < 4.5) {
            lowContrast.push({ text: n.nodeValue.trim().slice(0, 32), cls: el.className, ratio: Number(minRatio.toFixed(2)), color: cs.color })
          }
        }
        for (const el of document.querySelectorAll('input, textarea, select')) {
          if (!el.offsetParent) continue
          const cs = getComputedStyle(el)
          const fgRaw = parseRgba(cs.color)
          if (!fgRaw) continue
          const bgs = bgCandidates(el)
          const minRatio = Math.min(...bgs.map(bg => ratio(blend(fgRaw, bg), bg)))
          if (minRatio < 4.5) lowContrast.push({ text: el.value || el.placeholder || el.className, cls: el.className, ratio: Number(minRatio.toFixed(2)), color: cs.color })
        }
      }
      const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')].map(m => ({ media: m.getAttribute('media'), content: m.getAttribute('content') }))
      const csMeta = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')
      return {
        darkSurface,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        csMeta,
        themeMetas,
        lightInputs,
        lowContrast,
      }
    })()`)
    assert.equal(report.csMeta, 'dark', `${label}: color-scheme meta must be dark`)
    assert.deepEqual(report.themeMetas, [{ media: null, content: '#08131c' }], `${label}: single dark theme-color meta`)
    assert.equal(report.colorScheme, 'dark', `${label}: computed color-scheme must be dark`)
    assert.equal(report.darkSurface, true, `${label}: background must stay dark in light mode`)
    assert.deepEqual(report.lightInputs, [], `${label}: inputs must stay dark in light mode`)
    assert.deepEqual(report.lowContrast, [], `${label}: all visible text must keep >= 4.5 contrast`)
  }

  // 1. Code-entry join screen in light mode (with code input focused)
  const crown = await openLightPhone(`${server.guestUrl}/`)
  await crown.until(onScreen('code-entry'))
  await crown.run(`(() => { const i = document.querySelector('.code-input'); i.focus(); i.value = ${JSON.stringify(server.getCode())} })()`)
  await auditDarkAndContrast(crown, 'join (code-entry)')

  // 2. Avatar-pick join screen in light mode
  await crown.send('Page.navigate', { url: `${server.guestUrl}/#${server.getCode()}` })
  await crown.until(onScreen('avatar-pick'))
  await auditDarkAndContrast(crown, 'join (avatar-pick)')
  await crown.run(`document.querySelectorAll('.avatar-tile')[0].click()`)
  await crown.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await crown.until(`${onScreen('lobby')} && !${says('One moment…')}`)

  // Join a second light-mode phone (guest) + 1 bot so all games/results can run
  const guest = await openLightPhone(`${server.guestUrl}/#${server.getCode()}`)
  await guest.until(onScreen('avatar-pick'))
  await guest.run(`document.querySelectorAll('.avatar-tile')[1].click()`)
  await guest.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await guest.until(onScreen('lobby'))
  server.addBotPlayer({ name: 'Bot 1' })

  // 3. Crown lobby (with settings & name editor open) and guest lobby
  await crown.run(`${tile('splash')}.click()`)
  await crown.until(onScreen('before'))
  await auditDarkAndContrast(crown, 'before a game (crown)')
  await guest.until(onScreen('before'))
  await auditDarkAndContrast(guest, 'before a game (guest)')
  await crown.run(`${BACK}.click()`)
  await crown.until(isChosen('splash'))
  await crown.run(`${DOCK_SETTINGS}.click()`)
  await crown.until(`document.querySelector('.menu-card .setting-row-card')`)
  await auditDarkAndContrast(crown, 'settings')
  await crown.run(`[...document.querySelectorAll('.menu-card button')].at(-1).click()`)
  await crown.run(`document.getElementById('more-btn').click()`)
  await auditDarkAndContrast(crown, 'the way out')
  await crown.run(`[...document.querySelectorAll('.menu-card button')].at(-1).click()`)
  await crown.run(`${disclosure('Your name and animal')}.click()`)
  await crown.until(`document.querySelector('.name-input')?.offsetParent`)
  await auditDarkAndContrast(crown, 'lobby (crown)')
  await auditDarkAndContrast(guest, 'lobby (guest)')

  // 4. How-to and in-game panel stay dark
  assert.ok(server.hub.dispatch({ type: 'operator-play', game: 'splash', stage: server.getRoom().getState().stageNumber }).ok)
  await crown.until(onScreen('how-to'))
  await auditDarkAndContrast(crown, 'how-to')
  await crown.until(`document.querySelector('.howto-ok-btn')?.click() || !${onScreen('how-to')}`)
  await crown.until(onScreen('panel'))
  await auditDarkAndContrast(crown, 'playing (panel)', { checkText: false })

  // 5. Results (crown and guest)
  const room = () => server.getRoom().getState()
  server.botDispatch({ tokenHash: room().players[1].tokenHash }, { type: 'act', stage: room().stageNumber, action: 'tap', fields: {} })
  await crown.until(onScreen('results'))
  await guest.until(onScreen('results'))
  await auditDarkAndContrast(crown, 'results (crown)')
  await auditDarkAndContrast(guest, 'results (guest)')

  // 6. "You're out of this game." (removed page)
  server.hub.dispatch({ type: 'operator-remove', targetPlayerId: room().players[1].id })
  await guest.until(`${onScreen('removed')} && ${says("You're out of this game.")}`)
  await auditDarkAndContrast(guest, 'removed page')
})
