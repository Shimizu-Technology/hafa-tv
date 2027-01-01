import assert from 'node:assert/strict'
import test from 'node:test'
import { firstTime, groups, isRoundOver, newTurns, placesOf, tookTurn, upNext, upNow, withOne, without } from './turns.mjs'

test('everybody in gets the same number of turns, whatever the number of people', () => {
  for (const sides of [1, 2]) {
    for (let n = 1; n <= 8; n++) {
      const ids = Array.from({ length: n }, (_, i) => `p${i + 1}`)
      let turns = newTurns(ids, sides)
      for (let time = 1; time <= 3; time++) {
        for (let i = 0; i < groups(turns); i++) {
          const next = upNext(turns)
          turns = tookTurn(turns)
          if (n > sides) assert.deepEqual(upNow(turns), next, 'what was shown as next comes next')
        }
        assert.ok(isRoundOver(turns))
        assert.deepEqual(new Set(Object.values(turns.had)), new Set([time]))
      }
    }
  }
})

test('with three side by side nobody is alone twice in a row, and the partner changes', () => {
  assert.deepEqual(firstTime(['a', 'b', 'c'], 2), [['a', 'b'], ['c']])
  let turns = newTurns(['a', 'b', 'c'], 2)
  turns = tookTurn(tookTurn(turns))
  assert.deepEqual(upNow(turns), ['b', 'c'])
  assert.deepEqual(upNow(tookTurn(turns)), ['a'])
})

test('two who fit side by side have nobody after them', () => {
  assert.deepEqual(upNext(newTurns(['a', 'b'], 2)), [])
  assert.deepEqual(upNext(newTurns(['a', 'b'], 1)), ['b'])
})

test('who leaves is skipped, and who comes plays last this time around', () => {
  let turns = tookTurn(newTurns(['a', 'b', 'c'], 1))
  assert.deepEqual(upNow(without(turns, 'b')), ['c'])
  turns = tookTurn(tookTurn(withOne(turns, 'd')))
  assert.deepEqual(upNow(turns), ['d'])
  assert.equal(without(without(newTurns(['a', 'b'], 2), 'a'), 'b'), null)
})

test('equal scores share a place', () => {
  assert.deepEqual(placesOf({ a: 3, b: 9, c: 3, d: 0 }), [
    { id: 'b', score: 9, place: 1 }, { id: 'a', score: 3, place: 2 }, { id: 'c', score: 3, place: 2 }, { id: 'd', score: 0, place: 4 },
  ])
})
