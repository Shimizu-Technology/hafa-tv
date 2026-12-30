// The TV loads its page again: the real server, the real page and real phones, in a real browser.
// PICTURES=<folder> keeps a picture of what each screen says.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { HOST, startTvServer, until } from './live/tv-server.mjs'
import { MODULES_DIR } from './modules.mjs'
import { openBrowser } from './test-browser.mjs'

const NEXT_ATTEMPT = '22222222222222222222222222222222'
const LOST = 'This game can’t go on. Press Home on the remote.'
const WAITS = 'Waiting for the TV. Stuck? Press Home on the remote.'

// Which round and step the TV was sent, from its first event on.
const LISTEN = `{
  const Real = EventSource
  window.heard = []
  window.EventSource = class extends Real {
    constructor(...all) {
      super(...all)
      for (const type of ['scene', 'frame']) this.addEventListener(type, ({ data }) => {
        const { r, t } = JSON.parse(data)
        heard.push({ type, r, t })
      })
    }
  }
}`
const SCREEN = 'document.getElementById("stage")?.dataset.screen'
const TEXT = 'document.getElementById("screen-root").textContent'
const BAR = '(bar => bar.hidden ? "" : bar.textContent.trim())(document.getElementById("reconnect-bar"))'

async function openHouse(t, phoneSizes = [[320, 568], [390, 844]]) {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] })
  if (!browser) return t.skip('no Chrome here')
  const server = await startTvServer({ moduleDirs: [MODULES_DIR] })
  t.after(() => server.close())
  const { hub, origin, screenOrigin } = server.games
  const url = `${screenOrigin}/`
  const openTv = async () => {
    const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: LISTEN })
    return Object.assign(page, {
      go: to => page.send('Page.navigate', { url: to }),
      // Only the page that comes after it can answer.
      async reload() {
        await page.run('window.isOld = true')
        await page.send('Page.reload')
        await page.until('!window.isOld && document.readyState === "complete"', 'the page to load again')
      },
    })
  }
  const state = () => hub.getRoom()?.getState()
  const signIn = async (tv, attempt) => {
    const said = () => server.said.some(message => message.type === 'shown' && (!attempt || message.attempt === attempt))
    await tv.go(url)
    await until(said, 'the TV to sign in')
    server.tell({ type: 'matched', ...(attempt ? { attempt } : {}) })
    await tv.until(`${SCREEN} === "lobby"`, 'the lobby')
  }
  const tv = await openTv()
  await signIn(tv)
  const phones = []
  for (const [i, [width, height]] of phoneSizes.entries()) {
    const phone = await browser.page({ width, height, mobile: true, url: `${origin}/#${state().code}` })
    await phone.until(`(document.querySelector('.btn-who, .avatar-tile:not([disabled])')?.click(), document.getElementById("app").dataset.screen === 'lobby')`, 'the phone to come in', 10_000)
    assert.equal(state().players.length, i + 1)
    phones.push(phone)
  }
  const start = game => {
    assert.ok(hub.dispatch({ type: 'choose', game }).ok)
    assert.ok(hub.dispatch({ type: 'operator-start', game, stage: state().stageNumber }).ok)
    hub.dispatch({ type: 'operator-continue', game }) // Past the how-to.
  }
  const keep = (page, name) => (process.env.PICTURES ? page.shot(join(process.env.PICTURES, `${name}.png`)) : null)
  return { browser, server, hub, url, tv, openTv, signIn, phones, state, start, keep }
}

test('the TV picks the room up again in the lobby, in a game of turns and in a live one, also twice', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, phones, hub, state, start, keep, url } = house

  const room = hub.getRoom()
  await tv.reload()
  await tv.until(`${SCREEN} === "lobby" && ${TEXT}.includes("${state().code}")`, 'the same lobby')

  // Away long enough to see what the phones say.
  start('match')
  await until(() => state().game?.stage === 'question', 'a question')
  await tv.go('about:blank')
  for (const phone of phones) await phone.until(`${BAR} === ${JSON.stringify(WAITS)}`, 'the phone to say that the game waits')
  await keep(phones[0], 'phone-320-waits')
  await keep(phones[1], 'phone-390-waits')
  const stage = state().stageNumber
  const left = hub.getRoom().view({ role: 'tv' }, performance.now()).timeLeftMs
  await new Promise(resolve => setTimeout(resolve, 2_000))
  assert.equal(hub.getRoom().view({ role: 'tv' }, performance.now()).timeLeftMs, left, 'no time goes by')
  await tv.go(url)
  await tv.until(`${SCREEN} === "match-question"`, 'the question')
  assert.equal(state().stageNumber, stage)
  await keep(tv, 'tv-question-again')
  for (const phone of phones) await phone.until(`${BAR} === ""`, 'the phone to go on')

  // Twice in a row, the second time before the first is through.
  await tv.send('Page.reload')
  await tv.reload()
  await tv.until(`${SCREEN} && ${SCREEN} !== "connecting" && !${TEXT}.includes("Press Home")`, 'the game')
  assert.equal(hub.getRoom(), room)

  // Eel Feast goes on from the step it had come to.
  hub.dispatch({ type: 'operator-stop', game: 'match', stage: state().stageNumber })
  start('eels')
  await tv.until('heard.length > 0 && heard.at(-1).t > 60', 'the eels to swim')
  for (let time = 1; time <= 2; time++) {
    const before = await tv.run('heard.at(-1)')
    await tv.reload()
    await tv.until('heard.length > 20', 'the eels again')
    const [first] = await tv.run('heard')
    assert.deepEqual([first.type, first.r], ['scene', before.r])
    assert.ok(first.t >= before.t && first.t - before.t < 30, `from step ${before.t} to ${first.t}`)
  }
  await keep(tv, 'tv-eels-again')
  assert.equal(hub.getRoom(), room)
})

test('a TV that has forgotten its key says so, the room closes, and the next game starts at once', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, phones, hub, state, start, keep, server, signIn, openTv, url } = house
  start('match')
  await until(() => state().game?.stage === 'question', 'a question')

  // Another browser at the TV's address gets nowhere, and the TV doesn't notice.
  const room = hub.getRoom()
  const stranger = await openTv()
  await stranger.go(url)
  await stranger.until(`${TEXT} === ${JSON.stringify(LOST)}`, 'the stranger to be told')
  assert.equal(await stranger.run('heard.length'), 0)
  assert.equal(hub.getRoom(), room)
  assert.ok(await tv.run(`!${TEXT}.includes("Press Home")`))

  // The browser forgets everything.
  await tv.run('new Promise(done => { indexedDB.deleteDatabase("hafa-tv").onsuccess = done }).then(() => true)')
  const stage = state().stageNumber
  await tv.reload()
  await tv.until(`${TEXT} === ${JSON.stringify(LOST)}`, 'the TV to say it')
  await keep(tv, 'tv-forgot')
  await phones[0].until(`${BAR} === ${JSON.stringify(WAITS)}`, 'the phone to say what to do')
  assert.equal(state()?.stageNumber, stage, 'the game stands still')

  // Home on the remote: the page goes, and the TV service sees it.
  await tv.go('about:blank')
  server.tell({ type: 'gone' })
  await until(() => hub.getRoom() === null, 'the room to close')
  for (const phone of phones) await phone.until('document.body.innerText.includes("The games are over")', 'the phone to say that it is over')
  await keep(phones[1], 'phone-390-over')

  server.tell({ type: 'open', attempt: NEXT_ATTEMPT, tv: '127.0.0.1' })
  await until(() => server.said.some(({ type, attempt }) => type === 'armed' && attempt === NEXT_ATTEMPT), 'the next game')
  await signIn(tv, NEXT_ATTEMPT)
  assert.notEqual(hub.getRoom(), room)
  await tv.reload()
  await tv.until(`${SCREEN} === "lobby"`, 'the new lobby again')

  // Loaded again on its way back to the photos, it stays on that way, and then says that it's over.
  hub.closeRoom('tv-end-game')
  await tv.reload()
  await tv.until(`${TEXT} === "Back to the photos…"`, 'the way back')
  assert.equal(server.said.filter(({ type }) => type === 'finish').length, 1)
})
