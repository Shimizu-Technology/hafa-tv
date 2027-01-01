// Local signed-screen fixture and real phone pages. A synthetic camera supplies no pictures.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'

const claim = (pid, reason) => {
  if (!process.env.LANTERN_LIFECYCLE) return
  execFileSync('dev-lifecycle', ['claim', 'process', String(pid), '--session', process.env.LANTERN_LIFECYCLE, '--reason', reason])
}

const watch = `window.lantern = { cues: [], frame: null, errors: [], firstDraw: [], went: [], hud: null, view: null }
  const requests = window.fetch;
  window.fetch = async (url, options) => {
    const response = await requests(url, options);
    if (url === '/went') lantern.went.push([response.status, JSON.parse(options.body)]);
    return response;
  };
  let drawing, scene, world;
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
    if (drawing && this.canvas.parentElement?.classList.contains('lantern-scene')) drawing.words.push(String(value));
    return fillText.call(this, value, ...args);
  };
  Object.defineProperty(window, 'HafaLanternWorld', {
    get: () => world,
    set(value) {
      world = value;
      const create = value.create;
      value.create = (...args) => {
        const model = create(...args), draw = model.draw;
        model.draw = picture => {
          const frame = draw(picture);
          if (drawing) drawing.distance = frame.views[0]?.distance;
          return frame;
        };
        return model;
      };
    }
  });
  Object.defineProperty(window, 'HafaLanternScene', {
    get: () => scene,
    set(value) {
      scene = value;
      const create = value.create;
      value.create = (...args) => {
        const renderer = create(...args), originalCue = renderer.intent, originalDraw = renderer.draw;
        let pending = null, view;
        const setView = renderer.view;
        renderer.view = next => { view = next; lantern.view = next; setView(next); };
        renderer.intent = (codes, ...rest) => {
          pending = { code: codes[0], count: renderer.metrics().cues };
          originalCue(codes, ...rest);
        };
        renderer.draw = picture => {
          drawing = { stage: view?.stageNumber, words: [], distance: 0 };
          try {
            originalDraw(picture);
            if (drawing.words.length) lantern.hud = drawing;
          } finally { drawing = null; }
          if (pending) lantern.firstDraw.push([pending.code, renderer.metrics().cues - pending.count]);
          pending = null;
        };
        return renderer;
      };
    }
  });
  addEventListener('error', ev => lantern.errors.push(ev.message))
  const Stream = EventSource;
  window.EventSource = class extends Stream {
    constructor(...args) {
      super(...args);
      for (const type of ['scene', 'frame']) this.addEventListener(type, ev => { lantern.frame = JSON.parse(ev.data) });
      this.addEventListener('intent', ev => { lantern.cues.push(JSON.parse(ev.data)) });
    }
  };`

test('swipe and the try-out keyboard send cues before the next server step, then retry', { timeout: 90_000 }, async t => {
  claim(process.pid, 'Lantern Run loopback page fixture')
  const browser = await openBrowser(t, { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] })
  if (!browser) return t.skip('no headless Chrome')
  claim(browser.pid, 'Lantern Run headless Chromium')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], manualClock: true, restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: watch })
  await tv.send('Page.navigate', { url: server.screenUrl })
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.lanternInputs = [];
    const post = window.fetch;
    window.fetch = (url, options) => {
      if (url === '/api/input') { const { x, y } = JSON.parse(options.body); lanternInputs.push([x, y]); }
      return post(url, options);
    };` })
  await phone.send('Page.navigate', { url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until("document.querySelector('.avatar-tile:not([disabled])')?.click(); document.querySelector('.btn-who, .player-bar, .play-shell')")
  await phone.until("document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell')")
  await tv.until("document.body.innerText.includes('Lion')")

  const state = () => server.getRoom().getState()
  const p = state().players[0]
  const dispatch = (type, detail) => server.hub.dispatch({ type, tokenHash: p.tokenHash, stage: state().stageNumber, ...detail })
  assert.equal(dispatch('start-game', { game: 'lantern' }).ok, true)
  const press = text => `(() => { const node = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled); if (node) node.click(); return !!node })()`
  await phone.until(press('Play with my thumb'))
  await phone.until("document.querySelector('.body-pad')")
  const stage = state().stageNumber
  const advance = async (ticks, until = () => false) => {
    for (let i = 0; i < ticks && !until(); i++) {
      if (i % 20 === 0) assert.equal(server.hub.here(p.tokenHash, p.connectionId).ok, true)
      server.advanceTime(34)
      if (i % 8 === 0) await tv.run('true') // Let an actual TV page take its queued frames.
    }
  }
  await advance(96)
  await tv.until(`lantern.frame.r === ${stage} && lantern.frame.f[1][0] > 0`)
  await tv.until("document.querySelector('.lantern-scene:not([hidden]) canvas')?.getContext('webgl') !== null && !!document.querySelector('.lantern-scene:not([hidden]) canvas')", 'served WebGL 1 scene')
  await tv.until("document.getElementById('stage').getAttribute('data-look') === 'lantern'", 'Lantern uses the full stage')
  const bounds = await tv.run(`(() => {
    const frame = document.querySelector('.lantern-scene').getBoundingClientRect();
    return [frame.left, frame.top, frame.right - innerWidth, frame.bottom - innerHeight];
  })()`)
  assert.deepEqual(bounds, [0, 0, 0, 0])

  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    const sizes = await phone.run(`(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      targets: [...document.querySelectorAll('.lantern-actions button')].map(b => [b.offsetWidth, b.offsetHeight]),
    }))()`)
    assert.ok(sizes.overflow <= 0, JSON.stringify(sizes))
    assert.equal(sizes.targets.length, 5)
    assert.ok(sizes.targets.every(pair => pair.every(n => n >= 44)), JSON.stringify(sizes))
    if (process.env.LANTERN_PICTURES) await phone.shot(join(process.env.LANTERN_PICTURES, `thumb-${width}x${height}.png`))
  }
  await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  const before = await tv.run('lantern.frame.t')
  await phone.key('ArrowLeft')
  await tv.until('lantern.cues.some(cue => cue.i[0] === 1)')
  await tv.until('lantern.firstDraw.length > 0', 'first draw after the early input')
  assert.deepEqual(await tv.run('lantern.firstDraw[0]'), [1, 1])
  assert.equal(await tv.run('lantern.frame.t'), before, 'preview did not wait for another 30 Hz step')
  const swipe = await phone.run(`(() => { const rect = document.querySelector('.body-pad').getBoundingClientRect(); return [rect.left + 65, rect.top + 65] })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: swipe[0], y: swipe[1] }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: swipe[0] + 52, y: swipe[1] }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await tv.until('lantern.cues.some(cue => cue.i[0] === 2)')
  await phone.key('ArrowUp')
  await tv.until('lantern.cues.some(cue => cue.i[0] === 3)')
  await phone.key('ArrowDown')
  await tv.until('lantern.cues.some(cue => cue.i[0] === 4)', 'duck before the next tick')
  assert.equal(await tv.run('lantern.frame.t'), before)
  await phone.run(`(() => {
    const button = label => [...document.querySelectorAll('.lantern-actions button')].find(b => b.textContent === label);
    button('Right').click();
    button('Duck').click();
    document.querySelector('#more-btn').click();
  })()`)
  await phone.until("document.querySelector('[role=dialog]') && lanternInputs.at(-1)?.every(n => n === null)")
  await phone.run('new Promise(resolve => setTimeout(resolve, 550))')
  assert.deepEqual(await phone.run('lanternInputs.at(-1)'), [null, null], 'held duck cannot steer after shell release')
  assert.ok(await phone.run(press('Keep playing')))

  if (process.env.LANTERN_PICTURES) {
    await advance(50)
    await tv.run("document.querySelector('.topbar').style.visibility = 'hidden'")
    for (const [width, height] of [[1280, 720], [390, 220]]) {
      await tv.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await tv.run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await tv.shot(join(process.env.LANTERN_PICTURES, `tv-${width}.png`))
    }
    await tv.send('Emulation.clearDeviceMetricsOverride')
    await tv.run("document.querySelector('.topbar').style.visibility = ''")
  }

  await advance(480, () => state().game.state.step === 'rest')
  assert.equal(state().game.state.step, 'rest')
  assert.equal(state().game.state.results.at(-1).runners[0].health, 0)
  await tv.until('lantern.went.length > 1', 'the rendered round and its sound reached the service')
  const went = await tv.run('lantern.went'), [status, numbers] = went.find(([, one]) => Array.isArray(one)), [heard, { sound }] = went.find(([, one]) => one.sound) // Either answer may come first.
  assert.deepEqual([heard, sound.length], [200, 12])
  assert.equal(status, 200)
  assert.equal(numbers.length, 11)
  assert.ok(numbers[5] >= 1, 'the service heard measured input cues')
  const loss = server.now()
  await tv.send('Page.reload')
  await tv.until('lantern.view?.step === "rest"', 'reloaded TV gets the result view')
  await advance(3)
  try {
    await tv.until("lantern.hud?.words.includes('Lantern out')", 'reloaded TV paints the completed result')
  } catch (error) {
    t.diagnostic(JSON.stringify(await tv.run('lantern')))
    throw error
  }
  const score = state().game.state.results.at(-1).runners[0].score.toLocaleString('en-US')
  assert.ok((await tv.run('lantern.hud.words')).includes(score + ' points'))
  await advance(20)
  await phone.until(press('Play again'), 'warmed retry button')
  await phone.until("document.querySelector('.body-pad')", 'retry thumb pad')
  const retry = state().stageNumber
  assert.notEqual(retry, stage)
  const running = `lantern.hud?.stage === ${retry} && lantern.hud.distance > 0 &&
    lantern.hud.words.includes('MARKET PIER') && !lantern.hud.words.includes('Lantern out')`
  // On the server's clock the next run is on within four seconds. The page paints that on the computer's clock, as soon as it can. So
  // the server's stands still from here, and a run that hadn't begun by then would never come.
  while (server.now() - loss < 3_670) await advance(8)
  assert.ok(server.now() - loss < 4_000)
  try {
    await tv.until(running, 'the next run on the TV')
  } catch (error) {
    t.diagnostic(JSON.stringify(await tv.run('lantern.hud')))
    throw error
  }
  assert.deepEqual(await tv.run('lantern.errors'), [])
  assert.equal(await tv.run(`(() => {
    const mount = document.querySelector('.lantern-scene:not([hidden])');
    mount.firstChild.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    return mount.hidden;
  })()`), true, 'context loss uncovers the shared fallback')
})

const CAMERA_BODY = `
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

test('the real camera page sends an arm start to the TV from a synthetic look', { timeout: 50_000 }, async t => {
  claim(process.pid, 'Lantern Run camera fixture')
  const browser = await openBrowser(t, { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-swiftshader'] })
  if (!browser) return t.skip('no headless Chrome')
  claim(browser.pid, 'Lantern Run camera headless Chromium')
  const { modelAssets } = await import('../../test-model.mjs')
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], cameraAssets: modelAssets(t, CAMERA_BODY), restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const phone = await browser.page({ width: 844, height: 390, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: watch })
  await tv.send('Page.navigate', { url: server.screenUrl })
  await phone.until("document.querySelector('.avatar-tile:not([disabled])')?.click(); document.querySelector('.btn-who, .player-bar, .play-shell')")
  await phone.until("document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell')")
  await tv.until("document.body.innerText.includes('Lion')")
  const state = server.getRoom().getState()
  assert.equal(server.hub.dispatch({ type: 'start-game', game: 'lantern', tokenHash: state.players[0].tokenHash, stage: state.stageNumber }).ok, true)
  await phone.until("[...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.includes('This phone'))?.click() || location.pathname === '/camera'")
  await tv.until("lantern.cues.some(cue => cue.i[0] === 5 && cue.i[1] === 0)", 'camera arm-start intent', 30_000)
  assert.equal(server.getRoom().getState().game.state.step, 'play')
  assert.deepEqual(await tv.run('lantern.errors'), [])
})
