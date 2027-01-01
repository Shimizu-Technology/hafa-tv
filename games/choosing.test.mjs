// Real-server tests for the TV choosing wall, settings, results, and remote protections.
// Every browser test runs against the real server (startGames in TV mode and startFixtureServer
// with a test-only directory of the twelve real game titles and icons), never a stand-in server.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { startFixtureServer } from './fixture-server.mjs'
import { encodeQR } from './qr.mjs'
import { startGames } from './server.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'
import Screen from './screen/screen.js'
import TvScreen from './screen/tv.js'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(MODULE_DIR, 'public')
const SCREEN_DIR = join(MODULE_DIR, 'screen')
const LOOK_ICONS_DIR = join(MODULE_DIR, 'look/icons')
const LOOPBACK_IFACE = process.platform === 'darwin' ? 'lo0' : 'lo'

const EXTRA_TEN = [
  { id: 'coconut', title: 'Coconut Catch', group: 'little', order: 10, min: 1, kind: 'live', needs: [], points: true },
  { id: 'splash', title: 'Color Splash', group: 'little', order: 30, min: 1, kind: 'live', needs: [], points: true },
  { id: 'canoe', title: 'Canoe Race', group: 'everyone', order: 10, min: 1, kind: 'live', needs: [], points: true },
  { id: 'sumo', title: 'Crab Sumo', group: 'everyone', order: 20, min: 2, kind: 'live', needs: [], points: true },
  { id: 'charades', title: 'Charades', group: 'everyone', order: 40, min: 2, kind: 'turns', needs: [], points: true },
  { id: 'photo', title: 'Photo Reveal', group: 'everyone', order: 50, min: 1, kind: 'turns', needs: ['photos'], points: true },
  { id: 'fake', title: 'Fake Answer', group: 'grown', order: 10, min: 3, kind: 'turns', needs: [], points: true },
  { id: 'imposter', title: 'Imposter', group: 'grown', order: 20, min: 3, kind: 'turns', needs: [], points: true },
  { id: 'likely', title: "Who's Most Likely To", group: 'grown', order: 30, min: 3, kind: 'turns', needs: [], points: false },
  { id: 'year', title: 'Guess the Year', group: 'grown', order: 40, min: 1, kind: 'turns', needs: ['photos'], points: true },
]

const LONG_NAMES = [
  'Guadalupe-12',
  'WWWWWWWWWWWW',
  'Maximilianos',
  'Alexandros-4',
  'Bartholomews',
  'Christopher6',
  'Evangelina-7',
  'Kamehameha-8',
]

function makeTestTwelveDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hafa-choosing-twelve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const g of EXTRA_TEN) {
    const modDir = join(dir, g.id)
    mkdirSync(modDir, { recursive: true })
    const manifest = {
      id: g.id,
      title: g.title,
      goal: 'Play it on the TV!',
      group: g.group,
      order: g.order,
      players: { min: g.min, max: 8 },
      icon: 'icon.svg',
      options: [
        { key: 'rounds', label: 'Rounds', value: 'three', values: [{ value: 'one', label: '1' }, { value: 'three', label: '3' }, { value: 'five', label: '5' }] },
        { key: 'speed', label: 'Speed', value: 'normal', values: [{ value: 'gentle', label: 'Gentle' }, { value: 'normal', label: 'Normal' }] },
      ],
      needs: g.needs,
      kind: 'turns',
      phone: ['phone.js', 'phone.css'],
      tv: ['screen.js', 'screen.css'],
      server: [],
      ...(g.points ? {} : { points: false }),
    }
    writeFileSync(join(modDir, 'game.json'), JSON.stringify(manifest, null, 2))
    copyFileSync(join(LOOK_ICONS_DIR, `${g.id}.svg`), join(modDir, 'icon.svg'))
    writeFileSync(join(modDir, 'phone.css'), '.test-panel { padding: 12px; }\n')
    writeFileSync(join(modDir, 'screen.css'), '.test-panel { padding: 12px; }\n')
    writeFileSync(join(modDir, 'phone.js'), 'export default { mount(root) { root.textContent = "Playing" }, update() {}, unmount() {} }\n')
    writeFileSync(join(modDir, 'screen.js'), `window.HafaGames.add(${JSON.stringify(g.id)}, { mount: function (root, ctx) { root.appendChild(ctx.el('p', 'test-panel', 'Playing')); root.appendChild(ctx.strip({})) }, update: function () {}, unmount: function () {} })\n`)
    writeFileSync(join(modDir, 'rules.mjs'), `export const actions = { go: { from: 'any', fields: {} } }
export const checkPhotos = photos => ({ ok: photos.length > 0, reason: null })
export const photosNeeded = () => ({ more: 1, what: '1 more photo' })
export const photos = state => ({ state })
export function start({ seats, now }) {
  return { state: { players: seats.map(s => s.id), step: 'play', dueAt: now + 10_000 }, window: true }
}
export const deadline = state => state.dueAt
export function advance(state) {
  const points = ${g.points ? 'Object.fromEntries(state.players.map((id, i) => [id, (state.players.length - i) * 350]))' : 'undefined'}
  return { state: { ...state, step: 'over', dueAt: null }, ...(points ? { points } : {}), window: true }
}
export function act(state) { return { state } }
export function seat(state) { return { state } }
export function skip(state) { return { state: { ...state, step: 'over', dueAt: null } } }
export function tv(state) { return { pill: 'Round 1', step: state.step } }
export function phone(state) { return { pill: 'Round 1', step: state.step } }
export function finished(state) {
  if (state.step !== 'over') return null
  const notes = ${g.points
    ? "['Best paintbrush', 'Fastest guesser', 'Most clues spotted', 'Biggest streak', 'Team cheerleader', 'Calm under pressure', 'Wild card', 'Photo detective']"
    : "['Most likely to forget the coconut cake!!', 'Always packs three extra beach coolers!!', 'Champion of never reading directions!!!!', 'First to laugh during a serious moment!!', 'Most likely to befriend every stray dog!', 'Captain of turning errands into roadtrip', 'Secretly owns forty bright island shirts', 'Most likely to sleep past the fireworks!']"}
  const standings = state.players.map((id, i) => ({ id, ${g.points ? 'place: i + 1, ' : ''}note: notes[i % notes.length] }))
  return { standings, moment: { text: ${JSON.stringify(g.points ? 'Painted 48% of the floor!' : 'Voted most likely to pack extra snacks!')}, ids: [state.players[0]] } }
}
`)
  }
  return dir
}

async function waitUntil(fn, timeoutMs = 15_000, stepMs = 40) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
  throw new Error('Timed out waiting for condition')
}

test('TV helpers: 2 & 12 games order, v1/v2 signals, roomFullCopy, no-points results, sound fallback, and tv.js signal guard', () => {
  const two = Screen.normalizeTvSetup({
    viewer: 'tv',
    status: 'lobby',
    players: [{ id: 'p1', connected: true, away: false }],
    setup: { settings: { game: 'match', pack: 'kids', matchLength: 'normal', drawLength: 'once', time: 'normal' } },
  })
  assert.equal(two.v, 1)
  assert.deepEqual(Screen.sectionsOf(two.games).map(part => [part.id, part.games.length]), [['phones', 2]])
  assert.equal(Screen.signalForChoose(two, 'draw'), 'Set game draw')
  assert.equal(Screen.signalForStart(two), 'Start game')

  // The page keeps the order the server sends, in two parts.
  const twelveGames = [
    { id: 'year', title: 'Guess the Year', group: 'grown', min: 1, max: 8, ok: false, why: 'photos' },
    { id: 'coconut', title: 'Coconut Catch', group: 'little', min: 1, max: 8, ok: true },
    { id: 'canoe', title: 'Canoe Race', group: 'everyone', min: 1, max: 8, ok: true, uses: 'camera', alone: true },
    { id: 'match', title: 'Picture Match-Up', group: 'little', min: 1, max: 8, ok: true },
    { id: 'sumo', title: 'Crab Sumo', group: 'everyone', min: 2, max: 8, ok: true },
    { id: 'splash', title: 'Color Splash', group: 'little', min: 1, max: 8, ok: true },
    { id: 'draw', title: 'Draw and Guess', group: 'everyone', min: 2, max: 8, ok: true },
    { id: 'charades', title: 'Charades', group: 'everyone', min: 2, max: 8, ok: true },
    { id: 'fake', title: 'Fake Answer', group: 'grown', min: 3, max: 8, ok: false, why: 'players' },
    { id: 'photo', title: 'Photo Reveal', group: 'everyone', min: 1, max: 8, ok: false, why: 'photos', uses: 'camera' },
    { id: 'imposter', title: 'Imposter', group: 'grown', min: 3, max: 8, ok: false, why: 'players' },
    { id: 'likely', title: "Who's Most Likely To", group: 'grown', min: 3, max: 8, ok: false, why: 'players' },
  ]
  const twelve = Screen.normalizeTvSetup({ viewer: 'tv', status: 'lobby', players: [], setup: { chosen: 'splash', games: twelveGames, options: [] } })
  assert.equal(twelve.v, 2)
  const parts = Screen.sectionsOf(twelve.games)
  assert.deepEqual(parts.map(part => part.heading), ['Move: uses the camera', 'Phones: no camera'])
  assert.deepEqual(parts.map(part => part.games.map(g => g.id)), [['canoe', 'photo'], ['year', 'coconut', 'match', 'sumo', 'splash', 'draw', 'charades', 'fake', 'imposter', 'likely']])
  assert.deepEqual(Screen.filtersOf(twelve.games).map(filter => [filter.label, twelve.games.filter(filter.has).length]),
    [['All', 12], ['Camera', 2], ['Phones', 10], ['Kids', 3]])
  assert.deepEqual(Screen.filtersOf(two.games).map(filter => filter.label), ['All', 'Phones', 'Kids'], 'none without a game')
  assert.equal(Screen.signalForChoose(twelve, 'splash'), 'Choose splash')
  assert.equal(Screen.signalForOption(twelve, 'splash', 'speed', 'gentle'), 'Set splash speed gentle')
  assert.equal(Screen.signalForStart(twelve, 'splash'), 'Start splash')
  assert.equal(Screen.signalForContinue(twelve, 'splash'), 'Continue splash')

  assert.equal(Screen.roomFullCopy({ status: 'lobby', seatsMax: 8 }), 'Full: 8 players')

  // What's missing counts only phones that are here, and says what to do.
  const fake = twelve.games.find(g => g.id === 'fake')
  assert.deepEqual([0, 1, 2].map(here => Screen.whyNotText(fake, here)), ['Needs 3 more', 'Needs 2 more', 'Needs 1 more'])
  assert.equal(Screen.whyNotFullText(fake, 1), '2 more people needed. They point their camera at the TV.')
  assert.equal(Screen.whyNotFullText(fake, 2), '1 more person needed. They point their camera at the TV.')
  const missing = why => Screen.whyNotFullText({ ...fake, ok: false, why }, 2)
  assert.equal(missing('photos'), 'Needs family photos. Choose them on a phone, under Photos.')
  assert.equal(missing('words'), 'There are no words for it on this TV yet.')
  assert.equal(Screen.shortAddress('https://games.example.test:8756/'), 'games.example.test:8756')
  assert.equal(Screen.isNobodyIn({ players: [] }), true)
  assert.equal(Screen.isNobodyIn({ players: [{ connected: false, away: true }] }), true)
  assert.equal(Screen.isNobodyIn({ players: [{ connected: false, away: false }] }), false, 'a phone that locked a moment ago is still in')

  // Results winner line handles ties, non-first-place moments (never "tied"), and no-points games cleanly
  const tied = Screen.resultsWinnerLine({
    standings: [
      { id: 'p1', name: 'Guadalupe-12', avatar: 'avatar-01', place: 1, score: 300 },
      { id: 'p2', name: 'WWWWWWWWWWWW', avatar: 'avatar-02', place: 1, score: 300 },
    ],
  })
  assert.equal(tied.title, 'Guadalupe-12 & WWWWWWWWWWWW tied for 1st!')
  const seats = place => ['Lion', 'Bear', 'Frog'].map((name, i) => ({ id: `p${i + 1}`, name, avatar: 'avatar-01', place: i < 2 ? place : 3, score: 3 }))
  const team = Screen.resultsWinnerLine({ standings: seats(1), moment: { title: 'Coral team wins!', text: '3 to 2!', ids: ['p1', 'p2'] } })
  assert.deepEqual([team.title, team.reason, team.winners.length], ['Coral team wins!', '3 to 2!', 2])
  const alone = Screen.resultsWinnerLine({ standings: seats(null).slice(0, 1), moment: { text: 'The computer won 2 to 1.', ids: ['p1'] } })
  assert.deepEqual([alone.title, alone.reason, alone.winners], ['The computer won 2 to 1.', '', []], 'no face beside it')
  const beaten = Screen.resultsWinnerLine({ standings: seats(1).slice(0, 1), moment: { text: 'You beat the computer 2 to 1.', ids: ['p1'] } })
  assert.deepEqual(beaten.winners.map(({ id }) => id), ['p1'])
  const mixedMoment = Screen.resultsWinnerLine({
    standings: [
      { id: 'p1', name: 'Lion', avatar: 'avatar-01', place: 1, score: 300 },
      { id: 'p2', name: 'Bear', avatar: 'avatar-02', place: 2, score: 200 },
      { id: 'p3', name: 'Frog', avatar: 'avatar-06', place: 3, score: 100 },
    ],
    moment: { text: 'Everyone finished fast!', ids: ['p1', 'p2', 'p3'] },
  })
  assert.doesNotMatch(`${mixedMoment.title} ${mixedMoment.reason}`, /\btied\b/i)
  assert.equal(mixedMoment.title, 'Lion, Bear +1: Everyone finished fast!')
  const noPts = Screen.resultsWinnerLine({
    standings: [
      { id: 'p1', name: 'Tala', avatar: 'avatar-01', place: null, score: null, note: 'Snack captain' },
      { id: 'p2', name: 'Kai', avatar: 'avatar-02', place: null, score: null, note: 'Night owl' },
    ],
    moment: { text: 'Most likely to bring snacks', ids: ['p1'] },
  })
  assert.equal(noPts.title, 'Results')
  const titled = Screen.resultsWinnerLine({ standings: [{ id: 'p1', name: 'Tala', avatar: 'avatar-01', place: null, score: null }], moment: { title: 'All home!', text: 'In 3 minutes' } })
  assert.deepEqual([titled.title, titled.reason], ['All home!', 'In 3 minutes'])
  assert.doesNotMatch(`${noPts.title} ${noPts.reason}`, /#\d|\bpts\b|points/)

  // tv.js queued-signal guard: refuses wrong screen, stale stage, and Start when chosen game changed
  const viewMatch = { stageNumber: 5, setup: { chosen: 'match' } }
  const viewDraw = { stageNumber: 5, setup: { chosen: 'draw' } }
  assert.equal(TvScreen.shouldSendQueuedSignal({ name: 'Start', kind: 'start', game: 'match', stage: 5, screen: 'lobby' }, viewMatch, 'lobby'), true)
  assert.equal(TvScreen.shouldSendQueuedSignal({ name: 'Start', kind: 'start', game: 'match', stage: 5, screen: 'lobby' }, viewDraw, 'lobby'), false, 'must drop Start when chosen game changed')
  assert.equal(TvScreen.shouldSendQueuedSignal({ name: 'Start', kind: 'start', game: 'match', stage: 4, screen: 'lobby' }, viewMatch, 'lobby'), false, 'must drop Start on stale stage')
  assert.equal(TvScreen.shouldSendQueuedSignal({ name: 'Choose draw', kind: 'choose', game: 'draw', stage: 5, screen: 'lobby' }, viewMatch, 'results'), false, 'must drop signal on wrong screen')

  // Player colour slots 0..7 map directly to 8 distinct colours with no TV bookkeeping
  const slots = Array.from({ length: 8 }, (_, slot) => Screen.playerColorOf({ colorSlot: slot }))
  assert.deepEqual(slots.map(c => c.slot), [0, 1, 2, 3, 4, 5, 6, 7])
  assert.equal(new Set(slots.map(c => c.hex)).size, 8)
})

test('real signed TV server (startGames tv mode) + real tv.js: OK reaches server, bar tracks highlight, held OK, remote pick guard, late/wrong-game Start drop, Start recovery, and Play again', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t, {
    args: ['--window-size=1920,1080', '--ignore-certificate-errors', '--host-resolver-rules=MAP games.example.test 127.0.0.1'],
  })
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  const twelveDir = makeTestTwelveDir(t)
  const runDir = mkdtempSync(join(tmpdir(), 'hafa-tv-signed-'))
  t.after(() => rmSync(runDir, { recursive: true, force: true }))
  const tlsDir = join(runDir, 'tls')
  const sockDir = join(runDir, 'sock')
  mkdirSync(tlsDir, { mode: 0o750 })
  chmodSync(tlsDir, 0o750)
  const opensslCnf = join(tlsDir, 'openssl.cnf')
  writeFileSync(
    opensslCnf,
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=games.example.test\n[ext]\nsubjectAltName=DNS:games.example.test\n',
  )
  execFileSync('openssl', [
    'req', '-config', opensslCnf, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1',
    '-out', join(tlsDir, 'cert.pem'),
    '-keyout', join(tlsDir, 'key.pem'),
  ], { stdio: 'ignore' })
  const identityPem = join(tlsDir, 'identity.pem')
  writeFileSync(identityPem, Buffer.concat([readFileSync(join(tlsDir, 'cert.pem')), readFileSync(join(tlsDir, 'key.pem'))]))
  chmodSync(identityPem, 0o640)
  mkdirSync(sockDir, { mode: 0o750 })
  chmodSync(sockDir, 0o750)

  const sockPath = join(sockDir, 'tv.sock')
  const daemonMsgs = []
  let daemonSocket = null
  const daemonSockets = new Set()
  const daemonServer = createNetServer(sock => {
    daemonSockets.add(sock)
    daemonSocket = sock
    let buf = ''
    sock.on('data', chunk => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        daemonMsgs.push(JSON.parse(buf.slice(0, idx)))
        buf = buf.slice(idx + 1)
      }
    })
    sock.on('close', () => {
      daemonSockets.delete(sock)
      if (daemonSocket === sock) daemonSocket = null
    })
    sock.on('error', () => sock.destroy())
  })
  daemonServer.listen(sockPath)
  await once(daemonServer, 'listening')
  chmodSync(sockPath, 0o660)
  t.after(async () => {
    for (const s of daemonSockets) s.destroy()
    await new Promise(resolve => daemonServer.close(resolve))
  })

  let timeOffsetMs = 0
  const now = () => Date.now() + timeOffsetMs

  const games = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: sockPath,
    guestPort: 0,
    screenPort: 0,
  }, {
    publicDir: PUBLIC_DIR,
    screenDir: SCREEN_DIR,
    moduleDirs: [twelveDir],
    allowedPeer: peer => peer === '127.0.0.1',
    now,
    socketReconnectMs: 25,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  await waitUntil(() => daemonSocket !== null)
  const attemptId = 'a'.repeat(32)
  daemonSocket.write(`${JSON.stringify({ type: 'open', attempt: attemptId, tv: '127.0.0.1' })}\n`)
  await waitUntil(() => daemonMsgs.some(m => m.type === 'armed' && m.attempt === attemptId))

  const page = await browser.page({
    width: 1920,
    height: 1080,
    url: `${games.screenOrigin}/`,
  })

  await waitUntil(() => daemonMsgs.some(m => m.type === 'shown' && m.attempt === attemptId))
  daemonSocket.write(`${JSON.stringify({ type: 'matched', attempt: attemptId })}\n`)

  // Wait for real signed /begin -> /event focus -> matched -> /stream/<key> -> how to join
  await page.until(`document.querySelector('.tv-join-title') !== null`, 'how to join on the signed TV')
  await waitUntil(() => games.hub.getRoom() !== null)
  // HafaSound only: one sound button (#sound-btn), no second sound button (#sound-toggle-btn)
  assert.equal(await page.run(`document.getElementById('sound-toggle-btn')`), null, 'second sound button must be gone')
  assert.equal(await page.run(`document.querySelectorAll('#sound-btn').length`), 1, 'single HafaSound button must exist')
  const roomState = () => games.hub.getRoom().getState()

  // Join 2 real players via hub
  const addPlayer = (name, avatar) => {
    const tokenHash = `tok-${name}-${Math.random().toString(36).slice(2)}`
    const joinRes = games.hub.dispatch({ type: 'join', code: roomState().code, avatar, tokenHash })
    assert.equal(joinRes.ok, true)
    games.hub.dispatch({ type: 'set-name', tokenHash, name })
    return { tokenHash, id: joinRes.reply.playerId }
  }
  const p1 = addPlayer('Guadalupe-12', 'avatar-01')
  const p2 = addPlayer('Kai', 'avatar-02')
  await page.until(`document.querySelectorAll('.tv-wall-tile').length === 12`, '12 real game tiles in signed TV lobby')
  await page.until(`document.querySelector('.tv-chooser-text')?.textContent === 'Guadalupe-12 chooses'`)
  await new Promise(resolve => setTimeout(resolve, 750)) // Right after somebody came in, OK was for the screen before.

  const pressKey = async (key, code, opts = {}) => {
    await page.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, keyCode: ${code}, repeat: ${Boolean(opts.repeat)}, bubbles: true, cancelable: true }))`)
    if (!opts.hold) {
      await page.run(`document.dispatchEvent(new KeyboardEvent('keyup', { key: ${JSON.stringify(key)}, keyCode: ${code}, bubbles: true, cancelable: true }))`)
    }
  }

  // 1. Finding 5: moving highlight updates the bottom bar immediately (even before server changes)
  assert.equal(await page.run(`document.querySelector('.tv-action-title').textContent`), 'Picture Match-Up')
  await pressKey('ArrowDown', 40)
  await page.until(`document.querySelector('.tv-action-title').textContent !== 'Picture Match-Up'`)
  const highlightedTitle = await page.run(`document.querySelector('.tv-action-title').textContent`)
  const highlightedId = await page.run(`document.querySelector('.tv-wall-tile.is-focused').getAttribute('data-game-id')`)
  assert.equal(
    await page.run(`document.querySelector('.tv-wall-tile.is-focused .tv-wall-title').textContent`),
    highlightedTitle,
    'bottom bar title must match focused tile immediately',
  )
  assert.equal(await page.run(`document.querySelector('.tv-action-reason').textContent`), 'Press OK to play')

  // 2. Held OK guard + OK reaches REAL server: hold Enter (keydown + repeat + second keydown before keyup)
  // Must open the highlighted game on the real server, and must NOT also start it on the screen before it!
  await pressKey('Enter', 13, { hold: true })
  await pressKey('Enter', 13, { hold: true, repeat: true })
  await pressKey('Enter', 13, { hold: true })
  await waitUntil(() => roomState().settings.chosen === highlightedId)
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.deepEqual([roomState().status, roomState().before], ['lobby', true], 'held OK must open once and never also start the game')
  await page.run(`document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }))`)
  const isOn = screen => page.until(`document.getElementById('stage').getAttribute('data-screen') === '${screen}'`, screen)
  await isOn('before')
  await pressKey('Backspace', 8)
  await isOn('lobby')
  assert.equal(roomState().before, false)

  // 3. Real remote Settings change reaches REAL server, and Back closes settings (not End game)
  await page.run(`document.querySelector('[data-focus-key="action:settings"]').click()`)
  await page.until(`!document.querySelector('.tv-settings-backdrop').hidden`)
  const beforeOpt = JSON.stringify(roomState().settings.options[highlightedId])
  await pressKey('ArrowRight', 39)
  await pressKey('Enter', 13)
  await waitUntil(() => JSON.stringify(roomState().settings.options[highlightedId]) !== beforeOpt)
  await pressKey('Backspace', 8)
  await page.until(`document.querySelector('.tv-settings-backdrop').hidden`)
  assert.equal(await page.run(`document.getElementById('end-modal').hidden`), true, 'Back closes settings without opening End game modal')

  // 4. Two people picking the same game at once: remote switch to focused game requires confirming OK, not instant start
  await page.run(`(() => {
    const el = document.querySelector('[data-game-id="coconut"]')
    el.focus()
  })()`)
  // Move highlight cleanly via arrows to Coconut Catch (row 0 col 0)
  while ((await page.run(`document.querySelector('.tv-wall-tile.is-focused')?.getAttribute('data-game-id')`)) !== 'coconut') {
    await pressKey('ArrowUp', 38)
    await pressKey('ArrowLeft', 37)
  }
  assert.notEqual(roomState().settings.chosen, 'coconut')
  // Remote player picks Coconut Catch while TV is highlighting it
  games.hub.dispatch({ type: 'choose', game: 'coconut' })
  await page.until(`document.querySelector('[data-game-id="coconut"]').classList.contains('is-chosen')`)
  // TV's first OK must lead to the screen before it, NOT instant-start!
  await pressKey('Enter', 13)
  await isOn('before')
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(roomState().status, 'lobby', 'first OK right after remote pick must not instant-start')

  // 5. Queued Start dropped when chosen game changes while /event is in flight (OK only starts the game shown when pressed!)
  await page.run(`(() => {
    window.__realFetch = window.fetch
    window.__heldEvent = null
    window.__sentEvents = []
    window.fetch = (url, opts) => {
      if (url === '/event') {
        const name = JSON.parse(opts.body)[0]
        window.__sentEvents.push(name)
        if (!window.__heldEvent && name === 'Choose draw') {
          return new Promise(resolve => {
            window.__heldEvent = () => resolve(window.__realFetch(url, opts))
          })
        }
      }
      return window.__realFetch(url, opts)
    }
  })()`)
  // Move to draw and trigger a Choose draw that we hold in flight so Start queues behind it
  games.hub.dispatch({ type: 'choose', game: 'match' })
  const beforeIs = title => page.until(`document.querySelector('.before-title')?.textContent === '${title}'`, `before ${title}`)
  const START = `document.querySelector('[data-focus-key="before:start"]')`
  await beforeIs('Picture Match-Up')
  // Hold a pulse in flight instead, then press Start on match while server switches to draw
  await page.run(`(() => {
    window.__heldPulse = null
    window.__sentAfterHold = []
    window.fetch = (url, opts) => {
      if (url === '/event') {
        const name = JSON.parse(opts.body)[0]
        if (!window.__heldPulse) {
          return new Promise(resolve => {
            window.__heldPulse = () => resolve(window.__realFetch(url, opts))
          })
        }
        window.__sentAfterHold.push(name)
      }
      return window.__realFetch(url, opts)
    }
  })()`)
  await page.until(`Boolean(window.__heldPulse)`, 'an in-flight signed /event request')
  // Press Start while Match-Up is shown as chosen -> queues Start{game:'match'} in tv.js
  await page.run(`${START}.click()`)
  assert.equal(await page.run(`${START}.textContent`), 'Starting…')
  // Before the held request resolves, someone else switches chosen to draw!
  games.hub.dispatch({ type: 'choose', game: 'draw' })
  await beforeIs('Draw and Guess')
  // Release the held /event -> tv.js must DROP the queued Start and NEVER start draw!
  await page.run(`window.__heldPulse(); window.fetch = window.__realFetch`)
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(roomState().status, 'lobby', 'queued Start for match must be dropped when chosen changed to draw')
  assert.deepEqual(await page.run(`window.__sentAfterHold.filter(n => n.startsWith('Start'))`), [])
  await page.until(`${START}.textContent === 'Start'`)
  await pressKey('Backspace', 8)
  await isOn('lobby')
  await page.until(`document.querySelector('[data-focus-key="action:start"]').textContent === 'Play Draw and Guess'`)

  // 5b. Must fix 2: TV bar and Start button always match; Down 3x from top row lands on Start (not Settings)
  // Highlight Picture Match-Up while server switches chosen to Color Splash!
  while ((await page.run(`document.querySelector('.tv-wall-tile.is-focused')?.getAttribute('data-game-id')`)) !== 'match') {
    await pressKey('ArrowUp', 38)
    if ((await page.run(`document.querySelector('.tv-wall-tile.is-focused')?.getAttribute('data-game-id')`)) === 'coconut') {
      await pressKey('ArrowRight', 39)
    } else if ((await page.run(`document.querySelector('.tv-wall-tile.is-focused')?.getAttribute('data-game-id')`)) === 'splash') {
      await pressKey('ArrowLeft', 37)
    }
  }
  games.hub.dispatch({ type: 'choose', game: 'splash' })
  await page.until(`document.querySelector('[data-game-id="splash"]').classList.contains('is-chosen')`)
  assert.equal(await page.run(`document.querySelector('[data-focus-key="action:start"]').textContent`), 'Play Color Splash', 'Play button must name the chosen game')
  assert.equal(await page.run(`document.querySelector('.tv-action-title').textContent`), 'Color Splash', 'the ring and the bar go where the phone is')
  // Press Down three times from Picture Match-Up -> lands on Start (action:start), NOT Change settings!
  await pressKey('ArrowDown', 40)
  await pressKey('ArrowDown', 40)
  await pressKey('ArrowDown', 40)
  assert.equal(await page.run(`document.querySelector('.is-focused')?.getAttribute('data-focus-key')`), 'action:start', 'Down from bottom wall row lands on Start')
  assert.equal(await page.run(`document.querySelector('.tv-action-title').textContent`), 'Color Splash')
  assert.equal(await page.run(`document.querySelector('.tv-action-reason').textContent`), 'Press OK to play', 'focused Play bar never says Press OK to confirm')

  // 5c. Should fix 9: Slow link settings queue — two setting changes + Start all arrive in order, none lost!
  await page.run(`(() => {
    window.__realFetchSlow = window.fetch
    window.__slowSent = []
    window.fetch = (url, opts) => {
      if (url === '/event') {
        const name = JSON.parse(opts.body)[0]
        window.__slowSent.push(name)
        return new Promise(resolve => setTimeout(() => resolve(window.__realFetchSlow(url, opts)), 280))
      }
      return window.__realFetchSlow(url, opts)
    }
  })()`)
  await page.run(`document.querySelector('[data-focus-key="action:settings"]').click()`)
  await page.until(`!document.querySelector('.tv-settings-backdrop').hidden`)
  // Click two DIFFERENT settings quickly while link is slow (rounds=five AND speed=gentle)
  await page.run(`document.querySelector('[data-focus-key="opt:rounds:five"]').click()`)
  await page.run(`document.querySelector('[data-focus-key="opt:speed:gentle"]').click()`)
  await waitUntil(() => roomState().settings.options.splash.rounds === 'five' && roomState().settings.options.splash.speed === 'gentle', 8_000)
  await page.run(`window.fetch = window.__realFetchSlow`)
  await pressKey('Backspace', 8)
  await page.until(`document.querySelector('.tv-settings-backdrop').hidden`)

  // 6. Finding 2 + Must fix 3 (non-flaky): Start never locks on "Starting…" if server refuses;
  // wait for the refused Start /event round-trip BEFORE adding a player back!
  const canStart = `${START}?.textContent === 'Start' && ${START}.getAttribute('aria-disabled') === 'false'`
  games.hub.dispatch({ type: 'operator-open', game: 'draw' })
  await beforeIs('Draw and Guess')
  await page.until(canStart)
  await page.run(`(() => {
    window.__realFetchRefuse = window.fetch
    window.__refusedStartSettled = false
    window.fetch = (url, opts) => {
      const p = window.__realFetchRefuse(url, opts)
      if (url === '/event' && JSON.parse(opts.body)[0] === 'Start draw') {
        return p.finally(() => { window.__refusedStartSettled = true })
      }
      return p
    }
  })()`)
  // Leave p2 right before Start draw hits the server, then wait until Start draw has actually been refused!
  games.hub.dispatch({ type: 'leave', tokenHash: p2.tokenHash })
  await page.run(`${START}.click()`)
  await page.until(`window.__refusedStartSettled === true || ${START}.getAttribute('aria-disabled') === 'true'`, 'Start draw refused or disabled', 6_000)
  await page.run(`window.fetch = window.__realFetchRefuse`)
  assert.equal(roomState().status, 'lobby')
  const p2b = addPlayer('Mina', 'avatar-03')
  await page.until(canStart, 'Start button recovers from Starting…', 6_000)

  // 6b. How-to -> too few players leave -> returns to lobby with new stage and NOTHING stays stuck!
  // The family's page starts it straight away, and only then there is a how-to.
  const playsFromHome = game => {
    games.hub.dispatch({ type: 'operator-back' })
    assert.ok(games.hub.dispatch({ type: 'operator-play', game, stage: roomState().stageNumber }).ok)
  }
  playsFromHome('draw')
  await waitUntil(() => roomState().status === 'playing' && roomState().game.kind === 'draw' && roomState().game.stage === 'how-to')
  await page.until(`document.getElementById('stage').getAttribute('data-screen') === 'how-to'`)
  // p2b leaves during Draw and Guess how-to (min 2) -> server returns everyone to lobby and explains why
  games.hub.dispatch({ type: 'leave', tokenHash: p2b.tokenHash })
  await waitUntil(() => roomState().status === 'lobby')
  await page.until(`document.getElementById('stage').getAttribute('data-screen') === 'lobby'`)
  const p2c = addPlayer('Nadia', 'avatar-04')
  await page.until(`document.querySelector('[data-focus-key="action:start"]').textContent === 'Play Draw and Guess' && document.querySelector('[data-focus-key="action:start"]').getAttribute('aria-disabled') === 'false'`, 'Start works cleanly after returning from how-to to lobby')

  // 7. Real remote OK starts Coconut Catch -> enters real how-to -> immediate double-OK is IGNORED ->
  //    OK after guard sends Continue coconut -> playing -> finish ->
  //    Must fix 1: immediate OK/click on Results Play again is IGNORED for 1.5 s ->
  //    Finding 3: Another game -> choose Draw -> Back -> Play again starts Coconut Catch (NOT Draw)!
  playsFromHome('coconut')
  await waitUntil(() => roomState().status === 'playing' && roomState().game.kind === 'coconut')
  if (roomState().game.stage === 'how-to') {
    await page.until(`document.getElementById('stage').getAttribute('data-screen') === 'how-to'`)
    // Double-OK guard test: immediate OK press right after Start must NOT skip how-to!
    await pressKey('Enter', 13)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(roomState().game.stage, 'how-to', 'immediate double-OK must not skip the how-to screen')
    // Wait past double-tap guard (450 ms) then press OK to send real Continue coconut
    await new Promise(resolve => setTimeout(resolve, 450))
    await pressKey('Enter', 13)
    await waitUntil(() => roomState().status === 'playing' && roomState().game.stage !== 'how-to')
  }

  // Finish the game cleanly without jumping past screen.mjs's 9 s silence limit
  games.hub.dispatch({ type: 'operator-skip', stage: roomState().stageNumber })
  assert.equal(roomState().status, 'results')
  assert.equal(roomState().lastResult.game, 'coconut')
  await page.until(`document.querySelector('[data-focus-key="results:again"]') !== null`)

  // Must fix 1: immediate OK on results must NOT vanish results!
  await pressKey('Enter', 13)
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(roomState().status, 'results', 'immediate OK on results must keep results on screen')

  // Nor may it lead away from them.
  await page.run(`document.querySelector('[data-focus-key="results:another"]').click()`)
  assert.equal(await page.run(`document.querySelector('[data-game-id="draw"]') === null`), true)
  await new Promise(resolve => setTimeout(resolve, 1_500))

  // Open Another game, choose Draw and Guess, press Back, then press Play again!
  await page.run(`document.querySelector('[data-focus-key="results:another"]').click()`)
  await page.until(`document.querySelector('[data-game-id="draw"]') !== null`)
  await page.run(`document.querySelector('[data-game-id="draw"]').click()`)
  await beforeIs('Draw and Guess')
  await pressKey('Backspace', 8)
  await page.until(`document.querySelector('[data-game-id="draw"]')?.classList.contains('is-chosen')`, 'the TV to show the new choice')
  await page.run(`document.querySelector('[data-focus-key="action:back-results"]').click()`)
  await page.until(`document.querySelector('[data-focus-key="results:again"]') !== null && document.querySelector('[data-focus-key="results:again"]').getAttribute('aria-disabled') === 'false'`, 'Play again unlocks after 1.5 s results guard', 4_000)
  await page.run(`document.querySelector('[data-focus-key="results:again"]').click()`)
  await waitUntil(() => roomState().status === 'playing')
  assert.equal(roomState().game.kind, 'coconut', 'Play again from Coconut Catch Results must restart coconut, not draw')
  assert.notEqual(roomState().game.stage, 'how-to', 'Play again of the game that just ended skips how-to')
  assert.ok(p1.id && p2c.id)
})

test('real fixture server TV layout & invariants (720p & 1080p): QR size + full address, reason below title, chooser crown, stable colour on leave, no result crown, no blinking scores, focus stability, >=24px & 5% safe zone', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  const twelveDir = makeTestTwelveDir(t)
  for (const [w, h] of [[1280, 720], [1920, 1080]]) {
    const server = await startFixtureServer({
      moduleDirs: [twelveDir],
      random: mulberry32(42 + h),
      restartDelayMs: null,
      manualClock: true,
      howToMs: 15_000,
    })
    t.after(() => server.close())

    const page = await browser.page({ width: w, height: h, url: `${server.screenUrl}/` })
    await page.until(`document.getElementById('stage') !== null`)
    await page.run(`(() => {
      const stage = document.getElementById('stage')
      stage.classList.add('tv-mode')
      const endBtn = document.getElementById('end-game-btn')
      if (endBtn) endBtn.hidden = true
    })()`)

    await page.until(`document.querySelector('.tv-join-title') !== null`)

    // 1 player with longest name
    const bots = []
    if (server.getRoom().getState().players.length === 0) {
      bots.push(server.addBotPlayer({ name: LONG_NAMES[0] }))
      bots.push(server.addBotPlayer({ name: LONG_NAMES[1] }))
    }
    await page.until(`document.querySelectorAll('.tv-roster-chip').length >= 2 && document.querySelectorAll('.tv-wall-tile').length === 12`)

    // Finding 6 + whole-pixel QR check under 1.5x zoom: big QR while seats free + exact whole real pixels per square + whole address shown (never clipped)
    const qrCheck = await page.run(`(() => {
      const frame = document.querySelector('.qr-panel-compact .qr-frame-lg')
      const canvas = document.querySelector('.qr-panel-compact .qr-canvas-lg')
      const addr = document.querySelector('.qr-panel-compact .room-address')
      const cr = canvas ? canvas.getBoundingClientRect() : null
      return {
        qrW: frame ? Math.round(frame.getBoundingClientRect().width) : 0,
        canvasAttrW: canvas ? canvas.width : 0,
        canvasRectW: cr ? cr.width : 0,
        addrText: addr ? addr.textContent : '',
        addrClipped: addr ? addr.scrollWidth > addr.clientWidth + 1 : true,
      }
    })()`)
    assert.ok(qrCheck.qrW >= (h === 720 ? 135 : 250), `${w}x${h} QR too small: ${qrCheck.qrW}px`)
    assert.ok(qrCheck.canvasAttrW > 0 && Math.abs(qrCheck.canvasRectW - qrCheck.canvasAttrW) < 0.5, `${w}x${h} QR must render in exact whole real pixels (attr=${qrCheck.canvasAttrW}, rect=${qrCheck.canvasRectW})`)
    const qrModules = encodeQR(`${server.guestUrl}/#${server.getCode()}`).length + 2 // 1-module canvas quiet zone each side (frame padding supplies outer quiet zone)
    assert.equal(qrCheck.canvasAttrW % qrModules, 0, `${w}x${h} QR width ${qrCheck.canvasAttrW} must be an exact integer multiple of ${qrModules} modules`)
    assert.equal(qrCheck.addrClipped, false, `${w}x${h} address must not clip`)
    assert.ok(qrCheck.addrText.includes(server.guestUrl.replace('https://', '').replace('http://', '')), 'whole guest address must be shown')

    // Finding 7: reasons sit below titles and never overlap icons
    const overlapCount = await page.run(`[...document.querySelectorAll('.tv-wall-tile')].filter(t => {
      const r = t.querySelector('.tv-wall-reason:not([hidden])')
      const i = t.querySelector('.tv-wall-icon-box')
      if (!r || !i) return false
      const rr = r.getBoundingClientRect(), ir = i.getBoundingClientRect()
      return !(rr.right <= ir.left || rr.left >= ir.right || rr.bottom <= ir.top || rr.top >= ir.bottom)
    }).length`)
    assert.equal(overlapCount, 0, `${w}x${h} reason must never overlap icon`)

    // Chooser named with visible crown
    assert.ok(await page.run(`document.querySelector('.tv-chooser-text')?.textContent.includes('chooses')`))
    assert.ok(await page.run(`document.querySelector('.tv-chooser-crown svg') !== null`))

    // Safe zone & >= 24px audit
    const audit = await page.run(`(() => {
      const minX = ${w} * 0.05 - 0.5, maxX = ${w} * 0.95 + 0.5
      const minY = ${h} * 0.05 - 0.5, maxY = ${h} * 0.95 + 0.5
      const badText = [], badBounds = []
      const walk = document.createTreeWalker(document.getElementById('stage'), NodeFilter.SHOW_TEXT)
      let n
      while ((n = walk.nextNode())) {
        if (!n.nodeValue || !n.nodeValue.trim()) continue
        const el = n.parentElement
        if (!el || el.closest('[hidden]') || el.closest('.sr-only')) continue
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        const wall = el.closest('.tv-wall-window') // What's below its edge is for when it has moved.
        if (wall && r.top >= wall.getBoundingClientRect().bottom) continue
        if (parseFloat(cs.fontSize) < 23.5) badText.push({ text: n.nodeValue.trim().slice(0, 20), fs: cs.fontSize })
        if (r.left < minX || r.right > maxX || r.top < minY || r.bottom > maxY) badBounds.push(n.nodeValue.trim().slice(0, 20))
      }
      return { badText, badBounds }
    })()`)
    assert.deepEqual(audit.badText, [], `${w}x${h} text < 24px`)
    assert.deepEqual(audit.badBounds, [], `${w}x${h} text outside 5% safe zone`)

    // Player strip names & the letters at BOTH 720p and 1080p: 2, 5, and 8 players with 12-char names.
    // Free width used for few players; shrink down to 18px (720p) / 27px (1080p) before wrapping; zero ellipsis.
    {
      const stripServer = await startFixtureServer({
        moduleDirs: [twelveDir],
        random: mulberry32(99 + h),
        restartDelayMs: null,
        manualClock: true,
        howToMs: 0,
      })
      t.after(() => stripServer.close())
      const stripPage = await browser.page({ width: w, height: h, url: `${stripServer.screenUrl}/` })
      await stripPage.until(`document.getElementById('stage') !== null`)
      await stripPage.run(`(() => {
        const stage = document.getElementById('stage')
        stage.classList.add('tv-mode')
        const endBtn = document.getElementById('end-game-btn')
        if (endBtn) endBtn.hidden = true
      })()`)
      await stripPage.until(`document.querySelector('.tv-join-title') !== null`)
      const stripNames = ['Guadalupe-12', 'WWWWWWWWWWWW', 'Maximilian W', 'ChristopherM', 'BartholomewJ', 'Kamehameha-9', 'Constantine8', 'Alexandria-7']
      const stripBots = []
      stripBots.push(stripServer.addBotPlayer({ name: stripNames[0] }))
      stripBots.push(stripServer.addBotPlayer({ name: stripNames[1] }))
      await stripPage.until(`document.querySelectorAll('.tv-roster-chip').length === 2`)
      stripServer.hub.dispatch({ type: 'choose', game: 'match' })
      stripServer.hub.dispatch({ type: 'operator-start', game: 'match', stage: stripServer.getRoom().getState().stageNumber })
      await stripPage.until(`document.querySelectorAll('.strip-player').length === 2`)

      // During a game only the letters, small, and nothing over the game.
      assert.match(await stripPage.run(`document.getElementById('join-line').innerText`), new RegExp(`Join with these letters\\s*${stripServer.getCode()}`))
      assert.equal(await stripPage.run(`document.querySelectorAll('.match-layout canvas, .topbar canvas').length`), 0)

      const checkStrip = async (count) => {
        const res = await stripPage.run(`(() => [...document.querySelectorAll('.strip-name')].map(el => {
          const cs = getComputedStyle(el)
          return {
            text: el.textContent,
            fs: parseFloat(cs.fontSize),
            ellipsis: cs.textOverflow === 'ellipsis',
            overflowX: el.scrollWidth > el.clientWidth + 1,
          }
        }))()`)
        assert.equal(res.length, count, `${w}x${h} strip count=${count}`)
        const minExpected = h === 720 ? 18 : 27
        const fullExpected = h === 720 ? 24 : 36
        for (const item of res) {
          assert.equal(item.ellipsis, false, `${w}x${h} n=${count} "${item.text}" must not use ellipsis`)
          assert.equal(item.overflowX, false, `${w}x${h} n=${count} "${item.text}" must not clip horizontally`)
          assert.ok(item.fs >= minExpected - 0.5, `${w}x${h} n=${count} "${item.text}" font ${item.fs}px < ${minExpected}px`)
        }
        if (count === 2) {
          for (const item of res) {
            assert.ok(item.fs >= fullExpected - 0.5, `${w}x${h} n=2 "${item.text}" should use free width at ${fullExpected}px, got ${item.fs}px`)
          }
        }
      }

      // 2 players (Get ready), then advance to question + verify ✓ badge >= 20px, then add to 5 and 8 players!
      await checkStrip(2)
      stripServer.advanceTime(3_500)
      await stripPage.until(`document.querySelector('.prompt-card') !== null`)
      const stQ = stripServer.getRoom().getState()
      const rightIdx = stQ.game.question.answerIndex
      stripServer.botDispatch(stripBots[0], { type: 'answer', stage: stQ.stageNumber, choice: rightIdx })
      await stripPage.until(`document.querySelector('.strip-tick') !== null`)
      const tickFs = await stripPage.run(`parseFloat(getComputedStyle(document.querySelector('.strip-tick')).fontSize)`)
      assert.ok(tickFs >= (h === 720 ? 20 : 28), `${w}x${h} strip tick ${tickFs}px`)
      for (let i = 2; i < 5; i++) stripBots.push(stripServer.addBotPlayer({ name: stripNames[i] }))
      await stripPage.until(`document.querySelectorAll('.strip-player').length === 5`)
      await checkStrip(5)
      for (let i = 5; i < 8; i++) stripBots.push(stripServer.addBotPlayer({ name: stripNames[i] }))
      await stripPage.until(`document.querySelectorAll('.strip-player').length === 8`)
      await checkStrip(8)
    }

    if (h === 720) {
      // Focus stability across rapid joins & remote picks
      await page.run(`window.__watchedTile = document.querySelector('[data-game-id="fake"]')`)
      for (let i = 2; i < 8; i++) bots.push(server.addBotPlayer({ name: LONG_NAMES[i] }))
      server.hub.dispatch({ type: 'choose', game: 'splash' })
      await page.until(`document.querySelectorAll('.tv-roster-chip').length === 8`)
      assert.equal(await page.run(`window.__watchedTile === document.querySelector('[data-game-id="fake"]')`), true, 'wall tile DOM identity must survive joins and remote picks')

      // Real-server 8-player colour stability: 8 players join -> 8 unique slots 0..7; 1 leaves & 1 joins ->
      // no two share a colour and nobody else's colour changes in lobby, in a game, and in results!
      const readColors = async (rowSel, barSel, where = 'backgroundColor') => page.run(`(() => Object.fromEntries(
        [...document.querySelectorAll(${JSON.stringify(rowSel)})].map(el => [
          el.getAttribute('data-player-id'),
          {
            slot: Number(el.getAttribute('data-color-slot')),
            bg: getComputedStyle(el.querySelector(${JSON.stringify(barSel)}))[${JSON.stringify(where)}],
          }
        ])
      ))()`)

      const lobbyBefore = await readColors('.tv-roster-chip', '.tv-roster-color')
      assert.equal(Object.keys(lobbyBefore).length, 8)
      assert.deepEqual(Object.values(lobbyBefore).map(v => v.slot).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7])
      assert.equal(new Set(Object.values(lobbyBefore).map(v => v.bg)).size, 8)

      const leavingBot = bots[3]
      const freedSlot = lobbyBefore[leavingBot.playerId].slot
      server.botDispatch(leavingBot, { type: 'leave' })
      const newcomerBot = server.addBotPlayer({ name: 'Newcomer-9' })
      await page.until(`document.body.innerText.includes('Newcomer-9') && document.querySelectorAll('.tv-roster-chip').length === 8`)

      const lobbyAfter = await readColors('.tv-roster-chip', '.tv-roster-color')
      assert.equal(Object.keys(lobbyAfter).length, 8)
      assert.deepEqual(Object.values(lobbyAfter).map(v => v.slot).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7])
      assert.equal(new Set(Object.values(lobbyAfter).map(v => v.bg)).size, 8)
      for (const [pid, before] of Object.entries(lobbyBefore)) {
        if (pid === leavingBot.playerId) continue
        assert.deepEqual(lobbyAfter[pid], before, `lobby colour for ${pid} must not change when another player leaves/joins`)
      }
      assert.equal(lobbyAfter[newcomerBot.playerId].slot, freedSlot, 'newcomer takes the freed colour slot')

      // Start Color Splash -> how-to waiting: true shows "Waiting for everyone to come back" -> then play!
      const activeBots = bots.filter(b => b !== leavingBot).concat(newcomerBot)
      server.hub.dispatch({ type: 'operator-start', game: 'splash', stage: server.getRoom().getState().stageNumber })
      await page.until(`document.getElementById('stage').getAttribute('data-screen') === 'how-to'`)
      server.advanceTime(14_000)
      for (const b of activeBots) {
        server.hub.dispatch({ type: 'disconnect', tokenHash: b.tokenHash, connectionId: b.connectionId })
      }
      server.advanceTime(1_000)
      await page.until(`document.body.innerText.includes('Waiting for everyone to come back')`, 'how-to waiting message on TV')
      for (const b of activeBots) {
        server.hub.dispatch({ type: 'connect', tokenHash: b.tokenHash, connectionId: b.connectionId })
      }
      await page.until(`document.querySelectorAll('.strip-player').length === 8`, 'in-game player strip with 8 players')

      // In a game: exact same 8 distinct colours, nobody changed!
      const inGameColors = await readColors('.strip-player', '.strip-color')
      assert.deepEqual(inGameColors, lobbyAfter, 'in-game player strip colours must match lobby colours exactly')

      // Finish Color Splash -> Results: exact same 8 distinct colours, no host crown, no blinking scores, no "Take turns!"
      server.advanceTime(15_000)
      await page.until(`document.querySelectorAll('.standing-row').length === 8`)
      assert.equal(await page.run(`document.querySelectorAll('.standing-crown').length`), 0, 'host crown must not appear in results')
      const resultsColors = await readColors('.standing-row', '.standing-disc', 'borderTopColor')
      assert.deepEqual(resultsColors, lobbyAfter, 'results colours must match lobby and in-game colours exactly')
      assert.equal(await page.run(`document.body.innerText.includes('Take turns!')`), false, 'no Take turns! in results')

      // Mark standing rows, rename a player -> same DOM rows stay, zero blink animation!
      await page.run(`[...document.querySelectorAll('.standing-row')].forEach(r => { r.__kept = true })`)
      server.botDispatch(bots[1], { type: 'set-name', name: 'RenamedOne' })
      await page.until(`document.body.innerText.includes('RenamedOne')`)
      assert.equal(await page.run(`[...document.querySelectorAll('.standing-row')].every(r => r.__kept === true)`), true, 'standing rows must update in place without rebuilding/blinking')
      assert.equal(await page.run(`getComputedStyle(document.querySelector('.standing-row')).animationName`), 'none')
      assert.equal(await page.run(`document.body.innerText.includes('Take turns!')`), false, 'no Take turns! even at 8/8 in results')

      // No-points game (Who's Most Likely To) with 8 players + 40-char titles + longest names at 1280x720:
      // prize title (.standing-note) is the biggest bold light text in each row, zero cut names/titles, inside 5% safe zone!
      server.hub.dispatch({ type: 'choose', game: 'likely' })
      server.hub.dispatch({ type: 'operator-start', game: 'likely', stage: server.getRoom().getState().stageNumber })
      server.advanceTime(15_000)
      server.advanceTime(15_000)
      await page.until(`document.querySelector('.standings-list.is-no-points') && document.querySelectorAll('.standing-row').length === 8`)
      const npCheck = await page.run(`(() => {
        const minX = 1280 * 0.05 - 0.5, maxX = 1280 * 0.95 + 0.5
        const minY = 720 * 0.05 - 0.5, maxY = 720 * 0.95 + 0.5
        const badBounds = []
        const walk = document.createTreeWalker(document.getElementById('stage'), NodeFilter.SHOW_TEXT)
        let n
        while ((n = walk.nextNode())) {
          if (!n.nodeValue || !n.nodeValue.trim()) continue
          const el = n.parentElement
          if (!el || el.closest('[hidden]') || el.closest('.sr-only')) continue
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) continue
          if (r.left < minX || r.right > maxX || r.top < minY || r.bottom > maxY) badBounds.push(n.nodeValue.trim().slice(0, 20))
        }
        const note = document.querySelector('.standing-note')
        const name = document.querySelector('.standing-name')
        return {
          noteFs: parseFloat(getComputedStyle(note).fontSize),
          nameFs: parseFloat(getComputedStyle(name).fontSize),
          noteColor: getComputedStyle(note).color,
          noteWeight: Number(getComputedStyle(note).fontWeight),
          noteAboveName: note.getBoundingClientRect().top < name.getBoundingClientRect().top,
          cutNames: [...document.querySelectorAll('.standing-name')].filter(e => e.scrollWidth > e.clientWidth + 1).length,
          cutNotes: [...document.querySelectorAll('.standing-note')].filter(e => e.scrollHeight > e.clientHeight + 2).length,
          badBounds,
          hasPtsOrPlace: /#\\d|\\bpts\\b/.test(document.body.innerText),
        }
      })()`)
      assert.ok(npCheck.noteFs > npCheck.nameFs && npCheck.nameFs >= 24, `prize title (${npCheck.noteFs}px) must be larger than name (${npCheck.nameFs}px >= 24px)`)
      assert.equal(npCheck.noteColor, 'rgb(255, 214, 142)')
      assert.ok(npCheck.noteWeight >= 700)
      assert.equal(npCheck.noteAboveName, true)
      assert.equal(npCheck.cutNames, 0)
      assert.equal(npCheck.cutNotes, 0)
      assert.deepEqual(npCheck.badBounds, [])
      assert.equal(npCheck.hasPtsOrPlace, false)
    }
  }
})
