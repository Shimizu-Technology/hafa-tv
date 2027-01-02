// The eye at the end of a run, walked along the whole course: wherever a lantern goes out, in every lane, for one runner and for two.
// What stands along the way depends on the pace only, so this holds for every layout of obstacles.
import assert from 'node:assert/strict'
import test from 'node:test'
import { TIERS } from '../tuning.mjs'
import world from '../world.js'
import './painter.js' // First, so that the places load in the order they need.
import { apart } from './apart.js'
import { feast, grief } from './eye.js'
import { Cut, HighRoad } from './grove.js'
import { setCourse } from '../../../painting/mood.js'
import { Pier } from '../../../painting/pier.js'
import { Wall } from './storm.js'
import { Climb } from './tower.js'

const World = world.HafaLanternWorld, LANE = World.laneOf(2), ROOM = 0.5 // Nearer than 0.3 m the picture would be cut open.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function toEdge(p, a, b) { const way = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), way) / (dot(way, way) || 1))); return Math.hypot(...sub(p, a).map((one, i) => one - way[i] * t)) }
function toTriangle(p, [a, b, c]) {
  const u = sub(b, a), v = sub(c, a), w = sub(p, a), uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), all = uu * vv - uv * uv
  if (all > 1e-12) {
    const s = (vv * dot(w, u) - uv * dot(w, v)) / all, t = (uu * dot(w, v) - uv * dot(w, u)) / all
    if (s >= 0 && t >= 0 && s + t <= 1) return Math.hypot(...w.map((one, i) => one - u[i] * s - v[i] * t))
  }
  return Math.min(toEdge(p, a, b), toEdge(p, b, c), toEdge(p, c, a))
}

for (const pace of TIERS) test(`${pace}: nothing beside the way comes so near the last eye that one could look into it`, () => {
  const road = { ...World, ...World.course(pace) }, metres = new Map()
  setCourse(road)
  let over = 0
  for (const place of [new Pier(road), new Cut(road), new Wall(road), new Climb(road), ...road.high.map(one => new HighRoad(road, one))]) for (const molds of place.molds.values()) for (const name of ['mold', 'deck', 'back']) {
    if (molds[name].empty) continue
    const poured = molds[name].pour(), [beside, above] = name === 'mold' ? apart(poured, road) : [poured], at = poured.attributes.position.array, list = beside.index.array
    if (above) { over += above.index.count; assert.equal(beside.index.count + above.index.count, poured.index.count) }
    for (let i = 0; i < list.length; i += 3) {
      const corners = [0, 1, 2].map(j => [at[list[i + j] * 3], at[list[i + j] * 3 + 1], at[list[i + j] * 3 + 2]])
      const aside = corners.map(([x, , z]) => x - road.roadAt(-z))
      if (Math.min(...aside) > 4.6 || Math.max(...aside) < -4.6 || corners.every(([, y, z]) => y - road.grade(-z) < 0.2)) continue // Too far out or too low: look() holds the eye to the way.
      const one = { corners, low: [0, 1, 2].map(k => Math.min(...corners.map(c => c[k])) - ROOM), high: [0, 1, 2].map(k => Math.max(...corners.map(c => c[k])) + ROOM) }
      for (let m = Math.floor(one.low[2]); m <= one.high[2]; m++) metres.get(m)?.push(one) ?? metres.set(m, [one])
    }
  }
  assert.ok(over > 1000, 'the arches and the lanterns on strings still dissolve')
  function look(eye, wide, words) {
    const [x, y, z] = eye
    if (Math.abs(x - road.roadAt(-z)) > wide || y - road.grade(-z) < 0.9) assert.fail(`${words()}: not on the way, ${x - road.roadAt(-z)}, ${y - road.grade(-z)}`)
    for (const { low, high, corners } of metres.get(Math.floor(z)) ?? []) {
      if (x < low[0] || x > high[0] || y < low[1] || y > high[1] || z < low[2] || z > high[2]) continue
      const far = toTriangle(eye, corners); if (far < ROOM) assert.fail(`${words()}: ${far.toFixed(2)} m from ${JSON.stringify(corners)}`)
    }
  }
  for (const people of [1, 2]) for (let d = 2; d < road.goal + 3; d += 0.9) for (const lane of [-LANE, 0, LANE]) {
    const at = { x: road.roadAt(d), y: road.grade(d), z: -d }, boards = lane > 0 && road.high.find(one => road.raised(d, one) > 0), deck = boards ? road.raised(d, boards) : 0
    const cam = { x: people > 1 ? (road.roadAt(d - 6.3) - at.x) * 0.75 + lane * 0.5 : lane * 0.21, y: (people > 1 ? 2.98 : 2.66) + deck * 0.59, z: people > 1 ? -6.3 : -4.45, yaw: 0, pitch: 0 }, run = feast(cam, at, lane, people, 0, null)
    for (const sad of [0, 0.3, 0.6, 0.8, 1]) look(grief(run, at, { x: lane, deck }, people, sad, road), sad < 1 ? 2.1 : 1.4, () => `lost at ${d.toFixed(1)} m, lane ${lane}, ${people}, ${sad}`)
    if (d > road.goal - 1) for (const show of [0.3, 0.6, 1]) for (const since of [0, 3, 7]) look(feast({ ...cam, x: lane + 1.8, y: 2.35, z: -2.6 }, at, lane * 0.1, people, show, since), 4, () => `delivered, lane ${lane}, ${people}, ${show}, ${since} s`)
  }
})
