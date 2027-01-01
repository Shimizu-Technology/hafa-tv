import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGames } from '../registry.mjs'
import { FAR_NAMES, MODULES, openHouse } from '../test-far.mjs'
import {
  EVENING_MS, GONE_MS, KNOCK_MS, MAX_GUESTS, MAX_BACK_AT_ONCE, MAX_KNOCKS, MAX_OUTSIDE_AT_ONCE, MAX_OUTSIDE_A_SECOND,
  MAX_SAID_AT_ONCE, MAX_SAID_A_SECOND, WAVES, WAVE_GAP_MS, WAVE_ON_TV_MS, createLimit,
} from './rules.mjs'
import { createEvening } from './evening.mjs'
import { GAMES } from './list.mjs'
import { isHeard } from './page/heard.js'
import { noteFrom } from './pictures.mjs'

const profile = { name: 'Isaura', place: 'Mangotown', zone: 'Europe/Lisbon', avatar: null }
const key = n => String(n).padStart(32, 'b')
const wavesOf = guest => guest.got.filter(({ wave }) => wave).length

test('closed until somebody opens it: a knock gets the same answer as a wrong one, and nothing else is said', async () => {
  const { evening, lines, phones, state } = await openHouse({ open: false })
  phones[0].say({ type: 'set-name', name: 'Somebody' })
  assert.deepEqual(lines, [])
  assert.equal(evening.state().phase, 'closed')
  assert.ok(evening.receive({ from: key(1), m: { knock: profile } }))
  assert.deepEqual(lines.splice(0), [`{"to":"${key(1)}","m":{"out":true}}`])
  assert.equal(evening.letIn('g1').code, 'unknown')
  assert.equal(Object.hasOwn(state(), 'far'), false)
})

test('a knock waits for the owner, who sees the name, the place and the time zone, and the guest nothing', async () => {
  const { evening, addGuest, state } = await openHouse({ far: 0 })
  const guest = addGuest({ letIn: false })
  assert.deepEqual(evening.state().knocks.map(({ name, place, zone }) => ({ name, place, zone })), [
    { name: FAR_NAMES[0], place: 'Mangotown', zone: 'Europe/Lisbon' },
  ])
  assert.deepEqual(guest.got, [])
  assert.equal(state().players.length, 3)
  evening.remove(evening.state().knocks[0].id)
  assert.deepEqual(guest.got, [{ out: true }])
  guest.tell({ knock: profile })
  assert.deepEqual(evening.state().knocks, [], 'and not again this evening')
})

test('three can wait, for two minutes each, and four can be in', async () => {
  const { evening, wait, state, addGuest } = await openHouse({ far: 0, home: 2 })
  for (let n = 1; n <= MAX_KNOCKS + 1; n++) evening.receive({ from: key(n), m: { knock: profile } })
  assert.equal(evening.state().knocks.length, MAX_KNOCKS)
  wait(KNOCK_MS)
  assert.deepEqual(evening.state().knocks, [])
  for (let n = 0; n < MAX_GUESTS; n++) addGuest()
  assert.equal(state().players.filter(({ far }) => far).length, MAX_GUESTS)
  evening.receive({ from: key(9), m: { knock: profile } })
  assert.equal(evening.letIn(evening.state().knocks[0].id).code, 'full')
})

test('a name, place, zone or animal that is not one is no knock', async () => {
  const { evening, lines } = await openHouse({ far: 0 })
  const wrong = [
    { name: null }, { name: '' }, { name: '<b>x</b>' }, { name: 'x'.repeat(13) }, { name: 7 }, { place: 'x'.repeat(21) }, { place: '\u202eabc' }, { place: {} },
    { zone: 'Nowhere/Land' }, { zone: 5 }, { avatar: 7 }, { avatar: 'x'.repeat(41) }, { more: 1 },
  ]
  for (const [n, change] of wrong.entries()) {
    evening.receive({ from: key(n), m: { knock: { ...profile, ...change } } })
    assert.deepEqual(evening.state().knocks, [], JSON.stringify(change))
    assert.equal(lines.at(-1), `{"to":"${key(n)}","m":{"out":true}}`)
  }
  evening.receive({ from: key(50), m: { knock: { ...profile, place: null, zone: null } } })
  assert.equal(evening.state().knocks.length, 1)
})

test('what is no line at all is told apart from what a guest should not say', async () => {
  const { evening, guests: [guest] } = await openHouse()
  for (const line of [null, 7, [], {}, { from: 'x', m: {} }, { from: guest.key }, { from: guest.key, m: {}, more: 1 }, { from: guest.key, line: 'yes' }]) {
    assert.equal(evening.receive(line), false, JSON.stringify(line))
  }
  assert.ok(!guest.isOut)
})

test('a guest who says anything else is out, for this evening, and their seat is free', async () => {
  const wrong = [
    null, 7, [], {}, { screen: {} }, { wave: 'shout' }, { wave: 'heart', do: {} }, { thumb: null }, { thumb: { round: 1, n: 1, x: 101, y: 0, button: 0 } },
    { thumb: { round: 1, n: 1, x: null, y: 0, button: 0 } }, { thumb: { round: 1, n: 1, x: 0, y: 0, button: 0, more: 1 } }, { do: { type: 'leave' } },
    { do: { n: 1, type: 'toString' } }, { do: { n: 1, type: 'set-name', name: 'x'.repeat(2_000) } },
    { do: { n: 1, type: 'draw-batch', stage: 1, seq: 1, ops: Array.from({ length: 200 }, () => ({ op: 'start', color: 0, points: [[1, 1]] })) } },
  ]
  for (const m of wrong) {
    const { evening, guests: [guest], state } = await openHouse()
    guest.tell(m)
    assert.ok(guest.isOut, JSON.stringify(m).slice(0, 80))
    assert.equal(state().players.length, 3)
    guest.tell({ knock: profile })
    assert.deepEqual(evening.state().knocks, [])
  }
})

const steerTimes = (guest, times) => { for (let n = 0; n < times; n++) guest.steer({ round: 1, n: 1, x: 0, y: 0, button: 0 }) }

test('a line that stalls and then brings every thumb at once: the guest stays, again and again', async () => {
  const { guests: [guest], wait } = await openHouse()
  for (let time = 0; time < 5; time++) {
    wait(3_000)
    steerTimes(guest, 60) // Three seconds of a phone that says 20 a second.
    assert.ok(!guest.isOut)
    for (let second = 0; second < 5; second++) {
      wait(1_000)
      steerTimes(guest, 20)
    }
    assert.ok(!guest.isOut)
  }
})

test('somebody who really floods is out, at once or a little too much for long, and nobody else is', async () => {
  const { guests: [atOnce, forLong, busy, other], wait } = await openHouse({ far: 4 })
  wait(5_000)
  steerTimes(atOnce, MAX_SAID_AT_ONCE)
  assert.ok(!atOnce.isOut)
  steerTimes(atOnce, 1)
  assert.ok(atOnce.isOut)
  for (let second = 0; second < 30; second++) {
    if (!forLong.isOut) steerTimes(forLong, MAX_SAID_A_SECOND + 5)
    steerTimes(busy, MAX_SAID_A_SECOND)
    wait(1_000)
  }
  assert.ok(forLong.isOut)
  assert.ok(!busy.isOut, 'as much as is allowed, for as long as they like')
  assert.ok(!other.isOut)
})

test('a stranger who floods never holds up a guest who is in, also when their line drops and they come back', async () => {
  const { evening, guests: [guest], state } = await openHouse()
  let n = 0
  const flood = () => {
    for (let i = 0; i < 100; i++) evening.receive({ from: key(n++), m: { knock: profile } })
    evening.receive({ from: key(n), m: { knock: profile } })
  }
  const seat = () => state().players.find(({ far }) => far)
  const { id } = seat()
  flood()
  guest.line(false)
  assert.equal(seat().connected, false)
  flood()
  guest.got.length = 0
  guest.line(true)
  assert.deepEqual(guest.got.map(m => Object.keys(m)[0]), ['screen', 'me'])
  flood()
  assert.deepEqual([seat().id, seat().connected], [id, true])
  assert.ok(guest.say({ type: 'set-name', name: 'Aurelia' }).ok)
  assert.equal(seat().name, 'Aurelia')
})

test('a line that says it comes and goes all the time: a few times the house hears of it, and then the guest counts as away', async () => {
  const { hub, evening, guests: [guest, other], tv, phones, wait, state } = await openHouse({ far: 2 })
  const { id } = guest
  const seat = () => state().players.find(player => player.id === id)
  const count = () => [tv.bytes.length, phones[0].bytes.length]
  guest.line(false)
  guest.line(true)
  const [tvOnce, phoneOnce] = count()
  guest.line(false)
  guest.line(true)
  const once = count().map((bytes, n) => bytes - [tvOnce, phoneOnce][n])

  // Again and again the same is nothing new.
  let before = count()
  for (let n = 0; n < 200; n++) guest.line(true)
  guest.line(false)
  const away = count()
  const { dispatch } = hub
  let asked = 0
  hub.dispatch = command => { asked += 1; return dispatch(command) }
  for (let n = 0; n < 200; n++) guest.line(false)
  hub.dispatch = dispatch
  assert.deepEqual(count(), away)
  assert.equal(asked, 0, "the room isn't even asked")

  before = count()
  for (let n = 0; n < 200; n++) guest.line(n % 2 === 0)
  const most = MAX_BACK_AT_ONCE + 1
  for (const [n, bytes] of count().entries()) assert.ok(bytes - before[n] <= most * once[n], `${bytes - before[n]} bytes, and ${once[n]} for one time`)
  guest.line(true)
  assert.equal(seat().connected, false, 'away until it is calm')
  assert.ok(!guest.isOut)
  assert.equal(evening.state().guests.length, 2)
  assert.ok(other.say({ type: 'set-name', name: 'Aurelia' }).ok)
  assert.ok(phones[0].say({ type: 'set-name', name: 'At home' }).ok)
  guest.got.length = 0
  wait(4_000)
  assert.equal(seat().connected, true, 'and back by itself, in the same seat')
  assert.ok(guest.got.some(({ me }) => me))
  assert.ok(hub.getRoom())
})

test('a bad line that drops every two seconds gets back in at once, all evening', async () => {
  const { guests: [guest], wait, state } = await openHouse()
  const seat = () => state().players.find(({ far }) => far)
  for (let time = 0; time < 100; time++) {
    guest.line(false)
    assert.equal(seat().connected, false)
    wait(500)
    guest.line(true)
    assert.equal(seat().connected, true, `the time number ${time}`)
    wait(1_500)
  }
})

test('a limit gives nothing for a clock that goes back', () => {
  let time = 100_000
  const limit = createLimit(3, 1, () => time)
  const take = times => Array.from({ length: times }, () => limit.take()).filter(Boolean).length
  assert.equal(take(5), 3)
  time = 50_000
  assert.equal(take(5), 0)
  time += 2_000
  assert.equal(take(5), 2, 'and it goes on from there')
})

test('a flood of new keys that knock and break off again: nothing stays, most of it is not looked at, and who is in plays on', async () => {
  const { evening, lines, guests: [guest], phones, wait } = await openHouse()
  const real = Intl.DateTimeFormat
  let zones = 0
  Intl.DateTimeFormat = function (...args) { zones += 1; return new real(...args) }
  const before = lines.length
  const keys = Array.from({ length: 5_000 }, (_, n) => key(n))
  try {
    for (const from of keys) {
      evening.receive({ from, m: { knock: profile } })
      evening.receive({ from, m: { nonsense: 1 } })
    }
  } finally {
    Intl.DateTimeFormat = real
  }
  assert.ok(zones <= MAX_OUTSIDE_AT_ONCE, `${zones} time zones looked up`)
  assert.ok(lines.length - before <= MAX_OUTSIDE_AT_ONCE, 'and as many answers')
  assert.ok(guest.say({ type: 'set-name', name: 'Aurelia' }).ok)
  assert.ok(phones[0].say({ type: 'set-name', name: 'At home' }).ok)
  assert.equal(evening.state().phase, 'open')
  for (const from of keys) evening.receive({ from, line: false }) // The last one may still wait.
  assert.deepEqual(evening.state().knocks, [])

  // Not even the ones that were looked at are kept: each can knock like anybody.
  for (const from of keys.slice(0, MAX_OUTSIDE_AT_ONCE)) {
    wait(1_000 / MAX_OUTSIDE_A_SECOND)
    evening.receive({ from, m: { knock: profile } })
    assert.equal(evening.state().knocks.length, 1, from)
    evening.receive({ from, line: false })
  }
})

test('nobody can knock a guest who was put out back in, however many others come', async () => {
  const { evening, guests: [guest], addGuest, wait } = await openHouse()
  const notLetIn = addGuest({ letIn: false })
  evening.remove(evening.state().knocks[0].id)
  evening.remove(evening.state().guests[0].id)
  for (let n = 0; n < 200; n++) {
    wait(1_000)
    evening.receive({ from: key(n), m: { knock: profile } })
    evening.receive({ from: key(n), m: 7 })
  }
  for (const one of [guest, notLetIn]) {
    wait(1_000)
    one.tell({ knock: profile })
    assert.deepEqual(evening.state().knocks, [])
    assert.deepEqual(one.got.at(-1), { out: true })
  }
})

test('however somebody is taken out, the old link is worth nothing from then on, once, and nobody is left at the door', async () => {
  const ways = {
    'by the owner': house => house.evening.remove(house.evening.state().guests[0].id),
    'by the phone that chooses': house => house.phones[0].say({ type: 'remove-player', targetPlayerId: house.guests[0].id }),
    'from the control page': house => house.hub.dispatch({ type: 'operator-remove', targetPlayerId: house.guests[0].id }),
  }
  for (const [way, remove] of Object.entries(ways)) {
    const house = await openHouse({ far: 2 })
    const [out, stays] = house.guests
    const waiting = house.addGuest({ letIn: false })
    house.evening.receive({ link: `https://post.example.test/#${'1'.repeat(32)}` })
    const newLinks = () => house.lines.filter(line => line === '{"newLink":true}').length
    assert.ok(remove(house).ok, way)
    house.wait(3_000)
    assert.equal(out.got.at(-1).out, 'removed', way)
    assert.deepEqual([newLinks(), house.evening.state().link], [1, null], way)
    assert.deepEqual([waiting.got.at(-1), house.evening.state().knocks], [{ out: true }, []], way)
    assert.equal(stays.isIn, true, way)
    // Who isn't let in never had anything, and who leaves by themselves may come back.
    const next = house.addGuest({ letIn: false })
    house.evening.remove(house.evening.state().knocks[0].id)
    assert.equal(next.isOut, true)
    stays.say({ type: 'leave' })
    assert.equal(newLinks(), 1, way)
  }
})

test('a guest whose line stays away gives the seat back after five minutes, and can knock again', async () => {
  const { evening, guests: [guest], state, wait } = await openHouse()
  const seats = () => state().players.filter(({ far }) => far).length
  guest.line(false)
  wait(GONE_MS - 2_000)
  assert.deepEqual([evening.state().guests.length, seats()], [1, 1])
  guest.line(true)
  assert.equal(evening.state().guests[0].line, true)
  guest.line(false)
  wait(GONE_MS - 2_000)
  assert.equal(seats(), 1, 'each time from the start')
  wait(3_000)
  assert.deepEqual([evening.state().guests, seats()], [[], 0])
  guest.tell({ knock: profile })
  assert.equal(evening.state().knocks.length, 1)
})

test('the owner can see that the door is full, and a new link empties it', async () => {
  const { evening, lines } = await openHouse({ far: 0 })
  for (let n = 0; n < MAX_KNOCKS; n++) {
    assert.equal(evening.state().doorIsFull, false)
    evening.receive({ from: key(n), m: { knock: profile } })
  }
  assert.equal(evening.state().doorIsFull, true)
  assert.ok(evening.newLink().ok)
  assert.deepEqual([evening.state().doorIsFull, evening.state().knocks], [false, []])
  assert.equal(lines.at(-1), '{"newLink":true}')
})

test('somebody removed in this room is out in its next evening too, and does not hang at the door', async () => {
  const { evening, guests: [guest], wait } = await openHouse()
  evening.remove(evening.state().guests[0].id)
  evening.close()
  evening.open()
  guest.got.length = 0
  guest.tell({ knock: profile })
  evening.letIn(evening.state().knocks[0].id)
  assert.deepEqual(guest.got, [{ in: true }, { out: 'removed' }])
  assert.deepEqual(evening.state().guests, [])
  wait(3_000)
  assert.equal(guest.got.length, 2)
})

test('a name taken away stays away, also in the next room', async () => {
  const { guests: [guest], hub, begin, state } = await openHouse()
  assert.ok(guest.say({ type: 'set-name', name: null }).ok)
  hub.closeRoom('tv-end-game')
  begin()
  assert.equal(state().players.find(({ far }) => far).name, null)
})

test('what a live round tells one phone alone leaves only when the list says so, and only as whole numbers', async () => {
  const splash = MODULES.find(({ manifest }) => manifest.id === 'splash')
  const modules = MODULES.map(module => (module === splash ? { ...splash, rules: { ...splash.rules, note: () => [7, 8] } } : module))
  const notes = async () => {
    const house = await openHouse({ modules, howToMs: 0 })
    await house.play('splash')
    assert.ok(house.phones[0].bytes.includes('"n":[7,8]}'), 'a phone at home has it')
    return house.guests[0].got.filter(m => Object.hasOwn(m, 'note'))
  }
  assert.deepEqual(await notes(), [])
  GAMES.splash.note = true
  try {
    assert.deepEqual((await notes())[0].note.n, [7, 8])
    const state = { status: 'playing', game: { kind: 'splash', stage: 'playing' }, games: createGames({ modules }) }
    const said = numbers => `{"r":3,"n":${numbers}}`
    for (const numbers of ['null', '[1]', '[-1,20]']) assert.equal(noteFrom(state, said(numbers)), said(numbers))
    for (const numbers of ['"Zuzanka"', '["x"]', '{"a":1}', '[1,"x"]', '[1.5]', '[]', '', '[1],"more":[1]']) assert.equal(noteFrom(state, said(numbers)), null, numbers)
  } finally {
    delete GAMES.splash.note
  }
})

test('commands: as many a second as a phone at home, and more are only refused', async () => {
  const { guests: [guest], wait } = await openHouse()
  wait(1_000)
  const codes = Array.from({ length: 7 }, (_, n) => guest.say({ type: 'set-name', name: `Isa ${n}` }).code)
  assert.deepEqual(codes, [undefined, undefined, undefined, undefined, undefined, 'slow-down', 'slow-down'])
  wait(1_000)
  assert.ok(guest.say({ type: 'set-name', name: 'Isa' }).ok)
})

test('a new name is heard at home and by the others, and a wrong one is only refused', async () => {
  const { guests: [one, two], state } = await openHouse({ far: 2 })
  assert.deepEqual(one.say({ type: 'set-name', name: 'Aurelia' }), { n: 1, ok: true })
  assert.equal(state().players.at(-2).name, 'Aurelia')
  assert.ok(two.screen.players.some(({ name }) => name === 'Aurelia'))
  assert.deepEqual(one.say({ type: 'set-name', name: '<b>' }), { n: 2, ok: false, code: 'invalid-name' })
  assert.ok(!one.isOut)
})

test('waves: to the TV and to every guest, one a second from each, three at a time, and only one of the four', async () => {
  const { guests: [one, two], tv, wait, evening, phones } = await openHouse({ far: 2 })
  for (const what of WAVES) {
    one.tell({ wave: what })
    assert.deepEqual(two.got.at(-1), { wave: { id: one.id, what } })
    assert.ok(tv.bytes.endsWith(`event: wave\ndata: {"id":"${one.id}","what":"${what}"}\n\n`))
    const before = wavesOf(two)
    one.tell({ wave: what })
    assert.equal(wavesOf(two), before, 'too soon')
    wait(WAVE_ON_TV_MS)
  }
  const before = wavesOf(two)
  assert.ok(evening.wave(phones[0].id, 'heart').ok, 'somebody at home can wave back')
  assert.ok(evening.wave(phones[1].id, 'heart').ok)
  one.tell({ wave: 'wave' })
  two.tell({ wave: 'wave' })
  assert.equal(wavesOf(two), before + 3)
  wait(WAVE_GAP_MS)
  assert.equal(evening.wave(phones[0].id, 'heart').code, 'too-soon')
  assert.equal(evening.wave('p99', 'heart').code, 'not-now')
  assert.equal(evening.wave(phones[0].id, 'shout').code, 'not-now')
})

test('waves: never while thumbs are steering, and always in a game of turns', async () => {
  const live = MODULES.filter(({ manifest }) => manifest.kind === 'live').map(({ manifest }) => manifest.id)
  for (const { id, isLive } of [{ id: 'splash', isLive: true }, { id: 'fake', isLive: false }]) {
    assert.equal(live.includes(id), isLive)
    const house = await openHouse({ howToMs: 0 })
    const [guest] = house.guests
    let [tried, seen, steps] = [0, 0, 0]
    await house.play(id, {
      onStep() {
        const { status } = house.state()
        if (status !== 'playing' || ++steps % 20 !== 0) return
        const { frame, scene } = guest.got.at(-1)
        if (isLive && !frame && !scene) return
        const before = wavesOf(guest)
        guest.tell({ wave: 'star' })
        tried += 1
        seen += wavesOf(guest) - before
      },
    })
    assert.ok(tried > 3, id)
    assert.equal(seen, isLive ? 0 : tried, id)
  }
})

test('a line that drops: the seat stays, goes pale after 10 s, and the page gets everything again', async () => {
  const house = await openHouse()
  const [guest] = house.guests
  const { id } = guest
  const seat = () => house.state().players.find(player => player.id === id)
  guest.line(false)
  assert.equal(seat().connected, false)
  house.wait(10_000)
  assert.equal(seat().away, true)
  house.phones[0].say({ type: 'set-name', name: 'Other' })
  guest.got.length = 0
  guest.line(true)
  assert.equal(guest.got.length, 2)
  assert.equal(seat().away, false)
  assert.deepEqual(guest.got.map(m => Object.keys(m)[0]), ['screen', 'me'])
  guest.got.length = 0
  guest.line(true)
  assert.deepEqual(guest.got, [], 'they were there already')
  guest.line(false) // A new page takes over from the old one.
  guest.line(true)
  assert.deepEqual(guest.got.map(m => Object.keys(m)[0]).slice(-2), ['screen', 'me'])
  assert.equal(seat().connected, true)
})

test('a page that comes in the middle of a drawing or a live round gets the whole picture at once', async () => {
  for (const [id, kind] of [['draw', 'drawing'], ['splash', 'scene']]) {
    const house = await openHouse({ howToMs: 0 })
    const [guest] = house.guests
    let steps = 0
    let back = false
    await house.play(id, {
      onStep() {
        const drawn = house.hub.getRoom()?.view({ role: 'tv' }, house.now()).drawing?.lines.length > 0
        if (back || (id === 'draw' ? !drawn : ++steps < 400)) return
        back = true
        guest.line(false)
        guest.got.length = 0
        guest.line(true)
        if (id === 'draw') assert.ok(guest.got.find(m => m.drawing).drawing.lines.length > 0)
        else {
          house.wait(100)
          assert.ok(guest.got.findIndex(m => m.scene) < guest.got.findIndex(m => m.frame) || !guest.got.some(m => m.frame), kind)
          assert.ok(guest.got.some(m => m.scene))
        }
      },
    })
    assert.ok(back, id)
  }
})

test('a game that stood still goes on: a guest gets the whole picture again, which their page had put away', async () => {
  for (const [id, kind] of [['draw', 'drawing'], ['splash', 'scene']]) {
    const house = await openHouse({ howToMs: 0 })
    const [guest] = house.guests
    let steps = 0
    let done = false
    await house.play(id, {
      onStep() {
        const drawn = house.hub.getRoom()?.view({ role: 'tv' }, house.now()).drawing?.lines.length > 0
        if (done || (id === 'draw' ? !drawn : ++steps < 400)) return
        done = true
        guest.got.length = 0
        assert.ok(house.hub.dispatch({ type: 'operator-pause', game: id }).ok)
        house.wait(2_000)
        assert.deepEqual([guest.screen.status, guest.me.status], ['paused', 'paused'])
        assert.ok(!guest.got.some(m => m[kind] || m.frame), 'and nothing of it meanwhile')
        assert.ok(house.hub.dispatch({ type: 'operator-go-on', game: id }).ok)
        house.wait(100)
        assert.ok(guest.got.some(m => m[kind]), kind)
        for (const message of guest.got.filter(m => !m.did)) assert.ok(isHeard(message), JSON.stringify(message).slice(0, 300))
      },
    })
    assert.ok(done, id)
  }
})

test('after three hours it is over, whatever is on: everybody is out, their seats are free, and the games go on', async () => {
  const { evening, wait, state, guests, lines, phones } = await openHouse({ far: 2 })
  let left = EVENING_MS - 60_000
  while (left > 0) {
    wait(5 * 60_000 > left ? left : 5 * 60_000)
    left -= 5 * 60_000
    phones[0].say({ type: 'set-name', name: 'Still here' }) // So the room stays open.
  }
  assert.equal(evening.state().phase, 'open')
  wait(61_000)
  assert.equal(evening.state().phase, 'closed')
  assert.equal(evening.state().ended, 'time')
  assert.ok(guests.every(({ isOut }) => isOut))
  assert.equal(state().players.length, 3)
  assert.equal(Object.hasOwn(state(), 'far'), false)
  assert.equal(lines.at(-1), '{"closed":true}')
  const said = lines.length
  phones[0].say({ type: 'set-name', name: 'Quiet now' })
  assert.equal(lines.length, said)
})

test('the TV leaves the games and opens them again: guests wait and get a seat in the new room, which knows it is open', async () => {
  const { hub, begin, guests: [guest], state, evening, addPhone, phones } = await openHouse()
  hub.closeRoom('tv-end-game')
  assert.equal(guest.waits, 'over')
  phones.length = 0
  begin()
  assert.equal(state().far, true)
  assert.equal(state().players.length, 1)
  assert.equal(state().hostId, null)
  assert.equal(guest.screen.players.length, 1)
  assert.equal(evening.state().guests[0].playerId, state().players[0].id)
  assert.equal(addPhone().id, state().hostId)
})

test('a full room: the guest waits until there is a seat', async () => {
  const { addGuest, phones, wait, state } = await openHouse({ far: 0, home: 7 })
  addGuest()
  const late = addGuest()
  assert.equal(late.waits, 'full')
  assert.equal(late.me, null)
  phones[6].say({ type: 'leave' })
  wait(1_000)
  assert.equal(state().players.length, 8)
  assert.ok(late.me.you.id)
})

test('leaving is not for good: the same page can knock again', async () => {
  const { guests: [guest], evening, state } = await openHouse()
  guest.say({ type: 'leave' })
  assert.equal(state().players.length, 3)
  guest.tell({ knock: profile })
  assert.equal(evening.state().knocks.length, 1)
})

test('the owner sees which link it is, and for how long there has been none', async () => {
  const { evening, wait } = await openHouse({ far: 0 })
  const look = () => { const { link, linkNo, noLinkMs } = evening.state(); return [link?.at(-1) ?? null, linkNo, noLinkMs] }
  const say = end => assert.ok(evening.receive({ link: end && `https://messenger.example.test/#${String(end).repeat(32)}` }))
  wait(2_000)
  assert.deepEqual(look(), [null, 0, 2_000])
  say(1)
  assert.deepEqual(look(), ['1', 1, null])
  say(null)
  wait(3_000)
  say(null)
  wait(1_000)
  assert.deepEqual(look(), [null, 1, 4_000])
  say(1)
  assert.deepEqual(look(), ['1', 1, null], 'the same one again')
  evening.newLink()
  assert.deepEqual(look(), [null, 1, 0])
  say(2)
  assert.deepEqual(look(), ['2', 2, null])
  evening.close()
  assert.deepEqual([look(), evening.state().ended], [[null, 2, null], 'owner'])
})

test('it only opens with somebody at the socket, and once', async () => {
  const { hub } = await openHouse({ evening: false })
  let there = false
  const evening = createEvening({ hub, send() {}, isUp: () => there, autoTimer: false })
  assert.equal(evening.open().code, 'no-line')
  there = true
  assert.equal(evening.open({ names: 'yes' }).code, 'invalid')
  assert.deepEqual(evening.open(), { ok: true, waits: false })
  assert.equal(evening.open().code, 'already')
  evening.close()
})

test('when something here breaks, the evening is over and the game at home goes on', async () => {
  const { hub, state, wait, phones, now } = await openHouse({ evening: false })
  const problems = []
  const lines = []
  let broken = false
  const evening = createEvening({
    hub, now, autoTimer: false, onProblem: error => problems.push(error.message),
    send(line) {
      if (broken && line.includes('screen')) throw new Error('no more')
      lines.push(line)
    },
  })
  evening.open()
  evening.receive({ from: key(1), m: { knock: profile } })
  evening.letIn(evening.state().knocks[0].id)
  broken = true
  assert.ok(phones[0].say({ type: 'set-name', name: 'Still fine' }).ok)
  assert.deepEqual(problems, ['no more'])
  evening.look()
  assert.equal(evening.state().phase, 'closed')
  assert.equal(evening.state().ended, 'problem')
  assert.equal(lines.at(-1), '{"closed":true}')
  assert.equal(state().players.length, 3)
  wait(1_000)
  assert.equal(state().players[0].name, 'Still fine')
})
