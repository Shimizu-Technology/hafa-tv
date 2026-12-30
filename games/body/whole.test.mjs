// Every body game from the first choice to its first round, with nothing left out between: the real camera page finds a
// made-up body, its numbers go through the real server into the game, and the game goes on because of them.
// Skipped where there is no Chrome. PICTURES=<folder> keeps a picture of the TV and the phone in each.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { modelAssets } from '../test-model.mjs'
import { startFixtureServer } from '../fixture-server.mjs'
import { until } from '../live/tv-server.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { samplePhotos } from '../try/photos.mjs'

// Stands in the middle of the picture. Both hands go up and down, all the time.
const REACHER = `
export class PoseLandmarker {
  static async createFromOptions() { return new PoseLandmarker() }
  close() {}
  detectForVideo(picture, at, done) {
    const up = (1 - Math.cos(at / 1500 * Math.PI)) / 2
    const p = (x, y) => ({ x, y, visibility: 1 })
    const body = Array.from({ length: 33 }, () => p(0.50, 0.27))
    body[11] = p(0.55, 0.37); body[12] = p(0.45, 0.37)
    body[13] = p(0.58, 0.46 - 0.18 * up); body[14] = p(0.42, 0.46 - 0.18 * up)
    body[15] = p(0.58, 0.55 - 0.40 * up); body[16] = p(0.42, 0.55 - 0.40 * up)
    body[23] = p(0.535, 0.59); body[24] = p(0.465, 0.59)
    body[25] = p(0.535, 0.74); body[26] = p(0.465, 0.74)
    body[27] = p(0.535, 0.89); body[28] = p(0.465, 0.89)
    done({ landmarks: [body] })
  }
}`
const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`
// The numbers of the live round as the TV gets them (`frame` in body.mjs): how many came after "go" with somebody seen in
// them, and how low and how high a hand was in the outline.
const LISTEN = `window.live = { seen: 0, low: 0, high: 100 }
  const Stream = EventSource
  window.EventSource = class extends Stream {
    constructor(...given) {
      super(...given)
      for (const name of ['scene', 'frame']) this.addEventListener(name, ({ data }) => {
        const [kind, [clock], [[here]], [, body]] = JSON.parse(data).f
        if (kind !== 2 || clock <= 0 || here !== 1 || !body?.length) return
        const hand = body[5 * 2 + 1]
        live.seen += 1
        if (hand >= 0) Object.assign(live, { low: Math.max(live.low, hand), high: Math.min(live.high, hand) })
      })
    }
  }`
const press = text => `(() => { const button = [...document.querySelectorAll('button')].find(node => !node.disabled && node.innerText.includes(${JSON.stringify(text)})); button?.click(); return Boolean(button) })()`

const { list: photos } = await samplePhotos([MODULES_DIR]) // Made up, for the one that needs some.
const { modules } = await loadModules([MODULES_DIR, SAMPLES_DIR])
const games = [...modules.values()].filter(({ manifest }) => manifest.body).map(({ manifest }) => manifest.id)

test('there are body games to try', () => assert.ok(games.includes('reach'), games.join()))

for (const id of games) {
  test(`${id}: from the phone's camera button to a round that moves with them`, { timeout: 90_000 }, async t => {
    const browser = await openBrowser(t, { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-swiftshader'] })
    if (!browser) return t.skip('no Chrome here')
    const server = await startFixtureServer({ moduleDirs: [MODULES_DIR, SAMPLES_DIR], restartDelayMs: null, photos, cameraAssets: modelAssets(t, REACHER) })
    t.after(() => server.close())
    const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
    const phone = await browser.page({ width: 844, height: 390, mobile: true, url: 'about:blank' })
    for (const [page, url] of [[tv, `${server.screenUrl}/`], [phone, `${server.guestUrl}/#${server.getCode()}`]]) {
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: page === tv ? `${WATCH};${LISTEN}` : WATCH })
      await page.send('Page.navigate', { url })
    }
    await phone.until(`document.querySelector('.avatar-tile')`)
    await phone.run(`document.querySelector('.avatar-tile').click()`)
    await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
    const room = () => server.getRoom().getState()
    const player = room().players[0]
    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: player.tokenHash, game: id, stage: room().stageNumber }).ok)
    await phone.until(press('This phone'), 'the camera button', 20_000)
    await phone.until(`location.pathname === '/camera'`)
    const step = () => room().game?.state.step
    await until(() => step() === 'meet', 'the camera is on', 30_000)
    await until(() => step() === 'play', 'they are found', 30_000)
    assert.equal(room().game.state.camera, player.id)
    await tv.until('live.seen >= 90 && live.low - live.high >= 20', 'three seconds of a round, with a hand that goes up and down', 30_000)
    assert.equal(step(), 'play')
    if (process.env.PICTURES) for (const [name, page] of [['tv', tv], ['phone', phone]]) await page.shot(join(process.env.PICTURES, `${id}-${name}.png`))
    for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
  })
}
