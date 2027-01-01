// A table to try a game's rules on, for tests only: the real room, made-up players, a clock you move.
//
//   const t = await startTable({ folder: new URL('.', import.meta.url), players: 4, seed: 1, options: {}, little: [] })
//   t.act('p2', 'vote', { entry: 1 })   { ok, reply } or { ok: false, code }
//   t.tv(), t.phone('p2')               the game's own views     t.view(), t.view('p2')   the whole view
//   t.state(), t.players(), t.scores()
//   t.wait(ms), t.waitForDeadline(), t.skip()
//   t.again()                           the next game of the same evening, with the same people
//   t.photos(list)                      the family's list is now this one, for a game with photos. `photos` in startTable: from the start
//   t.join(), t.leave('p2'), t.lock('p2'), t.unlock('p2')
//   t.playRandomly(tap)                 people tap, lock, leave, join and skip until the game is over.
//                                       tap({ id, pick, chance }) returns [action, fields]
//
// Everything goes through module-game.mjs, so a rule that breaks the contract throws here.

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadModule } from './modules.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { createRoom } from './room.mjs'
import { mulberry32 } from './test-helpers.mjs'

const loaded = new Map()
async function load(folder) {
  const path = fileURLToPath(folder).replace(/\/$/, '')
  if (!loaded.has(path)) loaded.set(path, await loadModule(path, basename(path)))
  return loaded.get(path)
}

const PACK = { id: 'table', kind: 'kids', entries: Array.from({ length: 12 }, (_, i) => ({ key: `item-${i}` })) }

export async function startTable({ folder, players = 4, seed = 1, options = {}, little = [], photos = null }) {
  const module = await load(folder)
  // The test's options become the defaults of this copy.
  const manifest = { ...module.manifest, options: module.manifest.options.map(row => ({ ...row, value: options[row.key] ?? row.value })) }
  const random = mulberry32(seed * 104_729)
  let now = 1_000
  let joined = 0
  const room = createRoom({ now, random, packs: [PACK], modules: [{ ...module, manifest }] })
  const token = id => `token-${id}`
  const seats = () => room.getState().players
  const run = command => room.dispatch(command, now)
  const act = (id, action, fields = {}, stage = room.getState().stageNumber) => {
    const result = run({ type: 'act', tokenHash: token(id), stage, action, fields })
    return result.ok ? { ok: true, reply: result.reply.reply } : { ok: false, code: result.code }
  }
  function join() {
    const id = `p${++joined}`
    const avatar = DEFAULT_AVATARS.find(key => !seats().some(seat => seat.avatar === key))
    const result = run({ type: 'join', code: room.getState().code, tokenHash: token(id), avatar, little: little.includes(id) })
    if (!result.ok) throw new Error(result.code)
    return id
  }
  const wait = ms => { now += ms; run({ type: 'tick' }) }
  const waitForDeadline = () => wait(Math.max(0, room.nextDeadline() - now))
  const view = id => room.view(id ? { role: 'player', tokenHash: token(id) } : { role: 'tv' }, now)
  const skip = () => run({ type: 'operator-skip', stage: room.getState().stageNumber })
  const lock = id => run({ type: 'disconnect', tokenHash: token(id) })
  const unlock = id => run({ type: 'connect', tokenHash: token(id) })
  const leave = id => run({ type: 'leave', tokenHash: token(id) })

  function again() {
    const { hostId, stageNumber } = room.getState()
    const started = run({ type: 'start-game', tokenHash: token(hostId), game: manifest.id, stage: stageNumber })
    if (!started.ok) throw new Error(`Could not start: ${started.code}`)
  }

  const setPhotos = list => run({ type: 'photos', photos: list })
  if (photos) setPhotos(photos)
  for (let i = 0; i < players; i++) join()
  again()

  function playRandomly(tap, { maxSteps = 5_000 } = {}) {
    const chance = share => random() < share
    const pick = n => Math.floor(random() * n)
    for (let step = 0; room.getState().status === 'playing'; step++) {
      if (step > maxSteps) throw new Error('The game never ended')
      const { id, connected } = seats()[pick(seats().length)]
      // Too few phones are here, so the game waits. They come back before the evening is over.
      if (room.getState().pause) for (const seat of seats()) if (!seat.connected) unlock(seat.id)
      if (chance(0.15)) waitForDeadline()
      else wait(pick(4_000))
      if (room.getState().status !== 'playing') break
      if (chance(0.02)) (connected ? lock : unlock)(id)
      else if (chance(0.005)) leave(id)
      else if (chance(0.01) && seats().length < 8) join()
      else if (chance(0.01)) skip()
      else act(id, ...tap({ id, pick, chance }))
    }
  }

  return {
    room, act, view, wait, waitForDeadline, skip, again, join, leave, lock, unlock, playRandomly, photos: setPhotos,
    tv: () => view().panel,
    phone: id => view(id).panel,
    state: () => room.getState().game.state,
    players: () => seats().map(seat => seat.id),
    scores: () => Object.fromEntries(seats().map(seat => [seat.id, seat.score])),
  }
}
