// Plays a whole game with the real server, the real TV page and real phone pages, films it, and says what
// went wrong.
//
//   node games/try/play.mjs sample-secret --players 5 --seconds 120 --film out/
//
//   --players 5         people, from the game's fewest up to 8
//   --seconds 120       a game that isn't over by then has failed
//   --film out/         where the film, pictures and numbers go (nothing is filmed without it)
//   --trouble lock      lock, off-wifi, reload, second-tab, leaver, latecomer, tv-stops-reading, standstill,
//                       photo-hidden (a game with family photos), or all
//   --webkit            one phone in WebKit, the browser engine of an iPhone
//   --seed 7            the same people choosing the same way (the clock is still real)
//   --slow 80           every phone's line this many ms late, with half as much again now and then
//   --drops 20          every phone loses its connections every 20 s
//   --set rounds=one    a setting of the game: repeat it for more
//   --tv 1920x1080      the size of the TV (1280x720)
//   --every-stage       pictures of every single stage, not only the first two of each kind
//   --by both           who starts: tv (the remote), control (the control page's socket), or both (choose.mjs)
//   --types good,slow   who plays, in order: normal, good, slow, wanders, little
//
// Stops everything it started, also after a crash or Ctrl-C.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { setPriority } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { MODULES_DIR } from '../modules.mjs'
import { TYPES } from './bots.mjs'
import { NoPlaywright, openBrowser } from './browsers.mjs'
import { hasFfmpeg } from './film.mjs'
import { BadSetting, gameList, openParty } from './party.mjs'
import { pause } from './server.mjs'
import { TROUBLES } from './trouble.mjs'

// One game from an empty room to End game.
export async function playGame(gameId, options, closers, say = () => {}) {
  const samples = !(await gameList([MODULES_DIR])).ids.includes(gameId)
  const party = await openParty({ ...options, samples }, closers, say)
  const numbers = await party.play(gameId, options)
  await party.end((name, pass, detail) => numbers.checks.push({ name, pass, detail: pass ? '' : detail }))
  if (options.folder) writeFileSync(join(options.folder, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`)
  await party.makeFilms()
  return numbers
}

export async function closeAll(closers) {
  while (closers.length > 0) {
    const close = closers.pop()
    await Promise.race([Promise.resolve().then(close).catch(() => {}), pause(8_000)])
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      players: { type: 'string', default: '5' }, seconds: { type: 'string', default: '120' }, film: { type: 'string' },
      trouble: { type: 'string' }, webkit: { type: 'boolean', default: false }, seed: { type: 'string', default: '1' },
      slow: { type: 'string', default: '0' }, drops: { type: 'string', default: '0' }, set: { type: 'string', multiple: true, default: [] },
      tv: { type: 'string', default: '1280x720' }, 'every-stage': { type: 'boolean', default: false }, types: { type: 'string', default: '' }, by: { type: 'string', default: 'tv' },
    },
  })
  const [gameId] = positionals
  const { ids, modules } = await gameList()
  const needs = modules.find(({ manifest }) => manifest.id === gameId)?.manifest.needs ?? []
  const names = values.trouble === 'all' ? Object.keys(TROUBLES).filter(name => !TROUBLES[name].only || needs.includes(TROUBLES[name].only)) : values.trouble ? values.trouble.split(',') : [null]
  const wrong = !ids.includes(gameId) ? `Which game? ${ids.join(', ')}`
    : !(Number(values.players) >= 1 && Number(values.players) <= 8) ? '--players goes from 1 to 8'
      : names.some(name => name !== null && !TROUBLES[name]) ? `--trouble is one of: ${Object.keys(TROUBLES).join(', ')}, all`
        : values.types.split(',').some(name => name && !TYPES[name]) ? `--types are: ${Object.keys(TYPES).join(', ')}`
          : null
  if (wrong) {
    console.error(wrong)
    process.exitCode = 2
    return
  }

  try { setPriority(15) } catch { /* Already nicer than that. */ }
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
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, error => {
      if (!stopping) console.error(error)
      void stop(1)
    })
  }

  try {
    const chromium = await openBrowser('chromium')
    always.push(() => chromium.close())
    const webkit = values.webkit ? await openBrowser('webkit') : null
    if (webkit) always.push(() => webkit.close())
    const canFilm = await hasFfmpeg()
    if (values.film && !canFilm) console.log("ffmpeg isn't on this computer, so there are pictures but no film.")

    let failed = false
    for (const trouble of names) {
      const folder = values.film ? join(resolve(values.film), ...(names.length > 1 ? [trouble] : [])) : null
      if (folder) {
        rmSync(join(folder, 'pictures'), { recursive: true, force: true })
        mkdirSync(folder, { recursive: true })
      }
      console.log(`\n${gameId}${trouble ? `, ${trouble}: ${TROUBLES[trouble].what}` : ''}`)
      const numbers = await playGame(gameId, {
        players: Math.min(Number(values.players), trouble === 'latecomer' ? 7 : 8), seconds: Number(values.seconds), seed: Number(values.seed), folder, trouble, canFilm,
        slow: Number(values.slow), drops: Number(values.drops), tv: values.tv.split('x').map(Number), everyStage: values['every-stage'],
        types: values.types.split(',').filter(Boolean), set: Object.fromEntries(values.set.map(pair => pair.split('='))),
        browsers: { chromium, webkit }, by: values.by,
      }, closers, line => { if (!stopping) console.log(line) })
      await closeAll(closers)
      for (const { name, pass, detail } of numbers.checks) console.log(`${pass ? 'pass' : 'FAIL'}  ${name}${pass || !detail ? '' : `: ${detail}`}`)
      console.log(`${numbers.seconds} s, load ${numbers.load[0]}${folder ? `, everything is in ${folder}` : ''}`)
      if (numbers.checks.some(({ pass }) => !pass)) failed = true
    }
    await stop(failed ? 1 : 0)
  } catch (error) {
    if (stopping) return // Everything is being closed under the game's feet.
    console.error(error instanceof NoPlaywright || error instanceof BadSetting ? error.message : error)
    await stop(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main()
