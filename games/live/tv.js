/* Draws a live round on the TV (old-browser-safe style). It gets `scene` and `frame` from the server and calls
 * the game's panel, which has three functions besides mount, update and unmount:
 *
 *   scene(everything)      a new round, the connection came back, or a crowded moment: start the picture from this
 *   frame(numbers)         once for every frame, in order, when its moment comes: put its changes in. After a
 *                          scene too, with the changes since the last frame, which that scene already has
 *   draw(from, to, mix, newest, step)  the picture is between two frames, `mix` from 0 to 1, and `step` is the moment of
 *                               the round. `newest` has numbers from the latest frame to arrive, without the wait.
 *   glass()                only in a game that can come as a video (stage/show-tv.js): what moment the video on the
 *                          screen shows, [round, step], or null while there's none. With one, everything here waits for it:
 *                          a frame, a cue and the next round come when their picture is on the screen. With options.early(), frames
 *                          and cues come that many ms before it: nothing is painted then, and a TV's speaker may be that late
 *   mirror(said)           only in a game with a camera: `said.src` is the address of its newest small picture, and
 *                          without one there's none any more. It comes when it comes, also between two rounds
 *
 * When the TV fell behind and a newer scene is due as well, it goes there and leaves out what came before: that
 * scene has it all. It paints a little behind the newest frame, just enough that the next one is there in time. The signed
 * heartbeat is in tv.js and never waits for any of this.
 */
(function (root) {
  'use strict'

  var STEP_MS = 1000 / 30
  var LEAST_DELAY_MS = 45 // One step and room for small bumps on the line.
  var MOST_DELAY_MS = 150
  var LOST_MS = 250 // Further off than this isn't jitter: the server or the network stopped for a while.
  var MOST_WAITING = 500 // Bound the queue even when it is full of scenes.

  function createPlayer(options) {
    var raf = options.raf
    var cancel = options.cancel
    var now = options.now
    var panel = null
    var stage = null // The round on the screen, from the view. null when nothing is being played.
    var from = null // The last frame shown.
    var waiting = [] // Frames, and scenes: those have `s`. The first of a round is always a scene.
    var newest = null
    var arrivedAt = 0
    var base = 0 // When step 0 would have arrived, by the way frames have been arriving.
    var first = 0 // The same, for the frame that arrived soonest.
    var head = 0 // The step on the screen.
    var told = 0 // The step the panel is at: the same, or a little ahead of a video, for the sound.
    var least = options.leastDelay || LEAST_DELAY_MS // The page that draws for the TV's video has no line in between: stage/show.js.
    var calm = options.calm || 100 // How many ms it takes to win back one ms of delay, once frames come evenly again.
    var delay = least
    var loop = null
    var paintedAt = null
    var paints = []
    var emptied = false // With no panel: one that still comes has nothing to start from.
    var coming = null // The next round, while the video still shows the one before.
    var comingAt = 0
    var held = [] // What came meanwhile, in order.
    var cues = [] // They wait for their picture too.
    var mirror = null // What was last said about the camera's picture.

    function reset() {
      from = null
      newest = null
      waiting = []
      if (loop !== null) cancel(loop)
      loop = null
      paints = []
      emptied = false
      cues = []
    }

    function glass() { return panel && panel.glass ? panel.glass() : null }

    function enter() {
      stage = coming
      reset()
      var list = held
      held = []
      list.forEach(function (run) { run() })
    }

    function arrived(data, at) {
      var born = at - data.t * STEP_MS
      var gap = at - arrivedAt
      if (born - base > LOST_MS && gap >= LOST_MS) {
        // If the server stopped, its step clock is now late. If packets only bunched up, the next
        // ones will pull it back to the original clock.
        base = first = born
      } else {
        base = Math.min(born, base + gap / 500)
      }
      if (born < first) first = born

      if (gap < LOST_MS) {
        // How late could we draw up to the previous frame and still have this one to draw towards?
        var needs = at - base - newest.t * STEP_MS + least - STEP_MS
        delay = Math.min(MOST_DELAY_MS, Math.max(delay, needs))
      }
      newest = data
      arrivedAt = at
    }

    function show(next) {
      if (next.s !== undefined) panel.scene(next.s)
      if (panel.frame) panel.frame(next.f)
      from = next
    }

    function paint() {
      loop = null
      if (!panel || stage === null) return
      var at = now()
      var seen = glass()
      if (coming !== stage && (!seen || seen[0] >= coming)) { enter(); return }
      if (seen && seen[0] < stage) { paintedAt = at; loop = raf(run); return }
      if (!from) {
        from = waiting[0]
        head = told = from.t
      }
      if (!seen) head = told // The video is gone: the canvas goes on from where the panel is, also when that was a little ahead for the sound.
      var before = told
      var passed = paintedAt === null ? 0 : Math.min(at - paintedAt, 1000)
      paintedAt = at
      paints.push(passed)
      if (paints.length > 60) paints.shift()

      var goal = (at - base - delay) / STEP_MS
      var next = head + passed / STEP_MS
      var off = goal - next
      if (Math.abs(off) * STEP_MS > LOST_MS) next = goal
      else {
        // Gain or give up a little ground at a time, even when a burst raises the delay all at once.
        var change = passed / STEP_MS * 0.2
        next += Math.max(-change, Math.min(change, off * 0.1))
      }
      delay = Math.max(least, delay - passed / calm)
      if (seen) next = seen[0] === stage ? seen[1] : newest.t
      head = Math.max(head, Math.min(next, newest.t))
      told = Math.max(told, head, seen && seen[0] === stage && options.early ? Math.min(head + options.early() / STEP_MS, newest.t) : 0)
      // The page that draws the video shows a cue at once, and its picture is up to a step behind what it was told.
      while (cues.length && (!seen || cues[0].t <= told + 1.1)) say(cues.shift(), at, (told - before) * STEP_MS)

      var due = 0
      var skip = 0
      for (; due < waiting.length && waiting[due].t <= told; due++) if (waiting[due].s !== undefined) skip = due
      for (var i = skip; i < due; i++) show(waiting[i])
      if (due) waiting.splice(0, due)
      var to = waiting[0] || from
      panel.draw(from.f, to.f, to === from ? 0 : Math.max(0, told - from.t) / (to.t - from.t), newest.f, told)
      loop = raf(run)
    }

    // `goesOn`: for one that waited for its picture, how many ms the picture goes on now. More than a moment: nobody sees what was in between.
    function say(data, at, goesOn) { panel.intent(data.i, at, [data.a || 0, data.a || 0], goesOn) }

    function run() {
      try {
        paint()
      } catch (error) {
        reset()
        options.broke(error)
      }
    }

    function showMirror() {
      if (!panel || !panel.mirror) return
      try {
        panel.mirror(mirror)
      } catch (error) {
        reset()
        options.broke(error)
      }
    }

    function started() { return from !== null || waiting.length > 0 }

    function start() {
      if (loop === null && panel && stage !== null && started()) loop = raf(run)
    }

    function take(data, at) {
      if (data.t <= newest.t) return
      arrived(data, at)
      waiting.push(data)
      if (waiting.length > MOST_WAITING) {
        reset()
        if (panel) options.behind()
        else emptied = true
        return
      }
      start()
    }

    return {
      // With every view: a frame or scene of another round is never shown.
      round: function (number) {
        if (number === coming) return
        var waits = number !== null && loop !== null && Boolean(glass())
        coming = number
        comingAt = now()
        if (!waits) enter()
      },
      // Whether the video still shows the round before: then it's too early for what belongs to this one.
      isWaiting: function () { return coming !== stage },
      // How many ms of the game are here that a picture of this moment, [round, step], doesn't have yet.
      ahead: function (at) {
        if (coming === null || at[0] > coming) return 0
        if (at[0] < coming) return now() - comingAt
        return stage === coming && newest ? Math.max(0, (newest.t - at[1]) * STEP_MS) : 0
      },
      // For the panel's view: at once, or when the video is at that round.
      when: function (then) {
        if (coming === stage) then()
        else held.push(then)
      },
      attach: function (to) {
        panel = to
        if (mirror) showMirror()
        if (emptied && !started()) {
          emptied = false
          options.behind()
        }
        start()
      },
      detach: function () {
        panel = null
        held = []
        stage = coming
        mirror = null // Its picture is a second old at most, and the next one says so itself.
        reset()
      },
      // What's held until the video is at its round has come when it came. Or the first delay of every run would be none.
      scene: function scene(data, came) {
        var at = came === undefined ? now() : came
        if (data && data.r === coming && coming !== stage) held.push(function () { scene(data, at) })
        if (!data || data.r !== stage) return
        if (started()) {
          take(data, at)
          return
        }
        newest = data
        arrivedAt = at
        base = first = arrivedAt - data.t * STEP_MS
        delay = least
        paintedAt = null
        waiting.push(data)
        start()
      },
      frame: function frame(data, came) {
        var at = came === undefined ? now() : came
        if (data && data.r === coming && coming !== stage) held.push(function () { frame(data, at) })
        if (data && data.r === stage && started()) take(data, at)
      },
      intent: function (data) {
        if (!data || data.r !== stage || !panel || !panel.intent) return
        if (glass() && loop !== null) { cues.push(data); return }
        try {
          say(data, now())
        } catch (error) {
          reset()
          options.broke(error)
        }
      },
      mirror: function (said) {
        mirror = said && said.src ? said : null
        showMirror()
      },
      // For the test game: how smooth it is, and how old the picture is counted from the quickest frame.
      stats: function () {
        var sum = 0
        var worst = 0
        for (var i = 0; i < paints.length; i++) {
          sum += paints[i]
          worst = Math.max(worst, paints[i])
        }
        return {
          fps: sum > 0 ? Math.round(paints.length * 1000 / sum) : 0,
          worst: Math.round(worst),
          behind: from ? Math.max(0, Math.round(now() - first - head * STEP_MS)) : 0
        }
      }
    }
  }

  // A 960 by 540 picture as big as `parent` allows, whatever the TV's size. Returns its 2D context.
  function addCanvas(parent) {
    var box = document.createElement('div')
    var canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 540
    box.style.position = 'relative'
    box.style.flex = '1 1 0%'
    box.style.minHeight = '0'
    canvas.style.position = 'absolute'
    canvas.style.left = '0'
    canvas.style.top = '0'
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.objectFit = 'contain'
    box.appendChild(canvas)
    parent.appendChild(box)
    return canvas.getContext('2d')
  }

  root.HafaLive = { STEP_MS: STEP_MS, LEAST_DELAY_MS: LEAST_DELAY_MS, createPlayer: createPlayer, addCanvas: addCanvas }
  if (typeof module === 'object' && module.exports) module.exports = root.HafaLive
}(typeof window !== 'undefined' ? window : this))
