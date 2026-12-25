// The shelf with more games than fit on one screen, and the moment before a game, both from game.json alone.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { HOW_TO_MS } from './how-to.mjs'
import { MODULES_DIR, loadModules, validateManifest } from './modules.mjs'
import Screen from './screen/screen.js'
import { HOW_TO_MOVES, howToPictures } from './shelf.mjs'
import { openBrowser } from './test-browser.mjs'
import { SIX_MORE, writeTestGames } from './test-games.mjs'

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
  assert.equal(howToPictures({ id: 'dots', icon: 'icon.svg' })[0].src, '/games/dots/icon.svg')
  for (const file of ['./public/app.css', './screen/screen.css']) {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8')
    for (const move of HOW_TO_MOVES) if (move !== 'still') assert.match(css, new RegExp(`\\.howto-move-${move} \\{ animation`), `${file} ${move}`)
  }
})

test('a long group goes into even lines of at most five', () => {
  const sizes = n => Screen.wallLines(Array(n).fill({})).map(line => line.length)
  assert.deepEqual([1, 5, 6, 7, 9, 10, 11, 13].map(sizes), [[1], [5], [3, 3], [4, 3], [5, 4], [5, 5], [4, 4, 3], [5, 4, 4]])
})

test('eighteen games on the TV: the remote reaches each one, and it is whole on the screen', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await openShelf(t)
  server.addBotPlayer({ name: 'Tasi' })
  const view = server.getRoom().view({ role: 'tv' })
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const page = await browser.page({ width, height, url: 'about:blank' })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.EventSource' }) // Only the views from here.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }) // The wall is there at once.
    await page.send('Page.navigate', { url: `${server.screenUrl}/` })
    await page.until('window.HafaGameScreen && document.getElementById("stage")')
    await page.run(`(() => {
      const node = id => document.getElementById(id)
      node('stage').classList.add('tv-mode')
      window.remote = HafaGameScreen.createScreenRenderer({
        stageEl: node('stage'), screenRoot: node('screen-root'), headerContext: node('header-context'), roundPill: node('round-pill'),
        cornerQrEl: node('corner-qr'), cornerQrCanvas: node('corner-qr-canvas'), cornerQrCode: node('corner-qr-code'),
      }, {})
      window.show = view => remote.setView(view)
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
    const lines = [EIGHTEEN.slice(0, 4), EIGHTEEN.slice(4, 9), EIGHTEEN.slice(9, 13), EIGHTEEN.slice(13)]
    for (let n = 0; n < 5; n++) await press('Up')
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
    assert.equal(await page.run(more), false)

    // Chosen on a phone: the wall goes there, and nothing takes the remote's place away.
    await page.run(`show(${JSON.stringify({ ...view, setup: { ...view.setup, chosen: 'coconut' } })})`)
    assert.equal(await page.run(`cut('coconut')`), false)
  }
})

test('eighteen games on a phone: three beside each other, nothing cut, and big enough for a thumb', { timeout: 60_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await openShelf(t, { howToMs: HOW_TO_MS })
  const page = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await page.until(`document.querySelector('.avatar-tile')`)
  await page.run(`document.querySelector('.avatar-tile').click()`)
  await page.until(`document.querySelectorAll('.phone-wall-tile').length === 18`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.phone-wall-tile')].map(tile => tile.dataset.gameId)`), EIGHTEEN)
  for (const [width, inLine] of [[390, 3], [360, 3], [320, 2]]) {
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
  await page.until(`[...document.querySelectorAll('.howto-pictures img')].filter(img => img.naturalWidth > 0).length === 4`)
  assert.equal(await page.run(`document.querySelector('.howto-phone-goal').textContent`), 'Kite Tangle: try it!')
  assert.equal(await page.run(`document.querySelector('.howto-pictures img').getAttribute('src')`), '/games/kites/icon.svg')
})
