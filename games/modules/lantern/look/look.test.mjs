// Small on purpose: the painter loads, draws every kind of moment without an error, has the interface of scene.js, and leaves nothing behind.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { record } from './real.mjs'
import { openStudio } from './studio.mjs'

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
  assert.equal(await page.run('(() => { const one = show2(); one.close(); one.draw({}); return one.isReady() })()'), false)
  assert.equal(await page.run('document.querySelectorAll("canvas").length'), 0)
  assert.deepEqual(said, [])
})

test('three.js is the one fixed version and nothing in the folder asks the net for anything', () => {
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
  assert.match(read('./three.js'), /188/)
  assert.match(read('./LICENSE.three.txt'), /MIT/)
  for (const name of ['painter', 'pier', 'pip', 'sky', 'sea', 'far', 'things', 'folk', 'fx', 'light', 'picture', 'mood', 'storm', 'wave', 'weather', 'tower', 'finish', 'grove', 'leaflight', 'signs', 'spots']) assert.doesNotMatch(read(`./${name}.js`), /https?:|fetch\(|import\(/)
})
