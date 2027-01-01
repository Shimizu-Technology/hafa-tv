// Makes the sound of Lantern Run out of the notes (score.mjs), the recipes (effects.mjs) and the recordings that samples.json names.
//
//   node games/modules/lantern/sound/make.mjs fetch <folder>     gets the recordings and checks each one
//   node games/modules/lantern/sound/make.mjs all <folder>       makes the files here, and the table of effects in ../audio.js
//   node games/modules/lantern/sound/make.mjs <piece> <folder>   title, home, lost, core, lead, warm, glow or effects
//   node games/modules/lantern/sound/make.mjs sources            writes SOURCES.md from samples.json
//
// It only goes from file to file and never plays anything. It needs ffmpeg. The same folder always gives the same sound.
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { RATE, add, convolve, db, fade, faster, filter, gain, limit, loudest, loudness, peak, read, ride, scale, silence, wav } from './dsp.mjs'
import { BEDS, EFFECTS, NOTES } from './effects.mjs'
import { band } from './play.mjs'
import { LAYERS, PIECES } from './score.mjs'

const here = dirname(fileURLToPath(import.meta.url)), run = promisify(execFile)
export const MARK = 0.05 // Each file begins with a short click that nobody hears: the game finds it and knows where the music begins, whatever the codec put before it.
export const LEAD = 0.15 // From the click to the first sound.
export const FILES = ['effects', 'title', 'home', 'lost', ...LAYERS]
const LOOP = { before: 0.3, after: 0.7 } // A loop has some of its end before it and some of its beginning after it.
const MUSIC = 24_000, EFFECT = 32_000
// What a whole piece is turned by, so that the music lies near -20 LUFS with everybody playing, and where its peaks end.
const TRIM = { title: -1, home: -4, lost: -1.5, run: -1.5 }, TOP = { title: -6, home: -5, lost: -6, core: -5.5, lead: -6.5, warm: -9.5, glow: -10 }
// The same for all layers of the run, so that no place is louder than the pier once the effects are in: [second, dB].
const EVEN = [[0, 0], [13.4, 0], [14, 1.3], [15.6, 1.3], [16, -0.3], [30.4, -0.3], [31, 3.6], [33.4, 3.3], [34, -2.3], [45.3, -2.3], [46, 2.2], [47.5, 2.2], [48, -2.6], [51.8, -2.6], [52, -4.1], [62, -4.1]]

const samples = () => JSON.parse(readFileSync(join(here, 'samples.json')))
const marked = (data, before = LEAD) => {
  const out = silence(MARK + before + data.length / RATE), wide = Math.round(0.0015 * RATE), at = Math.round(MARK * RATE)
  for (let i = -wide; i <= wide; i++) out[at + i] = 0.5 * Math.cos(Math.PI / 2 * i / wide) ** 2
  return add(out, data, MARK + before)
}
function encode(data, name, rate, bits) {
  const folder = mkdtempSync(join(tmpdir(), 'lantern-sound-')), from = join(folder, 'in.wav'), to = join(here, `${name}.m4a`)
  try {
    writeFileSync(from, wav(data))
    const codec = process.platform === 'darwin' ? ['-c:a', 'aac_at', '-aac_at_mode', 'cbr'] : ['-c:a', 'aac']
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', from, '-ar', String(rate), '-ac', '1', ...codec, '-b:a', `${bits}k`, '-map_metadata', '-1', '-fflags', '+bitexact', '-movflags', '+faststart', to])
  } finally { rmSync(folder, { recursive: true }) }
  console.log(`${name}.m4a ${(statSync(to).size / 1024).toFixed(0)} KB, ${(data.length / RATE).toFixed(2)} s, ${loudness(data).toFixed(1)} LUFS, peak ${db(peak(data)).toFixed(1)} dB`)
}
const note = (folder, name, used) => writeFileSync(join(folder, `used-${name}.json`), JSON.stringify([...used].sort()))

function beds(folder, wanted, used) {
  const out = {}
  for (const name of wanted) {
    for (const [file, from, long, high, low, by] of BEDS[name]) {
      used.add(file)
      const one = filter(filter(read(join(folder, file), { from, long }), 'high', high), 'low', low)
      scale(one, gain(-25 + by - loudness(one)))
      out[name] = out[name] ? add(out[name], one) : one
    }
  }
  return out
}
function music(name, folder) {
  const layer = LAYERS.includes(name) ? name : null, piece = PIECES[layer ? 'run' : name], all = band(samples(), folder)
  const parts = layer ? piece.parts.filter(one => one.layer === layer) : piece.parts
  const under = beds(folder, Object.keys(BEDS).filter(one => parts.some(({ by }) => by === one)), all.used)
  const data = all.piece({ ...piece, parts }, under, piece.loops ? 3 : 0)[layer ?? 'all']
  if (layer) ride(data, EVEN)
  scale(data, gain(TRIM[layer ? 'run' : name])); limit(data, TOP[name])
  note(folder, name, all.used)
  if (!piece.loops) return encode(marked(fade(data, 0, 0.25)), name, MUSIC, 52)
  const long = data.length, before = Math.round(LOOP.before * RATE), after = Math.round(LOOP.after * RATE), out = new Float32Array(before + long + after)
  for (let i = 0; i < out.length; i++) out[i] = data[(i - before + long) % long]
  for (let i = 0; i < 2_400; i++) out[i] *= i / 2_400
  encode(marked(out, LEAD), name, MUSIC, 52)
}

function take(folder, list, long, used) {
  const out = silence(long)
  for (const [file, from, { db: by = 0, speed = 1, high = 60, low, bell, at = 0 } = {}] of list) {
    used.add(file)
    let one = read(join(folder, file), { from, long: (long - at) * speed + 0.05 })
    if (speed !== 1) one = faster(one, speed)
    one = filter(one, 'high', high)
    if (low) one = filter(one, 'low', low)
    if (bell) one = filter(one, 'bell', bell[0], { db: bell[1], q: 0.7 })
    one = one.slice(0, out.length - Math.round(at * RATE))
    fade(one, 0.003, Math.min(0.25, one.length / RATE * 0.3))
    add(out, one, at, gain(by - 14 - loudest(one)))
  }
  return out
}
function effects(folder) {
  const all = band(samples(), folder), clips = {}, made = [], gap = 0.06
  let at = 0.005
  const keep = (name, data, { loud, long }) => {
    // A little of the same room the band is in.
    add(data, filter(convolve(data, all.hall), 'low', 4_500).subarray(0, data.length), 0, gain(-17))
    fade(data, 0, Math.min(0.3, long * 0.35)); for (let i = 0; i < 4; i++) { scale(data, gain(loud - loudest(data))); limit(data, -3) }
    ;(clips[name] ??= []).push([Number((at - 0.005).toFixed(3)), Number((long + 0.005).toFixed(3))]); made.push([at, data]); at += long + gap
  }
  for (const [name, one] of Object.entries(EFFECTS)) for (const list of one.takes) keep(name, take(folder, list, one.long, all.used), one)
  for (const [name, one] of Object.entries(NOTES)) {
    const out = silence(one.long + 0.2)
    for (const [by, pitch, long, when = 0] of one.notes) {
      let alone = silence(one.long + 0.2)
      all.notes(alone, { by, notes: [[0.04, pitch, long, 0.9]] }, 0)
      for (const [type, hz, more] of all.PLAYERS[by].eq) alone = filter(alone, type, hz, more)
      add(out, alone, when, by === 'claves' || by === 'block' ? 0.35 : 1)
    }
    keep(name, out.slice(0, Math.round(one.long * RATE)), one)
  }
  const data = silence(at)
  for (const [when, one] of made) add(data, one, when)
  note(folder, 'effects', all.used)
  encode(marked(data), 'effects', EFFECT, 72)
  const script = join(here, '..', 'audio.js'), text = readFileSync(script, 'utf8'), line = /^( *)var CLIPS = .*$/m
  if (line.test(text)) writeFileSync(script, text.replace(line, (_, room) => `${room}var CLIPS = ${JSON.stringify(clips)}; // Made by sound/make.mjs: [from, seconds] in effects.m4a.`))
}

async function fetchAll(folder) {
  const list = Object.entries(samples()), packs = new Map()
  const good = (path, sha256) => existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === sha256
  for (const [name, { at, sha256, pack }] of list) {
    const path = join(folder, name)
    if (good(path, sha256)) continue
    mkdirSync(dirname(path), { recursive: true })
    if (pack) { if (!packs.has(at)) packs.set(at, []); packs.get(at).push([pack, path]); continue }
    const answer = await fetch(at, name.startsWith('freesound/') ? { headers: { range: 'bytes=0-1999999' } } : {})
    if (!answer.ok) throw new Error(`${name}: ${answer.status} from ${at}`)
    writeFileSync(path, Buffer.from(await answer.arrayBuffer()))
    if (!good(path, sha256)) throw new Error(`${name} isn't the recording it was`)
    console.log(name)
  }
  // Packs are unpacked by hand, each into a folder of its own.
  for (const [at, files] of packs) console.log(`Unpack ${at} and put\n${files.map(([from, to]) => `  ${from}  at ${to}`).join('\n')}`)
}

// Who made what, where it is, and that everybody may use it.
const PLACES = [
  ['raw.githubusercontent.com/sgossner/VCSL/', 'Versilian Community Sample Library', 'https://github.com/sgossner/VCSL', 'https://github.com/sgossner/VCSL/blob/master/LICENSE', 'Versilian Studios'],
  ['raw.githubusercontent.com/sgossner/VSCO-2-CE/', 'VSCO 2 Community Edition', 'https://github.com/sgossner/VSCO-2-CE', 'https://github.com/sgossner/VSCO-2-CE/blob/master/LICENSE', 'Versilian Studios'],
  ['freepats.zenvoid.org/', 'FreePats Spanish Classical Guitar', 'https://freepats.zenvoid.org/Guitar/acoustic-guitar.html', 'cc0.txt in the pack', 'FreePats project'],
  ['100-CC0-SFX_0.zip', '100 CC0 SFX', 'https://opengameart.org/content/100-cc0-sfx', 'on the page', 'rubberduck'],
  ['sfx_100_v2.zip', '100 CC0 SFX #2', 'https://opengameart.org/content/100-cc0-sfx-2', 'on the page', 'rubberduck'],
  ['RPGsounds_Kenney.zip', '50 RPG sound effects', 'https://opengameart.org/content/50-rpg-sound-effects', 'on the page', 'Kenney'],
  ['25-CC0-bang-sfx.zip', '25 CC0 bang / firework SFX', 'https://opengameart.org/content/25-cc0-bang-firework-sfx', 'on the page', 'rubberduck'],
  ['water-splash-slime-sfx.zip', '40 CC0 water / splash / slime SFX', 'https://opengameart.org/content/40-cc0-water-splash-slime-sfx', 'on the page', 'rubberduck'],
  ['DifferentSteps', 'Different steps on wood, stone, leaves, gravel and mud', 'https://opengameart.org/content/different-steps-on-wood-stone-leaves-gravel-and-mud', 'on the page', 'TinyWorlds'],
  ['cdn.freesound.org/', 'Freesound', 'https://freesound.org', 'on each page', 'named below']
]
function sources() {
  const list = Object.entries(samples()), cell = text => String(text).replace(/\|/g, '/')
  const page = at => `https://freesound.org/s/${/previews\/\d+\/(\d+)_/.exec(at)[1]}/`
  const lines = ['# Where the sounds of Lantern Run come from', '',
    'Made by `make.mjs sources` from `samples.json`, which also has the checksum of each recording. The music was written for this game (`score.mjs`). Every recording it and the effects are played on is in the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so nobody has to be named. They are named all the same.', '',
    '| Collection | By | Licence | Says so | Recordings |', '| --- | --- | --- | --- | --- |',
    ...PLACES.map(([key, name, home, says, by]) => `| [${name}](${home}) | ${by} | CC0 1.0 | ${says.startsWith('http') ? `[LICENSE](${says})` : says} | ${list.filter(([, one]) => one.at.includes(key)).length} |`), '',
    'The instruments play each note on one of several recordings, so some of those listed may not sound in the end.', '', '| Recording | Address | Licence |', '| --- | --- | --- |',
    ...list.map(([name, { at, pack, by, title }]) => {
      if (!PLACES.some(([key]) => at.includes(key))) throw new Error(`${name} comes from nowhere known`)
      return `| \`${name}\`${title ? ` "${cell(title)}" by ${cell(by)}, ${page(at)}` : ''} | ${at}${pack ? ` (\`${pack}\`)` : ''} | CC0 1.0 |`
    })]
  writeFileSync(join(here, 'SOURCES.md'), lines.join('\n') + '\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, folder] = process.argv.slice(2), pieces = ['title', 'home', 'lost', ...LAYERS, 'effects']
  if (what === 'sources') { sources(); process.exit() }
  if (!folder || !['fetch', 'all', ...pieces].includes(what)) { console.error(`make.mjs fetch|all|${pieces.join('|')} <folder with the recordings>`); process.exit(2) }
  if (what === 'fetch') await fetchAll(folder)
  else if (what === 'effects') effects(folder)
  else if (what !== 'all') music(what, folder)
  else for (let i = 0; i < pieces.length; i += 2) // Two at a time, each in a process of its own.
    for (const { stdout } of await Promise.all(pieces.slice(i, i + 2).map(one => run(process.execPath, [fileURLToPath(import.meta.url), one, folder])))) process.stdout.write(stdout)
}
