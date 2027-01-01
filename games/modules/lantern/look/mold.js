// Shapes made in code: bevelled timber, turned posts, ropes, cloth. All pieces that stand still are poured into one mesh per stretch of pier.
import { BufferAttribute, BufferGeometry, Color, Matrix4, Quaternion, Euler, Vector3 } from './three.js'

export function randomFrom(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0
    let n = Math.imul(state ^ state >>> 15, state | 1)
    n ^= n + Math.imul(n ^ n >>> 7, n | 61)
    return ((n ^ n >>> 14) >>> 0) / 2 ** 32
  }
  next.between = (a, b) => a + (b - a) * next()
  next.pick = list => list[Math.floor(next() * list.length)]
  next.chance = share => next() < share
  return next
}
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const mix = (a, b, t) => a + (b - a) * t
export { clamp, smooth, mix }

// A shape is { p, n, uv, i }: flat lists of numbers.
const shape = () => ({ p: [], n: [], uv: [], i: [] })

// A box with soft edges: every face keeps its own flat light and the bevels run from one to the next.
// `taper` narrows the top, `skew` moves the corners a little, as if cut by hand.
export function box(w, h, d, { bevel = 0.02, taper = 1, skew = 0, random = null } = {}) {
  const out = shape(), x = w / 2, y = h / 2, z = d / 2
  const b = Math.min(bevel, x * 0.9, y * 0.9, z * 0.9)
  const off = [0, 1, 2, 3, 4, 5, 6, 7].map(() => skew && random ? [random.between(-skew, skew), random.between(-skew, skew), random.between(-skew, skew)] : [0, 0, 0])
  const at = {}
  const faces = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]
  const half = [x, y, z]
  faces.forEach(([axis, sign]) => {
    for (const s of [-1, 1]) for (const t of [-1, 1]) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3
      const point = [0, 0, 0], corner = [0, 0, 0]
      point[axis] = sign * half[axis]; point[u] = s * (half[u] - b); point[v] = t * (half[v] - b)
      corner[axis] = sign; corner[u] = s; corner[v] = t
      const k = (corner[0] > 0 ? 1 : 0) + (corner[1] > 0 ? 2 : 0) + (corner[2] > 0 ? 4 : 0)
      const narrow = mix(1, taper, (point[1] + y) / h)
      const normal = [0, 0, 0]; normal[axis] = sign
      at[`${axis}${sign}${corner.join()}`] = out.p.length / 3
      out.p.push(point[0] * narrow + off[k][0], point[1] + off[k][1], point[2] * narrow + off[k][2])
      out.n.push(...normal)
      // The grain runs along the longest side.
      const long = w >= h && w >= d ? 0 : h >= d ? 1 : 2
      const across = axis === long ? [u, v] : [long, [0, 1, 2].find(one => one !== long && one !== axis)]
      out.uv.push((point[across[0]] + half[across[0]]) * 0.5, clamp((point[across[1]] / half[across[1]] + 1) / 2))
    }
  })
  const put = (...k) => {
    const P = j => new Vector3(out.p[j * 3], out.p[j * 3 + 1], out.p[j * 3 + 2])
    const N = j => new Vector3(out.n[j * 3], out.n[j * 3 + 1], out.n[j * 3 + 2])
    const face = P(k[1]).sub(P(k[0])).cross(P(k[2]).sub(P(k[0])))
    const want = k.reduce((sum, j) => sum.add(N(j)), new Vector3())
    if (face.dot(want) < 0) k.reverse()
    out.i.push(k[0], k[1], k[2])
    if (k.length === 4) out.i.push(k[0], k[2], k[3])
  }
  const id = (axis, corner) => at[`${axis}${corner[axis]}${corner.join()}`]
  for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3
    const c = (s, t) => { const k = [0, 0, 0]; k[axis] = sign; k[u] = s; k[v] = t; return id(axis, k) }
    put(c(-1, -1), c(1, -1), c(1, 1), c(-1, 1))
  }
  for (let axis = 0; axis < 3; axis++) { // The twelve edges run along `axis`.
    const u = (axis + 1) % 3, v = (axis + 2) % 3
    for (const s of [-1, 1]) for (const t of [-1, 1]) {
      const c = a => { const k = [0, 0, 0]; k[axis] = a; k[u] = s; k[v] = t; return k }
      put(id(u, c(-1)), id(u, c(1)), id(v, c(1)), id(v, c(-1)))
    }
  }
  for (const a of [-1, 1]) for (const c of [-1, 1]) for (const e of [-1, 1]) put(id(0, [a, c, e]), id(1, [a, c, e]), id(2, [a, c, e]))
  return out
}

// A surface from a function of (u, v) in 0..1. Normals come from the shape itself.
export function sheet(at, nu, nv, { flip = false, uv = (u, v) => [u, v] } = {}) {
  const out = shape(), e = 1e-3
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, v = j / nv, a = at(u, v)
    const slope = (u, v) => {
    const du = at(Math.min(1, u + e), v), du0 = at(Math.max(0, u - e), v), dv = at(u, Math.min(1, v + e)), dv0 = at(u, Math.max(0, v - e))
    const x = [du[0] - du0[0], du[1] - du0[1], du[2] - du0[2]], y = [dv[0] - dv0[0], dv[1] - dv0[1], dv[2] - dv0[2]]
    const n = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
    return n
    }
    let n = slope(u, v)
    // At a tip everything meets in one point; the surface just beside it knows which way it faces.
    if (Math.hypot(...n) < 1e-10) n = slope(u, v + (v < 0.5 ? 0.02 : -0.02))
    if (Math.hypot(...n) < 1e-10) n = [0, v < 0.5 === flip ? -1 : 1, 0].map(one => one)
    const l = Math.hypot(...n) || 1
    if (flip) n = n.map(one => -one)
    out.p.push(...a); out.n.push(n[0] / l, n[1] / l, n[2] / l); out.uv.push(...uv(u, v))
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1
    if (flip) out.i.push(a, c, b, b, c, d)
    else out.i.push(a, b, c, b, d, c)
  }
  return out
}

// Turned on a lathe: [[radius, height], ...] from the bottom up. `wobble` makes it hand made.
export function turned(profile, sides = 12, { wobble = 0, seed = 1 } = {}) {
  const r = (u, v) => {
    const k = v * (profile.length - 1), i = Math.min(profile.length - 2, Math.floor(k)), t = k - i
    return [mix(profile[i][0], profile[i + 1][0], t), mix(profile[i][1], profile[i + 1][1], t)]
  }
  return sheet((u, v) => {
    const a = u * Math.PI * 2, [radius, y] = r(u, v)
    const out = radius * (1 + wobble * Math.sin(a * 2 + seed) + wobble * 0.6 * Math.sin(a * 3 + seed * 2.3 + y * 2))
    return [Math.cos(a) * out, y, Math.sin(a) * out]
  }, sides, profile.length - 1, { flip: true, uv: (u, v) => [r(u, v)[1] * 0.5, u * 2 % 1] })
}

// A rope or a branch along points; `thick` is a number or a function of 0..1.
export function rod(points, thick, sides = 8, steps = points.length - 1) {
  const along = t => {
    const k = clamp(t) * (points.length - 1), i = Math.min(points.length - 2, Math.floor(k)), f = k - i
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)]
    return [0, 1, 2].map(a => 0.5 * (2 * p1[a] + (p2[a] - p0[a]) * f + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * f * f + (3 * p1[a] - p0[a] - 3 * p2[a] + p3[a]) * f ** 3))
  }
  const radius = typeof thick === 'function' ? thick : () => thick
  const frames = []
  let side = null
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, a = new Vector3(...along(t - 0.01)), b = new Vector3(...along(t + 0.01))
    const way = b.sub(a).normalize()
    if (!side) side = Math.abs(way.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
    side = side.clone().sub(way.clone().multiplyScalar(side.dot(way))).normalize()
    frames.push([new Vector3(...along(t)), side, way.clone().cross(side)])
  }
  const out = shape()
  frames.forEach(([p, s, c], j) => {
    for (let i = 0; i <= sides; i++) {
      const a = i / sides * Math.PI * 2, n = s.clone().multiplyScalar(Math.cos(a)).add(c.clone().multiplyScalar(Math.sin(a)))
      const r = radius(j / steps, a)
      out.p.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r); out.n.push(n.x, n.y, n.z); out.uv.push(j / steps * 2, i / sides * 2 % 1)
    }
  })
  for (let j = 0; j < steps; j++) for (let i = 0; i < sides; i++) {
    const a = j * (sides + 1) + i, b = a + 1, c = a + sides + 1, d = c + 1
    out.i.push(a, b, c, b, d, c)
  }
  for (const [j, sign] of [[0, -1], [steps, 1]]) { // Closed ends.
    const [p, s, c] = frames[j], k = out.p.length / 3
    const face = s.clone().cross(c).multiplyScalar(sign)
    out.p.push(p.x, p.y, p.z); out.n.push(face.x, face.y, face.z); out.uv.push(0, 0)
    for (let i = 0; i <= sides; i++) {
      const v = (j * (sides + 1) + i) * 3
      out.p.push(out.p[v], out.p[v + 1], out.p[v + 2]); out.n.push(face.x, face.y, face.z); out.uv.push(0, 0)
    }
    for (let i = 0; i < sides; i++) sign > 0 ? out.i.push(k, k + 1 + i, k + 2 + i) : out.i.push(k, k + 2 + i, k + 1 + i)
  }
  return out
}

// A lump: a ball pulled into shape, with optional bumps.
export function lump(rx, ry, rz, { round = 12, tall = 8, bumps = 0, seed = 0, flat = -1 } = {}) {
  return sheet((u, v) => {
    const a = u * Math.PI * 2, b = (v - 0.5) * Math.PI
    const x = Math.cos(b) * Math.cos(a), y = Math.sin(b), z = Math.cos(b) * Math.sin(a)
    const k = 1 + bumps * (Math.sin(x * 4.1 + seed) * Math.cos(z * 3.7 + seed * 1.7) + 0.5 * Math.sin(y * 5.3 + seed + x * 3))
    return [x * rx * k, Math.max(y * ry * k, flat * ry), z * rz * k]
  }, round, tall, { flip: true })
}

// A flat outline given depth, with a soft edge: signs, stars, cut-out waves.
export function cut(outline, deep, bevel = 0.02) {
  const out = shape(), n = outline.length
  const middle = outline.reduce((sum, p) => [sum[0] + p[0] / n, sum[1] + p[1] / n], [0, 0])
  const ring = (inset, z) => outline.map((p, i) => {
    const a = outline[(i + n - 1) % n], b = outline[(i + 1) % n]
    const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1
    return [p[0] - ty / l * -inset * -1, p[1] + tx / l * inset, z, ty / l, -tx / l]
  })
  const rows = [[ring(bevel, deep / 2), 1], [ring(0, deep / 2 - bevel), 0], [ring(0, -deep / 2 + bevel), 0], [ring(bevel, -deep / 2), -1]]
  for (const [row, z] of rows) for (const p of row) {
    out.p.push(p[0], p[1], p[2]); out.n.push(z ? 0 : p[3], z ? 0 : p[4], z); out.uv.push(0, 0)
  }
  for (let j = 0; j < 3; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = a + n, d = b + n
    out.i.push(a, c, b, b, c, d)
  }
  for (const [row, z] of [[0, 1], [3, -1]]) {
    const k = out.p.length / 3
    out.p.push(middle[0], middle[1], z * deep / 2); out.n.push(0, 0, z); out.uv.push(0, 0)
    for (let i = 0; i < n; i++) {
      const a = row * n + i, b = row * n + (i + 1) % n
      z > 0 ? out.i.push(k, a, b) : out.i.push(k, b, a)
    }
  }
  return out
}

const tint = new Color()
export const rgb = (value, times = 1) => { tint.set(value); return [tint.r * times, tint.g * times, tint.b * times] }
export const shade = (color, other, t) => color.map((one, i) => mix(one, other[i], t))

// Where finished pieces are collected. Colours may be a colour or a function of the place inside the piece.
export class Mold {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.fx = []; this.i = []; this.matrix = new Matrix4(); this.stack = [] }
  push(x = 0, y = 0, z = 0, turnY = 0, turnX = 0, turnZ = 0, size = 1) {
    this.stack.push(this.matrix)
    const s = typeof size === 'number' ? new Vector3(size, size, size) : new Vector3(...size)
    this.matrix = this.matrix.clone().multiply(new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromEuler(new Euler(turnX, turnY, turnZ, 'YXZ')), s))
    return this
  }
  pop() { this.matrix = this.stack.pop(); return this }
  // grain: which painted board of the wood picture (0 to 7), or none for a plain colour.
  add(piece, color, { at = [0, 0, 0], turn = [0, 0, 0], size = 1, grain = null, glow = 0, sway = 0, shift = 0 } = {}) {
    this.push(at[0], at[1], at[2], turn[1], turn[0], turn[2], size)
    const base = this.p.length / 3, m = this.matrix, normal = new Matrix4().copy(m).invert().transpose(), v = new Vector3()
    for (let k = 0; k < piece.p.length; k += 3) {
      const local = [piece.p[k], piece.p[k + 1], piece.p[k + 2]]
      v.set(...local).applyMatrix4(m); this.p.push(v.x, v.y, v.z)
      const way = [piece.n[k], piece.n[k + 1], piece.n[k + 2]]
      v.set(...way).transformDirection(normal); this.n.push(v.x, v.y, v.z)
      const u = piece.uv[k / 3 * 2], w = piece.uv[k / 3 * 2 + 1]
      this.c.push(...(typeof color === 'function' ? color(local, way, u, w) : color))
      if (grain === null) this.uv.push(0.5, 0.995)
      else this.uv.push(u * 0.25 + shift, (grain + 0.06 + w * 0.88) / 9)
      this.fx.push(typeof glow === 'function' ? glow(local) : glow, typeof sway === 'function' ? sway(local) : sway)
    }
    for (const one of piece.i) this.i.push(base + one)
    return this.pop()
  }
  get empty() { return this.i.length === 0 }
  pour() {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.p), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.n), 3))
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.c), 3))
    g.setAttribute('aFx', new BufferAttribute(new Float32Array(this.fx), 2))
    g.setIndex(this.p.length / 3 > 65535 ? new BufferAttribute(new Uint32Array(this.i), 1) : new BufferAttribute(new Uint16Array(this.i), 1))
    g.computeBoundingSphere()
    return g
  }
}
