import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MODULES, PHOTOS, openHouse } from '../test-far.mjs'
import { createGames } from '../registry.mjs'
import { entryOf } from './list.mjs'
import { PAUSES, pauseOf, stepOf } from './pauses.mjs'

// Where everybody reads, answers, guesses or steers: nothing may come over these. A new step of a game is either in here
// or in pauses.mjs.
const BUSY = {
  match: ['question'],
  draw: ['draw-watch', 'draw-guess'],
  fake: ['write', 'choose'],
  imposter: ['vote', 'guess'],
  charades: [],
  likely: ['prompt', 'vote'],
  splash: ['play'],
  coconut: ['play'],
}
// These only come when somebody leaves in the middle.
const RARE = { imposter: ['dropped', 'wait'] }

const games = [...createGames({ modules: MODULES }).values()].filter(({ id }) => entryOf({ id, needs: MODULES.find(({ manifest }) => manifest.id === id)?.manifest.needs }) !== null)

test('every game guests may play is in the list, and no other', () => {
  assert.deepEqual(Object.keys(PAUSES).sort(), games.map(({ id }) => id).sort())
})

test('no other game has any of it, also not while its how-to is there to be read and the guest is away', async () => {
  const others = [...createGames({ modules: MODULES }).values()].filter(({ id }) => !games.some(game => game.id === id))
  assert.ok(others.length > 5)
  const howTos = []
  let started = 0
  for (const { id } of others) {
    const house = await openHouse({ home: 2, far: 1, photos: PHOTOS })
    const [phone] = house.phones
    house.guests[0].line(false)
    house.wait(20_000)
    if (house.hub.dispatch({ type: 'choose', game: id }).ok) { // Not one with family photos while the house is open.
      assert.ok(house.hub.dispatch({ type: 'operator-start', stage: house.state().stageNumber }).ok)
      const view = house.hub.getRoom().view({ role: 'tv' }, house.now())
      assert.deepEqual([view.status, view.game], ['playing', id])
      started += 1
      if (view.stage === 'how-to') howTos.push(id)
      assert.equal(house.evening.wave(phone.id, 'heart').code, 'not-now', id)
      assert.equal([...house.tv.bytes.matchAll(/event: guests\ndata: (.*)\n/g)].at(-1)[1].includes('"waves":false'), true, id)
    }
    for (const stage of ['how-to', 'reveal', 'ready', 'count']) assert.deepEqual(pauseOf({ status: 'playing', stage, game: id }), { waves: false, hello: null }, `${id}: ${stage}`)
    house.evening.close()
  }
  assert.ok(howTos.length > 0 && started >= others.length - 4, `${started} of ${others.length}, with a how-to: ${howTos}`)
})

for (const { id } of games) {
  test(`${id}: every step is looked at, and nothing comes over a question or a live round`, async () => {
    const seen = new Set()
    for (const [seed, home] of [[1, 3], [2, 4]]) {
      const house = await openHouse({ home, far: 1, seed })
      await house.play(id, {
        onStep() {
          const view = house.hub.getRoom().view({ role: 'tv' }, house.now())
          const pause = pauseOf(view)
          if (house.hub.getRoom().getState().status !== 'playing') return assert.ok(pause.waves && pause.hello !== null)
          if (view.stage === 'how-to') return assert.deepEqual(pause, { waves: true, hello: null })
          const step = stepOf(view)
          seen.add(step)
          assert.ok(BUSY[id].includes(step) !== Object.hasOwn(PAUSES[id], step), `"${step}" is in one of the two lists`)
          if (BUSY[id].includes(step)) assert.deepEqual(pause, { waves: false, hello: null })
          return undefined
        },
      })
    }
    const rare = RARE[id] ?? []
    assert.deepEqual([...seen].sort(), [...BUSY[id], ...Object.keys(PAUSES[id])].filter(step => !rare.includes(step)).sort())
    const rules = rare.length > 0 ? readFileSync(new URL(`../modules/${id}/rules.mjs`, import.meta.url), 'utf8') : ''
    for (const step of rare) assert.ok(rules.includes(`'${step}'`), step)
  })
}
