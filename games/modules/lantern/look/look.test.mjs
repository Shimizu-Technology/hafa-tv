// Small on purpose: the painter loads, draws every kind of moment without an error, has the interface of scene.js, and leaves nothing behind.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { record } from './real.mjs'
import { openStudio } from './studio.mjs'
import { TIERS } from '../tuning.mjs'

// Without a graphics chip the first picture costs 15 processor seconds and more, however small it is: each big material becomes machine code, and
// millions of triangles go by. There only what is flat is really drawn: the words, the cards, and the passes that make the finished picture.
// All of the painter's code still runs, and every shader is still translated and linked, so a broken one still says so.
const FLAT = `(() => {
  const gl = WebGL2RenderingContext.prototype
  for (const [name, at] of [['drawElements', 1], ['drawArrays', 2], ['drawElementsInstanced', 1], ['drawArraysInstanced', 2]]) {
    const own = gl[name]
    gl[name] = function (...all) { if (all[at] > 6) all[at] = 0; return own.apply(this, all) }
  }
  return true
})()`

test('the painted pier loads, holds the interface of the grey one, and closes', { timeout: 120_000 }, async t => {
  const gpu = process.platform === 'darwin' && !process.env.LANTERN_SOFTWARE, size = gpu ? { width: 480, height: 270 } : { width: 160, height: 90 }
  const studio = await openStudio(t, { ...size, gpu })
  if (!studio) return t.skip('no Chrome here')
  const { page, said } = studio
  if (!gpu) await page.run(FLAT)
  // Two runners in a run through the game's own rules. At 45 s the first one walks out, and the second goes on alone.
  const run = record({ people: 2, flare: true, miss: [206], gone: [0, 45_000] })
  await page.run(`load(${JSON.stringify(run)})`)
  assert.equal(await page.run(`open2(${JSON.stringify({ ...size, people: 2 })})`), true)
  const has = await page.run('Object.entries(show2()).filter(([, one]) => typeof one === "function").map(([name]) => name).sort().join()')
  assert.equal(has, 'close,copy,draw,intent,isReady,metrics,view')
  const until = (at, quiet) => page.run(`until(${at}, { people: 2, quiet: ${quiet}, type: 'image/jpeg' }).length`)
  await until(17, 1)
  // Every shader is built before the run: one that is made on the way holds up the picture.
  const shaders = 'show2().metrics().look.programs', before = await page.run(shaders)
  assert.ok(before > 20, `only ${before} shaders`)
  for (const at of [2300, 9500, 17800, 24000, 39500, 53500, 63500]) await until(at, 100) // The pier, the wood, a hit, the wave, alone on the climb, and the card.
  assert.equal(await page.run(shaders), before)
  const look = await page.run('stats()')
  assert.ok(look.look.frames >= 8 && look.batch[0] > 20 && look.batch[1] > 10_000)
  const colours = await page.run(`(() => { const c = document.createElement('canvas'); c.width = 48; c.height = 27; const g = c.getContext('2d'); until(63517, { people: 2, quiet: 1 }); show2().copy(g); return new Set(Array.from({ length: 48 * 27 }, (_, i) => g.getImageData(i % 48, i / 48 | 0, 1, 1).data.join())).size })()`)
  assert.ok(colours > 100, `only ${colours} colours in the picture`)
  // The sound of a film, as data only. Without its files there's none, and nobody would hear about it before the film is done.
  const asked = await page.run(`(async () => { const list = [], own = window.fetch, { open, send } = XMLHttpRequest.prototype; window.fetch = (...all) => own(...all).then(reply => { list.push([String(all[0]), reply.ok]); return reply }); XMLHttpRequest.prototype.open = function (way, path, ...all) { this.addEventListener('loadend', () => list.push([path, this.status === 200])); return open.call(this, way, path, ...all) }; await song(0, 50); return list })()`)
  assert.ok(asked.length > 0 && asked.every(([, ok]) => ok), JSON.stringify(asked.slice(0, 3)))
  assert.equal(await page.run('(() => { const one = show2(); one.close(); one.draw({}); return one.isReady() })()'), false)
  assert.equal(await page.run('document.querySelectorAll("canvas").length'), 0)
  assert.deepEqual(said, [])
})

// The course goes by time, the scenery by metres: a slower run has to get shorter places, or it ends in the storm.
test('at every pace the four places come when the course says so, and the run ends at the lit tower', { timeout: 120_000 }, async t => {
  const gpu = process.platform === 'darwin' && !process.env.LANTERN_SOFTWARE, size = { width: 160, height: 90 }
  const studio = await openStudio(t, { ...size, gpu })
  if (!studio) return t.skip('no Chrome here')
  const { page, said } = studio
  if (!gpu) await page.run(FLAT)
  for (const pace of TIERS) {
    await page.run(`load(${JSON.stringify(record({ pace, flare: true }))})`)
    assert.equal(await page.run(`open2(${JSON.stringify(size)})`), true)
    const at = ms => page.run(`(() => { until(${ms}, { quiet: 1, type: 'image/jpeg' }); const { chunks, runners, sky, far } = show2().stage, here = -runners[0].origin.z
      return { here, ground: chunks.filter(one => one.visible && one.userData.place < 4 && one.userData.from <= here && one.userData.from + 30 > here).map(one => one.userData.place).at(-1), sky: sky.mesh.material.uniforms.uSky.value.toArray(), tower: far.goal.d - here, glass: chunks.filter(one => !one.userData.over && one.material.transparent).length } })()`)
    for (const [ms, place] of [[14_500, 0], [19_000, 1], [32_000, 1], [37_500, 2], [50_500, 2], [56_500, 3]]) {
      const { ground, sky, glass } = await at(ms)
      assert.equal(glass, 0, `${pace}, ${ms} ms: one can look through something beside the way`)
      assert.equal(ground, place, `${pace}, ${ms} ms: the ground`)
      assert.equal(sky[2] > 0.9, place === 2, `${pace}, ${ms} ms: the storm in the sky`)
      assert.equal(sky[3] > 0.9, place === 3, `${pace}, ${ms} ms: the evening after it`)
    }
    const { tower, glass } = await at(63_500)
    assert.equal(glass, 0)
    assert.ok(tower > 38 && tower < 44, `${pace}: ${tower} m from the tower at the end`)
  }
  // The pace may change while the title stands there. Nothing of the old course stays behind.
  const ready = pace => page.run(`(() => { const one = show2(); one.view({ step: 'ready', people: 1, pace: '${pace}' }); one.draw({ at: 70000, ms: 0, mix: 0 }); const { look } = one.metrics(); return [look.memory.geometries, look.memory.textures, look.programs].join() })()`)
  const before = await ready('easy'); await ready('fast')
  assert.equal(await ready('easy'), before)
  // That takes a second and more. So it all happens in the first view that has the pace, and nothing is built again until the run is over.
  for (const pace of ['fast', 'easy']) {
    assert.deepEqual(await page.run(`(() => {
      const one = show2(), old = one.stage.chunks
      one.view({ step: 'ready', people: 1, pace: '${pace}' })
      const built = one.stage.chunks
      return [built !== old, ...['meet', 'play', 'rest'].map(step => { one.view({ step, people: 1, pace: '${pace}', stageNumber: 2 }); return one.stage.chunks === built })]
    })()`), [true, true, true, true], pace)
  }
  assert.deepEqual(said, [])
})

test('three.js is the one fixed version and nothing in the folder asks the net for anything', () => {
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
  assert.match(read('../../../painting/three.js'), /188/)
  assert.match(read('../../../painting/LICENSE.three.txt'), /MIT/)
  const shared = readdirSync(new URL('../../../painting/', import.meta.url)).filter(name => name.endsWith('.js') && name !== 'three.js')
  assert.ok(shared.length > 10)
  for (const name of [...shared.map(name => `../../../painting/${name}`), ...['painter', 'far', 'things', 'storm', 'wave', 'weather', 'tower', 'finish', 'grove', 'leaflight', 'signs', 'spots', 'apart', 'eye'].map(name => `./${name}.js`)]) assert.doesNotMatch(read(name), /https?:|fetch\(|import\(/, name)
})
