// What a whole run sounds like, as a file: the game's own rules and world.js say when each cue comes, and its own audio.js works
// the sound out in a hidden Chrome, offline and muted. Nothing is ever played.
//
//   node games/modules/lantern/sound/mix.mjs <folder>        all of it: title, whole run and card, the lost run, and the sound for the two films
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { openBrowser } from '../../../test-browser.mjs'
import { judged } from '../look/real.mjs'
import { RATE, loudest, loudness } from './dsp.mjs'
import { GAME, pieceOf } from './piece.mjs'

const here = dirname(fileURLToPath(import.meta.url)), FRAME = 1000 / 60
const script = name => readFileSync(join(here, '..', name), 'utf8')
export const WHOLE = { seed: 2, profile: 'good' }, LOST = { seed: 5, profile: 'clumsy', centre: null }

// The cues of a run, at the seconds of the course's clock: [seconds, name, level]. With `title`, that many seconds of title and
// the count-in come first, below zero. `card`: how long the card stays. `people`, `pause`: [at ms, for ms].
export function cues(run = {}, { title = 0, card = 8, pause = null } = {}) {
  const realm = { window: {} }
  for (const name of ['world.js', 'music.js', 'audio.js']) runInNewContext(script(name), realm)
  const tape = judged(run), people = run.people ?? 1, all = []
  let now = 0, ticked = -1, again = true
  // As the player in audio.js does it: after an `out` the next picture says at once whether somebody still runs.
  const note = (name, level = 1) => { if (name === 'out' || name === 'over') { ticked = now; again = true } all.push([now / 1000, name, level]) }
  note.tick = () => { const was = again; ticked = now; again = false; return was }
  const pulse = realm.window.HafaLanternAudio.pulse(note), world = realm.window.HafaLanternWorld.create({ sound: note, beat: pulse.tick, resetBeat: pulse.reset })
  const panel = { stageNumber: 1, courseLength: 907, people, pace: run.pace ?? 'standard' }
  const first = title ? -(title * 1000 + 3_000) : 0
  if (title) { now = first; note('@title') } else now = -1
  // What the player does by itself: it notices that the pictures of the run stopped.
  const watch = () => { if (ticked >= 0 && now - ticked > 180) { ticked = -1; again = true; note('@hold') } }
  const still = { from: tape.frames[0], to: tape.frames[0], newest: tape.frames[0], mix: 0 }
  let rested = false, late = 0
  if (title) world.view({ ...panel, step: 'ready' }); else world.view({ ...panel, step: 'play' })
  for (now = first; now < tape.end + card * 1000; now += FRAME) {
    const at = now + late
    watch()
    if (title && now < -3_000) { world.draw({ at, ms: 0, mix: 0 }); continue }
    if (title && now - FRAME < -3_000) world.view({ ...panel, step: 'play' })
    if (now < 0) { world.draw({ ...still, ms: now, at }); continue }
    if (pause && late === 0 && now >= pause[0]) { // The same picture for a while.
      const stay = now
      for (; now < stay + pause[1]; now += FRAME) { watch(); world.draw({ ...still, from: tape.frames[Math.floor(stay / tape.tick)], ms: stay, at: now, isStill: true }) }
      late = pause[1]; now = stay; ticked = -1; again = true
      for (const one of all) if (one[0] * 1000 > stay && !one[3]) one[3] = true
    }
    if (now >= tape.end) {
      if (!rested) world.view({ ...panel, step: 'rest', result: tape.result })
      rested = true
      world.draw({ from: tape.frames.at(-1), to: tape.frames.at(-1), newest: tape.frames.at(-1), mix: 0, ms: tape.end, at, isStill: true })
      continue
    }
    const sent = tape.codes.find(([when]) => when > now - FRAME && when <= now)
    if (sent?.[1].some(Boolean)) world.intent(sent[1], at, sent[1].map(() => sent[2]))
    const k = Math.min(tape.frames.length - 1, Math.floor(now / tape.tick)), to = tape.frames[Math.min(tape.frames.length - 1, k + 1)]
    world.draw({ from: tape.frames[k], to, newest: to, mix: Math.min(1, now / tape.tick - k), ms: now, at, isStill: false })
  }
  return { cues: all.map(one => one.slice(0, 3)), end: tape.end / 1000, from: first / 1000, to: tape.end / 1000 + card, result: tape.result }
}

// A page with the real audio.js and the real files. `t` closes it, as in a test. `folder`: with the piece that's there, and not the game's own.
export async function openSound(t, folder = GAME) {
  const other = pieceOf(folder)
  const server = createServer((request, response) => {
    const name = /^\/games\/lantern\/(sound\/[a-z]+\.m4a|audio\.js|music\.js)$/.exec(request.url)?.[1]
    if (request.url === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><script src="/games/lantern/music.js"></script><script src="/games/lantern/audio.js"></script>')
    if (!name) return response.writeHead(404).end()
    const file = /(\w+)\.m4a$/.exec(name)?.[1], from = other.files.includes(file) ? other.path(file) : join(name === 'music.js' ? folder : GAME, name)
    response.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript' : 'audio/mp4' }).end(readFileSync(from))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const browser = await openBrowser(t, { gpu: process.platform === 'darwin', args: ['--mute-audio'] }) // The installed Chrome has AAC.
  if (!browser) return null
  const page = await browser.page({ width: 320, height: 200, url: `http://127.0.0.1:${server.address().port}/` })
  await page.until('window.HafaLanternAudio', 'the sound')
  await page.run(`window.render = async (cues, from, to, options) => {
    await HafaLanternAudio.load()
    const rate = 48000, audio = new OfflineAudioContext(2, Math.ceil((to - from) * rate), rate), play = HafaLanternAudio.synth(audio, audio.destination, options)
    window.most = 0
    for (const [at, name, level] of cues) if (at >= from && at < to) { play(name, at - from, level); window.most = Math.max(window.most, play.voices(at - from)) }
    const made = await audio.startRendering(), sides = [made.getChannelData(0), made.getChannelData(1)], all = new Float32Array(sides[0].length * 2)
    for (let i = 0; i < sides[0].length; i++) { all[2 * i] = sides[0][i]; all[2 * i + 1] = sides[1][i] }
    return new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1)); reader.readAsDataURL(new Blob([all.buffer])) })
  }; 0`)
  return page
}
// Two channels, one after the other in each pair, at 48 kHz.
export async function render(page, list, from, to, options = {}) {
  const text = await page.run(`render(${JSON.stringify(list)}, ${from}, ${to}, ${JSON.stringify(options)})`), bytes = Buffer.from(text, 'base64')
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
}
export const middle = data => Float32Array.from({ length: data.length / 2 }, (_, i) => (data[2 * i] + data[2 * i + 1]) / 2)
export function stereo(data, rate = 48_000) {
  const bytes = Buffer.alloc(44)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + data.length * 4, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(3, 20); bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 8, 28); bytes.writeUInt16LE(8, 32); bytes.writeUInt16LE(32, 34); bytes.write('data', 36); bytes.writeUInt32LE(data.length * 4, 40)
  return Buffer.concat([bytes, Buffer.from(data.buffer, data.byteOffset, data.byteLength)])
}

// How the music stands against the effects, place by place: [name, from, to, music, routine, big], in LUFS.
// Routine is what comes all the time: feet, moves, warnings, touches, cleared rows, and the weather. Each big cue is [name, its loudest 0.4 s].
export const BIG = ['hit', 'shield', 'flare', 'streak', 'spark', 'out', 'finish'], PLACES = [['Market Pier', 0, 13.35], ['First breath', 13.35, 16], ['Mangrove Cut', 16, 30.5], ['Second breath', 30.5, 33.5],
  ['Storm Wall', 34, 45.4], ['Third breath', 45.4, 48], ['The climb', 48, 52], ['Lantern Tower', 52, 60]]
export async function balance(page, run = cues(WHOLE)) {
  const part = async (list, options) => middle(await render(page, list, 0, 62, options)), big = run.cues.filter(([, name]) => BIG.includes(name))
  const all = await part(run.cues), music = await part(run.cues, { effects: false }), routine = await part(run.cues.filter(one => !big.includes(one)), { music: false }), loud = await part(big, { music: false })
  const cut = (data, from, to) => data.subarray(Math.round(from * RATE), Math.round(to * RATE))
  return PLACES.map(([name, from, to]) => ({ name, all: loudness(cut(all, from, to)), music: loudness(cut(music, from, to)), routine: loudness(cut(routine, from, to)),
    big: big.filter(([at]) => at >= from && at < to + (to === 60 ? 1 : 0)).map(([at, what]) => [what, loudest(cut(loud, at, at + (what === 'finish' ? 2 : 1)))]) }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2], after = [], t = { after: what => after.unshift(what), diagnostic() {} }
  if (!folder) { console.error('mix.mjs <folder>'); process.exit(2) }
  try {
    const page = await openSound(t), whole = cues(WHOLE, { title: 9, card: 16 }), lost = cues(LOST, { card: 14 })
    for (const [name, one, from, to] of [['title-to-card', whole, whole.from, whole.to], ['lost', lost, 50, lost.to], ['whole-film', cues(WHOLE), 0, 68], ['lost-film', lost, 56.8, 64.8]]) {
      const made = await render(page, one.cues, from, to)
      writeFileSync(join(folder, `${name}.wav`), stereo(made))
      for (const only of ['music', 'effects']) writeFileSync(join(folder, `${name}-${only}.wav`), stereo(await render(page, one.cues, from, to, { [only === 'music' ? 'effects' : 'music']: false })))
      writeFileSync(join(folder, `${name}.json`), JSON.stringify({ from, to, cues: one.cues }))
      console.log(name, from.toFixed(1), to.toFixed(1), 'most voices', await page.run('most'))
    }
  } finally { for (const one of after) await one() }
  process.exit() // A helper of Chrome may hold its pipe for minutes.
}
