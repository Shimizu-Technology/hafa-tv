// The TV's own page around Shape Up, in a real browser: what it shows while the Mac draws the game, and when it turns out that it can't.
import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

test('when no Mac draws for this TV, the page around the game is back at once, with "Games" beside the Back key', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const p = server.addBotPlayer(), state = () => server.getRoom().getState(), view = () => server.getRoom().view({ role: 'tv' }, server.now())
  const does = command => assert.ok(server.botDispatch(p, { stage: state().stageNumber, ...command }).ok, command.type)
  does({ type: 'start-game', game: 'shapes' })
  does({ type: 'act', action: 'camera', fields: { on: 'yes' } })
  server.hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
  assert.equal(state().game.state.step, 'play')
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.EventSource = class { addEventListener() {} close() {} }' })
  await tv.send('Page.navigate', { url: `${server.screenUrl}/` })
  await tv.until(`typeof HafaGameScreen === 'object' && document.readyState === 'complete'`)
  const open = onVideo => tv.run(`(() => {
    const at = id => document.getElementById(id), back = document.createElement('div')
    at('stage').classList.add('tv-mode')
    at('screen-root').replaceChildren()
    back.innerHTML = '<span class="back-key">Back</span><span class="back-text">Games</span>'
    window.back = back
    window.off = false
    window.video = { isOff: () => off, isShown: () => false, glass: () => null }
    for (const name of ['cover', 'wait', 'take', 'follow', 'leave', 'close']) video[name] = () => {}
    window.page = HafaGameScreen.createScreenRenderer({ stageEl: at('stage'), screenRoot: at('screen-root'), headerContext: at('header-context'), roundPill: at('round-pill'), joinLine: at('join-line'), joinLetters: at('join-letters'), backHint: back },
      { onSignal() {}, onPhotos() {}, ${onVideo} })
    page.setView(${JSON.stringify(view())})
  })()`)
  const shows = `[document.getElementById('stage').getAttribute('data-look'), back.querySelector('.back-text').hidden, getComputedStyle(document.querySelector('.brand')).display === 'none']`
  const canvas = `document.querySelector('.game-shapes canvas')`

  await open('onVideo: (parent, tools) => { window.changed = tools.changed; return video }')
  await tv.until(canvas)
  await tv.run(`page.setView(${JSON.stringify(view())})`)
  await tv.until(`document.getElementById('stage').getAttribute('data-look') === 'shapes'`)
  assert.deepEqual(await tv.run(shows), ['shapes', true, true], 'the Mac has the whole screen')
  await tv.run('off = true; changed(false)') // Nothing else comes from the server here.
  assert.deepEqual(await tv.run(shows), [null, false, false])

  await open('')
  await tv.until(canvas)
  assert.deepEqual(await tv.run(shows), [null, false, false], 'and so it is where no Mac ever draws')
})
