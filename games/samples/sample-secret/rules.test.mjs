// What every game's test should have: a whole game, its secrets, leavers, and many seeded games.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { startTable } from '../../table.mjs'

const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

const secretOf = t => t.state().words[t.state().round - 1]
const everyoneWrites = t => t.players().forEach((id, i) => t.act(id, 'write', { text: `clue ${i}` }))

test('a round: a secret word, clues, votes, points, and a winner at the end', async () => {
  const t = await table({ options: { rounds: 'one' } })
  const { knower } = t.state()
  const word = secretOf(t)
  for (const id of t.players()) assert.equal(t.phone(id).secret, id === knower ? word : undefined)
  everyoneWrites(t)
  const truth = t.state().entries.findIndex(entry => entry.by === knower)
  for (const id of t.players()) {
    if (id === knower) t.act(id, 'vote', { entry: truth === 0 ? 1 : 0 })
    else t.act(id, 'vote', { entry: truth })
  }
  assert.equal(t.tv().word, word)
  assert.deepEqual(t.scores(), Object.fromEntries(t.players().map(id => [id, 2])))
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
})

test('no word comes twice in an evening until all of them have been used', async () => {
  const t = await table()
  const words = JSON.parse(readFileSync(new URL('data/words.json', import.meta.url)))
  const seen = []
  const play = () => {
    seen.push(...t.state().words)
    while (t.view().stage === 'playing') t.waitForDeadline()
    t.again()
  }
  for (let left = words.length; left > 0; left -= 2) play()
  assert.equal(new Set(seen).size, words.length)
  // Then the list starts again, with the words that were longest ago.
  assert.deepEqual(t.state().words, seen.slice(0, 2))
})

test('neither the word nor who wrote what is in any view before the round is shown', async () => {
  const t = await table()
  const { knower } = t.state()
  const word = secretOf(t)
  const check = () => {
    assert.equal(JSON.stringify(t.tv()).includes(word), false)
    assert.equal(JSON.stringify(t.tv()).includes('"by"'), false)
    for (const id of t.players().filter(other => other !== knower)) {
      assert.equal(JSON.stringify(t.phone(id)).includes(word), false)
      assert.equal(JSON.stringify(t.phone(id)).includes('"by"'), false)
    }
  }
  check()
  everyoneWrites(t)
  check()
  t.act(t.players()[0], 'vote', { entry: t.phone(t.players()[0]).mine === 0 ? 1 : 0 })
  check()
})

test('one clue and one vote each, never for your own or a hidden one', async () => {
  const t = await table()
  const [crown, other] = t.players()
  t.act(crown, 'write', { text: 'wet' })
  assert.equal(t.act(crown, 'write', { text: 'dry' }).code, 'already')
  assert.equal(t.act(crown, 'vote', { entry: 0 }).code, 'not-now')
  for (const id of t.players().slice(1)) t.act(id, 'write', { text: 'big' })
  assert.equal(t.act(other, 'vote', { entry: t.phone(other).mine }).code, 'bad-choice')
  assert.equal(t.act(other, 'vote', { entry: 7 }).code, 'bad-choice')
  assert.equal(t.act(other, 'hide', { entry: 0 }).code, 'not-you')
  const hidden = t.phone(crown).mine
  assert.ok(t.act(crown, 'hide', { entry: hidden }).ok)
  assert.equal(t.act(other, 'vote', { entry: hidden }).code, 'bad-choice')
  for (const view of [t.tv(), ...t.players().map(t.phone)]) assert.equal(view.entries[hidden].text, null)
})

test('whoever leaves is not waited for, and a little player gives everyone longer', async () => {
  const t = await table()
  const last = t.players().at(-1)
  for (const id of t.players().slice(0, -1)) t.act(id, 'write', { text: 'x' })
  assert.equal(t.tv().step, 'write')
  t.leave(last)
  assert.equal(t.tv().step, 'vote')
  assert.equal((await table({ little: ['p2'] })).view().timeLeftMs - (await table()).view().timeLeftMs, 15_000)
})

test('40 games for each number of players always end, whatever anyone taps', async () => {
  for (let players = 3; players <= 8; players++) {
    for (let seed = 1; seed <= 40; seed++) {
      const t = await table({ players, seed, options: { rounds: seed % 2 ? 'one' : 'two' } })
      t.playRandomly(({ pick, chance, id }) => {
        if (chance(0.1)) return ['hide', { entry: pick(8) }]
        return t.tv().step === 'write' ? ['write', { text: `clue ${pick(99)}` }] : ['vote', { entry: pick(players) }]
      })
      assert.equal(t.view().stage, 'results')
    }
  }
})
