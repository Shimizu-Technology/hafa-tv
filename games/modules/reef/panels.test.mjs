// Reef Run on a real phone page and a real TV page. Checks whole-phone jump button, TV reconnect,
// run results, "Computer" badges, and eight 12-letter names at 720p and 1080p.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { PLAYER_COLORS } from '../../look/palette.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`

test('whole-phone jump button, TV reconnect, computer tags, and run results', { timeout: 150_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }
  const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await phone.until(says('Pick your animal'))
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  await phone.until(says('Play Picture Match-Up'))
  const room = () => server.getRoom().getState()
  const crown = room().players[0]
  await tv.run(`window.pageErrors = []; addEventListener('error', ev => pageErrors.push(ev.message))`)
  await phone.run(`window.pageErrors = []; addEventListener('error', ev => pageErrors.push(ev.message))`)

  // Start solo (1 human -> 3 computer players on TV with "Computer" tags).
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: crown.tokenHash, game: 'reef', stage: room().stageNumber }).ok)

  await phone.until(says('Tap anywhere to jump!'))
  await phone.until(says('Hold = jump higher. Tap again in the air = little extra jump.'))
  await tv.until(says('Tap to jump! Last one running wins.'))
  await tv.until(says('Still running at the finish? More hearts, then shells, wins.'))
  await tv.until(`document.querySelectorAll('.reef-who').length === 4`)
  assert.equal(await tv.run(`document.querySelectorAll('.reef-bot-tag').length`), 3, 'three Computer tags on ready screen')
  assert.deepEqual(
    await tv.run(`window.HafaReefArt.PAINTS.map(p => p.colour.toUpperCase())`),
    PLAYER_COLORS.map(c => c.hex.toUpperCase()),
    'Reef Run colours match shared games/look/palette.mjs order',
  )
  assert.match(await phone.run(`document.querySelector('.reef-jump').getAttribute('aria-label')`), /^Jump button\. Your runner: /)

  // Skip ready into Run 1, wait for countdown -> run, tap the whole-phone jump button!
  assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }).ok)
  await tv.until(`document.querySelector('.reef-clock').textContent !== ''`, 'the run to start', 20_000)
  await phone.until(says('TAP TO JUMP!'))
  // Two overlapping thumbs on the phone (thumb 2 lands while thumb 1 is still held!) both register as jumps (#180).
  await phone.run(`(() => {
    const btn = document.querySelector('.reef-jump')
    const box = btn.getBoundingClientRect()
    const fire = (type, id) => btn.dispatchEvent(new PointerEvent(type, { pointerId: id, isPrimary: id === 1, pointerType: 'touch', button: 0, bubbles: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }))
    fire('pointerdown', 1)
    setTimeout(() => fire('pointerdown', 2), 60)
    setTimeout(() => fire('pointerup', 1), 110)
    setTimeout(() => fire('pointerup', 2), 160)
  })()`)
  await phone.until(`document.querySelector('.reef-ripple').classList.contains('is-pop')`, 'instant jump ripple feedback')
  assert.equal(await phone.run(`document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight`), true)

  // Cut the TV stream mid-run and confirm it recovers cleanly from scene.
  server.hub.closeScreenStream()
  for (let i = 0; i < 200 && !server.hub.hasScreenStream(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(await tv.run(`document.querySelector('.reef-stage canvas').width`), 960)

  // End Run 1 and check results cards on both TV and phone.
  const outcome = {
    runners: [
      { hearts: 3, shells: 5, survivedSteps: 1050, gone: false, wasAway: false, everActive: true },
      { hearts: 2, shells: 3, survivedSteps: 1050, gone: false, wasAway: false, everActive: true },
      { hearts: 0, shells: 4, survivedSteps: 600, gone: false, wasAway: false, everActive: true },
      { hearts: 0, shells: 1, survivedSteps: 300, gone: false, wasAway: false, everActive: true },
    ],
  }
  assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome }).ok)
  await tv.until(`document.querySelectorAll('.reef-card').length === 4`)
  assert.equal(await tv.run(`document.querySelectorAll('.reef-bot-tag').length`), 3, 'three Computer tags on results')
  assert.match(await tv.run(`document.querySelector('.reef-rounds')?.textContent ?? ''`), /1 \u00b7 Computer 0/, 'between-run score against computer is shown on TV')
  await phone.until(says('1st place!'))
  assert.equal(await phone.run(says('5 shells') + ' && ' + says('+17 points')), true)
  assert.equal(await phone.run(`document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight`), true)

  // Advance into Run 2 and verify the "Computer" tag is also drawn at the start of Run 2 (not only ready / Run 1)!
  await tv.run(`(() => {
    window.__botTagDraws = 0
    const orig = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (img) {
      if (img && img.getAttribute && img.getAttribute('data-label') === 'Computer') window.__botTagDraws += 1
      return orig.apply(this, arguments)
    }
  })()`)
  assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }).ok)
  await tv.until(`window.__botTagDraws >= 3`, 'Computer tag drawn for bots at start of Run 2', 10_000)

  assert.deepEqual([await tv.run('pageErrors'), await phone.run('pageErrors')], [[], []])
})

test('live drawing stays lean with pre-baked canvases and zero layout reads per frame', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ random: mulberry32(9), restartDelayMs: null })
  t.after(() => server.close())
  const seats = Array.from({ length: 8 }, (_, i) => server.addBotPlayer({ name: `Runner${i + 1}` }))
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 8`)
  const room = () => server.getRoom().getState()
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: seats[0].tokenHash, game: 'reef', stage: room().stageNumber }).ok)
  await tv.until(`document.querySelectorAll('.reef-cover.is-ready .reef-name').length === 8`)
  assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }).ok)
  await tv.until(`document.querySelector('.reef-clock').textContent !== ''`, 'live run with 8 runners', 20_000)

  // Measure per-frame fills, arcs, and layout reads on the TV over ~1 second of live animation.
  const stats = await tv.run(`new Promise(resolve => {
    const bar = document.querySelector('.reef-bar')
    const proto = CanvasRenderingContext2D.prototype
    const orig = { fill: proto.fill, fillRect: proto.fillRect, arc: proto.arc, ellipse: proto.ellipse }
    let fills = 0, fillRects = 0, arcs = 0, layoutReads = 0, frames = 0
    proto.fill = function () { fills++; return orig.fill.apply(this, arguments) }
    proto.fillRect = function () { fillRects++; return orig.fillRect.apply(this, arguments) }
    proto.arc = function () { arcs++; return orig.arc.apply(this, arguments) }
    proto.ellipse = function () { arcs++; return orig.ellipse.apply(this, arguments) }
    const cwDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')
    const chDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
    Object.defineProperty(bar, 'clientWidth', { configurable: true, get() { layoutReads++; return cwDesc.get.call(this) } })
    Object.defineProperty(bar, 'clientHeight', { configurable: true, get() { layoutReads++; return chDesc.get.call(this) } })
    function tick() {
      frames++
      if (frames >= 30) {
        Object.assign(proto, orig)
        delete bar.clientWidth
        delete bar.clientHeight
        resolve({
          frames,
          fillsPerFrame: fills / frames,
          fillRectsPerFrame: fillRects / frames,
          arcsPerFrame: arcs / frames,
          layoutReads,
        })
        return
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })`)

  assert.equal(stats.layoutReads, 0, `no layout reads during live draw (saw ${stats.layoutReads})`)
  assert.ok(stats.fillsPerFrame <= 2, `fills/frame <= 2 (saw ${stats.fillsPerFrame.toFixed(2)})`)
  assert.ok(stats.arcsPerFrame <= 2, `arcs/frame <= 2 (saw ${stats.arcsPerFrame.toFixed(2)})`)
  assert.ok(stats.fillRectsPerFrame <= 6, `fillRects/frame <= 6 (saw ${stats.fillRectsPerFrame.toFixed(2)})`)
})

test('eight 12-letter names fit cleanly on ready and results at 720p and 1080p', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const names = ['Guadalupe-12', 'WWWWWWWWWWWW', 'Maximilianos', 'Bartholomews', 'Stra\u00dfenmaier', 'Kamehameha-8', 'Kai', 'Christophers']
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null })
    t.after(() => server.close())
    const seats = names.map(name => server.addBotPlayer({ name }))
    const tv = await browser.page({ width, height, url: `${server.screenUrl}/` })
    await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 8`)
    await tv.run(`document.getElementById('stage').classList.add('tv-mode')`)
    const room = () => server.getRoom().getState()
    const check = async where => {
      const seen = await tv.run(`[...document.querySelectorAll('.reef-name')].map(name => {
        const range = document.createRange()
        range.selectNodeContents(name)
        const [text, box] = [range.getBoundingClientRect(), name.getBoundingClientRect()]
        const size = parseFloat(getComputedStyle(name).fontSize) / innerWidth * 100
        return {
          name: name.textContent,
          isIn: text.left > box.left - 1 && text.right < box.right + 1 && text.bottom < box.bottom + 1,
          isBigEnough: size >= 1.29,
        }
      })`)
      assert.equal(seen.length, 8, `${where} at ${height}`)
      for (const item of seen) {
        assert.equal(item.isIn, true, `${item.name} fits in ${where} at ${height}`)
        assert.equal(item.isBigEnough, true, `${item.name} readable in ${where} at ${height}`)
      }
    }

    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: seats[0].tokenHash, game: 'reef', stage: room().stageNumber }).ok)
    await tv.until(`document.querySelectorAll('.reef-cover.is-ready .reef-name').length === 8`)
    await check('ready lineup')
    assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }).ok)
    // During the 8-player countdown, the big "3" sits in the open right sky so all 8 runner names on the left stay readable.
    await tv.until(`document.querySelector('.reef-shout.is-count')?.textContent === '3'`, 'countdown 3 to appear', 10_000)
    await tv.until(`document.querySelector('.reef-shout.is-count')?.getAnimations().every(a => a.playState === 'finished')`, 'countdown pop to settle', 3_000)
    const countClear = await tv.run(`(() => {
      const stage = document.querySelector('.reef-stage').getBoundingClientRect()
      const shout = document.querySelector('.reef-shout.is-count')
      const range = document.createRange()
      range.selectNodeContents(shout)
      const box = range.getBoundingClientRect()
      return { leftFrac: (box.left - stage.left) / stage.width, rightOk: box.right <= stage.right + 1, topOk: box.top >= stage.top - 1 }
    })()`)
    assert.ok(countClear.leftFrac >= 0.56, `countdown 3 glyph sits clear of left-half runner names (leftFrac=${countClear.leftFrac.toFixed(2)})`)
    assert.equal(countClear.rightOk && countClear.topOk, true, 'countdown 3 stays inside stage')
    const outcome = {
      runners: Array.from({ length: 8 }, (_, i) => ({
        hearts: Math.max(0, 3 - Math.floor(i / 2)),
        shells: 8 - i,
        survivedSteps: 1050 - i * 80,
        gone: false,
        everActive: true,
      })),
    }
    assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome }).ok)
    await tv.until(`document.querySelectorAll('.reef-cover.is-results .reef-name').length === 8`)
    await check('results cards')
  }
})
