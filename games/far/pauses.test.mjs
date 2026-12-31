import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MODULES, openHouse } from '../test-far.mjs'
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
