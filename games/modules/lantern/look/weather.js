// Rain and lightning. Rain is a few long streaks: fine rain is only noise once the picture has been through a video.
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial, Vector3 } from '../../../painting/three.js'
import { aim, light } from '../../../painting/light.js'
import { PLACES, standard } from '../../../painting/mood.js'
import { clamp, randomFrom, smooth } from '../../../painting/mold.js'

const DROPS = 150
export class Weather {
  constructor({ steady = false } = {}) {
    this.steady = steady
    const g = new BufferGeometry(), corner = new Float32Array(DROPS * 12), seed = new Float32Array(DROPS * 12), index = [], random = randomFrom(21)
    for (let i = 0; i < DROPS; i++) { const s = [random(), random(), random()]; for (let k = 0; k < 4; k++) { corner.set([k === 1 || k === 2 ? 1 : -1, k > 1 ? 1 : 0, 0], i * 12 + k * 3); seed.set(s, i * 12 + k * 3) } index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3) }
    g.setAttribute('position', new BufferAttribute(corner, 3)); g.setAttribute('aSeed', new BufferAttribute(seed, 3)); g.setIndex(index)
    this.rain = new Mesh(g, new ShaderMaterial({ transparent: true, depthWrite: false, side: DoubleSide, uniforms: { ...light, uOn: { value: 0 }, uGoing: { value: new Vector3() }, uEye: { value: new Vector3() } },
      vertexShader: /* glsl */`
        attribute vec3 aSeed; uniform vec3 uGoing, uEye; uniform vec4 uWind; uniform float uTime, uOn; varying float vA, vAlong;
        void main() {
          vec3 room = vec3( 17.0, 10.0, 24.0 ), fall = vec3( uWind.x * 5.5, -17.0 - 4.0 * aSeed.x, uWind.y * 4.0 );
          vec3 p = mod( aSeed * room + fall * uTime - uEye, room ) - room * vec3( 0.5, 0.5, 1.0 ); p.z += 1.0;
          vec3 way = ( fall - uGoing ) * 0.050, at = uEye + p;
          vec3 a = ( viewMatrix * vec4( at, 1.0 ) ).xyz, b = ( viewMatrix * vec4( at - way, 1.0 ) ).xyz, e = mix( a, b, position.y );
          vec2 side = normalize( ( b.xy / max( -b.z, 0.3 ) - a.xy / max( -a.z, 0.3 ) ).yx * vec2( -1.0, 1.0 ) + 1e-5 );
          float far = -a.z; e.xy += side * position.x * ( 0.0055 + far * 0.00115 );
          vA = smoothstep( 1.6, 3.6, far ) * smoothstep( 24.0, 14.0, far ) * step( fract( aSeed.z * 7.3 ), uOn ); vAlong = position.y;
          gl_Position = projectionMatrix * vec4( e, 1.0 ); if ( a.z > -1.0 || b.z > -1.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
        }`,
      fragmentShader: 'varying float vA, vAlong; uniform vec3 uFoam; uniform vec4 uBolt; void main() { gl_FragColor = vec4( uFoam * ( 0.78 + 0.5 * uBolt.w ), vA * 0.30 * ( 1.0 - vAlong ) * smoothstep( 0.0, 0.12, vAlong ) ); }' }))
    this.rain.frustumCulled = false; this.rain.renderOrder = 7
    // When lightning strikes, by distance: first as the storm opens, then around the wave, then further and further away.
    const r = randomFrom(5); this.bolts = []
    for (const [d, side, power] of [[462, -24, 1], [528, -34, 1], [562, -6, 0.8], [606, 20, 0.9], [652, -28, 0.75], [700, 6, 0.55], [748, -40, 0.35]]) this.bolts.push({ d, way: aim(side + r.between(-3, 3), 24), power })
    this.struck = [null, null]
  }
  // Two beats and a fade: bright enough to throw light on everything, short of a flash over the whole picture, and never more than two beats in a second.
  step(index, here, time) {
    const spot = standard(here), last = this.struck[index], due = this.bolts.findLast(one => one.d <= spot && one.d > spot - 12)
    if (due && last?.one !== due) this.struck[index] = { one: due, at: time }
    if (here < PLACES.storm - 40) this.struck[index] = null
  }
  bright(index, time) {
    const one = this.struck[index]; if (!one) return [null, 0]
    const t = time - one.at, soft = this.steady
    const k = soft ? 0.30 * smooth(0, 0.35, t) * (1 - smooth(0.35, 1.4, t)) : Math.max(smooth(0, 0.03, t) * (1 - smooth(0.05, 0.13, t)), 0.8 * smooth(0.13, 0.17, t) * (1 - clamp((t - 0.17) / 0.42)) ** 1.6)
    return [one.one.way, k * one.one.power]
  }
  show(index, eye, going, time, on) {
    const u = this.rain.material.uniforms, [way, k] = this.bright(index, time)
    this.rain.visible = on > 0.02; u.uOn.value = on * (this.steady ? 0.5 : 1); u.uEye.value.copy(eye); u.uGoing.value.copy(going)
    if (way) light.uBolt.value.set(way.x, way.y, way.z, k); else light.uBolt.value.w = 0
  }
  close() { this.rain.geometry.dispose(); this.rain.material.dispose() }
}
