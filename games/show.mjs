// Draws a running game for the TV's video. A game with a painter ("stage" in its game.json) is opened here too, in a Chrome
// of this Mac that nobody sees: a page (stage/show.js) gets the same views, frames and cues as the TV, in the same order, and
// draws them with the painter. It decides nothing, and the game never waits for it.
//
//   const show = createShow({ modules, height, report })   give it to createRoomHub({ show })
//   show.offer(), show.answer(body, tv), show.said(body)   the TV's part, which screen.mjs asks for the signed TV alone
//   await show.close()                                      and nothing of it is left
//
//   show.warm()                                             when the games open on the TV
//
// It starts when somebody opens the game, so that the painter is ready long before the run, and ends with the game. Whatever
// goes wrong, it says so in the log and stays away until the game is opened again. The first Chrome in hours takes ten seconds,
// so warm() opens one while they still choose, until its first picture, and then it's gone. A game that's opened before that has it. The page is only on 127.0.0.1, under a
// name nobody can guess, which Chrome hears of through its private pipe.

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { applySecurityHeaders, readJsonBody } from './http.mjs'
import { STAGE_SIGNAL_BYTES, stageSdp } from './stage.mjs'
import { launchStageChrome, sweepStageProfiles } from './stage-chrome.mjs'

const JS = 'text/javascript; charset=utf-8'
const own = file => ({ type: JS, bytes: readFileSync(new URL(file, import.meta.url)) })
const OWN_FILES = [['live.js', own('./live/tv.js')], ['mp4.js', own('./stage/mp4.js')], ['media.js', own('./stage/media.js')],
  ['camera-picture.js', own('./stage/camera-picture.js')], ['show-video.js', own('./stage/show-video.js')], ['show.js', own('./stage/show.js')]]
// What the TV's page loads besides, on a server that draws games.
export const SHOW_TV_FILES = new Map([['wire', 'common'], ['catch-up', 'catch-up'], ['media', 'media'], ['show-tv', 'show-tv']]
  .map(([name, file]) => [`/screen/stage-${name}.js`, own(`./stage/${file}.js`)]))
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
export const SHOW_HEIGHTS = [1080, 720]
const MOST_WAITING_BYTES = 256 * 1024
const KILL_MS = 1_000 // It's asked to leave first.
const WARM_MOST_MS = 30_000
const LINE_MS = 4_000
const WARM_VIEW = JSON.stringify({ step: 'ready', people: 1, stageNumber: 0 }) // The title, as every painter has one.
const NUMBERS = ['pictures', 'fps10', 'gap', 'gapMost', 'late', 'draw', 'draw95', 'drawMost', 'feed', 'feed95', 'feedMost', 'cues', 'cue', 'cueMost', 'behind', 'encode', 'encode95', 'encodeMost', 'filled', 'left', 'full',
  'fullMost', 'refused', 'keyWaits', 'asked', 'keys', 'rate', 'queue95', 'queueMost', 'turns'] // All about the line to the TV: show-video.js says what each of them is.
// The camera's picture in a game that shows people as they are. Pictures of the game, and how many of them had none of the camera. New ones,
// and looks of the body model, ten times as many as in a second, in the first and the last ten seconds of the round. ms from the camera to this page's
// drawing, and half of that at the start and the end. How the joints came to their pictures: of that very moment, between two looks, or not at all.
// Pictures that were lost on the way, and how often the line began.
export const CAMERA_NUMBERS = ['drawn', 'without', 'pictures10', 'pictures10End', 'looks10', 'looks10End', 'age', 'age95', 'ageMost', 'ageStart', 'ageEnd', 'exact', 'mixed', 'alone', 'lost', 'lines']

const isCount = n => Number.isInteger(n) && n >= 0 && n <= 1_000_000

// What the page may say, as a line for the log: that its first picture is there, or how a run went.
export function showLine(said) {
  if (isCount(said?.ready)) return `ready:painter=${said.ready}`
  if (Array.isArray(said?.run) && said.run.length === NUMBERS.length && said.run.every(isCount)) {
    return `run:${said.run.map((n, i) => `${NUMBERS[i]}=${n}`).join(':')}`
  }
  if (areCounts(said?.camera, CAMERA_NUMBERS)) return `camera:${said.camera.map((n, i) => `${CAMERA_NUMBERS[i]}=${n}`).join(':')}`
  return null
}

// What the TV may say: the delay of its video, that it stands still or goes on, one of these words, how it began, or how a run went there.
// That's: the moment of the run from which on people saw the video, in steps. Pictures that the page noticed, and how many a second. ms from
// one to the next. How old they were. How often it ran dry, pictures that were dropped, jumps, catching up. ms between two turns of the page
// itself. Then what the page can't miss: pictures a second that the TV's player has counted, how often the video really stood, and for how long at most.
const WORDS = ['shown', 'none', 'still', 'gone']
export const TV_NUMBERS = ['from', 'pictures', 'fps10', 'gap', 'gap95', 'gapMost', 'delay', 'delay95', 'delayMost', 'dry', 'drops', 'jumps', 'faster', 'turn', 'turn95', 'turnMost', 'played10', 'stops', 'stopMost',
  'asked', 'givenUp', 'missingMost', // Whole pictures it asked for, pieces it gave up, and the longest wait for one that was missing, in ms.
  'brakes', 'short'] // How often it was told to wait before it ran dry, and pictures that were shown for half their time, because they were late.
// Each time people saw nothing new for more than 300 ms: how long, how much of that nothing came from the Mac either, and ms from then to the next picture.
// Whether the player ran dry, whether it was told to wait before that, and whether it was the video that people saw and not the canvas.
export const TV_STOOD = ['ms', 'silent', 'after', 'dry', 'braked', 'shown']
const LOST_MS = 1_800 // As in show-tv.js.
// When it lost the video: ms without a new picture, and without a new moment of the game in it. What the player still had to play, in ms. ms since
// anything came, and a whole piece, and since one has been missing. Whether the player was told to wait. Then as above, since its line began.
export const TV_LOST = ['picture', 'moment', 'reserve', 'packet', 'whole', 'missing', 'paused', 'asked', 'givenUp']
// ms from when its page began to ask until it had the offer, the line, the first picture, and the video on the screen.
const TV_START = ['offer', 'line', 'picture', 'shown']
const areCounts = (value, names) => Array.isArray(value) && value.length === names.length && value.every(isCount)
export function tvSaid(said) {
  const { round, ...one } = said ?? {}
  const [[key, value] = [], more] = Object.entries(one)
  if (!Number.isSafeInteger(round) || more) return null
  const isFine = key === 'delay' ? Number.isInteger(value) && value >= 0 && value <= 400
    : key === 'still' ? typeof value === 'boolean' : key === 'run' ? areCounts(value, TV_NUMBERS) : key === 'start' ? areCounts(value, TV_START) : key === 'lost' ? areCounts(value, TV_LOST) : key === 'stood' ? areCounts(value, TV_STOOD) : key === 'word' && WORDS.includes(value)
  return isFine ? { round, [key]: value } : null
}

function startShow({ game, painter, files, height, local, report, launch, onWatcher, onSilent = () => {}, onReady = () => {}, onStop = () => {}, isWarm = false, player = null, holes = [], options }) {
  const key = '/' + randomBytes(24).toString('hex') + '/'
  let began = performance.now()
  let readyAt = null
  const placeOf = file => (file.startsWith('painting/') ? file : `modules/${game}/${file}`) // As they lie here, so that one finds the other.
  const assets = new Map([...OWN_FILES, ...[...files].map(([file, asset]) => [placeOf(file), asset])])
  const scripts = ['live.js', 'mp4.js', 'media.js', ...[...files.keys()].filter(file => !/^(look|painting)\//.test(file)).map(placeOf), 'camera-picture.js', 'show-video.js', 'show.js']
  const page = '<!doctype html><meta charset="utf-8"><title>Games stage</title>' +
    `<body data-painter="${placeOf(painter)}" data-height="${height}"${holes.length ? ` data-holes="${holes}"` : ''}>${scripts.map(file => `<script src="${file}" defer></script>`).join('')}`
  const say = line => report(`gamesShow:${isWarm ? 'warm' : game}:${line}`)
  let origin = null
  let browser = null
  let feed = null
  let view = null
  let stopping = null
  let offer = null // The newest one of the page, until the TV has answered it.
  let answer = null // Said again to a page whose line was away.
  let asked = null // A phone that waits for the line of its camera's picture: { n, done }.
  let lines = 0

  const write = (event, json) => {
    if (!feed) return
    if (feed.writableLength > MOST_WAITING_BYTES) {
      say('behind')
      feed.destroy() // The page comes back by itself, and starts from a whole scene.
      feed = null
      return
    }
    feed.write(`id: ${Date.now()}\nevent: ${event}\ndata: ${json}\n\n`) // The id is when it left here.
  }

  const server = createServer(async (req, res) => {
    applySecurityHeaders(res)
    const reply = (status, type = 'text/plain', bytes = '') => res.writeHead(status, { 'Content-Type': type }).end(bytes)
    if (stopping || !origin || req.headers.host !== origin.host || req.socket.remoteAddress !== '127.0.0.1' || !req.url.startsWith(key)) return reply(404)
    const route = req.url.slice(key.length)
    if (req.method === 'POST' && route === 'said' && req.headers.origin === origin.origin) {
      const said = await readJsonBody(req, { maxBytes: 400, timeoutMs: 1_500 }).catch(() => null)
      if (stopping) return reply(404)
      if (said?.broke === true) {
        reply(204)
        say('painter-error')
        return void stop()
      }
      // It hears nothing from the TV, so people see nothing new, or it does again. The TV can only say so itself when that's over.
      if (typeof said?.silent === 'boolean' && Number.isSafeInteger(said.round)) {
        reply(204)
        return void onSilent({ round: said.round, silent: said.silent })
      }
      const line = showLine(said)
      if (line && isCount(said.ready)) {
        readyAt = performance.now()
        say(`${line}:ms=${Math.round(readyAt - began)}`)
        onReady()
      } else if (line) say(line)
      return reply(line ? 204 : 400)
    }
    if (req.method === 'POST' && route === 'offer' && req.headers.origin === origin.origin) {
      const body = await readJsonBody(req, { maxBytes: STAGE_SIGNAL_BYTES, timeoutMs: 1_500 }).catch(() => null)
      const sdp = Number.isSafeInteger(body?.n) ? stageSdp(body, local, 'mse') : null, spare = stageSdp({ sdp: body?.spare }, local, 'mse')
      if (stopping || !sdp) return reply(404)
      offer = { n: body.n, sdp, ...(spare && { spare }), ...(player && { player }) }
      answer = null
      return reply(204)
    }
    if (req.method === 'POST' && route === 'camera' && req.headers.origin === origin.origin) {
      const body = await readJsonBody(req, { maxBytes: STAGE_SIGNAL_BYTES, timeoutMs: 1_500 }).catch(() => null)
      if (stopping || !asked || body?.n !== asked.n) return reply(404)
      asked.done(body.sdp ? stageSdp(body, local, 'mse') : null)
      return reply(204)
    }
    if (req.method !== 'GET') return reply(404)
    if (route === '') {
      res.setHeader('Content-Security-Policy', CSP)
      return reply(200, 'text/html; charset=utf-8', page)
    }
    if (route === 'feed') {
      feed?.end()
      feed = res
      res.on('close', () => { if (feed === res) feed = null })
      req.socket.setNoDelay(true)
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write('retry: 200\n\n')
      if (view) write('view', view)
      if (answer) write('answer', answer)
      return onWatcher()
    }
    const asset = assets.get(route)
    return asset ? reply(200, asset.type, asset.bytes) : reply(404)
  })

  const listens = new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  async function start() {
    await listens
    if (stopping) return
    origin = new URL(`http://127.0.0.1:${server.address().port}`)
    browser = await launch({
      ...options, isWanted: () => !stopping, onLeftover: () => say('profile-cleanup'),
      onGone() {
        if (stopping) return
        say('chrome-gone')
        void stop()
      },
    })
    if (browser && !stopping) browser.pipe.open(origin.origin + key).catch(failed)
  }
  function failed() {
    if (stopping) return
    say('chrome-unavailable')
    void stop()
  }

  function stop() {
    if (stopping) return stopping
    asked?.done(null)
    stopping = (async () => {
      const ending = performance.now()
      await listens.catch(() => {}) // Closed before that, it would never say that it listens, and the next show would wait for ever.
      server.close()
      server.closeAllConnections()
      feed = null
      await started
      if (browser) {
        void browser.pipe.close()
        const late = setTimeout(() => browser.child.kill('SIGKILL'), KILL_MS)
        await browser.exited
        clearTimeout(late)
      }
      say(`end:ms=${Math.round(performance.now() - ending)}`)
    })()
    onStop()
    return stopping
  }

  say('start')
  const started = start().catch(failed)

  return {
    stop,
    hurry: () => browser?.child.kill('SIGKILL'),
    // Somebody opened the game while it was still warming up.
    play() {
      isWarm = false
      began = performance.now()
      say('start')
    },
    readyMs: () => (readyAt === null ? null : Math.round(performance.now() - readyAt)),
    watching: () => feed !== null,
    picture: write,
    offer: () => (stopping ? null : offer),
    answer(body, tv) {
      const sdp = !stopping && offer && body?.n === offer.n ? stageSdp(body, tv, 'mse') : null
      if (!sdp) return false
      const spare = stageSdp({ sdp: body.spare }, tv, 'mse')
      answer = JSON.stringify({ n: offer.n, sdp, ...(spare && { spare }) })
      offer = null
      write('answer', answer)
      return true
    },
    // The offer of the phone that is the camera, { sdp, peer }: gives this page's answer, or null. The line leads to that device alone.
    // Without an offer, the one that's there ends.
    camera(offer) {
      const sdp = offer ? stageSdp(offer, offer.peer, 'mse') : null
      if (offer && !sdp) return Promise.resolve(null)
      asked?.done(null)
      write('camera', JSON.stringify({ n: ++lines, sdp }))
      if (!sdp || !feed) return Promise.resolve(null)
      return new Promise(resolve => {
        const mine = asked = { n: lines, done(given) { clearTimeout(late); if (asked === mine) asked = null; resolve(given) } }
        const late = setTimeout(mine.done, LINE_MS, null)
      })
    },
    view(next) {
      if (next === view) return
      view = next
      write('view', view)
    },
  }
}

export function createShow({ modules, height = SHOW_HEIGHTS[0], local = '127.0.0.1', report = () => {}, launch = launchStageChrome, sweep = sweepStageProfiles, player = null, holes = [], ...options }) {
  const painters = new Map(modules.filter(({ files }) => files.stage).map(({ manifest, files }) => [manifest.id, { painter: manifest.stage.painter, files: files.stage }]))
  let on = null // { game, show }: also when its show has failed. With `isWarm` nobody has opened a game yet.
  let leaving = null // The one that was only to warm up, and may still be on its way out.
  // One at a time: the next one waits until this is over. And the first, until nothing is left of a server that was killed.
  let last = sweep().then(swept => { if (swept) report(`gamesShow:left-over=${swept}`) }, () => {})
  let closed = false
  let onWatcher = () => {}
  let onTv = () => {}
  let delays = [] // Since the last word.

  const inGame = () => (on && !on.isWarm ? on : null)

  function begin(mine) {
    on = mine
    mine.show = last.then(() => {
      if (on !== mine) return null // Closed again before it could begin.
      const { game, isWarm } = mine, over = () => { if (on === mine && mine.isWarm) end() }
      mine.now = startShow({ game, ...painters.get(game), height, local, report, launch, onWatcher: () => onWatcher(), onSilent: said => onTv(said), onReady: over, onStop: over, isWarm, player, holes, options })
      if (isWarm) setTimeout(over, WARM_MOST_MS).unref()
      mine.now.view(mine.view)
      return mine.now
    })
  }

  function end() {
    const { show, isWarm } = on
    on = null
    if (isWarm) leaving = show
    last = Promise.all([last, show.then(one => one?.stop())])
  }

  return {
    // Everything that happened in the room, with the view the TV has of it.
    published(state, tvView) {
      const game = state?.status === 'playing' && painters.has(state.game.kind) ? state.game.kind : null
      // One that warms up goes on while they choose.
      if (on && on.game !== game && !(on.isWarm && !game && state && state.status !== 'closed')) end()
      if (!game || closed) return
      // No names, no code: only what the game itself says to its panel.
      const view = JSON.stringify({ ...tvView.panel, stageNumber: tvView.stageNumber })
      if (!on) {
        void leaving?.then(one => one?.hurry())
        begin({ game, view, now: null, show: null, isWarm: false })
      } else if (on.isWarm) {
        on.isWarm = false
        on.now?.play()
      }
      on.view = view
      on.now?.view(view)
    },
    // Once, when the games open. Without a game on the shelf that has a painter there's nothing to do.
    warm() {
      const [game] = painters.keys()
      if (game && !on && !closed) begin({ game, view: WARM_VIEW, now: null, show: null, isWarm: true })
    },
    watching: () => inGame()?.now?.watching() ?? false,
    picture: (event, json) => inGame()?.now?.picture(event, json),
    camera: offer => inGame()?.now?.camera(offer) ?? null,
    // --- The TV's part ---
    // { n, sdp } of a video that waits for the TV's answer, or {} while there's none.
    offer: () => inGame()?.now?.offer() ?? {},
    answer: (body, tv) => inGame()?.now?.answer(body, tv) ?? false,
    // What the TV says of the video on its screen. The rules of the game hear it too: live/world.mjs. False when it says anything
    // else, or speaks of a round that isn't on.
    said(body) {
      const said = inGame() && tvSaid(body)
      if (!said) return false
      if (said.run) {
        report(`gamesShow:${on.game}:tv:run:${said.run.map((n, i) => `${TV_NUMBERS[i]}=${n}`).join(':')}`)
        return true
      }
      if (said.lost) {
        // Nothing new on the screen for LOST_MS, or only ever the same. If it's neither, its line had ended.
        const [picture, moment] = said.lost, rule = picture >= LOST_MS ? 'picture' : moment >= LOST_MS ? 'moment' : 'line'
        report(`gamesShow:${on.game}:tv:lost:rule=${rule}:${said.lost.map((n, i) => `${TV_LOST[i]}=${n}`).join(':')}`)
        return true
      }
      if (said.stood) {
        report(`gamesShow:${on.game}:tv:stood:${said.stood.map((n, i) => `${TV_STOOD[i]}=${n}`).join(':')}`)
        return true
      }
      if (said.start) {
        report(`gamesShow:${on.game}:tv:start:${said.start.map((n, i) => `${TV_START[i]}=${n}`).join(':')}:afterPainter=${on.now?.readyMs() ?? 'none'}`)
        return true
      }
      const isHeard = onTv(said) !== false
      if (said.word) report(`gamesShow:${on.game}:tv:${said.word}${delays.length ? `:delay=${delays.sort((a, b) => a - b)[delays.length >> 1]}:most=${delays.at(-1)}` : ''}`)
      if (said.word) delays = []
      else if (isHeard && said.delay !== undefined && delays.length < 600) delays.push(said.delay)
      return isHeard || said.word === 'shown' // That one is for the log alone, also before anybody runs.
    },
    onTv(run) { onTv = run },
    onWatcher(run) { onWatcher = run },
    close() {
      closed = true
      if (on) end()
      return last
    },
  }
}
