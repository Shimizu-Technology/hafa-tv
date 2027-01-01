// Plays seeded games of Picture Match-Up and Draw and Guess and writes down everything that
// goes in and comes out: every command, reply, event, deadline and view. recorded.test.mjs plays
// them again and compares, so a change to the room can't alter the two games unnoticed.
//
//   node games/record-games.mjs --write         new digests and samples (only for an intended change)
//   node games/record-games.mjs --full <folder> every step of every game, to compare by hand

import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildControlState } from './control-link.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { LEAVING_MS, createRoom } from './room.mjs'
import { mulberry32 } from './test-helpers.mjs'

export const RECORDED_DIR = join(dirname(fileURLToPath(import.meta.url)), 'recorded')
export const GAMES_PER_KIND = 200
export const SAMPLE_SEEDS = Object.freeze({ match: 128, draw: 105 })

function makePack(id, kind) {
  return {
    id,
    title: `Test ${id}`,
    kind,
    entries: Array.from({ length: 24 }, (_, i) => ({
      key: `${id}-${i + 1}`,
      ...(kind === 'words' ? { word: `Word ${i + 1}` } : {}),
      ...(i % 5 === 0 ? { avoid: [`${id}-${i + 2}`] } : {}),
    })),
  }
}

const PACKS = [makePack('pics', 'kids'), makePack('words', 'words')]

// As it was then: 15 minutes after the last tap it was over, whatever was on. Since then standstill.mjs decides.
const IDLE_THEN_MS = 15 * 60_000
const nextThen = room => {
  const next = room.nextDeadline()
  return next === null ? null : Math.min(next, room.getState().lastActivityAt + IDLE_THEN_MS)
}

function setUp(room, plan, now) {
  const { kind: game, pack, length, time } = plan
  const commands = [
    { type: 'choose', game, ahead: true }, // As it was then, also with too few people.
    ...Object.entries({ pack, length, time }).map(([key, value]) => ({ type: 'set-up', game, key, value })),
  ]
  for (const command of commands) {
    const result = room.dispatch(command, now)
    if (!result.ok) throw new Error(`${command.type} refused: ${result.code}`)
  }
}

// As the control socket answered when the games were recorded: without the room's id, naming the
// drawer on the answer screen too, and everyone in the order they joined, without a place.
function controlRoom(room) {
  const { games, settings, packs, players, game } = room.getState()
  const { room: answer } = buildControlState({ games, settings, packs, room })
  if (!answer) return answer
  const { id, ...rest } = answer
  const drawerId = game?.kind === 'draw' ? game.turn.drawerId : null
  const joined = players.map(({ id: playerId }) => {
    const { place, ...player } = rest.players.find(other => other.id === playerId)
    return player
  })
  return { ...rest, turnPlayerId: players.some(player => player.id === drawerId) ? drawerId : null, players: joined }
}

// The settings part of a view, the players' colours, whose animals are taken and who is a little player are left
// out: they aren't part of either game.
function withoutSetup(view) {
  const { setup, takenAvatars, ...rest } = view
  if (rest.you) {
    const { little, ...you } = rest.you
    rest.you = you
  }
  return JSON.parse(JSON.stringify(rest, (key, value) => (key === 'colorSlot' ? undefined : value)))
}

export function recordGame(kind, seed) {
  const plays = mulberry32(seed * 7919 + (kind === 'match' ? 1 : 2))
  const pick = n => Math.floor(plays() * n)
  const chance = share => plays() < share
  const oneOf = list => list[pick(list.length)]

  let now = 1_000
  const room = createRoom({ nobodyMs: IDLE_THEN_MS + LEAVING_MS, now, random: mulberry32(seed * 104_729 + 5), packs: PACKS })
  const code = room.getState().code
  const tokens = []
  const steps = []

  function step(command) {
    const result = room.dispatch(command, now)
    const { state, events, ...outcome } = result
    steps.push({
      now,
      command,
      outcome,
      events: events.filter(event => event.type !== 'set-up-changed'),
      next: nextThen(room),
      control: controlRoom(room),
      views: {
        tv: withoutSetup({ ...room.view({ role: 'tv' }, now), canSkip: undefined }), // The TV learned that later.
        ...Object.fromEntries(tokens.map(tokenHash =>
          [tokenHash, withoutSetup(room.view({ role: 'player', tokenHash }, now))])),
      },
    })
    return result
  }

  function join() {
    const taken = room.getState().players.map(p => p.avatar)
    const tokenHash = `t${tokens.length + 1}`
    tokens.push(tokenHash)
    step({ type: 'join', code, tokenHash, avatar: chance(0.05) ? DEFAULT_AVATARS[0] : oneOf(DEFAULT_AVATARS.filter(a => !taken.includes(a))) })
  }

  const stage = () => (chance(0.04) ? room.getState().stageNumber - 1 : room.getState().stageNumber)
  const crown = () => room.getState().players.find(p => p.id === room.getState().hostId)
  const anyone = () => oneOf(room.getState().players)

  function start() {
    const pack = chance(0.5) ? 'pics' : 'words'
    const byOperator = chance(0.4) && !(kind === 'draw' && pack === 'words')
    setUp(room, {
      kind,
      pack,
      length: oneOf(kind === 'match' ? ['short', 'normal', 'long'] : ['once', 'twice']),
      time: oneOf(['normal', 'relaxed']),
    }, now)
    const command = byOperator
      ? { type: 'operator-start', stage: room.getState().stageNumber }
      : { type: 'start-game', tokenHash: crown()?.tokenHash ?? 'nobody', game: kind, packId: pack, stage: room.getState().stageNumber }
    step(command)
  }

  let seq = 1
  let turn = null
  let point = 0
  function playTurn() {
    const { game, stageNumber } = room.getState()
    const round = kind === 'match' ? game.question : game.turn
    if (kind === 'draw' && turn !== game.turnNumber) {
      turn = game.turnNumber
      seq = 1
    }
    if (kind === 'draw' && chance(0.45) && (game.stage === 'draw-watch' || game.stage === 'draw-guess')) {
      const drawer = room.getState().players.find(p => p.id === round.drawerId) ?? anyone()
      const from = chance(0.95) ? drawer : anyone()
      if (chance(0.1)) return step({ type: 'draw-clear', tokenHash: from.tokenHash, stage: stage() })
      point = (point + 37) % 900
      const ops = chance(0.96)
        ? [{ op: 'start', color: pick(6), points: [[point, 100], [point + 20, 140]] }, ...(chance(0.5) ? [{ op: 'end' }] : [])]
        : [{ op: 'start', color: 9, points: [[point, 100]] }]
      const sentStage = chance(0.1) ? (round.drawWatchStageNumber ?? stageNumber) : stage()
      const result = step({ type: 'draw-batch', tokenHash: from.tokenHash, stage: sentStage, seq: chance(0.05) ? seq + 1 : seq, ops })
      if (result.ok) seq = result.reply.expectedSeq
      return result
    }
    const choice = chance(0.5) ? round.answerIndex : pick(chance(0.05) ? 6 : 4)
    return step({ type: 'answer', tokenHash: anyone().tokenHash, stage: stage(), choice })
  }

  const goneFor = [2_000, 9_999, 10_000, 31_000]
  function comeAndGo() {
    const player = anyone()
    const at = room.getState().stageNumber
    return oneOf([
      () => step({ type: 'disconnect', tokenHash: player.tokenHash }),
      () => {
        step({ type: 'disconnect', tokenHash: player.tokenHash })
        now += oneOf(goneFor)
        step({ type: 'connect', tokenHash: player.tokenHash })
      },
      () => step({ type: 'connect', tokenHash: oneOf(tokens), connectionId: `tab-${pick(9)}` }),
      () => tokens.length < 11 && join(),
      () => chance(0.4) && step({ type: 'leave', tokenHash: player.tokenHash }),
      () => chance(0.4) && step({ type: 'operator-remove', targetPlayerId: player.id, stage: stage() }),
      () => chance(0.4) && step({ type: 'remove-player', tokenHash: oneOf(tokens), targetPlayerId: player.id, stage: at }),
      () => step({ type: 'set-name', tokenHash: player.tokenHash, name: oneOf(['Åña', '<b>x</b>', null, 'Guam 1']) }),
      () => step({ type: 'skip-drawing', tokenHash: chance(0.6) ? (crown() ?? player).tokenHash : player.tokenHash, stage: at }),
      () => step({ type: 'operator-skip', stage: stage() }),
      () => step({ type: 'room-info', code: chance(0.8) ? code : 'ZZZZ' }),
      () => step({ type: 'remote-key', key: 'move' }),
      () => step({ type: 'answer', tokenHash: player.tokenHash, stage: at, choice: 0, points: 99 }),
    ])()
  }

  const seats = (kind === 'draw' ? 2 : 1) + pick(kind === 'draw' ? 7 : 8)
  for (let i = 0; i < seats; i++) join()
  start()
  for (let i = 0; i < 90 && room.getState().status === 'playing'; i++) {
    const due = room.nextDeadline()
    const roll = plays()
    if (roll < 0.12) now = due - 1
    else if (roll < 0.24) now = due
    else now += 50 + pick(roll < 0.4 ? 9_000 : 1_500)
    if (now === due || room.getState().players.length === 0) step({ type: 'tick' })
    else if (chance(0.8)) playTurn()
    else comeAndGo()
  }
  while (room.getState().status === 'playing') {
    now = room.nextDeadline()
    step({ type: 'tick' })
  }
  if (room.getState().status === 'results' && room.getState().players.length > 0) {
    comeAndGo()
    now += 500
    if (room.getState().players.length > 0) start()
    now += 6_000
    step({ type: 'tick' })
  }
  now += 100
  step({ type: 'remote-key', key: 'end-game' })
  return steps
}

export function digest(steps) {
  return createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 16)
}

export function recordAll() {
  const digests = {}
  for (const kind of ['match', 'draw']) {
    digests[kind] = Array.from({ length: GAMES_PER_KIND }, (_, i) => digest(recordGame(kind, i + 1)))
  }
  return digests
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, folder] = process.argv.slice(2)
  const lines = steps => `${steps.map(step => JSON.stringify(step)).join('\n')}\n`
  if (mode === '--write') {
    mkdirSync(RECORDED_DIR, { recursive: true })
    writeFileSync(join(RECORDED_DIR, 'digests.json'), `${JSON.stringify(recordAll(), null, 1)}\n`)
    for (const [kind, seed] of Object.entries(SAMPLE_SEEDS)) {
      writeFileSync(join(RECORDED_DIR, `${kind}-sample.jsonl`), lines(recordGame(kind, seed)))
    }
  } else if (mode === '--full' && folder) {
    mkdirSync(folder, { recursive: true })
    for (const kind of ['match', 'draw']) {
      for (let seed = 1; seed <= GAMES_PER_KIND; seed++) {
        writeFileSync(join(folder, `${kind}-${seed}.jsonl`), lines(recordGame(kind, seed)))
      }
    }
  } else {
    console.error('Use --write, or --full <folder>')
    process.exitCode = 1
  }
}
