// The sea: long calm swells, the picture of everything above it lying broken on top, foam that hugs posts and shores, and the path of the sun.
import { DataTexture, FloatType, HalfFloatType, LinearFilter, Matrix4, Mesh, PerspectiveCamera, Plane, PlaneGeometry, RedFormat, RGBAFormat, ShaderMaterial, Vector3, Vector4, WebGLRenderTarget } from './three.js'
import { SKY, light, hex } from './light.js'

export const LEVEL = -2.55
const AREA = { x: -72, z: -330, wide: 160, long: 372, cell: 0.25 }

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
        uDeep: { value: hex('#1c5f7d') }, uNight: { value: hex('#2c3f78') }, uShallow: { value: hex('#35c2b4') }, uFoam: { value: hex('#fff1dc') } },
      vertexShader: 'uniform mat4 uMirrorMatrix; varying vec3 vSpot; varying vec4 vMirror; void main(){ vec4 w = modelMatrix * vec4( position, 1.0 ); vSpot = w.xyz; vMirror = uMirrorMatrix * w; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */`
        varying vec3 vSpot; varying vec4 vMirror; uniform sampler2D uMirror, uShore; uniform vec4 uArea, uAir; uniform float uTime; uniform vec3 uDeep, uNight, uShallow, uFoam, uSunColor;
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
          vec3 n = normalize( vec3( -slope.x, 1.0, -slope.y ) );
          float facing = max( dot( n, -look ), 0.0 );
          float mirror = clamp( 0.10 + 0.95 * pow( 1.0 - facing, 3.6 ), 0.0, 0.86 );
          vec2 uv = vMirror.xy / vMirror.w + vec2( n.x * 0.34, n.z * 0.20 ) * ( 0.10 + 0.25 * calm );
          vec3 above = texture2D( uMirror, clamp( uv, 0.002, 0.998 ) ).rgb;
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
          c = mix( c, mix( above, skyAt( normalize( vec3( look.x, 0.10, look.z ) ) ), 0.7 ) * 1.18, strokes * 0.42 );
          // The path of the sun.
          vec3 back = reflect( look, normalize( vec3( -slope.x * 1.5, 1.0, -slope.y * 2.6 ) ) );
          float on = max( dot( normalize( back ), uSunSpot ), 0.0 );
          float path = smoothstep( 0.955, 0.995, on );
          float broken = smoothstep( 0.36, 0.60, noise( vec2( p.x * 0.30, p.y * 1.5 ) * ( 0.30 + 0.70 * calm ) + vec2( t * 0.3, -t * 0.55 ) ) + 0.18 * path );
          c += vec3( 2.1, 1.12, 0.46 ) * path * broken * 0.95 + vec3( 1.0, 0.45, 0.18 ) * smoothstep( 0.80, 1.0, on ) * 0.16;
          // Foam: one firm ribbon at the edge and two thinner ones that wander out and dissolve.
          float w = noise( p * 1.3 + t * 0.25 ) - 0.5, edge = shore + w * 0.55;
          float foam = smoothstep( 0.62, 0.40, edge );
          for ( int k = 0; k < 2; k ++ ) {
            float out1 = fract( t * 0.13 + float( k ) * 0.5 ), ring = 0.5 + out1 * 2.4;
            foam = max( foam, smoothstep( 0.17, 0.08, abs( edge - ring ) ) * ( 1.0 - out1 ) * smoothstep( 0.30, 0.55, noise( p * 0.9 + float( k ) * 7.0 ) ) );
          }
          vec3 foamy = uFoam * mix( vec3( 0.62, 0.50, 0.72 ), vec3( 1.05, 0.86, 0.68 ), smoothstep( -0.4, 0.9, side ) );
          c = mix( c, foamy, foam * 0.90 );
          float thick = uAir.y * ( 1.0 - exp( -max( far - uAir.z, 0.0 ) * uAir.x * 0.62 ) );
          c = mix( c, skyAt( normalize( vec3( look.x, 0.012, look.z ) ) ), thick * 0.82 );
          gl_FragColor = vec4( c, 1.0 );
        }` })
    this.mesh = new Mesh(new PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), this.material)
    this.mesh.position.y = LEVEL; this.mesh.frustumCulled = false
  }

  // Draws what the water shows: everything on layer 1, seen from under the surface.
  reflect(renderer, scene, camera) {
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
