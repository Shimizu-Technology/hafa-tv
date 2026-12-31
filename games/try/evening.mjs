// A whole evening in one room, without a restart, through the real screens for choosing:
//
//   node games/try/evening.mjs --film out/                          six games, with people leaving, coming and reloading
//   node games/try/evening.mjs --games fake,sumo:reload             these games, one after another, with a trouble in Sumo
//   node games/try/evening.mjs --each --players 3 --games fake      choose, change a setting, play, play again, choose another
//
//   --by both       who chooses and starts: tv, control or both (choose.mjs)
//   --far 1         so many more play from another house, up to 2 (guests.mjs)
//   --seconds 420   the longest a game may take
//   --seed, --webkit, --tv   as in play.mjs
//
// Every game has the checks of play.mjs. On top of that: everybody starts from nothing, the room stays the
// same one, and nothing of the game before is left on a page.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, setPriority } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { openBrowser } from './browsers.mjs'
import { hasFfmpeg } from './film.mjs'
import { openParty } from './party.mjs'
import { closeAll } from './play.mjs'
import { pause, until } from './server.mjs'
import { TROUBLES } from './trouble.mjs'

// What happens in which game. A latecomer comes before anybody leaves for good.
const EVENING = [
  { game: 'match' },
  { game: 'fake', trouble: 'reload' },
  { game: 'splash', trouble: 'latecomer' },
  { game: 'likely', trouble: 'leaver' },
  { game: 'coconut', trouble: 'lock' },
  { game: 'charades', trouble: 'second-tab' },
]

// The setting that makes a game short, or for `--each` any other one than it has.
const SHORT = {
  match: { length: 'short' }, draw: { time: 'relaxed' }, likely: { questions: 'q5' }, fake: { questions: 'three' }, imposter: { words: 'two', talk: 'short' },
  charades: { turns: 'once', time: 's45' }, photo: { photos: 'p5' }, year: { photos: 'four' },
  splash: { rounds: 'one' }, coconut: { waves: 'one' }, sumo: { rounds: 'three' }, canoe: { races: 'one' },
}

export async function playEvening({ plan, folder, say, ...options }, closers) {
  const party = await openParty(options, closers, say)
  const { room, server } = party
  const id = room.getState().id
  const games = []
  const last = []
  const note = list => (name, pass, detail) => list.push({ name, pass: Boolean(pass), detail: pass ? '' : detail })
  const photograph = name => folder && party.photograph(join(folder, name))
  await party.far?.welcome(note(last), (name, bytes) => folder && writeFileSync(join(folder, `${name}.png`), bytes))
  for (const [n, { game, trouble = null, set = {}, again = false }] of plan.entries()) {
    say(`\n${n + 1}. ${game}${again ? ', again' : ''}${trouble ? `, ${trouble}` : ''}`)
    // Somebody who closed the page is back for the next game.
    for (const phone of party.phones.filter(({ gone, seat }) => gone && seat())) await party.comeBack(phone)
    const into = folder && join(folder, `${String(n + 1).padStart(2, '0')}-${game}${again ? '-again' : ''}`)
    if (into) mkdirSync(into, { recursive: true })
    const before = room.getState().status === 'results' ? room.getState().stageNumber : 0
    const numbers = await party.play(game, { seconds: options.seconds, folder: into, trouble, set, by: options.by, again, canFilm: options.canFilm && Boolean(options.film) })
      .catch(error => ({ game, players: party.here().length, seconds: null, checks: [{ name: 'it could be played', pass: false, detail: String(error.message).split('\n')[0] }] }))
    const check = (name, pass, detail) => numbers.checks.push({ name, pass: Boolean(pass), detail: pass ? '' : detail })
    if (party.far && room.getState().status === 'results') {
      await party.far.greet(party.here(), party.tv, check, what => photograph(`${String(n + 1).padStart(2, '0')}-${what}`))
    }
    const same = server.room() === room && room.getState().id === id
    check('it is still the same room', same, `the room was closed: ${room.getState().closeReason}`)
    if (same) {
      check('the stage number only grows', room.getState().stageNumber > before, `it was ${before} and is ${room.getState().stageNumber}`)
      const left = await party.tv.page.evaluate(() => document.querySelectorAll('.game-panel').length)
      check('nothing of the game is left on the TV', left === 0, `${left} panels are still there`)
    }
    games.push({ ...numbers, trouble, set, again })
    for (const { name, pass, detail } of numbers.checks) if (!pass) say(`FAIL  ${name}: ${detail}`)
    say(`${numbers.checks.every(({ pass }) => pass) ? 'works' : 'has a problem'}: ${game}, ${numbers.players} players, ${numbers.seconds} s, load ${Math.round(loadavg()[0])}`)
    if (into) writeFileSync(join(into, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`)
    if (!same) break
    if (room.getState().status !== 'results') break // It never ended: nobody can choose another.
  }
  if (server.room() === room && room.getState().status === 'results' && options.another && options.by !== 'control') {
    const checks = games.at(-1).checks
    await pause(1_600) // Right after the end the TV takes no OK.
    await party.tv.page.keyboard.press('ArrowRight')
    await pause(300)
    await party.tv.page.keyboard.press('Enter')
    const shown = await until(() => party.tv.page.locator('[data-game-id]').first().isVisible(), 'the games', 4_000).then(() => true, () => false)
    checks.push({ name: '"Another game" shows the games', pass: shown, detail: shown ? '' : 'the TV shows no games' })
  }
  if (server.room() === room) await party.end(note(last))
  await party.makeFilms()
  return { games, last }
}

async function main() {
  const { values } = parseArgs({
    options: {
      games: { type: 'string' }, players: { type: 'string', default: '5' }, each: { type: 'boolean', default: false }, seconds: { type: 'string', default: '420' },
      film: { type: 'string' }, pictures: { type: 'string' }, by: { type: 'string', default: 'tv' }, seed: { type: 'string', default: '1' },
      webkit: { type: 'boolean', default: false }, tv: { type: 'string', default: '1280x720' },
      far: { type: 'string', default: '0' },
    },
  })
  try { setPriority(15) } catch { /* Already nicer than that. */ }
  const ids = values.games?.split(',')
  const plan = values.each
    ? ids.flatMap(game => [{ game, set: SHORT[game] }, { game, again: true }])
    // A trouble needs the time to come back into the game, so it's played as long as it usually is.
    : ids?.map(one => one.split(':')).map(([game, trouble = null]) => ({ game, trouble, set: trouble ? {} : SHORT[game] })) ?? EVENING
  const wrong = plan.find(({ trouble }) => trouble && !TROUBLES[trouble])?.trouble
  if (wrong) {
    console.error(`There is no trouble "${wrong}". There are: ${Object.keys(TROUBLES).join(', ')}`)
    process.exitCode = 1
    return
  }
  const always = []
  const closers = []
  let stopping = false
  const stop = async code => {
    if (stopping) return
    stopping = true
    await closeAll(closers)
    await closeAll(always)
    process.exit(code)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void stop(130))
  for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, error => { if (!stopping) console.error(error); void stop(1) })
  try {
    const chromium = await openBrowser('chromium')
    always.push(() => chromium.close())
    const webkit = values.webkit ? await openBrowser('webkit') : null
    if (webkit) always.push(() => webkit.close())
    const folder = values.film ?? values.pictures ? resolve(values.film ?? values.pictures) : null
    if (folder) {
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
    }
    const { games, last } = await playEvening({
      plan, folder, film: values.film, another: values.each, by: values.by, players: Number(values.players), far: Number(values.far), seconds: Number(values.seconds), seed: Number(values.seed),
      canFilm: await hasFfmpeg(), slow: 0, drops: 0, tv: values.tv.split('x').map(Number), types: [], browsers: { chromium, webkit }, say: line => { if (!stopping) console.log(line) },
    }, closers)
    const bad = [...games.flatMap(({ checks }) => checks), ...last].filter(({ pass }) => !pass)
    if (folder) writeFileSync(join(folder, 'evening.json'), `${JSON.stringify({ games, last }, null, 2)}\n`)
    for (const { name, pass, detail } of last) console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${pass ? '' : `: ${detail}`}`)
    console.log(`\n${games.length} of ${plan.length} games played, ${bad.length} problems`)
    await stop(bad.length > 0 || games.length < plan.length ? 1 : 0)
  } catch (error) {
    if (stopping) return
    console.error(error)
    await stop(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main()
