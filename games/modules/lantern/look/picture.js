// From the scene to the finished picture: drawn in high range, soft glow around what is truly bright, sun shafts, then the colour grade.
import { BufferAttribute, BufferGeometry, Color, HalfFloatType, LinearFilter, LinearSRGBColorSpace, Mesh, NoBlending, NoToneMapping, OrthographicCamera, PCFShadowMap, RGBAFormat, Scene,
  ShaderMaterial, Vector2, Vector4, WebGLRenderer, WebGLRenderTarget } from './three.js'

const FULL = 'varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }'
const pass = (fragmentShader, uniforms) => new ShaderMaterial({ vertexShader: FULL, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false })

const DOWN = /* glsl */`
  varying vec2 vUv; uniform sampler2D uFrom; uniform vec2 uTexel; uniform float uCut;
  vec3 get( vec2 o ) { return min( texture2D( uFrom, vUv + o * uTexel ).rgb, vec3( 9.0 ) ); }
  void main() {
    vec3 c = get( vec2( 0.0 ) ) * 0.25;
    c += ( get( vec2( -1.0, -1.0 ) ) + get( vec2( 1.0, -1.0 ) ) + get( vec2( -1.0, 1.0 ) ) + get( vec2( 1.0, 1.0 ) ) ) * 0.125;
    c += ( get( vec2( 2.0, 0.0 ) ) + get( vec2( -2.0, 0.0 ) ) + get( vec2( 0.0, 2.0 ) ) + get( vec2( 0.0, -2.0 ) ) ) * 0.0625;
    if ( uCut > 0.0 ) { float l = max( c.r, max( c.g, c.b ) ); c *= smoothstep( uCut, uCut + 0.9, l ); }
    gl_FragColor = vec4( c, 1.0 );
  }`
const UP = /* glsl */`
  varying vec2 vUv; uniform sampler2D uFrom, uSame; uniform vec2 uTexel; uniform float uAmount;
  void main() {
    vec3 c = vec3( 0.0 );
    for ( int x = -1; x <= 1; x ++ ) for ( int y = -1; y <= 1; y ++ ) c += texture2D( uFrom, vUv + vec2( float( x ), float( y ) ) * uTexel ).rgb * ( x == 0 ? 2.0 : 1.0 ) * ( y == 0 ? 2.0 : 1.0 );
    gl_FragColor = vec4( texture2D( uSame, vUv ).rgb + c / 16.0 * uAmount, 1.0 );
  }`
const SHAFTS = /* glsl */`
  varying vec2 vUv; uniform sampler2D uFrom; uniform vec2 uSun; uniform float uOn;
  void main() {
    vec3 c = vec3( 0.0 ); vec2 way = ( uSun - vUv ) * 0.82 / 18.0; vec2 p = vUv; float w = 1.0, all = 0.0;
    for ( int i = 0; i < 18; i ++ ) { c += min( texture2D( uFrom, clamp( p, 0.001, 0.999 ) ).rgb, vec3( 2.2 ) ) * w; all += w; w *= 0.93; p += way; }
    gl_FragColor = vec4( c / all * uOn, 1.0 );
  }`
const LAST = /* glsl */`
  varying vec2 vUv; uniform sampler2D uScene, uBloom, uShafts; uniform float uTime, uGlowing, uGrey, uDim, uShaft, uSplit; uniform vec3 uFlash; uniform vec4 uPart, uLens;
  vec3 shoulder( vec3 c ) { vec3 over = max( c - 0.62, 0.0 ); return min( c, 0.62 ) + 0.38 * ( 1.0 - exp( -over / 0.52 ) ); }
  void main() {
    vec2 at = vUv; float shine = 0.0;
    if ( uLens.x + uLens.y > 0.01 ) { // The sea has struck the lens: water runs down it in streaks that bend the picture. Only at the sides and above, never over the lanes.
      float half2 = uLens.z > 1.5 ? step( 0.5, vUv.x ) : 0.0, much = half2 > 0.5 ? uLens.y : uLens.x; vec2 p = uLens.z > 1.5 ? vec2( fract( vUv.x * 2.0 ), vUv.y ) : vUv;
      float wide = uLens.z > 1.5 ? 11.0 : 20.0, aside = smoothstep( 0.20, 0.44, abs( p.x - 0.5 ) ) * smoothstep( 0.20, 0.55, p.y );
      if ( aside * much > 0.005 ) for ( int i = 0; i < 2; i ++ ) {
        float f = float( i ), x = p.x * wide * ( 1.0 + 0.7 * f ) + uLens.w * 3.7 + 0.30 * sin( p.y * 9.0 + f * 2.0 + floor( p.x * wide ) ) + 0.10 * sin( p.y * 31.0 ), one = floor( x ), a = fract( sin( one * 12.99 + f * 4.1 + uLens.w ) * 43758.5 ), b = fract( a * 57.31 );
        float top = 1.15 - ( 1.0 - much ) * ( 0.5 + 1.2 * a ), tall = 0.16 + 0.34 * b, along = clamp( ( p.y - top + tall ) / tall, 0.0, 1.0 ), inside = smoothstep( top - tall, top - tall * 0.82, p.y ) * smoothstep( top, top - tall * 0.30, p.y ) * step( 0.45, b );
        float thick = mix( 0.46, 0.10, along ) * ( 0.5 + 0.5 * a ), side = ( fract( x ) - 0.5 ) / thick, l = side * side + pow( max( 0.12 - along, 0.0 ) / 0.12, 2.0 );
        float film = inside * smoothstep( 1.0, 0.45, l ) * ( 1.0 - along * along ) * aside * smoothstep( 0.0, 0.35, much );
        at.x -= side * film * 0.0042; at.y += film * 0.012; shine += film * ( 0.035 + 0.05 * smoothstep( 0.2, 0.9, -side ) );
      }
    }
    vec3 c = texture2D( uScene, at ).rgb + shine;
    c += texture2D( uBloom, vUv ).rgb * uGlowing;
    c += texture2D( uShafts, vUv ).rgb * uShaft * vec3( 1.0, 0.78, 0.55 );
    c = mix( c, c * vec3( 0.72, 0.42, 0.46 ), uDim );
    c += uFlash;
    float l = dot( c, vec3( 0.25, 0.62, 0.13 ) );
    c = mix( vec3( l ), c, 1.10 );
    // Strong colours keep their hue when they get bright, instead of burning to lemon or paper.
    float top = max( c.r, max( c.g, c.b ) );
    vec3 kept = c * ( shoulder( vec3( top ) ).x / max( top, 1e-4 ) );
    c = mix( shoulder( max( c, 0.0 ) ), kept, 0.55 );
    // Shadows lean to plum, lights to cream. No pixel is ever a dead black or a paper white.
    l = dot( c, vec3( 0.25, 0.62, 0.13 ) );
    c = c * vec3( 0.985, 0.972, 0.965 ) + vec3( 0.0085, 0.0045, 0.0145 ) * ( 1.0 - l );
    vec2 q = ( vUv - 0.5 ) * vec2( 1.0, 0.9 );
    c *= mix( vec3( 1.0 ), vec3( 0.70, 0.58, 0.72 ), smoothstep( 0.30, 0.78, length( q ) ) * 0.62 );
    c = mix( c, vec3( l ), uGrey );
    c = mix( c * 12.92, 1.055 * pow( max( c, vec3( 0.0 ) ), vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) );
    c += ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) / 255.0;
    gl_FragColor = vec4( c, 1.0 );
  }`

export class Picture {
  constructor(canvas, { width, height, samples = 4 }) {
    const gl = this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false })
    gl.setPixelRatio(1); gl.setSize(width, height, false)
    gl.toneMapping = NoToneMapping; gl.outputColorSpace = LinearSRGBColorSpace
    gl.shadowMap.enabled = true; gl.shadowMap.type = PCFShadowMap; gl.shadowMap.autoUpdate = false
    gl.autoClear = false; gl.info.autoReset = false
    this.size = [width, height]
    const target = (w, h, more = {}) => new WebGLRenderTarget(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, generateMipmaps: false, ...more })
    this.main = target(width, height, { samples, depthBuffer: true })
    this.down = [2, 4, 8, 16, 32, 64].map(k => target(width / k, height / k))
    this.up = [2, 4, 8, 16, 32].map(k => target(width / k, height / k))
    this.rays = target(width / 4, height / 4)
    const at = value => ({ value })
    this.downs = pass(DOWN, { uFrom: at(null), uTexel: at(new Vector2()), uCut: at(0) })
    this.ups = pass(UP, { uFrom: at(null), uSame: at(null), uTexel: at(new Vector2()), uAmount: at(1) })
    this.shafts = pass(SHAFTS, { uFrom: at(null), uSun: at(new Vector2()), uOn: at(0) })
    this.last = pass(LAST, { uScene: at(this.main.texture), uBloom: at(this.up[0].texture), uShafts: at(this.rays.texture), uTime: at(0), uGlowing: at(0.20), uShaft: at(0.16), uGrey: at(0), uDim: at(0), uSplit: at(0), uFlash: at(new Color(0, 0, 0)), uPart: at(new Vector4()), uLens: at(new Vector4()) })
    const triangle = new BufferGeometry()
    triangle.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.quad = new Mesh(triangle, this.last); this.quad.frustumCulled = false
    this.flat = new Scene(); this.flat.add(this.quad)
    this.eye = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  }
  run(material, to) { this.quad.material = material; this.renderer.setRenderTarget(to); this.renderer.render(this.flat, this.eye) }
  // `sun` is where the disc is on the picture (0 to 1), or null when it is behind us.
  finish(sun, to = null) {
    const { downs, ups, down, up } = this
    for (let i = 0; i < down.length; i++) {
      const from = i ? down[i - 1] : this.main
      downs.uniforms.uFrom.value = from.texture; downs.uniforms.uTexel.value.set(1 / from.width, 1 / from.height); downs.uniforms.uCut.value = i ? 0 : 0.80
      this.run(downs, down[i])
    }
    for (let i = up.length - 1; i >= 0; i--) {
      const from = i === up.length - 1 ? down[i + 1] : up[i + 1]
      ups.uniforms.uFrom.value = from.texture; ups.uniforms.uSame.value = down[i].texture; ups.uniforms.uTexel.value.set(1 / from.width, 1 / from.height); ups.uniforms.uAmount.value = 0.92
      this.run(ups, up[i])
    }
    this.shafts.uniforms.uFrom.value = down[2].texture
    this.shafts.uniforms.uOn.value = sun ? 1 : 0
    if (sun) this.shafts.uniforms.uSun.value.set(sun.x, sun.y)
    this.run(this.shafts, this.rays)
    this.run(this.last, to)
  }
  close() {
    for (const one of [this.main, this.rays, ...this.down, ...this.up]) one.dispose()
    for (const one of [this.downs, this.ups, this.shafts, this.last]) one.dispose()
    this.quad.geometry.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss() // The memory of the graphics chip goes back now, not whenever the page is tidied up.
  }
}
