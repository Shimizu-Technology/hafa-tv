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
  now = run(player, card, { from: now.ms - 1_500, at: now.at, seconds: 1 })
  assert.ok(Math.abs(now.all.at(-1).heard - now.ms) < 60)
})

test('when everything stands still, so do the band and the dancer, and both go on from there', () => {
  const card = soundCard()
  const player = createPlayer(card.Context, () => false)
  let now = run(player, card, { seconds: 10 })
  const before = now.ms
  now = run(player, card, { from: now.ms, at: now.at, seconds: 4, isStill: true })
  assert.equal(card.level, 0)
  const count = card.played.length
  assert.ok(now.all.every(({ heard }) => heard === before))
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
