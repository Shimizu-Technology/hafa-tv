// The shared part of the storybook look: joints that are missing or wrong, how light the scene gets, and that no other game
// sees anything of it. How it looks is in evidence/p27.4/ and in the real pages.

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { addModuleFiles } from '../http.mjs'
import { loadModules } from '../modules.mjs'
import { createWent, gameOf } from '../went.mjs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const FILES = ['paint.js', 'figure.js', 'stage.js']
const page = vm.createContext({ console })
for (const file of FILES) vm.runInContext(read(file), page)
const { HafaStory: story } = page

// --- The figure ---

const STAND = [[480, 145], [434, 205], [526, 205], [418, 275], [542, 275], [410, 335], [550, 335], [452, 330], [508, 330], [450, 425], [510, 425], [448, 515], [512, 515]]
const JOINT = { nose: 0, elbows: [3, 4], hands: [5, 6], hips: [7, 8], knees: [9, 10], feet: [11, 12] }
const moved = (pose, changes) => pose.map((p, i) => (i in changes ? changes[i] : p))
const from = (pose, x, y = 0) => pose.map(p => [p[0] + x, p[1] + y])
const swing = (a, b, t) => a + (b - a) * (0.5 - 0.5 * Math.cos(Math.min(1, Math.max(0, t)) * Math.PI))

// What people do in front of a TV, as the thirteen joints at a time in ms. `null` for a joint nobody sees.
const MOVES = {
  'standing still': () => STAND,
  'walking up': ms => from(STAND, swing(-330, 0, ms / 2500)).map(([x, y], i) => [x, i > 8 ? y - Math.max(0, Math.sin(ms / 130 + (i % 2) * Math.PI)) * 34 : y + Math.sin(ms / 65) * 4]),
  'a throw with the left': ms => thrown(ms, 0),
  'a throw with the right': ms => thrown(ms, 1),
  'clapping': ms => moved(STAND, { 5: [480 - 8 - 45 * Math.abs(Math.sin(ms / 110)), 240], 6: [480 + 8 + 45 * Math.abs(Math.sin(ms / 110)), 240] }),
  'leaning': ms => STAND.map(([x, y]) => [x + (515 - y) * 0.32 * Math.sin(ms / 420), y]),
  'turning sideways': ms => STAND.map(([x, y]) => [480 + (x - 480) * Math.cos(ms / 500), y]),
  'both arms up': ms => moved(STAND, { 3: [420, swing(275, 165, ms / 400)], 4: [540, swing(275, 165, ms / 400)], 5: [424, swing(335, 95, ms / 400)], 6: [536, swing(335, 95, ms / 400)] }),
  'on a chair': () => moved(STAND, { 9: [440, 350], 10: [520, 350], 11: [440, 440], 12: [520, 440] }),
  'half in the picture': () => moved(STAND, { 7: null, 8: null, 9: null, 10: null, 11: null, 12: null }),
  'a hand that comes and goes': ms => moved(STAND, { 5: Math.floor(ms / 200) % 2 ? null : [380, 220] }),
  // What a camera gets wrong: a hand that is somewhere else in one look, and the left one for the right one.
  'a hand at the wrong place': ms => (ms % 900 < 100 ? moved(STAND, { 5: [560, 90] }) : STAND),
  'hands mixed up': ms => (ms % 900 < 200 ? moved(STAND, { 5: STAND[6], 6: STAND[5], 3: STAND[4], 4: STAND[3] }) : STAND),
  'one side only': () => STAND.map((p, i) => (i !== 0 && i % 2 === 0 ? null : p)),
  // The camera changes its mind about who it sees, twice.
  'somebody walks through': ms => (ms > 900 && ms < 1300 ? from(STAND, 210, -20) : STAND),
}
function thrown(ms, right) {
  const t = ms % 1600
  const at = right ? 1 : 0
  const way = right ? 1 : -1
  const x = 480 + way * 70
  const back = (t - 1_000) / 500
  const palm = t < 700 ? [x + way * swing(0, 45, t / 700), swing(335, 260, t / 700)]
    : t < 1_000 ? [x + way * swing(45, -20, (t - 700) / 220), swing(260, 150, (t - 700) / 220)]
      : [x + way * swing(-20, 0, back), swing(150, 335, back)]
  return moved(STAND, { [JOINT.hands[at]]: palm, [JOINT.elbows[at]]: [(palm[0] + 480 + way * 46) / 2 + way * 12, (palm[1] + 205) / 2 + 10] })
}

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
      if (name === 'standing still') assert.ok(fastest < 0.5, `${fastest}`)
    }
  })
}

test('the hand on the TV goes where the hand is, and both of them meet', () => {
  const up = follow(MOVES['both arms up'], 10).pose
  for (const [hand, shoulder] of [[5, 1], [6, 2]]) assert.ok(up[hand][1] < up[shoulder][1] - 50, 'over the shoulder')
  assert.ok(up[5][0] < up[0][0] - 40 && up[6][0] > up[0][0] + 40, 'beside the head, not in front of it')
  const together = follow(() => moved(STAND, { 5: [476, 240], 6: [484, 240] }), 10).pose
  assert.ok(length(together[5], together[6]) < 14, 'a clap')
  const side = follow(() => moved(STAND, { 3: [365, 205], 5: [300, 205] }), 10).pose
  assert.ok(side[1][0] - side[5][0] > 80 && Math.abs(side[5][1] - side[1][1]) < 30, 'an arm to the side')
})

test('it sits down when they do, and one wrong look isn’t enough', () => {
  assert.equal(follow(MOVES['standing still'], 10).one.sits, false)
  assert.equal(follow(MOVES['on a chair'], 10).one.sits, true)
  assert.equal(follow(MOVES['half in the picture'], 10).one.sits, true)
  assert.equal(follow(ms => (ms === 1_500 ? MOVES['on a chair']() : STAND), 10).one.sits, false)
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
  for (const { manifest: { id, look, body: isBody }, files } of modules) {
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
    assert.equal(script, bodyScripts.length ? [...bodyScripts, own[0], ''].join('\n;\n') : own[0], id)
    assert.equal(style, bodyStyle.length ? [...bodyStyle, own[1], ''].join('\n') : own[1], id)
    assert.ok([...files.tv.keys()].every(name => !name.endsWith('.mp3')), id)
  }
  assert.ok(bodies > 3)
})

test('its rules for the page reach only a screen that has the look', () => {
  const css = read('page.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, list]) => list.trim().split(',')).map(rule => rule.trim()).filter(rule => rule && !rule.startsWith('@') && !/^(from|to|\d+%)$/.test(rule))
  assert.ok(rules.length > 5)
  for (const rule of rules) assert.match(rule, /data-look|look-/, rule)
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
