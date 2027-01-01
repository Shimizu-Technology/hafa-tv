// The shared part of the storybook look: joints that are missing or wrong, how light the scene gets, and that no other game
// sees anything of it. How it looks is in evidence/p27.4/ and in the real pages.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { addModuleFiles } from '../http.mjs'
import { loadModules } from '../modules.mjs'
import { JOINT, MOVES, STAND, asSeen, moved } from '../test-moves.mjs'
import { createWent, gameOf } from '../went.mjs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const FILES = ['paint.js', 'figure.js', 'stage.js']
const page = vm.createContext({ console })
for (const file of FILES) vm.runInContext(read(file), page)
const { HafaStory: story } = page

// --- The figure ---

const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const BONES = { upper: [[1, 3], [2, 4]], fore: [[3, 5], [4, 6]], thigh: [[7, 9], [8, 10]], shin: [[9, 11], [10, 12]] }

// The TV paints 60 times a second, and the camera looks `looks` times. Returns the fastest any joint went, in units a picture.
function follow(joints, looks, ms = 3_000) {
  const one = story.follower()
  let before = null
  let fastest = 0
  for (let at = 0; at < ms; at += 1000 / 60) {
    const seen = Math.floor(at * looks / 1000) * 1000 / looks
    const pose = one.see(joints(seen), at)
    if (!pose) continue
    assert.equal(pose.length, 13)
    for (const p of pose) assert.ok(p.every(n => Number.isFinite(n) && Math.abs(n) < 420), `${at}: ${pose}`)
    assert.ok(length(pose[1], pose[2]) > 55, `shoulders at ${at}`)
    assert.ok(pose[0][1] < Math.min(pose[7][1], pose[8][1]) - 60, `the head is over the hips at ${at}`)
    for (const [a, b] of [...BONES.upper, ...BONES.fore]) {
      const long = length(pose[a], pose[b])
      assert.ok(long > 18 && long < 64, `an arm of ${long} at ${at}`)
    }
    for (const [a, b] of [...BONES.thigh, ...BONES.shin]) {
      const long = length(pose[a], pose[b])
      assert.ok(long > 8 && long < 82, `a leg of ${long} at ${at}`)
    }
    for (const foot of [11, 12]) assert.ok(pose[foot][1] <= 0 && pose[foot][1] > -60, `a foot at ${pose[foot][1]}`)
    if (before && at > 200) fastest = Math.max(fastest, ...pose.map((p, i) => length(p, before[i])))
    before = pose
  }
  assert.ok(before, 'somebody is there')
  return { fastest, one, pose: before }
}

for (const looks of [6, 10, 30]) {
  test(`whatever people do, at ${looks} looks a second: no broken limb, and no joint that jumps`, t => {
    for (const [name, joints] of Object.entries(MOVES)) {
      const { fastest } = follow(joints, looks)
      t.diagnostic(`${name}: ${fastest.toFixed(1)}`)
      assert.ok(fastest < 40, `${name}: ${fastest}`)
      follow((ms => asSeen(joints(ms), { torso: 13, noise: () => (ms % 97) / 97 })), looks)
      if (name === 'standing still') assert.ok(fastest < 0.5, `${fastest}`)
    }
  })
}

// The camera page sends whole percents, and the last one is a guess. One step of it is 6 to 10 pixels here.
test('whoever stands still doesn’t tremble, however unsure the camera is, and whoever is small neither', t => {
  for (const torso of [21, 13]) {
    for (const looks of [6, 10, 30]) {
      let seed = 7
      const noise = () => { seed = seed * 16807 % 2147483647; return seed / 2147483647 }
      const seen = new Map()
      const one = story.follower()
      const travelled = Array(13).fill(0)
      let before = null
      for (let at = 0; at < 6_000; at += 1000 / 60) {
        const look = Math.floor(at * looks / 1000)
        if (!seen.has(look)) seen.set(look, asSeen(STAND, { torso, noise }))
        const pose = one.see(seen.get(look), at, 125 / torso)
        if (at > 1_000) pose.forEach((p, i) => { travelled[i] += length(p, before[i]) / 300 })
        before = pose
      }
      const most = Math.max(...travelled)
      t.diagnostic(`${torso} percent high, ${looks} looks: ${most.toFixed(2)} a picture`)
      assert.ok(most < (torso === 21 ? 0.9 : 1.5), `${most}`)
      const calm = follow(() => STAND, 10).pose
      before.forEach((p, i) => assert.ok(length(p, calm[i]) < 24, `joint ${i} is where it was`))
    }
  }
})

test('the hand on the TV goes where the hand is, and both of them meet', () => {
  const up = follow(MOVES['both arms up'], 10).pose
  for (const [hand, shoulder] of [[5, 1], [6, 2]]) assert.ok(up[hand][1] < up[shoulder][1] - 50, 'over the shoulder')
  assert.ok(up[5][0] < up[0][0] - 40 && up[6][0] > up[0][0] + 40, 'beside the head, not in front of it')
  const together = follow(() => moved(STAND, { 5: [476, 240], 6: [484, 240] }), 10).pose
  assert.ok(length(together[5], together[6]) < 14, 'a clap')
  // Whoever turns their back has their right on our left, and the figure's arms don't cross.
  const back = follow(() => STAND.map(([x, y]) => [960 - x, y]), 10).pose
  assert.ok(back[5][0] < back[1][0] && back[6][0] > back[2][0] && back[1][0] < back[2][0])
  const side = follow(() => moved(STAND, { 3: [365, 205], 5: [300, 205] }), 10).pose
  assert.ok(side[1][0] - side[5][0] > 80 && Math.abs(side[5][1] - side[1][1]) < 30, 'an arm to the side')
})

// A hand that's up and what it holds are one thing: the head never comes between them.
test('whatever a hand does, it’s in front of the head as soon as it would touch it, and it stays where it is then', () => {
  for (const [name, joints] of Object.entries(MOVES)) {
    for (const looks of [6, 10, 30]) {
      const one = story.follower()
      for (let at = 0; at < 3_000; at += 1000 / 60) {
        const pose = one.see(joints(Math.floor(at * looks / 1000) * 1000 / looks), at)
        if (!pose) continue
        for (const i of [0, 1]) {
          const hand = pose[5 + i]
          // The head is about 66 wide and 56 high each way, and a hand 16.
          const touches = ((hand[0] - pose[0][0]) / 82) ** 2 + ((hand[1] - pose[0][1]) / 72) ** 2 < 0.94
          if (touches) assert.ok(story.isInFront(pose, i), `${name}, ${looks} looks, at ${Math.round(at)}`)
          if (hand[1] > pose[1 + i][1] + 60) assert.ok(!story.isInFront(pose, i), `${name}: an arm that hangs is behind the cheeks`)
        }
      }
    }
  }
  assert.ok(story.isInFront(story.poses.cheer, 0) && !story.isInFront(story.poses.stand, 1))
})

test('it sits down when they do, and one wrong look isn’t enough', () => {
  assert.equal(follow(MOVES['standing still'], 10).one.sits, false)
  assert.equal(follow(MOVES['on a chair'], 10).one.sits, true)
  assert.equal(follow(MOVES['half in the picture'], 10).one.sits, true)
  assert.equal(follow(ms => (ms === 1_500 ? MOVES['on a chair']() : STAND), 10).one.sits, false)
  // A deep throw: one knee is up, and for a moment both are.
  const deep = moved(STAND, { 7: [452, 380], 8: [508, 380], 9: [400, 390], 10: [540, 470] })
  assert.equal(follow(() => deep, 10).one.sits, false)
  assert.equal(follow(ms => (ms > 1_000 && ms < 1_500 ? MOVES['on a chair']() : STAND), 10, 1_500).one.sits, false)
  // Feet, and no knees.
  assert.equal(follow(() => moved(STAND, { 9: null, 10: null }), 10).one.sits, false)
})

test('the next one starts from nothing: whether the one before had legs in the picture says nothing about them', () => {
  const half = moved(STAND, { 7: null, 8: null, 9: null, 10: null, 11: null, 12: null })
  const sitsAtOnce = one => { one.see(half, 1_017); return one.sits }
  const again = story.follower()
  for (let at = 0; at <= 1_000; at += 17) again.see(STAND, at)
  assert.equal(again.sits, false)
  again.forget()
  assert.deepEqual([sitsAtOnce(again), sitsAtOnce(story.follower())], [true, true])
})

test('whoever leaves the picture fades, and so does whoever comes back', () => {
  const one = story.follower()
  let before = 0
  let most = 0
  const seen = []
  for (let at = 0; at < 4_000; at += 25) {
    one.see(at < 1_000 || at >= 2_500 ? STAND : null, at)
    most = Math.max(most, Math.abs(one.here - before))
    before = one.here
    if (at === 975 || at === 1_400 || at === 2_000 || at === 3_000) seen.push(one.here)
    assert.ok(one.pose || one.here === 0)
  }
  assert.deepEqual(seen, [1, 1, 0, 1])
  assert.ok(most < 0.2, `never more than a fifth from one picture to the next, and it was ${most}`)
})

test('wrong numbers do nothing, and nobody is nobody', () => {
  const wrong = [undefined, null, [], [[1, 2]], STAND.map(() => null), STAND.map(() => [NaN, 3]), STAND.map(() => [Infinity, 0]), STAND.map(() => [1e9, -1e9]), STAND.map(() => 'x')]
  for (const points of wrong) {
    const one = story.follower()
    for (let at = 0; at < 2_000; at += 50) assert.equal(one.see(points, at), null)
  }
  // In the middle of good ones they're as if nobody had looked.
  const one = story.follower()
  let at = 0
  for (; at < 1_000; at += 17) one.see(STAND, at)
  const good = JSON.stringify(one.pose)
  for (const points of wrong) assert.equal(JSON.stringify(one.see(points, at += 17)), good)
  assert.ok(one.see(moved(STAND, { 3: [NaN, NaN], 5: [Infinity, 1] }), at += 17).flat().every(Number.isFinite))
  // The clock of a page that was asleep.
  for (const later of [at + 60_000, at + 60_000, at + 59_000]) assert.ok(one.see(STAND, later).flat().every(Number.isFinite))
  // Gone for a while, and the next one doesn't come flying from where the last one was.
  one.see(null, at + 200_000)
  assert.equal(one.pose, null)
})

test('the made-up poses are whole, and the other way round too', () => {
  for (const [name, pose] of Object.entries(story.poses)) {
    assert.equal(pose.length, 13, name)
    const twice = story.swapped(story.swapped(pose))
    assert.deepEqual(JSON.stringify(twice), JSON.stringify(pose))
    assert.equal(story.between(pose, twice, 0.5).flat().every(Number.isFinite), true)
  }
})

// --- How light the scene is ---

// Every picture of `ms` milliseconds with gaps from `gap(at)`. The steps it was at, each time it changed.
function watch(light, ms, gap, at = 0) {
  const steps = [light.step()]
  for (const end = at + ms; at < end; at += gap(at)) {
    const told = light.drew(at)
    if (light.step() !== steps.at(-1)) steps.push(light.step())
    else assert.equal(told, false)
  }
  return { steps, at }
}

test('a quick TV keeps everything, also when it misses a picture now and then', () => {
  assert.deepEqual(watch(story.lightness(0), 120_000, () => 1000 / 60).steps, [0])
  let n = 0
  assert.deepEqual(watch(story.lightness(0), 120_000, () => (n++ % 4 === 0 ? 33.4 : 16.7)).steps, [0])
  // One slow second, when a round begins or somebody else on the network does something.
  assert.deepEqual(watch(story.lightness(0), 120_000, at => (at % 20_000 < 1_000 ? 50 : 16.7)).steps, [0])
})

test('a slow TV gets a lighter scene, one step after the other, and never back', () => {
  // Quick again as soon as it's light enough: that's what would make it come and go.
  const light = story.lightness(0)
  const { steps, at } = watch(light, 300_000, () => (light.step() < 2 ? 45 : 16.7))
  assert.deepEqual(steps, [0, 1, 2])
  assert.deepEqual(watch(light, 300_000, () => 16.7, at).steps, [2])
  const slow = story.lightness(0)
  assert.deepEqual(watch(slow, 300_000, () => 80).steps, [0, 1, 2, 3, 4])
  // Never two steps at once: there's time to see what the first one did.
  const own = story.lightness(0)
  let last = 0
  let before = 0
  for (let t = 0; t < 100_000; t += 50) if (own.drew(t)) { assert.ok(t - last > 3_000 && own.step() === before + 1); last = t; before = own.step() }
})

test('a page that was hidden, or a clock that jumps, says nothing about the TV', () => {
  let n = 0
  assert.deepEqual(watch(story.lightness(0), 600_000, () => (n++ % 3 === 0 ? 5_000 : 16.7)).steps, [0])
  const light = story.lightness(0)
  for (const at of [5_000, 100, NaN, 200, -4, 216]) light.drew(at)
  assert.equal(light.step(), 0)
  assert.ok(light.went().every(Number.isInteger))
  for (const [wanted, step] of [[-3, 0], [9, 4], [undefined, 0], [2, 2]]) assert.equal(story.lightness(wanted).step(), step)
})

test('what the TV says at the end is what the service takes, and the line has nothing else in it', () => {
  const lines = []
  let time = 0
  const went = createWent({ report: line => lines.push(line), now: () => time })
  const light = story.lightness(1)
  watch(light, 30_000, () => 16.7)
  const numbers = JSON.parse(JSON.stringify(light.went()))
  assert.equal(went('bowling', numbers), true)
  assert.match(lines[0], /^gamesTvWent:bowling:frames=\d+:median=17:p95=17:light=1$/)
  assert.equal(went('bowling', numbers), false, 'once a game')
  const wrong = [null, {}, [], [1, 2, 3], [1, 2, 3, 4, 5], [1, 2, 3, 5], [-1, 2, 3, 4], [1.5, 2, 3, 4], ['1', 2, 3, 4], [1, 2, 3, null], [1e9, 2, 3, 4], [1, 251, 3, 4]]
  for (const data of wrong) { time += 10_000; assert.equal(went('bowling', data), false, JSON.stringify(data)) }
  for (const game of [null, undefined, '', 'a\nb', 'A', 'x'.repeat(40)]) { time += 10_000; assert.equal(went(game, numbers), false) }
  assert.equal(lines.length, 1)
  assert.deepEqual([gameOf(null), gameOf({ getState: () => ({ game: { kind: 'bowling' } }) }), gameOf({ getState: () => ({ lastResult: { game: 'bowling' } }) }), gameOf({ getState: () => ({}) })], [null, 'bowling', 'bowling', null])
})

test('the words right before a game are beside whoever plays, with the way to go or the number', () => {
  const said = []
  const g = new Proxy({ measureText: text => ({ width: text.length * 20 }), fillText: text => said.push(text) }, { get: (own, key) => own[key] ?? (() => {}), set: () => true })
  let theirs = null
  page.HafaBody = { add: (id, game) => { theirs = game } }
  story.add('try', { title: 'Try' })
  const signs = []
  theirs.look.before(g, 'To the middle', (x, y) => signs.push([x, y]))
  theirs.look.before(g, 'Get ready', null, '3', 0.1)
  assert.deepEqual(said, ['To the middle', 'Get ready', '3'])
  assert.ok(signs.length === 1 && signs[0][0] < 300)
})

// --- Music, with a loudspeaker that only writes down what it's told ---

test('one tune at a time, also when the sound goes off and on again at once, and never as loud as a clip', () => {
  let time = 0
  let isOn = true
  const playing = []
  const audio = {
    get currentTime() { return time / 1000 },
    createGain: () => ({ gain: { value: 1, setValueAtTime() {}, setTargetAtTime(to) { this.value = to } }, connect() {} }),
    createBufferSource: () => ({
      connect(gain) { this.gain = gain.gain },
      start() { this.from = time; this.until = Infinity; playing.push(this) },
      stop(at) { this.until = at * 1000 },
    }),
    decodeAudioData: (_, done) => done({ sampleRate: 1_000, numberOfChannels: 1, getChannelData: () => new Float32Array(41_000).fill(0.5) }),
  }
  const own = vm.createContext({ console, performance: { now: () => time }, setTimeout: () => {}, HafaSound: { bus: () => (isOn ? { audio, out: {} } : null) } })
  own.XMLHttpRequest = class { open() {} send() { this.status = 200; this.response = {}; this.onload() } }
  own.HafaBody = { add: (_, game) => { own.theirs = game } }
  for (const file of FILES) vm.runInContext(read(file), own)
  const g = new Proxy({ canvas: { width: 1280, height: 720 } }, { get: (all, key) => all[key] ?? (() => {}), set: () => true })
  const game = { title: 'Try', tune: { file: 'tune.mp3', from: 1, long: 38 }, mount: kit => { game.kit = kit }, demo() {} }
  own.HafaStory.add('try', game)
  own.theirs.look.open(g, { reducedMotion: false })
  own.theirs.mount()
  const heard = () => playing.filter(({ from, until }) => from <= time && time < until)
  const goOn = ms => { for (const end = time + ms; time < end; time += 20) { own.theirs.demo(g, time, {}); assert.ok(heard().length <= 1, `${heard().length} at ${time}`) } }
  goOn(1_000)
  assert.equal(heard().length, 1)
  const loud = heard()[0].gain.value
  game.kit.calm(true)
  goOn(100)
  assert.ok(loud > 0 && heard()[0].gain.value < loud * 0.7, 'quieter while there is something to read')
  for (const pause of [40, 300, 900]) {
    isOn = false
    goOn(pause)
    assert.equal(heard().length, 0, 'off is off')
    isOn = true
    goOn(200)
    assert.equal(heard().length, 1)
  }
})

test('the results get the last view of their own game, and never one of the game before', () => {
  const own = vm.createContext({ console, performance: { now: () => 0 }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} })
  own.HafaBody = { add: (_, game) => { own.theirs = game } }
  for (const file of FILES) vm.runInContext(read(file), own)
  const g = new Proxy({ canvas: { width: 1280, height: 720 } }, { get: (all, key) => all[key] ?? (() => {}), set: () => true })
  const got = []
  own.HafaStory.add('try', { title: 'Try', mount() {}, results: (_, view, at, last) => got.push(last && last.name) })
  const ctx = { reducedMotion: true, canvas: () => g }
  own.theirs.look.open(g, ctx)
  own.theirs.mount()
  own.theirs.view({ step: 'rest', stageNumber: 7, name: 'this one' })
  for (const stageNumber of [8, 16]) { // Eight comes right after it. In between sixteen and that there was a whole game.
    own.theirs.results.mount({}, ctx)
    own.theirs.results.update({ stageNumber })
    own.theirs.results.unmount()
  }
  assert.deepEqual(got, ['this one', null])
})

// --- Who gets it ---

const LOOKS_OF_IT = /HafaStory|screen\/storybook|Fraunces/

test('only a game that says so gets it, and all others are served as they were', async () => {
  const { modules, rejected } = await loadModules([fileURLToPath(new URL('../modules/', import.meta.url))])
  assert.deepEqual(rejected, [])
  const having = modules.filter(({ manifest }) => manifest.look !== undefined).map(({ manifest }) => manifest.id)
  assert.deepEqual(having, ['bowling'])
  const body = ['art.js', 'screen.js'].map(name => readFileSync(new URL(`../body/${name}`, import.meta.url), 'utf8'))
  const bodyCss = readFileSync(new URL('../body/screen.css', import.meta.url), 'utf8')
  let bodies = 0
  for (const { manifest: { id, look, body: isBody, tv }, files } of modules) {
    const [script, style] = ['js', 'css'].map(end => files.tv.get(`/games/${id}/screen.${end}`)?.bytes.toString() ?? '')
    if (look) {
      for (const file of FILES) assert.ok(script.includes(read(file)), file)
      assert.ok(style.includes(read('page.css')))
      new vm.Script(script)
      continue
    }
    const own = ['js', 'css'].map(end => readFileSync(new URL(`../modules/${id}/screen.${end}`, import.meta.url), 'utf8'))
    for (const text of own) assert.doesNotMatch(text, LOOKS_OF_IT, id)
    if (isBody) bodies += 1
    const [bodyScripts, bodyStyle] = isBody ? [body, [bodyCss.replaceAll('.game-body', `.game-${id}`)]] : [[], []]
    const dependencies = tv.slice(0, tv.indexOf('screen.js')).filter(name => name.endsWith('.js'))
      .map(name => readFileSync(new URL(`../modules/${id}/${name}`, import.meta.url), 'utf8'))
    assert.equal(script, bodyScripts.length ? [...bodyScripts, ...dependencies, own[0], ''].join('\n;\n') : own[0], id)
    assert.equal(style, bodyStyle.length ? [...bodyStyle, own[1], ''].join('\n') : own[1], id)
    assert.ok([...files.tv.keys()].every(name => !name.endsWith('.mp3')), id)
  }
  assert.ok(bodies > 3)
})

test('its rules for the page reach only a screen that has the look', () => {
  const css = read('page.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, list]) => list.trim().split(',')).map(rule => rule.trim()).filter(rule => rule && !rule.startsWith('@') && !/^(from|to|\d+%)$/.test(rule))
  assert.ok(rules.length > 5)
  for (const rule of rules) assert.ok(rule.startsWith('.stage[data-look]'), rule)
  for (const never of [/\bgap\s*:/, /\binset\s*:/, /position:\s*fixed/, /url\(/, /@import/]) assert.doesNotMatch(css, never)
})

test('it’s written for an old browser, and its files are small and have their licences', () => {
  for (const name of FILES) {
    const text = read(name)
    assert.doesNotMatch(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /=>|\b(?:let|const|class|async|await)\s|`|\.\.\.|\?\.|\?\?/, name)
    assert.doesNotMatch(text, /https?:|eval\(|innerHTML/, name)
  }
  const fonts = readdirSync(new URL('fonts/', import.meta.url))
  const [tv, phone] = ['tv', 'phone'].map(list => addModuleFiles(new Map(), [], list))
  for (const file of fonts) assert.ok(tv.get(`/screen/storybook/${file}`)?.bytes.length < 40_000, file)
  assert.ok([...phone.keys()].every(route => !route.includes('storybook')))
  assert.equal(fonts.filter(name => name.endsWith('.woff2')).length, 3)
  assert.equal(fonts.filter(name => /OFL/i.test(name)).length, 2)
})
