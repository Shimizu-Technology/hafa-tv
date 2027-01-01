// The sea: long calm swells, the picture of everything above it lying broken on top, foam that hugs posts and shores, and the path of the sun.
import { BufferAttribute, BufferGeometry, DataTexture, FloatType, HalfFloatType, LinearFilter, Matrix4, Mesh, PerspectiveCamera, Plane, RedFormat, RGBAFormat, ShaderMaterial, Vector3, Vector4, WebGLRenderTarget } from './three.js'
import { SKY, light } from './light.js'
import { LEVEL, PLACES, levelAt } from './mood.js'

export { LEVEL, levelAt }
const AREA = { x: -60, get z() { return -PLACES.goal - 53 }, wide: 120, get long() { return PLACES.goal + 93 }, cell: 0.4 }
// The swell of the storm, the same for the water and for what swims on it. It runs in from the right, towards the wall.
export const swell = (x, z, t) => light.uWater.value.x * (0.62 * Math.sin(x * 0.20 + z * 0.10 + t * 1.15) + 0.34 * Math.sin(x * 0.33 - z * 0.17 + t * 1.6 + 1) + 0.20 * Math.sin(x * 0.12 + z * 0.46 + t * 2.1))

// Rings around the eye that get wider with the distance: fine water near by, a clean horizon far away.
function rings(around = 120, out = 64) {
  const g = new BufferGeometry(), p = [], index = []
  for (let j = 0; j <= out; j++) { const r = j ? 1.2 * 1.145 ** j : 0; for (let i = 0; i < around; i++) { const a = i / around * Math.PI * 2; p.push(Math.sin(a) * r, 0, -Math.cos(a) * r) } }
  for (let j = 0; j < out; j++) for (let i = 0; i < around; i++) { const a = j * around + i, b = j * around + (i + 1) % around; index.push(a, b, a + around, b, b + around, a + around) }
  g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); g.setIndex(index)
  return g
}


export class Sea {
  // shores: functions (x, z) -> metres to the nearest rock or sand. posts: [[x, z, radius], ...]
  constructor({ shores, posts, width, height }) {
    const nx = Math.round(AREA.wide / AREA.cell), nz = Math.round(AREA.long / AREA.cell), far = new Float32Array(nx * nz).fill(14)
    for (const { x, z, reach, distance } of shores) {
      const r = reach + 14
      for (let j = Math.max(0, Math.floor((z - r - AREA.z) / AREA.cell)); j < Math.min(nz, (z + r - AREA.z) / AREA.cell); j++) for (let i = Math.max(0, Math.floor((x - r - AREA.x) / AREA.cell)); i < Math.min(nx, (x + r - AREA.x) / AREA.cell); i++) {
        const d = distance(AREA.x + (i + 0.5) * AREA.cell, AREA.z + (j + 0.5) * AREA.cell)
        if (d < far[j * nx + i]) far[j * nx + i] = d
      }
    }
    for (const [x, z, radius] of posts) {
      const ci = (x - AREA.x) / AREA.cell, cj = (z - AREA.z) / AREA.cell, r = 2.2 / AREA.cell
      for (let j = Math.max(0, Math.floor(cj - r)); j < Math.min(nz, cj + r); j++) for (let i = Math.max(0, Math.floor(ci - r)); i < Math.min(nx, ci + r); i++) {
        const d = Math.hypot(i + 0.5 - ci, j + 0.5 - cj) * AREA.cell - radius + 0.9 // Foam at a post is the thin end of foam at a shore.
        if (d < far[j * nx + i]) far[j * nx + i] = d
      }
    }
    this.shore = new DataTexture(far, nx, nz, RedFormat, FloatType)
    this.shore.minFilter = this.shore.magFilter = LinearFilter; this.shore.needsUpdate = true
    this.mirror = new WebGLRenderTarget(Math.round(width / 2), Math.round(height / 2), { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, samples: 0 })
    this.eye = new PerspectiveCamera(); this.eye.layers.set(1)
    this.matrix = new Matrix4()
    this.material = new ShaderMaterial({
      uniforms: { ...light, uMirror: { value: this.mirror.texture }, uShore: { value: this.shore }, uMirrorMatrix: { value: this.matrix }, uArea: { value: new Vector4(AREA.x, AREA.z, AREA.wide, AREA.long) },
        uMirrorOn: { value: 1 } },
      vertexShader: /* glsl */`uniform mat4 uMirrorMatrix; uniform float uTime; uniform vec4 uWater; varying vec3 vSpot, vLean; varying vec4 vMirror;
        void main() {
          vec4 w = modelMatrix * vec4( position, 1.0 ); vMirror = uMirrorMatrix * w; vLean = vec3( 0.0 );
          if ( uWater.x > 0.0 ) {
            float a = w.x * 0.20 + w.z * 0.10 + uTime * 1.15, b = w.x * 0.33 - w.z * 0.17 + uTime * 1.6 + 1.0, c = w.x * 0.12 + w.z * 0.46 + uTime * 2.1;
            float near = smoothstep( 420.0, 60.0, length( position ) ) * uWater.x;
            vLean = vec3( 0.62 * cos( a ) * vec2( 0.20, 0.10 ) + 0.34 * cos( b ) * vec2( 0.33, -0.17 ) + 0.20 * cos( c ) * vec2( 0.12, 0.46 ), 0.0 ) * near;
            vLean.z = ( 0.62 * sin( a ) + 0.34 * sin( b ) + 0.20 * sin( c ) ) * near; w.y += vLean.z;
          }
          vSpot = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vSpot, vLean; varying vec4 vMirror; uniform sampler2D uMirror, uShore; uniform vec4 uArea, uAir, uWater, uBolt; uniform float uTime, uMirrorOn; uniform vec3 uDeep, uNight, uShallow, uFoam, uSunColor;
        ${SKY}
        float hash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
        float noise( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f ); return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y ); }
        void main() {
          vec2 p = vSpot.xz; vec3 ray = vSpot - cameraPosition; float far = length( ray ); vec3 look = ray / far;
          float t = uTime, calm = 1.0 / ( 1.0 + far * 0.018 );
          vec2 bend = vec2( noise( p * 0.13 + t * 0.10 ), noise( p * 0.13 + 19.0 - t * 0.08 ) ) - 0.5;
          vec2 q = p + bend * 5.0;
          vec2 slope = vec2( 0.0 );
          slope += vec2( 0.25, 0.97 ) * cos( dot( q, vec2( 0.25, 0.97 ) ) * 0.62 + t * 1.00 ) * 0.060;
          slope += vec2( -0.52, 0.85 ) * cos( dot( q, vec2( -0.52, 0.85 ) ) * 1.15 + t * 1.45 ) * 0.055;
          slope += vec2( 0.80, 0.60 ) * cos( dot( q, vec2( 0.80, 0.60 ) ) * 2.10 + t * 1.95 ) * 0.045;
          slope += bend * 0.22;
          slope *= 0.35 + 0.65 * calm;
          slope += vLean.xy * 1.25;
          vec3 n = normalize( vec3( -slope.x, 1.0, -slope.y ) );
          float facing = max( dot( n, -look ), 0.0 );
          float mirror = clamp( 0.10 + 0.95 * pow( 1.0 - facing, 3.6 ), 0.0, 0.86 );
          vec2 uv = vMirror.xy / vMirror.w + vec2( n.x * 0.34, n.z * 0.20 ) * ( 0.10 + 0.25 * calm );
          vec3 above = uMirrorOn > 0.02 ? texture2D( uMirror, clamp( uv, 0.002, 0.998 ) ).rgb : vec3( 0.0 );
          if ( uMirrorOn < 0.98 ) { vec3 up = reflect( look, n ); above = mix( skyAt( normalize( vec3( up.x, max( up.y, 0.03 ), up.z ) ) ), above, uMirrorOn ); }
          vec2 at = ( p - uArea.xy ) / uArea.zw;
          float shore = all( greaterThan( at, vec2( 0.0 ) ) ) && all( lessThan( at, vec2( 1.0 ) ) ) ? texture2D( uShore, at ).r : 14.0;
          float side = dot( normalize( ray.xz ), normalize( uSunSpot.xz ) );
          vec3 body = mix( uNight, uDeep, smoothstep( -0.3, 0.75, side ) );
          body = mix( body, uShallow, exp( -max( shore, 0.0 ) * 0.34 ) * 0.78 );
          body *= 0.62 + 0.55 * smoothstep( -0.10, 0.12, slope.x + slope.y );
          vec3 c = mix( body, above, mirror );
          // Brush strokes of light lying flat on the water, longer the further away they are.
          vec2 s = vec2( p.x * 0.16, p.y * 0.95 ) * ( 0.35 + 0.65 * calm ) + bend * 0.7;
          float strokes = smoothstep( 0.74, 0.79, noise( s + vec2( t * 0.10, t * 0.16 ) ) ) * smoothstep( 120.0, 20.0, far );
          c = mix( c, mix( above, skyAt( normalize( vec3( look.x, 0.10, look.z ) ) ), 0.7 ) * 1.18, strokes * uWater.y );
          // The path of the sun.
          vec3 back = reflect( look, normalize( vec3( -slope.x * 1.5, 1.0, -slope.y * 2.6 ) ) );
          float on = max( dot( normalize( back ), uSunSpot ), 0.0 );
          float path = smoothstep( 0.955, 0.995, on );
          float broken = smoothstep( 0.36, 0.60, noise( vec2( p.x * 0.30, p.y * 1.5 ) * ( 0.30 + 0.70 * calm ) + vec2( t * 0.3, -t * 0.55 ) ) + 0.18 * path );
          c += ( uHorizonSun * vec3( 1.9, 1.35, 1.0 ) * path * broken * 0.62 + uHorizonSun * vec3( 1.0, 0.6, 0.3 ) * smoothstep( 0.80, 1.0, on ) * 0.10 ) * uWater.z;
          // Foam: one firm ribbon at the edge and two thinner ones that wander out and dissolve.
          float w = noise( p * 1.3 + t * 0.25 ) - 0.5, edge = shore + w * 0.55;
          float foam = smoothstep( 0.62, 0.40, edge );
          for ( int k = 0; k < 2; k ++ ) {
            float out1 = fract( t * 0.13 + float( k ) * 0.5 ), ring = 0.5 + out1 * 2.4;
            foam = max( foam, smoothstep( 0.17, 0.08, abs( edge - ring ) ) * ( 1.0 - out1 ) * smoothstep( 0.30, 0.55, noise( p * 0.9 + float( k ) * 7.0 ) ) );
          }
          if ( uWater.x > 0.0 ) { // White horses: torn foam on the crests, long streaks behind them, and light that shines through the thin tops.
            c += uShallow * smoothstep( 0.35, 1.05, vLean.z ) * 0.30;
            float torn = noise( p * vec2( 0.55, 0.9 ) + bend * 2.0 + t * 0.35 ), fine = noise( p * 2.1 - t * 0.2 );
            float n1 = vLean.z + torn * 0.55 + fine * 0.30, w1 = fwidth( n1 ) + 0.006; foam = max( foam, smoothstep( 0.98 - w1, 0.98 + w1, n1 ) * uWater.x );
            float n2 = noise( vec2( p.x * 0.30 + p.y * 0.1, p.y * 1.2 ) + bend * 2.5 + vec2( t * 0.3, 0.0 ) ) + 0.12 * fine, w2 = fwidth( n2 ) + 0.006; foam = max( foam, smoothstep( 0.80 - w2, 0.80 + w2, n2 ) * 0.50 * uWater.x * smoothstep( 90.0, 40.0, far ) );
          }
          vec3 foamy = uFoam * mix( mix( vec3( 0.62, 0.50, 0.72 ), vec3( 0.42, 0.50, 0.58 ), uWater.x ), mix( vec3( 0.92, 0.76, 0.62 ), vec3( 0.66, 0.64, 0.62 ), uWater.x ), smoothstep( -0.4, 0.9, side ) ) + uFoam * uBolt.w * 0.35;
          c += vec3( 0.12, 0.15, 0.22 ) * uBolt.w;
          c = mix( c, foamy, foam * 0.90 );
          float thick = uAir.y * ( 1.0 - exp( -max( far - uAir.z, 0.0 ) * uAir.x * 0.62 ) );
          c = mix( c, skyAt( normalize( vec3( look.x, 0.012, look.z ) ) ), thick * 0.82 );
          gl_FragColor = vec4( c, 1.0 );
        }` })
    this.mesh = new Mesh(rings(), this.material)
    this.mesh.position.y = this.level = LEVEL; this.mesh.frustumCulled = false
  }

  // Draws what the water shows: everything on layer 1, seen from under the surface.
  // The water goes with the eye; only its picture stays where it is.
  place(camera, here, mirror) { this.level = levelAt(here + 12); this.mesh.position.set(camera.position.x, this.level, camera.position.z); this.mesh.updateMatrixWorld(); this.material.uniforms.uMirrorOn.value = mirror }
  reflect(renderer, scene, camera) {
    const LEVEL = this.level
    const eye = this.eye, normal = new Vector3(0, 1, 0)
    eye.position.copy(camera.position); eye.position.y = 2 * LEVEL - camera.position.y
    const way = camera.getWorldDirection(new Vector3()), target = camera.position.clone().add(way)
    target.y = 2 * LEVEL - target.y
    eye.up.set(0, 1, 0).applyQuaternion(camera.quaternion).reflect(normal)
    eye.lookAt(target)
    eye.near = camera.near; eye.far = camera.far
    eye.updateMatrixWorld(); eye.projectionMatrix.copy(camera.projectionMatrix)
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(eye.projectionMatrix).multiply(eye.matrixWorldInverse)
    // Cut away what is under water (Lengyel's oblique near plane).
    const plane = new Plane().setFromNormalAndCoplanarPoint(normal, new Vector3(0, LEVEL - 0.02, 0)).applyMatrix4(eye.matrixWorldInverse)
    const clip = new Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant), m = eye.projectionMatrix.elements
    const q = new Vector4((Math.sign(clip.x) + m[8]) / m[0], (Math.sign(clip.y) + m[9]) / m[5], -1, (1 + m[10]) / m[14])
    clip.multiplyScalar(2 / clip.dot(q))
    m[2] = clip.x; m[6] = clip.y; m[10] = clip.z + 1; m[14] = clip.w
    eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse)
    this.mesh.visible = false
    renderer.setRenderTarget(this.mirror); renderer.clear(); renderer.render(scene, eye)
    this.mesh.visible = true
  }
  close() { this.shore.dispose(); this.mirror.dispose(); this.material.dispose(); this.mesh.geometry.dispose() }
}
