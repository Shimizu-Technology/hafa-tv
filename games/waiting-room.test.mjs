// The game stands still while the TV's page is gone.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { loadContent } from './content.mjs'
import { TV_WAIT_MS } from './live/world.mjs'
import { ROOM_IDLE_MS, createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'
import { mulberry32 } from './test-helpers.mjs'

const content = loadContent()

function listen(open) {
  const res = new EventEmitter()
  const views = []
  Object.assign(res, {
    writeHead() {}, flushHeaders() {},
    write(chunk) {
      const [, event, data] = String(chunk).match(/^event: (.*)\ndata: (.*)\n\n$/s)
      if (event === 'state') views.push(JSON.parse(data))
      return true
    },
    end() { res.writableEnded = true; res.emit('close') },
    destroy() { res.destroyed = true; res.emit('close') },
  })
  open(res)
  return { views, now: () => views.at(-1), cut: () => res.destroy() }
}

function playing({ waitsForTv = true } = {}) {
  let time = 1_000
  const random = mulberry32(5)
  const closed = []
  const hub = createRoomHub({ now: () => time, random, autoTimer: false, allAwayCloseMs: null, waitsForTv, onRoomClosed: reason => closed.push(reason) })
  hub.setRoom(createRoom({ now: time, random, packs: content.packs, avatars: content.avatars }))
  const tv = () => listen(res => hub.openScreenStream(null, res, { closeOnRoomClose: true }))
  let screen = tv()
  const phones = ['a', 'b'].map((token, i) => {
    hub.join(token, hub.getRoom().getState().code, content.avatars[i])
    return { token, ...listen(res => hub.openPlayerStream(token, null, res)) }
  })
  const connection = token => hub.getRoom().getState().players.find(player => player.tokenHash === token).connectionId
  const start = hub.dispatch({ type: 'operator-start', stage: hub.getRoom().getState().stageNumber })
  assert.ok(start.ok, start.code)
  return {
    hub, phones, closed,
    stage: () => hub.getRoom().getState().stageNumber,
    left: () => hub.getRoom().getState() && hub.getRoom().view({ role: 'tv' }, time).timeLeftMs,
    // Phones say that they're here, and time goes on in small steps.
    wait(ms) {
      for (const end = time + ms; time < end;) {
        time = Math.min(end, time + 250)
        for (const { token } of phones) if (hub.getRoom()) hub.here(token, connection(token))
        hub.tick()
      }
    },
    tvGone: () => screen.cut(),
    tvBack() { screen = tv(); return screen },
  }
}

test('no time goes by in a game while the TV loads its page again, and every phone hears it', () => {
  const game = playing()
  game.wait(500)
  const [stage, left] = [game.stage(), game.left()]
  assert.ok(left > 0)
  for (const seconds of [4, 6]) { // Twice.
    game.tvGone()
    for (const phone of game.phones) assert.equal(phone.now().tvLoading, true)
    game.wait(seconds * 1_000)
    assert.deepEqual([game.stage(), game.left()], [stage, left])
    const screen = game.tvBack()
    assert.deepEqual([screen.now().stageNumber, screen.now().timeLeftMs], [stage, left])
    for (const phone of game.phones) {
      assert.equal(phone.now().tvLoading, undefined)
      assert.equal(phone.now().timeLeftMs, left, 'its clock is right again')
    }
  }
  game.wait(left - 250)
  assert.equal(game.stage(), stage)
  game.wait(250)
  assert.notEqual(game.stage(), stage, 'and the round ends when it should')
})

test('a stream that stays away holds a game up only so long, and never the end of the room', () => {
  const game = playing()
  const [stage, left] = [game.stage(), game.left()]
  game.tvGone()
  game.wait(TV_WAIT_MS + left - 250)
  assert.equal(game.stage(), stage)
  game.wait(250)
  assert.notEqual(game.stage(), stage)
  game.hub.closeRoom('tv-silent')
  assert.deepEqual(game.closed, ['tv-silent'])
  for (const phone of game.phones) assert.equal(phone.now().status, 'closed')

  const idle = playing()
  idle.tvGone()
  idle.wait(3_000)
  idle.tvBack()
  idle.hub.dispatch({ type: 'remote-key', key: 'move' })
  idle.wait(ROOM_IDLE_MS - 250)
  assert.deepEqual(idle.closed, [])
  idle.wait(250)
  assert.deepEqual(idle.closed, ['idle-timeout'])
})

test('without waitsForTv, as in party mode, the game goes on by itself', () => {
  const game = playing({ waitsForTv: false })
  const [stage, left] = [game.stage(), game.left()]
  game.tvGone()
  assert.equal(game.phones[0].now().tvLoading, undefined)
  game.wait(left)
  assert.notEqual(game.stage(), stage)
})
