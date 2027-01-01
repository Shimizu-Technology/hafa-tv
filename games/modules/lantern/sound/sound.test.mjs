// What the files of Lantern Run hold, and what comes out when its own audio.js plays them in a hidden Chrome: worked out offline, muted, never heard.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import test from 'node:test'
import { BIG, middle, openSound, render } from './mix.mjs'
import { RATE, filter, loudest, loudness } from './dsp.mjs'
import { piece } from './check.mjs'
import { BEDS, EFFECTS, NOTES, PLAYERS } from './effects.mjs'
import { SONG } from './make.mjs'
import { pieceOf } from './piece.mjs'
import { distanceAt } from '../course.mjs'

const MB = 1024 * 1024, read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const files = readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.m4a')), code = read('../audio.js')
const clips = JSON.parse(/var CLIPS = (.*?); \/\//.exec(code)[1])

test('the sounds weigh little, are all listed, and every recording says where it is from', () => {
  const size = files.reduce((sum, name) => sum + statSync(new URL(name, import.meta.url)).size, 0)
  assert.ok(size <= 3 * MB, `${size}`)
  assert.deepEqual(JSON.parse(read('../game.json')).tv.filter(name => name.endsWith('.m4a')).sort(), files.map(name => `sound/${name}`).sort())
  assert.deepEqual(files.map(name => name.slice(0, -4)).sort(), ['effects', ...pieceOf().files].sort())
  const samples = Object.entries(JSON.parse(read('samples.json'))), said = read('SOURCES.md').split('\n')
  for (const [name, { at, sha256 }] of samples) {
    assert.match(at, /^https:\/\/(raw\.githubusercontent\.com\/sgossner\/VCSL\/[0-9a-f]{40}\/|freepats\.zenvoid\.org\/|opengameart\.org\/|cdn\.freesound\.org\/previews\/)/, name)
    assert.match(sha256, /^[0-9a-f]{64}$/)
    const line = said.find(one => one.startsWith(`| \`${name}\``))
    assert.ok(line?.includes(at) && line.endsWith('| CC0 1.0 |'), `${name} in SOURCES.md`)
  }
  const needed = new Set([...Object.values(EFFECTS).flatMap(one => one.takes.flat()), ...Object.values(BEDS).flat()].map(([file]) => file)), names = samples.map(([name]) => name)
  for (const file of needed) assert.ok(names.includes(file), file)
  for (const name of names) assert.ok(needed.has(name) || PLAYERS[name.split('/')[0]], `nothing needs ${name}`)
  for (const word of [SONG.title, SONG.by, SONG.page, SONG.sha256, 'CC0 1.0']) assert.ok(read('SOURCES.md').split('## The effects')[0].includes(word), `${word} in SOURCES.md`)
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

// How much of the power lies between two heights.
const share = (data, low, high) => { const sum = one => one.reduce((a, b) => a + b * b, 0); return sum(filter(filter(data, 'high', low), 'low', high)) / sum(data) }

test('what is heard all the time is soft to the ear', () => {
  const made = piece('effects'), high = (name, from) => clips[name].map(([at, long]) => share(made.slice(Math.round(at * RATE), Math.round((at + long) * RATE)), from, 20_000))
  for (const one of high('near', 3_000)) assert.ok(one < 0.1, `air close by has ${Math.round(100 * one)} % above 3 kHz`)
  for (const one of high('groan', 1_500)) assert.ok(one < 0.15, `a groan has ${Math.round(100 * one)} % above 1.5 kHz`)
})

test('each thunder follows a lightning of the picture', () => {
  const bolts = [...read('../look/weather.js').matchAll(/\[(\d{3}), -?\d+, [\d.]+\]/g)].map(one => Number(one[1])), when = bolts.map(metres => { let at = 0; while (distanceAt(at) < metres) at += 10; return at / 1000 })
  const thunder = [...code.matchAll(/\[([\d.]+), 'thunder'/g)].map(one => Number(one[1]))
  assert.ok(bolts.length > 4 && thunder.length > 3)
  for (const at of thunder) assert.ok(when.some(bolt => at - bolt > 0.2 && at - bolt < 0.8), `thunder at ${at}, lightning at ${when}`)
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
  await t.test('every cue makes a sound of its own, and the big ones a clear one', async () => {
    const names = ['step', 'swish', 'rise', 'duck', 'land', 'clear', 'spark', 'brush', 'scrape', 'hit', 'shield', 'flare', 'wash', 'surge', 'wave', 'warnRail', 'warnBoom', 'warnBlock', 'streak', 'ready', 'go', 'out', 'finish'] // "over" only begins an ending.
    const world = read('../world.js'), sent = new Set([...world.matchAll(/emit\(([^)]*)\)/g)].flatMap(([, inside]) => [...inside.matchAll(/'(\w+)'/g)].map(one => one[1])))
    for (const name of sent) assert.ok(names.includes(name) || ['musicDip', 'over'].includes(name), `${name} is a cue of world.js`)
    const list = names.flatMap((name, i) => [[i * 9, '@reset', 1], ...beats(20, 1).map(([at, ...one]) => [at + i * 9, ...one]), [i * 9 + 1, name, 1]])
    const made = middle(await render(page, list, 0, names.length * 9, { music: false }))
    names.forEach((name, i) => { const loud = loudest(made.slice((i * 9 + 1) * RATE, (i * 9 + 2.5) * RATE)); assert.ok(loud > (BIG.includes(name) ? -19 : -36), `${name} ${loud.toFixed(1)} LUFS`) })
  })

  await t.test('the music takes a hit, and comes back', async () => {
    const made = middle(await render(page, [...beats(4, 6), [2, 'hit', 1]], 0, 6, { effects: false })), plain = middle(await render(page, beats(4, 6), 0, 6, { effects: false }))
    const less = (from, to) => loudness(made.slice(from * RATE, to * RATE)) - loudness(plain.slice(from * RATE, to * RATE))
    assert.ok(Math.abs(less(0.5, 1.9)) < 0.2 && less(2.04, 2.24) < -7 && less(3.5, 5.5) > -2.5, [less(0.5, 1.9), less(2.04, 2.24), less(3.5, 5.5)].map(one => one.toFixed(1)).join())
  })
})
