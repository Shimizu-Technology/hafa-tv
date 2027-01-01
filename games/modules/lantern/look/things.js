// The three things in the way and the thing worth taking. Each is known by its outline alone: a low bar with air above it, a high bar with air
// below it, a tall lopsided pile. In the way is always coral over dark wood; to take is always pale light that floats.
import { AdditiveBlending, Color, Group, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from './three.js'
import { Mold, box, clamp, cut, lump, mix, randomFrom, rgb, rod, shade, sheet, turned } from './mold.js'
import { PAINT as C } from './pier.js'
import { light, paint } from './light.js'

const TAU = Math.PI * 2, W = 1.72
// Things in the way carry a little light of their own, so that they stay coral in the shade.
class Hazard extends Mold { add(piece, color, more = {}) { return super.add(piece, color, { glow: 0.34, ...more }) } }
const WARN = rgb('#ee4b3e'), PALE = rgb('#fff1d6'), DARK = rgb('#4a2836')

// A banded log on two trestles, 0.58 m high. Three of them side by side are one long bar.
function rail(seed) {
  const m = new Hazard(), random = randomFrom(seed), half = W / 2 - 0.02
  const bands = (p, n, u, v) => (Math.floor((p[0] + half) / (W / 5)) % 2 ? PALE : WARN).map(one => one * mix(0.80, 1.08, clamp(n[1] * 0.5 + 0.5)))
  m.push(0, 0.455, 0, 0, 0, random.between(-0.012, 0.012))
  for (let i = 0; i < 5; i++) { const a = -half + i * half * 2 / 5, b = a + half * 2 / 5, tone = i % 2 ? PALE : WARN; m.add(rod([[a, 0, 0], [b, 0, 0]], (t, k) => 0.136 + 0.006 * Math.sin(k * 3 + i), 14, 2), (p, n) => tone.map(one => one * mix(0.72, 1.12, clamp(n[1] * 0.5 + 0.5)))) }
  for (const x of [-half, half]) m.add(rod([[x - 0.03 * Math.sign(x), 0, 0], [x, 0, 0]], 0.144, 14, 1), C.honey3)
  for (const x of [-half + 0.30, half - 0.30]) m.add(rod([[x - 0.055, 0, 0], [x + 0.055, 0, 0]], t => 0.158 + 0.010 * Math.sin(t * 19), 12, 6), C.rope)
  m.pop()
  for (const x of [-half + 0.30, half - 0.30]) for (const s of [-1, 1]) m.add(box(0.135, 0.68, 0.10, { bevel: 0.02 }), DARK.map(one => one * 0.9), { at: [x + s * 0.055, 0.285, s * 0.02], turn: [s * 0.66, 0, 0], grain: 2 })
  m.add(rod([[-half + 0.3, 0.16, 0], [half - 0.3, 0.16, 0]], 0.055, 7, 2), DARK.map(one => one * 0.9))
  void bands
  return m.pour()
}

// A heavy beam on ropes with a valance of cloth points: 1.36 m of air below it.
function boom(seed) {
  const m = new Hazard(), half = W / 2 - 0.02, random = randomFrom(seed)
  for (let i = 0; i < 5; i++) { const wide = half * 2 / 5, tone = i % 2 ? PALE : WARN; m.add(box(wide, 0.34, 0.30, { bevel: 0.03 }), (p, n) => tone.map(one => one * mix(0.66, 1.10, clamp(n[1] * 0.5 + 0.5 + p[1] * 0.6))), { at: [-half + (i + 0.5) * wide, 1.80, 0] }) }
  for (const [y, h] of [[1.625, 0.085], [2.065, 0.21]]) m.add(box(half * 2 + 0.05, h, 0.38, { bevel: 0.025 }), DARK.map(one => one * 0.8), { at: [0, y, 0], grain: 3, glow: 0 }) // The heavy dark line that says: duck.
  const points = 4, w = half * 2 / points
  for (let i = 0; i < points; i++) for (const flip of [false, true]) m.add(sheet((u, v) => [-half + (i + 0.5) * w + (u - 0.5) * w * (1 - v * 0.96), 1.60 - v * 0.235, 0.06 * (flip ? -1 : 1) * 0.12 + 0.02 * Math.sin(u * 6 + i)], 4, 4, { flip: !flip }), i % 2 ? PALE : WARN, { sway: p => (1.6 - p[1]) * 0.07 })
  for (let i = 0; i <= points; i++) m.add(lump(0.030, 0.038, 0.030, { round: 7, tall: 5 }), C.gold, { at: [-half + i * w, 1.56, 0] })
  for (const x of [-half + 0.26, half - 0.26]) {
    m.add(rod([[x, 1.95, 0], [x * 1.02, 3.35, 0]], 0.030, 7, 4), (p, n, u) => shade(C.ropeDark, C.rope, 0.5 + 0.5 * Math.sin(u * 50)))
    m.add(rod([[x - 0.06, 1.80, 0], [x + 0.06, 1.80, 0]], 0.0, 4, 1), C.rope)
    for (const k of [-0.045, 0, 0.045]) m.add(box(0.040, 0.58, 0.42, { bevel: 0.018 }), C.rope, { at: [x + k, 1.87, 0] })
  }
  m.add(rod([[-half - 0.05, 3.36, 0], [half + 0.05, 3.36, 0]], 0.075, 8, 3), DARK.map(one => one * 1.5), { grain: 2 })
  void random
  return m.pour()
}

// Fish crates, a barrel and a net piled 2.1 m high, never twice the same way. Nobody would try to jump it.
function pile(seed) {
  const m = new Hazard(), random = randomFrom(seed)
  const crate = (w, h, l, x, y, z, turn, tone) => {
    m.push(x, y, z, turn)
    for (const s of [-1, 1]) {
      const rows = Math.max(2, Math.round(h / 0.19))
      for (let i = 0; i < rows; i++) {
        const t = tone.map(one => one * (i % 2 ? 0.88 : 1.06))
        m.add(box(w, h / rows - 0.020, 0.045, { bevel: 0.014 }), t, { at: [0, (i + 0.5) * h / rows, s * l / 2], grain: i % 8, shift: random() })
        m.add(box(0.045, h / rows - 0.020, l, { bevel: 0.014 }), t, { at: [s * w / 2, (i + 0.5) * h / rows, 0], grain: (i + 3) % 8, shift: random() })
      }
      for (const k of [-1, 1]) m.add(box(0.105, h + 0.02, 0.105, { bevel: 0.022 }), DARK.map(one => one * 1.6), { at: [s * (w / 2 - 0.02), h / 2, k * (l / 2 - 0.02)], grain: 6 })
      // The cross that says: not this way.
      for (const k of [-1, 1]) m.add(box(Math.hypot(w, h) * 0.80, 0.085, 0.03, { bevel: 0.014 }), PALE, { at: [0, h / 2, s * (l / 2 + 0.032)], turn: [0, 0, k * Math.atan2(h, w)] })
    }
    m.add(box(w - 0.04, h - 0.06, l - 0.04, { bevel: 0.01 }), DARK.map(one => one * 0.55), { at: [0, h / 2 - 0.02, 0] })
    m.pop()
  }
  const flip = seed % 2 ? 1 : -1
  crate(1.34, 0.92, 0.92, 0.02 * flip, 0.0, 0, 0.05 * flip, WARN)
  crate(0.94, 0.66, 0.76, -0.17 * flip, 0.94, 0.02, -0.16 * flip, shade(WARN, C.gold, 0.30))
  if (seed % 3 === 0) crate(0.56, 0.44, 0.52, -0.10 * flip, 1.62, 0, 0.40 * flip, WARN)
  else {
    m.push(-0.14 * flip, 1.62, 0, 0.3, 0, 0.06 * flip)
    m.add(turned([[0.20, 0], [0.245, 0.12], [0.255, 0.24], [0.24, 0.38], [0.19, 0.50], [0.15, 0.49], [0, 0.485]], 14), (p, n, u) => shade(C.honey4, WARN, 0.35).map(one => one * (0.82 + 0.2 * Math.abs(Math.sin(u * 30)))))
    for (const y of [0.10, 0.37]) m.add(turned([[0.235, y - 0.03], [0.258, y - 0.02], [0.262, y + 0.02], [0.24, y + 0.03]], 14), DARK.map(one => one * 1.3))
    m.pop()
  }
  // A round float leaning on the shoulder of the pile, and a coil of rope at its foot.
  m.add(lump(0.20, 0.20, 0.20, { round: 14, tall: 10 }), p => Math.abs(p[1]) < 0.055 ? PALE : C.gold, { at: [0.42 * flip, 1.14, 0.05], turn: [0.5, 0, 0.6] })
  m.add(rod(Array.from({ length: 25 }, (_, i) => { const a = i / 24 * TAU * 2.6, r = 0.22 - i * 0.003; return [0.62 * flip + Math.cos(a) * r, 0.03 + i * 0.0045, 0.62 + Math.sin(a) * r * 0.8] }), 0.030, 6, 60), C.rope)
  return m.pour()
}

// The frame a beam hangs from stands only where a row of beams ends.
function mastPost() {
  const m = new Mold()
  m.add(rod([[0, -0.1, 0], [0, 1.8, 0], [0, 3.52, 0]], t => 0.125 - 0.025 * t, 12, 8), DARK.map(one => one * 0.9), { grain: 5 })
  for (const y of [1.72, 1.80, 1.88, 3.28, 3.36]) m.add(turned([[0.08, y - 0.03], [0.118, y - 0.015], [0.118, y + 0.015], [0.08, y + 0.03]], 10), C.rope)
  m.add(box(0.34, 0.10, 0.5, { bevel: 0.03 }), DARK.map(one => one * 1.5), { at: [0, 0.05, 0] })
  m.add(lump(0.10, 0.09, 0.10, { round: 9, tall: 6 }), C.gold, { at: [0, 3.58, 0] })
  return m.pour()
}

function barrel() {
  const m = new Hazard()
  m.push(0, 0, 0, 0, 0, Math.PI / 2); m.push(0, -0.62, 0)
  m.add(turned([[0, 0.02], [0.50, 0], [0.56, 0.02], [0.66, 0.30], [0.70, 0.62], [0.66, 0.94], [0.56, 1.22], [0.50, 1.24], [0, 1.22]], 20), (p, n, u) => shade(WARN, C.honey2, 0.15).map(one => one * (0.80 + 0.22 * Math.abs(Math.sin(u * 38)))))
  const wide = y => 0.705 - 0.36 * (y - 0.62) ** 2 // Two broad pale bands between dark hoops: in grey it must look like nothing else on the way.
  for (const y of [0.34, 0.90]) m.add(turned([[0.60, y - 0.13], [wide(y - 0.13) + 0.012, y - 0.125], [wide(y) + 0.014, y], [wide(y + 0.13) + 0.012, y + 0.125], [0.60, y + 0.13]], 24), (p, n, u) => PALE.map(one => one * (0.90 + 0.14 * Math.abs(Math.sin(u * 38)))))
  for (const y of [0.06, 0.62, 1.18]) m.add(turned([[0.50, y - 0.055], [wide(y) + 0.030, y - 0.045], [wide(y) + 0.030, y + 0.045], [0.50, y + 0.055]], 24), DARK)
  m.pop(); m.pop()
  return m.pour()
}

// A four-pointed star, the one from the titles of the other games, cut thick and round.
function star() {
  const m = new Mold(), line = []
  for (let i = 0; i < 32; i++) { const a = i / 32 * TAU, k = Math.abs(Math.cos(a * 2)), r = mix(0.075, 0.27, k ** 2.6); line.push([Math.sin(a) * r, Math.cos(a) * r]) }
  for (const s of [1, -1]) { // A raised ridge, so that it catches the light while it turns.
    const out = { p: [0, 0, 0.075 * s], n: [0, 0, s], uv: [0, 0], i: [] }
    line.forEach(([x, y], i) => { const a = i / 32 * TAU; out.p.push(x, y, 0); out.n.push(Math.sin(a) * 0.6, Math.cos(a) * 0.6, 0.8 * s); out.uv.push(0, 0); s > 0 ? out.i.push(0, (i + 1) % 32 + 1, i + 1) : out.i.push(0, i + 1, (i + 1) % 32 + 1) })
    m.add(out, p => shade([1.9, 1.55, 0.85], [1.25, 1.15, 0.9], clamp(Math.hypot(p[0], p[1]) * 4)))
  }
  void cut
  return m.pour()
}

const GLOW = {
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; vec4 c = modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ); float s = length( modelMatrix[ 0 ].xyz ); c.xy += position.xy * s; c.z += 0.2; gl_Position = projectionMatrix * c; }',
  fragmentShader: 'varying vec2 vUv; uniform vec3 uTint; uniform float uBright; void main(){ float d = length( vUv ); float g = pow( max( 1.0 - d, 0.0 ), 2.4 ) ; gl_FragColor = vec4( uTint * g * uBright, 1.0 ); }',
}

export class Things {
  constructor(material) {
    this.group = new Group()
    this.shapes = { rail: [1, 2, 3].map(rail), boom: [1, 2].map(boom), wall: [3, 4, 5, 2].map(pile), barrel: [barrel()], star: star(), post: mastPost(), plank: [WARN, PALE, DARK.map(one => one * 1.8)].map(tone => { const m = new Mold(); m.add(box(0.72, 0.13, 0.05, { bevel: 0.015 }), tone, { grain: 3 }); return m.pour() }) }
    this.material = paint({ map: material.map, fx: true, rim: 0.9, clear: 0.72, emit: 0.10, fill: 0.9, key: 'hazard' }) // Stands clear of the haze, so that it is seen from far off.
    this.fading = paint({ map: material.map, fx: true, rim: 0.9, clear: 0.72, emit: 0.10, fill: 0.9, lens: 'ahead', key: 'fading' }) // The same, for the moment when it passes the eye.
    this.starPaint = paint({ fx: true, emit: 0.75, gloss: 0.3, key: 'star' })
    this.halo = new PlaneGeometry(1, 1)
    this.haloPaint = new ShaderMaterial({ ...GLOW, transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTint: { value: new Color('#ffd98a') }, uBright: { value: 0.50 } } })
    this.motePaint = new ShaderMaterial({ ...GLOW, transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTint: { value: new Color('#b9ffe2') }, uBright: { value: 0.9 } } })
    this.pool = []; this.posts = []; this.shards = []; this.stars = []; this.motes = []
  }
  // One of everything, so that the painter can try each material before the run.
  all() { this.show([['rail', 0], ['boom', 1], ['wall', 2], ['barrel', 0]].map(([kind, lane], i) => ({ kind, lane, id: i, x: lane, barrelX: 0, y: 0, z: 9, heading: 0, lensFade: i % 2 ? 0.5 : 1, pickup: { kind: i % 2 ? 'light' : 'spark', x: 0, y: 1, z: 9 } })), [], new Vector3(), 0, new Vector3(), 9); this.show([{ kind: 'wall', lane: 1, id: 9, x: 0, y: 0, z: 9, breakAmount: 0.5 }], [], new Vector3(), 0, new Vector3(), 9) }
  take(list, make) { const i = this[`n${list}`]++; if (!this[list][i]) { this[list][i] = make(); this.group.add(this[list][i]) } this[list][i].visible = true; return this[list][i] }
  // obstacles come straight from world.js; `origin` is the place of the runner's course origin.
  show(obstacles, pickups, origin, time, lamp, x) {
    this.lamp = lamp; this.runner = x; this.nshards = 0
    this.npool = this.nposts = this.nstars = this.nmotes = 0
    for (const one of obstacles) {
      const { kind, lane, id, z } = one, fold = one.fold ?? 0, gone = one.lensFade === 0 ? 1 : one.vanishing ?? 0, broken = one.breakAmount ?? 0
      if (broken > 0.01) { if (kind !== 'open' && broken < 1) this.shatter(one, broken, origin); continue }
      if (kind !== 'open' && gone < 0.98) {
        const mesh = this.take('pool', () => { const made = new Mesh(this.shapes.rail[0], this.material); made.castShadow = made.receiveShadow = true; return made })
        const shapes = this.shapes[kind]
        mesh.geometry = shapes[Math.abs(id * 7 + lane * 3) % shapes.length]
        mesh.material = one.lensFade < 1 ? this.fading : this.material
        mesh.position.set(origin.x + (kind === 'barrel' ? one.barrelX : one.x), origin.y + one.y, origin.z - z)
        mesh.rotation.set(0, -one.heading, 0); mesh.scale.setScalar(1)
        if (kind === 'barrel') { mesh.position.y += 0.70; mesh.rotation.x = -time * 5 }
        if (kind === 'boom') mesh.rotation.z = Math.sin(time * 2.1 + id) * 0.018
        // What no longer counts opens like a gate: the rail lies down, the boom is pulled up, the stack sinks.
        if (kind === 'rail') mesh.rotation.x = -1.42 * fold
        if (kind === 'boom') mesh.position.y += 1.5 * fold
        if (kind === 'wall' || kind === 'barrel') mesh.position.y -= 2.3 * gone
        if (kind === 'wall') mesh.rotation.y += (id % 2 ? 0.07 : -0.06)
      }
      if (kind === 'boom' && gone < 0.98) for (const s of [-1, 1]) {
        if (obstacles.some(other => other.id === id && other.kind === 'boom' && other.lane === lane + s)) continue
        const post = this.take('posts', () => { const made = new Mesh(this.shapes.post, this.material); made.castShadow = made.receiveShadow = true; return made })
        post.material = one.lensFade < 1 ? this.fading : this.material
        post.position.set(origin.x + one.x + s * (W / 2 + 0.04), origin.y + one.y, origin.z - z)
      }
      if (one.pickup) this.pick(one.pickup, kind, id, origin, time)
    }
    for (const [i, one] of (pickups ?? []).entries()) this.pick(one, 'open', 50 + i, origin, time)
    for (const list of ['pool', 'posts', 'shards', 'stars', 'motes']) for (let i = this[`n${list}`]; i < this[list].length; i++) this[list][i].visible = false
  }
  // What was run into flies apart: planks, no splinters, and it is gone before the next one comes.
  shatter(one, t, origin) {
    for (let i = 0; i < 15; i++) {
      const plank = this.take('shards', () => { const made = new Mesh(this.shapes.plank[0], this.material); made.castShadow = true; return made }), a = i * 2.4 + one.id, out = Math.sin(a) * (0.5 + (i % 3) * 0.5)
      plank.geometry = this.shapes.plank[i % 3]
      plank.position.set(origin.x + one.x + (i % 3 - 1) * 0.45 + out * t * 1.8, origin.y + one.y + 0.35 + (i % 4) * 0.42 + Math.sin(Math.PI * Math.min(1, t * 1.15)) * (0.5 + (i % 2) * 0.8) - t * t * (i % 4) * 0.4, origin.z - one.z + t * (0.3 + Math.cos(a) * 1.6))
      plank.rotation.set(a + t * 5, a * 2 + t * 3, a * 3 - t * 6); plank.scale.setScalar(1 - Math.max(0, t - 0.7) * 3.2)
    }
  }
  pick({ kind, x, y, z, flight = 0 }, here, id, origin, time) {
    const seed = id * 1.3, fly = flight * flight, lamp = this.lamp
    // What Pip runs through is taken in at once, and only then goes up into the lantern.
    if (!flight && z < 0.25 && Math.abs(x - this.runner) < 0.8) return
    if (flight) { x = this.runner; z = -0.1; y = y * 0.4 + 0.5 }
    if (kind === 'spark') { // Low for a duck, high for a jump: the star shows the move.
      const star = this.take('stars', () => { const g = new Group(), body = new Mesh(this.shapes.star, this.starPaint), halo = new Mesh(this.halo, this.haloPaint); body.castShadow = true; halo.scale.setScalar(1.75); halo.renderOrder = 4; g.add(body, halo); g.userData.body = body; return g })
      star.position.set(origin.x + x, origin.y + y + (here === 'rail' ? 0.34 : here === 'boom' ? 0.10 : 0.45) + 0.06 * Math.sin(time * 3.2 + seed), origin.z - z + 0.5)
      if (fly) star.position.lerp(lamp, fly)
      star.scale.setScalar((flight ? 0.72 : 1) * (1 - fly * 0.75))
      star.userData.body.rotation.set(0, (time * 2.6 + seed) * 1, 0.10 * Math.sin(time * 2) + fly * 4); star.userData.body.scale.setScalar(1.12)
    } else for (let i = 0; i < 3; i++) {
      const mote = this.take('motes', () => { const made = new Mesh(this.halo, this.motePaint); made.renderOrder = 4; return made })
      mote.position.set(origin.x + x + 0.05 * Math.sin(time * 2 + i * 2), origin.y + y + 0.06 + 0.10 * Math.sin(time * 3 + i * 1.1 + seed), origin.z - z + 0.5 + i * 0.95)
      if (fly) mote.position.lerp(lamp, Math.min(1, fly * 1.3))
      mote.scale.setScalar((0.50 + 0.05 * Math.sin(time * 5 + i * 2)) * (1 - fly * 0.7))
    }
  }
  close() { for (const list of Object.values(this.shapes)) for (const one of [list].flat()) one.dispose(); this.halo.dispose(); this.material.dispose(); this.fading.dispose(); this.haloPaint.dispose(); this.motePaint.dispose(); this.starPaint.dispose() }
}
void light
