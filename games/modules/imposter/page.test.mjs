// The phone's panel in a real page: what keeps the word secret there, and whether every name has room.
// The rules can't see any of this.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { openBrowser } from '../../test-browser.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { GROUPS } from './rules.mjs'

const HELD = `(document.querySelector('.imp-word')?.textContent ?? null)`
const askedForAll = files => `(async () => {
  const keys = await fetch('/art/list.json').then(res => res.json())
  return [...${JSON.stringify(files)}, ...keys.map(key => key + '.svg')].every(file => asked.some(url => url.endsWith('/' + file)))
})()`
const LONG_NAMES = ['Maximilianna', 'Christabella', 'Mamma Wanwan', 'Bartholomew', 'WWWWWWWWWWWW', 'Tåsi Guåhan', 'Bo']

// One real phone, and the others are made up.
async function openRoom(t, { others, little = false, width = 390, height = 844 }) {
  const browser = await openBrowser(t)
  if (!browser) {
    t.skip('no Chrome here')
    return null
  }
  const server = await startFixtureServer({ random: mulberry32(5), restartDelayMs: null })
  t.after(() => server.close())
  const phone = await browser.page({ width, height, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  await phone.until(`document.body.innerText.includes('Pick your animal')`) // so its session is there
  await phone.run(`fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: ${JSON.stringify(JSON.stringify({ code: server.getCode(), avatar: server.content.avatars[0], little }))} })`)
  const room = () => server.getRoom().getState()
  assert.equal(room().players.length, 1)
  const bots = others.map(name => server.addBotPlayer({ name }))
  // Every picture the page asks for from here on, also one the browser still has.
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.asked = []
    const { set, get } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    Object.defineProperty(HTMLImageElement.prototype, 'src', { get, set(url) { asked.push(url); set.call(this, url) }, configurable: true })` })
  await phone.send('Page.reload')
  await phone.until(`window.asked !== undefined && document.body.innerText.includes('Play Picture Match-Up')`)
  await phone.until(askedForAll([]), 'the page itself gets every picture first')
  await phone.run('asked.length = 0')
  const me = room().players[0]
  const touch = (type, touchPoints = []) => phone.send('Input.dispatchTouchEvent', { type, touchPoints })
  return {
    server, phone, bots, room, me,
    game: () => room().game.state,
    start() {
      const { ok, code } = server.hub.dispatch({ type: 'start-game', tokenHash: me.tokenHash, game: 'imposter', stage: room().stageNumber })
      assert.ok(ok, code)
    },
    act: (bot, action, fields = {}) => server.botDispatch(bot, { type: 'act', stage: room().stageNumber, action, fields }),
    skip: () => server.hub.dispatch({ type: 'operator-skip', stage: room().stageNumber }),
    async press() {
      await phone.until(`document.querySelector('.imp-card') !== null`)
      const [x, y] = await phone.run(`(() => { const box = document.querySelector('.imp-card').getBoundingClientRect(); return [box.x + box.width / 2, box.bottom - 50] })()`)
      await touch('touchStart', [{ x, y }])
      await phone.until(`${HELD} !== null`, 'the card shows its word')
    },
    lift: () => touch('touchEnd'),
  }
}

// Goes on to the next word until this phone has the card we want.
async function wordWhere(table, imposter) {
  for (let i = 0; i < 40; i++) {
    const { status } = table.room()
    if (status !== 'playing') table.start()
    else if (table.game().stage === 'look' && (table.game().imposter === table.me.id) === imposter) break
    else table.skip()
  }
  assert.equal(table.game().imposter === table.me.id, imposter)
  // The words before it may still be on their way to the page.
  const { n, deck } = table.game()
  await table.phone.until(`document.body.innerText.includes('Word ${n} of') && document.body.innerText.includes(${JSON.stringify(`from: ${deck.at(-1).group}`)})
    && document.querySelector('.game-imposter')?.dataset.stage === 'look' && ${HELD} === null`)
}

test('the card keeps the word: only under the thumb, and nobody learns how long it was held', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, { others: ['Two', 'Three', 'Four'] })
  if (!table) return
  const { phone, game, bots, act, server, me } = table
  await wordWhere(table, false)
  const word = game().deck.at(-1).word
  const inPage = `document.documentElement.outerHTML.includes(${JSON.stringify(word)})`

  assert.equal(await phone.run(inPage), false, 'before the thumb is down')
  await table.press()
  assert.equal(await phone.run(HELD), word)
  // The TV hears of it while the thumb is still down.
  for (let i = 0; i < 100 && !game().seen.includes(me.id); i++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(game().seen.includes(me.id), '"looked" is sent before the thumb lifts')
  assert.equal(await phone.run(HELD), word, 'still held')
  await table.lift()
  await phone.until(`${HELD} === null`, 'the word goes when the thumb lifts')
  assert.equal(await phone.run(inPage), false, 'after the thumb lifted')

  // Off to another app with the thumb still down.
  for (const [target, event] of [['document', 'visibilitychange'], ['window', 'blur']]) {
    await table.press()
    await phone.run(`${target}.dispatchEvent(new Event('${event}'))`)
    assert.equal(await phone.run(inPage), false, `after ${event}`)
    await table.lift()
  }

  // Everybody else is quick: the screen changes around the held card, and the word stays.
  await table.press()
  await phone.run(`window.heldCard = document.querySelector('.imp-card'); window.heldAt = heldCard.getBoundingClientRect().top`)
  for (const bot of bots) act(bot, 'look')
  server.advanceTime(3_100)
  assert.equal(game().stage, 'clue')
  await phone.until(`document.querySelector('.game-imposter').dataset.stage === 'clue'`)
  assert.equal(await phone.run(HELD), word, 'still there after the change')
  assert.equal(await phone.run(`heldCard.isConnected && Math.abs(heldCard.getBoundingClientRect().top - heldAt) < 1`), true, 'and in its place')
  assert.equal(await phone.run(`document.querySelectorAll('.imp-card').length`), 1)
  await table.lift()
  await phone.until(`${HELD} === null`)
  assert.equal(await phone.run(`document.querySelector('.imp-room') === null && document.querySelector('.is-floating') === null`), true)

  // But never into the next word.
  await table.press()
  table.skip()
  await phone.until(`document.body.innerText.includes('Word ${game().n} of') && ${HELD} === null`)
  await table.lift()
})

// Everything that can be seen of a card without reading it: each part's place, size and colours.
const LOOK = `JSON.stringify([...document.querySelectorAll('.game-imposter, .imp-card, .imp-card *')].map(el => {
  const { top, height } = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  return [el.tagName, el.className, Math.round(top), Math.round(height), ...['color', 'backgroundColor', 'backgroundImage', 'borderColor',
    'borderWidth', 'boxShadow', 'outlineStyle', 'opacity', 'filter', 'fontSize', 'fontWeight', 'fontStyle', 'textDecorationLine', 'textTransform'].map(key => style[key])]
}))`

for (const little of [false, true]) {
  test(`the imposter's card looks like any other, and no picture is fetched for it${little ? ', with a Little player' : ''}`, { timeout: 90_000 }, async t => {
    const table = await openRoom(t, { others: ['Two', 'Three'], little, width: 320, height: 568 })
    if (!table) return
    const { phone, game } = table
    const looks = {}
    for (const imposter of [false, true]) {
      await wordWhere(table, imposter)
      // For a Little player all of them together, whichever word it is.
      if (little) await phone.until(askedForAll(['mask.svg', 'plain.svg']), 'the panel asks for every picture')
      const before = await phone.run('asked.length')
      await phone.run(`document.querySelector('.imp-sub').textContent = 'The group'`) // a long one takes two lines, for everybody
      const closed = await phone.run(LOOK)
      await table.press()
      assert.equal(await phone.run(HELD), imposter ? 'Imposter' : game().deck.at(-1).word)
      assert.equal(await phone.run(`document.querySelectorAll('.imp-picture img').length`), little ? 1 : 0)
      looks[imposter] = [closed, await phone.run(LOOK)]
      // On two lines it couldn't be "Imposter", and that can be seen from the sofa.
      const words = JSON.stringify(GROUPS.flatMap(group => group.words).map(word => word[0].toUpperCase() + word.slice(1)))
      assert.deepEqual(await phone.run(`(() => {
        const word = document.querySelector('.imp-word'), said = word.textContent
        const room = document.querySelector('.imp-front').getBoundingClientRect()
        const long = ${words}.filter(text => {
          word.textContent = text
          const { left, height } = word.getBoundingClientRect()
          const first = word.previousElementSibling?.getBoundingClientRect().left ?? left
          return height > 33 || word.scrollWidth > word.clientWidth || first < room.left || word.getBoundingClientRect().right > room.right
        })
        word.textContent = said
        return long
      })()`), [], 'every word is on one line')
      assert.deepEqual(await phone.run(`asked.slice(${before})`), [], 'holding asks for nothing')
      await table.lift()
      await phone.until(`${HELD} === null`)
    }
    assert.deepEqual(looks.true, looks.false)
  })
}

test('the vote: everyone the same size, and every name whole, with 4 to 8 players', { timeout: 90_000 }, async t => {
  const table = await openRoom(t, { others: LONG_NAMES, width: 320, height: 568 })
  if (!table) return
  const { phone, game, bots, room, server, act } = table
  await wordWhere(table, false)
  while (game().stage !== 'vote') server.advanceTime(1_000)
  for (let players = 8; players >= 4; players--) {
    await phone.until(`document.querySelectorAll('.imp-vote').length === ${players - 1}`)
    for (const [width, height] of [[320, 568], [390, 844], [568, 320], [844, 390]]) {
      await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await phone.until(`innerWidth === ${width}`)
      await phone.run('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
      const { boxes, names, over } = await phone.run(`(() => {
        const votes = [...document.querySelectorAll('.imp-vote')]
        const slot = document.querySelector('.game-imposter')
        return {
          boxes: votes.map(vote => { const { left, right, top, bottom } = vote.getBoundingClientRect(); return { left, right, top, bottom } }),
          names: votes.map(vote => {
            const name = vote.querySelector('.imp-name')
            const range = document.createRange()
            range.selectNodeContents(name)
            const text = range.getBoundingClientRect(), box = vote.getBoundingClientRect(), face = vote.querySelector('.imp-face').getBoundingClientRect()
            return {
              text: name.textContent, size: parseFloat(getComputedStyle(name).fontSize), broken: name.classList.contains('is-long'),
              inside: text.left >= box.left && text.right <= box.right && text.top >= face.bottom - 1 && text.bottom <= box.bottom,
              face: face.height,
            }
          }),
          over: slot.scrollHeight - slot.clientHeight,
        }
      })()`)
      const at = `${players} players, ${width} x ${height}`
      const near = (a, b) => assert.ok(Math.abs(a - b) < 1.5, `${at}: ${a} and ${b}`)
      for (const { left, right, top, bottom } of boxes) {
        near(right - left, boxes[0].right - boxes[0].left)
        near(bottom - top, boxes[0].bottom - boxes[0].top)
        assert.ok(top >= 0 && bottom <= height + 0.5, `${at}: a button is off the screen`)
      }
      const last = boxes.filter(({ top }) => Math.abs(top - boxes.at(-1).top) < 1)
      near((last[0].left + last.at(-1).right) / 2, width / 2)
      if (height > width) assert.equal(new Set(boxes.slice(0, 2).map(({ top }) => Math.round(top))).size, 1, `${at}: two columns`)
      for (const name of names) {
        assert.ok(name.inside, `${at}: ${JSON.stringify(name)} is cut off`)
        assert.ok(name.face >= 20, `${at}: ${JSON.stringify(name)} has no room for the animal`)
        // Nobody is called twelve times W, but with the phone upright even that is on one line.
        if (height > width || name.text !== 'WWWWWWWWWWWW') assert.equal(name.broken, false, `${at}: ${name.text} is broken in two`)
      }
      assert.ok(over <= 1, `${at}: it scrolls`)
    }
    // Somebody else than the imposter goes, and the vote goes on without them.
    if (players > 4) {
      const bot = bots.find(({ tokenHash }) => room().players.some(player => player.tokenHash === tokenHash && player.id !== game().imposter))
      assert.ok(server.botDispatch(bot, { type: 'leave' }).ok)
      assert.equal(game().stage, 'vote')
    }
  }
  assert.equal(act(bots.find(({ tokenHash }) => room().players.some(player => player.tokenHash === tokenHash)), 'vote', { entry: 0 }).ok, true)
})
