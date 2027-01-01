// Measures the finished files: how loud each place is with which layers, what of it a small speaker plays, and where it's quietest.
//   node games/modules/lantern/sound/check.mjs
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RATE, add, db, filter, loudness, peak, powers, read } from './dsp.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const PLACES = { 'Market Pier': [0, 13.35], 'breath 1': [13.35, 16], 'Mangrove Cut': [16, 30.5], 'breath 2': [30.5, 33.5], 'Storm Wall': [34, 45.4], 'breath 3': [45.4, 48], 'the climb': [48, 52], 'Lantern Tower': [52, 60] }
// A file as the game has it: from the first sound on, without the click.
export const piece = name => heard(join(here, `${name}.m4a`))
export function heard(path) {
  const data = read(path)
  let at = 0
  for (let i = 0; i < 0.19 * RATE; i++) if (Math.abs(data[i]) > Math.abs(data[at])) at = i
  return data.slice(at + Math.round(0.15 * RATE))
}
const mix = (...all) => all.reduce((sum, one) => add(sum, one), new Float32Array(all[0].length))
const share = data => { const middle = filter(filter(data, 'high', 200), 'low', 6_000), sum = one => one.reduce((a, b) => a + b * b, 0); return Math.round(100 * sum(middle) / sum(data)) }
const quiet = data => Math.min(...powers(data, 0.25).map(one => -0.691 + 10 * Math.log10(one + 1e-12)))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [core, lead, warm, glow] = ['core', 'lead', 'warm', 'glow'].map(piece)
  const ways = { 'all lanterns': [core, lead, warm], 'one lantern': [core, lead], 'and a streak': [core, lead, warm, glow], core: [core], lead: [lead], warm: [warm], glow: [glow] }
  const mixes = Object.fromEntries(Object.entries(ways).map(([name, all]) => [name, mix(...all)]))
  console.log(`| LUFS | ${Object.keys(ways).join(' | ')} | 200 Hz-6 kHz | quietest 0.25 s |\n|${' --- |'.repeat(Object.keys(ways).length + 3)}`)
  for (const [place, [from, to]] of Object.entries(PLACES)) {
    const cut = one => one.subarray(Math.round(from * RATE), Math.round(to * RATE))
    console.log(`| ${place} | ${Object.values(mixes).map(one => loudness(cut(one)).toFixed(1)).join(' | ')} | ${share(cut(mixes['all lanterns']))} % | ${quiet(cut(mixes['all lanterns'])).toFixed(1)} |`)
  }
  for (const [name, one] of Object.entries(mixes).slice(0, 3)) console.log(`${name}: ${loudness(one.subarray(0, 60 * RATE)).toFixed(1)} LUFS, peak ${db(peak(one)).toFixed(1)} dB`)
  for (const name of ['title', 'home', 'lost']) { const one = piece(name); console.log(`${name}: ${loudness(one).toFixed(1)} LUFS, peak ${db(peak(one)).toFixed(1)} dB, 200 Hz-6 kHz ${share(one)} %, quietest ${quiet(one.subarray(0, one.length - RATE)).toFixed(1)}`) }
}
