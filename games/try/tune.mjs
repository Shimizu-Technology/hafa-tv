// The music and the sounds of a game with the storybook look, played by code: no recording and nobody else's work in it.
//
//   node games/try/tune.mjs bowling        writes tune.mp3 and sounds.mp3 of games/modules/bowling/, and says where each clip is
//
// Needs ffmpeg with libmp3lame, and only for this. The instruments are below, and SCORES has what each game plays.
// A tune goes on for a second past both ends of its loop, so the seam can't be heard: `tune` in the game's screen.js.

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RATE = 44_100
const TAU = Math.PI * 2
const MODULES = fileURLToPath(new URL('../modules/', import.meta.url))

let seed = 7
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 }
const noise = () => random() * 2 - 1
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
// 'C#5' in Hz.
const pitch = name => {
  const [, letter, sign, octave] = /^([A-G])([#b]?)(\d)$/.exec(name)
  return 440 * 2 ** ((STEPS[letter] + (sign === '#') - (sign === 'b') + (Number(octave) - 4) * 12 - 9) / 12)
}
const silence = seconds => new Float32Array(Math.ceil(seconds * RATE))
function add(to, at, sound, loud) {
  const from = Math.round(at * RATE)
  for (let i = Math.max(0, -from); i < sound.length && from + i < to.length; i++) to[from + i] += sound[i] * loud
}

// ---------------------------------------------------------------- instruments

// A nylon string: a short noise that goes round and loses its edge each time.
const strings = new Map()
function string(hz, { long = 1.5, soft = 0.5, stay = 0.9955 } = {}) {
  const key = [hz, long, soft, stay].join()
  if (strings.has(key)) return strings.get(key)
  const out = silence(long)
  const turn = RATE / hz - 0.5 // Half a step of it is in the softening below.
  const length = Math.ceil(turn)
  const part = length - turn
  const ring = new Float32Array(length + 2)
  let last = 0
  for (let i = 0; i < length; i++) { last += (noise() - last) * soft; ring[i] = last }
  const mean = ring.reduce((sum, v) => sum + v, 0) / length
  for (let i = 0; i < length; i++) ring[i] -= mean
  let before = 0
  for (let i = 0, n = 0; i < out.length; i++) {
    const a = ring[n], b = ring[(n + 1) % length]
    const now = a + (b - a) * part
    const next = (now + before) * 0.5 * stay
    before = now
    out[i] = a * Math.min(1, (out.length - i) / 3000)
    ring[n] = next
    n = (n + 1) % length
  }
  // The body of a small wooden box: a little of what's around 420 Hz.
  let low = 0, band = 0
  const f = 2 * Math.sin(Math.PI * 420 / RATE)
  for (let i = 0; i < out.length; i++) { low += f * band; band += f * (out[i] - low - 0.7 * band); out[i] = out[i] * 0.8 + band * 0.55 }
  const most = out.reduce((top, v) => Math.max(top, Math.abs(v)), 0)
  for (let i = 0; i < out.length; i++) out[i] /= most
  strings.set(key, out)
  return out
}
// A wooden bar with its hollow under it.
function marimba(hz, long = 1.1) {
  return silence(long).map((_, i) => {
    const t = i / RATE
    return Math.min(1, i / 60) * (Math.sin(TAU * hz * t) * Math.exp(-t * 4.6) + 0.26 * Math.sin(TAU * hz * 3.98 * t) * Math.exp(-t * 17)
      + 0.09 * Math.sin(TAU * hz * 9.2 * t) * Math.exp(-t * 42)) * Math.min(1, (long - t) / 0.05)
  })
}
function bass(hz, long) {
  return silence(long).map((_, i) => {
    const t = i / RATE
    return Math.min(1, i / 260) * (Math.sin(TAU * hz * t) + 0.34 * Math.sin(TAU * hz * 2 * t) * Math.exp(-t * 6) + 0.1 * Math.sin(TAU * hz * 3 * t) * Math.exp(-t * 9))
      * Math.exp(-t * 1.9) * Math.min(1, (long - t) / 0.06)
  })
}
// Seeds in a gourd, or anything else that hisses: noise between two pitches.
function hiss(long, from, to, attack = 0.012, fall = 22) {
  let low = 0, high = 0
  const a = 1 - Math.exp(-TAU * to / RATE), b = 1 - Math.exp(-TAU * from / RATE)
  return silence(long).map((_, i) => {
    const t = i / RATE
    low += (noise() - low) * a
    high += (low - high) * b
    return (low - high) * Math.min(1, t / attack) * Math.exp(-Math.max(0, t - attack) * fall) * Math.min(1, (long - t) / 0.02)
  })
}
// Wood on wood: a few pitches that don't belong together, gone at once.
function clack(hz, long = 0.16) {
  return silence(long).map((_, i) => {
    const t = i / RATE
    return Math.min(1, i / 20) * (Math.sin(TAU * hz * t) * Math.exp(-t * 34) + 0.6 * Math.sin(TAU * hz * 2.41 * t) * Math.exp(-t * 52)
      + 0.35 * Math.sin(TAU * hz * 4.13 * t) * Math.exp(-t * 80) + 0.4 * noise() * Math.exp(-t * 190))
  })
}
// A tone that goes from one pitch to another.
function slide(from, to, long, wobble = 0) {
  let phase = 0
  return silence(long).map((_, i) => {
    const t = i / RATE / long
    phase += TAU * (from * (to / from) ** t) * (1 + wobble * Math.sin(t * long * 44)) / RATE
    return (Math.sin(phase) + 0.25 * Math.sin(phase * 2)) * Math.min(1, t * 24) * (1 - t) ** 1.3
  })
}
// A small room, as [left, right].
function room(dry, much) {
  const side = delays => {
    const wet = new Float32Array(dry.length)
    for (const [ms, back] of delays) {
      const n = Math.round(ms * RATE / 1000)
      const line = new Float32Array(n)
      let soft = 0
      for (let i = 0; i < dry.length; i++) {
        const out = line[i % n]
        soft += (out - soft) * 0.35
        line[i % n] = dry[i] + soft * back
        wet[i] += out / delays.length
      }
    }
    return dry.map((v, i) => v + wet[i] * much)
  }
  return [side([[29.7, 0.72], [37.1, 0.7], [41.1, 0.68], [53.3, 0.62]]), side([[31.3, 0.72], [35.9, 0.7], [43.7, 0.68], [51.1, 0.62]])]
}

// ---------------------------------------------------------------- what they play

// Strings of a ukulele, from the one nearest the chin.
const CHORDS = {
  C: 'G4 C4 E4 C5', Am7: 'G4 C4 E4 A4', F: 'A4 C4 F4 A4', G7: 'G4 D4 F4 B4', Dm7: 'A4 D4 F4 C5', Fm6: 'Ab4 D4 F4 C5', Em7: 'G4 D4 E4 B4', A7: 'G4 C#4 E4 A4',
}
const SCORES = {
  bowling: {
    // Sixteen bars of four at an evening's walk. Two chords in a bar where there are two.
    bpm: 100, swing: 0.57,
    chords: ['C', 'Am7', 'F', 'G7', 'C', 'Am7', 'Dm7', 'G7', 'F', 'Fm6', 'Em7', 'A7', 'Dm7', 'G7', 'C F', 'C G7'],
    bass: ['C2 G2', 'A2 E2', 'F2 C3', 'G2 D2', 'C2 G2', 'A2 E2', 'D2 A2', 'G2 B2', 'F2 A2', 'F2 Ab2', 'E2 B2', 'A2 C#3', 'D2 A2', 'G2 D2', 'C2 F2', 'C2 G2'],
    // A note and how many eighths it lasts. `-` waits.
    song: ['E5 2 G5 1 A5 1 G5 2 E5 2', 'C5 1 D5 1 E5 3 - 3', 'F5 2 A5 1 C6 1 A5 2 F5 2', 'G5 4 - 1 D5 1 E5 1 F5 1',
      'E5 2 G5 1 A5 1 G5 2 C6 2', 'B5 1 A5 1 G5 3 E5 1 - 2', 'F5 2 E5 1 D5 1 F5 2 A5 2', 'G5 5 - 3',
      'A5 3 G5 1 F5 2 A5 2', 'Ab5 3 G5 1 F5 2 D5 2', 'B4 1 D5 1 E5 1 G5 1 E5 4', 'C#5 1 E5 1 G5 2 A5 4',
      'F5 1 E5 1 D5 2 F5 1 G5 1 A5 2', 'B5 2 A5 1 G5 1 F5 2 D5 2', 'E5 2 C5 1 D5 1 E5 1 G5 1 A5 2', 'G5 5 - 3'],
  },
}
// Down, up, or nothing on each eighth of a bar, and how hard.
const STRUM = [['down', 0.8], null, ['down', 0.62], ['up', 0.5], null, ['up', 0.62], ['down', 0.66], ['up', 0.42]]

function tune({ bpm, swing, chords, bass: low, song }) {
  const beat = 60 / bpm
  const loop = chords.length * 4 * beat
  const out = [silence(loop + 2), silence(loop + 2)]
  const parts = { strings: silence(loop + 2), bars: silence(loop + 2), low: silence(loop + 2), seeds: silence(loop + 2) }
  // Everything is played three times, one loop apart, and what falls into the file is what a loop would have there.
  const play = (part, at, sound, loud) => { for (const turn of [-1, 0, 1]) add(parts[part], 1 + at + turn * loop, sound, loud) }
  const when = (bar, eighth) => (bar * 4 + Math.floor(eighth / 2) + (eighth % 2 ? swing : 0)) * beat
  const seeds = [0, 1].map(hard => [0, 1, 2].map(() => hiss(0.11, 4200, 11_000, hard ? 0.006 : 0.02, 34)))
  const knock = clack(820, 0.09)
  chords.forEach((names, bar) => {
    STRUM.forEach((how, eighth) => {
      if (how) {
        const all = names.split(' ')
        const notes = CHORDS[all[eighth >= 4 ? all.length - 1 : 0]].split(' ')
        const order = how[0] === 'down' ? notes : [...notes].reverse().slice(0, 3)
        order.forEach((note, n) => play('strings', when(bar, eighth) + n * (how[0] === 'down' ? 0.016 : 0.011) + random() * 0.004, string(pitch(note)), how[1] * (0.86 + random() * 0.2) * 0.2))
      }
      const isStrong = eighth === 2 || eighth === 6
      play('seeds', when(bar, eighth) + random() * 0.005, seeds[isStrong ? 1 : 0][eighth % 3], isStrong ? 0.2 : 0.085)
      if (isStrong) play('seeds', when(bar, eighth), knock, 0.055)
    })
    const [one, three] = low[bar].split(' ')
    play('low', when(bar, 0), bass(pitch(one), beat * 1.7), 0.24)
    play('low', when(bar, 4), bass(pitch(three), beat * 1.25), 0.2)
    if (bar % 2) play('low', when(bar, 7), bass(pitch(three), beat * 0.45), 0.11)
    const line = song[bar].split(' ')
    for (let i = 0, at = 0; i < line.length; at += Number(line[i + 1]), i += 2) {
      if (line[i] === '-') continue
      const hz = pitch(line[i])
      play('bars', when(bar, at) + random() * 0.006, marimba(hz, 1.3), 0.24 * (at % 4 === 0 ? 1 : 0.84))
      if (bar >= 8) play('bars', when(bar, at) + 0.004, marimba(hz / 2, 1.1), 0.11) // The second half is a little fuller.
    }
  })
  const [l, r] = room(parts.bars.map((v, i) => v + parts.strings[i] * 0.3), 0.55)
  for (let i = 0; i < out[0].length; i++) {
    out[0][i] = parts.low[i] + parts.strings[i] * 0.86 + parts.seeds[i] * 0.6 + l[i]
    out[1][i] = parts.low[i] + parts.strings[i] * 0.54 + parts.seeds[i] * 1.05 + r[i]
  }
  return { out, from: 1, long: loop }
}

const chime = (notes, gap, long = 1.2, loud = 0.4) => {
  const out = silence(notes.length * gap + long)
  notes.forEach((name, i) => name.split('+').forEach(note => add(out, i * gap, marimba(pitch(note), long), loud)))
  return out
}
const strummed = (names, gap = 0.02) => {
  const out = silence(1.7)
  names.split(' ').forEach((note, i) => add(out, i * gap, string(pitch(note)), 0.3))
  return out
}
const over = (...layers) => {
  const out = silence(Math.max(...layers.map(([at, sound]) => at + sound.length / RATE)))
  for (const [at, sound, loud = 1] of layers) add(out, at, sound, loud)
  return out
}
function falling(count, long, loud) {
  const out = silence(long + 0.3)
  for (let i = 0; i < count; i++) add(out, long * (i / count) ** 1.7 * (0.85 + random() * 0.3), clack(560 + random() * 620), loud * (1 - 0.6 * i / count) * (0.6 + random() * 0.4))
  return out
}
// A coconut on boards: low, uneven, and further away with each turn.
function rolling(long) {
  let low = 0, lower = 0
  const out = silence(long).map((_, i) => {
    const t = i / RATE
    low += (noise() - low) * 0.03
    lower += (low - lower) * 0.012
    return (low - lower) * 2.2 * (0.6 + 0.4 * Math.sin(TAU * t * 9.5)) * Math.min(1, t / 0.06) * (1 - t / long) ** 0.7
  })
  for (let t = 0.02; t < long - 0.2; t += 0.105) add(out, t, clack(210 + random() * 40, 0.12), 0.2 * (1 - t / long))
  return out
}

const CLIPS = {
  bowling: () => ({
    turn: chime(['G5', 'C6'], 0.13, 0.9, 0.42),
    aim: chime(['E5'], 0.1, 0.5, 0.26),
    throw: over([0, hiss(0.34, 300, 1800, 0.13, 9), 1.5], [0.27, clack(230, 0.2), 0.55], [0.3, rolling(1.5), 1]),
    pin: over([0, clack(840), 0.55], [0.045, clack(1090), 0.3]),
    crash: over([0, clack(300, 0.25), 0.8], [0.01, falling(17, 0.85, 0.62)], [0, hiss(0.25, 400, 5200, 0.004, 16), 0.5]),
    strike: over([0, falling(12, 0.6, 0.3)], [0, chime(['C5', 'E5', 'G5', 'C6', 'E6+C6'], 0.085, 1.5, 0.34)], [0.36, strummed('G4 C4 E4 C5 E5 G5', 0.018), 0.95], [0.34, hiss(1.1, 5200, 12_000, 0.02, 4.2), 0.32]),
    spare: over([0, chime(['G5', 'B5', 'D6+G5'], 0.1, 1.2, 0.34)], [0.2, strummed('G4 D4 G4 B4', 0.018), 0.75]),
    gutter: over([0, slide(300, 128, 0.62, 0.05), 0.36], [0.02, clack(240, 0.2), 0.4], [0.5, clack(190, 0.2), 0.32]),
    splash: over([0, slide(240, 720, 0.24), 0.32], [0.02, hiss(0.4, 700, 4200, 0.03, 11), 0.8]),
  }),
}

// ---------------------------------------------------------------- into files

// As loud as it may be, with the loudest moments bent and not cut.
function mastered(channels, top) {
  const loudest = Math.max(...channels.map(all => all.reduce((most, v) => Math.max(most, Math.abs(v)), 0)))
  return channels.map(all => all.map(v => Math.tanh(v / loudest * 1.25) / Math.tanh(1.25) * top))
}
function write(path, channels, kbps) {
  const bytes = Buffer.alloc(channels[0].length * channels.length * 4)
  for (let i = 0, at = 0; i < channels[0].length; i++) for (const all of channels) at = bytes.writeFloatLE(all[i], at)
  const { status, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(RATE), '-ac', String(channels.length), '-i', '-',
    '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, path], { input: bytes, maxBuffer: 1 << 28 })
  if (status !== 0) throw new Error(`ffmpeg: ${stderr}`)
}

const id = process.argv[2]
if (!SCORES[id]) {
  console.log(`node games/try/tune.mjs <${Object.keys(SCORES).join(' or ')}>`)
} else {
  const { out, from, long } = tune(SCORES[id])
  write(join(MODULES, id, 'tune.mp3'), mastered(out, 0.8), 96)
  console.log(`tune: { file: 'tune.mp3', from: ${from}, long: ${Number(long.toFixed(3))} }`)
  const clips = Object.entries(CLIPS[id]()).map(([name, sound]) => [name, mastered([sound], 0.72)[0]])
  const all = silence(clips.reduce((sum, [, { length }]) => sum + length / RATE + 0.3, 0.2))
  let at = 0.2
  for (const [name, sound] of clips) {
    add(all, at, sound, 1)
    console.log(`  ${name}: [${(at - 0.01).toFixed(2)}, ${(sound.length / RATE + 0.05).toFixed(2)}, ...]`)
    at += sound.length / RATE + 0.3
  }
  write(join(MODULES, id, 'sounds.mp3'), [all], 80)
}
