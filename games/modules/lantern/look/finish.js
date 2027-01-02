// The end of a run. Delivered: the flame flies up to the tower, the beam goes round, paper lanterns rise and a few golden flowers open in the sky.
// Lost: no show and no joke. Fireflies come over, one by one, and light the lantern again a little.
import { AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, NormalBlending, ShaderMaterial, Vector3 } from '../../../painting/three.js'
import { light } from '../../../painting/light.js'
import { clamp, randomFrom, smooth } from '../../../painting/mold.js'

export const LANDS = 0.81 // Seconds until the flame is up; the sound of the game counts on it.
// `count` small squares that turn to the eye; each has a number and three chances of its own.
function squares(count, seed) {
  const g = new BufferGeometry(), at = new Float32Array(count * 12), own = new Float32Array(count * 16), index = [], random = randomFrom(seed)
  for (let i = 0; i < count; i++) {
    const r = [i, random(), random(), random()]
    for (let k = 0; k < 4; k++) { at.set([k === 1 || k === 2 ? 1 : -1, k > 1 ? 1 : -1, 0], i * 12 + k * 3); own.set(r, i * 16 + k * 4) }
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3)
  }
  g.setAttribute('position', new BufferAttribute(at, 3)); g.setAttribute('aOwn', new BufferAttribute(own, 4)); g.setIndex(index)
  return g
}
const HEAD = 'attribute vec4 aOwn; uniform float uAge, uTime; varying vec2 vUv; varying float vA; varying vec3 vTint; void put( vec3 p, vec2 size ) { vec4 e = viewMatrix * vec4( p, 1.0 ); e.xy += position.xy * size; gl_Position = projectionMatrix * e; vUv = position.xy; }\n'

export class Finish {
  constructor(top, { steady = false } = {}) {
    this.steady = steady; this.top = new Vector3(...top); this.group = new Group(); this.from = new Vector3()
    const age = this.age = { value: 0 }, near = this.near = { value: new Vector3() }, shared = { uTime: light.uTime, uAge: age, uTop: { value: this.top }, uFrom: { value: this.from }, uNear: near }
    const glow = { transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide }
    const add = (geometry, vertexShader, fragmentShader, more = {}, order = 8) => { const mesh = new Mesh(geometry, new ShaderMaterial({ ...glow, ...more, uniforms: { ...shared, ...more.uniforms }, vertexShader: HEAD + vertexShader, fragmentShader: 'varying vec2 vUv; varying float vA; varying vec3 vTint; uniform float uAge, uTime;\n' + fragmentShader })); mesh.frustumCulled = false; mesh.renderOrder = order; mesh.visible = false; this.group.add(mesh); return mesh }
    // The flame on its way, with everything it leaves behind.
    this.flame = add(squares(46, 4), /* glsl */`uniform vec3 uTop, uFrom; void main() {
        float late = aOwn.x * 0.0085, t = clamp( ( uAge - late ) / ${LANDS}, 0.0, 1.0 ), e = t * t * ( 3.0 - 2.0 * t );
        vec3 p = mix( uFrom, uTop, e ); p.y += sin( 3.1416 * e ) * 5.0; p += ( aOwn.yzw - 0.5 ) * late * 3.2; p.y -= late * late * 9.0;
        float d = length( p - cameraPosition ), head = aOwn.x < 0.5 ? 1.0 : 0.0;
        vA = ( head > 0.5 ? 1.0 : 0.75 * ( 1.0 - aOwn.x / 46.0 ) ) * step( late, uAge ) * smoothstep( 1.35, 1.0, uAge - late * 0.6 ); vTint = vec3( 2.4, 1.35, 0.5 );
        put( p, vec2( ( head > 0.5 ? 0.34 : 0.12 * ( 1.0 - aOwn.x / 50.0 ) ) * ( 0.7 + d * 0.085 ) ) ); }`,
    'void main() { float d = length( vUv ); gl_FragColor = vec4( vTint * vA * ( pow( max( 1.0 - d, 0.0 ), 2.2 ) + smoothstep( 0.35, 0.1, d ) ), 1.0 ); }')
    // The beam: two long fans of light that turn around the tower, each a flat sheet that faces the eye.
    const fan = new BufferGeometry(); { const p = [], own = [], index = []; for (const s of [0, 1]) for (let k = 0; k < 4; k++) { p.push(k === 1 || k === 2 ? 1 : -1, k > 1 ? 1 : 0, 0); own.push(s, 0, 0, 0) } for (const s of [0, 4]) index.push(s, s + 1, s + 2, s, s + 2, s + 3); fan.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); fan.setAttribute('aOwn', new BufferAttribute(new Float32Array(own), 4)); fan.setIndex(index) }
    this.beam = add(fan, /* glsl */`uniform vec3 uTop; uniform float uTurn; void main() {
        float a = uTurn + aOwn.x * 3.1416; vec3 way = vec3( sin( a ), -0.055, -cos( a ) ), p = uTop + way * position.y * 210.0;
        vec3 side = normalize( cross( way, uTop - cameraPosition ) ); p += side * position.x * ( 1.1 + position.y * 17.0 );
        vUv = position.xy; vec3 look = normalize( cameraPosition - uTop ); vA = 0.55 + 1.5 * pow( max( dot( way, look ), 0.0 ), 3.0 ); vTint = vec3( 1.0, 0.66, 0.30 );
        gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 ); }`,
    `uniform float uOn; void main() { float w = max( 1.0 - abs( vUv.x ), 0.0 ); gl_FragColor = vec4( vTint * uOn * vA * ( 0.34 * smoothstep( 0.0, 0.9, w ) + 0.30 * smoothstep( 0.55, 1.0, w ) ) * pow( max( 1.0 - vUv.y, 0.0 ), 1.4 ), 1.0 ); }`, { uniforms: { uTurn: { value: 0 }, uOn: { value: 0 } } }, 5)
    // The great lantern's own light in the evening air.
    this.halo = add(squares(1, 2), `uniform vec3 uTop; void main() { float s = smoothstep( ${LANDS}, ${LANDS + 0.35}, uAge ), pop = exp( -pow( ( uAge - ${LANDS + 0.18} ) * 4.0, 2.0 ) ); vA = s * 0.55 + pop * 0.55; vTint = vec3( 1.0, 0.58, 0.24 ); put( uTop, vec2( 13.0 + pop * 9.0 ) ); }`,
      'void main() { float d = length( vUv ); gl_FragColor = vec4( vTint * vA * ( 0.62 * pow( max( 1.0 - d, 0.0 ), 3.0 ) ), 1.0 ); }', {}, 5)
    // Paper lanterns let go from the boats and the shore.
    this.paper = add(squares(150, 9), /* glsl */`uniform vec3 uNear; void main() {
        float start = 1.1 + aOwn.y * 4.6, t = max( uAge - start, 0.0 ), a = -1.75 + aOwn.z * 2.45, far = 16.0 + 92.0 * aOwn.w * aOwn.w + 6.0 * fract( aOwn.x * 0.37 );
        vec3 p = uNear + vec3( sin( a ) * far, -2.3, -cos( a ) * far ); float up = 1.5 + 1.5 * fract( aOwn.x * 0.618 );
        p.y += up * t * ( 1.0 + far * 0.016 ); p.x += 0.5 * t * 0.5 + sin( uTime * 0.7 + aOwn.x ) * 0.5; p.z += cos( uTime * 0.5 + aOwn.x * 2.0 ) * 0.4;
        vA = smoothstep( 0.0, 0.5, t ) * ( 0.85 + 0.15 * sin( uTime * 5.0 + aOwn.x * 3.0 ) ) * ( 1.0 - 0.35 * smoothstep( 40.0, 110.0, far ) ); vTint = mix( vec3( 1.0, 0.50, 0.16 ), vec3( 1.0, 0.64, 0.30 ), fract( aOwn.x * 0.71 ) );
        float s = 0.55 * ( 1.0 + far * 0.008 ); put( p, vec2( s, s * 1.2 ) ); }`,
    /* glsl */`void main() { vec2 q = vUv * 1.5; float half2 = mix( 0.52, 0.72, smoothstep( -0.8, 0.5, q.y ) ), side = half2 - abs( q.x ), top = 0.86 - 0.26 * q.x * q.x * 2.0 - q.y, low = q.y + 0.80;
        float body = smoothstep( 0.0, 0.07, min( side, min( top, low ) ) ); vec3 c = vTint * mix( 1.9, 0.72, smoothstep( -0.75, 0.75, q.y ) ) * ( 0.86 + 0.14 * smoothstep( 0.02, 0.06, abs( abs( q.x ) - 0.24 ) ) ); c += vec3( 1.2, 0.75, 0.3 ) * smoothstep( 0.34, 0.0, length( vec2( q.x, ( q.y + 0.68 ) * 1.6 ) ) );
        float air = 0.16 * pow( max( 1.0 - length( vUv ), 0.0 ), 1.5 ); float a = body * vA; gl_FragColor = vec4( c * a + vTint * air * vA * ( 1.0 - body ), a ); }`, { blending: NormalBlending, premultipliedAlpha: true }, 5)
    // Golden flowers, far out over the bay: one after the other, slow, each only a small piece of the sky.
    this.flowers = add(squares(steady ? 1 : 6 * 64, 15), /* glsl */`uniform vec3 uNear; void main() {
        float shot = floor( aOwn.x / 64.0 ), i = mod( aOwn.x, 64.0 ), start = 1.9 + shot * 0.95 + 0.25 * sin( shot * 5.0 ), t = uAge - start, a = -0.95 + 0.30 * mod( shot * 2.0, 5.0 ) + 0.05 * shot;
        vec3 middle = uNear + vec3( sin( a ) * 165.0, 62.0 + 16.0 * sin( shot * 2.4 ), -cos( a ) * 165.0 );
        float z = 1.0 - 2.0 * ( i + 0.5 ) / 64.0, w = i * 2.39996, r = sqrt( 1.0 - z * z ); vec3 way = vec3( cos( w ) * r, z, sin( w ) * r );
        float open = 1.0 - exp( -max( t, 0.0 ) * 2.6 ); vec3 p = middle + way * ( 20.0 + 5.0 * sin( shot * 3.0 ) ) * open * ( 0.86 + 0.28 * aOwn.y ); p.y -= max( t, 0.0 ) * max( t, 0.0 ) * 2.3;
        vA = step( 0.0, t ) * smoothstep( 0.0, 0.10, t ) * smoothstep( 2.3, 0.9, t + aOwn.z * 0.6 ); vTint = mod( shot, 3.0 ) < 0.5 ? vec3( 1.7, 1.05, 0.40 ) : mod( shot, 3.0 ) < 1.5 ? vec3( 0.62, 1.35, 1.20 ) : vec3( 1.45, 0.75, 1.25 );
        vec4 e = viewMatrix * vec4( p, 1.0 ), b = viewMatrix * vec4( p - way * ( 9.0 * ( 1.0 - open ) + 4.6 ) + vec3( 0.0, max( t, 0.0 ) * 1.1, 0.0 ), 1.0 ); vec2 along = normalize( e.xy - b.xy + 1e-4 );
        e = mix( b, e, position.y * 0.5 + 0.5 ); e.xy += vec2( -along.y, along.x ) * position.x * 0.95; vUv = position.xy; gl_Position = projectionMatrix * e; }`,
    'void main() { float w = max( 1.0 - abs( vUv.x ), 0.0 ), t = clamp( vUv.y * 0.5 + 0.5, 0.0, 1.0 ); gl_FragColor = vec4( vTint * 1.5 * vA * w * ( t * t * 0.8 + smoothstep( 0.82, 1.0, t ) * 1.2 ), 1.0 ); }', {}, 4)
    // Fireflies for a lantern that went out.
    this.flies = add(squares(22, 31), /* glsl */`uniform vec3 uFrom; void main() {
        float start = 0.5 + aOwn.x * 0.11, t = clamp( ( uAge - start ) / 2.0, 0.0, 1.0 ), e = t * t * ( 3.0 - 2.0 * t ), a = aOwn.y * 6.2832 + e * 4.5 + uTime * 0.6, r = mix( 3.4 + 2.5 * aOwn.z, 0.20 + 0.34 * aOwn.w, e );
        vec3 p = uFrom + vec3( cos( a ) * r, mix( 0.5 + 2.4 * aOwn.w, -0.05 + 0.3 * sin( uTime * 1.7 + aOwn.x ), e ), sin( a ) * r * 0.8 );
        vA = smoothstep( start, start + 0.5, uAge ) * ( 0.55 + 0.45 * sin( uTime * 3.2 + aOwn.x * 2.4 ) ); vTint = vec3( 1.25, 1.10, 0.36 ); put( p, vec2( 0.11 ) ); }`,
    'void main() { float d = length( vUv ); gl_FragColor = vec4( vTint * vA * ( 0.5 * pow( max( 1.0 - d, 0.0 ), 2.0 ) + smoothstep( 0.30, 0.12, d ) ), 1.0 ); }')
  }
  // `age`: seconds since this runner's run ended, or null. `near`: the middle of the plaza. `bay`: seconds since the lantern was brought by anybody, or null.
  show(index, age, delivered, lamp, near, bay) {
    const on = age !== null, won = on && delivered, held = this.held ??= [null, null]
    this.age.value = on ? age : 0
    this.near.value.copy(near)
    if (!on) held[index] = null; else { if (!won || !held[index]) held[index] = lamp.clone(); this.from.copy(held[index]) }
    this.flame.visible = won && age < 1.5; this.halo.visible = won && age > LANDS
    this.beam.visible = won && age > LANDS; this.paper.visible = won && age > 1.1; this.flowers.visible = won && !this.steady && age > 1.6 && age < 10.5
    this.flies.visible = on && !delivered
    const u = this.beam.material.uniforms; u.uOn.value = smooth(LANDS, LANDS + 0.7, age ?? 0); u.uTurn.value = 0.9 + Math.max(0, (age ?? 0) - LANDS) * (this.steady ? 0.18 : 0.42)
    // How far the light has run over the bay by now: slowly down the tower, and then faster and faster.
    const t = Math.max(0, (bay ?? 0) - LANDS); light.uKindle.value.y = t > 0 ? 7 + 22 * t + 17 * t * t : 0
    return on && !delivered ? 0.42 * clamp((age - 1.6) / 1.6) : 0 // So much light the fireflies give.
  }
  close() { for (const one of this.group.children) { one.geometry.dispose(); one.material.dispose() } }
}
