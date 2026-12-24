// Comprehensive tests for p7.20: choosing among twelve games on the TV and phone,
// join Little player switch, before-each-game how-to, results, TV sound toggle,
// worst-case layouts (2 & 12 games, 24-letter titles, 8 longest names, 320px, tablet,
// 200% text, light/dark, reduced motion, 1280x720 & 1920x1080 5% safe zone >= 24px),
// and the 4 core protections (in-place DOM/focus, stage-bound actions, double-tap guard,
// server-confirmed state).

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { loadContent } from './content.mjs'
import { startFixtureServer } from './fixture-server.mjs'
import { encodeQR } from './qr.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(MODULE_DIR, 'public')
const SCREEN_DIR = join(MODULE_DIR, 'screen')
const LOOK_ICONS_DIR = join(MODULE_DIR, 'look', 'icons')

const content = loadContent()

function loadScreenExports() {
  const sandbox = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(readFileSync(join(SCREEN_DIR, 'screen.js'), 'utf8'), sandbox)
  return sandbox.module.exports
}

function loadAppExports() {
  const sandbox = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(readFileSync(join(PUBLIC_DIR, 'app.js'), 'utf8'), sandbox)
  return sandbox.module.exports
}

// Test-only 12-game registry using all 12 real titles and icons from games/look/icons/*.svg
const TWELVE_GAMES = [
  { id: 'coconut', title: 'Coconut Catch', group: 'little', min: 1, max: 8, icon: '/games/coconut/icon.svg' },
  { id: 'match', title: 'Picture Match-Up', group: 'little', min: 1, max: 8, icon: '/games/match/icon.svg' },
  { id: 'splash', title: 'Color Splash', group: 'little', min: 1, max: 8, icon: '/games/splash/icon.svg' },
  { id: 'canoe', title: 'Canoe Race', group: 'everyone', min: 1, max: 8, icon: '/games/canoe/icon.svg' },
  { id: 'sumo', title: 'Crab Sumo', group: 'everyone', min: 2, max: 8, icon: '/games/sumo/icon.svg' },
  { id: 'draw', title: 'Draw and Guess', group: 'everyone', min: 2, max: 8, icon: '/games/draw/icon.svg' },
  { id: 'charades', title: 'Charades', group: 'everyone', min: 2, max: 8, icon: '/games/charades/icon.svg' },
  { id: 'photo', title: 'Photo Reveal', group: 'everyone', min: 1, max: 8, needs: ['photos'], icon: '/games/photo/icon.svg' },
  { id: 'fake', title: 'Fake Answer', group: 'grown', min: 3, max: 8, icon: '/games/fake/icon.svg' },
  { id: 'imposter', title: 'Imposter', group: 'grown', min: 3, max: 8, icon: '/games/imposter/icon.svg' },
  { id: 'likely', title: "Who's Most Likely To", group: 'grown', min: 3, max: 8, icon: '/games/likely/icon.svg' },
  { id: 'year', title: 'Guess the Year', group: 'grown', min: 1, max: 8, needs: ['photos'], icon: '/games/year/icon.svg' },
]

function makeTwelveGameEntries({ connected = 2, hasPhotos = false, hasWords = true, longTitles = false } = {}) {
  return TWELVE_GAMES.map(g => {
    let why = null
    if (g.needs?.includes('photos') && !hasPhotos) why = 'photos'
    else if (g.needs?.includes('words') && !hasWords) why = 'words'
    else if (connected < g.min) why = 'players'
    const title = longTitles
      ? (g.title + ' Challenge Extra!').slice(0, 24)
      : g.title
    return {
      id: g.id,
      title,
      group: g.group,
      min: g.min,
      max: g.max,
      ok: why === null,
      why,
      icon: g.icon,
    }
  })
}

const SAMPLE_OPTIONS = [
  { key: 'rounds', label: 'Rounds', value: 'three', values: [{ value: 'one', label: '1' }, { value: 'three', label: '3' }, { value: 'five', label: '5' }] },
  { key: 'speed', label: 'Speed', value: 'normal', values: [{ value: 'gentle', label: 'Gentle' }, { value: 'normal', label: 'Normal' }] },
  { key: 'time', label: 'Time', value: 'normal', values: [{ value: 'normal', label: 'Normal' }, { value: 'relaxed', label: 'Relaxed' }] },
]

const LONG_NAMES = [
  'WWWWWWWWWWWW', 'Maximilian W', 'ChristopherM', 'BartholomewJ',
  'Guadalupe-12', 'Kamehameha-9', 'Constantine8', 'Alexandria-7',
]

function makePlayers(n, { awayIdx = -1 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`,
    avatar: `avatar-${String(i + 1).padStart(2, '0')}`,
    name: LONG_NAMES[i],
    score: (n - i) * 350,
    isHost: i === 0,
    connected: i !== awayIdx,
    away: i === awayIdx,
  }))
}

async function startTwelveGameHarnessServer(t) {
  const icons = new Map()
  for (const g of TWELVE_GAMES) {
    icons.set(g.id, readFileSync(join(LOOK_ICONS_DIR, `${g.id}.svg`)))
  }
  const tvHtml = readFileSync(join(SCREEN_DIR, 'tv.html'), 'utf8')
    .replace('<script src="/screen/tv.js" defer></script>', '')
  const screenJs = readFileSync(join(SCREEN_DIR, 'screen.js'), 'utf8')
  const screenCss = readFileSync(join(SCREEN_DIR, 'screen.css'), 'utf8')
  const panelHostJs = readFileSync(join(MODULE_DIR, 'panel-host.js'), 'utf8')
  const phoneHtml = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8')
  const appJs = readFileSync(join(PUBLIC_DIR, 'app.js'), 'utf8')
  const appCss = readFileSync(join(PUBLIC_DIR, 'app.css'), 'utf8')

  const phoneListeners = new Set()
  let phoneState = { open: true, status: 'unjoined', full: false }
  let phoneRoomInfo = {
    code: 'BCDF',
    status: 'lobby',
    avatars: [...content.avatars],
    takenAvatars: [],
    full: false,
    seatsLeft: 8,
  }
  const recordedRequests = []
  let failRules = {} // { [commandType]: { status, error } }

  function pushPhoneView(nextView) {
    phoneState = nextView
    const payload = `event: state\ndata: ${JSON.stringify(nextView)}\n\n`
    for (const res of phoneListeners) {
      if (!res.writableEnded) res.write(payload)
    }
  }

  const server = createHttpServer((req, res) => {
    const url = req.url.split('?')[0]
    if (url === '/tv') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(tvHtml)
      return
    }
    if (url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(phoneHtml)
      return
    }
    if (url === '/screen/screen.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(screenJs)
      return
    }
    if (url === '/screen/screen.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
      res.end(screenCss)
      return
    }
    if (url === '/screen/panel-host.js' || url === '/panel-host.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(panelHostJs)
      return
    }
    if (url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(appJs)
      return
    }
    if (url === '/app.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
      res.end(appCss)
      return
    }
    const artMatch = /^\/art\/([a-z0-9-]+)\.svg$/.exec(url)
    if (artMatch && content.art.has(artMatch[1])) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' })
      res.end(content.art.get(artMatch[1]))
      return
    }
    const iconMatch = /^\/games\/([a-z0-9-]+)\/icon\.svg$/.exec(url)
    if (iconMatch && icons.has(iconMatch[1])) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' })
      res.end(icons.get(iconMatch[1]))
      return
    }
    if (url === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      })
      phoneListeners.add(res)
      res.write(`event: connection\ndata: ${JSON.stringify({ connection: 'c-test-1' })}\n\n`)
      res.write(`event: state\ndata: ${JSON.stringify(phoneState)}\n\n`)
      req.on('close', () => phoneListeners.delete(res))
      return
    }
    if (req.method === 'POST' && url.startsWith('/api/')) {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : {}
        recordedRequests.push({ path: url, body: parsed })
        if (url === '/api/session') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(phoneState))
          return
        }
        if (url === '/api/room') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(phoneRoomInfo))
          return
        }
        if (url === '/api/here') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (url === '/api/join') {
          if (failRules.join) {
            res.writeHead(failRules.join.status, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: failRules.join.error }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ playerId: 'p1', avatar: parsed.avatar, isHost: true, connectionId: 'c-test-1' }))
          return
        }
        if (url === '/api/do') {
          const rule = failRules[parsed.type]
          if (rule) {
            res.writeHead(rule.status, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: rule.error }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        res.writeHead(404)
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  t.after(async () => {
    for (const r of phoneListeners) {
      try { r.end() } catch {}
    }
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  return {
    origin: `http://127.0.0.1:${port}`,
    recordedRequests,
    pushPhoneView,
    setPhoneState: v => { phoneState = v },
    setPhoneRoomInfo: v => { phoneRoomInfo = v },
    setFailRules: r => { failRules = r },
  }
}

// ---------------------------------------------------------------------------
// 1. Pure unit tests for setup normalization, groups, signals, goals, sound
// ---------------------------------------------------------------------------
test('p7.20 pure helpers: 2 & 12 games, fixed 3-group order, v1/v2 signals, <=8-word goals, sound fallback', () => {
  const Screen = loadScreenExports()
  const App = loadAppExports()

  // All 12 goal lines <= 8 words
  for (const g of TWELVE_GAMES) {
    const tvGoal = Screen.gameGoalLine(g.id)
    const phGoal = App.gameGoalLine(g.id)
    assert.equal(tvGoal, phGoal)
    const words = tvGoal.trim().split(/\s+/)
    assert.ok(words.length >= 2 && words.length <= 8, `${g.id} goal "${tvGoal}" must be <= 8 words`)
  }
  assert.equal(Screen.HOWTO_MAX_MS, 15000)
  assert.equal(App.HOWTO_MAX_MS, 15000)

  // Safe icon path validator blocks traversal & external URLs
  assert.equal(Screen.safeIconSrc('/games/splash/icon.svg'), '/games/splash/icon.svg')
  assert.equal(Screen.safeIconSrc('../secret.svg'), '')
  assert.equal(Screen.safeIconSrc('https://evil.example/a.svg'), '')
  assert.equal(App.safeIconSrc('/games/canoe/icon.svg'), '/games/canoe/icon.svg')
  assert.equal(App.safeIconSrc('javascript:alert(1)'), '')

  // 12-game canonical grouping in exact design-7 section 4 order (even when shuffled!)
  const shuffled = [...makeTwelveGameEntries({ connected: 2 })].reverse()
  const grouped12 = JSON.parse(JSON.stringify(Screen.groupGames(shuffled)))
  assert.deepEqual(grouped12.map(g => g.id), ['little', 'everyone', 'grown'])
  assert.deepEqual(grouped12[0].games.map(g => g.id), ['coconut', 'match', 'splash'])
  assert.deepEqual(grouped12[1].games.map(g => g.id), ['canoe', 'sumo', 'draw', 'charades', 'photo'])
  assert.deepEqual(grouped12[2].games.map(g => g.id), ['fake', 'imposter', 'likely', 'year'])

  // 2-game wall omits empty third group
  const v1Setup = Screen.normalizeTvSetup({
    players: makePlayers(2),
    setup: { settings: { game: 'match', pack: 'kids', matchLength: 'normal', drawLength: 'once', time: 'normal' }, packs: [{ id: 'kids', title: 'Pictures', kind: 'kids' }] },
  })
  assert.equal(v1Setup.v, 1)
  assert.equal(v1Setup.games.length, 2)
  assert.equal(v1Setup.options.length, 2, 'single-pack Cards row is hidden')
  assert.equal(Screen.signalForChoose(v1Setup, 'draw'), 'Set game draw')
  assert.equal(Screen.signalForOption(v1Setup, 'match', 'time', 'relaxed'), 'Set time relaxed')
  assert.equal(Screen.signalForStart(v1Setup), 'Start game')
  assert.deepEqual(JSON.parse(JSON.stringify(Screen.groupGames(v1Setup.games))).map(g => g.id), ['little', 'everyone'])

  // Socket v2 setup & signals, capped at 3 rows
  const v2Setup = Screen.normalizeTvSetup({
    players: makePlayers(4),
    setup: {
      v: 2,
      chosen: 'splash',
      games: makeTwelveGameEntries({ connected: 4 }),
      options: [
        ...SAMPLE_OPTIONS,
        { key: 'extra', label: 'Ignored 4th', value: 'a', values: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      ],
    },
  })
  assert.equal(v2Setup.v, 2)
  assert.equal(v2Setup.chosen, 'splash')
  assert.equal(v2Setup.options.length, 3, 'at most 3 setting rows')
  assert.equal(Screen.signalForChoose(v2Setup, 'canoe'), 'Choose canoe')
  assert.equal(Screen.signalForOption(v2Setup, 'splash', 'speed', 'gentle'), 'Set splash speed gentle')
  assert.equal(Screen.signalForStart(v2Setup), 'Start')

  // Reasons in words
  assert.equal(Screen.whyNotText({ ok: false, why: 'players', min: 3 }), 'Needs 3 players')
  assert.equal(Screen.whyNotText({ ok: false, why: 'photos', min: 1 }), 'Needs photos')
  assert.equal(Screen.whyNotText({ ok: false, why: 'words', min: 2 }), 'Needs words')

  // Winner line & host display text
  const tied = Screen.resultsWinnerLine({
    standings: [
      { id: 'p1', avatar: 'avatar-01', name: 'Mina', score: 1200, place: 1 },
      { id: 'p2', avatar: 'avatar-02', name: 'Kai', score: 1200, place: 1 },
    ],
  })
  assert.equal(tied.title, 'Mina & Kai tied for 1st!')
  assert.equal(tied.reason, '1200 points')
  assert.equal(App.hostDisplayText({ setup: { hostName: 'Tala' } }), 'Tala (crown) can change it and start.')

  // Sound toggle & graceful browser refusal
  const throwingSound = Screen.createTvSound({
    AudioContext: function () { throw new Error('Audio refused by TV browser') },
  })
  assert.equal(throwingSound.isEnabled(), true)
  assert.equal(throwingSound.play('start'), false)
  assert.equal(throwingSound.toggle(), false)
  assert.equal(throwingSound.isEnabled(), false)
  assert.equal(throwingSound.play('start'), false)
})

// ---------------------------------------------------------------------------
// 2. TV Choosing Wall, Settings, How-To, Results, Sound & Protections in
//    headless Chrome at BOTH 1280x720 AND 1920x1080 (5% safe margins, >= 24px)
// ---------------------------------------------------------------------------
test('TV 1280x720 & 1920x1080: 2 & 12 games, 24-letter titles, 8 max-length players, >=24px, 5% safe zone, arrows/OK, settings, sound, how-to, results, and 4 protections', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }
  const srv = await startTwelveGameHarnessServer(t)

  const roomInfo = { address: 'https://games.example.test:8756/', code: 'BCDF', qr: encodeQR('https://games.example.test:8756/#BCDF') }

  async function auditTvLayout(page, width, height, label) {
    const safeL = width * 0.05 - 0.5
    const safeR = width * 0.95 + 0.5
    const safeT = height * 0.05 - 0.5
    const safeB = height * 0.95 + 0.5
    const audit = await page.run(`(() => {
      const smallFonts = []
      const outOfBounds = []
      for (const el of document.querySelectorAll('#stage *')) {
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[hidden]')) continue
        if (el.classList.contains('modal-backdrop') || el.classList.contains('tv-settings-backdrop')) continue
        const rect = el.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) continue
        let hasText = false
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && n.textContent.trim().length > 0) { hasText = true; break }
        }
        if (hasText && parseFloat(cs.fontSize) < 24) {
          smallFonts.push({ cls: el.className, text: el.textContent.trim().slice(0, 30), fontSize: parseFloat(cs.fontSize) })
        }
        if (el.tagName !== 'svg' && el.tagName !== 'path' && el.tagName !== 'SVG' && el.tagName !== 'PATH') {
          if (rect.left < ${safeL} || rect.right > ${safeR} || rect.top < ${safeT} || rect.bottom > ${safeB}) {
            outOfBounds.push({ cls: el.className, left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) })
          }
        }
      }
      const root = document.getElementById('screen-root')
      const overflow = root.scrollWidth > root.clientWidth + 1 || root.scrollHeight > root.clientHeight + 1
      return { smallFonts, outOfBounds, overflow }
    })()`)
    assert.deepEqual(audit.smallFonts, [], `${label} (${width}x${height}) text < 24px: ${JSON.stringify(audit.smallFonts)}`)
    assert.deepEqual(audit.outOfBounds, [], `${label} (${width}x${height}) outside 5% safe zone: ${JSON.stringify(audit.outOfBounds)}`)
    assert.equal(audit.overflow, false, `${label} (${width}x${height}) screen-root overflow`)
  }

  for (const [w, h] of [[1280, 720], [1920, 1080]]) {
    const tv = await browser.page({ width: w, height: h, url: `${srv.origin}/tv` })
    await tv.until(`Boolean(window.HafaGameScreen && document.getElementById('stage'))`)
    await tv.run(`(() => {
      window.__signals = []
      window.__r = window.HafaGameScreen.createScreenRenderer({
        stageEl: document.getElementById('stage'),
        screenRoot: document.getElementById('screen-root'),
        headerContext: document.getElementById('header-context'),
        roundPill: document.getElementById('round-pill'),
        cornerQrEl: document.getElementById('corner-qr'),
        cornerQrCanvas: document.getElementById('corner-qr-canvas'),
        cornerQrCode: document.getElementById('corner-qr-code'),
        soundBtn: document.getElementById('sound-toggle-btn'),
      }, {
        onSignal: function (sig, meta) { window.__signals.push({ sig: sig, meta: meta }) }
      })
      window.__r.setRoomInfo(${JSON.stringify(roomInfo)})
    })()`)

    // A. 2-game wall with 2 players
    const twoGames = makeTwelveGameEntries({ connected: 2 }).filter(g => g.id === 'match' || g.id === 'draw')
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'lobby', stageNumber: 1, code: 'BCDF', seatsMax: 8,
      players: makePlayers(2),
      setup: { v: 2, chosen: 'match', games: twoGames, options: SAMPLE_OPTIONS },
    })})`)
    await auditTvLayout(tv, w, h, 'tv-lobby-2-games')

    // B. 12-game wall with 24-letter titles, 7 players (QR visible!) and greyed games
    const twelveLong = makeTwelveGameEntries({ connected: 2, hasPhotos: false, longTitles: true })
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'lobby', stageNumber: 2, code: 'BCDF', seatsMax: 8,
      players: makePlayers(7, { awayIdx: 6 }),
      setup: { v: 2, chosen: 'match', games: twelveLong, options: SAMPLE_OPTIONS },
    })})`)
    await auditTvLayout(tv, w, h, 'tv-lobby-12-games-7-players-long-titles')

    // C. 12-game wall with 8 max-length players (full room)
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'lobby', stageNumber: 2, code: 'BCDF', seatsMax: 8,
      players: makePlayers(8, { awayIdx: 7 }),
      setup: { v: 2, chosen: 'splash', games: twelveLong, options: SAMPLE_OPTIONS },
    })})`)
    await auditTvLayout(tv, w, h, 'tv-lobby-12-games-8-players')

    // D. Settings overlay (<= 3 rows)
    await tv.run(`(() => {
      const btn = document.querySelector('[data-focus-key="action:settings"]')
      btn.click()
    })()`)
    assert.equal(await tv.run(`window.__r.isSettingsOpen()`), true)
    assert.equal(await tv.run(`document.querySelectorAll('.tv-set-row').length`), 3)
    await auditTvLayout(tv, w, h, 'tv-settings-3-rows')
    assert.equal(await tv.run(`window.__r.handleBack()`), true, 'Back closes Settings instead of End game modal')
    assert.equal(await tv.run(`window.__r.isSettingsOpen()`), false)

    // E. Before each game: How-to screen (<= 15 s, goal line + moving SVG)
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'how-to', stageNumber: 3, game: 'splash', title: 'Color Splash',
      code: 'BCDF', seatsMax: 8, timeLeftMs: 12000, durationMs: 15000,
      players: makePlayers(7),
      setup: { v: 2, chosen: 'splash', games: twelveLong, options: SAMPLE_OPTIONS },
    })})`)
    await auditTvLayout(tv, w, h, 'tv-howto-splash')
    assert.match(await tv.run(`document.querySelector('.howto-goal').textContent`), /Paint the most floor!/)

    // F. Results: who won and why, 8 players, Play again + Another game
    const p8 = makePlayers(8)
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'results', stageNumber: 4, game: 'splash', title: 'Color Splash',
      code: 'BCDF', seatsMax: 8, players: p8,
      standings: p8.map((p, i) => ({ ...p, place: i + 1 })),
      moment: { text: 'Painted 48% of the floor!', ids: ['p1'] },
      setup: { v: 2, chosen: 'splash', games: twelveLong, options: SAMPLE_OPTIONS },
    })})`)
    await auditTvLayout(tv, w, h, 'tv-results-8-players')
    assert.equal(await tv.run(`window.__r.getFocusKey()`), 'results:again', 'Results focuses Play again by default')

    // G. Results when Play again cannot start -> focus moves to Another game
    const unavailableTwelve = makeTwelveGameEntries({ connected: 1 })
    await tv.run(`window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'results', stageNumber: 5, game: 'fake', title: 'Fake Answer',
      code: 'BCDF', seatsMax: 8, players: makePlayers(1),
      standings: makePlayers(1).map(p => ({ ...p, place: 1 })),
      moment: { text: 'Best fibber!', ids: ['p1'] },
      setup: { v: 2, chosen: 'fake', games: unavailableTwelve, options: SAMPLE_OPTIONS },
    })})`)
    assert.equal(await tv.run(`window.__r.getFocusKey()`), 'results:another', 'Results focuses Another game when Play again cannot start')
  }

  // Now run the 4 TV Protections + Arrows/OK/Sound test at 1280x720!
  const tv = await browser.page({ width: 1280, height: 720, url: `${srv.origin}/tv` })
  await tv.until(`Boolean(window.HafaGameScreen)`)
  const twelve2p = makeTwelveGameEntries({ connected: 2 })
  await tv.run(`(() => {
    window.__signals = []
    window.__r = window.HafaGameScreen.createScreenRenderer({
      stageEl: document.getElementById('stage'),
      screenRoot: document.getElementById('screen-root'),
      headerContext: document.getElementById('header-context'),
      roundPill: document.getElementById('round-pill'),
      cornerQrEl: document.getElementById('corner-qr'),
      cornerQrCanvas: document.getElementById('corner-qr-canvas'),
      cornerQrCode: document.getElementById('corner-qr-code'),
      soundBtn: document.getElementById('sound-toggle-btn'),
    }, {
      onSignal: function (sig, meta) { window.__signals.push({ sig: sig, meta: meta }) }
    })
    window.__r.setRoomInfo(${JSON.stringify(roomInfo)})
    window.__r.setView(${JSON.stringify({
      viewer: 'tv', status: 'lobby', stageNumber: 10, code: 'BCDF', seatsMax: 8,
      players: makePlayers(2),
      setup: { v: 2, chosen: 'match', games: twelve2p, options: SAMPLE_OPTIONS },
    })})
  })()`)

  // Sound toggle: one press turns it off, one press turns it back on
  assert.equal(await tv.run(`window.__r.isSoundEnabled()`), true)
  await tv.run(`document.getElementById('sound-toggle-btn').click()`)
  assert.equal(await tv.run(`window.__r.isSoundEnabled()`), false)
  assert.equal(await tv.run(`document.getElementById('sound-toggle-btn').getAttribute('aria-pressed')`), 'false')
  await tv.run(`document.getElementById('sound-toggle-btn').click()`)
  assert.equal(await tv.run(`window.__r.isSoundEnabled()`), true)

  // Move focus with arrows: match -> ArrowRight -> splash
  assert.equal(await tv.run(`window.__r.getFocusKey()`), 'game:match')
  await tv.run(`window.__r.handleKey({ key: 'ArrowRight', keyCode: 39 })`)
  assert.equal(await tv.run(`window.__r.getFocusKey()`), 'game:splash')

  // PROTECTION 1: Save DOM node for splash tile; player 3 joins AND someone else picks canoe ->
  // highlight MUST NOT move and tile DOM node MUST be identical!
  await tv.run(`window.__savedSplashTile = document.querySelector('[data-game-id="splash"]')`)
  await tv.run(`window.__r.setView(${JSON.stringify({
    viewer: 'tv', status: 'lobby', stageNumber: 10, code: 'BCDF', seatsMax: 8,
    players: makePlayers(3),
    setup: { v: 2, chosen: 'canoe', games: makeTwelveGameEntries({ connected: 3 }), options: SAMPLE_OPTIONS },
  })})`)
  assert.equal(await tv.run(`window.__r.getFocusKey()`), 'game:splash', 'Highlight never moves when someone joins or picks another game')
  assert.equal(await tv.run(`document.querySelector('[data-game-id="splash"]') === window.__savedSplashTile`), true, 'Tile DOM node stays identical in place')

  // PROTECTION 4: Press OK on splash -> emits Choose splash, does NOT mark splash chosen until server confirms!
  await tv.run(`window.__r.handleKey({ key: 'Enter', keyCode: 13 })`)
  assert.equal(await tv.run(`window.__signals.at(-1).sig`), 'Choose splash')
  assert.equal(await tv.run(`document.querySelector('[data-game-id="splash"]').classList.contains('is-chosen')`), false, 'Must not claim chosen before server confirms')
  assert.equal(await tv.run(`document.querySelector('[data-game-id="canoe"]').classList.contains('is-chosen')`), true)

  // Now server confirms splash is chosen -> tile flips to is-chosen
  await tv.run(`window.__r.setView(${JSON.stringify({
    viewer: 'tv', status: 'lobby', stageNumber: 10, code: 'BCDF', seatsMax: 8,
    players: makePlayers(3),
    setup: { v: 2, chosen: 'splash', games: makeTwelveGameEntries({ connected: 3 }), options: SAMPLE_OPTIONS },
  })})`)
  assert.equal(await tv.run(`document.querySelector('[data-game-id="splash"]').classList.contains('is-chosen')`), true)

  // PROTECTION 3: Double-OK on chosen splash starts ONCE and NEVER skips the immediately following How-to screen!
  await tv.run(`window.__signals = []`)
  await tv.run(`window.__r.handleKey({ key: 'Enter', keyCode: 13 })`)
  await tv.run(`window.__r.handleKey({ key: 'Enter', keyCode: 13 })`)
  assert.equal(await tv.run(`window.__signals.length`), 1, 'Double-OK on Lobby sends exactly one Start')
  assert.equal(await tv.run(`window.__signals[0].sig`), 'Start')

  // Server immediately moves to how-to (stage 11); an immediate rapid OK within guard window must NOT skip how-to!
  await tv.run(`window.__r.setView(${JSON.stringify({
    viewer: 'tv', status: 'how-to', stageNumber: 11, game: 'splash', title: 'Color Splash',
    code: 'BCDF', seatsMax: 8, timeLeftMs: 15000, durationMs: 15000,
    players: makePlayers(3),
    setup: { v: 2, chosen: 'splash', games: makeTwelveGameEntries({ connected: 3 }), options: SAMPLE_OPTIONS },
  })})`)
  await tv.run(`window.__r.handleKey({ key: 'Enter', keyCode: 13 })`)
  assert.equal(await tv.run(`window.__signals.length`), 1, 'Immediate OK right after Start must not skip how-to')

  // Greyed-out game (Photo Reveal needs photos) stays in place, greyed, with reason in words, and never starts!
  await tv.run(`window.__r.setView(${JSON.stringify({
    viewer: 'tv', status: 'lobby', stageNumber: 12, code: 'BCDF', seatsMax: 8,
    players: makePlayers(3),
    setup: { v: 2, chosen: 'photo', games: makeTwelveGameEntries({ connected: 3, hasPhotos: false }), options: SAMPLE_OPTIONS },
  })})`)
  await tv.run(`window.__signals = []`)
  assert.equal(await tv.run(`document.querySelector('[data-game-id="photo"]').classList.contains('is-unavailable')`), true)
  assert.match(await tv.run(`document.querySelector('[data-game-id="photo"]').textContent`), /Needs photos/)
  await tv.run(`window.__r.handleKey({ key: 'Enter', keyCode: 13 })`)
  assert.equal(await tv.run(`window.__signals.length`), 0, 'OK on unavailable game must not emit Start')
})

// ---------------------------------------------------------------------------
// 3. Phone Join (Little player), Crown 12-game Wall, Non-Crown Lobby,
//    How-To, Results, Responsive Matrix (320px, tablet, landscape, 200% text,
//    light & dark, reduced motion) & 4 Protections!
// ---------------------------------------------------------------------------
test('Phone matrix (320px, 390px, tablet, landscape, 200% text, light/dark, reduced motion) & all 4 protections + real server Little player', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  // Part A: Real fixture server end-to-end check for Join Little player switch + Crown toggling Little player for anyone!
  const realSrv = await startFixtureServer({ random: mulberry32(77), restartDelayMs: null })
  t.after(() => realSrv.close())
  const realP1 = await browser.page({ width: 390, height: 844, mobile: true, url: `${realSrv.guestUrl}/#${realSrv.getCode()}` })
  await realP1.until(`document.querySelector('[role="switch"]') !== null`)

  // Flip Little player switch ON on join screen, then pick Lion
  await realP1.run(`document.querySelector('.little-switch').click()`)
  assert.equal(await realP1.run(`document.querySelector('.little-switch').getAttribute('aria-checked')`), 'true')
  await realP1.run(`document.querySelector('.avatar-tile').click()`)
  await realP1.until(`document.getElementById('app').getAttribute('data-screen') === 'lobby'`)
  assert.equal(realSrv.getRoom().getState().players[0].little, true, 'Join screen Little player switch persisted on server')

  // Add a second player (adult) and let Crown toggle Little player for player 2!
  const bot2 = realSrv.addBotPlayer({ name: 'Kai' })
  assert.equal(realSrv.getRoom().getState().players[1].little, false)
  await realP1.until(`document.body.innerText.includes('Players (2)')`)
  await realP1.run(`[...document.querySelectorAll('.disclosure-btn')].find(b => b.textContent.includes('Players')).click()`)
  await realP1.until(`document.querySelectorAll('.little-pill-switch').length === 2`)
  await realP1.run(`document.querySelectorAll('.little-pill-switch')[1].click()`)
  await realP1.until(`document.querySelectorAll('.little-pill-switch')[1].getAttribute('aria-checked') === 'true'`)
  assert.equal(realSrv.getRoom().getState().players.find(p => p.id === bot2.playerId).little, true, 'Crown toggled Little player for player 2 on real server')

  // Part B: 12-game harness server for full v2 matrix + 4 Protections
  const srv = await startTwelveGameHarnessServer(t)
  const players8 = makePlayers(8, { awayIdx: 7 })
  const twelveLong = makeTwelveGameEntries({ connected: 7, hasPhotos: false, longTitles: true })
  const crownLobbyView = {
    viewer: 'player',
    status: 'lobby',
    stageNumber: 20,
    you: players8[0],
    players: players8,
    setup: {
      v: 2,
      chosen: 'splash',
      games: twelveLong,
      options: SAMPLE_OPTIONS,
      little: ['p1'],
      hostName: players8[0].name,
    },
  }
  const guestLobbyView = {
    viewer: 'player',
    status: 'lobby',
    stageNumber: 20,
    you: { ...players8[1], isHost: false },
    setup: {
      v: 2,
      chosen: 'splash',
      games: twelveLong,
      hostName: players8[0].name,
    },
  }
  const resultsView = {
    viewer: 'player',
    status: 'results',
    stageNumber: 22,
    game: 'splash',
    title: 'Color Splash',
    you: players8[0],
    players: players8,
    ownPlace: 1,
    score: 2800,
    standings: players8.map((p, i) => ({ ...p, place: i + 1 })),
    moment: { text: 'Painted 48% of the floor!', ids: ['p1'] },
    setup: {
      v: 2,
      chosen: 'splash',
      games: twelveLong,
      options: SAMPLE_OPTIONS,
      little: ['p1'],
      hostName: players8[0].name,
    },
  }

  srv.setPhoneState(crownLobbyView)
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${srv.origin}/` })
  await phone.until(`document.querySelectorAll('.phone-wall-tile').length === 12`)

  // Verify 3 groups, 12 tiles, zero horizontal overflow at 320px portrait!
  assert.equal(await phone.run(`document.querySelectorAll('.phone-wall-group').length`), 3)
  assert.ok((await phone.run(`document.documentElement.scrollWidth - window.innerWidth`)) <= 1, '320px portrait has zero horizontal overflow')

  // UI-07 repeat-tap check: tapping Start (when disabled or refused) does not shift its position or height
  const beforeRect = await phone.run(`(() => { const r = document.querySelector('.kids-hero-btn').getBoundingClientRect(); return { top: r.top, left: r.left, height: r.height } })()`)
  srv.setFailRules({ 'start-game': { status: 409, error: 'too-few-players' } })
  await phone.run(`document.querySelector('.kids-hero-btn').click()`)
  await phone.until(`document.querySelector('.start-status').textContent.length > 0`)
  const afterRect = await phone.run(`(() => { const r = document.querySelector('.kids-hero-btn').getBoundingClientRect(); return { top: r.top, left: r.left, height: r.height } })()`)
  assert.deepEqual(afterRect, beforeRect, 'UI-07: Start button must not shift after feedback appears')
  // PROTECTION 4: Refused start shows truthful feedback and stays on lobby!
  assert.equal(await phone.run(`document.getElementById('app').getAttribute('data-screen')`), 'lobby')

  // PROTECTION 4 on Choose game, Set option, and Little player toggle: refused requests NEVER flip state!
  srv.setFailRules({
    choose: { status: 409, error: 'not-now' },
    'set-option': { status: 409, error: 'unknown-setting' },
    'set-little': { status: 500, error: 'try-again' },
  })
  await phone.run(`document.querySelector('[data-game-id="canoe"]').click()`)
  await phone.until(`document.querySelector('.start-status').textContent.includes('Could not switch game')`)
  assert.equal(await phone.run(`document.querySelector('[data-game-id="canoe"]').classList.contains('is-chosen')`), false, 'Refused choose must not mark canoe chosen')
  assert.equal(await phone.run(`document.querySelector('[data-game-id="splash"]').classList.contains('is-chosen')`), true)

  // Open Players & try toggling Little player for p2 while server fails -> aria-checked stays false!
  await phone.run(`[...document.querySelectorAll('.disclosure-btn')].find(b => b.textContent.includes('Players')).click()`)
  await phone.until(`document.querySelectorAll('.little-pill-switch').length === 8`)
  await phone.run(`document.querySelectorAll('.little-pill-switch')[1].click()`)
  await phone.until(`document.querySelector('.start-status').textContent.includes('Could not update Little player')`)
  assert.equal(await phone.run(`document.querySelectorAll('.little-pill-switch')[1].getAttribute('aria-checked')`), 'false', 'Refused set-little must keep aria-checked false')
  srv.setFailRules({})

  // PROTECTION 1: Save DOM nodes of a game tile + Little switch; push a live SSE view update ->
  // exact same DOM nodes and focus preserved!
  await phone.run(`(() => {
    window.__savedTile = document.querySelector('[data-game-id="canoe"]')
    window.__savedSw = document.querySelectorAll('.little-pill-switch')[1]
    window.__savedTile.focus()
  })()`)
  srv.pushPhoneView({
    ...crownLobbyView,
    players: players8.map((p, i) => (i === 2 ? { ...p, name: 'RenamedGuest' } : p)),
  })
  await phone.until(`document.body.innerText.includes('RenamedGuest')`)
  assert.equal(await phone.run(`document.querySelector('[data-game-id="canoe"]') === window.__savedTile`), true, 'Game tile DOM node preserved in place')
  assert.equal(await phone.run(`document.activeElement === window.__savedTile`), true, 'Focus stays on game tile across SSE update')
  assert.equal(await phone.run(`document.querySelectorAll('.little-pill-switch')[1] === window.__savedSw`), true, 'Little switch DOM node preserved in place')

  // PROTECTION 2: Stage-bound Start button captured on stage 20 must NOT fire after server moved to stage 21!
  await phone.run(`window.__oldStart = document.querySelector('.kids-hero-btn'); window.__oldStage = window.__oldStart._boundStage`)
  const reqCountBefore = srv.recordedRequests.length
  srv.pushPhoneView({ ...crownLobbyView, stageNumber: 21 })
  await phone.until(`document.querySelector('.kids-hero-btn')._boundStage === 21`)
  // Force stale stage back onto the button to simulate an async/delayed click callback firing from stage 20
  await phone.run(`window.__oldStart._boundStage = 20; window.__oldStart.click()`)
  assert.equal(srv.recordedRequests.length, reqCountBefore, 'Stale stage click must not send start-game for stage 21')

  // PROTECTION 3: Rapid double-tap on Start sends exactly ONE start-game and never clicks How-to!
  const beforeStartCount = srv.recordedRequests.filter(r => r.path === '/api/do' && r.body.type === 'start-game').length
  await phone.run(`(() => {
    const btn = document.querySelector('.kids-hero-btn')
    btn._boundStage = 21
    btn.click()
    btn.click()
  })()`)
  assert.equal(
    srv.recordedRequests.filter(r => r.path === '/api/do' && r.body.type === 'start-game').length,
    beforeStartCount + 1,
    'Rapid double-tap on Start sends exactly one start-game',
  )

  // Move immediately to How-to (stage 22) -> rapid tap right after Start is ignored by double-tap guard!
  srv.pushPhoneView({
    viewer: 'player', status: 'how-to', stageNumber: 22, game: 'splash', title: 'Color Splash',
    timeLeftMs: 15000, durationMs: 15000, you: players8[0],
  })
  await phone.until(`document.getElementById('app').getAttribute('data-screen') === 'how-to'`)
  const beforeCont = srv.recordedRequests.filter(r => r.path === '/api/do' && r.body.type === 'continue').length
  await phone.run(`document.querySelector('.howto-ok-btn').click()`)
  assert.equal(
    srv.recordedRequests.filter(r => r.path === '/api/do' && r.body.type === 'continue').length,
    beforeCont,
    'Immediate tap on How-to right after Start must be ignored by double-tap guard',
  )

  // Results view: who won & why, everyone's place, NO Little player mark on scores, Play again + Another game!
  srv.pushPhoneView(resultsView)
  await phone.until(`document.getElementById('app').getAttribute('data-screen') === 'results'`)
  const resText = await phone.run(`document.querySelector('.results-phone-card').textContent`)
  assert.match(resText, /WWWWWWWWWWWW won!/)
  assert.match(resText, /Painted 48% of the floor!/)
  assert.equal(await phone.run(`document.querySelectorAll('.mini-standing-row').length`), 8)
  assert.doesNotMatch(await phone.run(`document.querySelector('.mini-standings').textContent`), /Little/i, 'Scores never show a mark for Little player')
  assert.ok((await phone.run(`document.documentElement.scrollWidth - window.innerWidth`)) <= 1, '320px results zero horizontal overflow')

  // Non-crown phone lobby: sees chosen game + who can change it!
  srv.pushPhoneView(guestLobbyView)
  await phone.until(`document.querySelector('.guest-chosen-title') !== null`)
  assert.match(await phone.run(`document.querySelector('.guest-chosen-title').textContent`), /Color Splash/)
  assert.match(await phone.run(`document.querySelector('.guest-who-changes').textContent`), /WWWWWWWWWWWW \(crown\) can change it/)

  // Test 200% text scaling at 320px AND Tablet (768x1024 & 1024x768) AND Landscape phone (667x375):
  srv.pushPhoneView(crownLobbyView)
  await phone.until(`document.querySelectorAll('.phone-wall-tile').length === 12`)
  await phone.run(`document.documentElement.style.fontSize = '32px'`)
  assert.ok((await phone.run(`document.documentElement.scrollWidth - window.innerWidth`)) <= 1, '320px at 200% text has zero horizontal overflow')

  // Tablet portrait & landscape + Phone landscape
  for (const [vw, vh, mob, label] of [
    [667, 375, true, 'phone-landscape'],
    [768, 1024, false, 'tablet-portrait'],
    [1024, 768, false, 'tablet-landscape'],
  ]) {
    const p = await browser.page({ width: vw, height: vh, mobile: mob, url: `${srv.origin}/` })
    await p.until(`document.querySelectorAll('.phone-wall-tile').length === 12`)
    assert.ok((await p.run(`document.documentElement.scrollWidth - window.innerWidth`)) <= 1, `${label} has zero horizontal overflow`)
  }
})
