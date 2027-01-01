// Modelling clay. A body is described as soft solids that melt into each other (signed distances) and then given a skin:
// one smooth surface, no seams where an arm meets a coat. Naive surface nets, with every point pulled onto the real surface.
export const ball = (x, y, z, r) => p => Math.hypot(p[0] - x, p[1] - y, p[2] - z) - r
export const egg = (x, y, z, a, b, c) => p => {
  const u = (p[0] - x) / a, v = (p[1] - y) / b, w = (p[2] - z) / c
  const k = Math.hypot(u, v, w), g = Math.hypot(u / a, v / b, w / c)
  return g < 1e-9 ? -Math.min(a, b, c) : k * (k - 1) / g
}
// A limb from a to b, thicker at one end.
export const limb = (a, b, ra, rb) => {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = d[0] ** 2 + d[1] ** 2 + d[2] ** 2
  return p => {
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / l))
    return Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t, p[2] - a[2] - d[2] * t) - (ra + (rb - ra) * t)
  }
}
export const ring = (x, y, z, big, small, { tilt = 0, flat = 1 } = {}) => p => {
  const c = Math.cos(tilt), s = Math.sin(tilt)
  const px = p[0] - x, y0 = p[1] - y, z0 = p[2] - z
  const py = y0 * c - z0 * s, pz = y0 * s + z0 * c
  return Math.hypot(Math.hypot(px, pz) - big, py / flat) * Math.min(1, flat) - small
}
export const block = (x, y, z, a, b, c, r) => p => {
  const u = Math.abs(p[0] - x) - a + r, v = Math.abs(p[1] - y) - b + r, w = Math.abs(p[2] - z) - c + r
  return Math.hypot(Math.max(u, 0), Math.max(v, 0), Math.max(w, 0)) + Math.min(Math.max(u, v, w), 0) - r
}
// A surface of revolution around an upright axis: radius as a function of the height, with a softened top and bottom.
export const bell = (radius, low, high, { deep = 1, soft = 0.03 } = {}) => p => {
  const y = Math.min(high, Math.max(low, p[1]))
  const r = radius(y, Math.atan2(p[0], p[2]))
  const out = (Math.hypot(p[0], p[2] / deep) - r) * 0.86, over = Math.max(low - p[1], p[1] - high)
  return Math.hypot(Math.max(out + soft, 0), Math.max(over + soft, 0)) + Math.min(Math.max(out, over) + soft, 0) - soft
}
export const melt = (k, ...all) => p => {
  let d = all[0](p)
  for (let i = 1; i < all.length; i++) {
    const e = all[i](p), h = Math.max(k - Math.abs(d - e), 0) / k
    d = Math.min(d, e) - h * h * h * k / 6
  }
  return d
}
export const carve = (k, a, b) => p => {
  const d = a(p), e = -b(p), h = Math.max(k - Math.abs(d - e), 0) / k
  return Math.max(d, e) + h * h * h * k / 6
}
export const turn = (f, x, y, z, { rx = 0, ry = 0, rz = 0 }) => {
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz)
  return p => { // Undo the turn: z, then y, then x.
    let a = p[0] - x, b = p[1] - y, c = p[2] - z
    ;[a, b] = [a * cz + b * sz, -a * sz + b * cz]
    ;[a, c] = [a * cy - c * sy, a * sy + c * cy]
    ;[b, c] = [b * cx + c * sx, -b * sx + c * cx]
    return f([a, b, c])
  }
}

// -> { p, n, i } as plain lists. `cell` is the size of the clay grains in metres.
export function skin(solid, low, high, cell) {
  const nx = Math.ceil((high[0] - low[0]) / cell) + 1, ny = Math.ceil((high[1] - low[1]) / cell) + 1, nz = Math.ceil((high[2] - low[2]) / cell) + 1
  const field = new Float32Array(nx * ny * nz), id = new Int32Array(nx * ny * nz).fill(-1)
  const at = (x, y, z) => x + nx * (y + ny * z)
  const q = [0, 0, 0]
  // In blocks of four: where the middle of a block is far from the surface, only inside or outside matters.
  const step = 4, safe = step * cell * 1.5
  for (let Z = 0; Z < nz; Z += step) for (let Y = 0; Y < ny; Y += step) for (let X = 0; X < nx; X += step) {
    q[0] = low[0] + (X + 1.5) * cell; q[1] = low[1] + (Y + 1.5) * cell; q[2] = low[2] + (Z + 1.5) * cell
    const middle = solid(q), plain = Math.abs(middle) > safe
    for (let z = Z; z < Math.min(nz, Z + step); z++) for (let y = Y; y < Math.min(ny, Y + step); y++) for (let x = X; x < Math.min(nx, X + step); x++) {
      if (plain) { field[at(x, y, z)] = middle; continue }
      q[0] = low[0] + x * cell; q[1] = low[1] + y * cell; q[2] = low[2] + z * cell
      field[at(x, y, z)] = solid(q)
    }
  }
  const p = [], n = [], i = []
  const slope = (v, e) => {
    const a = solid([v[0] + e, v[1], v[2]]) - solid([v[0] - e, v[1], v[2]])
    const b = solid([v[0], v[1] + e, v[2]]) - solid([v[0], v[1] - e, v[2]])
    const c = solid([v[0], v[1], v[2] + e]) - solid([v[0], v[1], v[2] - e])
    const l = Math.hypot(a, b, c) || 1
    return [a / l, b / l, c / l, l / (2 * e)]
  }
  const EDGES = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]]
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const c = [], sum = [0, 0, 0]
    let inside = 0
    for (let k = 0; k < 8; k++) { c[k] = field[at(x + (k & 1), y + (k >> 1 & 1), z + (k >> 2))]; if (c[k] < 0) inside++ }
    if (inside === 0 || inside === 8) continue
    let hits = 0
    for (const [a, b] of EDGES) {
      if (c[a] < 0 === c[b] < 0) continue
      const t = c[a] / (c[a] - c[b])
      for (let d = 0; d < 3; d++) { const s = a >> d & 1, e = b >> d & 1; sum[d] += s + (e - s) * t }
      hits++
    }
    const v = [low[0] + (x + sum[0] / hits) * cell, low[1] + (y + sum[1] / hits) * cell, low[2] + (z + sum[2] / hits) * cell]
    for (let pull = 0; pull < 2; pull++) {
      const g = slope(v, cell * 0.25), d = Math.max(-cell * 0.5, Math.min(cell * 0.5, solid(v) / Math.max(0.4, g[3])))
      v[0] -= g[0] * d; v[1] -= g[1] * d; v[2] -= g[2] * d
    }
    const g = slope(v, cell * 0.45)
    id[at(x, y, z)] = p.length / 3
    p.push(...v); n.push(g[0], g[1], g[2])
  }
  const face = (a, b, c, d, turned) => turned ? i.push(a, c, b, a, d, c) : i.push(a, b, c, a, c, d)
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    const here = field[at(x, y, z)] < 0
    if (here !== field[at(x + 1, y, z)] < 0) face(id[at(x, y - 1, z - 1)], id[at(x, y, z - 1)], id[at(x, y, z)], id[at(x, y - 1, z)], !here)
    if (here !== field[at(x, y + 1, z)] < 0) face(id[at(x - 1, y, z - 1)], id[at(x - 1, y, z)], id[at(x, y, z)], id[at(x, y, z - 1)], !here)
    if (here !== field[at(x, y, z + 1)] < 0) face(id[at(x - 1, y - 1, z)], id[at(x, y - 1, z)], id[at(x, y, z)], id[at(x - 1, y, z)], !here)
  }
  return { p, n, i }
}
