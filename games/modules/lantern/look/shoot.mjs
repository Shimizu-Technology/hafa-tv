// The studio from the command line:
//   node shoot.mjs at 3000,5600 prefix      the pier at these milliseconds
//   node shoot.mjs sheet out.png           the character sheet
//   node shoot.mjs try cells.json out.png   any poses, while working on them
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { openStudio, save } from './studio.mjs'
import { SHEET } from './sheet.mjs'

async function run({ page }, [job, ...rest]) {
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
  if (job === 'film') { // from, to, out.mp4, options: every picture of a stretch, sixty a second, straight into ffmpeg.
    const [from, to, out] = rest, options = { ...JSON.parse(rest[3] ?? '{}'), type: 'image/jpeg' }
    await page.run(`open2(${JSON.stringify(options)})`)
    const film = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-crf', options.crf ?? '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] })
    for (let i = 1; i <= Math.round((to - from) * 0.06); i++) {
      const data = Buffer.from(await page.run(`until(${+from + i * 1000 / 60}, ${JSON.stringify(options)})`), 'base64')
      if (!film.stdin.write(data)) await new Promise(resolve => film.stdin.once('drain', resolve))
    }
    film.stdin.end(); await new Promise(resolve => film.on('close', resolve))
  }
  if (job === 'load') { // What the making costs, part by part, on a cold page.
    console.log(JSON.stringify(await page.run(`(async () => {
      const out = {}, time = async (name, job) => { const t = performance.now(), made = await job(); out[name] = Math.round(performance.now() - t); return made }
      const [{ makeBody }, { Pier, woodGrain }, { Far }, { Sky }, { Sea }, { Things }] = await Promise.all(['pip-body', 'pier', 'far', 'sky', 'sea', 'things'].map(one => import('./' + one + '.js')))
      const road = window.HafaLanternWorld.create({}) && window.HafaLanternWorld
      await time('grain', () => woodGrain()); await time('body', () => makeBody()); const pier = await time('pier', () => new Pier(road)); await time('pour', () => { for (const one of pier.molds.values()) { one.mold.pour(); one.deck.pour() } })
      const far = await time('far', () => new Far(road, null)); await time('sky', () => new Sky()); await time('sea', () => new Sea({ shores: far.shores, posts: pier.posts, width: 1920, height: 1080 })); await time('things', () => new Things(null))
      return out })()`)))
  }
  if (job === 'profile') { // Which part costs what: the same 2 seconds again with one thing left out.
    const without = { all: '', mirror: 's.sea.reflect = () => {}', shadow: 's.sun.castShadow = false', far: 's.far.group.visible = false', sea: 's.sea.mesh.visible = false; s.sea.reflect = () => {}',
      pier: 's.chunks.forEach(one => one.scale.setScalar(0.0001))', finish: 's.picture.finish = () => {}', msaa: 's.picture.main.samples = 0; s.picture.main.dispose()', msaa2: 's.picture.main.samples = 2; s.picture.main.dispose()',
      last: 's.picture.finish = function (sun) { this.run(this.last, null) }', lastonly: 's.picture.finish = function (sun) { this.run(this.last, null) }; s.scene.visible = false; s.sea.reflect = () => {}; s.sun.castShadow = false', world: 's.scene.children.forEach(one => { one.visible = false; one.scale.setScalar(0) }); s.sea.reflect = () => {}; s.sun.castShadow = false; s.sky.mesh.visible = false; s.scene.visible = false', ...JSON.parse(rest[1] ?? '{}') }
    for (const name of (rest[0] ?? 'all,mirror,shadow,far,sea,pier').split(',')) {
      const code = without[name]
      await page.run(`open2({})`)
      await page.run('time(4000, 4200)')
      await page.run(`{ const s = show2().stage; ${code}; 1 }`)
      const { median, p95 } = await page.run('time(4200, 5000)'), flow = await page.run('flow(5000, 7000)')
      console.log(name.padEnd(8), median, p95, 'flow', flow, (await page.run('stats()')).look.triangles)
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
