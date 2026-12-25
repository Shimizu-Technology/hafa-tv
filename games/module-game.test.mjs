import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_AVATARS } from './packs.mjs'
import { createRoom } from './room.mjs'
import { MAX_REPLY_BYTES, MAX_USED, MAX_VIEW_BYTES, SHORT_OF_PLAYERS_MS, USED_MS } from './module-game.mjs'
import { allDone, whoPlays } from './rounds.mjs'
import { makeKidsPack, mulberry32 } from './test-helpers.mjs'

// Three questions of 10 s. Everyone taps a side, and the right one gets 2 points.
const sides = {
  actions: {
    side: { from: 'any', fields: { side: { words: ['left', 'right'] } } },
    pick: { from: 'any', fields: { n: { min: 0, max: 7 } } },
    say: { from: 'any', fields: { text: { letters: 10 } } },
    hurry: { from: 'crown', fields: {} },
  },
  start: ({ seats, now }) => ({ state: { q: 1, who: whoPlays(seats), done: {}, dueAt: now + 10_000 } }),
  deadline: state => state.dueAt,
  advance: (state, { seats, now }) => next(state, seats, now),
  act(state, { player, action, seats, now }) {
    if (action.type === 'hurry') return next(state, seats, now)
    if (!state.who.includes(player.id)) return { refuse: 'not-you' }
    if (Object.hasOwn(state.done, player.id)) return { refuse: 'already' }
    const done = { ...state.done, [player.id]: action.side ?? action.n ?? action.text }
    const points = action.side === 'left' ? { [player.id]: 2 } : {}
    if (allDone(seats, state.who, id => Object.hasOwn(done, id))) return { ...next({ ...state, done }, seats, now), points }
    return { state: { ...state, done }, points, reply: { done: Object.keys(done).length } }
  },
  seat: (state, { change, player, seats, now }) => {
    if (change === 'joined') return { state }
    return allDone(seats, state.who, id => Object.hasOwn(state.done, id)) ? next(state, seats, now) : { state }
  },
  skip: (state, { seats, now }) => ({ ...next(state, seats, now), points: { p1: 50 } }),
  tv: state => ({ q: state.q, done: Object.keys(state.done).length }),
  phone: (state, { player }) => (state.who.includes(player.id) ? { q: state.q, mine: state.done[player.id] ?? null } : null),
  finished: state => (state.q > 3 ? { moment: { text: 'Best at left and right' } } : null),
}
function next(state, seats, now) {
  return { state: { q: state.q + 1, who: whoPlays(seats), done: {}, dueAt: now + 10_000 }, window: true }
}

const manifestOf = (id, min = 1) => ({ id, title: 'Sides', players: { min, max: 8 }, options: [], needs: [] })

function table({ rules = {}, players = 3, min = 1, manifest = {}, others = [], onProblem, now = 1_000, used } = {}) {
  const room = createRoom({
    now, random: mulberry32(7), packs: [makeKidsPack()], onProblem, used,
    modules: [{ manifest: { ...manifestOf('sides', min), ...manifest }, rules: { ...sides, ...rules }, data: {} }, ...others],
  })
  const { code } = room.getState()
  const run = command => room.dispatch(command, now)
  const stage = () => room.getState().stageNumber
  const join = (n, more = {}) => run({ type: 'join', code, tokenHash: `t${n}`, avatar: DEFAULT_AVATARS[n - 1], connectionId: `c${n}`, ...more })
  for (let n = 1; n <= players; n++) assert.ok(join(n).ok)
  return {
    room, run, stage, join,
    start: (game = 'sides') => run({ type: 'start-game', tokenHash: 't1', game, stage: stage() }),
    act: (n, action, fields = {}, at = stage()) => run({ type: 'act', tokenHash: `t${n}`, stage: at, action, fields }),
    wait: ms => { now += ms; return run({ type: 'tick' }) },
    phone: n => room.view({ role: 'player', tokenHash: `t${n}` }, now),
    tv: () => room.view({ role: 'tv' }, now),
    scores: () => Object.fromEntries(room.getState().players.map(p => [p.id, p.score])),
  }
}
const playing = options => {
  const t = table(options)
  const started = t.start()
  assert.ok(started.ok, started.code)
  return t
}
const refused = (result, code) => {
  assert.equal(result.ok, false)
  assert.equal(result.code, code)
}

test('a new game plays through the room, from the start to fixed standings', () => {
  const t = playing()
  assert.deepEqual(t.tv().panel, { q: 1, done: 0 })
  assert.equal(t.tv().title, 'Sides')
  assert.equal(t.tv().timeLeftMs, 10_000)
  for (let q = 1; q <= 3; q++) {
    assert.deepEqual(t.act(1, 'side', { side: 'left' }).reply, { reply: { done: 1 } })
    t.act(2, 'side', { side: q === 1 ? 'left' : 'right' })
    t.act(3, 'side', { side: q === 2 ? 'left' : 'right' })
  }
  const tv = t.tv()
  assert.equal(tv.stage, 'results')
  assert.deepEqual(tv.standings.map(({ id, place, score }) => [id, place, score]), [['p1', 1, 6], ['p2', 2, 2], ['p3', 2, 2]])
  assert.deepEqual(tv.moment, { text: 'Best at left and right', ids: ['p1'] })
  assert.equal(t.phone(3).ownPlace, 2)
})

test('a tap from the question before is refused, whatever it asks for', () => {
  const t = playing({ players: 2 })
  const drawn = t.stage()
  t.wait(10_000)
  refused(t.act(1, 'side', { side: 'left' }, drawn), 'stale-stage')
  refused(t.act(1, 'hurry', {}, drawn), 'stale-stage') // A yes in a question box that was open.
  assert.deepEqual(t.tv().panel, { q: 2, done: 0 })
})

test('a deadline that is due comes before the tap that arrives with it', () => {
  const t = playing({ players: 2 })
  const drawn = t.stage()
  const state = t.room.getState()
  const late = t.room.dispatch({ type: 'act', tokenHash: 't1', stage: drawn, action: 'side', fields: { side: 'left' } }, state.lastNow + 10_000)
  refused(late, 'stale-stage')
  assert.equal(late.state.game.state.q, 2)
})

test('a deadline in the past is due at once and never turns the clock back', () => {
  const times = []
  const t = playing({ rules: {
    act: state => ({ state: { ...state, dueAt: 5 } }),
    advance: (state, { seats, now }) => { times.push(now); return next(state, seats, now) },
  } })
  t.wait(4_000)
  const before = t.room.getState().lastNow
  t.act(1, 'side', { side: 'left' })
  t.wait(1)
  assert.deepEqual(times, [before])
  assert.equal(t.tv().timeLeftMs, 9_999)
})

test('the same action after a lost reply gets the same reply and counts once', () => {
  let calls = 0
  const t = playing({ players: 2, rules: { act: (...args) => { calls++; return sides.act(...args) } } })
  const drawn = t.stage()
  const first = t.act(1, 'side', { side: 'left' })
  assert.deepEqual(t.act(1, 'side', { side: 'left' }).reply, first.reply)
  assert.deepEqual([calls, t.scores().p1], [1, 2])
  refused(t.act(1, 'side', { side: 'right' }), 'already')

  // The last tap moves the game on, and its repeat still gets its own reply.
  const last = t.act(2, 'side', { side: 'left' })
  assert.equal(t.tv().panel.q, 2)
  const again = t.act(2, 'side', { side: 'left' }, drawn)
  assert.deepEqual([again.ok, again.reply], [true, last.reply])
  assert.deepEqual([t.tv().panel, t.scores().p2], [{ q: 2, done: 0 }, 2])
})

test('who is asking comes before the stage, the stage before the fields, the fields before the rules', () => {
  const t = playing()
  refused(t.act(2, 'hurry', { junk: 1 }, 1), 'not-you')
  refused(t.act(2, 'side', { junk: 1 }, 1), 'stale-stage')
  refused(t.act(2, 'side', { junk: 1 }), 'bad-fields')
  refused(t.run({ type: 'act', tokenHash: 'nobody', stage: 1, action: 'side', fields: {} }), 'unknown-player')
})

test('only the exact fields get through', () => {
  const t = playing()
  const bad = [
    ['side', { side: 'left', player: 'p1' }], ['side', {}], ['side', { side: 'up' }], ['side', null], ['side', ['left']],
    ['side', JSON.parse('{"__proto__":{"side":"left"}}')], ['side', JSON.parse('{"side":"left","__proto__":1}')],
    ['pick', { n: 8 }], ['pick', { n: 1.5 }], ['pick', { n: '1' }], ['pick', { n: -1 }],
    ['say', { text: 'a\u202Eb' }], ['say', { text: 'a\u0000' }], ['say', { text: 'a\nb' }], ['say', { text: '   ' }],
    ['say', { text: 'elevenchars' }], ['say', { text: 5 }],
  ]
  for (const [action, fields] of bad) refused(t.act(2, action, fields), 'bad-fields')
  for (const action of ['nope', '__proto__', 'constructor', 'toString', undefined, 7]) refused(t.act(2, action), 'unknown')
  refused(t.run({ type: 'act', tokenHash: 't2', stage: t.stage(), action: 'side', fields: { side: 'left' }, playerId: 'p1' }), 'unexpected-field')
  assert.deepEqual(t.tv().panel, { q: 1, done: 0 })
  assert.ok(t.act(2, 'say', { text: ' Hå  fa ' }).ok)
  assert.equal(t.phone(2).panel.mine, 'Hå fa')
})

test('skip starts a new stage, gives no points and belongs to the crown and the owner', () => {
  const t = playing()
  const drawn = t.stage()
  refused(t.run({ type: 'skip', tokenHash: 't2', stage: drawn }), 'not-host')
  assert.equal(t.phone(1).canSkip, true)
  assert.equal(t.phone(2).canSkip, false)
  assert.ok(t.run({ type: 'skip', tokenHash: 't1', stage: drawn }).ok)
  assert.equal(t.stage(), drawn + 1)
  refused(t.run({ type: 'operator-skip', stage: drawn }), 'stage-changed')
  assert.ok(t.run({ type: 'operator-skip', stage: drawn + 1 }).ok)
  assert.deepEqual([t.tv().panel.q, t.scores().p1], [3, 0])
})

test('a game that refuses to skip shows no Skip', () => {
  const t = playing({ rules: { skip: () => ({ refuse: 'not-now' }) } })
  assert.equal(t.phone(1).canSkip, false)
  refused(t.run({ type: 'operator-skip', stage: t.stage() }), 'not-now')
})

test('a latecomer waits for the next round, and someone who comes back has their seat', () => {
  const t = playing({ players: 2 })
  t.act(1, 'side', { side: 'left' })
  t.join(3)
  assert.equal(t.phone(3).panel, null)
  refused(t.act(3, 'side', { side: 'left' }), 'not-you')
  t.run({ type: 'disconnect', tokenHash: 't1' })
  t.wait(3_000)
  t.run({ type: 'connect', tokenHash: 't1' })
  assert.deepEqual(t.phone(1).panel, { q: 1, mine: 'left' })
  t.act(2, 'side', { side: 'right' })
  assert.deepEqual(t.phone(3).panel, { q: 2, mine: null })
})

test('someone who leaves or goes away is no longer waited for', () => {
  const t = playing({ players: 3 })
  t.act(1, 'side', { side: 'left' })
  t.run({ type: 'leave', tokenHash: 't3' })
  assert.equal(t.tv().panel.q, 1)
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.wait(9_000)
  assert.equal(t.tv().panel.q, 1)
  t.wait(1_000)
  assert.equal(t.tv().panel.q, 2)
})

test('too few players end the game kindly: at once when they left, after a while when they are away', () => {
  const t = playing({ players: 2, min: 2, rules: { deadline: () => null } })
  t.act(1, 'side', { side: 'left' })
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.wait(10_000 + SHORT_OF_PLAYERS_MS - 1)
  assert.equal(t.tv().stage, 'playing')
  t.run({ type: 'connect', tokenHash: 't2' })
  t.wait(SHORT_OF_PLAYERS_MS * 2)
  assert.equal(t.tv().stage, 'playing')
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.wait(10_000 + SHORT_OF_PLAYERS_MS)
  assert.deepEqual([t.tv().stage, t.tv().endMessage], ['results', 'Sides needs 2 players.'])

  // A page that lost its place comes back through Join.
  t.run({ type: 'connect', tokenHash: 't2' })
  assert.ok(t.start().ok)
  t.run({ type: 'disconnect', tokenHash: 't2' })
  t.wait(10_000)
  assert.equal(t.join(2).reply.rejoined, true)
  t.wait(SHORT_OF_PLAYERS_MS * 2)
  assert.equal(t.tv().stage, 'playing')

  const u = playing({ players: 2, min: 2 })
  u.act(1, 'side', { side: 'left' })
  u.run({ type: 'leave', tokenHash: 't2' })
  assert.deepEqual([u.tv().endReason, u.tv().standings.map(s => s.score)], ['too-few-players', [2]])
})

test('with too few players left, the game says itself how it ended so far', () => {
  const asked = []
  const rules = {
    deadline: () => null,
    finished(state, { seats, early }) {
      asked.push([early, seats.map(({ id }) => id)])
      return early ? { moment: { text: 'So far, so good', title: 'Left team wins!' }, standings: [{ id: 'p2', place: 1, note: 'Quick' }, { id: 'p3', place: 1 }] } : null
    },
  }
  const ending = t => {
    const { endReason, endMessage, moment, standings } = t.tv()
    assert.deepEqual([endReason, endMessage, moment.text, moment.title], ['too-few-players', 'Sides needs 2 players.', 'So far, so good', 'Left team wins!'])
    return [moment.ids, standings.map(({ id, place, score, note }) => [id, place, score, note])]
  }
  const left = playing({ players: 2, min: 2, rules })
  left.act(1, 'side', { side: 'left' })
  assert.ok(asked.every(([early]) => early === false))
  left.run({ type: 'leave', tokenHash: 't1' })
  assert.deepEqual(asked.at(-1), [true, ['p2']])
  assert.deepEqual(ending(left), [['p2'], [['p2', 1, 0, 'Quick']]]) // Never someone who has left.

  const away = playing({ players: 2, min: 2, rules })
  away.act(1, 'side', { side: 'left' })
  away.run({ type: 'disconnect', tokenHash: 't2' })
  away.wait(10_000)
  away.wait(SHORT_OF_PLAYERS_MS)
  assert.deepEqual(asked.at(-1), [true, ['p1', 'p2']])
  assert.deepEqual(ending(away), [['p2'], [['p2', 1, 0, 'Quick'], ['p1', null, 2, undefined]]])
})

test('a game whose early ending breaks shows the points so far', () => {
  const problems = []
  const rules = { finished: (state, { early }) => { if (early) throw new Error('oops'); return null } }
  const t = playing({ players: 2, min: 2, rules, onProblem: (id, error) => problems.push(error.message) })
  t.act(1, 'side', { side: 'left' })
  assert.ok(t.run({ type: 'leave', tokenHash: 't2' }).ok)
  assert.deepEqual([problems, t.room.getState().players.length, t.tv().stage], [['oops'], 1, 'results'])
  assert.deepEqual(t.tv().standings.map(({ id, place, score }) => [id, place, score]), [['p1', 1, 2], ['p2', 2, 0]])
  assert.throws(() => playing({ players: 2, min: 2, rules }).run({ type: 'leave', tokenHash: 't2' }), /oops/)
})

test('a game without points sends no score and no place, and shows the notes in the order people sit', () => {
  const act = (...args) => { const { points, ...result } = sides.act(...args); return result }
  const notes = [{ id: 'p3', note: 'Snack Hider' }, { id: 'p1', note: 'Late again' }]
  const finished = (state, { early }) => (early || state.q > 1 ? { moment: { text: 'The family has spoken' }, standings: notes } : null)
  const manifest = { points: false }
  const t = playing({ manifest, rules: { act, finished } })
  const nothing = () => {
    const views = [t.tv(), t.phone(1), t.phone(2)]
    assert.doesNotMatch(JSON.stringify(views), /"(score|place|ownPlace)":[^n]/)
    assert.deepEqual(views.map(view => (view.players ?? []).map(({ score }) => score)), [[null, null, null], [null, null, null], views[2].players ? [null, null, null] : []])
    assert.deepEqual([views[1].you.score, views[2].you.score], [null, null])
  }
  nothing()
  t.wait(10_000)
  assert.equal(t.tv().stage, 'results')
  nothing()
  const rows = ({ standings }) => standings.map(({ id, place, score, note }) => [id, place, score, note])
  const seated = [['p1', null, null, 'Late again'], ['p2', null, null, undefined], ['p3', null, null, 'Snack Hider']]
  assert.deepEqual([rows(t.tv()), rows(t.phone(2))], [seated, seated])
  assert.deepEqual([t.tv().moment.ids, t.phone(1).score, t.phone(1).ownPlace], [[], null, null])

  // Without notes, and after the next game with points, too.
  const u = playing({ manifest, rules: { act, finished: state => (state.q > 1 ? { moment: { text: 'Over' } } : null) }, others: [{ manifest: manifestOf('more'), rules: sides, data: {} }] })
  u.wait(10_000)
  assert.deepEqual(rows(u.tv()), [1, 2, 3].map(n => [`p${n}`, null, null, undefined]))
  assert.ok(u.start('more').ok)
  u.act(1, 'side', { side: 'left' })
  assert.deepEqual(u.tv().players.map(({ score }) => score), [2, 0, 0])

  // Points and places are mistakes there.
  assert.throws(() => playing({ manifest }).act(1, 'side', { side: 'left' }), /no points/)
  const placed = { finished: state => (state.q > 1 ? { moment: { text: 'Over' }, standings: [{ id: 'p1', place: 1 }] } : null) }
  assert.throws(() => playing({ manifest, rules: placed }).wait(10_000), /no places/)
})

test('the standings are fixed at the results, except for someone who is removed', () => {
  const t = playing({ players: 3 })
  t.act(2, 'side', { side: 'left' })
  for (let i = 0; i < 3; i++) t.wait(10_000)
  const places = () => t.tv().standings.map(({ id, place, score }) => [id, place, score])
  const fixed = [['p2', 1, 2], ['p1', 2, 0], ['p3', 2, 0]]
  assert.deepEqual(places(), fixed)
  t.run({ type: 'leave', tokenHash: 't2' })
  t.join(4)
  assert.deepEqual(places(), fixed)
  t.run({ type: 'operator-remove', targetPlayerId: 'p1', stage: t.stage() })
  assert.deepEqual(places(), [['p2', 1, 2], ['p3', 2, 0]])
})

test('a game may rank by something other than points, and rank nobody', () => {
  const t = playing({ rules: { finished: s => (s.q > 1
    ? { moment: { text: 'The crab got away', ids: ['p3'] }, standings: [{ id: 'p3', place: 1, note: '12 coconuts' }, { id: 'p1', place: null }, { id: 'p9', place: 2 }] }
    : null) } })
  t.wait(10_000)
  assert.deepEqual(t.tv().standings.map(({ id, place, note }) => [id, place, note]), [['p3', 1, '12 coconuts'], ['p1', null, undefined], ['p2', null, undefined]])
  assert.deepEqual(t.tv().moment.ids, ['p3'])
})

test('points for someone who has left are dropped', () => {
  const t = playing({ rules: { advance: (s, { seats, now }) => ({ ...next(s, seats, now), points: { p2: 5, p3: 1 } }) } })
  t.run({ type: 'leave', tokenHash: 't2' })
  t.wait(10_000)
  assert.deepEqual(t.scores(), { p1: 0, p3: 1 })
})

test('Little player is on the seat, from joining or from the crown player', () => {
  const seen = []
  const t = table({ players: 1, rules: { start: more => { seen.push(more.seats.map(s => [s.id, s.little, s.crown])); return sides.start(more) } } })
  t.join(2, { little: true })
  refused(t.join(3, { little: 'yes' }), 'invalid-little')
  t.join(3)
  refused(t.run({ type: 'set-little', tokenHash: 't2', targetPlayerId: 'p3', little: true }), 'not-host')
  assert.ok(t.run({ type: 'set-little', tokenHash: 't1', targetPlayerId: 'p3', little: true }).ok)
  assert.deepEqual(t.phone(1).setup.little, ['p2', 'p3'])
  assert.equal(Object.hasOwn(t.phone(2).setup, 'little'), false)
  // The TV says who can play what, never who is little. ("little" is also a group of games.)
  const { setup: { games, ...setup }, ...tv } = t.tv()
  assert.equal(JSON.stringify({ ...tv, setup }).includes('little'), false)
  t.start()
  assert.deepEqual(seen, [[['p1', false, true], ['p2', true, false], ['p3', true, false]]])
})

test('a rule that breaks the contract throws, and its state is frozen', () => {
  const broken = {
    'a view over the limit': { tv: () => ({ x: 'a'.repeat(MAX_VIEW_BYTES) }) },
    'a reserved name': { phone: () => ({ players: [] }) },
    'state that is not plain': { start: () => ({ state: { at: new Date() } }) },
    'an extra result': { start: more => ({ ...sides.start(more), score: 1 }) },
    'minus points': { start: more => ({ ...sides.start(more), points: { p1: -1 } }) },
    'a deadline that is not a time': { deadline: () => undefined },
    'finished without an answer': { finished: () => {} },
    'used ids that are not a list': { start: more => ({ ...sides.start(more), used: 'q1' }) },
    'a used id that is not a short text': { start: more => ({ ...sides.start(more), used: ['q'.repeat(41)] }) },
  }
  for (const [name, rules] of Object.entries(broken)) assert.throws(() => table({ rules }).start(), Error, name)
  assert.throws(() => playing({ rules: { act: s => ({ state: s, reply: { x: 'a'.repeat(MAX_REPLY_BYTES) } }) } }).act(1, 'hurry'), RangeError)
  assert.throws(() => playing({ rules: { act: s => { s.who.push('p9'); return { state: s } } } }).act(1, 'hurry'), TypeError)
  assert.throws(() => playing({ rules: { act: () => ({ refuse: 'whatever' }) } }).act(1, 'hurry'), TypeError)
})

test('a game remembers what it used, in the next room too, and no screen hears of it', () => {
  const given = []
  const t = table({ rules: {
    start: more => { given.push(more.used); return { ...sides.start(more), used: [`first-${given.length}`] } },
    advance: (state, { seats, now }) => ({ ...next(state, seats, now), used: ['later', 'first-1'] }),
    act: () => ({ refuse: 'not-now' }),
  } })
  const play = () => {
    assert.ok(t.start().ok)
    while (t.tv().stage === 'playing') {
      assert.doesNotMatch(JSON.stringify([t.tv(), t.phone(1), t.phone(2)]), /first-|later|used/)
      t.wait(10_000)
    }
  }
  play()
  play()
  // The oldest first. One used again counts as new.
  assert.deepEqual(given, [[], ['later', 'first-1']])
  assert.ok(Object.isFrozen(given[1]))
  assert.deepEqual(t.room.getState().used.sides.ids, ['first-2', 'later', 'first-1'])
  assert.doesNotMatch(JSON.stringify([t.tv(), t.phone(1), t.phone(2)]), /first-|later|used/)
  t.run({ type: 'close', reason: 'over' })
  assert.doesNotMatch(JSON.stringify([t.tv(), t.phone(1)]), /first-|later|used/)
  const { used } = t.room.getState()

  // Until 12 hours after it last used something.
  const nextRoom = now => {
    const u = playing({ used, now, rules: { start: more => { given.push(more.used); return { ...sides.start(more), used: ['new'] } } } })
    return [given.at(-1), u.room.getState().used.sides.ids]
  }
  const old = ['first-2', 'later', 'first-1']
  assert.deepEqual(nextRoom(used.sides.at + USED_MS - 1), [old, [...old, 'new']])
  assert.deepEqual(nextRoom(used.sides.at + USED_MS), [[], ['new']])

  const many = Array.from({ length: MAX_USED + 5 }, (_, i) => `q${i}`)
  const u = playing({ rules: { start: more => ({ ...sides.start(more), used: many }) } })
  assert.deepEqual(u.room.getState().used.sides.ids, many.slice(5))
})

test('what a game keeps is there for its own next start in this room, and in no view', () => {
  const given = []
  const keeping = (name, keeps) => ({ ...sides, start: more => {
    given.push([name, more.kept])
    return { ...sides.start(more), keep: keeps.shift() }
  } })
  const t = table({ rules: keeping('sides', [{ secret: 7 }, undefined, null, undefined]), others: [{ manifest: manifestOf('more'), rules: keeping('more', [undefined]), data: {} }] })
  for (const game of ['sides', 'more', 'sides', 'sides', 'sides']) {
    const started = t.start(game)
    assert.deepEqual(Object.keys(started.reply).sort(), ['game', 'stage', 'stageNumber'])
    assert.doesNotMatch(JSON.stringify([t.tv(), t.phone(1), t.phone(2)]), /secret|kept/)
    while (t.tv().stage === 'playing') t.wait(10_000)
  }
  // Undefined changes nothing, and null forgets it.
  assert.deepEqual(given, [['sides', null], ['more', null], ['sides', { secret: 7 }], ['sides', { secret: 7 }], ['sides', null]])
  for (const bad of ['x', 7, [1], { long: 'x'.repeat(600) }, { at: new Date(0) }]) {
    assert.throws(() => playing({ rules: { start: more => ({ ...sides.start(more), keep: bad }) } }), /keep/)
  }
})

test('two games keep what they used apart, and using nothing changes nothing', () => {
  const given = []
  const using = (name, ids) => ({ ...sides, start: more => {
    given.push([name, more.used, Object.isFrozen(more.used)])
    return { ...sides.start(more), used: ids[given.length - 1] }
  } })
  const ids = [['s1'], ['m1'], ['s2'], [], undefined]
  const t = table({ rules: using('sides', ids), others: [{ manifest: manifestOf('more'), rules: using('more', ids), data: {} }] })
  const play = game => {
    const started = t.start(game)
    assert.deepEqual(Object.keys(started.reply).sort(), ['game', 'stage', 'stageNumber']) // Not what it used.
    while (t.tv().stage === 'playing') t.wait(10_000)
    return t.room.getState().used
  }
  const first = play('sides')
  assert.deepEqual(play('more').sides, first.sides)
  const before = play('sides')
  assert.deepEqual([before.sides.ids, before.more.ids], [['s1', 's2'], ['m1']])
  // An empty list doesn't start the 12 hours again.
  assert.deepEqual(play('more'), before)
  play('sides')
  assert.deepEqual(given, [
    ['sides', [], true], ['more', [], true], ['sides', ['s1'], true], ['more', ['m1'], true], ['sides', ['s1', 's2'], true],
  ])
  for (const bad of [[''], ['x'.repeat(41)], [7], 'q1']) {
    assert.throws(() => playing({ rules: { start: more => ({ ...sides.start(more), used: bad }) } }), /used must list ids/)
  }
})

test('standings that name a player twice are refused', () => {
  const twice = { finished: s => (s.q > 1 ? { moment: { text: 'Twice' }, standings: [{ id: 'p1', place: 1 }, { id: 'p1', place: 2 }] } : null) }
  assert.throws(() => playing({ rules: twice }).wait(10_000), TypeError)
  const problems = []
  const t = playing({ rules: twice, onProblem: (id, error) => problems.push(error.message) })
  t.wait(10_000)
  assert.deepEqual(problems, ['sides: standings name a player twice'])
  assert.deepEqual([t.tv().endReason, t.tv().standings.map(({ id }) => id)], ['problem', ['p1', 'p2', 'p3']])
})

test('in the real server a broken game ends with the scores so far and the room lives on', () => {
  const problems = []
  let tvBroken = false
  const oops = () => { throw new Error('oops') }
  const onProblem = (id, error) => problems.push([id, error.message])
  const t = playing({ onProblem, rules: { advance: oops } })
  t.act(1, 'side', { side: 'left' })
  assert.ok(t.wait(10_000).ok)
  assert.deepEqual([t.tv().stage, t.tv().endMessage, t.scores().p1], ['results', 'This game had a problem.', 2])
  assert.ok(t.start().ok)

  // A view that breaks later on is noticed when it's drawn, and the game ends right after.
  const u = playing({ onProblem, rules: { tv: s => (tvBroken ? oops() : sides.tv(s)) } })
  tvBroken = true
  assert.equal(u.tv().stage, 'results')
  assert.equal(u.room.nextDeadline(), u.room.getState().lastNow)
  assert.equal(u.wait(0).events.at(-1).status, 'results')
  assert.equal(u.phone(1).stage, 'results')

  refused(table({ onProblem, rules: { start: oops } }).start(), 'game-problem')
  assert.deepEqual(problems, [['sides', 'oops'], ['sides', 'oops'], ['sides', 'oops']])
})

test('`act` means nothing outside a new game, and the older games keep their own commands', () => {
  const t = table({ players: 2 })
  refused(t.act(1, 'side', { side: 'left' }), 'not-now')
  t.run({ type: 'start-game', tokenHash: 't1', game: 'match', packId: 'test-kids', stage: t.stage() })
  refused(t.act(1, 'side', { side: 'left' }), 'not-now')
  const u = playing({ players: 2 })
  refused(u.run({ type: 'answer', tokenHash: 't1', stage: u.stage(), choice: 0 }), 'wrong-stage')
})

test("the rules and the panels get each player's own colour, which stays when somebody before them leaves", () => {
  let seen
  const look = (state, { seats }) => { seen = seats.map(seat => seat.colorSlot); return { q: state.q } }
  const t = playing({ rules: { tv: look } })
  t.tv()
  assert.deepEqual(seen, [0, 1, 2])
  t.run({ type: 'leave', tokenHash: 't2' })
  const colours = view => view.players.map(player => player.colorSlot)
  assert.deepEqual([colours(t.tv()), colours(t.phone(3)), t.phone(3).you.colorSlot, seen], [[0, 2], [0, 2], 2, [0, 2]])
})
