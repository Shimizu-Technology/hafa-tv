// Real HTTP/SSE wire-privacy and real browser panel tests for Who's Most Likely To (`likely`).

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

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
  } catch { /* stream closed */ }
}

async function openPhone(server, avatar) {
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
    if (event === 'beat' && phone.connection) void post('/api/here', { connection: phone.connection }).catch(() => {})
  })
  return Object.assign(phone, {
    post,
    stop: () => stop.abort(),
    act: (action, fields, more = {}) => post('/api/do', {
      connection: phone.connection, type: 'act', stage: phone.view.stageNumber, action, fields, ...more,
    }),
  })
}

async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`waited for ${typeof what === 'function' ? what() : what}`)
}

test('HTTP/SSE wire audit: who voted for whom never leaves the server in any byte, and private files stay 404', async t => {
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(17), restartDelayMs: null })
  const phones = []
  const tv = { bytes: '', view: null }
  const stopTv = new AbortController()
  t.after(async () => {
    stopTv.abort()
    for (const phone of phones) phone.stop()
    await server.close()
  })

  // 1. Asset exposure checks
  const base = '/games/likely/'
  const get = async (origin, path) => (await fetch(origin + path)).status
  for (const file of ['phone.js', 'phone.css', 'icon.svg', 'crown.svg']) {
    assert.equal(await get(server.guestUrl, base + file), 200, `guest ${file}`)
  }
  for (const file of ['screen.js', 'screen.css', 'icon.svg', 'crown.svg']) {
    assert.equal(await get(server.screenUrl, base + file), 200, `tv ${file}`)
  }
  for (const file of ['game.json', 'rules.mjs', 'questions.mjs', 'rules.test.mjs', 'panels.test.mjs', 'bot.test.mjs', 'data/titles.json', 'data/']) {
    assert.equal(await get(server.guestUrl, base + file), 404, `guest private ${file}`)
    assert.equal(await get(server.screenUrl, base + file), 404, `tv private ${file}`)
  }
  for (const file of ['screen.js', 'screen.css']) assert.equal(await get(server.guestUrl, base + file), 404)
  for (const file of ['phone.js', 'phone.css']) assert.equal(await get(server.screenUrl, base + file), 404)

  // 2. Full round over HTTP + SSE with 4 phones
  for (const avatar of server.content.avatars.slice(0, 4)) phones.push(await openPhone(server, avatar))
  void readEvents(await fetch(`${server.screenUrl}/stream`, { signal: stopTv.signal }), tv, (event, data) => {
    if (event === 'state') tv.view = data
  })
  await until(() => phones.every(p => p.connection && p.view), 'all connected')

  const crown = phones[0]
  assert.equal((await crown.post('/api/do', {
    connection: crown.connection,
    type: 'start-game',
    game: 'likely',
    stage: crown.view.stageNumber,
  })).status, 200)

  await until(() => tv.view?.panel?.phase === 'intro' && phones.every(p => p.view?.panel?.phase === 'intro'), 'intro')
  for (const p of phones) await p.post('/api/here', { connection: p.connection })
  server.advanceTime(5_100)
  await until(() => tv.view?.panel?.phase === 'prompt' && phones.every(p => p.view?.panel?.phase === 'prompt'), 'prompt')
  for (const p of phones) await p.post('/api/here', { connection: p.connection })
  server.advanceTime(4_100)
  await until(
    () => tv.view?.panel?.phase === 'vote' && phones.every(p => p.view?.panel?.phase === 'vote'),
    () => `vote (tv=${tv.view?.panel?.phase}, phones=${phones.map(p => p.view?.panel?.phase).join(',')})`,
  )

  // Cast distinct votes (p1->p2, p2->p2, p3->p2, p4->p1)
  const picks = [1, 1, 1, 0]
  for (let i = 0; i < 4; i++) {
    const res = await phones[i].act('vote', { pick: picks[i] })
    assert.equal(res.status, 200)
    assert.deepEqual(res.reply, { voted: true })
  }
  await until(() => tv.view?.panel?.phase === 'tally', 'tally')
  const preShowBytes = [tv, ...phones].map(stream => stream.bytes)
  server.advanceTime(4_000)
  await until(() => tv.view?.panel?.phase === 'show' && phones.every(p => p.view?.panel?.phase === 'show'), 'show')

  // Inspect EVERY byte received by TV and all 4 phones!
  for (const { bytes } of [tv, ...phones]) {
    assert.ok(bytes.length > 500)
    assert.equal(/"votes"|"votedIds"|"choice"|"pick"|"matched"|"crowdPoints"/.test(bytes), false)
    assert.equal(/"score":[1-9]/.test(bytes), false)
  }
  // No points during likely ("points": false -> score is null for everyone on TV and phones).
  for (const player of tv.view.players) assert.equal(player.score, null)
  for (const phone of phones) assert.equal(phone.view.you.score, null)
  // Confirm award title was NOT sent in any byte before `show`!
  assert.equal(tv.view.panel.phase, 'show')
  assert.ok(typeof tv.view.panel.title === 'string' && tv.view.panel.title.length > 0)
  for (const bytes of preShowBytes) {
    assert.equal(bytes.includes(tv.view.panel.title), false, 'award title leaked over SSE before show')
  }
})

test('real browser pages: 2 players blocked, 3 players play through reload, latecomer, 0-vote round, and results', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], random: mulberry32(29), restartDelayMs: null })
  t.after(() => server.close())

  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })

  const room = () => server.getRoom().getState()
  const act = (bot, action, fields) => server.botDispatch(bot, { type: 'act', stage: room().stageNumber, action, fields })

  await phone.until(`document.querySelector('.avatar-tile') !== null`, 'avatar picker')
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await until(() => room().players.length === 1, 'host joined')

  // Choose and start through the server so this test does not depend on shared lobby wording.
  assert.equal(server.hub.dispatch({ type: 'choose', game: 'likely', ahead: true }).ok, true)

  // With only 2 players, Who's Most Likely To is refused ("needs 3").
  const bots = [server.addBotPlayer({ name: 'GRANDMA MARY' })]
  assert.equal(
    server.hub.dispatch({ type: 'operator-start', game: 'likely', stage: room().stageNumber }).ok,
    false,
    'should require at least 3 players',
  )

  // Add 3rd player -> now starts!
  bots.push(server.addBotPlayer({ name: 'Mommy' }))
  assert.equal(
    server.hub.dispatch({ type: 'operator-start', game: 'likely', stage: room().stageNumber }).ok,
    true,
  )
  await tv.until(says('Tap who!'))
  assert.equal(await tv.run(`document.getElementById('round-pill').textContent`), 'Get Ready')

  server.advanceTime(5_000)
  await tv.until(says('Read it out loud, then vote!'))
  server.advanceTime(4_000)
  await phone.until(`document.querySelectorAll('.game-likely .lk-card').length === 3`)

  // Tap feedback check (<100 ms & UI-07 zero layout shift)
  const tap = await phone.run(`(() => {
    const btn = document.querySelectorAll('.game-likely .lk-card')[1]
    const before = btn.getBoundingClientRect()
    const t0 = performance.now()
    btn.click()
    const picked = btn.classList.contains('is-picked')
    const ms = performance.now() - t0
    const after = btn.getBoundingClientRect()
    return { picked, ms, topDelta: Math.abs(after.top - before.top), heightDelta: Math.abs(after.height - before.height) }
  })()`)
  assert.equal(tap.picked, true)
  assert.ok(tap.ms < 100, `tap took ${tap.ms} ms`)
  assert.equal(tap.topDelta, 0)
  assert.equal(tap.heightDelta, 0)
  await phone.until(says('Vote locked in'))

  // Reload the phone mid-vote -> restores "Vote locked in" with all buttons disabled!
  await phone.run(`location.reload()`)
  await phone.until(says('Vote locked in'))
  assert.equal(await phone.run(`document.querySelectorAll('.game-likely .lk-card:not(:disabled)').length`), 0)

  // Latecomer joins mid-Q1 -> sees "You're in next"!
  const late = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await late.until(`document.querySelectorAll('.avatar-tile:not(:disabled)').length > 0`, 'latecomer avatar picker')
  await late.run(`document.querySelectorAll('.avatar-tile:not(:disabled)')[0].click()`)
  await late.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await late.until(says("You're in next"))

  // Finish Q1
  act(bots[0], 'vote', { pick: 1 })
  act(bots[1], 'vote', { pick: 1 })
  await tv.until(`document.querySelector('.game-likely .lk-arena-wrap.is-tally') !== null`)
  server.advanceTime(4_000)
  await tv.until(`document.querySelectorAll('.game-likely .lk-col-crown').length === 1`)

  // Q2: Latecomer now plays! Test 0-vote timeout round cleanly!
  server.advanceTime(9_000)
  await tv.until(says('Question 2 of 8'))
  server.advanceTime(4_000)
  await late.until(`document.querySelectorAll('.game-likely .lk-card').length === 4`)
  server.advanceTime(15_100)
  await tv.until(says('No votes this round!'))
  // Both phones: one that still shows question 2, with its cards still on, would vote there, and that vote is lost.
  for (const each of [phone, late]) await each.until(says('Everyone stayed quiet!'))

  // Finish Q3..Q8 via quick votes to reach results.
  // On Q3, force a 2-2 tie between two-line "GRANDMA MARY" and one-line "Mommy" and verify pillars align!
  server.advanceTime(4_000) // EMPTY_SHOW_MS
  for (let r = 3; r <= 8; r++) {
    await tv.until(says(`Question ${r} of 8`))
    server.advanceTime(4_000)
    for (const each of [phone, late]) await each.until(`document.querySelectorAll('.game-likely .lk-card:not(:disabled)').length === 4`)
    if (r === 3) {
      await phone.run(`document.querySelectorAll('.game-likely .lk-card')[1].click()`)
      await late.run(`document.querySelectorAll('.game-likely .lk-card')[1].click()`)
      act(bots[0], 'vote', { pick: 2 })
      act(bots[1], 'vote', { pick: 2 })
    } else {
      await phone.run(`document.querySelectorAll('.game-likely .lk-card')[0].click()`)
      await late.run(`document.querySelectorAll('.game-likely .lk-card')[0].click()`)
      act(bots[0], 'vote', { pick: 0 })
      act(bots[1], 'vote', { pick: 0 })
    }
    await tv.until(`document.querySelector('.game-likely .lk-arena-wrap.is-tally') !== null`)
    assert.equal(Object.keys(room().game.state.round.votes).length, 4, `question ${r}: every vote has arrived`)
    server.advanceTime(4_000)
    await tv.until(`document.querySelector('.game-likely .lk-award-badge') !== null`)
    if (r === 3) {
      const tieCheck = await tv.run(`(() => {
        // The pillars may still be growing.
        for (const moving of document.getAnimations()) { try { moving.finish() } catch {} }
        const cols = [...document.querySelectorAll('.game-likely .lk-col')]
        const a = cols.find(c => c.textContent.includes('GRANDMA MARY'))
        const b = cols.find(c => c.textContent.includes('Mommy'))
        const pa = a.querySelector('.lk-pillar').getBoundingClientRect()
        const pb = b.querySelector('.lk-pillar').getBoundingClientRect()
        return {
          topDiff: Math.abs(pa.top - pb.top),
          bottomDiff: Math.abs(pa.bottom - pb.bottom),
        }
      })()`)
      assert.ok(tieCheck.topDiff <= 1, `tied pillars uneven at top: ${tieCheck.topDiff}px`)
      assert.ok(tieCheck.bottomDiff <= 1, `tied pillars uneven at bottom: ${tieCheck.bottomDiff}px`)
    }
    server.advanceTime(9_000)
  }

  await tv.until(says('The family has spoken!'))
  await tv.until(says('Suspiciously Innocent'))
  await phone.until(says('The family has spoken!'))
  // Starting a second game from results works cleanly
  assert.equal(
    server.hub.dispatch({ type: 'operator-start', game: 'likely', stage: room().stageNumber }).ok,
    true,
  )
  await tv.until(says('Tap who!'))
})
