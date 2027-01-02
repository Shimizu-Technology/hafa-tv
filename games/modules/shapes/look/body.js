// Bodies as soft sticks: the shape of a hole, and the shape of whoever stands there. Both are the same kind of list, so one can turn into the other.
//
// A body is { a: [x, y, x, y] per stick, r: [radius at its start, at its end] per stick }, in metres on the wall: x to the right of its middle, y up from
// the floor. Everything else (the edge of the hole, its rim, the cut-out of a person) is measured from the sticks, here and in GLSL with the same sums.
export const STICKS = 16
const MELT = 0.075 // How far two sticks run into each other, in metres.
const turn = Math.PI / 180, clamp = (x, a, b) => Math.min(b, Math.max(a, x)), mix = (a, b, t) => a + (b - a) * t

// A grown person as the wall is made for, and as everybody is drawn: the picture is scaled until shoulders and feet fit.
export const TALL = { foot: 0.07, hip: 0.93, shoulder: 1.42, half: 0.185, hips: 0.10, arm: 0.50, head: 0.245 }

function body(sticks) {
  const a = [], r = []
  for (let i = 0; i < STICKS; i++) { const [x0, y0, x1, y1, r0, r1] = sticks[i]; a.push(x0, y0, x1, y1); r.push(r0, r1) }
  return { a, r }
}

// Where the joints are in a shape of rules.mjs: arms turn down from straight out, the lean goes to the right, the legs apart. `arm` is how long an arm is
// for this player, as a share of everybody's.
export function jointsOf([left, right, lean, legs], { arm = 1, strong = false } = {}) {
  const tilt = lean * turn, up = TALL.shoulder - TALL.hip, top = [Math.sin(tilt) * up, TALL.hip + Math.cos(tilt) * up]
  const side = (k, angle) => {
    const shoulder = [top[0] + k * TALL.half * Math.cos(tilt), top[1] - k * TALL.half * Math.sin(tilt)], long = TALL.arm * arm
    if (strong) { const elbow = [shoulder[0] + k * long * 0.54, shoulder[1] + 0.01]; return [shoulder, elbow, [elbow[0] + k * 0.02, elbow[1] + long * 0.56]] }
    const way = [k * Math.cos(angle * turn), -Math.sin(angle * turn)]
    return [shoulder, [shoulder[0] + way[0] * long * 0.52, shoulder[1] + way[1] * long * 0.52], [shoulder[0] + way[0] * long, shoulder[1] + way[1] * long]]
  }
  const leg = k => { const hip = [k * TALL.hips, TALL.hip], a = (legs + 2.5) * turn; return [hip, [hip[0] + k * Math.tan(a) * (TALL.hip - TALL.foot), TALL.foot]] }
  return { top, hip: [0, TALL.hip], head: [top[0] + Math.sin(tilt) * TALL.head, top[1] + Math.cos(tilt) * TALL.head], left: side(-1, left), right: side(1, right), legs: [leg(-1), leg(1)] }
}

// Both lists have the same order, so that each stick turns into its own: head, neck, shoulders, trunk, then an arm and the other one (upper, lower, hand),
// then the legs (thigh, shin, foot).

// The hole: with room for sleeves, hair and a wobble. Whoever sits needs none for the legs, so it's open below.
export function holeOf(shape, { arm, strong, sits = false } = {}) {
  const j = jointsOf(shape, { arm, strong })
  const sticks = [[...j.head, ...j.head, 0.205, 0.205], [...j.top, ...j.head, 0.13, 0.13], [...j.left[0], ...j.right[0], 0.125, 0.125], [...j.top, ...j.hip, 0.215, 0.205]]
  for (const [shoulder, elbow, hand] of [j.left, j.right]) {
    const d = [hand[0] - elbow[0], hand[1] - elbow[1]], l = Math.hypot(...d) || 1, tip = [hand[0] + d[0] / l * 0.10, hand[1] + d[1] / l * 0.10]
    sticks.push([...shoulder, ...elbow, 0.125, 0.115], [...elbow, ...hand, 0.115, 0.115], [...hand, ...tip, 0.135, 0.145])
  }
  for (const [hip, foot] of j.legs) {
    const knee = [(hip[0] + foot[0]) / 2, (hip[1] + foot[1]) / 2]
    if (sits) sticks.push([...hip, hip[0], 0.45, 0.24, 0.34], [hip[0], 0.45, hip[0], 0, 0.34, 0.38], [hip[0], 0, hip[0], -0.1, 0.38, 0.38])
    else sticks.push([...hip, ...knee, 0.15, 0.137], [...knee, ...foot, 0.137, 0.125], [...foot, foot[0] * 1.10, -0.12, 0.155, 0.18])
  }
  return body(sticks)
}

// A round window, while the wall keeps its shape to itself: whoever is behind it can be seen from head to foot. One stick makes it. The others wait inside,
// each about where it will be, so that the window closes in on the shape from all around.
export function windowOf(hole, wide = 0.80) {
  const low = 0.50, high = 1.52, a = hole.a.slice(), r = hole.r.map(() => 0.02)
  for (let i = 0; i < a.length; i += 2) { a[i] = clamp(a[i], -0.3, 0.3); a[i + 1] = clamp(a[i + 1], low, high) }
  a.splice(12, 4, 0, high, 0, low); r.splice(6, 2, wide, wide) // The trunk.
  return { a, r }
}

// The person, from the 13 joints of the camera's picture as they lie on the wall (null for one that isn't seen). Without shoulders there's nobody.
export function personOf([nose, ls, rs, le, re, lh, rh, lhip, rhip, lk, rk, lf, rf]) {
  if (!ls || !rs) return null
  const top = [(ls[0] + rs[0]) / 2, (ls[1] + rs[1]) / 2], wide = Math.hypot(rs[0] - ls[0], rs[1] - ls[1]) || 0.3
  const hips = lhip && rhip ? [(lhip[0] + rhip[0]) / 2, (lhip[1] + rhip[1]) / 2] : [top[0], top[1] - 0.5]
  const up = [top[0] - hips[0], top[1] - hips[1]], l = Math.hypot(...up) || 1, U = [up[0] / l, up[1] / l], from = nose ?? [top[0] + U[0] * 0.2, top[1] + U[1] * 0.2]
  const sticks = [[from[0] + U[0] * 0.01, from[1] + U[1] * 0.01, from[0] + U[0] * 0.07, from[1] + U[1] * 0.07, 0.118, 0.124], [...top, ...from, 0.075, 0.085], [ls[0], ls[1] - 0.02, rs[0], rs[1] - 0.02, 0.080, 0.080], [...top, ...hips, clamp(wide * 0.47, 0.12, 0.19), 0.150]]
  for (const [shoulder, elbow, hand] of [[ls, le, lh], [rs, re, rh]]) {
    const e = elbow ?? shoulder, h = hand ?? e, d = [h[0] - e[0], h[1] - e[1]], long = Math.hypot(...d) || 1, past = hand ? 0.09 : 0, tip = [h[0] + d[0] / long * past, h[1] + d[1] / long * past]
    sticks.push([...shoulder, ...e, 0.080, 0.068], [...e, ...h, 0.066, 0.064], [...h, ...tip, 0.066, 0.080])
  }
  for (const [k, hip, knee, foot] of [[-1, lhip, lk, lf], [1, rhip, rk, rf]]) {
    const a = hip ?? [hips[0] + k * 0.1, hips[1]], b = knee ?? [a[0], a[1] - 0.42], c = foot ?? [b[0], b[1] - 0.42]
    sticks.push([...a, ...b, 0.112, 0.085], [...b, ...c, 0.085, 0.072], [...c, c[0] + k * 0.03, c[1] - 0.06, 0.085, 0.095])
  }
  return body(sticks)
}

// From one to the other, stick by stick.
export const between = (from, to, t) => ({ a: from.a.map((n, i) => mix(n, to.a[i], t)), r: from.r.map((n, i) => mix(n, to.r[i], t)) })

function melt(a, b) { const h = Math.max(MELT - Math.abs(a - b), 0) / MELT; return Math.min(a, b) - h * h * MELT * 0.25 }
export function far(x, y, { a, r }) {
  let d = 9
  for (let i = 0; i < STICKS; i++) {
    const ax = a[i * 4], ay = a[i * 4 + 1], bx = a[i * 4 + 2] - ax, by = a[i * 4 + 3] - ay, px = x - ax, py = y - ay
    const t = clamp((px * bx + py * by) / (bx * bx + by * by + 1e-6), 0, 1)
    d = melt(d, Math.hypot(px - bx * t, py - by * t) - mix(r[i * 2], r[i * 2 + 1], t))
  }
  return d
}
export const FAR = /* glsl */`
  float farFrom( vec2 p, vec4 a[ ${STICKS} ], vec2 r[ ${STICKS} ] ) {
    float d = 9.0;
    for ( int i = 0; i < ${STICKS}; i ++ ) {
      vec2 o = p - a[ i ].xy, b = a[ i ].zw - a[ i ].xy;
      float t = clamp( dot( o, b ) / ( dot( b, b ) + 1e-6 ), 0.0, 1.0 ), e = length( o - b * t ) - mix( r[ i ].x, r[ i ].y, t ), h = max( ${MELT} - abs( d - e ), 0.0 ) / ${MELT};
      d = min( d, e ) - h * h * ${(MELT * 0.25).toFixed(6)};
    }
    return d;
  }`

// The line round a body, as closed rings of points in the order that keeps the body on the left. Marching squares, then pulled smooth.
export function outlineOf(shape, { x0 = -1.6, x1 = 1.6, y0 = -0.3, y1 = 2.9, cell = 0.04, off = 0 } = {}) {
  const nx = Math.round((x1 - x0) / cell), ny = Math.round((y1 - y0) / cell), v = new Float32Array((nx + 1) * (ny + 1)), next = new Map(), at = new Map()
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v[j * (nx + 1) + i] = far(x0 + i * cell, y0 + j * cell, shape) - off
  const side = (i, j, up) => { // Where the line crosses this side of a cell.
    const key = (j * (nx + 1) + i) * 2 + up
    if (!at.has(key)) { const a = v[j * (nx + 1) + i], b = up ? v[(j + 1) * (nx + 1) + i] : v[j * (nx + 1) + i + 1], t = a / (a - b); at.set(key, [x0 + (i + (up ? 0 : t)) * cell, y0 + (j + (up ? t : 0)) * cell]) }
    return key
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * (nx + 1) + i, a = v[k] < 0, b = v[k + 1] < 0, c = v[k + nx + 2] < 0, d = v[k + nx + 1] < 0, kind = a + b * 2 + c * 4 + d * 8
    const S = () => side(i, j, 0), E = () => side(i + 1, j, 1), N = () => side(i, j + 1, 0), W = () => side(i, j, 1), go = (from, to) => next.set(from, to)
    if (kind === 1) go(S(), W()); else if (kind === 2) go(E(), S()); else if (kind === 3) go(E(), W()); else if (kind === 4) go(N(), E())
    else if (kind === 5) { go(S(), W()); go(N(), E()) } else if (kind === 6) go(N(), S()); else if (kind === 7) go(N(), W()); else if (kind === 8) go(W(), N())
    else if (kind === 9) go(S(), N()); else if (kind === 10) { go(E(), S()); go(W(), N()) } else if (kind === 11) go(E(), N()); else if (kind === 12) go(W(), E()); else if (kind === 13) go(S(), E()); else if (kind === 14) go(W(), S())
  }
  const rings = []
  while (next.size) {
    const [start] = next.keys(), ring = []
    for (let k = start; next.has(k);) { ring.push(at.get(k)); const to = next.get(k); next.delete(k); k = to }
    if (ring.length < 8) continue
    for (let pass = 0; pass < 2; pass++) { const old = ring.map(p => p.slice()); ring.forEach((p, i) => { const a = old[(i + old.length - 1) % old.length], b = old[(i + 1) % old.length]; p[0] = old[i][0] * 0.5 + (a[0] + b[0]) * 0.25; p[1] = old[i][1] * 0.5 + (a[1] + b[1]) * 0.25 }) }
    rings.push(ring)
  }
  return rings
}
