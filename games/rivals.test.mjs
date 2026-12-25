import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_NOTE_LETTERS } from './module-game.mjs'
import { loadModules } from './modules.mjs'
import { REACT_STEPS, RIVALS_ROW, RIVAL_NAMES, aloneEnding, byStrength, computerPlayers, endAgainst, endWords, firstAgainst, firstStrength, nextAgainst, nextStrength, roundsAgainst, seeLate } from './rivals.mjs'

test('somebody alone gets three, and they go when a second person plays', () => {
  assert.equal(computerPlayers({ people: 1, rivals: 'alone', free: 7 }), 3)
  assert.equal(computerPlayers({ people: 1, free: 7 }), 3, 'without the setting it is When alone')
  for (let people = 2; people <= 8; people++) assert.equal(computerPlayers({ people, rivals: 'alone', free: 8 - people }), 0)
  assert.equal(computerPlayers({ people: 0, rivals: 'alone', free: 7 }), 3, 'their phone is locked for a moment')
})

test('with Always they fill up to four in all, and never more', () => {
  const inAll = Array.from({ length: 8 }, (_, i) => i + 1 + computerPlayers({ people: i + 1, rivals: 'friends', free: 7 - i }))
  assert.deepEqual(inAll, [4, 4, 4, 4, 5, 6, 7, 8])
})

test('a game has its own numbers, and nobody takes a colour that somebody has', () => {
  assert.equal(computerPlayers({ people: 1, free: 7, alone: 5 }), 5)
  assert.equal(computerPlayers({ people: 2, rivals: 'friends', free: 6, room: 6 }), 4)
  assert.equal(computerPlayers({ people: 1, free: 1 }), 1)
  assert.equal(computerPlayers({ people: 2, rivals: 'friends', free: 0 }), 0)
})

test('strength follows whoever plays, from 0 to 1', () => {
  assert.equal(firstStrength(), 0.35)
  assert.equal(nextStrength(0.35, true), 0.47)
  assert.equal(nextStrength(0.35, false), 0.23)
  assert.equal(nextStrength(0.35, null), 0.35)
  assert.equal(nextStrength(0.95, true), 1)
  assert.equal(nextStrength(0.05, false), 0)
  let strength = firstStrength()
  for (const won of [true, true, false, false]) strength = nextStrength(strength, won)
  assert.equal(strength, 0.35, 'no crumbs left over')
})

test('for a little player it starts low and never goes over 0.5', () => {
  let strength = firstStrength(true)
  assert.equal(strength, 0.15)
  for (let i = 0; i < 20; i++) strength = nextStrength(strength, true, true)
  assert.equal(strength, 0.5)
  assert.equal(nextStrength(0.9, null, true), 0.5, 'also when a little player takes over in the middle')
})

test('byStrength goes from the weak number to the strong one', () => {
  assert.deepEqual([0, 0.5, 1].map(strength => byStrength(strength, 60, 10)), [60, 35, 10])
})

test('a computer player sees the picture a quarter of a second late', () => {
  const seen = []
  const views = Array.from({ length: 30 }, (_, step) => seeLate(seen, step))
  assert.deepEqual(views.slice(0, REACT_STEPS + 1), Array(REACT_STEPS + 1).fill(0), 'until then the first picture')
  assert.equal(views[29], 29 - REACT_STEPS)
  assert.equal(seen.length, REACT_STEPS + 1)
})

test('the words at the end fit a screen', () => {
  assert.equal(endWords(3, 2), 'You beat the computer 3 to 2.')
  assert.equal(endWords(1, 4), 'The computer won 4 to 1.')
  assert.equal(endWords(2, 2), 'You and the computer won 2 each.')
  assert.equal(endWords(0, 0), 'Nobody won a round.')
  for (const words of [endWords(10, 9), endWords(9, 10), endWords(10, 10)]) assert.ok(words.length <= MAX_NOTE_LETTERS)
})

test('whoever plays alone only gets the first place when they beat the computer', () => {
  assert.deepEqual(endAgainst('p1', 3, 2), { moment: { text: 'You beat the computer 3 to 2.', ids: ['p1'] }, standings: [{ id: 'p1', place: 1 }] })
  for (const [won, lost] of [[2, 3], [2, 2], [0, 0]]) assert.equal(endAgainst('p1', won, lost).standings[0].place, null)
})

test('the score against the computer: the best of each side, and who played all of it alone', () => {
  const me = (score, id = 'p1') => ({ id, score, little: false })
  const rivals = (...scores) => scores.map(score => ({ id: null, score, little: false }))
  let against = firstAgainst()
  assert.equal(roundsAgainst(against), null)
  against = nextAgainst(against, [me(5), ...rivals(4, 1)])
  against = nextAgainst(against, [me(5), ...rivals(9, 1)])
  against = nextAgainst(against, [me(5), ...rivals(5, 1)])
  assert.deepEqual(against, { strength: 0.35, alone: 'p1', won: 1, lost: 1 })
  assert.deepEqual(roundsAgainst(against), [1, 1])
  assert.equal(aloneEnding(against, [{ id: 'p1' }, { id: 'p2' }]).moment.text, 'You and the computer won 1 each.')
  assert.equal(aloneEnding(against, [{ id: 'p2' }]), null, 'they left')
  for (const players of [[me(3), me(2, 'p2')], [me(3, 'p2'), ...rivals(1)], [me(3), me(2, 'p2'), ...rivals(1)]]) {
    const after = nextAgainst(against, players)
    assert.deepEqual([after.alone, roundsAgainst(after), aloneEnding(after, [{ id: 'p1' }])], [false, null, null])
    assert.equal(nextAgainst(after, [me(3), ...rivals(1)]).alone, false, 'and that stays')
  }
  assert.equal(nextAgainst(against, rivals(1)), against, 'nobody was there')
  assert.equal(nextAgainst(firstAgainst(true), [{ ...me(3), little: true }, ...rivals(1)]).strength, 0.27)
})

test('there is a name for each of the seven', () => {
  assert.equal(new Set(RIVAL_NAMES).size, 7)
})

test('every game with computer players has the same settings row', async () => {
  const { modules, rejected } = await loadModules()
  assert.deepEqual(rejected, [])
  for (const { manifest } of modules) {
    const found = manifest.options.find(({ key }) => key === RIVALS_ROW.key)
    if (!found) continue
    const { when, ...row } = found // Coconut Catch only has it for "For yourself".
    assert.deepEqual(row, { ...RIVALS_ROW }, manifest.id)
  }
})
