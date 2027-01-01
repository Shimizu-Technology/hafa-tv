// The pages at home while somebody plays from far away: the party's screen, the TV's own page, and a phone. All in Chrome;
// games/try/evening.mjs --far --webkit plays with the browser of an iPhone.

import assert from 'node:assert/strict'
import test from 'node:test'
import { startFixtureServer } from '../fixture-server.mjs'
import { HOST, startTvServer, until } from '../live/tv-server.mjs'
import { MODULES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { openHouse } from '../test-far.mjs'
import { createEvening } from './evening.mjs'

const isThere = where => `Boolean(document.querySelector('${where}'))`
const asked = `performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname).filter(name => /far/.test(name))`

// A guest who knocks and is let in.
const comeTo = evening => {
  let keys = 0
  return ({ name = 'Isa', place = 'Seattle', zone = 'America/Los_Angeles' } = {}) => {
    const key = String(++keys).padStart(32, 'a')
    evening.receive({ from: key, m: { knock: { name, place, zone, avatar: null } } })
    evening.letIn(evening.state().knocks.at(-1).id)
    return { key, id: evening.state().guests.at(-1).playerId, wave: what => evening.receive({ from: key, m: { wave: what } }), leave: () => evening.receive({ from: key, m: { do: { n: 1, type: 'leave' } } }) }
  }
}

async function open(t, { manualClock = false } = {}) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ photos: [], manualClock })
  t.after(() => server.close())
  const clock = { date: new Date('2026-12-18T14:40:00Z'), ahead: 0 } // Saturday at home.
  const evening = createEvening({ hub: server.hub, now: () => server.now() + clock.ahead, send() {}, today: () => clock.date, homeZone: 'Pacific/Guam', onProblem: error => { throw error } })
  t.after(() => evening.close())
  return {
    server, evening, clock,
    page: (width, height, url) => browser.page({ width, height, url, mobile: width < 1_000 }),
    come: comeTo(evening),
  }
}

test('the TV: a hello, their tile with the time there, and nothing of it before the first guest', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, evening, clock, page, come } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  const bot = server.addBotPlayer({ name: 'Bo' })
  evening.open()
  const home = `document.querySelector('[data-player-id="${bot.playerId}"]')`
  await tv.until(`${home} !== null`)
  assert.deepEqual(await tv.run(asked), [])
  assert.equal(await tv.run(`document.querySelectorAll('.far-sky, .tv-roster-from').length`), 0)
  const tileBefore = await tv.run(`${home}.outerHTML`)

  const guest = come({ name: 'Isa', place: '<img src=x><i>Q\'' })
  await tv.until(isThere('.far-hello'))
  assert.equal(await tv.run(`document.querySelector('.far-hello').textContent`), 'Isa is here!from <img src=x><i>Q\'', 'their words are only words')
  assert.equal(await tv.run(`document.querySelector('.tv-roster-place').textContent`), '<img src=x><i>Q\'')
  assert.deepEqual(await tv.run(`[...document.querySelectorAll('.far-hello *, .tv-roster-from *')].map(node => node.tagName).filter(tag => !['DIV', 'SPAN', 'BDI'].includes(tag))`), ['IMG'], 'their animal, and nothing of theirs')
  assert.equal(await tv.run(`document.querySelectorAll('[src="x"]').length`), 0)
  await tv.run(`Promise.all(document.querySelector('.far-hello').getAnimations().map(({ finished }) => finished)).then(() => {})`)
  const box = await tv.run(`(({ top, left, right, bottom }) => [top, left, 1280 - right, 720 - bottom])(document.querySelector('.far-hello').getBoundingClientRect())`)
  await tv.until(`!${isThere('.far-hello')}`)
  assert.ok(box.every(edge => edge > 0), `${box}`)
  assert.equal(await tv.run(`${home}.outerHTML`), tileBefore, 'the tiles of home stay as they were')

  // The clock goes on, and nothing else on the page is touched.
  const time = `document.querySelector('[data-player-id="${guest.id}"] .tv-roster-time')`
  assert.equal(await tv.run(`${time}.textContent`), 'Friday 6:40 AM')
  await tv.run(`window.touched = []; window.node = ${time}
    new MutationObserver(list => touched.push(...list.map(({ target }) => (target.closest ? target : target.parentElement).className))).observe(document.getElementById('stage') ?? document.body, { subtree: true, childList: true, characterData: true })`)
  clock.date = new Date('2026-12-18T15:01:00Z')
  await tv.until(`${time}.textContent === 'Friday 7:01 AM'`)
  assert.equal(await tv.run(`node === ${time}`), true)
  assert.deepEqual(await tv.run(`[...new Set(touched)]`), ['tv-roster-time'])

  // The longest ones there are, and one without a place.
  const long = come({ name: 'WWWWWWWWWWWW', place: 'WWWWWWWWWWWWWWWWWWWW', zone: 'America/St_Johns' })
  const nowhere = come({ name: 'Noa', place: null })
  await tv.until(`document.querySelectorAll('.tv-roster-chip').length === 4 && document.querySelectorAll('.tv-roster-from').length === 2`)
  assert.equal(await tv.run(`document.querySelector('[data-player-id="${nowhere.id}"]').offsetHeight === ${home}.offsetHeight`), true, 'no gap')
  await tv.until(`document.querySelector('.far-hello')?.textContent.startsWith('WWW')`)
  const out = await tv.run(`(() => {
    const out = []
    const inside = (inner, outer) => { const [a, b] = [inner, outer].map(node => node.getBoundingClientRect()); return a.left >= b.left && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5 }
    const roster = document.querySelector('.tv-lobby-roster')
    for (const chip of document.querySelectorAll('.tv-roster-chip')) if (!inside(chip, roster)) out.push('a tile')
    const tile = document.querySelector('[data-player-id="${long.id}"]')
    for (const one of ['.tv-roster-place', '.tv-roster-time']) if (!inside(tile.querySelector(one), tile)) out.push(one)
    const hello = document.querySelector('.far-hello')
    for (const node of hello.querySelectorAll('*')) if (!inside(node, hello)) out.push('hello ' + node.className)
    const time = tile.querySelector('.tv-roster-time')
    if (time.scrollWidth > time.clientWidth) out.push('the time is cut')
    return out
  })()`)
  assert.deepEqual(out, [])

  for (const one of [guest, long, nowhere]) one.leave()
  await tv.until(`!${isThere('.tv-roster-from')} && !${isThere('.far-hello')}`)
})

test('the TV: waves come from whoever sent them, three at a time, and stand still for whoever wants less motion', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, evening, page, come } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const bots = ['Bo', 'Quimby', 'Vashti'].map(name => server.addBotPlayer({ name }))
  evening.open()
  const guest = come()
  await tv.until(isThere('.far-hello'))
  assert.equal(await tv.run(`document.querySelector('.far-hello').getAnimations().length`), 1)
  guest.wave('heart')
  await tv.until(isThere('.far-wave-by'))
  const [wave, tile] = await tv.run(`['.far-wave-by', '[data-player-id="${guest.id}"]'].map(where => { const { left, right } = document.querySelector(where).getBoundingClientRect(); return [left, right] })`)
  assert.ok(wave[0] < tile[1] && wave[1] > tile[0], `it starts at their tile: ${wave} ${tile}`)
  assert.match(await tv.run(`document.querySelector('.far-wave-what').src`), /\/far\/heart\.svg$/)
  assert.equal(await tv.run(`document.querySelector('.far-wave-by').getAnimations().length`), 1)
  for (const { playerId } of bots) evening.wave(playerId, 'laugh')
  await tv.until(`document.querySelectorAll('.far-wave-by').length === 3`)
  assert.equal(await tv.run(`(() => { const all = [...document.querySelectorAll('.far-wave-by')].map(node => node.offsetLeft + ' ' + node.offsetTop); return new Set(all).size })()`), 3, 'none is over another')
  await tv.until(`!${isThere('.far-wave-by')}`)

  await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await tv.until(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
  for (let i = 0; i < 40 && !evening.wave(bots[0].playerId, 'star').ok; i++) await new Promise(done => setTimeout(done, 100))
  await tv.until(isThere('.far-wave-by'))
  assert.equal(await tv.run(`document.querySelector('.far-wave-by').getAnimations().length`), 0)
  await tv.until(`!${isThere('.far-wave-by')}`)
  come({ name: 'Noa' })
  await tv.until(`document.querySelector('.far-hello')?.textContent.startsWith('Noa')`)
  assert.equal(await tv.run(`document.querySelector('.far-hello').getAnimations().length`), 0)
  evening.close()
  await tv.until(`!${isThere('.tv-roster-from')}`)
})

test('the TV: a wave stands at its own animal, and steps aside only from another one', { timeout: 120_000 }, async t => {
  const table = await open(t, { manualClock: true }) // The game stays where it is.
  if (!table) return
  const { server, evening, clock, page, come } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  const people = ['Bo', 'Quimby', 'Vashti', 'Ulyana', 'Wolfgang', 'Xochitl', 'Zuzanka'].map(name => server.addBotPlayer({ name }).playerId)
  evening.open()
  people.push(come().id)
  await tv.until(isThere('.far-sky'))
  const start = game => {
    server.hub.dispatch({ type: 'choose', game })
    assert.equal(server.hub.dispatch({ type: 'operator-start', stage: server.getRoom().getState().stageNumber }).ok, true)
  }
  // All of them at once, as soon as the last ones are gone. -> how far each is from its own animal, and what's wrong.
  async function waves(...ids) {
    await tv.until(`!${isThere('.far-wave-by')}`)
    clock.ahead += 5_000
    for (const id of ids) {
      assert.deepEqual(evening.wave(id, 'heart'), { ok: true })
      clock.ahead += 1_000 // One a second from each.
    }
    await tv.until(`document.querySelectorAll('.far-wave-by').length === ${ids.length}`)
    return tv.run(`(() => {
      const all = [...document.querySelectorAll('.far-wave-by')].map(node => ({ left: node.offsetLeft, right: node.offsetLeft + node.offsetWidth, top: node.offsetTop, bottom: node.offsetTop + node.offsetHeight, width: node.offsetWidth }))
      const off = all.map((one, i) => {
        const own = document.querySelector('[data-player-id="' + ${JSON.stringify(ids)}[i] + '"] img')?.getBoundingClientRect()
        return own ? Math.round((one.left + one.right - own.left - own.right) / 2) : null
      })
      const over = all.some((one, i) => all.some((other, j) => j > i && one.left < other.right && other.left < one.right))
      return { off, over, out: all.some(one => one.left < 0 || one.right > 1280 || one.top < 0 || one.bottom > 720), width: all[0].width, all }
    })()`)
  }
  start('match')
  await tv.until(`document.querySelectorAll('#stage [data-player-id] img, [data-player-id] img').length === 8 && !${isThere('.tv-roster-chip')}`)
  const fine = ({ over, out }) => assert.deepEqual({ over, out }, { over: false, out: false })
  const far = await waves(people[1], people[6])
  fine(far)
  assert.deepEqual(far.off, [0, 0], 'far apart, each is at its own')
  const near = await waves(people[2], people[3])
  fine(near)
  assert.equal(near.off[0], 0)
  assert.ok(near.off[1] > 0 && near.off[1] < near.width / 3, `beside a neighbour only as far as it must: ${near.off}`)
  for (const id of [people[3], people[0], people[7]]) fine(await waves(id, id, id)) // In the middle, and at both edges.

  // With less motion they stand still, and still none is over another.
  await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await tv.until(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
  fine(await waves(people[3], people[3], people[3]))
  fine(await waves(people[4], people[3], people[5]))

  // Nobody's animal is on the TV: low at the right edge, one beside the other.
  await tv.run(`document.querySelectorAll('[data-player-id]').forEach(node => node.removeAttribute('data-player-id'))`)
  const alone = await waves(people[1], people[2])
  fine(alone)
  assert.deepEqual(alone.off, [null, null])
  assert.ok(alone.all[0].right > 1_200 && alone.all[0].left - alone.all[1].right < 20, JSON.stringify(alone.all))
})

test('the TV: a wave that came while its script was on the way is there only when it is still new', { timeout: 90_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, page } = table
  const tv = await page(1280, 720, `${server.screenUrl}/`)
  await tv.until(`typeof HafaGameScreen === 'object'`)
  // A renderer of its own whose script comes when the test says so.
  const heard = await tv.run(`(() => {
    const now = Date.now
    let ahead = 0
    Date.now = () => now() + ahead
    const append = document.head.appendChild
    const at = id => document.getElementById(id)
    const run = steps => {
      let script = null
      const heard = []
      document.head.appendChild = node => { script = node }
      window.HafaFar = { create: () => ({ guests: data => heard.push('guests'), wave: ({ what }) => heard.push(what), players() {} }) }
      const renderer = HafaGameScreen.createScreenRenderer({ stageEl: document.createElement('div'), screenRoot: document.createElement('div'), headerContext: at('header-context'), roundPill: at('round-pill'),
        joinLine: at('join-line'), joinLetters: at('join-letters'), backHint: at('back-hint') }, { onSignal() {}, onPhotos() {} })
      for (const [what, data] of steps) if (what === 'wait') ahead += data; else renderer.far(what, data)
      script.onload()
      return heard.join()
    }
    const room = { waves: true, hello: null, guests: [] }
    const wave = ['wave', { id: 'p1', what: 'heart' }]
    const answers = {
      new: run([['guests', room], wave, ['wait', 1500]]),
      late: run([['guests', room], wave, ['wait', 2500]]),
      busy: run([['guests', room], wave, ['guests', { ...room, waves: false }], ['guests', room]]),
      line: run([['guests', room], wave, ['guests', null], ['guests', room]]),
    }
    document.head.appendChild = append
    Date.now = now
    return answers
  })()`)
  assert.deepEqual(heard, { new: 'guests,heart', late: 'guests', busy: 'guests', line: 'guests' })
})

// What of these the hello lies over, and what a click on them would hit.
const UNDER = `(selector => {
  const { left, right, top, bottom } = document.querySelector('.far-hello').getBoundingClientRect()
  return [...document.querySelectorAll(selector)].filter(node => node.offsetParent).map(node => {
    const one = node.getBoundingClientRect()
    return { text: node.textContent, under: one.left < right && one.right > left && one.top < bottom && one.bottom > top }
  })
})`

for (const [width, height] of [[1280, 720], [1920, 1080]]) {
  test(`the TV's own page at ${width} x ${height}: the hello leaves the buttons free, every tile is there whole, and a wave`, { timeout: 120_000 }, async t => {
    const browser = await openBrowser(t, { args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] })
    if (!browser) return t.skip('no Chrome here')
    const server = await startTvServer({ moduleDirs: [MODULES_DIR] })
    t.after(() => server.close())
    const { hub, screenOrigin } = server.games
    const tv = await browser.page({ width, height, url: `${screenOrigin}/` })
    await until(() => server.said.some(({ type }) => type === 'shown'), 'the TV to sign in')
    server.matched()
    await tv.until(`document.getElementById('stage').dataset.screen === 'lobby'`)
    let date = new Date('2026-12-16T21:40:00Z') // Thursday at home, and Wednesday at theirs.
    const evening = createEvening({ hub, send() {}, today: () => date, homeZone: 'Pacific/Guam', onProblem: error => { throw error } })
    t.after(() => evening.close())
    const join = name => {
      const { code, avatars, players } = hub.getRoom().getState()
      const joined = hub.dispatch({ type: 'join', code, tokenHash: `token-${name}`, avatar: avatars.find(id => !players.some(({ avatar }) => avatar === id)), connectionId: `c-${name}` })
      hub.dispatch({ type: 'set-name', tokenHash: `token-${name}`, name })
      return joined.reply.playerId
    }
    const bo = join('Bo')
    evening.open()
    const come = comeTo(evening)
    await tv.until(isThere('.tv-roster-chip'))
    assert.equal(await tv.run(isThere('.far-sky')), false)
    assert.doesNotMatch(await tv.run(`document.querySelector('.tv-lobby-layout').className`), /far/)

    come({ name: 'WWWWWWWWWWWW', place: 'WWWWWWWWWWWWWWWWWWWW' })
    await tv.until(isThere('.far-hello'))
    await tv.run(`Promise.all(document.querySelector('.far-hello').getAnimations().map(({ finished }) => finished)).then(() => {})`)
    const buttons = await tv.run(`${UNDER}('.tv-photos-btn, .tv-action-bar button')`)
    assert.deepEqual(buttons.map(({ under }) => under), [false, false, false], JSON.stringify(buttons))
    assert.equal(await tv.run(`(() => { const { left, right, top, bottom } = document.querySelector('.far-hello').getBoundingClientRect(); return Boolean(document.elementFromPoint((left + right) / 2, (top + bottom) / 2).closest('.far-hello')) })()`), false, 'a click goes through it')
    assert.equal(await tv.run(`document.activeElement.closest('.far-hello')`), null)

    // From one guest to four, then with more of the family. How far every tile is there, and the time on it.
    const zoom = height / 720
    const tiles = () => tv.run(`(() => {
      const roster = document.querySelector('.tv-lobby-roster').getBoundingClientRect()
      const chips = [...document.querySelectorAll('.tv-roster-chip')]
      const times = [...document.querySelectorAll('.tv-roster-time')]
      return {
        cut: chips.filter(node => { const { top, bottom } = node.getBoundingClientRect(); return top < roster.top || bottom > roster.bottom - 2 }).length,
        late: times.filter(node => node.getBoundingClientRect().right > node.closest('.tv-roster-chip').getBoundingClientRect().right).length,
        times: times.map(node => node.textContent),
        places: [...document.querySelectorAll('.tv-roster-place')].map(node => node.clientWidth),
        size: Math.round(times[0].getBoundingClientRect().height / ${zoom} / 1.15),
      }
    })()`)
    const count = async n => {
      await tv.until(`document.querySelectorAll('.tv-roster-chip').length === ${n}`)
      await tv.until(`document.querySelectorAll('.tv-roster-from').length === ${evening.state().guests.length}`)
      const found = await tiles()
      assert.deepEqual([found.cut, found.late], [0, 0], `${n} players: ${JSON.stringify(found)}`)
      assert.ok(found.places.every(wide => wide >= 60), `${n} players: ${found.places}`)
      return found
    }
    const one = await count(2)
    assert.deepEqual([one.times, one.size], [['Wednesday 1:40 PM'], 24])
    for (const [i, place] of ['Seattle', 'Mangotown', 'Wobblewood-on-Wombat'].entries()) {
      come({ name: ['Isa', 'Noa', 'Lea'][i], place })
      await count(3 + i)
      // It only goes when a tile would be cut all the same, or with six in, as it always did.
      assert.equal(await tv.run(`document.querySelector('.tv-lobby-layout .room-address').offsetParent !== null`), true, `the address with ${3 + i} in`)
    }
    for (const [i, name] of ['Quimby', 'Zuzanka', 'Wilhelmmmina'].entries()) {
      join(name)
      const { times } = await count(6 + i)
      assert.deepEqual(new Set(times), new Set(['Wed 1:40 PM']))
    }

    assert.equal(evening.wave(bo, 'heart').ok, true)
    await tv.until(isThere('.far-wave-by'))
    evening.close()
    await tv.until(`!document.querySelector('.tv-roster-from, .far-hello, .far-wave-by')`)
    assert.doesNotMatch(await tv.run(`document.querySelector('.tv-lobby-layout').className`), /far/, 'as before the first guest')

    // The whole family and one guest: the short day is for every full TV, also when the long one would just fit.
    for (const name of ['Vashti', 'Ulyana', 'Wolfgang']) join(name)
    evening.open()
    come({ name: 'Noa', place: 'Mangotown' })
    assert.deepEqual((await count(8)).times, ['Wed 1:40 PM'])
  })
}

// Each kind of results there is: a list for one to eight, a line alone, and the painted ones. With the longest name and place.
const LONGEST = { name: 'WWWWWWWWWWWW', place: 'WWWWWWWWWWWWWWWWWWWW' }
async function endOf(game, players) {
  const house = await openHouse({ home: players > 1 ? players - 1 : 1, far: 0, howToMs: 0, seed: 5 })
  await house.play(game)
  house.addGuest()
  const { id } = house.guests[0]
  const view = structuredClone(house.hub.getRoom().view({ role: 'tv' }))
  assert.deepEqual([view.status, view.players.length], ['results', Math.max(players, 2)])
  for (const one of [...view.players, ...view.standings]) if (one.id === id) one.name = LONGEST.name
  return { view, id }
}
const alone = ({ view, id }, text) => ({ id, view: { ...view, againstComputer: true, moment: { ids: [], text } } })

test('the TV: over the results the hello leaves who won, why and the buttons to be seen', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, page } = table
  const [one, two, five, eight, bowling] = [await endOf('match', 1), await endOf('match', 2), await endOf('match', 5), await endOf('match', 8), await endOf('bowling', 5)]
  const ends = { one, two, five, eight, bowling, line: alone(two, 'The family beat the computer!'), 'long line': alone(five, 'Quimby, Zuzanka, Wolfgang and Vashti beat the computer after all!') }
  await Promise.all([[1280, 720], [1920, 1080]].flatMap(([width, height]) => [true, false].map(async isTv => {
    const tv = await page(width, height, 'about:blank')
    await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.EventSource = class { addEventListener() {} close() {} }' })
    for (const [name, { view, id }] of Object.entries(ends)) {
      const at = `${name}, ${isTv ? 'tv' : 'party'}.html, ${width} x ${height}`
      await tv.run('window.isOld = true')
      await tv.send('Page.navigate', { url: `${server.screenUrl}/` })
      await tv.until(`!window.isOld && typeof HafaGameScreen === 'object' && document.readyState === 'complete'`)
      // The page's own renderer, on the TV with its buttons, and no stream that says anything else.
      await tv.run(`(() => {
        const at = id => document.getElementById(id)
        at('stage').classList.toggle('tv-mode', ${isTv})
        at('screen-root').replaceChildren()
        const renderer = HafaGameScreen.createScreenRenderer({ stageEl: at('stage'), screenRoot: at('screen-root'), headerContext: at('header-context'), roundPill: at('round-pill'),
          joinLine: at('join-line'), joinLetters: at('join-letters'), backHint: at('back-hint') }, ${isTv ? '{ onSignal() {}, onPhotos() {} }' : '{}'})
        renderer.setView(${JSON.stringify(view)})
        renderer.far('guests', { waves: true, hello: '${id}', guests: [{ id: '${id}', place: '${LONGEST.place}', time: null }] })
      })()`)
      const isPainted = name === 'bowling'
      await tv.until(`${isThere('.far-hello')} && (!${isPainted} || ${isThere('.stage[data-look] .look-ending canvas')})`)
      await tv.run(`Promise.all(document.querySelector('.far-hello').getAnimations().map(({ finished }) => finished)).then(() => {})`)
      const found = await tv.run(`${UNDER}('.results-actions button${isPainted ? '' : ', .results-winner-title, .results-winner-reason, .results-winner-avatars'}')`)
      assert.ok(found.length >= (isTv ? 3 : 0) + (isPainted ? 0 : 1), `${at}: ${JSON.stringify(found)}`)
      if (!isPainted) assert.ok(found.some(({ text }) => name.includes('line') ? text.includes('beat the computer') : / won!| tied /.test(text)), `${at}: ${JSON.stringify(found)}`)
      assert.deepEqual(found.filter(({ under }) => under), [], at)
      const hello = await tv.run(`(() => {
        const hello = document.querySelector('.far-hello')
        const box = hello.getBoundingClientRect()
        const [animal, title, place] = ['animal', 'title', 'place'].map(part => hello.querySelector('.far-hello-' + part).getBoundingClientRect())
        const out = [...hello.querySelectorAll('*')].filter(node => { const one = node.getBoundingClientRect(); return one.left < box.left || one.right > box.right || one.top < box.top || one.bottom > box.bottom })
        return { out: out.length, top: box.top / ${height}, bottom: box.bottom / ${height}, beside: animal.right <= title.left && title.right <= place.left }
      })()`)
      assert.deepEqual([hello.out, hello.beside], [0, true], at)
      assert.ok(hello.top > 0.05 && hello.bottom < 0.96, `${at}: ${JSON.stringify(hello)}`)
      if (isPainted) assert.ok(hello.top > 0.7, `${at}: over the picture's names`)
    }
  })))
})

// Where everything on a phone is, but for the button itself and what's said once under it. Which games can't be played now is no matter of place.
const PLACES = `[...document.querySelectorAll('#app *')].filter(node => !node.closest('.wave-btn, .wave-note') && node.offsetParent).map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [String(node.className).split(' ')[0], x, y, width, height].join(' ') })`

for (const [width, height, text] of [[320, 568, null], [320, 568, '200%'], [390, 844, null], [844, 390, null]]) {
  test(`a phone of ${width} x ${height}${text ? ` with its text at ${text}` : ''} can wave back while a guest is in, and nothing on it moves`, { timeout: 120_000 }, async t => {
    const table = await open(t)
    if (!table) return
    const { server, evening, page, come } = table
    const phone = await page(width, height, `${server.guestUrl}/#${server.getCode()}`)
    if (text) {
      await phone.until('Boolean(document.documentElement)')
      await phone.run(`document.documentElement.style.fontSize = '${text}'`)
    }
    await phone.until(comeIn)
    // As many people as with the guest, so that only the button is new.
    const bot = server.addBotPlayer({ name: 'Isa' })
    server.addBotPlayer({ name: 'Bo' })
    evening.open()
    const [me] = server.getRoom().getState().players
    await phone.until(`document.querySelectorAll('.player-bar').length === 1`)
    const button = `document.querySelector('.wave-btn')`
    assert.equal(await phone.run(button), null)
    assert.deepEqual(await phone.run(asked), [])
    await phone.run('document.fonts.ready.then(() => new Promise(requestAnimationFrame))')
    const before = await phone.run(PLACES)
    assert.ok(before.length > 20)
    // The page comes to rest again after somebody came or went.
    const isAsBefore = async when => {
      for (let i = 0; i < 60 && JSON.stringify(await phone.run(PLACES)) !== JSON.stringify(before); i++) await new Promise(done => setTimeout(done, 50))
      assert.deepEqual(await phone.run(PLACES), before, when)
    }
    server.botDispatch(bot, { type: 'leave' })
    const guest = come()
    await phone.until(`${button} && !${button}.hidden`)

    // It's said once, under the button and over the page. This phone chooses, so its view has the names.
    await phone.until(`document.querySelector('.wave-note')?.textContent !== '' && ${isThere('.wave-note')}`)
    const note = await phone.run(`(() => {
      const node = document.querySelector('.wave-note')
      const [{ left, right, top, bottom }, own] = [node, ${button}].map(one => one.getBoundingClientRect())
      return { text: node.textContent, role: node.getAttribute('role'), fits: left >= 0 && right <= innerWidth && bottom <= innerHeight, below: top >= own.bottom,
        through: !document.elementFromPoint((left + right) / 2, (top + bottom) / 2).closest('.wave-note') }
    })()`)
    assert.deepEqual(note, { text: 'Isa is here! Tap your animal to wave.', role: 'status', fits: true, below: true, through: true })
    await isAsBefore('with the guest, the button and what is said, everything is where it was')
    // A screen reader hears the button and not the picture under it.
    assert.deepEqual(await phone.run(`[${button}.getAttribute('aria-label'), document.querySelectorAll('.player-bar-avatar-ring[aria-hidden="true"]').length]`), ['Send a wave, heart, laugh or star', 1])
    const found = await phone.run(`(() => {
      const { left, top, right, bottom, width, height } = ${button}.getBoundingClientRect()
      const over = [...document.querySelectorAll('button, a, input')].filter(node => node !== ${button} && node.offsetParent).filter(node => {
        const one = node.getBoundingClientRect()
        return one.left < right - 0.5 && one.right > left + 0.5 && one.top < bottom - 0.5 && one.bottom > top + 0.5
      })
      const on = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return { big: width >= 44 && height >= 44, round: getComputedStyle(${button}).borderRadius, over: over.length, hit: on.closest('.wave-btn') === ${button}, wide: document.documentElement.scrollWidth <= innerWidth }
    })()`)
    assert.deepEqual(found, { big: true, round: '50%', over: 0, hit: true, wide: true })

    // With the keyboard: open, go to the first one, send it.
    await phone.run(`${button}.focus()`)
    await phone.key('Enter')
    await phone.until(isThere('.wave-card'))
    const card = await phone.run(`(() => {
      const card = document.querySelector('.wave-card')
      const { top, bottom, left, right } = card.getBoundingClientRect()
      const buttons = [...card.querySelectorAll('button')]
      return { fits: top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight, names: buttons.map(node => node.textContent),
        small: buttons.filter(node => node.offsetWidth < 44 || node.offsetHeight < 44).length,
        size: [...new Set([...card.querySelectorAll('.far-wave')].map(node => parseFloat(getComputedStyle(node).fontSize)))], rows: new Set([...card.querySelectorAll('.far-wave')].map(node => node.offsetTop)).size,
        scrolls: card.scrollHeight > card.clientHeight, cut: buttons.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent) }
    })()`)
    assert.deepEqual(card, { fits: true, names: ['Wave', 'Heart', 'Laugh', 'Star', 'Close'], small: 0, size: [text ? 28 : 14], rows: text ? 2 : 1, scrolls: false, cut: [] })
    assert.equal(await phone.run(isThere('.wave-note')), false, 'they found it')
    const sent = waving(server)
    await phone.run(`document.querySelector('.far-wave').focus()`)
    await phone.key('Enter')
    await phone.until(`!${isThere('.wave-card')}`)
    await until(() => sent.length === 1, 'the wave')
    assert.deepEqual(sent, [['wave', 200]])

    // It goes with the guest, also when the four are open.
    await phone.run(`${button}.click()`)
    await phone.until(isThere('.wave-card'))
    guest.leave()
    await phone.until(`${button}.hidden && !${isThere('.wave-card')}`)
    assert.equal(await phone.run(`document.querySelectorAll('.player-bar-avatar-ring[aria-hidden]').length`), 0)
    server.addBotPlayer({ name: 'Isa' })
    await isAsBefore('and without them again')
    assert.equal(server.getRoom().getState().players.some(({ id }) => id === me.id), true)
  })
}

// What the hub hears of waves, and what it says to each.
function waving({ hub }) {
  const sent = []
  const { wave } = hub
  hub.wave = (...args) => {
    const answer = wave(...args)
    sent.push([args[2], answer.status])
    return answer
  }
  return sent
}
const comeIn = `document.querySelector('.avatar-tile:not(:disabled)')?.click() || document.querySelector('.btn-who')?.click() || document.getElementById('app').dataset.screen === 'lobby'`
const waveIs = there => `Boolean(document.querySelector('.wave-btn') && !document.querySelector('.wave-btn').hidden) === ${there}`

test('a phone waves from the "…" and in a game, a second one at once goes as soon as it may, and nothing is said twice', { timeout: 120_000 }, async t => {
  const table = await open(t)
  if (!table) return
  const { server, evening, page, come } = table
  const others = ['Bo', 'Vashti'].map(name => server.addBotPlayer({ name }).playerId) // Bo chooses, so this phone has nobody's name.
  const phone = await page(390, 844, `${server.guestUrl}/#${server.getCode()}`)
  await phone.until(comeIn)
  const more = `document.querySelector('.more-btn')`
  const items = `[...document.querySelectorAll('.menu-item-text')].map(node => node.textContent)`
  await phone.run(`${more}.click()`)
  await phone.until(isThere('.menu-card'))
  assert.deepEqual(await phone.run(items), ['Leave'], 'without a guest there is nothing of it')
  await phone.run(`document.querySelector('.menu-card .btn').click()`)
  evening.open()
  const guest = come()
  await phone.until(`document.querySelector('.wave-note')?.textContent === 'Somebody from far away is here! Tap your animal to wave.'`)

  const sent = waving(server)
  await phone.run(`${more}.click()`)
  await phone.until(isThere('.menu-card'))
  assert.deepEqual(await phone.run(items), ['Send a wave', 'Leave'])
  // Two within a second: each time the four are gone at once, and both come.
  await phone.run(`document.querySelector('.menu-item').click()`)
  await phone.run(`document.querySelectorAll('.far-wave')[1].click()`)
  assert.equal(await phone.run(isThere('.dialog-card.wave-card')), false)
  await phone.run(`document.querySelector('.wave-btn').click()`)
  await phone.run(`document.querySelectorAll('.far-wave')[3].click()`)
  assert.equal(await phone.run(isThere('.dialog-card.wave-card')), false)
  await until(() => sent.length === 2, 'both')
  assert.deepEqual(sent, [['heart', 200], ['star', 200]])

  // With three on the TV it waits until there's room.
  await new Promise(done => setTimeout(done, 3_200))
  guest.wave('heart')
  for (const id of others) assert.equal(evening.wave(id, 'laugh').ok, true)
  sent.length = 0
  await phone.run(`document.querySelector('.wave-btn').click(); document.querySelector('.far-wave').click()`)
  await until(() => sent.some(([, status]) => status === 200), 'the wave to find room')
  assert.ok(sent.length > 1 && sent.length <= 4 && sent[0][1] === 409, JSON.stringify(sent))

  // While the "…" is open the line stays where it is, and can't be tapped without a guest.
  await phone.run(`${more}.click()`)
  await phone.until(isThere('.menu-card'))
  guest.leave()
  await phone.until(`document.querySelector('.menu-item').disabled`)
  assert.deepEqual(await phone.run(items), ['Send a wave', 'Leave'])
  await phone.key('Tab')
  assert.equal(await phone.run(`document.activeElement.textContent`), 'LeaveOnly you stop.')
  await phone.run(`document.querySelector('.menu-card .btn').click()`)

  // In a game: over the animal at the top between the questions, and gone for each question. Said once is enough.
  come({ name: 'Noa' })
  await phone.until(waveIs(true))
  assert.equal(await phone.run(isThere('.wave-note')), false)
  server.hub.dispatch({ type: 'choose', game: 'match' })
  assert.equal(server.hub.dispatch({ type: 'operator-start', stage: server.getRoom().getState().stageNumber }).ok, true)
  await phone.until(`document.getElementById('app').dataset.screen === 'match-get-ready' && ${waveIs(true)}`)
  const over = await phone.run(`['.wave-btn', '.play-me img'].map(where => { const { left, top, width, height } = document.querySelector(where).getBoundingClientRect(); return [Math.round(left + width / 2), Math.round(top + height / 2)] })`)
  assert.deepEqual(over[0], over[1])
  assert.equal(await phone.run(`document.querySelector('.play-me img').getAttribute('aria-hidden')`), 'true')
  sent.length = 0
  await phone.run(`document.querySelector('.wave-btn').click(); document.querySelector('.far-wave').click()`)
  await until(() => sent.some(([, status]) => status === 200), 'a wave in the game')
  await phone.run(`document.querySelector('.wave-btn').click()`)
  await phone.until(`document.getElementById('app').dataset.screen === 'match-question'`)
  await phone.until(`${waveIs(false)} && !${isThere('.wave-card')}`)
  assert.equal(await phone.run(isThere('.wave-note')), false)
})

// Waits and answers of the phone in the test's hand, so that how fast this machine is makes no difference.
const IN_HAND = `(() => {
  const [later, ask] = [window.setTimeout, window.fetch]
  const soon = () => new Promise(done => later(done))
  let timers = null
  let answer = null
  window.waves = 0
  window.setTimeout = (run, ms, ...more) => {
    if (ms === 9000) return 0 // It gives up a silent line, and this server only speaks when its clock jumps.
    if (timers) return -timers.push({ run, ms })
    return later(run, ms, ...more)
  }
  window.fetch = async (path, options) => {
    if (path === '/api/do' && JSON.parse(options.body).type === 'wave') waves++
    const res = await ask(path, options)
    if (path !== '/api/session' || !window.isHeld) return res
    const said = await res.json()
    return new Promise(done => { answer = () => done({ ok: res.ok, status: res.status, json: async () => said, text: async () => JSON.stringify(said) }) })
  }
  // Two at once: the first goes, and the second has a good second to wait, until waveGoes().
  window.twoWaves = () => {
    timers = []
    for (const what of [1, 3]) {
      document.querySelector('.wave-btn').click()
      document.querySelectorAll('.far-wave')[what].click()
    }
    const all = timers
    timers = null
    const waits = all.filter(({ ms }) => ms > 900 && ms <= 1100)
    for (const one of all) if (!waits.includes(one)) later(one.run, one.ms)
    window.waveGoes = async () => { waves = 0; waits[0].run(); await soon(); return waves }
    window.wavedAt = performance.now()
    return waits.length
  }
  window.hasAnswer = () => answer !== null
  // What the page wants to do later because of the answer.
  window.answerNow = async () => { timers = []; answer(); await soon(); const all = timers; timers = null; return all.map(({ ms }) => ms) }
})()`

test('a wave that had to wait only goes in the moment it was meant for', { timeout: 120_000 }, async t => {
  const table = await open(t, { manualClock: true })
  if (!table) return
  const { server, evening, page, come } = table
  const { hub } = server
  // The clock jumps, and the phone's one line has to last: with a new one no old wave goes in any case.
  const lines = []
  const { openPlayerStream } = hub
  hub.openPlayerStream = (token, req, res) => {
    const opened = openPlayerStream(token, req, res)
    lines.push({ token, id: opened.connectionId, cut: () => res.destroy() })
    return opened
  }
  const bots = ['Bo', 'Vashti'].map(name => server.addBotPlayer({ name }))
  const phone = await page(390, 844, `${server.guestUrl}/#${server.getCode()}`)
  await phone.until(comeIn)
  await phone.run(IN_HAND)
  evening.open()
  come()
  const state = () => server.getRoom().getState()
  const now = () => (state().status === 'playing' ? state().game.stage : state().status)
  const on = () => {
    if (now() === 'question') for (const bot of bots) server.botDispatch(bot, { type: 'answer', stage: state().stageNumber, choice: 0 })
    hub.here(lines.at(-1).token, lines.at(-1).id)
    server.advanceTime(1_000)
  }
  const goTo = where => { do on(); while (now() !== where) }
  const start = () => {
    hub.dispatch({ type: 'choose', game: 'match' })
    assert.equal(hub.dispatch({ type: 'operator-start', stage: state().stageNumber }).ok, true)
  }
  const isAt = () => phone.until(`document.getElementById('app').dataset.screen === '${state().status === 'playing' ? `match-${now()}` : now()}'`)
  const sent = waving(server)
  const twoAt = async () => {
    await isAt()
    await phone.until(waveIs(true))
    await phone.until('!window.wavedAt || performance.now() - wavedAt > 2300') // The one before had its second, too.
    server.advanceTime(1_000)
    sent.length = 0
    assert.equal(await phone.run('twoWaves()'), 1, 'the second waits')
    await until(() => sent.length === 1, 'the first')
  }
  const isDropped = async what => {
    await isAt()
    await phone.until(waveIs(true))
    server.advanceTime(1_000) // The server would take it.
    assert.equal(await phone.run('waveGoes()'), 0, what)
    assert.deepEqual(sent, [['heart', 200]], what)
    assert.deepEqual(await phone.run(`[...document.querySelectorAll('.dialog-card, .menu-card, [role=alert]')].filter(node => node.offsetParent && node.textContent).map(node => node.textContent)`), [], 'without a word')
  }

  start()
  goTo('reveal')
  await twoAt()
  server.advanceTime(1_000)
  assert.equal(await phone.run('waveGoes()'), 1)
  await until(() => sent.length === 2, 'the second, in the same moment')
  assert.equal(now(), 'reveal')
  assert.deepEqual(sent, [['heart', 200], ['star', 200]])

  goTo('question')
  goTo('reveal')
  await twoAt()
  assert.equal(lines.length, 1)
  await phone.run('window.isHeld = true')
  lines[0].cut()
  await phone.until(`${waveIs(false)} && hasAnswer()`)
  await phone.run(`dispatchEvent(new Event('online'))`)
  await until(() => lines.length === 2, 'the new line')
  await phone.until(waveIs(true))
  // It asked whether it's still in when the old line went. The answer comes last, and the new line stays.
  assert.deepEqual(await phone.run('window.isHeld = false; answerNow()'), [])
  await isDropped('the same moment, over a new line')

  goTo('question')
  goTo('reveal')
  await twoAt()
  goTo('question')
  await isAt()
  goTo('reveal')
  await isDropped('a question in between')

  let last = 0
  while (last !== 'results') { // To the last reveal: what comes after it is the results.
    const { questionNumber, totalQuestions } = server.getRoom().view({ role: 'tv' })
    if (now() === 'reveal' && questionNumber === totalQuestions) break
    on()
    last = now()
  }
  assert.equal(now(), 'reveal')
  await twoAt()
  goTo('results')
  await isDropped('reveal, then the results')

  await twoAt()
  start()
  await phone.until(`document.getElementById('app').dataset.screen !== 'results'`)
  await isDropped('the results, then the next game')
  assert.equal(lines.length, 2)
})

test('over the network: one of the four with a line of one\'s own, and nothing beside it', async t => {
  const server = await startFixtureServer({ photos: [] })
  t.after(() => server.close())
  const evening = createEvening({ hub: server.hub, send() {} })
  t.after(() => evening.close())
  const ask = (path, body, cookie) => fetch(server.guestUrl + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify(body) })
  const cookie = (await ask('/api/session', {})).headers.get('set-cookie').split(';')[0]
  assert.equal((await ask('/api/join', { code: server.getCode(), avatar: 'avatar-01', little: false }, cookie)).status, 200)
  const stop = new AbortController()
  t.after(() => stop.abort())
  const lines = (await fetch(`${server.guestUrl}/api/stream`, { headers: { cookie }, signal: stop.signal })).body.getReader()
  let heard = ''
  while (!/"connection":"([^"]+)"/.test(heard)) heard += new TextDecoder().decode((await lines.read()).value)
  const [, connection] = /"connection":"([^"]+)"/.exec(heard)
  const send = async body => (await ask('/api/do', { connection, type: 'wave', ...body }, cookie)).status
  assert.equal(await send({ what: 'heart' }), 409, 'nobody is there')
  evening.open()
  evening.receive({ from: 'a'.repeat(32), m: { knock: { name: 'Isa', place: null, zone: null, avatar: null } } })
  evening.letIn(evening.state().knocks[0].id)
  assert.equal(await send({ what: 'heart' }), 200)
  assert.equal(await send({ what: 'heart' }), 409, 'one a second')
  assert.equal(await send({ what: 'shout' }), 400)
  assert.equal(await send({ what: 'heart', more: 1 }), 400)
})
