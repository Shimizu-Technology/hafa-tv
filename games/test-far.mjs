// For the tests in games/far: a whole house without a network or a browser. The real room and hub, a TV and phones at
// home on made-up streams, guests from far away on the lines they'd get, and a clock that jumps.
//
//   const house = await openHouse({ home: 3, far: 1 })     nobody's far away with `evening: false`
//   house.play('fake', { seed: 1, onStep })                a whole game, everybody plays as in games/try
//   house.lines                                            everything that left for the program at the socket, as text
//   house.guests[0].me, .screen, .got                      what a guest's page has now, and all it ever got
//   openHouse({ pace, onLine })                            games/try/far.mjs: real guests, and `await pace(time)` after every step

import { EventEmitter } from 'node:events'
import { createEvening } from './far/evening.mjs'
import { isFar } from './far/seat.mjs'
import { loadContent } from './content.mjs'
import { MODULES_DIR, loadModules } from './modules.mjs'
import { createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'
import { mulberry32 } from './test-helpers.mjs'
import { CAST, anyAction, loadBot, makePerson } from './try/bots.mjs'
import { samplePhotos } from './try/photos.mjs'

const content = loadContent()
export const { modules: MODULES } = await loadModules([MODULES_DIR])
export const PHOTOS = (await samplePhotos([MODULES_DIR])).list
export const HOME_NAMES = ['Zuzanka', 'Quimby', 'Xochitl', 'Wolfgang', 'Vashti', 'Ulyana', 'Thaddeus']
export const FAR_NAMES = ['Isaura', 'Benedikt', 'Philippa', 'Gwendolyn']
export const ADDRESS = 'https://house.example.test:8756/'
const QR = Array(33).fill('01'.repeat(16) + '1')

function stream(onChunk) {
  const [req, res] = [new EventEmitter(), new EventEmitter()]
  Object.assign(res, { writableLength: 0, writableEnded: false, destroyed: false, writeHead() {}, write: onChunk })
  res.end = () => { res.writableEnded = true; res.emit('close') }
  res.destroy = () => { res.destroyed = true; res.emit('close') }
  return { req, res }
}

const bots = new Map()
async function botOf(id) {
  if (!bots.has(id)) bots.set(id, await loadBot(id))
  return bots.get(id)
}

export async function openHouse({
  home = 3, far = 1, seed = 1, evening: withEvening = true, open = withEvening, names = false, modules = MODULES, photos = [], howToMs = 15_000,
  onLine = () => {}, pace = null, today, homeZone, people: ofTheHouse = [],
} = {}) {
  let time = 10_000
  let connections = 0
  const random = mulberry32(seed * 7919)
  const people = mulberry32(seed * 104_729) // So that what a bot does never changes the game's own chances.
  const problems = []
  const newRoom = () => createRoom({
    now: time, random, packs: content.packs, avatars: content.avatars, modules, photos, howToMs, year: () => 2026, people: ofTheHouse,
  })
  const hub = createRoomHub({
    now: () => time, processorTime: () => 0, random, autoTimer: false,
    nextConnectionId: () => `c${++connections}`, report: event => problems.push(event),
  })

  const lines = []
  const guests = []
  const evening = !withEvening ? null : createEvening({
    hub, now: () => time, random: people, autoTimer: false, onProblem: error => { throw error }, newConnection: () => `far${++connections}`, today, homeZone,
    send(text) {
      if (!pace) lines.push(text)
      onLine(text)
      const { all, to, m = all } = JSON.parse(text)
      if (m) for (const guest of guests) if (all ? guest.isIn : guest.key === to) guest.hear(m)
    },
  })

  const tv = { bytes: '', scene: null, frame: null }
  const openTv = () => {
    const { req, res } = stream(chunk => {
      tv.bytes += chunk
      const [, event, json] = /^event: (.*)\ndata: (.*)\n/.exec(chunk)
      if (event === 'scene' || event === 'frame') Object.assign(tv, { frame: JSON.parse(json).f }, event === 'scene' ? { scene: JSON.parse(json).s } : {})
      return true
    })
    hub.openScreenStream(req, res)
  }

  const phones = []
  function addPhone() {
    const n = phones.length
    const phone = { token: `token-${n}`, connection: null, id: null, bytes: '', view: null, person: makePerson(CAST[n], people), at: 0, button: 0, n: 0 }
    const { code, avatars, players } = hub.getRoom().getState()
    phone.id = hub.join(phone.token, code, avatars.find(id => !players.some(seat => seat.avatar === id)), Boolean(phone.person.little)).reply.playerId
    phone.connect = () => {
      const { req, res } = stream(chunk => {
        phone.bytes += chunk
        return true
      })
      phone.stream = res
      phone.connection = hub.openPlayerStream(phone.token, req, res).connectionId
    }
    phone.connect()
    phone.say = command => hub.playerCommand(phone.token, phone.connection, command)
    phone.steer = thumb => hub.input(phone.token, phone.connection, thumb)
    phone.look = () => hub.getRoom().view({ role: 'player', tokenHash: phone.token }, time)
    phone.picture = () => tv
    phone.say({ type: 'set-name', name: HOME_NAMES[n] })
    phones.push(phone)
    return phone
  }

  function addGuest({ letIn = true, place = 'Mangotown', zone = 'Europe/Lisbon' } = {}) {
    const n = guests.length
    const guest = {
      key: String(n + 1).padStart(32, 'a'), isIn: false, me: null, screen: null, got: [], waits: null, isOut: false,
      person: makePerson('normal', people), at: 0, button: 0, n: 0, scene: null, frame: null,
      get id() { return evening.state().guests.find(({ name }) => name === FAR_NAMES[n])?.playerId ?? null },
      hear(m) {
        guest.got.push(m)
        if (m.in) guest.isIn = true
        if (m.out) Object.assign(guest, { isIn: false, isOut: true })
        if (m.wait) guest.waits = m.wait
        if (m.me) guest.me = m.me
        if (m.screen) guest.screen = m.screen
        if (m.scene ?? m.frame) guest.frame = (m.scene ?? m.frame).f
        if (m.scene) guest.scene = m.scene.s
      },
      tell: m => evening.receive({ from: guest.key, m }),
      line: there => evening.receive({ from: guest.key, line: there }),
      say(command) {
        const number = ++guest.n
        guest.tell({ do: { n: number, ...command } })
        const did = guest.got.findLast(({ did: one }) => one?.n === number)?.did
        return did ?? { ok: false, code: 'no-answer' }
      },
      steer: thumb => guest.tell({ thumb }),
      look: () => guest.me,
      picture: () => guest,
    }
    guests.push(guest)
    guest.tell({ knock: { name: FAR_NAMES[n], place, zone, avatar: null } })
    if (letIn) evening.letIn(evening.state().knocks.at(-1).id)
    return guest
  }

  const state = () => hub.getRoom()?.getState() ?? null
  function wait(ms) {
    for (let left = ms; left > 0;) {
      const step = Math.min(left, 2_000)
      left -= step
      time += step
      for (const phone of phones) if (!phone.stream.writableEnded && hub.getRoom()) hub.here(phone.token, phone.connection)
      hub.tick()
      evening?.look()
    }
  }

  function begin() {
    hub.setRoom(newRoom(), { address: ADDRESS, code: 'none', qr: QR })
  }
  begin()
  openTv()
  if (open) evening.open({ names })
  for (let i = 0; i < home; i++) addPhone()
  for (let i = 0; i < far && open; i++) addGuest()

  // Everybody does what their bot would, with nothing but what they were sent.
  async function play(id, { onStep = () => {}, start = true, most = 40_000 } = {}) {
    const bot = await botOf(id)
    const module = modules.find(({ manifest }) => manifest.id === id)
    const inner = () => state().game.state ?? state().game
    if (start) {
      hub.dispatch({ type: 'choose', game: id })
      const started = hub.dispatch({ type: 'operator-start', stage: state().stageNumber })
      if (!started.ok) throw new Error(started.code)
    }
    const all = () => [...phones, ...guests.filter(guest => guest.isIn && guest.id)].filter(one => state().players.some(({ id: who }) => who === one.id))
    onStep()

    function decide(one) {
      const view = one.look()
      if (!view || view.stage === 'how-to' || (Object.hasOwn(view, 'panel') && view.panel === null)) return
      const choice = bot.found
        ? bot.choose?.({ view: view.panel ?? view, state: inner(), id: one.id, me: one.person, seats: state().players })
        : anyAction(module.rules.actions, one.person)
      if (!choice) return
      const [action, fields] = choice
      const command = bot.commands?.[action]?.(fields) ?? { type: 'act', action, fields }
      const { ok, code } = one.say({ ...command, stage: view.stageNumber })
      if (!ok && bot.found && guests.includes(one)) throw new Error(`${id}: "${action}" was refused with "${code}"`)
    }

    function steer(one) {
      const { scene, frame } = one.picture()
      if (frame === null || !one.look()?.panel) return
      const thumb = bot.steer({ view: one.look().panel, state: inner(), scene, frame, id: one.id, me: one.person })
      const whole = value => Math.round(Math.max(-1, Math.min(1, value ?? 0)) * 100)
      one.button += Boolean(thumb?.down) === (one.button % 2 === 1) ? 0 : 1
      one.steer({ round: state().stageNumber, n: ++one.n, x: thumb ? whole(thumb.x) : null, y: thumb ? whole(thumb.y) : null, button: one.button, ...(thumb?.more ? { more: thumb.more } : {}) })
    }

    for (let step = 0; state()?.status === 'playing'; step++) {
      if (step > most) throw new Error(`${id} never ended`)
      if (hubIsLive()) {
        if (step % 2 === 0) all().forEach(steer)
        time += 1000 / 30
        if (step % 60 === 0) for (const phone of phones) hub.here(phone.token, phone.connection)
        hub.tick()
      } else {
        for (const one of all()) {
          if (state()?.status !== 'playing') break
          if (one.at > time) continue
          one.at = time + 700 + one.person.reactMs()
          decide(one)
        }
        if (state()?.status !== 'playing') break
        wait(Math.max(1, Math.min(pace ? 50 : 400, (hub.getRoom().nextDeadline() ?? Infinity) - time)))
      }
      onStep()
      if (pace) await pace(time)
    }
    onStep()
  }

  // A live round has no deadline of its own: only then the clock goes in small steps.
  const hubIsLive = () => {
    const { status, games, game } = state()
    const rules = status === 'playing' && game.stage === 'playing' ? games.get(game.kind) : null
    return Boolean(rules?.live) && rules.deadline(game) === null
  }

  return {
    hub, evening, guests, phones, lines, tv, problems, state, wait, play, addPhone, addGuest, begin, openTv,
    now: () => time,
    hostIsFar: () => isFar(state().players.find(({ id }) => id === state().hostId)),
  }
}
