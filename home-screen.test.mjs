// The TV's photo screen in a real browser, by keys only. Skipped where there is no browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { homeScreen, remote } from './home-screen.fixture.mjs'

const LOOK = `(() => {
  const box = s => { const e = document.querySelector(s); return e && e.getClientRects().length ? e.getBoundingClientRect().toJSON() : null }
  const size = s => parseFloat(getComputedStyle(document.querySelector(s)).fontSize)
  const seen = s => getComputedStyle(document.querySelector(s)).opacity === '1'
  return { focus: document.activeElement.firstChild.textContent, on: document.activeElement.getBoundingClientRect().toJSON(),
    label: document.getElementById('focused').textContent, status: document.getElementById('status').textContent,
    card: document.getElementById('card').innerText, title: document.querySelector('#card .title')?.textContent, more: document.querySelector('#card .more')?.textContent,
    cardBox: box('#card'), caption: box('.caption'), games: box('#games'), rest: box('#rest'), how: box('.rest-how'), taken: box('#taken > .on'), message: box('#message'),
    captionSize: size('.caption'),
    restSizes: ['.rest-how', '#rest-clock', '#rest-date', '#taken > div > div:first-child', '#taken > div > div:last-child'].map(size),
    front: document.querySelector('#backdrop > .on')?.src,  photo: !!document.querySelector('#backdrop > .on'), nav: seen('nav'),
    all: document.body.innerText, moving: document.getAnimations().filter(a => a.playState === 'running' && a.effect.getTiming().iterations === Infinity).length }
})()`
const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

test('the photo screen by keys', { timeout: 150000 }, async t => {
  const tvRemote = await remote()
  if (!tvRemote) return t.skip('no browser')
  // The server first: left open it would keep this file from ever ending.
  let screen
  t.after(() => {
    screen?.close()
    return tvRemote.close()
  })
  screen = await homeScreen()
  const { tv, url } = screen
  const look = () => tvRemote.run(LOOK)
  const HOME = 'To come back to the photos, press Home on the remote.'

  await t.test('every line is 36 px or more, on the screen and right under what is marked', async () => {
    await tvRemote.open(url)
    assert.doesNotMatch((await look()).all, /Shared TV|Sign out/)
    for (let i = 0; i < 9; i++) {
      const now = await look()
      assert.equal(now.label, now.focus)
      assert.ok(now.captionSize >= 36)
      const middle = now.on.left + now.on.width / 2
      assert.ok(now.caption.left <= middle && now.caption.right >= middle, now.focus)
      assert.ok(now.caption.top >= now.on.bottom - 12 && now.caption.top - now.on.bottom < 40, now.focus)
      assert.ok(now.caption.left >= 95 && now.caption.right <= 1825 && now.caption.bottom <= 1060, now.focus)
      await tvRemote.press('ArrowRight')
    }
    assert.equal((await look()).focus, 'Jellyfin', 'the row goes round the ends')
  })

  await t.test('opening an app keeps the photo, says how to come back and says nothing it does not know', async () => {
    tv.theme = 'christmas'
    await tvRemote.open(url)
    await tvRemote.until('document.querySelectorAll(".flake").length > 0')
    assert.ok((await look()).moving > 10)
    await tvRemote.press('ArrowLeft', 'ArrowRight', 'ArrowRight', 'Enter')
    await tvRemote.until('!!document.querySelector("#card .title")')
    let now = await look()
    assert.deepEqual([now.title, now.more, now.photo, now.nav, now.moving], ['Opening YouTube…', HOME, true, false, 0])
    await tvRemote.until('/may not/.test(document.getElementById("card").innerText)')
    now = await look()
    assert.equal(now.title, 'YouTube may not have opened.')
    assert.match(now.more, /We can’t tell/)
    assert.equal(now.photo, true)
    tv.theme = 'none'
  })

  await t.test('while the answer takes its time, the photo stays and no other one loads', async () => {
    tv.seconds = 5
    await tvRemote.open(url)
    await tvRemote.until("[...document.images].filter(i => /photos/.test(i.src) && i.complete).length === 2") // The next one is ready.
    let answer
    tv.answer = new Promise(resolve => { answer = resolve })
    try {
      await tvRemote.press('ArrowRight', 'Enter')
      const before = await look(), loaded = tv.photos
      assert.ok(before.front)
      await new Promise(resolve => setTimeout(resolve, 6000))
      assert.deepEqual([(await look()).front, tv.photos, (await look()).title], [before.front, loaded, 'Opening YouTube…'])
      answer()
      await tvRemote.until("!document.getElementById('backdrop').querySelector('img:not(.on)')")
      await new Promise(resolve => setTimeout(resolve, 300))
      assert.deepEqual([(await look()).front, tv.photos, (await look()).title], [before.front, loaded, 'Opening YouTube…'])
    } finally {
      answer()
      tv.answer = null
      tv.seconds = 60
    }
  })

  await t.test('each answer in words, and never in those of a machine', async () => {
    for (const [choice, title] of [[{ state: 'preDispatchFailed' }, 'YouTube didn’t open.'], [{ state: 'alreadyOpen' }, 'YouTube is already open.'], [null, 'YouTube may not have opened.']]) {
      tv.choice = choice
      await tvRemote.open(url)
      await tvRemote.press('ArrowRight', 'Enter')
      await tvRemote.until(`document.querySelector('#card .title')?.textContent === ${JSON.stringify(title)}`)
      const now = await look()
      assert.equal(now.photo, true)
      assert.doesNotMatch(now.all, /Launcher|unconfirmed|Connection lost/)
    }
    tv.choice = { state: 'nativeChoice' }
  })

  await t.test('back from an app the ring is on it, and says so if it certainly did not open', async () => {
    tv.last = { name: 'Netflix', failed: false }
    await tvRemote.open(url)
    assert.deepEqual([(await look()).focus, (await look()).status], ['Netflix', 'OK to open'])
    tv.last = { name: 'Netflix', failed: true }
    await tvRemote.open(url)
    assert.equal((await look()).status, 'Netflix didn’t open. Press OK to try again.')
    await tvRemote.press('Enter')
    await tvRemote.until('/Opening Netflix/.test(document.getElementById("card").innerText)')
    tv.last = { name: 'Nonsense', failed: true }
    await tvRemote.open(url)
    assert.deepEqual([(await look()).focus, (await look()).status], ['Jellyfin', 'OK to open'])
    tv.last = null
  })

  await t.test('Spotify answers with a card that Back, OK and an arrow close, and is grey without its words', async () => {
    await tvRemote.open(url)
    const before = tv.events.length
    const spotify = Array(5).fill('ArrowRight')
    await tvRemote.press(...spotify)
    assert.equal((await look()).status, 'OK to see how')
    for (const [key, focus] of [['Back', 'Spotify'], ['Enter', 'Spotify'], ['ArrowRight', 'Peacock']]) {
      await tvRemote.press('Enter')
      const open = await look()
      assert.equal(open.title, 'Music plays from your phone')
      assert.equal(await tvRemote.run("document.querySelector('[role=status]').textContent"),
        'Music plays from your phone. 1. Open Spotify on your phone. 2. Tap the speaker sign. 3. Choose this TV. Press Back to close this.')
      assert.ok(open.cardBox.left > 0 && open.cardBox.right < 1920 && open.cardBox.top > 0 && open.cardBox.bottom < 1080)
      await tvRemote.press(key)
      const shut = await look()
      assert.deepEqual([shut.card, shut.nav, shut.focus], ['', true, focus], key)
      assert.equal(shut.status, focus === 'Spotify' ? 'OK to see how' : 'OK to open')
      await new Promise(resolve => setTimeout(resolve, 200))
      assert.equal((await look()).focus, focus, 'the remote goes on from there')
    }
    assert.ok(tv.events.slice(before).every(event => event === 'pulse' || event === 'move'), 'nothing was opened')
    const plain = await homeScreen({ cards: null })
    try {
      await tvRemote.open(plain.url)
      await tvRemote.press(...spotify, 'Enter')
      const now = await look()
      assert.deepEqual([now.card, now.status], ['', 'Unavailable · Choose another app'])
      assert.equal(await tvRemote.run('document.activeElement.dataset.unavailable'), 'true')
    } finally { plain.close() }
  })

  await t.test('words that are too long, too few or no words at all leave the tile as it is', async () => {
    for (const bad of [{ Spotify: { title: 'Music', steps: ['One', 'Two'] } }, { Spotify: { title: 'x'.repeat(61), steps: ['1', '2', '3'] } }, { Spotify: 7 }, 'words',
      { Spotify: { title: ' ', steps: ['1', '2', '3'] } }, { Spotify: { title: 'Music', steps: ['1', '\u202e2', '3'] } }]) {
      const odd = await homeScreen({ cards: bad })
      try {
        await tvRemote.open(odd.url)
        await tvRemote.press(...Array(5).fill('ArrowRight'), 'Enter')
        assert.deepEqual([(await look()).card, (await look()).status], ['', 'Unavailable · Choose another app'])
      } finally { odd.close() }
    }
  })

  await t.test('a line under the right tiles is whole, also in a browser without max-content', async () => {
    const plain = await homeScreen({ cards: null })
    plain.tv.enabled = name => name === 'Jellyfin'
    try {
      await tvRemote.size(1280, 720)
      await tvRemote.open(plain.url)
      await tvRemote.run("document.head.appendChild(document.createElement('style')).textContent = '.caption{width:auto!important}'")
      for (let i = 0; i < 9; i++) {
        await tvRemote.press('ArrowLeft')
        const now = await look()
        assert.ok(now.caption.height < now.captionSize * 1.6, `${now.focus}: one line, not ${now.caption.height} px`)
        assert.ok(now.caption.left >= 63 && now.caption.right <= 1217, now.focus)
        assert.ok(now.caption.width > now.captionSize * 6, now.focus)
      }
      // The longest one comes after the shortest, which stands furthest to the right.
      plain.tv.enabled = () => true
      await tvRemote.open(plain.url)
      await tvRemote.run("document.head.appendChild(document.createElement('style')).textContent = '.caption{width:auto!important}'")
      await tvRemote.press('ArrowLeft')
      assert.equal((await look()).label, 'Starz')
      plain.tv.down = true
      await tvRemote.until("document.getElementById('focused').textContent === 'Reconnecting…'")
      const now = await look()
      assert.ok(now.caption.height < now.captionSize * 1.6 && now.caption.right <= 1217, JSON.stringify(now.caption))
    } finally {
      plain.close()
      await tvRemote.size(1920, 1080)
    }
  })

  await t.test('games opened from a phone close an open card, and the page stays awake to say so', async () => {
    tv.games = 'ready'
    await tvRemote.open(url)
    await tvRemote.press(...Array(5).fill('ArrowRight'), 'Enter')
    assert.equal((await look()).title, 'Music plays from your phone')
    await tvRemote.run(`(() => { const b = window.hafaBackdrop, hold = b.hold; window.held = []; b.hold = on => { held.push(on); hold(on) } })()`)
    tv.games = 'opening'
    await tvRemote.until("document.querySelector('#card .title').textContent === 'Opening Games…'")
    assert.equal(await tvRemote.run('held.at(-1)'), true)
    assert.equal(await tvRemote.run('held.includes(false)'), false)
    tv.games = 'ready'
  })

  await t.test('games that are not ready say so under their button', async () => {
    tv.games = 'down'
    await tvRemote.open(url)
    await tvRemote.press('ArrowUp')
    const now = await look()
    assert.equal(now.status, 'Games are starting. This turns green when you can play.')
    assert.ok(now.caption.top >= now.games.bottom - 6 && now.caption.bottom < 1060)
    assert.equal(await tvRemote.run(`[...document.querySelectorAll('nav button')].some(b => b.getBoundingClientRect().right > ${now.caption.left})`), false)
    await tvRemote.press('Enter')
    assert.equal((await look()).card, '')
    tv.games = 'ready'
    await tvRemote.until("document.getElementById('status').textContent === 'OK to open'")
    await tvRemote.press('Enter')
    await tvRemote.until("/Opening Games/.test(document.getElementById('card').innerText)")
    await tvRemote.until("document.getElementById('games').dataset.unavailable === 'true'")
    tv.games = 'ready'
    await tvRemote.until("document.getElementById('status').textContent === 'Games didn’t open. Press OK to try again.'")
    assert.deepEqual([(await look()).card, (await look()).nav, (await look()).focus], ['', true, 'Games'])
  })

  await t.test('with the row faded a small line says what brings it back, and that press opens nothing', async () => {
    tv.message = 'W'.repeat(120)
    tv.theme = 'newyear'
    await tvRemote.open(url)
    await tvRemote.until("document.querySelector('main').className === 'resting' && getComputedStyle(document.querySelector('#rest')).opacity === '1'")
    const now = await look()
    assert.ok(now.restSizes.every(size => size >= 36), String(now.restSizes))
    assert.ok(now.rest.top >= 950 && now.taken.top >= 950 && now.rest.right < now.taken.left)
    for (const other of [now.taken, now.message]) assert.equal(meets(now.rest, other), false)
    const before = tv.events.length
    await tvRemote.press('Enter')
    assert.deepEqual([(await look()).card, (await look()).focus], ['', 'Jellyfin'])
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.ok(!tv.events.slice(before).includes('Jellyfin'))
    await tvRemote.press('Back')
    assert.equal((await look()).focus, 'Jellyfin', 'Back does nothing on the photos')
    tv.message = null
  })

  await t.test('midnight comes by the Mac’s clock, however wrong the TV’s own is', async () => {
    tv.theme = 'newyear'
    await tvRemote.open(url)
    const ahead = Date.parse('2027-01-01T00:00:00+10:00') - 8000 - Date.now()
    tv.clock = () => Date.now() + ahead
    await tvRemote.until("/^[1-6]$/.test(document.getElementById('clock').textContent)")
    await tvRemote.until("document.getElementById('clock').textContent === 'Happy New Year 2027'")
    const late = tv.clock() - Date.parse('2027-01-01T00:00:00+10:00')
    assert.ok(late > -100 && late < 2000, `${late} ms after midnight`)
    assert.equal(await tvRemote.run("document.getElementById('date').textContent"), 'Friday, January 1')
    tv.clock = () => Date.now()
    tv.theme = 'none'
  })

  await t.test('midnight from ten to the ordinary clock: every number, the greeting from the middle to its corner', async () => {
    const midnight = Date.parse('2027-01-01T00:00:00+10:00')
    const from = async ms => {
      const ahead = midnight + ms - Date.now()
      tv.clock = () => Date.now() + ahead
      await tvRemote.open(url)
    }
    const box = `(() => { const node = document.getElementById('rest-clock'), words = document.createRange(); words.selectNodeContents(node)
      return { text: node.textContent, look: node.className, ...words.getBoundingClientRect().toJSON(), moving: node.getAnimations().length } })()`
    tv.theme = 'newyear'
    await from(-15000)
    await tvRemote.run(`document.querySelector('main').className = 'resting'; window.said = []
      new MutationObserver(() => { const text = document.getElementById('rest-clock').textContent; if (said.at(-1) !== text) said.push(text) })
        .observe(document.getElementById('rest-clock'), { childList: true, characterData: true, subtree: true })`)
    await tvRemote.until("said.includes('10')")
    const ten = await tvRemote.run(box)
    assert.ok(ten.left > 500 && ten.right < 1420 && ten.top > 200 && ten.bottom < 940 && ten.right - ten.left > 300, JSON.stringify(ten))
    await tvRemote.until("said.at(-1) === 'Happy New Year 2027'")
    assert.deepEqual((await tvRemote.run('said')).slice(-11), ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1', 'Happy New Year 2027'])
    await new Promise(resolve => setTimeout(resolve, 2000))
    const large = await tvRemote.run(box)
    assert.ok(large.left > 100 && large.right < 1820 && large.right - large.left > 1100 && large.bottom < 760, JSON.stringify(large))
    // A page, a theme or a better clock that comes later has it in its corner from the start.
    await from(15000)
    await tvRemote.until("document.getElementById('rest-clock').textContent === 'Happy New Year 2027'")
    const small = await tvRemote.run(box)
    assert.ok(small.look === 'greets settled' && small.moving === 0 && small.left < 100 && small.right < 760 && small.top > 900, JSON.stringify(small))
    await from(56000)
    await tvRemote.until("document.getElementById('rest-clock').textContent === '12:01 AM'")
    assert.equal(await tvRemote.run("document.getElementById('rest-clock').className"), '')
    tv.clock = () => Date.now()
    tv.theme = 'none'
  })

  await t.test('without the Mac the photo stays, with one larger line', async () => {
    await tvRemote.open(url)
    tv.down = true
    await tvRemote.until("document.getElementById('focused').textContent === 'Reconnecting…'")
    const now = await look()
    assert.equal(now.photo, true)
    assert.ok(now.captionSize >= 44)
    assert.doesNotMatch(now.all, /Connection lost/)
    tv.down = false
  })

  await t.test('when it does not come back, with the ring on Games, the whole line is on the screen', async () => {
    await tvRemote.open(url)
    // The three minutes of waiting, shortened.
    await tvRemote.run('{ const real = window.setTimeout; window.setTimeout = (fn, ms) => real(fn, ms > 100000 ? 1500 : ms) }')
    await tvRemote.press('ArrowUp')
    assert.equal((await look()).focus, 'Games')
    tv.down = true
    const inside = now => assert.ok(now.caption.left >= 95 && now.caption.right <= 1825 && now.caption.bottom <= 1060 && now.caption.height < 80, JSON.stringify(now.caption))
    await tvRemote.until("document.getElementById('focused').textContent === 'Reconnecting…'")
    inside(await look())
    await tvRemote.until("/couldn’t reconnect/.test(document.getElementById('status').textContent)")
    inside(await look())
    assert.equal(await tvRemote.run('document.body.className.trim()'), 'ended')
    tv.down = false
  })
})
