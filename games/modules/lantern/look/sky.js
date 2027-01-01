// The evening sky: a painted dome. Clouds are drawn once with a brush made of curves, in three layers that drift apart.
import { DoubleSide, CanvasTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, RepeatWrapping, ClampToEdgeWrapping, ShaderMaterial, BufferGeometry, BufferAttribute } from './three.js'
import { SKY, light } from './light.js'
import { clamp, mix, randomFrom } from './mold.js'

// Red: how far up the cloud (for its colour). Green: the lit edge. Alpha: where it is.
function clouds(seed, { rows, wide, tall, count, flat }) {
  const canvas = document.createElement('canvas'), g = canvas.getContext('2d'), random = randomFrom(seed)
  canvas.width = 4096; canvas.height = rows
  const puff = (cx, base, w, h) => {
    const bumps = Math.max(3, Math.round(w / h * 1.15 + random() * 2)), tops = []
    for (let i = 0; i <= bumps; i++) {
      const t = i / bumps, arch = Math.sin(Math.PI * clamp(t * 0.94 + 0.03)) ** 0.75
      tops.push([cx - w / 2 + w * t, base - h * arch * random.between(0.62, 1.05)])
    }
    const path = (lift, shrink, drop) => {
      g.beginPath()
      const X = x => cx + (x - cx) * shrink
      g.moveTo(X(cx - w * 0.60), base + drop)
      for (let i = 0; i < tops.length; i++) {
        const [x, y] = tops[i], px = i ? tops[i - 1][0] : cx - w * 0.60, py = i ? tops[i - 1][1] : base
        const dip = Math.max(y, py) + h * 0.10
        g.bezierCurveTo(X(mix(px, x, 0.28)), mix(py, dip, 0.3) + lift - h * 0.16, X(mix(px, x, 0.62)), Math.min(y, py) + lift - h * 0.14, X(x), y + lift)
      }
      g.bezierCurveTo(X(cx + w * 0.54), base - h * 0.16 + lift, X(cx + w * 0.56), base + drop * 0.4, X(cx + w * 0.64), base + drop)
      g.bezierCurveTo(X(cx + w * 0.34), base + h * flat + drop, X(cx + w * 0.10), base + h * flat * 0.35 + drop, X(cx - w * 0.12), base + h * flat * 0.9 + drop)
      g.bezierCurveTo(X(cx - w * 0.34), base + h * flat * 1.15 + drop, X(cx - w * 0.48), base + h * 0.05 + drop, X(cx - w * 0.60), base + drop)
      g.closePath()
    }
    for (const turn of [0, -canvas.width, canvas.width]) {
      if (cx + turn + w < 0 || cx + turn - w > canvas.width) continue
      g.save(); g.translate(turn, 0)
      const body = g.createLinearGradient(0, base - h, 0, base + h * flat)
      body.addColorStop(0, 'rgb(225,150,0)'); body.addColorStop(0.55, 'rgb(120,40,0)'); body.addColorStop(1, 'rgb(20,0,0)')
      path(0, 1, 0); g.fillStyle = body; g.fill()
      g.save(); g.clip()
      // Inside, two calmer shapes: a shadow belly and a lit shoulder on the side of the sun.
      path(h * 0.34, 0.90, h * 0.10); g.fillStyle = 'rgba(70,0,0,0.60)'; g.fill()
      path(h * 0.62, 0.74, h * 0.12); g.fillStyle = 'rgba(25,0,0,0.55)'; g.fill()
      g.lineWidth = Math.max(3, h * 0.085); const rim = g.createLinearGradient(0, base - h, 0, base + h * flat * 0.4); rim.addColorStop(0, 'rgba(255,255,0,0.75)'); rim.addColorStop(0.6, 'rgba(255,220,0,0.35)'); rim.addColorStop(1, 'rgba(255,200,0,0)'); g.strokeStyle = rim
      path(0, 1, 0); g.stroke()
      g.restore(); g.restore()
    }
  }
  for (let i = 0; i < count; i++) {
    const w = random.between(...wide), h = w * random.between(...tall)
    const base = mix(rows * 0.20, rows * 0.93, random() ** 0.8)
    puff((i + random.between(0.1, 0.9)) / count * canvas.width, base, w, Math.min(h, base * 0.9))
  }
  const texture = new CanvasTexture(canvas)
  texture.wrapS = RepeatWrapping; texture.wrapT = ClampToEdgeWrapping
  texture.minFilter = LinearMipmapLinearFilter; texture.magFilter = LinearFilter; texture.anisotropy = 4
  return texture
}

export class Sky {
  constructor() {
    this.low = clouds(11, { rows: 384, wide: [200, 620], tall: [0.16, 0.30], count: 17, flat: 0.16 })
    this.high = clouds(29, { rows: 768, wide: [420, 1150], tall: [0.13, 0.22], count: 12, flat: 0.30 })
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.material = new ShaderMaterial({ side: DoubleSide, depthTest: false, depthWrite: false, uniforms: { ...light, uLow: { value: this.low }, uHigh: { value: this.high } },
      vertexShader: 'varying vec3 vWay; void main(){ vWay = transpose( mat3( viewMatrix ) ) * vec3( position.x / projectionMatrix[ 0 ][ 0 ], position.y / projectionMatrix[ 1 ][ 1 ], -1.0 ); gl_Position = vec4( position.xy, 1.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        varying vec3 vWay; uniform sampler2D uLow, uHigh; uniform float uTime;
        ${SKY}
        vec3 cloud( vec4 t, vec3 behind, vec3 d, float near ) {
          float s = max( dot( normalize( d.xz ), normalize( uSunSpot.xz ) ), 0.0 );
          vec3 belly = mix( vec3( 0.105, 0.060, 0.175 ), vec3( 0.52, 0.17, 0.20 ), s * s );
          vec3 top = mix( vec3( 0.42, 0.20, 0.33 ), vec3( 1.10, 0.52, 0.30 ), s );
          vec3 c = mix( belly, top, smoothstep( 0.05, 0.9, t.r ) );
          c += vec3( 1.15, 0.62, 0.30 ) * t.g * t.a * ( 0.10 + 0.75 * pow( s, 3.0 ) );
          return mix( behind, mix( behind, c, near ), t.a );
        }
        void main() {
          vec3 d = normalize( vWay );
          vec3 up = vec3( d.x, abs( d.y ), d.z );
          vec3 c = skyAt( up );
          float round = atan( d.x, -d.z ) / 6.2831853;
          float tall = asin( clamp( up.y, 0.0, 1.0 ) );
          // A few stars where the night comes from.
          vec2 cell = vec2( round * 210.0, tall * 34.0 ), id = floor( cell );
          float pick = fract( sin( dot( id, vec2( 41.3, 289.1 ) ) ) * 43758.5 );
          vec2 spot = fract( cell ) - 0.5 - 0.3 * vec2( fract( pick * 91.0 ) - 0.5, fract( pick * 57.0 ) - 0.5 );
          c += vec3( 1.0, 0.92, 0.85 ) * step( 0.93, pick ) * smoothstep( 0.10, 0.02, length( spot * vec2( 1.0, 1.0 ) ) ) * smoothstep( 0.20, 0.45, tall ) * smoothstep( 0.5, -0.4, dot( normalize( d.xz ), normalize( uSunSpot.xz ) ) ) * ( 0.5 + 0.3 * sin( uTime * 2.0 + pick * 300.0 ) );
          // The sun: large, soft, flat as in a picture book.
          float away = acos( clamp( dot( up, uSunSpot ), -1.0, 1.0 ) );
          float disc = smoothstep( 0.0790, 0.0765, away );
          vec3 sun = mix( vec3( 1.9, 1.02, 0.42 ), vec3( 2.1, 1.50, 0.78 ), smoothstep( -0.07, 0.07, up.y - uSunSpot.y ) );
          c += vec3( 0.9, 0.42, 0.14 ) * exp( -max( away - 0.077, 0.0 ) * 10.0 ) * 0.42;
          c = mix( c, sun, disc );
          vec4 a = texture2D( uHigh, vec2( round + 0.11 + uTime * 0.00022, ( tall - 0.115 ) / 0.52 ) );
          a *= step( 0.115, tall ) * step( tall, 0.63 );
          c = cloud( vec4( a.rgb, a.a ), c, d, 0.80 );
          vec4 b = texture2D( uLow, vec2( round * 2.0 + 0.315 + uTime * 0.0004, ( tall - 0.004 ) / 0.155 ) );
          b *= step( 0.004, tall ) * step( tall, 0.159 );
          c = cloud( vec4( b.rgb, b.a ), c, d, 0.62 );
          // Far islands as two rows of cut paper on the horizon.
          float r1 = 0.016 + 0.012 * sin( round * 61.0 + 1.0 ) + 0.008 * sin( round * 143.0 ) + 0.004 * sin( round * 377.0 );
          float r2 = 0.006 + 0.010 * sin( round * 88.0 + 4.0 ) + 0.005 * sin( round * 231.0 + 2.0 );
          c = mix( c, mix( skyAt( normalize( vec3( d.x, 0.02, d.z ) ) ), vec3( 0.30, 0.15, 0.30 ), 0.34 ), smoothstep( 0.0012, -0.0012, tall - r1 ) );
          c = mix( c, mix( skyAt( normalize( vec3( d.x, 0.02, d.z ) ) ), vec3( 0.20, 0.11, 0.27 ), 0.55 ), smoothstep( 0.0012, -0.0012, tall - r2 ) );
          gl_FragColor = vec4( c, 1.0 );
        }` })
    this.mesh = new Mesh(geometry, this.material)
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -100
  }
  close() { this.low.dispose(); this.high.dispose(); this.material.dispose(); this.mesh.geometry.dispose() }
}
