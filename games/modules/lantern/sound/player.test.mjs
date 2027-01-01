// When Lantern Run's sound begins, follows and stops, on a clock the test moves. Nothing here makes a sound: the audio is a list.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { pieceOf } from './piece.mjs'
import { room } from './room.mjs'

// What the recordings of the piece are called, whichever one the game has. Not every piece has layers for the lanterns and the streak.
const { music, files } = pieceOf(), LAYERS = music.run.layers.map(one => one.file), [FIRST, ...OTHERS] = LAYERS, RUN = [...LAYERS].sort(), ALL = files.length + 1, TITLE = music.title.file, KIND = music.nearly.file
const WARM = music.run.layers.find(one => one.lanterns), GLOW = music.run.layers.find(one => one.streak)

test('the title plays as soon as it is there, and the run takes over on its first beat', async () => {
  const one = await room()
  assert.equal(one.asked.length, ALL)
  one.pass(200)
  assert.deepEqual(one.playing(), [TITLE])
  one.pulse.reset(); one.pass(1000)
  assert.deepEqual(one.playing(), [TITLE], 'softly under the counting')
  one.run(1000)
  assert.deepEqual(one.playing(), RUN)
})

test('a pause stops the music at once, and it goes on where the course is', async () => {
  const one = await room()
  one.pulse.reset(); one.run(5000)
  one.pass(330)
  assert.deepEqual(one.playing(), [])
  one.pass(4000)
  assert.deepEqual(one.playing(), [], 'and it stays quiet')
  one.run(100)
  assert.deepEqual(one.playing(), RUN)
  const again = one.sources.findLast(source => source.buffer.name === FIRST)
  assert.ok(Math.abs(again.from - 0.25 - 5) < 0.05, `from ${again.from}`)
})

test('it follows the clock of the course, and begins again only when it is really off', async () => {
  const one = await room(), starts = () => one.sources.filter(source => source.buffer.name === FIRST).length
  one.pulse.reset(); one.run(3000)
  assert.equal(starts(), 1)
  one.from(3040); one.run(1000)
  assert.equal(starts(), 1, 'forty milliseconds are made up for on the way')
  one.from(9000); one.run(500)
  assert.equal(starts(), 2)
  assert.deepEqual(one.playing(), RUN)
})

test('leaving stops everything and gives the memory back', async () => {
  const one = await room()
  one.pulse.reset(); one.run(2000); one.player('finish'); one.pass(1000)
  assert.ok(one.playing().length > 0)
  one.player.close()
  assert.deepEqual(one.playing(), [])
  assert.equal(one.sources.filter(source => source.end > one.now()).length, 0, 'nothing waits to be played either')
  assert.equal(one.timers.size, 0)
  one.player('hit'); one.pass(100)
  assert.deepEqual(one.playing(), [])
  await one.audio.load() // Only because nothing was kept.
  assert.equal(one.asked.length, 2 * ALL)
})

test('another game ends the last ending at once', async () => {
  for (const end of ['finish', 'out']) {
    const one = await room()
    one.pulse.reset(); one.run(2000); one.player(end); one.pass(3000)
    assert.ok(one.playing().length > 0, end)
    one.pulse.reset(); one.pass(450)
    assert.deepEqual(one.playing(), [TITLE], end)
    assert.equal(one.sources.filter(source => source.at > one.now() && source.end > source.at).length, 0, `${end}: no fireworks from before`)
  }
})

test('while anybody still runs there is nothing of an ending, not even in a pause', async () => {
  for (const paused of [20, 100, 400, 700, 1200, 2000]) {
    const one = await room()
    one.pulse.reset(); one.run(5000); one.player('out'); one.run(paused)
    assert.deepEqual(one.playing().filter(name => name !== 'effects'), RUN, `${paused} ms after the first one's last lantern`)
    one.pass(3000)
    assert.deepEqual(one.playing(), [], `paused ${paused} ms after it`)
    one.run(300)
    assert.deepEqual(one.playing(), RUN)
    assert.ok(!one.sources.some(source => source.buffer.name === KIND), 'it was never even begun')
    one.player('out'); one.pass(900)
    assert.ok(one.playing().includes(KIND), 'until the other one is out as well')
  }
})

test('after the last lantern the ending comes, also when its word is late', async () => {
  for (const late of [0, 100, 400]) {
    const one = await room()
    one.pulse.reset(); one.run(5000); one.pass(late)
    const out = one.now()
    one.player('out'); one.pass(900)
    assert.deepEqual(one.playing().filter(name => name !== 'effects'), [KIND], `${late} ms later`)
    assert.ok(Math.abs(one.sources.find(source => source.buffer.name === KIND).at - out - 0.57) < 0.03, 'with the picture')
    one.pass(8000)
    assert.ok(one.playing().includes(TITLE), 'and then the title again, until somebody runs')
  }
})

test('on a slow TV each part of the music joins in when it has come, in step with the others', async () => {
  const one = await room({ late: OTHERS }), last = name => one.sources.findLast(source => source.buffer.name === name)
  one.pulse.reset(); one.run(3000)
  assert.deepEqual(one.playing(), [FIRST])
  for (const name of OTHERS) {
    await one.arrive(name); one.run(1500)
    assert.ok(one.playing().includes(name), name)
    const core = last(FIRST), mine = last(name)
    assert.ok(Math.abs((mine.from - mine.at) - (core.from - core.at)) < 0.02, `${name} is ${mine.from - mine.at - core.from + core.at} s off`)
  }
  assert.equal(one.sources.filter(source => source.buffer.name === FIRST).length, 1, 'and nothing had to begin again')
  assert.deepEqual(one.playing(), RUN)
})

test('switched off and on again, the title is back, and a run has the lanterns and the streak it had', async t => {
  const one = await room()
  one.pass(300); one.sound(false); one.pass(200)
  assert.deepEqual(one.playing(), [])
  one.sound(true); one.pass(200)
  assert.deepEqual(one.playing(), [TITLE])
  one.player('finish'); one.sound(false); one.pass(400); one.sound(true); one.pass(300)
  assert.deepEqual(one.playing(), [TITLE], 'under the card')
  if (!WARM || !GLOW) return t.diagnostic('this piece has no layers for them')
  one.pulse.reset(); one.run(3000, { streak: 6, lanterns: 3 }); one.pulse.tick(3000, 0, 6, false, 2); one.player('hit')
  const loud = () => [WARM, GLOW].map(({ file }) => one.sources.findLast(source => source.buffer.name === file).to.gain.last)
  one.run(200, { streak: 6 }); one.pulse.tick(3200, 0, 3); one.pulse.tick(3220, 0, 6)
  const before = loud()
  one.sound(false); one.pass(100)
  one.player('hit'); one.pulse.tick(3240, 0, 3, false, 1) // Nobody hears it, and it counts.
  one.sound(true); one.pulse.tick(3260, 0, 3); one.from(3300); one.run(600, { streak: 3 })
  const after = loud()
  assert.deepEqual(before, [WARM.lanterns[2], GLOW.streak[2]])
  assert.deepEqual(after, [WARM.lanterns[1], GLOW.streak[1]])
})

test('a title that came while the sound was off, without a word on how loud, is there when it is on', async () => {
  const one = await room()
  one.pulse.reset(); one.run(2000); one.sound(false); one.pass(100)
  one.player('@title') // As world.js says it when somebody stops in the middle.
  one.pass(500); one.sound(true); one.pass(800)
  assert.deepEqual(one.playing(), [TITLE])
  assert.equal(one.sources.findLast(source => source.buffer.name === TITLE).to.gain.last, one.window.HafaLanternMusic.title.level)
})

test('an ending that is over leaves nothing behind', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000); one.pass(600); one.pulse.reset(); one.pass(1000)
  const before = one.gains()
  for (const end of ['finish', 'out', 'finish']) for (const long of [3000, 15000]) {
    one.from(0); one.run(1000); one.player(end); one.pass(long); one.pulse.reset(); one.pass(4000)
    assert.equal(one.gains(), before, `${end}, left after ${long} ms`)
  }
})

test('without its files, or with the sound off, the game goes on in silence', async () => {
  const none = await room({ files: false })
  none.pulse.reset(); none.run(1000); none.player('hit'); none.player('finish'); none.pass(1000); none.player.close()
  assert.equal(none.sources.length, 0)
  const off = await room({ bus: false })
  off.pulse.reset(); off.run(1000); off.player('hit')
  assert.equal(off.sources.length, 0)
  off.sound(true); off.run(500)
  assert.deepEqual(off.playing(), RUN, 'switched on in the middle')
  off.sound(false); off.pass(100)
  assert.deepEqual(off.playing(), [])
})

test('never more than twenty voices, whatever comes at once', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000, { streak: 6 })
  for (let i = 0; i < 60; i++) { for (const cue of ['hit', 'flare', 'streak', 'spark', 'step', 'land']) one.player(cue); one.pass(60); assert.ok(one.playing().length <= 20, `${one.playing().length}`) }
})

test('the ending is got ready a little at a time, and all before it is needed', async () => {
  const one = await room()
  one.pulse.reset(); one.run(1000)
  const before = one.sources.length, starts = one.now()
  one.player('finish')
  assert.ok(one.sources.length - before <= 3)
  let most = 0
  for (let k = 0; k < 20; k++) { const was = one.sources.length; one.pass(60); most = Math.max(most, one.sources.length - was) }
  assert.ok(most <= 4, `${most} in one go`)
  const party = one.sources.slice(before)
  assert.ok(party.length > 30)
  assert.ok(party.every(source => source.at > starts), 'none of them late')
})

test('no fireworks where things are to stay calm', async () => {
  const count = async options => { const one = await room({ options }); one.pulse.reset(); one.run(1000); one.player('finish'); one.pass(1100); return one.sources.length }
  assert.ok(await count({ steady: true }) < await count({}) - 10)
})

test('a run that ends with a lantern and no light in the tower has its kind ending too, and a medal there has its note', async () => {
  for (const [medal, notes] of [[1, 1], [0, 0]]) {
    const one = await room(), bell = one.audio.clips().bell[0][0]
    one.pulse.reset(); one.run(5000); one.player('@medals', medal + 1); one.player('over')
    const over = one.now(), before = one.sources.length
    one.pass(900)
    const song = one.sources.find(source => source.buffer.name === KIND)
    assert.ok(song && Math.abs(song.at - over - 0.57) < 0.03, 'with the picture')
    assert.equal(one.sources.slice(before).filter(source => source.buffer.name === 'effects' && Math.abs(source.from - 0.25 - bell) < 0.01).length, notes)
    one.pass(8000)
    assert.ok(one.playing().includes(TITLE))
  }
})

test('as many bells as medals on the card, whatever the lanterns say', async () => {
  for (const medals of [2, 3]) {
    const one = await room(), bell = one.audio.clips().bell[0][0]
    one.pulse.reset(); one.run(3000); one.player('@medals', medals + 1); one.player('finish'); one.pass(3000)
    assert.equal(one.sources.filter(source => source.buffer.name === 'effects' && Math.abs(source.from - 0.25 - bell) < 0.01).length, medals)
  }
})

test('the tower, the flowers and the medals sound when look/ shows them, also for a speaker that is late', async () => {
  const look = name => readFileSync(new URL(`../look/${name}.js`, import.meta.url), 'utf8'), number = (text, form) => form.exec(text).slice(1).map(Number)
  const [lands] = number(look('finish'), /LANDS = ([\d.]+)/), [first, every, sway, turn] = number(look('finish'), /start = ([\d.]+) \+ shot \* ([\d.]+) \+ ([\d.]+) \* sin\( shot \* ([\d.]+) \)/)
  const [card, lost] = number(look('signs'), /since = age - \(result\.delivered \? ([\d.]+) : ([\d.]+)\)/), [medal, next] = number(look('signs'), /late = t - ([\d.]+) - i \* ([\d.]+)/)
  for (const early of [0, 120]) {
    const one = await room({ early }), clips = one.audio.clips(), times = (name, from) => one.sources.filter(source => source.at > from && source.buffer.name === 'effects' && clips[name].some(([at]) => Math.abs(source.from - 0.25 - at) < 0.002)).map(source => source.at - from + early / 1000).sort((a, b) => a - b)
    const close = (made, wanted, what) => { assert.equal(made.length, wanted.length, what); made.forEach((at, i) => assert.ok(Math.abs(at - wanted[i]) < 0.05, `${what} ${i} at ${at.toFixed(2)}, shown at ${wanted[i].toFixed(2)}`)) }
    one.pulse.reset(); one.run(3000); one.player('@medals', 4)
    const end = one.now()
    one.player('finish'); one.pass(2500)
    close(times('tower', end), [lands], 'the tower')
    close(times('burst', end), [0, 1, 2, 3, 4, 5].map(k => first + k * every + sway * Math.sin(k * turn)), 'a flower')
    close(times('bell', end), [0, 1, 2].map(i => card + medal + i * next), 'a medal')
    one.pulse.reset(); one.pass(1000); one.from(0); one.run(3000); one.player('@medals', 2)
    const out = one.now()
    one.player('over'); one.pass(2000)
    close(times('bell', out), [lost + medal], 'the kind medal')
  }
})

test('how the sound went, for the log: what the browser says about it, and -1 for what it does not', async () => {
  const one = await room({ early: 80, says: { sampleRate: 48000, baseLatency: 0.0107, outputLatency: 0.19, getOutputTimestamp: () => ({ contextTime: one.now() - 0.21, performanceTime: one.now() * 1000 }) } })
  one.pulse.reset(); one.run(5000)
  const [on, files, open, rate, base, output, stamp, coarse, early, begins, off, off95] = one.player.said()
  assert.deepEqual([on, files, rate, base, output, stamp, early, begins], [1, ALL, 48000, 11, 190, 210, 80, 1])
  assert.ok([open, coarse, off, off95].every(n => Number.isInteger(n) && n >= 0) && off95 < 40)
  assert.deepEqual(Array.from((await room({ says: { sampleRate: 44100 } })).player.said()).slice(3, 7), [44100, -1, -1, -1])
  assert.deepEqual(Array.from((await room({ bus: false })).player.said()).slice(0, 7), [0, ALL, 0, -1, -1, -1, -1])
})
