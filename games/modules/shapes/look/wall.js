// One festival wall: a woven mat in a carved frame on two runners, bulbs all around that count the time, and a hole in the shape of a body.
import { BufferAttribute, BufferGeometry, Color, Group, Mesh, ShaderMaterial, Vector2, Vector4 } from '../../../painting/three.js'
import { light, paint } from '../../../painting/light.js'
import { Mold, box, clamp, cut, lump, mix, rgb, rod, shade, sheet, smooth, turned } from '../../../painting/mold.js'
import { PAINT as C, lash } from '../../../painting/pier.js'
import { FAR, STICKS, outlineOf } from './body.js'

export const HIGH = 2.62, DEEP = 0.20
// Every wall has colours and a pattern of its own: [ground, second, third, light line, pattern]
const CLOTHS = [
  ['#1f9a93', '#0f5f6c', '#f4a832', '#ffe7b8', 0], ['#e2604a', '#8f2f4b', '#ffc25a', '#ffe9c4', 1], ['#5a51ac', '#332b73', '#f08a92', '#ffe2b0', 2],
  ['#e09a2c', '#a4502f', '#1d8f8b', '#fff0c8', 3], ['#3b8f5d', '#1c5a50', '#f6b04a', '#fdf0c4', 4], ['#c4517c', '#6c2c62', '#ffbe63', '#ffe8cf', 1],
  ['#2b7fb4', '#1d4577', '#ffb04c', '#e9f4e4', 0], ['#d9743a', '#7d3350', '#58c0ad', '#ffedc2', 2], ['#7a4a9c', '#40286c', '#f5a54a', '#ffe3c6', 3], ['#1c8a86', '#40306f', '#ff8a5c', '#ffeec2', 4],
].map(([a, b, c, d, kind]) => [new Color(a), new Color(b), new Color(c), new Color(d), kind])

const MAT = /* glsl */`
  varying vec2 vPlane; uniform vec4 uHole[ ${STICKS} ]; uniform vec2 uWide[ ${STICKS} ]; uniform vec3 uOne, uTwo, uThree, uLine; uniform float uKind, uHalf, uRimLight, uLit;
  ${FAR}
  float tri( float x ) { return abs( fract( x ) - 0.5 ) * 2.0; }
  // Which of its colours a strip has here: 0 the ground, 1 the second, 2 the third, 3 the light line.
  float motif( vec2 c ) {
    vec2 q = c / 20.0; float m = 0.0;
    if ( uKind < 0.5 ) { float d = tri( q.x ) + tri( q.y * 0.8 + 0.5 ); m = d < 0.34 ? 2.0 : d < 0.52 ? 3.0 : d < 0.98 ? 1.0 : d > 1.72 ? 3.0 : 0.0; }
    else if ( uKind < 1.5 ) { float d = fract( q.y * 1.1 + 0.42 * tri( q.x * 0.9 ) ); m = d < 0.13 ? 3.0 : d < 0.40 ? 1.0 : d < 0.50 ? 2.0 : d < 0.60 ? 3.0 : 0.0; }
    else if ( uKind < 2.5 ) { vec2 g = fract( q * 0.95 ) - 0.5; float d = length( g ) * 2.0, a = atan( g.y, g.x ), leaf = 0.62 + 0.26 * cos( a * 6.0 ); m = d < 0.20 ? 3.0 : d < leaf ? 2.0 : d < leaf + 0.16 ? 1.0 : 0.0; }
    else if ( uKind < 3.5 ) { float row = floor( q.y * 1.25 ), y = fract( q.y * 1.25 ), x = tri( q.x * 1.0 + 0.5 * mod( row, 2.0 ) ); m = y < 0.09 ? 3.0 : x > y * 0.96 ? ( x > y * 0.96 + 0.34 ? 2.0 : 1.0 ) : 0.0; }
    else { float d = fract( q.x * 0.55 + q.y * 0.55 ), e = fract( q.x * 0.55 - q.y * 0.55 ); m = min( d, e ) < 0.10 ? 3.0 : ( d < 0.5 ) != ( e < 0.5 ) ? 1.0 : tri( d * 2.0 ) + tri( e * 2.0 ) > 1.35 ? 2.0 : 0.0; }
    return m;
  }`
const MAT_BODY = /* glsl */`
  float off = farFrom( vPlane, uHole, uWide );
  if ( off < 0.0 ) discard;
  const float STRIP = 0.036;
  vec2 cell = vPlane / STRIP, id = floor( cell ), in2 = fract( cell ) - 0.5;
  float over = mod( id.x + id.y, 2.0 ), fine = 1.0 - smoothstep( 0.25, 0.9, max( fwidth( cell.x ), fwidth( cell.y ) ) );
  float m = motif( id + 0.5 );
  vec3 dye = m < 0.5 ? uOne : m < 1.5 ? uTwo : m < 2.5 ? uThree : uLine;
  float own = fract( sin( dot( over > 0.5 ? vec2( id.y, 7.0 ) : vec2( id.x, 3.0 ), vec2( 12.99, 78.23 ) ) ) * 43758.5 ); // Each strip took the dye a little differently.
  vec2 w = over > 0.5 ? in2.yx : in2; // Along the strip that lies on top here, and across it.
  float ridge = 1.0 - 2.2 * w.x * w.x, dip = 1.0 - 1.5 * pow( abs( w.y ) * 2.0, 4.0 ) * 0.42, thread = 0.96 + 0.06 * sin( ( over > 0.5 ? in2.y : in2.x ) * 44.0 );
  float weave = mix( 0.80, ( 0.70 + 0.34 * ridge ) * dip * thread * ( over > 0.5 ? 1.05 : 0.94 ), fine );
  flat3 = dye * weave * ( 0.90 + 0.20 * own );
  wide = normalize( wide + vec3( over > 0.5 ? 0.0 : w.x, over > 0.5 ? w.x : 0.0, 0.0 ) * 0.55 * fine );
  // The frame and the thick rim of the hole keep a little light from it.
  float frame = min( min( uHalf - abs( vPlane.x ), ${HIGH.toFixed(2)} - vPlane.y ), vPlane.y * 0.8 + 0.06 );
  flat3 *= mix( 0.42, 1.0, smoothstep( 0.0, 0.17, frame ) ) * mix( 0.45, 1.0, smoothstep( 0.02, 0.13, off ) );
  // What the bulbs throw on it, warmer the more of them are lit.
  glowing += flat3 * vec3( 1.5, 0.80, 0.34 ) * ( 0.10 + 0.55 * uLit ) * exp( -frame * 4.2 );
  glowing += flat3 * vec3( 1.5, 0.95, 0.42 ) * uRimLight * exp( -off * 6.0 );`

const GLASS = { vertexShader: 'attribute float aTurn; varying float vTurn; varying vec3 vN, vAt; void main() { vTurn = aTurn; vec4 w = modelMatrix * vec4( position, 1.0 ); vAt = w.xyz; vN = normalize( mat3( modelMatrix ) * normal ); gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: /* glsl */`
    varying float vTurn; varying vec3 vN, vAt; uniform float uLit, uTime, uAll; uniform vec3 uTone;
    void main() {
      vec3 look = normalize( cameraPosition - vAt ), n = normalize( vN ); float face = max( dot( n, look ), 0.0 );
      float on = max( smoothstep( vTurn - 0.012, vTurn + 0.004, uLit ), uAll ), fresh = on * exp( -max( uLit - vTurn, 0.0 ) * 26.0 );
      vec3 lit = uTone * ( 0.9 + 1.5 * face * face ) + vec3( 1.6, 1.2, 0.7 ) * fresh * face, off = vec3( 0.16, 0.10, 0.13 ) + vec3( 0.5, 0.42, 0.40 ) * pow( face, 24.0 ) + vec3( 0.30, 0.17, 0.16 ) * pow( 1.0 - face, 2.0 );
      gl_FragColor = vec4( mix( off, lit, on ), 1.0 );
    }` }

// Everything about a wall that never changes, made once for each width.
function frameOf(half) {
  const m = new Mold(), glass = { p: [], n: [], t: [], i: [] }, post = half + 0.10, top = HIGH + 0.10
  const wood = (p, n, u) => shade(C.beam, C.dark, 0.25 + 0.2 * Math.sin(p[1] * 3)).map(one => one * 1.15)
  for (const s of [-1, 1]) {
    m.add(box(0.20, HIGH + 0.34, 0.26, { bevel: 0.035 }), wood, { at: [s * post, (HIGH + 0.34) / 2 - 0.02, 0], grain: s > 0 ? 3 : 5 })
    m.add(box(0.05, HIGH - 0.05, 0.05, { bevel: 0.016 }), C.gold, { at: [s * (half + 0.005), HIGH / 2 + 0.02, 0.105] })
    for (const y of [0.34, HIGH - 0.30]) { m.push(s * post, 0, 0); lash(m, 0.145, y, C.rope, 5); m.pop() }
    // It slides on two runners with turned-up toes.
    m.add(rod([[s * post, 0.045, 0.62], [s * post, 0.05, 0.3], [s * post, 0.05, -0.5], [s * post, 0.05, -0.7]], 0.07, 9, 8), C.dark)
    m.add(rod([[s * post, 0.045, 0.60], [s * post, 0.09, 0.72], [s * post, 0.20, 0.76]], 0.06, 9, 6), C.dark)
    m.add(rod([[s * post, 0.9, -0.05], [s * post, 0.1, -0.62]], 0.05, 8, 2), C.beam)
    // A carved shell on each corner.
    m.push(s * post, top + 0.19, 0.06)
    m.add(turned([[0.105, -0.12], [0.13, -0.07], [0.09, -0.03]], 14), C.gold)
    m.add(lump(0.13, 0.15, 0.13, { round: 14, tall: 10 }), p => shade(C.coral, C.cream, 0.5 + 0.5 * Math.sin(Math.atan2(p[0], p[1] + 0.16) * 13)), { at: [0, 0.08, 0] })
    m.pop()
  }
  m.add(box(half * 2 + 0.42, 0.21, 0.24, { bevel: 0.035 }), wood, { at: [0, top, 0], grain: 2 })
  m.add(box(half * 2 + 0.02, 0.05, 0.05, { bevel: 0.016 }), C.gold, { at: [0, HIGH - 0.005, 0.105] })
  // The crest: a rising sun over waves, cut from board and painted.
  const sun = Array.from({ length: 36 }, (_, i) => { const a = i / 35 * Math.PI, r = i % 2 ? 0.335 : 0.27; return [Math.cos(a) * r, Math.sin(a) * r] })
  m.add(cut([...sun, [-0.27, -0.03], [0.27, -0.03]], 0.06, 0.012), C.gold, { at: [0, top + 0.10, 0.02] })
  const disc = Array.from({ length: 25 }, (_, i) => { const a = i / 24 * Math.PI; return [Math.cos(a) * 0.19, Math.sin(a) * 0.19] })
  m.add(cut([...disc, [-0.19, -0.02], [0.19, -0.02]], 0.05, 0.012), C.coral, { at: [0, top + 0.10, 0.062] })
  const sea = Array.from({ length: 41 }, (_, i) => { const x = mix(0.62, -0.62, i / 40); return [x, 0.09 + 0.035 * Math.sin(x * 22) - 0.05 * Math.abs(x)] })
  m.add(cut([...sea, [-0.64, -0.05], [0.64, -0.05]], 0.05, 0.010), C.teal, { at: [0, top + 0.07, 0.095] })
  // Little flags of cloth between crest and corners.
  for (const s of [-1, 1]) for (let i = 0, n = Math.round((half - 0.62) / 0.19); i < n; i++) {
    const x = s * (0.72 + (i + 0.3) * (half - 0.62) / n), tone = [C.cream, C.coral, C.gold, C.teal][i % 4]
    for (const flip of [false, true]) m.add(sheet((u, v) => [x + (u - 0.5) * 0.15 * (1 - v), top + 0.245 - v * 0.17, 0.10 + (flip ? -0.004 : 0)], 2, 3, { flip: !flip }), tone, { sway: p => 0.02 * (top + 0.25 - p[1]) * 6 })
  }
  for (const s of [-1, 1]) m.add(rod([[s * 0.60, top + 0.20, 0.10], [s * (half + 0.62) / 2, top + 0.215, 0.10], [s * post, top + 0.27, 0.10]], 0.010, 5, 10), C.rope)
  // Bulbs from the lower left over the top to the lower right, in the order in which they light up.
  const spots = [], gap = 0.215, tall = Math.floor((HIGH - 0.42) / gap), along = Math.round(half * 2 / gap)
  for (let i = 0; i <= tall; i++) spots.push([-post, 0.52 + i * gap])
  for (let i = 1; i < along; i++) spots.push([mix(-half, half, i / along), top])
  for (let i = tall; i >= 0; i--) spots.push([post, 0.52 + i * gap])
  const bulb = lump(0.056, 0.056, 0.050, { round: 12, tall: 8 }), cup = turned([[0.062, 0], [0.068, 0.015], [0.055, 0.032]], 12)
  spots.forEach(([x, y], k) => {
    const base = glass.p.length / 3
    for (let j = 0; j < bulb.p.length; j += 3) { glass.p.push(x + bulb.p[j], y + bulb.p[j + 1], 0.155 + bulb.p[j + 2]); glass.n.push(bulb.n[j], bulb.n[j + 1], bulb.n[j + 2]); glass.t.push((k + 0.5) / spots.length) }
    for (const i of bulb.i) glass.i.push(base + i)
    m.add(cup, C.gold, { at: [x, y, 0.115], turn: [Math.PI / 2, 0, 0] })
  })
  const bulbs = new BufferGeometry()
  bulbs.setAttribute('position', new BufferAttribute(new Float32Array(glass.p), 3)); bulbs.setAttribute('normal', new BufferAttribute(new Float32Array(glass.n), 3)); bulbs.setAttribute('aTurn', new BufferAttribute(new Float32Array(glass.t), 1)); bulbs.setIndex(glass.i)
  const face = new BufferGeometry(), x = half + 0.03
  face.setAttribute('position', new BufferAttribute(new Float32Array([-x, 0, 0, x, 0, 0, x, HIGH + 0.02, 0, -x, HIGH + 0.02, 0]), 3)); face.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3)); face.setIndex([0, 1, 2, 0, 2, 3])
  return { frame: m.pour(), bulbs, face, spots }
}

export class WallMaker {
  constructor(map) { this.wood = paint({ map, fx: true, rim: 0.22, fill: 0.9, key: 'frame' }); this.sizes = new Map() }
  size(half) { if (!this.sizes.has(half)) this.sizes.set(half, frameOf(half)); return this.sizes.get(half) }
  make(half) { return new Wall(this, half) }
  close() { for (const one of this.sizes.values()) for (const g of [one.frame, one.bulbs, one.face]) g.dispose(); this.wood.dispose() }
}

class Wall {
  constructor(maker, half) {
    const parts = maker.size(half), at = value => ({ value })
    this.half = half; this.group = new Group(); this.group.visible = false; this.tilt = new Group(); this.group.add(this.tilt)
    const own = this.own = { uHole: at(Array.from({ length: STICKS }, () => new Vector4())), uWide: at(Array.from({ length: STICKS }, () => new Vector2())), uOne: at(new Color()), uTwo: at(new Color()), uThree: at(new Color()), uLine: at(new Color()), uKind: at(0), uHalf: at(half), uRimLight: at(0), uLit: at(0) }
    this.cloth = paint({ colors: false, rim: 0.3, fill: 0.9, vertexHead: 'varying vec2 vPlane;', vertexBody: 'vPlane = position.xy;', head: MAT, body: MAT_BODY, uniforms: own, key: 'mat' })
    this.rim = paint({ rim: 0.9, fill: 0.7, uniforms: { uRimLight: own.uRimLight, uTone: own.uTone = at(new Color(1.5, 0.85, 0.3)) }, head: 'uniform float uRimLight; uniform vec3 uTone;', body: 'glowing += uTone * uRimLight * ( 0.35 + 0.65 * max( dot( wide, look ), 0.0 ) ) * flat3;', key: 'rim' })
    this.glass = new ShaderMaterial({ ...GLASS, uniforms: { uLit: own.uLit, uTime: light.uTime, uAll: at(0), uTone: at(new Color(2.9, 1.55, 0.50)) } })
    this.frame = new Mesh(parts.frame, maker.wood); this.bulbs = new Mesh(parts.bulbs, this.glass); this.face = new Mesh(parts.face, this.cloth); this.face.position.z = 0.03
    this.edge = new Mesh(new BufferGeometry(), this.rim); this.inside = new Mesh(new BufferGeometry(), maker.wood)
    for (const one of [this.frame, this.face, this.edge, this.inside]) { one.castShadow = one !== this.face; one.receiveShadow = true }
    for (const one of [this.frame, this.bulbs, this.face, this.edge, this.inside]) { one.frustumCulled = false; one.layers.enable(1); this.tilt.add(one) }
  }
  // A new hole and new cloth.
  dress(hole, which) {
    const { own } = this, [one, two, three, line, kind] = CLOTHS[which % CLOTHS.length]
    this.hole = hole
    for (let i = 0; i < STICKS; i++) { own.uHole.value[i].set(...hole.a.slice(i * 4, i * 4 + 4)); own.uWide.value[i].set(hole.r[i * 2], hole.r[i * 2 + 1]) }
    own.uOne.value.copy(one); own.uTwo.value.copy(two); own.uThree.value.copy(three); own.uLine.value.copy(line); own.uKind.value = kind
    const rim = new Mold(), side = new Mold()
    for (const ring of outlineOf(hole)) {
      const closed = [...ring, ring[0], ring[1]], n = ring.length
      // A fat rope, two-coloured, laid round the hole.
      rim.add(tube(ring, 0.046, 9), (p, normal, u) => shade(C.cream, C.gold, 0.15 + 0.75 * smooth(0.25, 0.75, 0.5 + 0.5 * Math.sin(u * n * 0.62 + Math.atan2(normal[2], normal[0]) * 0))), { at: [0, 0, 0.045] })
      side.add(sheet((u, v) => { const k = u * n, i = Math.min(n - 1, Math.floor(k)), t = k - i; return [mix(closed[i][0], closed[i + 1][0], t), mix(closed[i][1], closed[i + 1][1], t), 0.03 - v * DEEP] }, n, 1, { uv: (u, v) => [u * 3, v] }), (p, normal, u, v) => shade(C.honey2, C.dark, 0.25 + 0.6 * v), { grain: 1, glow: 0.5 })
    }
    this.edge.geometry.dispose(); this.inside.geometry.dispose()
    this.edge.geometry = rim.pour(); this.inside.geometry = side.pour()
  }
  // lit: how much of its time is over (0 to 1). all: every bulb at once. rim: how bright the rope round the hole is, in `tone`.
  show({ z, lit = 0, all = 0, rim = 0, tone = null, lean = 0, sink = 0, x = 0, roll = 0 }) {
    this.group.visible = true
    this.group.position.set(x, -sink, z); this.tilt.rotation.set(lean, 0, roll)
    this.own.uLit.value = lit; this.own.uRimLight.value = rim; this.glass.uniforms.uAll.value = all
    if (tone) this.own.uTone.value.setRGB(...tone)
  }
  hide() { this.group.visible = false }
  close() { for (const one of [this.cloth, this.rim, this.glass]) one.dispose(); this.edge.geometry.dispose(); this.inside.geometry.dispose() }
}

// A closed tube along a flat ring.
function tube(ring, thick, sides) {
  const out = { p: [], n: [], uv: [], i: [] }, n = ring.length
  for (let j = 0; j <= n; j++) {
    const a = ring[(j + n - 1) % n], p = ring[j % n], b = ring[(j + 1) % n], tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1, nx = ty / l, ny = -tx / l
    for (let i = 0; i <= sides; i++) { const k = i / sides * Math.PI * 2, c = Math.cos(k), s = Math.sin(k); out.p.push(p[0] + nx * c * thick, p[1] + ny * c * thick, s * thick); out.n.push(nx * c, ny * c, s); out.uv.push(j / n, i / sides) }
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < sides; i++) { const a = j * (sides + 1) + i, b = a + 1, c = a + sides + 1, d = c + 1; out.i.push(a, c, b, b, c, d) }
  return out
}
void clamp; void rgb
