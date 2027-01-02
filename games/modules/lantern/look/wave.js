// The wave of Storm Wall. It stands up far ahead on the right, runs along the wall towards the runner, curls over the kerb and throws its foam across the boards.
// world.js says how high it is, how far it reaches, which lanes are wet and when the flare drives it back; this file only gives that a body.
import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, ShaderMaterial, Vector4 } from '../../../painting/three.js'
import { SKY, light } from '../../../painting/light.js'
import { clamp, mix, randomFrom } from '../../../painting/mold.js'

const SPOTS = 48, FIRST = -14, GAP = 3.4, PLUMES = 5
// torn(): long shreds that lie along y and are wound about by slower water. crisp(): an edge as sharp as a pixel, near and far.
const NOISE = /* glsl */`
  float hash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
  float noise( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f ); return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y ); }
  float torn( vec2 p ) {
    p.x += 0.55 * ( noise( p * vec2( 0.55, 0.30 ) ) - 0.5 ) * 4.0; p += 0.35 * vec2( noise( p * 1.3 + 9.0 ), noise( p * 1.1 + 31.0 ) );
    return 0.56 * noise( p ) + 0.29 * noise( p * vec2( 2.3, 1.7 ) + 5.0 ) + 0.15 * noise( p * vec2( 5.1, 3.1 ) + 11.0 );
  }
  float crisp( float n, float at ) { float w = fwidth( n ) * 0.9 + 0.004; return smoothstep( at - w, at + w, n ); }`
// The cross-section at s metres ahead: foot below the kerb, a hollow face, the crest, a lip that falls towards the boards, and a long back.
const SHAPE = /* glsl */`
  uniform vec4 uRoad[ ${SPOTS} ], uSurge; // uSurge: how high (0-1), reach, driven back, gold of the flare
  uniform float uTime, uWash;
  vec4 roadAt( float s ) { float k = clamp( ( s - ${FIRST.toFixed(1)} ) / ${GAP}, 0.0, ${(SPOTS - 1.01).toFixed(2)} ); int i = int( k ); return mix( uRoad[ i ], uRoad[ i + 1 ], fract( k ) ); }
  float growAt( float s ) { return smoothstep( 0.0, 1.0, uSurge.x * 2.1 - 1.1 * ( 1.0 - clamp( s / 105.0, 0.0, 1.0 ) ) ); }
  vec2 bez( vec2 a, vec2 b, vec2 c, vec2 d, float t ) { float k = 1.0 - t; return a * k * k * k + b * 3.0 * k * k * t + c * 3.0 * k * t * t + d * t * t * t; }
  vec3 waveAt( float s, float u, out float grown, out float curl ) { // x from the middle of the road, y from the boards, and metres along.
    vec4 road = roadAt( s );
    float d = road.z, g = growAt( s ), back = uSurge.z, run = 0.5 + 0.32 * sin( d * 0.095 - uTime * 1.3 ) + 0.18 * sin( d * 0.24 + uTime * 0.9 );
    float h = g * ( 4.9 + 1.7 * run ) * mix( 1.0, 0.62, clamp( back / 5.4, 0.0, 1.0 ) ), c = g * mix( 0.30, 1.0, smoothstep( 82.0, 20.0, s ) ) * ( 0.78 + 0.22 * run ) * ( 1.0 - 0.55 * clamp( back / 5.4, 0.0, 1.0 ) );
    float low = -3.6, tip = 5.3 + back - ( uSurge.y + 1.7 * uSurge.x ) * c;
    grown = g; curl = c;
    vec2 foot = vec2( 3.5 + back, low ), crest = vec2( 5.1 + back - 0.7 * c, h ), lip = vec2( tip, h * mix( 0.97, 0.56, c * c ) );
    vec2 p = u < 0.6 ? bez( foot, vec2( 7.0 + back, -0.4 ), vec2( 8.0 + back, 0.95 * h ), crest, u / 0.6 )
      : u < 1.0 ? bez( crest, crest + vec2( -1.1 * c - 0.5, 0.10 * h ), vec2( tip - 0.25 * c, h * 1.04 ), lip, ( u - 0.6 ) / 0.4 )
      : bez( lip, vec2( crest.x - 0.3, h * 1.34 ), vec2( 10.0 + back, h * 0.95 ), vec2( 19.0 + back, low ), u - 1.0 );
    p.x += 0.18 * sin( d * 0.7 + uTime * 2.0 + u * 5.0 ) * c * step( u, 1.0 );
    float hang = smoothstep( 0.88, 1.0, u ) * step( u, 1.0 ); // The lip comes down in tongues.
    p.y -= hang * c * ( 0.34 + 0.30 * sin( d * 1.3 - uTime * 1.1 ) + 0.10 * sin( d * 3.1 + uTime * 2.3 ) ); p.x -= hang * c * 0.25 * sin( d * 2.3 + uTime );
    return vec3( road.x + p.x, road.y + p.y, -d );
  }`

const grid = (along, across, far) => {
  const g = new BufferGeometry(), p = [], index = []
  for (let i = 0; i <= along; i++) for (let j = 0; j <= across; j++) p.push(far(i / along), j / across, 0)
  for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) { const a = i * (across + 1) + j, b = a + across + 1; index.push(a, b, a + 1, a + 1, b, b + 1) }
  g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); g.setIndex(index)
  return g
}
const AIR = /* glsl */`uniform vec4 uAir; vec3 airy( vec3 c, vec3 spot, float much ) { vec3 ray = spot - cameraPosition; float far = length( ray ); return mix( c, skyAt( normalize( vec3( ray.x, max( ray.y, far * 0.02 ), ray.z ) ) ), uAir.y * ( 1.0 - exp( -max( far - uAir.z, 0.0 ) * uAir.x ) ) * much ); }`

export class Wave {
  constructor() {
    this.group = new Group(); this.random = randomFrom(9)
    const own = this.uniforms = { ...light, uRoad: { value: Array.from({ length: SPOTS }, () => new Vector4()) }, uSurge: { value: new Vector4() }, uWash: { value: 0 }, uPlume: { value: Array.from({ length: PLUMES }, () => new Vector4(0, -99, 0, 0)) }, uRun: { value: 0 } }
    // --- The body of water.
    this.body = new Mesh(grid(150, 44, t => FIRST + 158 * t ** 1.55), new ShaderMaterial({ side: DoubleSide, uniforms: own,
      vertexShader: /* glsl */`${SHAPE}
        varying vec3 vSpot, vN; varying vec4 vIn;
        void main() {
          float u = position.y * 1.5, s = position.x, g, c, g2, c2;
          vec3 p = waveAt( s, u, g, c ), a = waveAt( s, u + 0.012, g2, c2 ), b = waveAt( s + 1.2, u, g2, c2 );
          vN = normalize( cross( b - p, a - p ) ); vSpot = p; vIn = vec4( u, -p.z, g, c );
          gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vSpot, vN; varying vec4 vIn; uniform float uTime; uniform vec3 uDeep, uNight, uShallow, uFoam, uSunColor, uSunDir; uniform vec4 uSurge, uBolt;
        ${SKY} ${NOISE} ${AIR}
        void main() {
          if ( vIn.z < 0.02 ) discard;
          float u = vIn.x, d = vIn.y, t = uTime; vec3 look = normalize( vSpot - cameraPosition ), n = normalize( vN );
          if ( dot( n, look ) > 0.0 ) n = -n;
          // Water is drawn up the face in long ropes that bend forward at the top.
          float sweep = d * 0.85 + 1.5 * noise( vec2( d * 0.35, u * 2.0 - t * 0.5 ) ) + u * u * 1.6;
          float rope = noise( vec2( sweep * 1.5, u * 2.4 - t * 1.25 ) ), thin = noise( vec2( sweep * 3.6, u * 3.4 - t * 1.7 ) );
          n = normalize( n + vec3( 0.0, 0.0, 1.0 ) * ( rope - 0.5 ) * 0.9 + vec3( 0.0, 1.0, 0.0 ) * ( thin - 0.5 ) * 0.25 );
          float over = step( 1.0, u ), up = clamp( u, 0.0, 1.0 );
          vec3 c = mix( uNight * 0.55, uDeep * 0.9, smoothstep( 0.06, 0.36, up ) );
          c = mix( c, uShallow, smoothstep( 0.22, 0.62, up + ( rope - 0.5 ) * 0.34 ) * 0.80 );
          float hollow = smoothstep( 0.50, 0.80, up ) * ( 1.0 - over ) * vIn.w; c *= 1.0 - 0.62 * hollow; // Under the roof of the lip it is dark.
          float lit = 0.50 + 0.62 * max( dot( n, uSunDir ), 0.0 ) + 0.16 * ( rope - 0.5 );
          c *= lit;
          // The evening behind it shines through where the water is thin: jade, then nearly gold at the very top.
          float behind = smoothstep( 0.15, 0.95, dot( normalize( look.xz ), normalize( uSunSpot.xz ) ) );
          float glass = smoothstep( 0.20, 0.50, up ) * smoothstep( 0.86, 0.60, up ) * ( 0.45 + 1.1 * rope );
          c += ( vec3( 0.10, 0.62, 0.50 ) * ( 0.28 + 0.72 * behind ) + uHorizonSun * 0.95 * behind * behind * smoothstep( 0.40, 0.62, up ) ) * glass * 0.70 * ( 1.0 - over );
          float edge = pow( 1.0 - max( dot( n, -look ), 0.0 ), 3.0 );
          c = mix( c, skyAt( normalize( reflect( look, n ) * vec3( 1.0, 0.0, 1.0 ) + vec3( 0.0, 0.25, 0.0 ) ) ), edge * 0.45 );
          // Foam: lace that is carried up, a boiling foot, and the torn white lip. None of it has a shape of its own: it's drawn out the way the water runs, and frays where it ends.
          float lace = crisp( thin * 0.42 + rope * 0.62 + 0.12 * up - 0.10 * noise( vec2( d * 0.3, t * 0.2 ) ), 0.67 ) * smoothstep( 0.10, 0.30, up );
          float metres = u < 0.36 ? u * 15.0 : 3.24 + u * 6.0, wander = noise( vec2( d * 0.42 + t * 0.35, t * 0.5 ) ) - 0.5;
          float shred = torn( vec2( d * 1.35 + metres * 0.42, metres * 0.62 - t * 1.5 ) ), fray = torn( vec2( d * 3.1 + metres * 0.9, metres * 1.05 - t * 2.3 ) + 40.0 );
          float curled = smoothstep( 0.35, 0.75, vIn.w ), edgeAt = up + wander * 0.14 + ( shred - 0.5 ) * 0.34 + ( fray - 0.5 ) * 0.14;
          float lip = crisp( edgeAt + 0.05, 1.0 ) * curled * ( 1.0 - over );
          c *= 1.0 - 0.45 * smoothstep( 0.86, 1.0, edgeAt ) * curled * ( 1.0 - over ); // The shade of the foam on the water under it.
          float boil = up + wander * 0.10 - ( shred - 0.46 ) * 0.62 - ( fray - 0.5 ) * 0.24, foot = 1.0 - crisp( boil, 0.15 );
          c *= 1.0 - 0.35 * smoothstep( 0.27, 0.15, boil ) * ( 1.0 - over );
          float crown = over * ( 1.0 - crisp( u + ( noise( vec2( d * 0.9, u * 3.0 ) ) - 0.5 ) * 0.2 - ( shred - 0.5 ) * 0.5, 1.16 ) );
          float solid = max( lip, max( foot, crown ) ), foam = max( lace * 0.55, solid );
          // Painted in three tones, as long strokes: shaded folds, the body of it, and light where it stands up.
          float fold = shred * 0.62 + fray * 0.38, deepFold = smoothstep( 0.40, 0.50, fold ), high = smoothstep( 0.565, 0.60, fold );
          float tone = mix( 0.55, 0.30 + 0.36 * deepFold + 0.34 * high, solid ) + 0.16 * n.y + behind * 0.12 - 0.35 * hollow * ( 1.0 - lip ) - 0.34 * foot * smoothstep( 0.16, -0.10, up );
          vec3 white = uFoam * mix( vec3( 0.26, 0.45, 0.53 ), vec3( 1.02, 1.00, 0.95 ), clamp( tone, 0.0, 1.0 ) );
          c = mix( c, white, foam );
          c += vec3( 0.50, 0.58, 0.80 ) * uBolt.w * ( 0.12 + 0.50 * foam + 0.35 * glass );
          float gold = uSurge.w * smoothstep( 70.0, 4.0, length( vSpot - cameraPosition ) ); float lum = dot( c, vec3( 0.25, 0.60, 0.15 ) ); c = mix( c, mix( vec3( 0.30, 0.060, 0.030 ), vec3( 1.75, 0.80, 0.20 ), smoothstep( 0.05, 0.85, lum ) ), 0.80 * min( gold, 1.0 ) ) + vec3( 1.5, 0.52, 0.10 ) * gold * ( 0.42 * glass + 0.14 * edge );
          gl_FragColor = vec4( airy( c, vSpot, 0.72 ), 1.0 );
        }` }))
    // --- What washes over the boards.
    this.sheet = new Mesh(grid(76, 14, t => -10 + 74 * t ** 1.2), new ShaderMaterial({ transparent: true, depthWrite: false, uniforms: own,
      vertexShader: /* glsl */`${SHAPE}
        varying vec3 vSpot; varying vec3 vIn;
        void main() {
          float s = position.x, v = position.y; vec4 road = roadAt( s ); float d = road.z, far = smoothstep( 64.0, 40.0, s ), w = max( ( 2.80 - uWash ) / 1.75, 0.0 ) * far;
          float edge = mix( 2.95, uWash, far ) + ( 0.035 * sin( d * 0.9 + uTime * 2.6 ) + 0.025 * sin( d * 2.1 - uTime * 3.3 ) ) * min( w * 2.0, 1.0 ); // uWash is wetEdge from world.js: where the water looks to be is where it is.
          float x = mix( 2.95, edge, v ), rim = exp( -pow( ( v - 0.93 ) * 9.0, 2.0 ) );
          vIn = vec3( ( x - edge ), d, w ); vSpot = vec3( road.x + x, road.y + 0.035 + rim * 0.10 * min( w, 1.0 ) + 0.03 * sin( d * 1.3 + uTime * 4.0 ) * ( 1.0 - v ), -d );
          gl_Position = projectionMatrix * viewMatrix * vec4( vSpot, 1.0 );
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vSpot, vIn; uniform float uTime; uniform vec3 uDeep, uShallow, uFoam; uniform vec4 uBolt, uSurge;
        ${SKY} ${NOISE} ${AIR}
        void main() {
          if ( vIn.z < 0.02 ) discard;
          float in1 = vIn.x, d = vIn.y, t = uTime; vec2 p = vec2( vSpot.x * 1.0 + t * 1.5, d );
          float a = noise( p * vec2( 1.1, 0.9 ) ), b = noise( p * vec2( 2.6, 2.0 ) + 7.0 );
          // Everything is drawn out the way the water runs over the boards: shreds from the kerb inwards, and the worn-out edges of the seas before, one behind the other.
          float shred = torn( vec2( d * 1.9 + in1 * 0.5, in1 * 0.55 - t * 0.9 ) ), fray = torn( vec2( d * 4.2, in1 * 1.3 - t * 1.4 ) + 23.0 );
          float tongue = 0.16 * sin( d * 0.8 + 1.3 * sin( d * 0.37 - t * 0.4 ) ) + 0.30 * ( noise( vec2( d * 1.1, t * 0.35 ) ) - 0.5 );
          float front = in1 + min( vIn.z, 1.0 ) * ( ( shred - 0.5 ) * 0.34 + ( fray - 0.5 ) * 0.16 ), band = crisp( front, 0.0 );
          float rim = ( 1.0 - crisp( front + tongue * 0.5 + 0.55 * ( fray - 0.5 ), 0.22 ) ) * band, worn = 0.0;
          for ( int k = 0; k < 2; k ++ ) { float at = 0.62 + 0.72 * float( k ) + 0.12 * sin( t * 0.9 + float( k ) * 2.0 ); worn = max( worn, crisp( 0.085 - 0.02 * float( k ) - abs( in1 + tongue * ( 1.3 + float( k ) ) + 0.5 * ( shred - 0.5 ) - at ) + 0.42 * ( fray - 0.56 ), 0.0 ) ); }
          float lace = max( worn * 0.85, crisp( shred, 0.655 ) * 0.75 ) * band;
          vec3 look = normalize( vSpot - cameraPosition ); float edge = pow( 1.0 - max( -look.y, 0.0 ), 3.0 );
          vec3 water = mix( uDeep * 0.75, uShallow * 0.62, 0.35 + 0.5 * a ), sky = skyAt( normalize( vec3( look.x + ( a - 0.5 ) * 0.4, max( -look.y, 0.03 ), look.z ) ) );
          vec3 c = mix( water, sky, 0.20 + 0.45 * edge );
          float foam = max( rim, lace * 0.80 );
          c = mix( c, uFoam * mix( vec3( 0.50, 0.66, 0.72 ), vec3( 0.98 ), clamp( 0.40 + 1.5 * ( fray * 0.5 + shred * 0.5 - 0.36 ) + 0.25 * rim, 0.0, 1.0 ) ), foam );
          c += uFoam * uBolt.w * 0.30 * foam; c = mix( c, dot( c, vec3( 0.33 ) ) * vec3( 1.8, 0.86, 0.24 ), 0.8 * min( uSurge.w, 1.0 ) );
          float solid = max( foam * 0.96, band * 0.66 );
          gl_FragColor = vec4( airy( c, vSpot, 0.6 ), solid * smoothstep( 0.0, 0.25, vIn.z ) );
        }` }))
    this.sheet.renderOrder = 4
    // --- Foam in the air: from the lip down on the boards, and columns where a sea runs against the wall.
    const many = 330, plume = 26, total = many + plume * PLUMES, geometry = new BufferGeometry(), corner = new Float32Array(total * 12), seed = new Float32Array(total * 16), index = [], random = this.random
    for (let i = 0; i < total; i++) {
      const s = [random(), random(), random(), i < many ? -1 : Math.floor((i - many) / plume)]
      for (let k = 0; k < 4; k++) { corner.set([k === 1 || k === 2 ? 1 : -1, k > 1 ? 1 : -1, 0], i * 12 + k * 3); seed.set(s, i * 16 + k * 4) }
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3)
    }
    geometry.setAttribute('position', new BufferAttribute(corner, 3)); geometry.setAttribute('aSeed', new BufferAttribute(seed, 4)); geometry.setIndex(index)
    this.foam = new Mesh(geometry, new ShaderMaterial({ transparent: true, depthWrite: false, uniforms: own,
      vertexShader: /* glsl */`${SHAPE}
        attribute vec4 aSeed; uniform vec4 uPlume[ ${PLUMES} ]; uniform float uRun;
        varying vec2 vUv; varying vec4 vIn; varying vec3 vSpot;
        void main() {
          vec3 p, goes; float age, size, show; vec2 uv = position.xy;
          if ( aSeed.w < 0.0 ) {
            float s = mod( aSeed.x * 74.0 - uRun, 74.0 ) - 6.0, g, c, rate = mix( 0.75, 1.15, aSeed.z ), clock = uTime * rate + aSeed.y * 7.0;
            age = fract( clock ); float pick = fract( aSeed.y * 31.7 + floor( clock ) * 0.618 );
            p = waveAt( s, mix( 0.86, 1.06, pick ), g, c );
            float fly = age / rate; vec4 road = roadAt( s );
            p += vec3( mix( -2.6, -0.3, pick ) + uSurge.z * 1.2, mix( 0.8, 3.0, aSeed.z ), mix( -1.0, 1.0, pick ) ) * fly; p.y -= 4.9 * fly * fly; goes = vec3( mix( -2.6, -0.3, pick ), mix( 0.8, 3.0, aSeed.z ) - 9.8 * fly, -2.0 );
            p.y = max( p.y, road.y + 0.10 - 2.5 * step( road.x + 3.0, p.x ) );
            size = ( 0.08 + 0.50 * pow( fract( aSeed.x * 13.7 ), 2.4 ) ) * ( 0.65 + 0.9 * age ) * mix( 0.35, 1.25, smoothstep( 4.0, 34.0, s ) ); show = smoothstep( 0.45, 0.80, c ) * smoothstep( 0.0, 0.08, age ) * smoothstep( 1.0, 0.62, age );
            show *= smoothstep( 4.0, 10.0, s );
          } else {
            vec4 one = uPlume[ int( aSeed.w ) ]; age = ( uTime - one.y ) / 1.5; float s = one.x - uRoad[ 0 ].z + ${FIRST.toFixed(1)}; vec4 road = roadAt( s );
            float fly = clamp( age, 0.0, 1.0 ) * 1.5, a = ( aSeed.x - 0.5 ) * 2.0;
            p = vec3( road.x + 3.7 + aSeed.z * 0.9, road.y - 0.8, -one.x + a * 1.3 ) + vec3( mix( 1.2, -2.0, aSeed.y ), mix( 4.0, 9.5, aSeed.z * aSeed.z ) * one.z, a * 2.0 ) * fly; p.y -= 4.9 * fly * fly; goes = vec3( mix( 1.2, -2.0, aSeed.y ), mix( 4.0, 9.5, aSeed.z * aSeed.z ) * one.z - 9.8 * fly, a * 2.0 );
            size = mix( 0.22, 0.62, aSeed.y ) * ( 0.5 + age ) * one.z; show = step( 0.0, age ) * step( age, 1.0 ) * smoothstep( 1.0, 0.55, age ) * smoothstep( 1.0, 5.0, s );
          }
          vUv = uv; vIn = vec4( aSeed.x * 17.0 + aSeed.y * 5.0, show, age, aSeed.w < 0.0 ? 1.0 : 0.0 ); vSpot = p;
          // Shreds that are drawn out the way they fly.
          vec2 way = normalize( ( viewMatrix * vec4( goes, 0.0 ) ).xy + vec2( 0.001, 0.0 ) ); uv = way * uv.x * ( aSeed.w < 0.0 ? 1.55 : 1.15 ) + vec2( -way.y, way.x ) * uv.y * ( aSeed.w < 0.0 ? 0.62 : 0.90 );
          vec4 eye = viewMatrix * vec4( p, 1.0 ); eye.xy += uv * size * ( show > 0.01 ? 1.0 : 0.0 );
          gl_Position = projectionMatrix * eye;
        }`,
      fragmentShader: /* glsl */`
        varying vec2 vUv; varying vec4 vIn; varying vec3 vSpot; uniform vec3 uFoam; uniform vec4 uBolt, uSurge; uniform float uTime;
        ${SKY} ${NOISE} ${AIR}
        void main() {
          vec2 q = vUv * vec2( 1.5, 2.6 ) + vIn.x * 7.3; q.x -= vIn.z * 1.2;
          float rag = 0.6 * noise( q * 1.15 ) + 0.4 * noise( q * 2.7 + 3.0 ), r = length( vUv * vec2( 1.0 + 0.25 * vUv.x, 1.0 ) ), body = 1.0 - r + ( rag - 0.5 ) * 1.25 - 0.42 - 0.30 * vIn.z;
          float w = fwidth( body ) + 0.02, a = smoothstep( -w, w, body ) * smoothstep( 1.0, 0.86, r ) * vIn.y; if ( a < 0.02 ) discard;
          float shade = ( rag - 0.45 ) * 1.5 + 0.35 * vUv.y + 0.5 * body;
          vec3 tone = uFoam * mix( vec3( 0.42, 0.62, 0.70 ), vec3( 1.02, 1.00, 0.96 ), smoothstep( -0.45, 0.55, shade ) );
          tone += uFoam * uBolt.w * 0.30; tone = mix( tone, dot( tone, vec3( 0.33 ) ) * vec3( 1.75, 0.86, 0.26 ), 0.80 * min( uSurge.w, 1.0 ) );
          gl_FragColor = vec4( airy( tone, vSpot, 0.7 ), a * 0.94 );
        }` }))
    this.foam.renderOrder = 5
    for (const mesh of [this.body, this.sheet, this.foam]) { mesh.frustumCulled = false; this.group.add(mesh) }
    this.state = [0, 1].map(() => ({ wash: 0, edge: 2.62, reach: 0, back: 0, next: 0 })); this.plume = 0
  }
  // Once per picture and runner: soft edges for what world.js switches from one moment to the next.
  step(index, wave, dt) {
    const one = this.state[index], go = (key, to, speed) => { one[key] += (to - one[key]) * (1 - Math.exp(-dt * speed)) }
    one.up = wave.depth ?? wave.rise
    if (wave.pushback > 0.05 && !(one.back > 0.05)) one.burst = true // The flare has just struck it.
    one.edge = wave.wetEdge ?? 2.62; one.wash = clamp((2.62 - one.edge) / 1.56, 0, 2); go('reach', mix(1.8, 3.3, clamp(one.wash - 1)), 2.6); one.back = wave.pushback; one.flash = wave.flash ?? 0
    return one
  }
  // Before the picture of one runner: bends the wave along the road that they see.
  show(index, road, here, time, stormy, lead = index === 0) {
    const one = this.state[index], u = this.uniforms
    this.group.visible = stormy > 0.05
    if (!this.group.visible) return
    for (let i = 0; i < SPOTS; i++) { const d = here + FIRST + i * GAP; u.uRoad.value[i].set(road.roadAt(d), road.grade(d), d, 0) }
    u.uSurge.value.set(one.up, one.reach, one.back, one.flash); u.uWash.value = one.edge; u.uRun.value = here
    this.body.visible = one.up > 0.01; this.sheet.visible = one.up > 0.4 || one.wash > 0.01
    if (one.burst) { one.burst = false; for (let i = 0; i < PLUMES; i++) u.uPlume.value[i].set(here + 7 + i * 6.5, time + i * 0.07, 1.25, 1); one.next = time + 2.2 }
    if (lead && time > one.next) { // Another sea against the wall, somewhere ahead.
      const r = this.random
      u.uPlume.value[this.plume++ % PLUMES].set(here + r.between(26, 62), time, r.between(0.75, 1.1) * mix(1, 0.6, one.up), 0); one.next = time + r.between(0.55, 1.5)
    }
  }
  close() { for (const mesh of this.group.children) { mesh.geometry.dispose(); mesh.material.dispose() } }
}
void clamp
