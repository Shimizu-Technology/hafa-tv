// Shape Up for the TV's video: a festival wall slides down the pier, with a hole in the shape of a body, and through the hole you see yourself.
// It has the interface of every painter (games/modules/README.md). rules.mjs says which wall it is, how far it has come and how it went; where the
// person is comes with the camera's picture, and so the picture, the stars and the cut always belong together. Nothing here decides anything.
import { Mesh, PerspectiveCamera, Scene, ShaderMaterial, AdditiveBlending, PlaneGeometry, Vector3, Vector4 } from '../../../painting/three.js'
import { Bits, KIND } from '../../../painting/fx.js'
import { aim, light, paint } from '../../../painting/light.js'
import { clamp, mix, smooth } from '../../../painting/mold.js'
import { setMood } from '../../../painting/mood.js'
import { Picture } from '../../../painting/picture.js'
import { woodGrain } from '../../../painting/pier.js'
import { Board } from './board.js'
import { holeOf, jointsOf, outlineOf } from './body.js'
import { Film, Person } from './person.js'
import { Square } from './square.js'
import { WallMaker } from './wall.js'

const [PENDING, SINK, BONK, THROUGH, PERFECT] = [0, 1, 2, 3, 4], STRONG = 6, STAR = 7
const WALLS = 10, SUN = aim(146, 40)
const PAPER = [[1, 0.92, 0.76], [1.05, 0.80, 0.42], [0.50, 0.98, 0.84]] // Whoever plays alone is cut out in cream, two of them in the colours of their scores.
const GOLD = [1.5, 0.86, 0.28], GREEN = [0.45, 1.5, 0.85], RED = [1.7, 0.30, 0.18]
const FROM = -44, NEAR = -0.85, IN = 15 // It slides in fast while the first 15 % of its time go by, and creeps from there.
const FRONT = -0.42 // Where somebody stands who has no wall before them: the feet and a little of the floor can be seen.
const back = t => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2 // A little too far, and settles.

// The stars to reach: at the hands, and for some shapes at the head or the feet. `at` is where one hangs, just past the joint, so
// that it never covers a hand or a face. The first is the bit 1 of a row's mask, the second 2, and all others 4.
function starsOf(id, shape, arm) {
  const j = jointsOf(shape, { arm, strong: id === STRONG }), list = []
  for (const [joint, [, elbow, hand]] of [[5, j.left], [6, j.right]]) { const d = [hand[0] - elbow[0], hand[1] - elbow[1]], l = Math.hypot(...d); list.push({ joint, at: [hand[0] + d[0] / l * 0.17, hand[1] + d[1] / l * 0.17] }) }
  const tilt = [j.head[0] - j.top[0], j.head[1] - j.top[1]]
  if (id === 4 || id === 5) list.push({ joint: 0, at: [j.head[0] + tilt[0] * 0.95, j.head[1] + tilt[1] * 0.95] })
  if (id === STAR) for (const [k, joint] of [[0, 11], [1, 12]]) { const x = j.legs[k][1][0]; list.push({ joint, at: [x * 1.16, 0.10] }) }
  return list
}

// Puffy gold when somebody is there, an open ring of light before that, through which the hand can be seen.
const STARS = { vertexShader: 'varying vec2 vUv; uniform vec2 uLook; void main() { vUv = uv * 2.0 - 1.0; float c = cos( uLook.y ), s = sin( uLook.y ); gl_Position = projectionMatrix * modelViewMatrix * vec4( mat2( c, s, -s, c ) * position.xy * uLook.x, position.z, 1.0 ); }',
  fragmentShader: /* glsl */`
    varying vec2 vUv; uniform float uOn, uTime, uShow;
    float starAt( vec2 p, float r ) { // Five points, inigo quilez.
      const vec2 a = vec2( 0.809017, -0.587785 ), b = vec2( -0.809017, -0.587785 ); p.x = abs( p.x );
      p -= 2.0 * max( dot( a, p ), 0.0 ) * a; p -= 2.0 * max( dot( b, p ), 0.0 ) * b; p.x = abs( p.x ); p.y -= r;
      vec2 ba = 0.50 * vec2( 0.587785, 0.809017 ) - vec2( 0.0, 1.0 ); float h = clamp( dot( p, ba ) / dot( ba, ba ), 0.0, r );
      return length( p - ba * h ) * sign( p.y * ba.x - p.x * ba.y );
    }
    void main() {
      float d = starAt( vUv, 0.66 ) - 0.13, w = fwidth( d ), pulse = 0.5 + 0.5 * sin( uTime * 6.0 );
      float body = smoothstep( w, -w, d ), rim = smoothstep( w, -w, abs( d + 0.035 ) - 0.042 ), ink = smoothstep( w, -w, d - 0.055 );
      float puff = clamp( -d / 0.34, 0.0, 1.0 ); puff = sqrt( puff * ( 2.0 - puff ) );
      vec3 gold = mix( vec3( 0.95, 0.36, 0.05 ), vec3( 1.20, 0.74, 0.16 ), puff ) + vec3( 1.0, 0.9, 0.6 ) * smoothstep( 0.34, 0.0, length( ( vUv - vec2( -0.20, 0.30 ) ) * vec2( 1.0, 1.6 ) ) ) * 0.75;
      vec3 c = mix( vec3( 0.06, 0.02, 0.09 ), mix( vec3( 1.9, 1.35, 0.62 ), gold, uOn ), mix( rim, body, uOn ) );
      float a = mix( max( rim, ink * 0.34 ), ink, uOn );
      float halo = exp( -max( d, 0.0 ) * 5.5 ) * ( 0.16 + 0.10 * pulse + 0.30 * uOn ) * ( 1.0 - a ) * smoothstep( 1.0, 0.8, length( vUv ) );
      gl_FragColor = vec4( c * a + vec3( 1.5, 0.85, 0.30 ) * halo, a + halo * 0.25 ) * uShow;
    }` }

class Lane {
  constructor(which, { scene, maker, film, bits }) {
    Object.assign(this, { which, scene, maker, bits, person: new Person(film), walls: [], wall: null, stars: [], plane: new PlaneGeometry(0.54, 0.54), middle: 0 })
    scene.add(this.person.group)
    this.spots = Array.from({ length: 5 }, () => {
      const material = new ShaderMaterial({ ...STARS, transparent: true, premultipliedAlpha: true, depthWrite: false, depthTest: false, uniforms: { uOn: { value: 0 }, uTime: light.uTime, uShow: { value: 1 }, uLook: { value: new Vector4(1, 0, 0, 0) } } }), mesh = new Mesh(this.plane, material)
      mesh.visible = false; mesh.renderOrder = 7; scene.add(mesh); return mesh
    })
    this.reset()
  }
  reset() { Object.assign(this, { index: -1, id: null, was: PENDING, done: null, hit: -9, lit: [], there: [], freed: null, puffed: false }); for (const one of this.walls) one.hide(); this.wall = null }
  size(half) { if (this.half === half) return; for (const one of this.walls) { this.scene.remove(one.group); one.close() } this.half = half; this.walls = [0, 1].map(() => { const wall = this.maker.make(half); this.scene.add(wall.group); return wall }); this.wall = null }

  // row: [id, mask, outcome, ...shape, since it was settled, shown, switched] of rules.mjs.
  show({ index, approach, contact, row, clock, dt, camera, still }) {
    const { person, bits } = this, [id, mask, outcome] = row, shape = row.slice(3, 7), since = outcome === PENDING ? null : row[7] / 100
    person.see(camera, this.which)
    if (index !== this.index || id !== this.id) { // The next one.
      const isNew = index !== this.index
      if (isNew) { this.leaving = this.wall ? { wall: this.wall, state: this.fall, from: clock } : null; this.wall = this.walls.find(one => one !== this.wall) }
      this.index = index; this.id = id; this.was = PENDING; this.fall = null; this.puffed = false; this.sits = !person.fit.feet; this.arm = person.fit.arms
      this.hole = holeOf(shape, { arm: this.arm, strong: id === STRONG, sits: this.sits && id !== STAR })
      this.wall.dress(this.hole, index); this.stars = starsOf(id, shape, this.arm); this.lit = this.stars.map(() => -9); this.there = []
      if (!isNew) bits.sparkle(this.middle, 1.3, 0.2, 30, null)
    }
    const slide = clamp(approach / IN), rest = clamp((approach - IN) / (96 - IN)), lunge = clamp((approach - 96) / 4)
    let z = approach < IN ? mix(FROM, NEAR, 1 - (1 - slide) ** 2.6) : mix(NEAR, -0.50, rest ** 1.15) + (this.half < 1.2 ? 0.24 : 0.50) * lunge * lunge
    const hit = approach >= 100 ? contact : -1, here = person.isHere
    this.seen = mix(this.seen ?? 0, here ? 1 : 0, 1 - Math.exp(-dt * 9))
    if (outcome !== PENDING && this.was === PENDING) { this.was = outcome; this.fall = { at: clock - since, how: outcome }; this.settled(outcome) }
    const age = this.fall ? clock - this.fall.at : -1

    // --- The stars. One lights up when the rules count it, and never for anything else: all of them lit and then a bonk would be unfair.
    let all = this.stars.length > 0
    const there = smooth(IN - 2, IN + 3, approach)
    this.stars.forEach(({ joint, at: [sx, sy] }, k) => {
      const on = this.lit[k] > 0, near = Boolean(mask & 1 << Math.min(k, 2)) || (on && clock - (this.there[k] ?? -9) < 0.15)
      if (mask & 1 << Math.min(k, 2)) this.there[k] = clock
      if (this.fall) { /* As it was when it ended. */ } else if (near && !on && approach > IN) { this.lit[k] = clock; bits.sparkle(this.middle + sx, sy, z + 0.25, 9, null, [2.0, 1.3, 0.5]) } else if (!near && on) this.lit[k] = -9
      all &&= this.lit[k] > 0
      const mesh = this.spots[k], u = mesh.material.uniforms, since2 = clock - this.lit[k], glad = this.lit[k] > 0, pop = glad && since2 < 0.5 ? 1 + 0.55 * Math.exp(-since2 * 9) * Math.cos(since2 * 17) : 1
      mesh.visible = there > 0.01 && !(this.fall && age > 0.16); mesh.position.set(this.middle + sx, sy, z + 0.14)
      u.uOn.value = glad ? 1 : 0; u.uShow.value = there * (this.fall ? 1 - smooth(0, 0.16, age) : 1); u.uLook.value.set((joint === 0 ? 0.85 : 1) * (glad ? 0.94 : 0.92 + 0.07 * Math.sin(clock * 6 + k * 2)) * pop, 0.10 * Math.sin(clock * 2.1 + k * 1.7), 0, 0)
    })
    for (let k = this.stars.length; k < this.spots.length; k++) this.spots[k].visible = false

    // --- The wall.
    let lean = 0, sink = 0, roll = 0, rim = all ? 0.52 : 0.16 + 0.05 * Math.sin(clock * 5), tone = all ? GREEN : GOLD, bulbs = 0
    if (approach < IN) { lean = -0.10 * Math.sin(Math.PI * slide) ; roll = 0.012 * Math.sin(clock * 31) * (1 - slide) }
    if (approach > 72 && hit < 0) { const beat = (approach - 72) / 28; roll += 0.006 * beat * Math.sin(clock * 34) * (still ? 0 : 1); bulbs = 0.5 * beat * (0.5 + 0.5 * Math.sin(clock * (9 + 14 * beat))) }
    if (hit >= 0) z += 0.06 * Math.exp(-hit * 7) * Math.sin(hit * 26)
    if (this.fall) { const left = this.topple(this.fall, age); z += left.z; lean = left.lean; sink = left.sink; roll = left.roll; rim = left.rim ?? rim; tone = left.tone ?? tone; bulbs = left.bulbs ?? 0 }
    if (sink < 3) this.wall.show({ x: this.middle, z, lit: clamp((approach - 4) / 96), all: bulbs, rim, tone, lean, sink, roll }); else this.wall.hide()
    if (this.leaving) { const left = this.topple(this.leaving.state ?? { at: this.leaving.from, how: SINK }, clock - (this.leaving.state?.at ?? this.leaving.from)); if (left.sink < 3) this.leaving.wall.show({ x: this.middle, z: left.z, lit: 1, all: left.bulbs ?? 0, lean: left.lean, sink: left.sink, roll: left.roll }); else { this.leaving.wall.hide(); this.leaving = null } }
    this.wallZ = z; this.age = age; this.outcome = outcome

    // --- The player: in front of the boards, into the hole while the wall slides in, and out again when it has gone.
    const inHole = smooth(IN - 7, IN + 0.5, approach), out = this.fall && outcome !== SINK ? clamp((age - (outcome === BONK ? 0.34 : 0.02)) / 0.30) : 0
    const open = this.fall && outcome !== SINK ? out : 1 - inHole, hop = Math.sin(Math.PI * clamp(open)) * 0.16
    const size = open > 0.001 ? mix(1, 1.05, this.fall ? back(out) : open) : 1, front = FRONT
    const wob = outcome === BONK && age > 0.30 ? Math.exp(-(age - 0.30) * 2.6) * Math.sin((age - 0.30) * 15) * 0.20 : 0, joy = outcome >= THROUGH && age > 0.3 && age < 1.5 ? Math.abs(Math.sin((age - 0.3) * 7)) * 0.07 * Math.exp(-(age - 0.3) * 1.6) : 0
    person.group.position.set(this.middle, hop + joy, open > 0.001 ? mix(Math.min(z, 0) - 0.16, front, this.fall ? out : open) : z - 0.16)
    person.group.scale.setScalar(size); person.group.rotation.set(0, 0, wob)
    person.show({ hole: this.hole, half: this.half + 0.1, open, here: open > 0.001 ? this.seen : 1, glow: all ? 1 : 0.35, tone: outcome === BONK && this.fall ? [1.0, 0.80, 0.72] : PAPER[this.half < 1.2 ? 1 + this.which : 0] })
    this.open = open
    if (outcome === BONK && age > 0.32 && person.joints?.[0]) this.dizzy(clock, age, size)
  }
  // Without a wall: cut out, on the boards.
  stand({ camera, dt }) {
    const { person } = this
    person.see(camera, this.which)
    this.seen = mix(this.seen ?? 0, person.isHere ? 1 : 0, 1 - Math.exp(-dt * 9))
    for (const one of [...this.walls, ...this.spots.map(mesh => ({ hide() { mesh.visible = false } }))]) one.hide()
    person.group.position.set(this.middle, 0, FRONT); person.group.scale.setScalar(1.05); person.group.rotation.set(0, 0, 0)
    person.show({ hole: null, open: 1, here: this.seen, tone: PAPER[this.half < 1.2 ? 1 + this.which : 0] })
  }
  // How a wall goes: it drops onto its back when somebody is through, shudders and drops when it hits, or just goes down.
  topple({ how }, age) {
    if (how === SINK) return { z: -0.1 * age, lean: 0, roll: 0, sink: 3.2 * smooth(0, 0.8, age) + (age > 0.8 ? 1 : 0), rim: 0.1 }
    const wait = how === BONK ? 0.42 : 0.05, t = Math.max(0, age - wait), fall = Math.min(1, (t / 0.50) ** 2.1), bounce = t > 0.50 ? 0.07 * Math.exp(-(t - 0.5) * 7) * Math.abs(Math.sin((t - 0.5) * 13)) : 0
    const shake = how === BONK && age < wait ? Math.exp(-age * 5) : 0
    if (fall >= 1 && !this.puffed && this.wall) { this.puffed = true; for (let i = 0; i < 3; i++) this.bits.puff(this.middle + (i - 1) * this.half * 0.8, 0.05, -1.2 - i % 2, 7, { push: 2.4, size: 0.26, up: 1.0, tint: [1.0, 0.80, 0.62] }) }
    return { z: -0.25 * smooth(0, 0.5, t) + 0.10 * shake * Math.cos(age * 40), lean: -(Math.PI / 2 - 0.02) * (fall - bounce), roll: 0.055 * shake * Math.sin(age * 46), sink: t > 0.95 ? 0.5 * (t - 0.95) * 6 : 0, rim: how === BONK ? 1.1 * Math.exp(-age * 3) : 1.3 * Math.exp(-age * 2), tone: how === BONK ? RED : GREEN, bulbs: how === BONK ? 0 : 0.5 + 0.5 * Math.sign(Math.sin(age * 32)) }
  }
  settled(outcome) {
    const { bits, middle } = this
    if (outcome === SINK) return
    if (outcome === BONK) {
      for (let i = 0; i < 9; i++) bits.add({ kind: KIND.star, p: [middle + bits.random.between(-0.5, 0.5), 1.35 + bits.random.between(-0.5, 0.6), 0.5], v: [bits.random.between(-3, 3), bits.random.between(-1, 3.5), 0], fall: 3, life: bits.random.between(0.4, 0.8), size: bits.random.between(0.08, 0.17), tint: [2.2, 0.9, 0.4], spin: 4 })
      bits.add({ kind: KIND.star, p: [middle, 1.5, 0.3], life: 0.22, size: 0.62, turn: 0.3, drag: 0, tint: [1.3, 0.62, 0.26] }) // Small: nobody gets a bright flash over the whole screen.
      return
    }
    const many = outcome === PERFECT ? 64 : 34
    for (const ring of outlineOf(this.hole, { cell: 0.16 })) for (const [x, y] of ring) if (y > 0.1 && bits.random() < (outcome === PERFECT ? 0.7 : 0.35)) bits.sparkle(middle + x * 1.06, y + 0.03, 0.2, 1, null) // From the rim, not before the face.
    for (let i = 0; i < many; i++) {
      const s = i % 2 ? 1 : -1, r = bits.random
      bits.add({ kind: i % 3 ? KIND.petal : KIND.paper, p: [middle + s * r.between(0.3, 1.15), r.between(0.3, 1.0), r.between(-0.2, 0.7)], v: [s * r.between(-0.4, 1.6), r.between(3.0, 6.2), r.between(-0.4, 0.6)], fall: 5.2, drag: 1.1, life: r.between(1.2, 2.1), size: r.between(0.032, 0.062), spin: r.between(-7, 7), tint: r.pick([[1.1, 0.30, 0.22], [1.1, 0.66, 0.14], [0.10, 0.66, 0.62], [1.05, 0.90, 0.64], [0.95, 0.34, 0.52]]) })
    }
  }
  // Stars that go round the head of whoever was hit.
  dizzy(clock, age, size) {
    const [x, y] = this.person.joints[0], fade = smooth(0.32, 0.5, age) * (1 - smooth(1.9, 2.3, age))
    for (let k = 0; k < 4; k++) {
      const mesh = this.spots[k], a = clock * 4.4 + k * Math.PI / 2
      mesh.visible = fade > 0.02; mesh.position.set(this.middle + x * size + Math.cos(a) * 0.34, (y + 0.24) * size + Math.sin(a) * 0.085, 0.47 + Math.sin(a) * -0.3)
      const u = mesh.material.uniforms; u.uOn.value = 1; u.uShow.value = fade * (Math.sin(a) > 0.2 ? 0.55 : 1); u.uLook.value.set(0.44 - 0.08 * Math.sin(a), a * 0.7, 0, 0)
    }
  }
  close() { for (const one of this.walls) one.close(); this.person.close(); this.plane.dispose(); for (const one of this.spots) one.material.dispose() }
}

export function create(host, options = {}) {
  const width = options.width ?? 1920, height = options.height ?? 1080, canvas = document.createElement('canvas'), mount = document.createElement('div')
  mount.className = 'shapes-scene'; mount.setAttribute('aria-hidden', 'true'); mount.appendChild(canvas); host.appendChild(mount)
  let picture, valid = false, panel = {}
  try { picture = new Picture(canvas, { width, height }); valid = true } catch { /* No WebGL 2. */ }
  const lost = event => { event.preventDefault(); valid = false }
  canvas.addEventListener('webglcontextlost', lost, false)
  if (!valid) return { isReady: () => false, view() {}, intent() {}, draw() {}, close() { mount.remove() } }

  const gl = picture.renderer, scene = new Scene(), camera = new PerspectiveCamera(40, width / height, 0.1, 3000), grain = woodGrain()
  const wood = paint({ map: grain, fx: true, rim: 0.9, key: 'wood' }), boards = paint({ map: grain, fx: true, feet: true, rim: 0, key: 'boards' })
  const square = new Square({ wood, boards, width, height }), bits = new Bits(), maker = new WallMaker(grain), film = new Film(gl), board = new Board()
  const lanes = [0, 1].map(which => new Lane(which, { scene, maker, film, bits }))
  scene.add(square.group, bits.mesh)
  light.uKindle.value.x = 1e5
  let clock = 0, lastAt = null, round = null, shake = 0
  const sunAt = new Vector3(), glowing = new Vector4()
  void AdditiveBlending; void glowing

  function draw(next) {
    if (!valid) return
    const dt = lastAt === null ? 1 / 60 : clamp((next.at - lastAt) / 1000, 0, 0.05), seen = next.camera ?? null, people = panel.people === 2 ? 2 : 1, half = people === 2 ? 1.00 : 1.52
    lastAt = next.at; clock += dt
    light.uTime.value = clock
    setMood(people === 2 ? 860 : 0)
    light.uSunDir.value.copy(SUN); light.uSunColor.value.multiplyScalar(people === 2 ? 1.25 : 0.92) // Over the shoulder, so that what faces us is lit. The sun in the sky stays where it is.
    film.show(seen)
    if (panel.stageNumber !== round) { round = panel.stageNumber; for (const lane of lanes) lane.reset() }
    const now = next.to?.length ? next : null, rows = now?.to[5] ?? [], isOn = now && now.to[0] >= 0 && now.ms >= 0
    lanes.forEach((lane, i) => {
      if (i >= people) { lane.person.group.visible = false; for (const one of [...lane.walls, ...lane.spots]) { one.hide?.(); one.visible = false } return }
      lane.middle = people === 2 ? (i ? 1.20 : -1.20) : 0; lane.size(half)
      if (!isOn || !rows[i]) return lane.stand({ camera: seen, dt })
      const { from, to, mix: t } = now, same = from?.[0] === to[0], between = k => (same ? mix(from[k], to[k], t) : to[k])
      lane.show({ index: to[0], approach: between(1), contact: between(2) / 100, row: rows[i], clock, dt, camera: seen, still: options.steady })
    })
    bits.move(dt)
    if (api.stage.skip) return
    // --- The eye stands where the TV is. It breathes a little, and jumps when a wall hits.
    for (const lane of lanes.slice(0, people)) if (lane.fall && lane.age >= 0 && lane.age < dt * 1.5) shake = lane.outcome === BONK ? 1 : lane.outcome >= THROUGH ? 0.45 : 0
    shake *= Math.exp(-dt * 6)
    const calm = options.steady ? 0 : 1
    camera.position.set((0.05 * Math.sin(clock * 0.43) + 0.035 * shake * Math.sin(clock * 57)) * calm, (people === 2 ? 1.36 : 1.29) + (0.02 * Math.sin(clock * 0.61) + 0.03 * shake * Math.sin(clock * 49)) * calm, people === 2 ? 3.84 : 3.26)
    camera.rotation.set(-0.022, -0.010 * Math.sin(clock * 0.43) * calm, 0)
    camera.updateMatrixWorld()
    const uFeet = light.uFeet.value
    for (const one of uFeet) one.set(0, -99, 0, 0.1)
    lanes.slice(0, people).forEach((lane, i) => { const on = lane.person.group.visible; uFeet[i * 3].set(lane.middle - 0.14, on && lane.open > 0.3 ? 0 : -99, FRONT - 0.01, 0.24); uFeet[i * 3 + 1].set(lane.middle + 0.14, on && lane.open > 0.3 ? 0 : -99, FRONT - 0.01, 0.24); if (lane.wall?.group.visible) uFeet[i * 3 + 2].set(lane.middle, 0, lane.wallZ, 0.9) })
    gl.info.reset()
    camera.layers.set(0)
    square.show(gl, scene, camera, clock)
    gl.shadowMap.needsUpdate = true
    gl.setRenderTarget(picture.main); gl.clear(); gl.render(scene, camera)
    sunAt.copy(light.uSunSpot.value).multiplyScalar(1000).add(camera.position).project(camera)
    picture.last.uniforms.uGlowing.value = 0.20; picture.last.uniforms.uShaft.value = 0.10
    const flash = lanes.slice(0, people).reduce((most, lane) => (lane.fall && lane.outcome >= THROUGH ? Math.max(most, Math.exp(-lane.age * 9)) : most), 0)
    picture.last.uniforms.uFlash.value.setRGB(0.10 * flash, 0.07 * flash, 0.03 * flash)
    picture.finish(sunAt.z < 1 && Math.abs(sunAt.x) < 1.6 ? { x: sunAt.x * 0.5 + 0.5, y: sunAt.y * 0.5 + 0.5 } : null)
    if (options.signs !== false) {
      const wait = now && now.ms < 0 ? Math.ceil(-now.ms / 1000) : 0, go = now && now.ms >= 0 && now.ms < 650
      board.show({ clock, walls: isOn ? [Math.min(WALLS, now.to[0] + 1), WALLS] : null, count: wait && wait <= 3 ? [String(wait), 1 - ((-now.ms / 1000) % 1 || 1)] : go ? ['Go!', now.ms / 1000] : null,
        lanes: isOn ? lanes.slice(0, people).map((lane, i) => ({ score: now.to[3 + i], outcome: lane.outcome ?? 0, since: lane.age ?? -1, two: people === 2, middle: people === 2 ? (i ? 1400 : 520) : 960 })) : [] })
      board.draw(gl)
    }
  }
  const api = {
    isReady: () => valid && !gl.getContext().isContextLost(),
    view(next) { panel = next ?? {} },
    intent() {},
    draw,
    close() {
      valid = false; canvas.removeEventListener('webglcontextlost', lost, false)
      for (const one of [square, maker, film, board, ...lanes]) one.close()
      bits.mesh.geometry.dispose(); bits.material.dispose(); grain.dispose(); wood.dispose(); boards.dispose(); picture.close(); mount.remove()
    },
    stage: { skip: false, scene, camera, gl, lanes, light },
  }
  return api
}
