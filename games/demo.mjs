// A demo of a game with a painter, for whoever wants to see it on the real TV without anybody in front of it. It's armed like a
// measuring of the stage (stage-plan.mjs): the next time the signed TV opens, it's this, once, and then the photos are back.
//
//   createDemo({ plan, module, over(word), ... }) -> { start(), stop(), hub, show }      the last two from start() on
//
// It has a room of its own that no phone, page or evening can find, and everything in it is what a family evening has: the room, the
// live world, the game's rules, its painter in Chrome, the video and the cues. Only whoever plays is made up: the game's own
// `demo`, which its rules.mjs exports. They come in where a camera's numbers come in, and see what the TV shows, as late as it
// says. So there's no camera, no phone and no picture of anybody, and nothing is kept: the room and its points go with it.
//
// over(word), once: 'done' after the result, 'late' after MOST_MS, 'broken' after an error, or 'closed'. stop() says how it went in one line of words
// and numbers. How the run was on both pages is in the lines that show.mjs has for every run.

import { EventEmitter } from 'node:events'
import { createIntent } from './camera/intent.mjs'
import { STEP_MS } from './live/world.mjs'
import { PEOPLE, newCamera } from './made-up-body.mjs'
import { createGames } from './registry.mjs'
import { createRoom } from './room.mjs'
import { changeSettings, defaultSettings } from './settings.mjs'
import { createShow } from './show.mjs'
import { launchStageChrome } from './stage-chrome.mjs'
import { createRoomHub } from './stream.mjs'

// With a video only at the last moment there's still time for all of it: about 80 s from there to the end of the card.
export const MOST_MS = 105_000
const TITLE_MS = 4_500 // Long enough to see the still become the video. Without one they begin a moment before the title is over by itself.
const TITLE_MOST_MS = 5_000
const CARD_MS = 5_000
const VIDEO_MS = 20_000 // The TV has said by then that it shows the video, or there's no demo. The first Chrome in hours needs ten of them.
const CAMERA_AGE_MS = 150 // How old a body is when a camera's page has sent it.
const TOKEN = 'de'.repeat(32)

export function createDemo({ plan, module, content, now, random, report, over, sseHeaders, local, showOptions = {} }) {
  const { show: id, people, pace, height, seconds, kill, holes, player } = plan
  const began = now(), since = () => Math.round(now() - began)
  const told = [], seen = { painter: null, video: null, lost: null, lostAt: null, backAt: null }
  const runners = []
  const camera = newCamera({ count: people, age: CAMERA_AGE_MS })
  let behind = 0 // How late the TV says its picture is.
  let chrome = null
  let ended = null
  let show = null, hub = null, connectionId = null, timer = null
  let newest = null
  let n = 0, step = null, stepAt = 0, hereAt = -Infinity

  const room = () => hub?.getRoom()?.getState(), game = () => room()?.game?.state
  const must = result => { if (!result?.ok) throw new Error(`The demo's room said no: ${result?.code}`); return result }

  const launch = async options => {
    const browser = await (showOptions.launch ?? launchStageChrome)(options)
    chrome = browser?.child ?? null
    return browser
  }

  // It may throw at any point. What there is by then is gone with stop().
  function start() {
    const mine = createShow({ modules: [module], height, local, holes, player, ...showOptions, launch, report(line) {
      report(line)
      if (line.includes(':ready:')) seen.painter = since()
      // Until the TV has shown its video there's nothing to look at. What's lost later is for the canvas, as in any game.
      else if (seen.video === null && /:(chrome-unavailable|chrome-gone|painter-error)$/.test(line)) end('broken')
    } })
    show = { ...mine, said(body) {
      const isHeard = mine.said(body)
      if (isHeard && body.delay !== undefined) told.push(behind = body.delay)
      if (isHeard && body.word === 'shown') { seen.video ??= since(); if (seen.lost) seen.backAt ??= since() }
      else if (body?.word && seen.video !== null) { seen.lost ??= body.word; seen.lostAt ??= since() }
      return isHeard
    } }
    hub = createRoomHub({ now, random, report, sseHeaders, show, onRoomClosed: () => end('closed') })

    const games = createGames({ modules: [module], packs: content.packsById })
    const settings = Object.entries(module.rules.demo.settings(plan))
      .reduce((all, [key, value]) => changeSettings(games, all, { game: id, key, value }) ?? all, defaultSettings(games))
    hub.setRoom(createRoom({ now: now(), random, packs: content.packs, avatars: content.avatars, settings, modules: [module], onProblem: () => report(`gamesDemo:${id}:problem`) }))

    // A phone without a page, as far as the room knows.
    const page = Object.assign(new EventEmitter(), { writableLength: 0, destroyed: false, writableEnded: false,
      writeHead() {}, flushHeaders() {}, write: () => true, end() { page.writableEnded = true }, destroy() { page.destroyed = true } })
    const { code, avatars } = room()
    must(hub.join(TOKEN, code, avatars[0]))
    connectionId = must(hub.openPlayerStream(TOKEN, new EventEmitter(), page)).connectionId
    hub.letFarIn({ watching: () => true, picture: (_, json) => { newest = JSON.parse(json) }, published() {}, newRoom() {}, newPhone() {}, newTv() {}, note: () => false, wave: () => ({ ok: false, code: 'not-now' }) })
    must(hub.playerCommand(TOKEN, connectionId, { type: 'start-game', game: id, stage: room().stageNumber }))
    step = game()?.step ?? null // The title's time runs from here, however late the first look is.
    stepAt = now()
    for (let place = 0; place < people; place++) runners.push({ play: module.rules.demo.player({ ...plan, place }), cue: createIntent(), isUp: false })
    // Whatever is wrong with a demo ends the demo, and nothing else.
    timer = setInterval(() => { try { look() } catch { end('broken') } }, 33)
  }

  // What a camera's page does thirty times a second.
  function look() {
    const state = game(), round = room()?.stageNumber
    if (since() >= MOST_MS) return end(state?.step === 'rest' ? 'done' : 'late') // Only a computer that is far behind gets here.
    if (seen.video === null && since() >= VIDEO_MS) return end('broken')
    if (!state) return end('broken') // The game is gone from its room.
    if (now() - hereAt > 2_000) { hereAt = now(); hub.here(TOKEN, connectionId) }
    if (state.step !== step) { step = state.step; stepAt = now() }
    const ms = now() - stepAt
    if (step === 'camera' || (step === 'ready' && ms >= (seen.video === null ? TITLE_MOST_MS : TITLE_MS))) {
      hub.playerCommand(TOKEN, connectionId, { type: 'act', stage: round, action: 'camera', fields: { on: 'yes' } })
    }
    if (step === 'rest' && ms >= CARD_MS) return end('done')
    if (!['meet', 'play', 'rest'].includes(step)) return
    const numbers = step === 'play' && newest?.r === round && newest.f[0] === 2 ? newest.f : null
    const clock = (numbers?.[1][0] ?? 0) * STEP_MS
    if (kill !== null && chrome && clock >= kill * 1000) { chrome.kill('SIGKILL'); chrome = null }
    // They step into their spot when the video is there, so no run begins without it.
    const poses = runners.map(one => (numbers ? one.play(numbers, clock, CAMERA_AGE_MS + behind) : seen.video === null ? null : PEOPLE.stand()))
    const [x = 0, y = 0] = runners.map((one, i) => {
      const { side = 0, duck = 0, jump = 0, left = 0, right = 0 } = poses[i] ?? {}, isUp = jump > 0
      const cue = numbers ? one.cue({ sign: 0, side: side * 100, crouch: duck * 100, left: left * 95, right: right * 95, jump: isUp && !one.isUp }, now() - CAMERA_AGE_MS) : 0
      one.isUp = isUp
      return cue
    })
    hub.input(TOKEN, connectionId, { round, n: ++n, x, y, button: 0, more: camera(...poses) })
  }
  function end(word) {
    if (ended) return
    ended = word
    over(word)
  }

  // One thing that can't be cleared away never keeps the others.
  async function clear() {
    clearInterval(timer)
    const wrong = []
    for (const part of [sayHow, () => hub?.destroy(), () => show?.close()]) try { await part() } catch (error) { wrong.push(error) }
    if (wrong.length) throw wrong[0]
  }

  function sayHow() {
    const how = ended ?? 'left'
    ended = how
    const score = game()?.results?.at(-1)?.score ?? 0, sorted = told.sort((a, b) => a - b)
    const delay = sorted.length ? `told=${sorted[sorted.length >> 1]}:toldMost=${sorted.at(-1)}` : 'told=none'
    report(`gamesDemo:${id}:${how}:ms=${since()}:people=${people}:height=${height}:painter=${seen.painter ?? 'none'}:video=${seen.video ?? 'none'}:${delay}` +
      `:lost=${seen.lost ?? 'no'}${seen.lost ? `:lostAt=${seen.lostAt}:backAt=${seen.backAt ?? 'never'}` : ''}:score=${score}`)
  }

  let stopping = null
  const stop = (word = null) => { ended ??= word; return stopping ??= clear() }
  return { start, stop, get hub() { return hub }, get show() { return show } }
}
