// Looks at Shape Up's painter without a game: made people stand before a made camera, and a list of walls comes at them. Silent, on this computer only.
//   node evidence/p31-shape-up/look.mjs out/one- "0.2,2.5,5.9" '{"people":1,"walls":[[0,4],[6,2]]}'
//   More in the plan: "film": false is a line without the picture, and "film": [from, to] one that has it from..to only. "step": "ready", "meet" or
//   "rest", with "view": {...} as the TV gets it. Times in seconds of the run. walls: [shape, outcome, the mask after a miss, what it was before that: [[shape or -1, until so many seconds before the wall is there, how it turned], ...]]. With --film file.mp4 it writes every picture of `from` to `to` instead.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { openBrowser } from '../../games/test-browser.mjs'
import { IMPORTS, peopleFile } from './serve.mjs'
import { SHAPES } from '../../games/modules/shapes/rules.mjs'

const GAMES = fileURLToPath(new URL('../../games/', import.meta.url))
const [out, when, more = '{}', ...rest] = process.argv.slice(2), plan = { people: 1, walls: [[0, 4]], first: 3.0, ...JSON.parse(more) }
const film = rest[0] === '--film' ? rest[1] : null
const after = [], t = { after: run => after.push(run), diagnostic: console.error }

const page = `<!doctype html>${IMPORTS}<body style="margin:0;background:#000"><canvas id="c" style="display:none"></canvas><div id="host"></div><script type="module">
import { createPeople, poseAt } from '/people.js'
import { create } from '/modules/shapes/look/painter.js'
const plan = ${JSON.stringify(plan)}, SHAPES = ${JSON.stringify(SHAPES)}, GOOD = ['up', 'wide', 'rightUp', 'leftUp', 'leanRight', 'leanLeft', 'strong', 'star', 'slideRight', 'slideLeft', 'discoRight', 'discoLeft'] /* before a mirror */, TIME = [7.6, 7.4, 7.2, 7.0, 6.8, 6.6, 6.4, 7.0, 6.0, 5.8]
const WHO = plan.people === 2 ? [{ name: 'Male_Adult_01', code: 'm002', x: -0.8, z: -3.1, tall: 1.8 }, { name: 'Male_Child_01', code: 'cm001', x: 0.8, z: -2.9, tall: 1.32 }] : [{ name: 'Female_Adult_01', code: 'f001', x: 0, z: -3.0, tall: 1.68 }]
try {
  const people = await createPeople(document.getElementById('c'), { who: WHO }), painter = create(document.getElementById('host'), { width: 1920, height: 1080 })
  painter.view({ step: plan.step ?? 'play', people: plan.people, stageNumber: 1, camera: true, ...plan.view })
  // Each wall: when it opens, when it's there. Each player gets into the shape in time, or into another one.
  const walls = []; let open = 0
  plan.walls.forEach((one, i) => { walls.push({ open, there: open + TIME[i] - 1.85, lanes: plan.people === 2 && Array.isArray(one[0]) ? one : [one, one] }); open += TIME[i] })
  const poses = [0, 1].map(who => [[0, 'stand'], ...walls.flatMap(({ open, there, lanes }, i) => { const [id, how] = lanes[who]; return [[(open + 1.7 + who * 0.35) * 1000, how === 2 ? ['stand', 'hips', 'wave'][i % 3] : GOOD[id], 620], [(there + 0.95) * 1000, how === 2 ? 'hips' : 'cheer', 420], [(there + 1.75) * 1000, 'stand', 420]] })])
  const frame = ms => {
    const s = ms / 1000, index = Math.max(0, walls.findLastIndex(one => s >= one.open)), wall = walls[index], scores = [0, 1].map(who => walls.filter(one => s >= one.there && one.lanes[who][1] >= 3).length)
    const approach = Math.round(100 * Math.min(1, Math.max(0, (s - wall.open) / (wall.there - wall.open)))), contact = Math.round(Math.max(0, s - wall.there) * 100)
    return [index, approach, contact, ...scores, Array.from({ length: plan.people }, (_, who) => { const [last, how, had = 1, turns = []] = wall.lanes[who], left = wall.there - s, k = turns.findIndex(([, until]) => left > until), id = k < 0 ? last : turns[k][0], turned = (k < 0 ? turns : turns.slice(0, k)).at(-1), word = turned && turned[1] - left < 1.15 ? turned[2] : 0, wait = how === 4 ? 0 : how === 3 ? 0.45 : 0.5, over = s - wall.there - wait; return [id, how >= 3 && id === last && s > wall.open + 2.3 && (!turned || turned[1] - left > 0.9) ? 7 : how === 2 && over >= 0 ? had : 0, over >= 0 ? how : 0, ...(SHAPES[id] ?? [0, 0, 0, 0]), over >= 0 ? Math.round(over * 100) : 0, 1, word] })]
  }
  let at = 0, shot = -1, camera = null
  window.step = (ms, skip) => { // One picture of the game at 60 a second, and one of the camera at 30.
    const k = Math.floor(ms / (1000 / 30))
    if (k !== shot || !skip) {
      shot = k
      const then = k * 1000 / 30
      for (let i = 0; i < plan.people; i++) { const pose = poseAt(poses[i], then - 60); people.pose(i, pose, then) }
      if (!skip) people.draw()
      camera = { frame: document.getElementById('c'), at: then + (skip ? 0 : 0.01), wide: 133, people: Array.from({ length: plan.people }, (_, i) => people.joints(i)) }
    }
    const from = Math.floor(ms / (1000 / 30)) * 1000 / 30
    painter.stage.skip = Boolean(skip)
    at += 1000 / 60
    const s = ms / 1000, film = plan.film ?? true, picture = film === true || (film && s >= film[0] && s < film[1]) ? camera : null, mirror = plan.empty ? [] : [133, ...camera.people.map(one => one ?? [])]
    if (plan.step) return painter.draw({ at, ms: 0, mix: 0, mirror, camera: picture, breath: 0, retryProgress: plan.hold ?? 0 })
    painter.draw({ at, ms, mix: (ms - from) / (1000 / 30), from: frame(from), to: frame(from + 1000 / 30), newest: null, isStill: false, waitCount: 0, mirror, camera: picture })
  }
  window.shoot = async quality => { const c = document.querySelector('#host canvas'), b = await new Promise(done => c.toBlob(done, quality ? 'image/jpeg' : 'image/png', quality)), a = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s) }
  window.take = async (ms, skip, quality) => { step(ms, skip); return skip ? '' : shoot(quality) }
  window.fits = () => painter.stage.lanes.slice(0, plan.people).map(({ person, stars }) => JSON.stringify({ size: person.fit.size, arms: person.fit.arms, feet: person.fit.feet, joints: person.joints?.map(p => p?.map(n => +n.toFixed(2)).join(' ')), stars }))
  window.cost = async n => { const gl = painter.stage.gl.getContext(), list = []; for (let i = 0; i < n; i++) { const a = performance.now(); step(4000 + i * 16.7); gl.finish(); list.push(performance.now() - a) } return list.sort((a, b) => a - b)[n >> 1].toFixed(1) }
  window.ready = true
} catch (error) { window.wrong = error.stack }
</script>`

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://here').pathname
  const look = /^\/(modules\/shapes\/look|painting)\/[\w-]+\.js$/.test(path) && join(GAMES, path)
  const found = look && existsSync(look) ? ['text/javascript', readFileSync(look)] : path === '/page' ? ['text/html', page] : peopleFile(path)
  if (!found) return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': found[0], 'Cache-Control': 'no-store' }).end(found[1])
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await openBrowser(t, { gpu: true, args: ['--use-angle=metal', '--mute-audio'] })
try {
  const tab = await browser.page({ width: 1920, height: 1080, url: 'about:blank' })
  await tab.send('Runtime.enable'); await tab.send('Log.enable')
  const said = []
  browser.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') said.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) said.push(params.args.map(one => one.value ?? one.description).join(' ').slice(0, 1500))
  })
  await tab.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/page` })
  await tab.until('window.ready || window.wrong', 'the painter', 60_000).catch(error => { throw new Error(error.message + '\n' + said.join('\n')) })
  const wrong = await tab.run('window.wrong'); if (wrong) throw new Error(wrong + '\n' + said.join('\n'))
  const times = when.split(',').map(Number)
  if (film) {
    const [from, to] = times, ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', film], { stdio: ['pipe', 'inherit', 'inherit'] })
    for (let i = Math.round(-plan.first * 60); i < to * 60; i++) { const data = await tab.run(`take(${i * 1000 / 60}, ${i < from * 60}, 0.95)`); if (data && !ff.stdin.write(Buffer.from(data, 'base64'))) await new Promise(done => ff.stdin.once('drain', done)) }
    ff.stdin.end(); const code = await new Promise(done => ff.once('close', done)); if (code !== 0) throw new Error(`ffmpeg ended with ${code}`)
  } else {
    let i = Math.round(-plan.first * 60)
    for (const [k, time] of times.entries()) {
      const last = Math.round(time * 60), from = i; i = last
      await tab.run(`(() => { for (let i = ${from}; i < ${last}; i++) step(i * 1000 / 60, true) })()`)
      writeFileSync(`${out}${k}.png`, Buffer.from(await tab.run(`(async () => { step(${last - 1} * 1000 / 60); return take(${last} * 1000 / 60) })()`), 'base64'))
    }
    if (process.env.FITS) console.log(await tab.run('fits().join()'))
    console.log('ms for a picture:', await tab.run('cost(30)'))
  }
  if (said.length) console.log([...new Set(said)].slice(0, 6).join('\n'))
} finally { server.closeAllConnections(); server.close(); for (const run of after.reverse()) await run() }
process.exit(0)
