// Shape Up for the TV's video: a festival wall slides down the pier, with a hole in the shape of a body, and through the hole you see yourself.
// It has the interface of every painter (games/modules/README.md). rules.mjs says which wall it is, how far it has come and how it went; where the
// person is comes with the camera's picture, and so the picture and the cut always belong together. Nothing here decides anything.
// Without a picture of somebody, Pip is in the hole and does what they do: stand-in.js.
import { Mesh, PerspectiveCamera, Scene, ShaderMaterial, PlaneGeometry, Vector3, Vector4 } from '../../../painting/three.js'
import { Bits, KIND } from '../../../painting/fx.js'
import { aim, light, paint } from '../../../painting/light.js'
import { clamp, mix, smooth } from '../../../painting/mold.js'
import { setMood } from '../../../painting/mood.js'
import { Picture } from '../../../painting/picture.js'
import { woodGrain } from '../../../painting/pier.js'
import { makeBody } from '../../../painting/pip-body.js'
import { Board } from './board.js'
import { between, holeOf, jointsOf, outlineOf, windowOf } from './body.js'
import { Film, Person } from './person.js'
import { NAMES, NONE, SHAPES, missing, STAR, STRONG_ARMS, partsOf } from './shapes.js'
import { Square } from './square.js'
import { StandIn, cubHole, cubJoints, jointsIn } from './stand-in.js'
import { WallMaker } from './wall.js'

const [PENDING, SINK, BONK, THROUGH, PERFECT] = [0, 1, 2, 3, 4]
const WALLS = 10, SUN = aim(146, 40)
const PAPER = [[1, 0.92, 0.76], [1.05, 0.80, 0.42], [0.50, 0.98, 0.84]] // Whoever plays alone is cut out in cream, two of them in the colours of their scores.
const GOLD = [1.5, 0.86, 0.28], GREEN = [0.45, 1.5, 0.85], RED = [1.7, 0.30, 0.18]
const FROM = -44, NEAR = -0.85, IN = 15 // It slides in fast while the first 15 % of its time go by, and creeps from there.
const FRONT = -0.42 // Where somebody stands who has no wall before them: the feet and a little of the floor can be seen.
const TITLES = [STAR, 0, 5, STRONG_ARMS, 2] // What Pip shows on the title.
const back = t => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2 // A little too far, and settles.

const BEGUN = 700 // ms after "Go!" the level's sign makes room for the number of the wall.
const TURNING = 0.30 // Seconds a hole takes to become another one.
const TURNS = ['', 'Switch!', 'Now!', 'Flip!', 'One arm!'] // By their number in a row of rules.mjs.

const GONE = 0.8, BACK = 0.3 // Seconds without a player in the picture until Pip stands in, and with them until they're back.

// The stars to reach: where shapes.js says, just past the joint, so that one never covers a hand or a face. `bit` is its part of a row's mask.
function starsOf(id, j) {
  const past = (at, from, by) => { const d = [at[0] - from[0], at[1] - from[1]], l = Math.hypot(...d) || 1; return [at[0] + d[0] / l * by, at[1] + d[1] / l * by] }
  const spot = { 0: () => past(j.ears ? [(j.ears[0][1][0] + j.ears[1][1][0]) / 2, (j.ears[0][1][1] + j.ears[1][1][1]) / 2] : j.head, j.top, 0.233), 5: () => past(j.left[2], j.left[1], j.ears ? 0.22 : 0.17), 6: () => past(j.right[2], j.right[1], j.ears ? 0.22 : 0.17), 11: () => [j.legs[0][1][0] * 1.16, 0.10], 12: () => [j.legs[1][1][0] * 1.16, 0.10] }
  return partsOf(id).flatMap(({ bit, joints }) => joints.map(joint => ({ joint, bit, at: spot[joint]() })))
}

// Puffy gold when somebody is there, an open ring of light before that, through which the hand can be seen.
const STARS = { vertexShader: 'varying vec2 vUv; uniform vec2 uLook; void main() { vUv = uv * 2.0 - 1.0; float c = cos( uLook.y ), s = sin( uLook.y ); gl_Position = projectionMatrix * modelViewMatrix * vec4( mat2( c, s, -s, c ) * position.xy * uLook.x, position.z, 1.0 ); }',
  fragmentShader: /* glsl */`
    varying vec2 vUv; uniform float uOn, uTime, uShow, uMissed;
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
      vec3 c = mix( vec3( 0.06, 0.02, 0.09 ), mix( mix( vec3( 1.9, 1.35, 0.62 ), vec3( 2.0, 0.42, 0.26 ), uMissed ), gold, uOn ), mix( rim, body, uOn ) );
      float a = mix( max( rim, ink * mix( 0.34, 0.72, uMissed ) ), ink, uOn );
      float halo = exp( -max( d, 0.0 ) * 5.5 ) * ( 0.16 + 0.10 * pulse + 0.30 * uOn ) * ( 1.0 - a ) * smoothstep( 1.0, 0.8, length( vUv ) );
      gl_FragColor = vec4( c * a + mix( vec3( 1.5, 0.85, 0.30 ), vec3( 1.6, 0.30, 0.18 ), uMissed ) * halo, a + halo * 0.25 ) * uShow;
    }` }

export class Lane {
  constructor(which, { scene, maker, film, bits, body }) {
    Object.assign(this, { which, scene, maker, bits, person: new Person(film), cub: new StandIn(which, body), isCub: true, wasLost: true, metAt: -9, hereAt: null, walls: [], wall: null, stars: [], plane: new PlaneGeometry(0.54, 0.54), middle: 0 })
    scene.add(this.person.group, this.cub.place)
    this.spots = Array.from({ length: 5 }, () => {
      const material = new ShaderMaterial({ ...STARS, transparent: true, premultipliedAlpha: true, depthWrite: false, depthTest: false, uniforms: { uOn: { value: 0 }, uTime: light.uTime, uShow: { value: 1 }, uMissed: { value: 0 }, uLook: { value: new Vector4(1, 0, 0, 0) } } }), mesh = new Mesh(this.plane, material)
      mesh.visible = false; mesh.renderOrder = 7; scene.add(mesh); return mesh
    })
    this.reset()
  }
  reset() { Object.assign(this, { index: -1, id: null, was: PENDING, done: null, hit: -9, lit: [], there: [], freed: null, puffed: false, glad: -9 }); for (const one of this.walls) one.hide(); this.wall = null }
  size(half) { if (this.half === half) return; for (const one of this.walls) { this.scene.remove(one.group); one.close() } this.half = half; this.walls = [0, 1].map(() => { const wall = this.maker.make(half); this.scene.add(wall.group); return wall }); this.wall = null }

  // Who is there: the player as the camera sees them, or Pip. The picture goes at once, and comes back between two walls. isFree: no wall is before them.
  choose({ camera, clock, isFree }) {
    const { person } = this, isHere = Boolean(camera) && person.isHere
    if (!camera) this.wasLost = true
    if (!isHere) this.hereAt = null
    else { this.metAt = clock; this.hereAt ??= clock }
    const isCub = !camera || (isHere ? this.isCub && ((this.wasLost && !isFree) || clock - this.hereAt < BACK) : this.isCub || clock - this.metAt > GONE)
    if (!isCub && camera && isHere) this.wasLost = false
    if (isCub === this.isCub) return false
    this.isCub = isCub
    for (let i = 0; i < 3; i++) this.bits.puff(this.middle + (i - 1) * 0.35, 0.5 + 0.5 * i, 0.1, 6, { push: 1.2, size: 0.24, up: 0.6, tint: [1.0, 0.86, 0.72] })
    return true
  }
  // The hole for whoever is there, and the stars round it.
  cutHole(wall, id, index, turning = false) {
    const from = turning ? this.hole : null, isWindow = id === NONE, shape = SHAPES[isWindow ? 0 : id], strong = id === STRONG_ARMS, { person } = this
    this.sits = !person.fit.feet; this.arm = person.fit.arms
    this.hole = this.isCub ? cubHole(shape, { strong }) : holeOf(shape, { arm: this.arm, strong, sits: this.sits && id !== STAR })
    if (isWindow) this.hole = windowOf(this.hole, this.half < 1.2 ? 0.72 : 0.80)
    this.turned = null
    if (from && from !== this.hole) { this.turned = { from, to: this.hole, age: 0 }; this.hole = from } else wall.dress(this.hole, index)
    this.stars = isWindow ? [] : starsOf(id, this.isCub ? cubJoints(shape, { strong }) : jointsOf(shape, { arm: this.arm, strong }))
  }

  // One hole becomes the other, with fewer points while it moves.
  turnHole(dt) {
    const { turned } = this
    if (!turned) return
    turned.age += dt
    const t = clamp(turned.age / TURNING), isOver = t >= 1
    this.hole = isOver ? turned.to : between(turned.from, turned.to, smooth(0, 1, t))
    this.wall.dress(this.hole, this.index, isOver ? undefined : 0.08)
    if (isOver) this.turned = null
  }

  // row: [id, mask, outcome, ...shape, since it was settled, shown, how it just turned] of rules.mjs.
  show({ index, approach, contact, row, clock, dt, camera, joints, still }) {
    const { person, cub, bits } = this, [id, mask, outcome] = row, since = outcome === PENDING ? null : row[7] / 100
    person.see(camera, this.which)
    const swapped = this.choose({ camera, clock, isFree: index !== this.index || approach < IN - 7 || this.open > 0.5 })
    if (index !== this.index || id !== this.id) { // The next one.
      const isNew = index !== this.index
      if (isNew) { this.leaving = this.wall ? { wall: this.wall, state: this.fall, from: clock } : null; this.wall = this.walls.find(one => one !== this.wall) }
      this.index = index; this.id = id; this.was = PENDING; this.fall = null; this.puffed = false
      this.cutHole(this.wall, id, index, !isNew); this.lit = this.stars.map(() => -9); this.there = []
      if (this.turned) for (const ring of outlineOf(this.turned.to, { cell: 0.2 })) for (const [x, y] of ring) if (y > 0.1 && bits.random() < 0.35) bits.sparkle(this.middle + x * 1.08, y + 0.03, 0.2, 1, null) // Round the new hole: nothing may cover it, or a face.
    } else if (swapped) this.cutHole(this.wall, id, index)
    this.turnHole(dt)
    this.says = outcome === PENDING ? TURNS[row[9]] || (id === NONE && approach > IN ? 'Wait for it…' : null) : null
    const slide = clamp(approach / IN), rest = clamp((approach - IN) / (96 - IN)), lunge = clamp((approach - 96) / 4)
    let z = approach < IN ? mix(FROM, NEAR, 1 - (1 - slide) ** 2.6) : mix(NEAR, -0.50, rest ** 1.15) + (this.half < 1.2 ? 0.24 : 0.50) * lunge * lunge
    const hit = approach >= 100 ? contact : -1, here = person.isHere
    this.seen = mix(this.seen ?? 0, here ? 1 : 0, 1 - Math.exp(-dt * 9))
    const isSettled = outcome !== PENDING && this.was === PENDING
    if (isSettled) { this.was = outcome; this.fall = { at: clock - since, how: outcome }; this.settled(outcome) }
    const age = this.fall ? clock - this.fall.at : -1

    // --- The stars. One lights up when the rules count it, and never for anything else: all of them lit and then a bonk would be unfair.
    let all = this.stars.length > 0
    const there = smooth(IN - 2, IN + 3, approach) * (this.turned ? clamp(this.turned.age / TURNING * 2 - 1) : 1)
    this.mask = mask
    this.stars.forEach(({ joint, bit, at: [sx, sy] }, k) => {
      const on = this.lit[k] > 0, near = Boolean(mask & bit) || (on && clock - (this.there[k] ?? -9) < 0.15)
      if (mask & bit) this.there[k] = clock
      if (isSettled) this.lit[k] = mask & bit ? (on ? this.lit[k] : clock) : -9 // The best they did counts, not their last moment. And then it stays.
      else if (this.fall) { /* As it was when it ended. */ } else if (near && !on && approach > IN) { this.lit[k] = clock; bits.sparkle(this.middle + sx, sy, z + 0.25, 9, null, [2.0, 1.3, 0.5]) } else if (!near && on) this.lit[k] = -9
      all &&= this.lit[k] > 0
      const mesh = this.spots[k], u = mesh.material.uniforms, since2 = clock - this.lit[k], glad = this.lit[k] > 0, pop = glad && since2 < 0.5 ? 1 + 0.55 * Math.exp(-since2 * 9) * Math.cos(since2 * 17) : 1
      mesh.visible = there > 0.01 && !(this.fall && age > 0.16); mesh.position.set(this.middle + sx, sy, z + 0.14)
      u.uOn.value = glad ? 1 : 0; u.uShow.value = there * (this.fall ? 1 - smooth(0, 0.16, age) : 1); u.uLook.value.set((joint === 0 ? 0.85 : 1) * (glad ? 0.94 : 0.92 + 0.07 * Math.sin(clock * 6 + k * 2)) * pop, 0.10 * Math.sin(clock * 2.1 + k * 1.7), 0, 0)
      u.uMissed.value = 0
      if (this.fall && outcome === BONK && !(mask & bit)) { // The one that was missing stays for a while, where the hand should have been.
        mesh.visible = age < 2.0; mesh.position.z = Math.max(z, FRONT) + 0.16; u.uMissed.value = 1; u.uOn.value = 0
        u.uShow.value = 1 - smooth(1.7, 2.0, age); u.uLook.value.x = 1.15 + (still ? 0 : 0.5 * Math.exp(-age * 5) * Math.cos(age * 18) + 0.07 * Math.sin(age * 9))
      }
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
    const depth = front => (open > 0.001 ? mix(Math.min(z, 0) - front, FRONT, this.fall ? out : open) : z - front), edge = PAPER[this.half < 1.2 ? 1 + this.which : 0]
    if (this.isCub) {
      person.group.visible = false
      const isGlad = this.fall && outcome >= THROUGH && age > 0.3, isHurt = this.fall && outcome === BONK && age < 1.6
      cub.show({ x: this.middle, z: depth(0.02), hop: hop + (isGlad ? 0 : joy), roll: wob, size, joints, shape: SHAPES[id] ?? null, strong: id === STRONG_ARMS, mask: this.fall ? 0 : mask, mood: isGlad ? 'delivered' : null, face: isHurt ? 'ouch' : undefined, dt, clock, still })
    } else {
      cub.hide()
      person.group.position.set(this.middle, hop + joy, depth(0.16)); person.group.scale.setScalar(size); person.group.rotation.set(0, 0, wob)
      person.show({ hole: this.hole, half: this.half + 0.1, open, here: open > 0.001 ? this.seen : 1, glow: all ? 1 : 0.35, tone: outcome === BONK && this.fall ? [1.0, 0.80, 0.72] : edge })
    }
    this.open = open
  }
  // Without a wall: cut out, on the boards, or Pip. won: glad, and everybody may see it. shape: Pip shows that one.
  stand({ camera, joints, clock, dt, still, won = null, shape = null, z = FRONT, x = 0 }) {
    const { person, cub, bits } = this
    person.see(camera, this.which)
    if (shape === null) this.choose({ camera, clock, isFree: true }); else this.isCub = this.wasLost = true
    this.seen = mix(this.seen ?? 0, person.isHere ? 1 : 0, 1 - Math.exp(-dt * 9))
    this.fall = null; this.says = null; this.open = 1; this.age = -1; this.outcome = PENDING
    const hop = won && !still ? Math.abs(Math.sin(clock * 5.2 + this.which)) * 0.07 : 0, at = this.middle + x
    if (won && clock - this.glad > 0.42) { this.glad = clock; for (let i = 0; i < 7; i++) this.paper(bits.random.between(-1, 1) < 0 ? -1 : 1, z) }
    if (this.isCub) {
      person.group.visible = false
      cub.show({ x: at, z, joints: shape === null ? joints : cubShape(shape), shape: shape === null ? null : SHAPES[shape], strong: shape === STRONG_ARMS, mask: shape === null ? 0 : 7, mood: won ? 'delivered' : null, face: shape === null ? undefined : 'joy', dt, clock, still })
      return
    }
    cub.hide()
    person.group.position.set(at, hop, z); person.group.scale.setScalar(1.05); person.group.rotation.set(0, 0, 0)
    person.show({ hole: null, open: 1, here: this.seen, tone: PAPER[this.half < 1.2 ? 1 + this.which : 0] })
  }
  clear() { for (const one of this.walls) one.hide(); for (const mesh of this.spots) mesh.visible = false; this.index = -1; this.id = null; this.leaving = null }
  // A wall that only stands there, with its bulbs going round, and Pip in it or not.
  pose({ id, z, clock, isIn }) {
    const wall = this.wall = this.walls[0]
    if (this.id !== id || this.index !== -2 || (isIn && !this.isCub)) { const was = this.isCub; this.isCub = true; this.index = -2; this.id = id; this.cutHole(wall, id, [7, 0, 3, 6][this.posed = ((this.posed ?? -1) + 1) % 4] + this.which); this.isCub = was; if (this.posed) for (const ring of outlineOf(this.hole, { cell: 0.3 })) for (const [x, y] of ring) if (y > 0.2) this.bits.sparkle(this.middle + x, y, z + 0.1, 1, null) }
    this.walls[1].hide()
    wall.show({ x: this.middle, z, lit: (clock * 0.22 + this.which * 0.5) % 1.15, all: 0.12, rim: 0.9, tone: isIn ? GREEN : GOLD }); this.wallZ = z
    this.spots.forEach((mesh, k) => {
      mesh.material.uniforms.uMissed.value = 0
      const star = isIn ? this.stars[k] : null; mesh.visible = Boolean(star); if (!star) return
      const u = mesh.material.uniforms; mesh.position.set(this.middle + star.at[0], star.at[1], z + 0.14); u.uOn.value = 1; u.uShow.value = 1; u.uLook.value.set(0.92, 0.10 * Math.sin(clock * 2.1 + k * 1.7), 0, 0)
    })
  }
  paper(side, z = 0) {
    const r = this.bits.random
    this.bits.add({ kind: r() < 0.6 ? KIND.petal : KIND.paper, p: [this.middle + side * r.between(0.3, 1.15), r.between(0.3, 1.0), z + r.between(-0.2, 0.7)], v: [side * r.between(-0.4, 1.6), r.between(3.0, 6.2), r.between(-0.4, 0.6)], fall: 5.2, drag: 1.1, life: r.between(1.2, 2.1), size: r.between(0.032, 0.062), spin: r.between(-7, 7), tint: r.pick([[1.1, 0.30, 0.22], [1.1, 0.66, 0.14], [0.10, 0.66, 0.62], [1.05, 0.90, 0.64], [0.95, 0.34, 0.52]]) })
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
    for (let i = 0; i < many; i++) this.paper(i % 2 ? 1 : -1)
  }
  close() { for (const one of this.walls) one.close(); this.person.close(); this.cub.close(); this.plane.dispose(); for (const one of this.spots) one.material.dispose() }
}

// Why the wall waits, by its number in games/body/people.mjs.
const STOPS = { 1: 'Step back a little', 4: 'Step back in', 5: 'Turn on a light', 6: 'Here we go!', 10: 'Face the phone' }

// Joints for Pip that are a shape already: the mask says which.
const cubShape = id => { const j = jointsOf(SHAPES[id], { strong: id === STRONG_ARMS }); return [j.head, j.left[0], j.right[0], j.left[1], j.right[1], j.left[2], j.right[2], [-0.1, 0.93], [0.1, 0.93], null, null, null, null].map(at => at?.map(n => n * 100) ?? null) }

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
  const square = new Square({ wood, boards, width, height }), bits = new Bits(), maker = new WallMaker(grain), film = new Film(gl), board = new Board(), body = makeBody()
  const lanes = [0, 1].map(which => new Lane(which, { scene, maker, film, bits, body }))
  scene.add(square.group, bits.mesh)
  light.uKindle.value.x = 1e5
  let clock = 0, lastAt = null, round = null, shake = 0, restAt = null, playAt = null
  const sunAt = new Vector3()

  function draw(next) {
    if (!valid) return
    const dt = lastAt === null ? 1 / 60 : clamp((next.at - lastAt) / 1000, 0, 0.05), seen = next.camera ?? null, people = panel.people === 2 ? 2 : 1, half = people === 2 ? 1.00 : 1.52
    lastAt = next.at; clock += dt
    light.uTime.value = clock
    setMood(people === 2 ? 860 : 0)
    light.uSunDir.value.copy(SUN); light.uSunColor.value.multiplyScalar(people === 2 ? 1.25 : 0.92) // Over the shoulder, so that what faces us is lit. The sun in the sky stays where it is.
    film.show(seen)
    if (panel.stageNumber !== round) { round = panel.stageNumber; for (const lane of lanes) lane.reset() }
    const now = next.to?.length ? next : null, rows = now?.to[5] ?? [], isOn = now && now.to[0] >= 0 && now.ms >= 0, still = Boolean(options.steady)
    const isTitle = ['ready', 'camera', 'meet'].includes(panel.step), isRest = panel.step === 'rest', result = isRest ? panel.result : null
    if (!isRest) restAt = null; else restAt ??= clock
    if (panel.step !== 'play') playAt = null; else playAt ??= clock
    const top = result?.each ? Math.max(...result.each.slice(0, people)) : 0, won = i => Boolean(result) && top > 0 && (people === 1 || result.each[i] === top)
    const turnOf = i => TITLES[(Math.floor(clock / 3.4) + i * 2) % TITLES.length]
    lanes.forEach((lane, i) => {
      if (i >= people) { lane.clear(); lane.cub.hide(); lane.person.group.visible = false; return }
      lane.middle = people === 2 ? (i ? 1.20 : -1.20) : 0; lane.size(half)
      const who = { camera: seen, joints: jointsIn(next.mirror?.[1 + i], next.mirror?.[0]), clock, dt, still }
      if (isTitle) { // Before anybody plays Pip shows what it is. When somebody steps into their spot they're there, before a wall that waits.
        const isIn = panel.step !== 'meet' || !(seen ? lane.person.isHere || clock - lane.metAt < GONE : who.joints), id = turnOf(i), z = -1.35
        lane.pose({ id, z, clock, isIn })
        return lane.stand({ ...who, ...(isIn ? { shape: id, z: z - 0.02 } : {}) })
      }
      if (!isOn || !rows[i]) { lane.clear(); return lane.stand({ ...who, won: won(i) }) }
      const { from, to, mix: t } = now, same = from?.[0] === to[0], between = k => (same ? mix(from[k], to[k], t) : to[k])
      lane.show({ ...who, index: to[0], approach: between(1), contact: between(2) / 100, row: rows[i] })
    })
    bits.move(dt)
    if (api.stage.skip) return
    // --- The eye stands where the TV is. It breathes a little, and jumps when a wall hits.
    for (const lane of lanes.slice(0, people)) if (lane.fall && lane.age >= 0 && lane.age < dt * 1.5) shake = lane.outcome === BONK ? 1 : lane.outcome >= THROUGH ? 0.45 : 0
    shake *= Math.exp(-dt * 6)
    const calm = options.steady ? 0 : 1
    camera.position.set((0.05 * Math.sin(clock * 0.43) + 0.035 * shake * Math.sin(clock * 57)) * calm, (people === 2 ? 1.36 : 1.29) + (0.02 * Math.sin(clock * 0.61) + 0.03 * shake * Math.sin(clock * 49)) * calm, people === 2 ? 3.84 : 3.26)
    camera.rotation.set(-0.022, -0.010 * Math.sin(clock * 0.43) * calm, 0)
    if (isTitle) { camera.position.x -= people === 2 ? 1.62 : 1.30; camera.position.y -= 0.06; camera.position.z += people === 2 ? 1.95 : 1.25 } // The title has the left.
    camera.updateMatrixWorld()
    const uFeet = light.uFeet.value
    for (const one of uFeet) one.set(0, -99, 0, 0.1)
    lanes.slice(0, people).forEach((lane, i) => {
      const at = lane.isCub ? lane.cub.place.position : lane.person.group.position, on = (lane.isCub || lane.person.group.visible) && lane.open > 0.3 ? 0 : -99
      uFeet[i * 3].set(at.x - 0.14, on, at.z - 0.01, 0.24); uFeet[i * 3 + 1].set(at.x + 0.14, on, at.z - 0.01, 0.24)
      if (lane.wall?.group.visible) uFeet[i * 3 + 2].set(lane.middle, 0, lane.wallZ, 0.9)
    })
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
      const middle = i => (people === 2 ? (i ? 1400 : 520) : 960)
      board.show({ clock, still, people, stop: now?.isStill ? STOPS[next.sign] ?? 'One moment' : null, title: isTitle ? (panel.step === 'ready' ? 'OK to play' : 'Step into your spot') : null,
        walls: isOn && now.ms >= BEGUN ? [Math.min(WALLS, now.to[0] + 1), WALLS] : null, level: panel.step === 'play' && now && now.ms < BEGUN ? { level: panel.level, enough: panel.enough, since: clock - playAt } : null, count: wait && wait <= 3 ? [String(wait), 1 - ((-now.ms / 1000) % 1 || 1)] : go ? ['Go!', now.ms / 1000] : null,
        lanes: isOn ? lanes.slice(0, people).map((lane, i) => ({ score: now.to[3 + i], outcome: lane.outcome ?? 0, since: lane.age ?? -1, middle: middle(i), missed: lane.fall && lane.outcome === BONK ? missing(lane.id, lane.mask) : null, says: lane.says ?? (lane.isCub && !lane.fall && now.to[1] > IN ? NAMES[lane.id] ?? null : null), isLoud: Boolean(lane.says) && lane.id !== NONE })) : [],
        end: isRest ? { enough: panel.enough, next: panel.levelNext, result, since: clock - restAt, best: panel.own?.best ?? null, isBest: Boolean(panel.own?.isBest), won, middle, hold: next.retryProgress ?? 0, again: !panel.last && panel.camera && !panel.lost && !(next.breath > 0) } : null })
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
      body.dispose(); bits.mesh.geometry.dispose(); bits.material.dispose(); grain.dispose(); wood.dispose(); boards.dispose(); picture.close(); mount.remove()
    },
    stage: { skip: false, scene, camera, gl, lanes, light },
  }
  return api
}
