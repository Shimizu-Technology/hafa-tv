// The studio from the command line:
//   node shoot.mjs at 3000,5600 prefix      the pier at these milliseconds
//   node shoot.mjs sheet out.png           the character sheet
//   node shoot.mjs try cells.json out.png   any poses, while working on them
import { execFileSync } from 'node:child_process'
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { openStudio, save } from './studio.mjs'
import { judged, record } from './real.mjs'
import { SHEET } from './sheet.mjs'

async function run({ page }, [job, ...rest]) {
  const opened = JSON.parse([...rest].reverse().find(one => one.startsWith('{')) ?? '{}')
  if (opened.real) await page.run(`load(${JSON.stringify(opened.real.judged ? { ...judged({ people: opened.people ?? 1, ...opened.real }), judged: true } : record({ people: opened.people ?? 1, ...opened.real }))})`) // "real":{"flare":true}: the run comes from the game's own rules.
  if (job === 'try') {
    const started = Date.now()
    save(rest[1], await page.run(`pose(${readFileSync(rest[0], 'utf8')})`))
    console.log(`${rest[1]} in ${Date.now() - started} ms`)
  }
  if (job === 'sheet') save(rest[0], await page.run(`pose(${JSON.stringify(SHEET)})`))
  if (job === 'at') {
    const options = JSON.parse(rest[2] ?? '{}')
    if (!await page.run(`open2(${JSON.stringify(options)})`)) throw new Error('no WebGL 2')
    for (const ms of rest[0].split(',').map(Number).sort((a, b) => a - b)) save(`${rest[1]}-${ms}.png`, await page.run(`until(${ms}, ${JSON.stringify(options)})`))
    console.log(JSON.stringify((await page.run('stats()')).look))
  }
  if (job === 'film') { // from, to, out.mp4, options: every picture of a stretch, sixty a second. "mb": how big the file may get.
    const [from, to, out] = rest, options = JSON.parse(rest[3] ?? '{}'), all = Math.round((to - from) * 0.06), master = `${out}.h264`, file = openSync(master, 'w'), rate = (options.mb ?? 13) * 8e3 / (all / 60)
    const began = Date.now(); await page.run(`open2(${JSON.stringify(options)})`)
    for (let i = 0; i < all; i += 120) writeSync(file, Buffer.from(await page.run(`film(${+from + (i + 1) * 1000 / 60}, ${Math.min(120, all - i)}, ${JSON.stringify({ ...options, last: i + 120 >= all })})`), 'base64'))
    closeSync(file); const drawn = Date.now(); if (options.raw) return console.log(`${all} pictures in ${master}`) // For packing by hand.
    const song = `${out}.f32`, data = Buffer.from(await page.run(`song(${from}, ${to})`), 'base64') // The game's own sound, made offline by its own synth.
    if (data.every(one => one === 0)) throw new Error('the film would have no sound')
    writeFileSync(song, data)
    const pack = options.av1 ? ['-c:v', 'libsvtav1', '-preset', '5', '-b:v', `${Math.round(rate - 130)}k`, '-g', '300'] // For a whole run: a minute and more in 15 MB.
      : ['-c:v', 'libx264', '-preset', options.preset ?? 'faster', '-b:v', `${Math.round(rate - 130)}k`, '-maxrate', `${Math.round(rate * 1.8)}k`, '-bufsize', `${Math.round(rate * 2)}k`]
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-r', '60', '-i', master, '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', song, ...pack, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-af', 'loudnorm=I=-18:TP=-1.5:LRA=10', '-ar', '48000', '-shortest', '-movflags', '+faststart', out], { stdio: ['ignore', 'inherit', 'ignore'] })
    unlinkSync(song)
    unlinkSync(master); console.log(`${all} pictures: drawn in ${drawn - began} ms, packed in ${Date.now() - drawn} ms`)
  }
  if (job === 'load') { // What the making costs, part by part, on a cold page.
    console.log(JSON.stringify(await page.run(`(async () => {
      const out = {}, time = async (name, job) => { const t = performance.now(), made = await job(); out[name] = Math.round(performance.now() - t); return made }
      const [{ makeBody }, { Pier, woodGrain }, { Far }, { Sky }, { Sea }, { Things }] = await Promise.all(['pip-body', 'pier', 'far', 'sky', 'sea', 'things'].map(one => import((['far', 'things'].includes(one) ? './' : '../../../painting/') + one + '.js')))
      const road = window.HafaLanternWorld.create({}) && { ...window.HafaLanternWorld, ...window.HafaLanternWorld.course() }
      await time('grain', () => woodGrain()); await time('body', () => makeBody()); const pier = await time('pier', () => new Pier(road)); const { Cut } = await import('./grove.js'), { Wall, town } = await import('./storm.js'), { Climb, bay } = await import('./tower.js'); await time('cut', () => new Cut(road)); await time('wall', () => new Wall(road)); await time('town', () => town(road)); await time('climb', () => new Climb(road)); await time('bay', () => bay(road)); await time('pour', () => { for (const one of pier.molds.values()) { one.mold.pour(); one.deck.pour() } })
      const far = await time('far', () => new Far(road, null)); await time('sky', () => new Sky()); await time('sea', () => new Sea({ shores: far.shores, posts: pier.posts, width: 1920, height: 1080 })); await time('things', () => new Things({ map: null }))
      return out })()`)))
  }
  if (job === 'profile') { // Which part costs what: the same 2 seconds again with one thing left out.
    const without = { all: '', mirror: 's.sea.reflect = () => {}', shadow: 's.sun.castShadow = false', far: 's.far.group.visible = false', sea: 's.sea.mesh.visible = false; s.sea.reflect = () => {}',
      pier: 's.chunks.forEach(one => one.scale.setScalar(0.0001))', finish: 's.picture.finish = () => {}', msaa: 's.picture.main.samples = 0; s.picture.main.dispose()', msaa2: 's.picture.main.samples = 2; s.picture.main.dispose()',
      last: 's.picture.finish = function (sun) { this.run(this.last, null) }', lastonly: 's.picture.finish = function (sun) { this.run(this.last, null) }; s.scene.visible = false; s.sea.reflect = () => {}; s.sun.castShadow = false', world: 's.scene.children.forEach(one => { one.visible = false; one.scale.setScalar(0) }); s.sea.reflect = () => {}; s.sun.castShadow = false; s.sky.mesh.visible = false; s.scene.visible = false', ...JSON.parse(rest[1] ?? '{}') }
    for (const name of (rest[0] ?? 'all,mirror,shadow,far,sea,pier').split(',')) {
      const code = without[name]
      await page.run(`open2(${rest[2] ?? '{}'})`)
      await page.run('time(4000, 4200)')
      await page.run(`{ const s = show2().stage; ${code}; 1 }`)
      const { median, p95 } = await page.run('time(4200, 5000)'), flow = await page.run('flow(5000, 7000)')
      console.log(name.padEnd(8), median, p95, 'flow', flow, (await page.run('stats()')).look.triangles)
    }
  }
  if (job === 'shares') { // What each of the later effects costs by itself: the same stretch with it and without it, in turns, and the middle of five.
    const o = JSON.parse(rest[0] ?? '{}'), middle = list => list.sort((a, b) => a - b)[list.length >> 1]
    for (const [name, from, off, on] of [
      ['foam of the wave, whole', 39000, 's.wave.group.scale.setScalar(0); s.wave.group.children.forEach(one => { one.material.visible = false })', 's.wave.group.children.forEach(one => { one.material.visible = true })'],
      ['water on the lens', 36900, 's.picture.last.uniforms.uLens.value.set = function () { this.x = this.y = this.z = this.w = 0; return this }', 'delete s.picture.last.uniforms.uLens.value.set'],
      ['what breaks', 21700, 's.things.shatter = () => {}', 'delete s.things.shatter'],
      ['light down the pier', 20, 's.runners.forEach(one => { Object.defineProperty(one, "flash", { get: () => -9, set() {}, configurable: true }) })', 's.runners.forEach(one => { delete one.flash })'],
    ]) {
      await page.run(`open2(${JSON.stringify({ ...o, from: from - 400 })})`); await page.run(`flow(${from - 400}, ${from})`)
      const list = { with: [], without: [] }
      for (let k = 0; k < 5; k++) { await page.run(`{ const s = show2().stage; ${on}; 1 }`); list.with.push(await page.run(`flow(${from}, ${from + 500})`)); await page.run(`{ const s = show2().stage; ${off}; 1 }`); list.without.push(await page.run(`flow(${from}, ${from + 500})`)) }
      console.log(name.padEnd(24), 'with', middle(list.with), 'without', middle(list.without), 'share', (middle(list.with) - middle(list.without)).toFixed(2), 'ms')
    }
  }
  if (job === 'places') { // What one picture costs with the chip kept busy, place by place.
    const o = JSON.parse(rest[0] ?? '{}')
    for (const [name, from] of [['pier', 4000], ['grove', 20000], ['storm', 34200], ['wave', 38000], ['wave two lanes', 40000], ['after', 45000], ['tower', 54000], ['gate', 58000], ['finish', 63000]].filter(([name]) => !o.only || o.only.includes(name))) { // "only":["storm","wave"]
      await page.run(`open2(${JSON.stringify({ ...o, from: from - 400 })})`); await page.run(`flow(${from - 400}, ${from})`)
      const list = []; for (let k = 0; k < 3; k++) list.push(await page.run(`flow(${from}, ${from + 1000})`))
      if (o.fine) { const parts = []; for (let at = from + 1000; at < from + 2000; at += 100) { const three = []; for (let k = 0; k < 5; k++) three.push(await page.run(`flow(${at}, ${at + 100})`)); parts.push(three.sort((a, b) => a - b)[2]) } console.log('  per tenth of a second', parts.join(' ')) } // Is one picture really dearer, or did the chip just doze off?
      const each = await page.run(`time(${from + 1000}, ${from + 2000})`), stats = await page.run('stats()')
      console.log(name.padEnd(15), 'busy', list.join(' '), ' waited for: median', each.median, '95 %', each.p95, 'worst', each.worst, ` (${each.slow})`, ' calls', stats.batch[0], 'triangles', (stats.batch[1] / 1e6).toFixed(2) + 'M', 'load', stats.look.loadMs)
    }
  }
  if (job === 'passages') { // From one place into the next, each on a fresh page and seen for the first time: whatever is loaded or built late stands out.
    for (const [name, from, to] of [['start', 0, 2000], ['pier to grove', 14500, 18500], ['grove to storm', 32000, 36000], ['storm to tower', 50000, 54000], ['into the plaza', 58500, 63000]]) {
      await page.run(`open2(${JSON.stringify({ ...JSON.parse(rest[0] ?? '{}'), from })})`); const one = await page.run(`time(${from}, ${to})`), look = (await page.run('stats()')).look
      console.log(name.padEnd(15), 'median', one.median, '95 %', one.p95, 'worst', one.worst, `(${one.slow})`, 'shaders', look.programs, 'load', look.loadMs)
    }
  }
  if (job === 'time') {
    await page.run(`open2(${rest[0] ?? '{}'})`)
    await page.run('flow(0, 500)')
    console.log('each picture waited for  ', JSON.stringify(await page.run('time(500, 15000)')))
    const parts = []
    for (let from = 0; from < 15000; from += 1500) parts.push(await page.run(`flow(${from}, ${from + 1500})`))
    console.log('chip kept busy, per 1.5 s', JSON.stringify(parts))
    await page.run(`open2(${rest[0] ?? '{}'})`)
    console.log('at real speed            ', JSON.stringify(await page.run('live(15)')))
    console.log(JSON.stringify((await page.run('stats()')).look), JSON.stringify(await page.run('most()')))
  }
}

const jobs = [], t = { after: job => jobs.push(job), diagnostic: console.log }
try {
  const studio = await openStudio(t)
  try { await run(studio, process.argv.slice(2)) } finally { if (studio.said.length) console.log([...new Set(studio.said)].join('\n').slice(0, 4000)) }
} finally { for (const job of jobs.reverse()) await job() }
process.exit(0) // Chrome and the server are closed by now; a handle left over from the socket kept node waiting for minutes.
