// Whoever plays, as the camera sees them right now: a picture that lies just behind the hole, or cut out along the person while there's no wall before them.
// The picture and the joints come from the same moment of the camera, so the cut and the stars sit on the person however fast they move.
import { Color, Group, Mesh, NormalBlending, PlaneGeometry, ShaderMaterial, Texture, Vector2, Vector4 } from '../../../painting/three.js'
import { FAR, STICKS, TALL, between, personOf } from './body.js'
import { clamp, mix, smooth } from '../../../painting/mold.js'

const WIDE = 3.4, HIGH = 2.9, LOW = -0.25

// The camera's newest picture on the graphics chip. Nothing of it is kept anywhere else.
export class Film {
  constructor(renderer) {
    this.renderer = renderer; this.texture = new Texture(); this.last = null
    const gl = this.gl = renderer.getContext(), own = this.own = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, own)
    for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value)
    this.blank()
    const ours = renderer.properties.get(this.texture); ours.__webglTexture = own; ours.__webglInit = true
  }
  blank() { const { gl } = this; this.last = null; gl.bindTexture(gl.TEXTURE_2D, this.own); gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([20, 12, 30, 255])); gl.generateMipmap(gl.TEXTURE_2D); this.renderer.resetState?.() }
  show(camera) {
    if (!camera) { if (this.last !== null) this.blank(); return }
    if (camera.at === this.last) return
    this.last = camera.at
    const { gl } = this
    gl.bindTexture(gl.TEXTURE_2D, this.own)
    for (const [key, value] of [[gl.UNPACK_FLIP_Y_WEBGL, false], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false], [gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL]]) gl.pixelStorei(key, value)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, camera.frame)
    gl.generateMipmap(gl.TEXTURE_2D)
    this.renderer.resetState()
  }
  close() { this.gl.deleteTexture(this.own) }
}

// Where a player's picture lies on the wall: so large that shoulders and feet are where the wall has them, and slow enough to change that nobody notices.
class Fit {
  constructor() { this.reset() }
  reset() { this.size = null; this.at = null; this.arms = 1; this.feet = true; this.lastAt = null }
  // joints: [x, y] in heights of the picture, y down, or null.
  look(p, moment) {
    const [, ls, rs, le, re, lh, rh, lhip, rhip, , , lf, rf] = p
    if (!ls || !rs || !lhip || !rhip) return
    const dt = this.lastAt === null ? 9 : clamp((moment - this.lastAt) / 1000, 0, 1)
    this.lastAt = moment
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), top = mid(ls, rs), hip = mid(lhip, rhip), trunk = far(top, hip), feet = lf && rf ? mid(lf, rf) : null
    const legs = feet ? feet[1] - hip[1] : 0, stands = legs > trunk * 1.15
    this.feet = stands
    const size = stands ? (TALL.shoulder - TALL.foot) / (trunk + legs * 1.01) : 0.50 / trunk
    const k = time => 1 - Math.exp(-dt / time)
    this.size = this.size === null ? size : mix(this.size, size, k(1.2))
    const at = [hip[0], stands ? Math.max(lf[1], rf[1]) : hip[1] + (TALL.hip - TALL.foot) / this.size]
    this.at = this.at === null ? at : [mix(this.at[0], at[0], k(0.55)), mix(this.at[1], at[1], k(1.1))]
    for (const [s, e, h] of [[ls, le, lh], [rs, re, rh]]) if (e && h) { const long = (far(s, e) + far(e, h)) * this.size / TALL.arm; if (long < 1.35) this.arms = Math.max(mix(this.arms, long, k(20)), long > this.arms ? mix(this.arms, long, k(0.5)) : 0) }
    this.arms = clamp(this.arms, 0.84, 1.18)
  }
  on([x, y]) { return [(x - this.at[0]) * this.size, (this.at[1] - y) * this.size + TALL.foot - 0.02] }
}

const SHADER = /* glsl */`
  varying vec2 vSpot; uniform sampler2D uFilm; uniform vec4 uFit, uHole[ ${STICKS} ], uBody[ ${STICKS} ], uCut[ ${STICKS} ]; uniform vec2 uHoleR[ ${STICKS} ], uBodyR[ ${STICKS} ], uCutR[ ${STICKS} ]; uniform float uOpen, uHalf, uHere, uAspect, uGlow, uFree; uniform vec3 uTone;
  ${FAR}
  void main() {
    float person = farFrom( vSpot, uBody, uBodyR );
    vec2 pic = vec2( ( vSpot.x / uFit.z + uFit.x ) / uAspect, uFit.y - vSpot.y / uFit.z ), uv = vec2( 1.0 - pic.x, pic.y );
    float in2 = smoothstep( 0.0, 0.02, min( min( pic.x, 1.0 - pic.x ), min( pic.y, 1.0 - pic.y ) ) );
    vec3 sharp = texture2D( uFilm, uv ).rgb, soft = textureLod( uFilm, uv, 5.0 ).rgb * 0.6 + textureLod( uFilm, uv, 6.5 ).rgb * 0.4;
    // The person stands in the light of the festival; the room behind them goes dim and soft.
    float l = dot( sharp, vec3( 0.25, 0.62, 0.13 ) );
    vec3 lively = max( mix( vec3( l ), sharp, 1.06 ), 0.0 ) * vec3( 1.24, 1.22, 1.24 ); lively = mix( lively, lively * lively * ( 3.0 - 2.0 * min( lively, 1.0 ) ), 0.55 );
    float top = max( lively.r, max( lively.g, lively.b ) ); lively *= mix( 1.0, ( 0.58 + 0.24 * ( 1.0 - exp( -( top - 0.58 ) / 0.3 ) ) ) / max( top, 0.01 ), step( 0.58, top ) ); // Nothing of the room may shine.
    vec3 room = soft * vec3( 0.22, 0.15, 0.28 ) + vec3( 0.018, 0.008, 0.028 );
    float near = smoothstep( 0.030, -0.018, person );
    lively *= mix( 1.0, 0.50, smoothstep( 0.45, 0.85, l ) * smoothstep( -0.085, -0.015, person ) ); // A window or a lamp beside them doesn't outshine them.
    vec3 c = mix( vec3( 0.045, 0.022, 0.065 ), mix( room, lively, near ), in2 * uHere );
    float a = 1.0;
    if ( uOpen > 0.001 ) { // No wall before them, or on the way: cut out with scissors, with an edge of light paper.
      float d = farFrom( vSpot, uCut, uCutR ) - 0.012 * uOpen, w = fwidth( d ) + 0.001;
      float paper = smoothstep( -0.034 - w, -0.034 + w, d );
      c = mix( c, uTone * ( 0.86 + 0.14 * smoothstep( -0.3, 1.9, vSpot.y ) ), paper * uOpen );
      a = smoothstep( w, -w, d );
      float dark = smoothstep( 0.13, 0.0, d ) * 0.42 * uOpen;
      c = mix( vec3( 0.03, 0.01, 0.05 ), c, a ); a = max( a, dark );
      if ( a < 0.004 ) discard;
    } else { // Behind the hole: its thick edge throws a soft shadow, and the lit rope a little gold.
      if ( abs( vSpot.x ) > uHalf || vSpot.y > 2.66 ) discard;
      float h = farFrom( vSpot + vec2( 0.05, 0.085 ), uHole, uHoleR ), e = farFrom( vSpot, uHole, uHoleR );
      c *= mix( 0.50, 1.0, smoothstep( 0.03, -0.14, h ) ) * mix( 0.72, 1.0, smoothstep( 0.0, -0.06, e ) );
      c += uTone * uGlow * exp( e * 14.0 ) * 0.10;
    }
    gl_FragColor = vec4( c, a );
  }`

export class Person {
  constructor(film) {
    const at = value => ({ value }), four = () => at(Array.from({ length: STICKS }, () => new Vector4())), two = () => at(Array.from({ length: STICKS }, () => new Vector2()))
    this.fit = new Fit(); this.group = new Group(); this.body = null; this.joints = null; this.seenAt = null
    const own = this.own = { uFilm: at(film.texture), uFit: at(new Vector4(0.5, 0.5, 1, 0)), uHole: four(), uBody: four(), uCut: four(), uHoleR: two(), uBodyR: two(), uCutR: two(), uOpen: at(1), uHalf: at(1), uHere: at(0), uAspect: at(1.333), uGlow: at(0), uFree: at(0), uTone: at(new Color(1, 0.93, 0.78)) }
    const plane = new PlaneGeometry(WIDE, HIGH - LOW); plane.translate(0, (HIGH + LOW) / 2, 0)
    this.material = new ShaderMaterial({ transparent: true, blending: NormalBlending, depthWrite: false, uniforms: own, vertexShader: 'varying vec2 vSpot; void main() { vSpot = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }', fragmentShader: SHADER })
    this.mesh = new Mesh(plane, this.material); this.mesh.frustumCulled = false; this.group.add(this.mesh); this.group.visible = false
  }
  // What the camera saw of this player, in its newest picture.
  see(camera, i) {
    const people = camera?.people?.[i]
    if (!camera || camera.at === this.seenAt) { if (!camera) this.joints = null; return }
    this.seenAt = camera.at
    if (!people) { this.joints = null; return }
    const aspect = camera.wide / 100, p = Array.from({ length: 13 }, (_, k) => people[k * 2] < 0 ? null : [people[k * 2] / 100 * aspect, people[k * 2 + 1] / 100])
    this.own.uAspect.value = aspect
    this.fit.look(p, camera.at)
    if (this.fit.size === null) return
    this.joints = p.map(one => one && this.fit.on(one))
    const seen = personOf(this.joints)
    if (seen) this.body = seen
    else this.joints = null // Without shoulders it's nobody, and the last shape stays only as long as for somebody who's out of the picture.
  }
  get isHere() { return this.joints !== null && this.body !== null }
  put(key, { a, r }) { const A = this.own[key].value, R = this.own[key + 'R'].value; for (let i = 0; i < STICKS; i++) { A[i].set(a[i * 4], a[i * 4 + 1], a[i * 4 + 2], a[i * 4 + 3]); R[i].set(r[i * 2], r[i * 2 + 1]) } }
  // open: 1 cut out, 0 behind the hole. In between one shape turns into the other.
  show({ hole, half = 1, open, here = 1, glow = 0, tone }) {
    const { own, fit } = this, inWall = open <= 0.001
    this.group.visible = Boolean(this.body && (here > 0.004 || inWall))
    if (!this.body) { this.group.visible = inWall && Boolean(hole); if (!hole) return }
    if (hole) this.put('uHole', hole)
    if (this.body) { this.put('uBody', this.body); this.put('uCut', hole ? between(hole, this.body, smooth(0, 1, open)) : this.body) }
    if (fit.at) own.uFit.value.set(fit.at[0], fit.at[1] + (TALL.foot - 0.02) / fit.size, fit.size, 0)
    own.uHalf.value = half; own.uOpen.value = inWall ? 0 : 1; own.uHere.value = this.body ? here : 0; own.uGlow.value = glow
    if (tone) own.uTone.value.setRGB(...tone)
    this.material.depthTest = inWall; this.mesh.renderOrder = inWall ? 0 : 6
  }
  reset() { this.fit.reset(); this.body = this.joints = this.seenAt = null }
  close() { this.mesh.geometry.dispose(); this.material.dispose() }
}
