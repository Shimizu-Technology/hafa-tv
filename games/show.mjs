// Draws a running game for the TV's video. A game with a painter ("stage" in its game.json) is opened here too, in a Chrome
// of this Mac that nobody sees: a page (stage/show.js) gets the same views, frames and cues as the TV, in the same order, and
// draws them with the painter. It decides nothing, and the game never waits for it.
//
//   const show = createShow({ modules, height, report })   give it to createRoomHub({ show })
//   show.offer(), show.answer(body, tv), show.said(body)   the TV's part, which screen.mjs asks for the signed TV alone
//   await show.close()                                      and nothing of it is left
//
// It starts when somebody opens the game, so that the painter is ready long before the run, and ends with the game. Whatever
// goes wrong, it says so in the log and stays away until the game is opened again. The page is only on 127.0.0.1, under a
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
  ['show-video.js', own('./stage/show-video.js')], ['show.js', own('./stage/show.js')]]
// What the TV's page loads besides, on a server that draws games.
export const SHOW_TV_FILES = new Map([['wire', 'common'], ['catch-up', 'catch-up'], ['media', 'media'], ['show-tv', 'show-tv']]
  .map(([name, file]) => [`/screen/stage-${name}.js`, own(`./stage/${file}.js`)]))
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
export const SHOW_HEIGHTS = [1080, 720]
const MOST_WAITING_BYTES = 256 * 1024
const KILL_MS = 1_000 // It's asked to leave first.
const NUMBERS = ['pictures', 'fps10', 'gap', 'gapMost', 'late', 'draw', 'draw95', 'drawMost', 'feed', 'feed95', 'feedMost', 'cues', 'cue', 'cueMost', 'behind', 'encode', 'encode95', 'encodeMost', 'filled', 'left']

const isCount = n => Number.isInteger(n) && n >= 0 && n <= 1_000_000

// What the page may say, as a line for the log: that its first picture is there, or how a run went.
export function showLine(said) {
  if (isCount(said?.ready)) return `ready:painter=${said.ready}`
  if (Array.isArray(said?.run) && said.run.length === NUMBERS.length && said.run.every(isCount)) {
    return `run:${said.run.map((n, i) => `${NUMBERS[i]}=${n}`).join(':')}`
  }
  return null
}

// What the TV may say: the delay of its video, that it stands still or goes on, one of these words, or how a run went there.
// That's: the moment of the run from which on people saw the video, in steps. Pictures, and how many a second. ms from one to the next. How old
// they were. How often it ran dry, pictures that were dropped, jumps, catching up. And ms between two turns of the page itself.
const WORDS = ['shown', 'none', 'still', 'gone']
export const TV_NUMBERS = ['from', 'pictures', 'fps10', 'gap', 'gap95', 'gapMost', 'delay', 'delay95', 'delayMost', 'dry', 'drops', 'jumps', 'faster', 'turn', 'turn95', 'turnMost']
const isRun = value => Array.isArray(value) && value.length === TV_NUMBERS.length && value.every(isCount)
export function tvSaid(said) {
  const { round, ...one } = said ?? {}
  const [[key, value] = [], more] = Object.entries(one)
  if (!Number.isSafeInteger(round) || more) return null
  const isFine = key === 'delay' ? Number.isInteger(value) && value >= 0 && value <= 400
    : key === 'still' ? typeof value === 'boolean' : key === 'run' ? isRun(value) : key === 'word' && WORDS.includes(value)
  return isFine ? { round, [key]: value } : null
}

function startShow({ game, painter, files, height, local, report, launch, onWatcher, options }) {
  const key = '/' + randomBytes(24).toString('hex') + '/'
  const began = performance.now()
  const assets = new Map([...OWN_FILES, ...[...files].map(([file, asset]) => ['game/' + file, asset])])
  const scripts = ['live.js', 'mp4.js', 'media.js', ...[...files.keys()].filter(file => !file.startsWith('look/')).map(file => 'game/' + file), 'show-video.js', 'show.js']
  const page = '<!doctype html><meta charset="utf-8"><title>Games stage</title>' +
    `<body data-painter="game/${painter}" data-height="${height}">${scripts.map(file => `<script src="${file}" defer></script>`).join('')}`
  const say = line => report(`gamesShow:${game}:${line}`)
  let origin = null
  let browser = null
  let feed = null
  let view = null
  let stopping = null
  let offer = null // The newest one of the page, until the TV has answered it.
  let answer = null // Said again to a page whose line was away.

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
      const line = showLine(said)
      if (line) say(isCount(said.ready) ? `${line}:ms=${Math.round(performance.now() - began)}` : line)
      return reply(line ? 204 : 400)
    }
    if (req.method === 'POST' && route === 'offer' && req.headers.origin === origin.origin) {
      const body = await readJsonBody(req, { maxBytes: STAGE_SIGNAL_BYTES, timeoutMs: 1_500 }).catch(() => null)
      const sdp = Number.isSafeInteger(body?.n) ? stageSdp(body, local, 'mse') : null
      if (stopping || !sdp) return reply(404)
      offer = { n: body.n, sdp }
      answer = null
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
    return stopping ??= (async () => {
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
  }

  say('start')
  const started = start().catch(failed)

  return {
    stop,
    watching: () => feed !== null,
    picture: write,
    offer: () => (stopping ? null : offer),
    answer(body, tv) {
      const sdp = !stopping && offer && body?.n === offer.n ? stageSdp(body, tv, 'mse') : null
      if (!sdp) return false
      answer = JSON.stringify({ n: offer.n, sdp })
      offer = null
      write('answer', answer)
      return true
    },
    view(next) {
      if (next === view) return
      view = next
      write('view', view)
    },
  }
}

export function createShow({ modules, height = SHOW_HEIGHTS[0], local = '127.0.0.1', report = () => {}, launch = launchStageChrome, sweep = sweepStageProfiles, ...options }) {
  const painters = new Map(modules.filter(({ files }) => files.stage).map(({ manifest, files }) => [manifest.id, { painter: manifest.stage.painter, files: files.stage }]))
  let on = null // { game, show }: also when its show has failed.
  // One at a time: the next one waits until this is over. And the first, until nothing is left of a server that was killed.
  let last = sweep().then(swept => { if (swept) report(`gamesShow:left-over=${swept}`) }, () => {})
  let closed = false
  let onWatcher = () => {}
  let onTv = () => {}
  let delays = [] // Since the last word.

  function end() {
    const { show } = on
    on = null
    last = Promise.all([last, show.then(one => one?.stop())])
  }

  return {
    // Everything that happened in the room, with the view the TV has of it.
    published(state, tvView) {
      const game = state?.status === 'playing' && painters.has(state.game.kind) ? state.game.kind : null
      if (on && on.game !== game) end()
      if (!game || closed) return
      // No names, no code: only what the game itself says to its panel.
      const view = JSON.stringify({ ...tvView.panel, stageNumber: tvView.stageNumber })
      if (!on) {
        const mine = on = { game, view, now: null, show: null }
        mine.show = last.then(() => {
          if (on !== mine) return null // Closed again before it could begin.
          mine.now = startShow({ game, ...painters.get(game), height, local, report, launch, onWatcher: () => onWatcher(), options })
          mine.now.view(mine.view)
          return mine.now
        })
      }
      on.view = view
      on.now?.view(view)
    },
    watching: () => on?.now?.watching() ?? false,
    picture: (event, json) => on?.now?.picture(event, json),
    // --- The TV's part ---
    // { n, sdp } of a video that waits for the TV's answer, or {} while there's none.
    offer: () => on?.now?.offer() ?? {},
    answer: (body, tv) => on?.now?.answer(body, tv) ?? false,
    // What the TV says of the video on its screen. The rules of the game hear it too: live/world.mjs. False when it says anything
    // else, or speaks of a round that isn't on.
    said(body) {
      const said = on && tvSaid(body)
      if (!said) return false
      if (said.run) {
        report(`gamesShow:${on.game}:tv:run:${said.run.map((n, i) => `${TV_NUMBERS[i]}=${n}`).join(':')}`)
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
