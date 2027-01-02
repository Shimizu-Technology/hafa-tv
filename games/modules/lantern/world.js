/*
 * Lantern Run painter contract, version 2.
 *
 * Round 5 chase framing is higher and further back with a steeper pitch.
 * The chase camera follows 21% of the lane shift and uses a shallower duck
 * dip. Each obstacle carries lensFade (0–1 visibility) as it approaches
 * the lens. Painters should dissolve it, and can omit it at zero.
 * fold is the 0–1 gate-opening motion. breakAmount starts only when a
 * booked hit or shield impact breaks the contacted piece. wave.wetEdge
 * is the deck-water boundary in lateral metres, measured from the road
 * centre. Water covers the boards to its right.
 *
 * Version 2 keeps the version 1 signatures and fields. Obstacles stay at
 * their course position (z + distance), including during hitstop. Obstacle
 * open means the solid has opened, and breakAmount animates from visual
 * contact; outcome is the later booking. pose.turn is 0 facing away to 1
 * facing the camera, pose.push is the planted-foot push from 0 to 1.
 * hud.streakRemainingMs pauses between scorable beats. The picture can
 * include retryProgress (0–1) from the rest frame.
 *
 * Additional wire slots: row[15] is [contact ms, lane, required move, shield]
 * on visual impact. runner[16] is [step x from, step x to, step ms, tuck
 * from, tuck to, duck ms, rise ms, jump ms, extra hang ms, beam clear ms].
 * runner[17] is the streak timer, runner[18] break light cm, and runner[19]
 * the seat's course distance in cm including the ramp push. runner[20] is
 * its camera seat (0 or 1). runner[21] is 1 while that seat is out of view.
 * Empty motion tuples are valid for a version 1 host.
 *
 * Load world.js before a painter. HafaLanternWorld.create({steady, sound})
 * returns {view(panel), intent(codes, atMs, sampleAgesMs), draw(picture), metrics()}.
 * picture is the live TV frame {from,to,newest,mix,ms,at,isStill,waitCount}.
 * ms is course time, at is monotonic presentation time. waitCount is -1
 * while waiting for the camera or a positive number during the resume count. intent codes are 1 left, 2 right,
 * 3 jump, 4 duck, 5 arms up. view is the existing room panel with step, people,
 * stageNumber, courseLength, pace and result.
 *
 * draw returns {version:2, at, clock, place, metres, title, ended, delivered,
 * endAt, waveWord, retryProgress, views, events}. One view per runner, in seat order:
 *   camera {x,y,z,yaw,pitch,fov,roll}, distance (absolute course metres),
 *   visualClock, animTime, stopped, lightMood, dim, speed, road, pose,
 *   obstacles, wave, hud. All coordinates are metres and angles radians.
 *   x is right, y up, z forward, relative to the runner's visible course origin.
 *   road {sample(z)} returns {x,y,heading,raised,raisedLane} at a forward offset.
 *   pose {x,y,z,roll,pitch,short,hop,deck,front,phase,phaseMs,joints,...}.
 *   joints {hip,shoulder,torso,leftKnee,rightKnee,leftArm,rightArm}: radians,
 *   positive pitch forward. phase is run, jump, duck, hit, finish or ready.
 *   obstacles[] {id,lane,kind,x,y,z,heading,contactMs,state,outcome,pickup}.
 *   pickups[] adds standalone lights in the phrase breaks, with the same shape.
 *   kind is open, wall, rail, boom or barrel. State is approaching or
 *   resolved. outcome 0 pending, 1 clear, 2 hit, 3 unsure, 4 shield, 5 mercy.
 *   pickup is null or {kind,x,y,z,collected}, kind light or spark.
 *   wave {rise,reach,pushback,wetLanes,wetEdge,phase} uses 0–1 strength, reach and
 *   pushback in metres, phase (calm/rising/surge/repelled), flash and depth (0–1), and wet lane indices 0 left, 1 centre, 2 right.
 *   hud {pips,score,streak,charge,armed,lesson,result}. Results use the live
 *   result object. Grey-only drawing aids are also exposed on each view.
 *   events[] {kind,at,clock,runner,rowId,lane} reports changes once per draw;
 *   contact reports the touch; it's only heard (scrape) when the game has booked it already. hit/shieldHit report booked damage.
 *   runner -1 is room-wide. rowId and lane are null when inapplicable.
 *   sound(name, level) is optional and receives the corresponding synthesizer cue.
 *
 * Frame values describe this draw. Consumers should copy any value they retain.
 * This module has no canvas, visual assets or WebGL dependency.
 */
(function (root) {
  'use strict'
  var FAR = 6400, CLEARS = 420
  var RANGE = 121, LANE_WIDTH = 1.72, POST_INTERVAL = 3.5
  var STEP = 1000 / 30
  var OPEN = 0, BLOCK = 1, RAIL = 2, BOOM = 3
  var CLEAR = 1, HIT = 2, SHIELD = 4

  function clamp(x, l, h) { return Math.min(h, Math.max(l, x)) }
  function mix(a, b, x) { return a + (b - a) * x }
  function ease(n) { n = clamp(n, 0, 1); return n * n * (3 - 2 * n) }
  function laneOf(n) { return (n - 1) * LANE_WIDTH }
  function roadAt(distance) {
    return 5.4 * Math.sin(distance / 31) + 2.1 * Math.sin(distance / 13)
  }
  // Where the places begin at each pace, in metres, then the finish, and the high roads [from, to in cm, lane]. The course
  // goes by time, so a slower run is a shorter one. presentation.test.mjs holds these numbers against course.mjs.
  var COURSES = {
    easy: { places: [0, 152, 345.5, 561.5, 663.5], high: [] },
    standard: { places: [0, 192, 453, 759, 907], high: [[19721, 27230, 3], [69668, 77706, 3]] },
    fast: { places: [0, 216, 513, 864, 1036], high: [[22201, 30820, 3], [79152, 88506, 3]] },
  }
  // The scenery was laid out for the standard run. `real` tells where a spot of it lies on the run of this pace, and
  // `standard` the other way round. The last 27 m, with the gate and the plaza, keep their size.
  function courseOf(pace) {
    var name = Object.prototype.hasOwnProperty.call(COURSES, pace) ? pace : 'standard', one = COURSES[name]
    if (one.grade) return one
    var goal = one.places[4], own = one.places.slice(0, 4).concat(goal - 27), base = COURSES.standard.places.slice(0, 4).concat(880)
    function along(from, to) {
      return function (d) {
        if (name === 'standard' || d <= 0) return d
        for (var i = 1; i < from.length; i++) if (d < from[i]) return to[i - 1] + (d - from[i - 1]) * (to[i] - to[i - 1]) / (from[i] - from[i - 1])
        return d - from[from.length - 1] + to[to.length - 1]
      }
    }
    one.pace = name
    one.goal = goal
    one.real = along(base, own)
    one.standard = along(own, base)
    one.grade = function (distance) { return gradeAt(distance, one.standard(distance)) }
    return one
  }
  // The way rises into the wood and sinks behind the storm wall: that belongs to the places. The small waves go by metres.
  function gradeAt(distance, spot) {
    var rise = 1.12 * ease((spot - 156) / 56) - 1.12 * ease((spot - 284) / 58)
    var drop = 1.45 * ease((spot - 419) / 6) - 1.45 * ease((spot - 558) / 49)
    return 0.65 * Math.sin(distance / 37) + 0.48 * Math.sin(distance / 16) + rise - drop
  }
  function raised(distance, boards) {
    if (!boards || boards.length < 3) return 0
    var start = boards[0] / 100, end = boards[1] / 100
    return 0.93 * ease((distance - start + 7) / 7) * (1 - ease((distance - end + 6) / 7))
  }
  function statsOf(samples) {
    if (!samples.length) return [0, 0, 0, 0]
    var all = samples.slice().sort(function (a, b) { return a - b })
    return [all.length, Math.round(all[Math.floor((all.length - 1) * 0.5)]),
      Math.round(all[Math.ceil((all.length - 1) * 0.95)]), Math.round(all[all.length - 1])]
  }
  // These courses use the same 180 ms ground step and airtime on the server and TV.
  var FRONT = { wall: 0.84, barrel: 1.06, rail: 0.50, boom: 0.56, open: 0.64 } // Half of each thing and half of the runner.
  var CONTACT_Z = 0.64, STEP_TIME = 180, JUMP_TIME = 465
  var IDLE_MOTION = [0, 0, -1e6, 0, 0, -1e6, -1e6, -1e6, 0, -1e6]

  function jumpLift(ms, hang) {
    if (ms <= 18 || ms >= JUMP_TIME + hang) return 0
    if (ms < 216) return 1.20 * (1 - Math.pow(1 - (ms - 18) / 198, 2.7))
    if (ms < 292 + hang) return 1.20 + 0.09 * Math.sin(Math.PI * (ms - 216) / (76 + hang))
    return 1.20 * (1 - Math.pow((ms - 292 - hang) / 173, 1.8))
  }

  function movement(state, time) {
    var from = state[0], to = state[1], step = time - state[2]
    var span = STEP_TIME * Math.max(1, Math.abs(to - from) / LANE_WIDTH)
    var stepProgress = clamp(step / span, 0, 1)
    var turn = Math.sin(Math.PI * stepProgress) * Math.sign(to - from)
    var dropAt = state[5], riseAt = state[6]
    var lower = mix(state[3], state[4], ease((time - dropAt) / (state[4] > state[3] ? 90 : 130)))
    var tuck = state[4] && time > riseAt ? lower * (1 - ease((time - riseAt) / 130)) : lower
    var jump = time - state[7], spanJump = JUMP_TIME + state[8]
    return { x: mix(from, to, ease(stepProgress)), lean: -turn * Math.PI * 16 / 180,
      tuck: tuck, hop: jumpLift(jump, state[8]), jump: jump, airborne: jump >= 0 && jump < spanJump,
      jumpSpan: spanJump, step: stepProgress, push: Math.sin(Math.PI * Math.min(1, stepProgress * 1.7)) }
  }

  function updateMotion(state, time, lane, isTucked, duckUntil, didJump, railAt) {
    var before = movement(state, time)
    var to = laneOf(lane)
    // Finish a takeoff from a planted foot, and defer steps queued in the air until landing.
    if (to !== state[1] && !before.airborne) {
      state[0] = before.x; state[1] = to; state[2] = time
    }
    if (didJump && !before.airborne) {
      // Starting a jump while mid-step completes the part already covered on the ground.
      state[0] = state[1] = before.x; state[2] = time
      state[7] = time
      state[8] = clamp(railAt - time - 300, 0, 250)
    }
    if (isTucked && (!state[4] || time > state[6])) {
      state[3] = before.tuck; state[4] = 1; state[5] = time; state[6] = 1e6; state[9] = duckUntil
    }
    if (!isTucked && state[4] && state[6] === 1e6) state[6] = Math.max(time, state[9], state[5] + 90)
  }

  // The same advancing deck edge is used for the water mesh and contact.
  function waterEdge(time, flaredAt, gentle) {
    var reach = 1.56 * ease((time - 36500) / 540)
    reach += (gentle ? 0 : 1.55) * ease((time - 39000) / 560)
    reach *= 1 - ease((time - 40450) / 900)
    if (flaredAt !== null) reach *= 1 - ease((time - flaredAt) / 420)
    return 2.62 - reach
  }

  function collisionWidth(move) { return move === BLOCK ? 0.68 : move === BOOM ? 1.05 : 0.95 }
  function collides(move, body) {
    if (move === BLOCK) return true
    if (move === RAIL) return body.hop < 0.53
    if (move === BOOM) return body.hop + 1.78 * (1 - 0.52 * body.tuck) > 1.32
    return false
  }

  function makeActor() {
    return {
      x: 0, aim: 0, lean: 0, tuck: 0, lane: 1, jump: 0, landed: 0, lastJump: -1e6, lastCue: -1e6,
      shield: -1e6, impact: -1e6, verdictAt: -1e6, burst: -1e6, brush: -1e6, stepCue: -1e6, pips: 3, pose: null,
      motion: IDLE_MOTION.slice(), contacts: {}, mercyAt: {}, impactClock: -1e6, coverUntil: -1e6,
      charge: 0, armed: 0, score: 0, light: 0, visualDistance: 0, deck: 0, streak: 0, streakAt: -1e6, applied: {}, warned: {}, foot: -1, pending: null
    }
  }


  function create(options) {
    options = options || {}
    var motion = !options.steady
    var sight = FAR, calm = false // What's further ahead than `sight` ms is still in the mist. calm: the water never gets to the middle.
    var breaths = [[13350,16400],[30500,33500],[45400,48500]]
    var events = [], runnerIndex = -1
    function event(kind, rowId, lane) {
      events.push({ kind: kind, at: at, clock: clock, runner: runnerIndex,
        rowId: rowId === undefined ? null : rowId, lane: lane === undefined ? null : lane })
    }
    function emit(name, level) { if (options.sound) options.sound(name, level) }
    var pulse = { reset: function () {}, tick: function (ms, stage, streak, lanterns) {
      if (options.beat) options.beat(ms, stage, streak, breaths.some(function (range) { return ms > range[0] && ms < range[1] }), lanterns)
    } }
    var actors = [makeActor(), makeActor()]
    var at = 0, last = null, clock = 0, metres = 0, stage = 0
    var visualClock = 0
    var view = {}, grade = courseOf().grade, playAt = -Infinity, ended = false, endAt = -Infinity, delivered = false, cueCounts = 0, outcomeCount = 0
    var frameGaps = [], delays = [], decisionDelays = [], taught = {}, tips = [null,null]
    var evening = new Date(Date.now() - 6 * 3600000).toDateString()
    try {
      var saved = JSON.parse(root.localStorage.getItem('hafa-lantern-lessons'))
      if (saved && saved.evening === evening && saved.kinds) taught = saved.kinds
    } catch (_) {}
    var titleAt = null, countdown = null, waveWord = false
    var known = Object.assign({}, taught), seats = [{}, {}] // What the evening knew before this run, and what each seat was shown in it.
    var hints = [{ text: '', passed: -1e6, since: null }, { text: '', passed: -1e6, since: null }]
    function reset() {
      known = Object.assign({}, taught); seats = [{}, {}]
      hints = [{ text: '', passed: -1e6, since: null }, { text: '', passed: -1e6, since: null }]
      actors = [makeActor(), makeActor()]
      at = clock = metres = stage = 0
      events = []
      last = null; countdown = null; titleAt = null; waveWord = false
      playAt = -Infinity; ended = false; endAt = -Infinity; delivered = false
      cueCounts = outcomeCount = 0
      frameGaps = []; delays = []; decisionDelays = []; tips = [null,null]
      if (options.resetBeat) options.resetBeat()
    }

    function cue(codes, now, ages) {
      if (!codes || view.step !== 'play') return
      codes.forEach(function (code, i) {
        if (!code || !actors[i] || actors[i].pips === 0 || code < 3 && actors[i].route > 0) return
        var actor = actors[i]
        actor.pose = { code: code, until: now + (code === 5 ? 380 : 230), at: now }
        actor.pending = { at: now, age: ages && ages[i] || 0 }
        actor.lastCue = now
        if (code < 3) { actor.stepCue = now; actor.stepSide = code === 1 ? 1 : -1; emit('step') }
        else if (code === 3) { actor.earlyJump = now; emit('rise') }
        else if (code === 4) { actor.earlyDuck = now; emit('duck') }
      })
    }

    function sceneView(next) {
      if (next.step === 'play' && (view.step !== 'play' || next.stageNumber !== view.stageNumber)) reset()
      var fromPlay = view.step === 'play'
      if (next.step === 'rest' && (fromPlay || !ended && next.result)) {
        ended = true
        endAt = fromPlay ? at : -Infinity
        var result = next.result && next.result.runners || []
        for (var i = 0; i < result.length; i++) {
          var one = result[i], actor = actors[one.seat === undefined ? i : one.seat]
          if (fromPlay && !one.delivered && one.health < actor.pips) {
            lastHit(actor)
            if (one.health === 0) { emit('musicDip'); emit('out') }
          }
          actor.pips = one.health
          actor.score = one.score
          actor.ended = !one.delivered
          actor.stopAt = fromPlay ? actor.visualDistance : one.distance
          metres = Math.max(metres, one.distance)
          if (!fromPlay) clock = Math.max(clock, one.endedAt)
        }
        delivered = result.some(function (runner) { return runner.delivered })
        if (!fromPlay) stage = clock >= 52000 ? 3 : clock >= 34000 ? 2 : clock >= 16000 ? 1 : 0
        if (fromPlay) emit('@medals', 1 + result.reduce(function (most, one) { return Math.max(most, one.medal || 0) }, 0))
        if (fromPlay && delivered) { event('delivered'); emit('finish') } else if (fromPlay) emit('over')
      } else if (fromPlay && next.step !== 'play') emit('@title') // Stopped in the middle.
      view = next
      grade = courseOf(next.pace).grade
      sight = next.sight || FAR
      calm = next.calm === undefined ? next.pace === 'easy' : next.calm
    }

    // The hit that takes the last lantern comes with the result instead of a frame: it breaks what was just touched, or else what was about to be.
    function lastHit(actor) {
      var open = null, key
      for (key in actor.contacts) if (!actor.contacts[key].done && at - actor.contacts[key].at < 1200) open = actor.contacts[key]
      if (!open) (actor.rows || []).forEach(function (row) {
        var z = row[10] / 100 - actor.visualDistance, move = row[2 + actor.lane]
        if (!open && !row[8] && !row[14] && move && !actor.contacts[row[0]] && z > -1.5 && z < 2.5) open = touched(actor, row, actor.lane, false)
      })
      actor.verdictAt = at; actor.effect = HIT
      if (!open) { actor.impact = at; actor.hitDistance = actor.visualDistance; return }
      settle(actor, open, HIT)
      events.push({ kind: 'hit', at: at, clock: clock, runner: actors.indexOf(actor), rowId: open.id, lane: open.lane })
    }

    function animate(actor, runner, dt, time) {
      if (!runner) return
      var nextLane = runner[3]
      actor.route = runner[11] || 0
      var count = runner[10] || 0
      if (runner[16] && runner[16].length) actor.motion = runner[16]
      else updateMotion(actor.motion, time, nextLane, runner[4], -1e6, count !== actor.jump, time)
      var body = movement(actor.motion, time)
      actor.body = body
      actor.x = body.x
      actor.lane = nextLane
      actor.aim = mix(actor.aim, body.x, 1 - Math.exp(-dt / (motion ? 76 : 60)))
      actor.lean = body.lean + (at - actor.stepCue < 105 ? actor.stepSide * Math.sin(Math.PI * (at - actor.stepCue) / 105) * 0.07 : 0)
      actor.tuck = body.tuck
      if (actor.motion[7] !== actor.lastJump) {
        actor.lastJump = actor.motion[7]
        actor.jumpSpan = body.jumpSpan
        if (actor.lastJump >= 0 && at - (actor.earlyJump || -1e6) > 250) emit('rise')
      }
      if (actor.motion[5] !== actor.lastDuck) {
        if (actor.lastDuck !== undefined && at - (actor.earlyDuck || -1e6) > 250) emit('duck')
        actor.lastDuck = actor.motion[5]
      }
      actor.jump = count
      if (actor.pending) {
        cueCounts += 1
        delays.push(Math.max(0, at - actor.pending.at) + actor.pending.age)
        actor.pending = null
      }
      if (runner[0] < actor.pips && runner[0] === 0) emit('out')
      if (actor.landed !== actor.lastJump && actor.lastJump >= 0 && body.jump >= body.jumpSpan) {
        actor.landed = actor.lastJump
        actor.landingAt = at
        if (actor.pips > 0) { event('landed'); emit('land') }
      }
      actor.pips = runner[0]; actor.score = runner[1]; actor.charge = runner[5]; actor.armed = runner[6]
      if (runner[2] !== actor.streak && (runner[2] === 3 || runner[2] === 6)) {
        actor.streakAt = at
        actor.multiplier = runner[2] === 3 ? 2 : 3
        emit('@reached', runner[2] + 1) // Which one it is: the pulse tells of a streak only after this, and only the longest one.
        emit('streak')
      }
      actor.streak = runner[2]
      actor.streakLeft = runner[17] === undefined ? 3600 : runner[17]
      actor.light = mix(actor.light, clamp(actor.streak / 9, 0, 1), 1 - Math.exp(-dt / (actor.streak ? 800 : 270)))
      var boards = runner[12]
      var onRamp = boards && actor.route >= 0 && nextLane + 1 === boards[2]
      var deck = onRamp ? raised(metres, boards) : 0
      actor.deck = mix(actor.deck, deck, 1 - Math.exp(-dt / 64))
      if (actor.armed && !actor.wasArmed) {
        actor.shield = at
        actor.flareAt = at
        actor.flareDistance = actor.visualDistance
        event('flare')
        emit('flare')
      }
      actor.wasArmed = actor.armed
      actor.ended = runner[7]
      for (var key in actor.contacts) if (!actor.contacts[key].done && at - actor.contacts[key].at > 900) settle(actor, actor.contacts[key], CLEAR)
      var surge = runner[13] || []
      if (surge[0] === 2 && (!actor.surge || actor.surge[0] !== 2)) emit('wash')
      if (time >= 36100 && !actor.surgeStarted) { actor.surgeStarted = true; if (runnerIndex === 0) emit('surge') }
      actor.surge = surge
      actor.streakAtMs = runner[14]
      if (runner[15] && runner[15] !== actor.breathMask) { emit('clear'); event('light') }
      actor.breathMask = runner[15] || 0
      var rows = actor.rows = runner[9]
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], until = row[1] - time, id = row[0]
        var approaching = row[2 + nextLane]
        if (!row[8] && until > 95 && until <= 300 && approaching !== OPEN &&
            !actor.ended && !actor.warned[id]) {
          actor.warned[id] = true
          emit(approaching === RAIL ? 'warnRail' : approaching === BOOM ? 'warnBoom' : 'warnBlock')
        }
        if (row[8] && actor.applied[id] === undefined && (until <= 100 || row[15] && row[15].length)) {
          actor.applied[id] = at
          book(actor, row, metres)
          var late = Math.max(0, time - row[1])
          if (late < 1100) {
            if (row[15] && row[15].length) {
              outcomeCount++
              decisionDelays.push(Math.max(0, time - row[15][0]))
            }
            if (row[9] === 1) {
              actor.brush = at
              if (actor.contacts[id]) actor.grazeAt = at
              emit('brush')
            }
            if (row[8] === CLEAR && !(row[15] && row[15].length) && (row[9] || row[5] >= 0 || row.slice(2, 5).some(Boolean))) {
              actor.burst = at
              actor.effect = CLEAR
              event(row[9] === 2 ? 'spark' : 'cleared', id, actor.lane)
              emit(row[9] === 2 ? 'spark' : 'clear')
            }
            if (row[8] === HIT || row[8] === SHIELD) {
              actor.verdictAt = at
              actor.effect = row[8]
              if (row[8] === SHIELD) actor.shield = at
              var affected = row[15] && row[15][1]
              event(row[8] === SHIELD ? 'shieldHit' : 'hit', id, affected)
              event('miss', id, affected)
              emit('musicDip')
              emit(row[8] === SHIELD ? 'shield' : 'hit')
              actor.coverUntil = (row[15] && row[15][0] || row[1]) + 2000
            }
          }
        }
      }
      var foot = Math.floor(metres / (stage > 1 ? 3.15 : 2.55))
      if (time >= 0 && foot !== actor.foot && !actor.ended && runnerIndex === 0 && !body.airborne && at - actor.lastCue > 170) emit('step')
      actor.foot = foot
    }

    // The camera's word about a touch. What was touched has waited for it in front of the runner: now it breaks there, or it is tossed aside.
    function book(actor, row, distance) {
      var touch = actor.contacts[row[0]], counts = row[8] === HIT || row[8] === SHIELD
      if (!touch) {
        if (!counts || row[14]) return
        var lane = row[15] && row[15].length ? row[15][1] : actor.lane
        touch = touched(actor, row, lane, row[8] === SHIELD, distance)
      }
      settle(actor, touch, counts ? row[8] : CLEAR)
    }
    function touched(actor, row, lane, shielded) {
      return actor.contacts[row[0]] = { id: row[0], at: at, lane: lane, move: row[2 + lane], shield: shielded, row: row, done: 0, doneAt: 0, side: 0 }
    }
    function inHand(touch) { return Boolean(touch) && (at - touch.at < 1900 || ended && endAt - touch.at < 1900) }
    function settle(actor, touch, done) {
      if (touch.done) return
      var beside = laneOf(touch.lane) - actor.x
      touch.done = done; touch.doneAt = at
      touch.side = Math.abs(beside) > 0.3 ? Math.sign(beside) : touch.lane === 1 ? (touch.id % 2 ? 1 : -1) : touch.lane - 1
    }

    function countAt(play, waitCount) {
      if (waitCount < 0) return
      var next = waitCount > 0 ? waitCount : play < 0 ? Math.ceil(-play / 1000) : 0
      if (next !== countdown && (next > 0 || countdown > 0)) emit(next > 0 ? 'ready' : 'go')
      countdown = next
    }

    function remember(kind) {
      taught[kind] = true
      try { root.localStorage.setItem('hafa-lantern-lessons', JSON.stringify({ evening: evening, kinds: taught })) }
      catch (_) {}
    }

    // Right behind a row comes the word on it ("Close!", "Ouch!"). A hint that began there would flash for two pictures and give way.
    function hint(runner, index, time) {
      var one = hints[index], away = Boolean(runner && runner[21])
      // The camera often misses somebody for a picture or two. That is no reason to call them back.
      one.since = away ? one.since === null ? at : one.since : null
      if (away && at - one.since > 400) return one.text = 'Step back in'
      var text = lesson(runner, index, time)
      for (var i = 0; runner && i < runner[9].length; i++) if (runner[9][i][1] <= time) one.passed = Math.max(one.passed, runner[9][i][1])
      if (text !== one.text && time - one.passed < 420) text = ''
      return one.text = text
    }

    function lesson(runner, index, time) {
      var tip = tips[index]
      if (tip && time <= tip.end) return tip.label
      if (!runner || time < 600) return ''
      var words = ['','Move aside','Jump','Duck','Watch it roll'], learned = seats[index]
      var rows = runner[9]
      for (var beat = 0; beat < rows.length; beat++) {
        var ahead = rows[beat][1] - time
        if (rows[beat][12] > 0 && ahead >= 0 && ahead <= 2200) {
          return highRoad(rows, rows[beat][12] - 1)
        }
        if (rows[beat][13] && ahead >= 0 && ahead <= 1600) return 'Barrel ahead'
      }
      if (view.news && rows[0] && rows[0][0] === 1 && FREE.indexOf(view.news) >= 0 && time < rows[0][1]) return 'Just a try'
      if (time >= 1700 && time < 2200 && rows[0] && rows[0][2] === RAIL && rows[0][3] === RAIL && rows[0][4] === RAIL) return 'Hurdle ahead'
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i]
        if (row[1] < time || row[1] - time > Math.min(1920, sight)) continue
        var kind = row[13] ? 4 : row[runner[3] + 2]
        // Too late to act on, it would only flash: the next one can teach it. And what one of two has seen, the other still hasn't.
        if (!kind || known[kind] || learned[kind] || row[1] - time < 700) continue
        learned[kind] = true
        remember(kind)
        tips[index] = { label: words[kind], end: row[1] + 170 }
        return words[kind]
      }
      return ''
    }


    // What the high road asks for, from its own gates.
    function highRoad(rows, lane) {
      var moves = [], sparks = 0
      rows.forEach(function (row) {
        if (row[12] !== -lane - 1) return
        var word = row[2 + lane] === RAIL ? 'jump' : row[2 + lane] === BOOM ? 'duck' : ''
        if (word && moves.indexOf(word) < 0) moves.push(word)
        if (row[6] && row[5] === lane) sparks++
      })
      if (sparks) moves.push(['', 'a spark', 'two sparks', 'three sparks'][Math.min(3, sparks)])
      return 'High road: ' + moves.join(', ')
    }

    function poseOf(actor, time, title) {
      var body = actor.body || movement(actor.motion, time)
      var knock = at - actor.impact
      var hit = knock < 360
      var turn = ended ? ease((at - endAt) / 240) : title ? 1 : 0
      var front = turn > 0.5
      var jumping = body.airborne
      var hop = body.hop
      var tuck = body.tuck
      var sinceLanding = at - (actor.landingAt || -1e6)
      var landing = sinceLanding < 132 ? Math.sin(Math.PI * sinceLanding / 132) * 0.19 : 0
      var pushed = hit && motion ? -0.40 * Math.sin(Math.PI * knock / 360) : 0
      var stride = Math.sin((actor.visualDistance || 0) * (stage > 1 ? 1.0 : 1.22))
      var energy = actor.ended || ended || title ? 0.03 : Math.max(0.12, 1 - tuck * 0.92)
      var compress = jumping && body.jump < 35 ? 0.09 * Math.sin(Math.PI * body.jump / 35) : landing
      var short = 1 - tuck * 0.52 - compress
      var roll = motion ? actor.lean + (hit ? 0.17 * Math.sin(knock / 80) * (1 - knock / 360) : 0) : 0
      var coast = stride * energy, dip = tuck * 0.39

      return { x: actor.x, y: hop + actor.deck, z: pushed, roll: roll,
        pitch: hit ? -0.28 : 0.17 + dip + (jumping ? 0.21 : 0), short: short, hop: hop, deck: actor.deck,
        front: front, turn: turn, push: body.push, hit: hit, knock: knock, jumping: jumping, coast: coast, dip: dip,
        phase: title ? 'ready' : ended ? 'finish' : hit ? 'hit' : jumping ? 'jump' : tuck > 0.55 ? 'duck' : 'run',
        phaseMs: hit ? knock : jumping ? body.jump : at - (actor.pose ? actor.pose.at : 0),
        joints: { hip: roll, shoulder: coast * 0.22, torso: dip,
          leftKnee: Math.max(0,-coast) * 0.65, rightKnee: Math.max(0,coast) * 0.65,
          leftArm: coast * 0.57, rightArm: -coast * 0.57 } }
    }

    function contact(rows, distance, actor) {
      var body = actor.body
      if (!body || actor.ended) return
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], id = row[0], z = row[10] / 100 - distance
        var booked = row[15] && row[15].length && row[15]
        if (actor.contacts[id] || row[8] === 5 || !row[14] && clock < actor.coverUntil) continue
        if (row[14] ? !booked || clock < booked[0] : z > CONTACT_Z || z < (booked ? -2.5 : -0.25)) continue
        var lane = -1
        if (booked) lane = booked[1]
        else {
          for (var j = 0; j < 3; j++) {
            var move = row[2 + j]
            if (Math.abs(body.x - laneOf(j)) < collisionWidth(move) && collides(move, body)) { lane = j; break }
          }
        }
        if (lane < 0) continue
        var shielded = !row[14] && (booked ? booked[3] : actor.armed)
        touched(actor, row, lane, shielded)
        actor.impact = at
        actor.impactClock = clock
        actor.hitDistance = distance
        if (!row[8]) actor.effect = 0
        actor.burst = at
        event('contact', id, lane)
        if (booked) emit('scrape')
        return
      }
    }

    // How far before the runner's middle the middle of a thing is when its front face touches them.
    // From the touch until the camera's word it is pushed along there, rocking: both answers can follow from that, and it is never run through.
    function carry(item, touch, distance, boards) {
      var front = FRONT[item.kind], center = roadAt(distance), base = grade(distance)
      var since = at - touch.at, after = touch.done ? at - touch.doneAt : 0, t = after / 1000
      var hit = touch.done === HIT || touch.done === SHIELD, tossed = touch.done && !hit
      var shove = ease(since / 60), ahead = Math.max(front, item.z)
      var spot = distance + ahead
      item.home = { x: item.x, y: item.y, z: item.z }
      item.touch = { age: since, answered: touch.done, after: after, shove: shove, side: touch.side, pitch: 0, roll: 0, turn: 0, front: front }
      item.x = roadAt(spot) - center + laneOf(item.lane)
      item.y = grade(spot) - base + (boards && item.lane + 1 === boards[2] ? raised(spot, boards) : 0)
      item.z = ahead
      item.barrelX = item.x
      item.fold = item.vanishing = 0
      var rock = motion ? Math.sin(since / 31) * Math.exp(-since / 190) : 0
      item.touch.pitch = (item.kind === 'rail' ? 0.42 : item.kind === 'boom' ? 0.34 : 0.13) * shove + rock * 0.07
      item.touch.roll = rock * 0.05; item.touch.turn = rock * 0.06
      if (hit) { item.breakAmount = 0.03 + 0.97 * ease(after / 310); item.breakAge = after }
      if (tossed) {
        item.x += touch.side * (1.2 * t + 15 * t * t)
        item.y += (item.kind === 'boom' ? 4.6 : 5.0) * t - 11 * t * t
        item.z += 2.6 * t - 9 * Math.max(0, t - 0.34)
        item.touch.roll -= touch.side * 5.5 * t; item.touch.pitch += 2.4 * t; item.touch.turn += touch.side * 1.5 * t
        if (after > 900) item.vanishing = 1
        item.barrelX = item.x
      }
    }

    function placeObstacles(rows, distance, now, boards, actor) {
      var items = []
      var center = roadAt(distance), base = grade(distance)
      // What was touched stays in the picture until its pieces have landed, also when its row is no longer sent.
      var sent = {}
      for (var k = 0; k < rows.length; k++) { sent[rows[k][0]] = true; if (actor.contacts[rows[k][0]]) actor.contacts[rows[k][0]].row = rows[k] }
      for (var key in actor.contacts) if (!sent[key] && inHand(actor.contacts[key])) rows = rows.concat([actor.contacts[key].row])
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], spot = row[10] / 100, z = spot - distance
        if (z < -8 && !inHand(actor.contacts[row[0]]) || z > RANGE) continue
        var age = now - row[1], impact = actor.contacts[row[0]]
        var since = at - (impact ? impact.at : actor.applied[row[0]])
        var offset = roadAt(spot) - center
        var pitch = Math.atan2(roadAt(spot + 3) - roadAt(spot), 3)
        var floor = grade(spot) - base
        var mercy = row[8] === 5 || row[1] > actor.impactClock && row[1] <= actor.coverUntil && !impact
        if (mercy && actor.mercyAt[row[0]] === undefined) actor.mercyAt[row[0]] = at
        var signal = age > -330 ? 1.0 : 0.76
        for (var lane = 0; lane < 3; lane++) {
          var move = row[14] ? OPEN : row[lane + 2], x = offset + laneOf(lane)
          var y = floor + (boards && lane + 1 === boards[2] ? raised(spot, boards) : 0)
          var kind = move === BLOCK ? row[13] ? 'barrel' : 'wall' : move === RAIL ? 'rail' : move === BOOM ? 'boom' : 'open'
          var sweep = ease((age + 1600) / 1250)
          var mine = impact && impact.lane === lane && kind !== 'open'
          // A piece of the same row beside the one that was touched gives way only when the runner gets to it.
          if (impact && !mine && kind !== 'open' && impact.beside === undefined && z < 1.6 && z > -0.9 && Math.abs(laneOf(lane) - actor.x) < 1.35) impact.beside = at
          var aside = impact && !mine && impact.beside !== undefined && Math.abs(laneOf(lane) - actor.x) < 2.2
          var open = Boolean(mercy || mine || aside)
          var foldAge = mine ? -1 : aside ? at - impact.beside : mercy ? at - actor.mercyAt[row[0]] : -1
          var fold = open && isFinite(foldAge) ? ease(foldAge / 110) : 0
          var item = { id: row[0], row: row, lane: lane, kind: kind, move: move, x: x, y: y, z: z, offset: offset,
            heading: pitch, contactMs: row[1], outcome: row[8], pending: !!impact && !row[8], ageMs: age,
            state: row[8] ? 'resolved' : 'approaching', open: open, breakAmount: 0, breakAge: null, touch: null,
            fold: fold, vanishing: move === BLOCK ? fold : 0, signal: signal,
            phraseBeat: row[11], roller: row[13], barrelX: row[13] ? offset + mix(laneOf(row[13] - 1), laneOf(lane), sweep) : x,
            barrelRoll: sweep * 4, pickup: lane === row[5] && (!row[8] || row[9] >= 2 && since < 220)
              ? { kind: row[6] ? 'spark' : 'light', x: x, y: y + (move === RAIL ? 1.17 : move === BOOM ? 0.34 : 0.48), z: z,
                  collected: row[9] >= 2, flight: row[9] >= 2 ? ease(since / 220) : 0 } : null }
          if (mine) carry(item, impact, distance, boards)
          items.push(item)
        }
      }
      return items
    }

    function sampleRoad(distance, boards) {
      return function (z) {
        var spot = distance + z
        return { x: roadAt(spot) - roadAt(distance), y: grade(spot) - grade(distance),
          heading: Math.atan2(roadAt(spot + 2) - roadAt(spot), 2),
          raised: raised(spot, boards), raisedLane: boards && boards[2] ? boards[2] - 1 : null }
      }
    }

    function waveAt(time, actor) {
      var surge = actor.surge || []
      var rise = ease((time - 33100) / 3800) * (1 - ease((time - 41900) / 1200))
      var pushback = surge[0] === 1 ? 4 * ease((time - surge[1]) / 360) : 0
      var edge = waterEdge(time, surge[0] === 1 ? surge[1] : null, calm)
      var lanes = edge <= 0 ? [2,1] : edge <= LANE_WIDTH ? [2] : []
      var reach = (3.65 + 1.66 * ease((time - 38000) / 1200)) * rise
      var flash = surge[0] === 1 ? ease(1 - (time - surge[1]) / 950) : 0
      return { rise: rise * (1 - pushback * 0.16), reach: reach,
        pushback: pushback, wetLanes: lanes, wetEdge: edge, flash: flash, depth: rise,
        phase: surge[0] === 1 ? 'repelled' : lanes.length ? 'surge' : rise ? 'rising' : 'calm' }
    }

    function draw(picture) {
      at = picture.at
      var dt = last === null ? STEP / 2 : clamp(at - last, 0, 48)
      var gap = last === null ? 0 : at - last
      last = at
      var frontFrame = picture.from || picture.newest
      var nextFrame = picture.to || frontFrame
      var runnerData = frontFrame && frontFrame[2] || []
      var results = view.result && view.result.runners || []
      var drawing = view.step === 'play' || view.step === 'rest'
      var title = view.step === 'ready'
      var active = drawing && !ended
      if (active && picture.ms >= 0) {
        if (playAt === -Infinity) playAt = at
        else if (gap > 0 && frameGaps.length < 10000) frameGaps.push(gap)
      }
      if (active) {
        var from = picture.from || picture.newest
        var to = picture.to || picture.newest
        clock = picture.ms
        metres = from && to ? mix(from[1], to[1], picture.mix) / 100 : 0
        var chapter = Math.max(0, from && from[0] || 0)
        if (chapter !== stage && chapter === 2) {
          emit('wave')
          waveWord = !taught.wave
          if (waveWord) remember('wave')
        }
        stage = chapter
        countAt(clock, picture.waitCount)
        for (var i = 0; i < runnerData.length; i++) {
          runnerIndex = i
          var seat = runnerData[i][20] === undefined ? i : runnerData[i][20]
          animate(actors[seat], runnerData[i], dt, clock)
        }
        runnerIndex = -1
        if (!picture.isStill && clock >= 0) {
          pulse.tick(clock, stage, runnerData.reduce(function (streak, data) { return Math.max(streak, data[2]) }, 0),
            // For the music they carry the light together: one less for each that anybody lost. The last one is never taken from it while it plays.
            Math.max(1, 3 - runnerData.reduce(function (lost, data) { return lost + 3 - data[0] }, 0)))
        }
      } else if (title) {
        if (titleAt === null) titleAt = at
        metres = 0
      }
      var persons = title ? 1 : (ended && results.length || runnerData.length || view.people || 1)
      var nextRunners = nextFrame && nextFrame[2] || []

      var views = []
      for (var index = 0; index < persons; index++) {
        var data = runnerData[index]
        var one = ended && results[index]
        var seat = one && one.seat !== undefined ? one.seat : data && data[20] !== undefined ? data[20] : index
        if (ended && data && data[20] !== undefined && data[20] !== seat) data = null
        var actor = actors[seat]
        var animTime = title ? at - titleAt : ended ? 0 : clock
        runnerIndex = index
        var next = nextRunners.find(function (runner, i) { return (runner[20] === undefined ? i : runner[20]) === seat })
        var pathDistance = data && next && data[19] !== undefined && next[19] !== undefined
          ? mix(data[19], next[19], picture.mix) / 100 : metres
        if (data && active && !picture.isStill && !data[21]) contact(data[9], pathDistance, actor)
        runnerIndex = -1
        var tight = at - actor.impact, stopped = tight >= 0 && tight < 67
        var recover = tight < 67 ? 0 : ease((tight - 67) / 143)
        var paceBack = recover * (0.34 + 0.66 * ease((tight - 260) / 205))
        var slowed = actor.hitDistance === undefined ? pathDistance : mix(actor.hitDistance, pathDistance, paceBack)
        // Out of light: the runner stumbles to a stop right there, behind what broke, instead of being set on to where the run ended.
        var out = ended && !(one && one.delivered) && actor.stopAt !== undefined
        var distance = title ? metres : out ? actor.stopAt + (motion ? 1.1 * (1 - Math.exp(-(at - endAt) / 260)) : 0) : ended ? metres + (delivered ? 2.8 * ease((at - endAt) / 580) : 0) : slowed
        var flareAge = at - (actor.flareAt || -1e6)
        if (active && flareAge < 210) {
          distance = mix(actor.flareDistance, distance, 0.45 + 0.55 * ease((flareAge - 67) / 143))
        }
        actor.visualDistance = distance
        visualClock = clock - (tight < 210 ? (1 - recover) * Math.max(0, tight) : 0)
        var shake = motion && tight < 280 ? Math.sin(tight / 21) * (1 - tight / 280) * 0.10 : 0
        var crash = at - actor.verdictAt
        if (motion && crash >= 0 && crash < 340) shake += Math.sin(crash / 19 + 1) * Math.pow(1 - crash / 340, 2) * 0.20
        var drift = motion && !title ? actor.aim * 0.21 : 0
        var landing = at - (actor.landingAt || -1e6)
        var load = landing < 165 ? Math.sin(Math.PI * landing / 165) * 0.16 : 0
        var brush = motion ? Math.max(0, 1 - (at - actor.brush) / 230) : 0
        var speed = ease(Math.max(0, clock) / 60000)
        var bend = roadAt(distance + 14) - roadAt(distance)
        var gradeAhead = grade(distance + 11) - grade(distance)
        var height = title ? 2.20 : persons === 2 ? 2.98 : 2.66
        var launch = motion && clock >= 0 && clock < 440 ? Math.sin(Math.PI * clock / 440) : 0
        var camera = {
          x: (title ? 0.53 : drift + bend * 0.15) + shake + brush * actor.lean * 0.24,
          y: height + (motion ? actor.deck * 0.59 - actor.tuck * 0.15 + (actor.body ? actor.body.hop * 0.14 : 0) - load : 0) + shake * 0.40,
          z: title ? -3.9 : persons === 2 ? -6.3 : -4.45 + brush * 0.15,
          yaw: title ? -0.095 : drift * 0.107 + bend * 0.048,
          pitch: title ? 0.20 : 0.29 - gradeAhead * 0.035 + (motion ?
            actor.tuck * 0.036 - (actor.body ? actor.body.hop * 0.045 : 0) : 0),
          fov: (persons === 2 ? 0.92 : 58 * Math.PI / 180) + (motion && !title ?
            (10 * speed + 3 * actor.light + (actor.route > 0 ? 2 * actor.deck : 0)) * Math.PI / 180 + launch * 0.035 : 0)
        }

        // Half a picture is narrow, and the road bends. So for two the camera stands on the road behind its runner, looks along
        // the bend, and never lets the runner nearer to the side than about half way.
        if (persons === 2 && !title) {
          var back = -camera.z, aim = motion ? actor.aim : actor.x
          var behind = roadAt(distance - back) - roadAt(distance), turnTo = (roadAt(distance + 9) - roadAt(distance)) * 0.8 + aim * 0.35
          camera.x = behind * 0.75 + aim * 0.5 + shake + brush * actor.lean * 0.24
          camera.yaw = Math.atan2(turnTo - camera.x, 9 + back)
          var side = Math.atan2(actor.x - camera.x, back) - camera.yaw
          camera.yaw += side - 0.20 * Math.tanh(side / 0.20)
        }

        var wave = waveAt(visualClock, actor)
        camera.roll = motion ? actor.lean * 0.19 + shake * 0.20 + wave.flash * 0.045 * Math.sin(flareAge / 92) : 0
        if (stopped && actor.lastCamera) camera = actor.lastCamera
        actor.lastCamera = camera
        if (ended && delivered) {
          var orbit = ease((at - endAt) / 450) * 0.61
          camera.x = actor.x + Math.sin(orbit) * 3.2
          camera.z = -Math.cos(orbit) * 3.2
          camera.y = 1.85 + orbit * 0.84
          camera.yaw = -orbit * 1.35
          camera.pitch = 0.13 - orbit * 0.26
        }
        var boards = data && data[12]
        var dim = tight < 420 ? ease(1 - tight / 420) * 0.43 : 0
        var obstacles = data ? placeObstacles(data[9], distance, visualClock, boards, actor) : []
        for (var obstacle = 0; obstacle < obstacles.length; obstacle++) {
          var depth = obstacles[obstacle].z - camera.z
          obstacles[obstacle].lensFade = ease((depth - 1.95) / 2.8) * (sight < FAR ? ease((sight + CLEARS + obstacles[obstacle].ageMs) / CLEARS) : 1)
        }
        animTime = stopped ? visualClock : animTime
        var pose = poseOf(actor, animTime, title)
        if (stopped && actor.lastPose) {
          actor.stopPose = actor.lastPose
          pose = actor.stopPose
        } else if (tight < 210 && actor.stopPose) {
          var hold = ease((tight - 67) / 143)
          var fields = ['x', 'y', 'hop', 'short', 'deck', 'roll', 'coast', 'dip']
          for (var field = 0; field < fields.length; field++) {
            var key = fields[field]
            pose[key] = mix(actor.stopPose[key], pose[key], hold)
          }
        }
        var road = sampleRoad(distance, boards)
        var pickups = []
        for (var light = 0; light < breaths.length; light++) {
          var range = breaths[light], when = (range[0] + range[1]) / 2
          var pz = data && data[18] ? data[18][light] / 100 - distance
            : (when - visualClock) * (0.011 + Math.max(0, visualClock) * 0.000000132)
          var collected = Boolean(actor.breathMask & (1 << light))
          if (pz < -1.5 || pz > 65) continue
          var trail = road(pz)
          pickups.push({ kind: 'light', x: trail.x + laneOf(light % 2 ? 0 : 2), y: trail.y + 0.12, z: pz, collected: collected })
        }
        actor.lastPose = pose
        views.push({ camera: camera, distance: distance, visualClock: visualClock, animTime: animTime,
          stopped: stopped, lightMood: actor.light, dim: dim, speed: speed, road: { sample: road },
          pose: pose, obstacles: obstacles, pickups: pickups,
          wave: wave, seat: seat, hud: { pips: actor.pips, score: actor.score, streak: actor.streak,
            charge: actor.charge, armed: actor.armed, streakRemainingMs: actor.streakLeft, lesson: title ? '' : hint(data, seat, clock),
            result: one || null },
          actor: actor, runnerData: data, boards: boards })
      }
      var frame = { version: 2, at: at, clock: clock, place: stage, metres: metres, title: title, waitCount: picture.waitCount || 0,
        ended: ended, delivered: delivered, endAt: endAt, waveWord: waveWord, retryProgress: clamp(picture.retryProgress || 0, 0, 1), views: views, events: events }
      events = []
      return frame
    }

    return { view: sceneView, intent: cue, draw: draw, metrics: function () {
      return { gaps: statsOf(frameGaps), input: statsOf(delays), decision: statsOf(decisionDelays),
        cues: cueCounts, outcomes: outcomeCount, roadsideSpacing: POST_INTERVAL }
    } }
  }

  // On the card of somebody with a lantern who got to the end and didn't light the tower: why, in two lines. Both painters have it from here.
  function whyNot(result) {
    return result && result.almost ? ['Step, jump and duck', 'to light the tower'] : result && result.unseen ? ['The camera lost you', 'at the very end'] : null
  }

  // What a level brings that the one before didn't have. The first of them is a try, and takes no lantern (levels.mjs).
  var NEWS = { barrel: 'The barrel rolls to your lane', squeeze: 'Only one way through', both: 'Step aside, then jump or duck', fork: 'The high road has the sparks',
    storm: 'The water reaches the middle', fast: 'A faster road', quick: 'One right after the other', mixed: 'Jump or duck? Look at your lane', mist: 'Mist. Look closely' }
  var FREE = ['barrel', 'squeeze', 'both', 'quick', 'mixed', 'mist']
  function levelOf(view) {
    return view && view.level ? { name: 'Level ' + view.level, news: view.news ? 'New: ' + NEWS[view.news] : '' } : null
  }
  // The card of a run that's over, and what comes next. Both painters have the words from here.
  function cardOf(view, result, score) {
    var best = Math.max(view.levelBest || 0, score), isBest = result.score > 0 && result.score >= best, number = function (n) { return Math.round(n).toLocaleString('en-US') }
    var toStorm = Math.round(courseOf(view.pace).places[2]) - 8, next = result.endedAt < 33500 ? toStorm : view.courseLength || courseOf(view.pace).goal
    var on = view.level ? ' on level ' + view.level : ''
    return {
      title: !result.delivered ? '' : view.level ? 'Level ' + view.level + ' done!' : 'Lantern delivered!',
      isBest: isBest,
      best: isBest ? (on ? 'New best' + on + '!' : 'Best of the evening!') : (on ? 'Best' + on + ': ' : 'Evening best ') + number(best),
      line: !result.delivered ? number(Math.max(1, next - result.distance)) + ' m to the ' + (next === toStorm ? 'storm' : 'tower')
        : view.level ? 'Level ' + (view.level + 1) + ' is open!' : 'Next: ' + number(Math.ceil((best + 1) / 500) * 500),
      again: !view.levelNext ? 'Both hands up to run again' : view.last ? 'Next time: level ' + view.levelNext : 'Both hands up for level ' + view.levelNext
    }
  }

  root.HafaLanternWorld = { create: create, whyNot: whyNot, level: levelOf, card: cardOf, roadAt: roadAt, course: courseOf, raised: raised, laneOf: laneOf,
    waterEdge: waterEdge,
    motion: { times: [2, 5, 6, 7, 9], initial: function () { return IDLE_MOTION.slice() }, at: movement, update: updateMotion,
      contactZ: CONTACT_Z, collides: collides, width: collisionWidth } }
}(typeof window !== 'undefined' ? window : this))
