// Who is in the hole when there's no picture of the player: Pip, who does what the joints say. Somebody who chose "Outline only" plays with Pip, and so
// does everybody whose phone can't send its picture, or lost the line: the hole is never empty. Pip is round and has short arms, so the hole is cut
// for Pip then. The joints are the ones the rules measure, so whoever fits, Pip fits too.
import { Group } from '../../../painting/three.js'
import { Pip } from '../../../painting/pip.js'
import { clamp, mix } from '../../../painting/mold.js'
import { STICKS, jointsOf } from './body.js'
import { LEFT_ARM, RIGHT_ARM, TRUNK_OR_LEGS } from './shapes.js'

const SIZE = 1.22, LONG = 1.30 // Of Pip, and of the arms, so that a shape can be told from the next one.
const HIP = 0.60, SHOULDER = [0.15, 0.975], UPPER = 0.188 * LONG, LOWER = 0.20 * LONG, HEAD = 1.34
const turn = Math.PI / 180

// Pip's head is in the way of an arm that goes straight up, and the coat of one that hangs down. way: [out, up], 0 the upper arm, 1 the lower one.
function tame([out, up], part) {
  const a = Math.atan2(up, out) / turn, most = part ? 42 : 30, least = part ? -62 : -52
  const b = (a > most ? most + (a - most) * (part ? 0.45 : 0.25) : a < least ? least + (Math.max(a, -130) - least) * 0.4 : a) * turn
  return [Math.cos(b), Math.sin(b)]
}
const waysOf = ({ left, right }) => [[left, -1], [right, 1]].map(([[shoulder, elbow, hand], k]) => [[shoulder, elbow], [elbow, hand]].map(([a, b], part) => tame([(b[0] - a[0]) * k, b[1] - a[1]], part)))

// Pip in a shape of rules.mjs, as jointsOf() in body.js has it for a grown person.
export function cubJoints(shape, { strong } = {}) {
  const lean = shape[2] * turn, c = Math.cos(lean), s = Math.sin(lean), about = (x, y) => [(x * c + (y - HIP) * s) * SIZE, (HIP - x * s + (y - HIP) * c) * SIZE]
  const arm = (k, [a, b]) => { const shoulder = about(SHOULDER[0] * k, SHOULDER[1]), elbow = [shoulder[0] + k * a[0] * UPPER * SIZE, shoulder[1] + a[1] * UPPER * SIZE]; return [shoulder, elbow, [elbow[0] + k * b[0] * LOWER * SIZE, elbow[1] + b[1] * LOWER * SIZE]] }
  const ways = waysOf(jointsOf(shape, { strong })), apart = shape[3] ? 0.31 : 0.14
  return { top: about(0, 1.02), hip: [0, HIP * SIZE], head: about(0, HEAD), left: arm(-1, ways[0]), right: arm(1, ways[1]), legs: [-1, 1].map(k => [[k * 0.10 * SIZE, (HIP - 0.1) * SIZE], [k * apart * SIZE, 0.06]]), ears: [-1, 1].map(k => [about(k * 0.17, 1.47), about(k * 0.265, 1.70)]) }
}

export function cubHole(shape, { strong } = {}) {
  const j = cubJoints(shape, { strong }), up = [j.head[0] - j.top[0], j.head[1] - j.top[1]], sticks = [[j.head[0] - up[0] * 0.10, j.head[1] - up[1] * 0.10, j.head[0] + up[0] * 0.10, j.head[1] + up[1] * 0.10, 0.455, 0.38]]
  for (const [from, to] of j.ears) sticks.push([...from, ...to, 0.20, 0.145])
  sticks.push([...j.top, j.hip[0], j.hip[1] - 0.12, 0.33, 0.43])
  for (const [shoulder, elbow, hand] of [j.left, j.right]) { const d = [hand[0] - elbow[0], hand[1] - elbow[1]], l = Math.hypot(...d); sticks.push([...shoulder, ...elbow, 0.15, 0.145], [...elbow, ...hand, 0.145, 0.15], [...hand, hand[0] + d[0] / l * 0.07, hand[1] + d[1] / l * 0.07, 0.16, 0.16]) }
  for (const [hip, foot] of j.legs) sticks.push([...hip, (hip[0] + foot[0]) / 2, (hip[1] + foot[1]) / 2, 0.24, 0.22], [(hip[0] + foot[0]) / 2, (hip[1] + foot[1]) / 2, ...foot, 0.22, 0.22], [...foot, foot[0] * 1.05, -0.12, 0.22, 0.24])
  const a = [], r = []
  for (let i = 0; i < STICKS; i++) { a.push(...sticks[i].slice(0, 4)); r.push(...sticks[i].slice(4)) }
  return { a, r }
}

// The 13 joints of somebody in the frame of a round, [x, y] with y up and all in one unit, or null for one that isn't seen: 0 to 100 of a picture that's `wide` % of its height.
export const jointsIn = (numbers, wide) => (numbers?.length === 26 ? Array.from({ length: 13 }, (_, k) => (numbers[k * 2] < 0 ? null : [numbers[k * 2] * wide / 100, -numbers[k * 2 + 1]])) : null)

const HANGS = [[0.42, -0.90], [0.25, -0.96]]
export class StandIn {
  constructor(which, body) {
    this.pip = new Pip(which, body); this.pip.lantern.group.visible = false; this.place = new Group(); this.place.add(this.pip.group); this.place.visible = false
    for (const side of ['L', 'R']) this.pip.bones[`arm${side}`].scale.setScalar(LONG)
    this.ways = [HANGS, HANGS].map(one => one.map(way => way.slice())); this.lean = 0; this.apart = 0; this.isOn = false
  }
  // joints: what the player does right now, or null. shape and mask: what the wall wants, and what of it the rules count, so that's exactly so.
  show({ x, z, hop = 0, roll = 0, size = 1, joints = null, shape = null, strong = false, mask = 0, mood = null, face, hello = 9, dt, clock, still }) {
    const { pip, place } = this, fresh = !this.isOn, k = fresh ? 1 : 1 - Math.exp(-dt * 17), p = joints
    this.isOn = place.visible = true
    let ways = null, lean = 0, apart = 0
    if (p?.[1] && p[2]) {
      const way = (i, n) => { const a = p[1 + i], e = p[3 + i], h = p[5 + i], from = n ? e ?? a : a, to = n ? h : e ?? h; if (!from || !to) return HANGS[n]; const d = [(to[0] - from[0]) * (i ? 1 : -1), to[1] - from[1]], l = Math.hypot(...d); return l > 0.5 ? [d[0] / l, d[1] / l] : HANGS[n] }
      ways = [0, 1].map(i => [0, 1].map(n => tame(way(i, n), n)))
      if (p[7] && p[8]) lean = clamp(Math.atan2((p[1][0] + p[2][0] - p[7][0] - p[8][0]) / 2, (p[1][1] + p[2][1] - p[7][1] - p[8][1]) / 2), -0.5, 0.5)
      if (p[7] && p[8] && p[11] && p[12]) apart = clamp((Math.abs(p[12][0] - p[11][0]) - Math.abs(p[8][0] - p[7][0]) * 1.6) / Math.max(1, (p[7][1] + p[8][1] - p[11][1] - p[12][1]) / 2) / 0.62)
    }
    if (ways && shape) {
      const goal = waysOf(jointsOf(shape, { strong }))
      ;[LEFT_ARM, RIGHT_ARM].forEach((bit, i) => { if (mask & bit) ways[i] = goal[i] })
      if (mask & TRUNK_OR_LEGS) { if (shape[2]) lean = shape[2] * turn; if (shape[3]) apart = 1 }
    }
    if (ways) { ways.forEach((one, i) => one.forEach((way, n) => way.forEach((v, axis) => { this.ways[i][n][axis] = mix(this.ways[i][n][axis], v, k) }))); this.lean = mix(this.lean, lean, k); this.apart = mix(this.apart, apart, k) }
    // The hips lean with the rest, and an arm is said from the chest's side.
    const c = Math.cos(this.lean), s = Math.sin(this.lean), own = (i, n) => { const side = i ? 1 : -1, X = this.ways[i][n][0] * side, Y = this.ways[i][n][1]; return [(X * c - Y * s) * side, X * s + Y * c, n ? 0.16 : 0.04] }
    const breath = still ? 0 : Math.sin(clock * 2.3 + pip.which * 2), feet = [0.125 + 0.185 * this.apart, 0.10, 0.02, 0]
    const pose = ways && { hip: [0, -0.010 - 0.115 * this.apart + 0.006 * breath, 0], hipTurn: [0, 0, -this.lean * 0.30], spine: [0, 0, -this.lean * 0.36], chest: [-0.03 + 0.015 * breath, 0, -this.lean * 0.34], head: [-0.02, 0, this.lean * 0.10],
      footL: feet, footR: feet, armL: own(1, 0), foreL: own(1, 1), armR: own(0, 0), foreR: own(0, 1), ears: [0.04, 0.05, 0.04, 0.05], tail: [0.6, 0.5 * Math.sin(clock * 2.4)] } // Pip's left is on the right of the screen.
    place.position.set(0, 0, 0); place.scale.setScalar(1); place.rotation.z = 0; place.updateMatrixWorld()
    if (fresh) { pip.snapLook = true; for (const one of [pip.long, pip.short, pip.tail]) one.fresh = true }
    pip.update({ x: 0, deck: 0, hop: hop / SIZE, speed: 0, tuck: 0, knock: 9e3, hello, mood: mood ?? 'ready', pose: mood === 'delivered' ? null : pose, face: face ?? (mood ? undefined : mask ? 'joy' : 'grin'), look: 0, spring: 0.34, still, bright: 0 }, fresh ? 1 / 60 : dt)
    place.position.set(x, 0, z); place.scale.setScalar(SIZE * size); place.rotation.z = roll
  }
  hide() { this.isOn = this.place.visible = false }
  close() { this.pip.mesh.material.dispose() }
}
