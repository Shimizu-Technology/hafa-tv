// Cuts "Beatboxin' Whistlin' And Clickin'" (John Bartmann, CC0) for Lantern Run: the title, the run and both endings, into this folder.
//
//   node evidence/p30.5/music-D/cut.mjs <the MP3> <folder with the recordings that sound/make.mjs fetched>
//
// From file to file, nothing is played. The sea and the storm come from our own recordings. The MP3 is checked first: ../choices/SOURCES.md.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { piece } from '../../../games/modules/lantern/sound/check.mjs'
import { RATE, add, db, filter, gain, limit, loudness, peak, powers, read, ride, scale, silence } from '../../../games/modules/lantern/sound/dsp.mjs'
import { BEDS } from '../../../games/modules/lantern/sound/effects.mjs'
import { stereo } from '../../../games/modules/lantern/sound/mix.mjs'

const here = dirname(fileURLToPath(import.meta.url)), SHA = '09a6271b8b9181be1687870ab49844924cc51c726132e2dd3ab7f10bab258b96'
const BAR = 1.99967, FIRST = 0.508, at = bar => FIRST + bar * BAR // Where its bars begin, measured at the beats.
// The run, from the bars of the recording: [our first bar, its first bar, how many]. Each part begins where one of its parts of four bars does, but for bar 17.
//   pier: the groove. grove: the other chords. Second breath and storm: the lighter part, and the bass is back at 38 s, after the wave.
//   third breath, climb, tower: its own end, in one piece, so that the finish and the last chord fall as in the film.
export const RUN = [[0, 8, 8], [8, 36, 8], [16, 17, 7], [23, 60, 9]]
const PARTS = [0, 13.4, 16, 32, 38, 46, 52, 62] // Each as loud as what the game has there now.

const two = make => [0, 1].map(make), level = (sides, from, to) => -0.691 + 10 * Math.log10(two(c => powers(sides[c].subarray(Math.round(from * RATE), Math.round(to * RATE)), 0.1)).flat().reduce((sum, one, _, all) => sum + one / all.length, 0))
function open(file) {
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== SHA) throw new Error('this is another recording')
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ar', String(RATE), '-f', 'f32le', '-ac', '2', '-'], { maxBuffer: 1 << 30 }), all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  return two(c => filter(Float32Array.from({ length: all.length / 2 }, (_, i) => all[2 * i + c]), 'high', 45))
}
// `from` of the recording at `to`, for `long`, and a little of it before and after, so that two parts go into each other.
function lay(out, track, from, to, long, into = 0.02, over = 0.03) {
  for (let i = Math.round(-into * RATE); i < (long + over) * RATE; i++) {
    const s = i / RATE, by = Math.sin(Math.PI / 2 * Math.min(1, s < 0 ? 1 + s / into : s > long ? 1 - (s - long) / over : 1)), k = i + Math.round(to * RATE), j = i + Math.round(from * RATE)
    if (k >= 0 && k < out[0].length) for (const c of [0, 1]) out[c][k] += (track[c][j] ?? 0) * by
  }
}
function save(sides, name, bits) {
  const click = 0.05, lead = 0.15, out = two(() => silence(click + lead + sides[0].length / RATE)), wide = Math.round(0.0015 * RATE) // As sound/make.mjs marks them.
  for (const c of [0, 1]) { for (let i = -wide; i <= wide; i++) out[c][Math.round(click * RATE) + i] = 0.5 * Math.cos(Math.PI / 2 * i / wide) ** 2; add(out[c], sides[c], click + lead) }
  const folder = mkdtempSync(join(tmpdir(), 'lantern-cut-')), to = join(here, `${name}.m4a`), both = new Float32Array(out[0].length * 2)
  for (let i = 0; i < out[0].length; i++) { both[2 * i] = out[0][i]; both[2 * i + 1] = out[1][i] }
  try {
    writeFileSync(join(folder, 'in.wav'), stereo(both))
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(folder, 'in.wav'), '-ar', '32000', ...(process.platform === 'darwin' ? ['-c:a', 'aac_at', '-aac_at_mode', 'cbr'] : ['-c:a', 'aac']), '-b:a', `${bits}k`, '-map_metadata', '-1', '-fflags', '+bitexact', '-movflags', '+faststart', to])
  } finally { rmSync(folder, { recursive: true }) }
  console.log(`${name}.m4a ${(statSync(to).size / 1024).toFixed(0)} KB, ${(sides[0].length / RATE).toFixed(2)} s, ${level(sides, 0, sides[0].length / RATE).toFixed(1)} LUFS, peak ${db(Math.max(...sides.map(peak))).toFixed(1)} dB`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mp3, raw] = process.argv.slice(2)
  if (!raw) { console.error('cut.mjs <the MP3> <folder with the recordings>'); process.exit(2) }
  const track = open(mp3), bed = name => BEDS[name].reduce((all, [file, from, long, high, low, by]) => { const one = filter(filter(read(join(raw, file), { from, long }), 'high', high), 'low', low); scale(one, gain(-25 + by - loudness(one))); return all ? add(all, one) : one }, null)
  const sea = bed('sea'), storm = bed('storm')

  // The run.
  const run = two(() => silence(61.6)), now = ['core', 'lead', 'warm'].map(piece).reduce((all, one, i) => add(all, one, 0, i === 2 ? 1.3 : 1), silence(61.6))
  for (const [to, from, bars] of RUN) lay(run, track, at(from), to * 2, bars * BAR)
  const points = PARTS.slice(0, -1).flatMap((from, i) => { const by = level([now, now], from, Math.min(60, PARTS[i + 1])) - level(run, from, Math.min(60, PARTS[i + 1])); console.log(`from ${from} s: ${by.toFixed(1)} dB`); return [[from + (i ? 0.02 : 0), by], [PARTS[i + 1] - 0.02, by]] })
  for (const side of run) ride(side, points)
  for (const [one, where] of [[sea, [[0, -11], [30, -11], [33, -60]]], [storm, [[0, -60], [30.5, -60], [34, -7], [46, -7], [52, -14], [60, -20]]]]) {
    const long = silence(61.6); for (let i = 0; i < long.length; i++) long[i] = one[i % (one.length - RATE)]
    ride(long, where); for (const side of run) add(side, long)
  }
  for (const side of run) { for (let i = 0; i < 0.3 * RATE; i++) side[side.length - 1 - i] *= i / (0.3 * RATE); limit(side, -5) }
  save(run, 'run', 96)

  // The title: its eight bars without a bass, and around the seam each end goes on into the other.
  const title = two(() => silence(17)), quiet = level([piece('title'), piece('title')], 0.3, 32.3)
  lay(title, track, at(7) + BAR - 0.3, 0, 0.3, 0, 0.03); lay(title, track, at(0), 0.3, 8 * BAR); lay(title, track, at(0), 0.3 + 8 * BAR, 0.5)
  for (const side of title) scale(side, gain(quiet - level(title, 0.3, 16.3)))
  const round = Math.round(8 * BAR * RATE), second = RATE, waves = Float32Array.from({ length: round }, (_, i) => i < second ? sea[i] * Math.sin(Math.PI / 2 * i / second) + sea[i + round] * Math.cos(Math.PI / 2 * i / second) : sea[i]) // The sea goes round too.
  for (const side of title) { for (let i = 0; i < side.length; i++) side[i] += waves[(i - Math.round(0.3 * RATE) + round) % round] * gain(-11); limit(side, -6) }
  save(title, 'title', 80)

  // The endings have its own last chord. With the light in the tower it's 5 s after the finish. The kind one begins a bar later, softer, and darker.
  const home = two(c => track[c].slice(Math.round(at(67) * RATE), Math.round(141.9 * RATE))), lost = two(c => filter(filter(track[c].slice(Math.round(at(68) * RATE), Math.round(141.9 * RATE)), 'low', 2_600), 'low', 5_000))
  for (const [sides, name] of [[home, 'home'], [lost, 'lost']]) {
    const by = gain(loudness(piece(name)) - level(sides, 0, sides[0].length / RATE - 0.5))
    for (const side of sides) { scale(side, by); for (let i = 0; i < 0.01 * RATE; i++) side[i] *= i / (0.01 * RATE); for (let i = 0; i < 0.4 * RATE; i++) side[side.length - 1 - i] *= i / (0.4 * RATE); limit(side, -5) }
    save(sides, name, 80)
  }
}
