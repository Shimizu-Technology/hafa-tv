// The TV's half of the live path: the player and the sounds with a clock moved by hand, then the real TV page.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startFixtureServer } from '../fixture-server.mjs'
import { SAMPLES_DIR } from '../modules.mjs'
import { openBrowser } from '../test-browser.mjs'
import { TV_LOST, TV_NUMBERS, tvSaid } from '../show.mjs'
import { HOST, startTvServer, until } from './tv-server.mjs'

// .js files here are read as modules, so run them the way a page does.
function page(file, window = {}) {
  new Function('window', readFileSync(new URL(file, import.meta.url), 'utf8'))(window)
  return window
}
const { HafaLive } = page('./tv.js')
const { HafaSound } = page('./sound.js')
const STEP = HafaLive.STEP_MS

function screen({ panel: more, options } = {}) {
  let time = 1_000
  let next = null
  const seen = { scenes: [], frames: [], draws: [], broke: [], behind: [], order: [] }
  const player = HafaLive.createPlayer({
    now: () => time, raf: run => { next = run; return 1 }, cancel: () => { next = null }, broke: error => seen.broke.push(error.message),
    behind: () => seen.behind.push(time), ...options,
  })
  const s = {
    ...seen, player,
    get time() { return time },
    paint(ms = 16) {
      time += ms
      const run = next
      next = null
      run?.()
    },
    wait(ms) { time += ms },
    asleep: () => next === null,
    picture() { const { from, to, mix } = seen.draws.at(-1); return from.x + (to.x - from.x) * mix },
  }
  player.attach({
    scene: scene => { seen.scenes.push(scene); seen.order.push('scene') },
    frame: frame => { seen.frames.push(frame.x); seen.order.push(frame.x) },
    draw: (from, to, mix, newest) => seen.draws.push({ from, to, mix, newest, at: time }),
    ...more,
  })
  return s
}

const at = (r, t) => ({ r, t, f: { x: t } })
const scene = (r, t) => ({ ...at(r, t), s: { floor: t } })

test('a throwing intent resets the player and reports the panel failure', () => {
  const s = screen({ panel: { intent() { throw new Error('bad cue') } } })
  s.player.round(3)
  s.player.scene(scene(3, 0))
  s.player.intent({ r: 3, i: [3, 0] })
  assert.deepEqual(s.broke, ['bad cue'])
  assert.ok(s.asleep())
  s.player.frame(at(3, 1))
  assert.ok(s.asleep(), 'waits for a new scene')
})

test('the picture glides between frames, every frame counts once in order, and it stays close behind', () => {
  const s = screen()
  s.player.round(3)
  s.player.scene(scene(3, 0))
  const start = s.time
  let step = 0
  let last = -1
  for (let i = 0; i < 400; i++) {
    s.paint(16)
    // 20 frames a second on a clock of 30 steps, each up to 25 ms late.
    while (start + (step + 1.5) * STEP + (step * 7 % 25) <= s.time) {
      step += step % 3 === 0 ? 1 : 2
      s.player.frame(at(3, step))
    }
    const x = s.picture()
    assert.ok(x >= last, `the picture went back from ${last} to ${x}`)
    if (i > 60) {
      const moved = x - last
      assert.ok(moved > 0.05 && moved < 1.2, `an uneven move of ${moved} steps`)
      const behind = (s.time - start) - x * STEP
      assert.ok(behind < 200, `${behind} ms behind`)
    }
    last = x
  }
  assert.deepEqual(s.frames, [...s.frames].sort((a, b) => a - b))
  assert.equal(new Set(s.frames).size, s.frames.length)
  assert.ok(s.frames.length > 100)
  assert.equal(s.scenes.length, 1)
})

// Deliver in wire order, even when a late packet holds up the ones after it.
function line(s, steps, { late = () => 0, paint = STEP / 2 } = {}) {
  const start = s.time
  let here = start
  const frames = Array.from({ length: steps }, (_, i) => {
    const t = i + 1
    here = Math.max(here, start + t * STEP + late(t))
    return { t, here }
  })
  s.player.round(1)
  s.player.scene(scene(1, 0))
  for (let next = start + paint, i = 0; next <= start + steps * STEP; next += paint) {
    while (frames[i]?.here <= next) {
      const frame = frames[i++]
      s.wait(frame.here - s.time)
      s.player.frame(at(1, frame.t))
    }
    s.paint(next - s.time)
  }
  return s.draws.map(({ from, to, mix, newest, at }) => {
    const picture = from.x + (to.x - from.x) * mix
    assert.ok(picture <= newest.x)
    return { picture, behind: at - start - picture * STEP, at: at - start }
  })
}

function glides(pictures, paint) {
  for (let i = 1; i < pictures.length; i++) {
    const moved = pictures[i].picture - pictures[i - 1].picture
    assert.ok(moved > 0 && moved <= paint / STEP * 1.25, `moved ${moved} steps at ${pictures[i].at} ms`)
  }
}

test('a steady line holds back about 45 ms on both a 60 Hz and a 30 Hz screen', () => {
  for (const paint of [STEP / 2, STEP]) {
    const pictures = line(screen(), 150, { paint }).slice(-50)
    glides(pictures, paint)
    assert.ok(pictures.every(({ behind }) => behind >= 40 && behind <= 50))
  }
})

test('0 to 40 ms of jitter raises the delay, and a steady line brings it back down slowly', () => {
  const pictures = line(screen(), 360, { late: t => t >= 30 && t < 150 ? (t % 3) * 20 : 0 })
  const during = pictures.filter(({ at }) => at > 2_000 && at < 4_900)
  glides(during, STEP / 2)
  assert.ok(during.every(({ behind }) => behind >= 72 && behind <= 90))
  const recovering = pictures.find(({ at }) => at >= 6_000)
  assert.ok(recovering.behind > 55 && recovering.behind < 85, `${recovering.behind} ms`)
  assert.ok(pictures.slice(-50).every(({ behind }) => behind <= 50))
})

test('with no line in between, a page on the same computer may be closer behind, and is so again soon after a stall', () => {
  const late = t => (t >= 60 && t < 63 ? 40 : 0), options = { leastDelay: STEP + 2, calm: 20 }
  const pictures = line(screen({ options }), 150, { late })
  const after = list => list.filter(({ at }) => at > 62 * STEP + 1_500)
  glides(pictures.slice(130), STEP / 2)
  assert.ok([...pictures.slice(30, 115), ...after(pictures)].every(({ behind }) => behind >= STEP && behind <= STEP + 6))
  assert.ok(after(line(screen({ options: { leastDelay: STEP + 2 } }), 150, { late }))[0].behind > STEP + 12, 'the TV takes its time')
})

test('packets arriving three at a time still paint smoothly on a TV with a 30 Hz paint loop', () => {
  const s = screen()
  const pictures = line(s, 180, { late: t => ((3 - t % 3) % 3) * STEP, paint: STEP }).slice(-80)
  glides(pictures, STEP)
  assert.ok(pictures.every(({ behind }) => behind >= 97 && behind <= 119))
  assert.deepEqual(s.frames, Array.from({ length: s.frames.length }, (_, i) => i))
})

test('after a 300 ms hole the player catches up in order and settles back to the steady delay', () => {
  const s = screen()
  const pictures = line(s, 330, { late: t => t === 50 ? 300 : 0 })
  for (let i = 1; i < pictures.length; i++) {
    assert.ok(pictures[i].picture >= pictures[i - 1].picture)
  }
  assert.ok(pictures.some(({ behind }) => behind > 270), 'the picture held when there was nothing to draw')
  glides(pictures.slice(-50), STEP / 2)
  assert.ok(pictures.slice(-50).every(({ behind }) => behind >= 40 && behind <= 50))
  assert.deepEqual(s.frames, Array.from({ length: s.frames.length }, (_, i) => i))
  assert.deepEqual(s.behind, [])
})

test('draw sees the newest numbers with a lone scene, ahead of interpolation, and after scene catch-up', () => {
  const s = screen()
  s.player.round(1)
  s.player.scene(scene(1, 0))
  s.paint()
  assert.equal(s.draws.at(-1).newest, s.draws.at(-1).from)
  s.player.frame(at(1, 1))
  s.player.frame(at(1, 2))
  s.paint()
  assert.equal(s.draws.at(-1).newest.x, 2)
  assert.ok(s.draws.at(-1).from.x < 2 && s.draws.at(-1).to.x < 2)
  s.wait(100 * STEP)
  s.player.scene(scene(1, 100))
  s.player.frame(at(1, 101))
  s.player.frame(at(1, 99))
  s.paint()
  assert.equal(s.draws.at(-1).newest.x, 101)
  for (let i = 0; i < 20; i++) s.paint()
  assert.equal(s.draws.at(-1).newest, s.draws.at(-1).from)
  assert.deepEqual(s.scenes, [{ floor: 0 }, { floor: 100 }])
})

test('a frame from the last round, or an older one, is never shown, however late it comes', () => {
  const s = screen()
  s.player.round(3)
  s.player.scene(scene(3, 0))
  s.player.frame(at(3, 2))
  s.paint(200)
  s.player.round(4)
  assert.ok(s.asleep())
  const { length } = s.frames
  s.player.frame(at(3, 4))
  s.player.scene(scene(3, 4))
  s.paint(50)
  assert.equal(s.frames.length, length)
  assert.equal(s.scenes.length, 1)

  s.player.frame(at(4, 2)) // Before its scene there is nothing to put it on.
  s.player.scene(scene(4, 6))
  s.player.frame(at(4, 5))
  s.player.frame(at(4, 6))
  s.player.frame(at(3, 90))
  s.player.frame(at(4, 8))
  s.player.frame(at(4, 8))
  for (let i = 0; i < 30; i++) s.paint()
  assert.deepEqual(s.frames.slice(length), [6, 8])
  assert.deepEqual(s.scenes.at(-1), { floor: 6 })
})

test('after a stop of 2 s, or a new scene in the middle, it goes on from what is true now', () => {
  const s = screen()
  s.player.round(1)
  s.player.scene(scene(1, 0))
  for (let step = 2; step <= 20; step += 2) { s.paint(2 * STEP); s.player.frame(at(1, step)) }
  for (let i = 0; i < 125; i++) s.paint()
  assert.equal(s.picture(), 20)
  // The world lost the time it stood still, so its next step comes 2 s late. The picture doesn't try to win that back.
  for (let step = 22; step <= 60; step += 2) {
    s.player.frame(at(1, step))
    for (let i = 0; i < 4; i++) s.paint(STEP / 2)
  }
  assert.ok(s.picture() > 54 && s.picture() < 60, `at ${s.picture()}`)

  for (let step = 62; step <= 72; step += 2) s.player.frame(at(1, step)) // Many at once: what each one painted counts.
  for (let i = 0; i < 60; i++) s.paint()
  assert.deepEqual(s.frames, Array.from({ length: 37 }, (_, i) => 2 * i))

  s.player.scene(scene(1, 300))
  for (let i = 0; i < 8; i++) s.paint()
  assert.deepEqual(s.scenes.at(-1), { floor: 300 })
  assert.equal(s.picture(), 300)
})

test('a scene in the middle of a round waits its turn, and its numbers come as a frame too', () => {
  const s = screen()
  s.player.round(1)
  s.player.scene(scene(1, 0))
  s.paint()
  s.player.frame(at(1, 2))
  s.player.scene(scene(1, 4)) // A crowded moment.
  s.player.frame(at(1, 6))
  s.player.scene(scene(1, 5)) // Older than what's here.
  let last = 0
  for (let i = 0; i < 40; i++) {
    s.paint()
    assert.ok(s.picture() >= last && s.picture() - last < 1.2, `from ${last} to ${s.picture()}`)
    last = s.picture()
  }
  assert.deepEqual(s.order, ['scene', 0, 2, 'scene', 4, 6])
})

test('a TV that stands still for ten seconds loses nothing that was painted', () => {
  const s = screen()
  s.player.round(1)
  s.player.scene(scene(1, 0))
  for (let step = 2; step <= 400; step += 2) { s.wait(2 * STEP); s.player.frame(at(1, step)) }
  for (let i = 0; i < 60; i++) s.paint()
  assert.deepEqual(s.frames, Array.from({ length: 201 }, (_, i) => 2 * i))
  assert.deepEqual(s.behind, [])
})

test('behind by many crowded moments, it goes to the newest one that is due and leaves out what that replaces', () => {
  for (const started of [true, false]) {
    const s = screen()
    s.player.round(1)
    s.player.scene(scene(1, 0))
    if (started) s.paint()
    const before = s.order.length
    for (let step = 2; step <= 100; step += 2) { s.wait(2 * STEP); s.player.scene(scene(1, step)) }
    for (let step = 102; step <= 120; step += 2) { s.wait(2 * STEP); s.player.frame(at(1, step)) }
    s.player.scene(scene(1, 122)) // Its moment hasn't come.
    s.paint()
    assert.deepEqual(s.scenes.slice(started ? 1 : 0), [{ floor: 100 }])
    assert.deepEqual(s.order.slice(before, before + 4), ['scene', 100, 102, 104])
    for (let i = 0; i < 20; i++) s.paint()
    assert.deepEqual(s.order.slice(-3), [120, 'scene', 122])
  }
})

test('a picture that stands still for too long is given up: it asks for a fresh start, once, and goes on from there', () => {
  const s = screen()
  s.player.round(1)
  s.player.scene(scene(1, 0))
  s.paint()
  let step = 0
  const more = () => { step += 2; s.wait(2 * STEP); (step % 4 ? s.player.scene : s.player.frame)(step % 4 ? scene(1, step) : at(1, step)) }
  while (s.behind.length === 0 && step < 10_000) more()
  const seconds = step / 30
  assert.ok(seconds > 15 && seconds < 40, `after ${seconds} s`)
  assert.ok(s.asleep())
  s.player.frame(at(1, step + 2)) // Still on its way when the page let go of the stream.
  assert.ok(s.asleep())
  assert.equal(s.behind.length, 1)
  const { length } = s.order

  s.player.scene(scene(1, step + 40))
  s.player.frame(at(1, step + 42))
  for (let i = 0; i < 20; i++) s.paint()
  assert.deepEqual(s.order.slice(length), ['scene', step + 40, step + 42])
  assert.equal(s.behind.length, 1)
})

test('with a video on the screen every frame, cue, view and the next round wait until their picture is on it, and without one nothing waits', () => {
  let glass = null
  const cues = [], views = []
  const s = screen({ panel: { glass: () => glass, intent: codes => cues.push(codes[0]) } })
  const view = (round, name) => { s.player.round(round); s.player.when(() => views.push(name)) }
  const last = () => s.frames.at(-1)
  view(1, 'run')
  s.player.scene(scene(1, 0))
  s.paint()
  assert.deepEqual(views, ['run']) // No video yet.
  glass = [1, 0]
  for (let t = 1; t <= 30; t++) s.player.frame(at(1, t))
  s.player.intent({ r: 1, t: 12, i: [3, 0] })
  s.wait(1_000) // However long it takes.
  s.paint()
  assert.equal(last(), 0)
  glass = [1, 10.5]
  s.paint()
  assert.equal(last(), 10)
  assert.equal(s.picture(), 10.5)
  assert.deepEqual(cues, [])
  glass = [1, 11.4]
  s.paint()
  assert.deepEqual(cues, [3])

  // The round is over on the Mac, and the video still shows its end.
  view(2, 'result')
  s.player.scene(scene(2, 0))
  s.player.frame(at(2, 1))
  for (const step of [20, 29.5, 30]) {
    glass = [1, step]
    s.paint()
    assert.equal(last(), Math.floor(step))
    assert.deepEqual(views, ['run'])
  }
  glass = [2, 0.5]
  s.paint()
  assert.deepEqual(views, ['run', 'result'])
  s.paint()
  assert.equal(s.scenes.length, 2)

  // The video is lost while the next round waits for it: it comes at once, and its frames by the clock again.
  view(3, 'again')
  s.player.scene(scene(3, 0))
  s.paint()
  assert.deepEqual(views, ['run', 'result'])
  assert.ok(s.player.isWaiting()) // So no key goes by it yet.
  assert.ok(s.player.ahead([2, 0.5]) >= 16)
  glass = null
  s.paint()
  s.paint()
  assert.deepEqual(views, ['run', 'result', 'again'])
  assert.equal(s.player.isWaiting(), false)
  for (let t = 1; t <= 20; t++) { s.wait(STEP / 2); s.player.frame(at(3, t)); s.paint(STEP / 2) }
  assert.ok(last() >= 15 && last() < 100, last())
  assert.deepEqual(s.broke, [])
})

test('with a speaker that is late, what happens comes that much before its picture on a video, and how late the picture is stays true', () => {
  let glass = [1, 10], early = 0
  const cues = [], s = screen({ panel: { glass: () => glass, intent: codes => cues.push(codes[0]) }, options: { early: () => early } })
  s.player.round(1)
  s.player.scene(scene(1, 0))
  for (let t = 1; t <= 30; t++) s.player.frame(at(1, t))
  s.player.intent({ r: 1, t: 14, i: [3, 0] })
  s.paint()
  const { behind } = s.player.stats()
  assert.deepEqual([s.picture(), cues], [10, []])
  early = 100 // Three steps.
  s.paint(0)
  assert.deepEqual([s.picture(), cues, s.player.stats().behind], [13, [3], behind])
  early = 2_000 // Never more than there is.
  s.paint(0)
  assert.equal(s.picture(), 30)
  // On the page's own canvas nothing may come before its picture.
  const own = screen({ panel: { glass: () => null }, options: { early: () => 100 } }), plain = screen()
  for (const one of [own, plain]) { one.player.round(1); one.player.scene(scene(1, 0)); for (let t = 1; t <= 20; t++) { one.wait(STEP / 2); one.player.frame(at(1, t)); one.paint(STEP / 2) } }
  assert.equal(own.picture(), plain.picture())
})

test('a gesture that waited for its picture says how far the picture goes on with it, and one on the canvas says nothing', () => {
  let glass = [1, 10]
  const told = [], s = screen({ panel: { glass: () => glass, intent: (codes, _, ages, goesOn) => told.push([codes[0], goesOn === undefined ? null : Math.round(goesOn)]) } })
  s.player.round(1); s.player.scene(scene(1, 0))
  for (let t = 1; t <= 60; t++) s.player.frame(at(1, t))
  s.paint(); s.paint()
  for (const t of [12, 40]) s.player.intent({ r: 1, t, i: [t, 0] })
  glass = [1, 12]; s.paint()
  assert.deepEqual(told, [[12, 67]])
  glass = [1, 42]; s.paint()
  assert.deepEqual(told.slice(1), [[40, 1_000]])
  const own = screen({ panel: { glass: () => null, intent: (codes, _, ages, goesOn) => told.push([codes[0], goesOn]) } })
  own.player.round(1); own.player.scene(scene(1, 0)); own.paint(); own.player.intent({ r: 1, t: 1, i: [3, 0] })
  assert.deepEqual(told.at(-1), [3, undefined])
})

test('when the video is lost the canvas goes on at once, also when what happens came earlier than the picture', () => {
  let glass = [1, 0]
  const s = screen({ panel: { glass: () => glass }, options: { early: () => 300 } })
  s.player.round(1); s.player.scene(scene(1, 0))
  for (let t = 1; t <= 90; t++) {
    s.wait(STEP); s.player.frame(at(1, t))
    glass = t < 60 ? [1, Math.max(0, t - 5)] : null
    const before = t > 1 ? s.picture() : 0
    s.paint(0)
    assert.ok(t < 62 || s.picture() > before, `${s.picture()} after ${before}, at ${t}`)
  }
})

test('what waited for the video came when it came, so a run\'s first delay is how late its picture is', () => {
  let glass = [1, 0]
  const s = screen({ panel: { glass: () => glass } })
  s.player.round(1)
  s.player.scene(scene(1, 0))
  s.paint()
  s.player.round(2)
  s.player.scene(scene(2, 0)) // And then the count-in, where nothing moves.
  s.paint(250)
  glass = [2, 0]
  s.paint(0)
  s.paint(0)
  const { behind } = s.player.stats()
  assert.ok(behind >= 200 && behind <= 300, String(behind))
})

// The video of a game on the TV, with a made-up line and decoder, and a clock moved by hand.
// `room` is the moment the game is at, as the TV's own line says: as far as the picture, if nobody gives one.
function showTv({ offers = { n: 1, sdp: 'theirs' } } = {}) {
  let offered = 0, later = null
  let time = 0, tick = null, picture = null, room = null, frames = 0, asked = 0
  const said = [], changes = [], closed = []
  const node = () => ({ style: {}, currentTime: 0, getVideoPlaybackQuality: () => ({ totalVideoFrames: frames, droppedVideoFrames: 0 }), setAttribute() {}, addEventListener(name, run) { this[name] = run } })
  const made = [], lines = [], parts = [], answers = []
  let player = null, has = {}
  const window = { HafaStageMedia: { open: (_, control, gone, settings) => ({ control: player = { control, settings }, part: packet => parts.push(packet), close: () => closed.push('player'), timing: () => picture, state: () => ({ waits: 0, drops: 0, jumps: 0, faster: 0, asked, givenUp: 0, longestGap: 120 }),
    reserve: () => ({ ms: 20, packet: 900.4, whole: 950, missing: 910, isPaused: true, ...has }) }) } }
  class Line {
    constructor() { lines.push(this); this.iceGatheringState = 'complete'; this.localDescription = { sdp: 'mine' } }
    async setRemoteDescription({ sdp }) { if (sdp === 'broken') throw new Error(sdp) }
    async createAnswer() { return {} }
    async setLocalDescription() {}
    close() { closed.push('line') }
  }
  new Function('window', 'document', 'performance', 'RTCPeerConnection', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    readFileSync(new URL('../stage/show-tv.js', import.meta.url), 'utf8'))(window, { createElement: () => { const one = node(); made.push(one); return one } },
    { now: () => time }, Line, run => { tick = run; return 1 }, () => {}, run => { later = run; return 1 }, () => {})
  const children = []
  const parent = { get firstChild() { return children[0] }, insertBefore(one, before) { children.splice(Math.max(0, children.indexOf(before)), 0, one); one.parentNode = parent }, removeChild(one) { children.splice(children.indexOf(one), 1) } }
  const video = window.HafaShowTv.open(parent, {
    ask: async (path, body) => { if (body && path === 'said') said.push(body); if (path === 'answer') answers.push(body); if (path === 'offer') offered++; return path === 'offer' ? offers : {} },
    ahead: ([round, step]) => (room ? (room[0] - round) * 1_000 + (room[1] - step) * STEP : 0),
    delay: () => 250, changed: yes => changes.push(yes),
  })
  return {
    video, said, changes, closed, children, lines, parts, answers, player: () => player,
    async connect() {
      await delay(0)
      const channel = label => ({ label, readyState: 'open', close() {} })
      for (const label of ['stage', 'video']) lines.at(-1).ondatachannel({ channel: channel(label) })
      made[0].playing()
    },
    room(at) { room = at }, reserve(now) { has = now },
    asks(n) { asked = n }, offered: () => offered, again() { const run = later; later = null; run?.() },
    // The video goes on for this long, or stands still.
    pass(ms, moment = null) {
      for (const end = time + ms; time < end;) {
        time += 50
        if (moment) this.play(50, typeof moment === 'function' ? moment() : moment)
        tick()
      }
    },
    // The player's clock and its count of pictures go on by this much, with this on the screen.
    play(ms, moment) {
      made[0].currentTime += ms / 1000
      frames += Math.round(ms * 60 / 1000)
      picture = { id: (picture?.id ?? 0) + 3, moment }
    },
  }
}

test('the video takes the screen with a run\'s first picture, says its delay, and gives it back once after 1.8 s without a new one', async () => {
  const s = showTv()
  assert.equal(s.children.length, 2) // The video, and what's over it until it is shown.
  await s.connect()
  s.pass(500, [1, 0])
  s.video.take(2)
  assert.equal(s.video.glass(), null) // It hadn't come evenly for long enough.
  assert.deepEqual(s.said, [{ round: 2, word: 'none' }])
  s.pass(1_000, [3, 0])
  s.video.take(4)
  s.pass(200, [3, 0])
  assert.deepEqual([s.video.glass(), s.video.isShown()], [[3, 0], false])
  s.pass(50, [4, 1])
  s.video.glass()
  assert.deepEqual([s.video.isShown(), s.changes, s.children[1].style.display], [true, [true], 'none'])
  s.said.length = 0
  s.pass(3_000, [4, 2])
  assert.ok(s.said.length >= 2 && s.said.every(one => one.round === 4 && one.delay === 250), JSON.stringify(s.said))
  s.said.length = 0
  s.pass(1_700)
  assert.deepEqual([s.said.filter(one => !('delay' in one)), s.video.isShown()], [[{ round: 4, still: true }], true])
  s.pass(200)
  assert.deepEqual([s.said.at(-1), s.video.isShown(), s.video.glass(), s.children[1].style.display], [{ round: 4, word: 'still' }, false, null, ''])
  assert.deepEqual(s.closed, []) // It may only be slow.
  s.said.length = 0
  s.pass(4_200)
  assert.deepEqual([s.changes, s.said, s.closed], [[true, false], [], ['player', 'line']]) // That's another line then.
  s.video.close()
  assert.equal(s.children.length, 0)
})

test('a video that was lost in a run is back once it has been coming evenly, for longer each time it is soon lost again, and it says what it had when it was lost', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [1, 0])
  s.video.take(2)
  s.pass(500, [2, 0])
  s.video.glass()
  s.asks(2)
  for (const steady of [600, 1_200, 2_400, 4_800, 8_000, 8_000, 600]) {
    if (steady === 600) s.pass(12_000, [2, 5]) // It held for a while.
    s.said.length = 0
    s.pass(1_900)
    const { lost, round } = s.said.find(one => 'lost' in one)
    assert.ok(tvSaid({ round, lost }))
    assert.deepEqual([round, Object.fromEntries(TV_LOST.map((name, i) => [name, lost[i]]))],
      [2, { picture: 1_850, moment: lost[1], reserve: 20, packet: 900, whole: 950, missing: 910, paused: 1, asked: 2, givenUp: 0 }])
    assert.deepEqual([s.said.at(-1), s.video.glass()], [{ round: 2, word: 'still' }, null])
    s.said.length = 0
    s.pass(steady - 100, [2, 50])
    assert.deepEqual([s.video.isShown(), s.video.glass(), s.said.filter(one => !('stood' in one))], [false, null, []])
    s.pass(200, [2, 51])
    assert.deepEqual([s.video.isShown(), s.video.glass(), s.said.filter(one => !('stood' in one)).slice(0, 2)], [true, [2, 51], [{ round: 2, word: 'shown' }, { round: 2, still: false }]])
    s.pass(1_500, [2, 52])
  }
  assert.deepEqual(s.closed, []) // All on the same line.
  s.pass(1_900)
  s.video.take(3) // And the next run begins anew.
  s.pass(500, [3, 0])
  assert.equal(s.video.isShown(), false)
  s.pass(200, [3, 1])
  assert.equal(s.video.isShown(), true)
})

test('a run whose video is late begins on the canvas, and the video takes it over once it comes evenly', async () => {
  const s = showTv()
  await s.connect()
  s.pass(300, [1, 0])
  s.video.take(2)
  assert.deepEqual([s.said, s.video.glass()], [[{ round: 2, word: 'none' }], null])
  s.pass(1_100, [2, 9])
  assert.deepEqual([s.video.isShown(), s.video.glass()], [true, [2, 9]])
  assert.equal(s.said.filter(one => one.round === 2 && one.start?.length === 4).length, 1, JSON.stringify(s.said)) // How long it took, also this late.
  s.pass(1_900)
  s.video.follow(3) // The result stays where the run ended.
  s.pass(5_000, [3, 1])
  assert.deepEqual([s.video.isShown(), s.video.glass(), s.changes], [false, null, [true, false]])
})

test('a short hold-up changes nothing but says so, and a run that ends goes back to the canvas without a word', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [1, 0])
  s.video.take(2)
  s.pass(100, [2, 0])
  s.video.glass()
  s.said.length = 0
  s.pass(600)
  s.pass(100, [2, 20])
  assert.deepEqual(s.said.filter(one => 'still' in one), [{ round: 2, still: true }, { round: 2, still: false }])
  s.video.leave()
  assert.deepEqual([s.changes, s.video.glass()], [[true, false], null])
  assert.ok(!s.said.some(one => 'word' in one))
})

test('from one run to the next the video stays, and everything it says names the round that is on the glass', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [5, 0])
  for (const round of [5, 6, 7, 8]) { // A run, its result, a run, its result.
    s.said.length = 0
    if (round % 2) s.video.take(round)
    else s.video.follow(round)
    s.pass(100, [round, 1])
    s.video.glass()
    s.pass(2_000, [round, 2])
    s.pass(500)
    s.pass(100, [round, 3])
    assert.ok(s.said.some(one => one.delay === 250) && s.said.some(one => one.still === true) && s.said.some(one => one.still === false), JSON.stringify(s.said))
    assert.ok(s.said.filter(one => one.round !== round).every(one => 'run' in one), JSON.stringify(s.said))
  }
  s.pass(1_900)
  assert.deepEqual(s.said.at(-1), { round: 8, word: 'still' })
  assert.deepEqual(s.changes, [true, false])
})

test('there are two lines, the player has what comes on either of them, and it takes both of them to end before there are others', async () => {
  const s = showTv({ offers: { n: 1, sdp: 'theirs', spare: 'theirs too' } }), control = []
  await delay(0)
  assert.equal(s.lines.length, 2)
  const all = s.lines.map((line, i) => Object.fromEntries(['stage', 'video'].map(label => {
    const channel = { label, readyState: 'connecting', bufferedAmount: 0, close() {}, send: words => control.push([i, words]) }
    line.ondatachannel({ channel })
    return [label, channel]
  })))
  await delay(0)
  assert.deepEqual(s.answers, [{ n: 1, sdp: 'mine', spare: 'mine' }])
  const opens = (i, label) => { all[i][label].readyState = 'open'; all[i][label].onopen() }
  opens(0, 'stage')
  assert.equal(s.player(), null)
  opens(0, 'video')
  opens(1, 'stage')
  opens(1, 'video')
  s.player().control.send('a')
  all[1].stage.onmessage({ data: '["there"]' })
  all[1].video.onmessage({ data: 'one' })
  s.player().control.send('b')
  all[0].video.onmessage({ data: 'two' })
  assert.deepEqual([control, s.parts], [[[0, 'a'], [1, '["here"]'], [1, 'b']], ['one', 'two']])
  all[0].video.onclose()
  all[0].stage.onclose()
  assert.deepEqual(s.closed, [])
  all[1].video.onclose()
  assert.deepEqual(s.closed, ['player', 'line', 'line'])
})

test('a second line that can\'t be had leaves the first one alone, and without the first there are none', async () => {
  for (const [sdp, spare, answers, closed] of [['theirs', 'broken', [{ n: 1, sdp: 'mine' }], ['line']], ['broken', 'theirs', [], ['line', 'line']]]) {
    const s = showTv({ offers: { n: 1, sdp, spare } })
    await delay(0)
    assert.deepEqual([s.answers, s.closed], [answers, closed])
  }
})

test('each time people saw nothing new, the log says for how long, and whether it was the line or the player', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [1, 0])
  s.video.take(2)
  s.pass(500, [2, 0])
  s.video.glass()
  s.said.length = 0
  s.reserve({ silent: 650, back: 90, dry: 9_999 })
  s.pass(700)
  s.pass(300, [2, 20])
  s.reserve({ silent: 650, back: 2_000, dry: 400 }) // Nothing was missing this time.
  s.pass(400)
  s.pass(300, [2, 40])
  s.pass(250)
  s.pass(300, [2, 41])
  const stood = s.said.filter(one => 'stood' in one)
  assert.ok(stood.every(tvSaid))
  assert.deepEqual(stood.map(one => one.stood), [[750, 650, 90, 0, 1], [450, 0, 450, 1, 1]])
})

test('a video that goes on and always shows the same moment stands still, unless the game does', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [1, 0])
  s.video.take(2)
  s.pass(100, [2, 10])
  s.video.glass()
  s.room([2, 11]) // There's a pause: as good as nothing more comes from the game.
  s.said.length = 0
  s.pass(5_000, [2, 10])
  assert.deepEqual([s.video.isShown(), s.said.some(one => 'still' in one)], [true, false])
  s.room([2, 60]) // The game goes on, and the pictures come, and it's the same one each time.
  s.pass(500, [2, 10])
  assert.deepEqual(s.said.filter(one => !('delay' in one)), [{ round: 2, still: true }])
  s.pass(1_400, [2, 10])
  assert.deepEqual([s.video.isShown(), s.video.glass(), s.said.at(-1)], [false, null, { round: 2, word: 'still' }])
})

test('the title and the hello are the video as soon as it comes evenly, over a still of the same, and never a picture that stands', async () => {
  const s = showTv(), [, curtain] = s.children
  s.video.cover('/games/x/look/title.jpg')
  s.video.wait(1)
  s.pass(3_000) // It may take its time, and nothing here waits for it.
  assert.deepEqual([s.video.isShown(), s.video.glass(), s.said], [false, null, []])
  assert.match(curtain.style.background, /title\.jpg/)
  await s.connect()
  s.pass(300, [1, 0])
  assert.equal(s.video.isShown(), false)
  s.pass(200, [1, 0])
  assert.deepEqual([s.video.isShown(), s.video.glass()], [true, [1, 0]])
  assert.deepEqual(s.said, [{ round: 1, start: [3_000, 3_000, 3_050, 3_450] }, { round: 1, word: 'shown' }]) // How long each part of it took.
  assert.ok(tvSaid(s.said[0]))
  s.video.wait(2)
  s.pass(500, [2, 4])
  s.room([2, 90])
  s.pass(2_000, [2, 4]) // The Mac's picture stands while they look for their place.
  assert.deepEqual([s.video.isShown(), s.video.glass(), s.said.at(-1)], [false, null, { round: 2, word: 'still' }])
  s.video.take(3)
  assert.deepEqual([s.said.at(-1), s.video.glass()], [{ round: 3, word: 'none' }, null])
  s.video.cover(null)
  assert.equal(curtain.style.background, '')
})

test('how a run went on this TV is said once, when the next step comes, in whole numbers', async () => {
  const s = showTv()
  await s.connect()
  s.pass(1_500, [1, 0])
  s.video.take(2)
  let step = 0
  s.pass(100, [2, 0])
  s.video.glass()
  s.pass(5_000, () => [2, step += 1.5])
  s.video.follow(3)
  const runs = s.said.filter(one => 'run' in one)
  assert.equal(runs.length, 1)
  assert.ok(tvSaid(runs[0]), JSON.stringify(runs))
  const run = Object.fromEntries(TV_NUMBERS.map((name, i) => [name, runs[0].run[i]]))
  assert.deepEqual([run.gap, run.gapMost, run.delay, run.pictures >= 99, run.fps10], [50, 50, 250, true, 200], JSON.stringify(run))
  s.video.follow(4)
  assert.equal(s.said.filter(one => 'run' in one).length, 1)
})

test('a page that notices few pictures because the player\'s clock goes in steps isn\'t a video that stands, and the log tells them apart', async () => {
  const numbers = []
  for (const isReal of [false, true]) {
    const s = showTv()
    await s.connect()
    s.pass(1_500, [1, 0])
    s.video.take(2)
    s.pass(100, [2, 0])
    s.video.glass()
    for (let n = 1; n <= 40; n++) { // 200 ms with nothing new for the page. Either it was there all the same, or it wasn't.
      s.pass(150)
      s.play(isReal ? 50 : 200, [2, n * 6])
      s.pass(50)
    }
    s.video.follow(3)
    const said = s.said.find(one => 'run' in one)
    assert.ok(tvSaid(said), JSON.stringify(said))
    numbers.push(Object.fromEntries(TV_NUMBERS.map((name, i) => [name, said.run[i]])))
  }
  const [steps, real] = numbers
  assert.deepEqual([steps.fps10, steps.gap, steps.dry], [real.fps10, real.gap, real.dry]) // All that it said before.
  assert.deepEqual([steps.played10 > 590, steps.stops, steps.stopMost], [true, 0, 0], JSON.stringify(steps))
  assert.deepEqual([real.played10 < 160, real.stops, real.stopMost], [true, 39, 150], JSON.stringify(real))
})

test('without a panel the list is emptied and nobody asks for a fresh start, until a panel comes that has nothing to start from', () => {
  const s = screen()
  const panel = { scene: ({ floor }) => s.order.push('scene', floor), frame: ({ x }) => s.order.push(x), draw() {} }
  const flood = (r, from) => { for (let step = from; step < from + 4000; step += 2) s.player.frame(at(r, step)) }
  s.player.round(1)
  s.player.detach() // It broke, or it hasn't loaded yet.
  for (let i = 0; i < 3; i++) { s.player.scene(scene(1, 10_000 * i)); flood(1, 10_000 * i + 2) }
  assert.deepEqual(s.behind, [])

  s.player.attach(panel)
  assert.equal(s.behind.length, 1)
  s.player.scene(scene(1, 40_000))
  s.paint()
  assert.deepEqual(s.order, ['scene', 40_000, 40_000])

  s.player.detach()
  s.player.scene(scene(1, 50_000))
  flood(1, 50_002)
  s.player.round(2) // What was missed is over.
  s.player.attach(panel)
  assert.equal(s.behind.length, 1)

  s.player.detach()
  s.player.scene(scene(2, 0))
  flood(2, 2)
  s.player.scene(scene(2, 5_000)) // A crowded moment has everything a panel needs.
  s.player.attach(panel)
  s.paint()
  assert.deepEqual([s.behind.length, s.order.at(-1)], [1, 5_000])
})

test('the label beside the round is right after any key wakes the sound', async () => {
  const listeners = {}
  const node = () => ({ style: {}, appendChild() {}, setAttribute(name, value) { this[name] = value }, getAttribute: () => null, addEventListener() {}, blur() {} })
  const made = []
  const all = { stage: node(), 'round-pill': Object.assign(node(), { parentNode: { insertBefore: el => made.push(el) } }) }
  globalThis.document = {
    getElementById: id => all[id], createElement: node, addEventListener: (type, run) => { listeners[type] = run },
  }
  try {
    const { Context } = speaker({ allowed: false })
    const { HafaSound: sound } = page('./sound.js', { AudioContext: Context })
    sound.show(true)
    assert.equal(made[0]['aria-label'], 'Turn sound on')
    speaker.last.allowedNow = true
    listeners.keydown()
    await delay(400)
    assert.equal(made[0]['aria-label'], 'Turn sound off')
  } finally { delete globalThis.document }
})

test('the camera’s picture goes straight to the panel, also to one that comes later, and "none" does too', () => {
  const said = []
  const { player } = screen()
  const panel = { scene() {}, draw() {}, mirror: what => said.push(what?.src ?? null) }
  player.mirror({ n: 1, src: '/a/1' })
  player.attach(panel)
  player.mirror({ n: 2, src: '/a/2' })
  player.mirror({ n: 0 })
  player.mirror(null)
  assert.deepEqual(said, ['/a/1', '/a/2', null, null])
  player.detach()
  player.attach(panel)
  assert.equal(said.length, 4, 'there is none to tell of')
  player.mirror({ n: 3, src: '/a/3' })
  player.detach()
  player.attach(panel)
  assert.equal(said.length, 5, 'the next panel gets no old one')
  player.detach()
  player.attach({ scene() {}, draw() {} })
  assert.doesNotThrow(() => player.mirror({ n: 3, src: '/a/3' }), 'a game without a camera')
})

test('a panel that breaks while drawing stops, and says so once', () => {
  const s = screen({ panel: { draw() { throw new Error('no picture') } } })
  s.player.round(1)
  s.player.scene(scene(1, 0))
  s.paint()
  s.player.frame(at(1, 2))
  s.paint()
  assert.deepEqual(s.broke, ['no picture'])
  assert.ok(s.asleep())
})

function speaker({ allowed = true } = {}) {
  const made = []
  const param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime(value) { assert.ok(value > 0) } })
  const node = () => ({ gain: param(), frequency: param(), connect() {}, disconnect() {}, start() { made.push(this) }, stop() {} })
  return {
    made,
    Context: class {
      constructor() { this.state = allowed ? 'running' : 'suspended'; this.currentTime = 0; this.sampleRate = 100; speaker.last = this }
      resume() { if (this.allowedNow) this.state = 'running'; return Promise.reject(new Error('needs a key')) }
      createGain() { return node() }
      createOscillator() { return node() }
      createBiquadFilter() { return node() }
      createBufferSource() { return node() }
      createBuffer(_, size) { return { getChannelData: () => new Float32Array(size) } }
    },
  }
}

test('sounds: every name plays, one press turns them off, and the same one twice at once is one', () => {
  let time = 0
  const { made, Context } = speaker()
  const sound = HafaSound.createSound(Context, () => time)
  sound.play('go')
  assert.equal(made.length, 0, 'nothing before it started')
  sound.start()
  assert.equal(sound.state(), 'on')
  for (const name of Object.keys(HafaSound.SOUNDS)) {
    const before = made.length
    sound.play(name)
    sound.play(name)
    assert.equal(made.length - before, HafaSound.SOUNDS[name].length, name)
    made.slice(before).forEach(source => source.onended())
    time += 100
    assert.ok(HafaSound.SOUNDS[name].every(([, from, to, , ms, loud]) => from > 0 && to > 0 && ms < 700 && loud <= 0.4), name)
  }
  const { length } = made
  sound.play('toString')
  sound.press()
  assert.equal(sound.state(), 'off')
  sound.play('go')
  assert.equal(made.length, length)
  sound.press()
  time += 100
  sound.play('go')
  assert.ok(made.length > length)
  for (let i = 0; i < 50; i++) { time += 100; sound.play('win') }
  assert.ok(made.length < length + 20, 'only a few at once')
})

test('sounds: the bus for a game’s own music is one and the same, and under the same switch', () => {
  const { Context } = speaker()
  const sound = HafaSound.createSound(Context, () => 0)
  assert.equal(sound.bus(), null, 'not before it started')
  sound.start()
  const { audio, out } = sound.bus()
  assert.equal(audio, speaker.last)
  assert.equal(sound.bus().out, out, 'the same one each time')
  sound.press()
  assert.deepEqual([sound.bus(), out.gain.value], [null, 0])
  sound.press()
  assert.deepEqual([sound.bus().out === out, out.gain.value], [true, 1])
  audio.state = 'suspended'
  assert.equal(sound.bus(), null, 'asleep')
  for (const Broken of [undefined, class { constructor() { throw new Error('no') } }]) {
    const none = HafaSound.createSound(Broken, () => 0)
    none.start()
    assert.equal(none.bus(), null)
  }
})

test('sounds: in a demo there are none, whatever is pressed, and afterwards they are as they were', () => {
  const { made, Context } = speaker(), sound = HafaSound.createSound(Context, () => 0)
  sound.hush(true) // Before anything could start it.
  sound.start(); sound.press(); sound.play('go')
  assert.deepEqual([sound.state(), sound.bus(), made.length], ['none', null, 0])
  sound.hush(false)
  const { out } = sound.bus()
  sound.hush(true)
  sound.play('go')
  assert.deepEqual([out.gain.value, made.length], [0, 0]) // Also a music that's on.
  sound.hush(false)
  sound.play('go')
  assert.deepEqual([sound.state(), out.gain.value], ['on', 1])
  assert.ok(made.length > 0)
})

test('sounds: a browser that says no is silent and nothing breaks', () => {
  const none = HafaSound.createSound(undefined, () => 0)
  none.start(); none.play('go'); none.press()
  assert.equal(none.state(), 'none')
  const broken = HafaSound.createSound(class { constructor() { throw new Error('no') } }, () => 0)
  broken.start(); broken.play('go')
  assert.equal(broken.state(), 'none')

  const { made, Context } = speaker({ allowed: false })
  const asleep = HafaSound.createSound(Context, () => 0)
  asleep.start()
  asleep.play('go')
  assert.deepEqual([asleep.state(), made.length], ['asleep', 0])
  speaker.last.allowedNow = true
  asleep.press() // The first key wakes it. It doesn't also turn it off.
  assert.equal(asleep.state(), 'on')
})

test('what the TV loads keeps to the old browser\'s language', () => {
  for (const file of ['./tv.js', './sound.js', '../samples/dots/screen.js', '../stage/show-tv.js', '../stage/media.js', '../stage/catch-up.js', '../stage/common.js']) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
    for (const word of [/=>/, /\b(let|const|class|async|await)\b/, /`/, /\?\./, /\?\?/, /\.\.\./, /\.(replaceAll|flat|at|matchAll)\(/, /\b(roundRect|inset)\b/]) {
      assert.ok(!word.test(code), `${file} has ${word}`)
    }
  }
})

const KEEP_STREAMS = `(() => {
  const Real = EventSource
  window.streams = []
  window.EventSource = function (url) { const stream = new Real(url); streams.push(stream); return stream }
})()`
const flood = hub => `(() => {
  const old = streams[streams.length - 1]
  window.before = streams.length
  for (let i = 0; i < 2000; i++) old.dispatchEvent(new MessageEvent('frame', { data: JSON.stringify({ r: ${hub.getRoom().getState().stageNumber}, t: 100000 + i, f: [1, [], []] }) }))
  return old.readyState
})()`

test('the real TV page of a party that nobody looks at lets go of a live round, and is back when it is seen', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const server = await startFixtureServer({ moduleDirs: [SAMPLES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  await tv.send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_STREAMS })
  await tv.send('Page.reload')
  await tv.until('window.streams && streams.length === 1 && streams[0].readyState === 1', 'the stream')
  const { tokenHash } = server.addBotPlayer({ name: 'One' })
  assert.ok(server.hub.dispatch({ type: 'set-up', game: 'dots', key: 'length', value: 'long' }).ok)
  assert.ok(server.hub.dispatch({ type: 'start-game', tokenHash, game: 'dots', stage: server.getRoom().getState().stageNumber }).ok)
  await tv.until(`document.body.innerText.includes('seconds left')`, 'the round')

  // Another page may use the same screen without a way to start again.
  const view = JSON.stringify(server.getRoom().view({ role: 'tv' }, 0))
  await tv.run(`(() => {
    const node = () => document.createElement('div')
    window.other = HafaGameScreen.createScreenRenderer({ stageEl: node(), screenRoot: node(), headerContext: node(), roundPill: node(), joinLine: node(), joinLetters: node() })
    other.setView(${view})
  })()`)
  await delay(500) // Its panel is loaded already, and attached a moment later.
  assert.equal(await tv.run(`(() => {
    const at = t => ({ r: ${server.getRoom().getState().stageNumber}, t, f: [1, [], []] })
    other.liveScene({ ...at(1), s: { columns: 48, rows: 27, floor: '0'.repeat(48 * 27) } })
    for (let i = 2; i < 1000; i++) other.liveFrame(at(i))
    return 'fine'
  })()`), 'fine')

  await tv.run(`Object.defineProperty(document, 'hidden', { configurable: true, value: true })`)
  assert.equal(await tv.run(flood(server.hub)), 2, 'closed')
  await delay(2_500) // It would have come back after one second.
  assert.equal(await tv.run('streams.length - before'), 0)
  await tv.run(`delete document.hidden; void document.dispatchEvent(new Event('visibilitychange'))`)
  await tv.until('streams.length > before && streams[streams.length - 1].readyState === 1', 'a new stream')
  await tv.until(`document.body.innerText.includes('seconds left')`, 'the round again')
})

test('the real TV page plays a live game, keeps signing while painting is slow, and OK turns the sound off', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t, { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`, '--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome here')
  const server = await startTvServer()
  t.after(() => server.close())
  const { hub, screenOrigin, screenController } = server.games
  const tv = await browser.page({ width: 1280, height: 720, url: `${screenOrigin}/` })
  await until(() => server.said.length > 1, 'the TV page')
  await tv.run(KEEP_STREAMS)
  server.matched()
  await until(() => hub.getRoom(), 'the room')
  const { code } = hub.getRoom().getState()
  const token = 'a'.repeat(64)
  assert.ok(hub.join(token, code, 'avatar-01').ok)
  const { connectionId: connection } = hub.openPlayerStream(token, Object.assign(new EventEmitter(), { socket: new EventEmitter() }), {
    writeHead() {}, write: () => true, end() {}, on() {}, once() {}, off() {}, socket: { writableLength: 0 }, writableLength: 0,
  })
  const here = setInterval(() => hub.here(token, connection), 1_000)
  t.after(() => clearInterval(here))
  assert.ok(hub.dispatch({ type: 'set-up', game: 'dots', key: 'length', value: 'long' }).ok) // Longer than any computer needs.
  assert.ok(hub.dispatch({ type: 'start-game', tokenHash: token, game: 'dots', stage: hub.getRoom().getState().stageNumber }).ok)
  await tv.until(`document.body.innerText.includes('seconds left')`, 'the round')

  // Far too much at once, and no time to paint any of it. It lets go of the stream and starts again with a new one.
  assert.equal(await tv.run(flood(hub)), 2, 'closed')
  await tv.until('streams.length > before && streams[streams.length - 1].readyState === 1', 'a new stream')
  await tv.until(`document.body.innerText.includes('seconds left')`, 'the round again')
  await tv.run(`(() => {
    const { arc } = CanvasRenderingContext2D.prototype
    window.painted = 0
    CanvasRenderingContext2D.prototype.arc = function (...at) {
      for (const end = performance.now() + 150; performance.now() < end;);
      painted += 1
      return arc.apply(this, at)
    }
  })()`)

  const ok = async () => {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
    await tv.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
    await tv.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
  }
  const says = words => tv.until(`document.getElementById('bar-sound-btn').textContent === 'Turn sound ${words}'`)
  // The first OK opens the bar, where the sound is marked. That key woke the sound.
  await ok()
  await tv.until(`!document.getElementById('round-bar').hidden && document.querySelector('.round-bar .is-focused').id === 'bar-sound-btn'`)
  await says('off')
  await ok()
  await says('on')
  assert.equal(await tv.run(`document.getElementById('sound-btn').hidden`), false, 'the TV shows that it is off')
  await ok()
  await says('off')
  assert.equal(await tv.run(`document.getElementById('sound-btn').hidden`), true)

  await delay(10_000) // Longer than the server waits for a TV that stops signing.
  assert.equal(screenController.getAttempt()?.matched, true)
  assert.ok(await tv.run('painted') > 20)
  assert.equal(hub.getRoom().getState().status, 'playing')
})

test('a server that draws nothing for this TV says so once: the page hears it, and nobody is asked again', async () => {
  const s = showTv({ offers: { off: true } })
  assert.equal(s.video.isOff(), false)
  await delay(0)
  assert.deepEqual([s.video.isOff(), s.changes, s.offered()], [true, [false], 1])
  s.again()
  await delay(0)
  assert.equal(s.offered(), 1)
  s.video.close()
})
