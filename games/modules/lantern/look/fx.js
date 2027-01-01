// Small things that fly: dust from boots, chips of wood, sparkles that bend into the lantern, paper at the finish. And the ribbon of light a streak leaves.
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Mesh, ShaderMaterial, Vector3 } from './three.js'
import { randomFrom } from './mold.js'

const MOST = 260, CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
export const KIND = { dust: 0, star: 1, paper: 2, ring: 3, spray: 4, petal: 5, splinter: 6 }

export class Bits {
  constructor() {
    const g = this.geometry = new BufferGeometry()
    this.at = new Float32Array(MOST * 12); this.corner = new Float32Array(MOST * 8); this.look = new Float32Array(MOST * 16); this.tint = new Float32Array(MOST * 12); this.own = new Float32Array(MOST * 4); this.who = 0 // Whose picture the next ones belong to: 1, 2, or 0 for both.
    const index = new Uint16Array(MOST * 6)
    for (let i = 0; i < MOST; i++) { CORNERS.forEach((c, k) => this.corner.set(c, i * 8 + k * 2)); index.set([0, 1, 2, 0, 2, 3].map(k => i * 4 + k), i * 6) }
    for (const [name, data, n] of [['position', this.at, 3], ['aCorner', this.corner, 2], ['aLook', this.look, 4], ['aTint', this.tint, 3], ['aOwn', this.own, 1]]) g.setAttribute(name, new BufferAttribute(data, n).setUsage(DynamicDrawUsage))
    g.setIndex(new BufferAttribute(index, 1))
    // aLook: size, turn, kind, how much is left of it (1 to 0).
    this.material = new ShaderMaterial({ transparent: true, depthWrite: false, premultipliedAlpha: true, uniforms: { uWho: { value: 0 } },
      vertexShader: /* glsl */`
        attribute float aOwn; uniform float uWho; attribute vec2 aCorner; attribute vec4 aLook; attribute vec3 aTint; varying vec2 vUv; varying vec4 vLook; varying vec3 vTint;
        void main() {
          vUv = aCorner; vLook = aLook; vTint = aTint; float c = cos( aLook.y ), s = sin( aLook.y );
          vec2 o = mat2( c, s, -s, c ) * aCorner * aLook.x;
          if ( aLook.z > 1.5 && aLook.z < 2.5 || aLook.z > 4.5 ) o *= vec2( 1.0, ( aLook.z > 5.5 ? 0.24 : 0.55 ) * cos( aLook.y * 3.0 ) );
          vec4 p = viewMatrix * vec4( position, 1.0 );
          if ( aLook.z > 2.5 && aLook.z < 3.5 ) p = viewMatrix * vec4( position + vec3( aCorner.x, 0.0, aCorner.y ) * aLook.x, 1.0 ); else p.xy += o * ( aLook.z > 3.5 ? smoothstep( 0.6, 3.4, -p.z ) : 1.0 );
          gl_Position = projectionMatrix * p; if ( aOwn > 0.5 && uWho > 0.5 && abs( aOwn - uWho ) > 0.5 ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
        }`,
      fragmentShader: /* glsl */`
        varying vec2 vUv; varying vec4 vLook; varying vec3 vTint;
        void main() {
          float d = length( vUv ), k = vLook.z, left = vLook.w, a = 0.0; vec3 c = vTint; float add = 0.0;
          if ( k < 0.5 ) { a = smoothstep( 1.0, 0.25, d ) * left * left * 0.20; c *= mix( 0.74, 1.12, smoothstep( -0.7, 0.7, vUv.y + vUv.x * 0.5 ) ); }
          else if ( k < 1.5 ) { vec2 q = abs( vUv ); float s = pow( q.x, 0.5 ) + pow( q.y, 0.5 ); a = smoothstep( 1.0, 0.86, s ); a = max( a, 0.35 * pow( max( 1.0 - d, 0.0 ), 2.0 ) ) * min( 1.0, left * 3.0 ); add = 1.0; }
          else if ( k < 2.5 ) { a = step( max( abs( vUv.x ), abs( vUv.y ) ), 0.92 ) * min( 1.0, left * 4.0 ); }
          else if ( k < 3.5 ) { a = ( smoothstep( 0.14, 0.0, abs( d - 0.84 ) ) + 0.25 * smoothstep( 0.1, 0.84, d ) * step( d, 0.84 ) ) * left; add = 1.0; }
          else if ( k > 5.5 ) { a = step( abs( vUv.x ) + 0.5 * abs( vUv.y ), 0.96 ) * min( 1.0, left * 4.0 ); c *= 0.75 + 0.4 * step( 0.0, vUv.y ); }
          else if ( k > 4.5 ) { float w = 0.62 * ( 1.0 - vUv.x * vUv.x ) * ( 1.0 - 0.35 * vUv.x ); a = smoothstep( 0.0, 0.10, w - abs( vUv.y ) ) * min( 1.0, left * 4.0 ); c *= 0.82 + 0.3 * smoothstep( -0.5, 0.6, vUv.x ); }
          else { float w = 0.34 * ( 1.0 - vUv.x * vUv.x ) * ( 1.0 + 0.55 * vUv.x ) * ( 0.8 + 0.3 * sin( vUv.x * 9.0 + vLook.x * 90.0 ) ); a = smoothstep( 0.0, 0.12, w - abs( vUv.y + 0.12 * sin( vUv.x * 4.0 ) ) ) * min( 1.0, left * 2.5 ) * 0.92; }
          gl_FragColor = vec4( c * a, a * ( 1.0 - add ) );
        }` })
    this.mesh = new Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 8
    this.list = []; this.random = randomFrom(3)
  }
  add(bit) { if (this.list.length < MOST) this.list.push({ age: 0, life: 0.4, size: 0.1, grow: 0, turn: 0, spin: 0, v: [0, 0, 0], drag: 2, fall: 0, kind: 0, tint: [1, 1, 1], to: null, who: this.who, ...bit }) }
  // `shifts` is how far each runner came on, for bits that travel along (`rides` is 1 or 2).
  move(dt, shifts = []) {
    this.list = this.list.filter(bit => (bit.age += dt) < bit.life)
    this.list.forEach((bit, i) => {
      const k = Math.exp(-bit.drag * dt), t = bit.age / bit.life
      if (bit.to) { // Bends into the lantern.
        const goal = bit.to(), pull = Math.min(1, t * t * 1.15)
        for (let a = 0; a < 3; a++) { bit.p[a] += bit.v[a] * dt; bit.p[a] += (goal.getComponent(a) - bit.p[a]) * pull }
      } else for (let a = 0; a < 3; a++) bit.p[a] += bit.v[a] * dt
      const along = bit.rides && shifts[bit.rides - 1]
      if (along) { bit.p[0] += along.x * 0.93; bit.p[1] += along.y; bit.p[2] += along.z * 0.93 }
      bit.v[0] *= k; bit.v[1] = bit.v[1] * k - bit.fall * dt; bit.v[2] *= k
      if (bit.kind === KIND.spray) bit.turn = Math.atan2(bit.v[1] - bit.v[2] * 0.25, bit.v[0]); else bit.turn += bit.spin * dt // A splash is drawn out the way it flies.
      const size = bit.size * (1 + bit.grow * t) * (bit.kind === KIND.star ? Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.85)) + 0.15 : 1)
      for (let c = 0; c < 4; c++) { this.at.set(bit.p, i * 12 + c * 3); this.look.set([size, bit.turn, bit.kind, 1 - t], i * 16 + c * 4); this.tint.set(bit.tint, i * 12 + c * 3); this.own[i * 4 + c] = bit.who }
    })
    for (const name of ['position', 'aLook', 'aTint', 'aOwn']) this.geometry.attributes[name].needsUpdate = true
    this.geometry.setDrawRange(0, this.list.length * 6)
    this.mesh.visible = this.list.length > 0
  }
  puff(x, y, z, count, { push = 1, size = 0.10, tint = [0.86, 0.62, 0.48], up = 1, side = 0 } = {}) {
    const r = this.random
    for (let i = 0; i < count; i++) { const a = i / count * 6.28 + r() * 0.8; this.add({ p: [x + Math.cos(a) * 0.08, y + 0.05, z + Math.sin(a) * 0.08], v: [Math.cos(a) * push * r.between(0.7, 1.5) + side, up * r.between(0.4, 1.3), Math.sin(a) * push * 0.7], life: r.between(0.28, 0.52), size: size * r.between(0.7, 1.3), grow: 1.1, drag: 4, tint }) }
  }
  sparkle(x, y, z, count, to, tint = [2.0, 1.5, 0.7], rides = 0) {
    const r = this.random
    for (let i = 0; i < count; i++) { const a = i / count * 6.28 + r(); this.add({ kind: KIND.star, p: [x, y, z], v: [Math.cos(a) * r.between(1.2, 2.8), Math.sin(a) * r.between(1.2, 2.8) + 0.6, r.between(-1, 1)], life: r.between(0.36, 0.60), size: r.between(0.05, 0.11), drag: 3, spin: r.between(-3, 3), tint, to, rides }) }
  }
  chips(x, y, z, count) {
    const r = this.random
    for (let i = 0; i < count; i++) this.add({ kind: KIND.splinter, p: [x + r.between(-0.6, 0.6), y + r.between(0.2, 1.5), z], v: [r.between(-4, 4), r.between(1, 5), r.between(-7, 1)], fall: 12, life: r.between(0.5, 0.9), size: r.between(0.06, 0.17), drag: 0.6, spin: r.between(-14, 14), tint: r.pick([[0.72, 0.16, 0.10], [0.95, 0.78, 0.55], [0.35, 0.14, 0.12]]) })
  }
  paper(x, y, z, count) {
    const r = this.random
    for (let i = 0; i < count; i++) this.add({ kind: KIND.petal, p: [x + r.between(-2.4, 2.4), y + r.between(1.8, 3.6), z + r.between(-2.2, 1.0)], v: [r.between(-0.8, 0.8), r.between(-0.6, 1.6), r.between(-0.5, 0.5)], fall: 1.6, life: r.between(1.6, 3.0), size: r.between(0.045, 0.085), drag: 1.4, spin: r.between(-5, 5), tint: r.pick([[0.95, 0.24, 0.18], [1.0, 0.62, 0.12], [0.08, 0.55, 0.52], [1.0, 0.86, 0.62], [0.85, 0.28, 0.42]]) })
  }
  clear() { this.list = [] }
  close() { this.geometry.dispose(); this.material.dispose() }
}

const TAIL = 26
export class Ribbon {
  constructor(tint) {
    const g = this.geometry = new BufferGeometry(), index = []
    this.at = new Float32Array(TAIL * 6); this.along = new Float32Array(TAIL * 4)
    for (let i = 0; i < TAIL; i++) { this.along.set([i / (TAIL - 1), 0, i / (TAIL - 1), 1], i * 4); if (i < TAIL - 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2) }
    g.setAttribute('position', new BufferAttribute(this.at, 3).setUsage(DynamicDrawUsage)); g.setAttribute('uv', new BufferAttribute(this.along, 2)); g.setIndex(index)
    this.material = new ShaderMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, side: 2, uniforms: { uOn: { value: 0 }, uTint: { value: new Color(tint) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: 'varying vec2 vUv; uniform float uOn; uniform vec3 uTint; void main(){ float e = 1.0 - abs( vUv.y * 2.0 - 1.0 ); float a = pow( 1.0 - vUv.x, 1.3 ) * ( 0.45 * smoothstep( 0.0, 0.7, e ) + 0.9 * smoothstep( 0.55, 0.9, e ) ); gl_FragColor = vec4( mix( uTint, vec3( 1.0, 0.9, 0.6 ), smoothstep( 0.6, 1.0, e ) ) * a * uOn * 1.15, 1.0 ); }' })
    this.mesh = new Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 7
    this.points = []
  }
  // `lamp` is where the lantern is, `shift` how far the boards moved under it.
  move(lamp, shift, on, origin) {
    for (const p of this.points) p.z += 0
    void shift
    this.points.unshift(lamp.clone().add(origin)); this.points.length = Math.min(this.points.length, TAIL)
    this.mesh.visible = on > 0.03
    this.material.uniforms.uOn.value = on
    const last = this.points[this.points.length - 1]
    for (let i = 0; i < TAIL; i++) { const p = this.points[i] ?? last, w = 0.085 * (1 - i / TAIL) + 0.01; this.at.set([p.x, p.y + w, p.z, p.x, p.y - w, p.z], i * 6) }
    this.geometry.attributes.position.needsUpdate = true
  }
  clear() { this.points = [] }
  close() { this.geometry.dispose(); this.material.dispose() }
}
void Vector3
