// What a guest from far away can't do, by every command there is and in every game. Nothing here names a game or
// counts on a list written by hand: a new command or action is in these tests by itself.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMMAND_KEYS, createRoom } from '../room.mjs'
import { loadContent } from '../content.mjs'
import { MODULES, PHOTOS, openHouse } from '../test-far.mjs'
import { createGames } from '../registry.mjs'
import { mulberry32 } from '../test-helpers.mjs'
import { SAYS } from './evening.mjs'
import { GAMES, entryOf } from './list.mjs'
import { FAR_COMMANDS } from './seat.mjs'

const content = loadContent()
const games = [...createGames({ modules: MODULES }).values()]
const fromAfar = games.filter(game => entryOf(game) !== null)

// Something that would do for each field, so that a refusal isn't about a wrong value.
const fieldsFor = (type, { stageNumber, players, game }, me) => {
  const home = players.find(player => !player.far)
  const all = {
    stage: stageNumber, targetPlayerId: type === 'set-little' ? me : home.id, little: true, game: game?.kind ?? 'match', key: 'time', value: 'relaxed',
    known: true, packId: 'x', choice: 0, seq: 1, ops: [], action: 'x', fields: {}, name: 'Isa', avatar: content.avatars.at(-1),
    connectionId: 'c', code: 'BCDF', reason: 'x', open: false, photos: [], outcome: {}, error: null, far: true,
  }
  return Object.fromEntries([...COMMAND_KEYS[type]].filter(name => !['type', 'tokenHash'].includes(name)).map(name => [name, all[name]]))
}

// The parts of a room that are nobody's from far away.
const ofTheHouse = ({ status, stageNumber, hostId, lent, settings, game, players, far }) => JSON.stringify({
  status, stageNumber, hostId, lent, settings, game, far, players: players.map(({ id, avatar, name, little, runs, score }) => ({ id, avatar, name, little, runs, score })),
})

async function everyStage(game, look) {
  const house = await openHouse({ home: Math.max(2, game.min - 1), far: 1, howToMs: 15_000 })
  look(house, 'lobby')
  const seen = new Set()
  await house.play(game.id, {
    onStep() {
      const state = house.state()
      const stage = state.game ? `${state.game.stage} ${state.game.state?.step ?? state.game.state?.phase ?? state.game.state?.stage ?? ''}` : state.status
      if (seen.has(stage)) return
      seen.add(stage)
      look(house, stage)
    },
  })
  assert.ok(seen.has('results') && seen.size >= 3, [...seen].join())
}

for (const game of fromAfar) {
  test(`${game.id}: in every stage the room refuses a guest from far away all that isn't theirs`, () => everyStage(game, ({ hub, guests, state }, stage) => {
    const room = hub.getRoom()
    const [{ key, id }] = guests
    const before = ofTheHouse(state())
    for (const type of Object.keys(COMMAND_KEYS).filter(name => COMMAND_KEYS[name].has('tokenHash') && name !== 'join' && !FAR_COMMANDS.includes(name))) {
      const result = room.dispatch({ type, tokenHash: `far:${key}`, ...fieldsFor(type, state(), id) }, state().lastNow)
      assert.deepEqual([result.status, result.code], [403, 'not-from-afar'], `${stage}: ${type}`)
      assert.equal(ofTheHouse(state()), before, `${stage}: ${type}`)
    }
    // What only the crown may do in this game.
    for (const [action, { from }] of Object.entries(GAMES[game.id] && MODULES.find(({ manifest }) => manifest.id === game.id)?.rules.actions || {})) {
      if (from !== 'crown' || state().status !== 'playing' || state().game.stage === 'how-to') continue
      const result = room.dispatch({ type: 'act', tokenHash: `far:${key}`, stage: state().stageNumber, action, fields: {} }, state().lastNow)
      assert.equal(result.code, 'not-you', `${stage}: ${action}`)
    }
  }))
}

test('the way in takes only what a guest may say: anything else changes nothing and ends their evening', async () => {
  assert.deepEqual(Object.keys(SAYS).filter(type => !FAR_COMMANDS.includes(type)), [])
  for (const type of Object.keys(COMMAND_KEYS).filter(name => !Object.hasOwn(SAYS, name))) {
    const house = await openHouse()
    const [guest] = house.guests
    const { settings, hostId } = house.state()
    assert.deepEqual(guest.say({ type, ...fieldsFor(type, house.state(), guest.id) }), { ok: false, code: 'no-answer' })
    assert.ok(guest.isOut, type)
    assert.equal(house.state().players.length, 3, type)
    assert.deepEqual([house.state().settings, house.state().hostId, house.state().far], [settings, hostId, true], type)
  }
})

test('one field too many, or one too few, is not a command', async () => {
  for (const [type, names] of Object.entries(SAYS)) {
    const extras = ['tokenHash', 'connectionId', 'targetPlayerId', 'far', 'points', '__proto__']
    for (const extra of extras) {
      const { guests: [guest], state } = await openHouse()
      const said = JSON.parse(`{"type":"${type}","${extra}":"x"}`)
      guest.say(Object.assign(said, fieldsFor(type, state(), guest.id)))
      assert.ok(guest.isOut, `${type} with ${extra}`)
    }
    if (names.length === 0) continue
    const { guests: [guest], state } = await openHouse()
    const { [names[0]]: left, ...rest } = fieldsFor(type, state(), guest.id)
    guest.say({ type, ...rest })
    assert.ok(guest.isOut, `${type} without ${names[0]}`)
  }
})

test('a phone at home can never say that it is far away, or take the seat of somebody who is', async () => {
  const { hub, phones, guests, state } = await openHouse()
  phones[0].say({ type: 'join', code: state().code, avatar: 'x', far: true })
  hub.dispatch({ type: 'join', code: state().code, tokenHash: phones[1].token, avatar: 'x', far: true })
  assert.equal(state().players.filter(({ far }) => far).length, 1)
  assert.equal(hub.here(`far:${guests[0].key}`, 'x').code, 'not-connected')
})

// ---- The crown

const room = ({ seed = 1 } = {}) => {
  const it = createRoom({ now: 1_000, random: mulberry32(seed), packs: content.packs, avatars: content.avatars, modules: MODULES, photos: PHOTOS })
  let now = 1_000
  const run = command => it.dispatch(command, now)
  run({ type: 'far', open: true })
  const join = (tokenHash, far) => run({
    type: 'join', code: it.getState().code, tokenHash, avatar: content.avatars.find(id => !it.getState().players.some(({ avatar }) => avatar === id)),
    ...(far ? { far: true } : {}),
  }).reply?.playerId
  return { ...it, run, join, wait: ms => { now += ms; run({ type: 'tick' }) }, host: () => it.getState().hostId }
}

test('the crown: alone, first, last or by any handing on, a guest from far away never has it', () => {
  const { run, join, wait, host } = room()
  const guest = join('far:1', true)
  assert.equal(host(), null)
  const first = join('one')
  assert.equal(host(), first, 'the first one at home gets it')
  const second = join('two')
  assert.equal(run({ type: 'let-choose', tokenHash: 'one', targetPlayerId: guest }).code, 'not-from-afar')
  assert.equal(host(), first)
  run({ type: 'disconnect', tokenHash: 'one' })
  wait(30_000)
  assert.equal(host(), second, 'after 30 s it goes past the guest')
  run({ type: 'disconnect', tokenHash: 'two' })
  wait(30_000)
  assert.equal(host(), null, 'nobody else is at home')
  run({ type: 'disconnect', tokenHash: 'far:1' })
  run({ type: 'connect', tokenHash: 'far:1' })
  assert.equal(host(), null, 'also when the guest comes back')
  run({ type: 'connect', tokenHash: 'two' })
  assert.equal(host(), second)
  run({ type: 'leave', tokenHash: 'one' })
  run({ type: 'leave', tokenHash: 'two' })
  assert.equal(host(), null, 'everybody else left')
  const third = join('three')
  assert.equal(host(), third)
  run({ type: 'operator-remove', targetPlayerId: third })
  assert.equal(host(), null)
  assert.equal(run({ type: 'run-games', tokenHash: 'far:1' }).code, 'not-from-afar')
  assert.equal(run({ type: 'join', code: 'BCDF', tokenHash: 'far:1', far: true }).ok, false)
  assert.equal(host(), null)
})

test('the crown: 300 evenings of coming, going, handing on and playing, and no guest from far away ever has it', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const { run, join, wait, getState } = room({ seed })
    const random = mulberry32(seed * 31)
    const pick = list => list[Math.floor(random() * list.length)]
    let people = 0
    for (let n = 0; n < 80; n++) {
      const { players, stageNumber } = getState()
      const one = pick(players)
      const other = pick(players)
      const does = pick(['join', 'join', 'far', 'connect', 'disconnect', 'disconnect', 'leave', 'wait', 'let-choose', 'run-games', 'remove', 'start', 'skip', 'operator-remove'])
      if (does === 'join' || does === 'far') {
        if (players.length < 8) join(`${does}:${++people}`, does === 'far')
      } else if (does === 'wait') wait(pick([1_000, 11_000, 31_000]))
      else if (one) {
        const { tokenHash } = one
        const crown = players.find(({ id }) => id === getState().hostId)?.tokenHash ?? tokenHash
        if (does === 'let-choose') run({ type: does, tokenHash: crown, targetPlayerId: other.id })
        else if (does === 'remove') run({ type: 'remove-player', tokenHash: crown, targetPlayerId: other.id })
        else if (does === 'operator-remove') run({ type: does, targetPlayerId: other.id })
        else if (does === 'start') run({ type: 'start-game', tokenHash: pick([crown, tokenHash]), game: pick(games).id, stage: stageNumber })
        else if (does === 'skip') run({ type: 'skip', tokenHash, stage: stageNumber })
        else run({ type: does, tokenHash })
      }
      const state = getState()
      if (state.status === 'closed') break
      const host = state.players.find(({ id }) => id === state.hostId)
      assert.ok(!host?.far, `evening ${seed}, step ${n}: ${does}`)
      if (state.players.some(player => !player.far && player.connected)) assert.ok(host, `evening ${seed}, step ${n}: somebody at home can choose`)
      assert.ok(!state.game || !games.find(({ id }) => id === state.game.kind).needs?.includes('photos'), 'no family photos while the house is open')
    }
  }
})

test('somebody at home can still mark a guest as little, and the guest can be removed like anybody', async () => {
  const { phones, guests: [guest], state, evening } = await openHouse()
  assert.ok(phones[0].say({ type: 'set-little', targetPlayerId: guest.id, little: true }).ok)
  phones[0].say({ type: 'remove-player', targetPlayerId: guest.id })
  assert.ok(guest.isOut)
  assert.equal(state().players.length, 3)
  assert.deepEqual(evening.state().guests, [])
})
