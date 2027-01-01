// Measures the finished files: how loud each place of the run is, how much of it a small speaker plays, and where it's quietest.
//   node games/modules/lantern/sound/check.mjs
import { fileURLToPath } from 'node:url'
import { RATE, db, filter, loudness, peak, powers, read } from './dsp.mjs'
import { PLACES } from './mix.mjs'
import { path, pieceOf } from './piece.mjs'

// A file as the game has it: from the first sound on, without the click. The middle of its channels.
export function piece(name) {
  const data = read(path(name))
  let at = 0
  for (let i = 0; i < 0.19 * RATE; i++) if (Math.abs(data[i]) > Math.abs(data[at])) at = i
  return data.slice(at + Math.round(0.15 * RATE))
}
const share = data => { const middle = filter(filter(data, 'high', 200), 'low', 6_000), sum = one => one.reduce((a, b) => a + b * b, 0); return Math.round(100 * sum(middle) / sum(data)) }
const quiet = data => Math.min(...powers(data, 0.25).map(one => -0.691 + 10 * Math.log10(one + 1e-12)))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { music, files } = pieceOf(), say = (name, data) => console.log(`| ${name} | ${loudness(data).toFixed(1)} | ${db(peak(data)).toFixed(1)} | ${share(data)} % | ${quiet(data).toFixed(1)} |`)
  console.log('| | LUFS | Peak, dB | 200 Hz-6 kHz | Quietest 0.25 s |\n| --- | --- | --- | --- | --- |')
  for (const name of files) {
    const data = piece(name)
    say(`\`${name}\``, data.subarray(0, data.length - RATE))
    if (music.run.layers.some(one => one.file === name)) for (const [place, from, to] of PLACES) say(place, data.subarray(Math.round(from * RATE), Math.round(to * RATE)))
  }
}
