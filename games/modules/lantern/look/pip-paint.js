// Pip's colours. Everything is painted in the shader from the place on the model, so every edge stays sharp at any size,
// and the face is drawn with a handful of numbers that can glide from one expression to the next.
import { Color, Vector4 } from './three.js'
import { paint } from './light.js'

export const SUITS = [
  { coat: '#f09a12', trim: '#fff0cf', scarf: '#e2403c', scarfTip: '#ffe3b0', fur: '#cf7038', dark: '#4b2833', cream: '#ffe9cd', boot: '#3b3a78', bag: '#3f4088', mark: '#ffd271' },
  { coat: '#12a5a0', trim: '#fff0d4', scarf: '#ffc244', scarfTip: '#fff3d6', fur: '#8c6a72', dark: '#3a2a48', cream: '#fbe9dc', boot: '#a83e4b', bag: '#a8434c', mark: '#ffe2a4' },
]

// eyes: [left open, right open, curve of a closed eye, size], see: [x, y, brow height, brow tilt], mouth: [width, curve, open, skew], more: [blush, brow curve, wince, 0]
export const FACES = {
  calm: { eyes: [1, 1, 1, 1], see: [0, 0, 0, 0], mouth: [0.046, 1, 0, 0], more: [0.75, 1, 0, 0] },
  grin: { eyes: [1, 1, 1, 1.04], see: [0, 0.1, 0.014, 0.02], mouth: [0.066, 1, 0.72, 0], more: [1, 1.2, 0, 0] },
  keen: { eyes: [0.86, 0.86, 1, 1], see: [0, 0.1, -0.014, -0.36], mouth: [0.046, 0.55, 0.0, 0.35], more: [0.6, 0.4, 0, 0] },
  effort: { eyes: [0.9, 0.9, 1, 1.05], see: [0, 0.5, 0.012, -0.26], mouth: [0.040, 0.2, 0.85, 0], more: [0.8, 0.8, 0, 0] },
  ouch: { eyes: [0, 0, 0, 1.05], see: [0, 0, -0.008, 0.42], mouth: [0.056, -0.9, 0.62, 0.2], more: [1, 0.3, 1, 0] },
  sad: { eyes: [0.66, 0.66, -1, 1], see: [0, -0.7, 0.008, 0.62], mouth: [0.040, -1.1, 0.0, 0], more: [0.5, 0.6, 0, 0] },
  joy: { eyes: [0, 0, 1.25, 1.1], see: [0, 0, 0.030, 0.10], mouth: [0.078, 1, 1.0, 0], more: [1.25, 1.5, 0, 0] },
  wonder: { eyes: [1.12, 1.12, 1, 1.10], see: [0, 0.3, 0.036, 0.12], mouth: [0.026, 0.0, 0.9, 0], more: [0.8, 1.4, 0, 0] },
}

const HEAD = /* glsl */`
  varying vec3 vRest, vModel; varying float vPart;
  uniform vec3 uCoat, uTrim, uScarf, uScarfTip, uFur, uDark, uCream, uBoot, uBag, uMark;
  uniform vec4 uEyes, uSee, uMouth, uMore;
  uniform float uSecond, uHurt;
  float gGrain = 0.001; // How much of the model one pixel covers. Worked out once, so that no edge flickers.
  float soft( float d ) { return 1.0 - smoothstep( -gGrain, gGrain, d ); }
  float stick( vec2 p, vec2 a, vec2 b, float r ) { vec2 d = b - a; float t = clamp( dot( p - a, d ) / dot( d, d ), 0.0, 1.0 ); return length( p - a - d * t ) - r; }
  float noise3( vec3 p ) { return sin( p.x * 1.7 + sin( p.y * 2.3 + p.z ) ) * sin( p.y * 1.9 + sin( p.z * 2.1 + p.x * 1.3 ) ) * 0.5 + 0.5; }
  void drawFace( vec3 r, inout vec3 c, inout float gloss, inout vec3 shine, inout float rim ) {
    vec2 q = vec2( r.x * ( 1.0 + 0.55 * r.x * r.x ), r.y );
    vec3 ink = vec3( 0.045, 0.014, 0.018 );
    c = mix( c, vec3( 0.95, 0.32, 0.25 ), uMore.x * 0.55 * ( 1.0 - smoothstep( 0.35, 1.0, length( ( vec2( abs( q.x ), q.y ) - vec2( 0.205, 1.262 ) ) / vec2( 0.056, 0.036 ) ) ) ) );
    for ( int k = 0; k < 2; k ++ ) {
      float s = k == 0 ? 1.0 : -1.0, open = k == 0 ? uEyes.x : uEyes.y;
      vec2 e = vec2( q.x * s, q.y ) - vec2( 0.116, 1.352 );
      vec2 size = vec2( 0.052, 0.070 ) * uEyes.w;
      if ( open > 0.06 ) {
        // A soft cream setting, then a big dark eye with a brown light from below and two highlights.
        vec2 o = vec2( e.x, e.y - ( 1.0 - min( open, 1.0 ) ) * -0.010 );
        float lid = size.y * open;
        float d = ( length( o / vec2( size.x, max( lid, 0.004 ) ) ) - 1.0 ) * min( size.x, lid );
        vec2 m = vec2( q.x, 0.0 ) ; 
        c = mix( c, mix( uCream, vec3( 1.0 ), 0.45 ), soft( d - 0.0135 ) );
        float in1 = soft( d );
        vec2 see = vec2( uSee.x * s, uSee.y ) * vec2( 0.012, 0.012 );
        vec3 iris = mix( ink, vec3( 0.42, 0.13, 0.05 ), smoothstep( 0.9, 0.0, length( ( o - see - vec2( 0.0, -0.034 ) ) / vec2( 0.040, 0.032 ) ) ) );
        c = mix( c, iris, in1 );
        gloss = mix( gloss, 0.10, in1 ); rim = mix( rim, 0.1, in1 );
        vec2 g = vec2( q.x, q.y ) - vec2( 0.116 * s, 1.352 ) - vec2( uSee.x, uSee.y ) * 0.010;
        float big = soft( length( ( g - vec2( 0.015, 0.027 ) * uEyes.w ) / vec2( 1.0, 1.15 ) ) - 0.0165 * uEyes.w );
        float small = soft( length( g - vec2( -0.018, -0.026 ) * uEyes.w ) - 0.0075 );
        shine += vec3( 1.25, 1.15, 1.02 ) * in1 * max( big, small * 0.8 );
        // The upper lid: a strong dark line that carries the look from across a room.
        float arc = abs( length( o / vec2( size.x + 0.004, lid + 0.005 ) ) - 1.0 ) * min( size.x, lid ) - 0.0075;
        c = mix( c, ink, soft( arc ) * smoothstep( 0.002, 0.018, o.y ) );
      } else {
        float bend = uEyes.z * 7.5;
        float x = clamp( e.x, -0.050, 0.050 );
        float line = uMore.z > 0.5
          ? min( stick( e, vec2( 0.045, 0.030 ), vec2( -0.034, 0.0 ), 0.0105 ), stick( e, vec2( 0.045, -0.030 ), vec2( -0.034, 0.0 ), 0.0105 ) )
          : length( vec2( e.x - x, ( e.y - ( 0.016 - bend * x * x ) * 1.0 ) / sqrt( 1.0 + 4.0 * bend * bend * x * x ) ) ) - 0.0115;
        c = mix( c, ink, soft( line ) );
      }
      vec2 b = e - vec2( 0.006, 0.108 + uSee.z );
      float tilt = uSee.w; b = mat2( cos( tilt ), sin( tilt ), -sin( tilt ), cos( tilt ) ) * b;
      float bx = clamp( b.x, -0.040, 0.040 );
      float brow = length( vec2( b.x - bx, b.y + 5.5 * uMore.y * bx * bx ) ) - mix( 0.0155, 0.0095, smoothstep( -0.04, 0.04, b.x ) );
      c = mix( c, uDark, soft( brow ) );
    }
    vec2 m = q - vec2( 0.0, 1.222 );
    m.y -= uMouth.w * m.x * 0.5;
    float w = uMouth.x, x = clamp( m.x, -w, w ), k = uMouth.y * 0.016 / ( w * w );
    float top = k * ( x * x - w * w * 0.55 );
    float deep = uMouth.z * ( 0.052 + w * 0.22 ) * sqrt( max( 0.0, 1.0 - x * x / ( w * w ) ) );
    if ( uMouth.z > 0.03 ) {
      float inside = max( m.y - top, ( top - deep ) - m.y );
      inside = max( inside, abs( m.x ) - w );
      float fill = soft( inside );
      vec3 throat = vec3( 0.22, 0.022, 0.035 );
      float tongue = soft( length( ( m - vec2( 0.0, top - deep * 1.02 ) ) / vec2( w * 0.72, deep * 0.55 ) ) * 0.03 - 0.03 );
      throat = mix( throat, vec3( 0.90, 0.22, 0.20 ), tongue );
      throat = mix( throat, vec3( 1.0, 0.93, 0.84 ), soft( ( top - m.y ) - 0.011 ) * step( 0.02, uMouth.y ) );
      c = mix( c, throat, fill );
      c = mix( c, ink, soft( abs( inside ) - 0.0042 ) );
    }
    float lip = length( vec2( m.x - x, m.y - top ) ) - 0.0062;
    c = mix( c, ink, soft( lip ) );
    c = mix( c, ink, soft( stick( m, vec2( 0.0, 0.040 ), vec2( 0.0, k * ( -w * w * 0.55 ) ), 0.0042 ) ) * step( abs( m.x ), 0.02 ) );
  }
`

const BODY = /* glsl */`
  {
    vec3 r = vRest; int part = int( vPart + 0.5 );
    gGrain = max( 0.0006, length( fwidth( vRest ) ) * 0.62 );
    float grain = noise3( r * vec3( 9.0, 7.0, 9.0 ) );
    vec3 c = uCoat; gloss = 0.0; vec3 shine = vec3( 0.0 );
    float a = atan( r.x, r.z );
    if ( part == 0 ) {
      // Fur: cream below a wavy edge that climbs the cheeks and leaves a stripe down to the nose.
      float front = smoothstep( -0.10, 0.10, r.z );
      float tooth = 0.010 * abs( fract( a * 5.2 ) * 2.0 - 1.0 );
      float line = 1.262 + 0.075 * smoothstep( 0.04, 0.13, abs( r.x ) ) * smoothstep( 0.30, 0.17, abs( r.x ) ) - 0.10 * ( 1.0 - front ) + tooth;
      c = mix( uFur * mix( 0.86, 1.12, smoothstep( 1.18, 1.58, r.y ) ), uCream, soft( r.y - line ) );
      c = mix( c, uDark, smoothstep( 0.27, 0.34, abs( r.x ) ) * 0.75 * step( r.y, 1.30 ) * smoothstep( 1.27, 1.24, r.y ) * 0.0 );
      // The back of the head has a darker saddle that runs up into the tuft.
      float stripe = smoothstep( 0.085, 0.0, abs( r.x ) ) * smoothstep( 0.06, -0.06, r.z - 0.10 * smoothstep( 1.48, 1.62, r.y ) ) * smoothstep( 1.20, 1.52, r.y );
      c = mix( c, uDark, stripe * 0.75 );
      if ( r.z > 0.06 ) drawFace( r, c, gloss, shine, rimmed );
    } else if ( part == 1 ) {
      vec2 e = vec2( abs( r.x ) - 0.155, r.y - 1.47 ); e = mat2( cos( 0.40 ), sin( 0.40 ), -sin( 0.40 ), cos( 0.40 ) ) * e;
      float inner = length( ( e - vec2( 0.0, 0.165 ) ) / vec2( 0.084, 0.170 ) ) - 1.0;
      vec3 back = mix( uFur, uDark, smoothstep( 0.07, 0.30, e.y + 0.014 * abs( fract( e.x * 26.0 ) * 2.0 - 1.0 ) ) );
      vec3 cup = mix( mix( uCream, vec3( 0.93, 0.47, 0.38 ), smoothstep( -0.1, -0.75, inner ) ), uDark, smoothstep( 0.30, 0.37, e.y ) );
      float cupSide = step( 0.0, dot( vModel, vec3( 0.29 * sign( r.x ), 0.0, 0.95 ) ) );
      c = mix( back, cup, soft( inner * 0.08 ) * cupSide );
      hidden = mix( 1.0, 0.74, smoothstep( -0.2, -0.9, inner ) * cupSide );
      // Low sun comes through the thin skin of an ear.
      glowing += vec3( 0.85, 0.22, 0.10 ) * 0.30 * gSun.r * smoothstep( 0.1, -0.6, inner );
    } else if ( part == 2 ) {
      float side = abs( r.x ), along = ( side - 0.15 ) * 0.744 + ( 0.975 - r.y ) * 0.668;
      bool arm = side > 0.24 && r.y > 0.62 && ( side - 0.15 ) * 0.668 - ( 0.975 - r.y ) * 0.744 > -0.108; // Not the skirt of the coat below it.
      c = uCoat * mix( 0.90, 1.07, smoothstep( 0.55, 1.0, r.y ) ) * mix( 0.95, 1.05, grain );
      float hem = r.y - 0.583;
      float band = arm ? soft( 0.272 - along ) : soft( hem );
      c = mix( c, uTrim, band );
      float seam = arm ? abs( along - 0.262 ) : abs( hem - 0.012 );
      c = mix( c, c * 0.62, soft( seam - 0.0030 ) );
      if ( !arm && r.z > 0.0 ) {
        c = mix( c, c * 0.60, soft( abs( r.x - 0.018 ) - 0.0032 ) );
        for ( int k = 0; k < 3; k ++ ) { float d = length( r.xy - vec2( -0.018, 0.93 - 0.105 * float( k ) ) ) - 0.0165; c = mix( c, uBoot, soft( d ) ); }
      }
      // The sign of the runner on the back of the coat, seen for most of the game: a rising sun, or a wave.
      hidden *= mix( 0.62, 1.0, smoothstep( 0.0, 0.06, abs( r.y - 0.52 ) + 0.03 ) );
      if ( wide.y < -0.35 && r.y < 0.62 && !arm ) c = mix( c, uDark, 0.45 );
      gloss = 0.16;
    } else if ( part == 3 ) {
      c = mix( uDark, uFur, smoothstep( 0.72, 0.76, r.y ) * 0.0 );
      c = mix( c, c * 1.5, grain * 0.3 );
    } else if ( part == 4 ) {
      c = uBoot * 0.72;
    } else if ( part == 5 ) {
      c = uDark * 1.05;
    } else if ( part == 6 ) {
      c = uBoot * mix( 0.9, 1.12, grain );
      c = mix( c, uTrim, soft( abs( r.y - 0.337 ) - 0.024 ) );
      c = mix( c, uTrim * 0.97, soft( r.y - 0.045 ) );
      float toe = soft( length( ( vec2( abs( r.x ) - 0.112, r.z - 0.17 ) ) / vec2( 0.075, 0.055 ) ) * 0.06 - 0.06 );
      c = mix( c, mix( uBoot, vec3( 0.65, 0.62, 0.95 ), 0.28 ), toe * step( 0.045, r.y ) * 0.8 );
      // Treads: three bars under the sole, which flash as Pip kicks up behind.
      if ( r.y < 0.012 ) c = mix( c, uScarf, soft( abs( fract( r.z * 13.0 ) - 0.5 ) * 0.077 - 0.017 ) * soft( abs( abs( r.x ) - 0.112 ) - 0.055 ) );
      gloss = r.y > 0.05 ? 0.30 : 0.0;
    } else if ( part == 7 ) {
      c = uScarf * mix( 0.86, 1.10, grain );
      float v = -0.17 - r.z;
      float longOne = step( 0.05, r.x ) * step( 0.13, v ), shortOne = step( r.x, 0.06 ) * step( 0.13, v );
      float last = abs( r.x - 0.085 ) < 0.03 ? 0.88 : 0.68;
      float end = last - v;
      c = mix( c, uScarfTip, ( soft( end - 0.125 ) - soft( end - 0.060 ) ) * max( longOne, shortOne ) );
      c = mix( c, uScarfTip, ( soft( end - 0.185 ) - soft( end - 0.155 ) ) * longOne );
      if ( v < 0.10 ) c *= mix( 0.90, 1.06, 0.5 + 0.5 * sin( a * 16.0 + r.y * 60.0 ) );
      glowing += uScarf * 0.20 * gSun.r * step( 0.10, v );
    } else if ( part == 8 ) {
      c = uBag * mix( 0.9, 1.1, grain );
      float flap = r.y - 0.775 - 0.030 * ( 1.0 - r.x * r.x * 55.0 ) * -1.0;
      if ( r.z < -0.30 ) {
        vec2 q = vec2( r.x, r.y - 0.852 );
        c = mix( c * 0.84, c * 1.14, soft( -( r.y - 0.772 ) ) );
        if ( uSecond < 0.5 ) { // A sun coming up out of the sea.
          float sun = max( length( q ) - 0.036, -( q.y + 0.012 ) );
          float an = atan( q.x, q.y ), ray = max( abs( length( q ) - 0.056 ) - 0.010, abs( fract( an * 1.59155 + 0.5 ) - 0.5 ) * 0.045 - 0.007 );
          c = mix( c, uMark, soft( sun ) );
          c = mix( c, uMark, soft( max( ray, -( q.y + 0.008 ) ) ) );
          c = mix( c, uMark, soft( max( abs( q.y + 0.026 + 0.004 * sin( q.x * 90.0 ) ) - 0.0045, abs( q.x ) - 0.066 ) ) );
        } else { // Two waves, one above the other.
          float w1 = abs( q.y - 0.016 - 0.016 * abs( sin( q.x * 42.0 ) ) ) - 0.0075, w2 = abs( q.y + 0.020 - 0.016 * abs( sin( q.x * 42.0 + 1.57 ) ) ) - 0.0075;
          c = mix( c, uMark, soft( max( min( w1, w2 ), abs( q.x ) - 0.078 ) ) );
        }
      }
      if ( r.y > 0.895 ) { c = mix( uTrim, uScarfTip, 0.5 ) * mix( 1.0, 0.72, soft( abs( abs( r.x ) - 0.055 ) - 0.010 ) ); } // A rolled blanket on top.
      gloss = 0.06;
    } else if ( part == 9 ) {
      float v = length( r.yz - vec2( 0.635, -0.15 ) ), t = max( 0.0, -r.z - 0.28 );
      float tooth = 0.034 * abs( fract( atan( r.x, r.y - 0.625 - 1.25 * t * t ) * 1.2732 ) * 2.0 - 1.0 );
      c = uFur * 0.95;
      c = mix( c, uDark, soft( 0.36 - v + tooth ) );
      c = mix( c, uCream, soft( 0.49 - v + tooth ) );
    } else if ( part == 10 ) {
      c = vec3( 0.07, 0.022, 0.03 ); gloss = 0.55;
    } else if ( part == 11 ) {
      c = mix( uDark, uBag, 0.35 );
    } else {
      c = vec3( 1.0, 0.62, 0.20 ); gloss = 0.7;
    }
    flat3 = c;
    lowly = smoothstep( 0.0, 1.0, 1.0 );
    glowing += shine;
    glowing += vec3( 0.9, 0.12, 0.06 ) * uHurt * 0.35;
  }
`

export function pipPaint(which) {
  const suit = SUITS[which] ?? SUITS[0], uniforms = {}
  for (const [key, value] of Object.entries(suit)) uniforms[`u${key[0].toUpperCase()}${key.slice(1)}`] = { value: new Color(value) }
  const face = FACES.calm
  Object.assign(uniforms, { uSecond: { value: which }, uHurt: { value: 0 }, uEyes: { value: new Vector4(...face.eyes) }, uSee: { value: new Vector4(...face.see) },
    uMouth: { value: new Vector4(...face.mouth) }, uMore: { value: new Vector4(...face.more) } })
  return paint({ colors: false, gloss: 0, shine: 26, rim: 2.0, emit: 0.13, fill: 1.0, uniforms, key: 'pip',
    vertexHead: 'attribute float aPart; varying vec3 vRest, vModel; varying float vPart;', vertexBody: 'vRest = position; vModel = normal; vPart = aPart;',
    head: HEAD, body: BODY.replace('lowly = smoothstep( 0.0, 1.0, 1.0 );', '') })
}
