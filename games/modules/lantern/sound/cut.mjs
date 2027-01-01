// Cuts the music of Lantern Run out of "Beatboxin' Whistlin' And Clickin'" (John Bartmann, CC0): the title, the run and both endings.
//
//   node games/modules/lantern/sound/cut.mjs <the MP3> <folder with the recordings that make.mjs fetched>
//
// From file to file, nothing is played. The sea and the storm under it are recordings of their own. SOURCES.md has them all, and the MP3 is checked first.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { RATE, add, filter, gain, limit, loudness, powers, read, ride, scale, silence } from './dsp.mjs'
import { BEDS } from './effects.mjs'
import { SONG, encode, open } from './make.mjs'

const BAR = 1.99967, FIRST = 0.508, at = bar => FIRST + bar * BAR // Where its bars begin, measured at the beats.
// The run, from the bars of the recording: [our first bar, its first bar, how many]. Each part begins where one of its parts of four bars does, but for bar 17.
//   pier: the groove. grove: the other chords. Second breath and storm: the lighter part, and the bass is back at 38 s, after the wave.
//   third breath, climb, tower: its own end, in one piece, so that the finish and the last chord fall together.
const RUN = [[0, 8, 8], [8, 36, 8], [16, 17, 7], [23, 60, 9]]
// Every place as loud as it has to be beside the effects: [from, to, dB]. They were measured once, and the same numbers give the same files.
const EVEN = [[0, 13.4, -3.7508924555343306], [13.4, 16, -2.987995777136584], [16, 32, -2.7735204482967273], [32, 38, 1.1531740254094665], [38, 46, -2.5474590681152876], [46, 52, -2.1513253031540476], [52, 62, -3.3966352586302246]]
const LOUD = { title: -20.980264832570988, home: -19.11244188927516, lost: -20.21635154562783 } // LUFS, before sea and limiter.

const two = make => [0, 1].map(make), level = (sides, from, to) => -0.691 + 10 * Math.log10(two(c => powers(sides[c].subarray(Math.round(from * RATE), Math.round(to * RATE)), 0.1)).flat().reduce((sum, one, _, all) => sum + one / all.length, 0))
function song(path) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', open(path, SONG.sha256), '-ar', String(RATE), '-f', 'f32le', '-ac', '2', '-'], { maxBuffer: 1 << 30 }), all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  return two(c => filter(Float32Array.from({ length: all.length / 2 }, (_, i) => all[2 * i + c]), 'high', 45))
}
// `from` of the recording at `to`, for `long`, and a little of it before and after, so that two parts go into each other.
function lay(out, track, from, to, long, into = 0.02, over = 0.03) {
  for (let i = Math.round(-into * RATE); i < (long + over) * RATE; i++) {
    const s = i / RATE, by = Math.sin(Math.PI / 2 * Math.min(1, s < 0 ? 1 + s / into : s > long ? 1 - (s - long) / over : 1)), k = i + Math.round(to * RATE), j = i + Math.round(from * RATE)
    if (k >= 0 && k < out[0].length) for (const c of [0, 1]) out[c][k] += (track[c][j] ?? 0) * by
  }
}

const [mp3, raw] = process.argv.slice(2)
if (!raw) { console.error('cut.mjs <the MP3> <folder with the recordings>'); process.exit(2) }
const track = song(mp3), bed = name => BEDS[name].reduce((all, [file, from, long, high, low, by]) => { const one = filter(filter(read(join(raw, file), { from, long }), 'high', high), 'low', low); scale(one, gain(-25 + by - loudness(one))); return all ? add(all, one) : one }, null)
const sea = bed('sea'), storm = bed('storm')

// The run.
const run = two(() => silence(61.6))
for (const [to, from, bars] of RUN) lay(run, track, at(from), to * 2, bars * BAR)
const points = EVEN.flatMap(([from, to, by], i) => [[from + (i ? 0.02 : 0), by], [to - 0.02, by]])
for (const side of run) ride(side, points)
for (const [one, where] of [[sea, [[0, -11], [30, -11], [33, -60]]], [storm, [[0, -60], [30.5, -60], [34, -7], [46, -7], [52, -14], [60, -20]]]]) {
  const long = silence(61.6); for (let i = 0; i < long.length; i++) long[i] = one[i % (one.length - RATE)]
  ride(long, where); for (const side of run) add(side, long)
}
for (const side of run) { for (let i = 0; i < 0.3 * RATE; i++) side[side.length - 1 - i] *= i / (0.3 * RATE); limit(side, -5) }
encode(run, 'run', 32_000, 96)

// The title: its eight bars without a bass, and around the seam each end goes on into the other.
const title = two(() => silence(17))
lay(title, track, at(7) + BAR - 0.3, 0, 0.3, 0, 0.03); lay(title, track, at(0), 0.3, 8 * BAR); lay(title, track, at(0), 0.3 + 8 * BAR, 0.5)
for (const side of title) scale(side, gain(LOUD.title - level(title, 0.3, 16.3)))
const round = Math.round(8 * BAR * RATE), second = RATE, waves = Float32Array.from({ length: round }, (_, i) => i < second ? sea[i] * Math.sin(Math.PI / 2 * i / second) + sea[i + round] * Math.cos(Math.PI / 2 * i / second) : sea[i]) // The sea goes round too.
for (const side of title) { for (let i = 0; i < side.length; i++) side[i] += waves[(i - Math.round(0.3 * RATE) + round) % round] * gain(-11); limit(side, -6) }
encode(title, 'title', 32_000, 80)

// The endings have its own last chord. With the light in the tower it's 5 s after the finish. The kind one begins a bar later, softer, and darker.
const home = two(c => track[c].slice(Math.round(at(67) * RATE), Math.round(141.9 * RATE))), lost = two(c => filter(filter(track[c].slice(Math.round(at(68) * RATE), Math.round(141.9 * RATE)), 'low', 2_600), 'low', 5_000))
for (const [sides, name] of [[home, 'home'], [lost, 'lost']]) {
  const by = gain(LOUD[name] - level(sides, 0, sides[0].length / RATE - 0.5))
  for (const side of sides) { scale(side, by); for (let i = 0; i < 0.01 * RATE; i++) side[i] *= i / (0.01 * RATE); for (let i = 0; i < 0.4 * RATE; i++) side[side.length - 1 - i] *= i / (0.4 * RATE); limit(side, -5) }
  encode(sides, name, 32_000, 80)
}
