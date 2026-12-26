// Color Splash on a real phone page and a real TV page. The pages say what they show; the pictures are looked at by people.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'

const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`

test('steering, the TV drawing the round again after its line was cut, and the buckets', { timeout: 150_000 }, async t => {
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
  const other = server.addBotPlayer({ name: 'Ben' })
  const room = () => server.getRoom().getState()
  const crown = room().players[0]
  await tv.run(`window.pageErrors = []; addEventListener('error', ev => pageErrors.push(ev.message))`)
  await phone.run(`window.pageErrors = []; addEventListener('error', ev => pageErrors.push(ev.message))`)
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: crown.tokenHash, game: 'splash', stage: room().stageNumber }).ok)

  await phone.until(says('This is your crab!'))
  await tv.until(says('Paint the most floor!'))
  await tv.until(`document.querySelectorAll('.splash-who').length === 2`)
  assert.equal(await tv.run(`document.querySelectorAll('.splash-who')[1].innerText.trim()`), 'Ben')
  assert.match(await phone.run(`document.querySelector('.splash-me').getAttribute('aria-label')`), /^Your crab: red with dots$/)

  await tv.until(`document.querySelector('.splash-clock').textContent !== ''`, 'the round to start', 20_000)
  await phone.until(says('Slide your thumb!'))
  // A thumb goes down and to the right. Paint shows under it at once, and the crab goes that way on the TV.
  const paint = `(() => {
    const trail = document.querySelector('.splash-trail')
    return trail.getContext('2d').getImageData(0, 0, trail.width, trail.height * 0.7).data.some(value => value > 0)
  })()`
  assert.equal(await phone.run(paint), false)
  await phone.run(`(() => {
    const pad = document.querySelector('.splash-pad')
    const box = pad.getBoundingClientRect()
    const at = (type, x, y) => pad.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, bubbles: true, clientX: x, clientY: y }))
    at('pointerdown', box.left + 150, box.top + 200)
    at('pointermove', box.left + 200, box.top + 240)
  })()`)
  await phone.until(paint, 'paint under the thumb')
  await phone.until(`document.querySelector('.splash-words').textContent === ''`)
  const painted = `(() => {
    const data = document.querySelector('.splash-stage canvas').getContext('2d').getImageData(0, 0, 960, 540).data
    let red = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] === 238 && data[i + 1] === 47 && data[i + 2] === 72) red += 1
    return red
  })()`
  await tv.until(`${painted} > 30000`, 'a lot of red floor', 20_000)

  // The TV's stream ends. The next one brings a scene that starts from a bare floor, and the paint is there again.
  // Only the floor: the bar at the top stays as it was.
  const before = await tv.run(painted)
  await tv.run(`(() => {
    const bar = document.querySelector('.splash-bar')
    window.barBare = 0
    const look = () => {
      const [r, g, b] = bar.getContext('2d').getImageData(30, 28, 1, 1).data
      if (r === 247 && g === 235 && b === 210) window.barBare += 1
      requestAnimationFrame(look)
    }
    look()
  })()`)
  server.hub.closeScreenStream()
  for (let i = 0; i < 200 && !server.hub.hasScreenStream(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  await new Promise(resolve => setTimeout(resolve, 600))
  const after = await tv.run(painted)
  assert.ok(after > before * 0.8, `${before} before, ${after} after`)
  assert.equal(await tv.run('window.barBare'), 0, 'the bar never went back to nothing')

  // The room counts the round, and the TV shows the buckets before anybody's phone shows a number.
  const stage = room().stageNumber
  await tv.run(`(() => {
    const { play } = HafaSound
    window.wins = 0
    HafaSound.play = name => { if (name === 'win') window.wins += 1; play(name) }
  })()`)
  assert.ok(server.hub.dispatch({ type: 'world', stage, outcome: { cells: [1200, 600] } }).ok)
  await tv.until(`document.querySelectorAll('.splash-pail').length === 2`)
  await phone.until(says('Look at the TV!'))
  assert.equal(await phone.run(says('%')), false)
  await phone.until(says('You painted the most!'))
  assert.equal(await phone.run(says('52%') + ' && ' + says('+52 points')), true)
  await tv.until(`document.querySelector('.splash-bucket.is-first .splash-points').textContent === '+52'`)
  assert.equal(await tv.run(`document.querySelectorAll('.splash-share')[1].textContent`), '26%')
  assert.equal(await phone.run(`document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight`), true)

  // The next round starts by itself, with a clean floor.
  await tv.until(`document.querySelector('.splash-cover').hidden && document.getElementById('round-pill').textContent === 'Round 2 of 3'`)

  // Ben wins the last round and the crown the game. The TV marks both, and plays the win once, whatever else happens.
  const points = `document.querySelector('.splash-bucket.is-first .splash-points')?.textContent`
  assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome: { cells: [1200, 600] } }).ok)
  await tv.until(`document.getElementById('round-pill').textContent === 'Last round: double!'`, 'the last round', 20_000)
  await tv.run('window.wins = 0')
  assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome: { cells: [600, 900] } }).ok)
  await tv.until(`${points} === '+78'`, 'the last points', 20_000)
  assert.ok(server.hub.dispatch({ type: 'set-name', tokenHash: crown.tokenHash, name: 'Mia' }).ok)
  assert.deepEqual(await tv.run(`[...document.querySelectorAll('.splash-total')].map(el => el.textContent + (el.className.includes('is-top') ? ' *' : ''))`), ['Wins: 156 *', '130 in all'])
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await tv.run('window.wins'), 1)
  assert.ok(other)
  assert.deepEqual([await tv.run('pageErrors'), await phone.run('pageErrors')], [[], []])
})

test('eight names of twelve letters are there in full, under the crabs and under the buckets', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const names = ['Guadalupe-12', 'WWWWWWWWWWWW', 'Maximilianos', 'Bartholomews', 'Stra\u00dfenmaier', 'Kamehameha-8', 'Kai', 'Christophers']
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null })
    t.after(() => server.close())
    const seats = names.map(name => server.addBotPlayer({ name }))
    const tv = await browser.page({ width, height, url: `${server.screenUrl}/` })
    await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 8`)
    await tv.run(`document.getElementById('stage').classList.add('tv-mode')`) // The real TV leaves an edge free.
    const room = () => server.getRoom().getState()
    const check = async where => {
      const seen = await tv.run(`[...document.querySelectorAll('.splash-name')].map(name => {
        const words = document.createRange()
        words.selectNodeContents(name)
        const [text, box] = [words.getBoundingClientRect(), name.getBoundingClientRect()]
        const size = parseFloat(getComputedStyle(name).fontSize) / innerWidth * 100
        const isIn = text.left > box.left - 1 && text.right < box.right + 1 && text.bottom < box.bottom + 1
        return { name: name.textContent, isIn, isBigEnough: size >= 1.29, isSmaller: name.style.fontSize !== '', below: Math.round(box.bottom) }
      })`)
      // The widest is on two lines in its full size, and a short one is as it was.
      const isSmaller = name => !['WWWWWWWWWWWW', 'Kai'].includes(name) && seen[names.indexOf(name)].isSmaller
      assert.deepEqual(seen, names.map(name => ({ name, isIn: true, isBigEnough: true, isSmaller: isSmaller(name), below: seen[0].below })), `${where} at ${height}`)
    }

    assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash: seats[0].tokenHash, game: 'splash', stage: room().stageNumber }).ok)
    await tv.until(`document.querySelectorAll('.splash-cover.is-ready .splash-name').length === 8`)
    await check('the crabs')
    assert.ok(server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }).ok)
    assert.ok(server.hub.dispatch({ type: 'world', stage: room().stageNumber, outcome: { cells: [300, 260, 240, 220, 200, 180, 160, 140] } }).ok)
    await tv.until(`document.querySelectorAll('.splash-cover.is-buckets .splash-name').length === 8`)
    await check('the buckets')
  }
})

test('an animal whose picture comes after the panel has gone disturbs nobody', { timeout: 60_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return
  }
  const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const page = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/` })
  await page.until(`document.body?.innerText`)
  const told = await page.run(`import('/games/splash/phone.js').then(({ default: panel }) => {
    const root = document.body.appendChild(document.createElement('div'))
    const face = {}
    const el = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text })
    panel.mount(root, { el, art: () => face, input: { pad() {} }, buzz() {} })
    panel.update({ slot: 0, step: 'ready', you: { avatar: 'fox' }, best: null, points: 0 })
    face.onload()
    panel.unmount()
    try { face.onload(); return 'fine' } catch (error) { return String(error) }
  }, String)`)
  assert.equal(told, 'fine')
})
