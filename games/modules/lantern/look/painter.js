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
import { light, paint } from './light.js'
import { makeBody } from './pip-body.js'
import { clamp, mix, smooth } from './mold.js'

export const LENGTH = 330 // Metres of pier that are built. The run goes through the first 150 to 200; the rest is the view.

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
  const wood = paint({ map: grain, fx: true, rim: 0.9, key: 'wood' }), boards = paint({ map: grain, fx: true, feet: true, rim: 0, key: 'boards' })
  const pier = new Pier(World, { to: LENGTH }), far = new Far(World, wood, { to: LENGTH }), sky = new Sky(), things = new Things(wood)
  const chunks = [...pier.molds.values()].flatMap(({ mold, deck, from }) => [[mold, wood], [deck, boards]].filter(([one]) => !one.empty).map(([one, material]) => {
    const mesh = new Mesh(one.pour(), material)
    mesh.castShadow = material === wood; mesh.receiveShadow = true
    if (material === wood) mesh.layers.enable(1)
    mesh.userData.from = from
    scene.add(mesh)
    return mesh
  }))
  const sea = new Sea({ shores: far.shores, posts: pier.posts, width, height })
  sky.mesh.layers.enable(1)
  const sun = new DirectionalLight('#ffffff', 1)
  sun.castShadow = true; sun.layers.enable(1)
  sun.shadow.mapSize.set(4096, 2048); sun.shadow.radius = 2.4; sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03
  Object.assign(sun.shadow.camera, { left: -27, right: 27, top: 11, bottom: -9, near: 1, far: 90 })
  const bits = new Bits(), body = makeBody()
  const runners = [0, 1].map(which => { const pip = new Pip(which, body), ribbon = new Ribbon(which ? '#4fe0d2' : '#ff9a3c'), place = new Group(); place.add(pip.group); place.visible = false; scene.add(place, ribbon.mesh); return { pip, ribbon, place, last: null, speed: 12, arms: 0 } })
  scene.add(sky.mesh, sea.mesh, far.group, things.group, bits.mesh, sun, sun.target)
  pier.molds.clear(); far.molds.length = 0
  const origin = new Vector3(), v = new Vector3(), sunAt = new Vector3(), snap = new Matrix4()
  const stats = { loadMs: 0, frames: 0, calls: 0, triangles: 0 }
  let clock = 0, lastAt = null, first = true

  function happened(events, frame) {
    for (const event of events) {
      const me = Math.max(0, event.runner) + 1, runner = runners[me - 1], { pip } = runner, x = pip.last.x, lamp = () => v.copy(pip.lampAt).add(runner.origin)
      const o = runner.origin ?? origin
      if (event.kind === 'landed') bits.puff(o.x + x, o.y + 0.02, o.z, 9, { push: 2.0, size: 0.12 })
      if (event.kind === 'spark') { bits.sparkle(o.x + x, o.y + 1.2, o.z - 0.6, 16, () => lamp(), undefined, me); bits.add({ kind: KIND.ring, rides: me, p: [o.x + x, o.y + 0.08, o.z], life: 0.45, size: 0.5, grow: 2.2, tint: [1.6, 1.0, 0.4], drag: 0 }) }
      if (event.kind === 'cleared') bits.sparkle(o.x + x, o.y + 0.8, o.z - 0.3, 5, () => lamp(), [0.9, 1.7, 1.3], me)
      if (event.kind === 'flare') { bits.sparkle(o.x + x, o.y + 1.95, o.z, 22, null, undefined, me); for (const k of [0, 1, 2]) bits.add({ kind: KIND.ring, rides: me, p: [o.x + x, o.y + 0.10 + k * 0.05, o.z], life: 0.5 + k * 0.16, size: 0.7 + k * 0.3, grow: 4.5, tint: [2.0, 1.15, 0.42], drag: 0 }); runner.arms = clock + 1.0; runner.flash = clock }
      if (event.kind === 'hit') { bits.chips(o.x + x, o.y, o.z - 0.7, 26); bits.puff(o.x + x, o.y + 0.7, o.z - 0.6, 8, { push: 2.6, size: 0.17, up: 2 }) }
      if (event.kind === 'delivered') bits.paper(o.x, o.y, o.z, 90)
    }
    void frame
  }

  function draw(picture2) {
    if (!valid || mount.hidden) return
    const started = performance.now(), frame = play.draw(picture2)
    const dt = lastAt === null ? 1 / 60 : clamp((frame.at - lastAt) / 1000, 0, 0.05)
    lastAt = frame.at; clock += dt
    light.uTime.value = clock
    gl.info.reset()
    runners.forEach(one => { one.place.visible = one.ribbon.mesh.visible = false })
    frame.views.forEach((view, index) => step(view, index, frame, dt))
    happened(frame.events, frame)
    bits.move(dt, runners.map(one => one.shift))
    if (api.stage.skip) return // The studio runs ahead without drawing.
    frame.views.forEach((view, index) => render(view, index, frame))
    stats.frames++; stats.calls = gl.info.render.calls; stats.triangles = gl.info.render.triangles; stats.cpuMs = performance.now() - started
    if (first) { first = false; stats.loadMs = Math.round(performance.now() - began) }
  }

  function step(view, index, frame, dt) {
    const runner = runners[index], { pip, place } = runner, { pose } = view, here = view.distance
    place.position.set(0, 0, 0); place.updateMatrixWorld() // Pip moves in the runner's own frame; render() puts it into the world.
    const before = runner.origin
    runner.origin = new Vector3(World.roadAt(here), World.grade(here), -here)
    runner.shift = before ? runner.origin.clone().sub(before) : null
    if (runner.shift?.length() > 6) runner.shift = null
    const gone = runner.last === null ? 0 : here - runner.last
    if (gone < -1 || gone > 6) { pip.reset(); runner.ribbon.clear() }
    const speed = dt > 0 ? clamp(gone / dt, 0, 24) : 0
    runner.last = here; runner.speed = mix(runner.speed, speed, 1 - Math.exp(-dt * 9))
    const arms = view.actor?.pose && view.actor.pose.code === 5 && frame.at < view.actor.pose.until || clock < runner.arms
    const over = frame.ended || view.runnerData?.[7]
    const mood = frame.title ? 'ready' : over ? (frame.delivered && !view.actor?.ended ? 'delivered' : 'lost') : 'run'
    const bright = mood === 'lost' ? 0.12 : 0.8 + 0.35 * view.lightMood + 0.9 * Math.max(0, 1 - (clock - (runner.flash ?? -9)) / 1.2) + (view.hud.armed ? 0.25 : 0)
    const fresh = pip.mood === null
    pip.update({ x: pose.x, deck: pose.deck, hop: pose.hop, speed: mood === 'run' ? Math.max(4, runner.speed) : 0, tuck: clamp(pose.dip / 0.29), knock: pose.knock, arms: arms && mood === 'run', mood, bright, face: options.face }, dt)
    if (fresh && mood !== 'run') { pip.snapLook = true; pip.update({ x: pose.x, deck: pose.deck, hop: 0, speed: 0, tuck: 0, knock: 9e3, mood, bright }, 1 / 60) }
    for (const what of pip.events) {
      const foot = pip.feet[what === 'stepR' ? 1 : 0]
      if (what !== 'land') bits.puff(runner.origin.x + foot.x, runner.origin.y + pose.deck, runner.origin.z + foot.z, 2, { push: 0.5, size: 0.052, up: 0.7 })
    }
    if (pose.dip > 0.15 && mood === 'run' && bits.random() < dt * 46) bits.puff(runner.origin.x + pose.x + bits.random.between(-0.25, 0.25), runner.origin.y + pose.deck, runner.origin.z + 0.25, 1, { push: 0.7, size: 0.10, up: 1.1, tint: [1.0, 0.78, 0.55] })
    const age = clock - (runner.flash ?? -9), wave = light.uWave.value[index], on = age < 1.1
    light.uWaveOn.value[index] = on ? (1 - age / 1.1) ** 1.3 * 0.85 : 0
    if (on) wave.set(runner.origin.x + pose.x, runner.origin.y + 1, runner.origin.z, 0.4 + age * 26)
    runner.ribbon.move(pip.lampAt, gone, mood === 'run' ? smooth(0.12, 0.7, view.lightMood) : 0, runner.origin)
  }

  function render(view, index, frame) {
    const runner = runners[index], { pip, place } = runner, people = frame.views.length, at = runner.origin, cam = view.camera
    runners.forEach((one, i) => { one.place.visible = i === index })
    place.position.copy(at)
    // At the finish the camera goes round Pip on the same path, but far enough away to show the whole dance.
    const show = frame.ended && frame.delivered && !view.actor?.ended ? smooth(0, 1250, frame.at - frame.endAt) : 0
    camera.position.set(at.x + mix(cam.x, Math.min(cam.x, 1.75), show), at.y + mix(cam.y, 1.75, show), at.z - cam.z * (1 + 0.75 * show))
    camera.rotation.set(-cam.pitch - 0.13 * show, -cam.yaw, -(cam.roll ?? 0), 'YXZ')
    const part = Math.floor(width / people)
    camera.fov = cam.fov * 180 / Math.PI; camera.aspect = part / height; camera.updateProjectionMatrix(); camera.updateMatrixWorld()
    const here = view.distance
    for (const mesh of chunks) mesh.visible = mesh.userData.from < here + 175 && mesh.userData.from + 30 > here - 8
    far.move(clock, here)
    things.show(view.obstacles, view.pickups, at, clock, v.copy(pip.lampAt).add(at).clone(), view.pose.x)
    const lamp = light.uLamps.value[index]; lamp.set(lamp.x + at.x, lamp.y + at.y, lamp.z + at.z, lamp.w); if (people === 1) light.uLamps.value[1].set(0, -99, 0, 0)
    pip.feet.forEach((foot, k) => { const up = foot.y - view.pose.deck; light.uFeet.value[k].set(at.x + foot.x, at.y + view.pose.deck, at.z + foot.z, 0.15 + clamp(up) * 0.25) })
    light.uFeet.value[2].set(at.x + pip.waist.x, at.y + view.pose.deck, at.z + pip.waist.z, 0.42 + view.pose.hop * 0.12)
    const close = view.obstacles.filter(one => one.kind !== 'open' && one.z > -1.5 && one.z < 30).slice(0, 3)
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
    sea.reflect(gl, scene, camera) // With the shadows of the picture before: nobody sees a sixtieth of a second in broken water.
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
    picture.finish(people === 1 && sunAt.z < 1 && Math.abs(sunAt.x) < 1.6 ? { x: sunAt.x * 0.5 + 0.5, y: sunAt.y * 0.5 + 0.5 } : null)
  }

  const api = {
    isReady: () => valid,
    view(next) { play.view(next); panel = next; mount.hidden = !valid || !['ready', 'play', 'rest'].includes(next.step) },
    intent: (codes, at, ages) => play.intent(codes, at, ages),
    draw,
    metrics: () => ({ ...play.metrics(), tier: 3, batch: [stats.calls, stats.triangles], look: { ...stats, memory: { ...gl.info.memory }, programs: gl.info.programs?.length } }),
    copy(target) { target.drawImage(canvas, 0, 0, target.canvas.width, target.canvas.height) },
    close() {
      canvas.removeEventListener('webglcontextlost', lost, false)
      valid = false
      for (const mesh of chunks) mesh.geometry.dispose()
      for (const one of [far, sky, sea, things, bits, ...runners.map(one => one.ribbon)]) one.close()
      for (const one of [wood, boards, grain, body, ...runners.map(one => one.pip.mesh.material)]) one.dispose()
      sun.dispose(); picture.close(); mount.remove(); void panel
    },
    stage: { scene, camera, picture, canvas, runners, sea, far, sun, sky, things, chunks, skip: false },
  }
  return api
}
