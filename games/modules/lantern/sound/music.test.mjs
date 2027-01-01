// The music is one part that can be changed: what music.js says of a piece is true of its recordings, and the game plays it. The one that the
// game has, and film D, which waits outside the game: evidence/p30.5/music-D.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import test from 'node:test'
import { loadModules } from '../../../modules.mjs'
import { LOST, WHOLE, balance, cues, middle, openSound, render } from './mix.mjs'
import { heard } from './check.mjs'
import { RATE, db, loudness, peak, powers } from './dsp.mjs'
import { GAME, pieceOf, putIn } from './piece.mjs'
import { room } from './room.mjs'
import { RUN_MS, STAGES } from '../tuning.mjs'

const D = resolve(GAME, '../../../evidence/p30.5/music-D'), MB = 1024 * 1024
const level = power => -0.691 + 10 * Math.log10(power + 1e-12)
const silence = (data, low = -50) => { let now = 0, most = 0; for (const one of powers(data, 0.05)) { now = level(one) < low ? now + 1 : 0; most = Math.max(most, now) } return most * 0.05 }

for (const folder of [GAME, D]) test(`the piece of ${basename(folder)}`, { timeout: 120_000, concurrency: true }, async t => {
  const { music, files, path } = pieceOf(folder), isOurs = music.name === 'Carry the light', { title, run, places, home, nearly } = music

  await t.test('has its places on its bars, and eight notes for the effects in each', () => {
    for (const one of places) assert.ok(Math.abs(one.from - one.bar * run.bar) < 0.01, JSON.stringify(one))
    for (const at of STAGES) assert.ok(places.some(one => one.from * 1000 === at), `${at} ms`)
    for (const { notes } of places) assert.ok(notes.length === 8 && notes.every((note, i) => i === 0 || note > notes[i - 1]))
    assert.equal(home.medals.length, 3)
    assert.ok(run.layers.some(one => !one.lanterns && !one.streak), 'something always plays')
  })

  const sound = Object.fromEntries(files.map(name => [name, heard(path(name))])), long = name => sound[name].length / RATE
  await t.test('goes round without a click, in whole bars', () => {
    const [from, to] = title.loop, data = sound[title.file], at = [from, to].map(one => Math.round(one * RATE)), wide = Math.round(0.2 * RATE)
    assert.ok(Math.abs(to - from - title.bars[0] * title.bars[1]) < 0.001)
    let off = 0, all = 0
    for (let i = -wide; i < wide; i++) { off += (data[at[0] + i] - data[at[1] + i]) ** 2; all += data[at[1] + i] ** 2 }
    assert.ok(10 * Math.log10(off / all) < -12, `${(10 * Math.log10(off / all)).toFixed(1)} dB apart around the loop`)
    assert.ok(Math.abs(data[at[1] - 1] - data[at[0]]) < 3 * Math.max(...Array.from({ length: 200 }, (_, i) => Math.abs(data[at[0] + i] - data[at[0] + i + 1]))), 'no step at the seam')
  })
  await t.test('is long enough for the run, and the title is back before an ending leaves a hole', () => {
    for (const one of run.layers) assert.ok(long(one.file) >= run.long && run.long > RUN_MS / 1000 + 1)
    for (const one of [home, nearly]) assert.ok(long(one.file) > one.title + 0.5, `${one.file}: ${long(one.file)} s, and the title after ${one.title}`)
  })

  await t.test('is what audio.js plays, from the title to the title', async () => {
    const one = await room({ folder }), layers = run.layers.map(each => each.file).sort()
    one.pass(200)
    assert.deepEqual(one.playing(), [title.file])
    const [loop] = one.sources
    assert.ok(Math.abs(loop.loopStart - 0.25 - title.loop[0]) < 1e-6 && Math.abs(loop.loopEnd - 0.25 - title.loop[1]) < 1e-6)
    one.pulse.reset(); one.run(3000)
    assert.deepEqual(one.playing(), layers)
    for (const [end, what] of [['finish', home], ['over', nearly]]) {
      one.from(0); one.run(3000); one.player(end); one.pass(900)
      assert.ok(one.playing().includes(what.file), end)
      one.pass(what.title * 1000 + 500)
      assert.ok(one.playing().includes(title.file), `the title after ${end}`)
    }
  })

  await t.test('leads in every place, no place is louder than the others, and nothing is silent or too loud', async t => {
    const page = await openSound(t, folder)
    if (!page) return t.skip('no Chrome')
    const kept = await page.run('HafaLanternAudio.load().then(bank => Object.values(bank).reduce((sum, one) => sum + one.buffer.length * one.buffer.numberOfChannels * 4, 0))')
    if (!kept) return t.skip('this Chrome has no AAC')
    assert.ok(kept <= 40e6, `${kept} bytes when they're open`)
    const all = await balance(page), pier = all[0].all
    for (const { name, all: loud, music: band, routine, big } of all) {
      assert.ok(band - routine > (name.endsWith('breath') ? 1.5 : 2.5), `${name}: music ${band.toFixed(1)}, all the small effects ${routine.toFixed(1)}`)
      assert.ok(Math.abs(loud - pier) <= (isOurs ? 1 : 1.4), `${name} ${loud.toFixed(1)}, pier ${pier.toFixed(1)}`)
      for (const [what, one] of big) assert.ok(one - band > (what === 'finish' ? 2 : 3), `${name}: ${what} ${one.toFixed(1)}, music ${band.toFixed(1)}`)
    }
    for (const [name, which, before] of [['delivered', WHOLE, 9], ['lost', LOST, 0]]) {
      const one = cues(which, { title: before, card: 16 }), stereo = await render(page, one.cues, one.from, one.to), made = middle(stereo), loud = loudness(made)
      assert.ok(silence(made) <= 0.5, `${name}: ${silence(made)} s of silence`)
      assert.ok(loud > -19 && loud < -15.5, `${name}: ${loud.toFixed(1)} LUFS`)
      assert.ok(db(peak(stereo)) < -1.5, `${name}: peak ${db(peak(stereo)).toFixed(1)} dB`)
      assert.ok(await page.run('most') <= 20, 'voices at once')
      assert.equal(one.result.runners[0].delivered, name === 'delivered')
    }
  })
})

test('another piece is only music.js, its recordings and their names, and film D is ready but not in the game', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lantern-piece-')), game = join(root, 'modules/lantern'), games = resolve(GAME, '../..')
  t.after(() => rmSync(root, { recursive: true }))
  for (const name of readdirSync(games)) if (name !== 'modules') symlinkSync(join(games, name), join(root, name)) // What its rules import.
  cpSync(GAME, game, { recursive: true })
  const same = (a, b) => readFileSync(a).equals(readFileSync(b)), isIn = same(join(GAME, 'music.js'), join(D, 'music.js')) // Once D is the game's own, nothing changes.
  putIn(D, game)
  const mine = pieceOf(GAME).files, theirs = pieceOf(D).files
  const changed = readdirSync(GAME, { recursive: true }).filter(name => statSync(join(GAME, name)).isFile() && !(existsSync(join(game, name)) && same(join(GAME, name), join(game, name))))
  assert.deepEqual(changed.sort(), isIn ? [] : ['game.json', 'music.js', ...mine.map(name => `sound/${name}.m4a`)].sort())
  const [before, after] = [GAME, game].map(one => JSON.parse(readFileSync(join(one, 'game.json'))))
  assert.deepEqual({ ...after, tv: before.tv }, before)
  assert.deepEqual(after.tv.filter(name => name.endsWith('.m4a')), ['effects', ...theirs].map(name => `sound/${name}.m4a`))
  const loud = ['effects', ...theirs].reduce((sum, name) => sum + statSync(join(game, 'sound', `${name}.m4a`)).size, 0)
  assert.ok(loud <= 3 * MB, `${loud}`)
  const { modules, rejected } = await loadModules([join(root, 'modules')])
  assert.deepEqual([modules.map(one => one.manifest.id), rejected], [['lantern'], []])
  // And the game itself has none of it.
  assert.equal(before.shelf, false)
  for (const name of theirs) if (!mine.includes(name)) assert.ok(!before.tv.includes(`sound/${name}.m4a`) && !existsSync(join(GAME, 'sound', `${name}.m4a`)))
})
