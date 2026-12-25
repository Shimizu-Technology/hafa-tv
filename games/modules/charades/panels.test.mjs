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

async function joinPhone(server, page, avatarIndex) {
  const before = server.getRoom().getState().players.length
  await page.until(`document.querySelectorAll('.avatar-tile').length > ${avatarIndex}`, 'avatar tiles')
  await page.run(`document.querySelectorAll('.avatar-tile')[${avatarIndex}].click()`)
  await page.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await until(() => {
    const players = server.getRoom().getState().players
    return players.length > before && players[before].connected
  }, 'phone joined and connected')
  await page.until(`document.querySelector('.avatar-pick-shell') === null`, 'phone left join picker')
}

function startCharades(server) {
  assert.ok(server.hub.dispatch({ type: 'choose', game: 'charades' }).ok, 'choose charades')
  const { stageNumber } = server.getRoom().getState()
  assert.ok(server.hub.dispatch({ type: 'operator-start', game: 'charades', stage: stageNumber }).ok, 'operator-start charades')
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

  // Actor taps got-it -> pick phase (still not revealed to TV or ANY guesser until settled!).
  const got = await phones[0].act('got-it')
  assert.equal(got.status, 200)
  await until(() => tv.view?.panel?.phase === 'pick', 'pick stage')
  for (const wire of [tv, phones[1], phones[2]]) {
    assert.equal(wire.bytes.includes(word1), false, 'pick leaked word before settled')
  }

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

    await joinPhone(server, p1, 0)
    await joinPhone(server, p2, 1)

    // Mark p2 as Little player.
    const players = server.getRoom().getState().players
    server.hub.dispatch({ type: 'set-little', tokenHash: players[0].tokenHash, targetPlayerId: players[1].id, little: true })

    startCharades(server)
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
    await joinPhone(server, p3, 2)
    await p3.until(says("You're in next"))

    // Let the 3 s 2-player Undo window commit the point before skipping to Turn 2!
    fastForward(server, 3_100)

    // Skip to Turn 2: Little player (p2) gets a covered picture card with drawn tap-peek.svg (~half the card); tapping reveals an /art/ SVG!
    server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber })
    await p2.until(`Boolean(document.querySelector('.ch-cover-art'))`, 'Little tap-peek illustration')
    const littleCover = await p2.run(`(() => {
      const card = document.querySelector('.ch-card-btn').getBoundingClientRect();
      const art = document.querySelector('.ch-cover-art');
      const r = art.getBoundingClientRect();
      return {
        src: art.getAttribute('src'),
        tucked: document.querySelector('.ch-card-btn').classList.contains('is-tucked'),
        ratio: card.height > 0 ? r.height / card.height : 0,
        anim: getComputedStyle(art).animationName,
      };
    })()`)
    assert.equal(littleCover.src, '/games/charades/tap-peek.svg')
    assert.equal(littleCover.tucked, true)
    assert.ok(littleCover.ratio >= 0.3, `Little tap-peek sign too small (${littleCover.ratio.toFixed(2)} of card)`)
    assert.notEqual(littleCover.anim, 'none', 'Little tap-peek sign should gently pulse')
    await p2.run(`document.querySelector('.ch-card-btn').click()`)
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
    await joinPhone(server, narrow, 0)

    const land = await browser.page({ width: 667, height: 375, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await joinPhone(server, land, 1)

    for (const name of ['Tala', 'Niko', 'Sora', 'Pia', 'Riku', 'AlexandriaXX']) server.addBotPlayer({ name })

    startCharades(server)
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
    assert.deepEqual(narrowCheck, { hOverflow: false, clipped: false, missingAria: false, count: 9 })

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
    assert.deepEqual(landCheck, { hOverflow: false, clipped: false, missingAria: false, count: 3 })
  }
})

test('review #1, #2, #5, #6, #7: 600 ms guard, busy guard, tap-to-peek auto-tuck, undo/oops, TV clock number, 3 s clear (+1), bouncy winner & Next name', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  // --- Part A: 3-player game for tap-to-peek, 600 ms guard, busy guard, Oops not yet, TV clock number, bouncy winner, 3 s clear (+1), Next: NAME ---
  {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(41), restartDelayMs: null })
    t.after(() => server.close())

    const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
    const p1 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    const p2 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })

    await joinPhone(server, p1, 0)
    await joinPhone(server, p2, 1)
    server.addBotPlayer({ name: 'Tala' })

    const startAt = Date.now()
    startCharades(server)
    await tv.until(says('Get ready'))

    // #7: TV clock in ready MUST show a digit, and TV how-to has a moving picture!
    const readyInfo = await tv.run(`(() => {
      const num = (document.querySelector('.ch-tv-ready-num') || {}).textContent || '';
      const art = document.querySelector('.ch-tv-howto-art');
      return {
        num: num.trim(),
        howtoSrc: art ? art.getAttribute('src') : null,
        howtoAnim: art ? getComputedStyle(art).animationName : 'none',
      };
    })()`)
    assert.match(readyInfo.num, /^\d+$/, `ready clock missing digit: "${readyInfo.num}"`)
    assert.equal(readyInfo.howtoSrc, '/games/charades/howto-act.svg')
    assert.notEqual(readyInfo.howtoAnim, 'none', 'TV how-to picture should animate')

    // Re-check #5: Card MUST start covered immediately on mount (< 1.5 s, NEVER waiting 4 s for auto-tuck!).
    const word1 = server.getRoom().getState().game.state.turn.current.word
    await p1.until(`Boolean(document.querySelector('.ch-card-btn'))`, 'actor card mounted')
    const initialCover = await p1.run(`(() => {
      const btn = document.querySelector('.ch-card-btn');
      const body = document.querySelector('.ch-card-body');
      return {
        tucked: btn.classList.contains('is-tucked'),
        bodyHidden: Boolean(body && body.hidden),
        leakedWord: document.body.innerText.includes(${JSON.stringify(word1)}),
      };
    })()`)
    assert.ok(Date.now() - startAt < 2_500, 'card mount took too long to prove it started covered')
    assert.deepEqual(initialCover, { tucked: true, bodyHidden: true, leakedWord: false })

    // Tap to see word -> word shows!
    await p1.run(`document.querySelector('.ch-card-btn').click()`)
    await p1.until(says(word1))

    // Wait past 4 s peek duration -> auto-tucks away!
    await new Promise(r => setTimeout(r, 4_250))
    assert.equal(await p1.run(`document.body.innerText.includes(${JSON.stringify(word1)})`), false, 'word should auto-tuck after a few seconds')
    // Tap again to look again!
    await p1.run(`document.querySelector('.ch-card-btn').click()`)
    await p1.until(says(word1))

    // Advance ready -> acting: NO 600 ms guard when ready becomes acting!
    fastForward(server, 5_000)
    await p1.until(says('GOT IT!'))
    const immediatelyEnabled = await p1.run(`(() => { const b = document.querySelector('.ch-btn-got'); return !b.disabled && !b.classList.contains('is-guarded'); })()`)
    assert.equal(immediatelyEnabled, true, 'ready -> acting should not be guarded')

    // #7: TV clock in acting MUST show a number
    const actingClock = await tv.run(`(document.querySelector('.ch-tv-clock-num') || {}).textContent || ''`)
    assert.match(actingClock.trim(), /^\d+$/, `acting clock missing digit: "${actingClock}"`)

    // #7: Busy guard — intercept fetch to count requests while in-flight and double-click immediately
    await p1.run(`(() => {
      window.__doCount = 0;
      const orig = window.fetch.bind(window);
      window.fetch = function(url, opts) {
        if (String(url).includes('/api/do')) window.__doCount++;
        return orig(url, opts);
      };
      const btn = document.querySelector('.ch-btn-got');
      btn.click();
      btn.disabled = false;
      btn.click();
    })()`)
    await p1.until(says('Who guessed first?'))
    assert.equal(await p1.run(`window.__doCount`), 1, 'busy guard must block second click while request in flight')

    // #1: Pick screen starts with 600 ms guard on ALL pick buttons (including Everyone & Oops) and greys them!
    // Also verify green pill text is vertically centred inside `.ch-role-pill.is-got`!
    const pickInfo = await p1.run(`(() => {
      const btns = [...document.querySelectorAll('.game-charades button')].filter(b => b.offsetParent);
      const pill = document.querySelector('.ch-role-pill.is-got');
      const txt = pill ? pill.querySelector('.ch-pill-text') : null;
      const pr = pill ? pill.getBoundingClientRect() : null;
      const tr = txt ? txt.getBoundingClientRect() : null;
      const centerDiff = pr && tr ? Math.abs((pr.top + pr.height / 2) - (tr.top + tr.height / 2)) : 99;
      return {
        allGuarded: btns.length >= 4 && btns.every(b => b.disabled && b.classList.contains('is-guarded')),
        centerDiff,
      };
    })()`)
    assert.equal(pickInfo.allGuarded, true, 'all pick buttons must be guarded and greyed when pick screen draws')
    assert.ok(pickInfo.centerDiff <= 2.5, `green pill text off-center by ${pickInfo.centerDiff}px`)

    // #7: TV clock in pick MUST show a number
    const pickClock = await tv.run(`(document.querySelector('.ch-tv-clock-num') || {}).textContent || ''`)
    assert.match(pickClock.trim(), /^\d+$/, `pick clock missing digit: "${pickClock}"`)

    // Wait past 600 ms -> buttons unlock -> test #2 "Oops, not yet" restores same word!
    await new Promise(r => setTimeout(r, 650))
    await p1.until(`(() => { const b = document.querySelector('.ch-btn-oops'); return b && !b.disabled; })()`, 'oops unlocked')
    await p1.run(`document.querySelector('.ch-btn-oops').click()`)
    await p1.until(says('GOT IT!'))
    assert.equal(server.getRoom().getState().game.state.turn.current.word, word1)

    // #1: Coming back from pick starts 600 ms guard on acting buttons!
    const actingGuardedAfterReturn = await p1.run(`(() => { const b = document.querySelector('.ch-btn-got'); return b.disabled && b.classList.contains('is-guarded'); })()`)
    assert.equal(actingGuardedAfterReturn, true, 'acting buttons must be guarded for 600 ms on fresh draw')
    await new Promise(r => setTimeout(r, 650))

    // Tap Got it -> wait 650 ms -> pick Bear (p2)
    await p1.run(`document.querySelector('.ch-btn-got').click()`)
    await p1.until(says('Who guessed first?'))
    await new Promise(r => setTimeout(r, 650))
    await p1.run(`(() => { ${PRESS}; return press('Bear') })()`)
    await p1.until(says('GOT IT!'))

    // Re-check #1: After picking a guesser, the next word auto-opens immediately (they are looking at the phone)!
    const word2 = server.getRoom().getState().game.state.turn.current.word
    assert.notEqual(word2, word1)
    await p1.until(`!document.querySelector('.ch-card-btn').classList.contains('is-tucked') && document.body.innerText.includes(${JSON.stringify(word2)})`, 'next word auto-opened after pick')

    // #6 & re-check #5: TV shows bouncy winner animal + word + real `.strip-points` +1 badges; guesser phone shows finished word toast.
    await tv.until(says(word1))
    await tv.until(`Boolean(document.querySelector('.ch-tv-winner-avatar'))`, 'bouncy winner animal on TV')
    await tv.until(`document.querySelectorAll('.strip-points').length >= 2`, 'real .strip-points +1 badges shown on TV')
    await p2.until(says(word1))

    // #6 & re-check #5: After 3 s, finished word AND real `.strip-points` badges clear on TV, and finished word clears on phone!
    await new Promise(r => setTimeout(r, 3_300))
    assert.equal(await tv.run(`document.body.innerText.includes(${JSON.stringify(word1)})`), false, 'finished word must clear on TV after 3 s')
    assert.equal(await tv.run(`document.querySelectorAll('.strip-points').length`), 0, '.strip-points +1 badges must clear with the word card on TV')
    assert.equal(await p2.run(`document.body.innerText.includes(${JSON.stringify(word1)})`), false, 'finished word must clear on phone after 3 s')

    // Re-check #1: After 4 s, the auto-opened word hides itself; Pass auto-opens word 3; reload covers it immediately!
    await new Promise(r => setTimeout(r, 1_100))
    assert.equal(await p1.run(`document.querySelector('.ch-card-btn').classList.contains('is-tucked')`), true, 'auto-opened word must hide after 4 s')
    await p1.run(`document.querySelector('.ch-btn-pass').click()`)
    await p1.until(says('Pass (1 left)'))
    const word3 = server.getRoom().getState().game.state.turn.current.word
    assert.notEqual(word3, word2)
    await p1.until(`!document.querySelector('.ch-card-btn').classList.contains('is-tucked') && document.body.innerText.includes(${JSON.stringify(word3)})`, 'next word auto-opened after pass')
    const reloadAt = Date.now()
    await p1.run(`window.__reloading = true; location.reload()`)
    await p1.until(`!window.__reloading && Boolean(document.querySelector('.ch-card-btn'))`, 'actor card reloaded')
    const afterReload = await p1.run(`({
      tucked: document.querySelector('.ch-card-btn').classList.contains('is-tucked'),
      leaked: document.body.innerText.includes(${JSON.stringify(word3)}),
    })`)
    assert.ok(Date.now() - reloadAt < 2_500, 'reload check must happen before 4 s auto-tuck')
    assert.deepEqual(afterReload, { tucked: true, leaked: false })

    // End turn -> #6: TV "Time's up!" screen shows "Next: Bear"
    const left = Math.max(50, server.getRoom().nextDeadline() - server.now() + 50)
    fastForward(server, left)
    await tv.until(says("Time's up!"))
    await tv.until(says('Next: Bear'))
  }

  // --- Part B: 2-player 3 s Undo button on phone (>= 44 px tall and far away from GOT IT!) ---
  {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(43), restartDelayMs: null })
    t.after(() => server.close())

    const p1 = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await joinPhone(server, p1, 0)
    server.addBotPlayer({ name: 'Mila' })

    startCharades(server)
    await p1.until(says('Your turn'))
    fastForward(server, 5_000)
    await p1.until(says('GOT IT!'))
    await p1.run(`document.querySelector('.ch-btn-got').click()`)
    await p1.until(says('Undo'))
    // 600 ms guard blocks blind double tap on GOT IT, while Undo is >= 44 px tall and separated from GOT IT by the card!
    const undoGeo = await p1.run(`(() => {
      const undo = document.querySelector('.ch-btn-undo').getBoundingClientRect();
      const card = document.querySelector('.ch-card-btn').getBoundingClientRect();
      const got = document.querySelector('.ch-btn-got');
      const gotR = got.getBoundingClientRect();
      return {
        gotDisabled: got.disabled,
        undoHeight: Math.round(undo.height),
        aboveCard: undo.bottom <= card.top + 8,
        gapToGot: Math.round(gotR.top - undo.bottom),
      };
    })()`)
    assert.equal(undoGeo.gotDisabled, true)
    assert.ok(undoGeo.undoHeight >= 44, `Undo button too short: ${undoGeo.undoHeight}px`)
    assert.equal(undoGeo.aboveCard, true, 'Undo button should sit at the top, above the word card')
    assert.ok(undoGeo.gapToGot >= 100, `Undo button too close to GOT IT (${undoGeo.gapToGot}px)`)
    await p1.run(`document.querySelector('.ch-btn-undo').click()`)
    await p1.until(says('This turn: 0'))
    assert.equal(server.getRoom().getState().players[0].score, 0)
  }
})

test('review #3: Little actor and 5/8-player pick fit with zero clipping at every tight viewport', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  async function assertFits(page, label, { checkSingleLineNames = false } = {}) {
    const res = await page.run(`(() => {
      const btns = [...document.querySelectorAll('.game-charades button')].filter(b => b.offsetParent);
      const clipped = btns.filter(b => b.getBoundingClientRect().bottom > window.innerHeight + 2 || b.getBoundingClientRect().right > window.innerWidth + 2)
        .map(b => ({ text: b.innerText.trim().slice(0, 24), bottom: Math.round(b.getBoundingClientRect().bottom), vh: window.innerHeight }));
      const wrappedNames = [...document.querySelectorAll('.game-charades .ch-guesser-name')].filter(el => {
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
        return el.getBoundingClientRect().height > lh * 1.45;
      }).map(el => el.textContent);
      return {
        label: ${JSON.stringify(label)},
        hOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        clipped,
        wrappedNames,
        btnCount: btns.length,
      };
    })()`)
    assert.equal(res.hOverflow, false, `${label}: horizontal overflow`)
    assert.deepEqual(res.clipped, [], `${label}: clipped buttons ${JSON.stringify(res.clipped)}`)
    if (checkSingleLineNames) {
      assert.deepEqual(res.wrappedNames, [], `${label}: wrapped guesser names ${JSON.stringify(res.wrappedNames)}`)
    }
  }

  // Little actor sizes: 320x568, 360x560, 375x548, 844x340, 667x331
  for (const [w, h] of [[320, 568], [360, 560], [375, 548], [844, 340], [667, 331]]) {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(w + h), restartDelayMs: null })
    try {
      const p = await browser.page({ width: w, height: h, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
      await joinPhone(server, p, 0)
      server.addBotPlayer({ name: 'Mila' })
      const p1 = server.getRoom().getState().players[0]
      server.hub.dispatch({ type: 'set-little', tokenHash: p1.tokenHash, targetPlayerId: p1.id, little: true })
      startCharades(server)
      await p.until(says('Your turn'))
      fastForward(server, 5_000)
      await p.until(says('GOT IT!'))
      // Reveal the Little picture so the image is rendered at full size!
      await p.run(`document.querySelector('.ch-card-btn').click()`)
      await p.until(`Boolean(document.querySelector('.ch-card-img') && document.querySelector('.ch-card-img').offsetParent)`)
      await assertFits(p, `little-acting-${w}x${h}`)
    } finally {
      await server.close()
    }
  }

  // Pick screen sizes: 844x340 (5p & 8p), 667x331 (5p & 8p), 320x454 (8p), 390x664 (8p with long name)
  for (const [w, h, players] of [[844, 340, 5], [667, 331, 5], [844, 340, 8], [667, 331, 8], [320, 454, 8], [390, 664, 8]]) {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(w * 10 + players), restartDelayMs: null })
    try {
      const p = await browser.page({ width: w, height: h, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
      await joinPhone(server, p, 0)
      const botNames = ['Mila', 'Tala', 'Niko', 'Sora', 'Pia', 'Riku', 'AlexandriaXX']
      for (let i = 0; i < players - 1; i++) server.addBotPlayer({ name: botNames[i] })
      startCharades(server)
      await p.until(says('Your turn'))
      fastForward(server, 5_000)
      await p.until(says('GOT IT!'))
      await p.run(`document.querySelector('.ch-btn-got').click()`)
      await p.until(says('Who guessed first?'))
      await assertFits(p, `pick-${players}p-${w}x${h}`, { checkSingleLineNames: true })
      if (w === 390 && h === 664 && players === 8) {
        const avatarPx = await p.run(`Math.round(document.querySelector('.ch-guesser-avatar').getBoundingClientRect().width)`)
        assert.ok(avatarPx >= 44, `8-player animals at 390x664 should be >= 44px, got ${avatarPx}px`)
      }
    } finally {
      await server.close()
    }
  }
})

test('TV results: no note or name is cut with 2, 5, and 8 players (12-letter names) at 1280x720 and 1920x1080', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  const NAMES_12 = [
    'AlexandriaXX',
    'Bartholomew1',
    'Christopher2',
    'Evangelina34',
    'Maximilian56',
    'Gwendolyn789',
    'Sebastian012',
    'Josephine345',
  ]

  for (const count of [2, 5, 8]) {
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(count * 31), restartDelayMs: null })
    try {
      const bots = []
      for (let i = 0; i < count; i++) bots.push(server.addBotPlayer({ name: NAMES_12[i] }))
      startCharades(server)

      // Score varied points so Results renders Star player, Best actor, Best guesser, and N guessed / N acted.
      const actTurn = (actorIdx, picks) => {
        fastForward(server, 5_000)
        for (const guesserIdx of picks) {
          const stage1 = server.getRoom().getState().stageNumber
          assert.ok(server.botDispatch(bots[actorIdx], { type: 'act', stage: stage1, action: 'got-it', fields: {} }).ok)
          if (count > 2) {
            const stage2 = server.getRoom().getState().stageNumber
            const guesser = guesserIdx === 'everyone' ? 'everyone' : bots[guesserIdx].playerId
            assert.ok(server.botDispatch(bots[actorIdx], { type: 'act', stage: stage2, action: 'pick', fields: { guesser } }).ok)
          } else {
            fastForward(server, 3_100)
          }
        }
        const st = server.getRoom().getState()
        if (st.status === 'playing') {
          assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: st.stageNumber }).ok)
        }
      }

      if (count === 2) {
        actTurn(0, [1, 1])
        actTurn(1, [0])
      } else {
        // p1 acts 3 (p2 guesses 2, p3 guesses 1), p2 acts 2 (p1 guesses 1, everyone guesses 1), p3 acts 1 (p4 guesses 1)
        actTurn(0, [1, 1, 2])
        actTurn(1, [0, 'everyone'])
        actTurn(2, [3])
      }
      while (server.getRoom().getState().status === 'playing') {
        assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: server.getRoom().getState().stageNumber }).ok)
      }
      assert.equal(server.getRoom().getState().status, 'results')

      for (const [w, h] of [[1280, 720], [1920, 1080]]) {
        const tv = await browser.page({ width: w, height: h, url: `${server.screenUrl}/` })
        await tv.until(says('guessed together!'))
        const audit = await tv.run(`(() => {
          const rows = [...document.querySelectorAll('.standing-row')];
          const cut = [];
          for (const el of document.querySelectorAll('.standing-name, .standing-note, .standing-score')) {
            if (el.scrollWidth > el.clientWidth + 1) {
              cut.push({ cls: el.className, text: el.textContent, scroll: el.scrollWidth, client: el.clientWidth });
            }
          }
          const notes = [...document.querySelectorAll('.standing-note')].map(el => el.textContent);
          return {
            rows: rows.length,
            hOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            cut,
            notes,
          };
        })()`)
        assert.equal(audit.rows, count, `${count}p ${w}x${h}: expected ${count} standing rows`)
        assert.equal(audit.hOverflow, false, `${count}p ${w}x${h}: horizontal overflow on TV results`)
        assert.deepEqual(audit.cut, [], `${count}p ${w}x${h}: cut text on TV results: ${JSON.stringify(audit.cut)}`)
        assert.ok(audit.notes.length >= 2, `${count}p ${w}x${h}: expected standing notes to render`)
      }
    } finally {
      await server.close()
    }
  }
})
