// The clock of the dance, with a sound card that does what the test says: the picture goes by what one hears, both stand
// still together, and without any sound the dance goes on by the round's own clock.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

let game
runInNewContext(readFileSync(new URL('screen.js', import.meta.url), 'utf8'), { HafaBody: { add(_, all) { game = all } } })
const { createPlayer, notesOf, songs } = game.music

function soundCard({ state = 'running', allows = true } = {}) {
  const card = { played: [], stopped: 0, level: 0, asked: 0, closed: false }
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {} })
  const node = more => ({ connect() {}, disconnect() {}, ...more })
  card.Context = class {
    constructor() { Object.assign(this, { state, currentTime: 0, sampleRate: 8000, destination: {} }); card.audio = this }
    resume() { card.asked += 1; if (allows) this.state = 'running'; return Promise.resolve() }
    close() { card.closed = true; return Promise.resolve() }
    createGain() {
      const gain = param()
      if (!card.master) { card.master = gain; gain.setTargetAtTime = to => { card.level = to } }
      return node({ gain })
    }
    createDelay() { return node({ delayTime: param() }) }
    createWaveShaper() { return node({}) }
    createBuffer(_, length) { return { duration: length / 8000, getChannelData: () => new Float32Array(length) } }
    createBufferSource() { return node({ playbackRate: param(), start(at) { card.played.push(at) }, stop(at) { if (at < this.until) card.stopped += 1; this.until ??= at } }) }
  }
  return card
}

// 60 pictures a second. `sound` and `round` say how quickly their clocks go.
function run(player, card, { from = 0, seconds, at = 0, sound = 1, round = 1, song = 0, isStill = false }) {
  const all = []
  let ms = from
  for (let n = 0; n < seconds * 60; n++) {
    at += 1000 / 60
    if (card.audio?.state === 'running') card.audio.currentTime += sound / 60
    if (!isStill) ms += round * 1000 / 60
    all.push({ ms, at, heard: player.follow(song, ms, isStill, at) })
  }
  return { all, ms, at }
}

test('the notes are handed over early, each once, and on their beat', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => false)
  const { all } = run(player, card, { from: -3_000, seconds: 80 })
  const notes = notesOf(0)
  assert.equal(card.played.length, notes.length)
  const beat = 60 / songs[0].bpm
  const start = card.played[0] - notes[0].at * beat
  card.played.forEach((when, i) => assert.ok(Math.abs(when - start - notes[i].at * beat) < 0.03, `note ${i}`))
  assert.ok(all.every(({ ms, heard }) => Math.abs(ms - heard) < 60))
  assert.equal(card.level, 1)
})

test('the picture goes by the sound, and the sound only bends a little towards the round', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => false)
  const first = run(player, card, { seconds: 5 })
  // The round's clock runs 0.5 % slower than the sound card: together they stay, without a note twice.
  const { all } = run(player, card, { from: first.ms, at: first.at, seconds: 60, round: 0.995 })
  assert.ok(all.every(({ ms, heard }) => Math.abs(ms - heard) < 100))
  assert.equal(card.stopped, 0, 'no note was cut off')
  for (let i = 1; i < all.length; i++) assert.ok(all[i].heard > all[i - 1].heard, 'the dancer never goes back')
})

test('a stutter of the round moves no dancer, and a long stop lets the band begin again at the right place', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => false)
  let now = run(player, card, { seconds: 6 })
  now = run(player, card, { from: now.ms - 200, at: now.at, seconds: 0.5 })
  assert.ok(now.all.every(({ ms, heard }) => heard - ms > 150), 'it still goes by the sound')
  const before = now.all.at(-1).heard
  now = run(player, card, { from: now.ms - 1_500, at: now.at, seconds: 3 })
  assert.ok(Math.abs(now.all.at(-1).heard - now.ms) < 60)
  assert.ok(now.all.every(({ heard }) => heard >= before), 'the dancer waits, and never goes back')
})

test('when no more frames come, nothing more is handed over, the band fades, and both take up again where the round is then', () => {
  for (const gone of [0, 3_000]) { // The server stopped too, or went on without this TV.
    const card = soundCard()
    const player = createPlayer(card.Context, () => false)
    let now = run(player, card, { seconds: 10 })
    now = run(player, card, { from: now.ms, at: now.at, seconds: 0.6, round: 0 })
    const [count, before] = [card.played.length, now.all.at(-1).heard]
    assert.equal(card.level, 0)
    now = run(player, card, { from: now.ms, at: now.at, seconds: 2.4, round: 0 })
    assert.equal(card.played.length, count, 'not one more note')
    assert.ok(now.all.every(({ heard }) => heard === before), 'the dancer waits')
    now = run(player, card, { from: now.ms + gone, at: now.at, seconds: 3 })
    assert.equal(card.level, 1)
    assert.ok(card.played.length > count)
    assert.ok(Math.abs(now.all.at(-1).heard - now.ms) < 60, `${now.all.at(-1).heard - now.ms} ms off`)
    now.all.forEach(({ heard }, i) => assert.ok(heard >= (now.all[i - 1]?.heard ?? before), 'never back'))
  }
})

test('after a cut no note is played a second time, however far the two clocks were apart, and a new round has them all again', () => {
  for (const song of songs.keys()) {
    const card = soundCard()
    const player = createPlayer(card.Context, () => false)
    const beat = 60_000 / songs[song].bpm
    let at = 0
    // The band ahead of the round, or with it, and the server gone too, or only the way to this TV.
    for (const round of [0.97, 1]) for (const cut of [1, 3, 20]) for (const gone of [0, cut * 1000]) {
      let ms = -500
      const played = new Map()
      const during = (seconds, speed) => {
        for (let n = 0; n < seconds * 60; n++) {
          const count = card.played.length
          const now = run(player, card, { song, from: ms, at, seconds: 1 / 60, round: speed })
          ;({ ms, at } = now)
          for (const when of card.played.slice(count)) {
            const note = Math.round((now.all[0].heard + (when - card.audio.currentTime) * 1000) / beat * 4)
            played.set(note, [...played.get(note) ?? [], when])
          }
        }
      }
      const before = card.played.length
      during(8, round)
      const all = notesOf(song).filter(note => note.at * beat > 100 && note.at * beat < 7_000).length
      assert.ok(card.played.length - before >= all, `a new round of song ${song}: ${card.played.length - before} of ${all} notes`)
      during(cut, 0)
      ms += gone
      during(4, round)
      for (const [note, times] of played) {
        assert.ok(Math.max(...times) - Math.min(...times) < 0.1, `song ${song}, clock ${round}, ${cut} s: beat ${note / 4} at ${times.map(time => time.toFixed(2))}`)
      }
    }
  }
})

test('a round whose clock is slower or quicker than the sound is caught up bit by bit, and the dancer never goes back or leaps', () => {
  for (const round of [0.975, 1.025]) {
    const card = soundCard()
    const player = createPlayer(card.Context, () => false)
    const { all } = run(player, card, { seconds: 70, round })
    all.slice(1).forEach(({ heard, ms }, i) => {
      const step = heard - all[i].heard
      assert.ok(step > 0 && step < 40, `${round}: ${step.toFixed(0)} ms in one picture, at ${ms.toFixed(0)}`)
      assert.ok(Math.abs(ms - heard) < 200, `${round}: ${(ms - heard).toFixed(0)} ms off`)
    })
    assert.equal(card.stopped, 0, 'no note was cut off')
  }
})

test('when everything stands still, so do the band and the dancer, and both go on from there', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => false)
  let now = run(player, card, { seconds: 10 })
  const before = now.ms
  now = run(player, card, { from: now.ms, at: now.at, seconds: 4, isStill: true })
  assert.equal(card.level, 0)
  const count = card.played.length
  assert.ok(now.all.every(({ heard }) => heard === now.all[0].heard && Math.abs(heard - before) < 40), 'not one step')
  now = run(player, card, { from: now.ms, at: now.at, seconds: 2 })
  assert.equal(card.level, 1)
  assert.ok(Math.abs(now.all.at(-1).heard - (before + 2_000)) < 60)
  assert.ok(card.played.length > count)
})

test('sound that is turned off is quiet, and the dance goes on', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => true)
  const { all } = run(player, card, { seconds: 3 })
  assert.equal(card.level, 0)
  assert.ok(Math.abs(all.at(-1).heard - 3_000) < 60)
})

test('without sound, before a key was pressed or with a sound card that hangs, the round\'s clock leads', () => {
  const none = run(createPlayer(null, () => false), {}, { seconds: 2 })
  assert.ok(none.all.every(({ ms, heard }) => ms === heard))
  const asleep = soundCard({ state: 'suspended', allows: false })
  const waiting = run(createPlayer(asleep.Context, () => false), asleep, { seconds: 3 })
  assert.ok(waiting.all.every(({ ms, heard }) => ms === heard))
  assert.ok(asleep.asked >= 3 && asleep.asked < 8, 'it asks now and then')
  const stuck = soundCard()
  const player = createPlayer(stuck.Context, () => false)
  let now = run(player, stuck, { seconds: 3 })
  now = run(player, stuck, { from: now.ms, at: now.at, seconds: 3, sound: 0 })
  assert.equal(now.all.at(-1).heard, now.ms)
  player.close()
  assert.ok(stuck.closed)
})
