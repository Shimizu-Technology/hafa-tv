// Plays a whole game with the real server, the real TV page and real phone pages, films it, and says what
// went wrong.
//
//   node games/try/play.mjs sample-secret --players 5 --seconds 120 --film out/
//
//   --players 5         people, from the game's fewest up to 8
//   --seconds 120       a game that isn't over by then has failed
//   --film out/         where the film, pictures and numbers go (nothing is filmed without it)
//   --trouble lock      lock, off-wifi, reload, second-tab, leaver, latecomer, tv-stops-reading, or all
//   --webkit            one phone in WebKit, the browser engine of an iPhone
//   --seed 7            the same people choosing the same way (the clock is still real)
//   --slow 80           every phone's line this many ms late, with half as much again now and then
//   --drops 20          every phone loses its connections every 20 s
//   --set rounds=one    a setting of the game: repeat it for more
//   --tv 1920x1080      the size of the TV (1280x720)
//   --every-stage       pictures of every single stage, not only the first two of each kind
//   --types good,slow   who plays, in order: normal, good, slow, wanders, little
//
// Stops everything it started, also after a crash or Ctrl-C.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, setPriority } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { hashToken } from '../http.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { mulberry32 } from '../test-helpers.mjs'
import { CAST, TYPES, loadBot, makePerson, stepOf } from './bots.mjs'
import { NoPlaywright, makeHand, openBrowser, openScreen, pressAnything } from './browsers.mjs'
import { hasFfmpeg, sheet, startFilm } from './film.mjs'
import { startRelay } from './relay.mjs'
import { withPhotos } from './photos.mjs'
import { findInFile, findPiece, findSecret, mayKnow, readBytes, takeOutFiles, watchSecrets } from './secrets.mjs'
import { TV_ADDRESS, pause, startServer, until } from './server.mjs'
import { TROUBLES } from './trouble.mjs'

const ANIMALS = ['Lion', 'Bear', 'Monkey', 'Elephant', 'Rabbit', 'Frog', 'Owl', 'Penguin']
const SIZES = [[390, 844], [360, 740], [320, 568], [430, 932], [375, 667], [412, 915], [390, 844], [360, 640]]
const TITLES = { match: 'Picture Match-Up', draw: 'Draw and Guess' }

class BadSetting extends Error {}

const round = n => Math.round(n)
function spread(list) {
  if (list.length === 0) return null
  const sorted = [...list].sort((a, b) => a - b)
  const at = share => round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))])
  return { count: sorted.length, half: at(0.5), nearlyAll: at(0.95), most: round(sorted.at(-1)) }
}

export async function gameList(dirs = [MODULES_DIR, SAMPLES_DIR]) {
  const { modules, rejected } = await loadModules(dirs)
  return { modules, rejected, ids: ['match', 'draw', ...modules.map(({ manifest }) => manifest.id)] }
}

// Where a thumb goes down and where it goes then. On a sliding pad the place counts, so it lands where it wants
// to be, and games/live/phone.js stretches the way by 1.15. On any other pad the middle is where it lands.
export function thumbOnPad(box, wish, slide) {
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  if (!slide) return [[x, y], [x + wish.x * 60, y + (wish.y ?? 0) * 60]]
  const at = [x + Math.max(-1, Math.min(1, wish.x)) * (box.width / 2 / 1.15), y]
  return [at, at]
}

// One game from an empty room to End game. `closers` gets everything that must be stopped, in order.
export async function playGame(gameId, options, closers, say = () => {}) {
  const { players, seconds, folder = null, trouble = null, browsers } = options
  const random = mulberry32(options.seed * 7_919)
  const bot = await loadBot(gameId)
  const { dirs, close } = await withPhotos([MODULES_DIR, SAMPLES_DIR])
  closers.push(close)
  const { modules, rejected } = await gameList(dirs)
  const module = modules.find(({ manifest }) => manifest.id === gameId) ?? null
  if (!module && !TITLES[gameId]) {
    const why = rejected.find(({ id }) => id === gameId)
    throw new Error(why ? `${gameId} doesn't load: ${why.reason}` : `There is no game "${gameId}"`)
  }
  const title = module?.manifest.title ?? TITLES[gameId]

  const checks = []
  const check = (name, pass, detail = '') => {
    checks.push({ name, pass: Boolean(pass), detail: pass ? '' : detail })
    if (!pass) say(`  ✗ ${name}: ${detail}`)
  }
  const problems = [] // What people ran into: a button that wasn't there, a tap that did nothing.
  const commands = [] // Every command a player sent, and whether it changed anything.
  const stages = [] // { label, stage, at }
  const badPoints = new Set()
  let over = null

  // --- The secrets, marked the moment the state changes and before anything about it is sent ---
  const screens = []
  const lengths = () => new Map(screens.map(screen => [screen.name, screen.relay.chunks.length]))
  const watch = watchSecrets(state => bot.secrets?.(state) ?? [], lengths)
  const gameState = state => (state.game ? state.game.state ?? state.game : null)

  function labelOf(state) {
    if (state.status !== 'playing') return state.status
    const view = server.room().view({ role: 'tv' })
    if (view.stage !== 'playing') return view.stage
    return stepOf(bot, view.panel)
  }

  const server = await startServer({
    moduleDirs: dirs,
    random: mulberry32(options.seed * 104_729),
    onChange({ before, after, command, result }) {
      if (after.game !== before.game || after.status !== before.status) watch.see(after.status === 'playing' ? gameState(after) : null)
      if (command.type !== 'tick' && command.tokenHash) {
        const { tokenHash, type, stage, action, fields, choice } = command
        commands.push({
          at: Date.now(), who: before.players.find(seat => seat.tokenHash === tokenHash)?.id ?? null,
          type, stage, action, fields: fields ?? choice, ok: result.ok, code: result.code ?? null, changed: after.game !== before.game,
        })
      }
      if (after.stageNumber !== before.stageNumber) stages.push({ stage: after.stageNumber, at: Date.now(), label: null })
      if (before.status === 'playing' && after.status === 'playing' && after.stageNumber !== before.stageNumber) {
        const due = bot.points?.(gameState(after)) ?? null
        for (const seat of after.players) {
          const old = before.players.find(({ id }) => id === seat.id)
          if (due && old && seat.score - old.score !== (due[seat.id] ?? 0)) {
            badPoints.add(`at stage ${after.stageNumber} ${seat.id} should get ${due[seat.id] ?? 0} and got ${seat.score - old.score}`)
          }
        }
      }
      if (['connect', 'disconnect'].includes(command.type) && after.stageNumber === before.stageNumber) {
        for (const seat of after.players) {
          const old = before.players.find(({ id }) => id === seat.id)
          if (old && seat.score !== old.score) badPoints.add(`${seat.id} went from ${old.score} to ${seat.score} on ${command.type}`)
        }
      }
      if (before.status === 'playing' && after.status === 'results') over = { at: Date.now(), reason: after.lastResult.endReason }
    },
  })
  closers.push(() => server.close())

  // --- Everybody comes in ---
  const [tvWidth, tvHeight] = options.tv
  const newRelay = async (name, address, to) => {
    const relay = await startRelay({ name, address, to, random })
    closers.push(() => relay.close())
    return relay
  }
  await server.openTv()
  const tv = await openScreen(browsers.chromium, {
    name: 'TV', relay: await newRelay('TV', TV_ADDRESS, server.screenPort), url: server.tvUrl, width: tvWidth, height: tvHeight, phone: false,
  })
  closers.push(() => tv.context.close())
  screens.push(tv)
  const room = await server.matchTv()
  await until(async () => await tv.showing() === 'lobby', 'the TV to show the code')

  const code = room.getState().code
  const phones = []
  async function sitDown(i) {
    const name = ANIMALS[i]
    const [width, height] = SIZES[i]
    const webkit = Boolean(browsers.webkit) && i === (options.players > 1 ? 1 : 0)
    const relay = await newRelay(name, `127.0.0.${11 + i}`, server.guestPort)
    relay.set({ delayMs: options.slow, jitterMs: options.slow / 2, dropEveryMs: options.drops * 1_000 })
    const phone = await openScreen(webkit ? browsers.webkit : browsers.chromium, {
      name, relay, url: `${server.phoneUrl}#${code}`, width, height, webkit,
    })
    closers.push(() => phone.context.close())
    phone.person = makePerson(options.types[i] ?? CAST[i], random)
    phone.hand = makeHand(phone, phone.person, pause)
    await phone.page.getByRole('button', { name: `Join as ${name}` }).tap()
    await until(async () => !['avatar-pick', 'loading', 'code-entry'].includes(await phone.showing()), `${name} to be let in`)
    const cookie = (await phone.context.cookies()).find(({ name: key }) => key.endsWith('hafagame'))
    phone.token = hashToken(cookie.value)
    phone.seat = () => room.getState().players.find(({ tokenHash }) => tokenHash === phone.token) ?? null
    phone.id = phone.seat().id
    phone.view = () => room.view({ role: 'player', tokenHash: phone.token })
    if (phone.person.little) {
      const crown = room.getState().players.find(({ id }) => id === room.getState().hostId)
      server.hub.dispatch({ type: 'set-little', tokenHash: crown.tokenHash, targetPlayerId: phone.id, little: true })
    }
    screens.push(phone)
    phones.push(phone)
    return phone
  }
  for (let i = 0; i < players; i++) await sitDown(i)
  say(`${players} phones are in: ${phones.map(({ name, person }) => `${name} (${person.typeName})`).join(', ')}`)

  const refused = []
  for (const [key, value] of Object.entries(options.set)) {
    const result = server.hub.dispatch({ type: 'set-up', game: gameId, key, value })
    if (!result.ok) refused.push(`${key}=${value}: ${result.code}`)
  }
  if (refused.length > 0) {
    const rows = (module?.manifest.options ?? []).map(({ key, values }) => `${key}=${values.map(({ value }) => value).join('|')}`)
    throw new BadSetting(`The room refused ${refused.join(', ')}.${rows.length > 0 ? ` This game has ${rows.join(', ')}` : ''}`)
  }

  // --- Film and pictures ---
  let film = null
  if (folder && options.canFilm) {
    film = startFilm([...screens], join(folder, '.reels'))
    closers.push(() => rmSync(join(folder, '.reels'), { recursive: true, force: true }))
    await film.ready
  }
  const taken = new Map()
  let shooting = false
  async function takePictures(label, stage, waitMs = 700) {
    if (!folder || shooting) return
    const count = taken.get(label) ?? 0
    if (count >= (options.everyStage ? Infinity : 2)) return
    shooting = true
    try {
      await pause(waitMs)
      const same = () => room.getState().stageNumber === stage
      if (!same()) return
      const shots = await Promise.all(screens.filter(({ gone }) => !gone).map(screen =>
        screen.page.screenshot({ timeout: 8_000, animations: 'allow', caret: 'initial' }).then(bytes => [screen, bytes], () => null)))
      if (!same() || shots.includes(null)) return // Some screens were already on the next one.
      taken.set(label, count + 1)
      const name = `${String(stage).padStart(3, '0')}-${label}`
      const into = join(folder, 'pictures', name)
      mkdirSync(into, { recursive: true })
      const files = shots.map(([screen, bytes]) => {
        const file = join(into, `${screen.name.toLowerCase()}.png`)
        writeFileSync(file, bytes)
        return file
      })
      if (options.canFilm) await sheet(files, join(folder, 'pictures', `${name}.png`)).catch(error => problems.push(`sheet: ${error.message}`))
    } finally {
      shooting = false
    }
  }
  await takePictures('lobby', room.getState().stageNumber)

  // --- Start, the way the crown player does it ---
  await pause(film ? 1_200 : 0)
  const crown = phones[0]
  const startButton = crown.page.getByRole('button', { name: title }).first()
  if (await startButton.count() === 0) await crown.hand.tap(crown.page.getByRole('button', { name: 'More games' }))
  await crown.hand.tap(startButton)
  await until(() => room.getState().status === 'playing', `${title} to start`)
  const startedAt = Date.now()
  say(`${title} has started`)

  // --- Everybody plays ---
  let playing = true
  const isOn = () => playing && server.room() === room && room.getState().status === 'playing'

  async function live(phone) {
    const { person, hand } = phone
    let lastTry = null
    let tries = 0
    while (isOn()) {
      phone.resting = Boolean(phone.busy) // Somebody in trouble.mjs has this phone in their hands.
      await pause(120)
      if (phone.busy || !phone.seat() || !person.looking(Date.now() - startedAt)) continue
      const view = phone.view()
      if (view.status !== 'playing' || (Object.hasOwn(view, 'panel') && view.panel === null)) continue
      const stage = view.stageNumber
      const onIt = () => isOn() && !phone.busy && phone.seat() && room.getState().stageNumber === stage
      if (phone.stage !== stage) { // Something new: look at it first.
        phone.stage = stage
        const ready = Date.now() + person.paceMs(bot.pace, stepOf(bot, view.panel ?? view))
        while (Date.now() < ready && onIt()) await pause(Math.min(100, ready - Date.now()))
        continue
      }
      let choice = null
      try {
        if (!bot.found) {
          if (person.chance(0.4)) await pressAnything(hand, person)
          continue
        }
        const seats = room.getState().players
        choice = bot.choose({ view: view.panel ?? view, state: gameState(room.getState()), id: phone.id, me: person, seats })
        if (!choice) continue
        const key = JSON.stringify([stage, choice])
        tries = key === lastTry ? tries + 1 : 1
        lastTry = key
        if (tries === 4) problems.push(`${phone.name} pressed ${choice[0]} three times at "${labelOf(room.getState())}" and nothing happened`)
        if (tries > 3) continue
        const before = commands.length
        await bot.press(hand, ...choice, view.panel ?? view)
        await until(() => !onIt() || commands.slice(before).some(({ who }) => who === phone.id), 'an answer', 2_500).catch(() => {})
      } catch (error) {
        await pause(50)
        // The screen moved on while they reached for it. That happens to people too.
        if (onIt()) problems.push(`${phone.name} couldn't ${choice?.[0] ?? 'press anything'}: ${String(error.message).split('\n')[0]}`)
      }
    }
  }

  // A live game: a thumb on the pad, moved ten times a second to where the bot wants it.
  async function steer(phone) {
    const { person, hand } = phone
    let held = false
    let pressed = false
    const press = down => hand.page.evaluate(([where, type]) => {
      document.querySelector(where)?.dispatchEvent(new PointerEvent(type, { pointerId: 9, pointerType: 'touch', bubbles: true }))
    }, [bot.button, down ? 'pointerdown' : 'pointerup'])
    while (isOn()) {
      phone.resting = Boolean(phone.busy)
      await pause(100)
      const view = phone.view()
      const free = !phone.busy && phone.seat() && view.panel && person.looking(Date.now() - startedAt)
      try {
        // Between the rounds some live games have a button, like "I'm ready".
        const choice = free && bot.choose?.({ view: view.panel, state: gameState(room.getState()), id: phone.id, me: person, seats: room.getState().players })
        if (choice) {
          await bot.press(hand, ...choice, view.panel)
          await until(() => !isOn() || room.getState().stageNumber !== view.stageNumber || commands.some(({ who, stage }) => who === phone.id && stage === view.stageNumber), 'an answer', 2_500).catch(() => {})
          continue
        }
        const pad = hand.page.locator('.live-pad').first()
        const box = free && await pad.count() > 0 ? await pad.boundingBox() : null
        const wish = box && picture.stage === view.stageNumber
          ? bot.found
            ? bot.steer({ view: view.panel, state: gameState(room.getState()), ...picture, id: phone.id, me: person })
            : { x: Math.sin(Date.now() / 700 + phone.width), y: Math.cos(Date.now() / 900), down: person.chance(0.05) }
          : null
        const { mouse } = hand.page
        if (wish) {
          const [first, to] = thumbOnPad(box, wish, bot.slide)
          if (!held) {
            await mouse.move(...first)
            await mouse.down()
          }
          held = true
          await mouse.move(...to)
        } else if (held) {
          await mouse.up()
          held = false
        }
        if (bot.button && Boolean(wish?.down) !== pressed) await press(pressed = !pressed)
      } catch (error) {
        if (isOn() && !phone.busy && phone.seat()) problems.push(`${phone.name} couldn't steer: ${String(error.message).split('\n')[0]}`)
      }
    }
  }

  // What everybody sees on the TV of a live round.
  let picture = { stage: null, step: null, scene: null, frame: null }
  async function watchTv() {
    while (isOn()) {
      picture = await tv.page.evaluate(() => window.__try.live).catch(() => picture)
      await pause(100)
    }
  }

  async function takeStock() {
    let seen = 0
    while (playing) {
      if (stages.length > seen && server.room() === room) {
        seen = stages.length
        const latest = stages.at(-1)
        latest.label = labelOf(room.getState())
        say(`  ${((latest.at - startedAt) / 1_000).toFixed(1).padStart(6)} s  ${latest.label}`)
        await takePictures(latest.label, latest.stage)
      }
      await pause(40)
    }
  }

  let lag = 0
  let lastBeat = performance.now()
  const beat = setInterval(() => {
    lag = Math.max(lag, performance.now() - lastBeat - 100)
    lastBeat = performance.now()
  }, 100)
  closers.push(() => clearInterval(beat))

  const isLive = module?.manifest.kind === 'live'
  const play = isLive ? steer : live
  const lives = phones.map(play)
  const stock = Promise.all([takeStock(), isLive ? watchTv() : null])
  const context = {
    room, server, tv, phones, check, say, isOn, film, commands, stages, isLive,
    // Grows as long as the game goes on. A live round is one long stage, so there the steps on the TV count too.
    progress: () => room.getState().stageNumber * 1e6 + (picture.stage === room.getState().stageNumber ? picture.step : 0),
    // Has this phone done anything that counted since then?
    didSince: (phone, since) => phone.steeredAt >= since || commands.some(({ who, ok, at, type }) =>
      who === phone.id && ok && at >= since && !['connect', 'disconnect'].includes(type)),
    async join() {
      const phone = await sitDown(phones.length)
      lives.push(play(phone))
      return phone
    },
    // What this player would do now if they were right, or null.
    turnOf(phone) {
      const view = phone.view()
      if (view.status !== 'playing' || (Object.hasOwn(view, 'panel') && view.panel === null)) return null
      if (isLive) return picture.stage === view.stageNumber ? { stage: view.stageNumber } : null // A round to steer in.
      if (!bot.choose) return null
      const me = { ...phone.person, knows: () => true }
      const choice = bot.choose({ view: view.panel ?? view, state: gameState(room.getState()), id: phone.id, me, seats: room.getState().players })
      if (!choice) return null
      const [action, fields] = choice
      return { stage: view.stageNumber, action, fields, command: bot.commands?.[action]?.(fields) ?? { type: 'act', action, fields }, press: () => bot.press(phone.hand, ...choice, view.panel ?? view) }
    },
  }
  const troubled = trouble ? TROUBLES[trouble].run(context).catch(error => check(TROUBLES[trouble].what, false, String(error.message).split('\n')[0])) : null

  const timeUp = startedAt + seconds * 1_000
  while (isOn() && Date.now() < timeUp && !options.stopped?.()) await pause(100)
  const took = ((over?.at ?? Date.now()) - startedAt) / 1_000
  check('the game ends', over && over.reason !== 'problem', over ? `with "${over.reason}"` : `it was still going after ${seconds} s. Longer games need a bigger --seconds`)
  await troubled
  if (over) {
    await pause(film ? 3_000 : 900)
    const on = await Promise.all(phones.filter(phone => phone.seat() && !phone.gone).map(async phone => [phone.name, await phone.showing()]))
    const wrong = on.filter(([, showing]) => showing !== 'results')
    check('every phone shows the results', wrong.length === 0, wrong.map(([name, showing]) => `${name} shows "${showing}"`).join(', '))
  }
  playing = false
  await Promise.all([...lives, stock])

  // --- End game with the remote, as somebody does at the end of the evening ---
  const standings = room.getState().players.map(({ id, score }) => ({ id, name: phones.find(phone => phone.id === id)?.name, points: module?.manifest.points === false ? null : score }))
    .sort((a, b) => b.points - a.points)
  for (const key of ['Escape', 'ArrowRight', 'Enter']) {
    await tv.page.keyboard.press(key)
    await pause(250)
  }
  const finished = await until(() => server.daemon.messages.some(({ type }) => type === 'finish'), 'End game', 5_000).then(() => true, () => false)
  check('End game on the remote works', finished, 'the TV service never heard "finish"')
  await pause(film ? 1_500 : 300)
  const filmed = film ? await film.stop(join(folder, 'film.mp4')) : null

  // --- What was sent, and what the pages wrote down ---
  watch.see(null)
  const leaks = new Set()
  const sentBy = new Map(screens.map(screen => [screen.name, screen.relay.chunks]))
  const ownFiles = new Map([...module?.files.phone ?? [], ...module?.files.tv ?? []].map(([path, { bytes }]) => [path, bytes]))
  const pieces = new Set()
  const { files, rest } = takeOutFiles([...sentBy.values()].flat().sort((a, b) => a.at - b.at), ownFiles)
  const texts = watch.done.flatMap(({ secret }) => secret.text ?? [])
  for (const { secret, from, to } of watch.done) {
    for (const screen of screens) {
      if (mayKnow(secret, screen === tv ? 'tv' : screen.id)) continue
      const chunks = sentBy.get(screen.name)
      const during = chunks.slice(from.get(screen.name) ?? 0, to.get(screen.name))
      const sent = readBytes(during.map(chunk => (rest.get(chunk) ?? chunk.bytes).toString('utf8')).join(''))
      const found = findSecret(secret, sent, new Set(texts))
      if (found) leaks.add(`${screen.name} was sent ${found}${secret.text ? ` of "${secret.text}"` : ''}`)
      const piece = findPiece(secret, sent)
      if (piece) pieces.add(`${piece} of "${secret.text}"`)
    }
  }
  const wordsInFiles = {}
  for (const [path, bytes] of files) {
    const { found, words } = findInFile(texts, path, bytes)
    if (found.length > 0) leaks.add(`${path}, which everybody gets, has "${found.slice(0, 3).join('", "')}" in it`)
    if (words.length > 0) wordsInFiles[path] = words
  }
  if (bot.secrets) check('no secret was sent too early', leaks.size === 0, [...leaks].slice(0, 6).join('; '))

  if (bot.points || badPoints.size > 0) check('the points add up', badPoints.size === 0, [...badPoints].slice(0, 4).join('; '))

  const logs = await Promise.all(screens.map(screen => screen.log()))
  const errors = screens.flatMap(screen => screen.errors.map(text => `${screen.name}: ${text.split('\n')[0]}`))
  check('no page had an error', errors.length === 0, [...new Set(errors)].slice(0, 5).join('; '))
  const trouble500 = server.reports.filter(report => /Problem|Oversized|Rejected|Failed/.test(report))
  check('the server had no trouble', trouble500.length === 0, trouble500.join(', '))
  check('everybody could do what they wanted to', problems.length === 0, [...new Set(problems)].slice(0, 6).join('; '))

  const kinds = new Map()
  stages.forEach(({ label, at }, i) => {
    if (label === null || at < startedAt - 50) return
    const ms = (stages[i + 1]?.at ?? at) - at
    if (ms > 0) kinds.set(label, [...(kinds.get(label) ?? []), ms])
  })
  const numbers = {
    game: gameId, title, players, trouble, seed: options.seed,
    ended: over?.reason ?? null, seconds: Number(took.toFixed(1)),
    load: loadavg().map(round), serverStalledMs: round(lag),
    standings,
    checks,
    stagesMs: Object.fromEntries([...kinds].map(([label, list]) => [label, spread(list)])),
    // Ordinary words, no failure: look at them yourself.
    ...(Object.keys(wordsInFiles).length > 0 ? { wordsInFiles } : {}),
    ...(pieces.size > 0 ? { piecesSent: [...pieces] } : {}),
    refused: commands.filter(({ ok }) => !ok).reduce((all, { type, action, code: why }) => {
      const key = `${action ?? type}: ${why}`
      return { ...all, [key]: (all[key] ?? 0) + 1 }
    }, {}),
    screens: screens.map((screen, i) => ({
      name: screen.name,
      ...(screen.person ? { id: screen.id, type: screen.person.typeName } : {}),
      size: `${screen.width}x${screen.height}`,
      browser: screen.webkit ? 'WebKit' : 'Chromium',
      bytesSent: screen.relay.chunks.reduce((sum, { bytes }) => sum + bytes.length, 0),
      answers: screen.answers,
      ...(screen.phone ? { fingerToChangeMs: spread(logs[i]?.taps ?? []) } : {}),
      frozenMs: spread((logs[i]?.freezes ?? []).filter(({ at }) => at > startedAt).map(({ ms }) => ms)),
      memoryMB: logs[i]?.memory ? round(logs[i].memory / 1e6) : null,
      ...(screen.relay.drops ? { linesDropped: screen.relay.drops } : {}),
    })),
    film: filmed,
  }
  if (folder) writeFileSync(join(folder, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`)
  return numbers
}

async function closeAll(closers) {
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
      tv: { type: 'string', default: '1280x720' }, 'every-stage': { type: 'boolean', default: false }, types: { type: 'string', default: '' },
    },
  })
  const [gameId] = positionals
  const { ids } = await gameList()
  const names = values.trouble === 'all' ? Object.keys(TROUBLES) : values.trouble ? values.trouble.split(',') : [null]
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
        browsers: { chromium, webkit },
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
