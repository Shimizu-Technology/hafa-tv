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

const EIGHT = [...PEOPLE, person(4, 'Malia'), person(5, 'Sina'), person(6, 'Nalu'), person(7, 'Keoni')]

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
      const { camera, step } = state().game.state
      if (camera === null && !['play', 'run'].includes(step)) must({ type: 'house-act', stage: state().stageNumber, action: 'camera', fields: { on: 'yes' } })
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
  assert.deepEqual([t.state().status, t.phone('a').before.game], ['lobby', 'bubbles'], 'first who plays')
  t.must({ type: 'start-game', tokenHash: 'a', game: 'bubbles', stage: t.state().stageNumber })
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

test('another game in the middle of one: that one stops, and the screen before the new one is there, from every screen', () => {
  for (const who of [{ type: 'operator-play' }, { type: 'play-game', tokenHash: 'a' }]) {
    const t = evening()
    t.joins('a', { remote: true })
    t.comes('h0', 'h1')
    t.start('bubbles')
    t.toPlay()
    const seen = t.state().stageNumber
    t.must({ ...who, game: 'crab', stage: seen })
    const { status, before } = t.tv()
    assert.deepEqual([status, before.game, before.turns.map(ids => names(t, ids))], ['lobby', 'crab', [['Kai', 'Lani']]])
    assert.equal(t.does({ ...who, game: 'splat', stage: seen }).code, 'stage-changed', 'the same tap again, or somebody else’s')
    assert.equal(t.tv().before.game, 'crab')
    t.must({ ...who, game: 'crab', stage: t.state().stageNumber })
    assert.equal(t.state().game.kind, 'crab')
    // One on the phones, and nobody has one: it asks for them.
    t.must({ ...who, game: 'canoe', stage: t.state().stageNumber })
    assert.deepEqual([t.tv().status, names(t, t.tv().before.noPhone)], ['lobby', ['Kai', 'Lani']])
  }
})

for (const [game, step] of [['pier', 'run'], ['crab', 'play']]) {
  test(`${game} with a thumb: everybody has as many turns, on their own phone where they have one, and it ends`, () => {
    for (const own of [true, false]) {
      const t = evening({ camera: null })
      t.joins('a', { person: 'h0' })
      if (own) t.joins('b', { person: 'h1' })
      else t.comes('h1')
      t.must({ type: 'set-up', game, key: game === 'pier' ? 'speed' : 'people', value: game === 'pier' ? 'normal' : 'two' })
      t.start(game)
      t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'thumb', fields: {} })
      const ran = []
      while (t.state().status === 'playing' && ran.length < 12) {
        assert.equal(t.state().game.state.step, step)
        const { panel } = t.tv()
        const [who] = names(t, panel.up)
        ran.push(who)
        const [, now, of] = panel.pill.match(/(\d+) of (\d+)$/).map(Number)
        assert.ok(now <= of, panel.pill)
        const roles = ['a', ...(own ? ['b'] : [])].filter(phone => { const { role, body } = t.phone(phone).panel; return (role ?? body?.role) === 'thumb' })
        assert.deepEqual(roles, [own && who === 'Lani' ? 'b' : 'a'], 'the one who plays has it, and else it goes from hand to hand')
        t.round(3)
        if (t.state().status !== 'playing') break
        if (t.tv().panel.last) { t.over({ why: 'enough', quiet: false }); break }
        t.must({ type: 'act', tokenHash: roles[0], stage: t.state().stageNumber, action: 'again', fields: {} })
      }
      assert.deepEqual(ran, ['Kai', 'Lani', 'Kai', 'Lani', 'Kai', 'Lani'])
      assert.equal(t.state().status, 'results')
    }
  })
}

for (const [game, counted] of [['pier', 'Best run: 8!'], ['crab', 'Best: 8 ']]) {
  test(`${game}: somebody of the house comes in while a phone without a name plays, and that round still counts`, () => {
    for (const isMeanwhile of [true, false]) {
      const t = evening({ camera: null })
      const { playerId } = t.joins('a', { avatar: DEFAULT_AVATARS[9] })
      t.start(game)
      if (['play', 'run'].every(step => step !== t.state().game.state.step)) t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'thumb', fields: {} })
      if (isMeanwhile) t.comes('h0')
      t.round(8)
      if (!isMeanwhile) t.comes('h0')
      t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'again', fields: {} })
      t.round(3)
      t.must({ type: 'act', tokenHash: 'a', stage: t.state().stageNumber, action: 'again', fields: {} })
      t.round(2)
      t.over({ why: 'enough', quiet: false })
      const { standings, moment } = t.tv()
      assert.equal(standings.find(({ id }) => id === playerId).score, 8)
      assert.ok(moment.title.startsWith(counted), moment.title)
      assert.deepEqual(moment.ids, [playerId])
      assert.ok(standings.find(({ id }) => id === t.id('h0')).score >= 2, 'and they had a turn')
    }
  })

  test(`${game}: everybody goes out in the seventh round, and it's never the seventh of six`, () => {
    const t = evening({ people: EIGHT })
    t.comes(...EIGHT.map(one => one.person))
    if (game === 'crab') t.must({ type: 'set-up', game, key: 'people', value: 'one' })
    t.start(game)
    for (let i = 0; i < 6; i++) t.round(4)
    t.toPlay()
    const number = () => t.tv().panel.pill.match(/(\d+) of (\d+)$/).slice(1).map(Number)
    assert.deepEqual(number(), [7, 8])
    for (const { person } of EIGHT) {
      t.must({ type: 'operator-out', person })
      assert.ok(number()[0] <= number()[1], t.tv().panel.pill)
    }
    t.round(4)
    assert.equal(t.state().status === 'results' || t.tv().panel.last, true)
  })
}

test('Back while the TV’s own start was on its way: that game ends, and nobody has lost their place', () => {
  const t = evening()
  t.comes('h0', 'h1', 'h2')
  t.open('crab')
  const { turns } = t.tv().before
  t.start('crab')
  const started = t.state().gameSince
  t.must({ type: 'operator-back', started: started - 1 })
  assert.equal(t.state().status, 'playing', 'an older one stops nothing')
  t.must({ type: 'operator-back' })
  assert.equal(t.state().status, 'playing')
  t.must({ type: 'operator-back', started })
  assert.deepEqual([t.state().status, t.state().before, t.tv().before.game, t.tv().before.turns], ['lobby', true, 'crab', turns])
})

test('Back after a start, when two went out in between: whoever was to begin still does', () => {
  const t = evening({ people: EIGHT })
  t.comes(...EIGHT.map(one => one.person))
  t.open('bowling') // Six of eight have a lane, and with six everybody has one: the next one begins elsewhere then.
  const { turns } = t.tv().before
  t.start('bowling')
  const started = t.state().gameSince
  for (const person of ['h6', 'h7']) t.must({ type: 'operator-out', person })
  t.must({ type: 'operator-back', started })
  assert.deepEqual([names(t, t.tv().before.turns.flat()), t.state().beganWith], [EIGHT.slice(0, 6).map(one => one.name), 0])
  assert.equal(turns.flat().length, 6)
})

test('eight are in without a phone: one that comes may be somebody’s, and isn’t told that it’s full', () => {
  const t = evening({ people: EIGHT })
  t.comes(...EIGHT.map(one => one.person))
  assert.equal(t.phone('new').full, false)
  assert.equal(t.must({ type: 'room-info', code: t.state().code }).reply.noPhone.length, 8)
  t.joins('new', { person: 'h3' })
  t.open('canoe')
  assert.equal(t.tv().setup.games.find(({ id }) => id === 'canoe').ok, true)
  EIGHT.filter(one => one.person !== 'h3').forEach((one, i) => t.joins(`p${i}`, { person: one.person }))
  assert.equal(t.phone('another').full, true, 'everybody has one now')
})

test('eight for bowling: six have a lane, the screen before it says who watches, and they’re the first next time', () => {
  const t = evening({ people: EIGHT })
  t.comes(...EIGHT.map(one => one.person))
  t.open('bowling')
  const { before } = t.tv()
  const lanes = before.turns.flat()
  assert.deepEqual([before.most, lanes.length, names(t, before.watch)], [6, 6, ['Nalu', 'Keoni']])
  t.start('bowling')
  t.toPlay()
  assert.deepEqual(t.tv().panel.roster, lanes)
  assert.deepEqual(names(t, t.tv().panel.later), ['Nalu', 'Keoni'])

  // Somebody goes out and leaves the lane, somebody else is told when their turn comes, and who's back has theirs again.
  t.must({ type: 'operator-out', person: 'h1' })
  assert.deepEqual(t.state().game.state.out, [1])
  t.must({ type: 'operator-guest' })
  assert.deepEqual([t.tv().panel.later.length, t.state().game.state.out], [3, [1]])
  t.must({ type: 'operator-out', person: 'g0' })
  t.comes('h1')
  assert.deepEqual([t.state().game.state.out, t.tv().panel.roster[1]], [[], t.id('h1')])
  // Also with another name, while somebody else who's out has the old one now.
  const named = (...changed) => t.must({ type: 'people', people: EIGHT.map(one => ({ ...one, name: { ...Object.fromEntries(changed) }[one.person] ?? one.name })) })
  for (const person of ['h1', 'h2']) t.must({ type: 'operator-out', person })
  named(['h1', 'Lena'], ['h2', 'Lani'])
  t.comes('h1', 'h2')
  assert.deepEqual([t.tv().panel.roster.slice(1, 3), names(t, t.tv().panel.roster.slice(1, 3))], [[t.id('h1'), t.id('h2')], ['Lena', 'Lani']])
  for (const person of ['h1', 'h2']) t.must({ type: 'operator-out', person })
  named()
  t.comes('h1', 'h2')

  const scores = [30, 12, 25, 8, 40, 19]
  t.over({ why: 'done', quiet: false, result: { score: 40, scores, each: [30, 12], cards: scores.map(() => [[3, 4]]), frames: 5, done: true, rolls: 20, pinfall: 99, bowler: 0, frameNo: 5, mask: 1023, phase: 0 } })
  t.wait(50_000)
  if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
  assert.deepEqual(places(t).slice(0, 6).map(([name, place, score]) => [name, place, score]),
    [['Malia', 1, 40], ['Kai', 2, 30], ['Tano', 3, 25], ['Sina', 4, 19], ['Lani', 5, 12], ['Isa', 6, 8]])
  assert.deepEqual(places(t).slice(6).map(([name, ...rest]) => [name, ...rest]).sort(), [['Keoni', null, null, 'Bowls in the next game'], ['Nalu', null, null, 'Bowls in the next game']])

  const next = evening({ people: EIGHT })
  next.comes(...EIGHT.map(one => one.person))
  next.start('bowling')
  next.must({ type: 'operator-stop', game: 'bowling', stage: next.state().stageNumber })
  next.open('bowling')
  assert.deepEqual(names(next, next.tv().before.turns.flat().slice(0, 3)), ['Nalu', 'Keoni', 'Kai'])
})

test('tonight’s medals: one for whoever won, none alone or when all did the same, and only the TV at home has them', () => {
  const t = evening({ medals: {} })
  const won = () => t.tv().medals?.map(({ name, won }) => [name, won])
  const play = (...each) => {
    t.start('bubbles')
    t.round(Math.max(...each), each)
    t.over({ why: 'enough', quiet: false })
    assert.equal(t.state().status, 'results')
    return won()
  }
  t.comes('h0')
  assert.equal(play(5, 0), undefined, 'alone')
  t.comes('h1')
  assert.deepEqual(play(4, 9), [['Lani', 1]])
  assert.deepEqual(play(7, 7), [['Lani', 1]], 'both did the same')
  play(8, 2)
  assert.deepEqual(play(8, 2), [['Kai', 2], ['Lani', 1]], 'most of all first')
  t.joins('a', { remote: true })
  assert.equal(JSON.stringify(t.phone('a')).includes('medals'), false)
  t.must({ type: 'people', people: PEOPLE, medals: null })
  assert.equal(play(8, 2), undefined, 'nobody counts')
})

test('bowling: whoever gets the place of somebody who’s off the list, or of a guest who left, doesn’t get their lane', () => {
  const t = evening()
  t.comes('h0', 'h1')
  t.must({ type: 'operator-guest' })
  t.start('bowling')
  t.toPlay()
  const panel = () => t.tv().panel
  const lanes = panel().roster
  const people = (...list) => t.must({ type: 'people', people: list })

  // Another name isn't another person, also while they're out.
  t.must({ type: 'operator-out', person: 'h1' })
  people(PEOPLE[0], person(1, 'Lena'))
  t.comes('h1')
  assert.deepEqual([panel().out, panel().roster[1]], [[], t.id('h1')])

  // Off the list, and somebody else is written down in the same place: with another name, and then with the very same one.
  for (const name of ['Nalu', 'Lena']) {
    people(PEOPLE[0])
    people(PEOPLE[0], person(1, name))
    t.comes('h1')
    assert.deepEqual([panel().out, panel().later, names(t, panel().later)], [[1], [t.id('h1')], [name]])
    assert.ok(!panel().roster.includes(t.id('h1')))
  }

  // Nobody knows whether the next guest is the same one.
  t.must({ type: 'operator-out', person: 'g0' })
  t.must({ type: 'operator-guest' })
  assert.equal(t.state().noPhone.at(-1).person, 'g0')
  assert.deepEqual([panel().out, panel().roster[2], panel().later], [[1, 2], lanes[2], [t.id('h1'), t.id('g0')]])
})

// What the rules of a game are given in `heard`, as text.
function listening(id, heard) {
  const listens = rules => Object.fromEntries(Object.entries(rules).map(([name, rule]) =>
    [name, typeof rule === 'function' ? (...given) => { heard.push(JSON.stringify(given)); return rule(...given) } : rule]))
  return modules.map(module => (module.manifest.id === id ? { ...module, rules: listens(module.rules) } : module))
}

test('bowling never hears a name: the results and the lane of whoever left have them from the room', () => {
  const heard = []
  const t = evening({ modules: listening('bowling', heard) })
  t.comes('h0', 'h1', 'h2')
  t.start('bowling')
  t.toPlay()
  t.must({ type: 'people', people: [PEOPLE[0], person(1, 'Lena'), PEOPLE[2]] })
  t.must({ type: 'operator-out', person: 'h1' })
  assert.deepEqual(Object.values(t.tv().panel.names), ['Lena'])
  const scores = [30, 12, 30]
  t.over({ why: 'done', quiet: false, result: { score: 30, scores, each: [30, 12], cards: scores.map(() => [[3, 4]]), frames: 5, done: true, rolls: 20, pinfall: 72, bowler: 0, frameNo: 5, mask: 1023, phase: 0 } })
  t.wait(50_000)
  if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
  assert.deepEqual([t.tv().status, t.tv().moment.title, t.tv().moment.text], ['results', 'Tie for first!', 'Kai 30  ·  Tano 30'])
  assert.ok(heard.length > 10)
  assert.deepEqual(heard.filter(text => /Kai|Lani|Lena|Tano/.test(text)), [])
})

test('Lantern Run never hears a name either, and its panel, which goes to the Mac’s painter, has none', () => {
  const heard = []
  const t = evening({ modules: listening('lantern', heard) })
  const quiet = [], listen = () => quiet.push(JSON.stringify(t.tv().panel ?? null))
  t.comes('h0', 'h1')
  t.start('lantern')
  listen()
  t.toPlay()
  listen()
  assert.deepEqual(names(t, t.tv().panel.up), ['Kai', 'Lani'], 'the page finds them by their seats')
  t.must({ type: 'people', people: [PEOPLE[0], person(1, 'Lena'), PEOPLE[2]] })
  t.must({ type: 'operator-out', person: 'h1' })
  listen()
  t.comes('h2')
  listen()
  assert.ok(heard.length > 10)
  assert.deepEqual([...heard, ...quiet].filter(text => /Kai|Lani|Lena|Tano/.test(text)), [])
})

test('bowling: no place without a roll, and who wins is one of those who are still in', () => {
  const t = evening()
  t.comes('h0', 'h1', 'h2')
  t.start('bowling')
  t.toPlay()
  t.must({ type: 'operator-out', person: 'h0' })
  t.over({ why: 'enough', quiet: false, result: { score: 30, scores: [30, 12, 0], each: [30, 12], cards: [[[9, 1]], [[3, 4]], []], frames: 5, done: false, rolls: 4, pinfall: 17, bowler: 2, frameNo: 1, mask: 1023, phase: 0, idleMs: 1e9 } })
  t.wait(50_000)
  if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
  assert.deepEqual(places(t), [['Lani', 1, 12, '12 points'], ['Tano', null, null, 'No turn this time']])
  assert.deepEqual([t.tv().moment.title, names(t, t.tv().moment.ids)], ['Lani wins!', ['Lani']])
})

for (const game of ['bubbles', 'pier']) {
  test(`${game}: whoever was playing already has turns too, when somebody of the house comes in`, () => {
    const t = evening()
    t.joins('a', { avatar: DEFAULT_AVATARS[9] })
    t.start(game)
    t.toPlay()
    assert.equal(t.tv().panel.up, undefined)
    t.comes('h1')
    assert.deepEqual([...t.state().game.state.turns.order].sort(), t.tv().players.map(({ id }) => id).sort())
  })
}

test('bowling: the first rolls nothing, and it ends before anybody else has: one winner, and no tie', () => {
  const t = evening()
  t.comes('h0', 'h1')
  t.start('bowling')
  t.toPlay()
  t.over({ why: 'enough', quiet: false, result: { score: 0, scores: [0, 0], each: [0, 0], cards: [[[0]], []], frames: 5, done: false, rolls: 1, pinfall: 0, bowler: 0, frameNo: 0, mask: 1023, phase: 0, idleMs: 1e9 } })
  t.wait(50_000)
  if (t.state().status === 'playing') t.over({ why: 'enough', quiet: false })
  assert.deepEqual(places(t), [['Kai', 1, 0, '0 points'], ['Lani', null, null, 'No turn this time']])
  assert.deepEqual([t.tv().moment.title, names(t, t.tv().moment.ids)], ['Kai wins!', ['Kai']])
})

test('the ninth phone that’s nobody’s takes the place of one that isn’t needed, and never of the one that chooses', () => {
  const t = evening()
  for (let i = 0; i < 9; i++) t.joins(`r${i}`, { remote: true })
  assert.equal(t.state().remotes.length, 8)
  assert.equal(t.phone('r0').you.isHost, true)
  assert.equal(t.phone('r1').status, 'unjoined')
  // And not of the game's camera.
  const own = evening({ camera: null })
  own.joins('r0', { remote: true })
  own.joins('r1', { remote: true })
  own.start('bubbles')
  own.must({ type: 'act', tokenHash: 'r1', stage: own.state().stageNumber, action: 'camera', fields: { on: 'yes' } })
  for (let i = 2; i < 9; i++) own.joins(`r${i}`, { remote: true })
  assert.deepEqual(['r0', 'r1', 'r2'].map(phone => own.phone(phone).status === 'unjoined'), [false, false, true])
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
