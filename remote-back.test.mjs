// Left and Right on the TV's remote, in a real browser with the real TV service. Skipped where there is no browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { remote } from './home-screen.fixture.mjs'
import { drawPhotos, realScreen } from './remote-back.fixture.mjs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const LOOK = `(() => {
  const on = [...document.querySelectorAll('#backdrop > .on')], image = on.at(-1)
  const back = document.getElementById('back')
  return { src: image && (image.src || image.querySelector('img').src), resting: document.querySelector('main').className === 'resting',
    words: back.offsetParent && getComputedStyle(document.getElementById('rest')).opacity > 0 ? back.querySelector('span').textContent : null,
    oldest: back.className === 'first', how: !!document.querySelector('.rest-how').offsetParent, focus: document.activeElement.firstChild.textContent,
    pictures: document.querySelectorAll('#backdrop img').length, message: document.getElementById('message').textContent,
    title: document.querySelector('#card .title')?.textContent ?? null, reconnecting: / reconnecting/.test(document.body.className) }
})()`
// From here on the page notes every photo that comes in front, when, and any moment without one.
const WATCH = `(() => {
  window.fronts = []; window.blanks = 0; window.pressed = 0
  addEventListener('keydown', () => { window.pressed = performance.now() }, true)
  const look = () => {
    const on = document.querySelector('#backdrop > .on'), src = on && (on.src || on.querySelector('img').src)
    if (!src) window.blanks++
    else if (src !== window.fronts.at(-1)?.src) window.fronts.push({ src, after: performance.now() - window.pressed })
    requestAnimationFrame(look)
  }
  look()
})()`

test('back and forward with the remote', { timeout: 280000 }, async t => {
  const browser = await remote()
  if (!browser) return t.skip('no browser')
  let screen
  t.after(() => {
    screen?.close()
    return browser.close()
  })
  const photos = await drawPhotos(browser, 14, 960, 540)
  // `n` photos have been in front, about one a second. From now on each stays for six, unless `fast`.
  async function begin(n, { fast = false, ...options } = {}) {
    screen?.close()
    screen = await realScreen(photos.slice(0, options.count ?? 14), { seconds: 10, ...options })
    await screen.open(browser)
    await browser.run(WATCH)
    await browser.until(`window.fronts.length >= ${n}`)
    if (!fast) await browser.run('window.beat = 2000')
    if (!fast) await browser.run('window.hafaBackdrop.speed(60), window.hafaBackdrop.speed = () => {}')
    return screen
  }
  const look = async () => { const now = await browser.run(LOOK); return { ...now, photo: screen.number(now.src) } }
  const fronts = async () => (await browser.run('window.fronts')).map(({ src }) => screen.number(src))
  // The report for the phones names the photo on the screen, two seconds after it came up at the latest.
  const agrees = async photo => {
    for (const end = Date.now() + 2200; (await screen.now())?.front !== photo && Date.now() < end;) await wait(50)
    const report = await screen.now()
    assert.equal(report?.front, photo, 'the phones see the same')
    assert.ok(report.photos.includes(photo) && report.photos.length <= 2)
  }
  const press = async (key, words) => {
    const { src } = await look()
    await browser.press(key)
    await browser.until(`(${LOOK}).src !== ${JSON.stringify(src)}`)
    await wait(350)
    const now = await look()
    await agrees(now.photo)
    if (words) assert.equal(now.words, words)
    return now
  }

  await t.test('Left, Left, Right, Right and past the newest one', async () => {
    await begin(4)
    const now = await look()
    assert.deepEqual([now.resting, now.words, now.how], [true, null, true])
    const first = await press('ArrowLeft', 'Just now'), seen = (await fronts()).slice(0, -1)
    assert.equal(first.photo, seen.at(-2))
    assert.deepEqual([first.resting, first.how], [true, false], 'the tiles stay away')
    assert.equal((await press('ArrowLeft', 'Just now')).photo, seen.at(-3))
    assert.equal((await press('ArrowRight', 'Just now')).photo, seen.at(-2))
    assert.equal((await press('ArrowRight', 'Just now')).photo, seen.at(-1))
    const on = await press('ArrowRight')
    assert.deepEqual([on.words, on.how], [null, true], 'the line goes with the photo')
    assert.equal(seen.includes(on.photo), false, 'the show goes on')
    const { after } = (await browser.run('window.fronts'))[seen.length]
    assert.ok(after < 500, `the first press answers in ${after} ms`)
    assert.equal(await browser.run('window.blanks'), 0)
    assert.ok(now.pictures <= 2 && on.pictures <= 2)
  })

  await t.test('any other key brings the tiles, and there the arrows move', async () => {
    await begin(3)
    const { photo } = await press('ArrowLeft', 'Just now')
    await browser.press('ArrowUp')
    let now = await look()
    assert.deepEqual([now.resting, now.photo, now.focus], [false, photo, 'Jellyfin'])
    await browser.press('ArrowRight')
    now = await look()
    assert.deepEqual([now.photo, now.focus], [photo, 'YouTube'])
    await browser.until(`(${LOOK}).resting`)
    await browser.press('ArrowRight')
    await wait(500)
    now = await look()
    assert.deepEqual([now.focus, now.resting], ['YouTube', true], 'with the tiles gone again it goes forward')
  })

  await t.test('with nothing before it Left brings the tiles, and Right always does', async () => {
    for (const key of ['ArrowLeft', 'ArrowRight']) {
      await begin(1, { count: 1 })
      await browser.until(`(${LOOK}).resting`)
      await browser.press(key)
      await browser.until(`!(${LOOK}).resting`)
      assert.equal((await look()).focus, 'Jellyfin')
      await browser.press(key)
      assert.equal((await look()).focus, key === 'ArrowLeft' ? 'Starz' : 'YouTube', 'the next one works at once')
    }
  })

  await t.test('held down it is one step, and pressed fast it goes no further than it can be followed', async () => {
    await begin(8)
    for (const marked of [true, false]) {
      const before = screen.tv.events.filter(event => event === 'back').length
      await browser.down('ArrowLeft')
      for (let i = 0; i < 25; i++) {
        await wait(60)
        await browser.down('ArrowLeft', marked)
      }
      await browser.up('ArrowLeft')
      await wait(300)
      assert.equal(screen.tv.events.filter(event => event === 'back').length - before, 1)
    }
    const before = screen.tv.events.filter(event => event === 'back').length
    for (let i = 0; i < 20; i++) await browser.press('ArrowLeft')
    await wait(1500)
    const steps = screen.tv.events.filter(event => event === 'back').length - before
    assert.ok(steps >= 2 && steps <= 4, `${steps} steps for 20 presses in a moment`)
    assert.equal(await browser.run('window.blanks'), 0)
  })

  await t.test('five photos back: a message, three new lists and the phone', async () => {
    await begin(7)
    for (let i = 0; i < 5; i++) await press('ArrowLeft', 'Just now')
    const { photo, src } = await look(), ids = photos.map(({ id }) => id)
    const seen = await fronts()
    screen.set.publish(photos, { seconds: 10, message: { text: 'Dinner at 6', until: Date.now() + 60000 } })
    await browser.until("document.getElementById('message').textContent === 'Dinner at 6'")
    assert.equal((await look()).src, src)
    const hidden = ids.filter((_, n) => !seen.includes(n + 1))
    const keys = () => new Set(screen.tv.requests.flatMap(line => /^GET \/photos\/([0-9a-f]{32})\//.exec(line)?.[1] ?? [])).size
    assert.equal(keys(), 1)
    for (let i = 0; i < 3; i++) {
      screen.set.publish(photos.filter(({ id }) => id !== hidden[i]), { seconds: 10 })
      await wait(3300)
      for (const end = Date.now() + 5000; keys() < i + 2 && Date.now() < end;) await wait(50)
      assert.equal(keys(), i + 2, 'each list came with its own key')
      assert.equal((await look()).src, src, 'the picture has not moved')
    }
    assert.equal((await look()).words, 'Just now')
    assert.equal(await browser.run('window.blanks'), 0)
    await agrees(photo)
    screen.set.publish(photos, { seconds: 10 })
    await wait(2200)
    const further = await press('ArrowLeft')
    assert.equal(further.photo, seen[seen.indexOf(photo) - 1], 'the next Left goes on from there')
    // The phone and the remote at the same moment.
    screen.set.publish(photos, { seconds: 10, show: { photo: photos[13].id, request: 'a5'.repeat(16), at: Date.now() } })
    await browser.press('ArrowRight')
    await browser.until(`/show\\/a5a5/.test((${LOOK}).src)`)
    const shown = await look()
    assert.deepEqual([shown.photo, shown.words], [14, null])
    await press('ArrowLeft', 'Just now')
    assert.equal(await browser.run('window.blanks'), 0)
  })

  await t.test('five photos back: an app, and Left still knows them after it', async () => {
    await begin(7)
    for (let i = 0; i < 5; i++) await press('ArrowLeft', 'Just now')
    const { src, photo } = await look()
    await browser.press('ArrowUp', 'ArrowRight', 'Enter')
    await browser.until("!!document.querySelector('#card .title')")
    const now = await look()
    assert.deepEqual([now.title, now.src], ['Opening YouTube…', src])
    await screen.open(browser)
    await browser.until(`(${LOOK}).resting`)
    assert.equal((await press('ArrowLeft', 'Just now')).photo, photo)
  })

  await t.test('five photos back: the connection goes', async () => {
    await begin(7)
    for (let i = 0; i < 5; i++) await press('ArrowLeft', 'Just now')
    const { src } = await look()
    screen.tv.down = true
    await browser.press('ArrowLeft')
    await browser.until(`(${LOOK}).reconnecting`)
    const now = await look()
    assert.deepEqual([now.src, now.resting], [src, false])
    await browser.press('ArrowLeft')
    await wait(300)
    assert.equal(await browser.run('window.blanks'), 0)
  })

  await t.test('slow photos: the one before stays until the next one is there', async () => {
    await begin(6)
    screen.tv.delay = 900
    const before = await fronts()
    await press('ArrowLeft', 'Just now')
    await browser.press('ArrowLeft', 'ArrowLeft')
    await wait(3500)
    const seen = await fronts()
    assert.deepEqual(seen.slice(-3), before.slice(-4, -1).reverse())
    assert.equal(await browser.run('window.blanks'), 0)
  })

  await t.test('the report names the photo on the screen: right past the newest one, and Left during one from a phone', async () => {
    await begin(5)
    await press('ArrowLeft', 'Just now')
    await wait(1300)
    await press('ArrowRight', 'Just now')
    await wait(1700)
    const on = await press('ArrowRight')
    assert.equal(on.words, null)
    // From here on it stays right for as long as the photo is there.
    for (const end = Date.now() + 3500; Date.now() < end;) {
      assert.equal((await screen.now()).front, on.photo)
      await wait(100)
    }
    await browser.until(`(${LOOK}).src !== ${JSON.stringify(on.src)}`)
    await wait(300)
    await agrees((await look()).photo)
    const { photo } = await look()
    const asked = photos.findIndex((_, i) => i + 1 !== photo && i + 1 !== on.photo)
    screen.set.publish(photos, { seconds: 10, show: { photo: photos[asked].id, request: 'b6'.repeat(16), at: Date.now() } })
    await browser.until(`/show\\/b6b6/.test((${LOOK}).src)`)
    await agrees(asked + 1)
    await wait(1300)
    const back = await press('ArrowLeft', 'Just now')
    assert.equal(back.photo, photo)
    for (const end = Date.now() + 5000; Date.now() < end;) {
      assert.equal((await screen.now()).front, photo)
      await wait(100)
    }
  })

  await t.test('a photo that cannot be drawn is never named and never counts, and the others go on', async () => {
    const broken = 4
    const spoiled = photos.slice(0, 8).map((photo, i) => {
      if (i + 1 !== broken) return photo
      const data = Buffer.from(photo.data)
      data[data.indexOf(Buffer.from([0xff, 0xc0])) + 11] = 0x55 // A whole file, but no browser can draw it.
      return { ...photo, data }
    })
    screen?.close()
    screen = await realScreen(spoiled, { seconds: 10 })
    await screen.open(browser)
    await browser.run(WATCH)
    // An address is used again for another photo later, so each one is looked up while it's fresh.
    const reports = [], seen = []
    while (seen.length < 12) {
      seen.push(...(await fronts()).slice(seen.length))
      reports.push(await screen.now())
      await wait(100)
    }
    assert.equal(reports.some(report => report?.front === broken), false)
    assert.ok(screen.tv.requests.length > 12)
    assert.ok(screen.sent(broken) > 0, 'it was sent')
    assert.equal(seen.includes(broken), false)
    assert.deepEqual([...new Set(seen.slice(0, 7))].length, 7, 'every other one of the round came up: ' + seen)
    await browser.until(`(${LOOK}).resting`)
    for (let i = 0; i < 6; i++) assert.notEqual((await press('ArrowLeft')).photo, broken)
  })

  await t.test('after half a minute the show goes on by itself, with every photo of the round', async () => {
    await begin(5, { fast: true })
    const before = await fronts()
    await press('ArrowLeft', 'Just now')
    await press('ArrowLeft', 'Just now')
    const called = (await look()).photo, from = Date.now()
    await browser.until(`(${LOOK}).words === null`, 40000)
    const stayed = Date.now() - from
    assert.ok(stayed > 28000 && stayed < 32000, `stayed ${stayed} ms`)
    await browser.until(`window.fronts.length >= ${before.length + 2 + 14 - 5}`, 40000)
    const all = await fronts()
    const round = all.filter((photo, i) => i < before.length || i >= all.lastIndexOf(called) + 1).slice(0, 14)
    assert.equal(new Set(round).size, 14, 'none is missing and none came twice: ' + round)
    assert.equal(await browser.run('window.blanks'), 0)
  })
})
