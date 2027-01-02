// What floats in the Mangrove Cut: shafts of light that stand between the trees, and fireflies.
import { AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, ShaderMaterial, Vector3 } from '../../../painting/three.js'
import { aim, light } from '../../../painting/light.js'
import { PLACES } from '../../../painting/mood.js'
import { randomFrom, smooth } from '../../../painting/mold.js'

const FLIES = 90
export class LeafLight {
  constructor(shafts) {
    this.group = new Group()
    const quads = (count, own, wide) => { const g = new BufferGeometry(), at = new Float32Array(count * 12), all = new Float32Array(count * 4 * wide), index = []; for (let i = 0; i < count; i++) { const one = own(i); for (let k = 0; k < 4; k++) { at.set([k === 1 || k === 2 ? 1 : -1, k > 1 ? 1 : 0, 0], i * 12 + k * 3); all.set(one, (i * 4 + k) * wide) } index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3) } g.setAttribute('position', new BufferAttribute(at, 3)); g.setIndex(index); return [g, all] }
    const [g, all] = quads(shafts.length, i => shafts[i], 6), foot = new Float32Array(shafts.length * 12), look = new Float32Array(shafts.length * 12)
    for (let i = 0; i < shafts.length * 4; i++) { foot.set(all.subarray(i * 6, i * 6 + 3), i * 3); look.set(all.subarray(i * 6 + 3, i * 6 + 6), i * 3) }
    g.setAttribute('aFoot', new BufferAttribute(foot, 3)); g.setAttribute('aLook', new BufferAttribute(look, 3))
    this.on = { value: 0 }
    this.shafts = new Mesh(g, new ShaderMaterial({ transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending, uniforms: { uTime: light.uTime, uOn: this.on, uBend: light.uBend, uWay: { value: aim(42, 62) } },
      vertexShader: /* glsl */`attribute vec3 aFoot, aLook; uniform vec3 uWay; uniform vec4 uBend; uniform float uTime, uOn; varying vec2 vUv; varying float vA;
        void main() { vec3 a = aFoot - uWay * 2.6, p = a + uWay * position.y * 13.5, eye = cameraPosition - p; vec3 side = normalize( cross( uWay, eye ) );
          p += side * position.x * aLook.x * ( 1.15 - 0.35 * position.y ); vUv = position.xy; float far = length( aFoot.xz - cameraPosition.xz );
          vA = uOn * aLook.y * ( 0.75 + 0.25 * sin( uTime * 0.5 + aLook.z * 20.0 ) ) * smoothstep( 3.0, 9.0, far ) * smoothstep( 85.0, 45.0, far );
          float along = -aFoot.z - uBend.w; vA *= mix( 1.0, smoothstep( 1.6, 4.2, abs( aFoot.x - ( uBend.x + uBend.y * along + uBend.z * along * along ) ) ), 0.85 * smoothstep( 60.0, 40.0, far ) ); /* Over the boards it stays clear: that is where one has to read what comes. */ gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 ); }`,
      fragmentShader: /* glsl */`varying vec2 vUv; varying float vA; uniform float uTime; void main() { float w = max( 1.0 - abs( vUv.x ), 0.0 ), lines = 0.72 + 0.28 * sin( vUv.x * 9.0 + 2.0 * sin( vUv.x * 4.0 ) + uTime * 0.3 );
          gl_FragColor = vec4( vec3( 1.0, 0.66, 0.20 ) * vA * lines * smoothstep( 0.0, 0.55, w ) * smoothstep( 0.0, 0.25, vUv.y ) * smoothstep( 1.0, 0.35, vUv.y ) * 0.55, 1.0 ); }` }))
    const random = randomFrom(17), [f, seeds] = quads(FLIES, () => [random(), random(), random()], 3)
    f.setAttribute('aSeed', new BufferAttribute(seeds, 3))
    this.flies = new Mesh(f, new ShaderMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTime: light.uTime, uOn: this.on, uEye: { value: new Vector3() } },
      vertexShader: /* glsl */`attribute vec3 aSeed; uniform vec3 uEye; uniform float uTime, uOn; varying vec2 vUv; varying float vA;
        void main() { vec3 room = vec3( 20.0, 6.5, 46.0 ), drift = vec3( sin( uTime * 0.7 + aSeed.y * 40.0 ), 0.6 * sin( uTime * 1.1 + aSeed.x * 50.0 ), cos( uTime * 0.6 + aSeed.z * 30.0 ) ) * 0.8;
          vec3 p = mod( aSeed * room + drift - uEye, room ) - room * vec3( 0.5, 0.32, 1.0 ); vec4 e = viewMatrix * vec4( uEye + p, 1.0 ); float far = -e.z;
          vA = uOn * smoothstep( 1.5, 4.0, far ) * smoothstep( 46.0, 30.0, far ) * pow( 0.5 + 0.5 * sin( uTime * 2.3 + aSeed.x * 90.0 ), 1.5 ); vUv = vec2( position.x, position.y * 2.0 - 1.0 ); e.xy += vUv * ( 0.075 + far * 0.0042 ); gl_Position = projectionMatrix * e; }`,
      fragmentShader: 'varying vec2 vUv; varying float vA; void main() { float d = length( vUv ); gl_FragColor = vec4( vec3( 1.05, 1.30, 0.36 ) * vA * ( 0.42 * pow( max( 1.0 - d, 0.0 ), 2.0 ) + smoothstep( 0.32, 0.12, d ) ), 1.0 ); }' }))
    for (const one of [this.shafts, this.flies]) { one.frustumCulled = false; one.renderOrder = 6; this.group.add(one) }
  }
  show(here, eye) {
    this.on.value = smooth(PLACES.grove - 30, PLACES.grove + 12, here) * (1 - smooth(PLACES.storm - 40, PLACES.storm - 8, here)); this.group.visible = this.on.value > 0.01
    this.flies.material.uniforms.uEye.value.copy(eye)
  }
  close() { for (const one of this.group.children) { one.geometry.dispose(); one.material.dispose() } }
}
