// Over-the-wire secret isolation and real browser panel tests for Charades (`charades`).

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const PRESS = `const press = text => {
  const found = [...document.querySelectorAll('button')].find(b => !b.disabled && b.offsetParent && (b.innerText.includes(text) || b.ariaLabel === text))
  if (!found) return false
  found.click()
  return true
}`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`

async function readEvents(res, into, onEvent) {
  let text = ''
  try {
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      into.bytes += chunk
      text += chunk
      const parts = text.split('\n\n')
      text = parts.pop()
      for (const part of parts) {
        const match = part.match(/^event: (.*)\ndata: (.*)$/s)
        if (match) onEvent(match[1], JSON.parse(match[2]))
      }
    }
  } catch { /* stopped */ }
}

async function openWirePhone(server, avatar) {
  const headers = { 'Content-Type': 'application/json', Origin: server.guestUrl }
  const phone = { bytes: '', connection: null, view: null }
  const post = async (path, body) => {
    const res = await fetch(server.guestUrl + path, { method: 'POST', headers, body: JSON.stringify(body) })
    const text = await res.text()
    phone.bytes += text
    if (!headers.Cookie) headers.Cookie = res.headers.get('set-cookie').split(';')[0]
    return { status: res.status, ...JSON.parse(text) }
  }
  await post('/api/session', {})
  assert.equal((await post('/api/join', { code: server.getCode(), avatar })).status, 200)
  const stop = new AbortController()
  const res = await fetch(`${server.guestUrl}/api/stream`, { headers, signal: stop.signal })
  void readEvents(res, phone, (event, data) => {
    if (event === 'connection') phone.connection = data.connection
    if (event === 'state') phone.view = data
  })
  return Object.assign(phone, {
    post,
    stop: () => stop.abort(),
    act: (action, fields = {}, more = {}) => post('/api/do', {
      connection: phone.connection, type: 'act', stage: phone.view.stageNumber, action, fields, ...more,
    }),
  })
}

async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`waited for ${what}`)
}

function fastForward(server, totalMs) {
  let remaining = totalMs
  while (remaining > 0) {
    const step = Math.min(remaining, 3_500)
    const room = server.getRoom()
    if (room) {
      for (const p of room.getState().players) {
        if (p.connected) server.hub.here(p.tokenHash, p.connectionId)
      }
    }
    server.advanceTime(step)
    const roomAfter = server.getRoom()
    if (roomAfter) {
      for (const p of roomAfter.getState().players) {
        if (p.connected) server.hub.here(p.tokenHash, p.connectionId)
      }
    }
    remaining -= step
  }
}

test('over the wire: active word never reaches TV or guessers before done, and server files stay 404', async t => {
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(17), restartDelayMs: null })
  const phones = []
  for (const avatar of server.content.avatars.slice(0, 3)) phones.push(await openWirePhone(server, avatar))
  const tv = { bytes: '', view: null }
  const stop = new AbortController()
  t.after(async () => {
    stop.abort()
    for (const phone of phones) phone.stop()
    await server.close()
  })

  // Confirm server-only files and tests return 404 on both guest and TV origins.
  const base = '/games/charades/'
  for (const file of ['game.json', 'rules.mjs', 'rules.test.mjs', 'panels.test.mjs', 'data/words.json']) {
    assert.equal((await fetch(server.guestUrl + base + file)).status, 404, `guest ${file}`)
    assert.equal((await fetch(server.screenUrl + base + file)).status, 404, `tv ${file}`)
  }
  for (const file of ['phone.js', 'phone.css', 'icon.svg']) {
    assert.equal((await fetch(server.guestUrl + base + file)).status, 200, `guest ${file}`)
  }
  for (const file of ['screen.js', 'screen.css', 'icon.svg']) {
    assert.equal((await fetch(server.screenUrl + base + file)).status, 200, `tv ${file}`)
  }

  void readEvents(await fetch(`${server.screenUrl}/stream`, { signal: stop.signal }), tv, (event, data) => {
    if (event === 'state') tv.view = data
  })
  await until(() => phones.every(p => p.connection), 'streams')

  const started = await phones[0].post('/api/do', {
    connection: phones[0].connection,
    type: 'start-game',
    game: 'charades',
    stage: 1,
  })
  assert.equal(started.status, 200)
  await until(() => tv.view?.panel?.phase === 'ready' && phones.every(p => p.view?.panel), 'ready stage')

  const gs = () => server.getRoom().getState().game.state
  const word1 = gs().turn.current.word
  assert.equal(phones[0].view.panel.card.word, word1)

  // During ready: word1 must not appear in TV or guesser bytes.
  for (const wire of [tv, phones[1], phones[2]]) {
    assert.equal(wire.bytes.includes(word1), false, 'ready leaked active word')
  }

  // Advance to acting: still zero leakage.
  fastForward(server, 5_000)
  await until(() => tv.view?.panel?.phase === 'acting', 'acting stage')
  for (const wire of [tv, phones[1], phones[2]]) {
    assert.equal(wire.bytes.includes(word1), false, 'acting leaked active word')
  }

  // Guesser cannot tap got-it or pass.
  assert.equal((await phones[1].act('got-it')).error, 'not-you')
  assert.equal((await phones[1].act('pass')).error, 'not-you')

  // Actor taps got-it -> pick phase (still not revealed until guesser is picked).
  const got = await phones[0].act('got-it')
  assert.equal(got.status, 200)
  await until(() => tv.view?.panel?.phase === 'pick', 'pick stage')
  assert.equal(tv.bytes.includes(word1), false, 'pick leaked word before settled')

  // Actor picks p2 -> word1 now reveals on TV, while word2 stays completely secret!
  const picked = await phones[0].act('pick', { guesser: 'p2' })
  assert.equal(picked.status, 200)
  await until(() => tv.view?.panel?.reveal?.word === word1, 'word1 revealed on TV')
  const word2 = gs().turn.current.word
  assert.notEqual(word2, word1)
  for (const wire of [tv, phones[1], phones[2]]) {
    assert.equal(wire.bytes.includes(word2), false, 'active word2 leaked after pick')
  }
})

test('Charades in real browser: 2 players, Little picture card, latecomer, reload, 8-player narrow & landscape', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  // 1. Two-player fast path (no pick screen) + Little player picture + reload reconnect + results
  {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(23), restartDelayMs: null })
    t.after(() => server.close())

    const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
    const p1 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    const p2 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })

    await p1.until(says('Pick your animal'))
    await p1.run(`document.querySelectorAll('.avatar-tile')[0].click()`)
    await p1.until(says('Play Picture Match-Up'))

    await p2.until(says('Pick your animal'))
    await p2.run(`document.querySelectorAll('.avatar-tile')[1].click()`)
    await p2.until(says('Waiting for the crown player'))

    // Mark p2 as Little player.
    const players = server.getRoom().getState().players
    server.hub.dispatch({ type: 'set-little', tokenHash: players[0].tokenHash, targetPlayerId: players[1].id, little: true })

    await p1.until(`(() => { ${PRESS}; return press('More games') })()`, 'More games')
    await p1.until(`(() => { ${PRESS}; return press('Charades') })()`, 'Charades')
    await tv.until(says('Get ready'))
    await p1.until(says('Your turn'))
    await p2.until(says('is up next'))

    fastForward(server, 5_000)
    await p1.until(says('GOT IT!'))

    // Immediate tap feedback < 100 ms and direct credit in 2-player (no pick screen).
    const tap = await p1.run(`(() => {
      const btn = document.querySelector('.ch-btn-got');
      const t0 = performance.now();
      btn.click();
      return { ms: performance.now() - t0, pressed: btn.classList.contains('is-pressed') };
    })()`)
    assert.ok(tap.ms < 100, `tap feedback ${tap.ms} ms >= 100 ms`)
    assert.equal(tap.pressed, true)
    await tv.until(says('This turn: 1'))
    await p1.until(says('This turn: 1'))

    // Guesser reloads mid-turn and comes straight back to their seat and view!
    await p2.run(`location.reload()`)
    await p2.until(says('Shout out what you see!'))

    // Latecomer joins mid-turn -> sees "You're in next".
    const p3 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await p3.until(says('Pick your animal'))
    await p3.run(`document.querySelectorAll('.avatar-tile')[2].click()`)
    await p3.until(says("You're in next"))

    // Skip to Turn 2: Little player (p2) gets an SVG picture card!
    server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber })
    await p2.until(`document.querySelector('.ch-card-img') && document.querySelector('.ch-card-img').getAttribute('src').startsWith('/art/')`)
    await p3.until(says('is up next'))

    // Finish remaining turns cleanly to Results.
    while (server.getRoom().getState().status === 'playing') {
      const due = server.getRoom().nextDeadline()
      const now = server.getRoom().getState().lastNow
      fastForward(server, Math.max(100, due - now))
    }
    await tv.until(says('guessed together!'))
    await p1.until(says('guessed together!'))
  }

  // 2. Eight players on 320px narrow phone, landscape phone, and 1920x1080 TV: zero overflow/clipping, aria-labels present.
  {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(88), restartDelayMs: null })
    t.after(() => server.close())

    const tv1080 = await browser.page({ width: 1920, height: 1080, url: `${server.screenUrl}/` })
    const narrow = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await narrow.until(says('Pick your animal'))
    await narrow.run(`document.querySelectorAll('.avatar-tile')[0].click()`)
    await narrow.until(says('Play Picture Match-Up'))

    const land = await browser.page({ width: 667, height: 375, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await land.until(says('Pick your animal'))
    await land.run(`document.querySelectorAll('.avatar-tile')[1].click()`)
    await land.until(says('Waiting for the crown player'))

    for (const name of ['Tala', 'Niko', 'Sora', 'Pia', 'Riku', 'AlexandriaXX']) server.addBotPlayer({ name })

    await narrow.until(`(() => { ${PRESS}; return press('More games') })()`, 'More games')
    await narrow.until(`(() => { ${PRESS}; return press('Charades') })()`, 'Charades')
    await tv1080.until(says('Get ready'))
    fastForward(server, 5_000)
    await narrow.until(says('GOT IT!'))
    await narrow.run(`document.querySelector('.ch-btn-got').click()`)
    await narrow.until(says('Who guessed first?'))

    const narrowCheck = await narrow.run(`(() => {
      const btns = [...document.querySelectorAll('.game-charades button')].filter(b => b.offsetParent);
      return {
        hOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        clipped: btns.some(b => b.getBoundingClientRect().bottom > window.innerHeight + 2),
        missingAria: btns.some(b => !b.getAttribute('aria-label')),
        count: btns.length,
      };
    })()`)
    assert.deepEqual(narrowCheck, { hOverflow: false, clipped: false, missingAria: false, count: 8 })

    // Landscape phone check on turn 2.
    server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber })
    fastForward(server, 5_000)
    await land.until(says('GOT IT!'))
    const landCheck = await land.run(`(() => {
      const btns = [...document.querySelectorAll('.game-charades button')].filter(b => b.offsetParent);
      return {
        hOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        clipped: btns.some(b => b.getBoundingClientRect().bottom > window.innerHeight + 2),
        missingAria: btns.some(b => !b.getAttribute('aria-label')),
        count: btns.length,
      };
    })()`)
    assert.deepEqual(landCheck, { hOverflow: false, clipped: false, missingAria: false, count: 2 })
  }
})
