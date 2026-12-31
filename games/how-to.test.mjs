// Choosing from the crown phone, and the how-to before a game: the room's side of both.
import assert from 'node:assert/strict'
import test from 'node:test'
import { HOW_TO_MS } from './how-to.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { LEAVING_MS, NOBODY_MS, createRoom } from './room.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'

// The smallest new game: it lasts until someone taps.
const tapGame = (id, min = 1, rules = {}) => ({
  manifest: { id, title: `The ${id}`, goal: `Play the ${id}!`, group: 'everyone', order: 50, icon: 'art/me.svg', players: { min, max: 8 }, options: [], needs: [] },
  data: {},
  rules: {
    actions: { tap: { from: 'any', fields: {} } },
    start: ({ options }) => ({ state: { over: false, options } }),
    deadline: () => null,
    advance: state => ({ state }),
    act: state => ({ state: { ...state, over: true } }),
    seat: state => ({ state }),
    skip: () => ({ refuse: 'not-now' }),
    tv: () => ({}),
    phone: () => ({}),
    finished: ({ over }) => (over ? { moment: { text: 'Tapped' } } : null),
    ...rules,
  },
})

function table({ players = 2, modules = [tapGame('tap'), tapGame('trio', 3)], howToMs = HOW_TO_MS, ...more } = {}) {
  let now = 1_000
  const room = createRoom({ now, random: mulberry32(7), packs: [makeKidsPack(), makeWordsPack()], modules, howToMs, ...more })
  const state = () => room.getState()
  const run = command => room.dispatch(command, now)
  const join = n => run({ type: 'join', code: state().code, tokenHash: `t${n}`, avatar: DEFAULT_AVATARS[n - 1], connectionId: `c${n}` })
  for (let n = 1; n <= players; n++) assert.ok(join(n).ok)
  const send = (n, type, fields = {}) => run({ type, tokenHash: `t${n}`, stage: state().stageNumber, ...fields })
  return {
    room, state, run, join, send,
    start: game => send(1, 'start-game', { game }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    leave: n => run({ type: 'leave', tokenHash: `t${n}` }),
    lock: n => run({ type: 'disconnect', tokenHash: `t${n}` }),
    unlock: n => run({ type: 'connect', tokenHash: `t${n}` }),
    phone: n => room.view({ role: 'player', tokenHash: `t${n}` }, now),
    tv: () => room.view({ role: 'tv' }, now),
    at: () => (state().status === 'playing' ? state().game.stage : state().status),
  }
}
const refused = (result, code) => assert.deepEqual([result.ok, result.code], [false, code])

test('the crown phone chooses a game and its settings, by the same rules as every other screen', () => {
  const t = table()
  const before = t.state().settings
  const choose = ['choose-game', { game: 'draw' }]
  const relax = ['set-option', { game: 'draw', key: 'time', value: 'relaxed' }]
  for (const [type, fields] of [choose, relax]) {
    refused(t.send(2, type, fields), 'not-host')
    refused(t.send(3, type, fields), 'unknown-player')
    refused(t.send(1, type, { ...fields, stage: 99 }), 'stale-stage')
    refused(t.send(1, type, { ...fields, stage: undefined }), 'stale-stage')
    refused(t.send(1, type, { ...fields, game: 'chess' }), 'unknown-setting')
    refused(t.send(1, type, { ...fields, points: 5 }), 'unexpected-field')
  }
  refused(t.send(1, 'set-option', { game: 'draw' }), 'unknown-setting') // Not a choice by another name.
  refused(t.send(1, 'set-option', { game: 'draw', key: 'time', value: 'fast' }), 'unknown-setting')
  refused(t.send(1, 'choose-game', { game: 'draw', key: 'time', value: 'relaxed' }), 'unexpected-field')
  assert.equal(t.state().settings, before)

  for (const [type, fields] of [choose, relax]) {
    const done = t.send(1, type, fields)
    assert.ok(done.ok)
    assert.ok(done.events.some(event => event.type === 'set-up-changed')) // So the next room starts with it too.
  }
  assert.equal(t.tv().setup.chosen, 'draw')
  assert.equal(t.tv().setup.options.find(row => row.key === 'time').value, 'relaxed')
  assert.deepEqual(t.phone(1).setup.options, t.tv().setup.options)
  assert.deepEqual(t.phone(1).setup.games, t.tv().setup.games)
})

test('every phone knows the chosen game, whether it can start, and who has the crown', () => {
  const t = table()
  t.run({ type: 'choose', game: 'trio', ahead: true })
  const setup = { game: 'trio', title: 'The trio', icon: '/games/trio/art/me.svg', uses: 'phones', plays: '3 to 8 players', ok: false, why: 'players', packKind: null, needed: 3 }
  assert.deepEqual(t.phone(2).setup, { ...setup, crown: { id: 'p1', name: null, avatar: 'avatar-01' } })
  t.run({ type: 'set-name', tokenHash: 't1', name: 'Tasi' })
  t.join(3)
  assert.deepEqual(t.phone(3).setup, { ...setup, ok: true, why: null, crown: { id: 'p1', name: 'Tasi', avatar: 'avatar-01' } })
  t.leave(1)
  assert.deepEqual([t.phone(3).setup.crown.id, t.phone(2).setup.games.length], ['p2', 4]) // The next one gets the list too.
  assert.equal(t.phone(3).setup.games, undefined)
})

test('chosen on three screens at once, the last one wins, and a Start is only for the game that was shown', () => {
  const t = table()
  t.run({ type: 'choose', game: 'draw' }) // The TV
  t.send(1, 'choose-game', { game: 'match' }) // The crown phone
  t.run({ type: 'choose', game: 'tap' }) // The control page
  assert.deepEqual([t.tv().setup.chosen, t.phone(1).setup.game, t.phone(2).setup.game], ['tap', 'tap', 'tap'])
  refused(t.run({ type: 'operator-start', game: 'draw', stage: t.state().stageNumber }), 'game-changed')
  assert.equal(t.at(), 'lobby')
  // The phone's Start says which game it was drawn for, so it starts that one and everybody sees it.
  assert.ok(t.start('match').ok)
  assert.deepEqual([t.tv().title, t.phone(2).setup.game], ['Picture Match-Up', 'match'])
})

test('the how-to comes first on every screen, for 15 s or until the crown player goes on', () => {
  const t = table()
  assert.deepEqual(t.start('tap').reply, { game: 'tap', stage: 'how-to', stageNumber: 2 })
  const view = { status: 'playing', stage: 'how-to', game: 'tap', title: 'The tap', durationMs: HOW_TO_MS, timeLeftMs: HOW_TO_MS, waiting: false }
  for (const seen of [t.tv(), t.phone(1), t.phone(2)]) {
    assert.deepEqual(Object.fromEntries(Object.keys(view).map(key => [key, seen[key]])), view)
    assert.equal(seen.panel, undefined)
  }
  assert.equal(t.room.canSkip(), false)
  refused(t.send(2, 'continue'), 'not-host')
  refused(t.send(1, 'continue', { stage: 1 }), 'stale-stage') // The second half of a double tap on Start.
  refused(t.start('tap'), 'wrong-stage')
  t.wait(HOW_TO_MS - 1)
  assert.equal(t.at(), 'how-to')
  t.wait(1)
  assert.equal(t.at(), 'playing')
  refused(t.send(1, 'continue'), 'wrong-stage')

  const u = table()
  u.start('match')
  assert.deepEqual(u.send(1, 'continue').reply, { stageNumber: 3 })
  assert.equal(u.at(), 'get-ready')
  refused(u.send(1, 'continue', { stage: 2 }), 'stale-stage')
})

test("OK on the TV goes on only from the how-to of the game it showed", () => {
  const t = table()
  refused(t.run({ type: 'operator-continue', game: 'tap' }), 'not-now')
  t.run({ type: 'choose', game: 'tap' })
  assert.ok(t.run({ type: 'operator-start', game: 'tap', stage: 1 }).ok)
  refused(t.run({ type: 'operator-continue', game: 'match' }), 'not-now')
  assert.equal(t.at(), 'how-to')
  assert.ok(t.run({ type: 'operator-continue', game: 'tap' }).ok)
  assert.equal(t.at(), 'playing')
  refused(t.run({ type: 'operator-continue', game: 'tap' }), 'not-now')
})

test('playing the same game again goes past the how-to, and any other game shows its own', () => {
  const t = table()
  const play = (game, how) => {
    assert.ok(t.start(game).ok)
    assert.equal(t.at(), how)
    if (how === 'how-to') t.send(1, 'continue')
    assert.ok(t.send(2, 'act', { action: 'tap', fields: {} }).ok)
    assert.equal(t.at(), 'results')
  }
  play('tap', 'how-to')
  play('tap', 'playing')
  t.join(3)
  play('trio', 'how-to')
  play('tap', 'how-to')
})

test('whoever joins during the how-to plays along', () => {
  const t = table()
  t.start('match')
  assert.ok(t.join(3).ok)
  assert.deepEqual([t.phone(3).stage, t.phone(3).role], ['how-to', undefined])
  t.send(1, 'continue')
  t.wait(3_000)
  assert.deepEqual([t.phone(3).stage, t.phone(3).role], ['question', 'guesser'])
})

test('what is changed during the how-to counts from the next game', () => {
  const t = table()
  t.send(1, 'set-option', { game: 'match', key: 'length', value: 'short' })
  t.start('match')
  t.run({ type: 'set-up', game: 'match', key: 'length', value: 'long' })
  t.run({ type: 'choose', game: 'tap' })
  t.send(1, 'continue')
  assert.deepEqual([t.state().game.kind, t.state().game.totalQuestions], ['match', 5])
})

test('with too few people left during the how-to everybody is back in the lobby', () => {
  for (const [name, go] of Object.entries({
    left: t => t.leave(2),
    removed: t => t.run({ type: 'operator-remove', targetPlayerId: 'p2' }),
    away: t => { t.lock(2); t.wait(10_000) },
    everybody: t => { t.leave(1); t.leave(2) },
  })) {
    const t = table()
    t.start('draw')
    const { stageNumber } = t.state()
    go(t)
    assert.deepEqual([t.at(), t.state().stageNumber, t.state().game], ['lobby', stageNumber + 1, null], name)
    assert.equal(t.tv().setup.games.find(game => game.id === 'draw').why, 'players')
  }
  const enough = table({ players: 3 })
  enough.start('draw')
  enough.leave(2)
  assert.equal(enough.at(), 'how-to')
})

test('a phone that is only locked when the how-to ends is waited for', () => {
  const t = table()
  t.start('draw')
  t.wait(HOW_TO_MS - 1_000)
  t.lock(2)
  t.wait(1_000)
  assert.deepEqual([t.at(), t.tv().timeLeftMs, t.tv().waiting, t.phone(1).waiting], ['how-to', 0, true, true])
  assert.ok(t.send(1, 'continue').ok) // Neither does a tap leave them behind.
  assert.equal(t.at(), 'how-to')
  t.unlock(2)
  assert.equal(t.at(), 'ready')

  const gone = table()
  gone.start('draw')
  gone.wait(HOW_TO_MS - 1_000)
  gone.lock(2)
  gone.wait(10_000)
  assert.equal(gone.at(), 'lobby')
})

test('a game that breaks when its how-to ends says so, and the evening goes on', () => {
  const problems = []
  const start = () => { throw new Error('oops') }
  const t = table({ modules: [tapGame('tap', 1, { start })], onProblem: (id, error) => problems.push([id, error.message]) })
  t.start('tap')
  t.wait(HOW_TO_MS)
  assert.deepEqual([t.at(), t.tv().endMessage, problems], ['results', 'This game had a problem.', [['tap', 'oops']]])
  assert.ok(t.start('match').ok)
  assert.throws(() => { const u = table({ modules: [tapGame('tap', 1, { start })] }); u.start('tap'); u.wait(HOW_TO_MS) }, /oops/)
})

test('without a time for it there is no how-to', () => {
  const t = table({ howToMs: 0 })
  t.start('tap')
  assert.equal(t.at(), 'playing')
})

test('a game that needs more people never takes the place of the chosen one, from the remote or a phone', () => {
  const t = table({ players: 2 })
  assert.ok(t.send(1, 'choose-game', { game: 'tap' }).ok)
  refused(t.run({ type: 'choose', game: 'trio' }), 'needs-players')
  refused(t.send(1, 'choose-game', { game: 'trio' }), 'needs-players')
  assert.equal(t.tv().setup.chosen, 'tap')
  t.join(3)
  t.lock(3) // A phone that isn't here doesn't count.
  refused(t.run({ type: 'choose', game: 'trio' }), 'needs-players')
  t.unlock(3)
  assert.ok(t.run({ type: 'choose', game: 'trio' }).ok)
  // Somebody left: it stays chosen, choosing it again is no change, and it can't start.
  t.leave(3)
  assert.ok(t.run({ type: 'choose', game: 'trio' }).ok)
  refused(t.run({ type: 'operator-start', game: 'trio', stage: t.state().stageNumber }), 'needs-players')
})

test('the remote stops the game for everybody and they choose again, without results', () => {
  const t = table()
  const stop = (game, stage = t.state().stageNumber) => t.run({ type: 'operator-stop', game, stage })
  refused(stop('tap'), 'not-now') // No game is on.
  t.start('tap')
  refused(stop('match'), 'not-now') // Another one than on the screen.
  const first = t.state().stageNumber
  assert.ok(stop('tap').ok)
  assert.deepEqual([t.at(), t.phone(2).status, t.tv().setup.chosen], ['lobby', 'lobby', 'tap'])
  t.start('tap')
  refused(stop('tap', first), 'stage-changed') // That one was for the game before.
  const asked = t.state().stageNumber
  t.send(1, 'continue')
  const stage = t.state().stageNumber
  assert.ok(stop('tap', asked).ok) // The question was there while the game went on.
  assert.equal(t.at(), 'lobby')
  refused(t.send(2, 'act', { stage, action: 'tap' }), 'stale-stage') // A tap from before.
  assert.ok(t.start('tap').ok)
})

test('stopping a game leaves the same room behind from the TV as from the phone that chooses: everybody at 0', () => {
  const left = by => {
    const t = table({ modules: [tapGame('tap', 2, {
      act: state => ({ state, points: { [state.first]: 5 } }),
      start: ({ seats }) => ({ state: { over: false, first: seats[0].id } }),
    })] })
    t.start('tap')
    t.send(1, 'continue')
    assert.ok(t.send(1, 'act', { action: 'tap' }).ok)
    assert.ok(t.state().players.some(({ score }) => score > 0))
    assert.ok(by(t).ok)
    const { status, game, lastResult, settings, hostId, players } = t.state()
    return { status, game, lastResult, settings, hostId, scores: players.map(({ score }) => score) }
  }
  const fromTv = left(t => t.run({ type: 'operator-stop', game: 'tap', stage: t.state().stageNumber }))
  assert.deepEqual(fromTv, left(t => t.run({ type: 'stop-game', tokenHash: 't1', game: 'tap', stage: t.state().stageNumber })))
  assert.deepEqual([fromTv.status, fromTv.scores], ['lobby', [0, 0]])
})

const MINUTE = 60_000
test('with nobody here and no game on, the TV says it goes back to the photos, and does', () => {
  const t = table({ players: 1, nobodyMs: NOBODY_MS })
  t.wait(NOBODY_MS)
  assert.equal(t.tv().leaving, undefined) // A phone is here.
  t.lock(1)
  t.wait(NOBODY_MS - LEAVING_MS - 1)
  assert.equal(t.tv().leaving, undefined)
  t.wait(1)
  assert.deepEqual([t.tv().leaving, t.tv().leavingInMs], [true, LEAVING_MS])
  t.unlock(1) // Somebody picked their phone up.
  assert.equal(t.tv().leaving, undefined)
  t.lock(1)
  t.wait(NOBODY_MS - 1_000)
  assert.equal(t.tv().leavingInMs, 1_000)
  t.run({ type: 'remote-key', key: 'move' }) // Or pressed something on the remote.
  assert.equal(t.tv().leaving, undefined)
  t.wait(NOBODY_MS - LEAVING_MS)
  t.wait(LEAVING_MS)
  assert.deepEqual([t.at(), t.state().closeReason], ['closed', 'idle-timeout'])
})

test('a game that is on goes on, and its results stay long enough to be read', () => {
  const t = table({ players: 1, nobodyMs: NOBODY_MS })
  t.start('tap')
  t.send(1, 'continue')
  t.lock(1)
  t.wait(MINUTE) // The game ends because nobody plays it any more.
  assert.equal(t.at(), 'results')
  assert.equal(t.tv().leaving, undefined)
  t.wait(NOBODY_MS - MINUTE - 1_000)
  assert.equal(t.tv().leaving, true)
  t.wait(LEAVING_MS)
  assert.equal(t.at(), 'closed')
})

test('without `nobodyMs` only the 15 minutes count', () => {
  const t = table({ players: 0 })
  t.wait(10 * MINUTE)
  assert.deepEqual([t.at(), t.tv().leaving], ['lobby', undefined])
})
