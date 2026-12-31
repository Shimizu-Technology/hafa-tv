// A made-up house on this computer alone: the real control server and the real game server, with a stand-in for the
// TV service between them that keeps to the rules of PhoneActions.swift. A test gives it a TV by opening the page it
// is told to: `showTv(url)`.
//
//   const house = await startHouse({ people: [person('Someone')], showTv })
//   house.control.origin, house.gamesUrl, house.games.hub    the two servers
//   house.tv.state                                    what the TV service says is on. Change it to try other TVs
//   house.tv.asks, house.tv.refusals                  what phones asked it, as its log would have it
//   house.folders                                     what's published, and where the TV writes what it shows
//   await house.restartGames()                        the game server, closed and started again at the same address
//   await house.close()

import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { startGames } from '../games/server.mjs'
import { createGamesClient } from './games.mjs'
import { configuration, makeFolders, oldLibrary } from './photo-library.fixture.mjs'
import { startControl } from './server.mjs'

const LOOPBACK = '127.0.0.1'
const PHONE_ASKS_APART_MS = 1_000
const TICKET_MS = 15_000
const POLL_MS = 750 // how often the TV service looks at the TV

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function until(check, timeoutMs, stopped) {
  for (const end = Date.now() + timeoutMs; Date.now() < end && !stopped(); await pause(20)) {
    const value = check()
    if (value) return value
  }
  return null
}

// Lines of JSON over a private socket, the way both of the TV service's sockets speak.
async function listen(path, onLine) {
  const open = new Set()
  const server = createServer(socket => {
    open.add(socket)
    let text = ''
    socket.on('error', () => socket.destroy())
    socket.on('close', () => open.delete(socket))
    socket.on('data', chunk => {
      text += chunk
      const lines = text.split('\n')
      text = lines.pop()
      for (const line of lines) onLine(JSON.parse(line), socket)
    })
  })
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o660)
  return {
    open,
    close: () => new Promise(resolve => {
      for (const socket of open) socket.destroy()
      server.close(resolve)
    })
  }
}

async function startTvService({ statusDir, gamesDir, showTv, confirmMs = 10_000, sendMs = 400, homeMs = 1_500, lostMs = 15_000 }) {
  const asks = []
  const refusals = []
  const messages = []
  const tickets = new Map()
  const state = {
    reading: { on: 'hafaTV', app: null, age: 100 }, live: true, busy: false,
    actions: ['return', 'game', 'YouTube'], pause: null, last: null, game: 'ready'
  }
  let attempt = null
  let lastAsk = -Infinity
  let closed = false
  let links = null
  const stopped = () => closed

  const tell = message => {
    for (const socket of links.open) socket.write(JSON.stringify(message) + '\n')
  }
  const show = (on, live = false) => Object.assign(state, { reading: { on, app: null, age: 100 }, live })

  function outcomeOf(id, what, outcome) {
    state.busy = false
    state.last = { id, what, outcome, pauseEnded: false, age: 0 }
  }

  // Return is done once Vizio's Home has taken it, and the TV goes on reporting the page that was there until Hafa TV
  // has loaded.
  async function goHome() {
    attempt = null
    state.game = 'ready'
    state.live = false
    void showTv(null)
    setTimeout(() => { if (!closed && !attempt) show('hafaTV', true) }, homeMs).unref()
    await pause(Math.min(100, homeMs))
  }

  // The remote's Games button does the same without a phone.
  async function openGames() {
    const mine = attempt = randomBytes(16).toString('hex')
    const heard = type => () => messages.some(message => message.type === type && message.attempt === mine)
    tell({ type: 'open', attempt: mine, tv: LOOPBACK })
    if (!await until(heard('armed'), 2_000, stopped)) return 'notSent'
    await pause(sendMs)
    show('game')
    void showTv(service.screenUrl)
    if (!await until(heard('shown'), confirmMs, stopped)) {
      // Nobody belongs to that page any more. After a while the service puts Hafa TV back over it (PageRecovery.swift).
      tell({ type: 'gone', attempt: mine })
      setTimeout(() => { if (!closed && attempt === mine) void goHome() }, lostMs).unref()
      return 'unconfirmed'
    }
    await pause(POLL_MS)
    if (attempt !== mine) return 'changed'
    state.game = 'on'
    tell({ type: 'matched', attempt: mine })
    return 'opened'
  }

  function refusalOf({ what }) {
    const { on } = state.reading
    if (!state.actions.includes(what)) return 'notListed'
    if (['needsPairing', 'unreachable'].includes(on)) return on
    if (what === 'game' && state.game === 'on') return 'alreadyOpen'
    if (what === 'game' && state.game === 'down') return 'gamesDown'
    if (state.busy) return 'busy'
    if (Date.now() - lastAsk < PHONE_ASKS_APART_MS) return 'tooSoon'
    if (['off', 'otherInput'].includes(on)) return on
    if (what === 'game' && !state.live) return 'notLive'
    return null
  }

  const answers = {
    state: () => ({ state }),
    ask(command) {
      asks.push(command.what)
      const refused = refusalOf(command)
      if (refused) {
        refusals.push(refused)
        return { refused }
      }
      lastAsk = Date.now()
      const { on, app } = state.reading
      const ticket = { id: randomBytes(16).toString('hex'), what: command.what, question: !state.live, on, app, left: TICKET_MS }
      tickets.set(ticket.id, ticket)
      return { ticket }
    },
    go({ ticket: id }) {
      if (state.last?.id === id) return { result: state.last }
      const ticket = tickets.get(id)
      if (!ticket || state.busy) return { result: { id, what: null, outcome: 'busy', pauseEnded: false, age: 0 } }
      tickets.clear()
      state.busy = true
      state.last = { id, what: ticket.what, outcome: 'working', pauseEnded: false, age: 0 }
      const work = ticket.what === 'game' ? openGames() : goHome().then(() => 'throughHome')
      void work.then(outcome => outcomeOf(id, ticket.what, outcome))
      return { result: state.last }
    }
  }

  const phones = await listen(join(statusDir, 'tv.sock'), (command, socket) => socket.end(JSON.stringify(answers[command.command](command)) + '\n'))
  links = await listen(join(gamesDir, 'games.sock'), message => {
    messages.push(message)
    if (message.type === 'finish' && message.attempt === attempt) void goHome()
  })

  const service = {
    screenUrl: null, state, asks, refusals, show, openGames,
    async close() {
      closed = true
      await Promise.all([phones.close(), links.close()])
    }
  }
  return service
}

function makeFolder(path) {
  mkdirSync(path)
  chmodSync(path, 0o750)
  return path
}

export async function startHouse({ people, photos = 0, showTv = async () => {}, tvTimes = {}, controlOptions = {}, gamesOptions = {}, gamesConfig = {} }) {
  const folders = makeFolders()
  const config = configuration(folders)
  const [linkDir, controlDir] = ['games-link', 'games-control'].map(name => makeFolder(join(folders.root, name)))
  oldLibrary(folders, { count: photos, albums: 0, people, stateOf: () => 'shown' })
  let tv, games, control

  async function close() {
    await control?.close()
    await games?.close()
    await tv?.close()
    rmSync(folders.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }

  try {
    tv = await startTvService({ statusDir: folders.statusDir, gamesDir: linkDir, showTv, ...tvTimes })
    const { name, interface: loopback, tlsDirectory, tlsUid, tlsGid } = config
    // The game server's own address in the pages has whatever port was free, so the client is told it here.
    let gamesUrl = null
    control = await startControl({
      ...config, gamesHost: name, gamesMessenger: 'https://play.example.test', gamesDir: controlDir, gamesUid: process.geteuid(), gamesGid: config.sharedGid
    }, {
      createGames: (...all) => {
        const client = createGamesClient(...all)
        const here = async (answer, path) => {
          const said = await answer
          return said.url ? { ...said, url: gamesUrl + path + new URL(said.url).hash } : said
        }
        return {
          ...client,
          readState: async (...asked) => ({ ...await client.readState(...asked), guestUrl: gamesUrl }),
          readCamera: (...asked) => here(client.readCamera(...asked), 'camera'),
          cameraCode: (...asked) => here(client.cameraCode(...asked), 'camera'),
          removeCamera: (...asked) => here(client.removeCamera(...asked), 'camera')
        }
      },
      ...controlOptions
    })
    const startIt = ports => startGames({
      screen: 'tv', name, interface: loopback, tlsDirectory, tlsUid, tlsGid, socketPath: join(linkDir, 'games.sock'), controlDir,
      guestPort: 0, screenPort: 0, ...gamesConfig, ...ports
    }, { allowedPeer: peer => peer === LOOPBACK, socketReconnectMs: 25, watchIntervalMs: 0, ...gamesOptions })
    const restartGames = async () => {
      const [guestPort, screenPort] = [games.origin, games.screenOrigin].map(origin => Number(new URL(origin).port))
      await games.close()
      games = await startIt({ guestPort, screenPort })
      return games
    }
    games = await startIt()
    gamesUrl = games.origin + '/'
    tv.screenUrl = games.screenOrigin + '/'
    if (!await until(() => games.tvLink.isConnected(), 10_000, () => false)) throw new Error('The game server never found the TV service')
    return { control, get games() { return games }, gamesUrl, tv, folders, restartGames, close }
  } catch (error) {
    await close()
    throw error
  }
}
