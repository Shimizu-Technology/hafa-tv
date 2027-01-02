// One festival wall: painted boards in a frame on two runners, bulbs all around that count the time, and a hole in the shape of a body.
import { BufferAttribute, BufferGeometry, Color, Group, Mesh, ShaderMaterial, Vector2, Vector4 } from '../../../painting/three.js'
import { light, paint } from '../../../painting/light.js'
import { Mold, box, clamp, cut, lump, mix, rgb, rod, shade, sheet, smooth, turned } from '../../../painting/mold.js'
import { PAINT as C, lash } from '../../../painting/pier.js'
import { FAR, STICKS, outlineOf } from './body.js'

export const HIGH = 2.62, DEEP = 0.20
// Every wall has colours and a pattern of its own: [ground, second, third, light line, pattern]. The patterns are fairground paint and nothing else:
// rays, rolling water, bubbles, candy stripes and confetti. None of them is taken from anybody's weaving, barkcloth or carving, and a new one may not be either.
const PAINTS = [
  ['#1f9a93', '#0f5f6c', '#f4a832', '#ffe7b8', 0], ['#e2604a', '#8f2f4b', '#ffc25a', '#ffe9c4', 1], ['#5a51ac', '#332b73', '#f08a92', '#ffe2b0', 2],
  ['#e09a2c', '#a4502f', '#1d8f8b', '#fff0c8', 3], ['#3b8f5d', '#1c5a50', '#f6b04a', '#fdf0c4', 4], ['#c4517c', '#6c2c62', '#ffbe63', '#ffe8cf', 1],
  ['#2b7fb4', '#1d4577', '#ffb04c', '#e9f4e4', 0], ['#d9743a', '#7d3350', '#58c0ad', '#ffedc2', 2], ['#7a4a9c', '#40286c', '#f5a54a', '#ffe3c6', 3], ['#1c8a86', '#40306f', '#ff8a5c', '#ffeec2', 4],
].map(([a, b, c, d, kind]) => [new Color(a), new Color(b), new Color(c), new Color(d), kind])

const MAT = /* glsl */`
  varying vec2 vPlane; uniform vec4 uHole[ ${STICKS} ]; uniform vec2 uWide[ ${STICKS} ]; uniform vec3 uOne, uTwo, uThree, uLine; uniform float uKind, uHalf, uRimLight, uLit;
  ${FAR}
  float chance( vec2 p ) { return fract( sin( dot( p, vec2( 12.99, 78.23 ) ) ) * 43758.5 ); }
  float cloud( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f *= f * ( 3.0 - 2.0 * f ); return mix( mix( chance( i ), chance( i + vec2( 1, 0 ) ), f.x ), mix( chance( i + vec2( 0, 1 ) ), chance( i + 1.0 ), f.x ), f.y ); }
  float soft; // One pixel, in metres.
  float inside( float d ) { return smoothstep( soft, -soft, d ); } // d: how far outside, in metres.
  vec3 coat( vec2 p ) {
    vec3 c = uOne; soft = max( fwidth( p.x ), fwidth( p.y ) ) * 0.8 + 0.0005;
    if ( uKind < 0.5 ) { // Rays from the middle.
      vec2 q = p - vec2( 0.0, 1.12 ); float turn = atan( q.y, q.x ) / 6.28319 * 15.0, r = length( q ), d = ( abs( fract( turn ) - 0.5 ) - 0.25 ) * r * 6.28319 / 15.0;
      c = mix( uOne, uTwo, inside( d ) ); c = mix( c, uLine, inside( abs( d ) - 0.011 ) );
      c = mix( c, uThree, inside( abs( r - 1.44 - 0.03 * sin( turn * 6.28319 ) ) - 0.045 ) );
    } else if ( uKind < 1.5 ) { // Water that rolls, no two waves alike.
      for ( int i = 0; i < 7; i ++ ) {
        float k = float( i ), y = 2.42 - k * 0.40 + 0.085 * sin( p.x * ( 3.1 + 0.5 * sin( k * 2.3 ) ) + k * 1.9 ) + 0.035 * sin( p.x * 7.3 + k * 4.1 ), d = p.y - y;
        vec3 body = i == 1 || i == 4 ? uThree : mod( k, 2.0 ) < 0.5 ? uTwo : uOne;
        c = mix( c, body, inside( d ) ); c = mix( c, uLine, inside( abs( d ) - 0.013 - 0.010 * sin( p.x * 2.3 + k ) ) );
      }
    } else if ( uKind < 2.5 ) { // Bubbles, large and small.
      for ( int j = -1; j <= 1; j ++ ) for ( int i = -1; i <= 1; i ++ ) {
        vec2 cell = floor( p / 0.40 ) + vec2( i, j ), at = ( cell + 0.5 + 0.55 * ( vec2( chance( cell ), chance( cell + 31.0 ) ) - 0.5 ) ) * 0.40; float pick = chance( cell + 7.0 ), r = 0.055 + 0.125 * chance( cell + 3.0 ), d = length( p - at ) - r;
        c = mix( c, pick < 0.45 ? uTwo : pick < 0.8 ? uThree : uLine, inside( d ) ); if ( pick >= 0.45 ) c = mix( c, mix( c, vec3( 1.0 ), 0.55 ), inside( length( ( p - at - vec2( -0.36, 0.38 ) * r ) * vec2( 1.0, 1.5 ) ) - r * 0.20 ) );
      }
    } else if ( uKind < 3.5 ) { // Candy stripes that lean.
      float s = ( p.x * 0.80 + p.y * 0.60 ) / 0.56, f = fract( s ), d = ( abs( f - 0.5 ) - 0.24 ) * 0.56;
      c = mix( uOne, mod( floor( s ), 2.0 ) < 0.5 ? uTwo : uThree, inside( d ) ); c = mix( c, uLine, inside( abs( d - 0.045 ) - 0.014 ) );
    } else { // Confetti: bits of paper as they fell.
      for ( int j = -1; j <= 1; j ++ ) for ( int i = -1; i <= 1; i ++ ) {
        vec2 cell = floor( p / 0.20 ) + vec2( i, j ), at = ( cell + 0.5 + 0.7 * ( vec2( chance( cell ), chance( cell + 31.0 ) ) - 0.5 ) ) * 0.20; float a = chance( cell + 9.0 ) * 6.283, pick = chance( cell + 5.0 );
        vec2 q = mat2( cos( a ), sin( a ), -sin( a ), cos( a ) ) * ( p - at ); float d = pick < 0.35 ? length( q ) - 0.034 : max( abs( q.x ) - 0.056, abs( q.y + 0.018 * sin( q.x * 60.0 ) ) - 0.017 );
        c = mix( c, pick < 0.25 || pick > 0.85 ? uLine : pick < 0.6 ? uThree : uTwo, inside( d ) );
      }
    }
    return c;
  }`
const MAT_BODY = /* glsl */`
  float off = farFrom( vPlane, uHole, uWide );
  if ( off < 0.0 ) discard;
  // Boards that stand side by side, and paint that went on with a broad brush.
  const float PLANK = 0.262;
  float plank = floor( vPlane.x / PLANK ), beside = abs( fract( vPlane.x / PLANK ) - 0.5 ) * PLANK, seam = smoothstep( PLANK * 0.5 - 0.016, PLANK * 0.5 - 0.003, beside );
  float grain = cloud( vec2( vPlane.x * 46.0 + plank * 17.0, vPlane.y * 2.6 + plank * 5.0 ) ) * 0.6 + cloud( vec2( vPlane.x * 120.0, vPlane.y * 7.0 + plank * 3.0 ) ) * 0.4, brush = cloud( vPlane * vec2( 3.0, 14.0 ) + plank );
  flat3 = coat( vPlane ) * ( 0.84 + 0.20 * grain ) * ( 0.93 + 0.12 * brush ) * ( 0.95 + 0.10 * chance( vec2( plank, 4.0 ) ) ) * mix( 1.0, 0.34, seam );
  wide = normalize( wide + vec3( sign( fract( vPlane.x / PLANK ) - 0.5 ) * smoothstep( PLANK * 0.5 - 0.035, PLANK * 0.5, beside ) * 0.55 + ( grain - 0.5 ) * 0.16, 0.0, 0.0 ) );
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
    this.paint = paint({ colors: false, rim: 0.3, fill: 0.9, vertexHead: 'varying vec2 vPlane;', vertexBody: 'vPlane = position.xy;', head: MAT, body: MAT_BODY, uniforms: own, key: 'boards2' })
    this.rim = paint({ rim: 0.9, fill: 0.7, uniforms: { uRimLight: own.uRimLight, uTone: own.uTone = at(new Color(1.5, 0.85, 0.3)) }, head: 'uniform float uRimLight; uniform vec3 uTone;', body: 'glowing += uTone * uRimLight * ( 0.35 + 0.65 * max( dot( wide, look ), 0.0 ) ) * flat3;', key: 'rim' })
    this.glass = new ShaderMaterial({ ...GLASS, uniforms: { uLit: own.uLit, uTime: light.uTime, uAll: at(0), uTone: at(new Color(2.9, 1.55, 0.50)) } })
    this.frame = new Mesh(parts.frame, maker.wood); this.bulbs = new Mesh(parts.bulbs, this.glass); this.face = new Mesh(parts.face, this.paint); this.face.position.z = 0.03
    this.edge = new Mesh(new BufferGeometry(), this.rim); this.inside = new Mesh(new BufferGeometry(), maker.wood)
    for (const one of [this.frame, this.face, this.edge, this.inside]) { one.castShadow = one !== this.face; one.receiveShadow = true }
    for (const one of [this.frame, this.bulbs, this.face, this.edge, this.inside]) { one.frustumCulled = false; one.layers.enable(1); this.tilt.add(one) }
  }
  // A new hole and new paint.
  dress(hole, which, cell = 0.04) {
    const { own } = this, [one, two, three, line, kind] = PAINTS[which % PAINTS.length]
    this.hole = hole
    for (let i = 0; i < STICKS; i++) { own.uHole.value[i].set(...hole.a.slice(i * 4, i * 4 + 4)); own.uWide.value[i].set(hole.r[i * 2], hole.r[i * 2 + 1]) }
    own.uOne.value.copy(one); own.uTwo.value.copy(two); own.uThree.value.copy(three); own.uLine.value.copy(line); own.uKind.value = kind
    const rim = new Mold(), side = new Mold()
    for (const ring of outlineOf(hole, { cell })) {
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
  close() { for (const one of [this.paint, this.rim, this.glass]) one.dispose(); this.edge.geometry.dispose(); this.inside.geometry.dispose() }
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
