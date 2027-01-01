// The sound of a run as it goes at home: the TV's own player (live/tv.js), world.js and audio.js together, with a video that's late, is held
// up, is lost to the canvas and comes back. What's heard has to be what's on the glass. All on a clock the test moves.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { judged } from '../look/real.mjs'
import { GAME } from './piece.mjs'
import { room } from './room.mjs'

const STEP = 1000 / 30, TURN = 30 // ms from one turn of the TV's page to the next, about.
const tape = judged({ seed: 2, profile: 'good' }), script = path => readFileSync(join(GAME, path), 'utf8')
const window = {}
for (const file of ['world.js', 'music.js']) runInNewContext(script(file), { window }); runInNewContext(script('../../live/tv.js'), { window, document: {} })

// `glass(ms)`: which ms of the run the video shows then, or null while the canvas does. `each(one, ms)`: after each turn of the page.
async function home({ glass, seconds = 30, early = 0, each = () => {}, silent = [] }) {
  const one = await room({ early, options: { isAhead: () => shown !== null } }), log = [], cues = []
  let shown = null, next = null, ms = 0, at = null, turn = 0
  const emit = (name, level) => { if (name[0] !== '@') cues.push([ms, name, turn]); one.player(name, level) }
  emit.tick = one.player.tick
  const pulse = one.window.HafaLanternAudio.pulse(emit), world = window.HafaLanternWorld.create({ sound: emit, beat: pulse.tick, resetBeat: pulse.reset })
  const player = window.HafaLive.createPlayer({ now: () => one.now() * 1000, raf: run => { next = run; return 1 }, cancel: () => { next = null }, broke: error => { throw error }, behind() {}, early: () => early })
  const draw = (from, to, mix, newest) => {
    at = (from.k + (to.k - from.k) * mix) * STEP
    one.player.clock(at) // As scene.js does it.
    world.draw({ from: from.show, to: to.show, newest: newest.show, mix, ms: at, at: one.now() * 1000, isStill: false })
  }
  player.attach({ scene() {}, glass: () => shown === null ? null : [1, shown / STEP + BEFORE], draw, intent: (codes, now, ages, goesOn) => { if (goesOn !== undefined) one.player.skip(goesOn); world.intent(codes, now, ages) } }) // As scene.js does it too.
  const BEFORE = 30, frame = k => ({ r: 1, t: k + BEFORE, f: { k, show: tape.frames[Math.max(0, k)] } }) // From the last second of the count-in on.
  world.view({ stageNumber: 1, step: 'play', people: 1, courseLength: 907, pace: 'standard' })
  player.round(1)
  player.scene({ ...frame(-BEFORE), s: {} })
  ms = -1000
  for (let k = 1 - BEFORE; ms < seconds * 1000; ms += 10) {
    one.pass(10)
    for (; k * STEP <= ms; k++) { player.frame(frame(k)); for (const [when, codes] of tape.codes) if (codes.some(Boolean) && Math.round(when / STEP) === k) player.intent({ r: 1, t: k + BEFORE, i: codes }) }
    one.sound(!silent.some(([from, to]) => ms >= from && ms < to))
    if (ms % TURN) continue
    const video = glass(ms)
    shown = video === null ? null : Math.max(-1000, Math.floor(video / (1000 / 60)) * 1000 / 60) // Its own 60 pictures a second.
    turn++
    const run = next; next = null; run?.()
    log.push({ ms, glass: shown ?? at, music: one.heard(), begins: one.sources.filter(source => source.buffer.name === window.HafaLanternMusic.run.layers[0].file).length })
    each(one, ms)
  }
  const off = (from, to) => log.filter(row => row.ms >= from && row.ms < to).map(row => row.music === null ? Infinity : Math.abs(row.music * 1000 - row.glass - early))
  return { one, log, cues, world, off, begins: log.at(-1).begins, most: (from, to) => Math.round(Math.max(...off(from, to))) }
}
const BEHIND = 250

test('with a video that is late the music is where the video is, and an effect comes with its picture', async () => {
  for (const behind of [140, 320]) {
    const run = await home({ glass: ms => ms - behind })
    assert.equal(run.begins, 1)
    assert.ok(run.most(1_500, 30_000) < 60, `${run.most(1_500, 30_000)} ms off, ${behind} behind`)
    const hit = run.cues.find(([, name]) => name === 'hit')[0], plain = (await home({ glass: () => null })).cues.find(([, name]) => name === 'hit')[0]
    assert.ok(hit - plain > behind - 45 - 3 * TURN && hit - plain < behind, `${hit - plain} ms after the canvas's own`)
  }
})

test('a short hold-up: the music plays through it, never begins again, and is right once the video has caught up', async () => {
  // It stands for 0.6 s, and then goes twice as fast until it's where it was.
  const glass = ms => ms < 10_000 ? ms - BEHIND : ms < 10_600 ? 10_000 - BEHIND : Math.min(ms - BEHIND, 10_000 - BEHIND + (ms - 10_600) * 2)
  const run = await home({ glass, seconds: 16 })
  assert.equal(run.begins, 1)
  assert.ok(run.log.every(row => row.ms < 200 + BEHIND || row.music !== null), 'there was always music')
  assert.ok(run.most(13_000, 16_000) < 60, `${run.most(13_000, 16_000)} ms`)
})

test('the video is lost to the canvas and comes back: the music goes along each time, and nothing that nobody saw is heard', async () => {
  const LOST = 20_300, CANVAS = LOST + 1_000, BACK = 25_000
  const run = await home({ glass: ms => ms < LOST ? ms - BEHIND : ms < CANVAS ? LOST - BEHIND : ms < BACK ? null : ms - BEHIND })
  assert.ok(run.log.every(row => row.ms < 200 + BEHIND || row.music !== null), 'there was always music')
  assert.ok(run.begins <= 3, `it began ${run.begins} times`)
  assert.ok(run.most(CANVAS + 300, BACK) < 260 && run.most(BACK - 1_500, BACK) < 90, `${run.most(CANVAS + 300, BACK)} ms with the canvas, ${run.most(BACK - 1_500, BACK)} before it goes`)
  assert.ok(run.most(BACK + 2_000, 30_000) < 260 && run.most(28_500, 30_000) < 150, `${run.most(28_500, 30_000)} ms with the video again`)
  // Nothing is said twice when the video is back and shows the last moments again.
  const big = run.cues.filter(([, name]) => ['hit', 'spark', 'streak'].includes(name)).map(([, name]) => name).join()
  assert.equal(big, (await home({ glass: () => null })).cues.filter(([, name]) => ['hit', 'spark', 'streak'].includes(name)).map(([, name]) => name).join())
})

test('the canvas takes over a second later in the run: what happened in between isn\'t heard all at once', async () => {
  let said = 0, heard = 0
  for (const lost of [7_300, 9_300, 12_300, 20_300, 21_300, 23_800]) {
    const to = lost + 1_000, run = await home({ glass: ms => ms < lost ? ms - BEHIND : ms < to ? lost - BEHIND : null, seconds: to / 1000 + 0.5 })
    const now = run.cues.filter(([ms]) => Math.abs(ms - to) < TURN), made = run.one.sources.filter(source => source.buffer.name === 'effects' && Math.abs(source.at * 1000 - 11_018 - to) < TURN).length
    said += now.length; heard += made
    assert.ok(made <= 1 || now.some(([, name]) => ['hit', 'shield', 'flare'].includes(name)), `${made} sounds at once at ${to}: ${now.map(([, name]) => name)}`)
  }
  assert.ok(said >= 12 && heard <= said / 2, `world.js says ${said} things in those moments, and ${heard} are heard`)
})

test('a jump or a step that waited for a picture nobody saw isn\'t heard when the canvas takes over', async () => {
  const clips = (await room()).audio.clips(), small = ['jump', 'duck', 'swish', 'stepWood', 'stepWet', 'stepStone'].flatMap(name => clips[name].map(([at]) => at))
  const moves = tape.codes.filter(([when, codes]) => when > 5_000 && when < 40_000 && codes[0] > 0 && codes[0] < 5).map(([when]) => when).filter((_, i) => i % 2 === 0)
  let waited = 0
  for (const when of moves) {
    const lost = Math.ceil((when - 300) / TURN) * TURN, to = lost + 900, run = await home({ glass: ms => ms < lost ? ms - BEHIND : ms < to ? lost - BEHIND : null, seconds: to / 1000 + 0.3 })
    const made = run.one.sources.filter(source => source.buffer.name === 'effects' && Math.abs(source.at * 1000 - 11_018 - to) < TURN && small.some(at => Math.abs(source.from - 0.25 - at) < 0.002))
    waited += run.cues.filter(([ms, name]) => Math.abs(ms - to) < TURN && ['rise', 'duck', 'step'].includes(name)).length
    assert.equal(made.length, 0, `${made.length} at ${to}`)
  }
  assert.ok(waited >= 8, `${waited} moves waited in ${moves.length} runs`)
})

test('scene.js tells the sound how far the picture goes on before a gesture that waited, and nothing for one that comes at once', () => {
  const said = [], sound = name => { if (name[0] !== '@') said.push(name) }, element = () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, getContext: () => ({}) })
  sound.skip = ms => said.push(ms)
  const scope = { window: { HafaLanternWorld: window.HafaLanternWorld, HafaLanternMesh: { create: () => null }, HafaLanternAudio: { pulse: () => ({ tick() {}, reset() {} }) }, HafaBody: { add: (_, panel) => { scope.panel = panel } } }, document: { createElement: element } }
  for (const file of ['scene.js', 'screen.js']) runInNewContext(script(file), scope)
  const { create } = scope.window.HafaLanternScene
  scope.window.HafaLanternScene = { create: (host, options) => create(host, { ...options, sound }) }
  scope.panel.mount({ stage: element() })
  scope.panel.view({ stageNumber: 1, step: 'play', people: 1, courseLength: 907, pace: 'standard' })
  scope.panel.intent([3, 0], 1_000, [0, 0], 700); scope.panel.intent([4, 0], 2_000, [0, 0])
  assert.deepEqual(said, [700, 'rise', 'duck'])
})

const warm = window.HafaLanternMusic.run.layers.find(one => one.lanterns) // Not in every piece.
// A picture of the run with other numbers for its runners: [lanterns, streak] of each.
const picture = (k, ...runners) => [tape.frames[k][0], tape.frames[k][1], runners.map(([lanterns, streak], seat) => Object.assign([...tape.frames[k][2][0]], { 0: lanterns, 2: streak, 20: seat }))]
const show = (world, k, frame, at = k * STEP) => world.draw({ from: frame, to: frame, newest: frame, mix: 0, ms: k * STEP, at, isStill: false })

test('a streak of six has higher notes than one of three, and each runner hears their own', async () => {
  const notes = async (...steps) => {
    const one = await room(), pulse = one.window.HafaLanternAudio.pulse(one.player), world = window.HafaLanternWorld.create({ sound: one.player, beat: pulse.tick, resetBeat: pulse.reset })
    const string = one.audio.clips().string[0][0], made = []
    world.view({ stageNumber: 1, step: 'play', people: steps[0].length, courseLength: 907, pace: 'standard' })
    steps.forEach((runners, i) => {
      const before = one.sources.length
      show(world, 60 + i, picture(60 + i, ...runners)); one.pass(200)
      made.push(one.sources.slice(before).filter(source => source.buffer.name === 'effects' && Math.abs(source.from - 0.25 - string) < 0.01).map(source => Math.round(74 + 12 * Math.log2(source.playbackRate.value))))
    })
    return made
  }
  const pier = Array.from(window.HafaLanternMusic.places[0].notes), three = pier.slice(2, 5), six = pier.slice(4, 7)
  assert.deepEqual(await notes([[3, 2]], [[3, 3]], [[3, 4]], [[3, 5]], [[3, 6]]), [[], three, [], [], six])
  assert.deepEqual(await notes([[3, 7], [3, 2]], [[3, 7], [3, 3]], [[3, 7], [3, 5]], [[3, 7], [3, 6]]), [[], three, [], six])
})

test('a page that comes in the middle of a run has the music of the lanterns that are left', { skip: !warm }, async () => {
  for (const [runners, left] of [[[[3, 0]], 3], [[[1, 0]], 1], [[[2, 0], [3, 0]], 2], [[[2, 0], [2, 0]], 1], [[[0, 0], [3, 0]], 1]]) {
    const one = await room(), pulse = one.window.HafaLanternAudio.pulse(one.player), world = window.HafaLanternWorld.create({ sound: one.player, beat: pulse.tick, resetBeat: pulse.reset })
    world.view({ stageNumber: 1, step: 'play', people: runners.length, courseLength: 907, pace: 'standard' })
    for (let k = 600; k < 630; k++) { show(world, k, picture(k, ...runners)); one.pass(30) }
    const { gain } = one.sources.findLast(source => source.buffer.name === warm.file).to
    assert.deepEqual([gain.steps[0][1], gain.last], [warm.lanterns[left], warm.lanterns[left]], `${JSON.stringify(runners)}: from its first moment on`)
  }
})

test('a hit takes one lantern from the music, not two', { skip: !warm }, async () => {
  const lost = judged({ seed: 5, profile: 'clumsy', centre: null }), one = await room(), heard = []
  const emit = (name, level) => { heard.push([name, level]); one.player(name, level) }, pulse = one.window.HafaLanternAudio.pulse(emit), world = window.HafaLanternWorld.create({ sound: emit, beat: pulse.tick, resetBeat: pulse.reset })
  const levels = new Set()
  world.view({ stageNumber: 1, step: 'play', people: 1, courseLength: 907, pace: 'standard' })
  lost.frames.slice(0, -1).forEach((frame, k) => {
    show(world, k, frame); one.pass(30)
    const now = one.sources.findLast(source => source.buffer.name === warm.file)
    if (now && frame[2][0][0]) { levels.add(frame[2][0][0]); assert.equal(now.to.gain.last, warm.lanterns[frame[2][0][0]], `${frame[2][0][0]} left at ${Math.round(k * STEP)} ms`) }
  })
  assert.deepEqual([...levels], [3, 2, 1])
})

test('switched off and on, also while the picture changes sides: it goes on where the picture is', async () => {
  const run = await home({ glass: ms => ms < 12_000 ? ms - BEHIND : ms < 14_000 ? null : ms - BEHIND, seconds: 20, silent: [[8_000, 10_000], [13_000, 15_000]] })
  assert.ok(run.log.filter(row => row.ms > 8_100 && row.ms < 10_000 || row.ms > 13_100 && row.ms < 15_000).every(row => row.music === null))
  assert.ok(run.most(10_400, 11_900) < 60 && run.most(15_400, 20_000) < 60, `${run.most(10_400, 11_900)} and ${run.most(15_400, 20_000)} ms`)
})

test('a picture that stands for long ends the music softly, without an ending, and it goes on with it', async () => {
  const run = await home({ glass: ms => ms < 10_000 ? ms - BEHIND : ms < 13_000 ? 10_000 - BEHIND : ms - BEHIND, seconds: 16 }), at = ms => run.log.find(row => row.ms >= ms).music
  assert.ok(at(11_000) !== null && at(12_000) === null && at(13_400) !== null)
  assert.ok(run.most(13_400, 16_000) < 60)
  assert.ok(!run.one.sources.some(source => source.buffer.name === 'lost'))
})

test('one setting plays everything earlier, for a speaker that is late: with a video the effects too, on the canvas the music', async () => {
  const early = 120, glass = ms => ms - BEHIND, run = await home({ glass, early }), plain = await home({ glass })
  assert.ok(run.most(1_500, 30_000) < 60, `${run.most(1_500, 30_000)} ms off`)
  for (const name of ['hit', 'spark', 'rise']) {
    const before = plain.cues.find(one => one[1] === name)[0] - run.cues.find(one => one[1] === name)[0]
    assert.ok(Math.abs(before - early) <= TURN + 10, `${name} ${before} ms earlier`)
  }
  const canvas = await home({ glass: () => null, early, seconds: 10 })
  assert.ok(canvas.most(1_500, 10_000) < 60, `${canvas.most(1_500, 10_000)} ms off on the canvas`)
})

test('every way a run can end is said: the light in the tower, the last lantern, or only that it is over', () => {
  const end = (...runners) => {
    const cues = [], frame = tape.frames[300], world = window.HafaLanternWorld.create({ sound: (name, level) => cues.push(name[0] === '@' ? [name, level] : name) })
    const view = { stageNumber: 1, people: runners.length, courseLength: 907, pace: 'standard' }
    world.view({ ...view, step: 'play' }); world.draw({ from: frame, to: frame, newest: frame, mix: 0, ms: 10_000, at: 1_000, isStill: false })
    cues.length = 0
    world.view({ ...view, step: 'rest', result: { runners: runners.map((one, seat) => ({ seat, score: 0, distance: 900, endedAt: 60_000, health: 2, medal: 0, delivered: false, almost: false, unseen: false, left: false, ...one })) } })
    return cues
  }
  assert.deepEqual(end({ delivered: true, medal: 3 }), [['@medals', 4], 'finish'])
  for (const how of ['almost', 'unseen', 'left']) assert.deepEqual(end({ [how]: true, medal: 1 }), [['@medals', 2], 'over'], how)
  assert.deepEqual(end({ health: 0 }), ['musicDip', 'out', ['@medals', 1], 'over'])
  assert.deepEqual(end({ unseen: true, medal: 1 }, { delivered: true, medal: 2 }), [['@medals', 3], 'finish'])
})
