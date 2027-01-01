// The light of Market Pier at golden hour, and the one paint everything solid is painted with.
//
// A low sun from the front right, a plum sky from the left, a warm bounce from the boards. Every surface mixes those three,
// then a little of the runner's lantern, then the air between it and the eye. Nothing is ever lit by plain grey.
import { Color, DoubleSide, FrontSide, MeshLambertMaterial, Vector3, Vector4 } from './three.js'

const hex = value => Array.isArray(value) ? new Color(...value) : new Color(value)
export const aim = (side, up) => {
  // `side` is degrees to the right of straight ahead (ahead is -Z), `up` degrees above the sea.
  const s = side * Math.PI / 180, u = up * Math.PI / 180
  return new Vector3(Math.sin(s) * Math.cos(u), Math.sin(u), -Math.cos(s) * Math.cos(u))
}

export const light = {
  uTime: { value: 0 },
  uSunDir: { value: aim(68, 31) }, // Where the light comes from: more from the side than the disc, so that backs get some.
  uSunSpot: { value: aim(25, 9.5) }, // Where the disc is painted.
  uSunColor: { value: hex('#ffdfb4').multiplyScalar(1.34) },
  uCool: { value: hex('#7a74d0').multiplyScalar(0.50) },
  uWarm: { value: hex('#f5b0a2').multiplyScalar(0.36) },
  uBounce: { value: hex('#d08a60').multiplyScalar(0.34) },
  uOwn: { value: 0 }, // How much light runner and hazards bring along into the shade of a dark place.
  uRim: { value: hex('#ffcf8f').multiplyScalar(0.85) },
  uLampColor: { value: hex('#ffa245').multiplyScalar(1.5) },
  uLamps: { value: [new Vector4(0, -99, 0, 0), new Vector4(0, -99, 0, 0)] },
  uWave: { value: [new Vector4(0, -99, 0, 0), new Vector4(0, -99, 0, 0)] }, // Light that runs out over the pier when a flare goes up: middle and how far it is.
  uWaveOn: { value: [0, 0] },
  uFeet: { value: Array.from({ length: 6 }, () => new Vector4(0, -99, 0, 0.1)) },
  uHorizonSun: { value: hex('#ffcf85').multiplyScalar(1.12) },
  uHorizonFar: { value: hex('#e8918f') },
  uMiddleSun: { value: hex('#f6a877') },
  uMiddleFar: { value: hex('#8d5a93') },
  uTopSun: { value: hex('#94619a') },
  uTopFar: { value: hex('#3b3276') },
  uGlow: { value: hex('#ffb65c') },
  uAir: { value: new Vector4(0.0042, 0.84, 22, 0) }, // thickness, most, from
  uBellySun: { value: new Color() }, uBellyFar: { value: new Color() }, uTopsSun: { value: new Color() }, uTopsFar: { value: new Color() }, uEdge: { value: new Color() }, // Clouds.
  uDeep: { value: new Color() }, uNight: { value: new Color() }, uShallow: { value: new Color() }, uFoam: { value: new Color() }, // Water.
  uSky: { value: new Vector4(0.20, 1, 0, 0.5) }, // how high the light of the horizon reaches, the disc of the sun, storm clouds, stars
  uWater: { value: new Vector4(0, 0.5, 1, 0) }, // swell, strokes of light, the path of the sun
  uWind: { value: new Vector4(0.55, 0.62, 0, 1) }, // where to (x, z), steady push, how hard it beats
  uWet: { value: 0 }, // Wet ground.
  uFill: { value: hex('#ffc79a').multiplyScalar(0.4) }, // From behind the eye, so that what we look at is never just a dark shape.
  uBolt: { value: new Vector4(0, 0.5, -1, 0) }, // Lightning: where from, how bright.
  uBend: { value: new Vector4(0, 0, 0, 0) }, // The road near the runner as a curve: x = a + b s + c s s, with s metres after w.
  uKindle: { value: new Vector4(0, 0, 0, 0) }, // Lamps that wait are lit as far along the road as x, and y metres around the top of the tower.
  uTop: { value: new Vector3(0, 0, -950) },
  uWarn: { value: new Vector4(0, 0, 0, 0) }, // Red arrows on the boards before something solid in the runner's own lane: where across, how far ahead, how strong.
  uTower: { value: 0 }, // The shade of the wave over the boards.
}

export const SKY = /* glsl */`
  uniform vec3 uHorizonSun, uHorizonFar, uMiddleSun, uMiddleFar, uTopSun, uTopFar, uGlow, uSunSpot;
  uniform vec4 uSky;
  vec3 skyAt( vec3 d ) {
    float side = dot( normalize( d.xz + vec2( 1e-5 ) ), normalize( uSunSpot.xz ) );
    float w = smoothstep( 0.02, 1.0, side ); w = w * w * 0.7 + w * 0.3;
    float h = max( d.y, 0.0 );
    vec3 c = mix( mix( uHorizonFar, uHorizonSun, w ), mix( uMiddleFar, uMiddleSun, w ), smoothstep( 0.0, uSky.x, h ) );
    c = mix( c, mix( uTopFar, uTopSun, w ), smoothstep( uSky.x * 0.65, 0.16 + uSky.x * 2.0, h ) );
    float s = max( dot( d, uSunSpot ), 0.0 );
    return c + uGlow * ( pow( s, 9.0 ) * 0.16 + pow( s, 60.0 ) * 0.30 );
  }
`

const SHADE = /* glsl */`
  uniform float uOwn;
  uniform vec3 uSunColor, uCool, uWarm, uBounce, uRim, uLampColor, uSunDir;
  uniform vec4 uLamps[ 2 ], uWave[ 2 ];
  uniform float uWaveOn[ 2 ];
  uniform vec4 uAir, uBolt, uBend;
  uniform vec3 uFill;
  uniform float uTime, uTower, uWet;
  ${SKY}
  vec3 gSun = vec3( 0.0 );
  vec3 sphereLight( vec3 n ) {
    // Plum from the evening side and above, peach from the sunset, honey from the boards below.
    float toSun = dot( normalize( n.xz + vec2( 1e-4 ) ), normalize( uSunSpot.xz ) ) * length( n.xz );
    vec3 around = mix( uCool, uWarm, 0.5 + 0.5 * toSun );
    around = mix( around, uCool * 1.35, max( n.y, 0.0 ) * 0.55 );
    return mix( around, uBounce, max( -n.y, 0.0 ) * 0.8 + 0.06 );
  }
  vec3 throughAir( vec3 c, vec3 world ) {
    vec3 ray = world - cameraPosition;
    float far = length( ray );
    vec3 d = ray / far; d.y = max( d.y, 0.015 );
    float thick = uAir.y * ( 1.0 - exp( -max( far - uAir.z, 0.0 ) * uAir.x ) );
    return mix( c, skyAt( normalize( d ) ), thick );
  }
`

// Dissolves before it touches the lens. Hazards follow the curve of lensFade in world.js, the scenery goes by its distance to the eye.
const LENS = { ahead: '( cameraPosition.z - vSpot.z - 0.4 ) / 2.25', near: '( distance( cameraPosition, vSpot ) - 1.2 ) / 1.5' }

// One material for everything solid. `fx` geometry has the attribute aFx: [glow of a lamp nearby, sway in the wind].
export function paint({ map = null, colors = true, color = '#ffffff', gloss = 0, shine = 24, rim = 1, fill = 0.35, side = FrontSide, fx = false, feet = false,
  emit = 0, head = '', body = '', vertexHead = '', vertexBody = '', uniforms = {}, air = true, clear = 0, lens = false, key = '' } = {}) {
  const material = new MeshLambertMaterial({ color, map, vertexColors: colors, side })
  const own = { uGloss: { value: new Vector3(gloss, shine, rim) }, uEmit: { value: emit }, ...uniforms }
  material.userData.uniforms = own
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, light, own)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSpot; ${fx ? 'attribute vec2 aFx; varying float vGlow, vKindle; uniform vec4 uKindle; uniform vec3 uTop; uniform float uTime; uniform vec4 uWind;' : ''} ${vertexHead}`)
      .replace('#include <project_vertex>', `
        ${fx ? `vGlow = aFx.x; vKindle = 1.0;
        if ( aFx.x > 1.99 ) { // A lamp that waits, or the light of one on what stands near it: a little too bright as it catches, and then steady.
          float code = floor( aFx.x * 0.5 ); vec3 spot = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
          float past = code < 2.5 ? ( uKindle.x + spot.z ) * 0.5 : -1.0, near = ( uKindle.y - distance( spot, uTop ) ) * 0.22;
          float on = max( smoothstep( 0.0, 1.0, past ), smoothstep( 0.0, 1.0, near ) ) + 0.9 * max( exp( -( past - 1.0 ) * ( past - 1.0 ) * 1.6 ), exp( -( near - 1.0 ) * ( near - 1.0 ) * 1.6 ) );
          vGlow = ( aFx.x - code * 2.0 ) * on; if ( code == 2.0 || code == 4.0 ) vKindle = mix( 0.055, 1.0, on );
        }
        if ( aFx.y != 0.0 ) {
          vec3 at = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
          float gust = sin( uTime * 1.7 + at.x * 0.55 + at.z * 0.32 ) + 0.55 * sin( uTime * 3.4 + at.x * 1.3 - at.z * 0.7 );
          gust = mix( gust, 0.9 * sin( uTime * 9.0 + at.x * 0.9 + at.z * 0.8 ) + 0.5 * sin( uTime * 14.0 - at.y * 2.2 + at.z ), clamp( uWind.z, 0.0, 1.0 ) );
          float push = uWind.z + gust * uWind.w * ( 1.0 - 0.5 * clamp( uWind.z, 0.0, 1.0 ) );
          transformed += vec3( uWind.x, 0.16 * sin( uTime * 2.6 + at.z * 1.9 + at.x ) * uWind.w + 0.12 * uWind.z, uWind.y ) * vec3( push, 1.0, push ) * aFx.y;
        }` : ''}
        ${vertexBody}
        vec4 spot4 = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          spot4 = instanceMatrix * spot4;
        #endif
        vSpot = ( modelMatrix * spot4 ).xyz;
        #include <project_vertex>`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSpot; uniform vec3 uGloss; uniform float uEmit; ${fx ? 'varying float vGlow, vKindle;' : ''}
        ${feet ? 'uniform vec4 uFeet[ 6 ], uWarn;' : ''}
        ${SHADE}
        ${head}`)
      .replace('#include <lights_lambert_pars_fragment>', `#include <lights_lambert_pars_fragment>
        void RE_Direct_Story( const in IncidentLight directLight, const in vec3 p, const in vec3 n, const in vec3 v, const in vec3 cn, const in LambertMaterial m, inout ReflectedLight r ) {
          gSun += smoothstep( -0.12, 0.92, dot( n, directLight.direction ) ) * directLight.color;
        }
        #undef RE_Direct
        #define RE_Direct RE_Direct_Story`)
      .replace('vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;', `
        vec3 wide = inverseTransformDirection( normal, viewMatrix );
        vec3 look = normalize( cameraPosition - vSpot );
        vec3 flat3 = diffuseColor.rgb${fx ? ' * vKindle' : ''};
        vec3 glowing = vec3( 0.0 );
        #ifdef USE_MAP
          if ( vMapUv.y > 0.99 && vMapUv.x < 0.3 ) { // Leaves: dabs of a broad brush, lighter on top and darker below.
            vec3 q = vSpot * vec3( 3.1, 4.6, 3.1 ); float dab = sin( q.x + 1.7 * sin( q.z * 0.7 ) + q.y * 0.5 ) * sin( q.y + 1.3 * sin( q.x * 0.8 ) ) + 0.55 * sin( q.z * 1.3 - q.y * 0.9 + 1.1 * sin( q.x * 1.4 ) );
            float there = smoothstep( 3.0, 9.0, distance( cameraPosition, vSpot ) ); flat3 *= 1.0 + there * ( 0.34 * smoothstep( 0.30, 0.42, dab ) * smoothstep( -0.3, 0.7, wide.y ) - 0.22 * smoothstep( -0.42, -0.56, dab ) );
          }
        #endif
        float gloss = uGloss.x, rimmed = uGloss.z, hidden = 1.0;
        ${body}
        float sunny = gSun.r;
        // Where light turns to shade it goes through a warm red, as in skin and wax. That is what keeps it from looking like plastic.
        vec3 turning = vec3( 0.34, 0.07, 0.06 ) * sunny * ( 1.0 - sunny ) * 1.6;
        vec3 lit = uSunColor * sunny + turning * dot( uSunColor, vec3( 0.25 ) ) + sphereLight( wide );
        lit += uFill * ${fill.toFixed(2)} * max( dot( wide, look ), 0.0 )${fill >= 0.9 ? ' * ( 1.0 + uOwn * 1.5 * ( 1.0 - sunny ) )' : ''};
        if ( uBolt.w > 0.0 ) lit += vec3( 0.72, 0.80, 1.0 ) * uBolt.w * ( 0.25 + 0.85 * max( dot( wide, uBolt.xyz ), 0.0 ) );
        if ( uTower > 0.0 ) { // The wave stands over the right side and takes the light.
          float s = -vSpot.z - uBend.w, x = vSpot.x - ( uBend.x + uBend.y * s + uBend.z * s * s );
          lit *= mix( vec3( 1.0 ), vec3( 0.42, 0.62, 0.68 ), uTower * smoothstep( -2.6, 2.4, x ) * smoothstep( -8.0, 4.0, s ) * smoothstep( 46.0, 24.0, s ) );
        }
        ${feet ? `
        float under = 1.0;
        for ( int i = 0; i < 6; i ++ ) {
          vec3 off = vSpot - uFeet[ i ].xyz;
          float near = exp( -dot( off.xz, off.xz ) / ( uFeet[ i ].w * uFeet[ i ].w ) ) * exp( -max( -off.y, 0.0 ) * 1.9 );
          under *= 1.0 - 0.74 * near;
        }
        lit *= mix( vec3( 0.42, 0.24, 0.34 ), vec3( 1.0 ), under );` : ''}
        for ( int i = 0; i < 2; i ++ ) {
          vec3 to = uLamps[ i ].xyz - vSpot;
          float far2 = dot( to, to );
          lit += uLampColor * uLamps[ i ].w * ( 0.35 + 0.65 * max( dot( wide, to / sqrt( far2 + 1e-4 ) ), 0.0 ) ) / ( 1.0 + far2 * 2.2 ) * smoothstep( 16.0, 2.0, far2 );
        }
        for ( int i = 0; i < 2; i ++ ) if ( uWaveOn[ i ] > 0.0 ) {
          float off = distance( vSpot, uWave[ i ].xyz ) - uWave[ i ].w;
          lit += uLampColor * uWaveOn[ i ] * ( 1.5 * exp( -off * off * 0.55 ) + 0.55 * smoothstep( 0.5, -7.0, off ) * smoothstep( -16.0, -4.0, off ) );
        }
        ${fx ? 'lit += uLampColor * vGlow * 0.42;' : ''}
        ${feet ? `
        // Wet ground is darker and shows the sky and the lantern upside down, most of all in the puddles.
        if ( uWarn.z > 0.0 ) {
          float s = -vSpot.z - uBend.w, x = abs( vSpot.x - ( uBend.x + uBend.y * s + uBend.z * s * s ) - uWarn.x ), lane = smoothstep( 0.80, 0.74, x ) * smoothstep( uWarn.y - 7.5, uWarn.y - 1.5, s ) * step( s, uWarn.y );
          float bar = smoothstep( 0.44, 0.52, abs( fract( ( s + x * 0.85 ) * 0.62 - uTime * 1.6 ) * 2.0 - 1.0 ) );
          flat3 = mix( flat3, mix( vec3( 0.30, 0.02, 0.03 ), vec3( 0.95, 0.07, 0.05 ), bar ), lane * uWarn.z * 0.82 ); glowing += vec3( 0.50, 0.035, 0.02 ) * lane * bar * uWarn.z;
        }
        float pool = uWet * ( 0.45 + 0.55 * smoothstep( 0.0, 0.5, sin( vSpot.x * 1.9 + sin( vSpot.z * 0.83 ) * 1.4 ) * sin( vSpot.z * 0.61 + sin( vSpot.x * 1.3 ) ) + 0.12 ) );
        flat3 *= 1.0 - 0.42 * uWet;
        vec3 back = reflect( -look, normalize( wide + vec3( 0.03 * sin( vSpot.z * 9.0 + vSpot.x * 5.0 + uTime * 3.0 ), 0.0, 0.04 * sin( vSpot.x * 11.0 - vSpot.z * 6.0 + uTime * 4.0 ) ) * uWet ) );
        float slant = pow( 1.0 - max( dot( wide, look ), 0.0 ), 3.0 );
        glowing += skyAt( normalize( vec3( back.x, max( back.y, 0.02 ), back.z ) ) ) * pool * ( 0.10 + 0.62 * slant ) * under;
        for ( int i = 0; i < 2; i ++ ) { vec3 to = uLamps[ i ].xyz - vSpot; float d = length( to ); glowing += uLampColor * uLamps[ i ].w * pool * pow( max( dot( back, to / d ), 0.0 ), 26.0 ) * 0.9 * smoothstep( 7.0, 1.0, d ); }
        glowing += uLampColor * vGlow * vGlow * pool * 0.16;` : ''}
        vec3 outgoingLight = flat3 * lit * hidden + flat3 * uEmit + glowing;
        float edge = pow( 1.0 - max( dot( wide, look ), 0.0 ), 3.0 );
        float sunward = smoothstep( -0.25, 0.9, dot( wide, normalize( uSunSpot * vec3( 1.0, 0.3, 1.0 ) + uSunDir ) ) );
        outgoingLight += uRim * edge * ( sunward * 0.95 + 0.06 ) * rimmed * ( 0.3 + 0.7 * ${fill >= 0.9 ? 'max( sunny, uOwn )' : 'sunny'} ) * ( 0.35 + flat3 );
        if ( gloss > 0.0 ) {
          vec3 halfway = normalize( look + uSunDir );
          outgoingLight += uSunColor * gloss * ( pow( max( dot( wide, halfway ), 0.0 ), uGloss.y ) * sunny + 0.05 * edge );
          outgoingLight += skyAt( reflect( -look, wide ) ) * gloss * ( 0.05 + 0.55 * edge );
        }`)
      .replace('#include <opaque_fragment>', `${air ? `outgoingLight = mix( throughAir( outgoingLight, vSpot ), outgoingLight, ${clear.toFixed(2)} );` : ''}
        ${lens ? 'float off = clamp( ' + LENS[ lens ] + ', 0.0, 1.0 ); diffuseColor.a = clamp( off * off * ( 3.0 - 2.0 * off ) * 1.25 - 0.25 * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ), 0.0, 1.0 );' : ''}
        #include <opaque_fragment>`)
  }
  material.alphaToCoverage = Boolean(lens) || key === 'pip' // Also gives Pip a shadow material of its own: sharing one with things that have no bones makes three.js build shaders during the run.
  material.customProgramCacheKey = () => [key, fx, feet, air, fill, clear, lens, head.length, body.length, vertexBody.length, Boolean(map)].join()
  return material
}

export { DoubleSide, hex }
