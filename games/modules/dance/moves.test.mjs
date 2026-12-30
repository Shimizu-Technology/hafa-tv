// The moves themselves: arms can reach them, two people never meet, everything is shown before it counts, and the dancer on
// the TV does what the rules expect.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { CENTRES } from '../../body/body.mjs'
import { FIRST_POSE, INTRO, MOVES, SONGS, poseAt } from './moves.mjs'
import { isFlipped, judgedAt, planOf } from './rules.mjs'

let game
runInNewContext(readFileSync(new URL('screen.js', import.meta.url), 'utf8'), { HafaBody: { add(_, all) { game = all } } })
const onTv = game.moves

test('the TV has the same moves in the same order', () => {
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(onTv.MOVES), plain(MOVES))
  assert.deepEqual(plain(onTv.PLANS), SONGS.map(({ slots }) => slots))
  for (let id = 0; id < MOVES.length; id++) for (const flip of [0, 1]) for (const two of [false, true]) for (let beat = -1; beat < 9; beat += 0.13) {
    const [ours, theirs] = [poseAt(id, beat, flip, two), onTv.poseAt(id, beat, flip, two)]
    ours.forEach((value, i) => assert.ok(Math.abs(value - theirs[i]) < 1e-9, `${MOVES[id][0]} at ${beat}`))
  }
})

test('in the middle of a move the dancer is just where the rules look for it, for one and for two', () => {
  SONGS.forEach((_, song) => {
    for (const people of [1, 2]) for (let place = 0; place < people; place++) for (const slot of planOf(song)) {
      for (let beat = slot.from; beat < slot.to - 0.6; beat += 0.27) {
        const want = poseAt(slot.id, beat - slot.from, isFlipped(slot, place, people), people === 2)
        onTv.danceAt(song, beat, place, people).forEach((value, i) => assert.ok(Math.abs(value - want[i]) < 1e-9, `${song}, beat ${beat}`))
      }
    }
  })
})

test('whenever somebody is judged, the dancer on the TV has its hands where the rules look for them', () => {
  SONGS.forEach((_, song) => {
    const plan = planOf(song)
    for (const people of [1, 2]) for (let place = 0; place < people; place++) {
      let looks = 0
      for (let beat = 0; beat < plan.at(-1).to; beat += 0.05) {
        const n = judgedAt(plan, beat)
        if (n < 0) continue
        looks += 1
        const want = poseAt(plan[n].id, beat - plan[n].from, isFlipped(plan[n], place, people), people === 2)
        const shown = onTv.danceAt(song, beat, place, people)
        for (const i of [0, 2]) assert.ok(Math.hypot(want[i] - shown[i], want[i + 1] - shown[i + 1]) < 1, `song ${song}, beat ${beat.toFixed(2)}: ${Math.hypot(want[i] - shown[i], want[i + 1] - shown[i + 1]).toFixed(0)} apart`)
      }
      assert.ok(looks > 20 * plan.length, 'and that is most of the song')
    }
  })
})

test('an arm reaches every pose, and nothing leaps between two of them', () => {
  for (let id = 0; id < MOVES.length; id++) {
    let before = null
    for (let beat = 0; beat <= 8; beat += 0.05) {
      const pose = poseAt(id, beat)
      for (const [x, y, side] of [[pose[0], pose[1], -37], [pose[2], pose[3], 37]]) assert.ok(Math.hypot(x - side, y) < 118, `${MOVES[id][0]} at ${beat}`)
      if (before) pose.slice(0, 6).forEach((value, i) => assert.ok(Math.abs(value - before[i]) < 20, `${MOVES[id][0]} at ${beat}`))
      before = pose
    }
  }
})

test('the dancer moves smoothly, elbows too, from the first beat to the last', () => {
  SONGS.forEach(({ bpm, slots }, song) => {
    let before = null
    for (let beat = 0; beat < INTRO + slots.reduce((sum, [, beats]) => sum + beats, 0); beat += bpm / 3600) {
      const joints = onTv.jointsOf(onTv.danceAt(song, beat, 0, 1), 0, beat, false)
      if (before) joints.forEach(([x, y], i) => assert.ok(Math.hypot(x - before[i][0], y - before[i][1]) < 24, `song ${song}, joint ${i} leaps at ${beat.toFixed(1)}`))
      before = joints
    }
  })
})

test('two people never reach or step over the middle between them', () => {
  const room = (CENTRES[2][1] - CENTRES[2][0]) / 2 / 125 * 100
  for (let id = 0; id < MOVES.length; id++) for (const flip of [0, 1]) for (let beat = 0; beat < 8; beat += 0.1) {
    const [left, , right, , sway] = poseAt(id, beat, flip, true)
    assert.ok(Math.max(Math.abs(left + sway), Math.abs(right + sway)) < room - 30, `${MOVES[id][0]} at ${beat}`)
  }
})

test('a song has a quiet start, known moves in its chorus, and ends in a pose', () => {
  for (const [song, { name, slots }] of SONGS.entries()) {
    const plan = planOf(song)
    assert.equal(plan[0].from, INTRO)
    assert.ok(plan.at(-1).id >= FIRST_POSE && plan.slice(0, -1).every(({ id }) => id < FIRST_POSE))
    // The next one is on the TV for at least 8 beats before it counts, and a short one has been danced already.
    plan.forEach((slot, n) => {
      if (slot.to - slot.from < 8) assert.ok(plan.slice(0, n).some(({ id, from, to }) => id === slot.id && to - from === 8), `${name}: a short move nobody knows yet`)
    })
    assert.ok(new Set(slots.map(([id]) => id)).size < slots.length - 3, `${name}: moves come back`)
  }
  assert.ok(new Set(SONGS.flatMap(({ slots }) => slots.map(([id]) => id)).filter(id => id < FIRST_POSE)).size >= 14)
})
