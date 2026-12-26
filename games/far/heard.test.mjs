// What a guest's page takes for a line from the house: everything the house ever says, and nothing broken.

import assert from 'node:assert/strict'
import test from 'node:test'
import { MODULES, openHouse } from '../test-far.mjs'
import { entryOf } from './list.mjs'
import { MOST_LETTERS, isHeard } from './page/heard.js'

const games = ['match', 'draw', ...MODULES.filter(({ manifest }) => entryOf({ id: manifest.id, needs: manifest.needs }) !== null).map(({ manifest }) => manifest.id)]
const own = message => !message.did // talk.js keeps that one.

for (const game of games) {
  test(`${game}: everything a guest hears is a line the page knows`, async () => {
    const house = await openHouse({ home: 3, far: 1, howToMs: 2_000 })
    await house.play(game)
    const [{ got }] = house.guests
    assert.ok(got.length > 20)
    for (const message of got.filter(own)) assert.ok(isHeard(message), JSON.stringify(message).slice(0, 600))
    assert.ok(Math.max(...got.map(message => JSON.stringify(message).length)) < MOST_LETTERS / 10)
  })
}

test('the other lines, too', async () => {
  const house = await openHouse({ home: 2, far: 1, names: true })
  const [guest] = house.guests
  house.wait(5_000)
  house.evening.wave(house.phones[0].id, 'star')
  house.hub.closeRoom('tv-end-game')
  house.wait(2_000)
  house.evening.close()
  const kinds = new Set(guest.got.flatMap(message => Object.keys(message)))
  for (const kind of ['in', 'wave', 'wait', 'out']) assert.ok(kinds.has(kind), kind)
  for (const message of guest.got) assert.ok(isHeard(message), JSON.stringify(message))
  for (const message of [{ out: 'elsewhere' }, { wait: 'busy' }, { note: { r: 1, n: null } }]) assert.ok(isHeard(message))
})

test('what is broken anywhere the page looks is no line', async () => {
  const house = await openHouse({ home: 2, far: 1, howToMs: 2_000 })
  await house.play('fake')
  const { got } = house.guests[0]
  const screen = got.findLast(m => m.screen?.status === 'playing').screen
  const me = got.findLast(m => m.me?.status === 'playing').me
  const results = got.findLast(m => m.screen?.status === 'results').screen
  const broken = [
    null, 5, true, 'hello', [], {}, { more: 1 }, { ready: true }, { in: true, out: true }, { in: 1 }, { me: 42 }, { me: {} }, { me: null }, { me: [] }, { screen: {} },
    { me: { ...me, you: undefined } }, { me: { ...me, you: { ...me.you, avatar: 5 } } }, { me: { ...me, status: 'odd' } }, { me: { ...me, stageNumber: '3' } },
    { me: { ...me, panel: 7 } }, { me: { ...me, panel: undefined } }, { me: { ...me, panel: {} } }, { me: { ...me, game: 'match' } },
    { screen: { ...screen, panel: undefined } }, { screen: { ...screen, panel: null } }, { screen: { ...screen, panel: {} } }, { me: { ...me, game: undefined } }, { me: { ...me, choices: [null] } }, { me: { ...me, role: 'drawer' } },
    { screen: { ...screen, players: undefined } }, { screen: { ...screen, players: [null] } }, { screen: { ...screen, timeLeftMs: 'soon' } },
    { screen: { ...screen, stage: 'how-to', pictures: undefined } }, { screen: { ...results, standings: undefined } },
    { scene: { r: 1, t: 1, f: [] } }, { frame: { r: 1, t: 1, f: 5 } }, { frame: 1 }, { note: 5 }, { drawing: {} }, { draw: { seq: 1, ops: 5 } }, { clear: 1 },
    { wave: 'heart' }, { wait: 5 }, { out: {} }, { toString: 1 }, { constructor: {} },
  ]
  assert.ok(isHeard({ me: { ...me, panel: null } }), 'somebody who came late')
  for (const message of broken) assert.equal(isHeard(message), false, JSON.stringify(message)?.slice(0, 200))
})
