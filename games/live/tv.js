/* Draws a live round on the TV (old-browser-safe style). It gets `scene` and `frame` from the server and calls
 * the game's panel, which has three functions besides mount, update and unmount:
 *
 *   scene(everything)      a new round, the connection came back, or a crowded moment: start the picture from this
 *   frame(numbers)         once for every frame, in order, when its moment comes: put its changes in. After a
 *                          scene too, with the changes since the last frame, which that scene already has
 *   draw(from, to, mix)    every time the TV paints. The picture is between two frames, `mix` from 0 to 1
 *
 * When the TV fell behind and a newer scene is due as well, it goes there and leaves out what came before: that
 * scene has it all. It paints a little behind the newest frame, just enough that the next one is there in time. The signed
 * heartbeat is in tv.js and never waits for any of this.
 */
(function (root) {
  'use strict'

  var STEP_MS = 1000 / 30
  var LEAST_DELAY_MS = 70 // Frames are one or two steps apart, so this is one frame and a little.
  var MOST_DELAY_MS = 150
  var LOST_MS = 250 // Further off than this isn't jitter: the server or the network stopped for a while.
  var MOST_WAITING = 500 // 25 s of frames nobody painted. Then the page asks for a new start.

  function createPlayer(options) {
    var raf = options.raf
    var cancel = options.cancel
    var now = options.now
    var panel = null
    var stage = null // The round on the screen, from the view. null when nothing is being played.
    var from = null // The last frame shown.
    var waiting = [] // Frames, and scenes: those have `s`. The first of a round is always a scene.
    var newest = 0
    var base = 0 // When step 0 would have arrived, by the way frames have been arriving.
    var first = 0 // The same, for the frame that arrived soonest.
    var head = 0 // The step on the screen.
    var delay = LEAST_DELAY_MS
    var loop = null
    var paintedAt = 0
    var paints = []
    var emptied = false // With no panel: one that still comes has nothing to start from.

    function reset() {
      from = null
      waiting = []
      if (loop !== null) cancel(loop)
      loop = null
      paints = []
      emptied = false
    }

    function arrived(step, at) {
      var born = at - step * STEP_MS
      var off = born - base
      if (Math.abs(off) > LOST_MS) {
        base = born
        first = born
      } else {
        base += off * (off < 0 ? 0.3 : 0.05)
      }
      if (born < first) first = born
      newest = step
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
      if (!from) {
        from = waiting[0]
        head = from.t
      }
      var passed = paintedAt ? Math.min(at - paintedAt, 1000) : 0
      paintedAt = at
      paints.push(passed)
      if (paints.length > 60) paints.shift()

      var goal = (at - base - delay) / STEP_MS
      var next = head + passed / STEP_MS
      var off = goal - next
      if (Math.abs(off) * STEP_MS > LOST_MS) next = goal
      else next += off * 0.1
      if (next > newest && newest > from.t) delay = Math.min(MOST_DELAY_MS, delay + 4) // It ran out: wait longer.
      else delay = Math.max(LEAST_DELAY_MS, delay - passed / 500)
      head = Math.max(head, Math.min(next, newest))

      var due = 0
      var skip = 0
      for (; due < waiting.length && waiting[due].t <= head; due++) if (waiting[due].s !== undefined) skip = due
      waiting.splice(0, due).slice(skip).forEach(show)
      var to = waiting[0] || from
      panel.draw(from.f, to.f, to === from ? 0 : Math.max(0, head - from.t) / (to.t - from.t))
      loop = raf(run)
    }

    function run() {
      try {
        paint()
      } catch (error) {
        reset()
        options.broke(error)
      }
    }

    function started() { return from !== null || waiting.length > 0 }

    function start() {
      if (loop === null && panel && stage !== null && started()) loop = raf(run)
    }

    function take(data) {
      if (data.t <= newest) return
      arrived(data.t, now())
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
        if (number === stage) return
        stage = number
        reset()
      },
      attach: function (to) {
        panel = to
        if (emptied && !started()) {
          emptied = false
          options.behind()
        }
        start()
      },
      detach: function () {
        panel = null
        reset()
      },
      scene: function (data) {
        if (!data || data.r !== stage) return
        if (started()) {
          take(data)
          return
        }
        newest = data.t
        base = first = now() - data.t * STEP_MS
        delay = LEAST_DELAY_MS
        paintedAt = 0
        waiting.push(data)
        start()
      },
      frame: function (data) {
        if (data && data.r === stage && started()) take(data)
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

  root.HafaLive = { STEP_MS: STEP_MS, createPlayer: createPlayer, addCanvas: addCanvas }
  if (typeof module === 'object' && module.exports) module.exports = root.HafaLive
}(typeof window !== 'undefined' ? window : this))
