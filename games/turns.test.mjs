import assert from 'node:assert/strict'
import test from 'node:test'
import { firstTime, groups, isRoundOver, lateTurns, newTurns, placesOf, tookTurn, upNext, upNow, withOne, withThumb, without } from './turns.mjs'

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

test('side by side too: who comes is behind everybody who waits, and who goes moves nobody else', () => {
  const ids = ['a', 'b', 'c', 'd']
  let turns = tookTurn(tookTurn(tookTurn(newTurns(ids, 2))))
  const waiting = upNow(turns)
  assert.deepEqual(waiting, ['d', 'a'])
  assert.deepEqual(upNow(withOne(turns, 'e')), waiting)
  assert.deepEqual(upNow(tookTurn(withOne(turns, 'e'))), ['e'])
  assert.deepEqual(upNow(without(turns, 'c')), waiting)
  turns = withOne(turns, 'e')
  for (let i = 0; i < 40; i++) turns = tookTurn(turns)
  assert.ok(Math.max(...Object.values(turns.had)) - Math.min(...Object.values(turns.had)) <= 1)
})

test('the first who says that they’re in, in the middle of a game: whoever was there is in it too, and the camera isn’t', () => {
  const seats = [{ id: 'a' }, { id: 'phone' }, { id: 'r', remote: true }, { id: 'new', person: true }]
  assert.deepEqual(lateTurns(seats, { id: 'new' }, 'phone', 1).order, ['a', 'new'])
})

test('a thumb: who asks for it goes first when it’s their turn to have one, and otherwise it’s whoever is next', () => {
  const seats = ['a', 'b', 'c'].map(id => ({ id, phone: id !== 'c', connected: true, away: false }))
  const at = (turns, ...more) => { const { up, thumb } = withThumb(turns, seats, ...more); return [...up, thumb] }
  const turns = newTurns(['a', 'b', 'c'], 2)
  assert.deepEqual(at(turns, 'b', true), ['b', 'b'])
  assert.deepEqual(at(turns, 'b'), ['a', 'a'], 'nobody asked')
  const after = tookTurn({ ...turns, sides: 1 }, ['b'])
  assert.deepEqual(at(after, 'b', true), ['a', 'a'], 'they have just had one')
  assert.deepEqual(at(tookTurn(after, ['a']), 'a'), ['c', 'a'], 'from hand to hand')
})

test('equal scores share a place', () => {
  assert.deepEqual(placesOf({ a: 3, b: 9, c: 3, d: 0 }), [
    { id: 'b', score: 9, place: 1 }, { id: 'a', score: 3, place: 2 }, { id: 'c', score: 3, place: 2 }, { id: 'd', score: 0, place: 4 },
  ])
})
