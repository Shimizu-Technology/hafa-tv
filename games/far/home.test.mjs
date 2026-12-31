// What the TV and the phones at home get to see of guests from far away: the hello, where they are, and the waves.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FAR_NAMES, openHouse } from '../test-far.mjs'
import { pauseOf } from './pauses.mjs'
import { GONE_MS, HELLO_AGAIN_MS, HELLO_LEAST_MS, HELLO_MS } from './rules.mjs'

// Everything of one kind in a stream, in order.
const all = (bytes, event) => [...bytes.matchAll(new RegExp(`event: ${event}\\ndata: (.*)\\n`, 'g'))].map(([, json]) => JSON.parse(json))
const guestsOn = ({ tv }) => all(tv.bytes, 'guests')
const now = house => guestsOn(house).at(-1)
// Whose name came up on the TV, in order, each time it did.
const hellos = house => guestsOn(house).map(({ hello }) => hello).filter((id, i, list) => id !== null && id !== list[i - 1])
const wavesOn = ({ tv }) => all(tv.bytes, 'wave').length
const view = house => house.hub.getRoom().view({ role: 'tv' }, house.now())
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
        const pause = pauseOf(view(house))
        if (!guest && !pause.waves && house.state().status === 'playing') guest = house.addGuest()
        if (!guest) return
        const hello = now(house)?.hello ?? null
        if (hello !== null) assert.notEqual(pause.hello, null, 'never over a round')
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
      if (house.guests.length === 0 && !pauseOf(view(house)).waves) house.addGuest()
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
      const pause = pauseOf(view(house))
      const left = house.state().status === 'playing' ? house.hub.getRoom().nextDeadline() - house.now() : 0
      if (late === null && pause.hello !== null && left > 0 && left < HELLO_LEAST_MS) {
        late = house.state().stageNumber
        house.addGuest()
      }
      if (late === house.state().stageNumber) assert.equal(now(house)?.hello ?? null, null)
    },
  })
  assert.ok(late !== null)
  assert.equal(hellos(house).length, 1)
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
  for (const game of ['match', 'draw', 'likely', 'charades', 'splash']) {
    const house = await openHouse({ home: 4, seed: 2 })
    const [guest] = house.guests
    const [phone] = house.phones
    const tried = { yes: 0, no: 0 }
    let last = -Infinity
    await house.play(game, {
      onStep() {
        if (house.now() - last < 3_500) return // So that it's never only too soon.
        last = house.now()
        const { waves } = pauseOf(view(house))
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

test('the phones at home hear when they can wave back, and nothing without a guest', async () => {
  const house = await openHouse({ home: 2, far: 0 })
  const [phone] = house.phones
  const heard = () => all(phone.bytes, 'waves').map(({ on }) => on)
  const wave = () => house.hub.wave(phone.token, phone.connection, 'wave').code
  assert.deepEqual([heard(), wave()], [[], 'not-now'], 'open, and nobody is in')
  const guest = house.addGuest()
  assert.deepEqual([heard(), wave()], [[true], undefined])
  assert.deepEqual(all(house.addPhone().bytes, 'waves'), [{ on: true }], 'also one that comes later')
  assert.equal(house.hub.wave(phone.token, 'another', 'wave').status, 409)
  assert.equal(house.hub.wave('nobody', phone.connection, 'wave').ok, false)

  guest.line(false)
  house.wait(20_000)
  assert.deepEqual(heard(), [true, false], 'who is away sees no wave')
  guest.line(true)
  house.wait(1_000)
  assert.deepEqual(heard(), [true, false, true])
  house.evening.close()
  assert.deepEqual(heard(), [true, false, true, false])
  assert.deepEqual(now(house), { waves: false, hello: null, guests: [] })
  assert.equal(wave(), 'not-now')

  const bytes = [house.tv.bytes, phone.bytes]
  house.wait(5_000)
  for (const [i, text] of [house.tv.bytes, phone.bytes].entries()) assert.doesNotMatch(text.slice(bytes[i].length), /event: (guests|wave)/)
})
