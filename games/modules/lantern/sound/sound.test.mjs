// What the files of Lantern Run hold, and what comes out when its own audio.js plays them in a hidden Chrome: worked out offline, muted, never heard.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import test from 'node:test'
import { LOST, WHOLE, cues, middle, openSound, render } from './mix.mjs'
import { RATE, db, loudest, loudness, peak, powers } from './dsp.mjs'
import { piece } from './check.mjs'
import { EFFECTS, NOTES } from './effects.mjs'
import { LAYERS, PIECES } from './score.mjs'

const MB = 1024 * 1024, read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const files = readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.m4a')), code = read('../audio.js')
const clips = JSON.parse(/var CLIPS = (.*?); \/\//.exec(code)[1])
const level = power => -0.691 + 10 * Math.log10(power + 1e-12)
// The longest stretch below `low` LUFS, in seconds.
const silence = (data, low = -50) => { let now = 0, most = 0; for (const one of powers(data, 0.05)) { now = level(one) < low ? now + 1 : 0; most = Math.max(most, now) } return most * 0.05 }

test('the sounds weigh little, are all listed, and every recording says where it is from', () => {
  const size = files.reduce((sum, name) => sum + statSync(new URL(name, import.meta.url)).size, 0)
  assert.ok(size <= 3 * MB, `${size}`)
  assert.deepEqual(JSON.parse(read('../game.json')).tv.filter(name => name.endsWith('.m4a')).sort(), files.map(name => `sound/${name}`).sort())
  for (const name of files) assert.match(code, new RegExp(`FILES = .*'${name.slice(0, -4)}'`))
  const samples = Object.entries(JSON.parse(read('samples.json'))), said = read('SOURCES.md').split('\n')
  for (const [name, { at, sha256 }] of samples) {
    assert.match(at, /^https:\/\/(raw\.githubusercontent\.com\/sgossner\/(VCSL|VSCO-2-CE)\/[0-9a-f]{40}\/|freepats\.zenvoid\.org\/|opengameart\.org\/|cdn\.freesound\.org\/previews\/)/, name)
    assert.match(sha256, /^[0-9a-f]{64}$/)
    const line = said.find(one => one.startsWith(`| \`${name}\``))
    assert.ok(line?.includes(at) && line.endsWith('| CC0 1.0 |'), `${name} in SOURCES.md`)
  }
  for (const [file] of Object.values(EFFECTS).flatMap(one => one.takes.flat())) assert.ok(samples.some(([name]) => name === file), file)
})

test('each effect is in the file as often as its recipe says, and the frequent ones at least three times', () => {
  const made = piece('effects')
  assert.deepEqual(Object.keys(clips).sort(), [...Object.keys(EFFECTS), ...Object.keys(NOTES)].sort())
  for (const [name, one] of Object.entries(EFFECTS)) assert.equal(clips[name].length, one.takes.length, name)
  for (const name of ['stepWood', 'stepWet', 'stepStone', 'swish', 'jump', 'landWood', 'landStone', 'duck', 'near', 'crate', 'rail', 'beam', 'scrape', 'thunder', 'burst']) assert.ok(clips[name].length >= 3, name)
  for (const [name, takes] of Object.entries(clips)) for (const [from, long] of takes) {
    const data = made.slice(Math.round(from * RATE), Math.round((from + long) * RATE)), want = (EFFECTS[name] ?? NOTES[name]).loud
    assert.ok(loudest(data) > want - 3 && loudest(data) < want + 1.5, `${name} at ${from}: ${loudest(data).toFixed(1)} for ${want}`)
    assert.ok(Math.abs(data[0]) < 0.02 && Math.abs(data.at(-1)) < 0.02, `${name} at ${from} begins and ends without a click`)
  }
})

test('the title goes round without a click, and nobody hears where', () => {
  const title = piece('title'), at = [0.3, 32.3].map(one => Math.round(one * RATE)), long = Math.round(0.2 * RATE)
  let off = 0, all = 0
  for (let i = -long; i < long; i++) { off += (title[at[0] + i] - title[at[1] + i]) ** 2; all += title[at[1] + i] ** 2 }
  assert.ok(10 * Math.log10(off / all) < -15, `${(10 * Math.log10(off / all)).toFixed(1)} dB apart around the loop`)
  assert.ok(Math.abs(title[at[1] - 1] - title[at[0]]) < 3 * Math.max(...Array.from({ length: 200 }, (_, i) => Math.abs(title[at[0] + i] - title[at[0] + i + 1]))), 'no step at the seam')
  assert.equal((at[1] - at[0]) / RATE, PIECES.title.seconds)
})

test('the run in the browser that plays it', { timeout: 120_000 }, async t => {
  const page = await openSound(t)
  if (!page) return t.skip('no Chrome')
  const kept = await page.run(`HafaLanternAudio.load().then(bank => Object.entries(bank).map(([name, one]) => [name, one.buffer.length * one.buffer.numberOfChannels * 4, one.zero]))`)
  if (!kept.length) return t.skip('this Chrome has no AAC')
  await t.test('takes at most 40 MB, and each file is found to begin where it does', () => {
    assert.equal(kept.length, files.length)
    assert.ok(kept.reduce((sum, [, bytes]) => sum + bytes, 0) <= 40e6, JSON.stringify(kept))
    for (const [name, , zero] of kept) assert.ok(zero >= 0.19 && zero < 0.35, `${name} ${zero}`)
  })

  const beats = (from, long) => Array.from({ length: long * 4 }, (_, i) => [i / 4, '@run', 1 + from + i / 4])
  await t.test('every cue makes a sound of its own, above the music', async () => {
    const names = ['step', 'swish', 'rise', 'duck', 'land', 'clear', 'spark', 'brush', 'scrape', 'hit', 'shield', 'flare', 'wash', 'surge', 'wave', 'warnRail', 'warnBoom', 'warnBlock', 'streak', 'ready', 'go', 'out', 'finish']
    const world = read('../world.js'), sent = new Set([...world.matchAll(/emit\(([^)]*)\)/g)].flatMap(([, inside]) => [...inside.matchAll(/'(\w+)'/g)].map(one => one[1])))
    for (const name of sent) assert.ok(names.includes(name) || name === 'musicDip', `${name} is a cue of world.js`)
    const list = names.flatMap((name, i) => [[i * 9, '@reset', 1], ...beats(20, 1).map(([at, ...one]) => [at + i * 9, ...one]), [i * 9 + 1, name, 1]])
    const made = middle(await render(page, list, 0, names.length * 9, { music: false }))
    names.forEach((name, i) => { const loud = loudest(made.slice((i * 9 + 1) * RATE, (i * 9 + 2.5) * RATE)); assert.ok(loud > -31, `${name} ${loud.toFixed(1)} LUFS`) })
  })

  await t.test('the music takes a hit, and comes back', async () => {
    const made = middle(await render(page, [...beats(4, 6), [2, 'hit', 1]], 0, 6, { effects: false })), plain = middle(await render(page, beats(4, 6), 0, 6, { effects: false }))
    const less = (from, to) => loudness(made.slice(from * RATE, to * RATE)) - loudness(plain.slice(from * RATE, to * RATE))
    assert.ok(Math.abs(less(0.5, 1.9)) < 0.2 && less(2.04, 2.24) < -7 && less(3.5, 5.5) > -2.5, [less(0.5, 1.9), less(2.04, 2.24), less(3.5, 5.5)].map(one => one.toFixed(1)).join())
  })

  await t.test('lanterns and streak can be heard', async () => {
    const all = []
    for (const more of [[], [['@streak', 7]], [['@lanterns', 2]]]) all.push(middle(await render(page, [...more.map(([name, value]) => [0, name, value]), ...beats(3, 8)], 0, 8, { effects: false })))
    const apart = (a, b) => loudness(a.map((one, i) => one - b[i])) - loudness(a)
    assert.ok(apart(all[0], all[1]) > -9 && apart(all[0], all[2]) > -12, `${apart(all[0], all[1]).toFixed(1)} and ${apart(all[0], all[2]).toFixed(1)} dB`)
  })

  for (const [name, run, title] of [['delivered', WHOLE, 9], ['lost', LOST, 0]]) await t.test(`from the title to the end of the card, ${name}: never silent, never too loud`, async () => {
    const one = cues(run, { title, card: 16 }), stereo = await render(page, one.cues, one.from, one.to), made = middle(stereo), loud = loudness(made)
    assert.equal(one.result.runners[0].delivered, name === 'delivered')
    assert.ok(silence(made) <= 0.5, `${silence(made)} s of silence`)
    assert.ok(loud > -19 && loud < -15.5, `${loud.toFixed(1)} LUFS`)
    assert.ok(db(peak(stereo)) < -1.5, `peak ${db(peak(stereo)).toFixed(1)} dB`)
    assert.ok(await page.run('most') <= 20)
  })
})

test('the run is as long as the course and has its four layers', () => {
  const long = LAYERS.map(name => piece(name).length / RATE)
  for (const one of long) assert.ok(one > 61.4, `${one}`)
})
