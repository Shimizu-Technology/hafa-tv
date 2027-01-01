// The test bench of the body games: made-up people who play any of them without a camera, for tests, bots and pictures.
//
//   const t = await startTable({ folder, players: 2, options: { people: 'two' } })
//   openCamera(t)                                p1's device is the camera: straight to `meet`
//   playBody(t, { a, b, onStep })                everything from there to the results. `a` and `b` are people
//   playBodyRound(t, { a, b, onStep })           one live round. Returns its outcome
//
// A person is a function: ({ step, ms, show, still, clock }) => how they stand now, or null when nobody's there. `ms` is
// since the round began, `show` what the game's `show` said last. How they stand, all of it optional:
//   { side: steps to the TV's right, in torsos     left, right: where that hand is on the stage of 960 by 540, or 'up'
//     elbows: [left, right], optional points on the same stage     legs: [knee, knee, foot, foot], the same
//     duck: 0 to 1    jump: 0 to 1, how high       sits: true, without legs     lean: -1 to 1     sign: a camera's sign }
// PEOPLE has ready ones: stand, wave, jump, duck, aside, up, and helloThen(person), who also finds the place and rests.
//
// A game's bot.test.mjs may have person(place, count), somebody who plays it: the bench and its pictures use that one. And
// `pictures`: [name, ({ show, ms }) => whether it's to be taken now] for the moments that belong in its own pictures.
//
//   node games/test-body.mjs bubbles --two --out some/folder     plays it on real pages with made-up people, and makes a
//                                                                picture of every step of one whole round. --watch 60: a server to look at

import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { CENTRES, JOINTS } from './body/body.mjs'
import { playLiveRound } from './live/play.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModule } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { pretendPage } from './pretend-tv.mjs'

const TORSO = 125 // On the stage, as in games/body/people.mjs.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

// Thirteen joints on the stage for somebody whose middle is at `centre`.
export function jointsOf(how, centre) {
  const { side = 0, left = null, right = null, duck = 0, jump = 0, lean = 0, sits = false, elbows = [], legs: given = [] } = how
  const x = centre + side * TORSO
  const y = 205 + duck * 80 - jump * 60
  const over = lean * 50
  const arm = (way, given) => {
    const from = [x + way * 46 + over, y]
    const hand = given === 'up' ? [x + way * 70 + over, y - 130] : given ?? [x + way * 72 + over, y + 122]
    return [from, elbows[way < 0 ? 0 : 1] ?? [(from[0] + hand[0]) / 2 + way * 14, (from[1] + hand[1]) / 2 + 10], hand]
  }
  const [a, b] = [arm(-1, left), arm(1, right)]
  const [hips, floor] = [y + TORSO, 510 - jump * 60]
  const legs = sits ? [null, null, null, null] : [-1, 1].map(way => [x + way * (30 + duck * 30), (hips + floor) / 2]).concat([-1, 1].map(way => [x + way * 32, floor])).map((at, i) => given[i] ?? at)
  return [[x + over * 1.4, y - 62], a[0], b[0], a[1], b[1], a[2], b[2], [x - 26, hips], [x + 26, hips], ...legs]
}

// `torso`: how large they are in the picture, in % of its height.
function numbersOf(how, { place, count, wide, torso, jumps }) {
  if (how === null || how.sign === 4) return [4, 0, 0, 0, 0, 0, 0, ...Array(JOINTS * 2).fill(-1)]
  const centre = CENTRES[count][place]
  const middle = count === 1 ? 50 : 25 + place * 50
  const scale = TORSO / torso
  const joints = jointsOf(how, centre).flatMap(at => {
    if (at === null) return [-1, -1]
    const x = Math.round(100 - middle - (at[0] - centre) / scale * 100 / wide) // A camera's picture isn't a mirror.
    const y = Math.round(32 + (at[1] - 205) / scale)
    return x < 0 || x > 100 || y < 0 || y > 100 ? [-1, -1] : [x, y]
  })
  const raised = hand => (hand === 'up' ? 100 : hand ? clamp(Math.round((327 - hand[1]) / 2.5), 0, 100) : 0)
  return [how.sign ?? 0, clamp(Math.round((how.side ?? 0) * 100), -100, 100), Math.round((how.duck ?? 0) * 100), Math.round((how.lean ?? 0) * 100), raised(how.left), raised(how.right), jumps % 100, ...joints]
}

// The numbers a camera page would send of them: 69, for one or two. Keeps count of the jumps.
export function newCamera({ count = 1, wide = 133, torso = 21, age = 60 } = {}) {
  const jumps = [0, 0]
  const wasUp = [false, false]
  return (a, b = null) => [2, age, wide, ...[a, b].flatMap((how, place) => {
    const isUp = (how?.jump ?? 0) > 0
    if (isUp && !wasUp[place]) jumps[place] += 1
    wasUp[place] = isUp
    return numbersOf(place < count ? how : null, { place, count, wide, torso, jumps: jumps[place] })
  })]
}

const wave = ms => Math.sin(ms / 140)
export const PEOPLE = {
  stand: () => ({}),
  wave: ({ ms }) => ({ right: [560 + wave(ms) * 40, 110] }),
  jump: ({ ms }) => ({ jump: Math.max(0, Math.sin(ms / 1500 * Math.PI * 2) * 2 - 1) }),
  duck: ({ ms }) => ({ duck: Math.max(0, Math.sin(ms / 1500 * Math.PI * 2)) }),
  aside: ({ ms }) => ({ side: Math.sin(ms / 900) * 0.9 }),
  up: () => ({ left: 'up', right: 'up' }),
  gone: () => null,
}
// Finds the place, plays as `person` does, and in a rest puts both arms up.
export const helloThen = person => now => (now.step === 'play' ? person(now) : now.step === 'rest' ? PEOPLE.up(now) : PEOPLE.stand(now))

const owner = t => t.state().camera
export function openCamera(t, id = 'p1') {
  t.act(id, 'camera', { on: 'soon' })
  const said = t.act(id, 'camera', { on: 'yes' })
  if (!said.ok) throw new Error(said.code)
}

const newsOf = json => JSON.parse(json).f

// One live round with made-up people in front of the camera. onStep(numbers, tick, round) sees every frame.
export function playBodyRound(t, { a, b = null, seed = 1, camera = newCamera({ count: t.tv().people }), onStep = () => {} }) {
  const step = t.state().step
  let newest = null
  const now = tick => ({ step, ms: tick * 1000 / 30, clock: newest?.[1][0] ?? 0, still: newest?.[0] === 2 && newest[1][1] !== 0, show: newest?.[4] ?? [] })
  return playLiveRound(t, (id, tick) => (id === owner(t) ? { more: camera(a(now(tick)), b?.(now(tick)) ?? null) } : null), {
    seed,
    onStep(tick, round) {
      newest = newsOf(round.frame(tick).json)
      onStep(newest, tick, round)
    },
  })
}

export function playBody(t, { seed = 1, ...how }) {
  const camera = newCamera({ count: t.tv().people })
  const outcomes = []
  for (let n = 0; t.room.getState().status === 'playing'; n++) {
    if (n > 40) throw new Error('The game never ended')
    if (['meet', 'play', 'rest'].includes(t.state().step)) outcomes.push(playBodyRound(t, { camera, seed: seed * 100 + n, ...how }))
    else t.waitForDeadline()
  }
  return outcomes
}

// A body game's own TV panel on a pretend page, with the shared part in front of it as the server sends it.
// `prepare(window, ctx)` comes before the game's own files.
export async function pretendBodyTv(folder, { still = false, prepare = () => {} } = {}) {
  const path = fileURLToPath(folder).replace(/\/$/, '')
  const id = path.slice(path.lastIndexOf('/') + 1)
  const module = await loadModule(path, id)
  const page = pretendPage()
  page.sounds = []
  Object.assign(page.ctx, { reducedMotion: still, sound: name => page.sounds.push(name) })
  page.window.HafaGames = { add(name, panel) { if (name === id) page.panel = panel } }
  prepare(page.window, page.ctx)
  runInNewContext(String(module.files.tv.get(`/games/${id}/screen.js`).bytes), page.window)
  // What it puts off until the next picture comes with the next picture.
  let later = new Map()
  let asked = 0
  page.window.requestAnimationFrame = run => { later.set(++asked, run); return asked }
  page.window.cancelAnimationFrame = id => later.delete(id)
  // The most canvas calls of one go: of mount, of a new view, and of what was put off.
  page.most = { mount: 0, view: 0, later: 0 }
  const measured = (what, run) => {
    page.draws = 0
    run()
    page.most[what] = Math.max(page.most[what], page.draws)
  }
  measured('mount', () => page.panel.mount(page.root, page.ctx))
  let shown = null
  let before = null
  let last = ''
  // What the TV would show of this table now. Give it to `onStep` of a round: page.paint(t, numbers).
  page.paint = (t, numbers = null) => {
    const { panel, players, stageNumber } = t.view()
    const next = JSON.stringify([panel, players, stageNumber])
    if (last !== next) measured('view', () => page.panel.update({ ...panel, players, stageNumber }))
    last = next
    if (shown !== stageNumber) {
      if (numbers) page.panel.scene({})
      before = null
      shown = stageNumber
    }
    page.now += 1000 / 30
    const now = later
    later = new Map()
    measured('later', () => now.forEach(run => run(page.now)))
    page.texts.length = page.draws = 0
    if (!numbers) return
    page.panel.frame(numbers)
    page.panel.draw(before ?? numbers, numbers, 0.5, numbers)
    before = numbers
  }
  return page
}

// ---------------------------------------------------------------- on real pages

// The phone under the TV, without a page: it joins through the same door as any other, and sends numbers.
async function openPhone(url, code, avatar) {
  const headers = { 'Content-Type': 'application/json', Origin: url }
  const post = (path, body) => fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  headers.Cookie = (await post('/api/session', {})).headers.get('set-cookie').split(';')[0]
  const joined = await post('/api/join', { code, avatar })
  if (!joined.ok) throw new Error(`The phone didn't get in: ${await joined.text()}`)
  const phone = { connection: null, stop: new AbortController(), n: 0 }
  const stream = await fetch(`${url}/api/stream`, { headers, signal: phone.stop.signal })
  const events = stream.body.pipeThrough(new TextDecoderStream())[Symbol.asyncIterator]()
  for (let text = ''; phone.connection === null;) {
    const { value, done } = await events.next()
    if (done) throw new Error('The phone never got connected')
    text += value
    phone.connection = /"connection":"([^"]+)"/.exec(text)?.[1] ?? null
  }
  // Read to the end, or the server would think that nobody listens.
  void (async () => { while (!(await events.next()).done); })().catch(() => {})
  phone.act = (stage, action, fields = {}) => post('/api/do', { type: 'act', connection: phone.connection, stage, action, fields })
  phone.do = command => post('/api/do', { connection: phone.connection, ...command })
  phone.send = (round, more) => post('/api/input', { connection: phone.connection, round, n: ++phone.n, x: null, y: null, button: 0, more })
  phone.here = () => post('/api/here', { connection: phone.connection })
  return phone
}

// For a game with photos: made-up ones, each with a picture.
async function madeUpPhotos() {
  const { samplePhotos, shapeOf } = await import('./try/photos.mjs')
  const { list, drawings } = await samplePhotos([MODULES_DIR])
  const pictures = {}
  list.forEach(({ id }, n) => {
    const [w, h] = shapeOf(n)
    const [wide, high] = w > h ? [1600, Math.round(1600 * h / w)] : [Math.round(1600 * w / h), 1600]
    const side = Math.min(wide, high) * 0.86
    const drawing = (drawings.get(id) ?? '').replace(/<svg([^>]*?) width="\d+" height="\d+"/, `<svg$1 x="${(wide - side) / 2}" y="${(high - side) / 2}" width="${side}" height="${side}"`)
    pictures[id] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${wide} ${high}" width="${wide}" height="${high}">
      <rect width="100%" height="100%" fill="hsl(${n * 47 % 360} 60% 72%)"/><ellipse cx="${wide * (n % 3) / 2}" cy="${high}" rx="${wide * 0.8}" ry="${high * 0.4}" fill="hsl(${(n * 83 + 90) % 360} 40% 42%)"/>${drawing}</svg>`
  })
  return { list, pictures }
}

async function show({ id, two, out, watch, still }) {
  const [{ startFixtureServer }, { openBrowser }, { existsSync }] = await Promise.all([import('./fixture-server.mjs'), import('./test-browser.mjs'), import('node:fs')])
  const { list: photos, pictures } = await madeUpPhotos()
  const pause = ms => new Promise(done => setTimeout(done, ms))
  const after = []
  const every = (ms, run) => { const timer = setInterval(run, ms); after.push(() => clearInterval(timer)) }
  const folder = [MODULES_DIR, SAMPLES_DIR].map(dir => join(dir, id)).find(existsSync)
  const bot = existsSync(join(folder, 'bot.test.mjs')) ? (await import(join(folder, 'bot.test.mjs'))).default : {}
  const count = two ? 2 : 1
  const [a, b] = [0, 1].map(place => helloThen(bot.person?.(place, count) ?? PEOPLE.wave))
  const camera = newCamera({ count })
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR, SAMPLES_DIR], restartDelayMs: null, photos })
  after.push(() => server.close())
  try {
    const phone = await openPhone(server.guestUrl, server.getCode(), DEFAULT_AVATARS[0])
    after.push(() => phone.stop.abort())
    server.addBotPlayer({ name: 'Ben' })
    const room = () => server.getRoom().getState()
    const state = () => room().game?.state
    const stage = () => room().stageNumber
    let newest = null
    let sends = true
    let began = [0, 0]
    every(2_000, () => phone.here())
    every(33, () => {
      const { step } = state() ?? {}
      if (!sends || !['meet', 'play', 'rest'].includes(step)) return
      if (began[0] !== stage()) began = [stage(), Date.now()]
      const now = { step, ms: Date.now() - began[1], clock: newest?.[1][0] ?? 0, still: false, show: newest?.[0] === 2 ? newest[4] : [] }
      void phone.send(stage(), camera(a(now), two ? b(now) : null))
    })
    const start = async () => {
      const options = bot.bench ?? (two ? { people: 'two' } : {})
      for (const [key, value] of Object.entries(options)) await phone.do({ type: 'set-option', game: id, key, value, stage: stage() })
      await phone.do({ type: 'start-game', game: id, stage: stage() })
    }
    const setUp = async on => { await phone.act(stage(), 'camera', { on }) }
    if (watch) {
      await start()
      await setUp('soon')
      await setUp('yes')
      console.log(`${server.screenUrl}/ for ${watch} s`)
      return await pause(watch * 1000)
    }
    mkdirSync(out, { recursive: true })
    const browser = await openBrowser({ after: run => after.push(run), diagnostic: console.error })
    const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
    // The made-up people see what the page shows: the numbers of its newest frame.
    await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message));
      let games; Object.defineProperty(window, 'HafaGames', { get: () => games, set(all) { games = all; const { add } = all; all.add = (id, panel) => {
        const { frame } = panel; panel.frame = numbers => { window.newest = numbers; frame(numbers) }; add(id, panel) } } })` })
    // The fixture server knows which photo is behind an address, but has no pictures.
    browser.on(({ method, params }) => {
      if (method !== 'Fetch.requestPaused') return
      const body = pictures[server.hub.screenPhoto(params.request.url.split('/').at(-1))?.id]
      void tv.send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: body ? 200 : 404, responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }], body: Buffer.from(body ?? '').toString('base64') })
    })
    await tv.send('Fetch.enable', { patterns: [{ urlPattern: '*/photos/*' }] })
    if (still) await tv.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await tv.send('Page.navigate', { url: `${server.screenUrl}/` })
    await tv.until(`document.body.innerText.includes('Ben')`)
    every(33, () => tv.run('window.newest').then(numbers => { newest = numbers }, () => {}))
    const shot = name => tv.shot(join(out, `${two ? 'two' : 'one'}-${name}.png`))
    const own = [...(bot.pictures ?? [])]
    const step = name => tv.until(`window.newest && window.newest[0] === ${name}`)
    const clock = ms => tv.until(`window.newest[0] === 2 && window.newest[1][0] >= ${Math.round(ms * 0.03)}`)
    await start()
    await tv.until(`document.querySelector('.game-${id} canvas')`)
    await pause(700); await shot('1-ready')
    server.hub.dispatch({ type: 'operator-skip', stage: stage() })
    await tv.until(`document.querySelector('.body-card')`)
    await pause(300); await shot('2-camera')
    await setUp('soon'); await setUp('yes')
    await step(1); await pause(1_300); await shot('3-meet')
    await step(2); await clock(-1_500); await shot('4-count')
    await clock(5_000); await shot('5-play')
    await clock(12_000); await shot('6-play')
    sends = false
    await tv.until('window.newest[1][1] !== 0'); await pause(300); await shot('7-still')
    sends = true
    // What the game itself wants to be seen: `pictures` of its bot, one after the other.
    while (own.length > 0) {
      const [name, isNow] = own.shift()
      for (const end = Date.now() + 60_000; !(newest?.[0] === 2 && isNow({ show: newest[4], ms: newest[1][0] * 100 / 3 }));) {
        if (Date.now() > end) throw new Error(`Never came: ${name}`)
        await pause(20)
      }
      await shot(name)
    }
    if (!bot.pictures) { await clock(20_000); await shot('8-play') }
    await tv.until('window.newest[0] === 3', 'the rest', 100_000); await pause(1_000); await shot('9-rest')
    console.log(`${two ? 'two' : 'one'}: wrong on the page: ${JSON.stringify(await tv.run('wrong'))}`)
  } finally {
    for (const run of after.reverse()) await run()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [id, ...args] = process.argv.slice(2)
  const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
  // `node --test` runs this file too, because of its name: without a game it only says how to use it.
  if (!id) console.log('node games/test-body.mjs <game> [--two] [--still] [--out folder] [--watch seconds]')
  // Not awaited here: a game's bot may import this file, and would wait for it for ever.
  else show({ id, two: args.includes('--two'), out: resolve(value('--out') ?? '.'), watch: Number(value('--watch') ?? 0), still: args.includes('--still') })
    .catch(error => { console.error(error); process.exitCode = 1 })
}
