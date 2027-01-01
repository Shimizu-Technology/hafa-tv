// The second painter of Lantern Run: the same world as scene.js draws in grey, drawn as a picture book in the evening sun.
// It has the interface of scene.js: create(host, options) -> { isReady, view, intent, draw, metrics, copy, close }.
// world.js says where everything is and what happened; nothing here decides anything about the game.
import { DirectionalLight, Group, Matrix4, Mesh, PerspectiveCamera, Scene, Vector3 } from './three.js'
import { Bits, KIND, Ribbon } from './fx.js'
import { Far } from './far.js'
import { Picture } from './picture.js'
import { Pier, woodGrain } from './pier.js'
import { Pip } from './pip.js'
import { Sea } from './sea.js'
import { Sky } from './sky.js'
import { Things } from './things.js'
import { Wall, town } from './storm.js'
import { Climb, bay, topOf } from './tower.js'
import { Cut, HighRoad } from './grove.js'
import { LeafLight } from './leaflight.js'
import { Signs } from './signs.js'
import { Spots } from './spots.js'
import { Finish } from './finish.js'
import { Wave } from './wave.js'
import { Weather } from './weather.js'
import { light, paint } from './light.js'
import { PLACES, mood, setCourse, setMood } from './mood.js'
import { makeBody } from './pip-body.js'
import { clamp, mix, smooth } from './mold.js'


export function create(host, options = {}) {
  const began = performance.now(), World = window.HafaLanternWorld
  const width = options.width ?? 1920, height = options.height ?? 1080
  const canvas = document.createElement('canvas'), mount = document.createElement('div')
  mount.className = 'lantern-scene'; mount.setAttribute('aria-hidden', 'true'); mount.appendChild(canvas); host.appendChild(mount)
  const play = World.create({ steady: options.steady, sound: options.sound, beat: options.beat, resetBeat: options.resetBeat })
  let picture, valid = false, panel = {}
  try { picture = new Picture(canvas, { width, height }); valid = true } catch { /* No WebGL 2: the host keeps the grey painter. */ }
  const lost = event => { event.preventDefault(); valid = false }
  canvas.addEventListener('webglcontextlost', lost, false)
  if (!valid) return { isReady: () => false, view: next => play.view(next), intent: play.intent, draw() {}, metrics: play.metrics, copy() {}, close() { mount.remove() } }

  const gl = picture.renderer, scene = new Scene(), camera = new PerspectiveCamera(60, 1, 0.15, 3000)
  const grain = woodGrain()
  const wood = paint({ map: grain, fx: true, rim: 0.9, key: 'wood' }), nearWood = paint({ map: grain, fx: true, rim: 0.9, lens: 'near', key: 'close' }), boards = paint({ map: grain, fx: true, feet: true, rim: 0, key: 'boards' })
  const signs = new Signs({ steady: options.steady }), sky = new Sky(), things = new Things(wood), wave = new Wave(), weather = new Weather({ steady: options.steady })
  // Everything that stands along the way is built for one pace: a slower run is a shorter one, and its places begin earlier.
  let road = null, chunks = [], grounds = [], leafLight, spots, finish, far, sea, fresh = true
  const plaza = new Vector3()
  function lay(pace) {
    if (road) clear()
    fresh = true
    road = { ...World, ...World.course(pace) }; setCourse(road)
    grounds = [new Pier(road), new Cut(road), new Wall(road), new Climb(road), ...road.high.map(one => new HighRoad(road, one))]
    const hills = town(road), around = bay(road), top = topOf(road)
    leafLight = new LeafLight(grounds[1].shafts); spots = new Spots(road); finish = new Finish(top, { steady: options.steady }); far = new Far(road, wood, { more: [...hills.molds, ...around.molds] })
    chunks = grounds.flatMap((one, place) => [...one.molds.values()].map(each => ({ ...each, place, far: one instanceof Cut ? 96 : 175 }))).flatMap(({ mold, deck, back, from, place, far }) => [[mold, wood, true], [deck, boards, false], [back, wood, false]].filter(([one]) => !one.empty).map(([one, material, whole]) => {
      const mesh = new Mesh(one.pour(), material)
      mesh.castShadow = whole; mesh.receiveShadow = true
      if (whole) mesh.layers.enable(1)
      mesh.userData.from = from; mesh.userData.place = place; mesh.userData.far = far; mesh.userData.whole = whole
      scene.add(mesh)
      return mesh
    }))
    sea = new Sea({ shores: [...far.shores, ...hills.shores, ...around.shores], posts: grounds.flatMap(one => one.posts), width, height })
    scene.add(sea.mesh, far.group, leafLight.group, spots.group, finish.group)
    grounds.forEach(one => one.molds.clear()); far.molds.length = 0
    light.uTop.value.set(...top); plaza.set(road.roadAt(PLACES.goal + 6), road.grade(PLACES.goal + 6), -PLACES.goal - 6)
  }
  function clear() {
    for (const mesh of chunks) { scene.remove(mesh); mesh.geometry.dispose() }
    scene.remove(sea.mesh, far.group, leafLight.group, spots.group, finish.group)
    for (const one of [far, sea, leafLight, finish, spots]) one.close()
  }
  sky.mesh.layers.enable(1)
  const sun = new DirectionalLight('#ffffff', 1)
  sun.castShadow = true; sun.layers.enable(1)
  sun.shadow.mapSize.set(4096, 2048); sun.shadow.radius = 2.4; sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03
  Object.assign(sun.shadow.camera, { left: -27, right: 27, top: 11, bottom: -9, near: 1, far: 90 })
  const bits = new Bits(), body = makeBody()
  const runners = [0, 1].map(which => { const pip = new Pip(which, body), ribbon = new Ribbon(which ? '#4fe0d2' : '#ff9a3c'), place = new Group(); place.add(pip.group); place.visible = false; scene.add(place, ribbon.mesh); return { pip, ribbon, place, last: null, speed: 12, arms: 0 } })
  scene.add(sky.mesh, things.group, wave.group, weather.rain, bits.mesh, sun, sun.target)
  const origin = new Vector3(), v = new Vector3(), sunAt = new Vector3(), snap = new Matrix4()
  const pipLamp = light.uLamps.value
  const there = [false, false] // Who stood in their ring at the last view().
  const stats = { loadMs: 0, frames: 0, calls: 0, triangles: 0 }
  let clock = 0, lastAt = null, first = true, opened = null, finding = false, flag = null

  const seatOf = (view, index) => view?.seat ?? index // Who it is goes by the seat, where it's drawn by the order: the second runner stays the second when the first one leaves.
  function happened(events, frame) {
    for (const event of events) {
      const me = seatOf(frame.views[Math.max(0, event.runner)], Math.max(0, event.runner)) + 1, runner = runners[me - 1], { pip } = runner, x = pip.last.x, lamp = () => v.copy(pip.lampAt).add(runner.origin)
      const o = runner.origin ?? origin; bits.who = me
      if (event.kind === 'landed') bits.puff(o.x + x, o.y + 0.02, o.z, 9, { push: 2.0, size: 0.12 })
      if (event.kind === 'spark') { bits.sparkle(o.x + x, o.y + 1.2, o.z - 0.6, 16, () => lamp(), undefined, me); bits.add({ kind: KIND.ring, rides: me, p: [o.x + x, o.y + 0.08, o.z], life: 0.45, size: 0.5, grow: 2.2, tint: [1.6, 1.0, 0.4], drag: 0 }) }
      if (event.kind === 'cleared') bits.sparkle(o.x + x, o.y + 0.8, o.z - 0.3, 5, () => lamp(), [0.9, 1.7, 1.3], me)
      if (event.kind === 'flare') { bits.sparkle(o.x + x, o.y + 1.95, o.z, 22, null, undefined, me); for (const k of [0, 1, 2]) bits.add({ kind: KIND.ring, rides: me, p: [o.x + x, o.y + 0.10 + k * 0.05, o.z], life: 0.5 + k * 0.16, size: 0.7 + k * 0.3, grow: 4.5, tint: [2.0, 1.15, 0.42], drag: 0 }); runner.arms = clock + 1.0; runner.flash = clock }
      if (event.kind === 'contact') { bits.sparkle(o.x + x, o.y + 0.75 + (pip.last.hop ?? 0), o.z - 0.45, 13, null, [2.3, 1.15, 0.28], me); bits.puff(o.x + x, o.y + 0.25, o.z - 0.35, 5, { push: 1.5, size: 0.09, up: 1.0, tint: [1.0, 0.80, 0.55] }) } // It scraped. Whether it counts, the camera says up to 300 ms later.
      if (event.kind === 'hit' || event.kind === 'shieldHit') { // It bursts where it is: before Pip.
        const shield = event.kind === 'shieldHit'
        bits.chips(o.x + x, o.y + 0.1, o.z - 0.9, 22); bits.puff(o.x + x, o.y + 0.6, o.z - 0.9, 9, { push: 3.0, size: 0.20, up: 2 })
        bits.add({ kind: KIND.star, rides: me, p: [o.x + x, o.y + 0.95, o.z - 0.55], life: 0.20, size: 1.15, turn: 0.3, drag: 0, tint: shield ? [1.3, 2.2, 1.9] : [2.6, 1.7, 0.8] })
        if (shield) for (const k of [0, 1]) bits.add({ kind: KIND.ring, rides: me, p: [o.x + x, o.y + 0.3 + k * 0.5, o.z - 0.3], life: 0.45, size: 0.6, grow: 3.5, tint: [0.7, 1.9, 1.6], drag: 0 })
      }
      if (event.kind === 'delivered') bits.paper(o.x, o.y, o.z, 90)
    }
  }

  function draw(picture2) {
    if (!valid || mount.hidden) return
    const started = performance.now(), frame = play.draw(picture2)
    const dt = lastAt === null ? 1 / 60 : clamp((frame.at - lastAt) / 1000, 0, 0.05)
    lastAt = frame.at; clock += dt
    if (!frame.ended) opened = null; else if (frame.endAt === -Infinity) frame.endAt = (opened ??= frame.at) - 8000 // Opened on a finished run: the feast is on already, and it goes on.
    light.uTime.value = clock
    if (!road) lay()
    if (first) things.all()
    if (fresh) { fresh = false; warm() }
    gl.info.reset()
    runners.forEach(one => { one.place.visible = one.ribbon.mesh.visible = false })
    runners.forEach((one, seat) => { if (!frame.views.some((view, index) => seatOf(view, index) === seat)) { one.shift = null; one.glow = 0 } })
    frame.views.forEach((view, index) => step(view, seatOf(view, index), frame, dt))
    happened(frame.events, frame)
    bits.move(dt, runners.map(one => one.shift))
    if (api.stage.skip) return // The studio runs ahead without drawing.
    frame.views.forEach((view, index) => render(view, index, frame))
    if (options.signs !== false) { signs.show({ frame, people: frame.views.length, still: !frame.ended && !frame.title && picture2.isStill, panel, runners, clock, finding, lostAt: seat => runners[seat].out === null || runners[seat].out === undefined ? null : clock - runners[seat].out }); signs.draw(gl) }
    stats.frames++; stats.calls = gl.info.render.calls; stats.triangles = gl.info.render.triangles; stats.cpuMs = performance.now() - started
    if (first) { first = false; stats.loadMs = Math.round(performance.now() - began) }
  }

  // How far along the pier its lanterns are lit: a few more with every count, and at "Go!" the light runs on ahead of Pip and is gone round the bend.
  const kindled = t => t < 0 ? 5 + 3.5 * Math.max(0, t + 3) : 16 + 62 * t + 46 * t * t
  const isRunning = (frame, runner) => !frame.ended && !frame.title && runner.out === null
  function step(view, seat, frame, dt) {
    const runner = runners[seat], { pip, place } = runner, { pose } = view, here = view.distance; bits.who = seat + 1
    place.position.set(0, 0, 0); place.updateMatrixWorld() // Pip moves in the runner's own frame; render() puts it into the world.
    const before = runner.origin
    runner.origin = new Vector3(World.roadAt(here), road.grade(here), -here)
    runner.shift = before ? runner.origin.clone().sub(before) : null
    if (runner.shift?.length() > 6) runner.shift = null
    const gone = runner.last === null ? 0 : here - runner.last
    if (gone < -1 || gone > 6) { pip.reset(); runner.ribbon.clear() }
    const speed = dt > 0 ? clamp(gone / dt, 0, 24) : 0
    runner.last = here; runner.speed = mix(runner.speed, speed, 1 - Math.exp(-dt * 9))
    const arms = view.actor?.pose && view.actor.pose.code === 5 && frame.at < view.actor.pose.until || clock < runner.arms
    const over = frame.ended || view.runnerData?.[7]
    const mood = frame.title ? 'ready' : over ? (frame.delivered && !view.actor?.ended ? 'delivered' : 'lost') : 'run'
    if (mood === 'lost') runner.out ??= clock; else runner.out = null
    const ember = runner.out === null ? 0 : 0.55 * smooth(1.7, 3.3, clock - runner.out) // What the fireflies bring back.
    const bright = mood === 'lost' ? 0.06 + ember * (1 + 0.12 * Math.sin(clock * 9)) : 0.8 + 0.35 * view.lightMood + 0.9 * Math.max(0, 1 - (clock - (runner.flash ?? -9)) / 1.2) + (view.hud.armed ? 0.25 : 0)
    const fresh = pip.mood === null
    weather.step(seat, here, clock); wave.step(seat, view.wave, dt); setMood(here)
    const storm = light.uSky.value.z // How much of the storm's light there is.
    pip.blow = storm
    pip.lantern.group.visible = mood !== 'delivered'
    // Delivered: with the first jump for joy Pip comes to the middle of the way, where the tower stands behind.
    const stands = runner.stands = mood === 'delivered' ? pose.x * (1 - 0.9 * smooth(0.1, 0.8, (frame.at - frame.endAt) / 1000)) : pose.x
    // What was touched last. Until the camera's word Pip leans against it; then it breaks or flies aside, and Pip is thrown back or only stumbles.
    const touch = view.obstacles.reduce((last, one) => one.touch && (!last || one.touch.age < last.age) ? one.touch : last, null), settled = touch?.answered ? touch : null
    const hello = one => clock - (one.hello ?? -99), hops = one => frame.title && hello(one) < 0.42 ? 0.30 * Math.sin(Math.PI * hello(one) / 0.42) : 0
    const waits = mood === 'run' && frame.clock < 0, looks = { mood: waits ? 'ready' : mood, look: waits ? Math.PI : undefined, crouch: waits ? smooth(-0.75, -0.25, frame.clock / 1000) : 0 } // Until "Go!" Pip stands on the mark, looks up the pier, and crouches on "one".
    pip.update({ x: stands, deck: pose.deck, hop: pose.hop + hops(runner), hello: hello(runner), speed: mood === 'run' && !waits ? Math.max(4, runner.speed) : 0, tuck: clamp(pose.dip / 0.29), knock: settled ? settled.after : 9e3, hurt: settled?.answered === 2 ? settled.after : 9e3, brace: Boolean(touch && !touch.answered), still: options.steady, arms: arms && mood === 'run', ...looks, bright, facing: frame.title ? -0.30 : undefined, face: options.face ?? (ember > 0.3 ? 'wonder' : undefined) }, dt)
    if (fresh && (waits || mood !== 'run')) { pip.snapLook = true; pip.update({ x: stands, deck: pose.deck, hop: 0, speed: 0, tuck: 0, knock: 9e3, ...looks, bright, facing: frame.title ? -0.30 : undefined }, 1 / 60) }
    if (frame.title) { // Before the run both of them stand there, when two are playing.
      const two = (panel.people ?? 1) > 1, other = runners[1]
      if (two) { other.pip.blow = 0; other.pip.update({ x: pose.x + 1.55, deck: 0, hop: hops(other), hello: hello(other), still: options.steady, speed: 0, tuck: 0, knock: 9e3, mood, bright, facing: -0.42 }, dt) }
      other.waits = two
    } else runners[1].waits = false
    for (const what of pip.events) {
      const foot = pip.feet[what === 'stepR' ? 1 : 0]
      if (what !== 'land') bits.puff(runner.origin.x + foot.x, runner.origin.y + pose.deck, runner.origin.z + foot.z, 2, { push: 0.5, size: 0.052, up: 0.7 })
    }
    if (touch && !touch.answered && touch.age > 20 && !options.steady) { // It scrapes over the boards: sparks at both its corners, dust between them.
      const held = view.obstacles.find(one => one.touch === touch), foot = held.kind === 'boom' ? 1.55 : 0.07
      if (bits.random() < dt * 110) { const s = bits.random() < 0.5 ? -1 : 1; bits.add({ kind: KIND.star, p: [runner.origin.x + held.x + s * 0.66, runner.origin.y + held.y + foot, runner.origin.z - held.z - 0.3], v: [s * bits.random.between(0.8, 3.4), bits.random.between(0.8, 3.0), bits.random.between(-runner.speed, -runner.speed * 0.4)], fall: 9, life: bits.random.between(0.18, 0.40), size: bits.random.between(0.035, 0.085), drag: 1, tint: [2.4, 1.25, 0.35] }) }
      if (bits.random() < dt * 60) bits.puff(runner.origin.x + held.x + bits.random.between(-0.5, 0.5), runner.origin.y + held.y, runner.origin.z - held.z - 0.2, 1, { push: 1.2, size: 0.11, up: 1.2, tint: [1.0, 0.80, 0.58] })
    }
    if (pose.dip > 0.15 && mood === 'run' && bits.random() < dt * 46) bits.puff(runner.origin.x + pose.x + bits.random.between(-0.25, 0.25), runner.origin.y + pose.deck, runner.origin.z + 0.25, 1, { push: 0.7, size: 0.10, up: 1.1, tint: [1.0, 0.78, 0.55] })
    const struck = wave.state[seat], beat = struck.wash > 0.55 ? struck.wash > 1.5 ? 2 : 1 : 0
    if ((beat > (runner.beat ?? 0) || struck.burst) && storm > 0.5 && !options.steady) { runner.drops = clock; runner.seed = ((runner.seed ?? 0) + 1) % 7 }
    runner.beat = beat
    const wash = struck.wash, inSea = mood === 'run' && pose.hop < 0.1 && pose.x > struck.edge && wash > 0.2
    if (inSea && bits.random() < dt * 40) bits.add({ kind: KIND.spray, p: [runner.origin.x + pose.x + bits.random.between(-0.3, 0.3), runner.origin.y + 0.08, runner.origin.z + 0.1], v: [bits.random.between(-2, 2), bits.random.between(1.5, 3.6), bits.random.between(-3, 1)], fall: 9, life: 0.5, size: bits.random.between(0.07, 0.19), drag: 0.5, tint: [0.72, 0.90, 0.88] })
    if (mood === 'run' && runner.before < 0 && frame.clock >= 0 && frame.clock < 200 && !options.steady) { // Off they go: the lantern goes up, and its light runs down the pier.
      runner.flash = clock; runner.arms = clock + 0.42
      bits.sparkle(runner.origin.x + pose.x, runner.origin.y + 1.8, runner.origin.z, 14, null, undefined, seat + 1)
      for (const k of [0, 1]) bits.add({ kind: KIND.ring, rides: seat + 1, p: [runner.origin.x + pose.x, runner.origin.y + 0.10 + k * 0.05, runner.origin.z], life: 0.5 + k * 0.16, size: 0.6, grow: 5, tint: [1.6, 0.95, 0.36], drag: 0 })
    }
    runner.before = frame.clock
    const age = clock - (runner.flash ?? -9), halo = light.uWave.value[seat], on = age < 1.1
    runner.glow = on ? (1 - age / 1.1) ** 1.3 * 0.85 : 0
    if (on) halo.set(runner.origin.x + pose.x, runner.origin.y + 1, runner.origin.z, 0.4 + age * 26)
    runner.ribbon.move(pip.lampAt, gone, mood === 'run' ? smooth(0.12, 0.7, view.lightMood) : 0, runner.origin); runner.trail = runner.ribbon.mesh.visible
  }

  function render(view, index, frame) {
    const seat = seatOf(view, index), runner = runners[seat], { pip, place } = runner, people = frame.views.length, at = runner.origin, cam = view.camera
    // A pane belongs to one runner: nobody else's body, ribbon, sparks, lamp or flare. (`visible` has to be exactly false: three.js still draws what is undefined.)
    runners.forEach((one, i) => {
      const mine = one === runner
      one.place.visible = mine || Boolean(one.waits); if (one.waits) one.place.position.copy(at)
      one.ribbon.mesh.visible = mine && one.trail; light.uWaveOn.value[i] = mine ? one.glow ?? 0 : 0
      const l = pipLamp[i].copy(one.pip.lampLight); if (mine || one.waits) l.set(l.x + at.x, l.y + at.y, l.z + at.z, l.w); else l.set(0, -99, 0, 0)
    })
    bits.material.uniforms.uWho.value = seat + 1
    place.position.copy(at)
    // At the finish the camera goes round Pip on the same path, but far enough away to show the whole dance.
    const show = frame.ended && frame.delivered && !view.actor?.ended ? smooth(0, 1250, frame.at - frame.endAt) : 0
    const since = frame.ended ? (frame.at - frame.endAt) / 1000 : null, rise = show * smooth(0.9, 7, since ?? 0) // Later it draws back slowly, and the bay comes in.
    camera.position.set(at.x + mix(cam.x, runner.stands + 1.5, show) + 0.5 * rise, at.y + mix(cam.y, 1.22, show) + 0.70 * rise, at.z - cam.z * (1 + 0.22 * show) + 1.0 * rise)
    camera.rotation.set(mix(-cam.pitch, people > 1 ? 0.13 : 0.19, show) - 0.05 * rise, mix(-cam.yaw, people > 1 ? 0.80 : 0.70, show), -(cam.roll ?? 0), 'YXZ')
    if (frame.title) { const two = runners[1].waits; camera.position.set(at.x + view.pose.x - (two ? 0.95 : 1.35), at.y + 1.18, at.z + (two ? 4.1 : 3.4)); camera.rotation.set(0.015, 0, 0, 'YXZ'); if (!options.steady) { camera.position.x += 0.10 * Math.sin(clock * 0.31); camera.position.y += 0.035 * Math.sin(clock * 0.47); camera.position.z -= 0.14 * Math.sin(clock * 0.19); camera.rotation.y = 0.010 * Math.sin(clock * 0.31) } } // The title is a moving picture: the eye drifts a little.
    // A lantern that went out: the eye comes close and stays low, beside Pip, and whatever was hit gets out of the way.
    const sad = runner.out === null || runner.out === undefined ? 0 : smooth(0.25, 1.5, clock - runner.out)
    if (sad > 0) {
      const aside = Math.min(people > 1 ? 0.75 : 1.15, 1.35 - view.pose.x), turn = Math.atan2(aside, people > 1 ? 3.9 : 3.0) + (people > 1 ? 0.21 : 0.20), back = people > 1 ? 3.9 : 3.0
      camera.position.set(mix(camera.position.x, at.x + view.pose.x + aside, sad), mix(camera.position.y, at.y + view.pose.deck + 1.02, sad), mix(camera.position.z, at.z + back, sad))
      camera.rotation.set(mix(camera.rotation.x, 0.02, sad), mix(camera.rotation.y, turn, sad), 0, 'YXZ')
    }
    const part = Math.floor(width / people)
    camera.fov = cam.fov * 180 / Math.PI; camera.aspect = part / height; camera.updateProjectionMatrix(); camera.updateMatrixWorld()
    const here = view.distance
    setMood(here)
    picture.last.uniforms.uGlowing.value = mood.glow; picture.last.uniforms.uShaft.value = mood.shaft
    leafLight.show(here, camera.position)
    weather.show(seat, camera.position, v.set(0, 0, -runner.speed), clock, smooth(PLACES.storm - 6, PLACES.storm + 30, here) * (1 - smooth(PLACES.tower - 40, PLACES.tower + 10, here)))
    wave.show(seat, road, here, clock, mood.storm, index === 0); wave.group.visible = wave.group.visible && here > PLACES.storm - 70 && here < PLACES.tower + 20
    light.uTower.value = mood.storm * clamp((view.wave.depth ?? view.wave.rise) * (1 - view.wave.pushback / 5.4))
    const b0 = World.roadAt(here), b1 = World.roadAt(here + 14), b2 = World.roadAt(here + 28); light.uBend.value.set(b0, (4 * b1 - 3 * b0 - b2) / 28, (b2 - 2 * b1 + b0) / 392, here)
    for (const mesh of chunks) mesh.visible = mesh.userData.from < here + mesh.userData.far * (people > 1 && mesh.userData.far < 150 ? 0.84 : 1) && mesh.userData.from + 30 > here - 8
    for (const mesh of chunks) if (mesh.material !== boards) mesh.material = mesh.userData.from < here - 3 && mesh.userData.from + 33 > here - 9 ? nearWood : wood // What comes near the eye dissolves; only the pieces around it pay for that.
    for (const mesh of chunks) if (mesh.userData.whole && mesh.userData.far < 150) mesh.userData.from < here + (people > 1 ? 22 : 45) ? mesh.layers.enable(1) : mesh.layers.disable(1) // In the wood only what is near is seen in the water.
    far.move(clock, here)
    light.uKindle.value.x = frame.title ? 1e4 : here < PLACES.storm - 53 ? kindled(frame.clock / 1000) : here + (frame.ended ? 60 : 27); finish.show(seat, runner.out === null ? since : clock - runner.out, frame.delivered && runner.out === null, v.copy(pip.lampAt).add(at), plaza, frame.delivered ? since : null)
    spots.show(frame.title ? 1 + Number(runners[1].waits) : 0, flag, at, here, clock, view.pose.x, runners.map(one => clock - (one.hello ?? -99)))
    const obstacles = sad > 0 ? view.obstacles.map(one => one.z < 0.3 && one.z > -4.5 && !one.touch ? { ...one, y: one.y - 5 * sad } : one) : view.obstacles
    things.stays = runner.out !== null && runner.out !== undefined
    things.show(obstacles, view.pickups, at, clock, v.copy(pip.lampAt).add(at).clone(), view.pose.x)
    pip.feet.forEach((foot, k) => { const up = foot.y - view.pose.deck; light.uFeet.value[k].set(at.x + foot.x, at.y + view.pose.deck, at.z + foot.z, 0.15 + clamp(up) * 0.25) })
    light.uFeet.value[2].set(at.x + pip.waist.x, at.y + view.pose.deck, at.z + pip.waist.z, 0.42 + view.pose.hop * 0.12)
    const ahead = isRunning(frame, runner) ? obstacles.find(one => (one.kind === 'wall' || one.kind === 'barrel') && one.state === 'approaching' && !one.touch && one.z > 0.3 && one.z < 17 && Math.abs(one.x - view.road.sample(one.z).x - view.pose.x) < 0.9) : null
    light.uWarn.value.set(ahead ? ahead.x - view.road.sample(ahead.z).x : 0, ahead?.z ?? 0, ahead ? smooth(17, 11, ahead.z) : 0, 0)
    const close = obstacles.filter(one => one.kind !== 'open' && !one.breakAmount && !one.touch?.answered && one.z > -1.5 && one.z < 30).slice(0, 3)
    for (let k = 0; k < 3; k++) { const one = close[k]; one && one.kind !== 'boom' ? light.uFeet.value[3 + k].set(at.x + one.x, at.y + one.y, at.z - one.z, one.kind === 'wall' ? 0.85 : 0.55) : light.uFeet.value[3 + k].set(0, -99, 0, 0.1) }
    // The shadow window moves in whole steps of its own grain, so edges don't crawl.
    const eye = sun.shadow.camera, grainSize = 54 / 4096
    sun.target.position.set(at.x, at.y, at.z - 19); sun.position.copy(light.uSunDir.value).multiplyScalar(45).add(sun.target.position); sun.updateMatrixWorld(); sun.target.updateMatrixWorld()
    snap.lookAt(sun.position, sun.target.position, eye.up)
    v.copy(sun.target.position).applyMatrix4(snap.clone().invert())
    const shift = new Vector3(Math.round(v.x / grainSize) * grainSize - v.x, Math.round(v.y / grainSize) * grainSize - v.y, 0).applyMatrix4(snap)
    sun.target.position.add(shift); sun.position.add(shift); sun.updateMatrixWorld(); sun.target.updateMatrixWorld()

    scene.updateMatrixWorld()
    camera.layers.set(0)
    const mirror = mood.mirror; sea.place(camera, here, mirror)
    if (mirror > 0.02) sea.reflect(gl, scene, camera) // With the shadows of the picture before: nobody sees a sixtieth of a second in broken water.
    gl.shadowMap.needsUpdate = true
    const target = picture.main
    target.viewport.set(part * index, 0, part, height); target.scissor.set(part * index, 0, part, height); target.scissorTest = people > 1
    gl.setRenderTarget(target); gl.clear(); gl.render(scene, camera)
    target.viewport.set(0, 0, width, height); target.scissorTest = false
    if (index < people - 1) return
    sunAt.copy(light.uSunSpot.value).multiplyScalar(1000).add(camera.position).project(camera)
    const last = picture.last.uniforms
    last.uDim.value = view.dim; last.uGrey.value = options.grey ?? 0
    const flash = Math.max(0, 1 - (clock - (runner.flash ?? -9)) / 0.35) ** 2
    last.uFlash.value.setRGB(0.07 * flash, 0.035 * flash, 0.01 * flash)
    const drops = frame.views.map((each, i) => clock - (runners[seatOf(each, i)].drops ?? -9)).map(age => clamp(1 - (age - 0.12) / 1.9) * (age > 0.12 ? 1 : 0)); last.uLens.value.set(drops[0] * smooth(0.3, 0.8, mood.storm), (drops[1] ?? 0) * smooth(0.3, 0.8, mood.storm), people, runner.seed ?? 0)
    picture.finish(people === 1 && sunAt.z < 1 && Math.abs(sunAt.x) < 1.6 ? { x: sunAt.x * 0.5 + 0.5, y: sunAt.y * 0.5 + 0.5 } : null)
  }

  // Every material is built and used once before the run, so that no place is the first to ask for it: a shader that is made on the way costs a tenth of a second.
  function warm() {
    const all = [], hide = []
    scene.traverse(one => { if (!one.visible) { hide.push(one); one.visible = true } if (one.isMesh && one.frustumCulled) { all.push(one); one.frustumCulled = false } })
    setMood(PLACES.storm + 47); camera.position.set(0, 2, 0); camera.updateMatrixWorld(); camera.layers.set(0)
    picture.main.viewport.set(0, 0, 64, 36); gl.setRenderTarget(picture.main); gl.shadowMap.needsUpdate = true; gl.render(scene, camera); picture.main.viewport.set(0, 0, width, height)
    const woods = chunks.filter(one => one.material === wood); for (const with2 of [nearWood, wood]) { for (const one of woods) one.material = with2; gl.shadowMap.needsUpdate = true; gl.render(scene, camera) } // Twice: three.js makes the shaders of a shadow for the number of lights of the picture before.
    signs.warm(gl)
    for (const one of all) one.frustumCulled = true
    for (const one of hide) one.visible = false
  }

  // Somebody has stepped into the ring of this seat: Pip hops and waves, and the ring lights up. It happens when `present` of view(), one true or false for each seat, turns to true while they look for their places.
  function greet(seat = 0) { const runner = runners[seat]; if (!runner || options.steady) return; runner.hello = clock; const o = runner.origin ?? origin; bits.who = 0; bits.sparkle(o.x + (runner.pip.last?.x ?? 0), o.y + 0.5, o.z + 0.2, 16, null, seat ? [0.6, 1.9, 1.6] : [2.2, 1.5, 0.6]) }

  const api = {
    isReady: () => valid,
    // While the players look for their places the title stands there with another word.
    view(next) {
      finding = next.step === 'meet' || next.step === 'camera'; panel = next
      if (finding || next.step === 'ready') { (next.present ?? []).forEach((here, seat) => { if (here && !there[seat]) greet(seat); there[seat] = here }) } else there.fill(false)
      if (next.step !== 'rest') flag = next.bestDistance > 0 ? next.bestDistance : null // A new best only moves the flag for the next run.
      if (!road || World.course(next.pace).pace !== road.pace) lay(next.pace)
      play.view(finding ? { ...next, step: 'ready' } : next); mount.hidden = !valid || !(finding || ['ready', 'play', 'rest'].includes(next.step))
    },
    intent: (codes, at, ages) => play.intent(codes, at, ages),
    draw,
    metrics: () => ({ ...play.metrics(), tier: 3, batch: [stats.calls, stats.triangles], look: { ...stats, memory: { ...gl.info.memory }, programs: gl.info.programs?.length } }),
    copy(target) { target.drawImage(canvas, 0, 0, target.canvas.width, target.canvas.height) },
    close() {
      canvas.removeEventListener('webglcontextlost', lost, false)
      valid = false
      if (road) clear()
      for (const one of [sky, things, wave, weather, signs, bits, ...runners.map(one => one.ribbon)]) one.close()
      for (const one of [wood, nearWood, boards, grain, body, ...runners.map(one => one.pip.mesh.material)]) one.dispose()
      sun.dispose(); picture.close(); mount.remove(); void panel
    },
    stage: { scene, camera, picture, canvas, runners, sun, sky, things, wave, weather, skip: false, greet, get sea() { return sea }, get far() { return far }, get chunks() { return chunks } },
  }
  return api
}
