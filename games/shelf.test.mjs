// The shelf with more games than fit on one screen, and the moment before a game, both from game.json alone.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { HOW_TO_MS } from './how-to.mjs'
import { startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR, loadModules, validateManifest } from './modules.mjs'
import Screen from './screen/screen.js'
import { createGames } from './registry.mjs'
import { MAX_SEATS } from './room.mjs'
import { defaultSettings } from './settings.mjs'
import { HOW_TO_MOVES, againOf, byPlace, factsOf, howToPictures, playedOnce } from './shelf.mjs'
import { openBrowser as startBrowser } from './test-browser.mjs'
import { SIX_MORE, openDrawnTv, writeTestGames } from './test-games.mjs'

async function openBrowser(t) {
  const browser = await startBrowser(t)
  if (browser && process.env.HAFA_TEST_LIFECYCLE) {
    for (const [pid, reason] of [[process.pid, 'Games shelf fixture'], [browser.pid, 'Games shelf headless Chromium']]) {
      execFileSync('dev-lifecycle', ['claim', 'process', String(pid), '--session', process.env.HAFA_TEST_LIFECYCLE, '--reason', reason])
    }
  }
  return browser
}

const EIGHTEEN = [
  'coconut', 'match', 'splash', 'kites',
  'canoe', 'sumo', 'draw', 'charades', 'photo', 'lanterns', 'mangoes', 'relay', 'turtles',
  'fake', 'imposter', 'likely', 'year', 'whispers',
]
const openShelf = async (t, options) => {
  const server = await startFixtureServer({ moduleDirs: [writeTestGames(t, { more: SIX_MORE })], restartDelayMs: null, ...options })
  t.after(() => server.close())
  return server
}

test('every screen gets the games by group, then by their own number, and then by title', async t => {
  const server = await openShelf(t)
  const ids = games => games.map(game => game.id)
  server.addBotPlayer()
  const { players } = server.getRoom().getState()
  assert.deepEqual(ids(server.getRoom().view({ role: 'tv' }).setup.games), EIGHTEEN)
  assert.deepEqual(ids(server.getRoom().view({ role: 'player', playerId: players[0].id }).setup.games), EIGHTEEN)

  const twins = await startFixtureServer({
    moduleDirs: [writeTestGames(t, { more: SIX_MORE.map(game => ({ ...game, group: 'grown', order: 5 })) })], restartDelayMs: null,
  })
  t.after(() => twins.close())
  assert.deepEqual(ids(twins.getRoom().view({ role: 'tv' }).setup.games).slice(8, 14), // By title: Kite, Lantern, Mango, Rainy…
    ['kites', 'lanterns', 'mangoes', 'relay', 'turtles', 'whispers'])
})

// Every game in the repo, in the order of the shelf: what it's played with, for how many, and whether it's fun alone.
// Whoever adds a game says it in its game.json, and here once more, after a look at what really happens in the game.
const FACTS = `
mix        camera  1 or 2 at a time    alone
dance      camera  1 or 2 at a time    alone
splat      camera  1 or 2 at a time    alone
pier       camera  1 at a time         alone
bubbles    camera  1 or 2 at a time    alone
crab       camera  1 or 2 at a time    alone
shapes     camera  1 or 2 at a time    alone
bat        camera  1 at a time         alone
leaks      camera  1 or 2 at a time    alone
keeper     camera  1 or 2 at a time    alone
bowling    camera  1 to 6, take turns  alone
quickdraw  camera  1 or 2 at a time    alone
foggy      camera  1 or 2 at a time    alone
silly      camera  1 or 2 at a time    alone
lantern    camera  1 or 2 at a time    alone
coconut    phones  1 to 8 players      alone
match      phones  1 to 8 players
splash     phones  1 to 8 players      alone
reef       phones  1 to 8 players      alone
canoe      phones  1 to 8 players      alone
eels       phones  1 to 8 players      alone
sumo       phones  1 to 8 players      alone
boom       phones  1 to 8 players      alone
ball       phones  1 to 8 players      alone
draw       phones  2 to 8 players
quick      phones  1 to 8 players      alone
charades   phones  2 to 8 players
photo      phones  1 to 8 players
golf       phones  1 to 8 players      alone
fake       phones  3 to 8 players
imposter   phones  3 to 8 players
likely     phones  3 to 8 players
year       phones  1 to 8 players
`

test('every game says what it is played with and by how many, and has a picture', async () => {
  const { modules } = await loadModules([MODULES_DIR])
  const games = [...createGames({ modules }).values()].sort(byPlace)
  const line = ({ id, uses, plays, alone }) => [id.padEnd(10), uses.padEnd(7), plays.padEnd(19), alone ? 'alone' : ''].join(' ').trimEnd()
  assert.equal('\n' + games.map(game => line({ id: game.id, ...factsOf(game, MAX_SEATS) }) + '\n').join(''), FACTS)
  const all = createGames({ modules })
  assert.deepEqual([defaultSettings(all, { hasCamera: true }).chosen, defaultSettings(all).chosen], ['mix', 'match'], 'where the remote begins, with a camera in the house and without')
  const played = { bubbles: [1, 3], sumo: [5, 1], match: [1, 2] }
  assert.deepEqual([true, false].map(hasCamera => defaultSettings(all, { hasCamera, played }).chosen), ['bubbles', 'sumo'], 'and after that at the last game')
  for (const { manifest: { id, icon }, files } of modules) assert.ok(files.phone.has(`/games/${id}/${icon}`) && files.tv.has(`/games/${id}/${icon}`), id)
})

test('what a house plays comes first: the last one, then what it played most, four at most', () => {
  const games = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map(id => [id, {}]))
  const after = text => againOf([...text].reduce(playedOnce, {}), games).join('')
  assert.deepEqual(['', 'a', 'ab', 'aab', 'aabc', 'abcdef', 'ffeeeab'].map(after), ['', 'a', 'ba', 'ba', 'cab', 'fedc', 'befa'])
  assert.deepEqual(againOf({ gone: [9, 9], b: [1, 1] }, games), ['b'], 'a game that is no longer there')
  assert.deepEqual(againOf(null, games), [])
})

test('a game that says it isn’t for the shelf is on no list, also when this house has played it most and last', async t => {
  const [hidden, ...others] = SIX_MORE
  const moduleDir = writeTestGames(t, { more: [hidden, ...others] })
  const path = join(moduleDir, hidden.id, 'game.json')
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), shelf: false }))
  const stateDir = mkdtempSync(join(tmpdir(), 'hs-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const controlDir = join(stateDir, 'c')
  mkdirSync(controlDir, { mode: 0o750 })
  writeFileSync(join(stateDir, 'people.json'), JSON.stringify({ v: 1, people: [], tonight: { at: 0, in: [] }, last: [], played: { [hidden.id]: [99, 99], coconut: [2, 5] } }))

  const house = await startTvServer({ moduleDirs: [moduleDir], config: { stateDir, controlDir } })
  t.after(() => house.close())
  await house.sign('focus')
  house.matched()
  await until(() => house.games.hub.getRoom(), 'the room')
  const room = house.games.hub.getRoom()
  const read = path => new Promise((resolve, reject) => request({ socketPath: house.games.controlSocket, path }, res => {
    let text = ''
    res.on('data', chunk => { text += chunk }).on('end', () => resolve(text))
  }).on('error', reject).end())
  const { setup } = room.view({ role: 'tv' })
  assert.deepEqual([setup.chosen, setup.games.filter(({ again }) => again).map(({ id }) => id)], ['coconut', ['coconut']])
  const shelf = await read('/shelf')
  assert.deepEqual(JSON.parse(shelf).games.filter(({ again }) => again).map(({ id }) => id), ['coconut'])
  assert.ok(setup.games.some(({ id }) => id === others[0].id), 'the others are there')
  for (const [where, text] of Object.entries({ tv: JSON.stringify(setup), shelf, state: await read('/state') })) assert.ok(!text.includes(`"${hidden.id}"`), where)
  assert.equal(house.games.hub.dispatch({ type: 'choose', game: hidden.id }).ok, false)
})

test('a game that has begun is the first on the TV, on the phone and for the family page, and nowhere twice', async t => {
  const server = await openShelf(t, { played: {} })
  const room = server.getRoom()
  server.addBotPlayer()
  const list = role => room.view({ role, playerId: room.getState().players[0].id }).setup.games
  for (const game of ['canoe', 'kites']) {
    for (const type of ['operator-play', 'operator-stop']) {
      assert.equal(server.hub.dispatch({ type, game, stage: room.getState().stageNumber }).ok, true, `${type} ${game}`)
    }
  }
  const order = ['kites', 'canoe', ...EIGHTEEN.filter(id => !['kites', 'canoe'].includes(id))]
  for (const role of ['tv', 'player']) {
    assert.deepEqual(list(role).map(({ id }) => id), order, role)
    assert.deepEqual(list(role).filter(({ again }) => again).map(({ id }) => id), ['kites', 'canoe'], role)
  }
})

test('game.json says the goal, the place on the shelf and the moving drawing', async () => {
  const { modules, rejected } = await loadModules([MODULES_DIR])
  assert.deepEqual(rejected, [])
  for (const { manifest } of modules) {
    assert.ok(manifest.goal.split(/\s+/).length <= 8, `${manifest.id}: a goal is read in one look, so at most 8 words`)
  }

  const base = JSON.parse(readFileSync(new URL('./samples/dots/game.json', import.meta.url)))
  const item = { picture: 'icon.svg', size: 50, x: 50, y: 50, move: 'bob' }
  const check = changes => validateManifest({ ...base, ...changes }, 'dots')
  check({ howTo: [item, { ...item, picture: 'coconut', later: true }] })
  const { goal, order, ...without } = base
  for (const bad of [without, { ...base, goal: '' }, { ...base, goal: 'x'.repeat(41) }, { ...base, goal: 'a <b>' }, { ...base, order: 0 }, { ...base, order: '3' }, { ...base, order: 1.5 }]) {
    assert.throws(() => validateManifest(bad, 'dots'), { code: 'bad-manifest' })
  }
  for (const howTo of [null, [], Array(9).fill(item), [null], [{ ...item, move: 'explode' }], [{ ...item, size: 0 }], [{ ...item, x: -1 }],
    [{ ...item, y: '50' }], [{ ...item, later: 1 }], [{ ...item, href: 'x' }], [{ ...item, picture: 'not-there' }],
    [{ ...item, picture: 'other.svg' }], [{ ...item, picture: '../art/coconut' }], [{ ...item, picture: 'https://example.test/a.svg' }]]) {
    assert.throws(() => check({ howTo }), { code: 'bad-manifest' }, JSON.stringify(howTo))
  }

  assert.deepEqual(howToPictures({ id: 'dots', icon: 'art/me.svg', howTo: [{ ...item, picture: 'art/me.svg' }, { ...item, picture: 'coconut', later: true }] }), [
    { src: '/games/dots/art/me.svg', size: 50, x: 50, y: 50, move: 'bob' },
    { src: '/art/coconut.svg', size: 50, x: 50, y: 50, move: 'bob', later: true },
  ])
  assert.deepEqual(howToPictures({ id: 'dots', icon: 'icon.svg' }).map(({ src }) => src), ['/art/how-phone-tap.svg', '/games/dots/icon.svg', '/art/how-thumb.svg'], 'a phone, with a thumb on it')
  for (const file of ['./public/app.css', './screen/screen.css']) {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8')
    for (const move of HOW_TO_MOVES) if (move !== 'still') assert.match(css, new RegExp(`\\.howto-move-${move} \\{ animation`), `${file} ${move}`)
  }
})

test('a long group goes into lines of four', () => {
  const sizes = n => Screen.wallLines(Array(n).fill({})).map(line => line.length)
  assert.deepEqual([0, 1, 4, 5, 11].map(sizes), [[], [1], [4], [4, 1], [4, 4, 3]])
})

test('eighteen games on the TV: the remote reaches each one, and it is whole on the screen', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await openShelf(t)
  server.addBotPlayer({ name: 'Tasi' })
  const view = server.getRoom().view({ role: 'tv' })
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const page = await openDrawnTv(browser, server, { width, height })
    await page.run(`(() => {
      window.cut = id => {
        const wall = document.querySelector('.tv-wall-window').getBoundingClientRect()
        const tile = document.querySelector('[data-game-id="' + id + '"]')
        const box = tile.getBoundingClientRect()
        const title = tile.querySelector('.tv-wall-title')
        return box.top < wall.top - 1 || box.bottom > wall.bottom + 1 || box.right > innerWidth * 0.95 + 1 || title.scrollHeight > title.clientHeight + 2
      }
    })()`)
    await page.run(`show(${JSON.stringify(view)})`)
    const more = `!document.querySelector('.tv-wall-more').hidden`
    assert.equal(await page.run(more), true, 'it says that there are more games below')

    // To the first one, and then through all of them, line by line.
    const press = async key => {
      await page.run(`remote.handleKey({ key: 'Arrow${key}', keyCode: ${{ Left: 37, Up: 38, Right: 39, Down: 40 }[key]} })`)
      return page.run('remote.getFocusKey()')
    }
    const lines = [0, 4, 8, 12, 16].map(at => EIGHTEEN.slice(at, at + 4))
    for (let n = 0; n < 5; n++) await press('Up')
    assert.match(await press('Down'), /^game:/) // Above them is the row of filters.
    for (let n = 0; n < 5; n++) await press('Left')
    const seen = []
    for (const line of lines) {
      for (const id of line) {
        const at = (await page.run('remote.getFocusKey()')).slice(5)
        seen.push(at)
        assert.equal(await page.run(`cut('${at}')`), false, `${width}: ${at} is cut off`)
        if (id !== line.at(-1)) await press('Right')
      }
      for (let n = 0; n < line.length; n++) await press('Left')
      await press('Down')
    }
    assert.deepEqual(seen, EIGHTEEN)
    await page.until(`!(${more})`, `${width}: nothing more below`, 5_000) // The mark goes once the wall has come to rest.

    // Chosen on a phone: the wall goes there, and nothing takes the remote's place away.
    await page.run(`show(${JSON.stringify({ ...view, setup: { ...view.setup, chosen: 'coconut' } })})`)
    assert.equal(await page.run(`cut('coconut')`), false)
  }
})

test('eighteen games on a phone: two beside each other, nothing cut, and big enough for a thumb', { timeout: 60_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await openShelf(t, { howToMs: HOW_TO_MS })
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await page.until(`document.querySelectorAll('.phone-wall-tile').length === 18`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.phone-wall-tile')].map(tile => tile.dataset.gameId)`), EIGHTEEN)
  for (const [width, inLine] of [[430, 2], [390, 2], [320, 2]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 740, deviceScaleFactor: 1, mobile: true })
    const { first, bad, wide } = await page.run(`(() => {
      const tiles = [...document.querySelectorAll('.phone-wall-tile')]
      const boxes = tiles.map(tile => tile.getBoundingClientRect())
      return {
        first: boxes.filter(box => box.top === boxes[4].top).length,
        bad: tiles.filter((tile, n) => tile.scrollWidth > tile.clientWidth || boxes[n].width < 88 || boxes[n].height < 88).map(tile => tile.textContent),
        wide: document.documentElement.scrollWidth > innerWidth,
      }
    })()`)
    assert.deepEqual([first, bad, wide], [inLine, [], false], `${width}`)
  }

  // The moment before a game no page knows by name.
  server.hub.dispatch({ type: 'choose', game: 'kites' })
  server.hub.dispatch({ type: 'operator-start', game: 'kites', stage: server.getRoom().getState().stageNumber })
  await page.until(`document.querySelector('.howto-pictures')`)
  await page.until(`[...document.querySelectorAll('.howto-pictures img')].filter(img => img.naturalWidth > 0).length === 3`)
  assert.equal(await page.run(`document.querySelector('.howto-phone-goal').textContent`), 'Kite Tangle: try it!')
  assert.equal(await page.run(`document.querySelectorAll('.howto-pictures img')[1].getAttribute('src')`), '/games/kites/icon.svg')
})

// All games there are, and a camera game chosen, as in a house that has one.
async function openAll(t) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ restartDelayMs: null })
  t.after(() => server.close())
  server.hub.dispatch({ type: 'choose', game: 'mix', ahead: true })
  return { browser, server }
}

test('all games on the TV: two parts, one row of filters, and the try-out first', { timeout: 60_000 }, async t => {
  const all = await openAll(t)
  if (!all) return
  const { browser, server } = all
  server.addBotPlayer({ name: 'Tasi' })
  const view = server.getRoom().view({ role: 'tv' })
  const page = await openDrawnTv(browser, server, { width: 1280, height: 720 })
  // What the house has just played comes before the two parts, and isn't in them a second time.
  const again = view.setup.games.map(game => ({ ...game, ...(['pier', 'sumo'].includes(game.id) && { again: true }) }))
  await page.run(`show(${JSON.stringify({ ...view, setup: { ...view.setup, games: again.sort((a, b) => Boolean(b.again) - Boolean(a.again)) } })})`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.tv-wall-group')].map(part => [part.querySelector('.tv-wall-group-label').textContent, part.querySelectorAll('.tv-wall-tile').length])`),
    [['Again?', 2], ['Move: uses the camera', 14], ['Phones: no camera', 17]]) // All there are in the folder, and Lantern Run too.
  assert.match(await page.run(`document.querySelector('[data-game-id="sumo"]').getAttribute('aria-label')`), /^Crab Sumo, [^,]+, played on phones, 1 to 8 players/)
  const show = chosen => page.run(`show(${JSON.stringify(view)}); show(${JSON.stringify({ ...view, setup: { ...view.setup, chosen } })})`)
  const press = async (...keys) => {
    for (const key of keys) await page.run(`remote.handleKey(${JSON.stringify(key === 'OK' ? { key: 'Enter', keyCode: 13 } : { key: 'Arrow' + key, keyCode: { Left: 37, Up: 38, Right: 39, Down: 40 }[key] })})`)
    return page.run('remote.getFocusKey()')
  }
  const ids = () => page.run(`[...document.querySelectorAll('.tv-wall-tile')].map(tile => tile.dataset.gameId)`)
  const games = has => view.setup.games.filter(has).map(game => game.id)
  await show('dance')
  assert.equal(await page.run('remote.getFocusKey()'), 'game:dance', 'an explicit choice keeps focus even when it is not first')
  assert.deepEqual(await ids(), games(() => true))
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.tv-wall-group-label')].map(node => [node.textContent, node.querySelectorAll('svg').length])`),
    [['Move: uses the camera', 1], ['Phones: no camera', 1]])

  // One line, nothing cut, letters that can be read from the couch.
  const filters = await page.run(`(() => {
    const all = document.querySelector('.tv-wall-filter').getBoundingClientRect()
    const row = document.querySelector('.tv-wall-filters')
    return [...document.querySelectorAll('.tv-wall-filter')].filter(node => !node.hidden).map(node => {
      const box = node.getBoundingClientRect()
      return { text: node.textContent, fits: box.top === all.top && row.scrollWidth <= row.clientWidth && node.scrollWidth <= node.clientWidth, size: parseFloat(getComputedStyle(node).fontSize) }
    })
  })()`)
  assert.deepEqual(filters, ['All', 'Camera', 'Phones', 'Kids'].map(text => ({ text, fits: true, size: 24 })))
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.tv-wall-tile')].filter(tile => {
    const lines = [tile.querySelector('.tv-wall-count'), tile.querySelector('.tv-wall-reason:not([hidden])')].filter(Boolean)
    return !tile.querySelector(':scope > svg') || lines.some(line => !line.offsetHeight || !line.textContent || line.scrollWidth > line.clientWidth + 1 || parseFloat(getComputedStyle(line).fontSize) < 24)
  }).map(tile => tile.textContent)`), [], 'every tile has its mark and how many play')
  const lines = id => page.run(`[...document.querySelectorAll('[data-game-id="${id}"] .tv-wall-count, [data-game-id="${id}"] .tv-wall-reason')].filter(node => node.offsetHeight).map(node => node.textContent)`)
  assert.deepEqual([await lines('charades'), await lines('photo')], [['2 to 8'], ['1 to 8', 'Needs photos']], 'too few players is said by the count, and what else is missing below it')
  await show('mix')
  const spoken = id => page.run(`document.querySelector('[data-game-id="${id}"]').getAttribute('aria-label')`)
  assert.equal(await spoken('mix'), 'Party Mix, chosen, Copy the move and keep your coconuts!, uses the camera, 1 or 2 at a time')
  assert.match(await spoken('coconut'), /^Coconut Catch, [^,]+, played on phones, 1 to 8 players/)
  assert.equal(await page.run(`document.querySelector('.tv-action-head').textContent`), 'Party MixCopy the move and keep your coconuts!')

  // With Play and Settings beside it, as on the TV itself, nothing of what one does is cut.
  await page.run(`(() => {
    const node = id => document.getElementById(id)
    node('stage').setAttribute('data-mode', 'tv')
    window.remote = HafaGameScreen.createScreenRenderer({
      stageEl: node('stage'), screenRoot: node('screen-root'), headerContext: node('header-context'), roundPill: node('round-pill'),
      cornerQrEl: node('corner-qr'), cornerQrCanvas: node('corner-qr-canvas'), cornerQrCode: node('corner-qr-code'),
    }, { onSignal() {} })
  })()`)
  for (const { id, goal } of view.setup.games) {
    await show(id)
    assert.deepEqual(await page.run(`(node => [node.textContent, node.scrollWidth - node.clientWidth])(document.querySelector('.tv-action-goal'))`), [goal, 0], id)
  }
  await show('mix')

  // Down from the filters is always the first game. OK on one shows its games and leaves the ring there.
  assert.equal(await press('Up'), 'filter:all')
  assert.equal(await press('Right'), 'filter:camera')
  assert.equal(await press('Down'), 'game:mix')
  for (const [n, id, has] of [[1, 'camera', game => game.uses === 'camera'], [2, 'phones', game => game.uses === 'phones'],
    [3, 'little', game => game.group === 'little']]) {
    while (!(await page.run('remote.getFocusKey()')).startsWith('filter:')) await press('Up')
    await press(...Array(5).fill('Left'), ...Array(n).fill('Right'))
    assert.equal(await press('OK'), 'filter:' + id)
    assert.deepEqual(await ids(), games(has), id)
    assert.equal(await page.run(`document.querySelectorAll('.tv-wall-filter[aria-pressed="true"]').length`), 1)
    assert.equal(await press('Down'), 'game:' + games(has)[0], id)
  }

  // It stays, whoever chooses what, and the ring where somebody left it. Play names what's chosen.
  const kids = games(game => game.group === 'little')
  const choose = (chosen, more) => page.run(`show(${JSON.stringify({ ...view, ...more, setup: { ...view.setup, chosen } })})`)
  const now = async () => [await ids(), await page.run(`document.querySelector('.tv-wall-filter[aria-pressed="true"]').textContent`), await page.run('remote.getFocusKey()')]
  await press('Right')
  await choose('golf')
  assert.deepEqual(await now(), [kids, 'Kids', 'game:' + kids[1]])
  assert.ok(await page.run(`[...document.querySelectorAll('.tv-action-bar button')].some(node => node.textContent === 'Play Island Mini Golf')`))
  // A game that is there takes the ring along, as before.
  await choose(kids[2])
  assert.equal(await page.run('remote.getFocusKey()'), 'game:' + kids[2])

  // The same after a game, with the ring on the first one there is.
  await choose('golf')
  server.hub.dispatch({ type: 'choose', game: 'golf', ahead: true })
  const start = server.hub.dispatch({ type: 'operator-start', game: 'golf', stage: server.getRoom().getState().stageNumber })
  assert.equal(start.ok, true)
  await page.run(`show(${JSON.stringify(server.getRoom().view({ role: 'tv' }))})`)
  assert.equal(await page.run(`document.querySelector('.tv-wall-filter')`), null, 'a game is on')
  await choose('golf')
  assert.deepEqual(await now(), [kids, 'Kids', 'game:' + kids[0]])
  assert.equal(await page.run(`document.querySelector('.tv-action-title').textContent`), view.setup.games.find(game => game.id === kids[0]).title, 'the bar is about where the ring is')

  // Letters twice as big: still one line with nothing cut, and the row goes along with the ring.
  await page.run(`document.querySelectorAll('.tv-wall-filter').forEach(node => { node.style.fontSize = '48px' })`)
  assert.equal(await page.run(`(row => row.scrollWidth > row.clientWidth)(document.querySelector('.tv-wall-filters'))`), true, 'more than fits')
  await press('Up', ...Array(5).fill('Left'))
  for (let n = 0; n < 4; n++) {
    assert.deepEqual(await page.run(`(() => {
      const row = document.querySelector('.tv-wall-filters')
      const chips = [...row.children]
      const [box, ring] = [row, row.querySelector('.is-focused')].map(node => node.getBoundingClientRect())
      return {
        lines: new Set(chips.map(node => node.getBoundingClientRect().top)).size,
        cut: chips.filter(node => {
          const words = document.createRange() // A button says nothing of words that stick out.
          words.selectNodeContents(node)
          const [inside, box] = [words, node].map(it => it.getBoundingClientRect())
          return inside.left < box.left || inside.right > box.right || inside.top < box.top || inside.bottom > box.bottom
        }).map(node => node.textContent),
        seen: ring.left >= box.left + 4 && ring.right <= box.right - 4,
      }
    })()`), { lines: 1, cut: [], seen: true }, `filter ${n}`)
    await press('Right')
  }

  // Only a filter that has no game any more gives way to all of them, and a ring on it goes to All.
  assert.equal(await page.run('remote.getFocusKey()'), 'filter:little')
  await page.run(`document.querySelector('.tv-wall-filter.is-focused').focus()`)
  await page.run(`show(${JSON.stringify({ ...view, setup: { ...view.setup, chosen: 'golf', games: view.setup.games.filter(game => game.group !== 'little') } })})`)
  assert.deepEqual(await now(), [games(game => game.group !== 'little'), 'All', 'filter:all'])
  assert.equal(await page.run(`document.activeElement.textContent`), 'All')
})

test('all games on a phone: filters in one line at every size, a spoken name for each card, and by keyboard', { timeout: 60_000 }, async t => {
  const all = await openAll(t)
  if (!all) return
  const { browser, server } = all
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelectorAll('.phone-wall-tile').length > 30`)
  const games = server.getRoom().view({ role: 'tv' }).setup.games
  const seen = () => page.run(`[...document.querySelectorAll('.phone-wall-tile')].filter(tile => tile.offsetHeight).map(tile => tile.dataset.gameId)`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.phone-wall-group-label')].map(node => node.textContent)`), ['Move: uses the camera', 'Phones: no camera'])
  const spoken = id => page.run(`document.querySelector('[data-game-id="${id}"]').getAttribute('aria-label')`)
  assert.equal(await spoken('mix'), 'Party Mix, chosen, Copy the move and keep your coconuts!, uses the camera, 1 or 2 at a time')
  assert.equal(await spoken('charades'), 'Charades, Act the word on your phone. No talking!, played on phones, 2 to 8 players, 1 more person needed')
  const lines = id => page.run(`[...document.querySelectorAll('[data-game-id="${id}"] .phone-wall-plays, [data-game-id="${id}"] .phone-wall-reason')].filter(node => node.offsetHeight).map(node => node.textContent)`)
  assert.deepEqual([await lines('charades'), await lines('photo')], [['2 to 8 players'], ['1 to 8 players', 'Needs photos']], 'too few players is said by the count, and what else is missing below it')

  for (const [width, height, size] of [[320, 568, 100], [390, 844, 100], [844, 390, 100], [1280, 800, 100], [390, 844, 200]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 1000 })
    const bad = await page.run(`(() => {
      document.documentElement.style.fontSize = '${size}%'
      const chips = [...document.querySelectorAll('.phone-filter')]
      const boxes = chips.map(chip => chip.getBoundingClientRect())
      const tiles = [...document.querySelectorAll('.phone-wall-tile')]
      return {
        lines: new Set(boxes.map(box => box.top)).size,
        small: boxes.filter(box => box.height < 44 || box.width < 44).length,
        cut: [...chips, ...tiles].filter(node => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight + 1).map(node => node.textContent),
        wide: document.documentElement.scrollWidth > innerWidth,
      }
    })()`)
    assert.deepEqual(bad, { lines: 1, small: 0, cut: [], wide: false }, `${width}x${height} at ${size} %`)
  }

  // With the keyboard: the last one comes out from behind the edge, and Enter shows its games.
  await page.run(`document.querySelector('.phone-filter').focus()`)
  for (let n = 0; n < 3; n++) await page.key('Tab')
  assert.equal(await page.run(`document.activeElement.textContent`), 'Kids')
  await page.key('Enter')
  await page.until(`document.activeElement.getAttribute('aria-pressed') === 'true'`)
  assert.deepEqual(await seen(), games.filter(game => game.group === 'little').map(game => game.id))
  assert.ok(await page.run(`(box => box.left >= 0 && box.right <= innerWidth)(document.activeElement.getBoundingClientRect())`))
  server.addBotPlayer({ name: 'Kiko' })
  await page.until(`document.querySelector('[data-game-id="fake"]').getAttribute('aria-label').endsWith('1 more person needed')`)
  assert.equal((await seen()).length, games.filter(game => game.group === 'little').length, 'somebody who comes in changes nothing about it')

  // Another phone only sees the chosen one, without a heading over it.
  const guest = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await guest.until(`document.querySelector('.avatar-tile:not([disabled])')`)
  await guest.run(`document.querySelector('.avatar-tile:not([disabled])').click()`)
  await guest.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.guest-chosen-facts')?.textContent`)
  assert.deepEqual(await guest.run(`(facts => [facts.querySelector('[role="img"]').getAttribute('aria-label'), facts.textContent])(document.querySelector('.guest-chosen-facts'))`),
    ['uses the camera', '1 or 2 at a time'])
})
