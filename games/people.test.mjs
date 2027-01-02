// The people of the house: where they're kept, who may change them, and that their names stay in the house.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hashToken } from './http.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { COLORS, EVENING_MS, MAX_PEOPLE, createPeople, createPeopleFile } from './people.mjs'
import { createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'
import { openHouse } from './test-far.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'

const NAMES = ['Zebedee', 'Yolanda', 'Xanthippe']
const written = NAMES.map((name, n) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little: n === 2 }))

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'people-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('written down once: a restart knows them, and nobody else on the machine reads the file', t => {
  const dir = folder(t)
  const reports = []
  const open = () => createPeople({ file: createPeopleFile(dir, event => reports.push(event)), now: () => 1_000 })
  const people = open()
  for (const [n, name] of NAMES.entries()) assert.deepEqual(people.add({ name, little: n === 2 }), { ok: true, person: `h${n}` })
  assert.deepEqual(people.list(), written, 'everybody gets an animal and a colour of their own')
  people.sat(['h0', 'h2', 'g0'], true)
  assert.deepEqual([open().list(), open().last(), open().tonight()], [written, ['h0', 'h2'], ['h0', 'h2', 'g0']])
  assert.equal(statSync(join(dir, 'people.json')).mode & 0o777, 0o600)
  assert.deepEqual(reports, [])
})

test('what is no person is not kept, and the house is full at twelve', () => {
  const people = createPeople({ now: () => 0 })
  for (const bad of [{}, { name: '' }, { name: '<b>' }, { name: 'x'.repeat(30) }, { name: 'Ok', avatar: 'dragon' }, { name: 'Ok', little: 'yes' }]) {
    assert.equal(people.add(bad).code, 'bad-person', JSON.stringify(bad))
  }
  for (let n = 0; n < MAX_PEOPLE; n++) assert.equal(people.add({ name: `Somebody ${n}` }).ok, true)
  assert.equal(people.add({ name: 'One more' }).code, 'house-full')
  assert.ok(people.list().every(({ colorSlot }) => colorSlot < COLORS))
  assert.equal(people.change('h1', { name: 'Somebody 0' }).code, 'name-taken')
  assert.equal(people.change('h1', { little: true }).ok, true)
  assert.equal(people.remove('h0').ok, true)
  assert.equal(people.remove('h0').code, 'unknown-person')
  assert.deepEqual(people.add({ name: 'One more' }), { ok: true, person: 'h0' }, 'the free place')
})

test('a few hours later nobody is in, and whoever played last is still known', () => {
  let now = 5_000
  const people = createPeople({ now: () => now })
  for (const name of NAMES) people.add({ name })
  people.sat(['h0', 'h1'], true)
  people.sat(['h1', 'h2'], false)
  now += EVENING_MS - 1
  assert.deepEqual(people.tonight(), ['h1', 'h2'])
  now += 1
  assert.deepEqual([people.tonight(), people.last()], [[], ['h0', 'h1']])
  people.sat(['h1'], false)
  people.remove('h1')
  assert.deepEqual([people.tonight(), people.last()], [[], ['h0']])
  now -= 60_000
  assert.deepEqual(people.tonight(), [], 'a clock that was put back')
})

test('a file that is broken, or can’t be written, says so without a name, and a change that isn’t kept isn’t one', t => {
  const dir = folder(t)
  const reports = []
  const open = () => createPeople({ file: createPeopleFile(dir, (...given) => reports.push(...given)), now: () => 1 })
  for (const text of ['{', '[]', 'null', JSON.stringify({ v: 1, people: [{ ...written[0], name: '<Zebedee>' }], tonight: { at: 0, in: [] }, last: [] }),
    JSON.stringify({ v: 1, people: [written[0], written[0]], tonight: { at: 0, in: [] }, last: [] }),
    JSON.stringify({ v: 1, people: written, tonight: { at: 0, in: ['x9'] }, last: [] })]) {
    writeFileSync(join(dir, 'people.json'), text)
    assert.deepEqual(open().list(), [], text)
  }
  assert.deepEqual(new Set(reports.splice(0)), new Set(['gamesPeopleFileKept']))
  const people = open()
  people.add({ name: NAMES[0] })
  chmodSync(dir, 0o500)
  assert.equal(people.add({ name: NAMES[1] }).code, 'not-saved')
  assert.deepEqual(people.list().map(({ name }) => name), [NAMES[0]])
  chmodSync(dir, 0o700)
  assert.deepEqual(new Set(reports), new Set(['gamesPeopleFileFailed']))
  assert.ok(!readFileSync(join(dir, 'people.json'), 'utf8').includes(NAMES[1]))
})

test('which games the house plays stays for good, and nothing wrong in the file gets past', t => {
  const dir = folder(t)
  let time = 5
  const open = () => createPeople({ file: createPeopleFile(dir), now: () => time })
  for (const game of ['sumo', 'bubbles', 'sumo']) open().plays(game)
  time += EVENING_MS
  assert.deepEqual(open().played(), { sumo: [2, 3], bubbles: [1, 2] })

  const path = join(dir, 'people.json')
  const kept = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...kept, played: { ...kept.played, 'NOT A GAME': [1, 1], golf: [0, 4], eels: 'x', ball: [1] } }), { mode: 0o600 })
  assert.deepEqual(open().played(), { sumo: [2, 3], bubbles: [1, 2] })
  delete kept.played
  writeFileSync(path, JSON.stringify(kept), { mode: 0o600 })
  assert.deepEqual(open().played(), {}, 'a file from before')
})

test('how far everybody is in a game stays for good, goes with its person, and nothing else gets in', t => {
  const dir = folder(t)
  const open = () => createPeople({ file: createPeopleFile(dir), now: () => 1_000 })
  const people = open(), far = level => ({ standard: { level, lost: [level, 2], best: [3200, 0, 1100] } })
  for (const name of NAMES) people.add({ name })
  assert.deepEqual(people.progress(), {})
  people.cameTo('lantern', { h0: far(4), h1: far(9), house: far(2) })
  people.cameTo('lantern', { h0: far(5) })
  people.cameTo('lantern', { h7: far(3), g0: far(3) }) // Nobody of the house.
  const now = { h0: { lantern: far(5) }, h1: { lantern: far(9) }, house: { lantern: far(2) } }
  assert.deepEqual([people.progress(), open().progress()], [now, now])
  people.remove('h1')
  people.add({ name: 'Nalu' })
  assert.equal(people.list().at(-1).person, 'h1', 'the same place')
  assert.deepEqual([people.progress().h1, open().progress().h1], [undefined, undefined])

  const file = JSON.parse(readFileSync(join(dir, 'people.json'), 'utf8'))
  const withProgress = progress => { writeFileSync(join(dir, 'people.json'), JSON.stringify({ ...file, progress })); return open() }
  for (const bad of [{ name: 'Kai' }, { level: -1 }, { level: 1.5 }, { level: '4' }, { best: Array(21).fill(1) }, { a: { b: { c: 1 } } }, [1], null, 4]) {
    const again = withProgress({ h0: { lantern: bad }, house: { lantern: far(2) } })
    assert.deepEqual([again.list().length, again.progress().h0?.lantern, again.progress().house], [3, undefined, { lantern: far(2) }], JSON.stringify(bad))
  }
  assert.deepEqual(withProgress(undefined).progress(), {}, 'a file from before there were levels')
})

test('with everybody of a full house at the last levels the file is as small as a server from before can read', t => {
  const dir = folder(t), people = createPeople({ file: createPeopleFile(dir), now: () => 1_700_000_000_000 })
  const one = { level: 99, lost: [99, 99], best: Array(20).fill(12_345) }
  for (let n = 0; n < MAX_PEOPLE; n++) people.add({ name: `Somebody ${n}` })
  people.cameTo('lantern', Object.fromEntries([...people.list().map(({ person }) => person), 'house'].map(who => [who, { easy: one, standard: one }])))
  assert.equal(Object.keys(people.progress()).length, MAX_PEOPLE + 1)
  assert.ok(statSync(join(dir, 'people.json')).size < 8 * 1024, statSync(join(dir, 'people.json')).size)
})

test('a full house in both games with levels, at the last ones and at both paces, is read back whole and still small', t => {
  const dir = folder(t), open = () => createPeople({ file: createPeopleFile(dir), now: () => 1_700_000_000_000 }), path = join(dir, 'people.json')
  const at = { level: 9_999, lost: [9_999, 99] }, best = { ...at, best: Array(20).fill(12_345) }
  const size = many => {
    const people = open()
    for (let n = people.list().length; n < many; n++) assert.ok(people.add({ name: `${'Å'.repeat(10)}${n}` }).ok)
    const all = [...people.list().map(({ person }) => person), 'house']
    people.sat(all.slice(0, 8), true)
    people.won(all.slice(0, 8))
    for (const game of readdirSync(new URL('./modules/', import.meta.url))) people.plays(game)
    people.cameTo('lantern', Object.fromEntries(all.map(who => [who, { easy: best, standard: best }])))
    people.cameTo('shapes', Object.fromEntries(all.map(who => [who, { easy: at, standard: at }])))
    assert.deepEqual(open().progress(), Object.fromEntries(all.map(who => [who, { lantern: { easy: best, standard: best }, shapes: { easy: at, standard: at } }])))
    assert.deepEqual([open().list().length, open().list()], [many, people.list()])
    return statSync(path).size
  }
  // 8 KB is what a server from before reads, for whoever goes back to one.
  const eight = size(8), full = size(MAX_PEOPLE)
  t.diagnostic(`eight: ${eight} bytes, ${MAX_PEOPLE}: ${full} bytes`)
  assert.ok(eight < 8 * 1024 && full < 16 * 1024 * 0.75, [eight, full].join())
})

test('the game played last is still known after a restart, however many there were before it', t => {
  const dir = folder(t)
  const open = () => createPeople({ file: createPeopleFile(dir), now: () => 5 })
  const people = open()
  for (let n = 1; n <= 70; n++) people.plays(`game-${n}`)
  const played = open().played()
  assert.deepEqual([Object.keys(played).length, played['game-70'], played['game-1']], [64, [1, 70], undefined])
})

test('medals stay for the evening, also over a restart, and go with it, with their person and with the switch', t => {
  const dir = folder(t)
  let time = 5
  const open = () => createPeople({ file: createPeopleFile(dir), now: () => time })
  for (const name of NAMES) open().add({ name })
  open().won(['h0', 'h1'])
  open().won(['h1'])
  open().sat(['h0'], true)
  assert.deepEqual(open().medals(), { h0: 1, h1: 2 })
  open().remove('h1')
  open().add({ name: 'Nalu' })
  assert.deepEqual(open().medals(), { h0: 1 }, 'whoever has that place now has none')
  time += EVENING_MS
  assert.deepEqual(open().medals(), {})
  open().won(['h0'])
  assert.deepEqual(open().medals(), { h0: 1 })
  assert.equal(open().countMedals(false).ok, true)
  assert.equal(open().medals(), null)
  open().countMedals(true)
  assert.deepEqual(open().medals(), {})
})

test('a list from a newer version is never written over: it stays beside, whole, and without a place for it nothing is written', t => {
  const dir = folder(t)
  const reports = []
  const open = () => createPeople({ file: createPeopleFile(dir, (...given) => reports.push(...given)), now: () => 1 })
  const beside = n => join(dir, `people.kept-${n}.json`)
  const newer = NAMES.map(name => JSON.stringify({ v: 2, people: [{ ...written[0], name, pronouns: 'they' }], tonight: { at: 0, in: [] }, last: [] }))
  for (const [i, text] of newer.entries()) {
    writeFileSync(join(dir, 'people.json'), text)
    const people = open()
    assert.deepEqual(people.list(), [])
    people.sat(['g0'], true)
    assert.equal(people.add({ name: 'Nalu' }).ok, true)
    for (let n = 0; n <= i; n++) assert.equal(readFileSync(beside(n + 1), 'utf8'), newer[n])
    assert.deepEqual(open().list().map(({ name }) => name), ['Nalu'])
  }
  for (let n = 1; n <= 9; n++) writeFileSync(beside(n), newer[0])
  writeFileSync(join(dir, 'people.json'), newer[1])
  const people = open()
  people.sat(['g0'], true)
  assert.equal(people.add({ name: 'Nalu' }).code, 'not-saved')
  assert.equal(readFileSync(join(dir, 'people.json'), 'utf8'), newer[1])
  assert.deepEqual(reports, ['gamesPeopleFileKept', 'gamesPeopleFileKept', 'gamesPeopleFileKept', 'gamesPeopleFileFailed'])
})

// A real hub with a room, and phones on made-up streams.
function house({ open = true } = {}) {
  let time = 10_000
  const random = mulberry32(5)
  const people = createPeople({ now: () => time })
  for (const [n, name] of NAMES.entries()) people.add({ name, little: n === 2 })
  const reports = []
  const newRoom = () => createRoom({ now: time, random, packs: [makeKidsPack(), makeWordsPack()], people: people.list(), tonight: people.tonight(), lastPlayed: people.last() })
  const hub = createRoomHub({ now: () => time, random, autoTimer: false, people, report: (...given) => reports.push(...given) })
  const begin = () => hub.setRoom(newRoom(), { address: 'https://games.example.test:8756/', code: 'none', qr: [] })
  if (open) begin()
  const state = () => hub.getRoom().getState()
  return {
    people, hub, reports, state, begin,
    later(ms) { time += ms },
    comes(name, { holder = 'a'.repeat(32), runs = true, ...given } = {}) {
      const { pass } = hub.givePass(state().id, holder, 'https://house.example.test/', runs)
      return hub.joinWithPass(hashToken(name), pass, given)
    },
    connect(name) {
      const [req, res] = [new EventEmitter(), new EventEmitter()]
      req.socket = res.socket = { setTimeout() {}, setNoDelay() {} }
      req.setTimeout = () => {}
      Object.assign(res, { writableLength: 0, writeHead() {}, flushHeaders() {}, write: () => true, end() { res.emit('close') }, destroy() { res.emit('close') } })
      const { ok, connectionId } = hub.openPlayerStream(hashToken(name), req, res)
      assert.equal(ok, true)
      return connectionId
    },
  }
}

test('the phone that runs games is nobody’s in such a house, and remembers whose it is', () => {
  const t = house()
  const first = t.comes('mom')
  assert.deepEqual([first.ok, first.reply.isHost, t.state().players.length, t.state().remotes.length], [true, true, 0, 1])
  // The page kept whose phone it was.
  const second = t.comes('dad', { holder: 'b'.repeat(32), person: 'h1' })
  assert.deepEqual([second.ok, t.state().players.map(({ name }) => name)], [true, ['Yolanda']])
  // Somebody else is them by now, or they're gone: then it's a remote, and not shut out.
  t.connect('dad')
  assert.equal(t.comes('other', { holder: 'c'.repeat(32), person: 'h1' }).ok, true)
  assert.equal(t.state().players.length, 1)
  assert.equal(t.comes('last', { holder: 'd'.repeat(32), person: 'h9' }).ok, true)
  assert.equal(t.state().remotes.length, 3)
  assert.deepEqual(Object.keys(t.hub.seatsOfHolders()).length, 4)
})

test('a phone that doesn’t run games is asked who it is only when somebody is in without one', () => {
  const t = house()
  const asks = (name, more) => t.comes(name, { holder: null, runs: false, ...more })
  assert.equal(asks('guest').ok, true)
  assert.equal(t.state().players[0].person, undefined)
  t.hub.people.come('h2')
  const { status, code, details } = asks('kid')
  assert.deepEqual([status, code, details], [409, 'who-are-you', { noPhone: [{ person: 'h2', name: 'Xanthippe', avatar: DEFAULT_AVATARS[2] }] }])
  assert.equal(asks('kid', { person: 'h2' }).ok, true)
  assert.deepEqual([t.state().noPhone.length, t.state().players[1].name, t.state().players[1].little], [0, 'Xanthippe', true])
  assert.equal(asks('kid').reply.rejoined, true, 'and never again')
  t.hub.people.come('guest')
  assert.equal(asks('other', { remote: true }).ok, true)
  assert.equal(t.state().remotes.length, 1)
})

test('from a phone only the one that chooses and runs games changes the list; the others can’t', () => {
  const t = house()
  t.comes('mom')
  t.comes('kid', { holder: null, runs: false, person: 'h2' })
  const [mom, kid] = ['mom', 'kid'].map(name => t.connect(name))
  const edit = (who, connection, ...given) => t.hub.editPeople(hashToken(who), connection, ...given)
  assert.equal(edit('kid', kid, 'add', { name: 'Kidname' }).code, 'not-host')
  t.hub.dispatch({ type: 'make-host', playerId: t.state().players[0].id, stage: t.state().stageNumber })
  assert.equal(edit('kid', kid, 'add', { name: 'Kidname' }).code, 'not-host', 'lent, and still no list of the house')
  const again = t.connect('mom')
  t.hub.playerCommand(hashToken('mom'), again, { type: 'take-crown', stage: t.state().stageNumber })
  if (t.state().hostId !== t.state().remotes[0].id) t.hub.dispatch({ type: 'run-games', tokenHash: hashToken('mom') })
  assert.equal(edit('mom', mom, 'add', { name: 'Nobody' }).ok, false, 'an old page')
  assert.equal(edit('mom', again, 'add', { name: 'Wilhelmina', little: false }).ok, true)
  assert.ok(t.hub.people.state().people.some(({ name, in: isIn }) => name === 'Wilhelmina' && isIn), 'and is in at once')
  assert.equal(edit('mom', again, 'change', { person: 'h2', name: 'Xan', avatar: DEFAULT_AVATARS[2], little: true }).ok, true)
  assert.equal(t.state().players[0].name, 'Xan')
  assert.equal(edit('mom', again, 'remove', { person: 'h2' }).ok, true)
  assert.deepEqual([t.state().players.length, t.state().remotes.length], [0, 2], 'their phone is nobody’s')
})

// Mom and dad, and mom knew all of it: in `ms` the last answer goes from the screen, and the game is hers.
function almostWon(ms) {
  const t = house({ open: false })
  const room = createRoom({ now: 10_000, random: mulberry32(5), packs: [makeKidsPack(), makeWordsPack()], people: t.people.list(), medals: t.people.medals() })
  let time = 10_000
  const does = command => assert.ok(room.dispatch(command, time).ok, command.type)
  for (const [n, name] of ['mom', 'dad'].entries()) does({ type: 'join', code: room.getState().code, tokenHash: hashToken(name), person: `h${n}` })
  does({ type: 'choose', game: 'match' })
  does({ type: 'operator-start', stage: room.getState().stageNumber })
  for (let tv = room.view({ role: 'tv' }, time); tv.stage !== 'reveal' || tv.questionNumber < tv.totalQuestions; tv = room.view({ role: 'tv' }, time)) {
    const { stageNumber: stage, game } = room.getState()
    if (tv.stage === 'question') does({ type: 'answer', tokenHash: hashToken('mom'), stage, choice: game.question.answerIndex })
    time = room.stepEndsAt()
    does({ type: 'tick' })
  }
  t.hub.setRoom(room, { address: 'https://games.example.test:8756/', code: 'none', qr: [] })
  t.later(room.stepEndsAt() - 10_000 - ms)
  assert.deepEqual([t.state().status, t.people.medals()], ['playing', {}])
  return t
}

test('a change of the list that comes just when a game is over doesn’t take away the medal for it', () => {
  for (const change of [people => people.edit('change', { person: 'h2', name: 'Xan' }), people => people.edit('remove', { person: 'h2' })]) {
    const t = almostWon(0)
    assert.ok(change(t.hub.people).ok)
    assert.deepEqual([t.state().status, t.people.medals(), t.state().medals], ['results', { h0: 1 }, { h0: 1 }])
  }
})

test('nor does one that is being written down while the game ends', () => {
  for (const [does, change] of [
    ['change', people => people.edit('change', { person: 'h2', name: 'Xan' })],
    ['remove', people => people.edit('remove', { person: 'h2' })],
    ['countMedals', people => people.countMedals(true)],
  ]) {
    const t = almostWon(5)
    const write = t.people[does]
    t.people[does] = (...given) => { // Writing takes its time, and the end falls into it.
      t.later(10)
      return write(...given)
    }
    assert.ok(change(t.hub.people).ok)
    t.hub.tick()
    assert.deepEqual([t.state().status, t.people.medals(), t.state().medals], ['results', { h0: 1 }, { h0: 1 }], does)
  }
})

test('somebody leaves with their phone: they aren’t in tonight any more, also in the next room', () => {
  const t = house()
  t.comes('dad', { person: 'h1' })
  assert.deepEqual(t.people.tonight(), ['h1'])
  assert.equal(t.hub.playerCommand(hashToken('dad'), t.connect('dad'), { type: 'leave' }).ok, true)
  assert.deepEqual([t.state().players.length, t.people.tonight()], [0, []])
})

test('with the games closed the family page says who’s in, and the next room has them', () => {
  const t = house({ open: false })
  assert.equal(t.hub.people.come('h1').ok, true)
  assert.equal(t.hub.people.come('guest').ok, true)
  assert.equal(t.hub.people.come('h11').code, 'unknown-person')
  t.hub.people.go('h11')
  t.begin()
  assert.deepEqual(t.state().noPhone.map(({ person }) => person), ['h1', 'g0'])
  t.hub.people.go('g0')
  t.hub.dispatch({ type: 'close', reason: 'test' })
  assert.deepEqual(t.hub.people.state().people.filter(one => one.in).map(({ person }) => person), ['h1'], 'the evening goes on')
  t.begin()
  assert.deepEqual(t.state().noPhone.map(({ person }) => person), ['h1'])
})

test('nothing that is reported or said no with has a name of the house', () => {
  const t = house()
  t.comes('mom')
  t.hub.people.come('h0')
  const answers = [
    t.hub.people.come('h11'), t.hub.people.edit('add', { name: 'Zebedee' }), t.hub.people.edit('change', { person: 'h0', name: 'Yolanda' }),
    t.hub.people.edit('remove', { person: 'h11' }), t.hub.people.edit('add', { name: 'Xanthippe!!' }),
  ]
  assert.ok(answers.every(({ ok }) => !ok))
  // `state` is the whole room, for the server alone (sendRoomResult in http.mjs, and control-link.mjs, send the rest).
  const said = JSON.stringify([answers.map(({ state, ...sent }) => sent), t.reports])
  for (const name of NAMES) assert.ok(!said.includes(name), name)
})

// What leaves the house, whole: openHouse keeps every line for the program at the socket.
test('a guest from off the island never gets a name of the house, not even while names are shown', async () => {
  const t = await openHouse({ home: 3, far: 2, people: written, names: true })
  const does = command => assert.equal(t.hub.dispatch(command).ok, true, command.type)
  for (const person of ['h0', 'h1']) does({ type: 'operator-in', person })
  does({ type: 'operator-guest' })
  // One of them has a phone, which was a player's before.
  assert.equal(t.phones[0].say({ type: 'be', person: 'h2' }).ok, true)
  for (const game of ['fake', 'match', 'draw']) {
    does({ type: 'operator-open', game })
    await t.play(game)
    does({ type: 'operator-out', person: 'h1' })
    does({ type: 'operator-in', person: 'h1' })
  }
  does({ type: 'people', people: [{ ...written[0], name: 'Zebulon' }, ...written.slice(1)] })
  const sent = t.lines.join('\n')
  assert.ok(t.guests.every(({ got }) => got.length > 10))
  for (const name of [...NAMES, 'Zebulon']) assert.ok(!sent.includes(name), name)
  for (const field of ['"person":', '"people":[{"person"', '"before"', '"noPhone"', '"remote"']) assert.ok(!sent.includes(field), field)
  assert.ok(t.state().players.some(({ name }) => name === 'Xanthippe'), 'who is there, at home')
  assert.deepEqual(t.problems.filter(one => typeof one !== 'string'), [])
})
