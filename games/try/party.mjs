// One room with its TV and its phones, and everybody in it, for as many games as you like:
//
//   const party = await openParty(options, closers, say)
//   await party.play('fake', { seconds: 300 })     one whole game, up to the results. Returns what came of it
//   await party.end()                              back to the photos with the remote, as at the end of an evening
//
// `closers` gets everything that must be stopped, in order.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashToken } from '../http.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModules } from '../modules.mjs'
import { PHOTO_ADDRESS } from '../photo-names.mjs'
import { mulberry32 } from '../test-helpers.mjs'
import '../live/phone.js'
import { CAST, loadBot, makePerson, stepOf } from './bots.mjs'
import { makeHand, openScreen, pressAnything } from './browsers.mjs'
import { startWith } from './choose.mjs'
import { sheet, startFilm } from './film.mjs'
import { openAlbum, samplePhotos } from './photos.mjs'
import { GUESTS, openGuests } from './guests.mjs'
import { startRelay } from './relay.mjs'
import { findInFile, findPiece, findSecret, mayKnow, quote, readBytes, takeOutFiles, watchSecrets } from './secrets.mjs'
import { TV_ADDRESS, pause, startServer, until } from './server.mjs'
import { TROUBLES } from './trouble.mjs'

const ANIMALS = ['Lion', 'Bear', 'Monkey', 'Elephant', 'Rabbit', 'Frog', 'Owl', 'Penguin']
const SIZES = [[390, 844], [360, 740], [320, 568], [430, 932], [375, 667], [412, 915], [390, 844], [360, 640]]
const TITLES = { match: 'Picture Match-Up', draw: 'Draw and Guess' }

export class BadSetting extends Error {}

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

const { HafaInput } = globalThis
const FEEL = HafaInput.FEELS[HafaInput.NORMAL]
function pushed(x, y, right, down) {
  const push = Math.hypot(right, down)
  const far = push === 0 ? 0 : HafaInput.farFor(Math.min(1, push), FEEL) / push
  return [x + right * far, y + down * far]
}

// Where a thumb goes down and where it goes then. On a sliding pad the place counts, so it lands where it wants
// to be, and on any other pad the middle is where it lands. A new phone is at Normal (games/live/phone.js).
export function thumbOnPad(box, wish, slide) {
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  if (!slide) return [[x, y], pushed(x, y, wish.x, wish.y ?? 0)]
  const at = [x + Math.max(-1, Math.min(1, wish.x)) * Math.min(box.width / 2 - 1, box.width / 2 / FEEL.wide), y]
  return [at, at]
}

// The room is "playing" during the how-to too, but the game isn't yet.
const isPlaying = state => state.status === 'playing' && state.game?.stage !== 'how-to'
const gameState = state => (state.game ? state.game.state ?? state.game : null)

// The points somebody got just now, against what the bot worked out. Also in the middle of a round.
export function wrongPoints(bot, before, after) {
  const changes = after.players.flatMap(seat => {
    const old = before.players.find(({ id }) => id === seat.id)
    return old ? [[seat.id, seat.score - old.score]] : []
  })
  if (!bot.points || (after.stageNumber === before.stageNumber && changes.every(([, got]) => got === 0))) return []
  const due = bot.points(gameState(after), gameState(before))
  if (due === undefined) return []
  return changes.filter(([id, got]) => got !== (due?.[id] ?? 0))
    .map(([id, got]) => `at stage ${after.stageNumber} ${id} should get ${due?.[id] ?? 0} and got ${got}`)
}

// Three presses of one button in one stage without one that was taken, whatever they chose: then it says so and
// they stop. Somebody who chooses again after a refusal is still refused.
export function countRefusals() {
  let at = null
  let refused = new Map()
  const of = (stage, action) => {
    if (stage !== at) [at, refused] = [stage, new Map()]
    return refused.get(action) ?? 0
  }
  return {
    now: (stage, action) => of(stage, action) >= 3,
    after(stage, action, answers) {
      const count = answers.some(({ ok }) => ok) ? 0 : of(stage, action) + 1
      refused.set(action, count)
      if (count !== 3) return null
      return answers.length > 0 ? `it was refused: ${answers.at(-1).code}` : 'nothing happened'
    },
  }
}

export async function openParty(options, closers, say = () => {}) {
  const { players, browsers } = options
  const random = mulberry32(options.seed * 7_919)
  // The sample games are only on the wall when one of them is played.
  const folders = options.samples ? [MODULES_DIR, SAMPLES_DIR] : [MODULES_DIR]
  const { modules, rejected } = await gameList(folders)
  const samples = await samplePhotos(folders)
  let album = null
  if (samples.list.length > 0 && !options.noPhotos) {
    const home = mkdtempSync(join(tmpdir(), 'hafa-try-photos-'))
    closers.push(() => rmSync(home, { recursive: true, force: true }))
    const studio = await browsers.chromium.newPage()
    album = await openAlbum(studio, samples, join(home, 'photos'))
    closers.push(album.close)
    await studio.close()
  }
  const screens = []
  const phones = []
  let game = null // The one that's played: what it wants to hear about every change.

  const server = await startServer({
    moduleDirs: folders,
    photosDir: album?.folder, cameraDir: options.cameraDir,
    random: mulberry32(options.seed * 104_729),
    onChange: change => game?.(change),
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
  // Every picture the TV was sent, which one it was, and what the round had come to by then.
  const sentPhotos = []
  const lostPhotos = [] // The answers for a picture that stayed on the TV without coming.
  let noMirror = 0 // Now and then one is replaced while the TV asks. So many in a row, and it never sees any.
  tv.page.on('response', async response => {
    if (new URL(response.url()).pathname.startsWith('/mirror/')) {
      noMirror = response.status() === 200 ? 0 : noMirror + 1
      if (noMirror === 10) lostPhotos.push(response.status())
      return
    }
    if (!PHOTO_ADDRESS.test(new URL(response.url()).pathname)) return
    if (response.status() !== 200) {
      await pause(500)
      const still = await tv.page.evaluate(src => [...document.images].some(image => image.src === src), response.url()).catch(() => false)
      if (still) lostPhotos.push(response.status())
      return
    }
    const { photoId, photoStep } = room.view({ role: 'tv' }).panel ?? {}
    const picture = album?.which(await response.body().catch(() => Buffer.alloc(0)))
    if (picture) sentPhotos.push({ ...picture, early: picture.id === photoId && picture.step > photoStep })
  })
  await until(async () => await tv.showing() === 'lobby', 'the TV to show the code')

  const code = room.getState().code
  async function sitDown() {
    const i = phones.filter(({ isFar }) => !isFar).length
    if (i >= ANIMALS.length) throw new Error('there are only 8 phones')
    const name = ANIMALS[i]
    const [width, height] = SIZES[i]
    const webkit = Boolean(browsers.webkit) && i === (options.players > 1 ? 1 : 0)
    const relay = await newRelay(name, `127.0.0.${11 + i}`, server.guestPort)
    relay.set({ delayMs: options.slow, jitterMs: options.slow / 2, dropEveryMs: options.drops * 1_000 })
    const phone = await openScreen(webkit ? browsers.webkit : browsers.chromium, {
      name, relay, url: `${server.phoneUrl}#${code}`, width, height, webkit,
      theme: i % 2 === 0 ? 'light' : 'dark', // Every film has both, side by side.
    })
    closers.push(() => phone.context.close())
    phone.person = makePerson(options.types[i] ?? CAST[i], random)
    phone.hand = makeHand(phone, phone.person, pause)
    await phone.page.getByRole('button', { name, exact: true }).tap()
    // "Who's playing?" A tap right after the animal's own isn't an answer yet.
    await until(async () => {
      if (!['avatar-pick', 'loading', 'code-entry'].includes(await phone.showing())) return true
      await phone.page.evaluate(() => { document.querySelector('.btn-who')?.click() })
      return false
    }, `${name} to be let in`)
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
  for (let i = 0; i < players; i++) await sitDown()
  let far = null
  if (options.far > 0) {
    far = await openGuests({ server, tv, modules, closers })
    for (const [i, one] of GUESTS.slice(0, options.far).entries()) {
      const webkit = Boolean(browsers.webkit) && i === 0
      const guest = await far.come(webkit ? browsers.webkit : browsers.chromium, { ...one, webkit })
      guest.person = makePerson('normal', random)
      guest.hand = makeHand(guest, guest.person, pause)
      screens.push(guest)
      phones.push(guest)
    }
  }
  say(`${phones.length} phones are in: ${phones.map(({ name, person }) => `${name} (${person.typeName})`).join(', ')}`)

  // Everybody who's still at it. Somebody who was taken out has no seat, and somebody who left no page.
  const here = () => phones.filter(phone => phone.seat() && !phone.gone)

  // What everybody sees at this moment.
  async function photograph(into) {
    mkdirSync(into, { recursive: true })
    await Promise.all(screens.filter(({ gone }) => !gone).map(async screen => {
      const bytes = await screen.page.screenshot({ timeout: 8_000, animations: 'allow', caret: 'initial' }).catch(() => null)
      if (bytes) writeFileSync(join(into, `${screen.name.toLowerCase()}.png`), bytes)
    }))
  }

  // The same person again after they closed the page.
  async function comeBack(phone) {
    phone.page = await phone.open()
    phone.gone = false
    phone.busy = false
    await until(() => phone.seat()?.connected, `${phone.name} to be back`, 15_000)
  }

  const films = []
  // Puts the films together, after the last game.
  async function makeFilms() {
    while (films.length > 0) await films.shift()()
  }

  async function play(gameId, { seconds, folder = null, trouble = null, set = {}, by = null, again = false, canFilm = options.canFilm }) {
    const bot = await loadBot(gameId)
    const module = modules.find(({ manifest }) => manifest.id === gameId) ?? null
    if (!module && !TITLES[gameId]) {
      const why = rejected.find(({ id }) => id === gameId)
      throw new Error(why ? `${gameId} doesn't load: ${why.reason}` : `There is no game "${gameId}"`)
    }
    const title = module?.manifest.title ?? TITLES[gameId]

    sentPhotos.length = 0
    lostPhotos.length = 0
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
    const gotBefore = new Map(phones.map(phone => [phone, phone.relay.chunks.length]))
    const lengths = () => new Map(screens.map(screen => [screen.name, screen.relay.chunks.length]))
    const watch = watchSecrets(state => bot.secrets?.(state) ?? [], lengths)

    function labelOf(state) {
      if (state.status !== 'playing') return state.status
      const view = server.room().view({ role: 'tv' })
      if (view.stage !== 'playing') return view.stage
      return stepOf(bot, view.panel)
    }

    function onChange({ before, after, command, result }) {
      if (after.game !== before.game || after.status !== before.status) watch.see(isPlaying(after) ? gameState(after) : null)
      if (command.type !== 'tick' && command.tokenHash) {
        const { tokenHash, type, stage, action, fields, choice } = command
        commands.push({
          at: Date.now(), who: before.players.find(seat => seat.tokenHash === tokenHash)?.id ?? null,
          type, stage, action, fields: fields ?? choice, ok: result.ok, status: result.status, code: result.code ?? null, changed: after.game !== before.game,
        })
      }
      if (after.stageNumber !== before.stageNumber) stages.push({ stage: after.stageNumber, at: Date.now(), label: null })
      if (isPlaying(before) && isPlaying(after)) wrongPoints(bot, before, after).forEach(text => badPoints.add(text))
      if (['connect', 'disconnect'].includes(command.type) && after.stageNumber === before.stageNumber) {
        for (const seat of after.players) {
          const old = before.players.find(({ id }) => id === seat.id)
          if (old && seat.score !== old.score) badPoints.add(`${seat.id} went from ${old.score} to ${seat.score} on ${command.type}`)
        }
      }
      if (isPlaying(before) && after.status !== 'playing') over = { at: Date.now(), reason: after.lastResult?.endReason ?? after.status }
    }
    game = onChange

    // Nobody brings what they were thinking from one game into the next.
    for (const phone of phones) {
      phone.person = makePerson(phone.person.typeName, random)
      phone.hand = makeHand(phone, phone.person, pause)
      phone.busy = false
    }

    // --- Film and pictures ---
    let film = null
    if (folder && canFilm) {
      film = startFilm(screens.filter(({ gone }) => !gone), join(folder, '.reels'))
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

    // --- Start ---
    await pause(film ? 1_200 : 0)
    await startWith({ by, again, server, room, tv, crown: phones.find(({ id }) => id === room.getState().hostId) ?? phones[0], gameId, title, set, BadSetting, module, check, takePictures, say })
    await until(() => isPlaying(room.getState()), `${title} to start`, 20_000)
    const startedAt = Date.now()
    say(`${title} has started`)

    // --- Everybody plays ---
    let playing = true
    const isOn = () => playing && server.room() === room && isPlaying(room.getState())

    async function live(phone) {
      const { person, hand } = phone
      const isStuck = countRefusals()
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
          if (isStuck.now(stage, choice[0])) continue
          const before = commands.length
          await bot.press(hand, ...choice, view.panel ?? view)
          const theirs = () => commands.slice(before).filter(({ who, action, type }) => who === phone.id && (action ?? type) === choice[0])
          await until(() => !onIt() || theirs().length > 0, 'an answer', 2_500).catch(() => {})
          if (!onIt() && theirs().length === 0) continue // Too late, and that's nobody's fault.
          const stuck = isStuck.after(stage, choice[0], theirs())
          if (stuck) problems.push(`${phone.name} pressed ${choice[0]} three times at "${labelOf(room.getState())}" and ${stuck}`)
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
          // A round can end between the two questions. Then the pad is gone, and waiting for the next one is no failure.
          const box = free && await pad.count() > 0 ? await pad.boundingBox({ timeout: 500 }).catch(() => null) : null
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
    const lives = here().map(play)
    const stock = Promise.all([takeStock(), isLive ? watchTv() : null])
    const context = {
      room, server, tv, check, say, album,
      phones: here().filter(({ isFar }) => !isFar), // Troubles are for phones at home: a guest has no relay to cut, and no EventSource.
      isOn, film, commands, stages, isLive,
      hasPoints: module?.manifest.points !== false,
      // Grows as long as the game goes on. A live round is one long stage, so there the steps on the TV count too.
      progress: () => room.getState().stageNumber * 1e6 + (picture.stage === room.getState().stageNumber ? picture.step : 0),
      // Has this phone done anything that counted since then?
      didSince: (phone, since) => phone.steeredAt >= since || commands.some(({ who, ok, at, type }) =>
        who === phone.id && ok && at >= since && !['connect', 'disconnect'].includes(type)),
      async join() {
        const phone = await sitDown()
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
      const on = await Promise.all(here().map(async phone => [phone.name, await phone.showing()]))
      const wrong = on.filter(([, showing]) => showing !== 'results')
      check('every phone shows the results', wrong.length === 0, wrong.map(([name, showing]) => `${name} shows "${showing}"`).join(', '))
      const onTv = await tv.showing()
      check('the TV shows the results', onTv === 'results', `it shows "${onTv}"`)
      await takePictures('results', room.getState().stageNumber, 0)
    }
    playing = false
    await Promise.all([...lives, stock])

    if (film) {
      const make = await film.stop()
      films.push(() => make(join(folder, 'film.mp4')))
    }
    const standings = room.getState().players.map(({ id, score }) => ({ id, name: phones.find(phone => phone.id === id)?.name, points: module?.manifest.points === false ? null : score }))
      .sort((a, b) => b.points - a.points)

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
        if (mayKnow(secret, screen === tv ? 'tv' : screen.id, screen.isFar)) continue
        const chunks = sentBy.get(screen.name)
        const during = chunks.slice(from.get(screen.name) ?? 0, to.get(screen.name))
        const sent = readBytes(during.map(chunk => (rest.get(chunk) ?? chunk.bytes).toString('utf8')).join(''))
        const found = findSecret(secret, sent, new Set(texts))
        if (found) {
          const text = `${screen.name} was sent ${found}${secret.text ? ` of "${secret.text}"` : ''}`
          leaks.add(text)
          say(`  ${text}: ${quote(secret, sent) ?? 'packed up'}`)
        }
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
    for (const guest of here().filter(({ isFar }) => isFar)) {
      check(`what ${guest.name} got from far away was looked at`, guest.relay.chunks.length > gotBefore.get(guest), 'nothing was heard on that line')
    }
    if (bot.secrets) check('no secret was sent too early', leaks.size === 0, [...leaks].slice(0, 6).join('; '))

    if (module?.manifest.needs?.includes('photos')) {
      check('the TV shows the photos', sentPhotos.length > 0 && lostPhotos.length === 0, sentPhotos.length > 0 ? `some never came: ${lostPhotos.join(', ')}` : 'it was sent none')
      const early = sentPhotos.filter(photo => photo.early)
      check('the TV gets no photo sharper than the round has come to', early.length === 0, early.map(({ id, step }) => `${id} at step ${step}`).join(', '))
    }
    if (bot.points || badPoints.size > 0) check('the points add up', badPoints.size === 0, [...badPoints].slice(0, 4).join('; '))

    const logs = await Promise.all(screens.map(screen => screen.log()))
    const errors = screens.flatMap(screen => screen.errors.splice(0).map(text => `${screen.name}: ${text.split('\n')[0]}`))
    check('no page had an error', errors.length === 0, [...new Set(errors)].slice(0, 5).join('; '))
    // Somebody who was taken out is told so with a 4xx, and that's right.
    const bad = screens.flatMap(screen => {
      const list = screen.bad.splice(0)
      return screen !== tv && !screen.seat() ? [] : list.map(text => `${screen.name} ${text}`)
    })
    check('no page asked for something that is not there', bad.length === 0, [...new Set(bad)].slice(0, 5).join('; '))
    const nonsense = commands.filter(({ status }) => status === 400).map(({ who, type, action, code }) => `${who} ${action ?? type}: ${code}`)
    check('no button sent something the game does not know', nonsense.length === 0, [...new Set(nonsense)].slice(0, 5).join('; '))
    const trouble500 = server.reports.splice(0).filter(report => !/duplicate-id/.test(report) && /Problem|Oversized|Rejected|Failed/.test(report))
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
        ...(screen.phone ? { theme: screen.theme } : {}),
        bytesSent: screen.relay.chunks.reduce((sum, { bytes }) => sum + bytes.length, 0),
        answers: screen.answers,
        ...(screen.phone ? { fingerToChangeMs: spread(logs[i]?.taps ?? []) } : {}),
        frozenMs: spread((logs[i]?.freezes ?? []).filter(({ at }) => at > startedAt).map(({ ms }) => ms)),
        memoryMB: logs[i]?.memory ? round(logs[i].memory / 1e6) : null,
        ...(screen.relay.drops ? { linesDropped: screen.relay.drops } : {}),
      })),
      ...(sentPhotos.length > 0 ? { photosShown: new Set(sentPhotos.map(({ id }) => id)).size, photoFiles: sentPhotos.length } : {}),
      film: null,
    }
    if (folder) writeFileSync(join(folder, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`)
    game = null
    return numbers
  }

  // --- Back to the photos with the remote, as somebody does at the end of the evening ---
  async function end(check) {
    // Back is the way there. During a game it asks first, and it may only close the settings
    // or lead from "Another game" to the results.
    const asked = () => tv.page.evaluate(() => document.getElementById('end-modal')?.hidden === false).catch(() => false)
    const isOver = () => server.daemon.messages.some(({ type }) => type === 'finish')
    for (let presses = 0; presses < 4 && !await asked() && !isOver(); presses++) {
      await tv.page.keyboard.press('Escape')
      await pause(700)
    }
    for (const key of await asked() ? ['ArrowRight', 'ArrowRight', 'Enter'] : []) {
      await tv.page.keyboard.press(key)
      await pause(250)
    }
    const finished = await until(isOver, 'the photos', 5_000).then(() => true, () => false)
    check('Back on the remote goes to the photos', finished, 'the TV service never heard "finish"')
    await pause(300)
  }

  return { server, room, tv, album, phones, screens, modules, far, here, sitDown, comeBack, photograph, play, end, makeFilms }
}
