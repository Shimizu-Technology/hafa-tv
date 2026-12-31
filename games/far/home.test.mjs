// What the TV and the phones at home get to see of guests from far away: the hello, where they are, and the waves.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FAR_NAMES, openHouse } from '../test-far.mjs'
import { stepOf } from './pauses.mjs'
import { GONE_MS, HELLO_AGAIN_MS, HELLO_LEAST_MS, HELLO_MS } from './rules.mjs'

// Everything of one kind in a stream, in order.
const all = (bytes, event) => [...bytes.matchAll(new RegExp(`event: ${event}\\ndata: (.*)\\n`, 'g'))].map(([, json]) => JSON.parse(json))
const guestsOn = ({ tv }) => all(tv.bytes, 'guests')
const now = house => guestsOn(house).at(-1)
// Whose name came up on the TV, in order, each time it did.
const hellos = house => guestsOn(house).map(({ hello }) => hello).filter((id, i, list) => id !== null && id !== list[i - 1])
const wavesOn = ({ tv }) => all(tv.bytes, 'wave').length
const view = house => house.hub.getRoom().view({ role: 'tv' }, house.now())
// What's right, written down here once more: in the lobby, the results and a how-to there's room for a wave, and in a game
// in these steps.
const WAVES_IN = {
  match: ['get-ready', 'reveal'],
  draw: ['ready', 'reveal'],
  likely: ['intro', 'tally', 'show'],
  charades: ['ready', 'acting', 'pick', 'turn-reveal'],
  splash: ['ready', 'fill', 'count'],
  fake: ['show', 'board'],
  imposter: ['look', 'clue', 'talk', 'count', 'reveal', 'result'],
}
const HELLO_IN = { match: ['reveal'], draw: ['reveal'], splash: ['count'], fake: ['board'], imposter: ['result'] }
const isIn = (list, house) => {
  const now = view(house)
  return now.status !== 'playing' || (now.stage === 'how-to' ? list === WAVES_IN : list[now.game].includes(stepOf(now)))
}
const comesAgain = (guest, house) => {
  guest.key = guest.key.replace(/^a/, 'c') // The page of somebody who was out has a new key.
  guest.tell({ knock: { name: FAR_NAMES[0], place: 'Mangotown', zone: 'Europe/Lisbon', avatar: null } })
  house.evening.letIn(house.evening.state().knocks.at(-1).id)
}

test('let in in the lobby: the TV says hello for a few seconds, once', async () => {
  const house = await openHouse({ home: 2 })
  const [guest] = house.guests
  assert.equal(now(house).hello, guest.id)
  house.wait(HELLO_MS - 1)
  assert.equal(now(house).hello, guest.id)
  house.wait(1)
  assert.equal(now(house).hello, null)
  house.wait(60_000)
  assert.deepEqual(hellos(house), [guest.id])
})

test('two at once are greeted one after the other', async () => {
  const house = await openHouse({ home: 2, far: 2 })
  const [one, two] = house.guests.map(({ id }) => id)
  assert.equal(now(house).hello, one)
  house.wait(HELLO_MS)
  assert.equal(now(house).hello, two)
  house.wait(HELLO_MS)
  assert.equal(now(house).hello, null)
  assert.deepEqual(hellos(house), [one, two])
})

for (const game of ['match', 'draw', 'splash', 'fake', 'imposter']) {
  test(`${game}: somebody who comes in the middle of a round is greeted in the next pause, long enough to be read`, async () => {
    const house = await openHouse({ home: 4, far: 0, seed: 3 })
    let guest = null
    let since = null
    let shown = 0
    await house.play(game, {
      onStep() {
        if (!guest && !isIn(WAVES_IN, house)) guest = house.addGuest()
        if (!guest) return
        const hello = now(house)?.hello ?? null
        if (hello !== null) assert.ok(isIn(HELLO_IN, house), 'never over a round')
        if (hello === null && since !== null) shown = house.now() - since
        since = hello === null ? null : since ?? house.now()
      },
    })
    if (since !== null) house.wait(HELLO_MS)
    else if (shown === 0) house.wait(3_000)
    assert.deepEqual(hellos(house), [guest.id])
    if (shown > 0) assert.ok(shown >= HELLO_LEAST_MS, `${shown} ms`)
  })
}

test('first everybody sees who it was: over a drawing\'s end the hello comes a little later', async () => {
  const house = await openHouse({ home: 4, far: 0, seed: 3 })
  let [stage, since, came] = [null, 0, null]
  await house.play('draw', {
    onStep() {
      const { stageNumber } = house.state()
      if (stageNumber !== stage) [stage, since] = [stageNumber, house.now()]
      if (house.guests.length === 0 && !isIn(WAVES_IN, house)) house.addGuest()
      if (came === null && now(house)?.hello) came = house.now() - since
    },
  })
  assert.ok(came >= 2_000, `after ${came} ms`)
})

test('too late in a pause to be read, it waits for the next one', async () => {
  const house = await openHouse({ home: 4, far: 0, seed: 3 })
  let late = null
  await house.play('match', {
    onStep() {
      const left = house.state().status === 'playing' ? house.hub.getRoom().nextDeadline() - house.now() : 0
      if (late === null && isIn(HELLO_IN, house) && left > 0 && left < HELLO_LEAST_MS) {
        late = house.state().stageNumber
        house.addGuest()
      }
      if (late === house.state().stageNumber) assert.equal(now(house)?.hello ?? null, null)
    },
  })
  assert.ok(late !== null)
  assert.equal(hellos(house).length, 1)
})

test('a phone at home that has just gone delays no hello', async () => {
  const house = await openHouse({ home: 3, far: 0 })
  house.hub.dispatch({ type: 'choose', game: 'match' })
  house.hub.dispatch({ type: 'operator-start', stage: house.state().stageNumber })
  while (view(house).stage !== 'question') house.wait(500)
  const answer = one => [0, 1, 2, 3].forEach(choice => one.say({ type: 'answer', stage: house.state().stageNumber, choice })) // Until they're through.
  answer(house.phones[2])
  house.phones[2].stream.destroy()
  house.addGuest()
  house.wait(8_500)
  for (const one of [house.phones[0], house.phones[1], house.guests[0]]) answer(one)
  while (view(house).stage === 'question') house.wait(100)
  const room = house.hub.getRoom()
  assert.ok(room.nextDeadline() - house.now() < HELLO_LEAST_MS && room.stepEndsAt() - house.now() > HELLO_LEAST_MS, 'their ten seconds run out in the middle of it')
  assert.equal(now(house).hello, house.guests[0].id)
})

test('one that was cut short comes again', async () => {
  const house = await openHouse({ home: 2 })
  const [guest] = house.guests
  house.wait(500)
  house.hub.dispatch({ type: 'choose', game: 'match' })
  house.hub.dispatch({ type: 'operator-start', stage: house.state().stageNumber })
  assert.equal(now(house).hello, null, 'the how-to is there to be read')
  await house.play('match', { start: false })
  assert.deepEqual(hellos(house), [guest.id, guest.id])
})

test('back after a short break, nobody is greeted again: after a line that dropped, a seat given back, and another knock', async () => {
  const house = await openHouse({ home: 2 })
  const [guest] = house.guests
  house.wait(HELLO_MS)
  guest.line(false)
  house.wait(20_000)
  guest.line(true)
  house.wait(5_000)
  assert.equal(hellos(house).length, 1)

  guest.say({ type: 'leave' })
  assert.deepEqual(now(house), { waves: false, hello: null, guests: [] })
  house.wait(HELLO_AGAIN_MS - 1_000)
  comesAgain(guest, house)
  house.wait(5_000)
  assert.equal(hellos(house).length, 1)

  guest.line(false)
  house.wait(GONE_MS + HELLO_AGAIN_MS + 2_000)
  assert.equal(guest.id, null)
  guest.line(true)
  comesAgain(guest, house)
  assert.equal(now(house).hello, guest.id, 'after a long one again')
})

test('only who was really greeted counts as greeted when they come back', async () => {
  // Out again before there was any pause.
  const house = await openHouse({ home: 3, far: 0, seed: 3 })
  await house.play('match', {
    onStep() {
      if (house.guests.length > 0 || isIn(WAVES_IN, house)) return
      house.addGuest()
      house.guests[0].say({ type: 'leave' })
    },
  })
  assert.deepEqual(hellos(house), [])
  house.wait(5_000)
  comesAgain(house.guests[0], house)
  house.wait(3_000)
  assert.equal(hellos(house).length, 1)

  // Out while it was there: once too soon to be read, and once not.
  for (const [ms, times] of [[HELLO_LEAST_MS - 500, 2], [HELLO_LEAST_MS, 1]]) for (const how of ['leave', 'remove']) {
    const other = await openHouse({ home: 2 })
    const [guest] = other.guests
    other.wait(ms)
    if (how === 'leave') guest.say({ type: 'leave' })
    else other.evening.remove(other.evening.state().guests[0].id)
    assert.equal(now(other).hello, null)
    other.wait(30_000)
    comesAgain(guest, other)
    other.wait(1_000)
    assert.equal(guestsOn(other).filter(({ hello }, i, list) => hello !== null && list[i - 1]?.hello !== hello).length, times, `${how} after ${ms} ms`)
  }
})

test('in a new room the TV hears of them again, and greets nobody it knows', async () => {
  const house = await openHouse({ home: 2 })
  house.wait(HELLO_MS)
  house.begin()
  house.openTv()
  const [guest] = house.guests
  assert.deepEqual(now(house).guests.map(({ id }) => id), [guest.id])
  assert.equal(hellos(house).length, 1)
})

test('a TV page that is opened anew gets what is there now', async () => {
  const house = await openHouse({ home: 2 })
  house.wait(HELLO_MS)
  const before = guestsOn(house).length
  house.openTv()
  assert.equal(guestsOn(house).length, before + 1)
  assert.equal(now(house).guests[0].place, 'Mangotown')
})

test('where they are and what time it is there: every minute, without another view', async () => {
  let time = new Date('2026-12-18T13:59:58Z')
  const house = await openHouse({ home: 2, far: 0, homeZone: 'Pacific/Guam', today: () => time })
  house.addGuest({ place: 'Seattle', zone: 'America/Los_Angeles' })
  house.wait(HELLO_MS)
  assert.deepEqual(now(house).guests, [{ id: house.guests[0].id, place: 'Seattle', time: '5:59 AM' }])
  const [views, news] = [all(house.tv.bytes, 'state').length, guestsOn(house).length]
  time = new Date('2026-12-18T14:00:00Z')
  house.wait(2_000)
  assert.equal(now(house).guests[0].time, 'Friday 6:00 AM', 'at home it is Saturday now')
  house.wait(20_000)
  assert.equal(all(house.tv.bytes, 'state').length, views)
  assert.equal(guestsOn(house).length, news + 1, 'nothing while the minute lasts')
})

test('who said no place shows none, and no time either', async () => {
  const house = await openHouse({ home: 2, far: 0 })
  house.addGuest({ place: null })
  assert.deepEqual(now(house).guests, [{ id: house.guests[0].id, place: null, time: null }])
})

test('a wave comes to the TV in a pause and in a game of turns, never over a question, a drawing or a live round', async () => {
  for (const game of Object.keys(WAVES_IN)) {
    const house = await openHouse({ home: 4, seed: 2 })
    const [guest] = house.guests
    const [phone] = house.phones
    const tried = { yes: 0, no: 0 }
    let last = -Infinity
    await house.play(game, {
      onStep() {
        if (house.now() - last < 3_500) return // So that it's never only too soon.
        last = house.now()
        const waves = isIn(WAVES_IN, house)
        assert.equal(now(house).waves, waves, 'the TV knows')
        const before = wavesOn(house)
        guest.tell({ wave: 'heart' })
        const back = house.hub.wave(phone.token, phone.connection, 'laugh')
        assert.deepEqual([wavesOn(house) - before, back.status], waves ? [2, 200] : [0, 409], `${game}: ${view(house).stage}`)
        tried[waves ? 'yes' : 'no']++
      },
    })
    assert.ok(tried.yes > 0 && (tried.no > 0 || game === 'charades'), `${game} ${JSON.stringify(tried)}`)
  }
})

test('when the last guest has gone, no phone can wave any more', async () => {
  const house = await openHouse({ home: 2 })
  const [phone] = house.phones
  const [guest] = house.guests
  assert.equal(house.hub.wave(phone.token, phone.connection, 'wave').ok, true)
  guest.say({ type: 'leave' })
  house.wait(5_000)
  assert.equal(house.hub.wave(phone.token, phone.connection, 'wave').code, 'not-now')
  assert.equal(house.evening.wave(phone.id, 'wave').code, 'not-now')
})

test('the phones at home hear when they can wave back, and nothing without a guest', async () => {
  const house = await openHouse({ home: 2, far: 0 })
  const [phone] = house.phones
  const news = () => all(phone.bytes, 'waves')
  const heard = () => news().map(({ on }) => on)
  const wave = () => house.hub.wave(phone.token, phone.connection, 'wave').code
  assert.deepEqual([heard(), wave()], [[], 'not-now'], 'open, and nobody is in')
  const guest = house.addGuest()
  assert.deepEqual([heard(), wave()], [[true], undefined])
  const [first] = news()
  assert.deepEqual({ ...first, evening: null }, { on: true, guest: guest.id, evening: null }, 'nothing else about them')
  assert.match(first.evening, /^[0-9a-f]{8}$/)
  assert.deepEqual(all(house.addPhone().bytes, 'waves'), [first], 'also one that comes later')
  assert.equal(house.hub.wave(phone.token, 'another', 'wave').status, 409)
  assert.equal(house.hub.wave('nobody', phone.connection, 'wave').ok, false)

  guest.line(false)
  house.wait(20_000)
  assert.deepEqual(news().slice(1), [{ on: false }], 'who is away sees no wave')
  const [onTv] = [wavesOn(house)]
  assert.equal(wave(), 'not-now', 'and without the button nobody can send one')
  assert.equal(wavesOn(house), onTv)
  guest.line(true)
  house.wait(1_000)
  assert.deepEqual(heard(), [true, false, true])
  assert.equal(news()[2].evening, first.evening)
  house.evening.close()
  assert.deepEqual(heard(), [true, false, true, false])
  assert.deepEqual(now(house), { waves: false, hello: null, guests: [] })
  assert.equal(wave(), 'not-now')
  house.evening.open()
  house.addGuest()
  assert.notEqual(news().at(-1).evening, first.evening, 'another word for another evening')
  house.evening.close()

  const bytes = [house.tv.bytes, phone.bytes]
  house.wait(5_000)
  for (const [i, text] of [house.tv.bytes, phone.bytes].entries()) assert.doesNotMatch(text.slice(bytes[i].length), /event: (guests|wave)/)
})
