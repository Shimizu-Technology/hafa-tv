/* Shared media-element catch-up. All time and distance values are milliseconds. */
(function (root) {
  'use strict'
  var RATE_SETTLE = 350
  var CALIBRATION = 180
  var FREEZE_LIMIT = 100
  var steps = [35, 50, 80, 130, 200, 300, 450, 700, 1000, 1500]

  function create(player, options, clock) {
    var calm = options.calm || 20000, most = options.most || Infinity
    var floor = options.floor, pace = options.pace, slack = options.slack
    var base = options.target, target = base, lastWait, blocked = false, calibrated = false
    var timer, burst, correction = 0, started, row, rows = [], rate = 1

    function setRate(next) {
      if (rate === next) return
      player.playbackRate = next
      rate = next
      if (options.onRate) options.onRate(next)
    }

    function stop() {
      if (timer !== undefined) clock.clearTimeout(timer)
      timer = undefined
      setRate(1)
    }

    function change(next, at) {
      target = next
      row = { target: next, at: at, reached: null, held: 0, lastInRange: null }
      if (rows.length >= 16) rows.shift()
      rows.push(row)
    }

    function observe(behind, buffered) {
      if (buffered === undefined) buffered = behind
      var at = clock.now()
      if (started === undefined) {
        started = at
        change(target, at)
      }
      if (blocked) return
      if (target > base && at - lastWait >= calm) {
        lastWait = at
        var lower = steps.filter(function (step) { return step < target }).pop()
        change(Math.max(base, lower || base), at)
      }

      if (burst) {
        if (timer !== undefined && buffered <= floor + slack + correction) endBurst()
        if (timer !== undefined || at - burst.stopped < RATE_SETTLE) {
          row.lastInRange = null
          return
        }
        // Compare media progress to the same span at 1x, independent of how
        // much data arrived while the player was changing rates.
        var extra = (player.currentTime - burst.media) * 1000 - (at - burst.at)
        correction = Math.max(0, extra - burst.planned)
        calibrated = true
        burst = null
      }

      if (buffered >= floor && behind <= target + slack) {
        if (row.reached === null) row.reached = at - row.at
        if (row.lastInRange !== null) row.held += at - row.lastInRange
        row.lastInRange = at
      } else row.lastInRange = null
      var distance = Math.min(behind - target, buffered - floor - slack) - correction
      if (behind <= target + slack || distance < slack) return
      var duration = distance / (pace - 1)
      // Let the first burst expose the player's rate-change delay with buffer to spare.
      if (!calibrated) duration = Math.min(duration, CALIBRATION)
      burst = { at: at, media: player.currentTime, planned: duration * (pace - 1) }
      // Schedule the stop before changing the rate. Further appends are optional.
      timer = clock.setTimeout(endBurst, duration)
      setRate(pace)
    }

    function endBurst() {
      stop()
      burst.stopped = clock.now()
      burst.planned = Math.min(burst.planned, (burst.stopped - burst.at) * (pace - 1))
    }

    return {
      observe: observe,
      target: function (next) {
        stop()
        burst = null
        base = next
        if (row) change(base, clock.now())
        else target = base
      },
      waiting: function () {
        if (!row || blocked) return
        stop()
        burst = null
        blocked = true
        lastWait = clock.now()
        var higher = steps.find(function (step) { return step > target && step <= most }) || target
        if (higher !== target) change(higher, lastWait)
        else row.lastInRange = null
        return higher
      },
      playing: function () { blocked = false },
      // It's told to wait before it runs dry. That's no reason to stay further behind. False if it can't be just now.
      rest: function () {
        if (!row || blocked) return false
        stop()
        burst = null
        blocked = true
        row.lastInRange = null
        return true
      },
      // There's hardly anything left: no faster than it comes from here on. True if it was.
      slower: function () {
        if (timer === undefined) return false
        endBurst()
        return true
      },
      reached: function () { return row && row.reached !== null },
      status: function () {
        return rows.map(function (item) { return [item.target, item.reached, item.held, item.at - started] })
      },
      close: stop
    }
  }

  function meter() {
    var lastPiece, freshAt, time, movedAt, waitAt, counterAt, total = null, drops = null
    var freezes = 0, worst = 0, worstAt = null, activeGap = false, maxStep = 0, motion = 0
    var timeSteps = [], counterSteps = [], gaps = []
    // A game goes on for hours. This many is more than any measuring has.
    function keep(list, value) {
      list.push(value)
      if (list.length > 4000) list.shift()
    }
    function gap(at, duration) {
      if (!activeGap) freezes++
      if (duration > worst) { worst = duration; worstAt = at }
      if (!activeGap) keep(gaps, duration)
      else gaps[gaps.length - 1] = Math.max(duration, gaps[gaps.length - 1])
      activeGap = true
    }
    return {
      sample: function (at, mediaTime, piece, quality) {
        if (piece !== lastPiece) { lastPiece = piece; freshAt = at }
        if (quality && typeof quality.totalVideoFrames === 'number') {
          if (total !== null && quality.totalVideoFrames > total) {
            if (counterAt !== undefined) keep(counterSteps, at - counterAt)
            counterAt = at
          }
          total = quality.totalVideoFrames
          drops = quality.droppedVideoFrames
        }
        if (movedAt === undefined || mediaTime < time) { time = mediaTime; movedAt = at }
        // Until its first advance, the clock may be as coarse as one second.
        var stalledAfter = FREEZE_LIMIT + (maxStep || 1000)
        var elapsed = at - movedAt
        var fresh = freshAt > movedAt && at - freshAt <= FREEZE_LIMIT
        if (mediaTime > time) {
          var step = (mediaTime - time) * 1000
          var expected = step
          var stalled = elapsed - expected
          if (fresh && stalled > FREEZE_LIMIT) gap(movedAt, stalled)
          // Exclude seeks from the media clock's observed step sizes.
          if (step <= elapsed * 2 + FREEZE_LIMIT) {
            keep(timeSteps, step)
            maxStep = Math.max(maxStep, expected)
          }
          time = mediaTime
          movedAt = at
          motion++
          if (waitAt === undefined) activeGap = false
        } else if (fresh && elapsed > stalledAfter) {
          gap(movedAt, elapsed)
        }
        if (fresh && waitAt !== undefined && at - waitAt > FREEZE_LIMIT) gap(waitAt, at - waitAt)
      },
      waiting: function (at) { if (waitAt === undefined) waitAt = at },
      playing: function () { waitAt = undefined },
      status: function () {
        return { motion: motion, total: total, drops: drops, freezes: freezes, worst: worst, worstAt: worstAt,
          counterSteps: counterSteps, timeSteps: timeSteps, gaps: gaps }
      }
    }
  }

  root.HafaStageCatchUp = { create: create, meter: meter }
}(window))
