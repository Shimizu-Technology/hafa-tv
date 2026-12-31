// While the house is closed to people far away, nothing that leaves this server may change by a byte: the TV's stream,
// every phone's stream and the answers for the control page, in every game.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { buildControlState } from '../control-link.mjs'
import { createGames } from '../registry.mjs'
import { MODULES, PHOTOS, openHouse } from '../test-far.mjs'

// The one thing that's never the same twice: the made-up names of a family photo. The first one is 1, and so on.
function numbered(bytes) {
  const names = []
  return bytes.replace(/\b[0-9a-f]{32}\b/g, name => {
    if (!names.includes(name)) names.push(name)
    return names.indexOf(name) + 1
  })
}

async function everyByte(game, options) {
  const house = await openHouse({ home: Math.max(3, game.min), far: 0, photos: PHOTOS, seed: 5, ...options })
  const control = createHash('sha256')
  let seen = null
  await house.play(game.id, {
    onStep() {
      if (house.state() === seen) return
      seen = house.state()
      const { games, settings, packs } = seen
      control.update(JSON.stringify(buildControlState({ games, settings, packs, room: house.hub.getRoom(), photos: PHOTOS })))
    },
  })
  assert.equal(house.state().status, 'results')
  const answer = { tv: numbered(house.tv.bytes), phones: house.phones.map(({ bytes }) => bytes), control: control.digest('hex') }
  house.evening?.open()
  house.evening?.close()
  const again = createHash('sha256').update(JSON.stringify(buildControlState({ ...house.state(), room: house.hub.getRoom(), photos: PHOTOS }))).digest('hex')
  return { house, ...answer, again }
}

for (const game of createGames({ modules: MODULES }).values()) {
  test(`${game.id}: closed, every byte is the one from before`, async () => {
    const without = await everyByte(game, { evening: false })
    const closed = await everyByte(game, { open: false })
    assert.ok(without.tv.length > 1_000)
    assert.ok(closed.tv === without.tv, 'the TV')
    assert.deepEqual(closed.phones.map((bytes, i) => bytes === without.phones[i]), without.phones.map(() => true), 'the phones')
    assert.equal(closed.control, without.control, 'the control page')
    assert.equal(closed.again, without.again, 'also after it was open')
    assert.equal(closed.house.lines.filter(line => !/^\{"(open|closed)"/.test(line)).length, 0)
    for (const word of ['"far"', 'event: wave', 'event: guests']) assert.ok(![closed.tv, ...closed.phones].some(bytes => bytes.includes(word)), word)
  })
}
