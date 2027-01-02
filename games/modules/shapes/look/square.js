// Where it's played: the end of Market Pier on a warm evening, the same world as Lantern Run. The walls come down the middle of the boards.
import { DirectionalLight, Group, Mesh } from '../../../painting/three.js'
import { boat, islet } from '../../../painting/shore.js'
import { light } from '../../../painting/light.js'
import { LEVEL } from '../../../painting/mood.js'
import { Mold, randomFrom } from '../../../painting/mold.js'
import { PAINT as C, Pier } from '../../../painting/pier.js'
import { Sea } from '../../../painting/sea.js'
import { Sky } from '../../../painting/sky.js'

const ROAD = { roadAt: () => 0, grade: () => 0 }

export class Square {
  constructor({ wood, boards, width, height }) {
    this.group = new Group(); this.sky = new Sky(); this.sky.mesh.layers.enable(1)
    const pier = new Pier(ROAD, { from: -12, to: 74, seed: 12 }), random = randomFrom(5), shores = []
    const put = (mold, material, solid) => { if (mold.empty) return; const mesh = new Mesh(mold.pour(), material); mesh.castShadow = solid; mesh.receiveShadow = true; if (solid) mesh.layers.enable(1); this.group.add(mesh) }
    for (const { mold, deck, back } of pier.molds.values()) { put(mold, wood, true); put(deck, boards, false); put(back, wood, false) }
    for (const [x, z, size, tall, palms] of [[-27, -58, 10, 4.2, 5], [24, -74, 9, 3.2, 4], [-52, -120, 16, 7, 6], [46, -130, 14, 5.5, 5], [-15, -150, 9, 3, 3]]) { const m = new Mold(); shores.push(islet(m, x, z, size, tall, random, palms)); put(m, wood, true) }
    const kinds = [boat('sloop', [C.plum, C.gold, C.gold], random), boat('canoe', [C.teal, C.cream, C.gold], random), boat('sloop', [C.indigo, C.cream, C.teal], random)]
    this.kinds = kinds
    this.boats = [[-9.5, -19, 0, 0.5], [10.5, -24, 2, -0.4], [-14, -40, 1, 0.9], [13, -47, 1, 0.3], [-22, -74, 2, -0.3], [17, -96, 0, 0.5]].map(([x, z, kind, turn], i) => {
      const mesh = new Mesh(kinds[kind], wood); mesh.position.set(x, LEVEL + 0.28, z); mesh.rotation.y = turn; mesh.castShadow = mesh.receiveShadow = true; mesh.layers.enable(1); mesh.userData = { turn, seed: i * 1.9 }; this.group.add(mesh); return mesh
    })
    this.sea = new Sea({ shores, posts: pier.posts, width, height })
    const sun = this.sun = new DirectionalLight('#ffffff', 1)
    sun.castShadow = true; sun.layers.enable(1); sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 2.4; sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03
    Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 8, bottom: -8, near: 1, far: 70 })
    this.group.add(this.sky.mesh, this.sea.mesh, sun, sun.target)
  }
  show(gl, scene, camera, clock) {
    const { sun } = this
    for (const one of this.boats) { const { turn, seed } = one.userData; one.position.y = LEVEL + 0.28 + 0.07 * Math.sin(clock * 1.1 + seed); one.rotation.set(0.035 * Math.sin(clock * 0.9 + seed * 2), turn + 0.05 * Math.sin(clock * 0.4 + seed), 0.07 * Math.sin(clock * 0.8 + seed)) }
    sun.target.position.set(0, 0, -5); sun.position.copy(light.uSunDir.value).multiplyScalar(35).add(sun.target.position)
    scene.updateMatrixWorld()
    this.sea.place(camera, 0, 1); this.sea.reflect(gl, scene, camera)
  }
  close() { for (const mesh of this.group.children) mesh.geometry?.dispose(); this.sea.close(); this.sky.close(); this.sun.dispose() }
}
