// The games with computer players in real pages, when somebody comes in during the last round of a game that
// began alone: the TV keeps to who played, and the new phone never reads that it beat the computer.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from './fixture-server.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'

const wave = caught => ({ caught, golden: 0, saves: 0, reach: 1, rain: 0, quick: 0, close: 0, crabs: 0, feet: 1, played: 1 })
// The settings for one round, what the room gets from it when the person lost or won, and the line under it.
const GAMES = {
  splash: { set: { rounds: 'one' }, row: '.splash-rounds', lost: { cells: [300, 900, 200, 100] }, won: { cells: [900, 300, 200, 100] } },
  canoe: { set: { races: 'one' }, row: '.canoe-races', lost: { places: [2, 1, 3, 4], close: false }, won: { places: [1, 2, 3, 4], close: false } },
  coconut: { set: { play: 'solo', waves: 'one' }, row: '.coconut-rounds',
    lost: { needed: 30, stars: 1, players: [3, 9, 2, 1].map(wave) }, won: { needed: 30, stars: 1, players: [9, 3, 2, 1].map(wave) } },
  // Their shortest game is three rounds, so there's no last round here.
  sumo: { set: { rounds: 'three' }, row: '.sumo-next', lost: { last: [1], stayed: true, bumps: [0, 0, 0, 0] } },
  boom: { set: { rounds: 'three' }, row: '.boom-against', lost: { order: [1, 9, 3, 2], hits: [0, 0, 0, 0], castles: [0, 0, 0, 0], comebacks: [0, 0, 0, 0] } },
  reef: { set: { runs: 'three' }, row: '.reef-rounds', lost: { runners: [0, 3, 2, 1].map(hearts => ({ hearts, shells: 1, survivedSteps: 300, gone: false, everActive: true })) } },
}

test('somebody comes in during the last round: whose rounds they were, and what each screen says at the end', { timeout: 240_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null, manualClock: true })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.querySelector('.avatar-tile')`)
  const room = () => server.getRoom().getState()
  const goOn = () => server.advanceTime(Math.max(0, server.getRoom().nextDeadline() - server.now()))
  const text = `document.body.innerText`

  let lion = null
  let bear = null
  for (const [game, { set, row, lost, won }] of Object.entries(GAMES)) for (const outcome of [lost, won].filter(Boolean)) {
    const which = `${game} ${outcome === won ? 'won' : 'lost'}`
    if (lion) for (const { tokenHash } of room().players) server.hub.dispatch({ type: 'leave', tokenHash })
    lion = server.addBotPlayer({ name: 'Lion' })
    for (const [key, value] of Object.entries(set)) {
      const done = server.hub.dispatch({ type: 'set-option', tokenHash: lion.tokenHash, game, key, value, stage: room().stageNumber })
      assert.ok(done.ok, `${which}: ${done.code}`)
    }
    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: lion.tokenHash, game, stage: room().stageNumber }).ok, which)
    goOn()
    assert.ok(['play', 'race'].includes(room().game.state.step), which)
    // Somebody comes in on a real phone in the middle of it.
    if (!won) bear = server.addBotPlayer({ name: 'Bear' })
    else {
      await phone.send('Page.navigate', { url: 'about:blank' })
      await phone.send('Page.navigate', { url: `${server.guestUrl}/#${server.getCode()}` })
      // An animal and who's playing, and from the second time on "Play as Bear".
      await phone.until(`document.getElementById('app')?.dataset.screen === 'avatar-pick'`, which)
      await phone.until(`(document.querySelector('.btn-who, .center-card .btn-primary, .avatar-tile:not([disabled])'))?.click() ||
        document.getElementById('app').dataset.screen !== 'avatar-pick'`, which)
      bear = null
    }
    assert.ok(room().players.length === 2, which)
    assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome }).ok, which)
    if (['splash', 'coconut'].includes(game)) {
      // Its place is kept before the numbers come.
      await tv.until(`document.querySelector('${row}')`, which)
      goOn()
    }
    const line = outcome === won ? 'Lion 1 \u00b7 Computer 0' : 'Lion 0 \u00b7 Computer 1'
    await tv.until(`document.querySelector('${row}')?.textContent === '${line}'`, which)
    if (!won) {
      server.hub.dispatch({ type: 'leave', tokenHash: lion.tokenHash })
      await tv.run('location.reload()') // Reef Run doesn't draw its results again for somebody who leaves.
      await tv.until(`document.body.innerText.includes('Salty') && !document.body.innerText.includes('Computer 1')`, which)
      continue
    }
    goOn()
    assert.equal(room().status, 'results', which)
    await tv.until(`document.querySelector('.results-winner-title')`, which)
    const said = outcome === won ? 'Lion beat the computer 1 to 0.' : 'The computer won 1 to 0.'
    await tv.until(`document.querySelector('.results-winner-title')?.textContent === '${said}'`, which)
    await phone.until(`${text}.includes('${said}')`, which)
    await phone.until(`document.body.innerText.includes('You’re in for the next game.')`, which)
    assert.doesNotMatch(await phone.run(text), /You beat|You won|You:|\d pts/, which)
  }
  assert.ok(bear)
})

test('alone against the computer: one line on the TV and on the phone, without points beside it', { timeout: 240_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null, manualClock: true })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const join = async () => {
    const phone = await browser.page({ width: 390, height: 844, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
    await phone.until(`document.querySelector('.avatar-tile:not([disabled])')`)
    await phone.run(`document.querySelector('.avatar-tile:not([disabled])').click()`)
    await phone.until(`(document.querySelector('.btn-who')?.click(), document.getElementById('app').dataset.screen !== 'avatar-pick')`)
    return phone
  }
  const phone = await join()
  const room = () => server.getRoom().getState()
  const [{ tokenHash }] = room().players
  const goOn = () => server.advanceTime(Math.max(0, server.getRoom().nextDeadline() - server.now()))
  const start = game => {
    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game, stage: room().stageNumber }).ok, game)
    while (room().game.state?.step !== 'play') goOn()
  }
  const list = `[...document.querySelectorAll('.mini-standing-row')].length`
  const title = `document.querySelector('.results-winner-title')?.textContent`

  assert.ok(server.hub.dispatch({ type: 'set-option', tokenHash, game: 'splash', key: 'rounds', value: 'one', stage: room().stageNumber }).ok)
  start('splash')
  assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome: GAMES.splash.lost }).ok)
  while (room().status !== 'results') goOn()
  await tv.until(`${title} === 'The computer won 1 to 0.'`)
  await phone.until(`document.body.innerText.includes('The computer won 1 to 0.')`)
  assert.equal(await phone.run(list), 0)
  assert.doesNotMatch(await phone.run('document.body.innerText'), /\d pts|You:/)
  // Whoever comes in now didn't play it.
  const late = await join()
  await late.until(`document.body.innerText.includes('The computer won 1 to 0.')`)
  await late.until(`document.body.innerText.includes('You’re in for the next game.')`)
  assert.doesNotMatch(await late.run('document.body.innerText'), /\d pts|You:|You won/)

  // Won, and somebody comes in while the last round is being counted.
  for (const { tokenHash } of room().players.slice(1)) server.hub.dispatch({ type: 'leave', tokenHash })
  await late.send('Page.navigate', { url: 'about:blank' })
  start('splash')
  assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome: GAMES.splash.won }).ok)
  while (room().game?.state?.step === 'play') goOn()
  assert.equal(room().status, 'playing')
  const bear = server.addBotPlayer({ name: 'Bear' })
  while (room().status !== 'results') goOn()
  await phone.until(`document.body.innerText.includes('You beat the computer 1 to 0.')`)
  await tv.until(`/^(?!You).+ beat the computer 1 to 0\\.$/.test(${title})`)
  await tv.until(`/In for the next game\\W+Bear/i.test(document.body.innerText)`)
  assert.equal(await phone.run(list), 0)
  assert.doesNotMatch(await phone.run('document.body.innerText'), /You won/, 'one line, not two')
  for (const page of [phone, tv]) assert.doesNotMatch(await page.run('document.body.innerText'), /\d pts|You:|You won/)
  server.hub.dispatch({ type: 'leave', tokenHash: bear.tokenHash })
  await tv.until(`${title} === 'You beat the computer 1 to 0.'`)
})
