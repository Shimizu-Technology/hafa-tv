// The three songs, played by the real sound of a browser into memory: how loud they are, that nothing is cut off, that the
// band is as long as the dance, and that the melody one hears is the one that's written, and in its key.
// Skipped where there is no Chrome. SONGS=<folder> keeps them as files to listen to, and prints the numbers.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { openBrowser } from '../../test-browser.mjs'
import { INTRO, SONGS } from './moves.mjs'
import { lengthOf } from './rules.mjs'

const RATE = 44_100
const code = readFileSync(new URL('screen.js', import.meta.url), 'utf8')
const { music } = (() => { let game; runInNewContext(code, { HafaBody: { add(_, all) { game = all } } }); return game })()
const NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b']

test('the notes: every bar is full, in its key, and as long as the dance', () => {
  music.songs.forEach((song, i) => {
    const { name, bpm, slots } = SONGS[i]
    assert.deepEqual([song.name, song.bpm], [name, bpm])
    const bars = (INTRO + slots.reduce((sum, [, beats]) => sum + beats, 0)) / 4
    assert.deepEqual([song.form.length, song.lead.length, song.chords.split(' ').length], [bars, bars, bars], name)
    for (const line of [...song.lead, ...Object.values(song.second)]) assert.equal(line.split(' ').reduce((sum, word) => sum + Number(word.split('.')[1]), 0), 8, `${name}: ${line}`)
    const key = song.key.split(' ')
    for (const { note, lead, at } of music.notesOf(i)) {
      if (!lead) continue
      const letter = NAMES[note % 12]
      // A minor goes home over E major, which has a g sharp.
      assert.ok(key.includes(letter) || (letter === 'g#' && song.chords.split(' ')[Math.floor(at / 4)] === 'E'), `${name}: ${letter} in bar ${at / 4}`)
    }
  })
})

// How loud one pitch is in a short piece of sound (Goertzel).
function loudAt(data, from, to, hz) {
  const turn = 2 * Math.cos(2 * Math.PI * hz / RATE)
  let [one, two] = [0, 0]
  for (let i = from; i < to; i++) [one, two] = [data[i] + turn * one - two, one]
  return Math.sqrt(Math.max(0, one * one + two * two - turn * one * two)) / (to - from) * 2
}

const dB = value => Math.round(200 * Math.log10(Math.max(value, 1e-6))) / 10

function save(path, data) {
  const file = Buffer.alloc(44 + data.length * 2)
  file.write('RIFF', 0); file.writeUInt32LE(36 + data.length * 2, 4); file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22); file.writeUInt32LE(RATE, 24)
  file.writeUInt32LE(RATE * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(data.length * 2, 40)
  data.forEach((value, i) => file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + i * 2))
  writeFileSync(path, file)
}

test('the sound of them', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const page = await browser.page({ width: 400, height: 300, url: 'about:blank' })
  await page.run(`window.HafaBody = { add(_, all) { window.game = all } }; ${code}; true`)
  const render = async (song, seconds, only) => {
    const text = await page.run(`(async () => {
      const { notesOf, songs, createBand } = game.music
      const audio = new OfflineAudioContext(1, ${Math.round(seconds * RATE)}, ${RATE})
      const band = createBand(audio, audio.destination)
      while (!band.tune(${song})) { /* One instrument after the other. */ }
      const beat = 60 / songs[${song}].bpm
      // A second ahead, as on the TV.
      const notes = notesOf(${song}).filter(one => ${only})
      const ahead = until => { while (notes.length > 0 && notes[0].at * beat < until + 1) { const one = notes.shift(); band.play(one, one.at * beat, beat) } }
      ahead(0)
      for (let second = 1; second < ${Math.floor(seconds)}; second++) audio.suspend(second).then(() => { ahead(second); audio.resume() })
      const bytes = new Uint8Array((await audio.startRendering()).getChannelData(0).buffer)
      let text = ''
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768))
      return btoa(text)
    })()`)
    const bytes = Buffer.from(text, 'base64')
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
  }
  for (const [i, { name, bpm }] of SONGS.entries()) {
    const beat = 60 / bpm
    const all = await render(i, lengthOf(i) / 1000, 'true')
    if (process.env.SONGS) save(join(process.env.SONGS, `${name}.wav`), all)
    const peak = all.reduce((most, value) => Math.max(most, Math.abs(value)), 0)
    const loud = (from, to) => Math.sqrt(all.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((sum, value) => sum + value * value, 0) / ((to - from) * RATE))
    const bars = Array.from({ length: music.songs[i].form.length }, (_, bar) => dB(loud(bar * 4 * beat, (bar + 1) * 4 * beat)))
    // Where the sound is: a TV's small speakers have little below 150 Hz.
    const parts = { bass: [45, 150], middle: [150, 1200], bright: [1200, 5000], air: [5000, 14000] }
    const share = Object.fromEntries(Object.entries(parts).map(([part, [low, high]]) => {
      let power = 0
      for (let hz = low; hz < high; hz *= 1.05) for (let s = 6; s < 60; s += 9) power += loudAt(all, Math.round(s * RATE), Math.round((s + 0.2) * RATE), hz) ** 2 * hz
      return [part, power]
    }))
    const most = Math.max(...Object.values(share))
    // The melody alone, note by note: is the loudest pitch around it the written one?
    const alone = await render(i, lengthOf(i) / 1000, 'one.lead')
    const leads = music.notesOf(i).filter(({ lead, long }) => lead && long > 0.4)
    const wrong = leads.filter(({ at, note, long }) => {
      const [from, to] = [Math.round((at * beat + 0.03) * RATE), Math.round((at * beat + Math.min(0.3, long * beat)) * RATE)]
      const near = [-2, -1, 0, 1, 2].map(off => loudAt(alone, from, to, music.hertz(note + off)))
      return near.indexOf(Math.max(...near)) !== 2
    })
    const inBand = await render(i, lengthOf(i) / 1000, '!one.lead')
    const rms = data => Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length)
    if (process.env.SONGS) {
      console.log(name, `${(lengthOf(i) / 1000).toFixed(1)} s, peak ${dB(peak)} dBFS, RMS ${dB(rms(all))}, melody ${dB(rms(alone))}, the band ${dB(rms(inBand))}; bars ${bars.join(' ')}`)
      console.log('  spectrum', Object.entries(share).map(([part, power]) => `${part} ${Math.round(100 * Math.log10(power / most)) / 10} dB`).join(', '), `; wrong notes ${wrong.length} of ${leads.length}`)
    }
    assert.ok(peak < 0.7, `${name}: the loudest moment is ${peak}`)
    assert.ok(peak > 0.25, `${name} is too quiet: ${peak}`)
    assert.ok(Math.min(...bars) > Math.max(...bars) - 12, `${name}: a bar that's nearly silent, ${bars}`)
    assert.ok(Math.abs(all.at(-1)) < 0.001, `${name} has faded away at the end`)
    assert.equal(wrong.length, 0, `${name}: these sound like another note: ${wrong.map(({ at, note, long }) => `${NAMES[note % 12]} at ${at}, ${long}`)}`)
  }
})
