/* The page that draws a running game for the TV's video. games/show.mjs opens it in a Chrome nobody sees and sends it what
 * the TV's page gets: each view of the game, and each scene, frame and cue of the round. The same player as on the TV
 * (games/live/tv.js) puts them in time, and the game's painter draws them. Nothing is decided here.
 *
 * Each picture goes to the TV as video (show-video.js), with the moment of the game that's in it.
 *
 *   HafaShow.canvas()    the painter's canvas, once its first picture is there
 *   HafaShow.onPicture   for a test: called right after each picture with the canvas and the picture's time. Take it then: once the
 *                        page's turn is over, the browser may clear the canvas
 */
(function (root) {
  'use strict'
  const STEP_MS = root.HafaLive.STEP_MS
  const LEAST_DELAY_MS = STEP_MS + 2 // Frames come from this computer, so only their timers are a little uneven.
  const CALM_MS = 20 // So after a stall the picture is soon as close behind the game as before.
  const LATE_MS = 25
  const END_MS = 10000 // A phone that gets warm is slower at the end of a round than at its start.
  const OFFER_MS = 500
  const WAITS = { at: 0, ms: -3000, mix: 0, isStill: true } // Before the first frame of a run: as it stands at "3".
  const { painter: file, height, holes: made = '' } = document.body.dataset
  const HOLE_EVERY_MS = 8000 // In a demo that has some: one after the other, in ms of the run.
  const holes = made.split(',').filter(Boolean).map(Number)
  const api = root.HafaShow = { canvas: () => (isThere ? canvas : null), onPicture: null }
  const now = () => performance.now()
  let painter = null
  let canvas = null
  let isThere = false
  let view = null
  let last = null // What was drawn last of a run: the picture at its end stands behind the result.
  let due = null // The player's own turn in this picture.
  let pictureAt = null
  let hasDrawn = false
  let isBroken = false
  let video = null
  const camera = root.HafaCameraPicture.create()
  let step = 0 // Of the round, in the picture that's being drawn.
  let run = null // What's counted of the run that's on.
  const sent = new Map() // A frame's numbers -> when they left the server, until they're in a picture.
  let cueSent = null

  const say = what => fetch('said', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(what) }).catch(() => {})
  const blend = (a, b, mix) => a + (b - a) * mix

  function broke(error) {
    if (isBroken) return
    isBroken = true
    console.error(error)
    void say({ broke: true })
  }

  function paint(picture) {
    const seen = camera.show()
    painter.draw({ ...picture, at: pictureAt, camera: seen })
    if (run) run.camera.push([pictureAt, camera.stats.pictures, camera.stats.looks, seen ? seen.age : -1])
    hasDrawn = true
  }

  const live = root.HafaLive.createPlayer({
    raf(turn) { due = turn; return 1 },
    cancel() { due = null },
    // Movement goes by the time of the picture, not by when the browser got round to it.
    now: () => pictureAt ?? now(),
    broke,
    behind: connect,
    leastDelay: LEAST_DELAY_MS,
    calm: CALM_MS
  })

  // The numbers of a body game, as its panel on the TV gives them to the painter there: draw() in games/body/screen.js.
  const panel = {
    scene() {},
    intent: (codes, at, ages) => painter.intent(codes, at, ages),
    draw(from, to, mix, newest, moment) {
      step = moment
      const [kind, head] = to
      if (kind === 2) {
        const clock = from[0] === 2 ? blend(from[1][0], head[0], mix) : head[0]
        last = { from: from[0] === 2 ? from[4] : to[4], to: to[4], mix, newest: newest[4], mirror: newest[3], ms: clock * STEP_MS, view, isStill: newest[1][1] !== 0, sign: newest[1][1], waitCount: newest[1][4] || 0 }
        paint(last)
      } else if (kind === 3) rest(newest[0] === 3 ? newest : to)
      else paint({ ms: 0, mix: 0, mirror: newest[3] })
      if (!sent.has(to)) return
      if (run && kind === 2) run.feeds.push(Date.now() - sent.get(to))
      for (const numbers of [...sent.keys()]) {
        sent.delete(numbers)
        if (numbers === to) break
      }
    }
  }
  const rest = frame => paint({ ms: 0, mix: 0, newest: last?.newest, mirror: frame?.[3], retryProgress: frame ? frame[1][1] / 30 : 0, breath: frame ? frame[1][2] : 1 })

  function show(next) {
    const isNew = next.stageNumber !== view?.stageNumber
    view = next
    if (isNew) {
      tell()
      sent.clear()
      step = 0
      if (next.step === 'play') {
        last = null
        run = { first: null, at: null, gaps: [], draws: [], feeds: [], cues: [], behind: 0, holes: 0, camera: [], before: { ...camera.stats } }
        if (video) video.begin()
      }
    }
    live.round(next.stageNumber)
    if (painter) painter.view(next)
  }

  function tick(at) {
    if (isBroken) return
    requestAnimationFrame(tick)
    if (!view) return
    pictureAt = at
    hasDrawn = false
    const began = now(), turn = due
    due = null
    try {
      if (!painter.isReady()) throw new Error('the graphics are gone')
      if (turn) turn()
      if (!hasDrawn && !isBroken) {
        if (view.step === 'rest') rest(null)
        else paint(view.step === 'play' ? WAITS : { ms: 0, mix: 0 })
      }
      if (!isThere && !isBroken) {
        isThere = true
        void say({ ready: Math.round(now()) })
      }
      video.picture(canvas, at, [view.stageNumber, step])
      if (api.onPicture) api.onPicture(canvas, at)
      if (run && last && holes.length && last.ms >= HOLE_EVERY_MS * (run.holes + 1)) {
        run.holes++
        video.hole(holes.shift())
      }
    } catch (error) { broke(error) }
    pictureAt = null
    count(at, now() - began)
  }

  // --- How a run went, in whole numbers for the log: showLine() in games/show.mjs has their names ---

  function count(at, draw) {
    if (!run) return
    if (cueSent !== null) run.cues.push(Date.now() - cueSent)
    cueSent = null
    if (!last || last.ms < 0) return
    if (run.at !== null) run.gaps.push(at - run.at)
    run.first = run.first ?? at
    run.at = at
    run.draws.push(draw)
    run.behind = Math.max(run.behind, live.stats().behind)
  }

  // Half of them were quicker than the first, 95 of 100 than the second, and the third was the slowest.
  function share(list) {
    const sorted = list.slice().sort((a, b) => a - b)
    return [0.5, 0.95, 1].map(part => Math.round(sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)] ?? 0))
  }

  // And the camera's picture, in a game that has it: CAMERA_NUMBERS in games/show.mjs.
  function tellCamera({ camera: list, before }) {
    if (!camera.stats.lines || list.length < 60) return
    const from = list[0][0], to = list[list.length - 1][0], ends = [list.filter(([at]) => at <= from + END_MS), list.filter(([at]) => at >= to - END_MS)]
    const often = k => ends.map(some => (some[some.length - 1][k] - some[0][k]) * 10000 / (some[some.length - 1][0] - some[0][0]))
    const ages = some => share(some.filter(([, , , age]) => age !== null && age >= 0).map(([, , , age]) => age)), since = name => camera.stats[name] - before[name]
    void say({ camera: [list.length, list.filter(([, , , age]) => age === -1).length, ...often(1), ...often(2), ...ages(list), ages(ends[0])[0], ages(ends[1])[0],
      since('exact'), since('mixed'), since('alone'), since('lost'), since('lines')].map(Math.round) })
  }

  function tell() {
    const mine = run
    run = null
    if (mine) tellCamera(mine)
    if (!mine || mine.gaps.length < 60) return
    const gap = share(mine.gaps), cue = share(mine.cues)
    void say({ run: [mine.draws.length, Math.round(10000 * mine.gaps.length / (mine.at - mine.first)), gap[0], gap[2],
      mine.gaps.filter(ms => ms > LATE_MS).length, ...share(mine.draws), ...share(mine.feeds), mine.cues.length, cue[0], cue[2], mine.behind, ...share(video.stats.encode), video.stats.filled, video.stats.left, video.stats.full,
      video.stats.fullMost, video.stats.refused, video.stats.keyWaits, video.stats.asked, video.stats.keys, video.stats.rate, ...share(video.stats.queue).slice(1), video.stats.turns] })
  }

  // The phone that is the camera wants a line for its large picture, or ends the one there is.
  async function line({ n, sdp }) {
    if (!sdp) return camera.close()
    const answer = await camera.take(sdp).catch(() => null)
    void fetch('camera', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ n, sdp: answer }) }).catch(() => {})
  }

  let feed = null
  function connect() {
    if (feed) feed.close()
    feed = new EventSource('feed')
    const on = (type, take) => feed.addEventListener(type, ev => { if (!isBroken) take(JSON.parse(ev.data), Number(ev.lastEventId)) })
    on('view', show)
    on('scene', (data, at) => { sent.set(data.f, at); live.scene(data) })
    on('frame', (data, at) => { sent.set(data.f, at); live.frame(data) })
    on('answer', ({ n, sdp, spare }) => { if (video) video.answer(n, sdp, spare) })
    on('camera', line)
    on('intent', (data, at) => { if (run) cueSent = at; live.intent(data) })
  }

  async function start() {
    connect()
    const width = Math.round(height * 16 / 9)
    // Before the painter, which is busy for seconds: the line to the TV can be there by its first picture. Without the video there's
    // nothing to draw for, so that ends the page too, and the TV has its own canvas.
    video = root.HafaShowVideo.create({
      width, height: Number(height), broke: word => broke(new Error(word)),
      offer: (n, sdp, spare) => { void fetch('offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ n, sdp, spare }) }).catch(broke) },
      silent: yes => { if (view) void say({ round: view.stageNumber, silent: yes }) }
    })
    // Once the painter has begun, nothing else here gets a turn for a second or two.
    await Promise.race([video.offered, new Promise(resolve => { setTimeout(resolve, OFFER_MS) })])
    const { create } = await import(new URL(file, document.baseURI).href)
    const host = document.body.appendChild(document.createElement('div'))
    painter = create(host, { width, height: Number(height) })
    if (!painter.isReady()) throw new Error('no WebGL 2')
    canvas = host.querySelector('canvas')
    if (view) painter.view(view)
    live.attach(panel)
    requestAnimationFrame(tick)
  }
  start().catch(broke)
}(window))
