/*
 * Lantern Run painter contract, version 1.
 *
 * Load world.js before a painter. HafaLanternWorld.create({steady, sound})
 * returns {view(panel), intent(codes, atMs, sampleAgesMs), draw(picture), metrics()}.
 * picture is the live TV frame {from,to,newest,mix,ms,at,isStill}. ms is course
 * time, at is monotonic presentation time. intent codes are 1 left, 2 right,
 * 3 jump, 4 duck, 5 arms up. view is the existing room panel with step, people,
 * stageNumber, courseLength, pace and result.
 *
 * draw returns {version:1, at, clock, place, metres, title, ended, delivered,
 * endAt, waveWord, views, events}. One view per runner, in seat order:
 *   camera {x,y,z,yaw,pitch,fov,roll}, distance (absolute course metres),
 *   visualClock, animTime, stopped, lightMood, dim, speed, road, pose,
 *   obstacles, wave, hud. All coordinates are metres and angles radians.
 *   x is right, y up, z forward, relative to the runner's visible course origin.
 *   road {sample(z)} returns {x,y,heading,raised,raisedLane} at a forward offset.
 *   pose {x,y,z,roll,pitch,short,hop,deck,front,phase,phaseMs,joints,...}.
 *   joints {hip,shoulder,torso,leftKnee,rightKnee,leftArm,rightArm}: radians,
 *   positive pitch forward. phase is run, jump, duck, hit, finish or ready.
 *   obstacles[] {id,lane,kind,x,y,z,heading,contactMs,state,outcome,pickup}.
 *   kind is open, wall, rail, boom or barrel, state approaching, waiting or
 *   resolved. outcome 0 pending, 1 clear, 2 hit, 3 unsure, 4 shield.
 *   pickup is null or {kind,x,y,z,collected}, kind light or spark.
 *   wave {rise,reach,pushback,wetLanes,phase} uses 0–1 strength, reach and
 *   pushback in metres, and wet lane indices 0 left, 1 centre, 2 right.
 *   hud {pips,score,streak,charge,armed,lesson,result}. Results use the live
 *   result object. Grey-only drawing aids are also exposed on each view.
 *   events[] {kind,at,clock,runner,rowId,lane} reports changes once per draw;
 *   runner -1 is room-wide. rowId and lane are null when inapplicable.
 *   sound(name) is optional and receives the corresponding synthesizer cue.
 *
 * Frame values describe this draw. Consumers should copy any value they retain.
 * This module has no canvas, visual assets or WebGL dependency.
 */
(function (root) {
  'use strict'
  var RANGE = 121, LANE_WIDTH = 1.72, HALF_ROAD = 2.62, POST_INTERVAL = 3.5
  var TAU = 2 * Math.PI, STEP = 1000 / 30
  var OPEN = 0, BLOCK = 1, RAIL = 2, BOOM = 3
  var CLEAR = 1, HIT = 2, UNSURE = 3, SHIELD = 4

  function clamp(x, l, h) { return Math.min(h, Math.max(l, x)) }
  function mix(a, b, x) { return a + (b - a) * x }
  function ease(n) { n = clamp(n, 0, 1); return n * n * (3 - 2 * n) }
  function laneOf(n) { return (n - 1) * LANE_WIDTH }
  function roadAt(distance) {
    return 5.4 * Math.sin(distance / 31) + 2.1 * Math.sin(distance / 13)
  }
  function grade(distance) {
    var rise = 1.12 * ease((distance - 156) / 56) - 1.12 * ease((distance - 284) / 58)
    var drop = 1.45 * ease((distance - 419) / 6) - 1.45 * ease((distance - 558) / 49)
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
  function makeActor() {
    return {
      x: 0, aim: 0, lean: 0, tuck: 0, lane: 1, jump: 0, landed: 0, lastJump: -1e6, lastCue: -1e6,
      shield: -1e6, impact: -1e6, burst: -1e6, brush: -1e6, pips: 3, pose: null,
      charge: 0, armed: 0, score: 0, light: 0, visualDistance: 0, deck: 0, streak: 0, streakAt: -1e6, applied: {}, warned: {}, foot: -1, pending: null
    }
  }


  function create(options) {
    options = options || {}
    var motion = !options.steady
    var events = [], runnerIndex = -1
    function event(kind, rowId, lane) {
      events.push({ kind: kind, at: at, clock: clock, runner: runnerIndex,
        rowId: rowId === undefined ? null : rowId, lane: lane === undefined ? null : lane })
    }
    function emit(name) { if (options.sound) options.sound(name) }
    var pulse = { reset: function () {}, tick: function (ms, stage, streak) {
      if (options.beat) options.beat(ms, stage, streak)
    } }
    var actors = [makeActor(), makeActor()]
    var at = 0, last = null, clock = 0, metres = 0, stage = 0
    var visualClock = 0
    var view = {}, playAt = -Infinity, ended = false, endAt = -Infinity, delivered = false, cueCounts = 0, outcomeCount = 0
    var frameGaps = [], delays = [], decisionDelays = [], taught = {}, tips = [null,null]
    var evening = new Date(Date.now() - 6 * 3600000).toDateString()
    try {
      var saved = JSON.parse(root.localStorage.getItem('hafa-lantern-lessons'))
      if (saved && saved.evening === evening && saved.kinds) taught = saved.kinds
    } catch (_) {}
    var titleAt = null, countdown = null, waveWord = false
    function reset() {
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
        if (code < 3) emit('step')
        else if (code === 3) emit('rise')
        else if (code === 4) emit('duck')
      })
    }

    function sceneView(next) {
      if (next.step === 'play' && (view.step !== 'play' || next.stageNumber !== view.stageNumber)) reset()
      if (view.step === 'play' && next.step === 'rest') {
        ended = true
        endAt = at
        var result = next.result && next.result.runners || []
        for (var i = 0; i < result.length; i++) {
          var actor = actors[i], one = result[i]
          if (!one.delivered && one.health < actor.pips) {
            actor.impact = at
            actor.hitDistance = actor.visualDistance
            if (one.health === 0) { emit('musicDip'); emit('out') }
          }
          actor.pips = one.health
          actor.score = one.score
          actor.ended = !one.delivered
          metres = Math.max(metres, one.distance)
        }
        delivered = result.some(function (runner) { return runner.delivered })
        if (delivered) { event('delivered'); emit('finish') }
      }
      view = next
    }

    function animate(actor, runner, dt, time) {
      if (!runner) return
      var nextLane = runner[3]
      actor.lane = nextLane
      actor.route = runner[11] || 0
      var nudge = 0
      var age = actor.pose ? at - actor.pose.at : 0
      var cueActive = actor.pose && at < actor.pose.until && actor.pips > 0
      if (cueActive && actor.pose.code < 3 && actor.route <= 0) nudge = Math.sin(Math.PI * clamp(age / 230, 0, 1)) * (actor.pose.code === 1 ? -0.32 : 0.32)
      var goal = laneOf(nextLane) + nudge
      actor.aim = mix(actor.aim, goal, 1 - Math.exp(-dt / (motion ? 76 : 60)))
      actor.x = mix(actor.x, goal, 1 - Math.exp(-dt / 53))
      actor.lean = mix(actor.lean, clamp((goal - actor.x) * -0.78, -0.46, 0.46), 1 - Math.exp(-dt / 44))
      actor.tuck = mix(actor.tuck, runner[4] || cueActive && actor.pose.code === 4 ? 1 : 0, 1 - Math.exp(-dt / 35))
      var count = runner[10] || 0
      if (count !== actor.jump) {
        actor.jump = count
        if (count > 0) actor.lastJump = at - (cueActive && actor.pose.code === 3 ? Math.min(age, 110) : 0)
      }
      if (actor.pending) {
        cueCounts += 1
        delays.push(Math.max(0, at - actor.pending.at) + actor.pending.age)
        actor.pending = null
      }
      if (runner[0] < actor.pips) {
        event('hit')
        actor.impact = at
        actor.hitDistance = actor.visualDistance
        emit('musicDip')
        emit(runner[0] ? 'hit' : 'out')
      }
      if (actor.landed !== count && count > 0 && at - actor.lastJump >= 425) {
        actor.landed = count
        if (actor.pips > 0) { event('landed'); emit('land') }
      }
      actor.pips = runner[0]; actor.score = runner[1]; actor.charge = runner[5]; actor.armed = runner[6]
      if (runner[2] !== actor.streak && (runner[2] === 3 || runner[2] === 6)) {
        actor.streakAt = at
        actor.multiplier = runner[2] === 3 ? 2 : 3
        emit('streak')
      }
      actor.streak = runner[2]
      actor.light = mix(actor.light, clamp(actor.streak / 9, 0, 1), 1 - Math.exp(-dt / (actor.streak ? 800 : 270)))
      var boards = runner[12]
      var onRamp = boards && actor.route >= 0 && nextLane + 1 === boards[2]
      var deck = onRamp ? raised(metres, boards) : 0
      actor.deck = mix(actor.deck, deck, 1 - Math.exp(-dt / 64))
      if (actor.armed && !actor.wasArmed) { actor.shield = at; event('flare'); emit('flare') }
      actor.wasArmed = actor.armed
      actor.ended = runner[7]
      var rows = runner[9]
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], until = row[1] - time
        var approaching = row[2 + nextLane]
        if (!row[8] && !row[11] && until > 95 && until <= 300 && approaching !== OPEN &&
            !actor.ended && !actor.warned[row[0]]) {
          actor.warned[row[0]] = true
          emit(approaching === RAIL ? 'warnRail' : approaching === BOOM ? 'warnBoom' : 'warnBlock')
        }
        if (row[8] && actor.applied[row[0]] === undefined) {
          actor.applied[row[0]] = at
          var late = Math.max(0, time - row[1])
          if (late < 1100) {
            outcomeCount++
            decisionDelays.push(late)
            actor.burst = at
            actor.effect = row[8]
            if (row[9] === 1) { actor.brush = at; emit('brush') }
            if (row[8] === CLEAR) { event(row[9] === 2 ? 'spark' : 'cleared', row[0], actor.lane); emit(row[9] === 2 ? 'spark' : 'clear') }
            if (row[8] === SHIELD) { actor.shield = at; emit('shield') }
          }
        }
      }
      var foot = Math.floor(time / (stage > 1 ? 195 : 245))
      if (time >= 0 && foot !== actor.foot && !actor.ended && actor === actors[0] && at - actor.lastJump > 490 && at - actor.lastCue > 170) emit('step')
      actor.foot = foot
    }

    function countAt(play) {
      var next = play < 0 ? Math.ceil(-play / 1000) : 0
      if (next !== countdown && (next > 0 || countdown > 0)) emit(next > 0 ? 'ready' : 'go')
      countdown = next
    }

    function remember(kind) {
      taught[kind] = true
      try { root.localStorage.setItem('hafa-lantern-lessons', JSON.stringify({ evening: evening, kinds: taught })) }
      catch (_) {}
    }

    function lesson(runner, index, time) {
      var tip = tips[index]
      if (tip && time <= tip.end) return tip.label
      if (!runner || time < 600) return ''
      var words = ['','Move aside','Jump','Duck','Watch it roll']
      var rows = runner[9]
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i]
        if (row[1] < time || row[1] - time > 1920) continue
        var kind = row[13] ? 4 : row[runner[3] + 2]
        if (!kind || taught[kind]) continue
        remember(kind)
        tips[index] = { label: words[kind], end: row[1] + 170 }
        return words[kind]
      }
      return ''
    }


    function poseOf(actor, time, title) {
      var since = at - actor.lastJump, knock = at - actor.impact
      var hit = knock < 440, front = title || ended || hit || at - actor.brush < 250
      var jumping = since >= 0 && since < 430
      var hop = jumping ? Math.sin(Math.PI * since / 430) * 1.24 : 0
      if (actor.pose && actor.pose.code === 3 && at - actor.pose.at < 170) hop = Math.max(hop, ease((at - actor.pose.at) / 140) * 0.24)
      var landing = since > 410 && since < 555 ? Math.sin(Math.PI * (since - 410) / 145) * 0.19 : 0
      var pushed = hit && motion ? -0.34 * Math.sin(Math.PI * knock / 440) : 0
      var stride = Math.sin(time / (stage > 1 ? 66 : 86))
      var energy = actor.ended || ended || title ? 0.03 : Math.max(0.12, 1 - actor.tuck * 0.86)
      var compress = hit && knock < 72 ? 0.21 : landing
      var short = 1 - actor.tuck * 0.39 - compress
      var x = actor.x, z = pushed
      var y = hop + actor.deck
      var roll = motion ? actor.lean + (hit ? 0.21 * Math.sin(knock / 80) * (1 - knock / 440) : 0) : 0
      var coast = stride * energy, dip = actor.tuck * 0.29

      return { x: x, y: y, z: z, roll: roll, pitch: dip, short: short, hop: hop, deck: actor.deck,
        front: front, hit: hit, knock: knock, jumping: jumping, coast: coast, dip: dip,
        phase: title ? 'ready' : ended ? 'finish' : hit ? 'hit' : jumping ? 'jump' : actor.tuck > 0.55 ? 'duck' : 'run',
        phaseMs: hit ? knock : jumping ? since : at - (actor.pose ? actor.pose.at : 0),
        joints: { hip: roll, shoulder: coast * 0.22, torso: dip,
          leftKnee: Math.max(0,-coast) * 0.65, rightKnee: Math.max(0,coast) * 0.65,
          leftArm: coast * 0.57, rightArm: -coast * 0.57 } }
    }

    function placeObstacles(rows, distance, now, boards, actor) {
      var items = []
      var center = roadAt(distance), base = grade(distance)
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], spot = row[10] / 100
        var age = now - row[1], pending = !row[8] && age > 0
        var resolvedAt = actor.applied[row[0]], since = resolvedAt === undefined ? 0 : at - resolvedAt
        var release = row[8] === HIT ? Math.max(0, since - 72) : since
        var held = row[8] && age > 0 && since < 310
        var z = pending ? Math.max(0.58, spot - distance)
          : held ? Math.max(spot - distance, 0.58 - ease(release / 260) * 3.0) : spot - distance
        if (z < -1.6 || z > RANGE || row[8] && since > 450) continue
        var offset = roadAt(distance + z) - center
        var pitch = Math.atan2(roadAt(distance + z + 3) - roadAt(distance + z), 3)
        var floor = grade(distance + z) - base
        var vanishing = row[8] ? ease(release / 295) : 0
        var signal = age > -330 ? 1.0 : 0.76
        for (var lane = 0; lane < 3; lane++) {
          var move = row[lane + 2], x = offset + laneOf(lane)
          var y = floor + (boards && lane + 1 === boards[2] ? raised(distance + z, boards) : 0)
          var kind = move === BLOCK ? row[13] ? 'barrel' : 'wall' : move === RAIL ? 'rail' : move === BOOM ? 'boom' : 'open'
          var sweep = ease((age + 2410) / 1250)
          items.push({ id: row[0], lane: lane, kind: kind, move: move, x: x, y: y, z: z, offset: offset,
            heading: pitch, contactMs: row[1], outcome: row[8], pending: pending, ageMs: age,
            state: row[8] ? 'resolved' : pending ? 'waiting' : 'approaching', vanishing: vanishing, signal: signal,
            phraseBeat: row[11], roller: row[13], barrelX: row[13] ? offset + mix(laneOf(row[13] - 1), laneOf(lane), sweep) : x,
            barrelRoll: sweep * 4, pickup: lane === row[5] && !row[8] ? { kind: row[6] ? 'spark' : 'light', x: x, y: y, z: z, collected: false } : null })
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

    function waveAt(time) {
      var rise = ease((time - 34100) / 2250) * (1 - ease((time - 44200) / 2050))
      return { rise: rise, reach: 0, pushback: 0, wetLanes: [], phase: rise ? 'rising' : 'calm' }
    }

    function draw(picture) {
      at = picture.at
      var dt = last === null ? STEP / 2 : clamp(at - last, 0, 48)
      var gap = last === null ? 0 : at - last
      last = at
      var runnerData = picture.newest && picture.newest[2] || []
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
        countAt(clock)
        for (var i = 0; i < runnerData.length; i++) { runnerIndex = i; animate(actors[i], runnerData[i], dt, clock) }
        runnerIndex = -1
        if (!picture.isStill && clock >= 0) pulse.tick(clock, stage, Math.max(actors[0].streak, actors[1].streak))
      } else if (title) {
        if (titleAt === null) titleAt = at
        metres = 0
      }
      var persons = title ? 1 : (view.people || runnerData.length || 1)

      var views = []
      for (var index = 0; index < persons; index++) {
        var actor = actors[index], data = runnerData[index]
        var animTime = title ? at - titleAt : ended ? 0 : clock
        var tight = at - actor.impact, stopped = tight >= 0 && tight < 72
        var recover = tight < 72 ? 0 : ease((tight - 72) / 180)
        var slowed = actor.hitDistance === undefined ? metres : mix(actor.hitDistance, metres, recover)
        var distance = ended || title ? metres : slowed
        actor.visualDistance = distance
        visualClock = clock - (tight < 252 ? (1 - recover) * Math.max(0, tight) : 0)
        var shake = motion && tight < 280 ? Math.sin(tight / 21) * (1 - tight / 280) * 0.073 : 0
        var drift = motion && !title ? actor.aim * 0.36 : 0
        var landing = at - actor.lastJump
        var load = landing > 410 && landing < 560 ? Math.sin(Math.PI * (landing - 410) / 150) * 0.19 : 0
        var brush = motion ? Math.max(0, 1 - (at - actor.brush) / 230) : 0
        var speed = ease(Math.max(0, clock) / 60000)
        var bend = roadAt(distance + 14) - roadAt(distance)
        var gradeAhead = grade(distance + 11) - grade(distance)
        var height = title ? 2.20 : persons === 2 ? 2.35 : 1.91
        var camera = {
          x: (title ? 0.53 : drift + bend * 0.15) + shake + brush * actor.lean * 0.24,
          y: height + (motion ? actor.deck * 0.59 - actor.tuck * 0.41 - load : 0) + shake * 0.40,
          z: title ? -3.9 : persons === 2 ? -6.3 : -3.86 + brush * 0.29,
          yaw: title ? -0.095 : drift * 0.107 + bend * 0.048,
          pitch: title ? 0.20 : 0.15 - gradeAhead * 0.044 + (motion ? actor.tuck * 0.057 : 0),
          fov: (persons === 2 ? 0.92 : 1.09) + (motion && !title ? 0.24 * speed : 0)
        }

        camera.roll = 0
        var boards = data && data[12]
        var dim = tight < 420 ? ease(1 - tight / 420) * 0.43 : 0
        animTime = stopped ? visualClock : animTime
        views.push({ camera: camera, distance: distance, visualClock: visualClock, animTime: animTime,
          stopped: stopped, lightMood: actor.light, dim: dim, speed: speed, road: { sample: sampleRoad(distance, boards) },
          pose: poseOf(actor, animTime, title), obstacles: data ? placeObstacles(data[9], distance, visualClock, boards, actor) : [],
          wave: waveAt(visualClock), hud: { pips: actor.pips, score: actor.score, streak: actor.streak,
            charge: actor.charge, armed: actor.armed, lesson: title ? '' : lesson(data, index, clock),
            result: view.result && view.result.runners && view.result.runners[index] },
          actor: actor, runnerData: data, boards: boards })
      }
      var frame = { version: 1, at: at, clock: clock, place: stage, metres: metres, title: title,
        ended: ended, delivered: delivered, endAt: endAt, waveWord: waveWord, views: views, events: events }
      events = []
      return frame
    }

    return { view: sceneView, intent: cue, draw: draw, metrics: function () {
      return { gaps: statsOf(frameGaps), input: statsOf(delays), decision: statsOf(decisionDelays),
        cues: cueCounts, outcomes: outcomeCount, roadsideSpacing: POST_INTERVAL }
    } }
  }

  root.HafaLanternWorld = { create: create, roadAt: roadAt, grade: grade, raised: raised, laneOf: laneOf }
}(typeof window !== 'undefined' ? window : this))
