// The evening belongs to the living room: what a phone that leaves may change, when it's all over, and choosing another
// game while one is on. The real room with the real games, and a clock that only the test moves.

import assert from 'node:assert/strict'
import test from 'node:test'
import { HOUSE } from './house-camera.mjs'
import { MAX_ROUND_STEPS, openRound } from './live/world.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { AWAY_MS, LEAVING_MS, NOBODY_MS, createRoom } from './room.mjs'
import { WAIT_MS, clockOf, dueAt } from './standstill.mjs'
import { newCamera, PEOPLE } from './test-body.mjs'
import { mulberry32 } from './test-helpers.mjs'

const { modules } = await loadModules([MODULES_DIR])
const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }
const CAMERA = { rev: 'abcdefgh', name: 'iPad', doing: 'ready' }
const MINUTE = 60_000

function evening({ players = 1, camera = CAMERA, howToMs = 0 } = {}) {
  const random = mulberry32(7)
  let now = 1_000
  let joined = 0
  const room = createRoom({ now, random, packs: [PACK], modules, howToMs })
  const state = () => room.getState()
  const does = command => room.dispatch(command, now)
  const must = command => {
    const result = does(command)
    assert.ok(result.ok, `${command.type}: ${result.code}`)
    return result
  }
  const t = {
    room, state, does, must,
    wait(ms) { now += ms; does({ type: 'tick' }) },
    join() { const id = `p${++joined}`; must({ type: 'join', code: state().code, tokenHash: id, avatar: DEFAULT_AVATARS[joined] }); return id },
    lock: id => must({ type: 'disconnect', tokenHash: id }),
    unlock: id => must({ type: 'connect', tokenHash: id }),
    tv: () => room.view({ role: 'tv' }, now),
    phone: id => room.view({ role: 'player', tokenHash: id }, now),
    camera: () => room.view({ role: 'camera' }, now),
    play: (id, game) => must({ type: 'start-game', tokenHash: id, game, stage: state().stageNumber, known: true }),
    house: (action, fields = {}) => does({ type: 'house-act', stage: state().stageNumber, action, fields }),
    over: outcome => must({ type: 'world', stage: state().stageNumber, outcome }),
    skip: () => does({ type: 'operator-skip', stage: state().stageNumber }),
    toResults() {
      for (let i = 0; i < 60 && state().status === 'playing'; i++) {
        if (state().game.state?.stopping) t.over({ why: 'stopped', quiet: false, result: null })
        else if (!t.skip().ok) t.wait(5_000)
      }
      assert.equal(state().status, 'results')
    },
    // The house's camera is on, and somebody has found their place.
    inFront(game) {
      t.play(state().hostId, game)
      must({ type: 'house-act', stage: state().stageNumber, action: 'camera', fields: { on: 'yes' } })
      if (state().game.state.step === 'ready') t.skip()
      assert.equal(state().game.state.step, 'meet')
      t.skip()
    },
  }
  if (camera) must({ type: 'house-camera', camera })
  for (let i = 0; i < players; i++) t.join()
  return t
}
const ROUND = { bubbles: { why: 'done', quiet: false, result: { score: 12, each: [12, 0] } }, pier: { why: 'done', quiet: false, cleared: 9, of: 12, hits: 3, kinds: [[3, 4], [3, 4], [3, 4]] } }

for (const game of ['bubbles', 'pier']) {
  test(`${game}: the only phone locks while somebody plays in front of the camera, and nothing happens on the TV`, () => {
    const t = evening()
    t.inFront(game)
    const { stageNumber } = t.state()
    const before = t.tv()
    t.lock('p1')
    t.wait(2 * MINUTE)
    const now = t.tv()
    assert.deepEqual([now.status, now.stageNumber, now.panel.step], ['playing', stageNumber, before.panel.step])
    assert.deepEqual([now.paused, now.leaving, now.players[0].away], [undefined, undefined, false])

    // The round is over. Two hands up, or OK on the remote, and the next one begins without any phone.
    t.over(ROUND[game])
    assert.equal(t.tv().panel.step, 'rest')
    t.wait(10_000)
    assert.ok(t.house('again').ok)
    assert.notEqual(t.tv().panel.step, 'rest')
    t.skip()
    assert.ok(t.tv().canSkip)
    assert.ok(t.skip().ok)
    assert.notEqual(t.tv().panel.step, 'rest')

    // And the phone comes back to what it had: no joining again, and it chooses at once.
    t.unlock('p1')
    assert.equal(t.phone('p1').you.isHost, true)
    assert.ok(t.does({ type: 'skip', tokenHash: 'p1', stage: t.state().stageNumber }).ok)
  })
}

test('after a game in front of the camera the remote starts the next one, with every phone away', () => {
  const t = evening()
  t.inFront('bubbles')
  t.lock('p1')
  t.wait(MINUTE)
  t.must({ type: 'operator-play', game: 'splat', stage: t.state().stageNumber })
  t.must({ type: 'operator-start', game: 'splat', stage: t.state().stageNumber })
  t.toResults()
  const { setup } = t.tv()
  assert.equal(setup.games.find(({ id }) => id === 'splat').ok, true)
  assert.equal(setup.games.find(({ id }) => id === 'canoe').ok, false, 'that one needs a phone')
  t.must({ type: 'operator-start', game: 'splat', stage: t.state().stageNumber })
})

test('the last phone leaves for good: the one in front of the house’s camera plays on, and without that camera it ends', () => {
  const t = evening()
  t.inFront('bubbles')
  t.must({ type: 'leave', tokenHash: 'p1' })
  assert.deepEqual([t.tv().status, t.tv().panel.step], ['playing', 'play'])
  t.over(ROUND.bubbles)
  t.toResults()
  assert.equal(t.tv().moment.title, 'Best: 12 bubbles!')

  const alone = evening({ camera: null })
  alone.play('p1', 'bubbles')
  alone.must({ type: 'leave', tokenHash: 'p1' })
  assert.equal(alone.tv().endReason, 'everyone-left')
})

// Plays the live window that's open to its end with what the house's camera sees, and says why it ended.
function finishWindow(t, poseAt) {
  const round = openRound(t.state(), 1)
  assert.ok(round)
  for (let tick = 0; tick < MAX_ROUND_STEPS; tick++) {
    const outcome = round.step({ [HOUSE]: { more: poseAt(tick), moreMs: 0, button: 0 } })
    if (outcome) {
      if (outcome.why === 'again') {
        const { f: [, [, hold]] } = JSON.parse(round.frame(round.tick).json)
        assert.equal(hold, 30, 'the repeat ring fills after one second')
      }
      t.over(outcome)
      return outcome.why
    }
  }
  assert.fail('The live window did not end')
}

// These two go on for as long as somebody asks for another round, and end when nobody does.
function playForAsLongAsTheyLike(t, rounds) {
  if (t.state().game.state.step === 'ready') assert.ok(t.skip().ok)
  const camera = newCamera()
  const stand = camera(PEOPLE.stand)
  const arms = camera(PEOPLE.up())

  assert.equal(finishWindow(t, () => stand), 'done', 'calibrate with the house camera')
  for (let round = 1; round <= rounds; round++) {
    assert.equal(finishWindow(t, () => stand), 'done', `round ${round} reaches rest`)
    if (round < rounds) assert.equal(finishWindow(t, tick => tick < 8 ? stand : arms), 'again', 'one hands-up hold starts another round')
  }
  assert.equal(finishWindow(t, () => stand), 'enough', 'the rest times out if nobody asks for another round')
}
const ENDLESS = { lantern: 2, shapes: 7 }

test('every game in front of the camera can be played with nobody’s phone in the room', () => {
  for (const { manifest } of modules.filter(({ manifest }) => !manifest.needs.includes('photos') && (manifest.body || manifest.id === 'pier'))) {
    const t = evening({ players: 0 })
    t.must({ type: 'operator-play', game: manifest.id, stage: t.state().stageNumber })
    t.must({ type: 'house-act', stage: t.state().stageNumber, action: 'camera', fields: { on: 'yes' } })
    if (ENDLESS[manifest.id]) playForAsLongAsTheyLike(t, ENDLESS[manifest.id])
    else t.toResults()
    assert.deepEqual([t.tv().status, t.tv().endReason], ['results', 'completed'], manifest.id)
  }
})

test('a thumb game waits for its only player, says so, and goes on where it was', () => {
  const t = evening()
  t.play('p1', 'canoe')
  for (let i = 0; i < 20 && t.state().game.state.step === 'ready'; i++) t.wait(1_000)
  const { stageNumber } = t.state()
  t.lock('p1')
  t.wait(AWAY_MS)
  assert.equal(t.tv().paused, 'away')
  const { timeLeftMs } = t.tv()
  t.wait(WAIT_MS - 1)
  assert.deepEqual([t.tv().status, t.tv().stageNumber, t.tv().paused, t.tv().timeLeftMs], ['playing', stageNumber, 'away', timeLeftMs])
  t.unlock('p1')
  assert.deepEqual([t.tv().paused, t.tv().stageNumber], [undefined, stageNumber])

  // Nobody comes back: the points so far, and ten minutes after the phone went the photos are back.
  t.lock('p1')
  t.wait(AWAY_MS + WAIT_MS)
  assert.deepEqual([t.tv().status, t.tv().endReason, t.tv().paused], ['results', 'too-few-players', undefined])
  t.wait(NOBODY_MS - WAIT_MS - LEAVING_MS)
  assert.equal(t.tv().leaving, true)
  t.wait(LEAVING_MS)
  assert.equal(t.state().closeReason, 'idle-timeout')
})

test('a thumb in a camera game is a phone that’s needed, until somebody plays in front of the camera again', () => {
  const t = evening()
  t.play('p1', 'bubbles')
  const thumbs = evening()
  thumbs.play('p1', 'pier')
  thumbs.must({ type: 'act', tokenHash: 'p1', stage: thumbs.state().stageNumber, action: 'thumb', fields: {} })
  thumbs.lock('p1')
  thumbs.wait(AWAY_MS)
  assert.equal(thumbs.tv().paused, 'away')
  t.lock('p1')
  t.wait(AWAY_MS)
  assert.equal(t.tv().paused, undefined)
})

test('a game for two or more, and one phone goes dark: it waits for that one too, and ends nothing for the other', () => {
  const t = evening({ players: 2 })
  t.play('p1', 'charades')
  t.lock('p2')
  t.wait(AWAY_MS + MINUTE)
  assert.deepEqual([t.tv().status, t.tv().paused], ['playing', 'away'])
  t.unlock('p2')
  assert.deepEqual([t.tv().status, t.tv().paused], ['playing', undefined])
})

test('one phone of several leaves a phone game: it goes on for the others', () => {
  const t = evening({ players: 2 })
  t.play('p1', 'canoe')
  t.lock('p1')
  t.wait(MINUTE)
  assert.deepEqual([t.tv().status, t.tv().paused], ['playing', undefined])
})

test('no evening ends while a round is on, however long nobody taps', () => {
  const t = evening()
  t.inFront('bubbles')
  for (let round = 0; round < 3; round++) {
    t.wait(16 * MINUTE)
    assert.deepEqual([t.tv().status, t.tv().leaving, t.room.nextDeadline()], ['playing', undefined, null])
    t.over(ROUND.bubbles)
    t.wait(10_000)
    assert.ok(t.house('again').ok)
  }
  // The time starts when the game is over, and not with the last tap before it.
  t.toResults()
  t.wait(NOBODY_MS - LEAVING_MS - 1)
  assert.equal(t.tv().leaving, undefined)
})

test('a forgotten evening ends, phones or not, and the TV says so first. A key and a tap stay, and the camera stays off', () => {
  const t = evening({ players: 1 })
  const nearly = () => {
    t.wait(NOBODY_MS - LEAVING_MS)
    const { leaving, leavingInMs, phone } = t.tv()
    assert.deepEqual([leaving, leavingInMs, phone, t.phone('p1').leaving], [true, LEAVING_MS, true, true])
    assert.deepEqual(t.camera(), { viewer: 'camera', status: 'waiting' }, 'nobody wants the camera outside a game')
    assert.equal(t.house('camera', { on: 'yes' }).code, 'not-now')
  }
  nearly()
  t.must({ type: 'remote-key', key: 'move' })
  assert.equal(t.tv().leaving, undefined)
  nearly()
  t.must({ type: 'stay', tokenHash: 'p1' })
  assert.equal(t.tv().leaving, undefined)
  t.lock('p1')
  t.wait(NOBODY_MS - LEAVING_MS)
  assert.deepEqual([t.tv().leaving, t.tv().phone], [true, undefined], 'no phone to tap on')
  t.wait(LEAVING_MS)
  assert.equal(t.state().closeReason, 'idle-timeout')
})

test('what’s due after a wait is due for the game too, whatever parts of a millisecond the clocks have', () => {
  const random = mulberry32(3)
  const clocks = [[23184.901368740044, 107948.43196458595], ...Array.from({ length: 5_000 }, () => [random() * 1e6, random() * 1e7])]
  const early = clocks.filter(([still, due]) => {
    const state = { pause: null, still }
    return clockOf(state, dueAt(state, due)) < due
  })
  assert.deepEqual(early, [])
  assert.equal(dueAt({ pause: null, still: 0 }, 1_234.5), 1_234.5)
})

test('a phone whose line comes and goes keeps no evening alive, and one that’s opened again does', () => {
  const t = evening()
  for (let i = 0; i < 5; i++) {
    t.lock('p1')
    t.wait(5_000)
    t.unlock('p1')
    t.wait(MINUTE)
  }
  t.lock('p1')
  t.wait(NOBODY_MS - LEAVING_MS - 5 * (MINUTE + 5_000))
  assert.equal(t.tv().leaving, true)
  t.unlock('p1')
  assert.equal(t.tv().leaving, undefined)
})

test('another game, whatever is on: everybody comes along, and what somebody saw too late stops nothing', () => {
  const t = evening({ players: 2 })
  t.inFront('pier')
  const seen = t.state().stageNumber
  t.over(ROUND.pier) // The round goes on while somebody reads the question.
  // `now` is a second press, on the screen before it.
  const now = (type, game, who) => {
    t.must({ type, game, ...who, stage: t.state().stageNumber })
    assert.equal(t.tv().game, game)
  }
  t.must({ type: 'operator-play', game: 'splat', stage: seen })
  assert.deepEqual([t.tv().before.game, t.tv().status, t.state().players.length], ['splat', 'lobby', 2])
  assert.equal(t.does({ type: 'operator-play', game: 'canoe', stage: seen }).code, 'stage-changed', 'somebody else asked at the same moment')
  assert.equal(t.tv().before.game, 'splat')
  now('operator-play', 'splat')
  assert.equal(t.does({ type: 'operator-play', game: 'year', stage: t.state().stageNumber }).code, 'needs-photos')
  assert.deepEqual([t.tv().game, t.state().settings.chosen], ['splat', 'splat'], 'what can’t be played stops nothing')
  t.must({ type: 'operator-play', game: 'fake', stage: t.state().stageNumber })
  assert.deepEqual([t.tv().before.game, t.tv().setup.games.find(({ id }) => id === 'fake').why], ['fake', 'players'], 'who’s missing is asked for there')
  t.must({ type: 'operator-play', game: 'fake', stage: t.state().stageNumber })
  assert.equal(t.tv().status, 'lobby')
  now('operator-play', 'splat')

  // The phone that chooses does the same. Nobody else may.
  assert.equal(t.does({ type: 'play-game', tokenHash: 'p2', game: 'canoe', stage: t.state().stageNumber }).code, 'not-host')
  assert.equal(t.does({ type: 'list-games', tokenHash: 'p2' }).code, 'not-host')
  assert.ok(t.must({ type: 'list-games', tokenHash: 'p1' }).reply.games.length > 20)
  t.must({ type: 'play-game', tokenHash: 'p1', game: 'canoe', stage: t.state().stageNumber })
  assert.equal(t.tv().before.game, 'canoe')
  now('play-game', 'canoe', { tokenHash: 'p1' })
  // And from the results, or with nothing on at all.
  t.toResults()
  t.must({ type: 'operator-play', game: 'splat', stage: t.state().stageNumber })
  assert.equal(t.tv().game, 'splat')
})

test('a pause stops the game’s clock and nothing else, for every kind of game', () => {
  for (const game of ['quick', 'match', 'draw', 'charades']) {
    const t = evening({ players: 2 })
    t.play('p1', game)
    t.wait(1_000)
    const { timeLeftMs, stageNumber } = t.tv()
    t.must({ type: 'operator-pause', game })
    assert.equal(t.tv().paused, 'asked')
    t.wait(4 * MINUTE)
    assert.deepEqual([t.tv().timeLeftMs, t.tv().stageNumber], [timeLeftMs, stageNumber], game)
    t.must({ type: 'pause-game', tokenHash: 'p1', game }) // Twice is once.
    t.must({ type: 'go-on', tokenHash: 'p1', game })
    assert.deepEqual([t.tv().paused, t.tv().timeLeftMs, t.tv().stageNumber], [undefined, timeLeftMs, stageNumber], game)
    t.wait(timeLeftMs)
    assert.notEqual(t.tv().stageNumber, stageNumber, game)
  }
  const t = evening()
  t.inFront('bubbles')
  assert.equal(t.does({ type: 'operator-pause', game: 'pier' }).code, 'not-now', 'it names the game')
  t.must({ type: 'operator-pause', game: 'bubbles' })
  // Another game or the end of it need nobody to go on first. The next round does.
  assert.equal(t.tv().canSkip, false)
  assert.equal(t.skip().ok, false)
  t.must({ type: 'operator-play', game: 'pier', stage: t.state().stageNumber })
  assert.deepEqual([t.tv().before.game, t.tv().paused], ['pier', undefined])
  t.must({ type: 'operator-play', game: 'bubbles', stage: t.state().stageNumber })
  t.must({ type: 'operator-pause', game: 'bubbles' })
  t.must({ type: 'operator-stop', game: 'bubbles', stage: t.state().stageNumber })
  assert.deepEqual([t.tv().status, t.tv().paused], ['lobby', undefined])
})

test('somebody looks at the games on the TV: the game waits, and is where it was', () => {
  const t = evening()
  t.inFront('bubbles')
  const { stageNumber } = t.state()
  t.must({ type: 'operator-pause', game: 'bubbles', choosing: true })
  const tv = t.tv()
  assert.deepEqual([tv.status, tv.stage, tv.paused, tv.title, tv.panel], ['playing', 'choosing', 'choosing', 'Bubble Pop', undefined])
  assert.ok(tv.setup.games.length > 20)
  t.must({ type: 'operator-go-on', game: 'bubbles' })
  assert.deepEqual([t.tv().paused, t.tv().stageNumber, t.tv().panel.step], [undefined, stageNumber, 'play'])
})

// What everybody could send, in any game. The room has to refuse all of it by itself: nothing here asks a game.
const PLAYS = [
  { type: 'answer', choice: 0 }, { type: 'draw-batch', seq: 1, ops: [{ op: 'start', color: 0, points: [[1, 1]] }] }, { type: 'draw-clear' },
  { type: 'act', action: 'again', fields: {} }, { type: 'act', action: 'thumb', fields: {} }, { type: 'act', action: 'vote', fields: { player: 'p2' } },
  { type: 'skip' }, { type: 'skip-drawing' }, { type: 'continue' },
]
for (const choosing of [false, true]) {
  test(`${choosing ? 'somebody looks at the games' : 'paused'}: no tap, no hands and no skip does anything, and the pause stays`, () => {
    for (const [game, howToMs] of [['match', 0], ['match', 15_000], ['draw', 0], ['likely', 0], ['bubbles', 0]]) {
      const t = evening({ players: 3, howToMs })
      if (game === 'bubbles') t.inFront(game)
      else t.must({ type: 'operator-play', game, stage: t.state().stageNumber })
      if (game === 'bubbles') { t.over(ROUND.bubbles); t.wait(10_000); assert.equal(t.tv().panel.step, 'rest') }
      if (game === 'match' && !howToMs) {
        while (t.tv().stage !== 'question') t.wait(1_000)
        for (const id of ['p2', 'p3']) for (const choice of [0, 1, 2, 3]) t.does({ type: 'answer', tokenHash: id, stage: t.state().stageNumber, choice })
      }
      t.must({ type: 'operator-pause', game, ...(choosing ? { choosing } : {}) })
      const { game: before, stageNumber: stage } = t.state()
      for (const play of PLAYS) for (const id of ['p1', 'p2']) assert.equal(t.does({ ...play, tokenHash: id, stage }).ok, false, `${game}: ${play.type}`)
      assert.equal(t.house('again').ok, false)
      assert.equal(t.skip().ok, false)
      assert.equal(t.does({ type: 'operator-continue', game }).ok, false)
      assert.deepEqual([t.state().game, t.state().stageNumber, t.tv().paused], [before, stage, choosing ? 'choosing' : 'asked'], game)
      t.must({ type: 'operator-go-on', game })
      assert.deepEqual([t.state().game, t.tv().paused], [before, undefined], game)
    }
  })
}

test('somebody leaves while the TV shows the games: the round may go on to its next step, and the games stay', () => {
  const t = evening({ players: 2 })
  t.play('p1', 'match')
  while (t.tv().stage !== 'question') t.wait(1_000)
  for (const choice of [0, 1, 2, 3]) t.does({ type: 'answer', tokenHash: 'p1', stage: t.state().stageNumber, choice })
  const { stageNumber } = t.state()
  t.must({ type: 'operator-pause', game: 'match', choosing: true })
  t.must({ type: 'leave', tokenHash: 'p2' })
  assert.ok(t.state().stageNumber > stageNumber, 'nobody is left to wait for')
  assert.equal(t.tv().stage, 'choosing')
  const { timeLeftMs } = (t.must({ type: 'operator-pause', game: 'match' }), t.must({ type: 'operator-go-on', game: 'match' }), t.tv())
  assert.ok(timeLeftMs > 0)
})

test('the camera goes off or on while it’s paused: the room knows, and it stays paused', () => {
  const t = evening()
  t.inFront('bubbles')
  t.over(ROUND.bubbles)
  t.must({ type: 'operator-pause', game: 'bubbles' })
  assert.ok(t.house('camera', { on: 'no' }).ok)
  assert.equal(t.tv().panel.camera, false)
  assert.ok(t.house('camera', { on: 'yes' }).ok)
  assert.deepEqual([t.tv().panel.camera, t.tv().paused], [true, 'asked'])
})

test('what waits for a phone goes on with the phone, and nobody can say otherwise', () => {
  const t = evening()
  t.play('p1', 'canoe')
  t.lock('p1')
  t.wait(AWAY_MS)
  assert.equal(t.tv().paused, 'away')
  assert.equal(t.does({ type: 'operator-go-on', game: 'canoe' }).code, 'not-now')
  assert.deepEqual([t.tv().paused, t.tv().canSkip, t.skip().ok], ['away', false, false])
  t.unlock('p1')
  assert.equal(t.tv().paused, undefined)
})

test('without the house’s camera the phone that is the camera is needed: it’s away, and the game waits for it', () => {
  const t = evening({ players: 2, camera: null })
  t.play('p1', 'bubbles')
  t.must({ type: 'act', tokenHash: 'p1', stage: t.state().stageNumber, action: 'camera', fields: { on: 'yes' } })
  if (t.state().game.state.step === 'ready') t.skip()
  assert.equal(t.state().game.state.camera, 'p1')
  t.lock('p2')
  t.wait(AWAY_MS)
  assert.deepEqual(t.tv().players.map(({ away, connected }) => [away, connected]), [[false, true], [false, true]], 'the other phone is no loss')
  t.lock('p1')
  t.wait(AWAY_MS)
  assert.deepEqual([t.tv().paused, t.tv().players[0].away, t.tv().players[0].connected], ['away', true, false])
  t.wait(WAIT_MS - 1)
  assert.equal(t.tv().status, 'playing')
  t.unlock('p1')
  assert.deepEqual([t.tv().paused, t.tv().players[0].away], [undefined, false])
})

test('every game on the phones ends with what there is when nobody takes the phones up again, and the games stay open', () => {
  for (const [game, players] of [['match', 1], ['draw', 2], ['canoe', 1], ['charades', 2]]) {
    const t = evening({ players })
    t.play('p1', game)
    for (let i = 1; i <= players; i++) t.lock(`p${i}`)
    t.wait(AWAY_MS + WAIT_MS - 1)
    assert.deepEqual([t.tv().status, t.tv().paused], ['playing', 'away'], game)
    t.wait(1)
    assert.deepEqual([t.tv().status, t.tv().endReason], ['results', 'too-few-players'], game)
    assert.match(t.tv().endMessage, / needs \d players?\.$/)
  }
})
