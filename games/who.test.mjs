// Who plays is somebody of the house and not a phone: the real room with the real games, and a clock only the test moves.

import assert from 'node:assert/strict'
import test from 'node:test'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { createRoom } from './room.mjs'
import { mulberry32 } from './test-helpers.mjs'

const { modules } = await loadModules([MODULES_DIR])
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }
const CAMERA = { rev: 'abcdefgh', name: 'iPad', doing: 'ready' }
const person = (n, name, little = false) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little })
const PEOPLE = [person(0, 'Kai'), person(1, 'Lani'), person(2, 'Tano', true), person(3, 'Isa')]

function evening({ camera = CAMERA, ...given } = {}) {
  let now = 1_000
  const room = createRoom({ now, random: mulberry32(7), packs: [PACK], modules, people: PEOPLE, ...given })
  const does = command => room.dispatch(command, now)
  const must = command => {
    const result = does(command)
    assert.ok(result.ok, `${command.type}: ${result.code}`)
    return result
  }
  const state = () => room.getState()
  const t = {
    state, does, must,
    wait(ms) { now += ms; does({ type: 'tick' }) },
    tv: () => room.view({ role: 'tv' }, now),
    phone: tokenHash => room.view({ role: 'player', tokenHash }, now),
    comes: (...places) => places.forEach(place => must({ type: 'operator-in', person: place })),
    id: place => state().players.concat(state().noPhone).find(one => one.person === place)?.id,
    joins: (tokenHash, as) => must({ type: 'join', code: state().code, tokenHash, ...as }).reply,
    open: game => must({ type: 'operator-open', game }),
    start(game) {
      must({ type: 'choose', game, ahead: true })
      must({ type: 'operator-start', game, stage: state().stageNumber })
    },
    skip: () => must({ type: 'operator-skip', stage: state().stageNumber }),
    over: outcome => must({ type: 'world', stage: state().stageNumber, outcome }),
    toPlay() {
      if (state().game.state.camera === null) must({ type: 'house-act', stage: state().stageNumber, action: 'camera', fields: { on: 'yes' } })
      for (let i = 0; i < 5 && state().status === 'playing' && !['play', 'run'].includes(state().game.state.step); i++) t.skip()
    },
    // One whole round, and the rest after it.
    round(score, each) {
      t.toPlay()
      const { kind } = state().game
      t.over(kind === 'pier' ? { why: 'done', quiet: false, cleared: score, of: 12, hits: 0, kinds: [[3, 4], [3, 4], [3, 4]] }
        : { why: 'done', quiet: false, result: { score, each: each ?? [score, 0] } })
      if (state().status === 'playing') t.wait(11_000)
    },
  }
  if (camera) must({ type: 'house-camera', camera })
  return t
}
const names = (t, ids) => ids.map(id => t.tv().players.find(one => one.id === id).name)
const places = t => t.tv().standings.map(({ name, place, score, note }) => [name, place, score, note])

test('two people, no phone: a camera game side by side, and each has a score and a place', () => {
  const t = evening()
  t.comes('h0', 'h1')
  assert.deepEqual(t.tv().players.map(({ name, person, phone, connected }) => [name, person, phone, connected]), [['Kai', 'h0', false, true], ['Lani', 'h1', false, true]])
  t.open('bubbles')
  const { before } = t.tv()
  assert.deepEqual([before.camera, before.sides, before.turns.map(ids => names(t, ids))], [true, 2, [['Kai', 'Lani']]])
  t.start('bubbles')
  assert.equal(t.tv().before, undefined)
  t.toPlay()
  assert.deepEqual([t.tv().panel.people, names(t, t.tv().panel.up), t.tv().panel.slots], [2, ['Kai', 'Lani'], [0, 1]])
  t.round(9, [9, 14])
  t.must({ type: 'operator-stop', game: 'bubbles', stage: t.state().stageNumber })

  // Until the end: six rounds, as always.
  t.start('bubbles')
  for (let i = 0; i < 6; i++) t.round(5 + i, [5 + i, 14 - i])
  t.wait(20_000)
  if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
  assert.equal(t.state().status, 'results')
  assert.deepEqual(places(t), [['Lani', 1, 14, '14 bubbles'], ['Kai', 2, 10, '10 bubbles']])
  assert.deepEqual(names(t, t.tv().moment.ids), ['Lani'])
})

for (const [game, sides] of [['bubbles', 1], ['bubbles', 2], ['bat', 1], ['pier', 1]]) {
  test(`${game}, ${sides} at once: four people take turns, who's next is always there, and everybody has a result`, () => {
    const t = evening()
    t.comes('h0', 'h1', 'h2', 'h3')
    t.open(game)
    if (game === 'bubbles') t.must({ type: 'set-up', game, key: 'people', value: sides === 2 ? 'two' : 'one' })
    const shown = t.tv().before.turns
    assert.equal(shown.length, 4 / sides)
    t.start(game)
    const played = []
    let next = shown[0]
    for (let i = 0; i < shown.length; i++) {
      t.toPlay()
      const { up, next: after } = t.tv().panel
      assert.deepEqual(up, next, 'who was next')
      played.push(up)
      next = after
      assert.ok(next.length > 0 || i === shown.length - 1)
      t.round(3 + i, [3 + i, 8 + i])
      if (t.state().status === 'playing' && !t.tv().panel.last) assert.deepEqual(t.tv().panel.next, i + 1 < shown.length ? shown[i + 1] : t.tv().panel.next)
    }
    assert.deepEqual(played, shown, 'in the order the screen before it said')
    if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
    const standings = t.tv().standings
    assert.equal(standings.length, 4)
    assert.ok(standings.every(({ place, score }) => place >= 1 && score >= 3))
    assert.deepEqual(standings.map(({ place }) => place), [1, 2, 3, 4])

    // Whoever began doesn't begin again.
    t.open(game)
    assert.notDeepEqual(t.tv().before.turns[0], shown[0])
  })
}

for (const [game, sides, people] of [['bubbles', 2, 4], ['bubbles', 2, 3], ['bubbles', 1, 3], ['bubbles', 1, 2], ['pier', 1, 4], ['pier', 1, 2]]) {
  test(`${game}, ${people} people and ${sides} at once: “next” is right in every turn of the whole game, and nobody comes after the last`, () => {
    const t = evening()
    t.comes(...['h0', 'h1', 'h2', 'h3'].slice(0, people))
    t.open(game)
    if (game === 'bubbles') t.must({ type: 'set-up', game, key: 'people', value: sides === 2 ? 'two' : 'one' })
    t.start(game)
    const turns = []
    while (t.state().status === 'playing') {
      t.toPlay()
      if (t.state().status !== 'playing') break
      turns.push(t.tv().panel)
      t.round(5, [5, 4])
      if (t.state().status === 'playing') assert.deepEqual(t.tv().panel.next, turns.at(-1).next)
    }
    assert.ok(turns.length >= 4, String(turns.length))
    assert.deepEqual(turns.map(({ next }) => next), [...turns.slice(1).map(({ up }) => up), []])
    const had = Object.values(Object.groupBy(turns.flatMap(({ up }) => up), id => id)).map(list => list.length)
    assert.equal(new Set(had).size, 1, 'as many turns for everybody')
  })
}

test('the next ones come through finding their place, and the same two don’t', () => {
  const t = evening()
  t.comes('h0', 'h1')
  t.start('bubbles')
  t.round(4, [4, 5])
  t.skip()
  assert.equal(t.tv().panel.step, 'play')
  t.comes('h2')
  t.round(4, [4, 5])
  t.skip()
  assert.deepEqual([t.tv().panel.step, names(t, t.tv().panel.up)], ['meet', ['Tano']])
  assert.equal(t.tv().panel.people, 1)
})

test('somebody goes home in the middle, and the turns go on without them', () => {
  const t = evening()
  t.comes('h0', 'h1', 'h2')
  t.must({ type: 'set-up', game: 'bubbles', key: 'people', value: 'one' })
  t.start('bubbles')
  t.round(4)
  t.must({ type: 'operator-out', person: 'h1' })
  t.toPlay()
  assert.deepEqual(names(t, t.tv().panel.up), ['Tano'])
  t.must({ type: 'operator-out', person: 'h2' })
  t.must({ type: 'operator-out', person: 'h0' })
  assert.equal(t.state().status, 'playing', 'the house’s camera is still somebody')
})

test('side by side comes by itself with two, goes with one, and one tap changes it', () => {
  const t = evening()
  const sides = () => t.state().settings.options.bubbles.people
  assert.equal(sides(), 'one')
  t.comes('h0')
  assert.equal(sides(), 'one')
  t.open('bubbles')
  assert.equal(t.tv().before.sides, undefined, 'nothing to choose alone')
  t.comes('h1')
  assert.equal(sides(), 'two')
  t.must({ type: 'set-up', game: 'bubbles', key: 'people', value: 'one' })
  t.comes('h2')
  assert.equal(sides(), 'one', 'somebody chose that')
  t.must({ type: 'operator-out', person: 'h1' })
  t.must({ type: 'operator-out', person: 'h2' })
  t.comes('h3')
  assert.equal(sides(), 'two')
})

test('a phone that’s nobody’s chooses, starts, leaves, comes back and changes the game, and plays nothing', () => {
  const t = evening()
  assert.equal(t.joins('a', { remote: true }).isHost, true)
  const { you, setup } = t.phone('a')
  assert.deepEqual([you.remote, you.isHost, you.avatar, setup.crown.id], [true, true, null, you.id])
  assert.deepEqual(t.tv().players, [])
  for (const place of ['h0', 'h1']) t.must({ type: 'person-in', tokenHash: 'a', person: place })
  t.must({ type: 'open-game', tokenHash: 'a', game: 'splat', stage: t.state().stageNumber })
  assert.equal(t.phone('a').before.game, 'splat')
  t.must({ type: 'start-game', tokenHash: 'a', game: 'splat', stage: t.state().stageNumber })
  t.round(4, [4, 5])

  // Its screen locks, and nobody in front of the TV is any the less there.
  t.must({ type: 'disconnect', tokenHash: 'a' })
  t.wait(25_000)
  assert.deepEqual([t.state().status, t.tv().players.length, t.tv().paused], ['playing', 2, undefined])
  t.must({ type: 'connect', tokenHash: 'a' })
  assert.equal(t.phone('a').you.isHost, true)
  t.must({ type: 'play-game', tokenHash: 'a', game: 'bubbles', stage: t.state().stageNumber })
  assert.equal(t.state().game.kind, 'bubbles')
  t.must({ type: 'stop-game', tokenHash: 'a', game: 'bubbles', stage: t.state().stageNumber })
  t.must({ type: 'leave', tokenHash: 'a' })
  assert.deepEqual(t.tv().players.map(({ name }) => name), ['Kai', 'Lani'])
  assert.equal(t.phone('a').status, 'unjoined')
})

test('a phone that’s nobody’s can be the camera where the house has none', () => {
  const t = evening({ camera: null })
  t.joins('a', { remote: true })
  t.comes('h0', 'h1')
  t.start('bubbles')
  t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'camera', fields: { on: 'yes' } })
  assert.deepEqual(names(t, t.tv().panel.up), ['Kai', 'Lani'])
  assert.equal(t.phone('a').panel.body.role, 'camera')
})

test('a guest’s own phone under the TV is the camera, and isn’t waiting for a turn', () => {
  const t = evening({ camera: null })
  t.joins('a', { avatar: DEFAULT_AVATARS[9] })
  t.comes('h0', 'h1')
  t.start('bubbles')
  t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'camera', fields: { on: 'yes' } })
  t.toPlay()
  assert.deepEqual([names(t, t.tv().panel.up), t.tv().panel.next], [['Kai', 'Lani'], []])
})

test('a game on the phones: who has none is asked for one before it, gets one there, or sits out', () => {
  const t = evening()
  t.comes('h0', 'h1', 'h2')
  t.joins('a', { person: 'h0' })
  t.joins('b', { person: 'h1' })
  assert.deepEqual(t.tv().players.map(({ name, phone }) => [name, phone]), [['Kai', undefined], ['Lani', undefined], ['Tano', false]])
  t.open('bubbles')
  assert.equal(t.tv().before.noPhone, undefined, 'nobody needs one in front of the camera')
  t.open('canoe')
  assert.deepEqual(names(t, t.tv().before.noPhone), ['Tano'])

  // Sitting out is just starting.
  t.start('canoe')
  assert.deepEqual(t.tv().players.map(({ name }) => name), ['Kai', 'Lani'])
  t.must({ type: 'operator-stop', game: 'canoe', stage: t.state().stageNumber })
  assert.equal(t.tv().players.length, 3, 'and still in')

  const before = t.id('h2')
  assert.equal(t.joins('c', { person: 'h2' }).playerId, before, 'the same person, now with a phone')
  t.open('canoe')
  assert.deepEqual(t.tv().before.noPhone, [])
  assert.deepEqual([t.phone('c').you.name, t.phone('c').you.little], ['Tano', true])
})

test('a phone changes hands, and what somebody is called stays', () => {
  const t = evening()
  t.joins('a', { person: 'h0' })
  const kai = t.id('h0')
  assert.equal(t.does({ type: 'join', code: t.state().code, tokenHash: 'b', person: 'h0' }).code, 'person-taken')
  assert.equal(t.state().remotes.length, 0, 'and it isn’t in some other way')
  t.must({ type: 'be', tokenHash: 'a', person: null })
  assert.deepEqual([t.id('h0'), t.phone('a').you.remote, t.phone('a').you.isHost], [kai, true, true])
  t.must({ type: 'be', tokenHash: 'a', person: 'h1' })
  assert.deepEqual([t.phone('a').you.name, t.phone('a').you.isHost, t.state().remotes.length], ['Lani', true, 0])
  assert.equal(t.does({ type: 'set-name', tokenHash: 'a', name: 'X' }).ok, false)
  t.must({ type: 'be', tokenHash: 'a', person: 'guest' })
  assert.equal(t.phone('a').you.person, 'g0')
  assert.equal(t.phone('a').you.name, null)

  // The TV takes them out: their phone still chooses.
  t.must({ type: 'operator-out', person: 'g0' })
  assert.deepEqual([t.phone('a').you.remote, t.phone('a').you.isHost], [true, true])
})

test('the list of the house changes while they’re in', () => {
  const t = evening()
  t.comes('h0', 'h1')
  t.must({ type: 'people', people: [person(0, 'Kaimana'), ...PEOPLE.slice(2)] })
  assert.deepEqual(t.tv().players.map(({ name }) => name), ['Kaimana'])
})

test('full is eight, with and without phones, and nobody comes in twice', () => {
  const t = evening()
  t.comes('h0', 'h0')
  for (let i = 0; i < 7; i++) t.must({ type: 'operator-guest' })
  assert.equal(new Set(t.tv().players.map(({ avatar }) => avatar)).size, 8)
  assert.equal(new Set(t.tv().players.map(({ colorSlot }) => colorSlot)).size, 8)
  for (const command of [{ type: 'operator-in', person: 'h1' }, { type: 'operator-guest' }, { type: 'join', code: t.state().code, tokenHash: 'a', avatar: DEFAULT_AVATARS[11] }]) {
    assert.equal(t.does(command).code, 'room-full')
  }
  assert.equal(t.joins('b', { remote: true }).playerId, 'r1', 'a remote takes no place')
  assert.equal(t.does({ type: 'operator-in', person: 'h11' }).code, 'unknown-person')
  assert.equal(t.does({ type: 'operator-in', person: { a: 1 } }).ok, false)
})

test('only whoever chooses may say who’s in', () => {
  const t = evening()
  t.joins('a', { remote: true })
  t.joins('b', { person: 'h1' })
  for (const command of [{ type: 'person-in', person: 'h0' }, { type: 'person-out', person: 'h1' }, { type: 'guest-in' }, { type: 'open-game', game: 'bubbles', stage: 1 }]) {
    assert.equal(t.does({ ...command, tokenHash: 'b' }).code, 'not-host')
  }
})

test('who’s in tonight is in the next room, and with nobody in yet side by side is off again', () => {
  const t = evening({ tonight: ['h1', 'g0', 'h9'], lastPlayed: ['h1'] })
  assert.deepEqual(t.tv().players.map(({ person: place }) => place), ['h1', 'g0'])
  assert.deepEqual(t.tv().people.filter(({ last }) => last).map(({ person: place }) => place), ['h1'])
  const next = evening({ settings: t.state().settings })
  assert.equal(next.state().settings.options.bubbles.people, 'one')
})

test('the screen before a game is its how-to, and no other game’s', () => {
  const t = evening({ howToMs: 15_000 })
  t.joins('a', { person: 'h0' })
  t.joins('b', { person: 'h1' })
  const plays = game => t.must({ type: 'operator-play', game, stage: t.state().stageNumber })
  t.open('canoe')
  plays('canoe')
  assert.notEqual(t.state().game.stage, 'how-to', 'they have just read it')
  t.must({ type: 'operator-stop', game: 'canoe', stage: t.state().stageNumber })
  t.open('bubbles')
  plays('match')
  assert.equal(t.state().game.stage, 'how-to', 'nobody has read that one')
})

test('a house that wrote nobody down sees nothing new', () => {
  const t = evening({ people: [] })
  t.joins('a', { avatar: DEFAULT_AVATARS[3] })
  t.start('bubbles')
  const view = JSON.stringify([t.tv(), t.phone('a')])
  for (const name of ['people":[', 'before', 'noPhone', '"up"', '"next"', 'remote', 'person']) assert.ok(!view.includes(name), name)
  t.round(5)
  t.wait(1)
  t.must({ type: 'leave', tokenHash: 'a' })
})
