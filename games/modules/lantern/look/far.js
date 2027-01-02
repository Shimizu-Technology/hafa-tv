// What lies around the pier: islets with palms, boats at their moorings, a village on stilts with its lamps lit, and the tower at the end of it all.
import { TOWER, lanternTower } from './tower.js'
import { Group, Mesh } from '../../../painting/three.js'
import { Mold, box, lump, mix, randomFrom, shade, sheet, smooth } from '../../../painting/mold.js'
import { PAINT as C } from '../../../painting/pier.js'
import { LEVEL, PLACES, levelAt, real } from '../../../painting/mood.js'
import { light } from '../../../painting/light.js'
import { swell } from '../../../painting/sea.js'
import { boat, hut, islet } from '../../../painting/shore.js'

const roadAhead = (road, d) => road.roadAt(d)

export class Far {
  constructor(road, material, { seed = 23, more = [] } = {}) {
    const random = randomFrom(seed), { roadAt } = road
    this.road = road; this.group = new Group(); this.boats = []; this.shores = []; this.molds = [...more]
    const spots = [] // [distance, x, size, height, palms]: chosen one by one, as in a picture.
    spots.push([38, -25, 8.5, 2.6, 4], [66, 27, 10, 4.4, 5], [104, -38, 15, 7.5, 6], [133, 21, 6.5, 2.0, 3], [158, -22, 7.0, 2.4, 3], [178, 40, 15, 6.0, 6], [214, -33, 12, 5.5, 5])
    for (const [spot, x, size, tall, palms] of spots) {
      const m = new Mold(), d = real(spot)
      this.shores.push(islet(m, roadAt(d) + x, -d, size, tall, random, palms))
      this.molds.push(m)
    }
    // The village on stilts stands left of the pier, where the sky is already dark and its windows count.
    for (const [spot, x, count] of [[84, -19, 4], [122, 30, 3]]) {
      const m = new Mold(), d = real(spot)
      for (let i = 0; i < count; i++) {
        m.push(roadAt(d) + x + random.between(-1, 1) * 2 + (i % 2) * 4 * Math.sign(x), 0.05 + random.between(-0.3, 0.3), -d - i * 5.6, random.between(-0.4, 0.4), 0, 0, random.between(0.95, 1.35)); hut(m, random, { wide: random.between(2.3, 3.1) }); m.pop()
        if (i) m.add(box(0.9, 0.08, 5.6, { bevel: 0.02 }), C.honey2, { at: [roadAt(d) + x + 1.2 * Math.sign(x), -0.02, -d - i * 5.6 + 2.8], grain: 1 })
      }
      this.molds.push(m)
    }
    for (const m of this.molds) {
      const mesh = new Mesh(m.pour(), material)
      mesh.receiveShadow = true; mesh.layers.enable(1); this.group.add(mesh)
    }
    const kinds = [boat('sloop', [C.plum, C.gold, C.gold], random), boat('canoe', [C.teal, C.cream, C.gold], random), boat('sloop', [C.indigo, C.cream, C.teal], random), boat('canoe', [C.gold, C.leaf, C.indigo], random), boat('sloop', [C.cream, C.teal, C.plum], random)]
    this.kinds = kinds
    const berths = [[14, -7.6, 1, 0.3], [27, 9.5, 0, -0.5], [44, -10.5, 2, 0.9], [57, 8.3, 3, 0.2], [73, -8.4, 4, -0.3], [92, 11, 0, 2.6], [110, -9.2, 1, 0.5], [121, 8.8, 2, -0.2], [141, -12, 3, 1.2], [152, 10, 4, 0.1], [170, -8, 0, 0.2], [187, 12, 1, -0.7], [226, 7.0, 3, 0.1], [288, -7.2, 1, 0.2], [344, 7.1, 3, -0.15], [60, -52, 0, 1.1], [95, 62, 4, -0.9], [140, 58, 2, 0.4], [170, -66, 0, 0.9],
      [474, -11, 0, 0.3], [505, -14, 2, 2.6], [541, -10.5, 1, 0.5], [574, -13, 4, 0.1], [608, -11, 0, 2.9], [643, -12.5, 2, 0.4], [681, -11, 3, 0.2], [722, -13, 4, 2.7]]
    for (const [spot, x, kind, turn] of berths) {
      const mesh = new Mesh(kinds[kind], material), d = real(spot)
      mesh.position.set(roadAt(d) + x, LEVEL + 0.28, -d); mesh.rotation.y = turn; mesh.receiveShadow = true; mesh.castShadow = Math.abs(x) < 14; mesh.layers.enable(1)
      mesh.userData = { turn, seed: d * 1.7 }
      if (Math.abs(x) < 30) this.shores.push({ x: mesh.position.x, z: mesh.position.z, reach: 3.2, distance: (X, Z) => { const dx = X - mesh.position.x, dz = Z - mesh.position.z, c = Math.cos(turn), s = Math.sin(turn); return (Math.hypot((dx * c - dz * s) / 0.9, (dx * s + dz * c) / 3.0) - 1) * 0.9 + 0.62 } })
      this.boats.push(mesh); this.group.add(mesh)
    }
    // Seven gulls on their way home.
    const wings = new Mold()
    for (const flip of [false, true]) for (const s of [-1, 1]) wings.add(sheet((u, v) => { const a = v * 1.15; return [s * a, 0.34 * Math.sin(a * 2.3) - 0.10 * a * a, (u - 0.5) * 0.34 * (1 - v * 0.82) + v * v * 0.30] }, 3, 8, { flip: s < 0 === flip }), (p) => shade(C.cream, C.plum, smooth(0.75, 1.1, Math.abs(p[0]))))
    wings.add(lump(0.085, 0.075, 0.34, { round: 8, tall: 6 }), C.cream)
    const gull = wings.pour()
    this.gulls = [[-6, 9.5, 60], [-8.2, 10.4, 63], [-4.4, 10.6, 65], [-10.5, 11.6, 68], [13, 7.6, 46], [15, 8.3, 49], [-22, 13, 80]].map(([x, y, z], i) => { const mesh = new Mesh(gull, material); mesh.userData = { x, y, z, i }; mesh.layers.enable(1); mesh.frustumCulled = false; this.group.add(mesh); return mesh })
    this.tower = new Mesh(lanternTower(), material)
    this.tower.layers.enable(1); this.tower.frustumCulled = false
    this.group.add(this.tower)
    this.goal = { x: roadAt(PLACES.goal) + TOWER.x, d: TOWER.d }
  }
  // `here` is how far along the run the eye is.
  move(time, here) {
    for (const one of this.boats) {
      const { seed, turn } = one.userData
      const { x, z } = one.position, lift = swell(x, z, time), wild = light.uWater.value.x
      one.position.y = levelAt(here + 12) + 0.28 + 0.07 * Math.sin(time * 1.1 + seed) + lift; one.rotation.set(0.035 * Math.sin(time * 0.9 + seed * 2) + wild * 0.9 * (swell(x, z - 1, time) - swell(x, z + 1, time)), turn + 0.05 * Math.sin(time * 0.4 + seed), 0.07 * Math.sin(time * 1.25 + seed) + wild * 0.9 * (swell(x + 1, z, time) - swell(x - 1, z, time)) / 2)
      one.visible = one.position.z < -here + 12 && one.position.z > -here - 230
    }
    for (const one of this.gulls) { // They keep to the sky ahead and drift from left to right.
      const { x, y, z, i } = one.userData, beat = Math.sin(time * (5.2 + i * 0.23) + i * 1.9) * (0.45 + 0.55 * Math.sin(time * 0.6 + i))
      one.position.set(roadAhead(this.road, here + z) + x + ((time * 0.8 + i) % 30) * 0.5, y + 0.5 * Math.sin(time * 0.7 + i), -(here + z)); one.scale.set(1.05 - 0.10 * Math.abs(beat), 0.35 + beat, 1); one.rotation.set(0.1, -0.9 + 0.15 * Math.sin(time * 0.4 + i), 0.16 * Math.sin(time * 0.5 + i * 2))
    }
    const left = Math.max(30, this.goal.d - here), shown = Math.min(left, 235 + left * 0.10), size = TOWER.size * mix(1, 1.8, smooth(215, 460, left))
    this.tower.position.set(this.goal.x + 26 * smooth(215, 520, left), LEVEL + 0.4, -(here + shown)); this.tower.scale.setScalar(size)
  }
  close() { for (const mesh of this.group.children) mesh.geometry.dispose() }
}
