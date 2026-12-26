import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { MAX_PASSES, PASS_MS, PASS_RE, createPasses, isHomeAddress } from './passes.mjs'
import { hashToken } from './http.mjs'
import { MAX_SEATS, createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'

const HOME = 'https://house.example.test/'
const [MOM, KID] = ['a'.repeat(32), 'b'.repeat(32)]
const [mom, kid, guest] = ['mom', 'kid', 'guest'].map(hashToken)

function fixture() {
  let time = 10_000
  const random = mulberry32(5)
  const open = () => createRoom({ now: time, random, packs: [makeKidsPack(), makeWordsPack()] })
  const room = open()
  const hub = createRoomHub({
    room, roomMeta: { address: 'https://games.example.test:8756/', code: room.getState().code, qr: [] },
    now: () => time, random, autoTimer: false,
  })
  const id = room.getState().id
  return {
    hub, room, id, state: () => room.getState(),
    advance(ms) { time += ms; hub.tick() },
    pass: (holder = MOM, runs = holder === MOM, inRoom = id) => hub.givePass(inRoom, holder, HOME, runs).pass,
  }
}

function connect(hub, tokenHash) {
  const [req, res] = [new EventEmitter(), new EventEmitter()]
  req.socket = res.socket = { writableLength: 0, setTimeout() {}, setNoDelay() {} }
  req.setTimeout = () => {}
  Object.assign(res, { writableLength: 0, writeHead() {}, flushHeaders() {}, write: () => true, end() { res.emit('close') }, destroy() { res.emit('close') } })
  assert.equal(hub.openPlayerStream(tokenHash, req, res).ok, true)
  return () => res.destroy()
}

test('a pass is a long secret for one room, works once, and not for long', () => {
  const f = fixture()
  const pass = f.pass()
  assert.match(pass, PASS_RE)
  assert.ok(Buffer.from(pass, 'base64url').length * 8 >= 128)
  assert.notEqual(f.pass(KID), f.pass(null))

  const joined = f.hub.joinWithPass(mom, pass)
  assert.deepEqual([joined.ok, joined.reply.home, joined.reply.rejoined, joined.reply.isHost], [true, HOME, false, true])
  assert.deepEqual(f.hub.joinWithPass(guest, pass), { ok: false, status: 404, code: 'wrong-pass' }, 'used')
  assert.deepEqual(f.hub.seatsOfHolders(), { [MOM]: joined.reply.playerId })

  const late = f.pass(KID)
  f.advance(PASS_MS)
  assert.equal(f.hub.joinWithPass(kid, late).code, 'wrong-pass')
  for (const odd of [undefined, null, '', 'ABCD', 1, {}, '__proto__', 'x'.repeat(32)]) assert.equal(f.hub.joinWithPass(kid, odd).code, 'wrong-pass')
  assert.equal(f.hub.givePass('another-room', MOM, HOME, true).code, 'stage-changed')
  assert.equal(f.state().players.length, 1)

  const open = f.pass(KID)
  f.hub.dispatch({ type: 'close', reason: 'test' })
  assert.equal(f.hub.joinWithPass(kid, open).code, 'room-closed')
  assert.equal(f.hub.givePass(f.id, MOM, HOME, true).code, 'room-closed')
  assert.deepEqual(f.hub.seatsOfHolders(), {})
})

test('only a few are open at once: one for each phone, and the oldest goes first', () => {
  let time = 0
  const passes = createPasses({ now: () => time })
  const first = passes.give('r', MOM, HOME)
  const again = passes.give('r', MOM, HOME)
  assert.equal(passes.look(first, 'r'), null)
  assert.equal(passes.look(again, 'r').holder, MOM)
  assert.equal(passes.look(again, 'r2'), null)
  const guests = Array.from({ length: MAX_PASSES }, () => passes.give('r', null, HOME))
  assert.equal(passes.look(again, 'r'), null)
  assert.ok(guests.every(pass => passes.look(pass, 'r')))
  assert.ok(!JSON.stringify([...passes.holders('r')]).includes(guests[0]))
})

test('it brings back the animal, the name and Little player when it can, and somebody who is in keeps the seat', () => {
  const f = fixture()
  const { code } = f.state()
  f.hub.join(guest, code, 'avatar-03')
  const joined = f.hub.joinWithPass(kid, f.pass(KID), { avatar: 'avatar-03', name: 'Kiddo', little: true })
  const me = () => f.state().players.find(player => player.tokenHash === kid)
  assert.equal(joined.ok, true)
  assert.notEqual(me().avatar, 'avatar-03')
  assert.deepEqual([me().name, me().little, joined.reply.isHost], ['Kiddo', true, false])

  const back = f.hub.joinWithPass(kid, f.pass(KID), { avatar: 'avatar-09', name: 'Other' })
  assert.deepEqual([back.reply.rejoined, back.reply.playerId], [true, joined.reply.playerId])
  assert.equal(me().name, 'Kiddo')
  assert.equal(f.state().players.length, 2)

  // Somebody who was sent out doesn't come back in with one, and a full room is full.
  f.hub.dispatch({ type: 'operator-remove', targetPlayerId: joined.reply.playerId, stage: f.state().stageNumber })
  assert.equal(f.hub.joinWithPass(kid, f.pass(KID)).code, 'player-removed')
  for (let n = f.state().players.length; n < MAX_SEATS; n++) assert.equal(f.hub.joinWithPass(hashToken('more' + n), f.pass(null)).ok, true)
  assert.equal(f.hub.joinWithPass(mom, f.pass()).code, 'room-full')
})

test('locked for 40 seconds with a second player in, a family phone is still the one that chooses', () => {
  const f = fixture()
  f.hub.join(guest, f.state().code, 'avatar-01')
  connect(f.hub, guest)
  const lion = f.state().players[0].id
  assert.equal(f.state().hostId, lion)
  const { playerId, isHost } = f.hub.joinWithPass(mom, f.pass()).reply
  assert.equal(isHost, true, 'second in, and chooses')
  const lock = connect(f.hub, mom)
  lock()
  // The guest's page says it's there the whole time.
  const { connectionId } = f.state().players[0]
  for (let s = 0; s < 40; s += 2) { f.advance(2_000); f.hub.here?.(guest, connectionId) }
  assert.equal(f.state().hostId, lion)
  connect(f.hub, mom)
  assert.equal(f.state().hostId, playerId)
})

test('the way back is only ever the address of a page', () => {
  for (const good of [HOME, 'https://house.example.test:8443/']) assert.equal(isHomeAddress(good), true)
  for (const bad of ['http://house.example.test/', 'https://house.example.test', 'https://u:p@house.example.test/', HOME + 'x', HOME + '?a', 'javascript:alert(1)', '', null, 1]) {
    assert.equal(isHomeAddress(bad), false, String(bad))
  }
})
