// Small on purpose: the painter loads, draws every kind of moment without an error, has the interface of scene.js, and leaves nothing behind.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openStudio } from './studio.mjs'

test('the painted pier loads, holds the interface of the grey one, and closes', { timeout: 180_000 }, async t => {
  const studio = await openStudio(t, { width: 480, height: 270, gpu: process.platform === 'darwin' && !process.env.LANTERN_SOFTWARE })
  if (!studio) return t.skip('no Chrome here')
  const { page, said } = studio, small = { width: 480, height: 270, people: 2 }
  assert.equal(await page.run(`open2(${JSON.stringify(small)})`), true)
  for (const at of [700, 2300, 5700, 11050]) await page.run(`until(${at}, { people: 2, quiet: 1, type: 'image/jpeg' }).length`) // Run, jump, duck, and run into the stack.
  await page.run(`until(12000, { people: 2, quiet: 1, end: [11200, true], type: 'image/jpeg' }).length`)
  const look = await page.run('stats()')
  assert.ok(look.look.frames >= 5 && look.batch[0] > 20 && look.batch[1] > 10_000)
  const has = await page.run('Object.entries(show2()).filter(([, one]) => typeof one === "function").map(([name]) => name).sort().join()')
  assert.equal(has, 'close,copy,draw,intent,isReady,metrics,view')
  const colours = await page.run(`(() => { const c = document.createElement('canvas'); c.width = 48; c.height = 27; const g = c.getContext('2d'); until(12017, { people: 2, end: [11200, true] }); show2().copy(g); return new Set(Array.from({ length: 48 * 27 }, (_, i) => g.getImageData(i % 48, Math.floor(i / 48), 1, 1).data.join())).size })()`)
  assert.ok(colours > 100, `only ${colours} colours in the picture`)
  // Every shader is built before the run: one that is made on the way holds up the picture. At 45 s the first runner walks out, and the second goes on alone.
  const shaders = 'show2().metrics().look.programs', real = JSON.stringify({ ...small, real: { flare: true, miss: [206], gone: [0, 45_000] } })
  await page.run(`open2(${real})`); await page.run(`until(17, { people: 2, type: 'image/jpeg' }).length`)
  const before = await page.run(shaders)
  for (const at of [9500, 17800, 39500, 53500, 63500]) await page.run(`until(${at}, { people: 2, quiet: 100, type: 'image/jpeg' }).length`)
  assert.equal(await page.run(shaders), before)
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
