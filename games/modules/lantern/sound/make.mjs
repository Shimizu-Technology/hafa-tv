// Makes the effects of Lantern Run out of their recipes (effects.mjs) and the recordings that samples.json names. The music is cut by cut.mjs.
//
//   node games/modules/lantern/sound/make.mjs fetch <folder>     gets the recordings and checks each one
//   node games/modules/lantern/sound/make.mjs effects <folder>   makes effects.m4a, and the table of effects in ../audio.js
//   node games/modules/lantern/sound/make.mjs sources            writes SOURCES.md
//
// It only goes from file to file and never plays anything. It needs ffmpeg. The same folder always gives the same sound.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RATE, add, convolve, db, fade, faster, filter, gain, limit, loudest, peak, randomFrom, read, room, scale, silence, wav } from './dsp.mjs'
import { EFFECTS, NOTES, PLAYERS } from './effects.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const MARK = 0.05 // Each file begins with a short click that nobody hears: the game finds it and knows where the sound begins, whatever the codec put before it.
const LEAD = 0.15 // From the click to the first sound.
// The recording that the music is cut from. It's fetched by hand, from its page.
export const SONG = { title: "Beatboxin' Whistlin' And Clickin'", album: 'Beachy Beatbox Ukulele Music', by: 'John Bartmann', sha256: '09a6271b8b9181be1687870ab49844924cc51c726132e2dd3ab7f10bab258b96',
  page: 'https://freemusicarchive.org/music/John_Bartmann/beachy-beatbox-ukulele-music/beatboxin-whistlin-and-clickin/' }

const samples = () => JSON.parse(readFileSync(join(here, 'samples.json')))
const isIt = (path, sha256) => existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === sha256
// One channel or two, with the click before them, as a file of the game.
export function encode(sides, name, rate, bits) {
  const wide = Math.round(0.0015 * RATE), at = Math.round(MARK * RATE), made = sides.map(data => {
    const out = silence(MARK + LEAD + data.length / RATE)
    for (let i = -wide; i <= wide; i++) out[at + i] = 0.5 * Math.cos(Math.PI / 2 * i / wide) ** 2
    return add(out, data, MARK + LEAD)
  })
  const folder = mkdtempSync(join(tmpdir(), 'lantern-sound-')), from = join(folder, 'in.wav'), to = join(here, `${name}.m4a`)
  try {
    writeFileSync(from, wav(...made))
    const codec = process.platform === 'darwin' ? ['-c:a', 'aac_at', '-aac_at_mode', 'cbr'] : ['-c:a', 'aac']
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', from, '-ar', String(rate), ...codec, '-b:a', `${bits}k`, '-map_metadata', '-1', '-fflags', '+bitexact', '-movflags', '+faststart', to])
  } finally { rmSync(folder, { recursive: true }) }
  console.log(`${name}.m4a ${(statSync(to).size / 1024).toFixed(0)} KB, ${(sides[0].length / RATE).toFixed(2)} s, peak ${db(Math.max(...sides.map(peak))).toFixed(1)} dB`)
}
export function open(path, sha256) {
  if (!isIt(path, sha256)) throw new Error(`${path} isn't the recording it was`)
  return path
}

function take(folder, list, long) {
  const out = silence(long)
  for (const [file, from, { db: by = 0, speed = 1, high = 60, low, bell, at = 0 } = {}] of list) {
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
// Somebody plays notes, each on one of the recordings that are nearest to it, never twice quite the same.
function band(folder) {
  const catalog = Object.entries(samples()), random = randomFrom(41), between = (least, most) => least + random() * (most - least)
  return (out, by, pitch, eighths) => {
    const { after, which } = PLAYERS[by], all = catalog.filter(([name]) => name.startsWith(`${by}/`) && (!which || which.test(name))), isTuned = pitch !== null, off = ([, one]) => Math.abs(one.midi - pitch)
    const nearest = isTuned ? all.filter(([, one]) => one.midi !== undefined).sort((a, b) => off(a) - off(b)) : all
    const few = isTuned ? nearest.filter(([, one]) => Math.abs(one.midi - nearest[0][1].midi) < 0.5) : nearest
    if (!few.length || (isTuned && off(few[0]) > 7.1)) throw new Error(`${by} has nothing near ${pitch}`)
    const [name, one] = few[Math.floor(random() * few.length)], speed = isTuned ? 2 ** ((pitch - one.midi) / 12) : between(0.99, 1.01)
    const data = scale(read(join(folder, name)), gain(-20 - one.loud)) // All equally strong.
    const made = faster(data, speed, Math.round(one.on * RATE), Math.round((eighths * 0.25 + after) * RATE))
    fade(made, 0.001, Math.min(after, made.length / RATE * 0.8))
    add(out, made, between(0.006, 0.014), 0.9 ** 1.4 * between(0.95, 1.05))
  }
}
function effects(folder) {
  const play = band(folder), hall = room(), clips = {}, made = [], gap = 0.06
  let at = 0.005
  const keep = (name, data, { loud, long }) => {
    // All of them in a room, and softly, so that it holds them together.
    add(data, filter(convolve(data, hall), 'low', 4_500).subarray(0, data.length), 0, gain(-17))
    fade(data, 0, Math.min(0.3, long * 0.35)); for (let i = 0; i < 4; i++) { scale(data, gain(loud - loudest(data))); limit(data, -3) }
    ;(clips[name] ??= []).push([Number((at - 0.005).toFixed(3)), Number((long + 0.005).toFixed(3))]); made.push([at, data]); at += long + gap
  }
  for (const [name, one] of Object.entries(EFFECTS)) for (const list of one.takes) keep(name, take(folder, list, one.long), one)
  for (const [name, one] of Object.entries(NOTES)) {
    const out = silence(one.long + 0.2)
    for (const [by, pitch, long, when = 0] of one.notes) {
      let alone = silence(one.long + 0.2)
      play(alone, by, pitch, long)
      for (const [type, hz, more] of PLAYERS[by].eq) alone = filter(alone, type, hz, more)
      add(out, alone, when, by === 'claves' || by === 'block' ? 0.35 : 1)
    }
    keep(name, out.slice(0, Math.round(one.long * RATE)), one)
  }
  const data = silence(at)
  for (const [when, one] of made) add(data, one, when)
  encode([data], 'effects', 32_000, 72)
  const script = join(here, '..', 'audio.js'), text = readFileSync(script, 'utf8'), line = /^( *)var CLIPS = .*$/m
  if (line.test(text)) writeFileSync(script, text.replace(line, (_, room) => `${room}var CLIPS = ${JSON.stringify(clips)}; // Made by sound/make.mjs: [from, seconds] in effects.m4a.`))
}

async function fetchAll(folder) {
  const list = Object.entries(samples()), packs = new Map()
  for (const [name, { at, sha256, pack }] of list) {
    const path = join(folder, name)
    if (isIt(path, sha256)) continue
    mkdirSync(dirname(path), { recursive: true })
    if (pack) { if (!packs.has(at)) packs.set(at, []); packs.get(at).push([pack, path]); continue }
    const answer = await fetch(at, name.startsWith('freesound/') ? { headers: { range: 'bytes=0-1999999' } } : {})
    if (!answer.ok) throw new Error(`${name}: ${answer.status} from ${at}`)
    writeFileSync(path, Buffer.from(await answer.arrayBuffer()))
    if (!isIt(path, sha256)) throw new Error(`${name} isn't the recording it was`)
    console.log(name)
  }
  // Packs are unpacked by hand, each into a folder of its own.
  for (const [at, files] of packs) console.log(`Unpack ${at} and put\n${files.map(([from, to]) => `  ${from}  at ${to}`).join('\n')}`)
  console.log(`The music is "${SONG.title}" by ${SONG.by}. Get the MP3 at ${SONG.page}`)
}

// Who made what, where it is, and that everybody may use it.
const PLACES = [
  ['raw.githubusercontent.com/sgossner/VCSL/', 'Versilian Community Sample Library', 'https://github.com/sgossner/VCSL', 'https://github.com/sgossner/VCSL/blob/master/LICENSE', 'Versilian Studios'],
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
    'Made by `make.mjs sources` from `samples.json`, which also has the checksum of each recording. Every recording is in the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so nobody has to be named. They are named all the same.', '',
    '## The music', '',
    `["${SONG.title}"](${SONG.page}) by ${SONG.by}, from the album *${SONG.album}*. CC0 1.0: the page was read on 1 January 2027, and it also says "AI generated? No". The game has parts of it, cut by \`cut.mjs\`.`, '',
    `SHA-256 of the MP3: \`${SONG.sha256}\``, '',
    '## The effects, and the sea and the storm under the music', '',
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
  const [what, folder] = process.argv.slice(2)
  if (what === 'sources') sources()
  else if (folder && what === 'fetch') await fetchAll(folder)
  else if (folder && what === 'effects') effects(folder)
  else { console.error('make.mjs fetch|effects <folder with the recordings>, or make.mjs sources'); process.exit(2) }
}
