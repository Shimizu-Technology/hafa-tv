// A place of light on the boards for each player while they look for it, and two golden flags where the best run of the evening ended.
import { AdditiveBlending, Group, Mesh, PlaneGeometry, ShaderMaterial } from '../../../painting/three.js'
import { light, paint } from '../../../painting/light.js'
import { HALF, PAINT as C } from '../../../painting/pier.js'
import { Mold, lump, rod, sheet } from '../../../painting/mold.js'
import { PLACES } from '../../../painting/mood.js'

export class Spots {
  constructor(road) {
    this.road = road; this.group = new Group()
    this.ring = new Mesh(new PlaneGeometry(2.3, 2.3).rotateX(-Math.PI / 2), new ShaderMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTime: light.uTime, uHello: { value: 9 } }, vertexShader: 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: 'varying vec2 vUv; uniform float uTime, uHello; void main() { float d = length( vUv ), beat = 0.5 + 0.5 * sin( uTime * 2.6 ); float band = smoothstep( 0.07, 0.0, abs( d - 0.80 ) ) + 0.5 * smoothstep( 0.04, 0.0, abs( d - 0.62 - 0.05 * beat ) ), pool = smoothstep( 0.82, 0.1, d ) * ( 0.16 + 0.10 * beat ); float hey = exp( -uHello * 1.9 ), wave = smoothstep( 0.10, 0.0, abs( d - 0.15 - uHello * 1.5 ) ) * step( d, 0.97 ); gl_FragColor = vec4( vec3( 1.5, 0.92, 0.34 ) * ( band * ( 0.9 + 1.3 * hey ) + pool * ( 1.0 + 2.4 * hey ) + wave * hey ) * smoothstep( 1.0, 0.96, d ), 1.0 ); }' }))
    this.ring.renderOrder = 6; this.ring2 = new Mesh(this.ring.geometry, this.ring.material.clone()); this.ring2.material.uniforms.uTime = light.uTime; this.ring2.renderOrder = 6; this.ring2.frustumCulled = false
    const m = new Mold(), gold = C.gold.map(one => one * 1.25)
    for (const s of [-1, 1]) {
      m.push(s * (HALF + 0.12), 0, 0)
      m.add(rod([[0, -0.4, 0], [0, 1.6, 0], [s * 0.04, 3.1, 0]], t => 0.055 - t * 0.02, 8, 5), C.cream); m.add(lump(0.10, 0.10, 0.10, { round: 9, tall: 6 }), gold, { at: [s * 0.04, 3.14, 0], glow: 0.5 })
      for (const flip of [false, true]) m.add(sheet((u, v) => [s * (0.04 + u * 1.0 * (1 - Math.abs(v - 0.5) * 0.0)), 3.0 - v * 0.62 * (1 - u * 0.75) - u * 0.16, 0.05 * Math.sin(u * 6) + (flip ? 0.005 : 0)], 7, 2, { flip: flip === s > 0 }), gold, { glow: 0.45, sway: p => Math.abs(p[0]) * 0.12 })
      m.pop()
    }
    this.flag = new Mesh(m.pour(), paint({ fx: true, key: 'flag' })); this.group.add(this.ring, this.ring2, this.flag); this.ring2.visible = this.ring.visible = this.flag.visible = false; this.ring.frustumCulled = this.flag.frustumCulled = false
  }
  // `hello`: for each ring how many seconds ago somebody stepped into it.
  show(title, best, at, here, clock, x, hello = [9, 9]) {
    this.ring.material.uniforms.uHello.value = Math.min(hello[0], 9); this.ring2.material.uniforms.uHello.value = Math.min(hello[1], 9)
    this.ring.visible = title > 0; this.ring2.visible = title > 1; this.ring2.position.set(at.x + x + 1.55, at.y + 0.035, at.z); this.ring.position.set(at.x + x, at.y + 0.035, at.z)
    const on = !title && best > 20 && best < PLACES.goal - 7 && best > here - 6 && best < here + 90, { roadAt, grade } = this.road
    this.flag.visible = on; if (on) { this.flag.position.set(roadAt(best), grade(best), -best); this.flag.rotation.y = -Math.atan2(roadAt(best + 1) - roadAt(best - 1), 2) }
  }
  close() { for (const one of this.group.children) { one.geometry.dispose(); one.material.dispose() } }
}
