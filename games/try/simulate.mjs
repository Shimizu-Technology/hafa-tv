// Plays thousands of games with the real room and no pages, on a clock that jumps, in a few minutes.
//
//   node games/try/simulate.mjs <game> --games 2000      that many for each number of players
//   --players 5     only this many people          --set rounds=one   a setting, repeat it for more
//   --seed 100      start from another game         --json out.json    the numbers as a file
//
// Out of every ten games, four have ordinary people only (is every seat as good?), three have all types mixed
// (does it pay to be good?), one has people leaving, coming, locking their phones and skipping, one is a whole
// evening of that, three games in the same room, and in one nobody touches anything. Every game must end, never
// be stuck, give the points it should, and tell nobody a secret. When one doesn't, its number is shown:
// --seed <number> --games 1 plays it again.

import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { loadContent } from '../content.mjs'
import { buildControlState } from '../control-link.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { createGames } from '../registry.mjs'
import { createRoom, shownScore } from '../room.mjs'
import { shuffle } from '../packs.mjs'
import { mulberry32 } from '../test-helpers.mjs'
import { CAST, anyAction, loadBot, makePerson, stepOf } from './bots.mjs'
import { samplePhotos } from './photos.mjs'
import { findSecret, keyOf, mayKnow, readView } from './secrets.mjs'

const LONGEST_MS = 60 * 60_000
const MOST_STEPS = 50_000
const { packs, avatars } = loadContent()
const WORLD = new URL('../live/world.mjs', import.meta.url)
const { STEP_MS, createSlots, openRound } = existsSync(WORLD) ? await import(WORLD.href) : {}

const KINDS = ['same', 'mixed', 'same', 'trouble', 'mixed', 'same', 'idle', 'mixed', 'same', 'evening']
export const kindOf = seed => KINDS[seed % KINDS.length]

export async function loadGame(id) {
  const dirs = [MODULES_DIR, SAMPLES_DIR]
  const { modules, rejected } = await loadModules(dirs)
  const module = modules.find(({ manifest }) => manifest.id === id) ?? null
  const why = rejected.find(other => other.id === id)?.reason
  if (!module && !['match', 'draw'].includes(id)) throw new Error(why ? `${id} doesn't load: ${why}` : `There is no game "${id}"`)
  const game = createGames({ modules: module ? [module] : [], packs: new Map(packs.map(pack => [pack.id, pack])) }).get(id)
  const photos = module?.manifest.needs?.includes('photos') ? (await samplePhotos(dirs)).list : []
  return { id, module, min: game.min, bot: await loadBot(id), photos }
}

// The game's rules, with a note of every point they hand out.
function withNotes(module, given) {
  const rules = { ...module.rules }
  for (const name of ['start', 'advance', 'act', 'seat', 'skip']) {
    rules[name] = (...args) => {
      const result = module.rules[name](...args)
      if (name !== 'skip' && result?.points) given.push(result.points)
      if (result?.state) given.last = result.state // The room has none any more once the game is over.
      return result
    }
  }
  return { ...module, rules }
}

// One game. Returns { problems, ms, winners, kind, seats } and never throws for a game that breaks.
export function simulateOne({ id, module, bot, photos = [] }, { players, seed, set = {} }) {
  const kind = kindOf(seed)
  const random = mulberry32(seed * 104_729 + players)
  const chance = share => random() < share
  const problems = new Set()
  const given = []
  let now = 1_000
  let room
  const people = new Map() // token -> { person, at, stage }
  let joined = 0
  const dispatch = command => room.dispatch(command, now)
  const state = () => room.getState()
  const inner = () => (state().game ? state().game.state ?? state().game : null)

  function join(type) {
    const token = `t${++joined}`
    const avatar = avatars.find(key => !state().players.some(seat => seat.avatar === key))
    const person = makePerson(type, random)
    const result = dispatch({ type: 'join', code: state().code, tokenHash: token, avatar, little: Boolean(person.little) })
    if (!result.ok) throw new Error(`join: ${result.code}`)
    people.set(token, { person, type, at: Infinity, stage: null, id: result.reply.playerId })
  }

  function pace({ person, view }) {
    const panel = Object.hasOwn(view, 'panel') ? view.panel : view // null: they wait for the next round.
    return panel === null ? person.thinkMs() : person.paceMs(bot.pace, stepOf(bot, panel))
  }

  const texts = new Set() // Every secret there was so far.
  function secretsNow() {
    const secrets = state().status === 'playing' ? bot.secrets?.(inner()) ?? [] : []
    for (const { text } of secrets) if (text !== undefined) texts.add(text)
    return secrets
  }

  function scanFor(secrets, who, view) {
    if (secrets.length === 0) return
    const sent = readView(view)
    for (const secret of secrets) {
      if (mayKnow(secret, who === 'control' ? 'tv' : who)) continue
      const found = findSecret(secret, sent, texts)
      if (found) problems.add(`${/^p\d/.test(who) ? 'a phone' : `the ${who}`} was sent ${found} before the reveal`)
    }
  }

  // After every change: who needs a moment to think, and was anything sent that shouldn't have been?
  function lookAround() {
    const { status, stageNumber } = state()
    if (status !== 'playing') return
    const secrets = secretsNow()
    const scan = (who, view) => scanFor(secrets, who, view)
    scan('tv', room.view({ role: 'tv' }, now))
    if (secrets.length > 0) scan('control', buildControlState({ games: state().games, settings: state().settings, packs: state().packs, room }))
    for (const [token, one] of people) {
      const seat = state().players.find(({ tokenHash }) => tokenHash === token)
      if (!seat) { people.delete(token); continue }
      one.view = room.view({ role: 'player', tokenHash: token }, now)
      scan(one.id, one.view)
      if (one.stage !== stageNumber) {
        one.stage = stageNumber
        one.at = now + pace(one) + one.person.reactMs()
      } else if (one.at === Infinity) one.at = now + one.person.reactMs()
    }
  }

  // Sends one command and checks what it did to the scores.
  function step(command) {
    const before = state()
    const wasSecret = secretsNow()
    given.length = 0
    given.last = null
    const result = dispatch(command)
    const after = state()
    // What only the one who pressed gets to hear.
    const asker = command.tokenHash && after.players.find(({ tokenHash }) => tokenHash === command.tokenHash)
    if (asker && result.reply && command.type !== 'join') scanFor(secretsNow(), asker.id, result.reply)
    if (after === before) return result
    const starting = before.status !== 'playing'
    if (!starting) {
      const change = {}
      for (const seat of after.players) {
        const old = before.players.find(other => other.id === seat.id)
        if (old && seat.score !== old.score) change[seat.id] = seat.score - old.score
      }
      const here = points => Object.fromEntries(Object.entries(points)
        .filter(([who, n]) => n !== 0 && before.players.some(seat => seat.id === who) && after.players.some(seat => seat.id === who))
        .sort(([a], [b]) => (a < b ? -1 : 1)))
      const text = points => JSON.stringify(here(points))
      if (module) {
        const sum = {}
        for (const points of given) for (const [who, n] of Object.entries(points)) sum[who] = (sum[who] ?? 0) + n
        if (text(sum) !== text(change)) problems.add(`points don't add up: the rules gave ${text(sum)} and the scores changed by ${text(change)}`)
      }
      // Whenever a round is shown, points change or the game is over, also when that is all in one step.
      const gone = after.status !== 'playing'
      if (bot.points && (gone ? module && given.last : true) && (Object.keys(change).length > 0 || after.stageNumber !== before.stageNumber)) {
        const due = bot.points(gone ? given.last : inner(), before.game?.state ?? before.game)
        if (due && text(due) !== text(change)) problems.add(`points don't add up: this round should give ${text(due)} and gave ${text(change)}`)
        if (due === null && text(change) !== '{}') problems.add(`points don't add up: nobody should get any now, and the scores changed by ${text(change)}`)
      }
      // Somebody's answer got points while the secrets stayed the same. The clock, or somebody who leaves, may
      // settle an older word.
      const answered = command.tokenHash && !['connect', 'disconnect', 'leave'].includes(command.type)
      const same = answered && String(wasSecret.map(keyOf)) === String(secretsNow().map(keyOf))
      if (Object.keys(change).length > 0 && wasSecret.length > 0 && same && after.stageNumber === before.stageNumber) {
        problems.add('the scores changed before the reveal, which gives the answer away')
      }
    }
    lookAround()
    return result
  }

  let chosen = photos
  function trouble() {
    const all = state().players
    // Somebody takes a photo out of the games, now and then the one that's on.
    if (chosen.length > 0 && chance(0.15)) {
      const shown = chance(0.5) && room.view({ role: 'tv' }, now).panel?.photoId
      const gone = shown || chosen[Math.floor(random() * chosen.length)].id
      chosen = chosen.filter(photo => photo.id !== gone)
      return step({ type: 'photos', photos: chosen })
    }
    const { tokenHash, connected } = all[Math.floor(random() * all.length)]
    if (chance(0.5)) return step({ type: connected ? 'disconnect' : 'connect', tokenHash })
    if (chance(0.3) && all.length > 1) return step({ type: 'leave', tokenHash })
    if (chance(0.2) && all.length > 1) return step({ type: 'operator-remove', targetPlayerId: all[Math.floor(random() * all.length)].id })
    if (chance(0.4)) {
      const crown = all.find(({ id: who }) => who === state().hostId)
      if (crown) return step({ type: module ? 'skip' : 'skip-drawing', tokenHash: crown.tokenHash, stage: state().stageNumber })
    }
    if (chance(0.5) && all.length < 8) return join('normal'), lookAround()
    return step({ type: 'operator-skip', stage: state().stageNumber })
  }

  const dueAt = () => room.nextDeadline() ?? Infinity // Nothing is due while a live round goes by itself.

  // A live round, step by step: a thumb from everybody 15 times a second, as their phones send it.
  function liveRound(round, somethingElse) {
    const slots = createSlots()
    const buttons = new Map()
    let picture = JSON.parse(round.scene().json)
    let shown = 0
    let outcome = null
    let told = null
    const scan = json => {
      const sent = readView(JSON.parse(json))
      for (const secret of secretsNow()) {
        const found = secret.tv ? null : findSecret(secret, sent)
        if (found) problems.add(`the TV was sent ${found} in a frame before the reveal`)
      }
    }
    scan(round.scene().json)
    while (outcome === null) {
      if (round.tick % 2 === 0) {
        for (const one of people.values()) {
          const seat = state().players.find(({ id: who }) => who === one.id)
          if (!seat?.connected) continue
          const looks = kind !== 'idle' && one.person.looking(now)
          const thumb = !looks ? null : bot.found
            ? bot.steer({ view: one.view.panel, state: inner(), scene: picture.s, frame: picture.f, id: one.id, me: one.person })
            : { x: Math.sin(now / 700 + one.person.pick(3)), y: Math.cos(now / 900), down: chance(0.05) }
          const count = buttons.get(one.id) ?? 0
          const button = count + (Boolean(thumb?.down) === (count % 2 === 1) ? 0 : 1)
          buttons.set(one.id, button)
          const whole = value => Math.round(Math.max(-1, Math.min(1, value ?? 0)) * 100)
          slots.put(one.id, 'one', { n: round.tick + 1, x: thumb ? whole(thumb.x) : null, y: thumb ? whole(thumb.y) : null, button, more: thumb?.more }, now)
        }
      }
      now += STEP_MS
      outcome = round.step(slots.read(state().players, now), state())
      if (round.tick % 3 !== 1) {
        const next = round.frame(shown)
        scan(next.json)
        const { s = picture.s, f } = JSON.parse(next.json)
        picture = { s, f }
        shown = round.tick
      }
      const news = outcome === null ? round.tell() : null
      if (news !== null && news !== told) {
        told = news
        const heard = step({ type: 'world', stage: round.stage, told })
        if (!heard.ok) throw new Error(`what the round told was refused with "${heard.code}"`)
      }
      somethingElse()
      if (state().status !== 'playing' || state().stageNumber !== round.stage) return
    }
    scan(round.scene().json)
    const result = step({ type: 'world', stage: round.stage, outcome })
    if (!result.ok) throw new Error(`the round's end was refused with "${result.code}"`)
  }

  function decide(token, one) {
    one.at = Infinity
    const seat = state().players.find(({ tokenHash }) => tokenHash === token)
    if (!seat?.connected || kind === 'idle') return
    if (!one.person.looking(now)) { one.at = now + 1_000; return }
    const view = one.view
    if (Object.hasOwn(view, 'panel') && view.panel === null) return
    if (bot.found && !bot.choose) return
    const choice = bot.found
      ? bot.choose({ view: view.panel ?? view, state: inner(), id: one.id, me: one.person, seats: state().players })
      : anyAction(module?.rules.actions ?? { answer: { from: 'any', fields: { choice: { min: 0, max: 3 } } } }, one.person, one.id === state().hostId)
    if (!choice) return
    const [action, fields] = choice
    const command = bot.commands?.[action]?.(fields) ?? { type: 'act', action, fields }
    const result = step({ ...command, tokenHash: token, stage: view.stageNumber })
    if (bot.found && !result.ok) problems.add(`the bot's "${action}" was refused with "${result.code}"`)
    // Something more to do in the same stage: another try, the next stroke.
    one.at = now + (bot.found && result.ok ? pace(one) / 2 + one.person.reactMs() : 3_000)
  }

  // Everybody is back for the next game, and somebody new if there are too few.
  function gather() {
    for (const { tokenHash, connected } of state().players) if (!connected) step({ type: 'connect', tokenHash })
    while (state().players.length < players) join('normal')
  }

  function playOne() {
    const started = step({ type: 'operator-start', stage: state().stageNumber })
    if (!started.ok) throw new Error(`it doesn't start: ${started.code}`)

    const startedAt = now
    const troubled = kind === 'trouble' || kind === 'evening'
    let troubleAt = troubled ? now + random() * 15_000 : Infinity
    const someTrouble = () => {
      troubleAt = now + 2_000 + random() * 25_000
      trouble()
    }
    for (let steps = 0; state().status === 'playing'; steps++) {
      if (now - startedAt > LONGEST_MS || steps > MOST_STEPS) throw new Error('it never ends')
      const round = openRound?.(state(), Math.floor(random() * 2 ** 32))
      if (round) {
        liveRound(round, () => {
          if (dueAt() <= now) step({ type: 'tick' })
          else if (troubleAt <= now) someTrouble()
        })
        if (state().status === 'closed') throw new Error('it was stuck until the room closed itself')
        continue
      }
      const due = dueAt()
      const [token, one] = [...people].reduce((first, next) => (next[1].at < first[1].at ? next : first), [null, { at: Infinity }])
      const next = Math.min(due, one.at, troubleAt)
      now = Math.max(now, next)
      if (next === due) step({ type: 'tick' })
      else if (next === troubleAt) someTrouble()
      else decide(token, one)
      if (state().status === 'closed') throw new Error('it was stuck until the room closed itself')
    }
    const result = room.view({ role: 'tv' }, now)
    for (const { id: who, score } of result.standings) {
      const seat = state().players.find(other => other.id === who)
      const real = seat && shownScore(state(), seat) // null in a game without points
      if (seat && real !== score) problems.add(`the results show ${score} for someone with ${real}`)
    }
    return result
  }

  const seats = []
  try {
    room = createRoom({
      now, random, packs, avatars, photos,
      modules: module ? [withNotes(module, given)] : [],
      settings: { chosen: id, options: { [id]: set } },
    })
    const types = kind === 'same' || kind === 'idle' ? CAST.map(() => 'normal') : kind === 'mixed' ? shuffle(CAST.slice(0, players), random) : CAST
    for (let i = 0; i < players; i++) join(types[i])
    seats.push(...[...people.values()].map(({ id: who, type }) => ({ id: who, type })))
    const startedAt = now
    let last = null
    for (let n = 0; n < (kind === 'evening' ? 3 : 1); n++) {
      if (n > 0) gather()
      last = playOne()
    }
    return {
      kind, seed, seats, problems: [...problems], ms: now - startedAt, reason: last.endReason,
      winners: last.standings.filter(({ place }) => place === 1).map(({ id: who }) => who),
    }
  } catch (error) {
    problems.add(error.message)
    return { kind, seed, seats, problems: [...problems], ms: null, reason: null, winners: [] }
  }
}

const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
const seconds = ms => Math.round(ms / 1_000)

export function simulate(game, { players, games, seed = 1, set }) {
  const results = Array.from({ length: games }, (_, i) => simulateOne(game, { players, seed: seed + i, set }))
  const problems = new Map()
  for (const result of results) {
    for (const text of result.problems) {
      const entry = problems.get(text) ?? { text, games: 0, seed: result.seed }
      entry.games++
      problems.set(text, entry)
    }
  }
  const whole = results.filter(({ kind, ms }) => ms !== null && (kind === 'same' || kind === 'mixed'))
  const lengths = whole.map(({ ms }) => ms).sort((a, b) => a - b)
  const band = typeof game.bot.length === 'function' ? game.bot.length(players) : game.bot.length
  const inBand = band && lengths.length > 0 ? lengths.filter(ms => ms >= band[0] * 1_000 && ms <= band[1] * 1_000).length / lengths.length : null
  // In a few games one or two too many are only chance: two standard deviations are allowed.
  if (inBand !== null && inBand < 0.95 - 2 * Math.sqrt(0.95 * 0.05 / lengths.length)) {
    problems.set('length', { text: `only ${Math.round(inBand * 100)} of 100 games took ${band[0]} to ${band[1]} s`, games: lengths.length, seed: whole[0].seed })
  }

  // A shared win counts for its share. 1 is what luck alone would give.
  function wins(list, keyOf) {
    const all = {}
    for (const { seats, winners } of list) {
      seats.forEach((seat, i) => {
        const entry = all[keyOf(seat, i)] ??= { won: 0, fair: 0 }
        if (winners.includes(seat.id)) entry.won += 1 / winners.length
        if (winners.length > 0) entry.fair += 1 / seats.length
      })
    }
    return Object.fromEntries(Object.entries(all).map(([key, { won, fair }]) => [key, fair > 0 ? Number((won / fair).toFixed(2)) : 0]))
  }
  return {
    players, games, ended: results.filter(({ ms }) => ms !== null).length, problems: [...problems.values()],
    seconds: lengths.length > 0 ? { short: seconds(at(lengths, 0.025)), half: seconds(at(lengths, 0.5)), long: seconds(at(lengths, 0.975)) } : null,
    band: band ?? null,
    winsBySeat: wins(whole.filter(({ kind }) => kind === 'same'), (_, i) => i + 1),
    winsByType: wins(whole.filter(({ kind }) => kind === 'mixed'), ({ type }) => type),
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      games: { type: 'string', default: '2000' }, players: { type: 'string' }, seed: { type: 'string', default: '1' },
      set: { type: 'string', multiple: true, default: [] }, json: { type: 'string' },
    },
  })
  const game = await loadGame(positionals[0])
  if (!game.bot.found) console.log('There is no bot for this game, so people tap anything. See games/try/README.md.')
  for (const name of ['secrets', ...(game.module?.manifest.points === false ? [] : ['points'])]) {
    if (!game.bot[name]) console.log(`Not checked: the bot has no ${name}().`)
  }
  const counts = values.players ? values.players.split(',').map(Number) : Array.from({ length: 9 - game.min }, (_, i) => game.min + i)
  const set = Object.fromEntries(values.set.map(pair => pair.split('=')))
  const all = []
  const show = object => Object.entries(object).map(([key, n]) => `${key} ${n}`).join('  ')
  for (const players of counts) {
    const startedAt = performance.now()
    const result = simulate(game, { players, games: Number(values.games), seed: Number(values.seed), set })
    all.push(result)
    const { seconds: took } = result
    console.log(`${players} player${players === 1 ? '' : 's'}: ${result.ended} of ${result.games} games ended` +
      `${took ? `, ${took.half} s (95 of 100 between ${took.short} and ${took.long})` : ''}, in ${seconds(performance.now() - startedAt)} s`)
    if (players > 1 && Object.values(result.winsBySeat).some(n => n > 0)) console.log(`  wins by seat  ${show(result.winsBySeat)}\n  wins by type  ${show(result.winsByType)}`)
    for (const { text, games, seed } of result.problems) console.log(`  FAIL ${text} (${games} games, first --players ${players} --seed ${seed} --games 1)`)
  }
  if (values.json) writeFileSync(values.json, `${JSON.stringify(all, null, 2)}\n`)
  if (all.some(({ problems, ended, games }) => problems.length > 0 || ended < games)) process.exitCode = 1
  else console.log('Every game ended, the points add up and no secret got out.')
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  await main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
