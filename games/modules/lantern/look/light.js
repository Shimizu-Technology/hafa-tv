// The light of Market Pier at golden hour, and the one paint everything solid is painted with.
//
// A low sun from the front right, a plum sky from the left, a warm bounce from the boards. Every surface mixes those three,
// then a little of the runner's lantern, then the air between it and the eye. Nothing is ever lit by plain grey.
import { Color, DoubleSide, FrontSide, MeshLambertMaterial, Vector3, Vector4 } from './three.js'

const hex = value => new Color(value)
const aim = (side, up) => {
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
}

export const SKY = /* glsl */`
  uniform vec3 uHorizonSun, uHorizonFar, uMiddleSun, uMiddleFar, uTopSun, uTopFar, uGlow, uSunSpot;
  vec3 skyAt( vec3 d ) {
    float side = dot( normalize( d.xz + vec2( 1e-5 ) ), normalize( uSunSpot.xz ) );
    float w = smoothstep( 0.02, 1.0, side ); w = w * w * 0.7 + w * 0.3;
    float h = max( d.y, 0.0 );
    vec3 c = mix( mix( uHorizonFar, uHorizonSun, w ), mix( uMiddleFar, uMiddleSun, w ), smoothstep( 0.0, 0.20, h ) );
    c = mix( c, mix( uTopFar, uTopSun, w ), smoothstep( 0.13, 0.56, h ) );
    float s = max( dot( d, uSunSpot ), 0.0 );
    return c + uGlow * ( pow( s, 9.0 ) * 0.16 + pow( s, 60.0 ) * 0.30 );
  }
`

const SHADE = /* glsl */`
  uniform vec3 uSunColor, uCool, uWarm, uBounce, uRim, uLampColor, uSunDir;
  uniform vec4 uLamps[ 2 ], uWave[ 2 ];
  uniform float uWaveOn[ 2 ];
  uniform vec4 uAir;
  uniform float uTime;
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

// One material for everything solid. `fx` geometry has the attribute aFx: [glow of a lamp nearby, sway in the wind].
export function paint({ map = null, colors = true, color = '#ffffff', gloss = 0, shine = 24, rim = 1, side = FrontSide, fx = false, feet = false,
  emit = 0, head = '', body = '', vertexHead = '', vertexBody = '', uniforms = {}, air = true, clear = 0, key = '' } = {}) {
  const material = new MeshLambertMaterial({ color, map, vertexColors: colors, side })
  const own = { uGloss: { value: new Vector3(gloss, shine, rim) }, uEmit: { value: emit }, ...uniforms }
  material.userData.uniforms = own
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, light, own)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSpot; ${fx ? 'attribute vec2 aFx; varying float vGlow; uniform float uTime;' : ''} ${vertexHead}`)
      .replace('#include <project_vertex>', `
        ${fx ? `vGlow = aFx.x;
        if ( aFx.y != 0.0 ) {
          vec3 at = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
          float gust = sin( uTime * 1.7 + at.x * 0.55 + at.z * 0.32 ) + 0.55 * sin( uTime * 3.4 + at.x * 1.3 - at.z * 0.7 );
          transformed += vec3( 0.55, 0.16 * sin( uTime * 2.6 + at.z * 1.9 + at.x ), 0.62 ) * gust * aFx.y;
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
        varying vec3 vSpot; uniform vec3 uGloss; uniform float uEmit; ${fx ? 'varying float vGlow;' : ''}
        ${feet ? 'uniform vec4 uFeet[ 6 ];' : ''}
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
        vec3 flat3 = diffuseColor.rgb;
        vec3 glowing = vec3( 0.0 );
        float gloss = uGloss.x, rimmed = uGloss.z, hidden = 1.0;
        ${body}
        float sunny = gSun.r;
        // Where light turns to shade it goes through a warm red, as in skin and wax. That is what keeps it from looking like plastic.
        vec3 turning = vec3( 0.34, 0.07, 0.06 ) * sunny * ( 1.0 - sunny ) * 1.6;
        vec3 lit = uSunColor * sunny + turning + sphereLight( wide );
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
        vec3 outgoingLight = flat3 * lit * hidden + flat3 * uEmit + glowing;
        float edge = pow( 1.0 - max( dot( wide, look ), 0.0 ), 3.0 );
        float sunward = smoothstep( -0.25, 0.9, dot( wide, normalize( uSunSpot * vec3( 1.0, 0.3, 1.0 ) + uSunDir ) ) );
        outgoingLight += uRim * edge * ( sunward * 0.95 + 0.06 ) * rimmed * ( 0.3 + 0.7 * sunny ) * ( 0.35 + flat3 );
        if ( gloss > 0.0 ) {
          vec3 halfway = normalize( look + uSunDir );
          outgoingLight += uSunColor * gloss * ( pow( max( dot( wide, halfway ), 0.0 ), uGloss.y ) * sunny + 0.05 * edge );
          outgoingLight += skyAt( reflect( -look, wide ) ) * gloss * ( 0.05 + 0.55 * edge );
        }`)
      .replace('#include <opaque_fragment>', `${air ? `outgoingLight = mix( throughAir( outgoingLight, vSpot ), outgoingLight, ${clear.toFixed(2)} );` : ''}
        #include <opaque_fragment>`)
  }
  material.customProgramCacheKey = () => [key, fx, feet, air, head.length, body.length, vertexBody.length, Boolean(map)].join()
  return material
}

export { DoubleSide, hex }
