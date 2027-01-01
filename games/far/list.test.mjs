// What leaves the house, in every game there is. Nothing here names a game: a new one is in every test by itself, and
// fails until list.mjs says what may leave of it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ADDRESS, FAR_NAMES, HOME_NAMES, MODULES, PHOTOS, openHouse } from '../test-far.mjs'
import { createGames } from '../registry.mjs'
import { stepRoom } from '../room.mjs'
import { AT_HOME, GAMES, STAYS, entryOf } from './list.mjs'
import { drawingFrom, nameFor, phoneFrom, pictureFrom, replyFrom, screenFrom } from './pictures.mjs'

const games = [...createGames({ modules: MODULES }).values()]
const fromAfar = games.filter(game => entryOf(game) !== AT_HOME)
const onlyAtHome = games.filter(game => entryOf(game) === AT_HOME)
const enough = ({ min }) => ({ home: Math.max(2, min - 1), far: 2 })

test('every game is on the list, with what may leave or with AT_HOME', () => {
  for (const { id } of games) {
    assert.ok(Object.hasOwn(GAMES, id), `"${id}" isn't in games/far/list.mjs. Say there what of it may leave the house, or AT_HOME.`)
  }
  for (const { id, live } of fromAfar) assert.equal(Boolean(GAMES[id].scene), Boolean(live), `${id}: a live game needs its scene, and no other has one`)
})

test('a game with family photos never leaves, whatever the list says', () => {
  const withPhotos = games.filter(({ needs }) => needs?.includes('photos'))
  assert.ok(withPhotos.length > 0)
  for (const { id } of withPhotos) assert.equal(GAMES[id], AT_HOME, id)
  for (const id of Object.keys(GAMES)) assert.equal(entryOf({ id, needs: ['photos'] }), AT_HOME)
})

test('nor does a game with somebody in front of a camera', () => {
  for (const id of Object.keys(GAMES)) assert.equal(entryOf({ id, needs: [], body: { sit: true } }), AT_HOME)
})

const asSent = view => JSON.parse(JSON.stringify(view))

// Every path of `all` that isn't in `sent`, without the places in a list and the ids of players.
function missing(all, sent, path, found = new Set()) {
  if (sent === undefined) return found.add(path)
  if (all === null || typeof all !== 'object') {
    if (!path.endsWith('.name')) assert.deepEqual(sent, all, path)
    return found
  }
  for (const [name, one] of Object.entries(all)) {
    missing(one, sent?.[name], Array.isArray(all) || /^p\d+$/.test(name) ? `${path}[]` : name === 'panel' ? path : `${path}.${name}`, found)
  }
  return found
}

for (const game of fromAfar) {
  test(`${game.id}: every name it has is on the list or stays at home on purpose, and guests can play with that`, async () => {
    const stays = new Set([...STAYS, ...GAMES[game.id].stays])
    const forgotten = new Set()
    for (const seed of [1, 2, 3, 4]) {
      const house = await openHouse({ ...enough(game), seed, home: seed === 4 ? 6 : enough(game).home })
      const { hub, state, now } = house
      let seen = null
      const compare = () => {
        if (state() === seen) return
        seen = state()
        const names = nameFor(state(), false)
        const tv = asSent(hub.getRoom().view({ role: 'tv' }, now()))
        missing(tv, screenFrom(state(), tv, names), 'tv', forgotten)
        if (tv.drawing) missing(tv.drawing, drawingFrom(state(), tv), 'drawing', forgotten)
        for (const { id } of state().players) {
          const phone = asSent(hub.getRoom().view({ role: 'player', playerId: id }, now()))
          missing(phone, phoneFrom(state(), phone, names), 'phone', forgotten)
        }
      }
      const { dispatch } = hub
      hub.dispatch = command => {
        const { game: before, games: all } = state()
        const result = dispatch(command)
        const said = command.type === 'act' ? result.reply?.reply : result.reply
        if (result.ok && said && ['act', 'answer', 'draw-batch', 'draw-clear'].includes(command.type)) {
          missing(said, replyFrom(all.get(before.kind), command.type, result).reply ?? {}, 'replies', forgotten)
        }
        return result
      }
      // In two of the games somebody leaves in the middle and the owner skips, once or often.
      let steps = 0
      const onStep = () => {
        compare()
        steps += 1
        if (seed === 3 && steps === 20) house.phones.at(-1).say({ type: 'leave' })
        if (seed >= 3 && steps % (seed === 3 ? 150 : 40) === 0 && state()?.status === 'playing') {
          hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
          compare()
        }
      }
      await house.play(game.id, { onStep })
      if (game.live) {
        assert.ok(house.tv.scene, 'the TV had a scene')
        const live = { ...state(), status: 'playing', game: { kind: game.id, stage: 'playing' } }
        const sent = JSON.parse(pictureFrom(live, 'scene', JSON.stringify({ r: 1, t: 1, f: [], s: house.tv.scene })))
        missing(house.tv.scene, sent.s, 'scene', forgotten)
      } else if (seed < 3) assert.ok(house.guests.some(({ got }) => got.some(({ did }) => did?.ok)), 'a guest did something')
      assert.equal(house.guests[0].screen.status, 'results')
    }
    assert.deepEqual([...forgotten].filter(path => !stays.has(path)), [], 'Put these into games/far/list.mjs: what may leave, or under `stays`')
  })
}

// Every answer to every field: all the words, all the numbers, and for text some players and something made up.
function everyField(fields, players) {
  let all = [{}]
  for (const [name, { min, max, words, letters }] of Object.entries(fields)) {
    const values = letters ? ['everyone', 'made up', ...players.map(({ id }) => id)].filter(text => text.length <= letters)
      : words ?? Array.from({ length: max - min + 1 }, (_, n) => min + n)
    all = all.flatMap(one => values.map(value => ({ ...one, [name]: value })))
  }
  return all
}

// The two older games have no `actions`. A guest says these.
const OLDER = {
  answer: () => [0, 1, 2, 3].map(choice => ({ type: 'answer', choice })),
  'draw-batch': (state, id, view) => [{ type: 'draw-batch', seq: view.canvas?.expectedSeq ?? 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }],
  'draw-clear': () => [{ type: 'draw-clear' }],
}

for (const game of fromAfar) {
  test(`${game.id}: a guest gets every answer a phone at home would get, whatever they do`, async () => {
    const module = MODULES.find(({ manifest }) => manifest.id === game.id)
    const actions = module?.rules.actions ?? {}
    const ways = module
      ? Object.fromEntries(Object.entries(actions).map(([action, { fields }]) =>
        [action, ({ players }) => everyField(fields, players).map(given => ({ type: 'act', action, fields: given }))]))
      : Object.fromEntries(Object.entries(OLDER).filter(([type]) => type === 'answer' || game.id === 'draw'))
    const worked = new Set()
    const forgotten = new Set()
    for (const seed of [1, 2]) {
      const house = await openHouse({ ...enough(game), seed, howToMs: 0 })
      const { state, now } = house
      // Little ones have actions of their own.
      if (seed === 2) assert.ok(house.phones[0].say({ type: 'set-little', targetPlayerId: house.guests[0].id, little: true }).ok)
      let seen = null
      await house.play(game.id, {
        onStep() {
          if (state() === seen || state().status !== 'playing') return
          seen = state()
          // Only to look at the answer: the room itself goes on from where it was.
          for (const { id, tokenHash } of seen.players.filter(({ far }) => far)) {
            const view = house.hub.getRoom().view({ role: 'player', playerId: id }, now())
            for (const [name, commandsOf] of Object.entries(ways)) {
              for (const command of commandsOf(seen, id, view)) {
                const result = stepRoom(seen, { ...command, tokenHash, stage: seen.stageNumber }, now(), () => 0.5)
                if (!result.ok) continue
                worked.add(name)
                const said = command.type === 'act' ? result.reply?.reply : result.reply
                missing(asSent(said ?? {}), replyFrom(game, command.type, result).reply ?? {}, 'replies', forgotten)
              }
            }
          }
        },
      })
    }
    assert.deepEqual([...forgotten].filter(path => !GAMES[game.id].stays.includes(path)), [], 'Put these into `replies` in games/far/list.mjs, as what they are')
    // An action nobody got to would hide what it answers.
    assert.deepEqual([...worked].sort(), Object.keys(ways).filter(name => actions[name]?.from !== 'crown').sort())
  })
}

test('a live game that tells one phone alone something has that on the list, or stays at home', () => {
  for (const { id, live } of fromAfar) assert.equal(GAMES[id].note === true, Boolean(live?.note), id)
})

// Words that stand for everything at home that has no business far away.
const secretsOf = ({ state, phones }) => [
  ...HOME_NAMES, ADDRESS, new URL(ADDRESS).hostname, `"${state().code}"`, '"code"', '"qr"', 'token', '"options"', '"packs"', '"games"', '"little":true,"you"', '"viewer"',
  ...phones.map(({ connection }) => `"${connection}"`), ...PHOTOS.map(({ name }) => name).filter(Boolean),
]

for (const game of games) {
  test(`${game.id}: no name, letters or address from home is in a line that leaves`, async () => {
    const leaves = entryOf(game) !== AT_HOME
    const house = await openHouse({ ...enough(game), photos: PHOTOS, ...(leaves ? {} : { far: 1 }) })
    if (!leaves) {
      // It doesn't start while a guest is in. So the guest is away as it does, and comes back in the middle of it.
      house.guests[0].line(false)
      house.wait(11_000)
      if (game.needs?.includes('photos')) house.evening.close()
    }
    let steps = 0
    const from = house.lines.length
    await house.play(game.id, { onStep: () => { if (++steps === 4 && !leaves) house.guests[0].line(true) } })
    house.wait(3_000)
    const left = house.lines.join('\n')
    for (const word of secretsOf(house)) assert.ok(!left.includes(word), `${word} left the house`)
    if (leaves) {
      assert.ok(left.includes(FAR_NAMES[0]), 'their own names do')
      return
    }
    const during = house.lines.slice(from).join('\n')
    for (const word of ['"scene"', '"frame"', '"note"', '"panel"', `"${game.id}"`, game.title]) assert.ok(!during.includes(word), `${word} left the house`)
  })
}

test('"Show names" is for this evening: then the names are in the pictures, and gone again after', async () => {
  const house = await openHouse()
  const names = () => house.guests.at(-1).screen.players.map(({ name }) => name)
  assert.deepEqual(names(), [null, null, null, FAR_NAMES[0]])
  house.evening.showNames(true)
  assert.deepEqual(names(), [...HOME_NAMES.slice(0, 3), FAR_NAMES[0]])
  house.evening.showNames(false)
  assert.deepEqual(names(), [null, null, null, FAR_NAMES[0]])
  house.evening.showNames(true)
  house.evening.close()
  house.evening.open()
  assert.equal(house.evening.state().names, false)
  house.addGuest()
  assert.deepEqual(names(), [null, null, null, FAR_NAMES[1]])
})

// Somebody adds a field to a game and thinks of nothing.
const withSomethingNew = module => {
  const add = rule => (...args) => {
    const view = rule(...args)
    return view === null ? null : { ...view, brandNew: 'brand new', ...(view.durationMs ? { durationMs: { brandNew: 'brand new' } } : {}) }
  }
  const { tv, phone, scene } = module.rules
  return { ...module, rules: { ...module.rules, tv: add(tv), phone: add(phone), ...(scene ? { scene: add(scene) } : {}) } }
}

test('something new in a game stays at home by itself, also in a field that had something else before', async () => {
  const modules = MODULES.map(withSomethingNew)
  for (const game of fromAfar.filter(({ manifest }) => manifest)) {
    const house = await openHouse({ ...enough(game), modules, howToMs: 0 })
    await house.play(game.id)
    assert.ok(house.tv.bytes.includes('brand new'), `${game.id}: the TV has it`)
    assert.ok(!house.lines.join().includes('brand'), game.id)
  }
})

test('a new game nobody put on the list stays at home and waits until the guests are gone', async () => {
  const [known] = MODULES.filter(({ manifest }) => !manifest.needs.includes('photos') && manifest.kind === 'turns' && GAMES[manifest.id])
  const unknown = { ...known, manifest: { ...known.manifest, id: 'brandnew', title: 'Brand New' } }
  const house = await openHouse({ modules: [...MODULES, unknown] })
  const choose = () => house.hub.dispatch({ type: 'choose', game: 'brandnew' })
  const start = () => house.hub.dispatch({ type: 'operator-start', game: 'brandnew', stage: house.state().stageNumber })
  assert.equal(choose().code, 'needs-far')
  house.evening.remove(house.evening.state().guests[0].id)
  assert.ok(choose().ok)
  // It was chosen before the next guest came in.
  house.addGuest()
  assert.equal(start().code, 'needs-far')
  house.evening.remove(house.evening.state().guests[0].id)
  assert.ok(start().ok)
  assert.ok(!house.lines.join().includes('Brand New'))
})

for (const game of onlyAtHome) {
  test(`${game.id}: only the living room can play it, so it doesn't start while a guest is in, from no button`, async () => {
    const house = await openHouse({ home: 4, photos: PHOTOS })
    const { hub, state, phones } = house
    const starts = [
      () => {
        const chosen = hub.dispatch({ type: 'choose', game: game.id })
        return chosen.ok ? hub.dispatch({ type: 'operator-start', game: game.id, stage: state().stageNumber }) : chosen
      },
      () => phones[0].say({ type: 'start-game', game: game.id, stage: state().stageNumber }),
      () => phones[0].say({ type: 'start-game', game: game.id, stage: state().stageNumber, known: true }),
    ]
    for (const start of starts) assert.equal(start().code, 'needs-far')
    assert.equal(hub.getRoom().view({ role: 'tv' }, house.now()).setup.games.find(({ id }) => id === game.id).why, 'far')

    house.evening.remove(house.evening.state().guests[0].id)
    if (game.needs?.includes('photos')) {
      // With family photos it isn't about who's in: not as long as the house is open.
      for (const start of starts) assert.equal(start().code, 'needs-far')
      house.evening.close()
      assert.ok(starts[0]().ok)
      assert.deepEqual(house.evening.open(), { ok: true, waits: true })
      const before = house.lines.length
      house.wait(5_000)
      assert.equal(house.evening.state().phase, 'waiting')
      assert.equal(house.lines.length, before, 'nobody far away hears of it')
      phones[0].say({ type: 'stop-game', game: game.id, stage: house.state().stageNumber })
      house.wait(1_000)
      assert.equal(house.evening.state().phase, 'open')
      for (const start of starts) assert.equal(start().code, 'needs-far')
      return
    }
    assert.ok(starts[0]().ok)
    // Somebody let in during it waits for the next one.
    const late = house.addGuest()
    assert.equal(late.waits, 'home')
    assert.equal(late.screen, null)
    phones[0].say({ type: 'stop-game', game: game.id, stage: house.state().stageNumber })
    house.wait(1_000)
    assert.equal(late.screen.status, 'lobby')
  })
}

test('a game against the computer, for a guest who came in at the end: who played, how it went, and no word about them', async () => {
  const house = await openHouse({ home: 1, far: 0, howToMs: 0 })
  await house.play('splash')
  const { id } = house.phones[0]
  const guest = house.addGuest()
  house.wait(100)
  const { status, againstComputer, moment, standings } = guest.screen
  assert.deepEqual([status, againstComputer, moment.ids], ['results', true, [id]])
  assert.match(moment.text, /computer/)
  assert.deepEqual(standings.map(one => one.id), [id])
  assert.equal(Object.hasOwn(guest.me, 'againstComputer'), false, 'once is enough')

  const two = await openHouse({ home: 2, far: 1, howToMs: 0 })
  await two.play('splash')
  assert.equal(two.guests[0].screen.againstComputer, undefined, 'only then')
})

for (const game of fromAfar) {
  test(`${game.id}: while it stands still a guest sees that it’s paused and who’s there, and nothing else`, async () => {
    for (const choosing of [false, true]) {
      const house = await openHouse({ ...enough(game), howToMs: 0 })
      const { hub, state, now } = house
      assert.ok(hub.dispatch({ type: 'operator-play', game: game.id, stage: state().stageNumber }).ok)
      assert.ok(hub.dispatch({ type: 'operator-pause', game: game.id, ...(choosing ? { choosing } : {}) }).ok)
      const names = nameFor(state(), false)
      const tv = asSent(hub.getRoom().view({ role: 'tv' }, now()))
      const phone = asSent(hub.getRoom().view({ role: 'player', playerId: house.guests[0].id }, now()))
      const { screen, me } = house.guests[0]
      assert.deepEqual([Object.keys(screen).sort(), screen.status], [['players', 'seatsMax', 'stageNumber', 'status'], 'paused'])
      assert.deepEqual([Object.keys(me).sort(), me.status], [['stageNumber', 'status', 'you'], 'paused'])
      assert.deepEqual([screen, me], [asSent(screenFrom(state(), tv, names)), asSent(phoneFrom(state(), phone, names))])
      assert.ok(tv.paused && phone.paused)
      if (game.live) assert.equal(pictureFrom(state(), 'frame', '{"r":1,"t":1,"f":[]}'), null)
      assert.ok(hub.dispatch({ type: 'operator-go-on', game: game.id }).ok)
      assert.deepEqual([house.guests[0].screen.status, house.guests[0].me.status], ['playing', 'playing'])
    }
  })
}

test('what the views have about a pause and the end of an evening stays at home on purpose', () => {
  for (const name of ['tv.paused', 'tv.leaving', 'tv.leavingInMs', 'tv.phone', 'phone.paused', 'phone.leaving']) assert.ok(STAYS.includes(name), name)
})
