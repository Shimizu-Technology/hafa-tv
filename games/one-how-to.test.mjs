// One how-to before a game, who does what in every round, another game on the TV too, an end that's true, and one colour
// for each person. The room's side first, then the real signed TV page with the remote's keys only.

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { HOW_TO_MS } from './how-to.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { endWords, isAgainstWords } from './rivals.mjs'
import { READ_MS, createRoom } from './room.mjs'
import { openBrowser } from './test-browser.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'
import { startRelay } from './try/relay.mjs'
import { samplePhotos } from './try/photos.mjs'
import { TV_ADDRESS, startServer } from './try/server.mjs'

const Screen = createRequire(import.meta.url)('./screen/screen.js')
const { modules } = await loadModules([MODULES_DIR])
const LIVE = modules.filter(({ manifest }) => manifest.kind === 'live').map(({ manifest }) => manifest.id)
const { list: photos } = await samplePhotos([MODULES_DIR]) // Made up, for a moving game that needs some.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

function table({ players = 3, ...more } = {}) {
  let now = 1_000
  const room = createRoom({ now, random: mulberry32(7), packs: [makeKidsPack(), makeWordsPack()], modules, howToMs: HOW_TO_MS, ...more })
  const run = command => room.dispatch(command, now)
  const state = () => room.getState()
  const send = (n, type, fields = {}) => run({ type, tokenHash: `t${n}`, stage: state().stageNumber, ...fields })
  const join = n => assert.ok(run({ type: 'join', code: state().code, tokenHash: `t${n}`, avatar: DEFAULT_AVATARS[n - 1], connectionId: `c${n}` }).ok)
  run({ type: 'photos', photos })
  for (let n = 1; n <= players; n++) join(n)
  return {
    state, run, send, join,
    leave: n => run({ type: 'leave', tokenHash: `t${n}` }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    tv: () => room.view({ role: 'tv' }, now),
    phone: n => room.view({ role: 'player', tokenHash: `t${n}` }, now),
    over() { for (let i = 0; i < 300 && state().status === 'playing'; i++) if (!run({ type: 'operator-skip', stage: state().stageNumber }).ok) this.wait(20_000) },
  }
}

test('a moving game goes straight to its own screen with the thumb, long enough to read, and OK goes on', () => {
  assert.ok(LIVE.length >= 9)
  for (const game of LIVE) {
    const t = table()
    assert.ok(t.send(1, 'start-game', { game }).ok, game)
    const first = t.tv()
    assert.deepEqual([first.stage, first.panel.step, first.ready], ['playing', 'ready', true], game)
    assert.ok(first.timeLeftMs >= READ_MS, `${game}: ${first.timeLeftMs}`)
    t.wait(READ_MS - 1)
    assert.equal(t.tv().ready, true, game)
    // It goes on by itself.
    t.wait(first.timeLeftMs - READ_MS + 1)
    assert.deepEqual([t.tv().ready, t.tv().panel.step === 'ready'], [undefined, false], game)

    const ok = table()
    ok.send(1, 'start-game', { game })
    assert.ok(ok.run({ type: 'operator-continue', game }).ok, game)
    assert.equal(ok.tv().ready, undefined, game)
    assert.equal(ok.run({ type: 'operator-continue', game }).code, 'not-now', `${game}: a second OK skips no round`)
  }
})

test('the same game again keeps the time its own rules give the first screen', () => {
  const t = table()
  t.send(1, 'start-game', { game: 'sumo' })
  t.over()
  t.send(1, 'start-game', { game: 'sumo' })
  assert.ok(t.tv().ready && t.tv().timeLeftMs < READ_MS)
})

test('every screen of every game says who does what', () => {
  for (const { manifest } of modules) {
    const t = table()
    t.send(1, 'start-game', { game: manifest.id })
    if (t.tv().stage === 'how-to') t.send(1, 'continue')
    for (let i = 0; i < 12 && t.state().status === 'playing'; i++) {
      const { doing, panel } = t.tv()
      assert.match(doing, /^(Everybody|Everybody else|One by one|The imposter|\{actorId\})[ :]/, `${manifest.id}: ${doing}`)
      for (const [, field] of doing.matchAll(/\{(\w+)\}/g)) assert.ok(t.state().players.some(({ id }) => id === panel[field]), `${manifest.id} ${field}`)
      if (!t.run({ type: 'operator-skip', stage: t.state().stageNumber }).ok) t.wait(5_000)
    }
  }
})

test('only the phone that chooses brings the TV to the games, after a game', () => {
  const t = table()
  assert.equal(t.send(1, 'another-game').code, 'wrong-stage')
  t.send(1, 'start-game', { game: 'sumo' })
  t.over()
  assert.equal(t.tv().choosing, undefined)
  assert.equal(t.send(2, 'another-game').code, 'not-host')
  assert.equal(t.send(1, 'another-game', { stage: 1 }).code, 'stale-stage')
  assert.ok(t.send(1, 'another-game').ok)
  assert.equal(t.tv().choosing, true)
  t.send(1, 'start-game', { game: 'sumo' })
  t.over()
  assert.equal(t.tv().choosing, undefined, 'a new game ends with its own results')
})

test('a person has one colour in every game, also after somebody left', () => {
  const t = table({ players: 4 })
  t.leave(2)
  const slots = Object.fromEntries(t.state().players.map(({ id, colorSlot }) => [id, colorSlot]))
  assert.deepEqual(Object.values(slots), [0, 2, 3])
  for (const game of LIVE) {
    t.send(1, 'start-game', { game })
    const list = Object.values(t.tv().panel).find(value => Array.isArray(value) && value.some(item => item?.id && 'slot' in item))
    assert.deepEqual(Object.fromEntries(list.filter(({ id }) => id in slots).map(({ id, slot }) => [id, slot])), slots, game)
    t.over()
  }
})

test('the end is true: nobody left, no points, and the computer', () => {
  const people = (...scores) => scores.map((score, i) => ({ id: `p${i + 1}`, name: ['Lion', 'Bear'][i], avatar: `avatar-0${i + 1}`, place: 1, score }))
  const line = view => { const { title, reason, winners, hideList = false } = Screen.resultsWinnerLine(view); return [title, reason, winners.length, hideList] }
  const here = [{ id: 'p1', connected: true, away: false }]
  assert.deepEqual(line({ players: here, standings: people(0, 0) }), ['No points this time', 'So nobody won.', 0, false])
  assert.deepEqual(line({ players: [{ id: 'p1', connected: false, away: true }], endReason: 'too-few-players', endMessage: 'Canoe Race needs 1 player.', standings: people(0) }),
    ['Everybody left', 'Point your phone\u2019s camera at the TV to play again', 0, true])
  assert.deepEqual(line({ players: here, standings: people(7), moment: { text: 'The computer won 3 to 0.', ids: ['p1'] }, againstComputer: true }).slice(0, 2), ['The computer won 3 to 0.', ''])
  assert.deepEqual(line({ players: here, standings: people(3, 0) }).slice(0, 2), ['Lion & Bear tied for 1st!', '3 points'], 'points, and the places the room gave')

  for (const [won, lost] of [[3, 0], [0, 3], [1, 1], [0, 0]]) assert.ok(isAgainstWords(endWords(won, lost)), 'the room knows an ending against the computer')
  for (const text of ['Level with the computer at 40!', 'Level with the computer, 5 each!']) assert.ok(isAgainstWords(text), text)
  assert.equal(isAgainstWords('Coral team won 3 to 0.'), false)
})

const KEYS = { ArrowRight: 39, Enter: 13, Backspace: 8 }
test('on the TV: the line, OK on the first screen, and the games when a phone looks for another one', { timeout: 120_000 }, async t => {
  const server = await startServer({ moduleDirs: [MODULES_DIR], random: mulberry32(4) })
  t.after(() => server.close())
  const relay = await startRelay({ name: 'TV', address: TV_ADDRESS, to: server.screenPort, random: Math.random })
  t.after(() => relay.close())
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--proxy-server=${relay.url}`, '--proxy-bypass-list=<-loopback>'] })
  if (!browser) return t.skip('no Chrome here')
  await server.openTv()
  const tv = await browser.page({ width: 1920, height: 1080, url: server.tvUrl })
  await server.matchTv()
  const state = () => server.room().getState()
  const ok = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  const send = (type, fields = {}) => ok({ type, tokenHash: 't1', stage: state().stageNumber, ...fields })
  const press = async key => {
    for (const type of ['keydown', 'keyup']) await tv.run(`document.dispatchEvent(new KeyboardEvent('${type}', { key: '${key}', keyCode: ${KEYS[key]}, bubbles: true, cancelable: true }))`)
  }
  const at = screen => tv.until(`document.getElementById('stage').getAttribute('data-screen') === '${screen}'`)
  const line = () => tv.run(`document.getElementById('header-context').textContent`)
  // Two lines at the most, 36 px or more, and never into the letters beside it.
  const fits = async () => {
    const { ok, saw } = await tv.run(`(() => {
      const words = document.createRange()
      words.selectNodeContents(document.getElementById('header-context'))
      const [box, next] = [words, document.querySelector('.topbar-right')].map(node => node.getBoundingClientRect())
      const size = parseFloat(getComputedStyle(document.getElementById('header-context')).fontSize)
      return { ok: size >= 36 && box.height <= 84 && box.right <= next.left && box.top >= 48, saw: [size, box.top, box.right, box.height, next.left].join() }
    })()`)
    assert.ok(ok, saw)
  }
  const over = async () => {
    for (let i = 0; i < 200 && state().status === 'playing'; i++) {
      server.hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
      await pause(60)
    }
    await at('results')
  }
  await tv.until(`document.querySelector('.tv-join-title') !== null`)
  for (const n of [1, 2]) {
    ok({ type: 'join', code: state().code, avatar: `avatar-0${n}`, tokenHash: `t${n}`, connectionId: `c${n}` })
    ok({ type: 'set-name', tokenHash: `t${n}`, name: 'WWWWWWWWWWWW'.slice(n) })
  }

  send('start-game', { game: 'canoe' })
  await tv.until(`document.querySelector('.canoe-demo') !== null`)
  assert.equal(await line(), 'Starts by itself. Ready now? Press OK.')
  await fits()
  await pause(1_000)
  await press('Enter')
  await tv.until(`document.getElementById('header-context').textContent === 'Everybody: slide your thumb'`)
  assert.equal(await tv.run(`document.getElementById('round-bar').hidden`), true, 'that OK was for the game')
  await fits()

  // A phone looks for another game, and the TV shows them all. A new choice moves the ring.
  await over()
  send('another-game')
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 18`)
  assert.equal(await tv.run(`document.querySelector('.is-focused').dataset.focusKey`), 'game:canoe')
  send('choose-game', { game: 'charades' })
  await tv.until(`document.querySelector('.is-focused')?.dataset.focusKey === 'game:charades'`)

  send('start-game', { game: 'charades' })
  await at('how-to')
  assert.equal(await tv.run(`document.querySelectorAll('.howto-pictures img[src*="/art/how-"]').length`), 2)
  send('continue')
  await tv.until(`/^W+ acts out the word on their phone$/.test(document.getElementById('header-context').textContent)`)
  await fits()
  await over()

  // An older phone page never says that it looks. Its first choice brings the TV along.
  send('choose-game', { game: 'draw' })
  await tv.until(`document.querySelector('.is-focused')?.dataset.focusKey === 'game:draw'`)
  send('start-game', { game: 'draw' })
  await at('how-to')
  assert.equal(await tv.run(`[...document.querySelectorAll('.howto-pictures img')].map(img => img.getAttribute('src')).join()`),
    '/art/how-phone-draw.svg,/art/how-phone-choices.svg,/art/how-thumb.svg,/art/how-thumb.svg')
})
