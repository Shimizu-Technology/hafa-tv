// A made-up game server for the tests, speaking version 2 of the private socket.
// A game in it moves on by itself, as a real one does while someone reads a question.

import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { join } from 'node:path'
import { farAnswer } from '../games/control-link.mjs'

const choices = pairs => pairs.map(([value, label]) => ({ value, label }))
const time = ['time', 'Time', choices([['normal', 'Normal'], ['relaxed', 'More time']])]
const rounds = ['rounds', 'Rounds', choices([['short', 'Short'], ['normal', 'Normal'], ['long', 'Long']])]

// id, title, group, fewest and most players, options as [key, label, values]
const CATALOG = [
  ['coconut', 'Coconut Catch', 'little', 1, 8, [['speed', 'Speed', choices([['slow', 'Slow'], ['normal', 'Normal']])], ['length', 'Length', choices([['short', 'Short'], ['normal', 'Normal'], ['long', 'Long']])]]],
  ['match', 'Picture Match-Up', 'little', 1, 8, [['pack', 'Cards', choices([['kids', 'Pictures']])], ['length', 'Questions', choices([['short', '5'], ['normal', '8'], ['long', '12']])], time]],
  ['splash', 'Color Splash', 'little', 1, 8, [['length', 'Length', choices([['short', 'Short'], ['normal', 'Normal']])]]],
  ['canoe', 'Canoe Race', 'everyone', 1, 8, [['length', 'Race', choices([['short', 'Short'], ['normal', 'Normal'], ['long', 'Long']])]]],
  ['sumo', 'Crab Sumo', 'everyone', 2, 8, [rounds]],
  ['draw', 'Draw and Guess', 'everyone', 2, 8, [['length', 'Turns', choices([['once', 'One each'], ['twice', 'Two each']])], time]],
  ['charades', 'Charades', 'everyone', 2, 8, [rounds, time]],
  ['photo', 'Photo Reveal', 'everyone', 1, 8, [rounds]],
  ['fake', 'Fake Answer', 'grown', 3, 8, [rounds, time]],
  ['imposter', 'Imposter', 'grown', 3, 8, [rounds]],
  ['likely', "Who's Most Likely To", 'grown', 3, 8, [rounds]],
  ['year', 'Guess the Year', 'grown', 1, 8, [rounds, time]]
]

const refuse = error => ({ status: 409, body: { error } })

export const player = (n, over = {}) => ({
  id: 'p' + n, avatar: 'avatar-' + String(n).padStart(2, '0'), name: 'Guest ' + n, score: 0, place: null,
  isHost: n === 1, connected: true, away: false, ...over
})

// `about` on a game of `list` is what the control server adds to it for the page: `uses`, `plays`, `alone` and `picture`.
export function fakeGames({ now = () => 0, moveMs = 4_000, chosen = 'match', packs, catalog = CATALOG } = {}) {
  const list = catalog.map(([id, title, group, min, max, options]) => ({
    id, title, group, min, max, missing: null,
    options: options.map(([key, label, values]) => ({
      key, label, values: key === 'pack' && packs ? choices(packs) : values
    }))
  }))
  const game = id => list.find(item => item.id === id)
  const picked = new Map()
  let rooms = 0
  let movedAt = now()

  const fake = {
    v: 2,
    chosen,
    room: null,
    now: null, // { camera, asleep, paused, rest } with a game server that can change games and pause one
    goesOnAs: null, // `paused` after "Go on": 'away' when somebody's phone went dark meanwhile
    inFront: [], // the games in front of the camera
    list,
    game,
    openRoom(players = [], over = {}) {
      rooms += 1
      fake.room = { id: 'room-' + rooms, status: 'lobby', game: null, stage: 1, players, turnPlayerId: null, ...over }
      movedAt = now()
      return fake.room
    },
    closeRoom() { fake.room = null },
    // Every few seconds a playing game shows its next picture, and a drawing game moves to the next drawer.
    settle() {
      if (fake.room?.status !== 'playing') { movedAt = now(); return }
      while (now() - movedAt >= moveMs) {
        movedAt += moveMs
        nextTurn()
      }
    },
    state() {
      fake.settle()
      const { room } = fake
      const present = room ? room.players.filter(item => item.connected).length : 0
      return structuredClone({
        v: fake.v,
        room: room && {
          id: room.id, status: room.status, game: room.game, stage: room.stage, needed: game(fake.chosen).min,
          canSkip: room.status === 'playing' && room.canSkip !== false,
          turnPlayerId: room.turnPlayerId, players: room.players
        },
        chosen: fake.chosen,
        options: game(fake.chosen).options.filter(option => option.values.length > 1).map(option => ({ ...option, value: valueOf(fake.chosen, option) })),
        games: list.map(({ id, title, group, min, max, missing, short, about }) => {
          const why = missing ?? (present < min ? 'players' : null)
          return { id, title, group, min, max, ok: !why, why, ...(short ? { short } : {}), ...about }
        })
      })
    },
    handle(command, body) {
      fake.settle()
      const refusal = run[command](body, fake.room)
      return refusal ? refuse(refusal) : { status: 200, body: fake.state() }
    }
  }

  const valueOf = (id, option) => picked.get(id + ' ' + option.key) ??
    (option.values.find(choice => choice.value === 'normal') ?? option.values[0]).value

  function nextTurn() {
    const { room } = fake
    room.stage += 1
    if (room.turnPlayerId === null) return
    const at = room.players.findIndex(item => item.id === room.turnPlayerId)
    room.turnPlayerId = room.players[(at + 1) % room.players.length]?.id ?? null
  }

  // Another room's id says the same as an old stage, as the real server does.
  const wrongRoom = (body, room) => !room ? 'no-room' : body.room !== room.id ? 'stage-changed' : null
  const run = {
    choose(body) {
      if (!game(body.game)) return 'unknown-setting'
      fake.chosen = body.game
    },
    set(body) {
      // Every game keeps its own settings, so this one stays with its game whatever is chosen by now.
      const option = game(body.game)?.options.find(item => item.key === body.key)
      if (!option?.values.some(choice => choice.value === body.value)) return 'unknown-setting'
      picked.set(body.game + ' ' + body.key, body.value)
    },
    start(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (body.stage !== room.stage) return 'stage-changed'
      if (body.game !== fake.chosen) return 'game-changed'
      if (room.status === 'playing') return 'not-now'
      if (room.players.filter(item => item.connected).length < game(body.game).min) return 'needs-players'
      if (game(body.game).missing) return 'needs-' + game(body.game).missing
      Object.assign(room, { status: 'playing', game: body.game, stage: room.stage + 1 })
      room.turnPlayerId = body.game === 'draw' ? room.players[0].id : null
      movedAt = now()
    },
    play(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      const inFront = fake.now?.camera && fake.inFront?.includes(body.game)
      fake.chosen = body.game
      if (room.status === 'playing') Object.assign(room, { status: 'lobby', game: null, stage: room.stage + 1, turnPlayerId: null })
      else if (inFront || room.players.filter(item => item.connected).length >= game(body.game).min) Object.assign(room, { status: 'playing', game: body.game, stage: room.stage + 1, turnPlayerId: null })
      if (fake.now) Object.assign(fake.now, { paused: null, rest: false })
      movedAt = now()
    },
    stop(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (room.status !== 'playing' || room.game !== body.game) return 'not-now'
      Object.assign(room, { status: 'lobby', game: null, stage: room.stage + 1, turnPlayerId: null })
      Object.assign(fake.now, { paused: null, rest: false })
    },
    pause(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (room.status !== 'playing' || room.game !== body.game) return 'not-now'
      fake.now.paused = 'asked'
    },
    'go-on'(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (room.status !== 'playing' || room.game !== body.game || fake.now.paused === 'away') return 'not-now'
      fake.now.paused = fake.goesOnAs
    },
    skip(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (body.stage !== room.stage) return 'stage-changed'
      if (room.status !== 'playing') return 'not-now'
      nextTurn()
    },
    remove(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      if (!room.players.some(item => item.id === body.playerId)) return 'unknown-player'
      room.players = room.players.filter(item => item.id !== body.playerId)
      if (room.turnPlayerId === body.playerId) room.turnPlayerId = null
      room.stage += 1
    },
    end(body, room) {
      const wrong = wrongRoom(body, room)
      if (wrong) return wrong
      fake.closeRoom()
    }
  }
  return fake
}

// The fullest answer the design allows: every game, the longest titles, the most settings, eight players
// with twelve four-byte letters each.
export function largestState() {
  const long = (letters, n) => (n + ' ' + 'W'.repeat(letters)).slice(0, letters)
  const four = '𞤀'
  const state = fakeGames().state()
  state.games = state.games.map((item, n) => ({ ...item, id: ('g' + n).padEnd(20, 'x'), title: long(24, n), ok: false, why: 'players' }))
  state.chosen = state.games[0].id
  state.options = ['pack', 'length', 'time'].map((key, n) => {
    const values = Array.from({ length: n ? 4 : 12 }, (_, i) => ({ value: ('v' + i).padEnd(20, 'x'), label: long(20, i) }))
    return { key, label: long(20, n), value: values[0].value, values }
  })
  state.room = {
    id: 'r'.repeat(32), status: 'playing', game: state.chosen, stage: 999_999, needed: 8, canSkip: true, turnPlayerId: 'p8',
    players: Array.from({ length: 8 }, (_, n) => player(n + 1, { name: four.repeat(12), score: 999_999, place: n + 1 }))
  }
  return state
}

export const sendJson = (res, status, value) => {
  const body = typeof value === 'string' ? value : JSON.stringify(value)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Connection: 'close' })
  res.end(body)
}

// A stand-in for the evening with people far away, as `far` of games/server.mjs is. A test changes `at` to try a state.
//   far.knock({ name }), far.gone(id), far.opens(), far.line(up), far.ends(why)
export function fakeFar({ now = () => Date.now(), opensAtOnce = true } = {}) {
  let people = 0
  const nothing = { phase: 'closed', endsAt: null, names: false, link: null, noLinkAt: null, knocks: [], guests: [] }
  const at = { ...nothing, linkNo: 0, ended: null }
  const no = code => ({ ok: false, code })
  const makeLink = () => Object.assign(at, { link: 'https://play.example.test/#' + randomBytes(16).toString('hex'), linkNo: at.linkNo + 1, noLinkAt: null })
  const take = (list, id) => {
    const index = at[list].findIndex(one => one.id === id)
    return index < 0 ? null : at[list].splice(index, 1)[0]
  }
  const far = {
    at,
    knock(over = {}) {
      const id = 'g' + ++people
      at.knocks.push({ id, name: 'Guest ' + people, place: 'Seattle', zone: 'America/Los_Angeles', playerId: null, line: true, ...over })
      return id
    },
    gone: id => Boolean(take('knocks', id) ?? take('guests', id)),
    opens() {
      Object.assign(at, { phase: 'open', endsAt: now() + 3 * 3_600_000 })
      makeLink()
    },
    line(up, since = now()) { Object.assign(at, up ? { link: at.kept, noLinkAt: null } : { kept: at.link ?? at.kept, link: null, noLinkAt: since }) },
    ends(ended) { Object.assign(at, nothing, { knocks: [], guests: [], ended }) },
    state: () => structuredClone({
      phase: at.phase, msLeft: at.endsAt === null ? null : Math.max(0, at.endsAt - now()), names: at.names, link: at.link, linkNo: at.linkNo,
      noLinkMs: at.noLinkAt === null ? null : Math.max(0, now() - at.noLinkAt), ended: at.ended, knocks: at.knocks, doorIsFull: at.knocks.length >= 3, guests: at.guests
    }),
    open({ names }) {
      if (at.phase !== 'closed') return no('already')
      Object.assign(at, { names, phase: 'opening', ended: null })
      if (opensAtOnce) far.opens()
      return { ok: true }
    },
    close() {
      if (at.phase !== 'closed') far.ends('owner')
      return { ok: true }
    },
    letIn(id) {
      if (at.phase !== 'open' || !at.knocks.some(one => one.id === id)) return no('unknown')
      if (at.guests.length >= 4) return no('full')
      at.guests.push({ ...take('knocks', id), playerId: 'p' + (4 + at.guests.length) })
      return { ok: true }
    },
    remove(id) {
      const out = take('guests', id)
      if (!out && !take('knocks', id)) return no('unknown')
      return out ? far.newLink() : { ok: true }
    },
    newLink() {
      if (at.phase !== 'open') return no('not-now')
      at.knocks = []
      makeLink()
      return { ok: true }
    },
    showNames(show) {
      if (at.phase !== 'open') return no('not-now')
      at.names = show
      return { ok: true }
    }
  }
  return far
}

// The made-up game server on a Unix socket. A handler may answer in its place, and returns true when it did.
// With `passes` (a list its passes land in) it lets phones in without the letters, and `games.seats` says who sits
// where. Without, it's one from before the passes, which doesn't know that question. `far` is fakeFar(), or null for a
// house that isn't set up for it. Without, it's a game server that doesn't know that question either. The same with
// `remote: true`, which can change games at any time and pause one, and `shelf`, what it says about each game, and `pictures`, which it has by the game's id.
export async function createFakeGameServer(gamesDir, { passes, far, shelf, remote = false, pictures = {}, ...options } = {}) {
  const sockPath = join(gamesDir, 'control.sock')
  const games = fakeGames(options)
  if (remote) games.now = { camera: false, asleep: false, paused: null, rest: false }
  const calls = []
  let handler = null
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const text = Buffer.concat(chunks).toString()
    const entry = { method: req.method, path: req.url, body: text ? JSON.parse(text) : null }
    if (!passes && ['/seats', '/pass'].includes(req.url)) return sendJson(res, 400, { error: 'bad-request' })
    if (far === undefined && req.url.startsWith('/far')) return sendJson(res, 400, { error: 'bad-request' })
    if (!shelf && (req.url === '/shelf' || req.url.startsWith('/picture/'))) return sendJson(res, 400, { error: 'bad-request' })
    if (!remote && ['/now', '/play', '/stop', '/pause', '/go-on'].includes(req.url)) return sendJson(res, 400, { error: 'bad-request' })
    calls.push(entry)
    if (await handler?.(entry, res)) return
    if (req.method === 'GET' && req.url === '/state') return sendJson(res, 200, games.state())
    if (req.url === '/seats') return sendJson(res, 200, { room: games.room?.id ?? null, seats: games.seats ?? {} })
    if (req.url === '/now') return sendJson(res, 200, { room: games.room?.id ?? null, ...games.now })
    if (req.url === '/shelf') return sendJson(res, 200, { games: shelf })
    if (req.url.startsWith('/picture/')) return sendJson(res, 200, { svg: pictures[req.url.slice('/picture/'.length)] })
    if (req.url === '/pass') {
      const { room, holder, home, runs } = entry.body
      if (room !== games.room?.id) return sendJson(res, 409, { error: games.room ? 'stage-changed' : 'no-room' })
      passes.push({ pass: randomBytes(24).toString('base64url'), holder, home, runs })
      return sendJson(res, 200, { pass: passes.at(-1).pass })
    }
    if (/^\/far(\/|$)/.test(req.url)) {
      const { status, body } = farAnswer(far, req.url, entry.body)
      return sendJson(res, status, body)
    }
    const { status, body } = games.handle(req.url.slice(1), entry.body)
    sendJson(res, status, body)
  })
  server.listen(sockPath)
  await once(server, 'listening')
  chmodSync(sockPath, 0o660)
  return {
    sockPath, games, calls,
    setHandler(next) { handler = next },
    close() {
      server.closeAllConnections()
      return new Promise(resolve => server.close(resolve))
    }
  }
}
